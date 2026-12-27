// 时间尺 (time-logger)
// Copyright © 2026 wowayou — https://github.com/wowayou/time-logger
// SPDX-License-Identifier: AGPL-3.0-or-later
// Commercial licensing available on request; contact via the repository above.
import { addDays, localDateKey, normalizeTimestamp, parseDateKey } from './time.js';
import { getLocale, t, tAll } from './i18n.js';

const KEY = 'timelog.v1';

/** @typedef {{ ok: false, reason: 'concurrent' | 'quota' | 'denied' | 'invalid', message?: string }} StorageWriteFailure */

/** Known browser storage failures are actionable; programming errors still throw.
 * @param {any} error
 * @returns {StorageWriteFailure}
 */
function storageWriteFailure(error) {
  if (error && (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED')) {
    return { ok: false, reason: 'quota' };
  }
  if (error && error.name === 'SecurityError') {
    return { ok: false, reason: 'denied', message: t('storage.denied') };
  }
  throw error;
}

// Critical reads return a failure without a fallback value. Callers must check
// ok before deriving a source record, preview, or CAS baseline. Rendering keeps
// its tolerant helpers below; their empty/default values never authorize writes.
/** @param {string} key @returns {{ ok: true, raw: string | null } | StorageWriteFailure} */
function readStorageChecked(key) {
  try {
    return { ok: true, raw: localStorage.getItem(key) };
  } catch (e) {
    return storageWriteFailure(e);
  }
}

/** Rendering tolerates invalid JSON. Checked readers distinguish it from a missing key.
 * @param {string | null} raw @returns {any}
 */
function parseStoredJson(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); }
  catch (e) {
    if (e instanceof SyntaxError) return null;
    throw e;
  }
}

// 仅缺键允许初始化。已有但读不成对象的原文不能成为写入或完整备份的基线。
/** @param {string} key @param {(value: any) => boolean} valid
 * @returns {{ ok: true, value: any, raw: string | null } | StorageWriteFailure}
 */
function readObjectChecked(key, valid) {
  const read = readStorageChecked(key);
  if (read.ok === false) return read;
  const value = parseStoredJson(read.raw);
  if (read.raw !== null && (!value || typeof value !== 'object' || Array.isArray(value) || !valid(value))) {
    return { ok: false, reason: 'invalid', message: t('storage.invalid') };
  }
  return { ok: true, value, raw: read.raw };
}

export const CONFIG_KEY = 'timelog.config';
export const THEME_KEY = 'timelog.theme';
export const SURFACE_KEY = 'timelog.surface';
export const DESKTOP_GLASS_KEY = 'timelog.desktopGlass';
export const VIEW_KEY = 'timelog.view';
export const SELECTED_DATE_KEY = 'timelog.selectedDate';
export const RECORD_MODE_KEY = 'timelog.recordMode';

/** @param {string | null | undefined} value @returns {'flat' | 'tactile'} */
export function normalizeSurface(value) {
  return value === 'tactile' ? 'tactile' : 'flat';
}
// v1.8.1：日视图时间轴行布局，设备偏好，不进备份。v1.8.2 起为全文 / 单行 / 按时长比例：
// 「全文」取代 v1.8.1 的「两行」并成为默认（维护者 2026-11-18 选定）。存量的 'double'
// 按「全文」读，不改写存储；缺失或非法值同样按默认「全文」。
export const TIMELINE_DENSITY_KEY = 'timelog.timelineDensity';
export const TIMELINE_DENSITIES = ['single', 'full', 'scaled'];
export const DEFAULT_TIMELINE_DENSITY = 'full';

/** @param {string | null | undefined} value @returns {string} */
export function normalizeTimelineDensity(value) {
  if (value === 'double') return 'full';
  return value && TIMELINE_DENSITIES.includes(value) ? value : DEFAULT_TIMELINE_DENSITY;
}
// v1.13.0：首屏统计卡片的图形——比例条（ratio，默认）或分布图（detail：日 / 周为热力格，
// 月 / 年为标签环形图）；日周月年共用一个选择。设备偏好，不进备份；只认 'detail'，
// 缺失或非法＝比例。取代 v1.12.0 的 timelog.dayHeat（时间轴底部热力条开关），旧键在
// 启动时删除（dropLegacyUiPreferences）。
export const DAY_DIAL_KEY = 'timelog.dayDial';
export const HERO_VISUAL_KEY = 'timelog.heroVisual';
export const LEGACY_DAY_HEAT_KEY = 'timelog.dayHeat';
// v1.16.2：「上次打开日」自 v21（2026-06-30）起只写不读——跨日回到今天的读取那时已删，
// 写入却一直留着。停写，存量键与 dayHeat 一样在启动时删除。
export const LEGACY_OPEN_DATE_KEY = 'timelog.openDate';

/** @param {string | null | undefined} value @returns {'ratio' | 'detail'} */
export function normalizeHeroVisual(value) {
  return value === 'detail' ? 'detail' : 'ratio';
}

/** 已无读者的旧界面偏好（v1.12.0 的 dayHeat、v21 起只写不读的 openDate）；删不掉（权限、隐私模式）也不影响任何功能。 */
export function dropLegacyUiPreferences() {
  for (const key of [LEGACY_DAY_HEAT_KEY, LEGACY_OPEN_DATE_KEY]) {
    try { localStorage.removeItem(key); } catch {}
  }
}
// SPEC-013：语言偏好。'' / 键缺失＝跟随系统。是**设备偏好不是用户数据**——
// 不进备份、导入不得改语言（与 timelog.theme 同类）。
export const LOCALE_KEY = 'timelog.locale';

// 非关键界面偏好存不下时，只保留当前页面会话内的选择。真实记录/config/句库
// 禁止经过此接口：它们必须明确报告写入失败，不能用内存值冒充已保存的数据。
/** @type {Map<string, string | null>} */
const uiPreferenceOverrides = new Map();

/** @param {string} key @returns {string | null} */
export function readUiPreference(key) {
  if (uiPreferenceOverrides.has(key)) return uiPreferenceOverrides.get(key) ?? null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** @param {string} key @param {string | null} value @returns {boolean} 是否已持久化 */
export function saveUiPreference(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    uiPreferenceOverrides.delete(key);
    return true;
  } catch {
    uiPreferenceOverrides.set(key, value);
    return false;
  }
}

/** @returns {string} 存储的语言偏好（'' ＝ 跟随系统） */
export function loadLocalePref() {
  return readUiPreference(LOCALE_KEY) || '';
}

/** @param {string} code 空串＝跟随系统 */
export function saveLocalePref(code) {
  saveUiPreference(LOCALE_KEY, code || null);
}

// SPEC-014 修复（维护者拍板方案 A，2026-08-01）：v78 之前 SUPPORTED_LOCALES 只有
// 'zh'，resolveLocale() 里按 navigator.languages 探测英文的分支从未真正生效过；
// 'en' 成为受支持语言后，任何**从未显式选过语言**（＝全部存量用户，这个开关
// 今天才出现）且**浏览器偏好英文**的设备，升级到 v78 后会被静默切成英文界面——
// 这不是他们的选择。一次性把这类用户钉在中文（持久化写入，而不是每次都在
// 内存里探测）；全新安装（timelog.v1 与 timelog.config 都不存在）不受影响，
// 继续走 navigator 探测，首次打开英文浏览器的新用户仍是英文。
const LOCALE_MIGRATED_KEY = 'timelog.localeMigrated.v1';

/**
 * 用独立的一次性标记键，而不是靠 `timelog.locale` 是否为空判断「是否已处理
 * 过」：用户后续可能显式选择「跟随系统」（语言开关三态之一），那个动作同样会
 * 清空 `timelog.locale`——如果复用同一个键当「已处理」标记，会把用户明确的
 * 「跟随系统」选择误判成「从未处理」，下次启动又被强行按回中文。
 *
 * 形态参照 `ensureFirstUsedDate`（老用户以最早本机记录日期迁移）：一次性、只
 * 读判定用的现有键，不改 `timelog.v1` 的任何内容；语言仍不进备份（SPEC-013
 * 已定）。**必须在 app.js 的 `init()` 里 `resolveLocale()` 之前调用**。
 */
export function ensureLegacyLocalePinned() {
  try {
    if (localStorage.getItem(LOCALE_MIGRATED_KEY)) return;
    localStorage.setItem(LOCALE_MIGRATED_KEY, '1');
    if (localStorage.getItem(LOCALE_KEY)) return;
    const hasData = Boolean(localStorage.getItem(KEY) || localStorage.getItem(CONFIG_KEY));
    if (hasData) localStorage.setItem(LOCALE_KEY, 'zh');
  } catch {
    /* 存不下就照常走 navigator 探测，不阻塞启动 */
  }
}
const FIRST_USED_DATE_KEY = 'timelog.firstUsedDate';
// v69（D11 追加）：第三桶显示名 漏损→偏航。**内部键 `leak` 不变**——所有存量
// config、备份 JSON 和 CSS 令牌（--leak/.chip-leak）都按键走，改键会要求数据迁移
// 且让旧备份读不回来。语义也随之调整：偏航＝偏离当前主线的时间，不是道德意义上
// 的浪费（维护者原话：适时地放空是必要的）。
// SPEC-013：保持**对象**形态而不是改成函数——测试直接 `import { BUCKETS }` 后读
// `BUCKETS.leak`，改形态会要求改既有断言（规格禁止）。值由 refreshBucketLabels()
// 按当前 locale 就地刷新（const 绑定不可变，内容可变）。
export const BUCKETS = { job: '', maintain: '', leak: '', unrecorded: '' };
export const BUCKET_ORDER = ['job', 'maintain', 'leak', 'unrecorded'];

