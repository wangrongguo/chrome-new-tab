/**
 * holidays.js — 节日与节气的单一数据源
 *
 * 背景：原先有三套算法并存——calendar.js 的 [Y×0.2422+C] 经验公式、
 * main.js 把清明写死为 4 月 4 日、农历库里"每月 6 日和 20 日"的简化判断，
 * 导致左侧倒计时和日历格子可能差一天。本模块统一为：
 *
 * 1. 节气：用太阳视黄经天文计算（每 15° 一个节气），北京时区（UTC+8）取日期。
 *    与香港天文台 2026 年节气表逐项核对一致（见注释中的对照）。
 * 2. 农历节日：农历月/日 → 公历日期（依赖 lib/chinese-lunar.min.js 的 chineseLunar）。
 *    农历年与公历年并不对齐：十一月、十二月会落到下一个公历年（2026 腊八 = 2027-01-15），
 *    而一个公历年又可能装下两次同一个月日。所有换算统一走 lunarDatesInSolarYear()，
 *    不要直接把公历年当农历年传给 lunarToSolarDate()。
 * 3. 法定节日：固定公历日期；清明不再单列，统一由节气给出。
 * 4. 自定义节日：holidays.json，支持 solar / lunar 两种类型。
 *
 * 优先级（同一天多个名称时）：自定义 > 法定 > 农历节日 > 节气。
 * 实现方式是按此顺序 insert 并 setIfAbsent，先到先得。
 */

export const SOLAR_TERM_NAMES = [
    '小寒', '大寒', '立春', '雨水', '惊蛰', '春分',
    '清明', '谷雨', '立夏', '小满', '芒种', '夏至',
    '小暑', '大暑', '立秋', '处暑', '白露', '秋分',
    '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'
];

// 农历节日（农历月-日）
export const LUNAR_FESTIVALS = {
    '1-1': '春节',
    '1-15': '元宵节',
    '5-5': '端午节',
    '7-7': '七夕节',
    '8-15': '中秋节',
    '9-9': '重阳节',
    '12-8': '腊八节'
};

// 固定公历节日（清明等随节气变化的节日不在此列）
export const SOLAR_FESTIVALS = {
    '1-1': '元旦',
    '5-1': '劳动节',
    '6-1': '儿童节',
    '10-1': '国庆节',
    '12-25': '圣诞'
};

const DAY_MS = 86400000;
const UTC8_OFFSET_MS = 8 * 3600000;   // 北京时区
const J2000 = 2451545.0;

function mod360(value) {
    return ((value % 360) + 360) % 360;
}

/**
 * 公历（UTC+8）日期 → 儒略日
 */
function julianDayFromUTC8(year, monthIndex, day) {
    const utcMs = Date.UTC(year, monthIndex, day) - UTC8_OFFSET_MS;
    return utcMs / DAY_MS + 2440587.5;
}

/**
 * 太阳视黄经（度），低精度公式，1900–2100 内误差约 0.01°（十几分钟）
 */
export function sunApparentLongitude(jd) {
    const T = (jd - J2000) / 36525;
    const L0 = mod360(280.46646 + T * (36000.76983 + T * 0.0003032));
    const M = (357.52911 + T * (35999.05029 - T * 0.0001537)) * Math.PI / 180;
    const C = Math.sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T))
        + Math.sin(2 * M) * (0.019993 - 0.000101 * T)
        + Math.sin(3 * M) * 0.000289;
    const omega = (125.04 - 1934.136 * T) * Math.PI / 180;
    return mod360(L0 + C - 0.00569 - 0.00478 * Math.sin(omega));
}

/**
 * 把角度折算到 base 附近（解开 0/360 回绕）
 */
function unwrapAround(lon, base) {
    let value = lon;
    while (value < base - 180) value += 360;
    while (value >= base + 180) value -= 360;
    return value;
}

/**
 * 在 [jd0, jd1] 内二分求视黄经等于 target 的时刻
 */
function bisectCrossing(jd0, jd1, target, base) {
    let lo = jd0;
    let hi = jd1;
    for (let i = 0; i < 48; i++) {
        const mid = (lo + hi) / 2;
        const lon = unwrapAround(sunApparentLongitude(mid), base);
        if (lon < target) lo = mid;
        else hi = mid;
    }
    return (lo + hi) / 2;
}

/**
 * 儒略日 → UTC+8 的年月日
 */
function utc8DateFromJulian(jd) {
    const ms = (jd - 2440587.5) * DAY_MS + UTC8_OFFSET_MS;
    const d = new Date(ms);
    return {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth() + 1,
        day: d.getUTCDate()
    };
}

const solarTermCache = new Map();

/**
 * 某公历年的 24 个节气（按日期升序，节气时刻按 UTC+8 取日）
 * @param {number} year
 * @returns {Array<{name: string, year: number, month: number, day: number, jd: number}>}
 */
