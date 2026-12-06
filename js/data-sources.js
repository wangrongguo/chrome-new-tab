/**
 * data-sources.js — 新标签页的外部数据源层
 *
 * 职责：把「网络请求 + 字段归一化 + 超时重试 + 本地缓存」收敛到一个模块，
 * 让 main.js 只关心渲染，不再各自拼 URL、各自判 code、各自吞异常。
 *
 * 天气：和风天气 7 天预报
 *   - 主域名 api.qweather.com（官方现行域名），devapi.qweather.com 作为降级
 *   - Key 从 chrome.storage.local.weatherApiKey 读取，未配置时用内置默认值
 *   - 城市从 chrome.storage.local.weatherLocation 读取，默认北京 101010100
 *   - 结果写入 weatherCache，网络失败时页面可先用缓存渲染
 *
 * 热榜：uapis 聚合热榜为主源（微博/百度/B站/抖音/少数派/历史）
 *   - 主源失败时，微博、抖音可降级到今日热榜 codelife
 *   - 全部失败时回落到本地缓存（最长 3 天），并标记 stale
 */

const WEATHER_KEY_STORAGE = 'weatherApiKey';
const WEATHER_LOCATION_STORAGE = 'weatherLocation';
const WEATHER_CACHE_STORAGE = 'weatherCache';
const HOT_CACHE_PREFIX = 'hotCache:';

// 默认值：内置 Key 仅用于开箱即用，可在 chrome.storage.local 覆盖
const DEFAULT_WEATHER_KEY = '8edfca07f6ee4946be6620bbdf90dd1e';
const DEFAULT_WEATHER_LOCATION = '101010100';

const WEATHER_HOSTS = ['https://api.qweather.com', 'https://devapi.qweather.com'];
const WEATHER_TIMEOUT = 8000;

const HOT_API_BASE = 'https://uapis.cn/api/v1/misc/hotboard';
const CODELIFE_API_BASE = 'https://api.codelife.cc/api/top/list';
const HOT_TIMEOUT = 8000;

const HOT_CACHE_MAX_AGE = 3 * 24 * 60 * 60 * 1000; // 缓存最多可用 3 天

/**
 * 热榜栏目定义（顺序必须与 index.html 中 data-count 一致）
 * codelifeId 为该源的今日热榜 ID，仅填写已实测可用的源，没有则只能依赖缓存兜底
 */
export const HOT_SOURCES = [
    { key: 'weibo',    name: '微博',         codelifeId: 'KqndgxeLl9' },
    { key: 'baidu',    name: '百度',         codelifeId: null },
    { key: 'bilibili', name: 'B站',          codelifeId: null },
    { key: 'douyin',   name: '抖音',         codelifeId: 'DpQvNABoNE' },
    { key: 'sspai',    name: '少数派',       codelifeId: null },
    { key: 'history',  name: '历史上的今天', codelifeId: null }
];

// ==============================
// 存储
// ==============================

function hasStorage() {
    try {
        return typeof chrome !== 'undefined' && !!chrome.storage && !!chrome.storage.local;
    } catch (e) {
        return false;
    }
}

async function storageGet(keys) {
    if (!hasStorage()) return {};
    try {
        const res = await chrome.storage.local.get(keys);
        return res || {};
    } catch (e) {
        return {};
    }
}

async function storageSet(items) {
    if (!hasStorage()) return false;
    try {
        await chrome.storage.local.set(items);
        return true;
    } catch (e) {
        return false;
    }
}

// ==============================
// 网络
// ==============================

/**
 * 带超时的 JSON 请求（超时会真正 abort，不会留下悬挂连接）
 * @param {string} url
 * @param {number} timeout 毫秒
 * @returns {Promise<any>}
 */
