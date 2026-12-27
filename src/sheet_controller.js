// 时间尺 (time-logger)
// Copyright © 2026 wowayou — https://github.com/wowayou/time-logger
// SPDX-License-Identifier: AGPL-3.0-or-later
// Commercial licensing available on request; contact via the repository above.
import { mountRangePicker, mountTimePicker, setTimeInputError, useCompactTimePicker } from './pickers.js';
import {
  addOneMinute,
  cloneEntries,
  entriesRevision,
  findTimeConflict,
  intervalEditContext,
  normalizeEntries,
  overnightContinuationContext,
  openPlaceholderForDate,
  planIntervalEdit,
  planOvernightContinuation,
  autoTagForWhat,
  matchWhatSuggestions,
  whatSuggestionIndex,
  planSegmentSplit
} from './entry_model.js';
import { isPlaceholderEntry, comparePeriods, historyRange, itemRanking, periodBaseline, periodCoverage, periodTrend, scopeActivity, summarizeEntries, primaryTag, recordedDayCount, tagMinutes, formatPercent } from './stats.js';
import { plural, t } from './i18n.js';
import {
  BUCKETS,
  BUCKET_ORDER,
  defaultMotto,
  tagKey,
  RESERVED_UNKNOWN_TAG,
  bucketForTag,
  canonicalTagName,
  configuredBucketForTag,
  countEntriesWithTag,
  countEntriesWithExactTag,
  entriesNeedingRetag,
  QUOTE_MAX_ITEMS,
  quoteForDay,
  rebaseQuoteAnchor,
  splitQuoteText,
  appendLocaleDefaultTags,
  previewLocaleDefaultTags,
  renameMainlineTag,
  setCurrentMainline as storageSetCurrentMainline,
  setMainlineLongOk,
  migrateEntryTags,
  readUiPreference,
  saveUiPreference,
  RECORD_MODE_KEY
} from './storage.js';
import {
  defaultPlannedTimestamp,
  entryModeForDate,
  fmtMins,
  fmtPlainMins,
  hhmm,
  localDateKey,
  localDateTimeKey,
  minsBetweenDates,
  normalizeTimestamp,
  nowStr,
  periodLabel,
  periodRange,
  todayStr,
  validateTs,
  validateTsForMode
} from './time.js';
import { QUOTE_PACKS, bucketHint, configChipLabel, configCountOrDelete, coverageDaysLabel, entriesCountLabel, quotePackPath, renderConfigRowDraft, renderFormSheet, renderAnalyticsContent, renderAnalyticsItemsList, renderTagPicker, renderTagSuggestions, renderWhatSuggestions } from './ui.js';