/** 按当前 locale 刷新桶显示名。app.js 在 setLocale 之后调用。 */
export function refreshBucketLabels() {
  BUCKET_ORDER.forEach(key => { BUCKETS[key] = t('bucket.' + key); });
  return BUCKETS;
}
refreshBucketLabels();
const LEGACY_ALIASES = {
  '研究·学工具·逃避': { bucket: 'leak', longOk: false },
  '小說': { bucket: 'leak', longOk: false },
  '睡覺': { bucket: 'maintain', longOk: true },
  '標準活動塊': { bucket: 'maintain', longOk: false },
  '杂': { bucket: 'maintain', longOk: false },
  '網絡問題': { bucket: 'maintain', longOk: false },
  '網絡': { bucket: 'maintain', longOk: false },
  '求职推进': { bucket: 'job', longOk: false },
  '未知': { bucket: 'unrecorded', longOk: false }
};
// SPEC-013：保留标签 id。这是**数据**不是文案——它是 `timelog.config` 的键、
// 随完整备份导出、并按名字参与导入合并。翻译它＝改数据（旧备份读不回、
// 桶归类查不中），与 `leak` 桶键不改名同一条判据。显示名走 i18n 的
// `tag.unknown`，运行时其它文件一律 import 本常量、不再写字面量。
export const RESERVED_UNKNOWN_TAG = '未知';
// 阶段格言（v69，C13）三态：config 键缺失＝未设置（跟随默认）；空串＝显式隐藏；
// 非空＝自定义。恰等于默认文案时归一化回「未设置」，让没改过主意的用户在未来
// 默认文案更新时继续跟随，而不是被钉在旧句子上。
export function defaultMotto() {
  return t('motto.default');
}
const MOTTO_MAX_LEN = 60;

function normalizeMotto(raw) {
  if (typeof raw !== 'string') return undefined;
  // 末尾再 trim 一次：截断点恰好落在空格上时（第 60 个字符是空格）会留下尾空格，
  // 渲染成「…… 」。v70 修。
  const clean = raw.replace(/\s+/g, ' ').trim().slice(0, MOTTO_MAX_LEN).trim();
  // 对**所有** locale 的默认句都归一化回「未设置」：否则切一次语言，原本
  // 「跟随默认」的用户会被钉成「自定义」。
  return tAll('motto.default').includes(clean) ? undefined : clean;
}

// 展示层唯一入口：返回要显示的文案，'' 表示隐藏。
export function resolveMotto(config = loadConfig()) {
  return config.motto === undefined ? defaultMotto() : config.motto;
}

// ── v1.5.0 文字轮播（D31 显式修订 D11「格言不做多条轮换」）──────────────
// 用户导入一段喜欢的文字（书摘等），格言位置每天按顺序显示其中一句；单句格言保留，
// 二者在格言设置里二选一。**独立键**而非 config 字段：一本书的摘录可达几十 KB，
// config 在一次渲染里会被读很多次（年视图有读取次数守卫），不该为它背这个解析成本。
// 边界（D31）：不做收藏、出处、逐句编辑界面、历史、按阶段切换——文本框里的「每行
// 一句」就是全部管理界面。
export const QUOTES_KEY = 'timelog.quotes';
export const QUOTE_MAX_ITEMS = 1000;
// 规则须幂等：保存后文本框回填为每行一句，再存一次不得再变。≤100 字的行原样保留
// （用户刻意放在一行的两句话不会被拆开），>100 字才按句末标点切，切完仍 >160 硬切。
const QUOTE_SPLIT_OVER = 100;
const QUOTE_MAX_LEN = 160;
// 句末标点：。！？!?…；收尾标点另加 」』”’"'）)]。写成转义——运行时代码不放 CJK 字面量（audit）。
const QUOTE_TERMINATORS = '\u3002\uFF01\uFF1F!?\u2026';
const QUOTE_TRAILERS = `${QUOTE_TERMINATORS}\u300D\u300F\u201D\u2019"'\uFF09)]`;

/**
 * @typedef {Object} QuoteLibrary
 * @property {1} version
 * @property {boolean} enabled 格言位置是否用文字轮播替代单句格言（无句子时恒 false）
 * @property {string[]} items 每项一句，顺序即轮播顺序
 * @property {string} anchor YYYY-MM-DD：句子上次变更的那天，这天显示第一句；'' 表示未知
 */

// 长行按句末标点切开：连续的句末标点与紧随的收尾引号/括号归入本句；英文句点须后接
// 空白或行尾才算句末，避免把 3.14、e.g 这类切断。切出来不足 4 个字的碎片并回上一句——
// 并回时**保留它前面的空白**：v1.5.1 模糊测试发现「1. # 。」并成「1.# 。」后，重拆时
// 句点不再后接空白、边界随之改变，幂等被打破。原样保留子串，重拆才切得一模一样。
function splitSentences(line) {
  const out = [];
  let buf = '';
  const flush = () => {
    const piece = buf.trim();
    if (piece && piece.length < 4 && out.length) out[out.length - 1] += buf.trimEnd();
    else if (piece) out.push(piece);
    buf = '';
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    buf += ch;
    const next = line[i + 1] || '';
    const isEnd = QUOTE_TERMINATORS.includes(ch) || (ch === '.' && (next === '' || /\s/.test(next)));
    if (!isEnd) continue;
    while (i + 1 < line.length && QUOTE_TRAILERS.includes(line[i + 1])) buf += line[++i];
    flush();
  }
  flush();
  return out;
}

// v1.5.1：行首记号**反复**剥到不再变化（`> - 1. 句子` 这类嵌套一次剥干净），而且
// 代码块/标题/分隔线的判断放在剥完**之后**。v1.5.0 只剥一层、且先判断后剥：`> ```` 第一
// 次保存回填成 ```，第二次保存就被当成代码块开头，后面所有句子被吞掉、句库被整键
// 删除（另一台机器验收时真页面复现）。
function stripQuoteMarkers(line) {
  let prev;
  let cur = line;
  do {
    prev = cur;
    cur = cur.replace(/^(> ?)+/, '').replace(/^([-*+]|\d{1,3}[.)\u3001]) /, '').trim();
  } while (cur !== prev);
  return cur;
}

