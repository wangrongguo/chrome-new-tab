/**
 * background.js - Chrome Extension Service Worker (MV3)
 *
 * 职责：
 * 1. 接收 content script 的截屏请求
 *    - 整页截图：chrome.debugger 跑 CDP（Emulation 撑满视口 + Page.captureScreenshot），
 *      等价于 DevTools 命令菜单的「Capture full size screenshot」
 *    - 可见区域：chrome.tabs.captureVisibleTab
 * 2. 监听键盘快捷键 Ctrl+Shift+S
 * 3. 监听工具栏图标点击
 * 4. 监听右键菜单
 * 5. content script 未注入时动态注入
 */

// ==============================
// 原生整页截图（CDP）
// ==============================

// 输出像素上限：避免超长页面把内存打爆（宽 × 高 × 缩放²）
const MAX_CAPTURE_PIXELS = 50000000;

/**
 * 从 PNG 数据里读出真实像素尺寸（IHDR 固定在第 16/20 字节）
 */
function pngSizeFromBase64(b64) {
    try {
        const bin = atob(b64.slice(0, 96));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        if (bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;   // \x89 P
        const view = new DataView(bytes.buffer);
        return { width: view.getUint32(16), height: view.getUint32(20) };
    } catch (e) {
        return null;
    }
}

/**
 * 截屏期间给 service worker 续命。
 *
 * MV3 的 worker 空闲 30s 就会被回收，回收时所有未回的消息通道直接关闭，
 * 页面侧于是报 "The message port closed before a response was received."。
 * chrome.debugger 的命令等待期间不保证刷新空闲计时器，所以截图过程中
 * 定时调一次廉价 API 把它撑住，结束时立刻停掉。
 */
function startKeepAlive() {
    const timer = setInterval(() => {
        try {
            chrome.runtime.getPlatformInfo().catch(() => {});
        } catch (e) { /* 忽略 */ }
    }, 20000);
    return () => clearInterval(timer);
}

/**
 * 用 chrome.debugger 抓整页，等价 DevTools 命令菜单的 Capture full size screenshot
 *
 * 实测（Chrome 158）三种写法：
 * A. captureBeyondViewport + clip  → 平铺：页头重复、每屏都是第一屏内容
 * B. captureBeyondViewport 无 clip → 同上（从 service worker 发出时）
 * C. Emulation 把视口撑到整页 + 普通截图 → 正确，本实现采用这种
 *
 * C 的代价：截图期间页面按「整页高度」重排，用 100vh 的区块会被拉长。
 * 换来的是真正的一张整页图：不滚动、固定页头只出现一次、不依赖 captureVisibleTab 限频。
 *
 * @param {number} tabId
 * @param {number} dpr 页面 devicePixelRatio
 * @returns {Promise<{dataUrl: string, width: number, height: number}>}
 */
async function captureFullPageByCDP(tabId, dpr) {
    const target = { tabId };
    let attached = false;
    let emulated = false;
    const stopKeepAlive = startKeepAlive();
    try {
        try {
            await chrome.debugger.attach(target, '1.3');
        } catch (attachErr) {
            // worker 上一次被回收时可能把调试会话留成了「已占用」，
            // 先摘掉残留会话再试一次；真的被 DevTools 占着时这次仍会失败。
            try { await chrome.debugger.detach(target); } catch (e) { /* 本来没占用 */ }
            await chrome.debugger.attach(target, '1.3');
        }
        attached = true;

        await chrome.debugger.sendCommand(target, 'Page.enable');

        const metrics = await chrome.debugger.sendCommand(target, 'Page.getLayoutMetrics');
        // cssContentSize 是 CSS 像素下的整页尺寸；老版本协议只有 contentSize
        const size = metrics.cssContentSize || metrics.contentSize;
        if (!size || !size.width || !size.height) throw new Error('无法获取页面尺寸');

        const cssWidth = Math.max(1, Math.ceil(size.width));
        const cssHeight = Math.max(1, Math.ceil(size.height));

        // 高清屏按 dpr 出图，总像素超限时按比例降采样，保证能出图
        const pixelRatio = Math.max(dpr || 1, 1);
        const rawPixels = cssWidth * cssHeight * pixelRatio * pixelRatio;
        let scale = Math.min(pixelRatio, 2);
        if (cssWidth * cssHeight * scale * scale > MAX_CAPTURE_PIXELS) {
            scale = Math.max(0.5, Math.sqrt(MAX_CAPTURE_PIXELS / (cssWidth * cssHeight)));
        }

        await chrome.debugger.sendCommand(target, 'Emulation.setDeviceMetricsOverride', {
            width: cssWidth,
            height: cssHeight,
            deviceScaleFactor: scale,
            mobile: false
        });
        emulated = true;
        await new Promise(r => setTimeout(r, 250));   // 等重排与绘制稳定

        // 撑高视口会改变布局：用 100vh 的区块会被拉长、整页高度随之暴涨。
        // 复查一遍整页尺寸，涨了就说明这条路不可用，抛给调用方走滚动拼接。
        const after = await chrome.debugger.sendCommand(target, 'Page.getLayoutMetrics');
        const afterSize = after.cssContentSize || after.contentSize;
        if (afterSize && afterSize.height > cssHeight * 1.05) {
            throw new Error('页面布局随视口高度变化（100vh 等），改用滚动拼接');
        }

        const shot = await chrome.debugger.sendCommand(target, 'Page.captureScreenshot', {
            format: 'png',
            fromSurface: true
        });
        if (!shot || !shot.data) throw new Error('截屏返回数据为空');

        // 尺寸以实际 PNG 为准，不靠推算
        const actual = pngSizeFromBase64(shot.data) || {
            width: Math.round(cssWidth * scale),
            height: Math.round(cssHeight * scale)
        };

        return {
            dataUrl: 'data:image/png;base64,' + shot.data,
            width: actual.width,
            height: actual.height
        };
    } finally {
        stopKeepAlive();
        if (emulated) {
            try {
                await chrome.debugger.sendCommand(target, 'Emulation.clearDeviceMetricsOverride');
            } catch (e) { /* 忽略 */ }
        }
        if (attached) {
            try {
                await chrome.debugger.detach(target);
            } catch (e) {
                // 页面已关闭或已被别人接管，忽略
            }
        }
    }
}

// ==============================
// 工具函数
// ==============================

/**
 * 判断 URL 是否不支持截屏
 */
function isUnsupportedUrl(url) {
    if (!url) return true;
    return (
        url.startsWith('chrome://') ||
        url.startsWith('chrome-extension://') ||
        url.startsWith('edge://') ||
        url.startsWith('about:') ||
        url.startsWith('https://chrome.google.com/webstore') ||
        url.startsWith('https://chromewebstore.google.com')
    );
}

/**
 * 向 tab 发送截屏指令，若 content script 未注入则先注入
 */
async function triggerScreenshot(tab, url) {
    const pageUrl = url || (tab && tab.url) || '';
    if (isUnsupportedUrl(pageUrl)) return;
    if (!tab || !tab.id) return;

    try {
        await chrome.tabs.sendMessage(tab.id, { action: 'startScreenshot' });
    } catch (e) {
        // content script 尚未注入（页面在扩展安装/更新前已打开）
        await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['js/content-screenshot.js']
        });
        // 等待脚本初始化
        await new Promise(r => setTimeout(r, 500));
        await chrome.tabs.sendMessage(tab.id, { action: 'startScreenshot' });
    }
}

