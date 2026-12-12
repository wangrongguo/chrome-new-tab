// 导入外部数据源（天气 / 热榜），统一处理超时、重试与缓存
import { getWeather, getCachedWeather, getHotList, HOT_SOURCES } from './data-sources.js';
// 便签存储层：chrome.storage + 旧数据迁移 + 稳定 id
import { addNote, loadNotes, removeNote, setNoteCompleted, onNotesChanged } from './notes-store.js';
// 节日/节气单一数据源
import { getUpcomingHolidays } from './holidays.js';
// 说明：Calendar 实例由 calendar.js 在 DOMContentLoaded 中统一创建，
// 便签变化通过 window 的 calendar:refresh 事件触发日历重渲染，避免双重初始化
// 定义浅色和深色两组颜色
const LIGHT_COLORS = ['#f8d86a', '#bacf65', '#b9dec9', '#5698c3', '#f9cb8b', '#dfecd5', '#E48897', '#FBDD79', '#EDA0AD', '#D7CED7', '#C1C5E3', '#83C0E5', '#9CE0DA', '#9FD6A0', '#B4D58D', '#E0E8F0', '#FFC0CD', '#C9EBDA', '#55BB8A', '#A8E4CA', '#DCE4A7', '#FBCDAE', '#A7A7DA', '#E4A7DA', '#f7f4ed', '#F5ECD7', '#ccccd6', '#a4cab6'];
const DARK_COLORS = ['#000000']; // 修改为纯黑色
// 随机背景色
function setRandomBackground(theme = 'light') {
    if (theme === 'dark') {
        document.body.style.backgroundColor = DARK_COLORS[0];
    } else {
        const randomColor = LIGHT_COLORS[Math.floor(Math.random() * LIGHT_COLORS.length)];
        document.body.style.backgroundColor = randomColor;
    }
}
/**
 * 判断 "show-more-btn" 按钮的状态并根据便签数量更新其显示状态。
 * 同时保持按钮的展开或关闭状态。
 * 当便签数量超过 3 条时显示按钮，否则隐藏。
 */
/**
 * 根据便签数量更新「展开/收起」按钮状态，并保持当前的展开状态。
 * @param {Array} notes 当前便签列表（已排序）
 */