const isQuoteFence = line => /^(```|~~~)/.test(line);
const isQuoteRule = line => /^([-*_] ?){3,}$/.test(line);
const isQuoteHeading = line => /^#{1,6} /.test(line);

// 长行切出来的**中段**句子若恰好以 `#`/``` 开头，它不是标题也不是代码块，只是文字——
// 去掉这些记号保留文字；但保存后它会独占一行，不去掉的话下次就会被当成标题/代码块。
function stripChunkLead(chunk) {
  let prev;
  let cur = chunk;
  do {
    prev = cur;
    cur = stripQuoteMarkers(cur).replace(/^#{1,6} /, '').replace(/^(`{3,}|~{3,})/, '').trim();
  } while (cur !== prev);
  return cur;
}

/**
 * 把粘贴或导入的文本拆成轮播句。规则（格言设置里有同义说明）：
 * - 一行一句；空行、Markdown 标题行、分隔线与代码块跳过；引用 `>` 与列表记号（可嵌套）去掉；
 * - 超过 100 字的行按句末标点（。！？!?… 与后接空白的英文句点）切开；
 * - 切完仍超过 160 字（整段没有句末标点）的硬切；没有任何文字或数字的碎片丢弃；最多 1000 句。
 *
 * **幂等是硬约束**：保存后文本框回填为每行一句，再存一次必须逐句不变——所以每一句
 * 产出之前都要再过一遍同样的剥记号与跳过判断，确保它自己再被拆一次还是它自己。
 * @param {string} text
 * @returns {{ items: string[], total: number }} total 为截断前的句数
 */
export function splitQuoteText(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const items = [];
  const emit = chunk => {
    const clean = stripChunkLead(chunk.replace(/\s+/g, ' ').trim());
    if (!clean || isQuoteRule(clean) || !/[\p{L}\p{N}]/u.test(clean)) return;
    items.push(clean);
  };
  const flats = lines.map(rawLine => rawLine.replace(/\s+/g, ' ').trim());
  // 只有**成对**的代码块记号才开合代码块：粘贴的书摘里落单一个 ```，不该把后文全吞掉。
  const fenceAt = flats.map((flat, i) => (!isQuoteRule(flat) && isQuoteFence(stripQuoteMarkers(flat)) ? i : -1)).filter(i => i >= 0);
  const togglers = new Set(fenceAt.length % 2 ? fenceAt.slice(0, -1) : fenceAt);
  let fenced = false;
  for (let index = 0; index < flats.length; index++) {
    const flat = flats[index];
    if (isQuoteRule(flat)) continue;
    const line = stripQuoteMarkers(flat);
    if (isQuoteFence(line)) {
      if (togglers.has(index)) fenced = !fenced;
      continue;
    }
    if (fenced || !line || isQuoteRule(line) || isQuoteHeading(line)) continue;
    const pieces = line.length > QUOTE_SPLIT_OVER ? splitSentences(line) : [line];
    pieces.forEach(piece => {
      const clean = stripQuoteMarkers(piece);
      for (let i = 0; i < clean.length; i += QUOTE_MAX_LEN) emit(clean.slice(i, i + QUOTE_MAX_LEN));
    });
  }
  return { items: items.slice(0, QUOTE_MAX_ITEMS), total: items.length };
}

/**
 * 句库的唯一规范形：每一句都是拆句规则的不动点。**逐句**重拆（不是拼起来整体重拆）——
 * v1.5.0 存下的坏句（例如单独一行三个反引号）逐句拆时只会丢掉它自己，整体重拆则会把它
 * 当成代码块开头、吞掉后面所有句子。
 * @param {unknown} raw
 * @returns {QuoteLibrary}
 */
export function normalizeQuotes(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? /** @type {Record<string, unknown>} */ (raw) : {};
  const items = Array.isArray(src.items)
    ? src.items
      .flatMap(item => (typeof item === 'string' ? splitQuoteText(item).items : []))
      .slice(0, QUOTE_MAX_ITEMS)
    : [];
  const anchor = typeof src.anchor === 'string' && parseDateKey(src.anchor) ? src.anchor : '';
  return { version: 1, enabled: src.enabled === true && items.length > 0, items, anchor };
}

/** @returns {string | null} */
export function readQuotesRaw() {
  try {
    return localStorage.getItem(QUOTES_KEY);
  } catch {
    return null;
  }
}

// 每次渲染都会读句库；规范化要逐句重拆（最多 1000 句），按原始字符串记一份，字符串
// 不变就不重算。返回副本，调用方改了也污染不到缓存。
let quotesCache = { raw: /** @type {string | null} */ (null), lib: /** @type {QuoteLibrary | null} */ (null) };

/** @returns {QuoteLibrary} */
export function loadQuotes() {
  return quotesFromRaw(readQuotesRaw());
}

/** @param {string | null} raw @returns {QuoteLibrary} */
function quotesFromRaw(raw) {
  if (!raw) return normalizeQuotes(null);
  if (quotesCache.raw !== raw || !quotesCache.lib) {
    const lib = normalizeQuotes(parseStoredJson(raw));
    quotesCache = { raw, lib };
  }
  const cached = /** @type {QuoteLibrary} */ (quotesCache.lib);
  return { version: 1, enabled: cached.enabled, items: cached.items.slice(), anchor: cached.anchor };
}

/** Single read: library and CAS raw always describe the same stored version.
 * @returns {{ ok: true, lib: QuoteLibrary, raw: string | null } | StorageWriteFailure}
 */
export function loadQuotesSnapshotChecked() {
  const read = readObjectChecked(QUOTES_KEY, quotes => validateImportData({ entries: [], quotes }).ok);
  if (read.ok === false) return read;
  return { ok: true, lib: normalizeQuotes(read.value), raw: read.raw };
}

/**
 * 没有句子时整键删除（不留空壳，与 config 的「空集不写键」同一精神）。
 * @param {unknown} lib
 * @returns {{ ok: true } | StorageWriteFailure}
 */
export function saveQuotes(lib) {
  const normalized = normalizeQuotes(lib);
  try {
    if (!normalized.items.length) localStorage.removeItem(QUOTES_KEY);
    else localStorage.setItem(QUOTES_KEY, JSON.stringify(normalized));
    return { ok: true };
  } catch (e) {
    return storageWriteFailure(e);
  }
}

/**
 * v1.5.1：句库侧的 compare-and-swap，与标签配置同一纪律——格言 sheet 打开时记下原始
 * 字符串，保存前比一次；期间另一标签页改过句库就拦下，不让后保存的静默覆盖先保存的。
 * @param {unknown} lib
 * @param {string | null} expectedRaw
 * @returns {{ ok: true } | StorageWriteFailure}
 */
export function saveQuotesChecked(lib, expectedRaw) {
  try {
    // Read strictly here: a denied read must never masquerade as an empty key.
    if (localStorage.getItem(QUOTES_KEY) !== expectedRaw) return { ok: false, reason: 'concurrent' };
    return saveQuotes(lib);
  } catch (e) {
    return storageWriteFailure(e);
  }
}

function dayOrdinal(dayKey) {
  const d = parseDateKey(dayKey);
  return d ? Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000) : 0;
}

/**
 * 某一天轮到的那一句：从 anchor 那天的第一句起，每过一个自然日往下一句，读完回到开头。
 * 只由日期决定——同一天里刷新、启动快照、分钟 tick 都不会换句。
 * @param {QuoteLibrary} lib
 * @param {string} dayKey
 * @returns {string}
 */
export function quoteForDay(lib, dayKey) {
  const items = (lib && lib.items) || [];
  return items.length ? items[quoteIndexForDay(lib, dayKey)] : '';
}

function quoteIndexForDay(lib, dayKey) {
  const n = lib.items.length;
  const offset = dayOrdinal(dayKey) - dayOrdinal(lib.anchor || '1970-01-01');
  return ((offset % n) + n) % n;
}

/**
 * v1.5.1（维护者裁定「接着今天这一句」）：句库改动后，新起始日让「今天」仍落在原来读到
 * 的地方，而不是一律打回第一句——
 * - 句子逐句没变：起始日不动；
 * - 今天这句还在：从它接着往下（重复出现时取离原序号最近的那一处）；
 * - 今天这句被删改了、但新旧还有共同的句子（改错字、删几句）：停在同一个序号上；
 * - 新旧毫无交集（整本换掉）或原来没有句库：从第一句开始。
 * @param {QuoteLibrary} prev 改动前的句库
 * @param {string[]} nextItems 改动后的句子（已规范化）
 * @param {string} todayKey
 * @returns {string} 新的 anchor；nextItems 为空时返回 ''
 */
export function rebaseQuoteAnchor(prev, nextItems, todayKey) {
  const n = nextItems.length;
  if (!n) return '';
  const prevItems = (prev && prev.items) || [];
  if (!prevItems.length) return todayKey;
  const same = prevItems.length === n && prevItems.every((item, i) => item === nextItems[i]);
  if (same && prev.anchor) return prev.anchor;
  const prevIdx = quoteIndexForDay(prev, todayKey);
  const todayLine = prevItems[prevIdx];
  let idx = -1;
  nextItems.forEach((item, i) => {
    if (item === todayLine && (idx < 0 || Math.abs(i - prevIdx) < Math.abs(idx - prevIdx))) idx = i;
  });
  if (idx < 0) {
    const prevSet = new Set(prevItems);
    idx = nextItems.some(item => prevSet.has(item)) ? Math.min(prevIdx, n - 1) : 0;
  }
  const today = parseDateKey(todayKey);
  return today ? localDateKey(addDays(today, -idx)) : todayKey;
}

/**
 * 格言位置的展示唯一入口：文字轮播开启且有句子时显示当天那句，否则回落到单句格言
 * 的三态（'' 表示隐藏）。
 * @param {TagConfig} config
 * @param {QuoteLibrary} lib
 * @param {string} dayKey
 * @returns {{ text: string, kind: 'quote' | 'motto' }}
 */
export function resolveMottoLine(config, lib, dayKey) {
  if (lib && lib.enabled && lib.items.length) return { text: quoteForDay(lib, dayKey), kind: 'quote' };
  return { text: resolveMotto(config), kind: 'motto' };
}

/**
 * 导入备份里的句库：与格言同一精神——本机优先。本机已有句子就保留本机，只有本机
 * 从未设置过时才采用备份（含它的开关与起始日，换机恢复时原样接回）。
 * @param {unknown} raw 备份里的 `quotes` 字段（已过 validateImportData）
 * @returns {{ ok: true, adopted: boolean } | (StorageWriteFailure & { adopted: false })}
 */
export function adoptImportedQuotes(raw) {
  if (raw === undefined) return { ok: true, adopted: false };
  const incoming = normalizeQuotes(raw);
  if (!incoming.items.length) return { ok: true, adopted: false };
  const snapshot = loadQuotesSnapshotChecked();
  if (!snapshot.ok) return { ...snapshot, adopted: false };
  if (snapshot.lib.items.length) return { ok: true, adopted: false };
  const write = saveQuotesChecked(incoming, snapshot.raw);
  return write.ok ? { ok: true, adopted: true } : { ...write, adopted: false };
}

// SPEC-014 §1.5（维护者拍板方案 B，2026-07-31）：默认标签种子按当前 locale 分流，
// 但**只在首次初始化**生效——见下面 normalizeConfig 的 `!raw` 分支，那是唯一
// 读这张表的地方。已有 config 的用户切换语言**不会**触发重新种子：这里只
// `getLocale()` 读一次当前语言，不写 locale、不订阅语言变化、也不在
// mainlineSource/chipsSource 的「已有 raw 但字段缺失」兜底分支之外被使用。
// 英文种子与中文种子一一对应（睡觉→Sleep、吃饭→Meals……），`longOk` 逐项一致。
// v89：主线种子必须是**中性占位**，不能是维护者自己的目标。此前 zh 种子是
// 「求职推进」、en 是「Job search」——那是本项目作者当时的处境，不是产品语义。
// 对外定位（D13 锁定、主页照此）是目标中立的「5 秒记下真实做了什么」，于是一个
// 不在找工作的新用户第一次打开表单，唯一那个已经预填好的东西对他是错的，而默认
// 格言还在旁边说「推进**主线**才是目的」。种子只在全新安装时生效（normalizeConfig
// 的 raw 为空分支），故**存量用户一个字都不会变**，零迁移。
const DEFAULT_SEED_BY_LOCALE = {
  zh: {
    mainline: ['当前主线'],
    chips: [
      { name: '睡觉', bucket: 'maintain', longOk: true },
      { name: '吃饭', bucket: 'maintain', longOk: false },
      { name: '洗漱', bucket: 'maintain', longOk: false },
      { name: '通勤', bucket: 'maintain', longOk: false },
      { name: '家务', bucket: 'maintain', longOk: false },
      { name: '运动健康', bucket: 'maintain', longOk: false },
      { name: '娱乐', bucket: 'leak', longOk: false },
      { name: '刷手机', bucket: 'leak', longOk: false },
      { name: '发呆', bucket: 'leak', longOk: false }
    ]
  },
  en: {
    mainline: ['Current focus'],
    chips: [
      { name: 'Sleep', bucket: 'maintain', longOk: true },
      { name: 'Meals', bucket: 'maintain', longOk: false },
      { name: 'Wash up', bucket: 'maintain', longOk: false },
      { name: 'Commute', bucket: 'maintain', longOk: false },
      { name: 'Chores', bucket: 'maintain', longOk: false },
      { name: 'Exercise', bucket: 'maintain', longOk: false },
      { name: 'Entertainment', bucket: 'leak', longOk: false },
      { name: 'Phone', bucket: 'leak', longOk: false },
      { name: 'Zoning out', bucket: 'leak', longOk: false }
    ]
  }
};

function defaultSeed() {
  return DEFAULT_SEED_BY_LOCALE[getLocale()] || DEFAULT_SEED_BY_LOCALE.zh;
}

function cleanName(name) {
  return String(name || '').trim();
}

/**
 * v85：标签的**同一性判据**。`sleep` 与 `Sleep` 是同一个标签（维护者原话），
 * 所以一切「这两个名字是不是同一个」的比较都走这里，而不是 `===`。
 * 用 `toLowerCase()` 而不是 `toLocaleLowerCase()`：后者会按运行环境的语言变，
 * 土耳其语环境下 `I` 折成无点小写 i，同一份数据在不同设备上会得出不同答案——
 * 标签是数据，判据必须与设备语言无关。中文没有大小写，这条对中文标签是恒等。
 * @param {string} name
 * @returns {string}
 */
export function tagKey(name) {
  return cleanName(name).toLowerCase();
}

/**
 * 去重按**逐字相同**，不按 tagKey——这是有意的。v85 把「同一性」判据改成大小写
 * 不敏感之后，第一版顺手让 normalizeConfig 也折叠，结果是存量里并存的 `sleep` 与
 * `Sleep` 在加载时就被**静默丢掉一个**：用户没同意，两者的桶/longOk 若不同还会
 * 悄悄改变历史归类。所以数据层不合并，只有标签设置里那个显式的「合并」动作才动它，
 * 而设置页正是靠这里保留两行才能把冲突摆到用户面前。
 */
function uniqueNames(names) {
  const seen = new Set();
  const out = [];
  names.forEach(name => {
    const clean = cleanName(name);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  });
  return out;
}

function normalizeChip(chip) {
  const name = cleanName(chip && chip.name);
  const bucket = chip && BUCKET_ORDER.includes(chip.bucket) && chip.bucket !== 'job' ? chip.bucket : '';
  if (!name || !bucket) return null;
  return { name, bucket, longOk: Boolean(chip.longOk) };
}

/**
 * 标签配置的形状。`longReview`、`mainlineLongOk` 与 `motto` 都是**可选键**——关闭/空集/未设置时
 * 根本不写进 localStorage（见 normalizeConfig 里的说明），所以类型上必须是
 * optional 而不是必填。不显式声明的话，tsc 会把 normalizeConfig 的两个 return
 * 分支推成一个联合类型，其中早退分支不含该键，任何 `config.mainlineLongOk`
 * 的读取都会报 TS2339。
 * @typedef {object} TagConfig
 * @property {number} version
 * @property {string[]} mainline
 * @property {boolean} [longReview]
 * @property {string[]} [mainlineLongOk]
 * @property {{ name: string, bucket: string, longOk: boolean }[]} chips
 * @property {string} [motto]
 */

/**
 * @param {any} raw
 * @returns {TagConfig}
 */
export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') {
    const seed = defaultSeed();
    return {
      version: 1,
      mainline: seed.mainline.slice(),
      chips: seed.chips.map(chip => ({ ...chip })),
      motto: undefined
    };
  }
  const seed = defaultSeed();
  const mainlineSource = Array.isArray(raw.mainline) ? raw.mainline : seed.mainline;
  const chipsSource = Array.isArray(raw.chips) ? raw.chips : seed.chips;
  const mainline = uniqueNames(mainlineSource);
  const chips = [];
  // 同上：逐字比较。存量的大小写并存要留到设置页显式合并，不在加载时静默处理。
  const seen = new Set(mainline);
  chipsSource.forEach(chip => {
    const clean = normalizeChip(chip);
    if (!clean || seen.has(clean.name)) return;
    seen.add(clean.name);
    chips.push(clean);
  });
  // SPEC-007：主线的 longOk 存成**独立名字数组**而不是把 mainline 改成对象数组。
  // 理由是爆炸半径：`mainline` 是 string[] 这件事被 addMainlineTag / bucketForTag /
  // mergeImportedConfig / uniqueNames 等多处按值使用，改形态要动一大片并强制迁移
  // 存量 config；追加一个字段则「老备份没有它＝空集」天然成立，零迁移。
  // 只保留仍在 mainline 里的名字——改名/移除后残留的条目会在这里被自然清掉。
  const mainlineSet = new Set(mainline.map(tagKey));
  const mainlineLongOk = uniqueNames(Array.isArray(raw.mainlineLongOk) ? raw.mainlineLongOk : [])
    .filter(name => mainlineSet.has(tagKey(name)));
  // motto: undefined 会被 JSON.stringify 丢掉——「未设置」在 localStorage 里
  // 就是没有这个键，与三态模型一致。
  // 与 motto 的 undefined 同一处理：空集就**不写这个键**。否则每个从未用过主线
  // longOk 的用户，config 与完整备份里都会凭空多出一个 `"mainlineLongOk": []`，
  // 白白改变所有人的存量数据形态。读侧一律用 `config.mainlineLongOk || []`。
  return {
    version: 1,
    mainline,
    ...(raw.longReview === true ? { longReview: true } : {}),
    ...(mainlineLongOk.length ? { mainlineLongOk } : {}),
    chips,
    motto: normalizeMotto(raw.motto)
  };
}

