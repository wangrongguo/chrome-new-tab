/**
 * content-screenshot.js - 全网页截屏内容脚本
 *
 * 功能：
 * 1. 在所有网页注入浮动截屏按钮（Shadow DOM 隔离，不影响页面）
 * 2. 滚动分段截图 → Canvas 拼接 → 完整网页长图
 * 3. 支持保存为 PNG（直接下载）
 * 4. 支持保存为 PDF（自包含 PDF 生成器，A4 分页，无需第三方库）
 * 5. 支持仅截取可见区域
 *
 * 触发方式：
 * - 点击右下角浮动按钮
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
    const MAX_CANVAS_HEIGHT = 32767;      // Canvas 最大高度限制
    const CAPTURE_DELAY = 350;            // 每次截图间隔（ms），避免 captureVisibleTab 限频
    const SCROLL_SETTLE = 250;            // 滚动后等待渲染稳定时间
    const LAZY_LOAD_WAIT = 400;           // 等待懒加载内容
    const TOAST_DURATION = 3000;          // Toast 显示时长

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
    let lastCanvas = null;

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
            if (lastCanvas) saveAsPNG(lastCanvas);
        });
        modalFooterEl.querySelector('.ss-save-pdf').addEventListener('click', () => {
            if (lastCanvas) saveAsPDF(lastCanvas);
        });

        // ---- 监听来自 background 的消息 ----
        chrome.runtime.onMessage.addListener((msg) => {
            if (msg.action === 'startScreenshot') {
                startScreenshot({ visibleOnly: msg.visibleOnly });
            }
        });
    }

    // ==============================
    // 截屏主流程
    // ==============================

    /**
     * 启动全网页截屏
     * @param {Object} opts - { visibleOnly: boolean } 仅截取可见区域
     */
    async function startScreenshot(opts = {}) {
        if (isCapturing) return;
        isCapturing = true;

        try {
            // ---- 仅截取可见区域 ----
            if (opts.visibleOnly) {
                const dataUrl = await captureVisibleTab();
                const img = await loadImage(dataUrl);

                const canvas = document.createElement('canvas');
                canvas.width = img.width;
                canvas.height = img.height;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#fff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0);

                lastCanvas = canvas;
                showPreview(canvas);
                return;
            }

            // ---- 全网页截屏 ----

            // 获取页面完整尺寸
            const body = document.body;
            const html = document.documentElement;
            const totalHeight = Math.max(
                body.scrollHeight, html.scrollHeight,
                body.offsetHeight, html.offsetHeight,
                body.clientHeight, html.clientHeight
            );
            const viewportHeight = window.innerHeight;
            const viewportWidth = window.innerWidth;

            // 计算截图步数
            const steps = Math.ceil(totalHeight / viewportHeight);
            if (steps <= 0) {
                throw new Error('无法获取页面尺寸');
            }

            // 检查 Canvas 高度限制
            const dpr = window.devicePixelRatio || 1;
            if (totalHeight * dpr > MAX_CANVAS_HEIGHT) {
                showToast('页面过长，将截取前 ' +
                    Math.floor(MAX_CANVAS_HEIGHT / dpr) + 'px 内容');
            }

            // 保存原始状态
            const origScrollY = window.scrollY;
            const origScrollX = window.scrollX;

            // 保存原始滚动行为
            const origScrollBehavior = html.style.scrollBehavior;
            html.style.scrollBehavior = 'auto';

            // 查找固定定位元素
            const fixedEls = [];
            const allEls = document.querySelectorAll('body *');
            allEls.forEach(el => {
                if (el === host || host.contains(el)) return;
                const cs = getComputedStyle(el);
                if (cs.position === 'fixed' && cs.display !== 'none') {
                    fixedEls.push(el);
                }
            });

            const captures = [];

            // ---- 逐屏截图 ----
            for (let i = 0; i < steps; i++) {
                const scrollY = i * viewportHeight;

                // 滚动到目标位置
                window.scrollTo(0, scrollY);
                await sleep(SCROLL_SETTLE);

                // 第一屏保留固定元素（显示页头），其余屏隐藏避免重复
                if (i === 0) {
                    fixedEls.forEach(el => el.style.visibility = '');
                } else {
                    fixedEls.forEach(el => el.style.visibility = 'hidden');
                }
                await sleep(50);

                // 调用 background 截图
                const dataUrl = await captureVisibleTab();
                captures.push({ dataUrl, scrollY });

                // 限频等待
                if (i < steps - 1) {
                    await sleep(CAPTURE_DELAY);
                }
            }

            // ---- 恢复页面状态 ----
            fixedEls.forEach(el => el.style.visibility = '');
            window.scrollTo(origScrollX, origScrollY);
            html.style.scrollBehavior = origScrollBehavior;

            // ---- 拼接 ----
            const canvas = await stitchImages(
                captures, viewportWidth, viewportHeight, totalHeight
            );
            lastCanvas = canvas;

            // ---- 显示预览 ----
            showPreview(canvas);

        } catch (err) {
            console.error('[Screenshot] 截屏失败:', err);
            showToast('截屏失败: ' + err.message);
        } finally {
            // 安全恢复：无论是否异常、是否走 visibleOnly 分支都要恢复页面状态
            try {
                if (typeof fixedEls !== 'undefined' && fixedEls && fixedEls.length) {
                    fixedEls.forEach(el => el.style.visibility = '');
                }
                if (typeof origScrollX !== 'undefined') {
                    window.scrollTo(origScrollX || 0, origScrollY || 0);
                }
                if (typeof origScrollBehavior !== 'undefined') {
                    document.documentElement.style.scrollBehavior = origScrollBehavior;
                }
            } catch (e) {
                // 忽略恢复阶段的清理错误
            }
            isCapturing = false;
        }
    }

    // ==============================
    // 调用 background 截取可见区域
    // ==============================

    function captureVisibleTab() {
        return new Promise((resolve, reject) => {
            // 截图前隐藏本扩展注入的所有浮层（预览宿主、桌面时钟、自动刷新按钮/标记），避免被截入。
            // 宿主元素带 all:initial !important，普通 style.visibility 会被压过，故必须用 !important 写入。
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

            const restore = () => {
                restoreList.forEach(([el, v, prio]) => {
                    if (v) el.style.setProperty('visibility', v, prio || '');
                    else el.style.removeProperty('visibility');
                });
            };

            // 等待两帧确保浏览器完成重绘后再截图
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    const timer = setTimeout(() => {
                        restore();
                        reject(new Error('截屏超时（10秒）'));
                    }, 10000);

                    chrome.runtime.sendMessage(
                        { action: 'captureVisibleTab' },
                        (response) => {
                            restore();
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
            });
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

    function showPreview(canvas) {
        const infoEl = modalEl.querySelector('.ss-modal-info');
        const dimsEl = modalEl.querySelector('.ss-dims');

        // 生成预览图（压缩以节省内存）
        const previewDataUrl = canvas.toDataURL('image/jpeg', 0.85);
        previewImgEl.src = previewDataUrl;

        const sizeKB = Math.round(previewDataUrl.length * 0.75 / 1024);
        infoEl.textContent = `${canvas.width} × ${canvas.height}px`;
        dimsEl.textContent = `尺寸 ${canvas.width}×${canvas.height} · 预览约 ${sizeKB}KB`;

        modalEl.style.display = 'flex';
    }

    // ==============================
    // 保存为 PNG
    // ==============================

    function saveAsPNG(canvas) {
        canvas.toBlob((blob) => {
            if (!blob) {
                showToast('PNG 生成失败');
                return;
            }
            downloadBlob(blob, getFilename('png'));
            showToast('PNG 已保存到下载文件夹');
        }, 'image/png');
    }

    // ==============================
    // 保存为 PDF（自包含生成器）
    // ==============================

    function saveAsPDF(canvas) {
        try {
            showToast('正在生成 PDF…');
            const pdfBytes = generatePDF(canvas);
            const blob = new Blob([pdfBytes], { type: 'application/pdf' });
            downloadBlob(blob, getFilename('pdf'));
            showToast('PDF 已保存到下载文件夹');
        } catch (err) {
            console.error('[Screenshot] PDF 生成失败:', err);
            showToast('PDF 生成失败: ' + err.message);
        }
    }

    /**
     * 将 Canvas 转为 PDF（A4 分页，JPEG DCTDecode 嵌入）
     * 纯手写 PDF 二进制结构，无需任何第三方库
     */
    function generatePDF(canvas) {
        // A4 尺寸（磅，1/72 英寸）
        const pageW = 595;
        const pageH = 842;

        const imgW = canvas.width;
        const imgH = canvas.height;

        // 图片按页面宽度等比缩放
        const drawW = pageW;
        const drawH = (imgH / imgW) * pageW;

        // 计算分页
        const numPages = Math.ceil(drawH / pageH);
        const pxPerPage = Math.ceil(imgH / numPages);

        // 为每页裁剪画布并生成 JPEG
        const pages = [];
        for (let i = 0; i < numPages; i++) {
            const srcY = i * pxPerPage;
            const srcH = Math.min(pxPerPage, imgH - srcY);

            // 裁剪到临时画布
            const tmp = document.createElement('canvas');
            tmp.width = imgW;
            tmp.height = srcH;
            const tctx = tmp.getContext('2d');
            tctx.fillStyle = '#fff';
            tctx.fillRect(0, 0, imgW, srcH);
            tctx.drawImage(canvas, 0, srcY, imgW, srcH, 0, 0, imgW, srcH);

            // 转 JPEG
            const dataUrl = tmp.toDataURL('image/jpeg', 0.92);
            const b64 = dataUrl.split(',')[1];
            const jpegBytes = base64ToUint8Array(b64);

            pages.push({
                jpegBytes,
                width: imgW,
                height: srcH,
                drawW: drawW,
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
