/**
 * holidays.js 的回归测试
 *
 * 跑法：node --test tests/    （或 npm test，无依赖，不需要安装）
 *
 * 重点盯住两个曾经出过问题的地方：
 * 1. 农历年 ≠ 公历年：农历十一月/十二月的节日会落到下一个公历年，
 *    早期实现直接把公历年当农历年用，导致每一年的腊八都错位。
 * 2. 同一天撞多个节日时的显示优先级：自定义 > 法定 > 农历 > 节气。
 *
 * 真值不依赖被测代码：用库里另一条路径 solarToLunar() 逐日反查，
 * 与被测的 lunarToSolar() 路线互为校验。
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let lib;
let H;

before(async () => {
    // 农历库是 UMD 经典脚本，靠 window.chineseLunar 暴露
    globalThis.window = {};
    const code = fs.readFileSync(path.join(ROOT, 'lib/chinese-lunar.min.js'), 'utf8');
    new Function('window', code)(globalThis.window);
    globalThis.chineseLunar = globalThis.window.chineseLunar;
    lib = globalThis.chineseLunar;

    // holidays.js 用 fetch('./xxx.json') 读配置，Node 里换成读本地文件
    globalThis.fetch = async url => {
        const file = path.join(ROOT, String(url).replace(/^\.\//, ''));
        if (!fs.existsSync(file)) return { ok: false, json: async () => [] };
        const text = fs.readFileSync(file, 'utf8');
        return { ok: true, json: async () => JSON.parse(text) };
    };

    H = await import(path.join(ROOT, 'js/holidays.js'));
});

// 本地零点，避免时分秒影响比较
const d = (y, m, day) => new Date(y, m - 1, day);
const fmt = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const fmtAll = list => list.map(fmt).join(',');

/** 穷举真值：某公历年内所有「农历 month/day」对应的日期（排除闰月） */
function truthDates(solarYear, month, day) {
    const out = [];
    const cursor = d(solarYear, 1, 1);
    while (cursor.getFullYear() === solarYear) {
        const lunar = lib.solarToLunar(d(cursor.getFullYear(), cursor.getMonth() + 1, cursor.getDate()));
        if (lunar && !lunar.leap && lunar.month === month && lunar.day === day) {
            out.push(fmt(cursor));
        }
        cursor.setDate(cursor.getDate() + 1);
    }
    return out.join(',');
}

// ==============================
// 农历节日换算
// ==============================

test('农历节日在 2024–2032 每一年都与穷举真值一致', () => {
    const mismatches = [];
    for (let year = 2024; year <= 2032; year++) {
        for (const [key, name] of Object.entries(H.LUNAR_FESTIVALS)) {
            const [month, day] = key.split('-').map(Number);
            const got = fmtAll(H.lunarDatesInSolarYear(year, month, day));
            const want = truthDates(year, month, day);
            if (got !== want) mismatches.push(`${year} ${name}: 实际=${got || '无'} 应为=${want || '无'}`);
        }
    }
    assert.deepEqual(mismatches, [], mismatches.join('\n'));
});

test('腊八回归：2026 是 01-26，2027 是 01-15', () => {
    assert.deepEqual(fmtAll(H.lunarDatesInSolarYear(2026, 12, 8)), '2026-01-26');
    assert.deepEqual(fmtAll(H.lunarDatesInSolarYear(2027, 12, 8)), '2027-01-15');
});

test('一个公历年可以装下两次同一个月日（2026 年十一月十四）', () => {
    assert.deepEqual(fmtAll(H.lunarDatesInSolarYear(2026, 11, 14)), '2026-01-02,2026-12-22');
    // 2025 年没有十一月十四，不能凭空造一个
    assert.deepEqual(fmtAll(H.lunarDatesInSolarYear(2025, 11, 14)), '');
});