export function loadConfig() {
  return loadConfigSnapshot().config;
}

/**
 * 一次读取配置对象与其原始字符串，供较长的配置表单保存时做 CAS。
 * @returns {{ config: TagConfig, raw: string }}
 */
export function loadConfigSnapshot() {
  let raw = '';
  try {
    raw = localStorage.getItem(CONFIG_KEY) || '';
    return { config: normalizeConfig(JSON.parse(raw)), raw };
  } catch {
    return { config: normalizeConfig(null), raw };
  }
}

/** @returns {{ ok: true, config: TagConfig, raw: string } | StorageWriteFailure} */
export function loadConfigSnapshotChecked() {
  const read = readObjectChecked(CONFIG_KEY, config =>
    ['mainline', 'mainlineLongOk'].every(key => config[key] === undefined
      || (Array.isArray(config[key]) && config[key].every(name => typeof name === 'string')))
    && (config.chips === undefined || (Array.isArray(config.chips) && config.chips.every(normalizeChip)))
    && (config.motto === undefined || typeof config.motto === 'string'));
  if (read.ok === false) return read;
  return { ok: true, config: normalizeConfig(read.value), raw: read.raw ?? '' };
}

export function saveConfig(config) {
  const normalized = normalizeConfig(config);
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(normalized));
    return normalized;
  } catch (e) {
    if (e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED')) {
      console.error(t('storage.quotaExceeded'));
      return false;
    }
    throw e;
  }
}

/**
 * 配置侧 compare-and-swap。长表单必须把打开时的 raw 传进来，避免用旧行状态
 * 覆盖另一标签页在表单打开期间做的改动。成功时回传落库后的 normalized raw，
 * 供调用方把「打开时快照」推进到这次写入后的值——否则接着的局部动作会拿旧
 * 基线再比一次，误判成并发冲突。
 * @returns {{ ok: true, raw: string } | StorageWriteFailure}
 */
