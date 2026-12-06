/**
 * content-clock.js — 桌面时钟（网页右下角）
 *
 * 功能：
 * 1. 24 小时制时间（时:分:秒），按整秒对齐刷新；**默认不显示**，需要时再打开；
 * 2. 打开入口：右下角自动刷新面板里的「显示时间」按钮，或页面右键菜单「显示/隐藏 桌面时钟」；
 * 3. 时钟本体可直接拖动移动，左下角手柄拖拽缩放字号（14–96px），右上角「×」关闭；
 * 4. 显示状态只对「当前标签页 + 当前路径」生效（存 sessionStorage），
 *    在其他网页、其他标签页里点「显示时间/隐藏时间」互不影响；本页刷新后保持。
 *    字号与位置仍写 chrome.storage.local，跨站点统一（窗口变小自动收进视口）；
 * 5. Shadow DOM 隔离，避免被页面样式污染；与右下角自动刷新按钮重叠时，
 *    通过 --wb-clock-offset 把按钮让到时钟上方。
 * 6. 对外接口（同 isolated world，供 content-autorefresh 调用）：
 *    window.__wbClock = { show, hide, toggle, isVisible }；状态变化派发 document 事件 'wb-clock-state'。
 */
(function () {
    'use strict';

    if (window.__wbClockInjected) return;
    window.__wbClockInjected = true;

    // 仅顶层框架，跳过扩展页 / 浏览器系统页
    if (window !== window.top) return;
    var proto = location.protocol;
    if (proto === 'chrome-extension:' || proto === 'chrome:' || proto === 'edge:' || proto === 'about:') return;

    var STORE_KEY = 'desktopClock';   // 仅存 { font, dx, dy }（显示状态按页面单独存）
    var MIN_FONT = 14;
    var MAX_FONT = 96;
    var DEFAULT_FONT = 22;
    var DEFAULT_EDGE = 12;            // 默认距右 / 下边距
    var EDGE = 4;                     // 拖动时允许的最小边距
    var GAP = 8;                      // 时钟与自动刷新按钮之间的间距

    // 显示状态按「当前标签页 + 当前路径」隔离：sessionStorage 天然按标签页独立，
    // key 再带 path 区分同一标签内不同页面，与自动刷新的「仅当前页面」语义一致。
    var PAGE = location.pathname + location.search;
    var SS_VISIBLE = 'wbClockVisible:' + PAGE;

    // visible 默认 false：不点「显示时间」就一直不出现
    var cfg = { visible: false, font: DEFAULT_FONT, dx: DEFAULT_EDGE, dy: DEFAULT_EDGE };
    var host = null, pill = null, timeEl = null, grip = null, hideBtn = null;
    var timer = null;
    var visible = false;
    var resizeState = null;
    var dragState = null;
    var resizeTimer = null;

    // ---------- 工具 ----------
    function pad2(n) { return (n < 10 ? '0' : '') + n; }

    function fmt(d) {
        return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }

    function clampFont(n) { return Math.max(MIN_FONT, Math.min(MAX_FONT, Math.round(n))); }

    // ---------- 计时（对齐整秒，避免 setTimeout 漂移） ----------
    function tick() {
        if (timeEl) timeEl.textContent = fmt(new Date());
        timer = setTimeout(tick, 1000 - (Date.now() % 1000));
    }

    function startTimer() {
        if (timer) clearTimeout(timer);
        tick();
    }

    function stopTimer() {
        if (timer) { clearTimeout(timer); timer = null; }
    }

    // ---------- 配置读写 ----------
    // 显示状态：sessionStorage（当前标签页 + 当前路径）
    function readVisible() {
        try { return sessionStorage.getItem(SS_VISIBLE) === '1'; } catch (e) { return false; }
    }

    function writeVisible(v) {
        try {
            if (v) sessionStorage.setItem(SS_VISIBLE, '1');
            else sessionStorage.removeItem(SS_VISIBLE);
        } catch (e) {}
    }

    // 字号 / 位置：chrome.storage.local（跨站点统一）
    function loadCfg() {
        return new Promise(function (resolve) {
            try {
                chrome.storage.local.get(STORE_KEY, function (res) {
                    if (chrome.runtime.lastError) { resolve(cfg); return; }
                    var v = res && res[STORE_KEY];
                    if (v && typeof v === 'object') {
                        if (typeof v.font === 'number') cfg.font = clampFont(v.font);
                        if (typeof v.dx === 'number') cfg.dx = v.dx;
                        if (typeof v.dy === 'number') cfg.dy = v.dy;
                    }
                    resolve(cfg);
                });
            } catch (e) { resolve(cfg); }
        });
    }

    function saveCfg() {
        try {
            var patch = {};
            patch[STORE_KEY] = { font: cfg.font, dx: cfg.dx, dy: cfg.dy };
            chrome.storage.local.set(patch);
        } catch (e) {}
    }

    // ---------- 位置 ----------
    // dx / dy = 时钟右边缘距视口右侧、底边距视口底部的像素，默认 12/12。
    // 用「距右下角的偏移」而非 left/top，窗口尺寸变化时仍贴在原位附近。
    function pillSize() {
        if (!pill) return { w: 120, h: cfg.font + 22 };
        var r = pill.getBoundingClientRect();
        return {
            w: r.width || (cfg.font * 5.2 + 30),
            h: r.height || (cfg.font + 22)
        };
    }

    function setPos(dx, dy) {
        if (!host) return;
        var s = pillSize();
        var maxDx = Math.max(EDGE, window.innerWidth - s.w - EDGE);
        var maxDy = Math.max(EDGE, window.innerHeight - s.h - EDGE);
        cfg.dx = Math.round(Math.max(EDGE, Math.min(maxDx, dx)));
        cfg.dy = Math.round(Math.max(EDGE, Math.min(maxDy, dy)));
        host.style.setProperty('right', cfg.dx + 'px', 'important');
        host.style.setProperty('bottom', cfg.dy + 'px', 'important');
    }

    function applyFont() {
        cfg.font = clampFont(cfg.font);
        if (pill) pill.style.fontSize = cfg.font + 'px';
    }

    // ---------- 让位：与自动刷新按钮重叠时，把按钮推到时钟上方 ----------
    // 自动刷新按钮的浮层是旁路脚本注入的，优先用它的真实矩形判断水平是否重叠；
    // 垂直方向以「未让位时」的固定边距推算，避免 offset 自身影响判断导致抖动。
    function refreshBtnRect() {
        try {
            var el = document.querySelector('.wb-ar-root');
            if (!el) return null;
            var r = el.getBoundingClientRect();
            if (!r.width || !r.height) return null;
            return r;
        } catch (e) { return null; }
    }

    function syncOffset() {
        var root = document.documentElement;
        if (!visible || !pill) {
            root.style.setProperty('--wb-clock-offset', '0px');
            return;
        }
        var r = pill.getBoundingClientRect();
        var W = window.innerWidth, H = window.innerHeight;
        var br = refreshBtnRect();
        var btnH = br ? br.height : 40;
        var btnTopBase = H - DEFAULT_EDGE - btnH;   // 未让位时按钮顶边
        var offset = 0;

        var inColumn = br
            ? (r.right > br.left && r.left < br.right)
            : (r.right > W - DEFAULT_EDGE - 44 && r.left < W);

        if (inColumn && r.bottom > btnTopBase - GAP) {
            offset = Math.round(H - DEFAULT_EDGE - r.top + GAP);
            // 抬高上限：给设置面板留出约 380px 的垂直空间，避免被顶出视口
            var maxOffset = Math.max(0, H - 380);
            offset = Math.max(0, Math.min(maxOffset, offset));
        }
        root.style.setProperty('--wb-clock-offset', offset + 'px');
    }

    // ---------- 构建 UI ----------
    function build() {
        host = document.createElement('div');
        host.id = '__wb_clock_host';
        host.style.cssText = [
            'all: initial !important',
            'position: fixed !important',
            'right: ' + cfg.dx + 'px !important',
            'bottom: ' + cfg.dy + 'px !important',
            'z-index: 2147483647 !important',
            'pointer-events: none !important',
            'display: none !important'
        ].join(';');

        var shadow = host.attachShadow({ mode: 'open' });

        var style = document.createElement('style');
        style.textContent = [
            '*{box-sizing:border-box;margin:0;padding:0}',
            '.wb-clock{position:relative;display:inline-flex;align-items:center;',
            'padding:9px 15px;border-radius:12px;background:rgba(0,0,0,.72);color:#fff;',
            'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;',
            'font-variant-numeric:tabular-nums;font-weight:500;letter-spacing:.6px;line-height:1;',
            'box-shadow:0 4px 14px rgba(0,0,0,.28);pointer-events:auto;user-select:none;',
            'cursor:grab;touch-action:none}',
            '.wb-clock.dragging{cursor:grabbing;opacity:.85;transition:opacity .15s}',
            '.wb-time{white-space:nowrap;display:block;pointer-events:none}',
            '.wb-grip{position:absolute;left:-1px;bottom:-1px;width:15px;height:15px;',
            'border-radius:0 0 0 10px;cursor:nwse-resize;touch-action:none;opacity:0;',
            'transition:opacity .15s;pointer-events:auto;background:rgba(255,255,255,.28)}',
            '.wb-clock:hover .wb-grip{opacity:1}',
            '.wb-grip:hover{background:rgba(255,255,255,.5)}',
            '.wb-hide{position:absolute;right:-8px;top:-8px;width:17px;height:17px;padding:0;',
            'border:none;border-radius:50%;background:rgba(0,0,0,.85);color:#fff;',
            'font:400 12px/17px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;',
            'text-align:center;cursor:pointer;opacity:0;transition:opacity .15s,background .15s;',
            'pointer-events:auto}',
            '.wb-clock:hover .wb-hide{opacity:1}',
            '.wb-hide:hover{background:#e5484d}'
        ].join('');

        pill = document.createElement('div');
        pill.className = 'wb-clock';
        pill.title = '拖动可移动 · 左下角手柄缩放 · × 关闭（可在刷新面板重新显示）';
        pill.style.fontSize = cfg.font + 'px';

        timeEl = document.createElement('span');
        timeEl.className = 'wb-time';
        timeEl.textContent = fmt(new Date());

        grip = document.createElement('div');
        grip.className = 'wb-grip';
        grip.title = '拖动缩放';

        hideBtn = document.createElement('button');
        hideBtn.className = 'wb-hide';
        hideBtn.type = 'button';
        hideBtn.title = '关闭时钟（可在刷新设置面板点「显示时间」重新打开）';
        hideBtn.textContent = '×';

        pill.appendChild(grip);
        pill.appendChild(timeEl);
        pill.appendChild(hideBtn);

        shadow.appendChild(style);
        shadow.appendChild(pill);

        hideBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            hide();
        });
        grip.addEventListener('pointerdown', onGripDown);
        pill.addEventListener('pointerdown', onPillDown);

        // 防止拖动结束时浏览器把拖动当成点击
        pill.addEventListener('dragstart', function (e) { e.preventDefault(); });

        (document.body || document.documentElement).appendChild(host);

        document.addEventListener('visibilitychange', function () {
            if (visible && timeEl && document.visibilityState === 'visible') {
                timeEl.textContent = fmt(new Date());
            }
        });

        window.addEventListener('resize', function () {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(function () {
                setPos(cfg.dx, cfg.dy);
                syncOffset();
            }, 120);
        });
    }

    // ---------- 显示 / 隐藏 ----------
    // 注意：host 的 cssText 里有 all:initial !important，普通 style.display 赋值会被它压过，
    // 因此显示/隐藏必须用 setProperty(..., 'important') 才能生效。
    function show(persist) {
        if (!host || !pill) return;
        host.style.setProperty('display', 'block', 'important');
        visible = true;
        cfg.visible = true;
        applyFont();
        setPos(cfg.dx, cfg.dy);
        startTimer();
        syncOffset();                                  // 同步测量（后台标签页 rAF 不可靠）
        requestAnimationFrame(function () { setPos(cfg.dx, cfg.dy); syncOffset(); });
        setTimeout(function () { setPos(cfg.dx, cfg.dy); syncOffset(); }, 120);
        if (persist !== false) writeVisible(true);
        emitState();
    }

    function hide(persist, silent) {
        if (host) host.style.setProperty('display', 'none', 'important');
        visible = false;
        cfg.visible = false;
        stopTimer();
        syncOffset();
        if (persist !== false) writeVisible(false);
        emitState();
        if (!silent) pageToast('时钟已隐藏 · 刷新设置面板里可重新显示');
    }

    function toggle() {
        if (visible) hide();
        else show();
    }

    // 通知刷新设置面板等旁路 UI 同步按钮文案
    function emitState() {
        try {
            document.dispatchEvent(new CustomEvent('wb-clock-state'));
        } catch (e) {}
    }

    // 隐藏提示需要独立于 host 显示
    function pageToast(msg) {
        try {
            var t = document.createElement('div');
            t.textContent = msg;
            t.style.cssText = [
                'position:fixed', 'right:12px', 'bottom:12px', 'z-index:2147483647',
                'padding:9px 14px', 'border-radius:8px', 'background:rgba(0,0,0,.86)',
                'color:#fff', 'font-size:12px', 'line-height:1.5', 'pointer-events:none',
                'opacity:0', 'transition:opacity .25s',
                'font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif'
            ].join(';');
            (document.body || document.documentElement).appendChild(t);
            void t.offsetWidth;                 // 强制回流，确保过渡生效（不依赖 rAF）
            t.style.opacity = '1';
            setTimeout(function () {
                t.style.opacity = '0';
                setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 300);
            }, 2600);
        } catch (e) {}
    }

    // ---------- 拖拽移动位置 ----------
    function onPillDown(e) {
        if (e.target === grip || e.target === hideBtn) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        dragState = { x: e.clientX, y: e.clientY, dx: cfg.dx, dy: cfg.dy, moved: false };
        pill.classList.add('dragging');
        window.addEventListener('pointermove', onPillMove, true);
        window.addEventListener('pointerup', onPillUp, true);
        window.addEventListener('pointercancel', onPillUp, true);
        if (document.body) document.body.style.userSelect = 'none';
    }

    function onPillMove(e) {
        if (!dragState) return;
        var mx = e.clientX - dragState.x;
        var my = e.clientY - dragState.y;
        if (!dragState.moved && Math.abs(mx) < 3 && Math.abs(my) < 3) return;
        if (!dragState.moved) dragState.moved = true;
        setPos(dragState.dx - mx, dragState.dy - my);
        syncOffset();
    }

    function onPillUp() {
        if (!dragState) return;
        var moved = dragState.moved;
        dragState = null;
        pill.classList.remove('dragging');
        window.removeEventListener('pointermove', onPillMove, true);
        window.removeEventListener('pointerup', onPillUp, true);
        window.removeEventListener('pointercancel', onPillUp, true);
        if (document.body) document.body.style.userSelect = '';
        if (moved) {
            syncOffset();
            saveCfg();
        }
    }

    // ---------- 拖拽缩放（往左上拖变大） ----------
    function onGripDown(e) {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        resizeState = { x: e.clientX, y: e.clientY, font: cfg.font };
        window.addEventListener('pointermove', onGripMove, true);
        window.addEventListener('pointerup', onGripUp, true);
        window.addEventListener('pointercancel', onGripUp, true);
        if (document.body) document.body.style.userSelect = 'none';
    }

    function onGripMove(e) {
        if (!resizeState) return;
        var dx = resizeState.x - e.clientX;
        var dy = resizeState.y - e.clientY;
        var next = clampFont(resizeState.font + (dx + dy) * 0.6);
        if (next !== cfg.font) {
            cfg.font = next;
            pill.style.fontSize = next + 'px';
            setPos(cfg.dx, cfg.dy);         // 尺寸变化后重新收进视口
            syncOffset();
        }
    }

    function onGripUp() {
        if (!resizeState) return;
        resizeState = null;
        window.removeEventListener('pointermove', onGripMove, true);
        window.removeEventListener('pointerup', onGripUp, true);
        window.removeEventListener('pointercancel', onGripUp, true);
        if (document.body) document.body.style.userSelect = '';
        saveCfg();
    }

    // ---------- 其他标签页改了字号 / 位置时同步过来（显示状态按页面隔离，不参与同步） ----------
    function watchStorage() {
        try {
            chrome.storage.onChanged.addListener(function (changes, area) {
                if (area !== 'local' || !changes[STORE_KEY]) return;
                var v = changes[STORE_KEY].newValue || {};
                if (typeof v.font === 'number' && !resizeState) {
                    cfg.font = clampFont(v.font);
                    if (pill) {
                        pill.style.fontSize = cfg.font + 'px';
                        setPos(cfg.dx, cfg.dy);
                        syncOffset();
                    }
                }
                if (typeof v.dx === 'number' && typeof v.dy === 'number' && !dragState) {
                    setPos(v.dx, v.dy);
                    syncOffset();
                }
            });
        } catch (e) {}
    }

    // ---------- 右键菜单：显示 / 隐藏当前页时钟 ----------
    function watchMessage() {
        try {
            chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
                if (!msg || msg.action !== 'clockToggle') return;
                if (!host) { sendResponse({ ok: false }); return; }
                toggle();
                sendResponse({ ok: true, visible: visible });
            });
        } catch (e) {}
    }

    // ---------- 启动 ----------
    function init() {
        if (!document.body) { setTimeout(init, 200); return; }
        build();
        watchStorage();
        watchMessage();

        // 提供给 content-autorefresh 的「显示时间 / 隐藏时间」按钮调用
        window.__wbClock = {
            show: function () { show(); },
            hide: function () { hide(); },
            toggle: toggle,
            isVisible: function () { return visible; }
        };

        loadCfg().then(function () {
            applyFont();
            cfg.visible = readVisible();        // 仅当前标签页 + 当前路径的开关
            if (cfg.visible) show(false);       // 本页之前点过「显示时间」→ 继续显示
            else { syncOffset(); emitState(); } // 默认不显示
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