async function fetchJson(url, timeout) {
    const hasAbort = typeof AbortController !== 'undefined';
    const controller = hasAbort ? new AbortController() : null;
    const timer = setTimeout(() => {
        if (controller) controller.abort();
    }, timeout);

    try {
        const res = await fetch(url, {
            cache: 'no-cache',
            signal: controller ? controller.signal : undefined
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 失败后等待 800ms 重试一次，共 attempts 次
 */
async function fetchJsonWithRetry(url, timeout, attempts = 2) {
    let lastError;
    for (let i = 0; i < attempts; i++) {
        try {
            return await fetchJson(url, timeout);
        } catch (err) {
            lastError = err;
            if (i < attempts - 1) {
                await new Promise(resolve => setTimeout(resolve, 800));
            }
        }
    }
    throw lastError || new Error('请求失败');
}

function cleanText(value) {
    return typeof value === 'string' ? value.replace(/`/g, '').trim() : '';
}

function cleanUrl(value) {
    return cleanText(value);
}

// ==============================
// 天气
// ==============================

function pickDaily(day) {
    return {
        fxDate: cleanText(day.fxDate),
        textDay: cleanText(day.textDay),
        textNight: cleanText(day.textNight),
        tempMax: day.tempMax,
        tempMin: day.tempMin,
        humidity: day.humidity,
        windDirDay: cleanText(day.windDirDay),
        windScaleDay: day.windScaleDay
    };
}

function normalizeWeather(data) {
    const daily = Array.isArray(data && data.daily) ? data.daily : [];
    if (daily.length < 2) throw new Error('天气数据不完整');
    return {
        today: pickDaily(daily[0]),
        tomorrow: pickDaily(daily[1]),
        updateTime: cleanText(data.updateTime),
        fxLink: cleanText(data.fxLink),
        fetchedAt: Date.now()
    };
}

/**
 * 拉取今明两天天气，成功时顺带写入缓存；全部域名失败则抛错
 * @param {{ timeout?: number }} [options]
 */
export async function getWeather(options = {}) {
    const cfg = await storageGet([WEATHER_KEY_STORAGE, WEATHER_LOCATION_STORAGE]);
    const key = cleanText(cfg[WEATHER_KEY_STORAGE]) || DEFAULT_WEATHER_KEY;
    const location = cleanText(cfg[WEATHER_LOCATION_STORAGE]) || DEFAULT_WEATHER_LOCATION;
    const timeout = options.timeout || WEATHER_TIMEOUT;

    const errors = [];
    for (const host of WEATHER_HOSTS) {
        const url = `${host}/v7/weather/7d?location=${encodeURIComponent(location)}&key=${encodeURIComponent(key)}`;
        try {
            const data = await fetchJsonWithRetry(url, timeout);
            if (String(data && data.code) !== '200') {
                throw new Error(`接口返回 code=${data && data.code}`);
            }
            const weather = normalizeWeather(data);
            weather.host = host;
            weather.location = location;
            await storageSet({ [WEATHER_CACHE_STORAGE]: weather });
            return weather;
        } catch (err) {
            errors.push(`${host.replace('https://', '')}: ${err.message}`);
        }
    }
    throw new Error(`天气接口不可用（${errors.join('；')}）`);
}

/**
 * 读取天气缓存
 * @param {number} [maxAge] 允许的最大缓存年龄（毫秒），不传则不限制
 */
export async function getCachedWeather(maxAge) {
    const res = await storageGet(WEATHER_CACHE_STORAGE);
    const cache = res[WEATHER_CACHE_STORAGE];
    if (!cache || !cache.today) return null;
    if (maxAge && Date.now() - (cache.fetchedAt || 0) > maxAge) return null;
    return cache;
}

// ==============================
// 热榜
// ==============================

function normalizeUapis(json) {
    const list = Array.isArray(json && json.list) ? json.list : [];
    return list
        .map(item => ({
            title: cleanText(item.title),
            url: cleanUrl(item.url),
            hot: cleanText(item.hot_value || item.hot)
        }))
        .filter(item => item.title);
}

function normalizeCodelife(json) {
    const list = Array.isArray(json && json.data) ? json.data : [];
    return list
        .map(item => ({
            title: cleanText(item.title),
            url: cleanUrl(item.link),
            hot: cleanText(item.hotValue)
        }))
        .filter(item => item.title);
}

function cacheKeyOf(sourceKey) {
    return HOT_CACHE_PREFIX + sourceKey;
}

async function readHotCache(sourceKey) {
    const key = cacheKeyOf(sourceKey);
    const res = await storageGet(key);
    const cache = res[key];
    if (!cache || !Array.isArray(cache.list) || cache.list.length === 0) return null;
    if (Date.now() - (cache.savedAt || 0) > HOT_CACHE_MAX_AGE) return null;
    return cache;
}

async function writeHotCache(sourceKey, list) {
    const key = cacheKeyOf(sourceKey);
    await storageSet({ [key]: { list, savedAt: Date.now() } });
}

/**
 * 取某个热榜栏目的列表
 * @param {number} index HOT_SOURCES 下标
 * @returns {Promise<{ list: Array, origin: 'network'|'codelife'|'cache', stale: boolean, updatedAt: number, error?: string }>}
 */
export async function getHotList(index) {
    const source = HOT_SOURCES[index];
    if (!source) throw new Error(`未知的热榜栏目下标：${index}`);

    const errors = [];

    // 1) 主源
    try {
        const json = await fetchJsonWithRetry(`${HOT_API_BASE}?type=${encodeURIComponent(source.key)}`, HOT_TIMEOUT);
        const list = normalizeUapis(json);
        if (list.length === 0) throw new Error('返回数据为空');
        await writeHotCache(source.key, list);
        return { list, origin: 'network', stale: false, updatedAt: Date.now() };
    } catch (err) {
        errors.push(`uapis: ${err.message}`);
    }

    // 2) 降级源（仅部分栏目有）
    if (source.codelifeId) {
        try {
            const url = `${CODELIFE_API_BASE}?lang=cn&id=${encodeURIComponent(source.codelifeId)}`;
            const json = await fetchJsonWithRetry(url, HOT_TIMEOUT);
            const list = normalizeCodelife(json);
            if (list.length === 0) throw new Error('返回数据为空');
            await writeHotCache(source.key, list);
            return { list, origin: 'codelife', stale: true, updatedAt: Date.now() };
        } catch (err) {
            errors.push(`codelife: ${err.message}`);
        }
    }

    // 3) 本地缓存
    const cache = await readHotCache(source.key);
    if (cache) {
        return {
            list: cache.list,
            origin: 'cache',
            stale: true,
            updatedAt: cache.savedAt,
            error: errors.join('；')
        };
    }

    throw new Error(`获取${source.name}热榜失败（${errors.join('；')}）`);
}