export function saveConfigChecked(config, expectedRaw) {
  try {
    const current = localStorage.getItem(CONFIG_KEY);
    if (current === '' || (current ?? '') !== expectedRaw) return { ok: false, reason: 'concurrent' };
    const saved = saveConfig(config);
    return saved ? { ok: true, raw: JSON.stringify(saved) } : { ok: false, reason: 'quota' };
  } catch (e) {
    return storageWriteFailure(e);
  }
}

function addMainlineTag(tag) {
  const name = cleanName(tag);
  if (!name || name === RESERVED_UNKNOWN_TAG) return loadConfig();
  const snapshot = loadConfigSnapshotChecked();
  if (!snapshot.ok) return snapshot;
  const { config, raw } = snapshot;
  const key = tagKey(name);
  if (!config.mainline.some(item => tagKey(item) === key)
    && !config.chips.some(chip => tagKey(chip.name) === key)) {
    config.mainline.unshift(name);
    const write = saveConfigChecked(config, raw);
    return write.ok ? config : write;
  }
  return config;
}

function addChipTag(tag, bucket) {
  const name = cleanName(tag);
  if (!name || name === RESERVED_UNKNOWN_TAG || bucket === 'job' || bucket === 'unrecorded') return loadConfig();
  const snapshot = loadConfigSnapshotChecked();
  if (!snapshot.ok) return snapshot;
  const { config, raw } = snapshot;
  const key = tagKey(name);
  const existing = config.chips.find(chip => tagKey(chip.name) === key);
  if (existing) {
    // Recording an existing chip never re-buckets it: the chip's current bucket
    // wins (「同名按 chip 归类」). Silently moving it here retroactively reclassified
    // all history (v30 fix). Re-bucketing is an explicit config-page action only.
    return config;
  }
  if (config.mainline.some(item => tagKey(item) === key)) return config;
  config.chips.push({ name, bucket, longOk: false });
  const write = saveConfigChecked(config, raw);
  return write.ok ? config : write;
}

function rememberTagForBucket(tag, bucket) {
  if (bucket === 'job') return addMainlineTag(tag);
  if (bucket === 'maintain' || bucket === 'leak') return addChipTag(tag, bucket);
  return loadConfig();
}

export function rememberCustomTagForBucket(tag, bucket) {
  return rememberTagForBucket(tag, bucket);
}

export function countEntriesWithTag(entries, name) {
  const target = tagKey(name);
  if (!target) return 0;
  return (entries || []).filter(entry => tagKey((entry.tags || [])[0]) === target).length;
}

/**
 * v85：按**逐字拼写**计数。合并的方向判据要问「哪种拼写用得多」，那必须是精确计数；
 * countEntriesWithTag 已改为大小写不敏感（删除守卫、改名迁移要的是同一性），两者
 * 回答的是不同问题，故并存。
 * @param {any[]} entries
 * @param {string} name
 * @returns {number}
 */
export function countEntriesWithExactTag(entries, name) {
  const target = cleanName(name);
  if (!target) return 0;
  return (entries || []).filter(entry => cleanName((entry.tags || [])[0]) === target).length;
}

/**
 * 合并会**改写**的记录：同一性下属于 `name` 、但拼写还不是 `target` 的那些。
 * 已经是目标拼写的记录不算——它们不动，把它们算进去会让提示夸大后果。
 * @param {any[]} entries
 * @param {string} name
 * @param {string} target
 * @returns {any[]}
 */
export function entriesNeedingRetag(entries, name, target) {
  const key = tagKey(name);
  const dest = cleanName(target);
  if (!key) return [];
  return (entries || []).filter(entry => {
    const tag = cleanName((entry.tags || [])[0]);
    return tagKey(tag) === key && tag !== dest;
  });
}

export function migrateEntryTags(entries, from, to) {
  const source = tagKey(from);
  const dest = cleanName(to);
  // 只差大小写时仍要迁移——那正是「改拼写」这个动作本身（`sleep` → `Sleep`）。
  if (!source || !dest || from === to) return entries;
  (entries || []).forEach(entry => {
    if (tagKey((entry.tags || [])[0]) === source) entry.tags = [dest];
  });
  return entries;
}

/**
 * 主线改名：替换 `mainline` 里的名字并带走它的 longOk 归属。
 * **只返回新 config，不碰 entries**——历史迁移由调用方在同一次 load() 的对象图上
 * 用 migrateEntryTags 完成（CLAUDE.md 写路径红线：禁止改一张图、保存另一张图）。
 * @param {object} config
 * @param {string} from
 * @param {string} to
 * @returns {object} 新 config（未落库）
 */
export function renameMainlineTag(config, from, to) {
  const source = cleanName(from);
  const dest = cleanName(to);
  const next = normalizeConfig(config);
  const sourceKey = tagKey(source);
  if (!source || !dest || source === dest || !next.mainline.some(name => tagKey(name) === sourceKey)) return next;
  next.mainline = next.mainline.map(name => (tagKey(name) === sourceKey ? dest : name));
  next.mainlineLongOk = (next.mainlineLongOk || []).map(name => (tagKey(name) === sourceKey ? dest : name));
  return normalizeConfig(next);
}

/**
 * 把某个主线历史名移到 `mainline[0]`。`mainline` 本就是 unshift 语义的历史数组
 * （录入时 addMainlineTag 就是 unshift），本函数只是把这个既有语义放上台面。
 * 不产生任何记录变化。
 * @param {object} config
 * @param {string} name
 * @returns {object} 新 config（未落库）
 */
export function setCurrentMainline(config, name) {
  const target = cleanName(name);
  const next = normalizeConfig(config);
  const key = tagKey(target);
  if (!target || !next.mainline.some(item => tagKey(item) === key)) return next;
  next.mainline = [target, ...next.mainline.filter(item => tagKey(item) !== key)];
  return normalizeConfig(next);
}

/**
 * 设置某个主线名的超长段免确认。
 * @param {object} config
 * @param {string} name
 * @param {boolean} longOk
 * @returns {object} 新 config（未落库）
 */
export function setMainlineLongOk(config, name, longOk) {
  const target = cleanName(name);
  const next = normalizeConfig(config);
  const key = tagKey(target);
  if (!target || !next.mainline.some(item => tagKey(item) === key)) return next;
  const current = new Set((next.mainlineLongOk || []).filter(item => tagKey(item) !== key));
  if (longOk) current.add(target);
  next.mainlineLongOk = [...current];
  return normalizeConfig(next);
}

/**
 * D18 新增范围：给存量 config 一个拿到**本语言默认标签**的出口。
 * SPEC-014 §1.5 定的「只在首次初始化种子、切语言不动数据」不变——这是**显式动作**，
 * 且只追加：不删除、不改名、不覆盖同名（同名一律跳过，绝不静默改桶）。
 * @param {object} [config]
 * @returns {{ additions: {name: string, bucket: string, longOk: boolean}[], skipped: string[] }}
 *   additions＝将要新增的；skipped＝因同名已存在而跳过的。调用方先预览再落库。
 */
export function previewLocaleDefaultTags(config = loadConfig()) {
  const current = normalizeConfig(config);
  const occupied = new Set([...current.mainline, ...current.chips.map(chip => chip.name)].map(tagKey));
  const seed = defaultSeed();
  const additions = [];
  const skipped = [];
  seed.chips.forEach(chip => {
    if (occupied.has(tagKey(chip.name))) skipped.push(chip.name);
    else additions.push({ ...chip });
  });
  return { additions, skipped };
}

/**
 * 把 previewLocaleDefaultTags 的结果落成新 config（仍不落库）。
 * @param {object} [config]
 * @returns {object}
 */
export function appendLocaleDefaultTags(config = loadConfig()) {
  const current = normalizeConfig(config);
  const { additions } = previewLocaleDefaultTags(current);
  if (!additions.length) return current;
  return normalizeConfig({ ...current, chips: [...current.chips, ...additions] });
}

export function chipGroups(config = loadConfig()) {
  return {
    maintain: config.chips.filter(chip => chip.bucket === 'maintain'),
    leak: config.chips.filter(chip => chip.bucket === 'leak')
  };
}

export function bucketForTag(tag, config = loadConfig()) {
  const name = cleanName(tag);
  if (!name || name === RESERVED_UNKNOWN_TAG) return 'unrecorded';
  // v85：记录里存的是用户当时敲的拼写，config 里存的是标签的权威拼写；两者只差
  // 大小写时它们是同一个标签，不该掉进未记录。
  const key = tagKey(name);
  if (config.mainline.some(item => tagKey(item) === key)) return 'job';
  const chip = config.chips.find(item => tagKey(item.name) === key);
  if (chip) return chip.bucket;
  return (LEGACY_ALIASES[name] && LEGACY_ALIASES[name].bucket) || 'unrecorded';
}