export function createSheetController(deps) {
  let sheetScrollY = 0;
  let sheetTimeMounted = false;
  let sheetLastFocus = null;
  let quotesRawAtOpen = null;
  let sheetTrapController = null;
  let sheetResizeTimer = null;
  let formTag = '';
  // v1.10.0「做了什么」联想：新建表单打开时从同一次 load() 建索引，输入时匹配。
  let whatIndex = [];
  let whatMatches = [];
  // v1.14.0 正文自动选标签：formAutoTag 是当前由正文预选的 {tag,bucket,source,prevBucket}；
  // 用户亲手点过 chip / 敲过自定义标签 / 点过「不选」后 formTagManual，自动预选再不碰标签；
  // 亲手切过桶后 formBucketManual，自动预选只在这个桶里找、不替用户换桶。
  let formAutoTag = null;
  let formTagManual = false;
  let formBucketManual = false;
  // v1.14.0 连点防穿透：关闭 sheet 的那一下若是指针点的，在原处留 GHOST_CLICK_MS 的防护——
  // 同一处紧跟着的第二下（鼠标双击的第二击、触摸/笔连点）不再落到 sheet 下面刚露出来的
  // 控件上。390px 下「完成」正下方就是 header 的「···」，双击保存会顺手打开「更多」；
  // 减少动效时 sheet 同步隐藏，几乎必现。鼠标单击（detail 1）一律放行：关掉后立刻点
  // 别处或同一处都是有意的，不能吞（参见打开时不抢焦点那条「第二次点击偶发消失」）。
  let lastPointer = null;
  let closeClickGuard = null;
  // v1.15.0 新建草稿：点遮罩/取消/Esc 关掉新建表单时，没保存的正文与标签选择**只留在内存**
  // （不写 localStorage、不进快照与备份），同一页面里再打开同一种新建表单（同一天的普通
  // 新建 / 同一段补录 / 同一天的过夜续记）时填回并给「清空」。保存成功即作废。
  // 只留一份，超过 DRAFT_MAX_MS 不再恢复。
  let newDraft = null;
  let skipDraftCapture = false;
  let dockContinuation = false;
  let formDefaultBucket = 'job';
  const DRAFT_MAX_MS = 60 * 60 * 1000;
  let formBucket = 'job';
  let editBucket = 'job';
  let formRecordMode = 'log';
  let formTargetDate = '';
  let formDateMode = null;
  let formBackfill = false;
  let formBackfillEnd = '';
  let formBackfillKind = 'fill';
  let formSourceId = '';
  let formFrozenStart = '';
  let formFrozenEnd = '';
  let formOvernightContext = null;
  let formOvernightEndMode = 'today';
  let formBaseEntries = [];
  let formPlanIds = [];
  let lastPreviewSignature = '';
  let editEndMode = 'fixed';
  let configDefaultsPreview = null;
  let configRawAtOpen = '';
  // 合并提示的源行输入框：「先不合并」用 replaceChildren() 删掉正聚焦的按钮后，
  // 把焦点还给出问题那一行的输入框，避免焦点掉到 body、下一次 Tab 跳出模态层。
  let mergeSourceInput = null;
  // 按钮销毁即释放核对依据，不把记录内容放入 HTML 属性。
  const mergeReviews = new WeakMap();
  // 导航栈：二级页若从容器 sheet（更多 / 备份与导入 / 高级）下钻进入，取消/保存回到
  // 上一层而非整层关闭。v84 从单个布尔升级为**栈**——「更多 → 备份与导入 → 导入检查」
  // 现在有两层，布尔只记得住一层，关掉导入检查会一路关到底。
  const CONTAINER_MODES = ['more', 'backup', 'advanced'];
  const SUB_MODES = ['config', 'help', 'import-shift', 'motto', 'backup', 'advanced', 'analytics'];
  const ANALYTICS_DEFAULT_KEY = 'b:job';
  const ANALYTICS_TAG_LIMIT = 16;
  // v1.3.0 拨号盘分析页的 UI 态（不落 storage，关 sheet 即弃）。
  let analyticsView = 'week';
  // v1.8.4：分析的锚定日期＝打开时主视图所看的日期（未来日期退回今天），周/月/年切换
  // 都取包含它的那一期；此前固定今天，翻到上周再打开看到的仍是本周。
  let analyticsAnchor = '';
  // v1.9.0 事项排行：关键词、是否展开全部、展开日期的事项键。切换期/键时收起，关键词保留。
  let analyticsQuery = '';
  let analyticsItemsExpanded = false;
  let analyticsOpenItemKey = '';
  let analyticsSelectedKey = ANALYTICS_DEFAULT_KEY;
  let analyticsPage = 0;
  let analyticsReturn = null;
  let sheetStack = [];
  // 一个可见面板只持有一个系统关闭请求监听，不拷贝菜单栈、不修改浏览历史。
  let closeWatcher = null;
  function watchSheetClose(sheet) {
    if (closeWatcher || typeof window.CloseWatcher !== 'function') return;
    closeWatcher = new window.CloseWatcher();
    closeWatcher.onclose = () => {
      closeWatcher = null; // 原生 close 已消费本次 watcher。
      const picker = sheet.querySelector('.dt-pop:not([hidden])');
      if (picker) picker.dispatchEvent(new Event('dismiss-picker'));
      else deps.cancelCurrentSheet();
      // 返回父菜单、从删除确认回编辑或只收起日历，仍有面板接收下一次返回。
      if (!sheet.hidden && !sheet.classList.contains('sheet-closing')) watchSheetClose(sheet);
    };
  }
  // R1：sheet 关闭走 class 驱动过渡；未收尾前的清理函数存这里，供重入保护调用。
  let sheetCloseCleanup = null;
  let sheetDismissDrag = null;

  // 记录台只改变同一份新建表单的呈现方式，不另建保存、标签或时间规则。
  let dockSource = null;
  function isDocked() { return dockSource !== null; }

  function dockInUse() {
    const panel = document.querySelector('#form-sheet .form-sheet-panel');
    return panel.contains(document.activeElement) || formBucketManual || Boolean(captureNewDraft(panel));
  }

  function setDocked(sheet, panel, source) {
    dockSource = source;
    sheet.classList.toggle('docked', isDocked());
    panel.setAttribute('role', isDocked() ? 'region' : 'dialog');
    if (isDocked()) {
      panel.setAttribute('aria-label', t('form.titleLogToday'));
      panel.removeAttribute('aria-modal');
    } else {
      panel.removeAttribute('aria-label');
      panel.setAttribute('aria-modal', 'true');
    }
    // 时间触发行在记录台排在标签后面，Tab 顺序也要与画面一致。
    const timeRow = panel.querySelector('[data-role="log-time-row"]');
    if (isDocked()) panel.querySelector('.record-body').append(timeRow);
    else if (timeRow) panel.querySelector('#form-ts').after(timeRow);
    (isDocked() ? document.querySelector('.desktop-frame') : document.body).append(sheet);
  }

  function expandRecord() {
    if (!isDocked()) return;
    const sheet = document.getElementById('form-sheet');
    const panel = sheet.querySelector('.form-sheet-panel');
    dockContinuation = true;
    setDocked(sheet, panel, null);
    sheetLastFocus = document.getElementById('add-btn');
    lockBodyForSheet();
    watchSheetClose(sheet);
    trapFocus(sheet);
    autosizeTextareas(panel);
    panel.setAttribute('tabindex', '-1');
    panel.focus({ preventScroll: true });
  }

  function syncDayDock(wanted) {
    if (isDocked()) {
      const panel = document.querySelector('#form-sheet .form-sheet-panel');
      if (wanted && formTargetDate === todayStr()) {
        paintPrevSegment(panel, panel.querySelector('#form-ts').value);
        return;
      }
      // 缩窄或跨午夜时，输入中的表单就地转为对话框，不改日期、不丢内容。
      if (captureNewDraft(panel) || formBucketManual) expandRecord();
      else closeFormSheet({ restoreFocus: false });
    } else if (wanted && !getSheetMode()) {
      openFormSheet({ mode: 'new', docked: true });
    }
  }

  function getSheetMode() {
    const sheet = document.getElementById('form-sheet');
    const panel = sheet ? sheet.querySelector('.form-sheet-panel') : null;
    return sheet && panel && !sheet.hidden ? panel.dataset.mode || '' : '';
  }

  function isFormOpen() {
    const sheet = document.getElementById('form-sheet');
    const panel = sheet ? sheet.querySelector('.form-sheet-panel') : null;
    return Boolean(sheet && panel && !sheet.hidden && panel.dataset.mode === 'new');
  }

  function loadRecordModePref() {
    const saved = readUiPreference(RECORD_MODE_KEY);
    return saved === 'plan' ? 'plan' : 'log';
  }

  function saveRecordModePref(mode) {
    saveUiPreference(RECORD_MODE_KEY, mode === 'plan' ? 'plan' : 'log');
  }

  function safeBucket(bucket) {
    return bucket === 'maintain' || bucket === 'leak' ? bucket : 'job';
  }

  function defaultBucketFromEntries(entries = deps.load().entries, config = deps.loadConfig()) {
    const dateKey = deps.state.selectedDate || todayStr();
    const onDay = entries
      .filter(entry => !entry.planned && entry.ts.slice(0, 10) === dateKey)
      .sort((a, b) => a.ts < b.ts ? -1 : 1);
    for (let i = onDay.length - 1; i >= 0; i--) {
      const bucket = bucketForTag((onDay[i].tags || [])[0] || '', config);
      if (bucket !== 'unrecorded') return bucket;
    }
    return 'job';
  }

  function defaultPlanTimestamp() {
    return defaultPlannedTimestamp(formTargetDate || deps.state.selectedDate || todayStr());
  }

  function isHistoryDate(dateKey = formTargetDate || deps.state.selectedDate) {
    return entryModeForDate(dateKey).kind === 'history';
  }

  function getFormWheelMount(panel) {
    if (!panel) return null;
    const overnight = panel.querySelector('[data-role="overnight-time-row"]');
    if (overnight) return overnight.querySelector('[data-role="form-wheel-mount"]');
    const planRow = panel.querySelector('[data-role="plan-time-row"]');
    if (planRow && !planRow.hidden) return planRow.querySelector('[data-role="form-wheel-mount"]');
    const startSection = panel.querySelector('[data-role="start-time-section"]');
    if (startSection && !startSection.hidden) return startSection.querySelector('[data-role="form-wheel-mount"]');
    return panel.querySelector('[data-role="form-wheel-mount"]');
  }

  function paintPrevSegment(panel, startTs) {
    startTs = normalizeTimestamp(startTs);
    if (!startTs) return;
    const snapshot = checkedSheetSnapshot(deps.loadSnapshotChecked, panel);
    if (!snapshot) return;
    const settlement = deps.settlementEndFor(startTs, deps.state.selectedDate, snapshot.data.entries);
    const startLabel = panel ? panel.querySelector('[data-role="start-time-label"]') : null;
    const endLabel = panel ? panel.querySelector('[data-role="end-label"]') : null;
    const durationLabel = panel ? panel.querySelector('[data-role="duration-label"]') : null;
    if (startLabel) startLabel.textContent = hhmm(startTs);
    if (endLabel && settlement.endTs) endLabel.textContent = settlement.isNow ? t('form.now') : (settlement.isDayEnd ? '24:00' : hhmm(settlement.endTs));
    if (durationLabel && settlement.endTs) durationLabel.textContent = fmtMins(minsBetweenDates(new Date(startTs), new Date(settlement.endTs)));
  }

  function mountNewTimePicker(panel, ts) {
    const tsEl = panel ? panel.querySelector('#form-ts') : null;
    const mountEl = getFormWheelMount(panel);
    if (!tsEl) return;
    const startTs = normalizeTimestamp(ts) || (formRecordMode === 'plan' ? defaultPlanTimestamp() : deps.defaultFormTs());
    tsEl.value = startTs;
    if (formRecordMode !== 'plan' && !formOvernightContext) paintPrevSegment(panel, startTs);
    if (!mountEl) return;
    if (formRecordMode === 'plan' || !(panel.querySelector('[data-role="start-time-section"]') || {}).hidden) {
      // Overnight continuation already ends at now or an earlier real record;
      // resetting its START to now can only make that interval invalid.
      mountTimePicker(mountEl, startTs, v => {
        tsEl.value = v;
        if (formOvernightContext) refreshOvernightPreview(panel);
        else if (formRecordMode !== 'plan') paintPrevSegment(panel, v);
      }, { showNow: !formOvernightContext });
    }
  }

  // v1.5.0：切一刀 / 补一下的开箱选区。原段是一条真实的已发生记录（切一刀）时默认切出
  // 中间三分之一（贴整 5 分钟）：一打开就看见「切成三段」长什么样；旧版默认整段选区，
  // 效果等于「整段改标签」，用户得先把两端都滚一遍才开始像在切。原段本来就是未记录
  // （缺口、占位、未知标签段）时，整段补满才是常见意图，保持整段。
  function defaultCutRange(startTs, endTs, config) {
    const s = normalizeTimestamp(startTs);
    const e = normalizeTimestamp(endTs);
    const whole = { startTs, endTs };
    if (!s || !e || e <= s) return whole;
    const source = formSourceId ? formBaseEntries.find(entry => entry.id === formSourceId) : null;
    if (!source || source.planned || isPlaceholderEntry(source)
      || bucketForTag(primaryTag(source), config) === 'unrecorded') return whole;
    const total = minsBetweenDates(new Date(s), new Date(e));
    if (total < 3) return whole;
    const at = fraction => {
      const d = new Date(new Date(s).getTime() + Math.round(total * fraction) * 60000);
      if (total >= 30) d.setMinutes(Math.round(d.getMinutes() / 5) * 5, 0, 0);
      return localDateTimeKey(d);
    };
    const a = at(1 / 3);
    const b = at(2 / 3);
    return a > s && b < e && a < b ? { startTs: a, endTs: b } : whole;
  }

  function mountBackfillPickers(panel, startTs, endTs) {
    const startTsEl = panel ? panel.querySelector('#form-ts') : null;
    const endTsEl = panel ? panel.querySelector('#form-end-ts') : null;
    const mount = panel ? panel.querySelector('[data-role="backfill-range-mount"]') : null;
    if (!startTsEl || !endTsEl) return;
    const s = normalizeTimestamp(startTs) || deps.defaultFormTs();
    const e = normalizeTimestamp(endTs) || s;
    startTsEl.value = s;
    endTsEl.value = e;
    if (mount) mountRangePicker(mount, { minTs: formFrozenStart || s, maxTs: formFrozenEnd || e, startTs: s, endTs: e }, value => {
      startTsEl.value = value.startTs;
      endTsEl.value = value.endTs;
      refreshSplitPreview(panel);
    });
    refreshSplitPreview(panel);
  }

  // 预览行 / 切分条用的桶：新段按「保存时真正会记进的桶」（已登记名随它原来的桶，否则
  // 随所选桶），还没选标签时是 pending；其余各段按它现有的标签。
  function previewPartBucket(part, panel) {
    const unknown = !part.tag || part.tag === RESERVED_UNKNOWN_TAG;
    if (part.role === 'new' || part.role === 'current') {
      const isEdit = part.role === 'current';
      const tag = selectedTag(panel, isEdit ? 'edit' : 'form');
      if (!tag || tag === RESERVED_UNKNOWN_TAG) return unknown ? 'pending' : bucketForTag(part.tag, deps.loadConfig());
      return configuredBucketForTag(tag, deps.loadConfig()) || safeBucket(isEdit ? editBucket : formBucket);
    }
    return unknown ? 'unrecorded' : bucketForTag(part.tag, deps.loadConfig());
  }

  // v1.5.0：切分总览＝原段一行 + 按时长比例的切分条 + 两端刻度。条只是文字预览行的图示，
  // 计划不成立时整条灰掉、中间刻度改报原因，逐段文字仍由 paintTransactionPreview 负责。
  function paintCutOverview(panel, plan) {
    const overview = panel ? panel.querySelector('[data-role="cut-overview"]') : null;
    if (!overview || !formFrozenStart || !formFrozenEnd) return;
    const edgeLabel = ts => (ts.slice(0, 10) !== formFrozenStart.slice(0, 10) ? '24:00' : hhmm(ts));
    const source = formSourceId ? formBaseEntries.find(entry => entry.id === formSourceId) : null;
    const sourceIsReal = source && !isPlaceholderEntry(source);
    const sourceTag = sourceIsReal ? primaryTag(source) : '';
    const sourceBucket = sourceIsReal && sourceTag && sourceTag !== RESERVED_UNKNOWN_TAG
      ? bucketForTag(sourceTag, deps.loadConfig()) : 'unrecorded';
    const total = minsBetweenDates(new Date(formFrozenStart), new Date(formFrozenEnd));
    const sourceEl = overview.querySelector('[data-role="cut-source"]');
    sourceEl.replaceChildren();
    sourceEl.dataset.b = sourceBucket;
    const what = document.createElement('span');
    what.className = 'cut-source-what';
    what.textContent = sourceIsReal ? (source.what || sourceTag) : t('entry.unrecordedLabel');
    sourceEl.appendChild(what);
    if (sourceIsReal && sourceTag && sourceTag !== RESERVED_UNKNOWN_TAG && sourceTag !== what.textContent) {
      const tag = document.createElement('span');
      tag.className = 'cut-source-tag';
      tag.textContent = `#${sourceTag}`;
      sourceEl.appendChild(tag);
    }
    const meta = document.createElement('span');
    meta.className = 'cut-source-meta';
    meta.textContent = t('form.cutSourceMeta', { start: hhmm(formFrozenStart), end: edgeLabel(formFrozenEnd), dur: fmtMins(total) });
    sourceEl.appendChild(meta);

    const bar = overview.querySelector('[data-role="cut-bar"]');
    bar.replaceChildren();
    const parts = plan && plan.ok ? (plan.preview || []) : [{ role: 'invalid', startTs: formFrozenStart, endTs: formFrozenEnd }];
    parts.forEach(part => {
      const seg = document.createElement('span');
      seg.className = `cut-part cut-${part.role}`;
      seg.dataset.b = part.role === 'invalid' ? 'unrecorded' : previewPartBucket(part, panel);
      seg.style.flexGrow = String(Math.max(1, minsBetweenDates(new Date(part.startTs), new Date(part.endTs))));
      bar.appendChild(seg);
    });
    overview.querySelector('[data-role="cut-scale-start"]').textContent = hhmm(formFrozenStart);
    overview.querySelector('[data-role="cut-scale-end"]').textContent = edgeLabel(formFrozenEnd);
    const dur = overview.querySelector('[data-role="backfill-duration"]');
    const cut = plan && plan.ok ? (plan.preview || []).find(part => part.role === 'new') : null;
    dur.classList.toggle('is-error', !cut);
    dur.textContent = cut
      ? t('form.cutNewDur', { dur: fmtMins(minsBetweenDates(new Date(cut.startTs), new Date(cut.endTs))) })
      : (plan && plan.message) || t('form.needValidRange');
  }

  function resetPlanIds() {
    formPlanIds = [deps.uid(), deps.uid(), deps.uid(), deps.uid()];
  }

  function planIdFactory() {
    let index = 0;
    return () => formPlanIds[index++] || formPlanIds[formPlanIds.length - 1];
  }

  function selectedTag(panel, prefix, fallback = RESERVED_UNKNOWN_TAG) {
    const custom = panel && panel.querySelector(prefix === 'edit' ? '[data-role="edit-custom-tag"]' : '#form-ctag');
    const root = panel && panel.querySelector(prefix === 'edit' ? '[data-role="edit-chips"]' : '#form-chips');
    const selected = root && root.querySelector('.chip.sel');
    return (custom && custom.value.trim()) || (selected && selected.dataset.tag) || (root ? RESERVED_UNKNOWN_TAG : fallback) || RESERVED_UNKNOWN_TAG;
  }

  function paintTransactionPreview(panel, plan) {
    const preview = panel ? panel.querySelector('[data-role="interval-preview"]') : null;
    const limits = panel ? panel.querySelector('[data-role="edit-limits"], [data-role="overnight-limits"]') : null;
    if (limits) {
      const c = plan && (plan.context || plan.constraints);
      if (c && plan && (plan.kind === 'overnight-continuation' || plan.kind === 'overnight-day-end')) {
        limits.textContent = t('form.overnightLimits', { start: hhmm(c.startMin || formOvernightContext.startTs), end: hhmm(c.hardEndTs || formOvernightContext.hardEndTs) });
      } else if (c) {
        const timeLabel = value => value && c.dayEndTs && value === c.dayEndTs ? '24:00' : hhmm(value);
        limits.textContent = t('form.intervalLimits', { startMin: timeLabel(c.startMin), startMax: timeLabel(c.startMax), startReason: c.startReason, endMin: timeLabel(c.endMin), endMax: timeLabel(c.endMax), endReason: c.endReason });
      }
    }
    if (!preview) return;
    preview.replaceChildren();
    const headline = document.createElement('div');
    headline.className = 'preview-head';
    if (!plan || !plan.ok) {
      headline.textContent = plan && plan.message || t('form.needValidRange');
      headline.classList.add('is-error');
      preview.appendChild(headline);
      return;
    }
    if (plan.kind === 'overnight-continuation') {
      headline.textContent = t('form.overnightToToday');
    } else if (plan.kind === 'overnight-day-end') {
      headline.textContent = t('form.overnightDayEnd');
    } else if (plan.kind === 'segment-split') {
      headline.textContent = plan.mode === 'whole'
        ? t('form.splitWhole')
        : (plan.mode === 'edge' ? t('form.splitEdge') : t('form.splitInner'));
    } else {
      headline.textContent = t('form.boundaryAfterSave');
    }
    preview.appendChild(headline);
    const roleNames = {
      previous: t('part.previous'), current: t('part.current'), next: t('part.next'),
      before: t('part.before'), new: t('part.new'), after: t('part.after'),
      'overnight-yesterday': t('part.overnightYesterday'), 'overnight-today': t('part.overnightToday')
    };
    (plan.preview || []).forEach(part => {
      const row = document.createElement('div');
      row.className = `preview-row preview-${part.role}`;
      row.dataset.b = previewPartBucket(part, panel);
      const role = document.createElement('span');
      role.className = 'preview-role';
      role.textContent = roleNames[part.role] || part.role;
      const time = document.createElement('span');
      time.className = 'preview-time';
      const endLabel = part.endTs.slice(0, 10) !== part.startTs.slice(0, 10) && part.endTs.slice(11) === '00:00'
        ? '24:00'
        : hhmm(part.endTs);
      time.textContent = `${hhmm(part.startTs)}-${endLabel}`;
      const label = document.createElement('span');
      label.className = 'preview-label';
      const unknownTag = !part.tag || part.tag === RESERVED_UNKNOWN_TAG;
      // v1.5.0：新段还没填内容也没选标签时，旧版显示保留名「未知」，像是要存成未知；
      // 实际上保存会先要求填「做了什么」。改为明说「待填写」。
      label.textContent = part.role === 'new' && unknownTag && (!part.label || part.label === RESERVED_UNKNOWN_TAG)
        ? t('part.newPending')
        : (part.label || t('entry.unrecordedLabel'));
      if (!unknownTag && part.tag !== part.label) {
        const tag = document.createElement('span');
        tag.className = 'preview-tag';
        tag.textContent = ` #${part.tag}`;
        label.appendChild(tag);
      }
      row.append(role, time, label);
      preview.appendChild(row);
    });
  }

  function buildEditPlan(panel, entries = formBaseEntries) {
    const id = panel && panel.dataset.id;
    const tsEl = panel && panel.querySelector('[data-role="edit-ts"]');
    const endEl = panel && panel.querySelector('[data-role="edit-end-ts"]');
    const modeEl = panel && panel.querySelector('[data-role="edit-end-mode"]');
    const whatEl = panel && panel.querySelector('[data-role="edit-what"]');
    if (!id || !tsEl || !endEl || !modeEl) return null;
    const original = entries.find(item => item.id === id);
    const tag = selectedTag(panel, 'edit', original && (original.tags || [])[0]);
    return planIntervalEdit(entries, {
      id,
      startTs: tsEl.value,
      endTs: endEl.value,
      endMode: modeEl.value,
      what: whatEl ? whatEl.value.trim() : '',
      tags: [tag]
    }, {
      todayKey: todayStr(),
      nowTs: nowStr(),
      createId: planIdFactory()
    });
  }

  function refreshEditPreview(panel, entries = formBaseEntries, remember = true) {
    const plan = buildEditPlan(panel, entries);
    if (!plan) return null;
    paintTransactionPreview(panel, plan);
    if (remember && plan.ok) lastPreviewSignature = plan.resultSignature;
    return plan;
  }

  function buildSplitPlan(panel, entries = formBaseEntries) {
    const startEl = panel && panel.querySelector('#form-ts');
    const endEl = panel && panel.querySelector('#form-end-ts');
    const whatEl = panel && panel.querySelector('#form-what');
    if (!startEl || !endEl) return null;
    return planSegmentSplit(entries, {
      sourceId: formSourceId,
      frozenStart: formFrozenStart,
      frozenEnd: formFrozenEnd,
      startTs: startEl.value,
      endTs: endEl.value,
      what: whatEl ? whatEl.value.trim() : '',
      tags: [selectedTag(panel, 'form')]
    }, { createId: planIdFactory() });
  }

  function refreshSplitPreview(panel, entries = formBaseEntries, remember = true) {
    const plan = buildSplitPlan(panel, entries);
    if (!plan) return null;
    paintCutOverview(panel, plan);
    paintTransactionPreview(panel, plan);
    if (remember && plan.ok) lastPreviewSignature = plan.resultSignature;
    return plan;
  }

  function overnightMode(panel) {
    const input = panel && panel.querySelector('[data-role="overnight-end-mode"]');
    return input && input.value === 'day-end' ? 'day-end' : 'today';
  }

  function buildOvernightPlan(panel, entries = formBaseEntries) {
    if (!formOvernightContext) return null;
    const startEl = panel && panel.querySelector('#form-ts');
    const whatEl = panel && panel.querySelector('#form-what');
    if (!startEl) return null;
    const startTs = normalizeTimestamp(startEl.value);
    const what = whatEl ? whatEl.value.trim() : '';
    const tags = [selectedTag(panel, 'form')];
    if (overnightMode(panel) === 'day-end' && startTs && startTs < formOvernightContext.midnightTs) {
      const source = entries.find(entry => entry.id === formOvernightContext.sourceId);
      const laterLogged = entries.some(entry => !entry.planned
        && entry.ts.slice(0, 10) === formOvernightContext.yesterdayKey
        && entry.ts > formOvernightContext.startTs);
      if (!source || !isPlaceholderEntry(source) || source.ts !== formOvernightContext.startTs || laterLogged) {
        return { ok: false, reason: 'stale', message: t('txn.staleOvernight') };
      }
      const plan = planSegmentSplit(entries, {
        sourceId: formOvernightContext.sourceId,
        frozenStart: formOvernightContext.startTs,
        frozenEnd: formOvernightContext.midnightTs,
        startTs,
        endTs: formOvernightContext.midnightTs,
        what,
        tags
      }, { createId: planIdFactory() });
      if (!plan.ok) return plan;
      return {
        ...plan,
        kind: 'overnight-day-end',
        preview: [{
          role: 'overnight-yesterday',
          label: what || tags[0] || t('entry.unrecordedLabel'),
          startTs,
          endTs: formOvernightContext.midnightTs
        }],
        durationMins: minsBetweenDates(new Date(startTs), new Date(formOvernightContext.midnightTs))
      };
    }
    return planOvernightContinuation(entries, {
      viewedDate: formTargetDate,
      sourceId: formOvernightContext.sourceId,
      frozenStart: formOvernightContext.startTs,
      startTs,
      what,
      tags
    }, { todayKey: todayStr(), nowTs: nowStr(), createId: planIdFactory() });
  }

  function refreshOvernightPreview(panel, entries = formBaseEntries, remember = true) {
    if (!panel || !formOvernightContext) return null;
    const startEl = panel.querySelector('#form-ts');
    const modeEl = panel.querySelector('[data-role="overnight-end-mode"]');
    const dayEndButton = panel.querySelector('[data-action="pick-overnight-end-mode"][data-mode="day-end"]');
    const startTs = normalizeTimestamp(startEl && startEl.value);
    const canStopAtDayEnd = Boolean(startTs && startTs < formOvernightContext.midnightTs);
    if (dayEndButton) dayEndButton.hidden = !canStopAtDayEnd;
    if (!canStopAtDayEnd && modeEl) {
      modeEl.value = 'today';
      formOvernightEndMode = 'today';
    }
    panel.querySelectorAll('[data-action="pick-overnight-end-mode"]').forEach(button => {
      const selected = button.dataset.mode === overnightMode(panel);
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    const plan = buildOvernightPlan(panel, entries);
    paintTransactionPreview(panel, plan);
    const summary = panel.querySelector('[data-role="overnight-summary"]');
    if (summary && plan && plan.ok) {
      const startLabel = startTs < formOvernightContext.midnightTs ? t('form.continueYesterday', { time: hhmm(startTs) }) : t('form.continueToday', { time: hhmm(startTs) });
      const endTs = plan.kind === 'overnight-day-end' ? formOvernightContext.midnightTs : plan.context.hardEndTs;
      const endLabel = plan.kind === 'overnight-day-end' ? t('form.onlyToDayEnd') : t('form.toTodayEnd', { time: hhmm(endTs) });
      summary.textContent = `${startLabel} · ${endLabel} · ${fmtMins(plan.durationMins)}`;
    } else if (summary) {
      summary.textContent = plan && plan.message || t('form.needValidStart');
    }
    if (remember && plan && plan.ok) lastPreviewSignature = plan.resultSignature;
    return plan;
  }

  function updateEditRangeLabel(panel) {
    const label = panel && panel.querySelector('[data-role="edit-start-label"]');
    const startEl = panel && panel.querySelector('[data-role="edit-ts"]');
    const endEl = panel && panel.querySelector('[data-role="edit-end-ts"]');
    const modeEl = panel && panel.querySelector('[data-role="edit-end-mode"]');
    if (!label || !startEl || !endEl || !modeEl) return;
    label.textContent = t('form.rangeLabel', { start: hhmm(startEl.value), end: modeEl.value === 'now' ? t('form.rangeUntilNow') : hhmm(endEl.value) });
  }

  function mountEditIntervalPickers(panel) {
    const startEl = panel.querySelector('[data-role="edit-ts"]');
    const endEl = panel.querySelector('[data-role="edit-end-ts"]');
    const startMount = panel.querySelector('[data-role="edit-start-wheel"]');
    const endMount = panel.querySelector('[data-role="edit-end-wheel"]');
    if (!startEl || !endEl || !startMount) return;
    mountTimePicker(startMount, startEl.value, value => {
      startEl.value = value;
      updateEditRangeLabel(panel);
      refreshEditPreview(panel);
    });
    if (endMount) mountTimePicker(endMount, endEl.value, value => {
      endEl.value = value;
      updateEditRangeLabel(panel);
      refreshEditPreview(panel);
    });
    updateEditRangeLabel(panel);
    refreshEditPreview(panel);
    sheetTimeMounted = true;
  }

  // v43: 面板不再随键盘缩放（结构性根除 P16–P23 整类跳变，见 docs/postmortems.md）。
  // .form-sheet / .form-sheet-panel 几何全程恒定，键盘只是盖住底部；这里只把「被
  // 键盘遮挡的高度」写成 --kb 供正文 scroll-padding 用，焦点控件靠原生滚动避开键盘。
  // 因此不存在任何随键盘开合而移动的东西——iOS 那个迟到/稀疏的 vv 事件只影响 --kb
  // 的滚动内边距（最坏让焦点控件晚一拍滚上来），永不产生面板跳变。
  function writeKeyboardInset() {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    const kb = Math.max(0, Math.round(window.innerHeight - vv.height));
    document.documentElement.style.setProperty('--kb', `${kb}px`);
    window.__vvlog?.(`--kb=${kb}`);
  }

  function clearKeyboardInset() {
    document.documentElement.style.removeProperty('--kb');
  }

  function onSheetFocusIn(e) {
    const sheet = document.getElementById('form-sheet');
    if (!sheet || sheet.hidden) return;
    const to = e.target;
    if (!(to instanceof HTMLElement) || !sheet.contains(to)) return;
    if (to.tagName !== 'TEXTAREA' && to.tagName !== 'INPUT') return;
    // 把焦点控件滚到键盘上方。这是滚动、不是几何变更——即便 iOS 的 vv/键盘事件迟到，
    // 最坏也只是晚一拍把控件滚上来，绝不会像旧方案那样让整个面板跳。
    requestAnimationFrame(() => to.scrollIntoView({ block: 'center' }));
  }

  function attachVisualViewport() {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (vv) {
      writeKeyboardInset();
      vv.addEventListener('resize', writeKeyboardInset);
    }
    document.addEventListener('focusin', onSheetFocusIn);
  }

  function detachVisualViewport() {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (vv) vv.removeEventListener('resize', writeKeyboardInset);
    document.removeEventListener('focusin', onSheetFocusIn);
    clearKeyboardInset();
  }

  function lockBodyForSheet() {
    sheetScrollY = window.scrollY || document.documentElement.scrollTop || 0;
    document.body.style.position = 'fixed';
    document.body.style.top = `-${sheetScrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
    document.body.classList.add('sheet-open');
    attachVisualViewport();
  }

  function unlockBodyForSheet() {
    detachVisualViewport();
    document.body.classList.remove('sheet-open');
    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.left = '';
    document.body.style.right = '';
    document.body.style.width = '';
    window.scrollTo(0, sheetScrollY);
  }

  function trapFocus(container) {
    if (sheetTrapController) sheetTrapController.abort();
    sheetTrapController = new AbortController();
    container.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      const focusable = Array.from(container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
        .filter(el => el.offsetParent !== null || el === document.activeElement);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      // Initial panel focus has tabindex=-1, so reverse Tab must wrap from
      // that starting point too. The first forward Tab remains native.
      if (e.shiftKey && (document.activeElement === first
        || document.activeElement === container.querySelector('.form-sheet-panel'))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }, { signal: sheetTrapController.signal });
  }

  function autosizeTextareas(scope = document) {
    // Grow to fit content, but CAP the height so one long note can't swallow the
    // whole panel. cap 用稳定的 innerHeight（v43：面板定高、正文可滚，不再读随键盘
    // 缩放的 vv.height——否则键盘一开 cap 就缩、textarea 重排造成内容位移）。超过 cap
    // 后 textarea 内部滚动（overflow-y auto below）。
    const viewH = (typeof window !== 'undefined' ? window.innerHeight : 0) || 0;
    const cap = viewH ? Math.max(120, Math.round(viewH * 0.4)) : 260;
    scope.querySelectorAll('textarea.ta').forEach(textarea => {
      textarea.style.height = 'auto';
      const target = Math.min(Math.max(textarea.scrollHeight, 52), cap);
      textarea.style.height = `${target}px`;
      textarea.classList.toggle('ta-capped', textarea.scrollHeight > cap);
    });
  }

  function refreshFormTagArea(panel) {
    if (!panel) return;
    const chipWrap = panel.querySelector('#form-chips');
    if (chipWrap) {
      chipWrap.innerHTML = renderTagPicker('form', formTag, deps.loadConfig(), formBucket);
    }
    paintTagHint(panel);
    paintTagSuggestions(panel);
    panel.querySelectorAll('[data-role="form-bucket-seg"] button').forEach(btn => {
      const selected = btn.dataset.bucket === formBucket;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    panel.querySelectorAll('[data-role="record-mode-seg"] button').forEach(btn => {
      const selected = btn.dataset.mode === formRecordMode;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
  }

  function openFormSheet(opts) {
    // R1 重入保护：上一个 sheet 的关闭动画还没播完就要开新的（如 editConflictEntry
    // 关了立刻重开），先把旧的立即收尾，避免它稍后的 transitionend/兜底定时器把刚
    // 打开的新内容又清空、又 hidden 掉。
    if (sheetCloseCleanup) sheetCloseCleanup();
    if (isDocked()) closeFormSheet({ restoreFocus: false });
    const requestedMode = opts && opts.mode;
    const mode = ['edit', 'help', 'config', 'import-shift', 'more', 'delete-confirm', 'motto', 'backup', 'advanced', 'analytics'].includes(requestedMode) ? requestedMode : 'new';
    const id = opts && opts.id;
    const currentPanel = document.querySelector('#form-sheet .form-sheet-panel');
    const currentMode = getSheetMode();
    const errorRole = currentMode === 'config' ? 'config-error' : currentMode === 'motto' ? 'motto-error'
      : currentMode === 'delete-confirm' ? 'delete-error' : currentMode === 'import-shift' ? 'import-error' : 'conflict-error';
    const recordSnapshot = ['new', 'edit', 'config'].includes(mode)
      ? checkedSheetSnapshot(deps.loadSnapshotChecked, currentPanel, errorRole) : null;
    if (['new', 'edit', 'config'].includes(mode) && !recordSnapshot) return;
    const configSnapshot = ['new', 'edit', 'config', 'motto'].includes(mode)
      ? checkedSheetSnapshot(deps.loadConfigSnapshotChecked, currentPanel, errorRole) : null;
    if (['new', 'edit', 'config', 'motto'].includes(mode) && !configSnapshot) return;
    const quoteSnapshot = mode === 'motto'
      ? checkedSheetSnapshot(deps.loadQuotesSnapshotChecked, currentPanel, errorRole) : null;
    if (mode === 'motto' && !quoteSnapshot) return;
    const loaded = recordSnapshot ? recordSnapshot.data : deps.load();
    const config = configSnapshot ? configSnapshot.config : deps.loadConfig();
    const entry = mode === 'edit' ? loaded.entries.find(e => e.id === id) : null;
    if (mode === 'edit' && !entry) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!currentMode) sheetLastFocus = opts.docked ? null : opener;
    if (mode === 'new') {
      deps.state.view = 'day';
      deps.persistState();
      deps.setSheetEditId(null);
      formTag = '';
      whatIndex = whatSuggestionIndex(loaded.entries);
      whatMatches = [];
      formAutoTag = null;
      formTagManual = false;
      formBucketManual = false;
      formBucket = defaultBucketFromEntries(loaded.entries, config);
      formDefaultBucket = formBucket;
      formTargetDate = deps.state.selectedDate || todayStr();
      formDateMode = entryModeForDate(formTargetDate);
      formRecordMode = formDateMode.forcedMode || loadRecordModePref();
      formBackfill = Boolean(opts && opts.backfill);
      formBackfillEnd = (opts && opts.endTs) || '';
      formBackfillKind = (opts && opts.backfillKind) === 'split' ? 'split' : 'fill';
      formSourceId = (opts && opts.sourceId) || '';
      formFrozenStart = normalizeTimestamp((opts && opts.ts) || '');
      formFrozenEnd = normalizeTimestamp((opts && opts.endTs) || '');
      formBaseEntries = cloneEntries(loaded.entries);
      resetPlanIds();
      lastPreviewSignature = '';
      formOvernightEndMode = 'today';
      formOvernightContext = null;
      // Backfilling a known past gap is always an "already happened" record;
      // a leaked plan-mode pref would force a future ts and silently fail to save.
      if (isHistoryDate() || formBackfill) formRecordMode = 'log';
      if (!formBackfill) {
        const overnight = overnightContinuationContext(loaded.entries, formTargetDate, {
          todayKey: todayStr(),
          nowTs: nowStr()
        });
        if (overnight.ok) formOvernightContext = overnight;
      }
    } else if (mode === 'edit') {
      deps.setSheetEditId(id);
      sheetTimeMounted = false;
      editBucket = safeBucket(bucketForTag((entry.tags || [])[0] || '', config));
      formBaseEntries = cloneEntries(loaded.entries);
      resetPlanIds();
      lastPreviewSignature = '';
      const context = intervalEditContext(formBaseEntries, id, { todayKey: todayStr(), nowTs: nowStr() });
      editEndMode = context.ok && context.canUseNow && (!context.next || entry.ongoing) ? 'now' : 'fixed';
      deps.render();
    } else if (mode === 'config') {
      // SPEC-007/D18：默认标签预览是一次性的——每次重开 config sheet 都清掉，
      // 只有显式点「添加本语言的默认标签」那一次才带着它重开。
      configDefaultsPreview = (opts && opts.defaultsPreview) || null;
    }
    const sheet = document.getElementById('form-sheet');
    const panel = sheet.querySelector('.form-sheet-panel');
    const ts = mode === 'edit'
      ? entry.ts
      : (opts && opts.ts) || (formOvernightContext && formOvernightContext.startTs)
        || (formRecordMode === 'plan' ? defaultPlanTimestamp() : deps.defaultFormTs(loaded.entries));
    const prevMode = sheet.hidden ? '' : (panel.dataset.mode || '');
    // 配置页 CAS 基线（v93）只在真正新开时刷新：“设为当前”/“添加默认标签”
    // 等局部动作会原地重渲整张 sheet（prevMode === 'config'），若这时也把基线刷成
    // 现读值，就会把另一标签页期间的写入当成自己的基线，保存时的并发预检失效。
    // 只有 prevMode !== 'config' （从「更多/高级」下钻新开）才重取基线；与下面抓取
    // 暂存的条件严格互补：要回填暂存（重渲染）就不动基线。必须在渲染用的
    // loadConfig() 之前。
    if (mode === 'config' && prevMode !== 'config') configRawAtOpen = configSnapshot.raw;
    // Quote input below is filled from this same snapshot, never a second read.
    if (mode === 'motto' && prevMode !== 'motto') quotesRawAtOpen = quoteSnapshot.raw;
    if (opts && opts.restore) {
      // 从返回栈恢复：这一层已经在关闭时弹出，别再压回去。
    } else if (prevMode === mode) {
      // 原地重渲染同一层（切主题/切语言/开关启动诊断/设为当前主线都走这条）：栈不动。
      // 少了这一条，每按一次开关就会往栈里压一层，返回时要按同样多次才出得来。
    } else if (SUB_MODES.includes(mode) && CONTAINER_MODES.includes(prevMode)) {
      sheetStack.push({ mode: prevMode, action: opener?.dataset.action });
    } else {
      // 新开一条路径（记一条/编辑/删除确认/直接开更多），旧的返回栈作废。
      sheetStack = [];
    }
    panel.dataset.mode = mode;
    // v43: 只有会召唤软键盘的表单（新建/编辑/标签设置）用定高高 sheet——内容从顶部流下、
    // 焦点控件滚到键盘上方，面板几何不随键盘变。不弹键盘的短 sheet（更多/说明/导入平移）
    // 保持内容自适应 bottom sheet，避免短菜单底部空一截。
    // motto 也召唤软键盘（单行 input），同走 v43 定高 tall 规则。
    panel.classList.toggle('tall', mode === 'new' || mode === 'edit' || mode === 'config' || mode === 'motto');
    if (mode === 'edit') panel.dataset.id = id;
    else delete panel.dataset.id;
    // v83 原则：标签设置的未保存编辑（改名/改桶/longOk/待删除/草稿行）全部等
    // 到「保存」才落库。但「设为当前」/「添加默认标签」等局部动作会原地重渲整张
    // sheet（prevMode === 'config'），若不先抓下再回填，那些编辑会被静默抹掉——这就是
    // 「保存暂存」要堵的丢失。新开（从「更多」下钻）时 prevMode !== 'config'，不抓。
    const preservedConfigEdits = mode === 'config' && prevMode === 'config'
      ? captureConfigEdits(panel) : null;
    panel.innerHTML = renderFormSheet({
      mode,
      docked: opts.docked,
      desktop: deps.desktopWidth.matches,
      entry,
      config,
      quotes: quoteSnapshot && quoteSnapshot.lib,
      entries: loaded.entries,
      importShiftHours: opts && opts.importShiftHours,
      importShiftHint: opts && opts.importShiftHint,
      importEarlyError: opts && opts.importEarlyError,
      targetDate: mode === 'new' ? formTargetDate : deps.state.selectedDate,
      isToday: (mode === 'new' ? formTargetDate : deps.state.selectedDate) === todayStr(),
      isHistoryDay: mode === 'new' ? formDateMode.kind === 'history' : isHistoryDate(deps.state.selectedDate),
      backfill: Boolean(opts && opts.backfill),
      backfillKind: formBackfillKind,
      bucket: mode === 'edit' ? editBucket : formBucket,
      defaultBucket: formBucket,
      recordMode: formRecordMode,
      recordModeLocked: mode === 'new' && Boolean(formDateMode && formDateMode.forcedMode),
      overnightContext: mode === 'new' ? formOvernightContext : null,
      overnightEndMode: formOvernightEndMode,
      planOutsideWindow: mode === 'edit' && Boolean(entry && entry.planned)
        && !validateTsForMode(entry.ts, { planned: true }).ok,
      isLegacyOrigin: (mode === 'more' || mode === 'backup' || mode === 'motto') && Boolean(deps.isLegacyOrigin && deps.isLegacyOrigin()),
      intervalContext: mode === 'edit'
        ? intervalEditContext(formBaseEntries, id, { todayKey: todayStr(), nowTs: nowStr() })
        : null,
      editEndMode,
      deletePlan: opts && opts.deletePlan,
      deleteEntry: opts && opts.deleteEntry,
      deleteStale: Boolean(opts && opts.deleteStale),
      defaultsPreview: configDefaultsPreview,
      resumeAnalytics: Boolean(analyticsReturn),
      analytics: mode === 'analytics' ? buildAnalyticsModel() : null
    });
    if (preservedConfigEdits) restoreConfigEdits(panel, preservedConfigEdits);
    // Establish live error regions before any later validation/write failure.
    // This covers new/edit/config/import sheets without duplicating templates.
    panel.querySelectorAll('.form-inline-error:not([data-role="delete-error"])').forEach(error => {
      error.setAttribute('role', 'alert');
      error.setAttribute('aria-atomic', 'true');
    });
    // v43: 面板几何恒定，开合键盘不再改 sheet 尺寸；lockBodyForSheet 锁滚动 + 起初
    // 写一次 --kb 供正文 scroll-padding。
    if (opts.docked) setDocked(sheet, panel, { records: recordSnapshot.raw, config: configSnapshot.raw });
    else lockBodyForSheet();
    sheet.hidden = false;
    if (!opts.docked) watchSheetClose(sheet);
    if (mode === 'backup' && window.__vvlog) {
      // P24 取证：真机开「备份与导入」时把分享按钮的自渲染状态打进 HUD——若这里报 hidden=false
      // disp=flex 而屏幕上没有，则页面外抑制实锤（cosmetic filter / VPN 过滤），代码侧已尽。
      // v84 起分享按钮在这一层，不在「更多」。
      const sb = panel.querySelector('#backup-send-btn');
      window.__vvlog(sb
        ? `backup: send-btn hidden=${sb.hasAttribute('hidden')} disp=${getComputedStyle(sb).display} navShare=${typeof navigator.share}`
        : 'backup: send-btn ABSENT');
    }
    if (mode === 'edit') {
      // R3：计划编辑（无 edit-time-section 包装，始终展开）照旧立即挂载；常规编辑
      // 折叠为触发行，点击才挂载（toggleEditStartTime / expandEditTimeSection）。
      const editSection = panel.querySelector('[data-role="edit-time-section"]');
      const editWheel = panel.querySelector('[data-role="edit-wheel"]');
      if (editWheel && !editSection) {
        const tsEl = panel.querySelector('[data-role="edit-ts"]');
        mountTimePicker(editWheel, ts, v => {
          tsEl.value = v;
        });
        sheetTimeMounted = true;
      } else {
        sheetTimeMounted = false;
      }
    } else if (mode === 'new') {
      if (formBackfill) {
        const cut = defaultCutRange(ts, formBackfillEnd, config);
        mountBackfillPickers(panel, cut.startTs, cut.endTs);
      }
      else {
        mountNewTimePicker(panel, ts);
        if (formOvernightContext) refreshOvernightPreview(panel);
      }
      const whatEl = panel.querySelector('#form-what');
      const ctagEl = panel.querySelector('#form-ctag');
      if (whatEl) whatEl.value = '';
      if (ctagEl) ctagEl.value = '';
      restoreNewDraft(panel);
      if (!opts.docked) deps.renderChrome();
    }
    if (mode === 'new' || mode === 'edit') paintNoTagHint(panel);
    if (mode === 'motto') paintQuotesCount(panel, quoteSnapshot.lib);
    autosizeTextareas(panel);
    if (opts.docked) return;
    trapFocus(sheet);
    requestAnimationFrame(() => {
      // 打开后延迟一帧聚焦面板，给读屏一个稳定的 dialog 起点；但这一帧到来前用户
      // 可能已经点进输入框、甚至正按保存。此时再无条件抢焦点，会在 pointerdown 与
      // click 之间换掉激活目标，让快速连续操作的第二次点击偶发消失。
      if (sheet.hidden || sheet.classList.contains('sheet-closing') || sheet.contains(document.activeElement)) return;
      panel.setAttribute('tabindex', '-1');
      panel.focus({ preventScroll: true });
    });
  }

  // v43: 面板不再随键盘缩放后，关闭无需再等键盘 settle（旧 P14/P16 的二次重排源于
  // 关闭时面板还在追踪键盘几何——现在几何恒定，关就是关）。blur 收键盘 → 同步关闭渲染。
  function teardownNow(run) {
    const active = document.activeElement;
    if (active && typeof active.blur === 'function') active.blur();
    run();
  }

  // v1.6.0（D32）：记录写入成功后（含自定义标签落库）关闭 sheet、重渲，再交给 app 判断
  // 这次是否让「已记录 N 天」跨过里程碑。计划保存不会新增记录日，不走这里。
  function closeAfterRecordWrite(close, beforeData) {
    const beforeCount = recordedDayCount(beforeData.entries);
    teardownNow(() => {
      close();
      deps.render();
      deps.celebrateMilestone(beforeCount, { afterSheetClose: true });
    });
  }

  function prefersReducedMotion() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  // R1：关闭时的最终收尾——真正隐藏 + 清空内容。既用于动画播完之后，也用于
  // reduced-motion/重入时的立即收尾，两条路径共享同一份清理逻辑。
  function finishSheetClose(sheet, panel) {
    sheet.hidden = true;
    sheet.classList.remove('sheet-closing', 'sheet-dragging', 'sheet-drag-dismiss');
    panel.style.removeProperty('transform');
    panel.style.removeProperty('transition');
    const backdrop = sheet.querySelector('.form-sheet-backdrop');
    if (backdrop) {
      backdrop.style.removeProperty('opacity');
      backdrop.style.removeProperty('transition');
    }
    sheetDismissDrag = null;
    panel.innerHTML = '';
    delete panel.dataset.id;
    delete panel.dataset.mode;
    deps.scheduleDayDock();
  }

  // R1：sheet 关闭改「class 驱动过渡 + transitionend 后置 hidden」，不再是旧版的
  // 瞬断——挂 .sheet-closing 让面板/遮罩过渡到 @starting-style 那套收起态，播完
  // （或 320ms 兜底，防止某些环境不派发 transitionend）再真正 hidden + 清空。
  // 若上一次关闭动画还没收尾就又被关一次（如 editConflictEntry 的「关了立刻重开」），
  // 先立即收尾旧的，不留悬空定时器/监听器。
  function animateSheetClose(sheet, panel) {
    if (sheetCloseCleanup) sheetCloseCleanup();
    sheet.classList.add('sheet-closing');
    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      panel.removeEventListener('transitionend', onEnd);
      sheetCloseCleanup = null;
      finishSheetClose(sheet, panel);
    };
    const onEnd = e => { if (e.target === panel && e.propertyName === 'transform') cleanup(); };
    panel.addEventListener('transitionend', onEnd);
    const timer = setTimeout(cleanup, 320);
    sheetCloseCleanup = cleanup;
  }

  const GHOST_CLICK_MS = 500;
  const GHOST_CLICK_PX = 30;

  // app.js 在 window 捕获阶段转发每次 pointerdown：记下最近一次指针按下的位置与类型。
  function notePointerDown(e) {
    lastPointer = { x: e.clientX, y: e.clientY, type: e.pointerType || 'mouse', t: performance.now() };
  }

  // 只有「刚由指针触发」的关闭才布防（1s 内有过 pointerdown）；Esc 等键盘关闭不布防。
  function armCloseClickGuard() {
    const now = performance.now();
    closeClickGuard = lastPointer && now - lastPointer.t <= 1000
      ? { x: lastPointer.x, y: lastPointer.y, until: now + GHOST_CLICK_MS }
      : null;
  }

  // app.js 在 window 捕获阶段对每次 click 询问；返回 true 时由它吞掉这一击。
  function isGhostClick(e) {
    const guard = closeClickGuard;
    if (!guard) return false;
    if (performance.now() > guard.until) {
      closeClickGuard = null;
      return false;
    }
    if (Math.hypot(e.clientX - guard.x, e.clientY - guard.y) > GHOST_CLICK_PX) return false;
    // 类型以这一击自己的 pointerdown 为准：WebKit 由触摸合成的 click 报 pointerType
    // 'mouse'、detail 1（实测），只有 pointerdown 如实报 'touch'。
    const type = (lastPointer && lastPointer.type) || e.pointerType || 'mouse';
    return e.detail >= 2 || type !== 'mouse';
  }

  function closeFormSheet(opts = {}) {
    closeWatcher?.destroy();
    closeWatcher = null;
    const restoreFocus = opts.restoreFocus !== false;
    const sheet = document.getElementById('form-sheet');
    const panel = sheet ? sheet.querySelector('.form-sheet-panel') : null;
    const wasOpen = Boolean(sheet && panel && !sheet.hidden && !sheet.classList.contains('sheet-closing'));
    const mode = wasOpen ? panel.dataset.mode || '' : '';
    // 必须在清空面板（减少动效时同步）与重置表单状态之前取草稿。
    if (wasOpen && mode === 'new' && !skipDraftCapture) keepNewDraft(panel);
    if (wasOpen && mode === 'new') dockContinuation = false;
    if (sheetTrapController) {
      sheetTrapController.abort();
      sheetTrapController = null;
    }
    if (wasOpen && isDocked()) {
      finishSheetClose(sheet, panel);
      setDocked(sheet, panel, null);
    } else if (wasOpen) {
      if (prefersReducedMotion()) finishSheetClose(sheet, panel);
      else animateSheetClose(sheet, panel);
      unlockBodyForSheet();
      armCloseClickGuard();
    }
    deps.setSheetEditId(null);
    sheetTimeMounted = false;
    formTargetDate = '';
    formDateMode = null;
    formBackfill = false;
    formBackfillEnd = '';
    formBackfillKind = 'fill';
    formSourceId = '';
    formFrozenStart = '';
    formFrozenEnd = '';
    formOvernightContext = null;
    formOvernightEndMode = 'today';
    formBaseEntries = [];
    formPlanIds = [];
    lastPreviewSignature = '';
    editEndMode = 'fixed';
    if (restoreFocus && sheetLastFocus) {
      // Opening edit already redraws the timeline. The original row reference
      // can be detached; resolve its replacement by data, not a user-built CSS
      // selector, and only restore it if that record still exists.
      const sourceId = sheetLastFocus.matches('.entry[data-id][tabindex]') ? sheetLastFocus.dataset.id : '';
      const target = document.contains(sheetLastFocus) ? sheetLastFocus
        : (sourceId && Array.from(document.querySelectorAll('.entry[data-id][tabindex]'))
          .find(el => el.dataset.id === sourceId));
      if (target) target.focus({ preventScroll: true });
    }
    sheetLastFocus = null;
    return mode;
  }

  function remountOpenSheetTimePickerIfNeeded() {
    const sheet = document.getElementById('form-sheet');
    const panel = sheet ? sheet.querySelector('.form-sheet-panel') : null;
    if (!sheet || !panel || sheet.hidden) return;
    const compact = useCompactTimePicker() ? '1' : '0';
    const mode = panel.dataset.mode || '';
    if (mode === 'new' && formBackfill) {
      const rangeMount = panel.querySelector('[data-role="backfill-range-mount"]');
      if (!rangeMount || rangeMount.dataset.pickerCompact === compact) return;
      mountBackfillPickers(panel, panel.querySelector('#form-ts').value, panel.querySelector('#form-end-ts').value);
      return;
    }
    if (mode === 'new') {
      const planRow = panel.querySelector('[data-role="plan-time-row"]');
      if (planRow && planRow.hidden) {
        const section = panel.querySelector('[data-role="start-time-section"]');
        if (section && section.hidden) return;
      }
    }
    if (mode === 'edit') {
      // R3：折叠中的常规编辑没有挂载任何 picker，跨断点/旋转屏幕时无需重挂。
      const editSection = panel.querySelector('[data-role="edit-time-section"]');
      if (editSection && editSection.hidden) return;
      const intervalStart = panel.querySelector('[data-role="edit-start-wheel"]');
      if (intervalStart) {
        if (intervalStart.dataset.pickerCompact === compact) return;
        mountEditIntervalPickers(panel);
        return;
      }
    }
    const mountEl = mode === 'edit'
      ? panel.querySelector('[data-role="edit-wheel"]')
      : getFormWheelMount(panel);
    if (!mountEl || mountEl.dataset.pickerCompact === compact) return;
    const tsEl = mode === 'edit'
      ? panel.querySelector('[data-role="edit-ts"]')
      : panel.querySelector('#form-ts');
    if (!tsEl) return;
    if (mode === 'new') {
      mountNewTimePicker(panel, tsEl.value);
      return;
    }
    mountTimePicker(mountEl, tsEl.value, v => { tsEl.value = v; });
  }

  function handleResponsiveResize() {
    clearTimeout(sheetResizeTimer);
    sheetResizeTimer = setTimeout(remountOpenSheetTimePickerIfNeeded, 120);
  }

  function closeForm() {
    if (sheetStack.length) {
      // 二级页返回上一层：先 blur 让键盘收起预测在旧 DOM 上跑完，再原地重渲染。
      const back = sheetStack.pop();
      const active = document.activeElement;
      if (active && typeof active.blur === 'function') active.blur();
      openFormSheet({ mode: back.mode, restore: true });
      if (back.action) Array.from(document.querySelectorAll('#form-sheet button[data-action]'))
        .find(btn => btn.dataset.action === back.action)?.focus({ preventScroll: true });
      return;
    }
    // Cancel/backdrop/Esc with the keyboard up had the same two-jump close as
    // the save paths (P14/P16); settle first, then tear down in one frame.
    teardownNow(() => {
      const mode = closeFormSheet();
      if (mode === 'edit') deps.render();
    });
  }

  function paintWhatSuggestions(panel, value) {
    const box = panel.querySelector('[data-role="what-suggest"]');
    if (!box) return;
    whatMatches = matchWhatSuggestions(whatIndex, value);
    box.innerHTML = renderWhatSuggestions(whatMatches);
    box.hidden = whatMatches.length === 0;
  }

  // 点联想：填入正文（最近一次的原文），并选回它上次的标签——只在该标签仍登记在
  // 标签设置里时；按 tagKey 找到登记桶，先切桶再点同名 chip，与手动操作同一条路径，
  // 归属提醒、预览刷新照旧。标签已不在设置里就只填正文，不替用户新建或改桶。
  function pickWhatSuggestion(el) {
    const panel = el.closest('.form-sheet-panel');
    const item = whatMatches[Number(el.dataset.index)];
    const whatEl = panel ? panel.querySelector('#form-what') : null;
    if (!panel || !item || !whatEl) return;
    whatEl.value = item.text;
    autosizeTextareas(panel);
    const bucket = item.tag ? configuredBucketForTag(item.tag, deps.loadConfig()) : '';
    if (bucket) {
      // 点联想＝用户亲手选了「这件事 + 它的标签」，此后改正文也不该被自动预选改回去。
      markTagChoice(panel, { tag: true });
      if (bucket !== formBucket) {
        const segBtn = panel.querySelector(`[data-role="form-bucket-seg"] button[data-bucket="${bucket}"]`);
        if (segBtn) pickBucket(segBtn);
      }
      const key = tagKey(item.tag);
      const chip = [...panel.querySelectorAll('#form-chips .chip[data-action="pick-form-tag"]')].find(c => tagKey(c.dataset.tag || '') === key);
      if (chip && !chip.classList.contains('sel')) pickTag(chip);
    }
    handleFormInput(whatEl);
    // 选定后收起：此刻再按新正文匹配只会冒出以它开头的更长事项，是噪音；继续打字会重新联想。
    whatMatches = [];
    const box = panel.querySelector('[data-role="what-suggest"]');
    if (box) { box.innerHTML = ''; box.hidden = true; }
    whatEl.focus({ preventScroll: true });
    const end = whatEl.value.length;
    whatEl.setSelectionRange(end, end);
  }

  // v1.14.0：正文改动后重算自动预选。只在新建表单、用户还没亲手定过标签时生效；
  // 换成别的匹配或不再匹配时，先撤回上一次自动预选（桶回到预选前），再套用新的。
  // 走 refreshFormTagArea 重画 chip，保存时读的 formTag 与界面上点亮的 chip 是同一个。
  function syncAutoTag(panel, value) {
    if (!panel || panel.dataset.mode !== 'new' || formTagManual) return;
    let match = autoTagForWhat(value, whatIndex, deps.loadConfig());
    if (match && formBucketManual && match.bucket !== formBucket) match = null;
    if (match && formAutoTag && match.tag === formAutoTag.tag && match.bucket === formAutoTag.bucket) {
      if (match.source !== formAutoTag.source) {
        formAutoTag.source = match.source;
        paintAutoTagNote(panel);
      }
      return;
    }
    if (!match && !formAutoTag) return;
    if (formAutoTag) {
      formBucket = formAutoTag.prevBucket;
      formTag = '';
    }
    formAutoTag = match ? { ...match, prevBucket: formBucket } : null;
    if (match) {
      formBucket = match.bucket;
      formTag = match.tag;
    }
    refreshFormTagArea(panel);
    paintAutoTagNote(panel);
  }

  function paintAutoTagNote(panel) {
    const note = panel ? panel.querySelector('[data-role="auto-tag-note"]') : null;
    if (!note) return;
    note.hidden = !formAutoTag;
    if (!formAutoTag) return;
    const { tag, bucket, source } = formAutoTag;
    note.dataset.b = bucket;
    const vars = { tag, bucket: BUCKETS[bucket] };
    note.querySelector('[data-role="auto-tag-text"]').textContent = source === 'tag'
      ? t('form.autoTagSame', vars)
      : t('form.autoTagHistory', vars);
    const btn = note.querySelector('[data-action="clear-auto-tag"]');
    btn.textContent = t('form.autoTagClear');
    btn.setAttribute('aria-label', t('form.autoTagClearAria', { tag }));
  }

  // 「不选」：撤回自动预选（桶回到预选前），并记为用户已表态——继续打字也不再自动选。
  // 按钮随提示一起隐藏，焦点交回正文框，免得掉到 body。
  function clearAutoTag(el) {
    const panel = el.closest('.form-sheet-panel');
    if (!panel || !formAutoTag) return;
    formBucket = formAutoTag.prevBucket;
    formTag = '';
    formAutoTag = null;
    formTagManual = true;
    refreshFormTagArea(panel);
    paintAutoTagNote(panel);
    if (formBackfill) refreshSplitPreview(panel);
    if (formOvernightContext) refreshOvernightPreview(panel);
    const whatEl = panel.querySelector('#form-what');
    if (whatEl) whatEl.focus({ preventScroll: true });
  }

  // 亲手选标签 / 切桶 / 敲自定义标签后：清掉自动预选的记账与提示（界面状态由调用方负责）。
  function markTagChoice(panel, { tag = false, bucket = false } = {}) {
    if (!panel || panel.dataset.mode !== 'new') return;
    if (tag) formTagManual = true;
    if (bucket) formBucketManual = true;
    formAutoTag = null;
    paintAutoTagNote(panel);
  }

  function newDraftKey() {
    if (formBackfill) return `fill|${formBackfillKind}|${formFrozenStart}|${formFrozenEnd}|${formSourceId}`;
    if (formOvernightContext) return `overnight|${formTargetDate}`;
    return `new|${formTargetDate}`;
  }

  function captureNewDraft(panel) {
    const whatEl = panel ? panel.querySelector('#form-what') : null;
    const ctagEl = panel ? panel.querySelector('#form-ctag') : null;
    const what = whatEl ? whatEl.value : '';
    const ctag = ctagEl ? ctagEl.value : '';
    if (!what.trim() && !ctag.trim() && !((isDocked() || dockContinuation) && (formTag || formBucketManual))) return null;
    return {
      key: newDraftKey(),
      at: Date.now(),
      what,
      ctag,
      tag: formTag,
      bucket: formBucket,
      auto: formAutoTag ? { ...formAutoTag } : null,
      tagManual: formTagManual,
      bucketManual: formBucketManual
    };
  }

  // 关掉的是空表单：只清掉**同一种**表单的旧草稿（用户把恢复的内容删光了再关），
  // 别的入口留下的草稿不动。
  function keepNewDraft(panel) {
    const draft = captureNewDraft(panel);
    if (draft) newDraft = draft;
    else if (newDraft && newDraft.key === newDraftKey()) newDraft = null;
  }

  function restoreNewDraft(panel) {
    const draft = newDraft;
    if (!draft || draft.key !== newDraftKey()) return;
    newDraft = null;
    if (Date.now() - draft.at > DRAFT_MAX_MS) return;
    const whatEl = panel.querySelector('#form-what');
    const ctagEl = panel.querySelector('#form-ctag');
    if (!whatEl) return;
    const config = deps.loadConfig();
    whatEl.value = draft.what;
    if (ctagEl) ctagEl.value = draft.ctag;
    // 草稿留下后标签可能已在设置里被删：只填正文，不替用户复活它。
    const tagOk = Boolean(draft.tag && configuredBucketForTag(draft.tag, config));
    formTag = tagOk ? draft.tag : '';
    formBucket = safeBucket(draft.bucket);
    formAutoTag = tagOk && draft.auto ? { ...draft.auto } : null;
    formTagManual = Boolean(draft.tagManual);
    formBucketManual = Boolean(draft.bucketManual);
    refreshFormTagArea(panel);
    const chipWrap = panel.querySelector('#form-chips');
    if (chipWrap && draft.ctag.trim()) chipWrap.innerHTML = renderTagPicker('form', draft.ctag.trim(), config, formBucket);
    paintAutoTagNote(panel);
    const note = panel.querySelector('[data-role="draft-note"]');
    if (note) note.hidden = false;
    if (formBackfill) refreshSplitPreview(panel);
    if (formOvernightContext) refreshOvernightPreview(panel);
  }

  // 「清空」：丢掉恢复的草稿，表单回到刚打开的样子（桶回默认），焦点回正文。
  function discardDraft(el) {
    const panel = el.closest('.form-sheet-panel');
    if (!panel) return;
    const whatEl = panel.querySelector('#form-what');
    const ctagEl = panel.querySelector('#form-ctag');
    if (whatEl) {
      whatEl.value = '';
      clearWhatError(whatEl);
    }
    if (ctagEl) ctagEl.value = '';
    formTag = '';
    formBucket = formDefaultBucket;
    formAutoTag = null;
    formTagManual = false;
    formBucketManual = false;
    newDraft = null;
    paintWhatSuggestions(panel, '');
    refreshFormTagArea(panel);
    paintAutoTagNote(panel);
    const note = panel.querySelector('[data-role="draft-note"]');
    if (note) note.hidden = true;
    autosizeTextareas(panel);
    if (formBackfill) refreshSplitPreview(panel);
    if (formOvernightContext) refreshOvernightPreview(panel);
    if (whatEl) whatEl.focus({ preventScroll: true });
  }

  // v1.15.0：标签区「没选标签」提示。写了正文、却既没点 chip 也没填自定义标签时，这条会
  // 记成保留标签「未知」并计入未记录——只提示、不拦保存。新建与编辑共用。
  function paintNoTagHint(panel) {
    const hint = panel ? panel.querySelector('[data-role="no-tag-hint"]') : null;
    if (!hint) return;
    const isEdit = panel.dataset.mode === 'edit';
    const whatEl = panel.querySelector(isEdit ? '[data-role="edit-what"]' : '#form-what');
    const tag = selectedTag(panel, isEdit ? 'edit' : 'form');
    const show = Boolean(whatEl && whatEl.value.trim()) && (!tag || tag === RESERVED_UNKNOWN_TAG);
    hint.hidden = !show;
    if (show) hint.textContent = t('form.noTagHint', { unknown: t('tag.unknown'), bucket: BUCKETS.unrecorded });
  }

  // v1.15.0：新建记录（含计划、补录/切分、过夜续记）写入成功后的统一收尾：关表单时不再
  // 捕获草稿（保存了就不是草稿）。计划不新增记录日，沿用不庆祝里程碑的旧收尾。
  // v1.15.1 维护者要求去掉新建撤销：这里不再给撤销横幅，撤销窗口只属于删除。
  function closeAfterNewWrite(beforeData, { plan = false } = {}) {
    const fromDock = isDocked();
    const close = () => {
      skipDraftCapture = true;
      try {
        closeForm();
      } finally {
        skipDraftCapture = false;
      }
    };
    if (plan) teardownNow(() => { close(); deps.render(); });
    else closeAfterRecordWrite(close, beforeData);
    if (fromDock) queueMicrotask(() => {
      if (isDocked() && document.activeElement === document.body) {
        document.getElementById('form-what').focus({ preventScroll: true });
      }
    });
  }

  // 整层关闭：丢掉二级页返回栈再关。v1.9.0 从时间分析的事项排行跳到某天时用——
  // 普通 closeForm 会沿栈回到「更多」，主视图虽已切到那天却仍被面板盖住。
  function closeAllForms() {
    sheetStack = [];
    closeForm();
  }

  function registerSheetDismissGesture() {
    const sheet = document.getElementById('form-sheet');
    if (!sheet) return;
    const resetInlineDrag = panel => {
      const backdrop = sheet.querySelector('.form-sheet-backdrop');
      sheet.classList.remove('sheet-dragging');
      panel.style.transform = 'translateY(0)';
      if (backdrop) backdrop.style.opacity = '1';
      const cleanup = () => {
        panel.removeEventListener('transitionend', cleanup);
        panel.style.removeProperty('transform');
        if (backdrop) backdrop.style.removeProperty('opacity');
      };
      if (prefersReducedMotion()) cleanup();
      else panel.addEventListener('transitionend', cleanup);
    };
    sheet.addEventListener('pointerdown', event => {
      const panel = event.target.closest('.form-sheet-panel');
      // v84：备份/高级二级页与「更多」同为短 sheet，抓手下拉关闭一视同仁（它们
      // 关闭时回到上一层，正是下拉手势的自然语义）。
      if (!panel || !['more', 'backup', 'advanced'].includes(panel.dataset.mode) || window.innerWidth >= 720) return;
      const grabber = panel.querySelector('.sh-grab');
      const hit = grabber && grabber.getBoundingClientRect();
      if (event.pointerType === 'mouse' || !hit
        || event.clientX < hit.left || event.clientX > hit.right
        || event.clientY < hit.top || event.clientY > hit.bottom) return;
      sheetDismissDrag = {
        panel,
        pointerId: event.pointerId,
        startY: event.clientY,
        lastY: event.clientY,
        lastAt: performance.now(),
        velocity: 0,
        dy: 0
      };
      sheet.classList.add('sheet-dragging');
      try { panel.setPointerCapture?.(event.pointerId); } catch {}
    });
    sheet.addEventListener('pointermove', event => {
      const drag = sheetDismissDrag;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const now = performance.now();
      const dy = Math.max(0, event.clientY - drag.startY);
      const elapsed = Math.max(1, now - drag.lastAt);
      drag.velocity = (event.clientY - drag.lastY) / elapsed;
      drag.lastY = event.clientY;
      drag.lastAt = now;
      drag.dy = dy;
      drag.panel.style.transform = `translateY(${dy}px)`;
      const backdrop = sheet.querySelector('.form-sheet-backdrop');
      if (backdrop) backdrop.style.opacity = String(Math.max(0, 1 - dy / 240));
      event.preventDefault();
    });
    const finish = event => {
      const drag = sheetDismissDrag;
      if (!drag || drag.pointerId !== event.pointerId) return;
      sheetDismissDrag = null;
      try { drag.panel.releasePointerCapture?.(event.pointerId); } catch {}
      const dismiss = drag.dy >= 72 || (drag.dy >= 24 && drag.velocity > 0.55);
      if (!dismiss) {
        resetInlineDrag(drag.panel);
        return;
      }
      sheet.classList.remove('sheet-dragging');
      sheet.classList.add('sheet-drag-dismiss');
      drag.panel.style.removeProperty('transform');
      const backdrop = sheet.querySelector('.form-sheet-backdrop');
      if (backdrop) backdrop.style.removeProperty('opacity');
      deps.cancelCurrentSheet();
    };
    sheet.addEventListener('pointerup', finish);
    sheet.addEventListener('pointercancel', finish);
  }

  function openForm() {
    openFormSheet({ mode: 'new' });
  }

  function openMoreSheet(opts = {}) {
    openFormSheet({ mode: 'more', ...opts });
  }

  function openBackupSheet() {
    openFormSheet({ mode: 'backup' });
  }

  function openAdvancedSheet() {
    openFormSheet({ mode: 'advanced' });
  }

  // v1.3.0 拨号盘分析；v1.8.4 起锚定打开时主视图所看的日期（未来退回今天），见 openAnalyticsSheet。
  // 模型全由 stats.js 纯逻辑算出，config 由这里注入（模块边界不变）。
  // v1.9.0「全部」：从第一条真实记录到今天，不做对比、趋势与常态，只看总量、事项与累计。
  function analyticsRange(entries, now) {
    if (analyticsView === 'all') {
      const range = historyRange(entries, now);
      if (range) return range;
      const today = periodRange('day', todayStr());
      return today;
    }
    return periodRange(analyticsView, analyticsAnchor || todayStr());
  }

  function buildAnalyticsModel() {
    const entries = deps.load().entries;
    const config = deps.loadConfig();
    const view = analyticsView;
    const dateKey = analyticsAnchor || todayStr();
    const now = new Date();
    const isAll = view === 'all';
    const cur = analyticsRange(entries, now);
    let cmp;
    if (isAll) {
      const totals = summarizeEntries(entries, cur.start, cur.end, { config, now });
      const cov = periodCoverage(entries, cur.start, now < cur.end ? now : cur.end);
      const zero = { job: 0, maintain: 0, leak: 0, unrecorded: 0 };
      cmp = { current: totals, coverage: { current: cov }, comparable: false, deltaByBucket: zero, deltaByTag: new Map() };
    } else {
      cmp = comparePeriods(entries, view, dateKey, { config, now });
    }
    const total = cmp.current.job + cmp.current.maintain + cmp.current.leak + cmp.current.unrecorded;

    const tagMap = tagMinutes(entries, cur.start, cur.end, { config });
    const tags = [...tagMap.entries()]
      .filter(([, mins]) => mins > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, ANALYTICS_TAG_LIMIT)
      .map(([name, mins]) => ({ name, mins, bucket: bucketForTag(name, config) }));

    // 选中的键失效（如切了区间后该标签不再出现）→ 回默认主线。
    const validKeys = new Set([...BUCKET_ORDER.map(b => 'b:' + b), ...tags.map(tg => 't:' + tg.name)]);
    if (!validKeys.has(analyticsSelectedKey)) analyticsSelectedKey = ANALYTICS_DEFAULT_KEY;

    const deltaByTag = {};
    cmp.deltaByTag.forEach((v, k) => { deltaByTag[k] = v; });

    const selectedBucket = analyticsSelectedKey.startsWith('b:') ? analyticsSelectedKey.slice(2) : '';
    const selectedTag = analyticsSelectedKey.startsWith('t:') ? analyticsSelectedKey.slice(2) : '';

    // 趋势与常态（v1.9.0 起桶和标签都有）：范围跟随选中的键。「全部」没有同类周期可比，
    // 改给累计：这个桶/标签首次、最近出现在哪天，一共出现过几天。
    const trendScope = selectedBucket ? { bucket: selectedBucket } : { tag: selectedTag };
    const trend = isAll ? null : periodTrend(entries, view, dateKey, { config, now, ...trendScope });
    const baseline = isAll ? null : periodBaseline(entries, view, dateKey, { config, now, ...trendScope });
    const activity = isAll && selectedBucket !== 'unrecorded'
      ? scopeActivity(entries, cur.start, cur.end, { config, now, ...trendScope })
      : null;

    return {
      view,
      periodLabel: isAll
        ? t('analytics.allLabel', { date: periodLabel('day', localDateKey(cur.start)) })
        : periodLabel(view, dateKey),
      total,
      buckets: {
        job: cmp.current.job,
        maintain: cmp.current.maintain,
        leak: cmp.current.leak,
        unrecorded: cmp.current.unrecorded
      },
      coverage: { logged: cmp.coverage.current.loggedDays, days: cmp.coverage.current.days },
      comparable: cmp.comparable,
      deltaByBucket: cmp.deltaByBucket,
      deltaByTag,
      tags,
      trend,
      baseline,
      activity,
      selectedKey: analyticsSelectedKey,
      defaultKey: ANALYTICS_DEFAULT_KEY,
      page: analyticsPage,
      ...buildAnalyticsItemsModel(entries, config, cur, now)
    };
  }

  // 事项排行这一块的模型：有关键词时跨全部桶按正文筛选；否则跟随选中的键，未记录桶
  // 没有事项。单独成函数是为了输入关键词时只算排行，不重算对比、趋势与常态。
  function buildAnalyticsItemsModel(entries = deps.load().entries, config = deps.loadConfig(), cur = null, now = new Date()) {
    if (!cur) cur = analyticsRange(entries, now);
    const query = analyticsQuery.trim();
    const selectedBucket = analyticsSelectedKey.startsWith('b:') ? analyticsSelectedKey.slice(2) : '';
    const selectedTag = analyticsSelectedKey.startsWith('t:') ? analyticsSelectedKey.slice(2) : '';
    let itemsScopeKind = selectedBucket ? 'bucket' : 'tag';
    let items = [];
    if (query) items = itemRanking(entries, cur.start, cur.end, { config, now, query });
    else if (selectedBucket === 'unrecorded') itemsScopeKind = 'none';
    else if (selectedBucket) items = itemRanking(entries, cur.start, cur.end, { config, now, bucket: selectedBucket });
    else items = itemRanking(entries, cur.start, cur.end, { config, now, tag: selectedTag });
    if (analyticsOpenItemKey && !items.some(item => item.key === analyticsOpenItemKey)) analyticsOpenItemKey = '';
    return {
      items,
      itemsQuery: query,
      itemsScopeKind,
      itemsScopeName: selectedBucket ? (BUCKETS[selectedBucket] || '') : `#${selectedTag}`,
      itemsExpanded: analyticsItemsExpanded,
      openItemKey: analyticsOpenItemKey
    };
  }

  // 从排行查看某天，下一次从「更多」返回时才沿用这次分析。普通打开仍跟主视图。
  // 只保留内存中的定位依据，搜索词、列表和位置都不写入偏好或启动快照。
  function setAnalyticsReturn(el) {
    analyticsReturn = el ? {
      date: el.dataset.date,
      label: el.getAttribute('aria-label'),
      offset: el.getBoundingClientRect().top - el.closest('.analytics-body').getBoundingClientRect().top
    } : null;
  }

  function openAnalyticsSheet() {
    if (analyticsReturn) {
      const point = analyticsReturn;
      analyticsReturn = null;
      openFormSheet({ mode: 'analytics' });
      const body = document.querySelector('#form-sheet .analytics-body');
      const source = Array.from(body.querySelectorAll('[data-action="drill"]'))
        .find(el => el.dataset.date === point.date && el.getAttribute('aria-label') === point.label);
      if (source) {
        const rect = source.getBoundingClientRect();
        const top = Math.max(0, Math.min(point.offset, body.clientHeight - rect.height));
        body.scrollTop += rect.top - body.getBoundingClientRect().top - top;
        source.focus({ preventScroll: true });
      }
      return;
    }
    // 粒度跟主视图：周/月/年原样沿用，天视图没有对应的分析粒度，仍从周开始。
    const mainView = deps.state.view;
    analyticsView = mainView === 'month' || mainView === 'year' ? mainView : 'week';
    // 未来的周期还没有已发生的记录可分析：所看日期晚于今天时锚到今天。
    const today = todayStr();
    const selected = deps.state.selectedDate || today;
    analyticsAnchor = selected > today ? today : selected;
    analyticsQuery = '';
    analyticsItemsExpanded = false;
    analyticsOpenItemKey = '';
    analyticsSelectedKey = ANALYTICS_DEFAULT_KEY;
    analyticsPage = 0;
    openFormSheet({ mode: 'analytics' });
  }

  // 只重渲 [data-role=analytics-content]，不重开 sheet（避免焦点跳、不动返回栈）。
  function refreshAnalytics() {
    const panel = document.querySelector('#form-sheet .form-sheet-panel');
    if (!panel || panel.dataset.mode !== 'analytics') return;
    const holder = panel.querySelector('[data-role="analytics-content"]');
    if (holder) holder.innerHTML = renderAnalyticsContent(buildAnalyticsModel());
  }

  function analyticsSetPeriod(view) {
    if (view !== 'week' && view !== 'month' && view !== 'year' && view !== 'all') return;
    if (view === analyticsView) return;
    analyticsView = view;
    analyticsSelectedKey = ANALYTICS_DEFAULT_KEY;
    analyticsPage = 0;
    analyticsItemsExpanded = false;
    analyticsOpenItemKey = '';
    refreshAnalytics();
  }

  function analyticsPickKey(key) {
    if (!key) return;
    // 再点选中项 → 回默认主线（与原型同）。
    analyticsSelectedKey = key === analyticsSelectedKey ? ANALYTICS_DEFAULT_KEY : key;
    analyticsItemsExpanded = false;
    analyticsOpenItemKey = '';
    refreshAnalytics();
  }

  function analyticsGoPage(page) {
    const n = Number(page);
    if (!Number.isFinite(n) || n < 0) return;
    if (n === analyticsPage) return;
    analyticsPage = n;
    analyticsSelectedKey = ANALYTICS_DEFAULT_KEY;
    refreshAnalytics();
  }

  // 只重渲事项列表：关键词输入时调用，输入框本身不动，焦点与光标位置保留。
  function refreshAnalyticsItems() {
    const panel = document.querySelector('#form-sheet .form-sheet-panel');
    if (!panel || panel.dataset.mode !== 'analytics') return;
    const holder = panel.querySelector('[data-role="an-items-list"]');
    if (holder) holder.innerHTML = renderAnalyticsItemsList(buildAnalyticsItemsModel());
  }

  function analyticsSetQuery(value) {
    const next = String(value || '');
    if (next === analyticsQuery) return;
    analyticsQuery = next;
    analyticsItemsExpanded = false;
    analyticsOpenItemKey = '';
    refreshAnalyticsItems();
  }

  function analyticsToggleItems() {
    analyticsItemsExpanded = !analyticsItemsExpanded;
    refreshAnalyticsItems();
  }

  // 点开 / 收起某个多次出现的事项。index 是它在当前排行里的位置（键里含不可放进
  // HTML 属性的分隔符，故不直接放键）；重渲后把焦点还给同一行。
  function analyticsToggleItem(index) {
    const n = Number(index);
    const model = buildAnalyticsItemsModel();
    const item = Number.isInteger(n) ? model.items[n] : null;
    if (!item) return;
    analyticsOpenItemKey = analyticsOpenItemKey === item.key ? '' : item.key;
    refreshAnalyticsItems();
    const row = document.querySelector(`#form-sheet [data-action="analytics-item"][data-index="${n}"]`);
    if (row) row.focus({ preventScroll: true });
  }

  // 本期摘要（「复制本期摘要」键）：本期四桶占比 + Top 标签，纯文本 markdown。
  function copyAnalyticsSummary() {
    const text = analyticsSummaryText(buildAnalyticsModel());
    const done = ok => showAnalyticsCopyStatus(ok ? t('analytics.copied') : t('analytics.copyFailed'));
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(() => done(true)).catch(() => done(legacyAnalyticsCopy(text)));
    } else {
      done(legacyAnalyticsCopy(text));
    }
  }

  // 旧路径要把焦点借给临时 textarea；用完还给原按钮，否则键盘用户的焦点掉到 body、
  // 跑出 sheet 的焦点圈。
  function legacyAnalyticsCopy(text) {
    const prev = document.activeElement;
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    document.body.removeChild(ta);
    if (prev && prev.isConnected && typeof prev.focus === 'function') prev.focus();
    return ok;
  }

  // v1.15.6：按钮在可刷新区里，复制后换周期/选键会整块重建——反馈与复位都现查节点，
  // 不持有旧节点；连点只留最后一次的定时器。按钮文字是看得见的反馈，status 给读屏。
  let analyticsCopyTimer = 0;
  function showAnalyticsCopyStatus(text) {
    const panel = document.querySelector('#form-sheet .form-sheet-panel');
    if (!panel || panel.dataset.mode !== 'analytics') return;
    const label = panel.querySelector('[data-role="an-call-label"]');
    const status = panel.querySelector('[data-role="an-copy-status"]');
    if (label) label.textContent = text;
    if (status) status.textContent = text;
    clearTimeout(analyticsCopyTimer);
    analyticsCopyTimer = setTimeout(() => {
      const current = document.querySelector('#form-sheet .form-sheet-panel[data-mode="analytics"]');
      if (!current) return;
      const l = current.querySelector('[data-role="an-call-label"]');
      const st = current.querySelector('[data-role="an-copy-status"]');
      if (l) l.textContent = t('analytics.call');
      if (st) st.textContent = '';
    }, 2200);
  }

  function analyticsSummaryText(model) {
    const fmtPct = n => formatPercent(n, model.total);
    const lines = [
      t('analytics.summaryTitle', { period: model.periodLabel }),
      '',
      t('analytics.summaryCoverage', { fraction: coverageDaysLabel(model.coverage.logged, model.coverage.days) }),
      t('analytics.summaryTotal', { total: fmtPlainMins(model.total) }),
      '',
      t('analytics.summaryBucketHead')
    ];
    BUCKET_ORDER.forEach(bucket => {
      lines.push(t('analytics.summaryBucketRow', {
        name: BUCKETS[bucket],
        dur: fmtPlainMins(model.buckets[bucket] || 0),
        pct: fmtPct(model.buckets[bucket] || 0)
      }));
    });
    if (model.tags.length) {
      lines.push('', t('analytics.summaryTagHead'));
      model.tags.forEach(tag => {
        lines.push(t('analytics.summaryTagRow', {
          name: tag.name,
          bucket: BUCKETS[tag.bucket] || BUCKETS.job,
          dur: fmtPlainMins(tag.mins)
        }));
      });
    }
    // v1.9.0：附上当前范围（选中的键或关键词）的事项排行前 10，给 AI 复盘更细的素材。
    if (model.items.length) {
      const scope = model.itemsQuery ? t('analytics.summaryItemsQuery', { q: model.itemsQuery }) : model.itemsScopeName;
      lines.push('', t('analytics.summaryItemsHead', { scope }));
      model.items.slice(0, 10).forEach(item => {
        lines.push(t('analytics.summaryItemRow', {
          text: item.text || t('analytics.itemNoText'),
          tag: item.tag,
          dur: fmtPlainMins(item.mins),
          times: item.count > 1 ? ` ${t('analytics.itemCount', { n: item.count })}` : ''
        }));
      });
    }
    lines.push('');
    return lines.join('\n');
  }

  function toggleLongReview() {
    const panel = document.querySelector('#form-sheet .form-sheet-panel');
    const snapshot = checkedSheetSnapshot(deps.loadConfigSnapshotChecked, panel, 'advanced-error');
    if (!snapshot) return;
    const { config, raw } = snapshot;
    if (config.longReview === true) delete config.longReview;
    else config.longReview = true;
    const write = deps.saveConfigChecked(config, raw);
    if (!write.ok) {
      showInlineError(panel, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('config.quota')), 'advanced-error');
      return;
    }
    deps.render();
    openFormSheet({ mode: 'advanced' });
  }

  function openEditSheet(id) {
    openFormSheet({ mode: 'edit', id });
  }

  function closeEditSheet(opts = {}) {
    return closeFormSheet({ restoreFocus: opts.restoreFocus !== false });
  }

  function startEdit(id) {
    openEditSheet(id);
  }

  function cancelEdit() {
    teardownNow(() => {
      const changed = Boolean(deps.getSheetEditId() || getSheetMode() === 'edit');
      closeEditSheet();
      if (changed) deps.render();
    });
  }

  function pickTag(el) {
    const panel = el.closest('.form-sheet-panel');
    if (!panel) return;
    markTagChoice(panel, { tag: true });
    // 本栏只列当前归类。原位更新保留键盘焦点，取消同名标签也要清掉优先写入的自定义值。
    const select = !el.classList.contains('sel');
    const root = panel.querySelector('#form-chips, [data-role="edit-chips"]');
    root.querySelector('.chip-draft')?.remove();
    root.querySelectorAll('.chip').forEach(chip => {
      const selected = select && chip === el;
      chip.classList.toggle('sel', selected);
      chip.setAttribute('aria-pressed', String(selected));
    });
    if (panel.dataset.mode === 'new') formTag = select ? el.dataset.tag : '';
    panel.querySelector('#form-ctag, [data-role="edit-custom-tag"]').value = '';
    paintTagHint(panel);
    if (panel.dataset.mode === 'edit') refreshEditPreview(panel);
    else if (formBackfill) refreshSplitPreview(panel);
    else if (formOvernightContext) refreshOvernightPreview(panel);
  }

  function pickBucket(el) {
    // 重按当前归类不应丢失已经选好或正在输入的标签。
    const panel = el.closest('.form-sheet-panel');
    if (el.getAttribute('aria-pressed') === 'true') {
      if (panel?.dataset.mode === 'new') {
        formBucketManual = true;
        if (formAutoTag) formAutoTag.prevBucket = formBucket;
      }
      return;
    }
    const bucket = el.dataset.bucket || 'job';
    markTagChoice(panel, { bucket: true });
    if (panel && panel.dataset.mode === 'edit') editBucket = bucket;
    else formBucket = bucket;
    formTag = '';
    if (panel) {
      const chipRoot = panel.querySelector('#form-chips, [data-role="edit-chips"]');
      if (chipRoot) {
        chipRoot.innerHTML = renderTagPicker(
          panel.dataset.mode === 'edit' ? 'edit' : 'form',
          '',
          deps.loadConfig(),
          bucket
        );
      }
      const seg = el.closest('[data-role="form-bucket-seg"], [data-role="edit-bucket-seg"]');
      if (seg) seg.querySelectorAll('button').forEach(btn => {
        const selected = btn.dataset.bucket === bucket;
        btn.classList.toggle('active', selected);
        btn.setAttribute('aria-pressed', String(selected));
      });
      const custom = panel.querySelector('#form-ctag, [data-role="edit-custom-tag"]');
      if (custom) custom.value = '';
      paintTagHint(panel);
      paintTagSuggestions(panel);
    }
    if (panel && panel.dataset.mode === 'edit') refreshEditPreview(panel);
    if (panel && panel.dataset.mode === 'new' && formBackfill) refreshSplitPreview(panel);
    if (panel && panel.dataset.mode === 'new' && formOvernightContext) refreshOvernightPreview(panel);
  }

  function pickRecordMode(el) {
    const panel = el.closest('.form-sheet-panel');
    if (!formDateMode || formDateMode.kind !== 'today' || formOvernightContext) return;
    formRecordMode = el.dataset.mode === 'plan' ? 'plan' : 'log';
    saveRecordModePref(formRecordMode);
    if (!panel) return;
    const logRow = panel.querySelector('[data-role="log-time-row"]');
    const planRow = panel.querySelector('[data-role="plan-time-row"]');
    const startSection = panel.querySelector('[data-role="start-time-section"]');
    if (logRow) {
      logRow.hidden = formRecordMode === 'plan';
      logRow.querySelector('[data-action="toggle-start-time"]')?.setAttribute('aria-expanded', 'false');
    }
    if (planRow) planRow.hidden = formRecordMode !== 'plan';
    if (startSection) startSection.hidden = true;
    panel.querySelectorAll('[data-role="record-mode-seg"] button').forEach(btn => {
      const selected = btn.dataset.mode === formRecordMode;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    const title = panel.querySelector('#form-sheet-title');
    const what = panel.querySelector('.form-sheet-what');
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(formTargetDate || '');
    const daySummary = m ? t('form.daySummary', { m: Number(m[2]), d: Number(m[3]) }) : t('form.thisDay');
    if (title) title.textContent = formRecordMode === 'plan' ? t('form.titlePlan', { day: daySummary }) : t('form.titleLog', { when: formTargetDate === todayStr() ? t('form.whenJustNow') : t('form.whenBackfill') });
    if (what) {
      what.textContent = formRecordMode === 'plan' ? t('form.hintPlan') : (formTargetDate === todayStr() ? t('form.hintToday') : t('form.hintOtherDay'));
      // v1.15.5：与 ui.js renderFormSheet 的 hideLede 同一规则——今天已发生不显示说明行。
      what.hidden = formRecordMode !== 'plan' && formTargetDate === todayStr();
    }
    const whatLabel = panel.querySelector('[data-role="what-label"]');
    if (whatLabel) whatLabel.textContent = formRecordMode === 'plan' ? t('form.whatLabelPlan') : t('form.whatLabelLog');
    const whatInput = panel.querySelector('#form-what');
    if (whatInput) whatInput.setAttribute('placeholder', formRecordMode === 'plan' ? t('form.whatPlaceholderPlan') : t('form.whatPlaceholderLog'));
    const tsEl = panel.querySelector('#form-ts');
    if (tsEl) {
      tsEl.value = formRecordMode === 'plan' ? defaultPlanTimestamp() : deps.defaultFormTs();
      mountNewTimePicker(panel, tsEl.value);
    }
    deps.renderChrome();
  }

  function pickOvernightEndMode(el) {
    const panel = el.closest('.form-sheet-panel');
    if (!panel || !formOvernightContext) return;
    const mode = el.dataset.mode === 'day-end' ? 'day-end' : 'today';
    const startTs = normalizeTimestamp((panel.querySelector('#form-ts') || {}).value);
    if (mode === 'day-end' && (!startTs || startTs >= formOvernightContext.midnightTs)) return;
    formOvernightEndMode = mode;
    const input = panel.querySelector('[data-role="overnight-end-mode"]');
    if (input) input.value = mode;
    refreshOvernightPreview(panel);
  }

  function clearInlineError(scope, role = 'conflict-error') {
    const err = scope ? scope.querySelector(`[data-role="${role}"]`) : null;
    if (!err) return;
    err.hidden = true;
    err.innerHTML = '';
  }

  // v84：`focusEl` 是「出问题的那一行」。标签设置的错误条挂在正文**末尾**，只把错误条
  // 滚进视野等于把用户甩到整页最底部，离出错的行十万八千里（维护者真机反馈）。给了
  // 目标就滚目标并聚焦它，错误文案照旧显示——它是同一屏里的说明，不是导航目标。
  function showInlineError(scope, message, role = 'conflict-error', focusEl = null) {
    const err = scope ? scope.querySelector(`[data-role="${role}"]`) : null;
    if (!err) return;
    err.textContent = String(message || '');
    err.hidden = false;
    err.scrollTop = 0;
    // ④ A blocked ✓ must give feedback the user can actually see; the panel body
    // scrolls and the iOS keyboard can hide the lower half, so pull it into view.
    const target = focusEl || err;
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
    if (focusEl && typeof focusEl.focus === 'function') focusEl.focus({ preventScroll: true });
  }

  // Fail explicitly before source/preview/revision branches. No fallback data
  // is returned, and no form state or undo deadline is advanced on a failed read.
  function checkedSheetSnapshot(reader, scope = null, role = 'conflict-error') {
    const snapshot = reader();
    if (snapshot.ok) return snapshot;
    const message = snapshot.message || t('toast.writeQuota');
    if (scope && scope.querySelector(`[data-role="${role}"]`)) showInlineError(scope, message, role);
    else deps.showInfoToast(message);
    return null;
  }

  function checkedConfigAtOpen(panel) {
    const snapshot = checkedSheetSnapshot(deps.loadConfigSnapshotChecked, panel, 'config-error');
    if (!snapshot) return null;
    if (snapshot.raw !== configRawAtOpen) {
      showInlineError(panel, t('config.changedElsewhere'), 'config-error');
      return null;
    }
    return snapshot;
  }

  function showConflictError(scope, conflict, ts, plusAction) {
    const err = scope ? scope.querySelector('[data-role="conflict-error"]') : null;
    if (!err) return;
    err.replaceChildren();
    const what = String(conflict && conflict.what || t('txn.deleteEmptyWhat')).replace(/\s+/g, ' ').slice(0, 36);
    err.append(document.createTextNode(t('form.conflictSameMoment', { what })));
    const edit = document.createElement('button');
    edit.className = 'mini-btn';
    edit.type = 'button';
    edit.dataset.action = 'edit-conflict-entry';
    edit.dataset.id = String(conflict && conflict.id || '');
    edit.textContent = t('form.conflictEdit');
    const plus = document.createElement('button');
    plus.className = 'mini-btn';
    plus.type = 'button';
    plus.dataset.action = plusAction;
    plus.dataset.ts = ts;
    plus.textContent = t('form.conflictPlusOne');
    err.append(edit, plus);
    err.hidden = false;
    if (typeof err.scrollIntoView === 'function') err.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }

  function useConflictPlusMinute(el) {
    const panel = el.closest('.form-sheet-panel');
    const mode = panel && panel.dataset.mode;
    const nextTs = addOneMinute(el.dataset.ts || '');
    const input = mode === 'edit' ? panel.querySelector('[data-role="edit-ts"]') : panel.querySelector('#form-ts');
    const mount = mode === 'edit'
      ? panel.querySelector('[data-role="edit-wheel"], [data-role="edit-start-wheel"]')
      : getFormWheelMount(panel);
    if (input) input.value = nextTs;
    if (mode === 'new' && formRecordMode !== 'plan') paintPrevSegment(panel, nextTs);
    const startSection = mode === 'new' ? panel.querySelector('[data-role="start-time-section"]') : null;
    if (mount && (!(startSection && startSection.hidden) || formRecordMode === 'plan')) {
      mountTimePicker(mount, nextTs, v => {
        if (input) input.value = v;
        if (mode === 'new' && formRecordMode !== 'plan') paintPrevSegment(panel, v);
      });
      setTimeInputError(mount, '');
    }
    clearInlineError(panel);
    if (mode === 'edit') {
      updateEditRangeLabel(panel);
      refreshEditPreview(panel);
    }
  }

  function editConflictEntry(id) {
    closeFormSheet({ restoreFocus: false });
    openEditSheet(id);
  }

  function compactTagText(value) {
    return String(value || '').toLowerCase().replace(/[\s·._-]+/g, '');
  }

  function updateMainlineHint(input) {
    paintTagHint(input.closest('.form-sheet-panel'));
  }

  // 标签区提示的唯一出口：自定义输入、切桶、选 chip 后都走这里重算。
  // v1.5.0：输入的名字已登记在**别的桶**（主线或 chip，按 tagKey 大小写不敏感）时，
  // 灰字提示换成醒目的归属提醒 + 一键「改选 X」。旧判据只查 chip 且逐字相等，于是
  // 「主线已有阅读、在维持里又敲阅读」完全无提示，保存后静默记进主线——已登记标签
  // 从不因录入改桶（v30），这条规则不变，变的是让用户在保存前看见它。
  function paintTagHint(panel) {
    paintNoTagHint(panel);
    const hint = panel ? panel.querySelector('[data-role="mainline-hint"]') : null;
    if (!hint) return;
    const isEdit = panel.dataset.mode === 'edit';
    const input = panel.querySelector(isEdit ? '[data-role="edit-custom-tag"]' : '#form-ctag');
    const value = input ? input.value.trim() : '';
    const bucket = isEdit ? editBucket : formBucket;
    const config = deps.loadConfig();
    const owner = value ? configuredBucketForTag(value, config) : '';
    const warn = panel.querySelector('[data-role="tag-bucket-warn"]');
    const clash = Boolean(owner && owner !== safeBucket(bucket));
    if (warn) {
      warn.hidden = !clash;
      if (clash) {
        const name = canonicalTagName(value, config);
        warn.dataset.b = owner;
        warn.dataset.bucket = owner;
        warn.querySelector('[data-role="tag-bucket-warn-text"]').textContent = t('form.tagOwnedBy', {
          name, owner: BUCKETS[owner], picked: BUCKETS[safeBucket(bucket)]
        });
        const adopt = warn.querySelector('[data-action="adopt-tag-bucket"]');
        adopt.textContent = t('form.tagAdoptOwner', { owner: BUCKETS[owner] });
        adopt.setAttribute('aria-label', t('form.tagAdoptOwnerAria', { name, owner: BUCKETS[owner] }));
      }
    }
    hint.hidden = clash;
    if (clash) return;
    const compact = compactTagText(value);
    const near = compact ? config.mainline.find(name => compactTagText(name) === compact && name !== value) : '';
    hint.textContent = near
      ? t('form.tagNear', { name: near })
      : bucketHint(bucket);
  }

  // 「改选 X」：把所选桶切到这个名字真正归属的桶，并直接选中那个已登记的 chip。
  // 输入框清空——此后这条记录走「选已有 chip」的正常路径，不再是自定义新标签。
  function adoptTagBucket(el) {
    const panel = el.closest('.form-sheet-panel');
    if (!panel) return;
    const isEdit = panel.dataset.mode === 'edit';
    const input = panel.querySelector(isEdit ? '[data-role="edit-custom-tag"]' : '#form-ctag');
    const config = deps.loadConfig();
    const value = input ? input.value.trim() : '';
    const owner = value ? configuredBucketForTag(value, config) : '';
    if (!owner) { paintTagHint(panel); return; }
    const name = canonicalTagName(value, config);
    const seg = panel.querySelector(isEdit ? '[data-role="edit-bucket-seg"]' : '[data-role="form-bucket-seg"]');
    const segBtn = seg ? seg.querySelector(`button[data-bucket="${owner}"]`) : null;
    if (segBtn) pickBucket(segBtn);
    const chip = Array.from(panel.querySelectorAll('#form-chips .chip[data-tag], [data-role="edit-chips"] .chip[data-tag]'))
      .find(item => item.dataset.tag === name);
    if (chip) pickTag(chip);
    const target = chip || segBtn;
    if (target) target.focus();
  }

  function paintTagSuggestions(panel) {
    const list = panel ? panel.querySelector('#tag-suggestions') : null;
    if (!list) return;
    list.innerHTML = renderTagSuggestions(deps.loadConfig(), panel.dataset.mode === 'edit' ? editBucket : formBucket);
  }

  function syncCustomDraft(input) {
    const panel = input.closest('.form-sheet-panel');
    if (!panel) return;
    const isEdit = panel.dataset.mode === 'edit';
    const chipRoot = panel.querySelector('#form-chips, [data-role="edit-chips"]');
    if (!chipRoot) return;
    markTagChoice(panel, { tag: true });
    formTag = '';
    chipRoot.innerHTML = renderTagPicker(isEdit ? 'edit' : 'form', input.value.trim(), deps.loadConfig(), isEdit ? editBucket : formBucket);
    if (isEdit) refreshEditPreview(panel);
    else if (formBackfill) refreshSplitPreview(panel);
    else if (formOvernightContext) refreshOvernightPreview(panel);
  }

  function rememberTag(tag, bucket) {
    return deps.rememberCustomTagForBucket(tag, safeBucket(bucket));
  }

  // 自定义标签与记录是跨两个 localStorage key 的一次用户动作。记录先落库，再记住
  // 标签；若第二步因配额失败，就把记录回滚到写前快照并留在表单里，避免新标签掉进
  // 「未记录」桶。覆盖旧值通常不增加占用，正好是配额已满时最可靠的补偿写。
  function rememberTagOrRollback(tag, bucket, beforeData, scope, writtenRaw) {
    const tagWrite = tag ? rememberTag(tag, bucket) : null;
    if (!tag || (tagWrite && tagWrite.ok !== false)) return true;
    // 配置写入失败时，只在数据仍是本次写入版本上回滚；无条件 save() 会抹掉
    // 另一标签页在两次写入之间追加的记录。
    const rollback = deps.saveChecked(beforeData, writtenRaw);
    if (!rollback.ok) {
      showInlineError(scope, t('io.importRollbackFailed'));
      return false;
    }
    showInlineError(scope, (tagWrite && tagWrite.message)
      || (tagWrite && tagWrite.reason === 'concurrent' ? t('toast.concurrentWrite') : t('form.tagConfigQuota')));
    return false;
  }

  function requiredWhat(panel) {
    const field = panel.querySelector('#form-what, [data-role="edit-what"]');
    const value = field.value.trim();
    if (!value) {
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', 'what-error');
      showInlineError(panel, t('form.whatRequired'), 'what-error', field);
    }
    return value;
  }

  function clearWhatError(field) {
    if (!field.hasAttribute('aria-invalid')) return;
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
    clearInlineError(field.closest('.record-what'), 'what-error');
  }

  function saveOvernightEntry(panel) {
    const snapshot = checkedSheetSnapshot(deps.loadSnapshotChecked, panel);
    if (!snapshot) return;
    const configSnapshot = checkedSheetSnapshot(deps.loadConfigSnapshotChecked, panel);
    if (!configSnapshot) return;
    const { data: d, raw } = snapshot;
    const timeScope = getFormWheelMount(panel) || panel;
    const startTs = normalizeTimestamp((panel.querySelector('#form-ts') || {}).value);
    if (!startTs) {
      setTimeInputError(timeScope, t('form.needStartTime'));
      return;
    }
    setTimeInputError(timeScope, '');
    const what = requiredWhat(panel);
    if (!what) return;
    const ctagEl = panel.querySelector('#form-ctag');
    const ctag = ctagEl ? ctagEl.value.trim() : '';
    const tag = canonicalTagName(ctag || formTag || RESERVED_UNKNOWN_TAG, configSnapshot.config);
    const expected = buildOvernightPlan(panel, formBaseEntries);
    if (!expected || !expected.ok) {
      showInlineError(panel, expected && expected.message || t('form.overnightUnsavable'));
      paintTransactionPreview(panel, expected);
      return;
    }
    const beforeData = { ...d, entries: cloneEntries(d.entries) };
    const latest = buildOvernightPlan(panel, d.entries);
    if (!latest || !latest.ok) {
      showInlineError(panel, latest && latest.message || t('form.boundaryChanged'));
      paintTransactionPreview(panel, latest);
      return;
    }
    if (lastPreviewSignature && latest.resultSignature !== lastPreviewSignature) {
      formBaseEntries = cloneEntries(d.entries);
      refreshOvernightPreview(panel, formBaseEntries, true);
      showInlineError(panel, t('form.previewRecomputed'));
      return;
    }
    d.entries = latest.resultEntries;
    const write = deps.saveChecked(d, raw);
    if (!write.ok) {
      showInlineError(panel, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('form.quotaForm')));
      return;
    }
    if (!rememberTagOrRollback(ctag, formBucket, beforeData, panel, write.raw)) return;
    const staysYesterday = latest.kind === 'overnight-day-end' && startTs < formOvernightContext.midnightTs;
    deps.setSelectedDate(staysYesterday ? formOvernightContext.yesterdayKey : formOvernightContext.todayKey);
    closeAfterNewWrite(beforeData);
  }

  // 仅在刚保存的普通记录被右下角按钮挡住时让出空间。合并后没有独立行、
  // 行在屏外或一屏放不下时，保留原阅读位置，不抢焦点。
  function revealSavedRow(id) {
    const add = document.getElementById('add-btn');
    if (!add || add.hidden) return;
    const row = Array.from(document.querySelectorAll('#timeline .entry[data-id]'))
      .find(el => el.dataset.id === id);
    if (!row) return;
    const entry = row.getBoundingClientRect();
    const button = add.getBoundingClientRect();
    if (entry.top >= button.bottom || entry.bottom <= button.top ||
        entry.right <= button.left || entry.left >= button.right) return;
    const shift = Math.ceil(entry.bottom - button.top + 8);
    if (entry.top >= shift) window.scrollBy(0, shift);
  }

  function saveEntry() {
    const panel = document.querySelector('#form-sheet .form-sheet-panel');
    if (formBackfill) { saveBackfill(panel); return; }
    if (formOvernightContext) { saveOvernightEntry(panel); return; }
    const snapshot = checkedSheetSnapshot(deps.loadSnapshotChecked, panel);
    if (!snapshot) return;
    const configSnapshot = checkedSheetSnapshot(deps.loadConfigSnapshotChecked, panel);
    if (!configSnapshot) return;
    const { data: d, raw } = snapshot;
    const timeScope = getFormWheelMount(panel) || panel;
    // 常驻面板可能已跨越其它标签页的写入，不能按过时起点和归类直接提交。
    if (isDocked() && (dockSource.records !== raw || dockSource.config !== configSnapshot.raw || formTargetDate !== todayStr())) {
      openFormSheet({ mode: 'new' });
      showInlineError(panel, t('desktop.changed'));
      return;
    }
    const planned = formRecordMode === 'plan';
    const checked = validateTsForMode(document.getElementById('form-ts').value, {
      planned
    });
    if (!checked.ok) {
      setTimeInputError(timeScope, checked.msg);
      const focusEl = timeScope && timeScope.querySelector('[data-role="text"], [data-role="date"]');
      if (focusEl) focusEl.focus();
      return;
    }
    setTimeInputError(timeScope, '');
    const what = requiredWhat(panel);
    if (!what) return;
    const ctag = document.getElementById('form-ctag').value.trim();
    const tag = canonicalTagName(ctag || formTag || RESERVED_UNKNOWN_TAG, configSnapshot.config);
    const beforeData = { ...d, entries: cloneEntries(d.entries) };
    let placeholder = openPlaceholderForDate(d.entries, checked.ts.slice(0, 10));
    // v87：占位条只有在**新起点不晚于它**时才可以复用（复用＝把它的 ts 挪到新起点）。
    // 往前挪是对的：占位条代表「从这一刻起还没记」，新记录起得更早就把它整个盖住，
    // 前一条记录相应截短。往**后**挪则是把 [占位点, 新起点) 这段「确实没记」静默改写
    // 成前一条记录的标签——尾占位停在 06:48、你把起点改成 12:00，那 5 小时就凭空
    // 变成了前一条的桶（实测：09:00 写代码/10:00 占位，起点改 11:00 后 09:00-11:00
    // 全成了「写代码·主线」）。这是 D13 硬约束③「不得悄悄修改原始时间线」，而且
    // 改的是主线时长——最不该被夸大的那个数。晚于占位点时不复用，新建条目、把占位条
    // 留在原地，那段如实保持未记录。
    if (placeholder && checked.ts > placeholder.ts) placeholder = null;
    // v88：**计划从不复用占位条**（下面的 planned 分支是 push 一条新记录），所以也
    // 不能把占位条从冲突检测里排除掉——排除了就会在同一时刻并存两条，而「同刻唯一」
    // 是 findTimeConflict、导入的 byTime 映射、事务 planner 的 duplicateTimestamp
    // 共同依赖的前提。正常路径够不到（计划必须晚于 now+5min，占位条在 now 之前），
    // 导入他机备份或改系统时钟能造出来。
    if (planned) placeholder = null;
    const conflict = findTimeConflict(d.entries, checked.ts, placeholder ? placeholder.id : '');
    if (conflict) {
      // A record can land exactly on an empty placeholder stranded in the
      // middle of the day (openPlaceholderForDate only finds the tail one).
      // Fill that placeholder in place instead of blocking it as a self-conflict.
      if (!planned && isPlaceholderEntry(conflict)) {
        placeholder = conflict;
      } else {
        showConflictError(panel, conflict, checked.ts, 'use-conflict-plus-new');
        return;
      }
    }
    if (planned) {
      d.entries.push({ id: deps.uid(), ts: checked.ts, what, tags: [tag], planned: true });
      // v88：计划保存此前是**唯一**不过 normalizeEntries 的表单写入路径，于是「今天
      // 恒有尾占位」这条不变量会在「今天最后一条是真实记录 + 本次只加了一条计划」时
      // 破掉：FAB 随之从「续 hh:mm 起」退化成「补记 hh:mm+1 起」。计划条不参与
      // coalesce，走一遍只会补回占位条，不会动已有记录。
      normalizeEntries(d, { todayKey: todayStr(), createId: deps.uid });
      const write = deps.saveChecked(d, raw);
      if (!write.ok) {
        showInlineError(panel, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('form.quotaForm')));
        return;
      }
      if (!rememberTagOrRollback(ctag, formBucket, beforeData, panel, write.raw)) return;
      deps.setSelectedDate(checked.ts.slice(0, 10));
      closeAfterNewWrite(beforeData, { plan: true });
      return;
    }
    const savedId = placeholder ? placeholder.id : deps.uid();
    if (placeholder) {
      placeholder.ts = checked.ts;
      placeholder.what = what;
      placeholder.tags = [tag];
      delete placeholder.longConfirm;
      delete placeholder.planned;
    } else {
      d.entries.push({ id: savedId, ts: checked.ts, what, tags: [tag] });
    }
    // Single normalization out: coalesce redundant boundaries + re-ensure today's
    // tail placeholder so the next record's default start can never collide.
    normalizeEntries(d, { todayKey: todayStr(), createId: deps.uid });
    const write = deps.saveChecked(d, raw);
    if (!write.ok) {
      showInlineError(panel, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('form.quotaForm')));
      return;
    }
    if (!rememberTagOrRollback(ctag, formBucket, beforeData, panel, write.raw)) return;
    deps.setSelectedDate(checked.ts.slice(0, 10));
    closeAfterNewWrite(beforeData);
    revealSavedRow(savedId);
  }

  // Bounded backfill into a segment: plan [start, end) as the new label and
  // restore the segment's original label at end through planSegmentSplit.
  function saveBackfill(panel) {
    const snapshot = checkedSheetSnapshot(deps.loadSnapshotChecked, panel);
    if (!snapshot) return;
    const configSnapshot = checkedSheetSnapshot(deps.loadConfigSnapshotChecked, panel);
    if (!configSnapshot) return;
    const { data: d, raw } = snapshot;
    const startScope = (panel && panel.querySelector('[data-role="backfill-range-mount"]')) || panel;
    const endScope = startScope;
    const startChecked = validateTs(document.getElementById('form-ts').value);
    if (!startChecked.ok) { setTimeInputError(startScope, startChecked.msg); return; }
    setTimeInputError(startScope, '');
    const endChecked = validateTs(document.getElementById('form-end-ts').value);
    if (!endChecked.ok) { setTimeInputError(endScope, endChecked.msg); return; }
    if (endChecked.ts <= startChecked.ts) { setTimeInputError(endScope, t('form.endAfterStart')); return; }
    setTimeInputError(endScope, '');
    const what = requiredWhat(panel);
    if (!what) return;
    const ctag = document.getElementById('form-ctag').value.trim();
    const tag = canonicalTagName(ctag || formTag || RESERVED_UNKNOWN_TAG, configSnapshot.config);
    const expected = buildSplitPlan(panel, formBaseEntries);
    if (!expected || !expected.ok) {
      showInlineError(panel, expected && expected.message || t('form.backfillUnsavable'));
      paintTransactionPreview(panel, expected);
      return;
    }
    if (formSourceId && !unchangedFormEntry(d.entries, formSourceId, panel)) return;
    const beforeData = { ...d, entries: cloneEntries(d.entries) };
    const latest = planSegmentSplit(d.entries, {
      sourceId: formSourceId,
      frozenStart: formFrozenStart,
      frozenEnd: formFrozenEnd,
      startTs: startChecked.ts,
      endTs: endChecked.ts,
      what,
      tags: [tag]
    }, { createId: planIdFactory() });
    if (!latest.ok) {
      showInlineError(panel, latest.message || t('form.sourceChanged'));
      paintTransactionPreview(panel, latest);
      return;
    }
    if (lastPreviewSignature && latest.resultSignature !== lastPreviewSignature) {
      formBaseEntries = cloneEntries(d.entries);
      lastPreviewSignature = latest.resultSignature;
      paintTransactionPreview(panel, latest);
      showInlineError(panel, t('form.previewRecomputed'));
      return;
    }
    d.entries = latest.resultEntries;
    const write = deps.saveChecked(d, raw);
    if (!write.ok) {
      showInlineError(panel, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('form.quotaForm')));
      return;
    }
    if (!rememberTagOrRollback(ctag, formBucket, beforeData, panel, write.raw)) return;
    deps.setSelectedDate(startChecked.ts.slice(0, 10));
    closeAfterNewWrite(beforeData);
  }

  function getEditingBox(id = deps.getSheetEditId()) {
    return Array.from(document.querySelectorAll('.form-sheet-panel'))
      .find(el => el.dataset.id === String(id));
  }

  function pickEditTag(el) {
    pickTag(el);
  }

  // 结果签名会先用草稿覆盖原记录，因而看不出原记录本身已被改动（整段切分也一样）。
  // 编辑与带源记录的补录共用打开时的基线；无关条目仍可重算预览后确认。
  function unchangedFormEntry(entries, id, scope) {
    const entry = entries.find(e => e.id === id);
    if (!entry) {
      showInlineError(scope, t('txn.missing'));
      return null;
    }
    const original = formBaseEntries.find(e => e.id === id);
    if (!original || entriesRevision([entry]) !== entriesRevision([original])) {
      showInlineError(scope, t('form.editChanged'));
      return null;
    }
    return entry;
  }

  function commitEdit(id) {
    const box = getEditingBox(id);
    if (!box) return;
    const tsEl = box.querySelector('[data-role="edit-ts"]');
    const chipBox = box.querySelector('[data-role="edit-chips"]');
    const customEl = box.querySelector('[data-role="edit-custom-tag"]');
    const snapshot = checkedSheetSnapshot(deps.loadSnapshotChecked, box);
    if (!snapshot) return;
    const configSnapshot = checkedSheetSnapshot(deps.loadConfigSnapshotChecked, box);
    if (!configSnapshot) return;
    const { data: d, raw } = snapshot;
    const entry = unchangedFormEntry(d.entries, id, box);
    if (!entry) return;
    const beforeData = { ...d, entries: cloneEntries(d.entries) };
    const planned = Boolean(entry.planned);
    const normalizedInputTs = normalizeTimestamp(tsEl ? tsEl.value : '');
    const checked = planned && normalizedInputTs === entry.ts
      ? { ok: true, ts: normalizedInputTs }
      : validateTsForMode(tsEl ? tsEl.value : '', { planned });
    if (!checked.ok) {
      // R3：折叠态下报错要先展开触发行，否则错误文案落在看不见的容器里。
      expandEditTimeSection(box);
      const timeScope = box.querySelector('[data-role="edit-wheel"]') || box;
      setTimeInputError(timeScope, checked.msg);
      const focusEl = timeScope.querySelector('[data-role="text"], [data-role="date"]');
      if (focusEl) focusEl.focus();
      return;
    }
    setTimeInputError(box.querySelector('[data-role="edit-wheel"]') || box, '');
    const what = requiredWhat(box);
    if (!what) return;
    const sel = chipBox ? chipBox.querySelector('.chip.sel') : null;
    const ctag = customEl ? customEl.value.trim() : '';
    // v85：敲 `sleep` 而 config 里是 `Sleep` 时，记录存权威拼写——否则时间轴显示
    // `#sleep`、设置页显示 `Sleep`，同一个标签两副面孔。
    const tag = canonicalTagName(ctag || (sel ? sel.dataset.tag : RESERVED_UNKNOWN_TAG), configSnapshot.config);
    const conflict = findTimeConflict(d.entries, checked.ts, id);
    if (conflict) {
      showConflictError(box, conflict, checked.ts, 'use-conflict-plus-edit');
      return;
    }
    const endEl = box.querySelector('[data-role="edit-end-ts"]');
    const endModeEl = box.querySelector('[data-role="edit-end-mode"]');
    if (!planned && endEl && endModeEl) {
      const expected = buildEditPlan(box, formBaseEntries);
      if (!expected || !expected.ok) {
        showInlineError(box, expected && expected.message || t('form.rangeUnsavable'));
        paintTransactionPreview(box, expected);
        return;
      }
      const latest = planIntervalEdit(d.entries, {
        id,
        startTs: checked.ts,
        endTs: endEl.value,
        endMode: endModeEl.value,
        what,
        tags: [tag]
      }, {
        todayKey: todayStr(),
        nowTs: nowStr(),
        createId: planIdFactory()
      });
      if (!latest.ok) {
        showInlineError(box, latest.message || t('form.boundaryChanged'));
        paintTransactionPreview(box, latest);
        return;
      }
      if (lastPreviewSignature && latest.resultSignature !== lastPreviewSignature) {
        formBaseEntries = cloneEntries(d.entries);
        lastPreviewSignature = latest.resultSignature;
        paintTransactionPreview(box, latest);
        showInlineError(box, t('form.previewRecomputed'));
        return;
      }
      d.entries = latest.resultEntries;
      const write = deps.saveChecked(d, raw);
      if (!write.ok) {
        showInlineError(box, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('form.quotaForm')));
        return;
      }
      if (!rememberTagOrRollback(ctag, editBucket, beforeData, box, write.raw)) return;
    } else {
      entry.ts = checked.ts;
      entry.what = what;
      entry.tags = [tag];
      if (planned) entry.planned = true;
      else delete entry.planned;
      normalizeEntries(d, { todayKey: todayStr(), createId: deps.uid });
      const write = deps.saveChecked(d, raw);
      if (!write.ok) {
        showInlineError(box, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('form.quotaForm')));
        return;
      }
      if (!rememberTagOrRollback(ctag, editBucket, beforeData, box, write.raw)) return;
    }
    deps.setSelectedDate(checked.ts.slice(0, 10));
    closeAfterRecordWrite(closeEditSheet, beforeData);
  }

  function schedulePickerFocus(section) {
    const focusOwner = document.activeElement;
    const focusEl = section.querySelector('[data-role="text"], [data-role="date"], button, input, [tabindex]:not([tabindex="-1"])');
    const sheet = section.closest('.form-sheet');
    if (!focusEl) return;
    requestAnimationFrame(() => {
      // 这帧到来前用户可能已选中文本准备输入，不能再把焦点抢回日历按钮。
      // 捕获实际目标节点，旧选择器被重挂／关闭后也不把旧请求转给新控件。
      if (!focusEl.isConnected || section.hidden || sheet.hidden
        || sheet.classList.contains('sheet-closing') || document.activeElement !== focusOwner) return;
      focusEl.focus({ preventScroll: true });
    });
  }

  function toggleStartTime(el) {
    if (isDocked()) expandRecord();
    const panel = el.closest('.form-sheet-panel');
    if (!panel || formRecordMode === 'plan') return;
    const section = panel.querySelector('[data-role="start-time-section"]');
    const tsEl = panel.querySelector('#form-ts');
    if (!section || !tsEl) return;
    const willOpen = section.hidden;
    section.hidden = !willOpen;
    el.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    paintPrevSegment(panel, tsEl.value);
    if (willOpen) {
      mountNewTimePicker(panel, tsEl.value);
      schedulePickerFocus(section);
    }
  }

  // R3：常规编辑的时间触发行展开——挂载 picker（若还没挂过）+ 揭开容器 + 更新
  // aria-expanded。commitEdit 校验失败时也调这个，确保折叠态下报错不会悄无声息。
  function expandEditTimeSection(panel) {
    const section = panel.querySelector('[data-role="edit-time-section"]');
    const intervalStart = panel.querySelector('[data-role="edit-start-wheel"]');
    if (section && intervalStart) {
      if (section.hidden) section.hidden = false;
      const trigger = panel.querySelector('[data-action="toggle-edit-start-time"]');
      if (trigger) trigger.setAttribute('aria-expanded', 'true');
      if (!sheetTimeMounted) mountEditIntervalPickers(panel);
      return;
    }
    const editWheel = panel.querySelector('[data-role="edit-wheel"]');
    const tsEl = panel.querySelector('[data-role="edit-ts"]');
    if (!section || !editWheel || !tsEl) return;
    if (!section.hidden) return;
    section.hidden = false;
    const trigger = panel.querySelector('[data-action="toggle-edit-start-time"]');
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
    mountTimePicker(editWheel, tsEl.value, v => { tsEl.value = v; });
    sheetTimeMounted = true;
  }

  function toggleEditStartTime(el) {
    const panel = el.closest('.form-sheet-panel');
    if (!panel) return;
    const section = panel.querySelector('[data-role="edit-time-section"]');
    if (!section) return;
    if (section.hidden) {
      expandEditTimeSection(panel);
      schedulePickerFocus(section);
    } else {
      section.hidden = true;
      el.setAttribute('aria-expanded', 'false');
    }
  }

  function pickEditEndMode(el) {
    const panel = el.closest('.form-sheet-panel');
    if (!panel || panel.dataset.mode !== 'edit') return;
    editEndMode = el.dataset.mode === 'now' ? 'now' : 'fixed';
    const modeEl = panel.querySelector('[data-role="edit-end-mode"]');
    const picker = panel.querySelector('[data-role="edit-end-picker"]');
    if (modeEl) modeEl.value = editEndMode;
    if (picker) picker.hidden = editEndMode === 'now';
    panel.querySelectorAll('[data-role="edit-end-mode-seg"] button').forEach(btn => {
      const selected = btn.dataset.mode === editEndMode;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    if (editEndMode === 'fixed') {
      const endEl = panel.querySelector('[data-role="edit-end-ts"]');
      const mount = panel.querySelector('[data-role="edit-end-wheel"]');
      if (endEl && mount) mountTimePicker(mount, endEl.value, value => {
        endEl.value = value;
        updateEditRangeLabel(panel);
        refreshEditPreview(panel);
      });
    }
    updateEditRangeLabel(panel);
    refreshEditPreview(panel);
  }

  function handleFormInput(target) {
    const panel = target && target.closest && target.closest('.form-sheet-panel');
    if (!panel) return;
    if (panel.dataset.mode === 'motto' && target.dataset.role === 'quotes-input') paintQuotesCount(panel);
    if (panel.dataset.mode === 'analytics' && target.dataset.role === 'an-query') analyticsSetQuery(target.value);
    if (target.matches('#form-what, [data-role="edit-what"]') && target.value.trim()) {
      clearWhatError(target);
    }
    if (panel.dataset.mode === 'new' && target.id === 'form-what') {
      paintWhatSuggestions(panel, target.value);
      syncAutoTag(panel, target.value);
    }
    if (panel.dataset.mode === 'config') {
      if (target.dataset.role === 'cfg-search') filterConfigRows(panel);
      else if (target.closest('.cfg-row')) syncConfigRowFace(target.closest('.cfg-row'));
    }
    if (panel.dataset.mode === 'new' || panel.dataset.mode === 'edit') paintNoTagHint(panel);
    if (panel.dataset.mode === 'edit') refreshEditPreview(panel);
    if (panel.dataset.mode === 'new' && formBackfill) refreshSplitPreview(panel);
    if (panel.dataset.mode === 'new' && formOvernightContext) refreshOvernightPreview(panel);
  }

  // SPEC-007：三组行（主线 / 维持 / 偏航）在同一个 saveTagConfig 里一起提交。
  // 主线行只有名称与 longOk（改桶/删除明确不做）；chip 行的桶来自分段控件的
  // .active 按钮而不是原生 <select>。历史迁移与 config 写入必须在**同一次
  // load()** 的对象图上完成（CLAUDE.md 写路径红线）。
  function readConfigRows(panel, kind) {
    // v82：待删除的行不参与改名/重名/桶判定——它保留在 DOM 里只是为了「撤销」，
    // 语义上已经不在这份配置里了。
    return Array.from(panel.querySelectorAll(`.cfg-row[data-kind="${kind}"]:not([data-pending-delete="1"])`)).map(row => {
      const seg = row.querySelector('.cfg-bucket-seg button.active');
      return {
        // v84：把行元素与输入框带出来——校验失败时要滚到**出问题的那一行**，
        // 而不是滚到挂在正文末尾的错误条（那会把用户甩到整页最底部）。
        el: row,
        input: row.querySelector('.cfg-name'),
        originalName: row.dataset.originalName || '',
        // v83：草稿行（还没落库过）没有 originalName，空名时的处置与已有行相反。
        isNew: row.dataset.new === '1',
        name: row.querySelector('.cfg-name').value.trim(),
        bucket: seg ? seg.dataset.bucket : '',
        longOk: row.querySelector('.cfg-long-ok').checked
      };
    });
  }

  // 「保存暂存」：把当前 DOM 里的全部未保存编辑抓成快照，供原地重渲染（设为当前 /
  // 添加默认标签 / 取消默认预览）后回填——本身不落库，只防这些局部动作把长表单里
  // 别处还没保存的改名/改桶/勾选/待删除/草稿静默清空。name 抓原始值（不 trim），
  // 回填要逐字还原用户敲到一半的内容。
  function captureConfigEdits(panel) {
    if (!panel) return null;
    const rows = Array.from(panel.querySelectorAll('.cfg-row')).map(row => {
      const nameEl = row.querySelector('.cfg-name');
      const seg = row.querySelector('.cfg-bucket-seg button.active');
      const longEl = row.querySelector('.cfg-long-ok');
      return {
        kind: row.dataset.kind === 'mainline' ? 'mainline' : 'chip',
        originalName: row.dataset.originalName || '',
        isNew: row.dataset.new === '1',
        name: nameEl ? nameEl.value : '',
        // 所在分组与当前选桶独立：保存前改桶只改控件，不应在局部重渲时跳组。
        groupBucket: row.closest('.cfg-list').querySelector('.cfg-add').dataset.bucket,
        bucket: seg ? seg.dataset.bucket : (row.dataset.b || ''),
        longOk: longEl ? longEl.checked : false,
        pendingDelete: row.dataset.pendingDelete === '1',
        // SPEC-017：展开着的那张卡、历史折叠与筛选词也是「用户正在看的东西」，
        // 局部重渲后原样还原，不让「设为当前」把人甩回一片收起的标签云。
        open: row.classList.contains('is-open')
      };
    });
    const fold = panel.querySelector('.cfg-fold');
    const search = panel.querySelector('[data-role="cfg-search"]');
    return rows.length ? {
      rows,
      historyOpen: Boolean(fold && fold.getAttribute('aria-expanded') === 'true'),
      query: search ? search.value : ''
    } : null;
  }

  // 找回填草稿行要插在哪个「＋ 新建标签」之前：主线组认 kind，chip 组还要认桶。
  function findConfigAddButton(panel, kind, bucket) {
    return Array.from(panel.querySelectorAll('.cfg-add')).find(btn =>
      (btn.dataset.kind || 'chip') === kind
      && (kind === 'mainline' || (btn.dataset.bucket || 'maintain') === bucket)
    ) || null;
  }

  // 把某一行的桶分段控件与竖脊设成指定桶（回填用；与 pickConfigBucket 同构）。
  function applyConfigRowBucket(row, bucket) {
    const seg = row.querySelector('.cfg-bucket-seg');
    if (!seg) return;
    seg.querySelectorAll('button').forEach(item => {
      const on = item.dataset.bucket === bucket;
      item.classList.toggle('active', on);
      item.setAttribute('aria-pressed', String(on));
    });
    row.dataset.b = bucket;
  }

  // 把某一行置回「待删除」中间态（回填用；与 toggleConfigRowDelete 的置入分支同构）。
  // 重渲染后只有仍是零记录的行才带删除按钮；此刻已经有记录（另一标签页新增）的行没
  // 有删除按钮、也删不掉，直接跳过，不留一个撤不掉的悬空待删态。
  function markConfigRowPendingDelete(row) {
    const btn = row.querySelector('[data-action="cfg-toggle-delete"]');
    if (!btn) return;
    const name = row.dataset.originalName || '';
    row.dataset.pendingDelete = '1';
    btn.textContent = t('cfg.undoDelete');
    btn.setAttribute('aria-label', t('cfg.undoDeleteAria', { name }));
    row.querySelectorAll('input, .cfg-bucket-seg button, .cfg-set-current')
      .forEach(el => { el.disabled = true; });
    syncConfigRowFace(row);
  }

  // 把快照回填到刚重渲染出的行上：已有行按 originalName **逐字**匹配（存量可能同时
  // 存 sleep 与 Sleep，tagKey 折叠会撞行，必须逐字），草稿按原组和原顺序回填。
  function restoreConfigEdits(panel, snap) {
    if (!panel || !snap || !snap.rows) return;
    const longReview = deps.loadConfig().longReview === true;
    const edited = new Map();
    snap.rows.forEach(r => {
      if (r.originalName) edited.set(`${r.kind}\u0000${r.originalName}`, r);
    });
    panel.querySelectorAll('.cfg-row[data-original-name]').forEach(row => {
      const kind = row.dataset.kind === 'mainline' ? 'mainline' : 'chip';
      const r = edited.get(`${kind}\u0000${row.dataset.originalName || ''}`);
      if (!r) return;
      const nameEl = row.querySelector('.cfg-name');
      if (nameEl) nameEl.value = r.name;
      if (kind === 'chip' && r.bucket) applyConfigRowBucket(row, r.bucket);
      const longEl = row.querySelector('.cfg-long-ok');
      if (longEl) longEl.checked = r.longOk;
      if (r.pendingDelete) markConfigRowPendingDelete(row);
      setConfigRowOpen(row, r.open);
    });
    snap.rows.filter(r => r.isNew).forEach(r => {
      const bucket = r.kind === 'mainline' ? 'job' : (r.bucket === 'leak' ? 'leak' : 'maintain');
      const addBtn = findConfigAddButton(panel, r.kind, r.groupBucket);
      if (!addBtn) return;
      addBtn.insertAdjacentHTML('beforebegin', renderConfigRowDraft(r.kind, bucket, longReview));
      const row = addBtn.previousElementSibling;
      if (!row) return;
      const nameEl = row.querySelector('.cfg-name');
      if (nameEl) nameEl.value = r.name;
      if (r.kind === 'chip' && r.bucket) applyConfigRowBucket(row, r.bucket);
      const longEl = row.querySelector('.cfg-long-ok');
      if (longEl) longEl.checked = r.longOk;
      setConfigRowOpen(row, r.open);
    });
    panel.querySelectorAll('.cfg-row').forEach(syncConfigRowFace);
    const fold = panel.querySelector('.cfg-fold');
    if (fold && snap.historyOpen) setConfigHistoryOpen(fold, true);
    const search = panel.querySelector('[data-role="cfg-search"]');
    if (search && snap.query) {
      search.value = snap.query;
      filterConfigRows(panel);
    }
  }

  // ── SPEC-017：标签云的展开、chip 面同步、历史折叠与筛选 ──────────────────────
  // 这些全是「呈现状态」：不落库、不参与 saveTagConfig 的判据（被收起、被折叠、被
  // 筛掉的行照样在 DOM 里、照样保存）。唯一的硬要求是出错时把行亮出来（revealConfigRow）。

  function setConfigRowOpen(row, open) {
    if (!row) return;
    row.classList.toggle('is-open', Boolean(open));
    const editor = row.querySelector('.cfg-editor');
    if (editor) editor.hidden = !open;
    const face = row.querySelector('.cfg-chip');
    if (face) face.setAttribute('aria-expanded', String(Boolean(open)));
  }

  // 收起一张卡。空名草稿收起即移除——空草稿保存时本来就视同未创建，留一个没名字的
  // chip 在云里只会让人以为建了什么。
  function collapseConfigRow(row) {
    if (!row) return;
    const nameEl = row.querySelector('.cfg-name');
    if (row.dataset.new === '1' && nameEl && !nameEl.value.trim()) {
      row.remove();
      return;
    }
    setConfigRowOpen(row, false);
    syncConfigRowFace(row);
  }

  // 一次只展开一张：标签云里同时摊开几张整宽卡，就又回到了「一墙表单」。
  function openConfigRow(row) {
    const panel = row && row.closest('.form-sheet-panel');
    if (!panel) return;
    panel.querySelectorAll('.cfg-row.is-open').forEach(other => {
      if (other !== row) collapseConfigRow(other);
    });
    setConfigRowOpen(row, true);
  }

  function toggleConfigRow(btn) {
    const row = btn.closest('.cfg-row');
    if (!row) return;
    if (row.classList.contains('is-open')) collapseConfigRow(row);
    else openConfigRow(row);
    // 收起后 chip 面是唯一的焦点落点（空草稿被移除时它也不在了，就不强求）。
    if (row.isConnected) btn.focus({ preventScroll: true });
  }

  // chip 面跟着控件现值走：原名→新名、改桶/免确认的小点、待删除的删除线、读屏名称。
  function syncConfigRowFace(row) {
    if (!row) return;
    const face = row.querySelector('.cfg-chip');
    if (!face) return;
    const nameEl = row.querySelector('.cfg-name');
    const longEl = row.querySelector('.cfg-long-ok');
    const original = row.dataset.originalName || '';
    const isNew = row.dataset.new === '1';
    const typed = nameEl ? nameEl.value.trim() : original;
    const renamed = Boolean(original) && typed !== original;
    const bucketChanged = !isNew && row.dataset.kind === 'chip' && (row.dataset.b || '') !== (row.dataset.originalBucket || '');
    const longChanged = !isNew && Boolean(longEl) && longEl.checked !== (row.dataset.originalLongOk === '1');
    const pendingDelete = row.dataset.pendingDelete === '1';
    const dirty = !isNew && (renamed || bucketChanged || longChanged);
    const shown = typed || t('cfg.newNamePlaceholder');
    row.classList.toggle('is-dirty', dirty);
    const nameSpan = face.querySelector('.cfg-chip-name');
    if (nameSpan) {
      nameSpan.textContent = shown;
      nameSpan.classList.toggle('is-empty', !typed);
    }
    const wasSpan = face.querySelector('.cfg-chip-was');
    if (wasSpan) {
      wasSpan.textContent = renamed ? original : '';
      wasSpan.hidden = !renamed;
    }
    const wasLine = row.querySelector('[data-role="cfg-was"]');
    if (wasLine) {
      wasLine.textContent = renamed ? t('cfg.wasName', { name: original }) : '';
      wasLine.hidden = !renamed;
    }
    face.setAttribute('aria-label', configChipLabel({
      name: shown,
      was: renamed ? original : '',
      count: Number(row.dataset.count || 0),
      isNew,
      current: row.classList.contains('is-current'),
      dirty,
      pendingDelete
    }));
  }

  function setConfigHistoryOpen(fold, open) {
    const list = fold.closest('.cfg-list');
    if (list) list.classList.toggle('is-folded', !open);
    fold.setAttribute('aria-expanded', String(open));
  }

  function toggleConfigHistory(btn) {
    setConfigHistoryOpen(btn, btn.getAttribute('aria-expanded') !== 'true');
  }

  // 筛选只管显示：按 tagKey 包含匹配原名或当前输入值；草稿与展开着的卡始终显示
  // （不把正在编辑的东西从用户手底下抽走）。搜索期间历史折叠让位，没命中的分组整组藏起。
  function filterConfigRows(panel) {
    const search = panel && panel.querySelector('[data-role="cfg-search"]');
    if (!search) return;
    const query = tagKey(search.value);
    const body = panel.querySelector('.config-body');
    if (body) body.classList.toggle('is-searching', Boolean(query));
    let matched = 0;
    panel.querySelectorAll('.cfg-section').forEach(section => {
      let sectionMatched = 0;
      section.querySelectorAll('.cfg-row').forEach(row => {
        const nameEl = row.querySelector('.cfg-name');
        const hit = !query
          || row.dataset.new === '1'
          || row.classList.contains('is-open')
          || tagKey(row.dataset.originalName || '').includes(query)
          || Boolean(nameEl && tagKey(nameEl.value).includes(query));
        row.classList.toggle('is-filtered', !hit);
        if (hit) sectionMatched += 1;
      });
      section.classList.toggle('is-filtered', Boolean(query) && !sectionMatched);
      matched += sectionMatched;
    });
    const none = panel.querySelector('[data-role="cfg-no-match"]');
    if (none) none.hidden = !query || matched > 0;
  }

  // 出错时把行亮出来：被筛掉就清空筛选，再展开它（展开的行不受历史折叠影响）。
  // 报错指向一个看不见的输入框，等于没报。
  function revealConfigRow(row) {
    if (!row) return;
    const panel = row.closest('.form-sheet-panel');
    if (row.classList.contains('is-filtered') && panel) {
      const search = panel.querySelector('[data-role="cfg-search"]');
      if (search) search.value = '';
      filterConfigRows(panel);
    }
    openConfigRow(row);
  }

  // v85：两个名字只差大小写就是同一个标签，所以重名判定按 tagKey 折叠。返回第一组
  // 冲突（一次只处理一组——两组同时冲突时，解完一组再看下一组，比一次弹两个问题清楚）。
  function findNameClash(rows) {
    for (let i = 0; i < rows.length; i += 1) {
      for (let j = i + 1; j < rows.length; j += 1) {
        if (tagKey(rows[i].name) === tagKey(rows[j].name)) return { rows: [rows[i], rows[j]] };
      }
    }
    return null;
  }

  /**
   * 合并计划：谁并进谁。**只有已落库的行才能当来源**——草稿行（还没保存过）与已有
   * 标签同名不是「要合并」，是「别建这个」，那种情况退回普通重名错误。
   * 方向判据：① 恰好一边被改名（用户把它改成了另一个的名字）→ 被改名的那个是来源；
   * ② 两边都没动（存量就是 `sleep` + `Sleep` 并存）→ 记录多的留下，少的并进去，
   * 平手取行序靠前的留下。确认时复核迁移的记录与目标配置，条数相同也可能已换了记录。
   */
  function planTagMerge(clash, entries) {
    const [first, second] = clash.rows;
    const renamed = clash.rows.filter(row => row.originalName && tagKey(row.originalName) !== tagKey(row.name));
    let source = null;
    let target = null;
    if (renamed.length === 1) {
      source = renamed[0];
      target = clash.rows.find(row => row !== source);
    } else if (renamed.length === 0) {
      // 方向按**逐字**计数——两行折叠后属于同一个标签，用同一性计数会得出相同的数字，
      // 分不出谁该留下。用得多的那种拼写留下。
      const firstCount = countEntriesWithExactTag(entries, first.originalName);
      const secondCount = countEntriesWithExactTag(entries, second.originalName);
      target = secondCount > firstCount ? second : first;
      source = target === first ? second : first;
    }
    if (!source || !target || !source.originalName) return null;
    // 显示的是「会被改写多少条」，不是「来源名下有多少条」——已经是目标拼写的那些
    // 不动，算进去会夸大后果。
    const affected = entriesNeedingRetag(entries, source.originalName, target.name);
    return {
      source,
      target,
      count: affected.length,
      from: source.originalName,
      to: target.name,
      renamed: renamed.length === 1,
      signature: JSON.stringify([source.originalName, target.name, target.bucket, target.longOk, entriesRevision(affected)])
    };
  }

  // 合并是**破坏性**动作（源标签消失、它的记录改归属），所以不能像普通校验那样只报
  // 一句就算完：这里给出确切结果与两个显式按钮——取消在左、破坏性在右，沿用
  // iOS 双按钮提示框的惯例；两键有 gap 隔开，避免单一裸按钮被误点。
  function showMergePrompt(panel, plan, changed, entries) {
    // 预览与编辑卡必须使用同一批记录。卡片显示归属数，合并提示只数实际改写的记录。
    for (const row of [plan.source, plan.target]) {
      if (!row.originalName) continue;
      const count = countEntriesWithTag(entries, row.originalName);
      if (Number(row.el.dataset.count) === count) continue;
      row.el.dataset.count = String(count);
      row.el.querySelector('.cfg-chip-meta').textContent = count ? String(count) : '';
      row.el.querySelector('.cfg-count, .cfg-delete').outerHTML = configCountOrDelete(row.originalName, count);
      syncConfigRowFace(row.el);
    }

    const box = panel.querySelector('[data-role="config-error"]');
    if (!box) return;
    mergeSourceInput = plan.source.input || null;
    box.replaceChildren();
    const text = document.createElement('div');
    // 用户把一个标签改成了另一个的名字时，说「你把 A 改成了 B」——「A 与 B 是同一个
    // 标签名」那句是给存量 sleep/Sleep 并存写的，套在改名上会让人看不懂。
    text.className = 'cfg-merge-text';
    const category = t('bucket.' + (plan.target.bucket || 'job'));
    const vars = { from: plan.from, to: plan.to, category, entries: entriesCountLabel(plan.count) };
    text.textContent = (changed ? t('config.mergeChanged') : '')
      + (plan.renamed ? t('config.mergePromptRenamed', vars) : t('config.mergePrompt', vars));
    const actions = document.createElement('div');
    actions.className = 'cfg-merge-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'cell-action';
    cancel.dataset.action = 'dismiss-tag-merge';
    cancel.textContent = t('config.mergeCancel');
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'cell-danger';
    confirm.dataset.action = 'confirm-tag-merge';
    mergeReviews.set(confirm, plan.signature);
    confirm.textContent = t('config.mergeConfirm');
    actions.append(cancel, confirm);
    box.append(text, actions);
    box.hidden = false;
    box.scrollTop = 0;
    revealConfigRow(plan.source.el);
    if (text.scrollHeight > text.clientHeight) text.tabIndex = 0;
    if (changed) cancel.focus({ preventScroll: true });
    if (plan.source.el && typeof plan.source.el.scrollIntoView === 'function') {
      plan.source.el.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  }

  // 「先不合并」：只收起合并提示，不动任何数据。行的同名仍在，用户可以改回名字
  // 或直接取消整单——给一个不造成后果的可退出口，而不是只能硬碰破坏性按钮。
  function dismissTagMerge() {
    const panel = document.querySelector('#form-sheet .form-sheet-panel');
    if (!panel) return;
    const box = panel.querySelector('[data-role="config-error"]');
    if (!box) return;
    box.replaceChildren();
    box.hidden = true;
    // 把焦点还给出问题那一行的输入框（若它仍在 panel 内），避免焦点掉到 body、
    // 键盘用户下一次 Tab 跳出模态层。
    if (mergeSourceInput && panel.contains(mergeSourceInput)) mergeSourceInput.focus();
    mergeSourceInput = null;
  }

  function saveTagConfig(opts = {}) {
    const panel = document.querySelector('#form-sheet .form-sheet-panel');
    const snapshot = checkedSheetSnapshot(deps.loadSnapshotChecked, panel, 'config-error');
    if (!snapshot) return;
    const configSnapshot = checkedConfigAtOpen(panel);
    if (!configSnapshot) return;
    const { data: d, raw } = snapshot;
    // 本次保存要被并掉的那一行（如果有）：它不参与改名、也不进最终的 config。
    let mergeSourceRow = null;
    let mergeTargetName = '';
    // v83：点了「新建标签」又没写名字的草稿行等于没建过，直接忽略；已有行的空名
    // 仍是错误（见下）。两者判据不同是有意的：前者从未落库，后者一旦丢掉就是删除。
    const mainlineRows = readConfigRows(panel, 'mainline').filter(row => row.name || !row.isNew);
    const chipRows = readConfigRows(panel, 'chip')
      .filter(row => row.name || !row.isNew)
      .filter(row => row.bucket === 'maintain' || row.bucket === 'leak');
    // v82：名称清空不再等于「悄悄删掉这一行」。那个隐式手势既不可发现，又会在
    // chip 有记录时静默把历史打成孤儿标签（统计当场变化）；删除现在只有一个显式
    // 入口，且只对零记录标签开放，所以空名一律当输入错误拦下。
    const all = [...mainlineRows, ...chipRows];
    const blank = all.find(row => !row.name);
    if (blank) {
      revealConfigRow(blank.el);
      showInlineError(panel, t('config.emptyName'), 'config-error', blank.input);
      return;
    }
    // 「未知」是 unrecorded 桶的保留名（`bucketForTag` 直接判它未记录）：叫这个名字
    // 的标签会显示在某个桶的分组里、却按未记录统计。新建与改名同一处拦下。
    const reserved = all.find(row => row.name === RESERVED_UNKNOWN_TAG);
    if (reserved) {
      revealConfigRow(reserved.el);
      showInlineError(panel, t('config.reservedName', { name: RESERVED_UNKNOWN_TAG }), 'config-error', reserved.input);
      return;
    }
    // v85：重名判定跨三组一起做（主线与 chip 之间同名同样是冲突），且判据是 tagKey——
    // `sleep` 与 `Sleep` 是同一个标签。判严之后必须同时给出**出口**，否则本来就同时
    // 存有两种拼写的存量 config 会在每次保存时被拦死：出口就是合并。
    const clash = findNameClash(all);
    if (opts.confirmMerge && !clash) {
      showInlineError(panel, t('config.mergeGone'), 'config-error');
      return;
    }
    if (clash) {
      const plan = planTagMerge(clash, d.entries);
      if (!plan) {
        revealConfigRow(clash.rows[1].el);
        showInlineError(panel, t('config.duplicateName', { name: clash.rows[1].name }), 'config-error', clash.rows[1].input);
        return;
      }
      if (mergeReviews.get(opts.confirmMerge) !== plan.signature) {
        showMergePrompt(panel, plan, Boolean(opts.confirmMerge), d.entries);
        return;
      }
      mergeSourceRow = plan.source;
      mergeTargetName = plan.to;
    }
    // 删除的最终判据按**最新** load() 复算：sheet 打开期间另一个标签页给这个标签
    // 记了一条，删除就必须被拦下（渲染时的零记录判据已经过期）。
    const removedNames = Array.from(panel.querySelectorAll('.cfg-row[data-pending-delete="1"]'))
      .map(row => row.dataset.originalName || '')
      .filter(Boolean);
    const stillUsed = removedNames.find(name => countEntriesWithTag(d.entries, name));
    if (stillUsed) {
      // 待删除行的输入是 disabled，聚焦不了，只滚到行本身。标签名是用户输入，
      // 不能拼进选择器（引号/反斜杠会把它拆掉），按属性值逐个比对更稳。
      const row = Array.from(panel.querySelectorAll('.cfg-row[data-pending-delete="1"]'))
        .find(item => item.dataset.originalName === stillUsed);
      if (row) revealConfigRow(row);
      showInlineError(panel, t('config.deleteHasEntries', { name: stillUsed }), 'config-error');
      if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      return;
    }
    let nextConfig = configSnapshot.config;
    // v85：合并——把来源标签的记录迁到目标名下，来源行随后不进最终 config。
    // 与改名共用 migrateEntryTags，同样落在**这一次** load() 的对象图上。
    if (mergeSourceRow) {
      migrateEntryTags(d.entries, mergeSourceRow.originalName, mergeTargetName);
    }
    // 主线改名：先算 config 变换，再在**同一张** entries 图上迁移历史。
    for (const row of mainlineRows) {
      if (row === mergeSourceRow) continue;
      if (row.originalName && row.originalName !== row.name) {
        nextConfig = renameMainlineTag(nextConfig, row.originalName, row.name);
        if (countEntriesWithTag(d.entries, row.originalName)) {
          migrateEntryTags(d.entries, row.originalName, row.name);
        }
      }
    }
    for (const chip of chipRows) {
      if (chip === mergeSourceRow) continue;
      if (chip.originalName && chip.originalName !== chip.name && countEntriesWithTag(d.entries, chip.originalName)) {
        migrateEntryTags(d.entries, chip.originalName, chip.name);
      }
    }
    // v83：主线数组直接按行重建——行序即 config.mainline 序，所以改名（行内新名）、
    // 删除（行不在）、新建（行在末尾）三件事一次落齐，新建的主线名因此排在历史末尾
    // 而**不会**顶掉当前主线（要当前得显式点「设为当前」）。残留的 mainlineLongOk
    // 由 normalizeConfig 清掉；chips 本就按行整体重建。
    nextConfig = {
      ...nextConfig,
      mainline: mainlineRows.filter(row => row !== mergeSourceRow).map(row => row.name),
      chips: chipRows.filter(chip => chip !== mergeSourceRow)
        .map(chip => ({ name: chip.name, bucket: chip.bucket, longOk: chip.longOk }))
    };
    // longOk 必须在主线数组定稿之后再写：setMainlineLongOk 只认已在 mainline 里的名字，
    // 新建行在上一步之前还不在其中。
    for (const row of mainlineRows) {
      if (row === mergeSourceRow) continue;
      nextConfig = setMainlineLongOk(nextConfig, row.name, row.longOk);
    }
    const write = deps.saveRecordsAndConfigChecked(d, raw, nextConfig, configRawAtOpen, () => {
      // 此时记录可能已变，旧表单包括「设为当前」等局部写入口都不能继续提交。
      const error = panel.querySelector('[data-role="config-error"]');
      panel.querySelector('.config-body').replaceChildren(error);
      panel.querySelector('[data-action="save-tag-config"]').disabled = true;
      panel.querySelector('.sh-cancel').focus({ preventScroll: true });
      showInlineError(panel, t('io.importRollbackFailed'), 'config-error');
      deps.render();
    });
    if (!write) return;
    if (!write.ok) {
      const concurrent = write.restored ? t('config.changedElsewhere') : t('toast.concurrentWrite');
      const reason = write.message || (write.reason === 'concurrent' ? concurrent : t('config.quota'));
      const message = write.restored ? t('config.restored', { reason }) : reason;
      showInlineError(panel, message, 'config-error');
      return;
    }
    // 删除生效后，还挂着的「撤销删除记录」会把引用这个标签的记录放回来——那条记录
    // 会当场变成孤儿标签（统计掉进未记录）。与跨标签页修改同一处理：撤销失效。
    if (removedNames.length && deps.cancelPendingUndo) deps.cancelPendingUndo();
    closeForm();
    deps.render();
  }

  // 「设为当前」立即落库并重开 sheet——它不产生记录变化，也不该被「保存」按钮
  // 的成败牵连；重开是为了让置顶顺序与徽章即时反映新状态。
  function setCurrentMainline(name) {
    const panel = document.querySelector('#form-sheet .form-sheet-panel');
    // 用打开时的 CAS 基线，而不是现读的 raw：否则另一标签页在本 sheet 打开期间
    // 的写入会被当成自己的基线，静默覆盖。
    const snapshot = checkedConfigAtOpen(panel);
    if (!snapshot) return;
    const write = deps.saveConfigChecked(storageSetCurrentMainline(snapshot.config, name), configRawAtOpen);
    if (!write.ok) {
      // 失败不重渲染，暂存在 DOM 里的未保存编辑留住。
      showInlineError(panel, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('config.quota')), 'config-error');
      return;
    }
    configRawAtOpen = write.raw;
    openFormSheet({ mode: 'config' });
    deps.render();
  }

  // v82：删除是**待生效**状态而不是立刻抹掉那一行——行留在原地、变灰、按钮翻成
  // 「撤销」，所以这一步永远可逆，也不需要额外的确认弹层：真正的确认是 sheet 头部
  // 的「保存」，「取消」则整单作废。
  function toggleConfigRowDelete(btn) {
    const row = btn.closest('.cfg-row');
    if (!row) return;
    const wasPending = row.dataset.pendingDelete === '1';
    const name = row.dataset.originalName || '';
    if (wasPending) delete row.dataset.pendingDelete;
    else row.dataset.pendingDelete = '1';
    btn.textContent = wasPending ? t('cfg.delete') : t('cfg.undoDelete');
    btn.setAttribute('aria-label', wasPending
      ? t('cfg.deleteAria', { name })
      : t('cfg.undoDeleteAria', { name }));
    // 待删除行的输入全部禁用：既是视觉状态，也让 Tab 跳过一行已经不算数的控件。
    row.querySelectorAll('input, .cfg-bucket-seg button, .cfg-set-current')
      .forEach(el => { el.disabled = !wasPending; });
    syncConfigRowFace(row);
  }

  // v83：新建一行草稿标签。整张 sheet 不重渲染——重渲染会丢掉用户在别的行里
  // 还没保存的改名/勾选（同 v82 的待删除态，全部改动一起在「保存」落库）。
  function addConfigRow(btn) {
    const group = btn.closest('.cfg-list');
    if (!group) return;
    // 新草稿出生即展开；先收起别的卡，守住「一次只展开一张」。
    const panel = btn.closest('.form-sheet-panel');
    if (panel) panel.querySelectorAll('.cfg-row.is-open').forEach(collapseConfigRow);
    btn.insertAdjacentHTML('beforebegin', renderConfigRowDraft(
      btn.dataset.kind || 'chip',
      btn.dataset.bucket || 'maintain',
      deps.loadConfig().longReview === true
    ));
    const input = btn.previousElementSibling && btn.previousElementSibling.querySelector('.cfg-name');
    if (input) {
      input.focus();
      if (typeof input.scrollIntoView === 'function') input.scrollIntoView({ block: 'nearest' });
    }
  }

  // 草稿行从未落库，所以「移除」就是把行拿掉——没有可撤销的东西，不必走 v82 的
  // 待删除态。
  function removeConfigDraftRow(btn) {
    const row = btn.closest('.cfg-row[data-new="1"]');
    if (row) row.remove();
  }

  function pickConfigBucket(btn) {
    const row = btn.closest('.cfg-row');
    const seg = btn.closest('.cfg-bucket-seg');
    if (!row || !seg) return;
    seg.querySelectorAll('button').forEach(item => {
      const on = item === btn;
      item.classList.toggle('active', on);
      item.setAttribute('aria-pressed', String(on));
    });
    // 竖脊即时跟随：结构与控件说同一件事。
    row.dataset.b = btn.dataset.bucket;
    syncConfigRowFace(row);
  }

  // D18 新增范围：给存量 config 一个拿到本语言默认标签的出口。只追加、同名跳过、
  // 先预览再落库；绝不做成自动行为或切语言时的弹窗（那会违反 SPEC-014 §1.5）。
  // v1.5.3：这三个局部动作都会原地重渲整张 sheet，正文随之滚回顶部；而入口与预览
  // 挂在最底部、新增的标签在中段。不把结果拉进视口，用户点完只会看到一片没变化的
  // 主线——真机验收「显示了、但实际没补回」就是这么来的：预览在屏幕外，于是去点了
  // 头部「保存」，而「保存」不应用预览（维护者知情保留这个流程）。
  function configPanel() {
    return document.querySelector('#form-sheet .form-sheet-panel');
  }

  function previewLocaleDefaults() {
    // Preview is read-only: require readable data, not an unchanged opening
    // revision. Apply/Save still compare that original baseline before writing.
    const snapshot = checkedSheetSnapshot(deps.loadConfigSnapshotChecked, configPanel(), 'config-error');
    if (!snapshot) return;
    openFormSheet({ mode: 'config', defaultsPreview: previewLocaleDefaultTags(snapshot.config) });
    const preview = configPanel() && configPanel().querySelector('[data-role="defaults-preview"]');
    if (!preview) return;
    preview.scrollIntoView({ block: 'nearest' });
    const apply = preview.querySelector('[data-action="apply-locale-defaults"]');
    if (apply) apply.focus({ preventScroll: true });
  }

  function applyLocaleDefaults() {
    const panel = configPanel();
    const added = configDefaultsPreview ? configDefaultsPreview.additions.map(chip => chip.name) : [];
    // 同 setCurrentMainline：用打开时的 CAS 基线，不用现读的 raw。
    const snapshot = checkedConfigAtOpen(panel);
    if (!snapshot) return;
    const write = deps.saveConfigChecked(appendLocaleDefaultTags(snapshot.config), configRawAtOpen);
    if (!write.ok) {
      showInlineError(panel, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('config.quota')), 'config-error');
      return;
    }
    configRawAtOpen = write.raw;
    openFormSheet({ mode: 'config' });
    deps.render();
    // 标签名是用户数据，不拼进选择器，逐个比对属性值。
    const after = configPanel();
    const first = after && Array.from(after.querySelectorAll('.cfg-row[data-original-name]'))
      .find(row => added.includes(row.dataset.originalName || ''));
    if (!first) return;
    if (first.classList.contains('is-filtered')) {
      const search = after.querySelector('[data-role="cfg-search"]');
      if (search) search.value = '';
      filterConfigRows(after);
    }
    first.scrollIntoView({ block: 'center' });
    const face = first.querySelector('.cfg-chip');
    if (face) face.focus({ preventScroll: true });
  }

  function cancelLocaleDefaults() {
    openFormSheet({ mode: 'config' });
    const entry = configPanel() && configPanel().querySelector('[data-action="preview-locale-defaults"]');
    if (!entry) return;
    entry.scrollIntoView({ block: 'nearest' });
    entry.focus({ preventScroll: true });
  }

  // 阶段格言（v69，C13）：三态归一化在 storage.normalizeConfig 里做（trim/60 字上限/
  // 恰等于默认→未设置），这里只负责把输入原样交给 saveConfig。空串会被保留为
  // 「显式隐藏」。
  function mottoMode(panel) {
    const active = panel ? panel.querySelector('[data-role="motto-mode-seg"] button.active') : null;
    return active && active.dataset.mode === 'quote' ? 'quote' : 'motto';
  }

  function saveMotto() {
    const panel = document.querySelector('#form-sheet .form-sheet-panel');
    const input = panel ? panel.querySelector('[data-role="motto-input"]') : null;
    if (!input) { closeForm(); return; }
    if (mottoMode(panel) === 'quote') { saveQuotesMode(panel); return; }
    // 切回单句格言会顺带关掉轮播（写句库）；先确认句库在 sheet 打开期间没被别处改过，
    // 再动任何一个键，避免只写成一半。
    const quoteSnapshot = checkedSheetSnapshot(deps.loadQuotesSnapshotChecked, panel, 'motto-error');
    if (!quoteSnapshot) return;
    const configSnapshot = checkedSheetSnapshot(deps.loadConfigSnapshotChecked, panel, 'motto-error');
    if (!configSnapshot) return;
    const lib = quoteSnapshot.lib;
    if (lib.enabled && quoteSnapshot.raw !== quotesRawAtOpen) {
      showInlineError(panel, t('toast.concurrentWrite'), 'motto-error');
      return;
    }
    const { config, raw } = configSnapshot;
    config.motto = input.value;
    const write = deps.saveConfigChecked(config, raw);
    if (!write.ok) {
      showInlineError(panel, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('config.quota')), 'motto-error');
      return;
    }
    // 切回单句格言：句库保留（再切回来不用重新导入），只关掉轮播。
    if (lib.enabled) {
      const off = deps.saveQuotesChecked({ ...lib, enabled: false }, quotesRawAtOpen);
      if (!off.ok) { showInlineError(panel, off.message || (off.reason === 'concurrent' ? t('toast.concurrentWrite') : t('config.quota')), 'motto-error'); return; }
    }
    closeForm();
    deps.render();
  }

  // v1.5.0（D31）：文字轮播保存。文本框按 splitQuoteText 规则拆句；起始日由
  // rebaseQuoteAnchor 重算，让「今天」接着原来读到的地方（v1.5.1 维护者裁定）。文本框
  // 清空后保存＝删除句库并回到单句格言——显式清空是明确意图，不当作输入错误拦下。
  function saveQuotesMode(panel) {
    const textarea = panel.querySelector('[data-role="quotes-input"]');
    const value = textarea ? textarea.value : '';
    const snapshot = checkedSheetSnapshot(deps.loadQuotesSnapshotChecked, panel, 'motto-error');
    if (!snapshot) return;
    const current = snapshot.lib;
    const items = quotesFromInput(value, current);
    // v1.5.1：只有文本框**确实空了**才表示「删除句库」。有字却拆不出任何一句（全是
    // 标题/分隔线/代码块）时拦下说明原因——绝不静默整键删除（v1.5.0 验收发现的丢数据路径）。
    if (!items.length && value.trim()) {
      showInlineError(panel, t('quotes.nothingUsable'), 'motto-error', textarea);
      return;
    }
    const write = deps.saveQuotesChecked({
      enabled: items.length > 0,
      items,
      anchor: rebaseQuoteAnchor(current, items, todayStr())
    }, quotesRawAtOpen);
    if (!write.ok) {
      showInlineError(panel, write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('quotes.quota')), 'motto-error');
      return;
    }
    closeForm();
    deps.render();
  }

  // 文本框没动过（与已存句子逐字相同）就原样沿用已存句子，不再过一遍拆句——「打开设置、
  // 什么都不改、点完成」在任何情况下都不得改动句库。拆句规则幂等是第一道保证，这是第二道。
  function quotesFromInput(value, current) {
    if (current.items.length && value === current.items.join('\n')) return current.items;
    return splitQuoteText(value).items;
  }

  function pickMottoMode(el) {
    const panel = el.closest('.form-sheet-panel');
    if (!panel) return;
    const mode = el.dataset.mode === 'quote' ? 'quote' : 'motto';
    panel.querySelectorAll('[data-role="motto-mode-seg"] button').forEach(btn => {
      const selected = btn.dataset.mode === mode;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    const single = panel.querySelector('[data-role="motto-single"]');
    const quotes = panel.querySelector('[data-role="motto-quotes"]');
    if (single) single.hidden = mode !== 'motto';
    if (quotes) quotes.hidden = mode !== 'quote';
    clearInlineError(panel, 'motto-error');
    if (mode === 'quote') {
      autosizeTextareas(panel);
      paintQuotesCount(panel);
    }
  }

  // 实时告诉用户「存下去会是几句、今天显示哪一句」——拆句规则不必读说明也看得见。
  function paintQuotesCount(panel, current = null) {
    const textarea = panel ? panel.querySelector('[data-role="quotes-input"]') : null;
    const out = panel ? panel.querySelector('[data-role="quotes-count"]') : null;
    if (!textarea || !out) return;
    if (!current) {
      const snapshot = checkedSheetSnapshot(deps.loadQuotesSnapshotChecked, panel, 'motto-error');
      if (!snapshot) return;
      current = snapshot.lib;
    }
    const { total } = splitQuoteText(textarea.value);
    const items = quotesFromInput(textarea.value, current);
    if (!items.length) {
      out.textContent = textarea.value.trim() ? t('quotes.nothingUsable') : t('quotes.countEmpty');
      return;
    }
    const today = quoteForDay({ items, anchor: rebaseQuoteAnchor(current, items, todayStr()) }, todayStr());
    out.textContent = t('quotes.count', { n: items.length, today })
      + (total > items.length ? t('quotes.truncated', { max: QUOTE_MAX_ITEMS }) : '');
  }

  function pickQuotesFile(el) {
    const panel = el.closest('.form-sheet-panel');
    const input = panel ? panel.querySelector('[data-role="quotes-file"]') : null;
    if (input) input.click();
  }

  // 本地读文件，不上传。先按 UTF-8 严格解码，失败再按 GB18030——老的中文 .txt 电子书
  // 多是 GBK 编码，直接当 UTF-8 读会整篇乱码。带 BOM 的 UTF-16 按 BOM 解。
  const QUOTES_FILE_MAX_BYTES = 2 * 1024 * 1024;
  function decodeQuotesFile(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return new TextDecoder('gb18030').decode(bytes);
    }
  }

  // The panel is reused across sheets. Keep the actual draft node so a late
  // async result (file read or theme pack, or its error) cannot spill into a
  // newly opened draft (v1.6.2; shared with the D36 packs in v1.7.0).
  function quoteDraftScope(el) {
    const panel = el.closest('.form-sheet-panel');
    const textarea = panel && panel.querySelector('[data-role="quotes-input"]');
    const sheet = panel && panel.closest('#form-sheet');
    const isCurrentDraft = () => Boolean(textarea && textarea.isConnected && el.isConnected
      && sheet && !sheet.hidden && !sheet.classList.contains('sheet-closing'));
    return { panel, textarea, isCurrentDraft };
  }

  // 追加而不是覆盖：已有的句子不会因为导入第二本书而静默消失；要换掉就先清空文本框。
  // 追加的是**已拆好**的句子——用户在框里看见的就是将要轮播的样子。
  function appendQuotesDraft(panel, textarea, incoming) {
    const existing = textarea.value.replace(/\s+$/, '');
    textarea.value = (existing ? `${existing}\n` : '') + incoming.join('\n');
    autosizeTextareas(panel);
    paintQuotesCount(panel);
  }

  async function loadQuotesFile(input) {
    const { panel, textarea, isCurrentDraft } = quoteDraftScope(input);
    const file = input.files && input.files[0];
    input.value = '';
    if (!isCurrentDraft() || !file) return;
    if (file.size > QUOTES_FILE_MAX_BYTES) {
      showInlineError(panel, t('quotes.fileTooLarge'), 'motto-error');
      return;
    }
    let text = '';
    try {
      text = decodeQuotesFile(await file.arrayBuffer());
    } catch {
      if (isCurrentDraft()) showInlineError(panel, t('quotes.fileUnreadable'), 'motto-error');
      return;
    }
    if (!isCurrentDraft()) return;
    const incoming = splitQuoteText(text).items;
    if (!incoming.length) {
      showInlineError(panel, t('quotes.fileEmpty'), 'motto-error');
      return;
    }
    clearInlineError(panel, 'motto-error');
    appendQuotesDraft(panel, textarea, incoming);
  }

  // D36（v1.7.0）：主题句库从运行时预缓存的 packs/ 读取（SW cache-first，离线可用）。
  // 只追加文本框里还没有的句子——连点两次不会重复；比较对象是「保存时会得到的句子」，
  // 所以框里写成「- 句子」的那一句也算已有。与文件导入一样只改草稿，「完成」才保存。
  // 已有句子的判断放在 await 之后：并发的两次点击按顺序落地，后一次看得见前一次。
  async function addQuotePack(el) {
    const pack = QUOTE_PACKS.find(item => item.id === el.dataset.pack);
    const { panel, textarea, isCurrentDraft } = quoteDraftScope(el);
    if (!pack || !isCurrentDraft()) return;
    let items = [];
    try {
      const response = await fetch(quotePackPath(pack.id));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      items = splitQuoteText(await response.text()).items;
    } catch {
      items = [];
    }
    if (!isCurrentDraft()) return;
    const status = panel.querySelector('[data-role="quote-pack-status"]');
    if (!items.length) {
      if (status) status.textContent = '';
      showInlineError(panel, t('quotes.packUnavailable'), 'motto-error');
      return;
    }
    clearInlineError(panel, 'motto-error');
    const present = new Set(splitQuoteText(textarea.value).items);
    const incoming = items.filter(line => !present.has(line));
    if (!incoming.length) {
      if (status) status.textContent = t('quotes.packAlready');
      return;
    }
    appendQuotesDraft(panel, textarea, incoming);
    const n = incoming.length;
    if (status) status.textContent = plural(n, { one: t('quotes.packAddedOne', { n }), other: t('quotes.packAddedOther', { n }) });
  }

  function resetMottoInput() {
    const input = document.querySelector('#form-sheet [data-role="motto-input"]');
    if (!input) return;
    input.value = defaultMotto();
    input.focus();
  }

  registerSheetDismissGesture();

  return {
    isDocked,
    dockInUse,
    syncDayDock,
    expandRecord,
    openForm,
    openFormSheet,
    openBackupSheet,
    openAdvancedSheet,
    openAnalyticsSheet,
    setAnalyticsReturn,
    analyticsSetPeriod,
    analyticsPickKey,
    analyticsGoPage,
    closeAllForms,
    pickWhatSuggestion,
    clearAutoTag,
    discardDraft,
    notePointerDown,
    isGhostClick,
    analyticsToggleItems,
    analyticsToggleItem,
    copyAnalyticsSummary,
    toggleLongReview,
    openMoreSheet,
    isFormOpen,
    getSheetMode,
    closeForm,
    closeFormSheet,
    closeEditSheet,
    startEdit,
    cancelEdit,
    pickTag,
    pickBucket,
    pickRecordMode,
    pickOvernightEndMode,
    useConflictPlusMinute,
    editConflictEntry,
    pickEditTag,
    commitEdit,
    saveEntry,
    autosizeTextareas,
    updateMainlineHint,
    adoptTagBucket,
    syncCustomDraft,
    toggleStartTime,
    toggleEditStartTime,
    pickEditEndMode,
    handleFormInput,
    saveTagConfig,
    dismissTagMerge,
    setCurrentMainline,
    pickConfigBucket,
    toggleConfigRowDelete,
    toggleConfigRow,
    toggleConfigHistory,
    addConfigRow,
    removeConfigDraftRow,
    previewLocaleDefaults,
    applyLocaleDefaults,
    cancelLocaleDefaults,
    saveMotto,
    resetMottoInput,
    pickMottoMode,
    pickQuotesFile,
    loadQuotesFile,
    addQuotePack,
    handleResponsiveResize
  };
}
