export class Calendar {
    constructor() {
        this.currentDate = new Date();
        this.calendarContainer = document.querySelector('.calendar');
        this.monthSelect = document.querySelector('.calendar-dropdown:nth-child(2)');
        this.yearSelect = document.querySelector('.calendar-dropdown:first-child');
        this.prevBtn = document.querySelector('.prev-month');
        this.nextBtn = document.querySelector('.next-month');
        this.todayBtn = document.querySelector('.today-btn');
        this.initializeControls();
        this.bindEvents();
        this.renderCalendar();
    }
    initializeControls() {
        const currentYear = this.currentDate.getFullYear();
        const yearSelectHTML = [];
        // 生成从1900年到2099年的选项
        for (let year = 1900; year <= 2099; year++) {
            yearSelectHTML.push(`<option value="${year}" ${currentYear === year ? 'selected' : ''}>${year}年</option>`);
        }
        this.yearSelect.innerHTML = yearSelectHTML.join('');
        const months = Array.from({ length: 12 }, (_, i) => i + 1);
        this.monthSelect.innerHTML = months.map(month =>
            `<option value="${month}" ${this.currentDate.getMonth() + 1 === month ? 'selected' : ''}>${month}月</option>`
        ).join('');
    }
    bindEvents() {
        this.prevBtn.addEventListener('click', () => this.changeMonth(-1)); // 上个月
        this.nextBtn.addEventListener('click', () => this.changeMonth(1)); // 下个月
        this.todayBtn.addEventListener('click', () => this.goToToday()); // 今天按钮
        this.monthSelect.addEventListener('change', () => this.updateCalendar());
        this.yearSelect.addEventListener('change', () => this.updateCalendar());
    }
    changeMonth(delta) {
        this.currentDate.setMonth(this.currentDate.getMonth() + delta);
        // 更新下拉框的值
        this.monthSelect.value = this.currentDate.getMonth() + 1; // 设置为当前月份
        this.yearSelect.value = this.currentDate.getFullYear(); // 设置为当前年份
        // 重新渲染日历
        this.updateCalendar();
    }
    goToToday() {
        this.currentDate = new Date(); // 设置为当前日期
        this.monthSelect.value = this.currentDate.getMonth() + 1; // 更新下拉框的月份
        this.yearSelect.value = this.currentDate.getFullYear(); // 更新下拉框的年份
        this.updateCalendar(); // 更新日历
    }
    updateCalendar() {
        const selectedMonth = parseInt(this.monthSelect.value) - 1; // 获取下拉框的月份
        const selectedYear = parseInt(this.yearSelect.value); // 获取下拉框的年份
        if (!isNaN(selectedMonth) && !isNaN(selectedYear)) {
            this.currentDate.setFullYear(selectedYear);
            this.currentDate.setMonth(selectedMonth);
        }
        this.renderCalendar(); // 重新渲染日历
    }
    // 显示日期详情弹窗
    showDateDetail(date, element) {
        // 该农历库内部用 Math.ceil 计算天数差，传入带时分秒的 Date 会多算一天，故先归一化到当天零点
        const lunar = chineseLunar.solarToLunar(new Date(date.getFullYear(), date.getMonth(), date.getDate()));
        // 独立计算该日期的节假日/节气（与日历格子同源，不依赖 DOM 文本）
        const holidayName = this.getHolidayNameForDate(date, lunar);
        const holidayKey = `${date.getMonth() + 1}-${date.getDate()}`;
        const isCustomHoliday = !!(this.customHolidayMap && this.customHolidayMap[holidayKey]);
        const notes = JSON.parse(localStorage.getItem('notes') || '[]')
            .map((note, count) => ({ ...note, count }))
            .filter(note => {
                const noteDate = new Date(note.reminder);
                return noteDate.getFullYear() === date.getFullYear() &&
                    noteDate.getMonth() === date.getMonth() &&
                    noteDate.getDate() === date.getDate();
            });
        
        const today = new Date(Date.now() - 86400000);
        today.setHours(23, 59, 59, 999);
        const detailHtml = `
        <div class="date-detail">
            <h3>${date.toLocaleDateString('zh-CN')}</h3>
            <p>农历：${chineseLunar.format(lunar, 'M')}${chineseLunar.format(lunar, 'd')}</p>
            ${holidayName ? `<p class="holiday-name${isCustomHoliday ? ' custom' : ''}">${holidayName}</p>` : ''}
            <p>星期：${['日', '一', '二', '三', '四', '五', '六'][date.getDay()]}</p>
            ${notes.length ? `
                <div class="notes-section">
                    <h4>便签记录：</h4>
                    ${notes.map((note, index) => `
                        <div class="note-item">
                            ${new Date(note.reminder) < today ? '' : `<label class="checkbox-container">
                                <input type="checkbox" ${note.completed ? 'checked' : ''} class="note-checkbox" data-count="${note.count}">
                                <span class="checkmark"></span>
                            </label>`}
                            <strong class="${note.completed ? 'completed' : ''}">${note.title || '无标题'}</strong>
                            <p class="note-content ${note.completed ? 'completed' : ''}">${note.text || '无内容'}</p>
                        </div>
                    `).join('')}
                </div>
            ` : '<p>当日无便签记录</p>'}
        </div>
    `;
        element.insertAdjacentHTML('beforeend', detailHtml);
        setTimeout(() => element.querySelector('.date-detail').remove(), 10000); // 延长弹窗显示时间到10秒
    }
    // 统一计算某日期的节假日/节气名称（自定义 > 法定 > 农历节日 > 节气）
    getHolidayNameForDate(date, lunar) {
        const key = `${date.getMonth() + 1}-${date.getDate()}`;
        const customHoliday = (this.customHolidayMap && this.customHolidayMap[key]) || null;
        const statutoryHoliday = (this.statutoryHolidayMap && this.statutoryHolidayMap[key]) || null;
        const festival = this.getFestival(lunar.month, lunar.day);
        const solarTerm = this.getSolarTerm(date);
        return customHoliday || statutoryHoliday || festival || solarTerm || null;
    }
    renderCalendar() {
        this._renderCalendar();
    }