test('2027-01 日历格：腊八在 15 号，4 号不再是腊八', async () => {
    const context = await H.createHolidayContext(2027);
    assert.equal(H.getHolidayInfo(d(2027, 1, 15), context).name, '腊八节');
    assert.equal(H.getHolidayInfo(d(2027, 1, 4), context), null);
    assert.equal(H.getHolidayInfo(d(2027, 1, 1), context).name, '元旦');
});

// ==============================
// 自定义节日（holidays.json）
// ==============================

test('自定义农历生日按公历年展开，含"一年两次"', async () => {
    const context2026 = await H.createHolidayContext(2026);
    assert.equal(H.getHolidayInfo(d(2026, 1, 2), context2026)?.name, '王月桂');
    assert.equal(H.getHolidayInfo(d(2026, 12, 22), context2026)?.name, '王月桂');

    const context2025 = await H.createHolidayContext(2025);
    assert.equal(H.getHolidayInfo(d(2025, 1, 2), context2025), null);

    // 公历生日（五一 4-30、黄舒昱 4-19）不受影响
    assert.equal(H.getHolidayInfo(d(2026, 4, 30), context2026).name, '五一');
    assert.equal(H.getHolidayInfo(d(2026, 4, 19), context2026).name, '黄舒昱');
});

// ==============================
// 撞日优先级
// ==============================

test('撞日时按「自定义 > 法定 > 农历 > 节气」显示', async () => {
    const cases = [
        { year: 2031, date: d(2031, 10, 1), want: '国庆节', note: '中秋与国庆同日' },
        { year: 2031, date: d(2031, 1, 1), want: '元旦', note: '腊八与元旦同日' },
        { year: 2033, date: d(2033, 6, 1), want: '儿童节', note: '端午与儿童节同日' }
    ];
    for (const { year, date, want } of cases) {
        const context = await H.createHolidayContext(year);
        assert.equal(H.getHolidayInfo(date, context)?.name, want, fmt(date));
    }
});

test('自定义节日优先级最高：2026-12-22 撞冬至时显示自定义生日', async () => {
    // 这一天既是冬至，也是 holidays.json 里王月桂的农历生日（十一月十四），
    // 按「自定义 > 节气」应显示自定义名。
    const context = await H.createHolidayContext(2026);
    const info = H.getHolidayInfo(d(2026, 12, 22), context);
    assert.equal(info.name, '王月桂');
    assert.equal(info.kind, 'custom');
    // 节气本身仍然存在，只是当天被更高优先级的名字占位
    assert.equal(H.getSolarTermName(d(2026, 12, 22)), '冬至');
});

// ==============================
// 节气
// ==============================

test('每年 24 个节气，且都落在本年内', () => {
    for (const year of [2024, 2025, 2026, 2027, 2028, 2030, 2033]) {
        const terms = H.getSolarTerms(year);
        assert.equal(terms.length, 24, `${year} 年节气数量`);
        assert.deepEqual(terms.filter(t => t.year !== year), [], `${year} 年存在跨年节气`);
    }
});

test('2026 节气与香港天文台数据一致', () => {
    const expect = {
        小寒: '2026-01-05', 立春: '2026-02-04', 清明: '2026-04-05',
        芒种: '2026-06-05', 夏至: '2026-06-21', 冬至: '2026-12-22'
    };
    const terms = H.getSolarTerms(2026);
    for (const [name, date] of Object.entries(expect)) {
        const hit = terms.find(t => t.name === name);
        assert.equal(fmt(d(hit.year, hit.month, hit.day)), date, name);
    }
});

// ==============================
// 倒计时
// ==============================

test('倒计时从 2026-12-07 起：先王月桂 12-22，再元旦 01-01', async () => {
    const list = await H.getUpcomingHolidays(d(2026, 12, 7), 3);
    assert.deepEqual(list.map(i => `${i.name} ${fmt(i.date)}`), [
        '王月桂 2026-12-22',
        '元旦 2027-01-01',
        '春节 2027-02-06'
    ]);
});
