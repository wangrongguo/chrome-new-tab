/*
 * 自动刷新 content script
 * 作用域：普通网页（<all_urls>），不作用于扩展页 / 系统页 / iframe。
 * 功能：注入右下角开关按钮 + 右上角「仅本页」自动刷新标记，整页定时重载（默认 5 分钟），
 *       打开本设置时跳过、标签页切后台时暂停。
 *
 * 状态隔离（本次优化）：
 *   - 默认关闭，不刷新；
 *   - 配置存 sessionStorage，按「当前标签页 + 当前路径」隔离，勾选仅对当前页面生效，
 *     其他已打开的网页（包括同 URL 的其他标签）互不影响；
 *   - 页面重载后状态保留（sessionStorage 不随 reload 清空），关闭标签页即失效。
 */
(function () {
    'use strict';

    // 仅作用于顶层框架
    if (window !== window.top) return;
    // 不作用于扩展页 / 浏览器系统页
    var proto = location.protocol;
    if (proto === 'chrome-extension:' || proto === 'chrome:' || proto === 'edge:' || proto === 'about:') return;

    var DEFAULTS = { enabled: false, interval: 300000 };   // 默认不刷新
    var VALID_INTERVALS = [60000, 300000, 600000, 1800000];

    // 仅当前标签页 + 当前路径：sessionStorage 本身按标签页隔离，key 再带上路径区分同标签内不同页面
    var PAGE = location.pathname + location.search;
    var SS_CFG = 'wbArCfg:' + PAGE;
    var SS_LAST = 'wbArLastTime:' + PAGE;
    var SS_REFRESH = 'wbArRefreshedAt:' + PAGE;
    var MODAL_IDS = ['wb-ar-settings'];

    // ---------- 工具 ----------
    function $(id) { return document.getElementById(id); }

    function isAnyModalOpen() {
        return MODAL_IDS.some(function (id) {
            var el = $(id);
            if (!el) return false;
            return getComputedStyle(el).display !== 'none';
        });
    }

    function fmtClock(ts) {
        var d = new Date(ts);
        function p(n) { return (n < 10 ? '0' : '') + n; }
        return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }

    function intervalLabel(ms) {
        if (ms >= 60000 && ms % 60000 === 0) return (ms / 60000) + ' 分钟';
        return Math.round(ms / 1000) + ' 秒';
    }

    // ---------- 注入样式 ----------
    function injectStyles() {
        if ($('wb-ar-style')) return;
        var css = [
            '.wb-ar-root{position:fixed;right:12px;bottom:calc(12px + var(--wb-clock-offset,0px));z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;}',
            '.wb-ar-btn{width:38px;height:38px;border-radius:50%;border:none;background:rgba(0,0,0,.6);color:#fff;cursor:pointer;font-size:18px;line-height:38px;text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.35);}',
            '.wb-ar-btn:hover{background:rgba(0,0,0,.8);}',
            '.wb-ar-btn.on{background:rgba(46,160,67,.92);box-shadow:0 2px 10px rgba(46,160,67,.45);}',
            '.wb-ar-btn.on:hover{background:rgba(46,160,67,1);}',
            '.wb-ar-status{margin-top:8px;padding:4px 8px;border-radius:8px;background:rgba(0,0,0,.55);color:#fff;font-size:11px;text-align:center;}',
            '.wb-ar-badge{position:fixed;right:12px;top:12px;z-index:2147483647;padding:6px 12px;border-radius:20px;background:rgba(0,0,0,.55);color:#fff;font-size:12px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;}',
            '.wb-ar-badge::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:#2ea043;margin-right:6px;vertical-align:1px;}',
            '.wb-ar-badge.paused::before{background:#e0a030;}',
            '.wb-ar-panel{position:fixed;right:12px;bottom:calc(58px + var(--wb-clock-offset,0px));z-index:2147483647;width:250px;padding:16px;background:#fff;color:#222;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.3);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;}',
            '.wb-ar-panel h3{margin:0 0 12px;font-size:14px;}',
            '.wb-ar-panel label{display:flex;align-items:center;gap:8px;margin:10px 0;cursor:pointer;font-size:13px;white-space:nowrap;}',
            '.wb-ar-panel select{width:100%;padding:6px;border-radius:6px;border:1px solid #ccc;font-size:13px;}',
            '.wb-ar-panel p{font-size:11px;color:#888;line-height:1.6;margin:10px 0 0;}',
            '.wb-ar-panel p b{color:#2ea043;}',
            '.wb-ar-scope{font-size:11px;color:#666;margin-top:8px;word-break:break-all;}',
            '.wb-ar-hide-btn{width:100%;margin-top:12px;padding:7px 0;border:1px solid #ddd;background:#fff;color:#666;border-radius:6px;font-size:12px;cursor:pointer;font-family:inherit;}',
            '.wb-ar-hide-btn:hover{background:#f5f5f5;color:#333;border-color:#bbb;}',
            '.wb-ar-actions{display:flex;gap:8px;margin-top:12px;}',
            '.wb-ar-actions .wb-ar-hide-btn{width:auto;flex:1;margin-top:0;}',
            '.wb-ar-toast{position:fixed;left:50%;top:20px;transform:translateX(-50%);z-index:2147483647;padding:8px 16px;border-radius:20px;background:rgba(46,160,67,.92);color:#fff;font-size:13px;opacity:0;transition:opacity .3s;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;}',
            '.wb-ar-toast.show{opacity:1;}'
        ].join('');
        var style = document.createElement('style');
        style.id = 'wb-ar-style';
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
    }

    // ---------- 注入 UI ----------
    var root, btn, status, badge, panel, enabledEl, intervalEl, clockBtn;
    function buildUI() {
        injectStyles();

        root = document.createElement('div');
        root.className = 'wb-ar-root';
        root.id = 'wb-ar-root';

        btn = document.createElement('button');
        btn.className = 'wb-ar-btn';
        btn.title = '自动刷新设置（仅当前页面）';
        btn.textContent = '↻';
        root.appendChild(btn);

        status = document.createElement('div');
        status.className = 'wb-ar-status';
        status.style.display = 'none';
        root.appendChild(status);

        document.body.appendChild(root);

        badge = document.createElement('div');
        badge.className = 'wb-ar-badge';
        badge.id = 'wb-ar-badge';
        badge.style.display = 'none';
        document.body.appendChild(badge);

        panel = document.createElement('div');
        panel.className = 'wb-ar-panel';
        panel.id = 'wb-ar-settings';
        panel.style.display = 'none';
        panel.innerHTML =
            '<h3>自动刷新设置</h3>' +
            '<label><input type="checkbox" id="wb-ar-enabled"> 启用整页自动刷新</label>' +
            '<label>刷新间隔 <select id="wb-ar-interval">' +
            '<option value="60000">1 分钟</option>' +
            '<option value="300000">5 分钟</option>' +
            '<option value="600000">10 分钟</option>' +
            '<option value="1800000">30 分钟</option>' +
            '</select></label>' +
            '<p><b>仅当前页面生效</b>：默认关闭；勾选后只刷新本页，其他已打开的网页（含同一网址的其他标签）互不影响。页面重载后保持，关闭标签页即失效。</p>' +
            '<div class="wb-ar-scope">当前页面：' + location.host + location.pathname + '</div>' +
            '<div class="wb-ar-actions">' +
            '<button type="button" id="wb-ar-clock-btn" class="wb-ar-hide-btn" title="在右下角显示 24 小时制时间">显示时间</button>' +
            '<button type="button" id="wb-ar-hide-once" class="wb-ar-hide-btn" title="隐藏悬浮按钮与右上角标记，本次刷新后恢复">本次不显示</button>' +
            '</div>';
        document.body.appendChild(panel);

        enabledEl = panel.querySelector('#wb-ar-enabled');
        intervalEl = panel.querySelector('#wb-ar-interval');

        btn.addEventListener('click', function () {
            panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
            if (panel.style.display === 'block') syncClockBtn();
        });
        enabledEl.addEventListener('change', function () {
            cfg.enabled = enabledEl.checked;
            saveConfig();
            applyAndStart();
        });
        intervalEl.addEventListener('change', function () {
            cfg.interval = parseInt(intervalEl.value, 10);
            saveConfig();
            if (cfg.enabled) {
                scheduleNextReload(cfg);
                updateBadge('on', cfg.interval);
            }
        });

        // 「本次不显示」：只隐藏本次加载的面板/按钮/标记，不写存储，刷新后由脚本重新渲染
        var hideOnceBtn = panel.querySelector('#wb-ar-hide-once');
        if (hideOnceBtn) hideOnceBtn.addEventListener('click', hideForThisLoad);

        // 「显示时间 / 隐藏时间」：控制右下角时钟，与自动刷新互不影响（关掉刷新按钮时钟照样显示）
        clockBtn = panel.querySelector('#wb-ar-clock-btn');
        if (clockBtn) {
            clockBtn.addEventListener('click', function () {
                if (!window.__wbClock) {
                    showToast('时钟未就绪，请刷新页面后重试');
                    return;
                }
                window.__wbClock.toggle();
                syncClockBtn();
            });
        }
        document.addEventListener('wb-clock-state', syncClockBtn);
        syncClockBtn();
    }

    // 时钟按钮文案跟随时钟真实状态（时钟上的 ×、右键菜单也会改状态）
    function syncClockBtn() {
        if (!clockBtn) return;
        var on = !!(window.__wbClock && window.__wbClock.isVisible());
        clockBtn.textContent = on ? '隐藏时间' : '显示时间';
        clockBtn.title = on
            ? '关闭本网页的时钟（只影响当前网页）'
            : '仅在当前网页显示 24 小时制时间（其他网页不受影响）';
    }

    // ---------- 本次不显示（内存标志，刷新即失效） ----------
    var hiddenThisSession = false;

    function hideForThisLoad() {
        hiddenThisSession = true;
        if (panel) panel.style.display = 'none';
        if (root) root.style.display = 'none';
        if (badge) badge.style.display = 'none';
        if (status) status.style.display = 'none';
        // 自动刷新计时器保持运行：仍在后台按间隔重载，重载后脚本重新渲染
        showToast('已隐藏，刷新页面后重新出现');
    }

    // ---------- 配置（sessionStorage，按标签页 + 路径隔离；默认关闭） ----------
    var cfg = { enabled: DEFAULTS.enabled, interval: DEFAULTS.interval };
    var lastRefreshTime = 0;
    var hasRefreshed = false;

    function readCfg() {
        var out = { enabled: DEFAULTS.enabled, interval: DEFAULTS.interval };
        try {
            var raw = sessionStorage.getItem(SS_CFG);
            if (raw) {
                var v = JSON.parse(raw);
                if (v && typeof v.enabled === 'boolean') out.enabled = v.enabled;
                if (v && typeof v.interval === 'number') out.interval = v.interval;
            }
        } catch (e) {}
        if (VALID_INTERVALS.indexOf(out.interval) < 0) out.interval = DEFAULTS.interval;
        return out;
    }

    function saveConfig() {
        try {
            sessionStorage.setItem(SS_CFG, JSON.stringify({ enabled: cfg.enabled, interval: cfg.interval }));
        } catch (e) {}
    }

    // ---------- 刷新调度 ----------
    var timer = null;
    function scheduleNextReload(c) {
        if (timer) clearTimeout(timer);
        var wait = c._retry || c.interval;
        timer = setTimeout(function () {
            if (document.visibilityState !== 'visible') {
                updateBadge('paused-bg', c.interval);
                scheduleNextReload(Object.assign({}, c, { _retry: 30000 }));
                return;
            }
            if (isAnyModalOpen()) {
                updateBadge('paused-modal', c.interval);
                timer = setTimeout(function () { scheduleNextReload(c); }, 10000);
                return;
            }
            try { sessionStorage.setItem(SS_REFRESH, String(Date.now())); } catch (e) {}
            location.reload();
        }, wait);
    }

    // ---------- 显示（右上角「仅本页」标记，与其他页面区分） ----------
    function updateButtonState() {
        if (!btn) return;
        if (cfg.enabled) {
            btn.classList.add('on');
            btn.title = '自动刷新：已开启（仅本页）';
        } else {
            btn.classList.remove('on');
            btn.title = '自动刷新：未开启（仅对本页生效）';
        }
    }

    function updateBadge(state, ms) {
        if (hiddenThisSession) return;
        if (!badge) return;
        if (state === 'off') {
            badge.style.display = 'none';
            badge.className = 'wb-ar-badge';
            if (status) status.style.display = 'none';
            return;
        }
        badge.style.display = 'block';
        if (state === 'paused-modal') {
            badge.className = 'wb-ar-badge paused';
            badge.textContent = '仅本页 · 暂停（设置打开）';
        } else if (state === 'paused-bg') {
            badge.className = 'wb-ar-badge paused';
            badge.textContent = '仅本页 · 暂停（后台）';
        } else {
            badge.className = 'wb-ar-badge';
            badge.textContent = hasRefreshed
                ? ('仅本页 · 上次刷新 ' + fmtClock(lastRefreshTime))
                : '仅本页 · 自动刷新已开启';
        }
        if (status) {
            status.style.display = cfg.enabled ? 'block' : 'none';
            status.textContent = cfg.enabled ? ('开（' + intervalLabel(ms) + '）') : '已关闭';
        }
    }

    function applyAndStart() {
        if (timer) { clearTimeout(timer); timer = null; }
        if (enabledEl) enabledEl.checked = cfg.enabled;
        if (intervalEl) intervalEl.value = String(cfg.interval);
        updateButtonState();
        if (cfg.enabled) {
            scheduleNextReload(cfg);
            updateBadge('on', cfg.interval);
        } else {
            updateBadge('off');
        }
    }

    function showToast(msg) {
        var t = document.createElement('div');
        t.className = 'wb-ar-toast';
        t.textContent = msg;
        document.body.appendChild(t);
        requestAnimationFrame(function () { t.classList.add('show'); });
        setTimeout(function () {
            t.classList.remove('show');
            setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 400);
        }, 3000);
    }

    // ---------- 启动 ----------
    function init() {
        if (!document.body) { setTimeout(init, 200); return; }
        cfg = readCfg();          // 读取「当前标签页 + 当前路径」的独立配置（无则默认关闭）
        buildUI();

        // 上次刷新时间（sessionStorage，按标签页 + 路径隔离，重载后依然准确）
        try { lastRefreshTime = parseInt(sessionStorage.getItem(SS_LAST) || '0', 10); } catch (e) {}
        try {
            var at = sessionStorage.getItem(SS_REFRESH);
            if (at) {
                lastRefreshTime = parseInt(at, 10);
                hasRefreshed = true;
                showToast('页面已自动刷新 ' + fmtClock(lastRefreshTime));
                sessionStorage.removeItem(SS_REFRESH);
            }
        } catch (e2) {}
        if (hasRefreshed && lastRefreshTime) {
            try { sessionStorage.setItem(SS_LAST, String(lastRefreshTime)); } catch (e3) {}
        }

        applyAndStart();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
