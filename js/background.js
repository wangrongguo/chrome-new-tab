/**
 * background.js - Chrome Extension Service Worker (MV3)
 *
 * 职责：
 * 1. 接收 content script 的截屏请求，调用 captureVisibleTab
 * 2. 监听键盘快捷键 Ctrl+Shift+S
 * 3. 监听工具栏图标点击
 * 4. 监听右键菜单
 * 5. content script 未注入时动态注入
 */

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