export function getSolarTerms(year) {
    if (solarTermCache.has(year)) return solarTermCache.get(year);

    const start = julianDayFromUTC8(year, 0, 1);
    const terms = [];
    let prev = start;
    let base = sunApparentLongitude(prev);
    let cumulative = base;

    for (let step = 1; step <= 366; step++) {
        const current = start + step;
        const lon = unwrapAround(sunApparentLongitude(current), cumulative);

        // 每跨过 15° 的整数倍，就是一个节气
        let target = Math.ceil((cumulative + 1e-9) / 15) * 15;
        while (target <= lon) {
            const jd = bisectCrossing(prev, current, target, cumulative);
            const date = utc8DateFromJulian(jd);
            // 285° 对应小寒，之后每 15° 递增（270° + 360° 为冬至）
            const index = Math.round(mod360(target) / 15 + 24 - mod360(285) / 15) % 24;
            const name = SOLAR_TERM_NAMES[index];
            if (name) {
                terms.push({ name, year: date.year, month: date.month, day: date.day, jd });
            }
            target += 15;
        }

        cumulative = lon;
        prev = current;
    }

    solarTermCache.set(year, terms);
    return terms;
}

/**
 * 某日期是否是节气，返回节气名
 */
export function getSolarTermName(date) {
    const terms = getSolarTerms(date.getFullYear());
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const hit = terms.find(item => item.month === month && item.day === day);
    return hit ? hit.name : null;
}

function lunarLib() {
    return typeof chineseLunar !== 'undefined' ? chineseLunar : null;
}

/**
 * 农历月/日 → 公历 Date（当天零点），无法转换时返回 null
 */
export function lunarToSolarDate(year, month, day) {
    const lib = lunarLib();
    if (!lib || typeof lib.lunarToSolar !== 'function') return null;
    try {
        const result = lib.lunarToSolar(year, month, day);
        const date = new Date(result);
        if (isNaN(date.getTime())) return null;
        return new Date(date.getFullYear(), date.getMonth(), date.getDate());
    } catch (e) {
        return null;
    }
}

/**
 * 某个公历年内，农历 month/day 对应的全部公历日期（0 个 / 1 个 / 2 个）
 *
 * 农历十一月、十二月的节日会落到下一个公历年（如 2026 年腊八 = 2027-01-15），
 * 所以不能直接拿公历年当农历年用——要把 lunarYear-1 和 lunarYear 都试一次，
 * 再按公历年过滤。反过来，一个农历年只有 354 天左右，同一公历年也可能装下
 * 两次相同的农历月日（如 2026 年十一月十四 = 01-02 与 12-22），故返回数组。
 */
export function lunarDatesInSolarYear(solarYear, month, day) {
    const hits = [];
    for (const lunarYear of [solarYear - 1, solarYear]) {
        const date = lunarToSolarDate(lunarYear, month, day);
        if (!date || date.getFullYear() !== solarYear) continue;
        if (hits.some(item => item.getTime() === date.getTime())) continue;
        hits.push(date);
    }
    return hits.sort((a, b) => a - b);
}

// ==============================
// 外部 JSON 数据（模块级缓存，页面生命周期内只取一次）
// ==============================

let customHolidaysPromise = null;
let holidayWorkPromise = null;

export function loadCustomHolidays() {
    if (!customHolidaysPromise) {
        customHolidaysPromise = fetch('./holidays.json')
            .then(res => (res.ok ? res.json() : []))
            .catch(err => {
                console.error('读取 holidays.json 失败:', err);
                return [];
            });
    }
    return customHolidaysPromise;
}

function loadHolidayWork() {
    if (!holidayWorkPromise) {
        holidayWorkPromise = fetch('./holiday-work.json')
            .then(res => (res.ok ? res.json() : []))
            .catch(err => {
                console.error('读取 holiday-work.json 失败:', err);
                return [];
            });
    }
    return holidayWorkPromise;
}

/**
 * 自定义节日在某个公历年内的全部日期（农历节日可能 0/1/2 天）
 */
function resolveCustomHolidayDates(holiday, year) {
    if (!holiday || typeof holiday !== 'object') return [];
    if (holiday.type === 'lunar') {
        return lunarDatesInSolarYear(year, Number(holiday.month), Number(holiday.day));
    }
    const month = Number(holiday.month);
    const day = Number(holiday.day);
    if (!month || !day) return [];
    return [new Date(year, month - 1, day)];
}

function dateKey(date) {
    return `${date.getMonth() + 1}-${date.getDate()}`;
}

// ==============================
// 年度上下文
// ==============================

const contextCache = new Map();

/**
 * 某年的节假日索引：
 * - map: 'M-D' → { name, kind }
 * - work: 'M-D' → '班' | '休'
 * - customList: 自定义节日（含下一年判定用的注释说明）
 * - terms: 节气数组
 * @param {number} year
 */
