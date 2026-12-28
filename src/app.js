// 时间尺 (time-logger)
// Copyright © 2026 wowayou — https://github.com/wowayou/time-logger
// SPDX-License-Identifier: AGPL-3.0-or-later
// Commercial licensing available on request; contact via the repository above.
import {
  entriesRevision,
  defaultFormTimestamp,
  freeMinuteOnSameDay,
  normalizeEntries,
  openPlaceholderForDate,
  planDeleteEntry,
  settlementEndFor as getSettlementEndFor
} from './entry_model.js';
import {
  RECORD_MODE_KEY,
  SELECTED_DATE_KEY,
  THEME_KEY,
  SURFACE_KEY,
  DESKTOP_GLASS_KEY,
  normalizeSurface,
  TIMELINE_DENSITY_KEY,
  normalizeTimelineDensity,
  HERO_VISUAL_KEY,
  DAY_DIAL_KEY,
  normalizeHeroVisual,
  dropLegacyUiPreferences,
  VIEW_KEY,
  appendBootDiagSample,
  ensureFirstUsedDate,
  ensureLegacyLocalePinned,
  load,
  loadSnapshotChecked,
  loadConfig,
  loadConfigSnapshotChecked,
  loadQuotesSnapshotChecked,
  loadBackupChecked,
  mergeImportedConfig,
  mergeImportedEntries,
  mergeImportedFirstUsedDate,
  adoptImportedQuotes,
  loadQuotes,
  readBootDiag,
  readQuotesRaw,
  resolveMottoLine,
  saveQuotesChecked,
  readFirstUsedDate,
  rememberCustomTagForBucket,
  setBootDiagEnabled,
  saveChecked,
  saveConfigChecked,
  saveRecordsAndConfigChecked,
  uid,
  validateImportData,
  loadLocalePref,
  saveLocalePref,
  readUiPreference,
  saveUiPreference,
  refreshBucketLabels
} from './storage.js';
import { getLocale, plural, resolveLocale, setLocale, t, tList } from './i18n.js';
import { createIoActions } from './io_actions.js';
import { createSheetController } from './sheet_controller.js';
import {
  buildRangeSegmentsFromEntries,
  confirmSegmentInData,
  listPlannedEntries,
  milestoneCrossed,
  recordedDayCount,
  recordingMilestones,
  summarizeEntries,
  summarizeSegments,
  summarizeSegmentRows
} from './stats.js';
import {
  addDays,
  addMonths,
  addYears,
  fmtMins,
  hhmm,
  entryModeForDate,
  localDateKey,
  minsBetweenDates,
  nowStr,
  parseDateKey,
  periodLabel as getPeriodLabel,
  periodRange as getPeriodRange,
  shortDateLabel,
  todayStr
} from './time.js';
import {
  APP_VERSION,
  esc,
  iconSvg,
  renderDayHero,
  renderNowStrip,
  renderRuler,
  renderSummaryRows,
  renderTimeline,
  setButtonTip,
  placeTooltip,
  refreshTooltipPlacement
} from './ui.js';

  const bootTrace = window.__timelogBootTrace || null;
  function markBootTrace(name) {
    if (!bootTrace) return;
    const previous = bootTrace.marks.length ? bootTrace.marks[bootTrace.marks.length - 1].at : 0;
    bootTrace.marks.push({ name, at: Math.max(previous, performance.now()) });
  }
  function setBootSnapshotState(state) {
    if (!bootTrace) return;
    bootTrace.snapshot = state;
    bootTrace.snapshotStates.push(state);
  }
  markBootTrace('app_module_body_start');
  // v62 启动诊断（P33 取证）的两个早期采样点：模块图就绪时刻，以及「本次导航是否
  // 已被 SW 接管」——controller 必须赶在注册/claim 改变世界之前读，晚了读到的就
  // 不再是本次导航的真相。
  const bootDiagModuleAt = Math.round(performance.now());
  const bootDiagControlled = Boolean(navigator.serviceWorker && navigator.serviceWorker.controller);
  let bootDiagSnapshotAdopted = false;
  // 诊断 v2（v68，C6 第一优先）：SW 注册三态同样必须早读——冷启动的 reg.update()
  // 会在网络返回后改变 installing/waiting，晚读就分不清「启动继承的卡死态」与
  // 「本次更新检查新产生的过渡态」。值是固定枚举（i/w/a + Worker.state），无内容。
  let bootDiagSwStates = '';
  const bootDiagFormatSwStates = reg => {
    if (!reg) return 'none';
    const parts = [];
    if (reg.installing) parts.push(`i:${reg.installing.state}`);
    if (reg.waiting) parts.push(`w:${reg.waiting.state}`);
    if (reg.active) parts.push(`a:${reg.active.state}`);
    return parts.join('+') || 'empty';
  };
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
      navigator.serviceWorker.getRegistration()
        .then(reg => { bootDiagSwStates = bootDiagFormatSwStates(reg); })
        .catch(() => {});
    }
  } catch {}

  let sheetEditId = null;
  let pendingDelete = null;
  let undoDeleteState = null;
  let lastIntervalSignature = '';
  let state = { view: 'day', selectedDate: '' };
  const HELP_SEEN_KEY = 'timelog.helpSeen.v16';
  const BOOT_SNAPSHOT_KEY = 'timelog.bootSnapshot.v1';
  const UNRECORDED_GAP_FLOOR_MIN = 15;

  // SPEC-001：同一份代码同时部署在旧 origin（GitHub Pages）和新 origin
  // （time.eigentime.org），迁移横幅只在旧 origin 出现。带尾斜杠的
  // startsWith('/time-logger/') 特意排除镜像预览路径 /time-logger-site/app/
  // （该路径的下一个字符是 '-'，不是 '/'，不会误命中）。
  // SPEC-002（v76）：旧 origin 浸泡期已确认足够，转为完整应用 + 只读——同一个
  // isLegacyOrigin() 现在还驱动全部写路径入口的收敛（见 render()/renderChrome()/
  // renderTimeline 的 readOnly 分支）。
  function isLegacyOrigin() {
    return location.hostname === 'wowayou.github.io' && location.pathname.startsWith('/time-logger/');
  }

  // SPEC-002：横幅转为常驻不可关闭（去掉「知道了」/「重开」，只保留「打开新地址」），
  // 不再有 dismissed 状态——旧 origin 上永远显示，新 origin 上永远隐藏。
  function updateMigrationNotice() {
    const notice = document.getElementById('migration-notice');
    if (!notice) return;
    notice.hidden = !isLegacyOrigin();
  }

  function defaultFormTs(entries = load().entries) {
    const dateKey = state.selectedDate || todayStr();
    return defaultFormTimestamp(entries, dateKey);
  }

  function periodRange(view = state.view, dateKey = state.selectedDate) {
    return getPeriodRange(view, dateKey);
  }
  function periodLabel(opts = {}) {
    return getPeriodLabel(state.view, state.selectedDate, opts);
  }
  function periodFullLabel() {
    return getPeriodLabel(state.view, state.selectedDate);
  }

  function persistState() {
    saveUiPreference(VIEW_KEY, state.view);
    saveUiPreference(SELECTED_DATE_KEY, state.selectedDate);
  }

  // --- Theme ---
  function getSysPref() {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  function currentSurface() {
    return normalizeSurface(readUiPreference(SURFACE_KEY));
  }
  // 不支持嵌套选择器和 :has 时不能把新建面板挂成侧栏，否则旧的全屏遮罩会挡住应用。
  const desktopWidth = window.matchMedia(CSS.supports('selector(&:has(*))') ? '(min-width: 960px)' : 'not all');
  function glassActive() {
    return document.documentElement.dataset.desktop === 'glass';
  }
  function applyDesktop() {
    const glass = readUiPreference(DESKTOP_GLASS_KEY) === '1';
    if (desktopWidth.matches && glass) document.documentElement.dataset.desktop = 'glass';
    else delete document.documentElement.dataset.desktop;
    for (const btn of document.querySelectorAll('#desktop-seg button')) {
      const active = btn.dataset.layout === (glass ? 'glass' : 'classic');
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    applySurface();
    scheduleDayDock();
  }
  // 等当前的渲染、面板切换或关闭全部结束，避免编辑打开时的中途 render 重入新建。
  let dockScheduled = false;
  function scheduleDayDock() {
    if (dockScheduled || (!glassActive() && !sheetController.isDocked())) return;
    dockScheduled = true;
    queueMicrotask(() => {
      dockScheduled = false;
      const wanted = glassActive() && state.view === 'day' && state.selectedDate === todayStr()
        && newEntryMode() === 'log' && !document.getElementById('add-btn').hidden;
      sheetController.syncDayDock(wanted);
    });
  }
  function syncMetaThemeColor(themePref = readUiPreference(THEME_KEY) || 'auto', surface = currentSurface()) {
    const effective = themePref === 'auto' ? getSysPref() : themePref;
    const lightBg = surface === 'tactile' ? '#eef0f5' : '#eceef3';
    document.getElementById('meta-theme-color').setAttribute('content', glassActive() ? '#050910' : effective === 'light' ? lightBg : '#0e0f13');
  }
  function applyTheme(pref) {
    const html = document.documentElement;
    if (pref === 'auto') {
      html.removeAttribute('data-theme');
    } else {
      html.setAttribute('data-theme', pref);
    }
    syncMetaThemeColor(pref, currentSurface());
    document.querySelectorAll('#theme-seg button').forEach(btn => {
      const selected = btn.dataset.theme === pref;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
  }
  function applySurface(value = currentSurface()) {
    const surface = normalizeSurface(value);
    const html = document.documentElement;
    if (surface === 'tactile' && !glassActive()) {
      html.setAttribute('data-surface', 'tactile');
    } else {
      html.removeAttribute('data-surface');
    }
    syncMetaThemeColor(readUiPreference(THEME_KEY) || 'auto', surface);
    document.querySelectorAll('#surface-seg button').forEach(btn => {
      const selected = btn.dataset.surface === surface;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
  }
  // v1.8.1：时间轴行布局。读失败/非法值都按默认全文（v1.8.2）；写不下只留本页会话选择
  // （readUiPreference 的内存覆盖），与主题同一降级路径。
  function currentTimelineDensity() {
    return normalizeTimelineDensity(readUiPreference(TIMELINE_DENSITY_KEY));
  }
  function setTimelineDensity(value) {
    const density = normalizeTimelineDensity(value);
    saveUiPreference(TIMELINE_DENSITY_KEY, density);
    document.querySelectorAll('#density-seg button').forEach(btn => {
      const selected = btn.dataset.density === density;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    render();
  }
  // v1.13.0：首屏卡片图形（比例 ⇄ 分布），日周月年共用；与时间轴布局同一降级路径，默认比例。
  function currentHeroVisual() {
    return normalizeHeroVisual(readUiPreference(HERO_VISUAL_KEY));
  }
  function dayDialEnabled() {
    return readUiPreference(DAY_DIAL_KEY) === '1';
  }
  function locateDialEntry(el) {
    // Match the actual visible row, including clipped overnight entries and gaps.
    const row = Array.from(document.querySelectorAll('#timeline .entry')).find(item =>
      el.dataset.dialId !== undefined ? item.dataset.id === el.dataset.dialId
        : item.dataset.gapTs === el.dataset.dialGap);
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    // Read-only rows have no tab stop. Let them take focus for navigation only.
    if (!row.hasAttribute('tabindex')) row.tabIndex = -1;
    row.focus({ preventScroll: true });
  }
  function toggleHeroVisual() {
    // 从键盘切换时焦点在旧按钮上，重绘后它被替换——把焦点交给新按钮，不让它掉回 body。
    const hadFocus = document.activeElement instanceof HTMLElement && document.activeElement.classList.contains('hero-switch');
    saveUiPreference(HERO_VISUAL_KEY, currentHeroVisual() === 'detail' ? 'ratio' : 'detail');
    render();
    if (hadFocus) document.querySelector('#ruler .hero-switch')?.focus({ preventScroll: true });
  }
  function setThemePref(pref) {
    saveUiPreference(THEME_KEY, pref);
    applyTheme(pref);
  }
  function setSurfacePref(value) {
    const surface = normalizeSurface(value);
    saveUiPreference(SURFACE_KEY, surface);
    applySurface(surface);
  }

  // SPEC-014 §2：语言开关只出现在「更多」sheet 里，切换时该 sheet本身没有任何
  // 未保存的输入控件（没有 textarea/input 承载草稿），因此不需要禁用切换或强制
  // 先关闭其它 sheet——采用与 toggleBootDiag 相同的「原地重渲染当前更多 sheet +
  // 刷新主内容 render()」模式：不刷新页面、不丢输入（本来就没有输入）。
  function setLocalePref(code) {
    saveLocalePref(code);
    setLocale(resolveLocale(code, navigator.languages));
    refreshBucketLabels();
    applyShellI18n();
    document.documentElement.lang = getLocale();
    render();
    sheetController.openMoreSheet();
  }

  // --- Compute entries and summaries ---
  function settlementEndFor(startTs, dateKey, entries = load().entries) {
    return getSettlementEndFor(entries, startTs, dateKey);
  }
  // v87：`config` 一次读、往下传。stats.js 的桶查询每个片段要问三次（classifySegment
  // 两次 + addBucket 一次），不传的话每次都重新 localStorage.getItem + JSON.parse +
  // normalizeConfig——年视图一次 summarize 实测 1994 次。stats.js 仍不 import
  // loadConfig（模块边界不变），config 由这里注入。
  function summarizeRange(start, end, opts = {}) {
    return summarizeEntries(load().entries, start, end, { config: loadConfig(), ...opts });
  }
  function computeDay(allEntries = load().entries, config = loadConfig()) {
    const { start, end } = periodRange('day', state.selectedDate);
    const now = new Date();
    const statEnd = state.selectedDate === todayStr() ? now : end;
    const segments = buildRangeSegmentsFromEntries(allEntries, start, statEnd, { now, config });
    const timeline = segments.filter(segment => segment.e || segment.mins >= UNRECORDED_GAP_FLOOR_MIN);
    const planned = listPlannedEntries(allEntries, state.selectedDate);
    return { timeline, planned, segments, start, now, totals: summarizeSegments(segments, config) };
  }
  // v1.15.6：current 标出含今天的那一行（周/月列日→今天，年列月→本月），只认本地自然日；
  // 历史周期没有。跨午夜由 dataSignature 里的 today 触发重渲。
  // v1.16.0（SPEC-016 D）：所看这天能怎么新增——FAB 的显隐与主文案、时间轴空状态的
  // 指引共用这一处判断。'none'＝不能新增（只读旧站、+8 日起），'plan'＝FAB 是「计划一条」
  // （+1…+7 日强制计划，或今天偏好计划），否则 'log'。此前空状态一律叫人点「＋ 记一条」。
  function newEntryMode(dateMode = entryModeForDate(state.selectedDate)) {
    if (!dateMode.canCreate || isLegacyOrigin()) return 'none';
    const preferPlan = readUiPreference(RECORD_MODE_KEY) === 'plan';
    return dateMode.forcedMode === 'plan' || (dateMode.kind === 'today' && preferPlan) ? 'plan' : 'log';
  }

  function summaryRows() {
    const { start } = periodRange();
    const today = todayStr();
    if (state.view === 'week') {
      return Array.from({ length: 7 }, (_, i) => {
        const d = addDays(start, i);
        const key = localDateKey(d);
        return { key, label: shortDateLabel(d), rangeStart: d, rangeEnd: addDays(d, 1), targetView: 'day', current: key === today };
      });
    }
    if (state.view === 'month') {
      const rows = [];
      for (let d = new Date(start); d.getMonth() === start.getMonth(); d = addDays(d, 1)) {
        const key = localDateKey(d);
        rows.push({ key, label: shortDateLabel(d), rangeStart: new Date(d), rangeEnd: addDays(d, 1), targetView: 'day', current: key === today });
      }
      return rows;
    }
    if (state.view === 'year') {
      // 验收指出旧的 t('chrome.monthCell', {n}) 插值在英文侧读成 "Month 1"…
      // "Month 12"；改用真正的月份短名数组（zh 一侧逐字节与旧模板输出相同）。
      const monthShort = tList('date.monthShort');
      const thisMonth = today.slice(0, 7);
      return Array.from({ length: 12 }, (_, i) => {
        const d = new Date(start.getFullYear(), i, 1);
        const key = localDateKey(d);
        return { key, label: monthShort[i] || String(i + 1), rangeStart: d, rangeEnd: addMonths(d, 1), targetView: 'month', current: key.slice(0, 7) === thisMonth };
      });
    }
    return [];
  }

  // --- Navigation ---
  const VIEW_ORDER = ['day', 'week', 'month', 'year'];
  // 只记这次下钻的父行。按日期重新找节点，让跨分钟重画、旋转和字号变化后仍能返回。
  const reviewTrail = [];
  function summaryRow(date) {
    return Array.from(document.querySelectorAll('#timeline .sum-row')).find(row => row.dataset.date === date);
  }
  function setView(view) {
    const index = reviewTrail.findIndex(point => point.view === view);
    const point = reviewTrail[index];
    reviewTrail.length = index < 0 ? 0 : index;
    sheetController.setAnalyticsReturn(null);
    const direction = Math.sign(VIEW_ORDER.indexOf(view) - VIEW_ORDER.indexOf(state.view));
    state.view = view;
    sheetController.closeEditSheet();
    sheetController.closeForm();
    persistState();
    render();
    if (point) {
      const row = summaryRow(point.date);
      if (row) {
        const rect = row.getBoundingClientRect();
        const top = Math.max(0, Math.min(point.top, innerHeight - rect.height));
        window.scrollBy(0, rect.top - top);
        row.focus({ preventScroll: true });
      }
    }
    animateContentEnter(direction);
  }
  function setSelectedDate(dateKey) {
    if (state.selectedDate !== dateKey) {
      reviewTrail.length = 0;
      sheetController.setAnalyticsReturn(null);
    }
    state.selectedDate = dateKey;
    persistState();
  }
  function shiftPeriod(delta) {
    const d = parseDateKey(state.selectedDate) || new Date();
    if (state.view === 'day') setSelectedDate(localDateKey(addDays(d, delta)));
    if (state.view === 'week') setSelectedDate(localDateKey(addDays(d, delta * 7)));
    if (state.view === 'month') setSelectedDate(localDateKey(addMonths(d, delta)));
    if (state.view === 'year') setSelectedDate(localDateKey(addYears(d, delta)));
    sheetController.closeEditSheet();
    sheetController.closeForm();
    render();
    animateContentEnter(Math.sign(delta));
  }
  function goToday() {
    const prevDate = state.selectedDate;
    setSelectedDate(todayStr());
    sheetController.closeEditSheet();
    sheetController.closeForm();
    render();
    const today = todayStr();
    animateContentEnter(today > prevDate ? 1 : (today < prevDate ? -1 : 0));
  }
  function drill(el) {
    if (el.classList.contains('sum-row')) {
      reviewTrail.push({ view: state.view, date: el.dataset.date, top: el.getBoundingClientRect().top });
    } else {
      reviewTrail.length = 0;
      sheetController.setAnalyticsReturn(el);
    }
    state.view = el.dataset.view;
    state.selectedDate = el.dataset.date;
    persistState();
    sheetController.closeEditSheet();
    // 事项排行从「更多 → 时间分析」里下钻：整层关掉，不沿返回栈回到「更多」。
    sheetController.closeAllForms();
    render();
    window.scrollTo(0, 0);
    document.querySelector('#view-tabs .active')?.focus({ preventScroll: true });
  }

  // R7：切视图/切周期后内容方向性滑入（280ms）——只在导航函数里、render() 之后
  // 调用，纯视觉糖：从偏移位滑到原位，不影响内容或任何时序；reduced-motion 跳过。
  // direction: 1=正向（下一段/更晚的视图/更晚的日期），-1=反向，0/falsy=不动画。
  function animateContentEnter(direction) {
    if (!direction) return;
    if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dx = direction > 0 ? 14 : -14;
    [document.getElementById('ruler'), document.getElementById('timeline')].forEach(el => {
      if (!el) return;
      el.style.transition = 'none';
      el.style.transform = `translateX(${dx}px)`;
      el.style.opacity = '0';
      void el.offsetWidth;
      requestAnimationFrame(() => {
        el.style.transition = 'transform 0.28s ease-out, opacity 0.22s ease';
        el.style.transform = '';
        el.style.opacity = '';
        const clear = () => { el.style.transition = ''; el.removeEventListener('transitionend', clear); };
        el.addEventListener('transitionend', clear);
      });
    });
  }

  // --- Render ---
  function render() {
    scheduleDayDock();
    // Closing a sheet restores its source row before this render replaces the
    // timeline; minute ticks can replace a keyboard-focused row as well. Keep
    // that same existing row focused, never redirect focus from a form/control.
    const active = document.activeElement;
    const focusedEntryId = active instanceof HTMLElement && active.matches('.entry[data-id][tabindex]')
      ? active.dataset.id : '';
    // v86：记下这一帧代表的分钟。定时器被系统冻住时（S23 实录：应用在前台，界面
    // 却停在一两分钟前），它是「界面已经过期」的廉价判据——见 refreshLiveClockOnTouch。
    lastRenderedMinute = nowStr();
    // 每帧只读一份记录与配置，显式往下传；不让只读性能优化污染写路径的新对象图。
    const entries = load().entries;
    const config = loadConfig();
    renderChrome(entries, config);
    if (state.view === 'day') {
      const day = computeDay(entries, config);
      const isToday = state.selectedDate === todayStr();
      renderDayHero(day.totals, day.timeline.length || day.planned.length || day.totals.total, {
        isToday,
        segments: day.timeline,
        dayStart: day.start,
        now: day.now,
        dial: dayDialEnabled(),
        allSegments: day.segments,
        planned: day.planned,
        visual: currentHeroVisual(),
        asOf: nowStr().slice(11, 16)
      });
      // 「正在做」也是编辑入口。只读站保留时间轴上的时长，不展示可点击的状态条。
      renderNowStrip(day.timeline, isToday && !isLegacyOrigin(), config);
      renderTimeline(day.timeline, {
        sheetEditId,
        config,
        plannedItems: day.planned,
        isToday,
        nowLabel: nowStr().slice(11, 16),
        // SPEC-002：旧 origin 只读——行不可点开编辑、不渲染补一下/标记已发生/确认
        // 等写入口，左滑轨道因缺少 data-action="start-edit" 锚点而自然不启用。
        readOnly: isLegacyOrigin(),
        emptyMode: newEntryMode(),
        density: currentTimelineDensity()
      });
      if (active instanceof HTMLElement && active.matches('.dial-toggle')) {
        document.querySelector('#ruler .dial-toggle')?.focus({ preventScroll: true });
      }
      if (focusedEntryId) {
        const row = Array.from(document.querySelectorAll('.entry[data-id][tabindex]'))
          .find(el => el.dataset.id === focusedEntryId);
        if (row) row.focus({ preventScroll: true });
      }
      lastIntervalSignature = dataSignature(entries);
      refreshTooltipPlacement();
      saveBootSnapshot();
      return;
    }
    const { start, end } = periodRange();
    // 总览与各行只分段一次；按日切好的分段也能直接按月汇总成年视图的 12 行。
    const segments = buildRangeSegmentsFromEntries(entries, start, end, { config });
    renderRuler(summarizeSegments(segments, config), 1, state.view, { segments, rangeStart: start, now: new Date(), visual: currentHeroVisual() });
    renderNowStrip([], false, config);
    const focusedDate = active instanceof HTMLElement && active.matches('.sum-row') ? active.dataset.date : '';
    renderSummaryRows(summarizeSegmentRows(segments, summaryRows(), config));
    if (focusedDate) summaryRow(focusedDate)?.focus({ preventScroll: true });
    lastIntervalSignature = dataSignature(entries);
    refreshTooltipPlacement();
    saveBootSnapshot();
  }

  function saveBootSnapshot() {
    try {
      const app = document.querySelector('.app');
      const addBtn = document.getElementById('add-btn');
      const listFade = document.getElementById('list-fade');
      if (!app || !addBtn) return;
      sessionStorage.setItem(BOOT_SNAPSHOT_KEY, JSON.stringify({
        // v56：快照带版本戳——应用更新后（SKIP_WAITING reload）不得把旧版 DOM 形态
        // 交给新版 JS 还跳过首轮渲染；init() 里版本不符则按无快照走正常启动。
        appVersion: APP_VERSION,
        // SPEC-013：语言也是快照的有效性条件（见 index.html 的 locale 门）。
        locale: getLocale(),
        appHtml: app.innerHTML,
        addHtml: addBtn.innerHTML,
        addHidden: addBtn.hidden,
        addAria: addBtn.getAttribute('aria-label') || '',
        fadeHidden: listFade ? listFade.hidden : true,
        dataRaw: localStorage.getItem('timelog.v1'),
        configRaw: localStorage.getItem('timelog.config'),
        // v1.5.0：文字轮播在独立键里；换了句库的快照不得接回旧句子（index.html 同一门）。
        quotesRaw: readQuotesRaw(),
        // 快照记录实际画出的状态；若偏好未能落盘，index.html 的存储比对必须拒绝它。
        view: state.view,
        selectedDate: state.selectedDate,
        recordMode: readUiPreference(RECORD_MODE_KEY),
        // v1.8.1：实际画出的时间轴布局（已归一化）；index.html 按同一归一化比对存储。
        timelineDensity: currentTimelineDensity(),
        // v1.13.0：实际画出的卡片图形（已归一化）；index.html 按同一归一化比对存储。
        heroVisual: currentHeroVisual(),
        dayDial: dayDialEnabled(),
        today: todayStr()
      }));
    } catch {}
  }
  function syncCrossTabSpace() {
    const banner = document.getElementById('cross-tab-banner');
    const height = banner && !banner.hidden ? Math.ceil(banner.getBoundingClientRect().height) : 0;
    const root = document.documentElement;
    const value = `${height}px`;
    if (root.style.getPropertyValue('--cross-tab-height') !== value) root.style.setProperty('--cross-tab-height', value);
  }

  function showCrossTabBanner(visible) {
    const banner = document.getElementById('cross-tab-banner');
    if (banner) banner.hidden = !visible;
    syncCrossTabSpace();
  }

  function renderChrome(entries = load().entries, config = loadConfig()) {
    showCrossTabBanner(false);
    document.querySelectorAll('#view-tabs button').forEach(btn => {
      const selected = btn.dataset.view === state.view;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    // 里程碑从当前数据派生（最早真实记录→今天 + 有真实记录的自然日数），因此随
    // 完整备份天然恢复；本机安装日 firstUsedDate 已降为纯诊断值，不再上 header。
    const { journeyDay, recordedDays, milestoneDay } = recordingMilestones(entries, todayStr());
    const usageEl = document.getElementById('usage-day');
    if (usageEl) {
      // 一条真实记录都没有时不编造里程碑，直接不显示。
      usageEl.hidden = recordedDays === 0;
      // v1.6.0（D32）：今天恰好是第 7/30/100… 个记录日时整天高亮；只换样式和读屏，
      // 可见文字不变（320px 下这行已经贴着「···」按钮，加字只会被省略号截掉）。
      usageEl.classList.toggle('is-milestone', milestoneDay > 0);
      if (recordedDays > 0) {
        // SPEC-014 §3：「N 天/days」的单复数用 i18n.js 的 plural() 现算，再整体
        // 塞进 {recorded}——中文两形取值相同，字节不变；英文 N=1 时读 "1 day"。
        const recordedLabel = plural(recordedDays, {
          one: t('chrome.recordedDayOne', { n: recordedDays }),
          other: t('chrome.recordedDayOther', { n: recordedDays })
        });
        usageEl.textContent = t('chrome.milestone', { journey: journeyDay, recorded: recordedLabel });
        usageEl.setAttribute('aria-label', milestoneDay > 0
          ? t('chrome.milestoneAriaToday', { journey: journeyDay, recorded: recordedLabel, n: milestoneDay })
          : t('chrome.milestoneAria', { journey: journeyDay, recorded: recordedLabel }));
      }
    }
    // R5：当前周期是否包含今天——驱动「回到今天」按钮的条件渲染 + 日期行内的
    // 「今天」常驻高亮字样，两处共用同一次判定。
    const { start: periodStart, end: periodEnd } = periodRange();
    const todayDate = parseDateKey(todayStr());
    const inCurrentPeriod = Boolean(todayDate && todayDate >= periodStart && todayDate < periodEnd);
    const periodEl = document.getElementById('period-label');
    const periodText = periodLabel({ short: state.view === 'week' });
    // v1.15.7：字样跟着视图走（今天 / 本周 / 本月 / 今年），与「回到…」按钮同一套说法；
    // 此前四个视图都写「今天」，周视图读成「11/23-11/29 今天」。
    // 显式 t('…')：audit 只能静态追踪字面量键。
    const badgeText = state.view === 'week' ? t('chrome.badgeWeek')
      : state.view === 'month' ? t('chrome.badgeMonth')
        : state.view === 'year' ? t('chrome.badgeYear') : t('chrome.todayBadge');
    periodEl.innerHTML = inCurrentPeriod
      ? `${periodText} <span class="period-today-badge">${esc(badgeText)}</span>`
      : periodText;
    periodEl.setAttribute('aria-label', periodFullLabel());
    // R2+FAB：悬浮「记一条」——只在日视图出现；主文案随计划/记录模式，副文案标注
    // 续记起点（续 X 起 · 已 Ymin）。底部渐隐遮罩与 FAB 同步显隐。
    const addBtn = document.getElementById('add-btn');
    const listFade = document.getElementById('list-fade');
    const isDay = state.view === 'day';
    const dateMode = entryModeForDate(state.selectedDate);
    // SPEC-002：旧 origin 只读——FAB 与配套渐隐层是唯一的新增入口，收敛掉。
    // v77：defaultFormTimestamp 返回空串＝所看这天已被记录覆盖到最后一分钟
    // （尾点是 23:59 的真实记录），当天没有任何合法的新增起点——与其给一个点
    // 进去必然报冲突的按钮，不如按既有惯例隐藏 FAB（切一刀/编辑仍可从行进入）。
    const fabStart = isDay ? defaultFormTs(entries) : '';
    const entryMode = newEntryMode(dateMode);
    const canCreate = isDay && entryMode !== 'none' && fabStart !== '';
    addBtn.hidden = !canCreate;
    if (listFade) listFade.hidden = !canCreate;
    if (canCreate) {
      const isPlan = entryMode === 'plan';
      const mainLabel = isPlan ? t('chrome.fabPlan') : t('chrome.fabLog');
      const sub = fabSubCopy(fabStart, entries);
      addBtn.innerHTML = `<span class="fab-main">${mainLabel}</span>${sub ? `<span class="fab-sub">${esc(sub)}</span>` : ''}`;
      // FAB 有可见文案，不需要 hover tooltip；且 `button[data-tip]` 会把 position 强制
      // 成 relative（tooltip 定位规则），破坏 fixed 悬浮——所以只设 aria-label，不设 data-tip。
      addBtn.setAttribute('aria-label', isPlan ? t('chrome.fabPlanAria') : t('chrome.fabLogAria'));
    }
    // 阶段格言（v69，C13）：只在日视图显示；textContent 填充（用户/导入文案不进
    // innerHTML）。'' ＝显式隐藏——此时唯一入口是「···」更多里的「阶段格言」。
    // v1.5.0（D31）：文字轮播开启时同一位置显示当天那一句，只由日期决定。
    const mottoEl = document.getElementById('motto-line');
    if (mottoEl) {
      const line = resolveMottoLine(config, loadQuotes(), todayStr());
      const showMotto = isDay && Boolean(line.text);
      mottoEl.hidden = !showMotto;
      mottoEl.classList.toggle('is-quote', line.kind === 'quote');
      if (showMotto) {
        mottoEl.textContent = line.text;
        mottoEl.setAttribute('aria-label', line.kind === 'quote'
          ? t('chrome.quoteAria', { motto: line.text })
          : t('chrome.mottoAria', { motto: line.text }));
      }
    }
    const periodNames = { day: t('period.day'), week: t('period.week'), month: t('period.month'), year: t('period.year') };
    const todayLabels = { day: t('period.backDay'), week: t('period.backWeek'), month: t('period.backMonth'), year: t('period.backYear') };
    const todayTip = t('period.backTip', { period: periodNames[state.view] });
    const todayBtn = document.getElementById('today-btn');
    // R5：只在离开当前周期（已不含今天）后才出现，避免常驻占位。
    todayBtn.hidden = inCurrentPeriod;
    todayBtn.textContent = todayLabels[state.view];
    setButtonTip(todayBtn, todayTip, todayLabels[state.view]);
    document.querySelectorAll('[data-action="shift-period"]').forEach(btn => {
      const isPrev = Number(btn.dataset.delta || 0) < 0;
      const dir = isPrev ? t('period.prev') : t('period.next');
      const text = t('period.shiftTip', { dir, period: periodNames[state.view] });
      setButtonTip(btn, text, t('period.shiftAria', { dir, period: periodNames[state.view] }));
    });
    const labels = { day: t('list.titleDay'), week: t('list.titleWeek'), month: t('list.titleMonth'), year: t('list.titleYear') };
    document.getElementById('list-label').textContent = labels[state.view];
  }

  // R2+FAB 副文案：续记起点。今天有记录 → 「续 hh:mm 起 · 已 Ymin」；今天空 →
  // 「今天还没记」；历史空 → 「这天还没记」。
  // v77：历史日再分两种——尾点是**未记录占位**才叫「续」（确实有一段空白可以接
  // 着写）；尾点是**真实记录**时那天已被覆盖到 24:00，没有可续之物，默认起点是
  // 其后一分钟，文案随之改为「补记」，与表单标题（非今天＝补记）同一套词汇。
  function fabSubCopy(start, entries) {
    const dateKey = state.selectedDate;
    const isToday = dateKey === todayStr();
    const dayLogged = entries.filter(e => !e.planned && e.ts.slice(0, 10) === dateKey);
    if (!dayLogged.length) return isToday ? t('fab.emptyToday') : t('fab.emptyOtherDay');
    if (!start) return '';
    if (!isToday) {
      return openPlaceholderForDate(entries, dateKey)
        ? t('fab.continueFrom', { time: hhmm(start) })
        : t('fab.backfillFrom', { time: hhmm(start) });
    }
    const settlement = settlementEndFor(start, dateKey, entries);
    const dur = settlement.endTs ? minsBetweenDates(new Date(start), new Date(settlement.endTs)) : 0;
    return t('fab.ongoingFrom', { time: hhmm(start), dur: fmtMins(dur) });
  }

  // Read failures are not an empty database or a concurrent revision. Stop
  // before source/planner comparisons; keep the caller's draft/undo state.
  function checkedActionSnapshot(reader, errorRole = '') {
    const snapshot = reader();
    if (snapshot.ok) return snapshot;
    const message = snapshot.message || t('toast.writeQuota');
    const error = errorRole && document.querySelector(`#form-sheet [data-role="${errorRole}"]`);
    if (error) {
      error.setAttribute('role', 'alert');
      error.setAttribute('aria-atomic', 'true');
      error.textContent = message;
      error.hidden = false;
    } else showInfoToast(message);
    return null;
  }

  // --- Segment confirmation ---
  function confirmSegment(id, endTs) {
    const snapshot = checkedActionSnapshot(loadSnapshotChecked);
    if (!snapshot) return;
    const configSnapshot = checkedActionSnapshot(loadConfigSnapshotChecked);
    if (!configSnapshot) return;
    const { data: d, raw } = snapshot;
    const result = confirmSegmentInData(d, id, endTs, { config: configSnapshot.config });
    if (!result.ok) {
      if (result.reason === 'stale') {
        showInfoToast(t('toast.segmentChanged'));
      }
      render();
      return;
    }
    normalizeEntries(d, { todayKey: todayStr(), createId: uid });
    const write = saveChecked(d, raw);
    if (!write.ok) {
      showInfoToast(write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('toast.writeQuota')));
      render();
      return;
    }
    render();
  }

  // --- Delete / undo ---
  function deleteError(message) {
    const error = document.querySelector('#form-sheet [data-role="delete-error"]');
    if (!error) return;
    error.setAttribute('role', 'alert');
    error.setAttribute('aria-atomic', 'true');
    error.textContent = message;
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
  }

  function requestDelete(id, opts = {}) {
    const snapshot = checkedActionSnapshot(loadSnapshotChecked, sheetController.getSheetMode() === 'edit' ? 'conflict-error' : '');
    if (!snapshot) return;
    const d = snapshot.data;
    const entry = d.entries.find(item => item.id === id);
    const plan = planDeleteEntry(d.entries, id, { todayKey: todayStr(), nowTs: nowStr() });
    if (!entry || !plan.ok) return;
    pendingDelete = {
      id,
      plan,
      sourceRevision: entriesRevision([entry]),
      returnToEdit: opts.returnToEdit !== false && sheetController.getSheetMode() === 'edit'
    };
    sheetController.openFormSheet({ mode: 'delete-confirm', deletePlan: plan, deleteEntry: entry });
  }

  function cancelDelete() {
    const pending = pendingDelete;
    pendingDelete = null;
    sheetController.closeFormSheet({ restoreFocus: false });
    if (pending && pending.returnToEdit) sheetController.startEdit(pending.id);
    else render();
  }

  let undoConflictTimer = null;
  function hideUndoToast() {
    clearTimeout(undoConflictTimer);
    if (undoDeleteState && undoDeleteState.timer) clearTimeout(undoDeleteState.timer);
    if (undoDeleteState && undoDeleteState.detach) undoDeleteState.detach();
    undoDeleteState = null;
    const toast = document.getElementById('undo-toast');
    if (toast) toast.hidden = true;
  }

  // v84（维护者方案 b）：8 秒上限不动，但**你已经在做别的事**就收起——那是比倒计时
  // 更准的失效信号，也是「横幅停留太长」的真实答案。撤销窗口与横幅同生共死（红线
  // 语义不变：横幅在＝还能撤销），所以这里只是让它更早、更自然地结束。
  // 触发口径刻意收窄：滚动、指针按下、键盘按键；且**不含撤销按钮自身**（点它是使用
  // 撤销，不是放弃撤销），也跳过删除刚结束那一帧的余波（`once` + 捕获阶段 + 忽略
  // 首次 100ms 内的事件，避免确认删除的那一下点击顺手把自己关掉）。
  // 宽限期与 sheet 关闭动画（320ms）同源：确认删除后面板正在收起，那一段的滚动与
  // 布局余波不是「你在做别的事」，不能算数。
  const UNDO_ARM_GRACE_MS = 350;

  function armUndoDismissOnInteraction() {
    // 宽限期用**定时器**而不是 Date.now() 差值：测试夹具会把 Date.now() 冻在固定时刻
    // （FixedDate），任何基于时钟差的宽限判据在那里恒为 0，守卫会静默失效——第一版
    // 就是这么写的，用例因此变红，才发现这条依赖。定时器不受冻结时钟影响。
    let detach = () => {};
    const armTimer = setTimeout(() => {
      const onInteract = event => {
        // 点「撤销」本身是**使用**撤销，不是放弃它。
        if (event.target instanceof Element && event.target.closest('[data-action="undo-delete"]')) return;
        hideUndoToast();
      };
      const opts = { capture: true, passive: true };
      window.addEventListener('scroll', onInteract, opts);
      document.addEventListener('pointerdown', onInteract, opts);
      document.addEventListener('keydown', onInteract, opts);
      detach = () => {
        window.removeEventListener('scroll', onInteract, opts);
        document.removeEventListener('pointerdown', onInteract, opts);
        document.removeEventListener('keydown', onInteract, opts);
      };
    }, UNDO_ARM_GRACE_MS);
    return () => {
      clearTimeout(armTimer);
      detach();
    };
  }

  // 撤销窗口只给删除：横幅在＝还能撤销，8 秒、做别的事即收起、别处改过数据即失效。
  // （v1.15.0 曾让新建记录共用它，v1.15.1 维护者要求去掉。）
  function showUndoToast(beforeData, afterRevision) {
    hideUndoToast();
    const toast = document.getElementById('undo-toast');
    if (!toast) return;
    const message = toast.querySelector('[data-role="undo-message"]');
    const button = toast.querySelector('[data-action="undo-delete"]');
    if (message) message.textContent = t('toast.deleted');
    if (button) button.hidden = false;
    toast.hidden = false;
    const timer = setTimeout(hideUndoToast, 8000);
    undoDeleteState = { beforeData, afterRevision, timer, detach: armUndoDismissOnInteraction() };
  }

  function cancelUndoForConflict() {
    if (!undoDeleteState) return;
    const toast = document.getElementById('undo-toast');
    const message = toast && toast.querySelector('[data-role="undo-message"]');
    const button = toast && toast.querySelector('[data-action="undo-delete"]');
    if (undoDeleteState.timer) clearTimeout(undoDeleteState.timer);
    // v84：撤销失效这条路径同样要摘掉交互监听，否则它会活到下一次撤销窗口，
    // 把新横幅在第一次滚动前就关掉（也是一处泄漏）。
    if (undoDeleteState.detach) undoDeleteState.detach();
    undoDeleteState = null;
    if (message) message.textContent = t('toast.undoCancelled');
    if (button) button.hidden = true;
    if (toast) {
      toast.hidden = false;
      undoConflictTimer = setTimeout(() => { toast.hidden = true; }, 3000);
    }
  }

  // SPEC-006 B：原生弹窗清零——非阻塞、自动消退、无动作按钮的通用提示，供导入
  // 完成摘要和区间确认签名过期复用。独立于 #undo-toast，避免抢占撤销窗口。
  let infoToastTimer = null;
  function showInfoToast(message, opts = {}) {
    const toast = document.getElementById('info-toast');
    if (!toast) return;
    const span = toast.querySelector('[data-role="info-message"]');
    if (span) span.textContent = message;
    toast.classList.toggle('is-milestone', Boolean(opts.milestone));
    toast.hidden = false;
    clearTimeout(infoToastTimer);
    infoToastTimer = setTimeout(() => { toast.hidden = true; }, 3000);
  }

  // v1.6.0（D32）：一次本机记录写入让「已记录 N 天」跨过里程碑节点时，轻提示一次。
  // 只由新建/补记/编辑/标记已发生这些记录写入路径在**写入成功之后**显式调用；导入、
  // 撤销删除、配额回滚、跨标签页同步都不调用——它们不是「今天又记了一天」。
  // 从 sheet 保存时与导入完成提示同一时序（SPEC-012）：等 sheet 滑出后再亮，免得被遮罩盖住。
  const SHEET_CLOSE_MS = 320;
  function celebrateMilestone(beforeCount, opts = {}) {
    const reached = milestoneCrossed(beforeCount, recordedDayCount(load().entries));
    if (!reached) return;
    const show = () => showInfoToast(t('toast.milestone', { n: reached }), { milestone: true });
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (opts.afterSheetClose && !reduced) setTimeout(show, SHEET_CLOSE_MS);
    else show();
  }

  function confirmDelete(id) {
    if (!pendingDelete || pendingDelete.id !== id) return;
    const snapshot = loadSnapshotChecked();
    if (!snapshot.ok) {
      deleteError(t('delete.notApplied', { reason: snapshot.message }));
      return;
    }
    const { data: d, raw } = snapshot;
    const entry = d.entries.find(item => item.id === id);
    const latest = planDeleteEntry(d.entries, id, { todayKey: todayStr(), nowTs: nowStr() });
    if (!entry || !latest.ok) {
      pendingDelete = null;
      const button = document.querySelector('#form-sheet [data-action="confirm-delete"]');
      button.disabled = true;
      document.querySelector('#form-sheet .sh-cancel').focus({ preventScroll: true });
      deleteError(t('delete.unavailable', { reason: latest.message || t('txn.missing') }));
      return;
    }
    // 删除结果会抹掉原文，不能只比结果签名；原记录变了就先展示最新版，再次确认。
    const sourceRevision = entriesRevision([entry]);
    if (sourceRevision !== pendingDelete.sourceRevision || latest.resultSignature !== pendingDelete.plan.resultSignature) {
      pendingDelete.plan = latest;
      pendingDelete.sourceRevision = sourceRevision;
      sheetController.openFormSheet({
        mode: 'delete-confirm',
        deletePlan: latest,
        deleteEntry: entry,
        deleteStale: true
      });
      return;
    }
    const beforeData = JSON.parse(JSON.stringify(d));
    d.entries = latest.resultEntries;
    const write = saveChecked(d, raw);
    if (!write.ok) {
      const reason = write.message || t('toast.concurrentWrite');
      deleteError(write.reason === 'quota' ? t('toast.deleteQuota') : t('delete.notApplied', { reason }));
      return;
    }
    pendingDelete = null;
    sheetController.closeFormSheet({ restoreFocus: false });
    render();
    showUndoToast(beforeData, entriesRevision(d.entries));
  }

  function undoDelete() {
    const pending = undoDeleteState;
    if (!pending) return;
    const snapshot = loadSnapshotChecked();
    if (!snapshot.ok) {
      showInfoToast(t('delete.undoFailed', { reason: snapshot.message }));
      return;
    }
    const { data: current, raw } = snapshot;
    if (entriesRevision(current.entries) !== pending.afterRevision) {
      cancelUndoForConflict();
      return;
    }
    const write = saveChecked(pending.beforeData, raw);
    if (!write.ok) {
      if (write.reason === 'concurrent') cancelUndoForConflict();
      else showInfoToast(t('delete.undoFailed', { reason: write.message || t('delete.undoQuota') }));
      // A storage failure is not a new revision. Keep the original undo window
      // available for recovery; never extend its eight-second lifetime.
      return;
    }
    hideUndoToast();
    render();
    showInfoToast(t('delete.restored'));
  }

  function confirmPlanned(id) {
    const snapshot = checkedActionSnapshot(loadSnapshotChecked);
    if (!snapshot) return;
    const { data: d, raw } = snapshot;
    const entry = d.entries.find(e => e.id === id);
    if (!entry || !entry.planned) return;
    const wanted = new Date(entry.ts) > new Date() ? nowStr() : entry.ts;
    // ⑥ Confirming to "now" can collide with an existing entry on that exact
    // minute. Every other write path guards same-ts; here there is no sheet to
    // host an inline prompt, so nudge to the next free minute instead of
    // silently creating a duplicate timestamp.
    // v88：躲让**限制在同一自然日内**。旧代码无条件 `+1min`，`nowStr()` 落在 23:59
    // 且那一分钟已被占用时会把这条记录静默挪进第二天——「标记已发生」不该改变它
    // 发生在哪一天。同一天排满时明说并放弃，不写。
    const settled = freeMinuteOnSameDay(d.entries, wanted, entry.id);
    if (!settled) {
      showInfoToast(t('toast.plannedNoFreeMinute'));
      return;
    }
    const beforeCount = recordedDayCount(d.entries);
    delete entry.planned;
    entry.ts = settled;
    normalizeEntries(d, { todayKey: todayStr(), createId: uid });
    const write = saveChecked(d, raw);
    if (!write.ok) {
      showInfoToast(write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('toast.writeQuota')));
      render();
      return;
    }
    render();
    celebrateMilestone(beforeCount);
  }

  // --- Data signature ---
  function dataSignature(entries = load().entries) {
    const { start, end } = periodRange();
    const now = new Date();
    const liveMinute = now >= start && now < end ? nowStr() : '';
    return JSON.stringify({ view: state.view, selectedDate: state.selectedDate, today: todayStr(), liveMinute, entries });
  }
  function openHelp(opts = {}) {
    if (opts.markSeen !== false) saveUiPreference(HELP_SEEN_KEY, '1');
    sheetController.openFormSheet({ mode: 'help' });
  }
  function openTagConfig() {
    sheetController.openFormSheet({ mode: 'config' });
  }

  // 用户取消 ≠ 写入成功收尾 ≠ 跳到某天：后两者不经过此入口。
  function cancelCurrentSheet() {
    if (sheetController.isDocked()) return false;
    const mode = sheetController.getSheetMode();
    if (!mode || document.getElementById('form-sheet').classList.contains('sheet-closing')) return false;
    if (mode === 'delete-confirm') cancelDelete();
    else if (mode === 'import-shift') ioActions.cancelImportShift();
    else if (mode === 'edit') sheetController.cancelEdit();
    else sheetController.closeForm();
    renderIfCrossTabPending();
    return true;
  }

  const sheetController = createSheetController({
    cancelCurrentSheet,
    scheduleDayDock,
    desktopWidth,
    state,
    load,
    loadSnapshotChecked,
    loadConfig,
    loadConfigSnapshotChecked,
    loadQuotesSnapshotChecked,
    showInfoToast,
    saveChecked,
    saveConfigChecked,
    saveRecordsAndConfigChecked,
    rememberCustomTagForBucket,
    saveQuotesChecked,
    uid,
    defaultFormTs,
    settlementEndFor,
    persistState,
    setSelectedDate,
    render,
    renderChrome,
    celebrateMilestone,
    isLegacyOrigin,
    // v82：删掉一个零记录标签后，还挂着的「撤销删除」会把引用它的记录放回来，
    // 那条记录就成了孤儿标签。与跨标签页修改同一处理：让撤销失效并明说。
    cancelPendingUndo: cancelUndoForConflict,
    getSheetEditId: () => sheetEditId,
    setSheetEditId: value => { sheetEditId = value; }
  });

  const ioActions = createIoActions({
    state,
    load,
    loadSnapshotChecked,
    loadBackupChecked,
    loadConfigSnapshotChecked,
    saveRecordsAndConfigChecked,
    validateImportData,
    mergeImportedEntries,
    mergeImportedConfig,
    readBootDiag,
    // 诊断值随备份延续：只并入 localStorage，不再有 header 状态要刷新。
    adoptImportedFirstUsedDate: value => {
      mergeImportedFirstUsedDate(value, todayStr());
    },
    adoptImportedQuotes,
    periodRange,
    periodFullLabel,
    computeDay,
    summaryRows,
    summarizeRange,
    openFormSheet: opts => sheetController.openFormSheet(opts),
    closeForm: () => sheetController.closeForm(),
    showInfoToast,
    render
  });

  // --- App update prompt ---
  // C1（v64）：iOS 可能漏发 controllerchange / statechange。只在用户操作后
  // 有界等待目标 worker 的实际状态，避免旧请求迟到时替下一次操作触发重载。
  const UPDATE_APPLY_TIMEOUT_MS = 8000;
  let observedRegistration = null;
  let pendingUpdate = null;
  let applyingUpdate = false;
  function setUpdateBannerStuck(stuck) {
    const banner = document.getElementById('update-banner');
    if (!banner) return;
    const prompt = banner.querySelector('[data-role="update-prompt"]');
    const applyBtn = banner.querySelector('[data-action="update-app"]');
    const stuckMsg = banner.querySelector('[data-role="update-stuck"]');
    const dismissBtn = banner.querySelector('[data-action="dismiss-update-banner"]');
    if (prompt) prompt.hidden = stuck;
    if (applyBtn) applyBtn.hidden = stuck;
    if (stuckMsg) stuckMsg.hidden = !stuck;
    if (dismissBtn) dismissBtn.hidden = !stuck;
  }
  function showUpdatePrompt(reg, worker, repairVersion = null) {
    pendingUpdate = { reg, worker, repairVersion };
    setUpdateBannerStuck(false);
    document.getElementById('update-banner').hidden = false;
  }
  function clearUpdatePrompt() {
    pendingUpdate = null;
    document.getElementById('update-banner').hidden = true;
  }
  async function considerUpdate() {
    const reg = observedRegistration;
    const controller = navigator.serviceWorker?.controller;
    if (!reg || !controller || applyingUpdate || repairInProgress) return;
    const worker = reg.waiting;
    if (pendingUpdate?.reg === reg && (pendingUpdate.worker === reg.active
      || (pendingUpdate.worker !== worker && pendingUpdate.worker !== reg.active))) clearUpdatePrompt();
    if (!worker || worker === pendingUpdate?.worker) return;
    // 另一个标签页原地修复时，脚本地址变了，同版也会短暂进入 waiting。
    if (worker.scriptURL && worker.scriptURL !== controller.scriptURL) {
      const version = await workerCacheVersion(worker).catch(() => null);
      if (!version || version === `timelog-v${APP_VERSION}` || reg.waiting !== worker) return;
      if (applyingUpdate || repairInProgress || pendingUpdate?.worker === worker) return;
    }
    showUpdatePrompt(reg, worker);
  }
  async function applyUpdate(btn) {
    if (applyingUpdate || repairInProgress || !pendingUpdate) return;
    const { reg, worker, repairVersion } = pendingUpdate;
    // 不把旧横幅上的确认转交给另一个候选；其他标签页已经激活了目标时可手动重载。
    if (worker !== reg.waiting && worker !== reg.active) {
      clearUpdatePrompt();
      considerUpdate();
      return;
    }
    applyingUpdate = true;
    btn.disabled = true;
    try {
      if (reg.waiting === worker) worker.postMessage({ type: 'SKIP_WAITING' });
      await waitForWorker(worker, () => worker.state === 'activated' && reg.active === worker, UPDATE_APPLY_TIMEOUT_MS);
      await reloadForUpdate(repairVersion);
    } catch {
      setUpdateBannerStuck(true);
    } finally {
      btn.disabled = false;
      applyingUpdate = false;
      considerUpdate();
    }
  }

  // SPEC-009-lite（D15 额度裁剪：只做「更多」里的常驻手动出口，不做检测/计数器/
  // 横幅第三态——那部分登记为「出现外部用户后重启」，见 SPEC-009 文末）。
  // 同一按钮 4 秒内二次确认。修复不注销、不导航：旧版在 iPhone 上可能停在
  // reload() 前后的旧画面，连等待 pagehide 的超时回调也未必能执行。
  const REPAIR_TIMEOUT_MS = 10000;
  let repairInProgress = false;
  let repairUpdateArmedBtn = null;
  let repairUpdateArmTimer = null;
  let repairUpdateRestAria = '';
  function repairUpdateResetLabel(btn) {
    const label = btn && btn.querySelector('[data-role="cell-label"]');
    if (label) label.textContent = t('repair.label');
    // 验收补正：aria-label 会覆盖按钮内容，只改可见文字会把读屏用户留在旧的
    // 可访问名上（可见标签与可访问名不一致）。两个状态都同步改。
    if (btn && repairUpdateRestAria) btn.setAttribute('aria-label', repairUpdateRestAria);
  }
  async function repairUpdateChannel(btn) {
    if (!btn) return;
    if (repairInProgress || applyingUpdate) {
      showInfoToast(t('repair.busy'));
      return;
    }
    if (repairUpdateArmedBtn !== btn) {
      // 从后台恢复后联网标志可能滞后。首次仍只提醒，不发请求；允许用户
      // 在同一面板主动重试，仍须二次确认且通过真实网络检查。
      if (navigator.onLine === false && !btn.dataset.offlineWarned) {
        btn.dataset.offlineWarned = '1';
        showInfoToast(t('repair.needOnline'));
        return;
      }
      repairUpdateArmedBtn = btn;
      repairUpdateRestAria = btn.getAttribute('aria-label') || repairUpdateRestAria;
      const label = btn.querySelector('[data-role="cell-label"]');
      if (label) label.textContent = t('repair.armed');
      btn.setAttribute('aria-label', t('repair.armedAria'));
      clearTimeout(repairUpdateArmTimer);
      repairUpdateArmTimer = setTimeout(() => {
        repairUpdateArmedBtn = null;
        repairUpdateResetLabel(btn);
      }, 4000);
      return;
    }
    clearTimeout(repairUpdateArmTimer);
    repairUpdateArmedBtn = null;
    const label = btn.querySelector('[data-role="cell-label"]');
    const progress = message => {
      if (label) label.textContent = message;
      btn.setAttribute('aria-label', message);
    };
    repairInProgress = true;
    progress(t('repair.checking'));
    btn.setAttribute('aria-disabled', 'true');
    const stillOpen = () => btn.isConnected && sheetController.getSheetMode() === 'advanced';
    try {
      const failure = await checkUpdateSite();
      if (!stillOpen()) return;
      if (failure) {
        showInfoToast(failure);
        return;
      }
      progress(t('repair.resetting'));
      const sw = navigator.serviceWorker;
      const registration = await repairStep(sw.getRegistration());
      if (!stillOpen()) return;
      const current = registration?.scope && registration.scope !== new URL('./', location.href).href ? null : registration;
      // 同 scope 更换脚本 URL 强制重新安装，旧服务一直保留到新服务可用。
      // 两个固定地址交替，不用时间戳；正常启动沿用已有注册，不切回旧地址。
      const previous = current?.active;
      const alternate = new URL('sw.js?repair=1', location.href).href;
      const script = previous?.scriptURL === alternate ? new URL('sw.js', location.href).href : alternate;
      // 已有安装中或等待中的更新时先核实它，避免另一次注册挤掉已下载的新版。
      const reg = current?.installing || current?.waiting ? current
        : await repairStep(sw.register(script, { updateViaCache: 'none' }));
      const worker = reg.installing || reg.waiting || reg.active;
      if (!worker || worker === previous) throw new Error('no replacement');
      await waitForWorker(worker, () => reg.waiting === worker || reg.active === worker);
      const version = await workerCacheVersion(worker);
      if (reg.waiting !== worker && reg.active !== worker) throw new Error('superseded');
      if (version !== `timelog-v${APP_VERSION}`) {
        // 用户只确认了修复。不同版本须另点「更新应用」，不能替用户刷新。
        showUpdatePrompt(reg, worker, version);
        if (stillOpen()) sheetController.closeAllForms();
        return;
      }
      // 一旦开始安装，同版可在后台完成接管。关闭面板不触发导航，也不重绘当前表单。
      if (reg.waiting === worker) worker.postMessage({ type: 'SKIP_WAITING' });
      await waitForWorker(worker, () => reg.active === worker && worker.state === 'activated' && sw.controller === worker);
      if (pendingUpdate?.reg === reg && pendingUpdate.worker !== reg.waiting) clearUpdatePrompt();
      if (stillOpen()) showInfoToast(t('repair.restored', { version: APP_VERSION }));
    } catch {
      if (stillOpen()) showInfoToast(t('repair.failed'));
    } finally {
      repairInProgress = false;
      btn.removeAttribute('aria-disabled');
      repairUpdateResetLabel(btn);
      considerUpdate(); // 探测期间普通更新可能已经进入 waiting，失败或退出也不能漏报。
    }
  }

  // SW 接口没有 AbortSignal。超时后不再推进本次操作。
  async function repairStep(operation) {
    let timer;
    try {
      return await Promise.race([operation, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('repair timeout')), REPAIR_TIMEOUT_MS);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function waitForWorker(worker, ready, timeout = REPAIR_TIMEOUT_MS) {
    // 只读本地状态，不重复发网络请求。后台恢复时先检查时限再考虑下一步。
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline && worker.state !== 'redundant') {
      if (ready()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('worker not ready');
  }

  async function workerCacheVersion(worker) {
    const { port1, port2 } = new MessageChannel();
    try {
      const reply = new Promise(resolve => { port1.onmessage = event => resolve(event.data); });
      worker.postMessage({ type: 'GET_CACHE_VERSION' }, [port2]);
      const version = await repairStep(reply);
      if (typeof version !== 'string' || !/^timelog-v\d+\.\d+\.\d+$/.test(version)) throw new Error('missing version');
      return version;
    } finally {
      port1.close();
      port2.close();
    }
  }

  function clearRepairMarker() {
    try {
      const { timelogRepairAt, timelogRepairVersion, ...rest } = history.state || {};
      if (timelogRepairAt !== undefined || timelogRepairVersion !== undefined) history.replaceState(Object.keys(rest).length ? rest : null, '');
    } catch {}
  }

  async function reloadForUpdate(repairVersion) {
    // 仅修复后另点「更新应用」才带一次目标版本和时间。不改 URL，不碰用户记录。
    if (repairVersion) {
      try { history.replaceState({ ...history.state, timelogRepairAt: Date.now(), timelogRepairVersion: repairVersion }, ''); } catch {}
    }
    let leaving;
    try {
      const navigation = new Promise(resolve => { leaving = resolve; });
      window.addEventListener('pagehide', leaving, { once: true });
      window.location.reload();
      await repairStep(navigation);
    } catch {
      // 导航连新文档都没拿到，停止挂起的请求，避免稍后打断已经恢复的录入。
      window.stop();
      clearRepairMarker();
      showInfoToast(t('repair.reloadFailed'));
    } finally {
      window.removeEventListener('pagehide', leaving);
    }
  }

  async function finishRepairBoot() {
    const target = history.state?.timelogRepairVersion;
    clearRepairMarker(); // 启动成功也清掉过期标记；普通启动不写历史。
    const banner = document.getElementById('repair-boot');
    if (!banner || banner.hidden) return;
    banner.hidden = true;
    // 同时核对页面、已接管的服务和本次确认的目标；兼容旧版只有时间戳的标记。
    const sw = navigator.serviceWorker;
    showInfoToast(t('repair.verifying'));
    try {
      const version = `timelog-v${APP_VERSION}`;
      if (target && target !== version) throw new Error('stale page');
      const reg = await repairStep(sw.ready);
      const worker = reg.active;
      await waitForWorker(worker, () => worker.state === 'activated' && sw.controller === worker);
      if (await workerCacheVersion(worker) !== version || reg.active !== worker || sw.controller !== worker) throw new Error('version mismatch');
      showInfoToast(t('repair.restored', { version: APP_VERSION }));
    } catch {
      showInfoToast(t('repair.unconfirmed'));
    }
  }

  async function checkUpdateSite() {
    // v88 的查询串能避开 CacheStorage 命中，但 GET 仍依赖待修的 SW 执行
    // caches.match → fetch。本站新旧 SW 都不接管 HEAD，直接由浏览器访问站点。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REPAIR_TIMEOUT_MS);
    try {
      const res = await fetch(`sw.js?probe=${Date.now()}`, {
        method: 'HEAD', cache: 'no-store', redirect: 'error', signal: controller.signal
      });
      // 公共 Wi-Fi 登录页也可能返回 200；不能据此放弃原有离线能力。
      const type = res.headers.get('content-type') || '';
      if (res.status !== 200 || !/^(application|text)\/javascript(?:\s*;|$)/i.test(type)) {
        return t('repair.invalidResponse');
      }
      return '';
    } catch {
      return t('repair.offline');
    } finally {
      clearTimeout(timer);
    }
  }

  // --- Actions ---
  function registerActions() {
    // 新发现：header「···」更多按钮此前是裸文本字形，换成 iconSvg 体系图标（一次性
    // 注入，因为它是 index.html 静态壳里的按钮，不像其它图标按钮那样走 JS 模板渲染）。
    const moreBtn = document.querySelector('[data-action="open-more"]');
    if (moreBtn) moreBtn.innerHTML = iconSvg('more');
    // v1.15.0 tooltip 不出界（ui.js placeTooltip）：指针移入或获得焦点时、在悬停/聚焦样式
    // 生效的同一帧之前按当前布局定位气泡。
    const placeTipFrom = e => {
      const btn = e.target instanceof Element ? e.target.closest('button[data-tip]') : null;
      if (btn) placeTooltip(btn);
    };
    document.addEventListener('pointerover', placeTipFrom, { passive: true });
    document.addEventListener('focusin', placeTipFrom);
    // v1.14.0 连点防穿透（判据在 sheetController）：捕获阶段、先于一切委托处理。
    window.addEventListener('pointerdown', e => sheetController.notePointerDown(e), { capture: true, passive: true });
    window.addEventListener('click', e => {
      if (!sheetController.isGhostClick(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    document.addEventListener('click', e => {
      const el = e.target.closest('[data-action]');
      if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
      const action = el.dataset.action;
      if (action === 'theme') setThemePref(el.dataset.theme);
      if (action === 'surface') setSurfacePref(el.dataset.surface);
      if (action === 'desktop') {
        saveUiPreference(DESKTOP_GLASS_KEY, el.dataset.layout === 'glass' ? '1' : '0');
        applyDesktop();
      }
      if (action === 'expand-record') sheetController.expandRecord();
      if (action === 'set-density') setTimelineDensity(el.dataset.density);
      if (action === 'toggle-hero-visual') toggleHeroVisual();
      if (action === 'toggle-day-dial') {
        saveUiPreference(DAY_DIAL_KEY, el.dataset.dial === '1' ? '1' : null);
        render();
      }
      if (action === 'locate-dial-entry') locateDialEntry(el);
      if (action === 'set-locale') setLocalePref(el.dataset.locale || '');
      if (action === 'view') setView(el.dataset.view);
      if (action === 'shift-period') shiftPeriod(Number(el.dataset.delta || 0));
      if (action === 'today') goToday();
      if (action === 'open-form') sheetController.openForm();
      if (action === 'backfill-seg') sheetController.openFormSheet({
        mode: 'new',
        ts: el.dataset.ts,
        endTs: el.dataset.end,
        backfill: true,
        backfillKind: el.dataset.kind,
        sourceId: el.dataset.sourceId || ''
      });
      if (action === 'open-help') openHelp();
      if (action === 'open-more') sheetController.openMoreSheet();
      if (action === 'open-tag-config') openTagConfig();
      if (action === 'open-motto') sheetController.openFormSheet({ mode: 'motto' });
      if (action === 'save-motto') sheetController.saveMotto();
      if (action === 'reset-motto-input') sheetController.resetMottoInput();
      if (action === 'pick-motto-mode') sheetController.pickMottoMode(el);
      if (action === 'pick-quotes-file') sheetController.pickQuotesFile(el);
      if (action === 'add-quote-pack') sheetController.addQuotePack(el);
      if (action === 'toggle-start-time') sheetController.toggleStartTime(el);
      if (action === 'toggle-edit-start-time') sheetController.toggleEditStartTime(el);
      if (action === 'pick-edit-end-mode') sheetController.pickEditEndMode(el);
      if (action === 'pick-form-tag') sheetController.pickTag(el);
      if (action === 'pick-what-suggestion') sheetController.pickWhatSuggestion(el);
      if (action === 'clear-auto-tag') sheetController.clearAutoTag(el);
      if (action === 'discard-draft') sheetController.discardDraft(el);
      if (action === 'pick-form-bucket') sheetController.pickBucket(el);
      if (action === 'adopt-tag-bucket') sheetController.adoptTagBucket(el);
      if (action === 'pick-record-mode') sheetController.pickRecordMode(el);
      if (action === 'pick-overnight-end-mode') sheetController.pickOvernightEndMode(el);
      if (action === 'save-entry') sheetController.saveEntry();
      if (['close-form', 'cancel-edit', 'cancel-delete', 'cancel-import-shift'].includes(action)) cancelCurrentSheet();
      if (action === 'use-conflict-plus-new' || action === 'use-conflict-plus-edit') sheetController.useConflictPlusMinute(el);
      if (action === 'edit-conflict-entry') sheetController.editConflictEntry(el.dataset.id);
      if (action === 'start-edit') sheetController.startEdit(el.dataset.id);
      if (action === 'pick-edit-tag') sheetController.pickEditTag(el);
      if (action === 'pick-edit-bucket') sheetController.pickBucket(el);
      if (action === 'commit-edit') sheetController.commitEdit(el.dataset.id || sheetEditId);
      if (action === 'open-backup') sheetController.openBackupSheet();
      if (action === 'open-advanced') sheetController.openAdvancedSheet();
      if (action === 'open-analytics') sheetController.openAnalyticsSheet();
      if (action === 'analytics-period') sheetController.analyticsSetPeriod(el.dataset.period);
      if (action === 'analytics-pick') sheetController.analyticsPickKey(el.dataset.key);
      if (action === 'analytics-page') sheetController.analyticsGoPage(el.dataset.page);
      if (action === 'analytics-summary') sheetController.copyAnalyticsSummary();
      if (action === 'analytics-items-toggle') sheetController.analyticsToggleItems();
      if (action === 'analytics-item') sheetController.analyticsToggleItem(el.dataset.index);
      if (action === 'toggle-long-review') sheetController.toggleLongReview();
      if (action === 'save-tag-config') sheetController.saveTagConfig();
      if (action === 'confirm-tag-merge') sheetController.saveTagConfig({ confirmMerge: el });
      if (action === 'dismiss-tag-merge') sheetController.dismissTagMerge();
      if (action === 'set-current-mainline') sheetController.setCurrentMainline(el.dataset.name || '');
      if (action === 'cfg-pick-bucket') sheetController.pickConfigBucket(el);
      if (action === 'cfg-toggle-delete') sheetController.toggleConfigRowDelete(el);
      if (action === 'cfg-toggle-row') sheetController.toggleConfigRow(el);
      if (action === 'cfg-toggle-history') sheetController.toggleConfigHistory(el);
      if (action === 'cfg-add-row') sheetController.addConfigRow(el);
      if (action === 'cfg-remove-draft') sheetController.removeConfigDraftRow(el);
      if (action === 'preview-locale-defaults') sheetController.previewLocaleDefaults();
      if (action === 'apply-locale-defaults') sheetController.applyLocaleDefaults();
      if (action === 'cancel-locale-defaults') sheetController.cancelLocaleDefaults();
      if (action === 'confirm-planned') confirmPlanned(el.dataset.id);
      if (action === 'confirm-segment') confirmSegment(el.dataset.id, el.dataset.end);
      if (action === 'request-delete') requestDelete(el.dataset.id);
      if (action === 'confirm-delete') confirmDelete(el.dataset.id);
      if (action === 'undo-delete') undoDelete();
      if (action === 'drill') drill(el);
      if (action === 'copy-summary') ioActions.copyCurrentViewSummary();
      if (action === 'copy-json') ioActions.copyJSON();
      if (action === 'download-json') ioActions.downloadJSON();
      if (action === 'import-json') ioActions.importJSON();
      if (action === 'confirm-import-shift') ioActions.confirmImportShift();
      if (action === 'retry-import-preview') ioActions.retryImportPreview();
      if (action === 'resolve-import-conflict') ioActions.resolveImportConflict(el.dataset.key, el.dataset.resolution);
      if (action === 'send-backup') ioActions.shareJSON();
      if (action === 'toggle-boot-diag') toggleBootDiag();
      if (action === 'copy-boot-diag') ioActions.copyBootDiagnostics();
      if (action === 'repair-update-channel') repairUpdateChannel(el);
      if (action === 'update-app') applyUpdate(el);
      if (action === 'dismiss-update-banner') {
        const banner = document.getElementById('update-banner');
        if (banner) banner.hidden = true;
      }
      if (action === 'dismiss-cross-tab-banner') {
        showCrossTabBanner(false);
        cancelUndoForConflict();
        render();
      }
    });
    document.getElementById('import-file').addEventListener('change', ioActions.handleImport);
    document.addEventListener('change', e => {
      if (e.target instanceof HTMLInputElement && e.target.matches('[data-role="quotes-file"]')) sheetController.loadQuotesFile(e.target);
    });
    document.addEventListener('input', e => {
      if (e.target instanceof HTMLTextAreaElement && e.target.classList.contains('ta')) {
        sheetController.autosizeTextareas(e.target.parentElement || document);
      }
      if (e.target instanceof HTMLInputElement && (e.target.id === 'form-ctag' || e.target.matches('[data-role="edit-custom-tag"]'))) {
        sheetController.updateMainlineHint(e.target);
        sheetController.syncCustomDraft(e.target);
      }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        if (e.target.id === 'import-shift-hours') ioActions.previewImportShift(e.target.value);
        sheetController.handleFormInput(e.target);
      }
    });

    document.addEventListener('keydown', e => {
      // 输入法选词、取消候选期间，按键只交给输入法。
      if (e.isComposing) return;
      if (e.key === 'Escape' && !e.defaultPrevented && cancelCurrentSheet()) e.preventDefault();
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        if (sheetEditId) { sheetController.commitEdit(sheetEditId); return; }
        if (sheetController.isDocked()) {
          if (!document.getElementById('form-sheet').contains(e.target)) return;
          e.preventDefault();
        }
        if (sheetController.isFormOpen()) sheetController.saveEntry();
      }
    });
    const onResponsiveResize = () => {
      // 通知随宽度/语言换行，不用固定像素猜高度；只借用既有 resize 事件。
      syncCrossTabSpace();
      sheetController.handleResponsiveResize();
      refreshTooltipPlacement();
    };
    window.addEventListener('resize', onResponsiveResize, { passive: true });
    window.addEventListener('orientationchange', onResponsiveResize, { passive: true });
    window.addEventListener('storage', e => {
      // 配置改桶、句库改句和 clear() 也会使派生界面过期；有表单时仍只提示、不重绘。
      if (e.storageArea !== localStorage || !['timelog.v1', 'timelog.config', 'timelog.quotes', null].includes(e.key)) return;
      if (e.key !== 'timelog.quotes') cancelUndoForConflict();
      if (sheetController.isDocked() && !sheetController.dockInUse()) {
        sheetController.closeFormSheet({ restoreFocus: false });
      }
      if (sheetEditId || sheetController.isFormOpen() || sheetController.getSheetMode()) {
        showCrossTabBanner(true);
      } else {
        render();
      }
    });
  }

  function renderIfCrossTabPending() {
    const b = document.getElementById('cross-tab-banner');
    if (b && !b.hidden) render();
  }

  // 触摸/触控笔左滑揭示 2x72px 编辑/删除轨道。一次只开一张；纵向滚动、点空白、
  // 打开另一张都会关闭。桌面鼠标不启用，键盘仍走点卡片编辑与编辑页删除。
  function registerCardSwipe() {
    const timeline = document.getElementById('timeline');
    if (!timeline) return;
    const TRACK = 144;
    const SNAP = 72;
    let active = null;
    let openRow = null;
    let suppressClickUntil = 0;

    function setActionsEnabled(row, enabled) {
      const actions = row && row.querySelector('.swipe-actions');
      if (!actions) return;
      actions.setAttribute('aria-hidden', String(!enabled));
      actions.querySelectorAll('button').forEach(button => { button.tabIndex = enabled ? 0 : -1; });
    }

    function setOffset(row, offset, animate = false) {
      const card = row && row.querySelector('.entry');
      if (!card) return;
      card.style.transition = animate ? 'transform 180ms cubic-bezier(.2,.8,.2,1)' : 'none';
      card.style.transform = offset ? `translateX(${offset}px)` : '';
      row.dataset.swipeOffset = String(offset);
      row.classList.toggle('swipe-open', offset === -TRACK);
      if (offset < 0) row.classList.add('swipe-revealing');
      else if (!animate) row.classList.remove('swipe-revealing');
      setActionsEnabled(row, offset === -TRACK);
      if (animate) setTimeout(() => {
        if (document.contains(card)) {
          card.style.transition = '';
          if (!offset) row.classList.remove('swipe-revealing');
        }
      }, 200);
    }

    function closeOpen(animate = true) {
      if (openRow && document.contains(openRow)) setOffset(openRow, 0, animate);
      openRow = null;
    }

    function finishGesture(cancelled = false) {
      if (!active) return;
      const { row, offset, axis, velocity } = active;
      const shouldOpen = !cancelled && axis === 'x' && (offset <= -SNAP || velocity < -0.45);
      if (shouldOpen) {
        if (openRow && openRow !== row) setOffset(openRow, 0, true);
        setOffset(row, -TRACK, true);
        openRow = row;
      } else {
        setOffset(row, 0, true);
        if (openRow === row) openRow = null;
      }
      if (axis === 'x') suppressClickUntil = performance.now() + 350;
      active = null;
    }

    function begin(row, x, y, source, pointerId = null) {
      if (!row || !row.querySelector('.entry[data-action="start-edit"]')) return;
      if (openRow && openRow !== row) closeOpen(true);
      active = {
        row,
        source,
        pointerId,
        startX: x,
        startY: y,
        base: Number(row.dataset.swipeOffset || 0),
        offset: Number(row.dataset.swipeOffset || 0),
        axis: '',
        lastX: x,
        lastAt: performance.now(),
        velocity: 0
      };
    }

    function move(x, y, event) {
      if (!active) return;
      const dx = x - active.startX;
      const dy = y - active.startY;
      if (!active.axis) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        active.axis = Math.abs(dx) > Math.abs(dy) + 4 ? 'x' : 'y';
        if (active.axis === 'y') {
          closeOpen(true);
          active = null;
          return;
        }
      }
      if (active.axis !== 'x') return;
      const now = performance.now();
      const elapsed = Math.max(1, now - active.lastAt);
      active.velocity = (x - active.lastX) / elapsed;
      active.lastX = x;
      active.lastAt = now;
      active.offset = Math.max(-TRACK, Math.min(0, active.base + dx));
      setOffset(active.row, active.offset, false);
      if (event && event.cancelable) event.preventDefault();
    }

    timeline.addEventListener('pointerdown', e => {
      if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
      if (e.target.closest('.mini-btn, .swipe-action')) return;
      const row = e.target.closest('.swipe-row');
      begin(row, e.clientX, e.clientY, 'pointer', e.pointerId);
      if (active && row.setPointerCapture) row.setPointerCapture(e.pointerId);
    });
    timeline.addEventListener('pointermove', e => {
      if (!active || active.source !== 'pointer' || active.pointerId !== e.pointerId) return;
      move(e.clientX, e.clientY, e);
    });
    timeline.addEventListener('pointerup', e => {
      if (active && active.source === 'pointer' && active.pointerId === e.pointerId) finishGesture(false);
    });
    timeline.addEventListener('pointercancel', e => {
      if (active && active.source === 'pointer' && active.pointerId === e.pointerId) finishGesture(true);
    });

    // Synthetic TouchEvent coverage and older WebKit fallback.
    timeline.addEventListener('touchstart', e => {
      if (active || e.touches.length !== 1 || e.target.closest('.mini-btn, .swipe-action')) return;
      const touch = e.touches[0];
      begin(e.target.closest('.swipe-row'), touch.clientX, touch.clientY, 'touch');
    }, { passive: true });
    timeline.addEventListener('touchmove', e => {
      if (!active || active.source !== 'touch' || e.touches.length !== 1) return;
      move(e.touches[0].clientX, e.touches[0].clientY, e);
    }, { passive: false });
    timeline.addEventListener('touchend', () => {
      if (active && active.source === 'touch') finishGesture(false);
    }, { passive: true });
    timeline.addEventListener('touchcancel', () => {
      if (active && active.source === 'touch') finishGesture(true);
    }, { passive: true });

    timeline.addEventListener('click', e => {
      const row = e.target.closest('.swipe-row');
      if (e.target.closest('.swipe-action')) {
        if (row === openRow) closeOpen(false);
        return;
      }
      if (performance.now() < suppressClickUntil || (row && row === openRow)) {
        e.preventDefault();
        e.stopPropagation();
        if (row === openRow) closeOpen(true);
      }
    });
    document.addEventListener('pointerdown', e => {
      if (openRow && !e.target.closest('.swipe-row')) closeOpen(true);
    }, { passive: true });
    window.addEventListener('scroll', () => closeOpen(true), { passive: true });

    // R6：卡片是 role=button 的 div，键盘 Enter/Space 激活（等价点击）——保 a11y 不回退。
    timeline.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      const cardEl = e.target.closest('.entry[data-action]');
      if (!cardEl || cardEl !== e.target) return;
      e.preventDefault();
      cardEl.click();
    });
  }

  // --- Register SW ---
  async function registerServiceWorker() {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    // 与 head 共享首次注册，避免第二次注册挤掉修复脚本或已下载的更新。
    const reg = await window.__timelogSWRegistration;
    if (!reg) return;
    observedRegistration = reg;
    const watchInstall = () => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed') considerUpdate();
      });
    };
    reg.addEventListener('updatefound', watchInstall);
    sw.addEventListener('controllerchange', considerUpdate);
    watchInstall(); // updatefound 可能早于 app.js 的加载。
    considerUpdate();
    // 冷启动和回前台主动复查。离线时跳过，避免 iOS 弹出飞行模式系统提示。
    const checkForUpdate = () => {
      if (navigator.onLine === false) return;
      reg.update().then(considerUpdate, considerUpdate);
    };
    checkForUpdate();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    });
  }

  // --- Init ---
  let tickTimer = null;
  let lastRenderedMinute = '';

  // v86：真机上出现过「应用一直在前台，时间却停在一两分钟前」（S23 截图：系统
  // 21:22 / 界面 21:20）。对齐分钟的定时器本身没问题，问题是**进程被系统冻住**时
  // 它既不会触发、也不会有 visibilitychange/focus 事件把我们叫醒（Samsung 的省电
  // 策略尤其激进）。用户一旦碰这个页面，界面就该是当前时间：先做一次「分钟变了吗」
  // 的字符串比较（廉价），变了才走 refreshLiveClock（那里才 load() + 算签名）。
  // **必须挂在 click 的冒泡阶段、不能挂 pointerdown**：pointerdown 时重渲染会把
  // 正在被点的那个元素换掉，随后的 click 落在已脱离文档的节点上、永远到不了
  // 事件委托——一次点击被自己吞掉。第一版就是 pointerdown，`plan defaults…` 用例
  // 当场变红（点 FAB 没反应），比线上被吞掉的那一下便宜得多。冒泡阶段则保证动作
  // 已经跑完；若动作打开了 sheet，refreshLiveClock 自己会早退。
  function refreshLiveClockOnTouch() {
    if (!lastRenderedMinute || nowStr() === lastRenderedMinute) return;
    refreshLiveClock();
  }

  function refreshLiveClock() {
    if (document.hidden) return;
    if (!sheetController.isDocked() && (sheetEditId || sheetController.isFormOpen() || sheetController.getSheetMode())) return;
    if (sheetController.isDocked() && !document.getElementById('cross-tab-banner').hidden) return;
    const signature = dataSignature();
    if (signature === lastIntervalSignature) return;
    // P35：WebKit 无 scroll anchoring，#timeline 整块替换的瞬间文档变矮，窗口滚动
    // 被钳回 0——回看今天早些的记录时每分钟被拽回顶部。这里是唯一的被动重渲染
    // 路径（用户没有操作、不该动视口），渲染后同帧还原滚动位置。
    const scrollY = window.scrollY;
    render();
    if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);
  }

  function startTickTimer() {
    if (tickTimer !== null) return;
    const delay = 60000 - (Date.now() % 60000);
    tickTimer = setTimeout(() => {
      tickTimer = null;
      refreshLiveClock();
      startTickTimer();
    }, delay);
  }

  function stopTickTimer() {
    if (tickTimer === null) return;
    clearTimeout(tickTimer);
    tickTimer = null;
  }

  function resumeLiveClock() {
    // iOS standalone may suspend/discard a timer without clearing its JS id.
    // Always replace it, and reconcile immediately instead of waiting up to a minute.
    stopTickTimer();
    refreshLiveClock();
    startTickTimer();
  }

  // P33 缓解押注：申请常驻存储，降低系统在长间隔后回收 Cache Storage/SW 的概率。
  // 这只是申请、不保证生效；真实效果由启动诊断样本里的 persisted 布尔佐证。
  function requestPersistentStorage() {
    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } catch {}
  }

  // 启动诊断（v62；v68 诊断 v2 增补 SW 注册态与首绘）：开关关闭时这里一次早退，
  // 不留任何监听器/timer/持久化痕迹。样本只含计时、布尔、缓存命中数与固定枚举的
  // SW 注册态——用来区分「缓存被回收」「SW 没接管」「waiting 交接卡死」「纯网络慢」
  // 「模块执行慢」等根因，绝不记录条目内容、标签或备份数据。
  async function recordBootDiagnostics(readyMs) {
    if (!readBootDiag().enabled) return;
    const sample = {
      at: Date.now(),
      ver: APP_VERSION,
      nav: '',
      htmlMs: 0,
      moduleMs: bootDiagModuleAt,
      readyMs,
      fcpMs: -1,
      controlled: bootDiagControlled,
      sw: bootDiagSwStates,
      snapshot: bootDiagSnapshotAdopted,
      standalone: Boolean((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true),
      persisted: null,
      cache: '',
      cacheFiles: -1,
      cacheCount: 0
    };
    try {
      const nav = performance.getEntriesByType('navigation')[0];
      if (nav) {
        sample.nav = nav.type || '';
        sample.htmlMs = Math.round(nav.responseEnd || 0);
      }
    } catch {}
    try {
      const paint = performance.getEntriesByType('paint').find(entry => entry.name === 'first-contentful-paint');
      if (paint) sample.fcpMs = Math.round(paint.startTime);
    } catch {}
    try {
      // 早读 promise 极少数情况在 app-ready 前未回来；兜底晚读仍是同一固定枚举，
      // 只是可能混入本次 reg.update() 的过渡态。
      if (!sample.sw && navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
        sample.sw = bootDiagFormatSwStates(await navigator.serviceWorker.getRegistration());
      }
    } catch {}
    try {
      if (navigator.storage && navigator.storage.persisted) sample.persisted = await navigator.storage.persisted();
    } catch {}
    try {
      if (window.caches) {
        // 缓存名自 v1.0.0 起是三段式（timelog-v1.0.0），旧单整数名（timelog-v93）
        // 在前缀清理跑完前可能短暂并存——两种形态都要计入。单整数正则在迁移后
        // 让 cacheCount 恒 0、cache 恒空，是 digit-only 判据第八处漏网（发布闸
        // 全量双引擎 2 failed 逮到，sw_cache_scope.spec.js 锁回归）。
        const names = (await caches.keys()).filter(name => /^timelog-v\d+(\.\d+)*$/.test(name));
        sample.cacheCount = names.length;
        const verOf = name => name.slice(9).split('.').map(Number);
        names.sort((a, b) => {
          // 三段式必然新于任何单整数（格式切换就发生在 1.0.0）；同格式内按
          // semver 元组比大小。
          const d = (b.slice(9).includes('.') ? 1 : 0) - (a.slice(9).includes('.') ? 1 : 0);
          if (d) return d;
          const A = verOf(a), B = verOf(b);
          for (let i = 0; i < Math.max(A.length, B.length); i++) {
            const step = (A[i] || 0) - (B[i] || 0);
            if (step) return step;
          }
          return 0;
        });
        const newest = names[names.length - 1] || '';
        sample.cache = newest;
        if (newest) sample.cacheFiles = (await (await caches.open(newest)).keys()).length;
      }
    } catch {}
    appendBootDiagSample(sample);
  }

  // 开关翻转后原地重渲染所在的「高级」页（同一层重渲染，返回栈不动）。
  function toggleBootDiag() {
    setBootDiagEnabled(!readBootDiag().enabled);
    // v84：这个开关现在住在「高级」二级页里——原地重渲染当前那一层，别把用户
    // 弹回「更多」（否则开关一按就跳走一层，还会把返回栈搞乱）。
    sheetController.openAdvancedSheet();
  }

  // SPEC-013：把完整 catalog 应用到静态壳的 data-i18n* 上。index.html 的内联字典
  // 已经填过一遍（首帧不闪），这里是幂等的第二遍——内联字典只带壳用得到的键，
  // 完整 catalog 才是权威。
  function applyShellI18n() {
    const put = (attr, apply) => {
      document.querySelectorAll('[' + attr + ']').forEach(el => {
        apply(el, t(el.getAttribute(attr)));
      });
    };
    put('data-i18n', (el, v) => { el.textContent = v; });
    put('data-i18n-aria', (el, v) => { el.setAttribute('aria-label', v); });
    put('data-i18n-tip', (el, v) => { el.setAttribute('data-tip', v); });
    put('data-i18n-alt', (el, v) => { el.setAttribute('alt', v); });
  }

  function init() {
    // SPEC-014 修复（方案 A）：存量用户迁移守卫必须先于 resolveLocale() 运行，
    // 否则「从未显式选过语言 + 浏览器偏好英文 + 本机已有数据」的存量用户会被
    // navigator 探测分支（v78 才第一次真正生效）静默切成英文。
    // locale 必须在任何渲染、任何 BUCKETS 读取之前定下来。
    ensureLegacyLocalePinned();
    setLocale(resolveLocale(loadLocalePref(), navigator.languages));
    refreshBucketLabels();
    applyShellI18n();
    // 静态壳的同步脚本比这里更早跑，它自己的判定与这里应当一致；这里是权威
    // 结果，覆盖回去以防两者因任何原因不一致。
    document.documentElement.lang = getLocale();
    markBootTrace('init_start');
    // 已无读者的旧偏好：v1.12.0 的时间轴底部热力条开关（v1.13.0 起）、只写不读的上次打开日（v1.16.2 起）。
    dropLegacyUiPreferences();
    updateMigrationNotice();
    const today = todayStr();
    // 只做诊断：写下本机首用日备查，不再驱动任何用户可见里程碑。
    if (!readFirstUsedDate()) ensureFirstUsedDate(today, load().entries);
    const savedView = readUiPreference(VIEW_KEY);
    const savedDate = parseDateKey(readUiPreference(SELECTED_DATE_KEY));
    state.view = ['day', 'week', 'month', 'year'].includes(savedView) ? savedView : 'day';
    state.selectedDate = savedDate ? localDateKey(savedDate) : today;
    persistState();

    applyTheme(readUiPreference(THEME_KEY) || 'auto');
    applyDesktop();
    desktopWidth.addEventListener?.('change', () => {
      applyDesktop();
      if (sheetController.getSheetMode() === 'more' && !document.querySelector('#form-sheet.sheet-closing')) {
        sheetController.openMoreSheet();
      }
    });
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    if (mq.addEventListener) mq.addEventListener('change', () => applyTheme(readUiPreference(THEME_KEY) || 'auto'));
    // v53：命中快照则跳过首轮渲染（恢复节点保持同一 DOM，不闪）。v56 补版本门：
    // 快照是旧版本写的就当没有快照——旧 DOM 形态不能在新版 JS 下继续活着。
    let restoredBootFrame = window.__timelogBootRestored === true;
    if (restoredBootFrame) {
      try {
        const snap = JSON.parse(sessionStorage.getItem(BOOT_SNAPSHOT_KEY));
        if (!snap || snap.appVersion !== APP_VERSION) {
          restoredBootFrame = false;
          setBootSnapshotState('rejected:version');
        } else if ((snap.locale || 'zh') !== getLocale()) {
          restoredBootFrame = false;
          setBootSnapshotState('rejected:locale');
        }
      } catch {
        restoredBootFrame = false;
        setBootSnapshotState('rejected:invalid');
      }
    }
    if (restoredBootFrame) {
      lastIntervalSignature = dataSignature();
      bootDiagSnapshotAdopted = true;
      setBootSnapshotState('adopted');
      markBootTrace('snapshot_adopted');
    } else {
      render();
      markBootTrace('first_render_complete');
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document.body.classList.add('app-ready');
        finishRepairBoot();
        markBootTrace('app_ready');
        requestPersistentStorage();
        recordBootDiagnostics(Math.round(performance.now())).catch(() => {});
        initBootTraceHud();
        document.body.classList.remove('boot-restored');
        delete window.__timelogBootRestored;
        if (!navigator.webdriver && !readUiPreference(HELP_SEEN_KEY)) openHelp();
      });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopTickTimer();
      else resumeLiveClock();
    }, { passive: true });
    window.addEventListener('pageshow', resumeLiveClock, { passive: true });
    window.addEventListener('focus', resumeLiveClock, { passive: true });
    document.addEventListener('click', refreshLiveClockOnTouch, { passive: true });
    window.addEventListener('scroll', refreshLiveClockOnTouch, { passive: true });
    startTickTimer();
  }

  function initBootTraceHud() {
    if (!bootTrace || document.getElementById('boottrace-hud')) return;
    const hud = document.createElement('div');
    hud.id = 'boottrace-hud';
    hud.setAttribute('aria-label', t('diag.hudAria'));
    hud.style.cssText = 'position:fixed;left:4px;right:4px;bottom:max(4px,env(safe-area-inset-bottom));'
      + 'z-index:2147483646;pointer-events:none;max-height:48vh;overflow:auto;'
      + 'font:10px/1.45 ui-monospace,Menlo,monospace;color:#b8ffab;background:rgba(0,0,0,.82);'
      + 'border:1px solid rgba(184,255,171,.35);border-radius:8px;padding:6px 8px;'
      + 'white-space:pre-wrap;word-break:break-word';
    const first = bootTrace.marks[0] ? bootTrace.marks[0].at : 0;
    const marks = bootTrace.marks.map((mark, index) => {
      const previous = index ? bootTrace.marks[index - 1].at : first;
      return `${String(index + 1).padStart(2, '0')} ${mark.name} +${Math.round(mark.at - previous)}ms (${Math.round(mark.at - first)}ms)`;
    });
    const nav = performance.getEntriesByType('navigation')[0];
    const navLines = nav
      ? ['startTime', 'requestStart', 'responseStart', 'responseEnd', 'domInteractive', 'domContentLoadedEventEnd', 'loadEventEnd']
          .filter(key => Number.isFinite(nav[key]) && (key === 'startTime' || nav[key] > 0))
          .map(key => `${key}=${Math.round(nav[key])}ms`)
      : ['Navigation Timing unavailable'];
    hud.textContent = [
      `boottrace v${APP_VERSION} snapshot=${bootTrace.snapshotStates.join(' → ')}`,
      ...marks,
      `page total=${Math.round((bootTrace.marks[bootTrace.marks.length - 1]?.at || first) - first)}ms`,
      t('diag.navTimingNote'),
      ...navLines
    ].join('\n');
    document.body.appendChild(hud);
  }

  // --- vv 诊断 HUD（?vvdebug=1 启用；P20 键盘时序与分享能力真机取证，无参数时零成本） ---
  function initVvDebugHud() {
    let enabled = false;
    try { enabled = new URLSearchParams(window.location.search).has('vvdebug'); } catch {}
    if (!enabled) return;
    const hud = document.createElement('div');
    hud.setAttribute('aria-hidden', 'true');
    hud.style.cssText = 'position:fixed;left:4px;right:4px;top:max(4px,env(safe-area-inset-top));'
      + 'z-index:2147483647;pointer-events:none;font:10px/1.45 ui-monospace,Menlo,monospace;'
      + 'color:#7cff5e;background:rgba(0,0,0,0.72);border-radius:8px;padding:5px 7px;'
      + 'white-space:pre-wrap;word-break:break-all';
    document.body.appendChild(hud);
    const t0 = performance.now();
    const lines = [];
    const vv = window.visualViewport;
    const standalone = Boolean(
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
      || navigator.standalone
    );
    const header = () =>
      `v${APP_VERSION} share:${typeof navigator.share} canShare:${typeof navigator.canShare} standalone:${standalone}\n`
      + `inner:${window.innerHeight} vv:${vv ? `${Math.round(vv.height)}@${Math.round(vv.offsetTop)}` : 'n/a'}`;
    const paint = () => { hud.textContent = `${header()}\n──\n${lines.join('\n')}`; };
    window.__vvlog = msg => {
      lines.push(`${String(Math.round(performance.now() - t0)).padStart(6)} ${msg}`);
      if (lines.length > 16) lines.shift();
      paint();
    };
    if (vv) {
      vv.addEventListener('resize', () => window.__vvlog(`vv:resize h=${Math.round(vv.height)} top=${Math.round(vv.offsetTop)}`));
      vv.addEventListener('scroll', () => window.__vvlog(`vv:scroll h=${Math.round(vv.height)} top=${Math.round(vv.offsetTop)}`));
    }
    document.addEventListener('focusin', e => window.__vvlog(`focusin ${e.target && e.target.tagName}`));
    document.addEventListener('focusout', e => window.__vvlog(`focusout ${e.target && e.target.tagName}`));
    window.__vvlog('HUD ready');
  }

  registerActions();
  // 快照命中时不会首轮 render：恢复的壳里可能带着上次会话的定位，按当前视口重算。
  refreshTooltipPlacement();
  registerCardSwipe();
  registerServiceWorker();
  initVvDebugHud();
  init();