/**
 * v1.5.0：一个名字**已在 config 里登记**时归哪个桶；未登记返回 ''。录入表单用它判断
 * 「所选桶」与「已有同名标签的桶」是否打架——`rememberCustomTagForBucket` 从不改动已
 * 登记标签的桶（v30），所以打架时记录会静默记进已有的桶。与 `bucketForTag` 不同，这里
 * 不走 LEGACY_ALIASES 兜底：未登记的名字会按用户所选的桶新建，旧别名管不到它。
 * @param {string} tag
 * @param {TagConfig} [config]
 * @returns {'' | 'job' | 'maintain' | 'leak'}
 */
export function configuredBucketForTag(tag, config = loadConfig()) {
  const name = cleanName(tag);
  if (!name || name === RESERVED_UNKNOWN_TAG) return '';
  const key = tagKey(name);
  if (config.mainline.some(item => tagKey(item) === key)) return 'job';
  const chip = config.chips.find(item => tagKey(item.name) === key);
  // normalizeConfig 保证 chip.bucket ∈ maintain/leak。
  return chip ? /** @type {'maintain' | 'leak'} */ (chip.bucket) : '';
}

/**
 * v85：把一个用户输入的标签名折成 config 里的**权威拼写**（若存在）。录入时敲
 * `sleep` 而 config 里是 `Sleep`，记录应当存 `Sleep`——否则时间轴显示 `#sleep`、
 * 设置页显示 `Sleep`，同一个标签两副面孔。找不到就原样返回。
 * @param {string} tag
 * @param {TagConfig} [config]
 * @returns {string}
 */
export function canonicalTagName(tag, config = loadConfig()) {
  const name = cleanName(tag);
  if (!name) return name;
  const key = tagKey(name);
  const mainlineHit = config.mainline.find(item => tagKey(item) === key);
  if (mainlineHit) return mainlineHit;
  const chip = config.chips.find(item => tagKey(item.name) === key);
  return chip ? chip.name : name;
}

export function longOkForTag(tag, config = loadConfig()) {
  const name = cleanName(tag);
  if (!name) return false;
  // SPEC-007：主线段 >3h 是常态（写代码、面试准备），此前每段都要手动确认是真实
  // 摩擦。主线名的豁免存在 mainlineLongOk 里，与 chip 的 per-tag longOk 并列。
  const key = tagKey(name);
  if ((config.mainlineLongOk || []).some(item => tagKey(item) === key)) return true;
  const chip = config.chips.find(item => tagKey(item.name) === key);
  if (chip) return Boolean(chip.longOk);
  return Boolean(LEGACY_ALIASES[name] && LEGACY_ALIASES[name].longOk);
}

export function tagKnownForConfirmation(tag, config = loadConfig()) {
  return bucketForTag(tag, config) !== 'unrecorded';
}

// 保留旧版本的时间文本与可选字段；坏容器或非记录元素不能拿去渲染或归一化。
function hasStoredEntries(data) {
  return Array.isArray(data?.entries) && data.entries.every(entry =>
    entry && typeof entry.ts === 'string' && (entry.tags === undefined || Array.isArray(entry.tags)));
}

/**
 * 一次读取同时取得数据对象和与之逐字对应的原始字符串。
 *
 * 写路径不能先 `load()` 再单独 `readRaw()`：另一标签页若恰在两次读取之间写入，
 * 旧对象会配上新 raw，后续 `saveChecked()` 就会把对方的新数据当成自己的基线并
 * 静默覆盖。单次 getItem 后再解析，才能保证 data/raw 来自同一个版本。
 *
 * @returns {{ data: any, raw: string }}
 */
export function loadSnapshot() {
  let raw = '';
  try {
    raw = localStorage.getItem(KEY) || '';
    const parsed = JSON.parse(raw);
    return { data: hasStoredEntries(parsed) ? parsed : { version: 1, entries: [] }, raw };
  } catch {
    return { data: { version: 1, entries: [] }, raw };
  }
}

/** One data/raw read. Only an absent key represents a fresh installation.
 * @returns {{ ok: true, data: any, raw: string } | StorageWriteFailure}
 */
export function loadSnapshotChecked() {
  const read = readObjectChecked(KEY, hasStoredEntries);
  if (read.ok === false) return read;
  return { ok: true, data: read.value ?? { version: 1, entries: [] }, raw: read.raw ?? '' };
}

export function load() {
  return loadSnapshot().data;
}

export function ensureFirstUsedDate(todayKey, entries = []) {
  if (!parseDateKey(todayKey)) return todayKey;
  try {
    const stored = localStorage.getItem(FIRST_USED_DATE_KEY);
    if (parseDateKey(stored)) return stored;
  } catch {}

  // 老用户首次升级时用本机现有记录的最早日期初始化；以后只读固定键（导入只经
  // mergeImportedFirstUsedDate 往更早挪）。未来计划不应把起点推到今天之后。v61 起它
  // 只作诊断，不再驱动「使用第 N 天」。
  const firstDate = (entries || []).reduce((earliest, entry) => {
    const dateKey = typeof entry?.ts === 'string' ? entry.ts.slice(0, 10) : '';
    if (!parseDateKey(dateKey) || dateKey > todayKey) return earliest;
    return dateKey < earliest ? dateKey : earliest;
  }, todayKey);
  try { localStorage.setItem(FIRST_USED_DATE_KEY, firstDate); } catch {}
  return firstDate;
}

export function readFirstUsedDate() {
  try {
    const stored = localStorage.getItem(FIRST_USED_DATE_KEY);
    return parseDateKey(stored) ? stored : '';
  } catch {
    return '';
  }
}

// 完整备份的三个出口共用严格读取，不能把访问失败当作空记录、默认标签或未设置句库。
export function loadBackupChecked() {
  const records = loadSnapshotChecked();
  if (records.ok === false) return records;
  // 排序工具会过滤无法识别的时间。先按恢复时的同一规则检查，避免输出缺行的文件。
  if (!validateImportData({ entries: records.data.entries }).ok) {
    return { ok: false, reason: 'invalid', message: t('storage.invalid') };
  }
  const config = loadConfigSnapshotChecked();
  if (config.ok === false) return config;
  const quotes = loadQuotesSnapshotChecked();
  if (quotes.ok === false) return quotes;
  const date = readStorageChecked(FIRST_USED_DATE_KEY);
  if (date.ok === false) return date;
  return {
    ok: true, data: records.data, config: config.config, quotes: quotes.lib,
    firstUsedDate: parseDateKey(date.raw) ? date.raw : ''
  };
}

// 完整备份带上起始日（v60；v61 起只作诊断），删掉主屏 PWA 重装或换设备后才能接上；
// 否则只能退回按最早记录日期推导。导入只允许把起点往**更早**挪（单调不减），并拒绝
// 未来日期——取较早值即满足。
export function mergeImportedFirstUsedDate(importedValue, todayKey) {
  const local = readFirstUsedDate();
  if (!parseDateKey(importedValue) || !parseDateKey(todayKey)) return local;
  if (importedValue > todayKey) return local;
  const next = !local || importedValue < local ? importedValue : local;
  if (next === local) return local;
  try { localStorage.setItem(FIRST_USED_DATE_KEY, next); } catch {}
  return next;
}

// 启动诊断（v62，P33 取证）：用户在「更多」里显式开启后，每次启动记一条只含
// 计时、布尔与缓存命中数的样本——绝不含记录内容、标签或备份数据。样本是本机
// 诊断值，不进备份；关闭开关即整键删除。
const BOOT_DIAG_KEY = 'timelog.bootDiag.v1';
const BOOT_DIAG_MAX_SAMPLES = 30;

export function readBootDiag() {
  try {
    const parsed = JSON.parse(localStorage.getItem(BOOT_DIAG_KEY));
    if (parsed && typeof parsed === 'object') {
      return {
        enabled: parsed.enabled === true,
        samples: Array.isArray(parsed.samples) ? parsed.samples : []
      };
    }
  } catch {}
  return { enabled: false, samples: [] };
}

export function setBootDiagEnabled(on) {
  try {
    if (on) localStorage.setItem(BOOT_DIAG_KEY, JSON.stringify({ enabled: true, samples: readBootDiag().samples }));
    else localStorage.removeItem(BOOT_DIAG_KEY);
  } catch {}
}

export function appendBootDiagSample(sample) {
  const diag = readBootDiag();
  if (!diag.enabled) return;
  const previous = diag.samples[diag.samples.length - 1];
  // 距上次打开的间隔是「起床/久不开才慢」假说的关键变量，落库时一并算好。
  const gapMin = previous && Number.isFinite(previous.at)
    ? Math.max(0, Math.round((sample.at - previous.at) / 60000))
    : null;
  const samples = [...diag.samples, { ...sample, gapMin }].slice(-BOOT_DIAG_MAX_SAMPLES);
  try { localStorage.setItem(BOOT_DIAG_KEY, JSON.stringify({ enabled: true, samples })); } catch {}
}

export function save(d) {
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
    return true;
  } catch (e) {
    if (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED') {
      console.error(t('storage.quotaExceeded'));
      return false;
    }
    throw e;
  }
}