function checkShowMoreButtonStatus(notes) {
    const showMoreBtn = document.getElementById('show-more-btn');
    if (!showMoreBtn) return;
    const list = Array.isArray(notes) ? notes : [];
    const isExpanded = showMoreBtn.textContent === '收起';
    showMoreBtn.style.display = list.length > 3 ? 'block' : 'none';
    const items = document.querySelectorAll('.schedule-item');
    if (isExpanded) {
        showMoreBtn.textContent = '收起';
        items.forEach(item => { item.style.display = 'block'; });
    } else {
        showMoreBtn.textContent = '展开';
        items.forEach((item, index) => {
            if (index >= 3) item.style.display = 'none';
        });
    }
}
// 更新时钟
function updateClock() {
    const now = new Date();
    const timeString = now.toLocaleTimeString('zh-CN', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
    const clockElement = document.querySelector('.clock');
    const dateElement = document.querySelector('.date-text');
    if (clockElement) {
        clockElement.textContent = timeString;
    }
    if (dateElement) {
        const dateString = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日星期${['日', '一', '二', '三', '四', '五', '六'][now.getDay()]}`;
        dateElement.textContent = dateString;
    }
}
// 获取便签内容的 DOM 元素
const scheduleContent = document.getElementById('schedule-content');
const noteInput = document.getElementById('note-input');
const noteTitleInput = document.getElementById('note-title-input');
const dateInput = document.getElementById('reminder-date');
const timeInput = document.getElementById('reminder-time');
const addNoteBtn = document.getElementById('add-note-btn');
// 获取模态框和相关元素
const noteModal = document.getElementById('note-modal');
const closeModal = document.querySelector('.close');
const saveNoteBtn = document.getElementById('save-note-btn');
const cancelNoteBtn = document.getElementById('cancel-note-btn'); // 新增取消按钮
// 显示模态框
addNoteBtn.addEventListener('click', () => {
    noteModal.style.display = 'block';
});
// 关闭模态框
closeModal.addEventListener('click', () => {
    noteModal.style.display = 'none';
});
// 取消按钮
cancelNoteBtn.addEventListener('click', () => {
    noteModal.style.display = 'none';
});
// 保存便签
saveNoteBtn.addEventListener('click', async () => {
    const noteTitle = noteTitleInput.value.trim(); // 获取标题
    if (!noteTitle) {
        // 显示错误提示
        showNotification('请输入标题！', 'error');
        return; // 阻止保存操作
    }
    let noteText = noteInput.value.trim();// 获取便签内容
    if (!noteText) {
        // 显示标题
        noteText = noteTitle; // 获取标题
    }
    if (noteText && noteTitle) {
        // 存储层负责生成 id、时间戳与排序；渲染由 notes:changed 事件驱动
        await addNote({
            title: noteTitle,
            text: noteText,
            reminder: `${dateInput.value} ${timeInput.value}`.trim()
        });
        noteInput.value = ''; // 清空输入框
        noteTitleInput.value = ''; // 清空标题输入框
        noteModal.style.display = 'none'; // 关闭模态框
        window.dispatchEvent(new Event('calendar:refresh')); // 通知日历重渲染
        showNotification('操作成功！', 'success');
    }
});
// 获取"更多"按钮
const showMoreBtn = document.getElementById('show-more-btn');
/**
 * 判断便签是否已过期（提醒日早于昨天）
 */
function isNoteExpired(note) {
    const noteDate = new Date(note.reminder);
    if (isNaN(noteDate.getTime())) return false;
    noteDate.setHours(0, 0, 0, 0);
    const cutoff = new Date(Date.now() - 86400000);
    cutoff.setHours(23, 59, 59, 999);
    return noteDate < cutoff;
}
/**
 * 用 DOM API 构建单条便签，避免用户输入被当作 HTML 解析
 */
function buildNoteItem(note) {
    const expired = isNoteExpired(note);
    const item = document.createElement('div');
    item.className = `schedule-item${expired ? ' expired' : ''}`;
    item.dataset.id = note.id;

    const time = document.createElement('div');
    time.className = 'schedule-time';
    time.textContent = note.reminder;

    const body = document.createElement('div');
    const titleLine = document.createElement('div');
    const strong = document.createElement('strong');
    if (!expired) {
        // 与日历「便签记录」保持同一套结构（label + .checkmark），两处复选框外观一致
        const box = document.createElement('label');
        box.className = 'checkbox-container';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'rili-checkbox';
        checkbox.dataset.id = note.id;
        checkbox.checked = note.completed;

        const mark = document.createElement('span');
        mark.className = 'checkmark';

        box.appendChild(checkbox);
        box.appendChild(mark);
        strong.appendChild(box);
    }
    strong.appendChild(document.createTextNode(note.title));
    titleLine.appendChild(strong);
    titleLine.appendChild(document.createTextNode(': '));

    const text = document.createElement('span');
    text.className = `note-text${note.completed ? ' completed' : ''}`;
    text.title = note.text;
    text.textContent = note.text.length > 25 ? note.text.slice(0, 25) : note.text;
    titleLine.appendChild(text);
    body.appendChild(titleLine);

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'delete-note-btn';
    deleteBtn.dataset.id = note.id;
    deleteBtn.title = '删除便签';
    const icon = document.createElement('img');
    icon.className = 'delete-note-btn';
    icon.dataset.id = note.id;
    icon.src = 'images/close.png';
    icon.alt = '关闭';
    deleteBtn.appendChild(icon);

    item.appendChild(time);
    item.appendChild(body);
    item.appendChild(deleteBtn);
    return item;
}
/**
 * 从存储加载便签并渲染（存储变化时由 notes:changed 事件触发）
 */
async function renderNotes() {
    if (!scheduleContent) return;
    const notes = await loadNotes();
    const fragment = document.createDocumentFragment();
    notes.forEach(note => fragment.appendChild(buildNoteItem(note)));
    scheduleContent.innerHTML = '';
    scheduleContent.appendChild(fragment);
    checkShowMoreButtonStatus(notes);
}
// 删除便签（按 id 定位，不受排序影响）
scheduleContent.addEventListener('click', (e) => {
    const deleteBtn = e.target.closest('.delete-note-btn');
    if (!deleteBtn) return;
    const id = deleteBtn.dataset.id;
    showConfirmDialog('确定要删除这个便签吗？',
        async () => {
            await removeNote(id);
            window.dispatchEvent(new Event('calendar:refresh')); // 通知日历重渲染
            showNotification('操作成功！', 'success');
        },
        () => {}
    );
});
// 初始化时监听 quick-title-buttons 容器的点击事件

// 显示更多便签
let isExpanded = false; // 用于跟踪当前状态
showMoreBtn.addEventListener('click', () => {
    const items = document.querySelectorAll('.schedule-item');
    if (isExpanded) {
        items.forEach((item, index) => {
            if (index >= 3) {
                item.style.display = 'none'; // 隐藏多余的便签
            }
        });
        showMoreBtn.textContent = '展开'; // 更改按钮文本
    } else {
        items.forEach(item => {
            item.style.display = 'block'; // 显示所有便签
        });
        showMoreBtn.textContent = '收起'; // 更改按钮文本
    }
    isExpanded = !isExpanded; // 切换状态
});
// 天气图标映射配置：值为 index.html 里 sprite 的 symbol id
const WEATHER_ICON_MAP = {
    '晴': 'i-sun',
    '多云': 'i-cloud',
    '少云': 'i-smog',
    '阴': 'i-smog',
    '小雨': 'i-cloud-rain',
    '晴间多云': 'i-cloud-sun',
    '阵雨': 'i-poo-storm',
    '雷阵雨': 'i-bolt',
    '雷阵雨伴有冰雹': 'i-snowflake',
    '雨夹雪': 'i-snowflake',
    '小雪': 'i-snowflake'
};
/**
 * 更新天气信息
 * @param {Object} weatherData - 天气数据
 * @param {string} suffix - 元素ID后缀（用于区分今明两天）
 */
function updateWeatherInfo(weatherData, suffix = '') {
    if (!weatherData) return;
    const setText = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.innerText = text;
    };
    // 更新天气信息
    setText(`weather-date${suffix}`, (suffix == '1' ? `明天/` : `今天/`) + `${weatherData.fxDate}`);
    setText(`weather-description${suffix}`, `${weatherData.textDay}`);
    setText(`weather-temperature${suffix}`, `${weatherData.tempMax}°C / ${weatherData.tempMin}°C`);
    setText(`weather-humidity${suffix}`, `湿度: ${weatherData.humidity}%`);
    setText(`weather-wind${suffix}`, `${weatherData.windDirDay}/${weatherData.windScaleDay}级`);
    // 更新天气图标（切换 sprite 中的 symbol）
    const weatherIcon = document.getElementById(`weather-icon${suffix}`);
    if (weatherIcon) {
        const use = weatherIcon.querySelector('use');
        if (use) {
            use.setAttribute('href', `#${WEATHER_ICON_MAP[weatherData.textDay] || 'i-umbrella'}`);
        }
    }
    // 如果是今天天气（suffix为空），触发天气变脸效果
    if (suffix === '') {
        updateWeatherFaceEffect(weatherData.textDay, weatherData.tempMin, weatherData.tempMax);
    }
}
/**
 * 根据天气情况更新界面视觉效果（天气变脸）
 * @param {string} weatherText - 天气描述文本
 * @param {number} tempMin - 最低温度
 * @param {number} tempMax - 最高温度
 */
