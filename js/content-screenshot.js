/**
 * content-screenshot.js - 全网页截屏内容脚本
 *
 * 功能：
 * 1. 整页截图走 chrome.debugger + CDP Page.captureScreenshot（captureBeyondViewport），
 *    等价于 DevTools 命令菜单的「Capture full size screenshot」，一次出图、不滚动、不拼接
 * 2. 原生通道不可用时（DevTools 已占用调试端口等）退回滚动分屏 + Canvas 拼接
 * 3. 支持保存为 PNG（原图直出，不经 Canvas 二次编码）
 * 4. 支持保存为 PDF（自包含 PDF 生成器，A4 分页，无需第三方库）
 * 5. 支持仅截取可见区域
 *
 * 触发方式：
 * - 键盘快捷键 Ctrl+Shift+S
 * - 点击工具栏扩展图标
 * - 右键菜单 → 截取整个网页
 */

(function () {
    'use strict';

    // ===== 防重复注入 =====
    if (window.__screenshotExtInjected) return;
    window.__screenshotExtInjected = true;

    // ===== 常量 =====
    const MAX_CANVAS_HEIGHT = 32767;      // Canvas 最大高度限制（仅拼接回退路径用）
    const CAPTURE_DELAY = 350;            // 每次截图间隔（ms），避免 captureVisibleTab 限频
    const SCROLL_SETTLE = 250;            // 滚动后等待渲染稳定时间
    const LAZY_LOAD_WAIT = 400;           // 等待懒加载内容
    const TOAST_DURATION = 3000;          // Toast 显示时长
    const NATIVE_TIMEOUT = 30000;         // 原生整页截图请求超时（ms）
    const NATIVE_RETRY_DELAY = 400;       // 消息通道临时断掉后重试前等待（ms）

    // ===== Shadow DOM 宿主 =====
    const host = document.createElement('div');
    host.id = '__screenshot_ext_host';
    host.style.cssText = [
        'all: initial !important',
        'position: fixed !important',
        'top: 0 !important',
        'left: 0 !important',
        'width: 0 !important',
        'height: 0 !important',
        'z-index: 2147483647 !important',
        'pointer-events: none !important'
    ].join(';');

    let shadow = null;
    let modalEl, previewImgEl, modalFooterEl;
    let isCapturing = false;
    // 最近一次截屏结果：{ dataUrl, width, height }
    let lastShot = null;

    // ==============================
    // 初始化
    // ==============================

    function init() {
        if (!document.body) {
            setTimeout(init, 200);
            return;
        }

        // 跳过扩展自身页面和特殊页面
        const proto = window.location.protocol;
        if (proto === 'chrome-extension:' || proto === 'chrome:' ||
            proto === 'edge:' || proto === 'about:') {
            return;
        }

        document.body.appendChild(host);
        shadow = host.attachShadow({ mode: 'open' });
        buildUI();
    }

    // ==============================
    // 构建 Shadow DOM UI
    // ==============================

    function buildUI() {
        // ---- 样式 ----
        const style = document.createElement('style');
        style.textContent = `
            * {
                box-sizing: border-box;
                margin: 0;
                padding: 0;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI",
                             Roboto, "Helvetica Neue", Arial, sans-serif;
            }

            /* ---- 预览弹窗 ---- */
            .ss-modal {
                position: fixed;
                top: 0;
                left: 0;
                width: 100%;
                height: 100%;
                background: rgba(0, 0, 0, 0.8);
                display: flex;
                align-items: center;
                justify-content: center;
                z-index: 2147483647;
                pointer-events: auto;
                animation: ss-fade-in 0.2s ease;
            }
            @keyframes ss-fade-in {
                from { opacity: 0; }
                to { opacity: 1; }
            }
            .ss-modal-inner {
                background: #fff;
                border-radius: 16px;
                width: 90%;
                max-width: 1000px;
                max-height: 90vh;
                display: flex;
                flex-direction: column;
                overflow: hidden;
                box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
            }
            .ss-modal-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 16px 24px;
                border-bottom: 1px solid #e0e0e0;
            }
            .ss-modal-title {
                font-size: 17px;
                font-weight: 600;
                color: #333;
            }
            .ss-modal-info {
                font-size: 13px;
                color: #888;
                margin-left: 12px;
            }
            .ss-close-btn {
                width: 34px;
                height: 34px;
                border: none;
                background: #f5f5f5;
                border-radius: 50%;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 20px;
                color: #666;
                transition: all 0.2s;
                flex-shrink: 0;
            }
            .ss-close-btn:hover {
                background: #e8e8e8;
                color: #333;
                transform: rotate(90deg);
            }
            .ss-modal-body {
                flex: 1;
                overflow: auto;
                display: flex;
                justify-content: center;
                background: #f5f5f5;
                padding: 16px;
            }
            .ss-modal-body img {
                max-width: 100%;
                object-fit: contain;
                box-shadow: 0 2px 12px rgba(0, 0, 0, 0.12);
                border-radius: 4px;
            }
            .ss-modal-foot {
                display: flex;
                gap: 12px;
                padding: 16px 24px;
                border-top: 1px solid #e0e0e0;
                justify-content: flex-end;
                align-items: center;
            }
            .ss-dims {
                font-size: 12px;
                color: #999;
                margin-right: auto;
            }
            .ss-save-btn {
                padding: 10px 24px;
                border: none;
                border-radius: 8px;
                font-size: 14px;
                font-weight: 600;
                cursor: pointer;
                transition: all 0.2s;
                display: flex;
                align-items: center;
                gap: 6px;
            }
            .ss-save-png {
                background: linear-gradient(135deg, #667eea, #764ba2);
                color: #fff;
            }
            .ss-save-png:hover {
                transform: translateY(-1px);
                box-shadow: 0 4px 14px rgba(102, 126, 234, 0.35);
            }
            .ss-save-pdf {
                background: #fff;
                color: #667eea;
                border: 2px solid #667eea;
            }
            .ss-save-pdf:hover {
                background: #f0f0ff;
                transform: translateY(-1px);
            }

            /* ---- Toast ---- */
            .ss-toast {
                position: fixed;
                bottom: 32px;
                left: 50%;
                transform: translateX(-50%);
                background: rgba(0, 0, 0, 0.85);
                color: #fff;
                padding: 12px 28px;
                border-radius: 8px;
                font-size: 14px;
                z-index: 2147483647;
                pointer-events: auto;
                animation: ss-toast-in 0.3s ease;
                box-shadow: 0 4px 15px rgba(0, 0, 0, 0.3);
            }
            @keyframes ss-toast-in {
                from { opacity: 0; transform: translateX(-50%) translateY(20px); }
                to { opacity: 1; transform: translateX(-50%) translateY(0); }
            }
        `;
        shadow.appendChild(style);

        // ---- 预览弹窗 ----
        modalEl = document.createElement('div');
        modalEl.className = 'ss-modal';
        modalEl.style.display = 'none';
        modalEl.innerHTML = `
            <div class="ss-modal-inner">
                <div class="ss-modal-head">
                    <div style="display:flex;align-items:center;">
                        <span class="ss-modal-title">截屏预览</span>
                        <span class="ss-modal-info"></span>
                    </div>
                    <button class="ss-close-btn">&times;</button>
                </div>
                <div class="ss-modal-body">
                    <img alt="截屏预览" />
                </div>
                <div class="ss-modal-foot">
                    <span class="ss-dims"></span>
                    <button class="ss-save-btn ss-save-pdf">保存为 PDF</button>
                    <button class="ss-save-btn ss-save-png">保存为 PNG</button>
                </div>
            </div>
        `;
        shadow.appendChild(modalEl);
        previewImgEl = modalEl.querySelector('img');
        modalFooterEl = modalEl.querySelector('.ss-modal-foot');

        // ---- 事件绑定 ----
        modalEl.querySelector('.ss-close-btn').addEventListener('click', () => {
            modalEl.style.display = 'none';
        });
        modalEl.addEventListener('click', (e) => {
            if (e.target === modalEl) modalEl.style.display = 'none';
        });

        modalFooterEl.querySelector('.ss-save-png').addEventListener('click', () => {
            if (lastShot) saveAsPNG(lastShot);
        });
        modalFooterEl.querySelector('.ss-save-pdf').addEventListener('click', () => {
            if (lastShot) saveAsPDF(lastShot);
        });

        // ---- 监听来自 background 的消息 ----
        chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
            if (msg.action === 'startScreenshot') {
                // 先回应，避免 background 端 await sendMessage 因「通道提前关闭」而误判失败
                sendResponse({ ok: true });
                startScreenshot({ visibleOnly: msg.visibleOnly });
            }
            return false;
        });
    }

    // ==============================
    // 截屏主流程
    // ==============================

    /**
     * 启动截屏
     * @param {Object} opts - { visibleOnly: boolean } 仅截取可见区域
     */
    async function startScreenshot(opts = {}) {
        if (isCapturing) return;
        isCapturing = true;

        try {
            let shot;

            if (opts.visibleOnly) {
                // ---- 仅可见区域：直接抓当前视口 ----
                const dataUrl = await withOverlaysHidden(() => captureVisibleTab());
                shot = await shotFromDataUrl(dataUrl);
            } else {
                // ---- 整页：优先原生 CDP，失败才退回滚动拼接 ----
                try {
                    shot = await captureFullPageNative();
                } catch (nativeErr) {
                    console.warn('[Screenshot] 原生整页截图不可用，退回滚动拼接：', nativeErr.message);
                    showToast('原生截屏不可用，改用滚动拼接…');
                    shot = await captureFullPageByStitching();
                }
            }

            lastShot = shot;
            showPreview(shot);
        } catch (err) {
            console.error('[Screenshot] 截屏失败:', err);
            showToast('截屏失败: ' + err.message);
        } finally {
            isCapturing = false;
        }
    }

    /**
     * 原生整页截图：background 用 chrome.debugger 走 CDP 的
     * Page.captureScreenshot + captureBeyondViewport，等价 DevTools 命令菜单的
     * 「Capture full size screenshot」——浏览器一次渲染整页再截，不滚动、不拼接。
     *
     * background 被回收/重启时，消息通道会在响应送达前关闭，页面侧只拿到
     * "The message port closed before a response was received."。这类失败与页面本身
     * 无关（background 刚被新消息唤醒后就恢复正常），原地重试一次即可，不必退到滚动拼接。
     */
    async function captureFullPageNative() {
        if (!chrome.runtime || !chrome.runtime.sendMessage) {
            throw new Error('扩展上下文不可用');
        }

        let lastErr = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const res = await withOverlaysHidden(() => sendMessage({
                    action: 'captureFullPage',
                    dpr: window.devicePixelRatio || 1
                }, NATIVE_TIMEOUT));

                if (!res || !res.ok) {
                    throw new Error((res && res.error) || '原生截图失败');
                }
                const img = await loadImage(res.dataUrl);
                return { dataUrl: res.dataUrl, width: img.width, height: img.height };
            } catch (err) {
                lastErr = err;
                if (attempt === 0 && isChannelError(err.message)) {
                    await sleep(NATIVE_RETRY_DELAY);
                    continue;
                }
                throw err;
            }
        }
        throw lastErr || new Error('原生截图失败');
    }

    /**
     * 是否为「消息通道断掉」类临时错误（与页面、截图能力无关，重试有意义）
     */
    function isChannelError(message) {
        const text = String(message || '');
        return text.includes('message port closed') ||
            text.includes('Could not establish connection') ||
            text.includes('Receiving end does not exist') ||
            text.includes('超时');
    }

    /**
     * 回退方案：滚动分屏截图 + Canvas 拼接
     * 仅在原生通道不可用时使用（例如 DevTools 已占用调试端口、页面禁止调试）
     */
    async function captureFullPageByStitching() {
        const body = document.body;
        const html = document.documentElement;
        const totalHeight = Math.max(
            body.scrollHeight, html.scrollHeight,
            body.offsetHeight, html.offsetHeight,
            body.clientHeight, html.clientHeight
        );
        const viewportHeight = window.innerHeight;
        const viewportWidth = window.innerWidth;
        const steps = Math.ceil(totalHeight / viewportHeight);
        if (steps <= 0) throw new Error('无法获取页面尺寸');

        const dpr = window.devicePixelRatio || 1;
        if (totalHeight * dpr > MAX_CANVAS_HEIGHT) {
            showToast('页面过长，将截取前 ' +
                Math.floor(MAX_CANVAS_HEIGHT / dpr) + 'px 内容');
        }

        const origScrollY = window.scrollY;
        const origScrollX = window.scrollX;
        const origScrollBehavior = html.style.scrollBehavior;
        html.style.scrollBehavior = 'auto';

        const fixedEls = [];
        document.querySelectorAll('body *').forEach(el => {
            if (el === host || host.contains(el)) return;
            const cs = getComputedStyle(el);
            if (cs.position === 'fixed' && cs.display !== 'none') fixedEls.push(el);
        });

        const captures = [];
        try {
            for (let i = 0; i < steps; i++) {
                window.scrollTo(0, i * viewportHeight);
                await sleep(SCROLL_SETTLE);
                // 第一屏保留固定元素（页头照常显示），其余屏隐藏避免重复
                fixedEls.forEach(el => { el.style.visibility = i === 0 ? '' : 'hidden'; });
                await sleep(50);
                const dataUrl = await captureVisibleTab();
                captures.push({ dataUrl, scrollY: i * viewportHeight });
                if (i < steps - 1) await sleep(CAPTURE_DELAY);
            }
        } finally {
            fixedEls.forEach(el => el.style.visibility = '');
            window.scrollTo(origScrollX, origScrollY);
            html.style.scrollBehavior = origScrollBehavior;
        }

        const canvas = await stitchImages(captures, viewportWidth, viewportHeight, totalHeight);
        return {
            dataUrl: canvas.toDataURL('image/png'),
            width: canvas.width,
            height: canvas.height
        };
    }

    async function shotFromDataUrl(dataUrl) {
        const img = await loadImage(dataUrl);
        return { dataUrl, width: img.width, height: img.height };
    }

    /**
     * 暂时隐藏本扩展注入的浮层（预览宿主、桌面时钟、自动刷新 UI），避免被截进图里。
     * 宿主带 all:initial !important，普通 style.visibility 会被压过，必须用 !important 写。
     */
    async function withOverlaysHidden(fn) {
        const overlays = [];
        if (host) overlays.push(host);
        document.querySelectorAll('#__wb_clock_host, .wb-ar-root, #wb-ar-badge, #wb-ar-settings')
            .forEach(el => { if (overlays.indexOf(el) < 0) overlays.push(el); });

        const restoreList = [];
        overlays.forEach(el => {
            restoreList.push([
                el,
                el.style.getPropertyValue('visibility'),
                el.style.getPropertyPriority('visibility')
            ]);
            el.style.setProperty('visibility', 'hidden', 'important');
        });

        try {
            // 留一帧给合成器；后台标签页 rAF 会被节流，不能用 rAF 等
            await sleep(60);
            return await fn();
        } finally {
            restoreList.forEach(([el, v, prio]) => {
                if (v) el.style.setProperty('visibility', v, prio || '');
                else el.style.removeProperty('visibility');
            });
        }
    }

    /**
     * 给 background 发消息，支持超时。
     * 通道被关闭（background 重启/回收）时 Chrome 只给 lastError，不会给响应，
     * 所以这里同时兜住 lastError 与「永无响应」两种情况。
     */
    function sendMessage(payload, timeoutMs) {
        return new Promise((resolve, reject) => {
            let settled = false;
            let timer = null;

            const finish = (fn, arg) => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                fn(arg);
            };

            if (timeoutMs > 0) {
                timer = setTimeout(() => {
                    finish(reject, new Error('截屏请求超时（' + Math.round(timeoutMs / 1000) + ' 秒）'));
                }, timeoutMs);
            }

            try {
                chrome.runtime.sendMessage(payload, (response) => {
                    if (chrome.runtime.lastError) {
                        finish(reject, new Error(chrome.runtime.lastError.message));
                    } else {
                        finish(resolve, response);
                    }
                });
            } catch (err) {
                finish(reject, err);
            }
        });
    }

    // ==============================
    // 调用 background 截取可见区域
    // ==============================

    function captureVisibleTab() {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                reject(new Error('截屏超时（10秒）'));
            }, 10000);

            chrome.runtime.sendMessage(
                { action: 'captureVisibleTab' },
                (response) => {
                    clearTimeout(timer);
                    if (chrome.runtime.lastError) {
                        reject(new Error(chrome.runtime.lastError.message));
                    } else if (response && response.error) {
                        reject(new Error(response.error));
                    } else if (response && response.dataUrl) {
                        resolve(response.dataUrl);
                    } else {
                        reject(new Error('截屏返回数据为空'));
                    }
                }
            );
        });
    }

    // ==============================
    // 拼接多张截图
    // ==============================

    async function stitchImages(captures, viewportW, viewportH, totalH) {
        // 加载所有图片
        const images = [];
        for (const cap of captures) {
            images.push(await loadImage(cap.dataUrl));
        }

        // 根据实际截图尺寸计算 dpr
        const first = images[0];
        const imgW = first.width;   // 截图实际像素宽度
        const imgH = first.height;  // 截图实际像素高度
        const actualDpr = imgH / viewportH;

        // Canvas 尺寸
        let canvasW = imgW;
        let canvasH = Math.round(totalH * actualDpr);

        // 限制最大高度
        if (canvasH > MAX_CANVAS_HEIGHT) {
            canvasH = MAX_CANVAS_HEIGHT;
        }

        const canvas = document.createElement('canvas');
        canvas.width = canvasW;
        canvas.height = canvasH;
        const ctx = canvas.getContext('2d');

        // 白色背景
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvasW, canvasH);

        // 逐张绘制
        for (let i = 0; i < images.length; i++) {
            const img = images[i];
            const destY = Math.round(captures[i].scrollY * actualDpr);

            if (i === images.length - 1) {
                // 最后一张：裁剪到剩余高度
                const remaining = totalH - captures[i].scrollY;
                const srcH = Math.min(img.height, Math.round(remaining * actualDpr));
                const drawH = Math.min(srcH, canvasH - destY);
                if (drawH > 0) {
                    ctx.drawImage(img, 0, 0, img.width, srcH,
                                      0, destY, img.width, drawH);
                }
            } else {
                // 完整图片
                const drawH = Math.min(img.height, canvasH - destY);
                if (drawH > 0) {
                    ctx.drawImage(img, 0, 0, img.width, img.height,
                                      0, destY, img.width, drawH);
                }
            }
        }

        return canvas;
    }

    // ==============================
    // 显示预览弹窗
    // ==============================

    function showPreview(shot) {
        const infoEl = modalEl.querySelector('.ss-modal-info');
        const dimsEl = modalEl.querySelector('.ss-dims');

        // 原生 PNG 直出，不再经过 Canvas 二次编码，质量与内存都更省
        previewImgEl.src = shot.dataUrl;

        const sizeKB = Math.round(shot.dataUrl.length * 0.75 / 1024);
        infoEl.textContent = `${shot.width} × ${shot.height}px`;
        dimsEl.textContent = `尺寸 ${shot.width}×${shot.height} · 约 ${formatSize(sizeKB)}`;

        modalEl.style.display = 'flex';
    }

    // ==============================
    // 保存为 PNG
    // ==============================

    function saveAsPNG(shot) {
        try {
            const blob = dataUrlToBlob(shot.dataUrl);
            downloadBlob(blob, getFilename('png'));
            showToast('PNG 已保存到下载文件夹');
        } catch (err) {
            console.error('[Screenshot] PNG 保存失败:', err);
            showToast('PNG 保存失败: ' + err.message);
        }
    }

    // ==============================
    // 保存为 PDF（自包含生成器）
    // ==============================

    async function saveAsPDF(shot) {
        try {
            showToast('正在生成 PDF…');
            const pdfBytes = await generatePDF(shot);
            const blob = new Blob([pdfBytes], { type: 'application/pdf' });
            downloadBlob(blob, getFilename('pdf'));
            showToast('PDF 已保存到下载文件夹');
        } catch (err) {
            console.error('[Screenshot] PDF 生成失败:', err);
            showToast('PDF 生成失败: ' + err.message);
        }
    }

    /**
     * 截屏图 → PDF（A4 分页，JPEG DCTDecode 嵌入）
     * 纯手写 PDF 二进制结构，无需任何第三方库。
     *
     * 分页按 A4 版心切：整宽缩放至 595pt 后，每页正好吃下 842pt 高度对应的源像素，
     * 因此不会像「等分切」那样把 1.5 页的内容压进一页。
     */
    async function generatePDF(shot) {
        // A4 尺寸（磅，1/72 英寸）
        const pageW = 595;
        const pageH = 842;

        const imgW = shot.width;
        const imgH = shot.height;

        // 每页对应的源图高度
        const sliceH = Math.max(1, Math.floor(pageH * imgW / pageW));
        const numPages = Math.max(1, Math.ceil(imgH / sliceH));

        const img = await loadImage(shot.dataUrl);

        const pages = [];
        for (let i = 0; i < numPages; i++) {
            const srcY = i * sliceH;
            const srcH = Math.min(sliceH, imgH - srcY);

            // 逐页裁到临时画布（不整张 canvas，避免超长页面撞 Canvas 高度上限）
            const tmp = document.createElement('canvas');
            tmp.width = imgW;
            tmp.height = srcH;
            const tctx = tmp.getContext('2d');
            tctx.fillStyle = '#fff';
            tctx.fillRect(0, 0, imgW, srcH);
            tctx.drawImage(img, 0, srcY, imgW, srcH, 0, 0, imgW, srcH);

            // 转 JPEG
            const dataUrl = tmp.toDataURL('image/jpeg', 0.92);
            pages.push({
                jpegBytes: base64ToUint8Array(dataUrl.split(',')[1]),
                width: imgW,
                height: srcH,
                drawW: pageW,
                drawH: (srcH / imgW) * pageW
            });
        }

        return buildPDFBinary(pages, pageW, pageH);
    }

    /**
     * 构建 PDF 二进制数据
     * 结构：Header → Catalog → Pages → [Page, Image, Content]×N → xref → trailer
     */
    function buildPDFBinary(pages, pageW, pageH) {
        const enc = new TextEncoder();
        const parts = [];
        let offset = 0;
        const offsets = {};

        function writeStr(s) {
            const b = enc.encode(s);
            parts.push(b);
            offset += b.length;
        }

        function writeBytes(b) {
            parts.push(b);
            offset += b.length;
        }

        function markObj(num) {
            offsets[num] = offset;
        }

        // ---- PDF 头 ----
        writeStr('%PDF-1.4\n');
        // 二进制标记（4 个 >128 的字节）
        writeBytes(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]));

        // 分配对象编号
        let objNum = 1;
        const catalogNum = objNum++;
        const pagesNum = objNum++;

        const pageNums = [];
        const imageNums = [];
        const contentNums = [];
        for (let i = 0; i < pages.length; i++) {
            pageNums.push(objNum++);
            imageNums.push(objNum++);
            contentNums.push(objNum++);
        }

        // ---- Catalog ----
        markObj(catalogNum);
        writeStr(`${catalogNum} 0 obj\n<< /Type /Catalog /Pages ${pagesNum} 0 R >>\nendobj\n`);

        // ---- Pages ----
        const kids = pageNums.map(n => `${n} 0 R`).join(' ');
        markObj(pagesNum);
        writeStr(`${pagesNum} 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>\nendobj\n`);

        // ---- 每页：Page + Image XObject + Content Stream ----
        for (let i = 0; i < pages.length; i++) {
            const pg = pages[i];
            const pn = pageNums[i];
            const in_ = imageNums[i];
            const cn = contentNums[i];

            // Page 对象
            markObj(pn);
            writeStr(
                `${pn} 0 obj\n` +
                `<< /Type /Page /Parent ${pagesNum} 0 R ` +
                `/MediaBox [0 0 ${pageW} ${pageH}] ` +
                `/Resources << /XObject << /Im1 ${in_} 0 R >> /ProcSet [/PDF /ImageC] >> ` +
                `/Contents ${cn} 0 R >>\n` +
                `endobj\n`
            );

            // Image XObject（JPEG 数据）
            markObj(in_);
            writeStr(
                `${in_} 0 obj\n` +
                `<< /Type /XObject /Subtype /Image ` +
                `/Width ${pg.width} /Height ${pg.height} ` +
                `/ColorSpace /DeviceRGB /BitsPerComponent 8 ` +
                `/Filter /DCTDecode /Length ${pg.jpegBytes.length} >>\n` +
                `stream\n`
            );
            writeBytes(pg.jpegBytes);
            writeStr('\nendstream\nendobj\n');

            // Content Stream（放置图片在页面顶部）
            const yPos = pageH - pg.drawH;
            const content = `q\n${pg.drawW} 0 0 ${pg.drawH} 0 ${yPos} cm\n/Im1 Do\nQ`;
            markObj(cn);
            writeStr(
                `${cn} 0 obj\n` +
                `<< /Length ${content.length} >>\n` +
                `stream\n${content}\nendstream\n` +
                `endobj\n`
            );
        }

        // ---- 交叉引用表 ----
        const xrefOffset = offset;
        const totalObjs = objNum;
        writeStr(`xref\n0 ${totalObjs}\n`);
        writeStr('0000000000 65535 f \n');
        for (let i = 1; i < totalObjs; i++) {
            writeStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
        }

        // ---- Trailer ----
        writeStr(
            `trailer\n` +
            `<< /Size ${totalObjs} /Root ${catalogNum} 0 R >>\n` +
            `startxref\n${xrefOffset}\n%%EOF`
        );

        // ---- 合并所有部分 ----
        let total = 0;
        for (const p of parts) total += p.length;
        const result = new Uint8Array(total);
        let pos = 0;
        for (const p of parts) {
            result.set(p, pos);
            pos += p.length;
        }

        return result;
    }

    // ==============================
    // 工具函数
    // ==============================

    function loadImage(dataUrl) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('图片加载失败'));
            img.src = dataUrl;
        });
    }

    function sleep(ms) {
        return new Promise(r => setTimeout(r, ms));
    }

    function base64ToUint8Array(b64) {
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
            arr[i] = bin.charCodeAt(i);
        }
        return arr;
    }

    function dataUrlToBlob(dataUrl) {
        const comma = dataUrl.indexOf(',');
        if (comma < 0) throw new Error('图片数据格式不正确');
        const meta = dataUrl.substring(0, comma);
        const mime = (meta.match(/data:([^;]+)/) || [])[1] || 'image/png';
        const bytes = base64ToUint8Array(dataUrl.substring(comma + 1));
        return new Blob([bytes], { type: mime });
    }

    function formatSize(kb) {
        if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MB';
        return Math.round(kb) + ' KB';
    }

    function getFilename(ext) {
        const now = new Date();
        const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const t = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
        const title = (document.title || 'screenshot')
            .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
            .trim()
            .substring(0, 40);
        return `${title}_${d}_${t}.${ext}`;
    }

    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    }

    function showToast(message) {
        // 移除已有 toast
        const existing = shadow.querySelector('.ss-toast');
        if (existing) existing.remove();

        const toast = document.createElement('div');
        toast.className = 'ss-toast';
        toast.textContent = message;
        shadow.appendChild(toast);

        setTimeout(() => {
            if (toast.parentNode) toast.remove();
        }, TOAST_DURATION);
    }

    // ==============================
    // 启动
    // ==============================

    init();
})();