/**
 * 读取 localStorage['timelog.v1'] 的当前原始字符串。供 saveChecked() 在真正写入前
 * 复核；调用方的基线必须来自 loadSnapshot()，不能由 load()+readRaw() 拼接。
 * @returns {string}
 */
export function readRaw() {
  try {
    return localStorage.getItem(KEY) || '';
  } catch {
    return '';
  }
}

/**
 * 跨标签页 CAS（compare-and-swap）写入。在写入前比较 localStorage 当前原始字符串
 * 与 expectedRaw（load() 时捕获的快照）。如果不一致，说明另一个标签页在 load() 和
 * saveChecked() 之间写了数据——当前写入会覆盖那些更改，必须中止。
 *
 * 这不是原子操作：readRaw 和 setItem 之间仍有竞态窗口。它只检查从 loadSnapshot()
 * 到写入这一段；长表单还须另行比对打开时的原记录，不能用最新 raw 掩盖旧草稿冲突。
 *
 * @param {object} d 要写入的数据
 * @param {string} expectedRaw load() 时捕获的原始字符串
 * @returns {{ ok: true, raw: string } | StorageWriteFailure}
 */
export function saveChecked(d, expectedRaw) {
  try {
    const currentRaw = localStorage.getItem(KEY);
    if (currentRaw === '' || (currentRaw ?? '') !== expectedRaw) return { ok: false, reason: 'concurrent' };
    if (save(d)) return { ok: true, raw: JSON.stringify(d) };
    return { ok: false, reason: 'quota' };
  } catch (e) {
    return storageWriteFailure(e);
  }
}

// 导入与标签迁移写相同的两个键。第二步失败时恢复原始字节（包括原本缺键），
// 仅在记录仍是本次写入的版本时执行。两次存储操作之间不具备原子性。
function restoreRecordsChecked(previousRaw, writtenRaw) {
  try {
    if (localStorage.getItem(KEY) !== writtenRaw) return false;
    if (previousRaw === '') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, previousRaw);
    return true;
  } catch (error) {
    storageWriteFailure(error); // 非浏览器存储错误继续抛出。
    return false;
  }
}

export function saveRecordsAndConfigChecked(data, raw, config, configRaw, onRollbackFailed) {
  const records = saveChecked(data, raw);
  if (!records.ok) return records;
  let settings;
  let restored = false;
  try {
    settings = saveConfigChecked(config, configRaw);
  } finally {
    // 未知异常也要尝试恢复，随后让原异常继续抛出。
    if (!settings?.ok) {
      restored = restoreRecordsChecked(raw, records.raw);
      if (!restored) onRollbackFailed();
    }
  }
  if (!settings.ok && !restored) return null;
  return { ...settings, restored };
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function validateImportData(imported) {
  if (!imported || !Array.isArray(imported.entries)) {
    return { ok: false, msg: t('import.errNoEntries') };
  }
  const errors = [];
  imported.entries.forEach((entry, index) => {
    const at = t('import.itemAt', { n: index + 1 });
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(t('import.errNotObject', { at }));
      return;
    }
    if (typeof entry.id !== 'string' || !entry.id.trim()) errors.push(t('import.errId', { at }));
    if (typeof entry.ts !== 'string' || !normalizeTimestamp(entry.ts)) errors.push(t('import.errTs', { at }));
    if (typeof entry.what !== 'string') errors.push(t('import.errWhat', { at }));
    if (!Array.isArray(entry.tags) || entry.tags.some(tag => typeof tag !== 'string')) {
      errors.push(t('import.errTags', { at }));
    }
    if ('planned' in entry && typeof entry.planned !== 'boolean') errors.push(t('import.errPlanned', { at }));
    if ('ongoing' in entry && typeof entry.ongoing !== 'boolean') errors.push(t('import.errOngoing', { at }));
    if ('longConfirm' in entry) {
      const mark = entry.longConfirm;
      if (!mark || typeof mark !== 'object'
        || typeof mark.startTs !== 'string' || !normalizeTimestamp(mark.startTs)
        || typeof mark.endTs !== 'string' || !normalizeTimestamp(mark.endTs)) {
        errors.push(t('import.errLongConfirm', { at }));
      }
    }
  });
  if (imported.config !== undefined && (!imported.config || typeof imported.config !== 'object' || Array.isArray(imported.config))) {
    errors.push(t('import.errConfigObject'));
  } else if (imported.config) {
    if (imported.config.mainline !== undefined
      && (!Array.isArray(imported.config.mainline) || imported.config.mainline.some(name => typeof name !== 'string'))) {
      errors.push(t('import.errConfigMainline'));
    }
    if (imported.config.chips !== undefined) {
      if (!Array.isArray(imported.config.chips)) errors.push(t('import.errConfigChips'));
      else imported.config.chips.forEach((chip, index) => {
        if (!chip || typeof chip !== 'object'
          || typeof chip.name !== 'string'
          || !['maintain', 'leak'].includes(chip.bucket)
          || typeof chip.longOk !== 'boolean') {
          errors.push(t('import.errConfigChipAt', { n: index + 1 }));
        }
      });
    }
    if (imported.config.mainlineLongOk !== undefined
      && (!Array.isArray(imported.config.mainlineLongOk)
        || imported.config.mainlineLongOk.some(name => typeof name !== 'string'))) {
      errors.push(t('import.errConfigMainlineLongOk'));
    }
    if (imported.config.longReview !== undefined && typeof imported.config.longReview !== 'boolean') {
      errors.push(t('import.errConfigLongReview'));
    }
    if (imported.config.motto !== undefined && typeof imported.config.motto !== 'string') {
      errors.push(t('import.errConfigMotto'));
    }
  }
  if (imported.meta !== undefined && (!imported.meta || typeof imported.meta !== 'object' || Array.isArray(imported.meta))) {
    errors.push(t('import.errMetaObject'));
  } else if (imported.meta) {
    const offset = imported.meta.sourceTimezoneOffsetMinutes;
    if (offset !== undefined && !Number.isFinite(Number(offset))) errors.push(t('import.errMetaOffset'));
    if (imported.meta.sourceTimeZone !== undefined && typeof imported.meta.sourceTimeZone !== 'string') errors.push(t('import.errMetaTimeZone'));
    if (imported.meta.exportedAt !== undefined && typeof imported.meta.exportedAt !== 'string') errors.push(t('import.errMetaExportedAt'));
  }
  if (imported.firstUsedDate !== undefined
    && (typeof imported.firstUsedDate !== 'string' || !parseDateKey(imported.firstUsedDate))) {
    errors.push(t('import.errFirstUsedDate'));
  }
  // v1.5.0：文字轮播句库。整批预检同一纪律——形状不对就拦下整批，不静默丢。
  if (imported.quotes !== undefined) {
    const q = imported.quotes;
    if (!q || typeof q !== 'object' || Array.isArray(q)
      || !Array.isArray(q.items) || q.items.some(item => typeof item !== 'string')
      || (q.enabled !== undefined && typeof q.enabled !== 'boolean')
      || (q.anchor !== undefined && q.anchor !== '' && (typeof q.anchor !== 'string' || !parseDateKey(q.anchor)))) {
      errors.push(t('import.errQuotes'));
    }
  }
  if (errors.length) {
    return {
      ok: false,
      errors,
      msg: t('import.errSummary', {
        details: errors.slice(0, 4).join(t('import.errJoin')),
        more: errors.length > 4 ? t('import.errMore', { n: errors.length - 4 }) : ''
      })
    };
  }
  return { ok: true };
}

function shiftedTimestamp(ts, shiftMinutes) {
  const normalized = normalizeTimestamp(ts);
  if (!normalized || !shiftMinutes) return normalized;
  const d = new Date(normalized);
  d.setMinutes(d.getMinutes() + shiftMinutes);
  return normalizeTimestamp(`${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${d.getMinutes()}`);
}

function shiftedEntry(entry, shiftMinutes) {
  const next = {
    ...entry,
    tags: Array.isArray(entry.tags) ? entry.tags.slice() : [],
    ts: shiftedTimestamp(entry.ts, shiftMinutes)
  };
  if (entry.longConfirm) {
    next.longConfirm = {
      ...entry.longConfirm,
      startTs: shiftedTimestamp(entry.longConfirm.startTs, shiftMinutes),
      endTs: shiftedTimestamp(entry.longConfirm.endTs, shiftMinutes)
    };
  }
  return next;
}

function comparableImportEntry(entry) {
  return JSON.stringify({
    id: entry.id,
    ts: entry.ts,
    what: entry.what,
    tags: Array.isArray(entry.tags) ? entry.tags : [],
    planned: entry.planned === true || undefined,
    ongoing: entry.ongoing === true || undefined,
    longConfirm: entry.longConfirm
      ? { startTs: entry.longConfirm.startTs, endTs: entry.longConfirm.endTs }
      : undefined
  });
}

