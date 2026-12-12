import { createHolidayContext, getHolidayInfo, getWorkType } from './holidays.js';
import { loadNotes, setNoteCompleted } from './notes-store.js';

/**
 * 日历组件
 * - 农历：lib/chinese-lunar.min.js 的全局 chineseLunar
 * - 节日/节气/调休：holidays.js（与左侧倒计时同源）
 * - 便签：notes-store.js（chrome.storage，按 id 操作）
 */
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
        this.prevBtn.addEventListener('click', () => this.changeMonth(-1));
        this.nextBtn.addEventListener('click', () => this.changeMonth(1));
        this.todayBtn.addEventListener('click', () => this.goToToday());
        this.monthSelect.addEventListener('change', () => this.updateCalendar());
        this.yearSelect.addEventListener('change', () => this.updateCalendar());
    }

    changeMonth(delta) {
        this.currentDate.setMonth(this.currentDate.getMonth() + delta);
        this.monthSelect.value = this.currentDate.getMonth() + 1;
        this.yearSelect.value = this.currentDate.getFullYear();
        this.updateCalendar();
    }

    goToToday() {
        this.currentDate = new Date();
        this.monthSelect.value = this.currentDate.getMonth() + 1;
        this.yearSelect.value = this.currentDate.getFullYear();
        this.updateCalendar();
    }

    updateCalendar() {
        const selectedMonth = parseInt(this.monthSelect.value, 10) - 1;
        const selectedYear = parseInt(this.yearSelect.value, 10);
        if (!isNaN(selectedMonth) && !isNaN(selectedYear)) {
            this.currentDate.setFullYear(selectedYear);
            this.currentDate.setMonth(selectedMonth);
        }
        this.renderCalendar();
    }

    renderCalendar() {
        this._renderCalendar();
    }

    /**
     * 农历文本（库不可用时返回空串，保证日历仍可渲染）
     */
    lunarText(date, format) {
        if (typeof chineseLunar === 'undefined') return '';
        try {
            // 该库内部按 Math.ceil 计算天数差，传入带时分秒的 Date 会多算一天，先归一化到零点
            const lunar = chineseLunar.solarToLunar(new Date(date.getFullYear(), date.getMonth(), date.getDate()));
            return chineseLunar.format(lunar, format) || '';
        } catch (e) {
            return '';
        }
    }

    async _renderCalendar() {
        const year = this.currentDate.getFullYear();
        const month = this.currentDate.getMonth();
        const firstDay = new Date(year, month, 1);
        const lastDay = new Date(year, month + 1, 0);
        const startDay = firstDay.getDay() || 7; // 周日从 7 开始
        const totalDays = lastDay.getDate();

        // 节假日上下文与便签并行读取；上下文按年缓存，翻月不会重复计算
        const [context, notes] = await Promise.all([
            createHolidayContext(year).catch(err => {
                console.error('读取节假日数据失败:', err);
                return null;
            }),
            loadNotes().catch(err => {
                console.error('读取便签失败:', err);
                return [];
            })
        ]);

        // 本月每天的便签数量
        const noteCountByDay = new Map();
        notes.forEach(note => {
            const date = new Date(note.reminder);
            if (isNaN(date.getTime())) return;
            if (date.getFullYear() !== year || date.getMonth() !== month) return;
            const day = date.getDate();
            noteCountByDay.set(day, (noteCountByDay.get(day) || 0) + 1);
        });

        let calendarHTML = this.getWeekdayHeaders();
        const rows = Math.ceil((totalDays + startDay - 1) / 7);

        for (let i = 0; i < rows; i++) {
            for (let j = 1; j <= 7; j++) {
                const dayNumber = i * 7 + j - startDay + 1;
                if (dayNumber <= 0 || dayNumber > totalDays) {
                    calendarHTML += '<div class="calendar-day other-month"></div>';
                    continue;
                }

                const date = new Date(year, month, dayNumber);
                const holiday = context ? getHolidayInfo(date, context) : null;
                const workType = context ? getWorkType(date, context) : null;
                const isToday = this.isToday(date);
                const isWeekend = j > 5;
                const hasReminder = noteCountByDay.get(dayNumber) || 0;

                // 自定义节日单独标记，便于样式区分
                const holidayClass = holiday
                    ? (holiday.kind === 'custom' ? 'holiday custom-holiday' : 'holiday')
                    : '';

                let workClass = '';
                let workAllClass = '';
                let workText = '';
                if (workType === '班') {
                    workClass = ' work-day';
                    workAllClass = ' work-all-day';
                    workText = '班';
                } else if (workType === '休') {
                    workClass = ' rest-day';
                    workAllClass = ' rest-all-day';
                    workText = '休';
                }
                const workFontClass = workAllClass ? (workClass.includes('work') ? ' work-font-color' : ' rest-font-color') : '';

                const lunarDay = this.lunarText(date, 'D');
                const displayName = holiday ? holiday.name : (lunarDay || '无农历');

                calendarHTML += `
                    <div class="calendar-day ${holidayClass}${isToday ? ' today' : ''}${isWeekend ? ' weekend' : ''}${workAllClass}">
                        ${hasReminder > 0 ? `<span class="reminder-marker">${hasReminder}</span>` : ''}
                        <span class="solar-date${workFontClass}">${dayNumber}</span>
                        <span class="lunar-date${workFontClass}">${displayName}</span>
                        ${workText ? `<span class="work-type ${workClass}">${workText}</span>` : ''}
                    </div>
                `;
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

    /**
     * 点击日期后的详情弹窗
     */
    async showDateDetail(date, element) {
        const holidayMonth = this.lunarText(date, 'M');
        const holidayDay = this.lunarText(date, 'd');
        const context = await createHolidayContext(date.getFullYear()).catch(() => null);
        const holiday = context ? getHolidayInfo(date, context) : null;
        const notes = (await loadNotes().catch(() => []))
            .filter(note => {
                const noteDate = new Date(note.reminder);
                return !isNaN(noteDate.getTime()) &&
                    noteDate.getFullYear() === date.getFullYear() &&
                    noteDate.getMonth() === date.getMonth() &&
                    noteDate.getDate() === date.getDate();
            });

        const cutoff = new Date(Date.now() - 86400000);
        cutoff.setHours(23, 59, 59, 999);

        const notesHtml = notes.length
            ? `
                <div class="notes-section">
                    <h4>便签记录：</h4>
                    ${notes.map(note => {
                        const expired = new Date(note.reminder) < cutoff;
                        return `
                        <div class="note-item">
                            ${expired ? '' : `<label class="checkbox-container">
                                <input type="checkbox" ${note.completed ? 'checked' : ''} class="note-checkbox" data-id="${escapeHtml(note.id)}">
                                <span class="checkmark"></span>
                            </label>`}
                            <strong class="${note.completed ? 'completed' : ''}">${escapeHtml(note.title || '无标题')}</strong>
                            <p class="note-content ${note.completed ? 'completed' : ''}">${escapeHtml(note.text || '无内容')}</p>
                        </div>
                    `;
                    }).join('')}
                </div>
            `
            : '<p>当日无便签记录</p>';

        const detailHtml = `
        <div class="date-detail">
            <h3>${escapeHtml(date.toLocaleDateString('zh-CN'))}</h3>
            <p>农历：${escapeHtml(holidayMonth)}${escapeHtml(holidayDay)}</p>
            ${holiday ? `<p class="holiday-name${holiday.kind === 'custom' ? ' custom' : ''}">${escapeHtml(holiday.name)}</p>` : ''}
            <p>星期：${['日', '一', '二', '三', '四', '五', '六'][date.getDay()]}</p>
            ${notesHtml}
        </div>
    `;
        element.insertAdjacentHTML('beforeend', detailHtml);
        const detail = element.querySelector('.date-detail');
        if (detail) setTimeout(() => detail.remove(), 10000);
    }
}

function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[ch]);
}