    async _renderCalendar() {
        const year = this.currentDate.getFullYear();
        const month = this.currentDate.getMonth();
        const firstDay = new Date(year, month, 1);
        const lastDay = new Date(year, month + 1, 0);
        const startDay = firstDay.getDay() || 7; // 将周日的0改为7
        const totalDays = lastDay.getDate();
        // 读取holiday-work.json文件（ponytail: async fetch替代同步XHR）
        let holidayWorkData = [];
        try {
            const response = await fetch('./holiday-work.json');
            holidayWorkData = await response.json();
        } catch (e) {
            console.error('Failed to load holiday-work.json:', e);
        }
        // 读取自定义节假日（holidays.json）：生日、放假等 —— 与左侧节假日同源
        let customHolidayMap = {};
        const statutoryHolidayMap = {
            '1-1': '元旦', '4-4': '清明', '5-1': '劳动节', '6-1': '儿童节',
            '10-1': '国庆节', '12-25': '圣诞'
        };
        try {
            const resp = await fetch('./holidays.json');
            const customHolidayData = await resp.json();
            customHolidayData.forEach(h => {
                let d;
                if (h.type === 'lunar') {
                    try { d = new Date(chineseLunar.lunarToSolar(year, h.month, h.day)); }
                    catch (err) { return; }
                } else {
                    d = new Date(year, h.month - 1, h.day);
                }
                customHolidayMap[`${d.getMonth() + 1}-${d.getDate()}`] = h.name;
            });
        } catch (e) {
            console.error('Failed to load holidays.json:', e);
        }
        // 缓存到实例，供 showDateDetail 弹窗复用（独立计算节假日/节气）
        this.customHolidayMap = customHolidayMap;
        this.statutoryHolidayMap = statutoryHolidayMap;
        let calendarHTML = this.getWeekdayHeaders();
        let dayCount = 1;
        let rows = Math.ceil((totalDays + startDay - 1) / 7);
        for (let i = 0; i < rows; i++) {
            for (let j = 1; j <= 7; j++) {
                const dayNumber = i * 7 + j - startDay + 1;
                if (dayNumber > 0 && dayNumber <= totalDays) {
                    const date = new Date(year, month, dayNumber);
                    const lunar = chineseLunar.solarToLunar(date); // 引用lib/chinese-lunar.min.js文件进行农历转换
                    // 自定义节假日（holidays.json）
                    const customHoliday = customHolidayMap[`${month + 1}-${dayNumber}`] || null;
                    // 法定阳历节日
                    const statutoryHoliday = statutoryHolidayMap[`${month + 1}-${dayNumber}`] || null;
                    // 农历节日名称
                    const festival = this.getFestival(lunar.month, lunar.day);
                    // 节气名称
                    const solarTerm = this.getSolarTerm(date);
                    const isToday = this.isToday(date);
                    const isWeekend = j > 5;
                    // 优先展示：自定义 > 法定 > 农历节日 > 节气
                    const holidayName = customHoliday || statutoryHoliday || festival || solarTerm;
                    // 自定义节假日额外标记，便于在日历中突出显示
                    const holidayClass = holidayName ? (customHoliday ? 'holiday custom-holiday' : 'holiday') : '';
                    // 检查是否存在提醒事项
                    const hasReminder = JSON.parse(localStorage.getItem('notes') || '[]').filter(note => {
                        const reminderDate = new Date(note.reminder);
                        return reminderDate.getFullYear() === date.getFullYear() &&
                            reminderDate.getMonth() === date.getMonth() &&
                            reminderDate.getDate() === date.getDate();
                    });
                    // 检查是否在holiday-work.json中有记录
                    const holidayWorkItem = holidayWorkData.find(item => item.month === month + 1 && item.day === dayNumber && item.year === year);
                    let workClass = '';
                    let workText = '';
                    let workAllClass = '';
                    let workAllText = '';
                    if (holidayWorkItem) {
                        if (holidayWorkItem.type === '班') {
                            workClass = ' work-day';
                            workAllClass = ' work-all-day';
                            workAllText = ' work-font-color'
                            workText = '班';
                        } else if (holidayWorkItem.type === '休') {
                            workClass = ' rest-day';
                            workAllClass = ' rest-all-day';
                            workAllText = ' rest-font-color'
                            workText = '休';
                        }
                    }
                    calendarHTML += `
                        <div class="calendar-day ${holidayClass}${isToday ? ' today' : ''}${isWeekend ? ' weekend' : ''}${workAllClass}">
                            ${hasReminder.length > 0 ? '<span class="reminder-marker">'+hasReminder.length+'</span>' : ''}
                            <span class="solar-date${workAllText}">${dayNumber}</span>
                            <span class="lunar-date${workAllText}">${holidayName || chineseLunar.format(lunar, 'D') || '无农历'}</span>
                            ${workText ? `<span class="work-type ${workClass}">${workText}</span>` : ''}
                        </div>
                    `;
                } else {
                    calendarHTML += '<div class="calendar-day other-month"></div>';
                }
            }
        }
        this.calendarContainer.innerHTML = calendarHTML;
    }
    getWeekdayHeaders() {
        const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
        return weekdays.map((day, index) =>
            `<div class="weekday-header${index > 4 ? ' weekend' : ''}">${day}</div>`
        ).join('');
    }
    isToday(date) {
        const today = new Date();
        return date.getDate() === today.getDate() &&
            date.getMonth() === today.getMonth() &&
            date.getFullYear() === today.getFullYear();
    }
    // 获取节假日名称
    getFestival(month, day) {
        const festivals = {
            '1-1': '春节',
            '1-15': '元宵节',
            '5-5': '端午节',
            '7-7': '七夕节',
            '8-15': '中秋节',
            '9-9': '重阳节',
            '12-8': '腊八节'
        };
        const key = `${month}-${day}`;
        return festivals[key] || null; // 返回节假日名称或 null
    }
    // 获取节气名称
    getSolarTerm(date) {
        const solarTerms = [
            { name: '小寒', month: 0, c: 3.87 },
            { name: '大寒', month: 0, c: 18.73 },
            { name: '立春', month: 1, c: 3.87 },
            { name: '雨水', month: 1, c: 18.73 },
            { name: '惊蛰', month: 2, c: 5.63 },
            { name: '春分', month: 2, c: 20.64 },
            { name: '清明', month: 3, c: 4.81 },
            { name: '谷雨', month: 3, c: 20.07 },
            { name: '立夏', month: 4, c: 5.52 },
            { name: '小满', month: 4, c: 21.04 },
            { name: '芒种', month: 5, c: 5.678 },
            { name: '夏至', month: 5, c: 21.37 },
            { name: '小暑', month: 6, c: 7.108 },
            { name: '大暑', month: 6, c: 22.83 },
            { name: '立秋', month: 7, c: 7.5 },
            { name: '处暑', month: 7, c: 23.13 },
            { name: '白露', month: 8, c: 7.62 },
            { name: '秋分', month: 8, c: 23.17 },
            { name: '寒露', month: 9, c: 8.32 },
            { name: '霜降', month: 9, c: 23.42 },
            { name: '立冬', month: 10, c: 7.32 },
            { name: '小雪', month: 10, c: 22.28 },
            { name: '大雪', month: 11, c: 7.18 },
            { name: '冬至', month: 11, c: 21.94 }
        ];
        const year = date.getFullYear();
        const y = year % 100; // 取年份后两位
        const l = Math.floor(y / 4); // 闰年修正值
        // 计算当前日期是否匹配节气
        for (const term of solarTerms) {
            const d = 0.2422;
            // 计算公式 [Y×D+C]−L
            const day = Math.floor(y * d + term.c) - l;
            // 处理跨年节气（如小寒可能在上年12月）
            const termMonth = term.month;
            const termYear = termMonth < date.getMonth() ? year - 1 : year;
            if (date.getMonth() === termMonth && date.getDate() === day) {
                return term.name;
            }
        }
        // 创建当前循环日期对象
        // 参数说明：
        // 1. date.getFullYear() - 取自当前处理的日期年份
        // 2. date.getMonth() - 取自当前处理的日期月份（0-11）
        // 3. dayNumber - 当前处理的当月日期数字（1-31）
        // 用途：生成用于节气匹配的日期实例
        // 后续逻辑：将遍历预定义节气列表，匹配月份和日期是否相符
        return null;
    }
}
// 初始化日历
document.addEventListener('DOMContentLoaded', () => {
    const calendar = new Calendar();
    // 监听来自 main.js 的日历刷新事件（便签增删后触发重渲染）
    window.addEventListener('calendar:refresh', () => {
        calendar.renderCalendar();
    });
    calendar.calendarContainer.addEventListener('click', (e) => {
        if (e.target.matches('.note-checkbox')) {
            const index = e.target.dataset.count;
            const notes = JSON.parse(localStorage.getItem('notes')) || [];
            notes[index].completed = e.target.checked;
            localStorage.setItem('notes', JSON.stringify(notes));
            window.dispatchEvent(new Event('storage'));
        }
        const dayElement = e.target.closest('.calendar-day');
        if (dayElement && !dayElement.classList.contains('other-month')) {
            const date = new Date(calendar.currentDate);
            date.setDate(parseInt(dayElement.querySelector('.solar-date').textContent));
            calendar.showDateDetail(date, dayElement);
        }
    });
});