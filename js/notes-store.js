/**
 * notes-store.js — 便签存储层
 *
 * 为什么改：
 * 1. 原来便签放在 localStorage：只有 5 MB、按扩展 origin 存、不参与 chrome.storage
 *    的配额与清理策略，也没有任何变更通知机制。
 * 2. 原实现用「排序后的 DOM 下标」去操作「未排序数组」，一旦排序结果与上次保存不同
 *    就会删错/勾错便签。这里给每条便签一个稳定 id，所有增删改按 id 定位。
 * 3. 旧数据（localStorage.notes）在首次读取时自动迁移到 chrome.storage.local，
 *    迁移成功后删除旧键，避免两份数据不一致。
 *
 * 兼容：在没有 chrome.storage 的环境（本地直接打开的测试页）自动退化为 localStorage，
 * 便于脱离扩展调试。
 */

const NOTE_STORE_KEY = 'notes';
const LEGACY_KEY = 'notes';
const DAY_MS = 86400000;
const CHANGE_EVENT = 'notes:changed';

function hasChromeStorage() {
    try {
        return typeof chrome !== 'undefined' && !!chrome.storage && !!chrome.storage.local;
    } catch (e) {
        return false;
    }
}

/**
 * 生成稳定 id（时间戳 + 随机串，足够避免碰撞）
 */
export function createNoteId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/**
 * 补齐字段与 id，容忍历史数据缺字段
 */
export function normalizeNote(note) {
    const source = note && typeof note === 'object' ? note : {};
    return {
        id: typeof source.id === 'string' && source.id ? source.id : createNoteId(),
        title: String(source.title == null ? '' : source.title),
        text: String(source.text == null ? '' : source.text),
        time: String(source.time == null ? '' : source.time),
        completed: !!source.completed,
        reminder: String(source.reminder == null ? '' : source.reminder)
    };
}

function reminderTime(note) {
    const value = new Date(note.reminder).getTime();
    return isNaN(value) ? Number.MAX_SAFE_INTEGER : value;
}

/**
 * 排序：未过期按提醒时间升序，已过期排在最后（与旧行为一致）
 */
export function sortNotes(notes) {
    const cutoff = new Date(Date.now() - DAY_MS);
    cutoff.setHours(23, 59, 59, 999);
    const cutoffTime = cutoff.getTime();
    return notes.slice().sort((a, b) => {
        const aTime = reminderTime(a);
        const bTime = reminderTime(b);
        const aExpired = aTime < cutoffTime;
        const bExpired = bTime < cutoffTime;
        if (aExpired && !bExpired) return 1;
        if (!aExpired && bExpired) return -1;
        return aTime - bTime;
    });
}

function readLegacyNotes() {
    try {
        const raw = JSON.parse(localStorage.getItem(LEGACY_KEY) || '[]');
        return Array.isArray(raw) ? raw : [];
    } catch (e) {
        return [];
    }
}

function clearLegacyNotes() {
    try {
        localStorage.removeItem(LEGACY_KEY);
    } catch (e) {
        // 忽略：隐私模式等场景可能禁止写 localStorage
    }
}

function dispatchChange(list, origin) {
    try {
        window.dispatchEvent(new CustomEvent(CHANGE_EVENT, {
            detail: { notes: list, origin: origin || 'local' }
        }));
    } catch (e) {
        // 非浏览器环境（Node 测试）忽略
    }
}

async function readStoredNotes() {
    if (hasChromeStorage()) {
        try {
            const res = await chrome.storage.local.get(NOTE_STORE_KEY);
            const value = res && res[NOTE_STORE_KEY];
            if (Array.isArray(value)) return value;
            return null;
        } catch (e) {
            return null;
        }
    }
    if (typeof localStorage === 'undefined') return null;
    return readLegacyNotes();
}

/**
 * 写入便签（内部调用可传 silent 阻止事件，避免自触发循环）
 */
export async function saveNotes(notes, options = {}) {
    const list = Array.isArray(notes) ? notes.map(normalizeNote) : [];
    if (hasChromeStorage()) {
        try {
            await chrome.storage.local.set({ [NOTE_STORE_KEY]: list });
        } catch (e) {
            console.error('保存便签失败:', e);
            return list;
        }
    } else if (typeof localStorage !== 'undefined') {
        try {
            localStorage.setItem(LEGACY_KEY, JSON.stringify(list));
        } catch (e) {
            console.error('保存便签失败（localStorage）:', e);
            return list;
        }
    }
    if (!options.silent) dispatchChange(list, 'save');
    return list;
}

/**
 * 首次使用时把旧 localStorage 数据迁移到 chrome.storage.local
 */
async function migrateLegacyNotes() {
    const legacy = readLegacyNotes();
    if (legacy.length === 0) return null;
    const list = sortNotes(legacy.map(normalizeNote));
    await saveNotes(list, { silent: true });
    clearLegacyNotes();
    console.info(`已迁移 ${list.length} 条便签到 chrome.storage.local`);
    return list;
}

/**
 * 读取全部便签（已排序、已补 id）
 */
export async function loadNotes() {
    let list = await readStoredNotes();

    if (list === null) {
        // 存储里还没有数据：尝试迁移旧 localStorage
        list = (await migrateLegacyNotes()) || [];
    } else if (list.length === 0) {
        // 存储为空也可能是首次升级，仅在旧数据存在时迁移一次
        const migrated = await migrateLegacyNotes();
        if (migrated) list = migrated;
    }

    const normalized = list.map(normalizeNote);
    const needsFix = normalized.some((note, index) => note.id !== list[index].id);
    if (needsFix) await saveNotes(normalized, { silent: true });
    return sortNotes(normalized);
}

/**
 * 新增一条便签
 * @param {{title: string, text?: string, reminder: string}} note
 */
export async function addNote(note) {
    const list = await loadNotes();
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const created = {
        title: note.title,
        text: note.text || note.title,
        time: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
        completed: false,
        reminder: note.reminder || '',
        id: createNoteId()
    };
    list.push(normalizeNote(created));
    return saveNotes(sortNotes(list));
}

/**
 * 按 id 删除
 */
export async function removeNote(id) {
    if (!id) return null;
    const list = await loadNotes();
    return saveNotes(list.filter(note => note.id !== id));
}

/**
 * 按 id 设置完成状态
 */
export async function setNoteCompleted(id, completed) {
    if (!id) return null;
    const list = await loadNotes();
    const target = list.find(note => note.id === id);
    if (!target) return list;
    target.completed = !!completed;
    return saveNotes(sortNotes(list));
}

/**
 * 监听外部（其他标签页 / 日历组件）的便签变化；同页写入会收到 notes:changed
 */
export function onNotesChanged(callback) {
    if (typeof callback !== 'function') return;

    if (hasChromeStorage() && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== 'local' || !changes[NOTE_STORE_KEY]) return;
            const value = changes[NOTE_STORE_KEY].newValue;
            callback(Array.isArray(value) ? sortNotes(value.map(normalizeNote)) : []);
        });
    } else if (typeof window !== 'undefined') {
        window.addEventListener('storage', event => {
            if (event.key !== LEGACY_KEY) return;
            callback(sortNotes(readLegacyNotes().map(normalizeNote)));
        });
    }

    if (typeof window !== 'undefined') {
        window.addEventListener(CHANGE_EVENT, event => {
            const detail = event.detail || {};
            callback(Array.isArray(detail.notes) ? sortNotes(detail.notes) : []);
        });
    }
}