// 初始化日历
document.addEventListener('DOMContentLoaded', () => {
    const calendar = new Calendar();

    // 便签增删后由 main.js 派发，重渲染日历
    window.addEventListener('calendar:refresh', () => {
        calendar.renderCalendar();
    });

    // 勾选便签：按 id 更新，不受排序影响。
    // 这里必须监听 change 而不是 click：复选框包在 label 里，点 .checkmark 时
    // e.target 是 span，closest('.note-checkbox') 返回 null，事件会继续冒泡到
    // 下面的 .calendar-day 分支，再插一个详情弹窗盖在旧弹窗上 —— 表现为「点两次才生效」。
    calendar.calendarContainer.addEventListener('change', async (e) => {
        const checkbox = e.target;
        if (!checkbox || !checkbox.classList || !checkbox.classList.contains('note-checkbox')) return;
        const id = checkbox.dataset.id;
        if (!id) return;

        // 先就地同步当前弹窗内的文字样式，无需等待重渲染
        const item = checkbox.closest('.note-item');
        if (item) {
            const title = item.querySelector('strong');
            const content = item.querySelector('.note-content');
            if (title) title.classList.toggle('completed', checkbox.checked);
            if (content) content.classList.toggle('completed', checkbox.checked);
        }

        await setNoteCompleted(id, checkbox.checked);
    });

    calendar.calendarContainer.addEventListener('click', async (e) => {
        // 点击落在日期详情弹窗内部（便签勾选、文案选择）时，不再重复打开弹窗
        if (e.target.closest && e.target.closest('.date-detail')) return;

        const dayElement = e.target.closest('.calendar-day');
        if (dayElement && !dayElement.classList.contains('other-month')) {
            const date = new Date(calendar.currentDate);
            date.setDate(parseInt(dayElement.querySelector('.solar-date').textContent, 10));
            calendar.showDateDetail(date, dayElement);
        }
    });
});