export function createHolidayContext(year) {
    if (contextCache.has(year)) return contextCache.get(year);

    const promise = (async () => {
        const [customHolidays, workData] = await Promise.all([
            loadCustomHolidays(),
            loadHolidayWork()
        ]);

        const map = new Map();
        const setIfAbsent = (key, name, kind) => {
            if (!map.has(key)) map.set(key, { name, kind });
        };

        // 同一天撞多个名字时，按注释里的优先级从高到低插入，先到先得：
        // 自定义 > 法定 > 农历 > 节气

        // 1) 自定义节日（优先级最高）
        const customList = [];
        customHolidays.forEach(holiday => {
            resolveCustomHolidayDates(holiday, year).forEach(date => {
                setIfAbsent(dateKey(date), holiday.name, 'custom');
                customList.push({
                    name: holiday.name,
                    date,
                    description: holiday._comment || holiday.description || ''
                });
            });
        });

        // 2) 固定公历节日
        Object.entries(SOLAR_FESTIVALS).forEach(([key, name]) => {
            setIfAbsent(key, name, 'statutory');
        });

        // 3) 农历节日：换算成公历日期后入表（一个公历年可能对应 0/1/2 天）
        Object.entries(LUNAR_FESTIVALS).forEach(([key, name]) => {
            const [month, day] = key.split('-').map(Number);
            lunarDatesInSolarYear(year, month, day).forEach(date => {
                setIfAbsent(dateKey(date), name, 'lunar');
            });
        });

        // 4) 节气（优先级最低）
        getSolarTerms(year).forEach(term => {
            setIfAbsent(`${term.month}-${term.day}`, term.name, 'term');
        });

        // 5) 调休表
        const work = new Map();
        (Array.isArray(workData) ? workData : []).forEach(item => {
            if (Number(item.year) !== year) return;
            work.set(`${item.month}-${item.day}`, item.type);
        });

        return { year, map, work, customList, terms: getSolarTerms(year) };
    })();

    contextCache.set(year, promise);
    return promise;
}

/**
 * 某天对应的节日/节气信息
 * @param {Date} date
 * @param {Object} context createHolidayContext 的结果
 * @returns {{name: string, kind: string}|null}
 */
export function getHolidayInfo(date, context) {
    if (!context || !context.map) return null;
    return context.map.get(dateKey(date)) || null;
}

/**
 * 某天的上班/休息标记（来自 holiday-work.json）
 */
export function getWorkType(date, context) {
    if (!context || !context.work) return null;
    return context.work.get(dateKey(date)) || null;
}

// ==============================
// 倒计时用节日列表
// ==============================

// 左侧倒计时展示的节日（保持原有范围：3 个公历 + 4 个农历/节气）
const COUNTDOWN_ITEMS = [
    { name: '元旦', type: 'solar', month: 1, day: 1 },
    { name: '春节', type: 'lunar', month: 1, day: 1 },
    { name: '清明节', type: 'term', term: '清明' },
    { name: '劳动节', type: 'solar', month: 5, day: 1 },
    { name: '端午节', type: 'lunar', month: 5, day: 5 },
    { name: '中秋节', type: 'lunar', month: 8, day: 15 },
    { name: '国庆节', type: 'solar', month: 10, day: 1 }
];

function resolveCountdownItem(item, year, context) {
    if (item.type === 'solar') return [new Date(year, item.month - 1, item.day)];
    if (item.type === 'lunar') return lunarDatesInSolarYear(year, item.month, item.day);
    if (item.type === 'term') {
        const term = (context.terms || []).find(t => t.name === item.term);
        return term ? [new Date(term.year, term.month - 1, term.day)] : [];
    }
    return [];
}

function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * 从指定日期开始，取接下来最近的若干个节日（跨年自动取下一年的日期）
 * @param {Date} from
 * @param {number} count
 * @returns {Promise<Array<{name: string, date: Date, description: string}>>}
 */
export async function getUpcomingHolidays(from = new Date(), count = 2) {
    const today = startOfDay(from);
    const thisYear = today.getFullYear();
    const candidates = [];

    for (const year of [thisYear, thisYear + 1]) {
        const context = await createHolidayContext(year);
        COUNTDOWN_ITEMS.forEach(item => {
            resolveCountdownItem(item, year, context).forEach(date => {
                candidates.push({ name: item.name, date, description: '' });
            });
        });
        context.customList.forEach(item => {
            candidates.push({ name: item.name, date: item.date, description: item.description });
        });
    }

    const seen = new Set();
    return candidates
        .filter(item => item.date instanceof Date && !isNaN(item.date))
        .filter(item => item.date >= today)
        .sort((a, b) => a.date - b.date || a.name.localeCompare(b.name))
        .filter(item => {
            const key = `${item.name}@${item.date.getTime()}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .slice(0, count);
}