// ==============================
// 消息监听 - 接收 content script 的截屏请求
// ==============================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // ---- 整页截图（CDP 原生）----
    if (message.action === 'captureFullPage') {
        const tabId = sender.tab && sender.tab.id;

        // 只回一次，且回的时候通道可能已经断了，不能让异常冒到消息监听里
        let replied = false;
        const reply = (payload) => {
            if (replied) return;
            replied = true;
            try {
                sendResponse(payload);
            } catch (e) { /* 通道已关闭，忽略 */ }
        };

        if (!tabId) {
            reply({ ok: false, error: '无法确定当前标签页' });
            return false;
        }
        captureFullPageByCDP(tabId, message.dpr)
            .then(result => reply({ ok: true, ...result }))
            .catch(error => reply({ ok: false, error: error.message || String(error) }));
        return true; // 异步响应
    }

    // ---- 可见区域截图 ----
    if (message.action === 'captureVisibleTab') {
        const windowId = sender.tab ? sender.tab.windowId : chrome.windows.WINDOW_ID_CURRENT;
        chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (dataUrl) => {
            if (chrome.runtime.lastError) {
                sendResponse({ error: chrome.runtime.lastError.message });
            } else {
                sendResponse({ dataUrl });
            }
        });
        return true; // 保持消息通道开启以等待异步响应
    }

    return false;
});

// ==============================
// 键盘快捷键
// ==============================

chrome.commands.onCommand.addListener(async (command) => {
    if (command === 'screenshot') {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab) await triggerScreenshot(tab);
    }
});

// ==============================
// 工具栏图标点击
// ==============================

chrome.action.onClicked.addListener(async (tab) => {
    await triggerScreenshot(tab);
});

// ==============================
// 右键菜单
// ==============================

// removeAll 后再建，避免扩展重载/更新时 id 重复导致 create 报错
function createContextMenus() {
    chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({
            id: 'screenshot-fullpage',
            title: '截取整个网页',
            contexts: ['page']
        });
        chrome.contextMenus.create({
            id: 'screenshot-visible',
            title: '截取可见区域',
            contexts: ['page']
        });
        chrome.contextMenus.create({
            id: 'clock-toggle',
            title: '显示/隐藏 桌面时钟',
            contexts: ['page']
        });
    });
}

chrome.runtime.onInstalled.addListener(createContextMenus);

// 桌面时钟开关：由 content-clock 监听 clockToggle 切换显示状态（状态写 storage，跨页记忆）
async function toggleDesktopClock(tab) {
    if (!tab || !tab.id) return;
    try {
        await chrome.tabs.sendMessage(tab.id, { action: 'clockToggle' });
    } catch (e) {
        try {
            await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                files: ['js/content-clock.js']
            });
            await new Promise(r => setTimeout(r, 300));
            await chrome.tabs.sendMessage(tab.id, { action: 'clockToggle' });
        } catch (err) {
            // 浏览器系统页等无法注入的页面，忽略
        }
    }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    const pageUrl = info.pageUrl || (tab && tab.url) || '';

    if (info.menuItemId === 'screenshot-fullpage') {
        await triggerScreenshot(tab, pageUrl);
    } else if (info.menuItemId === 'screenshot-visible') {
        if (isUnsupportedUrl(pageUrl)) return;
        if (!tab || !tab.id) return;
        try {
            await chrome.tabs.sendMessage(tab.id, { action: 'startScreenshot', visibleOnly: true });
        } catch (e) {
            await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                files: ['js/content-screenshot.js']
            });
            await new Promise(r => setTimeout(r, 500));
            await chrome.tabs.sendMessage(tab.id, { action: 'startScreenshot', visibleOnly: true });
        }
    } else if (info.menuItemId === 'clock-toggle') {
        toggleDesktopClock(tab);
    }
});