function updateWeatherFaceEffect(weatherText, tempMin, tempMax) {
    const overlay = document.getElementById('weather-effect-overlay');
    if (!overlay) return;
    // 清除所有天气类
    overlay.className = 'weather-effect-overlay';
    // 清空现有效果元素
    overlay.innerHTML = '';
    // 判断是否是晚上（早上6点前或晚上7点后）
    const currentHour = new Date().getHours();
    const isNight = currentHour < 6 || currentHour >= 19;
    // 根据天气类型应用不同效果
    if (weatherText.includes('雨')) {
        overlay.classList.add('rainy');
        createRaindrops(overlay, 100);
    } else if (weatherText.includes('雪')) {
        overlay.classList.add('snowy');
        createSnowflakes(overlay, 50);
    } else if (isNight) {
        overlay.classList.add('night');
        createStars(overlay, 30);
    } else if (weatherText.includes('晴')) {
        overlay.classList.add('sunny');
    }
    // 多云、阴等其他天气不添加特殊效果
}
/**
 * 创建雨滴效果元素
 * @param {HTMLElement} container - 容器元素
 * @param {number} count - 雨滴数量
 */
function createRaindrops(container, count) {
    for (let i = 0; i < count; i++) {
        const drop = document.createElement('div');
        drop.className = 'raindrop';
        drop.style.left = Math.random() * 100 + '%';
        drop.style.animationDuration = (Math.random() * 0.5 + 0.5) + 's';
        drop.style.animationDelay = Math.random() * 2 + 's';
        drop.style.opacity = Math.random() * 0.5 + 0.3;
        container.appendChild(drop);
    }
}
/**
 * 创建雪花效果元素
 * @param {HTMLElement} container - 容器元素
 * @param {number} count - 雪花数量
 */
function createSnowflakes(container, count) {
    for (let i = 0; i < count; i++) {
        const flake = document.createElement('div');
        flake.className = 'snowflake';
        flake.style.left = Math.random() * 100 + '%';
        flake.style.width = (Math.random() * 6 + 4) + 'px';
        flake.style.height = flake.style.width;
        flake.style.animationDuration = (Math.random() * 3 + 4) + 's';
        flake.style.animationDelay = Math.random() * 5 + 's';
        flake.style.opacity = Math.random() * 0.5 + 0.3;
        container.appendChild(flake);
    }
}
/**
 * 创建星星效果元素
 * @param {HTMLElement} container - 容器元素
 * @param {number} count - 星星数量
 */
function createStars(container, count) {
    for (let i = 0; i < count; i++) {
        const star = document.createElement('div');
        star.className = 'star';
        star.style.left = Math.random() * 100 + '%';
        star.style.top = Math.random() * 60 + '%';
        star.style.animationDuration = (Math.random() * 2 + 1) + 's';
        star.style.animationDelay = Math.random() * 3 + 's';
        container.appendChild(star);
    }
}
/**
 * 渲染天气（今 / 明两张卡片）
 * @param {{today?: Object, tomorrow?: Object}} weather
 */
function renderWeather(weather) {
    if (!weather) return;
    if (weather.today) updateWeatherInfo(weather.today);
    if (weather.tomorrow) updateWeatherInfo(weather.tomorrow, '1');
}
/**
 * 天气不可用时的占位：保留卡片位置并提供重试入口，而不是把整块永久隐藏
 * @param {string} reason - 展示给用户的简短说明
 */
function markWeatherUnavailable(reason) {
    const container = document.querySelector('.weather-container');
    if (!container) return;
    container.style.display = '';
    container.classList.add('weather-unavailable');
    container.title = '点击重新获取天气';
    const todayDate = document.getElementById('weather-date');
    if (todayDate) todayDate.innerText = '天气数据暂不可用';
    const tomorrowDate = document.getElementById('weather-date1');
    if (tomorrowDate) tomorrowDate.innerText = '明天';
    ['weather-description', 'weather-description1'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerText = reason || '稍后自动重试';
    });
    ['weather-temperature', 'weather-temperature1'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerText = '—';
    });
    ['weather-humidity', 'weather-humidity1', 'weather-wind', 'weather-wind1'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerText = '';
    });
}
// 天气失败后的自动重试（同一时刻只保留一个定时器）
let weatherRetryTimer = null;
function scheduleWeatherRetry(delay = 60000) {
    if (weatherRetryTimer) return;
    weatherRetryTimer = setTimeout(() => {
        weatherRetryTimer = null;
        fetchWeather();
    }, delay);
}
/**
 * 天气容器：失败状态下点击卡片或网络恢复时立即重试
 */