function preflightImportedEntries(current, importedEntries, opts = {}) {
  const shiftMinutes = Number(opts.shiftMinutes || 0);
  const currentEntries = Array.isArray(current && current.entries) ? current.entries : [];
  const byId = new Map();
  const byTime = new Map();
  currentEntries.forEach(entry => {
    byId.set(entry.id, entry);
    if (!byTime.has(entry.ts)) byTime.set(entry.ts, entry);
  });
  const additions = [];
  const conflicts = [];
  // v1.2.0：跳过项从「只计数」升级为「留下条目」，让导入预览把「完全相同、
  // 已存在」的记录也逐条摆出来——用户不必凭一个数字猜到底跳过了什么。skipped
  // 计数保留（旧调用方与 toast 文案仍读它），skippedEntries 是同一集合的明细。
  const skippedEntries = [];
  const skippedIndices = [];
  for (const [importIndex, raw] of (importedEntries || []).entries()) {
    const entry = shiftedEntry(raw, shiftMinutes);
    const sameId = byId.get(entry.id);
    if (sameId) {
      if (comparableImportEntry(sameId) === comparableImportEntry(entry)) {
        skippedEntries.push(shiftedEntry(entry, 0));
        skippedIndices.push(importIndex);
      } else conflicts.push({
        key: `conflict-${importIndex}-id`,
        index: importIndex,
        type: 'id',
        id: entry.id,
        ts: entry.ts,
        incoming: shiftedEntry(entry, 0),
        local: shiftedEntry(sameId, 0),
        signature: `${comparableImportEntry(entry)}|${comparableImportEntry(sameId)}`,
        message: t('import.conflictSameId', { id: entry.id })
      });
      continue;
    }
    const sameTime = byTime.get(entry.ts);
    if (sameTime) {
      conflicts.push({
        key: `conflict-${importIndex}-time`,
        index: importIndex,
        type: 'time',
        id: entry.id,
        ts: entry.ts,
        incoming: shiftedEntry(entry, 0),
        local: shiftedEntry(sameTime, 0),
        signature: `${comparableImportEntry(entry)}|${comparableImportEntry(sameTime)}`,
        message: t('import.conflictSameTime', { ts: entry.ts.replace('T', ' '), id: entry.id, localId: sameTime.id })
      });
      continue;
    }
    byId.set(entry.id, entry);
    byTime.set(entry.ts, entry);
    additions.push(entry);
  }
  const skipped = skippedEntries.length;
  // 同一份备份在预览期间不变。跳过与冲突以外的行就是新增，不必复制整份历史，
  // 也不因另一页写入了无关记录而要求重选。
  const reviewKey = JSON.stringify([shiftMinutes, skippedIndices, conflicts.map(c => [c.key, c.signature])]);
  if (conflicts.length) {
    // 有冲突时也照样把 additions/skippedEntries 报出去：它们不依赖冲突如何解决
    // （非冲突新增就是要加、完全相同就是要跳），预览要在用户还没做决定时就展示。
    return { ok: false, reviewKey, imported: 0, skipped, additions, skippedEntries, conflicts, resultEntries: currentEntries.map(entry => shiftedEntry(entry, 0)) };
  }
  const resultEntries = [...currentEntries.map(entry => shiftedEntry(entry, 0)), ...additions]
    .sort((a, b) => a.ts === b.ts
      ? String(a.id).localeCompare(String(b.id))
      : (a.ts < b.ts ? -1 : 1));
  return { ok: true, reviewKey, imported: additions.length, skipped, additions, skippedEntries, conflicts: [], resultEntries };
}

function mergedImportText(localWhat, incomingWhat) {
  const local = String(localWhat || '').trim();
  const incoming = String(incomingWhat || '').trim();
  if (!local) return incoming;
  if (!incoming || incoming === local) return local;
  return `${local}\n\n${incoming}`;
}

function applyImportedResolutions(current, importedEntries, opts, basePlan) {
  const shiftMinutes = Number(opts.shiftMinutes || 0);
  const resolutions = opts.resolutions || {};
  const working = (current.entries || []).map(entry => shiftedEntry(entry, 0));
  const byId = new Map(working.map(entry => [entry.id, entry]));
  const byTime = new Map(working.map(entry => [entry.ts, entry]));
  const conflictsByIndex = new Map(basePlan.conflicts.map(conflict => [conflict.index, conflict]));
  let imported = 0;
  let skipped = 0;

  const removeEntry = entry => {
    if (!entry) return;
    const index = working.findIndex(item => item.id === entry.id);
    if (index >= 0) working.splice(index, 1);
    byId.delete(entry.id);
    if (byTime.get(entry.ts)?.id === entry.id) byTime.delete(entry.ts);
  };
  const addEntry = entry => {
    const sameId = byId.get(entry.id);
    const sameTime = byTime.get(entry.ts);
    if (sameId || sameTime) return false;
    const clean = shiftedEntry(entry, 0);
    working.push(clean);
    byId.set(clean.id, clean);
    byTime.set(clean.ts, clean);
    return true;
  };

  for (const [importIndex, raw] of (importedEntries || []).entries()) {
    const incoming = shiftedEntry(raw, shiftMinutes);
    const conflict = conflictsByIndex.get(importIndex);
    if (conflict) {
      const resolution = resolutions[conflict.key];
      if (!resolution || resolution.signature !== conflict.signature) {
        return { ...basePlan, stale: Boolean(resolution), resolutionError: resolution ? t('import.staleResolution') : '' };
      }
      if (resolution.action === 'local') {
        skipped += 1;
        continue;
      }
      removeEntry(conflict.local);
      const candidate = resolution.action === 'merge'
        ? { ...conflict.local, what: mergedImportText(conflict.local.what, conflict.incoming.what) }
        : incoming;
      if (!addEntry(candidate)) {
        return { ...basePlan, resolutionError: t('import.resolutionConflict') };
      }
      imported += 1;
      continue;
    }

    const sameId = byId.get(incoming.id);
    if (sameId && comparableImportEntry(sameId) === comparableImportEntry(incoming)) {
      skipped += 1;
      continue;
    }
    if (!addEntry(incoming)) {
      return { ...basePlan, resolutionError: t('import.recomputeConflict') };
    }
    imported += 1;
  }

  const resultEntries = working.sort((a, b) => a.ts === b.ts
    ? String(a.id).localeCompare(String(b.id))
    : (a.ts < b.ts ? -1 : 1));
  return {
    ok: true,
    imported,
    skipped,
    conflicts: basePlan.conflicts,
    resolvedConflicts: basePlan.conflicts.length,
    resultEntries,
    data: { ...current, entries: resultEntries }
  };
}

export function mergeImportedEntries(current, importedEntries, opts = {}) {
  const plan = preflightImportedEntries(current, importedEntries, opts);
  if (opts.reviewKey !== undefined && opts.reviewKey !== plan.reviewKey) {
    return { ...plan, ok: false, stale: true, resolutionError: t('import.staleResolution') };
  }
  if (!plan.ok) {
    if (opts.resolutions) return applyImportedResolutions(current, importedEntries, opts, plan);
    return plan;
  }
  return {
    ...plan,
    data: { ...current, entries: plan.resultEntries }
  };
}

export function mergeImportedConfig(localConfig, importedConfig) {
  const local = normalizeConfig(localConfig);
  if (!importedConfig || typeof importedConfig !== 'object') return local;
  const imported = normalizeConfig(importedConfig);
  // v85：占位判据按 tagKey——备份里的 `Sleep` 遇上本机的 `sleep` 是同一个标签，
  // 不该在本机长出第二个 chip。本机拼写优先（导入永远不改本机数据）。
  const occupied = new Set([...local.mainline, ...local.chips.map(chip => chip.name)].map(tagKey));
  const mainline = local.mainline.slice();
  const chips = local.chips.map(chip => ({ ...chip }));
  // 备份带进来的新主线名（本机原本没有同名标签）：只有它们的免确认设置跟着导入。
  const appendedMainline = new Set();
  imported.mainline.forEach(name => {
    if (occupied.has(tagKey(name))) return;
    occupied.add(tagKey(name));
    appendedMainline.add(tagKey(name));
    mainline.push(name);
  });
  imported.chips.forEach(chip => {
    if (occupied.has(tagKey(chip.name))) return;
    occupied.add(tagKey(chip.name));
    chips.push({ ...chip });
  });
  // 格言合并与标签同一精神——本机优先：本机的显式值（含显式隐藏 ''）保留，
  // 只有本机从未设置过时才采用备份里的值。
  // 主线 longOk 与标签同一精神——本机同名优先：本机已有的主线名保留本机设置（不被备份
  // 删掉，也不被备份打开，与 chip 整条取本机同理）；只有备份新带进来的主线名采用备份
  // 的设置。v1.16.2 前是简单并集，一份备份就能替本机已有的主线打开免确认。
  const mainlineLongOk = [...new Set([
    ...(local.mainlineLongOk || []),
    ...(imported.mainlineLongOk || []).filter(name => appendedMainline.has(tagKey(name)))
  ])];
  const motto = local.motto !== undefined ? local.motto : imported.motto;
  // 行为开关始终以本机为准：导入是合并，不应让一份备份在本机静默开启提醒。
  // 开启过的设备会显式保存 `longReview:true`；关闭态不写键，保持默认关闭与零迁移。
  return normalizeConfig({
    version: 1,
    mainline,
    ...(local.longReview === true ? { longReview: true } : {}),
    mainlineLongOk,
    chips,
    motto
  });
}