function initWeatherRetry() {
    const container = document.querySelector('.weather-container');
    if (!container || container.dataset.retryBound === '1') return;
    container.dataset.retryBound = '1';
    container.addEventListener('click', () => {
        if (container.classList.contains('weather-unavailable')) fetchWeather();
    });
    window.addEventListener('online', () => {
        if (container.classList.contains('weather-unavailable')) fetchWeather();
    });
}
/**
 * 本地日期字符串 YYYY-MM-DD，用于判断天气缓存是否还是"今天"的
 */
function localDateString() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/**
 * 获取天气数据：先渲染缓存（6 小时内且日期是今天）保证首屏有内容，再请求网络；
 * 网络失败时保留缓存内容，没有缓存则显示占位并 60s 后自动重试。
 */
async function fetchWeather() {
    let cached = null;
    try {
        cached = await getCachedWeather(6 * 60 * 60 * 1000);
        // 昨天的缓存不能当成今天的天气展示
        if (cached && cached.today && cached.today.fxDate !== localDateString()) cached = null;
    } catch (err) {
        console.warn('读取天气缓存失败:', err);
    }
    if (cached) renderWeather(cached);

    try {
        const weather = await getWeather();
        renderWeather(weather);
        const container = document.querySelector('.weather-container');
        if (container) {
            container.classList.remove('weather-unavailable');
            container.removeAttribute('title');
        }
        if (weatherRetryTimer) {
            clearTimeout(weatherRetryTimer);
            weatherRetryTimer = null;
        }
    } catch (err) {
        console.error('获取天气数据失败:', err);
        if (cached) {
            const container = document.querySelector('.weather-container');
            if (container) container.title = '网络不可用，当前显示的是缓存数据';
        } else {
            markWeatherUnavailable('稍后自动重试');
            showNotification('天气数据源暂不可用，稍后自动重试', 'error');
        }
        scheduleWeatherRetry();
    }
}
// 主题切换功能
function initThemeToggle() {
    const themeToggleBtn = document.querySelector('.theme-toggle');
    // 从localStorage获取保存的主题
    const savedTheme = localStorage.getItem('theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    updateThemeButton(savedTheme);
    setRandomBackground(savedTheme); // 设置对应主题的背景色
    themeToggleBtn.addEventListener('click', () => {
        const currentTheme = document.documentElement.getAttribute('data-theme');
        const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', newTheme);
        localStorage.setItem('theme', newTheme);
        updateThemeButton(newTheme);
        setRandomBackground(newTheme); // 切换主题时更新背景色
    });
}
function updateThemeButton(theme) {
    const themeIcon = document.querySelector('.theme-toggle .icon');
    const themeText = document.querySelector('.theme-toggle span');
    if (!themeIcon || !themeText) return;
    const use = themeIcon.querySelector('use');
    const isDark = theme === 'dark';
    if (use) use.setAttribute('href', isDark ? '#i-moon' : '#i-sun');
    themeText.textContent = isDark ? '切换亮色' : '切换暗色';
}
// 监听便签变化（同页保存、日历勾选、其他标签页修改都会触发）
onNotesChanged(() => { renderNotes(); });
// 初始化
document.addEventListener('DOMContentLoaded', () => {
    const savedTheme = localStorage.getItem('theme') || 'light';
    setRandomBackground(savedTheme); // 使用保存的主题初始化背景色
    updateClock();
    setInterval(updateClock, 1000);
    renderNotes();
    updateHolidayCountdown();
    initWeatherRetry(); // 失败状态下点击卡片 / 网络恢复时重试
    fetchWeather(); // 获取天气数据（先缓存后网络）
    setInterval(updateHolidayCountdown, 86400000); // 每天更新一次
    initThemeToggle(); // 初始化主题切换功能
    initIndexJson(); // 初始化index.json
});
    // 初始化新闻选项卡
    document.querySelectorAll('.tab-button').forEach(button => {
        button.addEventListener('click', () => {
            document.querySelectorAll('.tab-button').forEach(btn => btn.classList.remove('active'));
            document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
            button.classList.add('active');
            document.getElementById(button.dataset.tab).classList.add('active');
            getNewspaperDetail(parseInt(button.dataset.count, 10));
        });
    });
async function initIndexJson() {
    try {
        // 从 JSON 文件中读取每日提示语
        const response = await fetch('./index.json');
        
        let dailyMessages_ = await response.json();
        
        dailyMessages = dailyMessages_[0].weekly_cute_copies;
        
        //用户昵称
        // 用户昵称
        const personNicknameElement = document.getElementById('person_nickname');
        if (personNicknameElement) {
            personNicknameElement.textContent = dailyMessages_[0].person_nickname;
        }
        // 网站导航
        const navigationSites = dailyMessages_[0].navigation_sites;
        const navigationDiv = document.getElementById('navigation_sites');
        if (navigationDiv) {
            // 清空现有导航链接
            navigationDiv.innerHTML = '';
            // 遍历导航网站数据并创建链接元素
            navigationSites.forEach(site => {
                const link = document.createElement('a');
                link.href = site.url;
                link.className = 'nav-item';
                link.target = '_blank';
                link.innerHTML = `
                    <span class="nav-icon">${site.name.charAt(0)}</span>
                    <span>${site.name}</span>
                `;
                navigationDiv.appendChild(link);
            });
        }
    } catch (error) {
    }
}
/**
 * 更新左侧节假日卡片：取最近的两个节日/纪念日
 * 日期全部来自 holidays.js（节气为天文计算、农历节日按农历换算），
 * 每次重建卡片，避免过期卡片残留在页面上。
 */
async function updateHolidayCountdown() {
    const section = document.querySelector('.holiday-section');
    if (!section) return;

    let container = section.querySelector('.holiday-cards-container');
    if (!container) {
        container = document.createElement('div');
        container.className = 'holiday-cards-container';
        section.appendChild(container);
    }

    let upcoming = [];
    try {
        upcoming = await getUpcomingHolidays(new Date(), 2);
    } catch (error) {
        console.error('计算节假日失败:', error);
        return;
    }

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    container.innerHTML = '';
    upcoming.forEach(holiday => {
        container.appendChild(createHolidayCard(holiday, todayStart));
    });
}
/**
 * 构建一张节假日倒计时卡片（DOM 方式，避免名称/备注里的特殊字符破坏结构）
 * @param {{name: string, date: Date, description: string}} holiday
 * @param {Date} todayStart 今天零点
 */
function createHolidayCard(holiday, todayStart) {
    const card = document.createElement('div');
    card.className = 'holiday-card';
    card.style.display = 'flex';

    const icon = document.createElement('div');
    icon.className = 'holiday-icon';
    if (holiday.description) {
        const img = document.createElement('img');
        img.src = 'images/1.jpg';
        img.alt = '';
        img.style.cssText = 'width: 28px;height: 28px;border-radius: 6px;';
        icon.appendChild(img);
    } else {
        icon.textContent = holiday.name.slice(0, 1);
    }

    const info = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'holiday-info';
    name.textContent = holiday.name;

    const mini = document.createElement('div');
    mini.className = 'holiday-info-mini';
    const daysDiff = Math.ceil((holiday.date - todayStart) / 86400000);
    let countdownText;
    if (daysDiff === 0) {
        countdownText = `🎉 今天是${holiday.name}！`;
    } else if (daysDiff === 1) {
        countdownText = `明天就是${holiday.name}了！`;
    } else {
        countdownText = `距离${holiday.name}还有 ${daysDiff} 天`;
    }
    mini.textContent = holiday.description ? `${countdownText} ${holiday.description}` : countdownText;

    info.appendChild(name);
    info.appendChild(mini);
    card.appendChild(icon);
    card.appendChild(info);
    return card;
}

// 处理动态 GIF 图片的鼠标事件
const dynamicGif = document.getElementById('dynamic-gif');
const tooltip = document.querySelector('.tooltip');
let isClicked = false;
// 每日提示语
let dailyMessages = {};
// 获取当天的随机一条消息
function getDailyMessage() {
    const day = new Date().getDay(); // 获取当前是星期几（0-6）
    const messages = dailyMessages[day];
    const randomIndex = Math.floor(Math.random() * messages.length);
    return messages[randomIndex];
}
// 鼠标悬停事件
dynamicGif.addEventListener('mouseenter', () => {
    if (!isClicked) {
        dynamicGif.src = 'images/IMG_4386.gif';
    }
    // 显示提示框
    tooltip.textContent = getDailyMessage();
    tooltip.style.display = 'block';
});
// 鼠标离开事件
dynamicGif.addEventListener('mouseleave', () => {
    if (!isClicked) {
        dynamicGif.src = 'images/IMG_4388.gif';
    }
    // 隐藏提示框
    tooltip.style.display = 'none';
});
// 鼠标点击事件
dynamicGif.addEventListener('click', () => {
    if (!isClicked) {
        dynamicGif.src = 'images/IMG_4387.gif';
        isClicked = true;
    } else {
        dynamicGif.src = 'images/IMG_4388.gif';
        isClicked = false;
    }
});
/**
 * 获取本地日期的 ISO 格式字符串，将日期转换为本地时间的 ISO 格式并分割日期和时间部分。
 * @param {Date} date - 要转换的日期对象。
 * @returns {Array<string>} - 包含本地日期和时间的数组，索引 0 为日期，索引 1 为时间。
 */
function getLocalISODate(date) {
    // 计算时区偏移量（分钟）转换为毫秒
    const offset = date.getTimezoneOffset() * 60000;
    // 通过减去时区偏移量来修正日期，得到本地时间
    const adjustedDate = new Date(date - offset);
    // 将修正后的日期转换为 ISO 格式字符串，并按 'T' 分割，返回包含日期和时间的数组
    return adjustedDate.toISOString().split('T');
}

// 添加复选框事件监听（按 id 更新，避免排序后下标错位）
scheduleContent.addEventListener('change', async (e) => {
    if (!e.target.classList.contains('rili-checkbox')) return;
    const id = e.target.dataset.id;
    if (!id) return;
    await setNoteCompleted(id, e.target.checked);
    const noteText = e.target.closest('.schedule-item')?.querySelector('.note-text');
    if (noteText) noteText.classList.toggle('completed', e.target.checked);
    window.dispatchEvent(new Event('calendar:refresh'));
});
document.addEventListener('DOMContentLoaded', () => {
    // 初始化便签快捷按钮
    const quickTitleButtonsContainer = document.querySelector('.quick-title-buttons');
    if (quickTitleButtonsContainer) {
        quickTitleButtonsContainer.addEventListener('click', (event) => {
            if (event.target.tagName === 'BUTTON') {
                document.getElementById('note-title-input').value = event.target.textContent;
            }
        });
    }
    
    // 初始化日期时间输入框
    const dateStr = getLocalISODate(new Date());
    document.getElementById('reminder-date').value = dateStr[0];
    document.getElementById('reminder-time').value = '00:00';
    
    // 初始化节假日编辑弹窗
    const holidayJsonTextarea = document.getElementById('holiday-json');
    const holidayWorkJsonTextarea = document.getElementById('holiday-work-json');
    const indexJsonTextarea = document.getElementById('index-json');
    const saveButton = document.getElementById('save-button');
    const saveHolidayWorkButton = document.getElementById('save-holiday-work-button');
    const saveIndexkButton = document.getElementById('save-index-button');
    // 读取holidays.json文件（ponytail: 统一使用 ./ 路径）
    fetch('./holidays.json')
        .then(response => response.json())
        .then(data => {
            holidayJsonTextarea.value = JSON.stringify(data, null, 2);
        });
    // 读取holiday-work.json文件
    fetch('./holiday-work.json')
        .then(response => response.json())
        .then(data => {
            holidayWorkJsonTextarea.value = JSON.stringify(data, null, 2);
        });
    // 读取index.json文件
    fetch('./index.json')
        .then(response => response.json())
        .then(data => {
            indexJsonTextarea.value = JSON.stringify(data, null, 2);
        });
    // 保存修改
    saveButton.addEventListener('click', () => {
        try {
            const newData = JSON.parse(holidayJsonTextarea.value);
            modalAll.style.display = 'block';
            // 使用FileSystem Access API保存数据到holidays.json
            try {
                // ... existing code ...
                (async () => {
                    try {
                        const handle = await window.showSaveFilePicker({
                            suggestedName: 'holidays.json',
                            types: [{
                                description: 'JSON 文件',
                                accept: { 'application/json': ['.json'] }
                            }]
                        });
                        const writable = await handle.createWritable();
                        await writable.write(JSON.stringify(newData, null, 2));
                        await writable.close();
                        
                        // 显示成功提示
                        showNotification('操作成功！', 'success');
                        modalAll.style.display = 'none';
                        // 新增刷新页面功能
                        window.location.reload();
                    } catch (error) {
                        if (error.name === 'AbortError') {
                            // 用户取消了保存操作，可选择记录日志或忽略
                            
                        } else {
                            // 处理其他错误
                            console.error('保存文件时发生错误:', error);
                        }
                        modalAll.style.display = 'none';
                        // 显示失败提示
                        showNotification('操作失败，请重试！', 'error');
                    }
                })();
                // ... existing code ...
            } catch (error) {
                if (error.name === 'AbortError') {
                    // 用户取消了保存操作
                    
                    return;
                } else {
                    console.error('保存文件时出错:', error);
                }
                modalAll.style.display = 'none';
                // 显示失败提示
                showNotification('操作失败，请重试！', 'error');
            }
        } catch (error) {
            modalAll.style.display = 'none';
            // 显示失败提示
            showNotification('JSON格式错误，请检查输入！', 'error');
        }
    });
    // 保存修改
    saveHolidayWorkButton.addEventListener('click', () => {
        try {
            const newData = JSON.parse(holidayWorkJsonTextarea.value);
            modalAll.style.display = 'block';
            // 使用FileSystem Access API保存数据到holidays.json
            try {
                (async () => {
                    try {
                        const handle = await window.showSaveFilePicker({
                            suggestedName: 'holiday-work.json',
                            types: [{
                                description: 'JSON 文件',
                                accept: { 'application/json': ['.json'] }
                            }]
                        });
                        const writable = await handle.createWritable();
                        await writable.write(JSON.stringify(newData, null, 2));
                        await writable.close();
                        
                        // 显示成功提示
                        showNotification('操作成功！', 'success');
                        modalAll.style.display = 'none';
                        // 新增刷新页面功能
                        window.location.reload();
                    } catch (error) {
                        if (error.name === 'AbortError') {
                            // 用户取消了保存操作，可选择记录日志或忽略
                            
                        } else {
                            // 处理其他错误
                            console.error('保存文件时发生错误:', error);
                        }
                        modalAll.style.display = 'none';
                        // 显示失败提示
                        showNotification('操作失败，请重试！', 'error');
                    }
                })();
            } catch (error) {
                console.error('保存文件时出错:', error);
                modalAll.style.display = 'none';
                // 显示失败提示
                showNotification('操作失败，请重试！', 'error');
            }
        } catch (error) {
            modalAll.style.display = 'none';
            // 显示失败提示
            showNotification('JSON格式错误，请检查输入！', 'error');
        }
    });
    //saveIndexkButton保持用户导航信息修改
    saveIndexkButton.addEventListener('click', () => {
        try {
            const newData = JSON.parse(indexJsonTextarea.value);
            modalAll.style.display = 'block';
            // 使用FileSystem Access API保存数据到holidays.json
            try {
                (async () => {
                    try {
                        const handle = await window.showSaveFilePicker({
                            suggestedName: 'index.json',
                            types: [{
                                description: 'JSON 文件',
                                accept: { 'application/json': ['.json'] }
                            }]
                        });
                        const writable = await handle.createWritable();
                        await writable.write(JSON.stringify(newData, null, 2));
                        await writable.close();
                        
                        // 显示成功提示
                        showNotification('操作成功！', 'success');
                        modalAll.style.display = 'none';
                        // 新增刷新页面功能
                        window.location.reload();
                    } catch (error) {
                        if (error.name === 'AbortError') {
                            // 用户取消了保存操作，可选择记录日志或忽略
                            
                        } else {
                            // 处理其他错误
                            console.error('保存文件时发生错误:', error);
                        }
                        modalAll.style.display = 'none';
                        // 显示失败提示
                        showNotification('操作失败，请重试！', 'error');
                    }
                })();
            } catch (error) {
                console.error('保存文件时出错:', error);
                modalAll.style.display = 'none';
                // 显示失败提示
                showNotification('操作失败，请重试！', 'error');
            }
        } catch (error) {
            modalAll.style.display = 'none';
            // 显示失败提示
            showNotification('JSON格式错误，请检查输入！', 'error');
        }
    });
});
// 获取设置按钮和编辑框
const settingsBtn = document.getElementById('settings-btn');//设置自定义节假日
const settingsHolidayWorkBtn = document.getElementById('settings-holiday-work-btn');//设置工作日调休
const settingsIndexBtn = document.getElementById('settings-index-btn');//设置主页导航昵称
const newspaperBtn = document.getElementById('newspaper-btn');// 新增资讯
// 关闭节假日编辑弹窗
const holidayEditor = document.getElementById('holiday-editor');
const holidayWorkEditor = document.getElementById('holiday-work-editor');
const indexEditor = document.getElementById('index-editor');
const newspaperDetails = document.getElementById('newspaper-details');
const modalOverlay = document.getElementById('modal-overlay');
const modalAll = document.getElementById('modal-all');
// 点击关闭按钮关闭编辑框
const holidayEditorClose = document.querySelector('#holiday-editor .close');
if (holidayEditorClose) {
    holidayEditorClose.addEventListener('click', () => {
        if (holidayEditor) {
            holidayEditor.style.display = 'none';
            modalOverlay.style.display = 'none';
        }
    });
}
// 点击关闭按钮关闭编辑框
const holidayWorkEditorClose = document.querySelector('#holiday-work-editor .close');
if (holidayWorkEditorClose) {
    holidayWorkEditorClose.addEventListener('click', () => {
        if (holidayWorkEditor) {
            holidayWorkEditor.style.display = 'none';
            modalOverlay.style.display = 'none';
        }
    });
}
// 点击关闭按钮关闭编辑框
const indexEditorClose = document.querySelector('#index-editor .close');
if (indexEditorClose) {
    indexEditorClose.addEventListener('click', () => {
        if (indexEditor) {
            indexEditor.style.display = 'none';
            modalOverlay.style.display = 'none';
        }
    });
}
// 点击关闭按钮关闭编辑框
const newspaperDetailsClose = document.querySelector('#newspaper-details .close');
if (newspaperDetailsClose) {
    newspaperDetailsClose.addEventListener('click', () => {
        if (newspaperDetails) {
            newspaperDetails.style.display = 'none';
            modalOverlay.style.display = 'none';
        }
    });
}
// 点击设置按钮弹出编辑框
settingsBtn.addEventListener('click', () => {
    holidayEditor.style.display = holidayEditor.style.display === 'none' ? 'block' : 'none';
    modalOverlay.style.display = modalOverlay.style.display === 'none' ? 'block' : 'none';
});
// 点击设置按钮弹出编辑框
settingsHolidayWorkBtn.addEventListener('click', () => {
    holidayWorkEditor.style.display = holidayWorkEditor.style.display === 'none' ? 'block' : 'none';
    modalOverlay.style.display = modalOverlay.style.display === 'none' ? 'block' : 'none';
});
// 点击设置按钮弹出编辑框
settingsIndexBtn.addEventListener('click', () => {
    indexEditor.style.display = indexEditor.style.display === 'none' ? 'block' : 'none';
    modalOverlay.style.display = modalOverlay.style.display === 'none' ? 'block' : 'none';
});
// 点击设置按钮弹出编辑框
newspaperBtn.addEventListener('click', () => {
    const isHidden = newspaperDetails.style.display === 'none';
    newspaperDetails.style.display = isHidden ? 'block' : 'none';
    // 安全判断：modalOverlay 可能为 null
    if (modalOverlay) {
        modalOverlay.style.display = isHidden ? 'block' : 'none';
    }
    if (isHidden) {
        // 弹窗打开：清空所有 tab 内容，避免残留旧数据
        HOT_SOURCES.forEach((_, i) => {
            const tab = document.getElementById('tab' + (i + 1));
            if (tab) tab.innerHTML = '';
        });
        // 立即加载第一个 tab，不需要延迟
        getNewspaperDetail(0);
    }
});
// 显示节假日编辑弹窗和遮罩
function showHolidayEditor() {
    document.getElementById('modal-overlay').style.display = 'block';
    document.getElementById('holiday-editor').style.display = 'block';
}
// 隐藏节假日编辑弹窗和遮罩
function hideHolidayEditor() {
    document.getElementById('modal-overlay').style.display = 'none';
    document.getElementById('holiday-editor').style.display = 'none';
}
// 假设保存按钮点击事件
const saveButton = document.getElementById('save-button');
if (saveButton) {
    saveButton.addEventListener('click', hideHolidayEditor);
}
// 假设关闭按钮点击事件
const closeHolidayEditor = document.querySelector('#holiday-editor .close');
if (closeHolidayEditor) {
    closeHolidayEditor.addEventListener('click', hideHolidayEditor);
}
// 显示节假日编辑弹窗和遮罩
function showHolidayWorkEditor() {
    document.getElementById('modal-overlay').style.display = 'block';
    document.getElementById('holiday-work-editor').style.display = 'block';
}
// 隐藏节假日编辑弹窗和遮罩
function hideHolidayWorkEditor() {
    document.getElementById('modal-overlay').style.display = 'none';
    document.getElementById('holiday-work-editor').style.display = 'none';
}
// 假设保存按钮点击事件
const saveHolidayWorkButton = document.getElementById('save-holiday-work-button');
if (saveHolidayWorkButton) {
    saveHolidayWorkButton.addEventListener('click', hideHolidayWorkEditor);
}
// 假设关闭按钮点击事件
const closeHolidayWorkEditor = document.querySelector('#holiday-work-editor .close');
if (closeHolidayWorkEditor) {
    closeHolidayWorkEditor.addEventListener('click', hideHolidayWorkEditor);
}
// 显示节假日编辑弹窗和遮罩
function showIndexEditor() {
    document.getElementById('modal-overlay').style.display = 'block';
    document.getElementById('index-editor').style.display = 'block';
}
// 隐藏节假日编辑弹窗和遮罩
function hideIndexEditor() {
    document.getElementById('modal-overlay').style.display = 'none';
    document.getElementById('index-editor').style.display = 'none';
}
// 假设保存按钮点击事件
const saveIndexButton = document.getElementById('save-index-button');
if (saveIndexButton) {
    saveIndexButton.addEventListener('click', hideIndexEditor);
}
// 假设关闭按钮点击事件
const closeIndexEditor = document.querySelector('#index-editor .close');
if (closeIndexEditor) {
    closeIndexEditor.addEventListener('click', hideIndexEditor);
}
/**
 * 显示提示弹窗
 * @param {string} message - 提示信息
 * @param {string} type - 提示类型，'success' 或 'error'
 */
function showNotification(message, type) {
    const notification = document.getElementById('notification');
    const messageElement = document.getElementById('notification-message');
    // 设置提示信息和类型
    messageElement.textContent = message;
    notification.className = `notification ${type}`;
    // 添加显示类名，触发滑动动画
    notification.classList.add('show');
    notification.style.display = 'block';
    // 5 秒后移除显示类名，添加隐藏类名，触发渐变动画
    setTimeout(() => {
        notification.classList.remove('show');
        notification.classList.add('hide');
        // 动画结束后隐藏弹窗并移除隐藏类名
        setTimeout(() => {
            notification.style.display = 'none';
            notification.classList.remove('hide');
        }, 500);
    }, 5000);
}
// 全屏功能实现
document.querySelector('.fullscreen-toggle').addEventListener('click', function () {
    if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(err => {
            console.error('全屏错误:', err);
        });
    } else {
        if (document.exitFullscreen) {
            document.exitFullscreen();
        }
    }
});
/**
 * 新闻资讯模块 —— 数据由 js/data-sources.js 提供
 * 主源为 uapis 聚合热榜（微博/百度/B站/抖音/少数派/历史上的今天），
 * 主源失败时按 data-sources.js 内的策略降级，最后回落到本地缓存。
 * 栏目顺序与页面 data-count、data-sources.js 的 HOT_SOURCES 保持一致。
 */

/**
 * HTML 转义：热榜标题来自第三方，直接拼 innerHTML 会被引号/尖括号破坏结构
 */
function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[ch]);
}
/**
 * 只放行 http(s) 链接，避免第三方数据里出现 javascript: 之类的协议
 */
function safeUrl(raw) {
    const url = String(raw == null ? '' : raw).trim();
    return /^https?:\/\//i.test(url) ? url : '';
}
/**
 * 缓存时间戳格式化为「MM-DD HH:mm」
 */
function formatCacheTime(timestamp) {
    if (!timestamp) return '';
    const d = new Date(timestamp);
    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/**
 * 获取新闻详情数据并显示在页面上
 * @param {number} index - 标签页索引（0-5），对应 HOT_SOURCES 数组下标
 */
async function getNewspaperDetail(index) {
    const source = HOT_SOURCES[index];
    const element = document.getElementById(`tab${index + 1}`);
    if (!source || !element) {
        console.error('未知的新闻源索引:', index);
        return;
    }
    modalAll.style.display = 'block';
    if (element.dataset.rendered !== '1') {
        element.innerHTML = '<div class="news-note">加载中…</div>';
    }
    try {
        const result = await getHotList(index);
        const note = result.stale
            ? `<div class="news-note">数据源暂时不可用，显示 ${escapeHtml(formatCacheTime(result.updatedAt))} 的缓存</div>`
            : '';
        element.innerHTML = note + generateNewsHtml(result.list);
        element.dataset.rendered = '1';
    } catch (error) {
        console.error(`获取${source.name}热榜失败:`, error);
        element.innerHTML = '<div class="news-note">热榜暂时不可用，请稍后重试</div>';
        delete element.dataset.rendered;
        showNotification(`获取${source.name}热榜失败，请稍后重试`, 'error');
    } finally {
        modalAll.style.display = 'none';
    }
}
/**
 * 生成新闻列表 HTML
 * @param {Array<{title: string, url: string, hot: string}>} list - 归一化后的新闻条目
 * @returns {string} HTML 字符串
 */
function generateNewsHtml(list) {
    return list.slice(0, 30).map((item, i) => {
        const title = item.title || '';
        const truncatedTitle = title.length > 40
            ? title.slice(0, 40) + '...'
            : title;
        const href = safeUrl(item.url);
        // 历史上的今天等来源没有链接，渲染为纯文本，避免出现点不动的死链
        const content = href
            ? `<a class="news-link" title="${escapeHtml(title)}" href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">${escapeHtml(truncatedTitle)}</a>`
            : `<span class="news-link" title="${escapeHtml(title)}">${escapeHtml(truncatedTitle)}</span>`;
        return `<div class="news-item">
            <span class="news-index">${i + 1}.</span>
            ${content}
        </div>`;
    }).join('');
}
// 选项卡切换功能

// （自动刷新功能已迁移到 content script：js/content-autorefresh.js，作用于普通网页，不作用于本新标签页）
