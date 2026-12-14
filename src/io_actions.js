// 时间尺 (time-logger)
// Copyright © 2026 wowayou — https://github.com/wowayou/time-logger
// SPDX-License-Identifier: AGPL-3.0-or-later
// Commercial licensing available on request; contact via the repository above.
import { formatPercent, sortedEntriesFrom } from './stats.js';
import { plural, t } from './i18n.js';
import { fmtDateTime, fmtMins, fmtPlainMins, fmtTs, hhmm, p2 } from './time.js';
import { tagLabel } from './ui.js';

// SPEC-012：sheet 关闭走 class 驱动的收起动画（sheet_controller.js
// animateSheetClose），最长 320ms 兜底才真正 hidden。这里的值必须和那个兜底
// 时长一致——这是时序协调，不是硬同步；将来 animateSheetClose 的动画时长若
// 改变，这个常量需要跟着改。
const SHEET_CLOSE_MS = 320;

// 冲突条数：英文 1 conflict / 2 conflicts，中文两形同值。进度行与导入完成提示共用。
function conflictCountLabel(n) {
  return plural(n, { one: t('io.conflictCountOne', { n }), other: t('io.conflictCountOther', { n }) });
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function createIoActions(deps) {
  // 每个按钮只留最后一次复位定时器（与时间分析的复制反馈同一纪律，v1.15.6）。
  const feedbackTimers = new WeakMap();
  let backupAttempt = 0;
  let importRequest = 0;
  let importShiftMinutes = 0;
  let pendingImport = null;
  let reviewedKey = null;
  let importResolutions = {};

  function viewName(view = deps.state.view) {
    return ({ day: t('period.day'), week: t('period.week'), month: t('period.month'), year: t('period.year') })[view] || view;
  }

  function currentViewTotals() {
    if (deps.state.view === 'day') return deps.computeDay().totals;
    const { start, end } = deps.periodRange();
    return deps.summarizeRange(start, end);
  }

  function mdInline(s) {
    return String(s || '').replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
  }

  function statsParts(totals) {
    const jp = formatPercent(totals.job, totals.total);
    const mp = formatPercent(totals.maintain, totals.total);
    const lp = formatPercent(totals.leak, totals.total);
    const up = formatPercent(totals.unrecorded, totals.total);
    return { jp, mp, lp, up };
  }

  function dataDateRange() {
    const entries = sortedEntriesFrom(deps.load().entries);
    if (!entries.length) return t('io.noEntries');
    return `${fmtTs(entries[0].ts)} - ${fmtTs(entries[entries.length - 1].ts)}`;
  }

  function detailDurationLabel(mins, isOngoing, unrecorded, pendingConfirm) {
    const label = fmtPlainMins(mins);
    const notes = [];
    if (pendingConfirm) notes.push(t('io.notePending'));
    else if (unrecorded) notes.push(t('io.noteUnrecorded'));
    if (isOngoing) notes.push(t('io.noteOngoing'));
    return notes.length ? t('io.noteWrap', { label, notes: notes.join(t('io.noteJoin')) }) : label;
  }

  function currentViewDetailLines() {
    if (deps.state.view === 'day') {
      const day = deps.computeDay();
      if (!day.timeline.length) return [t('io.noLoggedRows')];
      return day.timeline.map(({ e, start, mins, isOngoing, unrecorded, pendingConfirm, tag }) => {
        // v89：无主未记录段（`stats.js` 的 pushUnknownSegment）没有对应条目，`e` 是 null。
        // 此前这里直接读 `e.what`，于是「当天第一条记录不在 00:00」的日子——也就是任何
        // 有前导/中段空白的日子——一点「复制当前视图摘要」就抛 TypeError：异常从事件
        // 处理器里抛出去没人接，剪贴板一个字都不写，界面上也不报错，是纯静默失败
        // （v88 及更早同样中招，非 v89 引入）。渲染侧 `renderTimeline` 早有 `if (!e)`
        // 分支，这里补齐同一形状，措辞复用时间轴的缺口文案，不新增 i18n 键。
        if (!e) {
          return `- ${hhmm(start)} | ${detailDurationLabel(mins, isOngoing, unrecorded, pendingConfirm)} | ${t('timeline.gapWhat')} | #${t('io.noteUnrecorded')}`;
        }
        const safeWhat = mdInline(e.what) || t('io.emptyWhat');
        const safeTag = mdInline(tagLabel(tag) || t('tag.unknown'));
        return `- ${hhmm(start || e.ts)} | ${detailDurationLabel(mins, isOngoing, unrecorded, pendingConfirm)} | ${safeWhat} | #${safeTag}`;
      });
    }
    const rows = deps.summaryRows();
    if (!rows.length) return [t('io.noRows')];
    return rows.map(row => {
      const totals = deps.summarizeRange(row.rangeStart, row.rangeEnd);
      const { jp, mp, lp, up } = statsParts(totals);
      const totalText = totals.total ? fmtMins(totals.total) : t('io.noEntries');
      const pendingText = totals.pending ? t('io.rowPending', { dur: fmtPlainMins(totals.pending) }) : '';
      return t('io.rollupRow', { label: row.label, total: totalText, jp, mp, lp, up, pending: pendingText });
    });
  }

  function currentViewPlanLines() {
    if (deps.state.view !== 'day') return [];
    const day = deps.computeDay();
    return day.planned.map(entry => {
      const safeWhat = mdInline(entry.what) || t('io.emptyWhat');
      const safeTag = mdInline(tagLabel((entry.tags || [])[0]) || t('tag.unknown'));
      return t('io.planRow', { time: hhmm(entry.ts), what: safeWhat, tag: safeTag });
    });
  }

  function buildCurrentViewSummaryMarkdown() {
    const totals = currentViewTotals();
    const { jp, mp, lp, up } = statsParts(totals);
    const totalEntries = deps.load().entries.length;
    const planLines = currentViewPlanLines();
    return [
      t('io.summaryTitle'),
      '',
      t('io.summaryMetaHead'),
      t('io.summaryGeneratedAt', { value: fmtDateTime(new Date()) }),
      t('io.summaryView', { value: viewName() }),
      t('io.summaryPeriod', { value: deps.periodFullLabel() }),
      t('io.summaryDataRange', { value: dataDateRange() }),
      t('io.summaryTotalEntries', { value: totalEntries }),
      '',
      t('io.summaryRatioHead'),
      t('io.summaryTotal', { value: fmtPlainMins(totals.total) }),
      t('io.summaryJob', { pct: jp, dur: fmtPlainMins(totals.job) }),
      t('io.summaryMaintain', { pct: mp, dur: fmtPlainMins(totals.maintain) }),
      t('io.summaryLeak', { pct: lp, dur: fmtPlainMins(totals.leak) }),
      t('io.summaryUnrecorded', { pct: up, dur: fmtPlainMins(totals.unrecorded) }),
      // v89：长段待核默认关闭，所以这一行改成条件输出（与上面 io.rowPending 同一写法）。
      // 无条件输出会让每个从没开过该功能的用户，每份摘要都带一行「其中时长待核：0分钟」。
      ...(totals.pending ? [t('io.summaryPending', { value: fmtPlainMins(totals.pending) })] : []),
      '',
      t('io.summaryDetailHead'),
      ...currentViewDetailLines(),
      ...(planLines.length ? ['', t('io.summaryPlanHead'), ...planLines] : []),
      ''
    ].join('\n');
  }

  function setCopyFeedback(btn, ok, label, fallbackLabel) {
    if (!btn) return;
    const labelEl = btn.querySelector('[data-role="cell-label"]') || btn;
    labelEl.textContent = ok ? label : t('io.copyFailed');
    const status = btn.closest('.more-body')?.querySelector('.backup-status');
    if (ok && status) status.textContent = label;
    btn.classList.toggle('copied', ok);
    clearTimeout(feedbackTimers.get(btn));
    feedbackTimers.set(btn, setTimeout(() => {
      labelEl.textContent = fallbackLabel;
      btn.classList.remove('copied');
    }, 2500));
  }

  function legacyCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    document.body.removeChild(ta);
    return ok;
  }

  function copyText(text, btn, label, fallbackLabel, attempt = null) {
    const current = () => attempt === null || (attempt === backupAttempt && btn.isConnected);
    const done = ok => {
      if (!current()) return;
      setCopyFeedback(btn, ok, label, fallbackLabel);
      if (!ok && attempt !== null) showBackupError(t('io.backupCopyFailed'));
    };
    const fallback = () => {
      if (!current()) return;
      const ok = legacyCopy(text);
      btn?.focus({ preventScroll: true });
      done(ok);
    };
    try {
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(() => done(true), fallback);
        return;
      }
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
    }
    fallback();
  }

  function resolvedTimeZone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
      return '';
    }
  }

  function exportMeta() {
    return {
      exportedAt: new Date().toISOString(),
      sourceTimezoneOffsetMinutes: new Date().getTimezoneOffset(),
      sourceTimeZone: resolvedTimeZone()
    };
  }

  function showBackupError(message) {
    const error = document.querySelector('#form-sheet [data-role="backup-error"]');
    if (!error) return deps.showInfoToast(message);
    error.textContent = message;
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
  }

  function backupJson() {
    backupAttempt++;
    const error = document.querySelector('#form-sheet [data-role="backup-error"]');
    if (error) error.hidden = true;
    const status = document.querySelector('#form-sheet .backup-status');
    if (status) status.textContent = '';
    // 清除上一操作的临时成功提示，尤其是连续重试后读取失败或用户取消时。
    for (const [id, key] of [['copy-btn', 'more.copyJson'], ['backup-download-btn', 'more.save'], ['backup-send-btn', 'more.share']]) {
      const btn = document.getElementById(id);
      if (!btn || !feedbackTimers.has(btn)) continue;
      clearTimeout(feedbackTimers.get(btn));
      btn.querySelector('[data-role="cell-label"]').textContent = t(key);
      btn.classList.remove('copied');
    }
    const snapshot = deps.loadBackupChecked();
    if (!snapshot.ok) {
      showBackupError(t('io.backupFailed', { reason: snapshot.message || '' }));
      return null;
    }
    const { data: d, config, quotes, firstUsedDate } = snapshot;
    return JSON.stringify({
      ...d,
      version: 1,
      meta: exportMeta(),
      config,
      // 起始日只在存在时写入：空串会被 validateImportData 判为非法日期。
      ...(firstUsedDate ? { firstUsedDate } : {}),
      // v1.5.0：文字轮播句库随完整备份走（可选顶层字段，旧版本导入时忽略未知键）。
      ...(quotes.items.length ? { quotes } : {}),
      entries: sortedEntriesFrom(d.entries).map(entry => ({ ...entry }))
    }, null, 2);
  }

  function backupFileName() {
    const now = new Date();
    return `timelog-${now.getFullYear()}${p2(now.getMonth()+1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}.json`;
  }

  function copyJSON() {
    const json = backupJson();
    if (!json) return;
    copyText(json, document.getElementById('copy-btn'), t('io.copied'), t('more.copyJson'), backupAttempt);
  }

  function copyCurrentViewSummary() {
    copyText(buildCurrentViewSummaryMarkdown(), document.getElementById('summary-btn'), t('io.copied'), t('more.copySummary'));
  }

  function bootDiagTime(epochMs) {
    const d = new Date(epochMs);
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }

  function bootDiagGap(gapMin) {
    if (!Number.isFinite(gapMin)) return t('diag.first');
    if (gapMin < 60) return `${gapMin}min`;
    return `${Math.floor(gapMin / 60)}h${p2(gapMin % 60)}m`;
  }

  // 启动诊断样本只含计时/布尔/缓存命中数/固定枚举 SW 态（storage.appendBootDiagSample
  // 的口径），这里只做排版；UA 有助于区分 Safari 与主屏 PWA 的行为差异，一并带上。
  function copyBootDiagnostics() {
    const { samples } = deps.readBootDiag();
    const lines = samples.map(s => [
      bootDiagTime(s.at),
      `v${s.ver || '?'}`,
      t('diag.gap', { value: bootDiagGap(s.gapMin) }),
      s.nav || 'navigate',
      t('diag.swControlled', { value: s.controlled ? t('diag.yes') : t('diag.no') }),
      s.sw ? t('diag.swState', { value: s.sw }) : '',
      t('diag.persisted', { value: s.persisted === true ? t('diag.yes') : s.persisted === false ? t('diag.no') : t('tag.unknown') }),
      s.cache ? t('diag.cache', { name: s.cache, files: plural(s.cacheFiles, { one: t('diag.filesOne', { n: s.cacheFiles }), other: t('diag.filesOther', { n: s.cacheFiles }) }), sets: s.cacheCount > 1 ? t('diag.cacheSets', { n: s.cacheCount }) : '' }) : t('diag.cacheNone'),
      `html ${s.htmlMs}ms`,
      t('diag.module', { ms: s.moduleMs }),
      Number.isFinite(s.fcpMs) && s.fcpMs >= 0 ? t('diag.fcp', { ms: s.fcpMs }) : '',
      t('diag.ready', { ms: s.readyMs }),
      s.standalone ? 'standalone' : t('diag.browser'),
      s.snapshot ? t('diag.snapshotHit') : t('diag.snapshotMiss')
    ].filter(Boolean).join(' · '));
    const text = [
      t('diag.title', { launches: plural(samples.length, { one: t('diag.launchesOne', { n: samples.length }), other: t('diag.launchesOther', { n: samples.length }) }) }),
      `- UA: ${navigator.userAgent}`,
      '',
      ...lines
    ].join('\n');
    copyText(text, document.getElementById('boot-diag-copy-btn'), t('io.copied'), t('more.bootDiagCopy'));
  }

  function backupArtifact() {
    const json = backupJson();
    if (!json) return null;
    const fname = backupFileName();
    let file = null;
    try { file = new File([json], fname, { type: 'application/json' }); } catch {}
    return { json, fname, file };
  }

  function directDownloadBackup({ json, fname }, btn, label) {
    const a = document.createElement('a');
    let url;
    try {
      url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      showBackupError(t('io.backupDownloadFailed'));
      return;
    } finally {
      a.remove();
      if (url) setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    setCopyFeedback(btn, true, t('io.saveCheckDownloads'), label);
  }

  function prefersSystemFileSave() {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua)
      || (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints) > 1);
  }

  function canShareFile(file) {
    if (!file || !canUseSystemShare() || typeof navigator.canShare !== 'function') return false;
    try { return Boolean(navigator.canShare({ files: [file] })); } catch { return false; }
  }

  async function downloadJSON() {
    const artifact = backupArtifact();
    if (!artifact) return;
    const btn = document.getElementById('backup-download-btn');
    const attempt = backupAttempt;
    // iOS Safari/主屏 PWA 对 Blob + a.download 可能只发起请求却不真正落盘，页面也
    // 没有完成事件可核实。文件分享面板能让用户明确选择「存储到文件」及目标目录。
    if (prefersSystemFileSave() && canShareFile(artifact.file)) {
      try {
        await navigator.share({ files: [artifact.file], title: t('io.backupShareTitle', { name: artifact.fname }) });
        if (attempt === backupAttempt) setCopyFeedback(btn, true, t('io.checkFiles'), t('more.save'));
        return;
      } catch (error) {
        // 用户取消代表明确不保存，不能偷偷回退成一个去向不明的浏览器下载。
        if (isShareCancellation(error)) return;
      }
    }
    if (attempt === backupAttempt && btn.isConnected) directDownloadBackup(artifact, btn, t('more.save'));
  }

  function parseImportShiftHours(raw) {
    const value = String(raw || '').trim();
    if (!value) return 0;
    const hours = Number(value);
    return Number.isFinite(hours) ? Math.round(hours * 60) : 0;
  }

  function formatShiftHours(minutes) {
    const hours = minutes / 60;
    return Number.isInteger(hours) ? String(hours) : String(Number(hours.toFixed(2)));
  }

  function sourceOffsetMinutes(imported) {
    const value = imported && imported.meta && imported.meta.sourceTimezoneOffsetMinutes;
    const offset = Number(value);
    return Number.isFinite(offset) ? offset : null;
  }

  function timezoneOffsetLabel(offsetMinutes) {
    const utcOffset = -offsetMinutes;
    const sign = utcOffset >= 0 ? '+' : '-';
    const abs = Math.abs(utcOffset);
    const hours = Math.floor(abs / 60);
    const minutes = abs % 60;
    return `UTC${sign}${hours}${minutes ? `:${p2(minutes)}` : ''}`;
  }

  function suggestedShiftMinutes(imported) {
    const sourceOffset = sourceOffsetMinutes(imported);
    if (sourceOffset === null) return 0;
    return sourceOffset - new Date().getTimezoneOffset();
  }

  function importShiftHint(imported, suggestedMinutes) {
    const sourceOffset = sourceOffsetMinutes(imported);
    if (sourceOffset === null) {
      return t('io.shiftNoMeta');
    }
    const currentOffset = new Date().getTimezoneOffset();
    const sourceZone = imported.meta && imported.meta.sourceTimeZone ? ` ${imported.meta.sourceTimeZone}` : '';
    const base = t('io.shiftBase', { source: timezoneOffsetLabel(sourceOffset), zone: sourceZone, current: timezoneOffsetLabel(currentOffset) });
    if (!suggestedMinutes) return t('io.shiftNone', { base });
    const hours = formatShiftHours(suggestedMinutes);
    // ±1 小时都取单数形（-1 hour）；0.5、1.5 等取复数形。
    return t('io.shiftSuggested', { base, hours: plural(Math.abs(suggestedMinutes) / 60, { one: t('io.shiftHoursOne', { n: hours }), other: t('io.shiftHoursOther', { n: hours }) }) });
  }

  function resetImport() {
    importRequest++;
    pendingImport = null;
    reviewedKey = null;
    importShiftMinutes = 0;
    importResolutions = {};
  }

  function importJSON() {
    resetImport();
    const fileInput = document.getElementById('import-file');
    if (fileInput) {
      fileInput.value = '';
      fileInput.click();
    }
  }

  function cancelImportShift() {
    resetImport();
    deps.closeForm();
  }

  function importConflictSide(label, entry) {
    const side = document.createElement('div');
    side.className = 'import-conflict-side';
    const role = document.createElement('div');
    role.className = 'import-conflict-role';
    role.textContent = label;
    const what = document.createElement('div');
    what.className = 'import-conflict-what';
    what.textContent = entry && entry.what ? entry.what : t('io.emptyWhatFull');
    const tag = entry && Array.isArray(entry.tags) && entry.tags[0] ? tagLabel(entry.tags[0]) : t('io.noteUnrecorded');
    const meta = document.createElement('div');
    meta.className = 'import-conflict-meta';
    meta.textContent = t('io.conflictMeta', { ts: entry && entry.ts ? fmtTs(entry.ts) : t('io.unknownTime'), tag, planned: entry && entry.planned ? t('io.plannedSuffix') : '' });
    side.append(role, what, meta);
    return side;
  }

  function importEntryRow(entry) {
    const row = document.createElement('div');
    row.className = 'import-item';
    const meta = document.createElement('span');
    meta.className = 'import-item-meta';
    const tag = entry && Array.isArray(entry.tags) && entry.tags[0] ? tagLabel(entry.tags[0]) : t('io.noteUnrecorded');
    meta.textContent = t('io.itemMeta', {
      ts: entry && entry.ts ? fmtTs(entry.ts) : t('io.unknownTime'),
      tag,
      planned: entry && entry.planned ? t('io.plannedSuffix') : ''
    });
    const what = document.createElement('span');
    what.className = 'import-item-what';
    what.textContent = entry && entry.what ? entry.what : t('io.emptyWhatFull');
    row.append(meta, what);
    return row;
  }

  // v1.2.0：把「新增 N 条」「已存在跳过 M 条」从光秃秃的计数升级成可展开的逐条清单，
  // 让用户在写入前明明白白看到导入会往时间线里加什么、跳过了什么（冲突项仍在下方
  // 的 import-error 区逐条决策）。清单折叠在 <details> 里，默认收起不撑爆矮视口。
  // v1.2.1（B）：新增项**不需逐条确认**——它们会随「导入」一次性全部写入。清单
  // 只是可选核对，故在新增组前置一句安心文案，并把展开器做得更轻（去掉主线色
  // 强调边框、标题降为 muted），消除“像一份待办勾选表”的错觉（D13 ③ 只要求
  // 不**悄悄**改时间线，可见可审计即满足，不需逐条闸）。
  function paintImportDetail(plan) {
    const host = document.querySelector('#form-sheet [data-role="import-detail"]');
    if (!host) return;
    host.replaceChildren();
    if (!plan) return;
    const section = (kind, entries, label) => {
      if (!entries || !entries.length) return;
      const box = document.createElement('details');
      box.className = `import-group import-group-${kind}`;
      const summary = document.createElement('summary');
      summary.className = 'import-group-head';
      summary.textContent = label;
      box.appendChild(summary);
      const list = document.createElement('div');
      list.className = 'import-item-list';
      entries.forEach(entry => list.appendChild(importEntryRow(entry)));
      box.appendChild(list);
      host.appendChild(box);
    };
    const additions = plan.additions || [];
    const skippedEntries = plan.skippedEntries || [];
    if (additions.length) {
      const note = document.createElement('div');
      note.className = 'import-detail-note';
      note.textContent = t('io.additionsAutoNote');
      host.appendChild(note);
    }
    section('add', additions, t('io.groupAdditions', { n: additions.length }));
    section('skip', skippedEntries, t('io.groupSkipped', { n: skippedEntries.length }));
  }

  function paintImportPlan(plan) {
    reviewedKey = plan.reviewKey;
    paintImportDetail(plan);
    const summary = document.querySelector('#form-sheet [data-role="import-summary"]');
    const error = document.querySelector('#form-sheet [data-role="import-error"]');
    const confirm = document.getElementById('import-confirm-btn');
    const conflicts = plan && plan.conflicts || [];
    const resolvedCount = conflicts.filter(conflict => {
      const resolution = importResolutions[conflict.key];
      return resolution && resolution.signature === conflict.signature;
    }).length;
    const blocked = conflicts.length > resolvedCount;
    if (summary) {
      summary.classList.toggle('is-error', blocked);
      summary.textContent = !plan
        ? ''
        : conflicts.length
          ? t('io.conflictProgress', { conflicts: conflictCountLabel(conflicts.length), n: conflicts.length, done: resolvedCount })
          : t('io.importablePlan', { imported: plan.imported || 0, skipped: plan.skipped || 0 });
    }
    if (confirm) {
      confirm.disabled = blocked;
      confirm.setAttribute('aria-disabled', String(blocked));
    }
    if (!error) return;
    error.replaceChildren();
    if (!conflicts.length) {
      error.hidden = true;
      return;
    }
    const intro = document.createElement('div');
    intro.className = 'import-conflict-intro';
    intro.textContent = t('io.conflictIntro');
    const list = document.createElement('div');
    list.className = 'import-conflict-list';
    conflicts.forEach((conflict, index) => {
      const card = document.createElement('section');
      card.className = 'import-conflict-card';
      const title = document.createElement('div');
      title.className = 'import-conflict-title';
      title.textContent = t('io.conflictTitle', { n: index + 1, kind: conflict.type === 'id' ? t('io.conflictTitleId') : t('io.conflictTitleTime') });
      const actions = document.createElement('div');
      actions.className = 'import-conflict-actions';
      actions.setAttribute('role', 'group');
      actions.setAttribute('aria-label', t('io.conflictActionsAria', { n: index + 1 }));
      const selected = importResolutions[conflict.key];
      [
        ['local', t('io.keepLocal')],
        ['incoming', t('io.useIncoming')],
        ['merge', t('io.mergeText')]
      ].forEach(([action, label]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.action = 'resolve-import-conflict';
        button.dataset.key = conflict.key;
        button.dataset.resolution = action;
        button.textContent = label;
        const active = selected && selected.signature === conflict.signature && selected.action === action;
        button.classList.toggle('active', Boolean(active));
        button.setAttribute('aria-pressed', String(Boolean(active)));
        actions.appendChild(button);
      });
      card.append(
        title,
        importConflictSide(t('io.sideIncoming'), conflict.incoming),
        importConflictSide(t('io.sideLocal'), conflict.local),
        actions
      );
      if (selected && selected.signature === conflict.signature && selected.action === 'merge') {
        const note = document.createElement('div');
        note.className = 'import-conflict-merge-note';
        note.textContent = t('io.mergeNote');
        card.appendChild(note);
      }
      list.appendChild(card);
    });
    error.append(intro, list);
    error.hidden = false;
  }

  // 读写失败只更新提示，不能清掉已核对的冲突卡和选择。
  function importFailure(message, retry = false) {
    const error = document.querySelector('#form-sheet [data-role="import-error"]');
    if (!error) return;
    let failure = error.querySelector('[data-role="import-read-failure"]');
    if (!failure) {
      failure = document.createElement('div');
      failure.dataset.role = 'import-read-failure';
      error.prepend(failure);
    }
    failure.textContent = message;
    if (retry) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cell-action';
      btn.dataset.action = 'retry-import-preview';
      btn.textContent = t('io.retryRead');
      failure.append(btn);
    }
    error.hidden = false;
    failure.scrollIntoView({ block: 'nearest' });
  }

  function checkedImportSnapshot(reader) {
    const snapshot = reader();
    if (snapshot.ok) return snapshot;
    importFailure(snapshot.message || t('io.importQuota'), true);
    return null;
  }

  function importPlan(imported, shiftMinutes, reviewKey) {
    const snapshot = checkedImportSnapshot(deps.loadSnapshotChecked);
    if (!snapshot) return null;
    return deps.mergeImportedEntries(snapshot.data, imported.entries, { shiftMinutes, reviewKey });
  }

  function previewImportShift(raw) {
    if (!pendingImport) return;
    const nextShift = parseImportShiftHours(raw);
    const plan = importPlan(pendingImport, nextShift);
    if (!plan) return;
    importShiftMinutes = nextShift;
    importResolutions = {};
    paintImportPlan(plan);
  }

  function retryImportPreview() {
    if (!pendingImport) return;
    const nextShift = parseImportShiftHours(document.getElementById('import-shift-hours').value);
    const plan = importPlan(pendingImport, nextShift);
    if (!plan) return;
    if (plan.reviewKey !== reviewedKey) importResolutions = {};
    importShiftMinutes = nextShift;
    paintImportPlan(plan);
  }

  function refreshImportReview(plan) {
    importResolutions = {};
    paintImportPlan(plan);
    const error = document.querySelector('#form-sheet [data-role="import-error"]');
    if (error && plan.resolutionError) {
      const message = document.createElement('div');
      message.className = 'import-resolution-error';
      message.textContent = plan.resolutionError;
      error.prepend(message);
      error.hidden = false;
      message.scrollIntoView({ block: 'nearest' });
    }
  }

  function resolveImportConflict(key, action) {
    if (!pendingImport || !['local', 'incoming', 'merge'].includes(action)) return;
    const plan = importPlan(pendingImport, importShiftMinutes, reviewedKey);
    if (!plan) return;
    if (plan.stale) return refreshImportReview(plan);
    const conflict = (plan.conflicts || []).find(item => item.key === key);
    if (!conflict) return;
    importResolutions[key] = { action, signature: conflict.signature };
    paintImportPlan(plan);
  }

  function applyImportedData(imported, shiftMinutes) {
    const snapshot = checkedImportSnapshot(deps.loadSnapshotChecked);
    if (!snapshot) return false;
    const configSnapshot = checkedImportSnapshot(deps.loadConfigSnapshotChecked);
    if (!configSnapshot) return false;
    const { data: current, raw } = snapshot;
    const { config: currentConfig, raw: configRaw } = configSnapshot;
    const plan = deps.mergeImportedEntries(current, imported.entries, { shiftMinutes, reviewKey: reviewedKey, resolutions: importResolutions });
    if (!plan.ok) {
      refreshImportReview(plan);
      return false;
    }
    const nextConfig = deps.mergeImportedConfig(currentConfig, imported.config);
    const write = deps.saveRecordsAndConfigChecked(plan.data, raw, nextConfig, configRaw, () => {
      resetImport();
      const confirm = document.getElementById('import-confirm-btn');
      confirm.disabled = true;
      confirm.setAttribute('aria-disabled', 'true');
      const body = document.querySelector('#form-sheet .import-shift-body');
      const error = body.querySelector('[data-role="import-error"]');
      body.replaceChildren(error);
      body.scrollTop = 0;
      error.textContent = t('io.importRollbackFailed');
      error.hidden = false;
      document.querySelector('#form-sheet .sh-cancel').focus({ preventScroll: true });
      deps.render();
    });
    if (!write) return false;
    if (!write.ok) {
      const reason = write.message || (write.reason === 'concurrent' ? t('toast.concurrentWrite') : t('io.importQuota'));
      importFailure(write.restored ? t('io.configSaveFailed', { reason }) : t('io.importNotSaved', { reason }));
      return false;
    }
    // 记录与 config 都已落库后才接起始日：它单调不减且纯展示，失败不需要回滚。
    deps.adoptImportedFirstUsedDate(imported.firstUsedDate);
    // 句库同样排在记录与 config 之后、本机优先；写不下（配额）不回滚已导入的记录，
    // 但必须在完成提示里说出来，不能静默丢。
    const quotes = deps.adoptImportedQuotes(imported.quotes);
    deps.render();
    // SPEC-012：不在这里亮 toast——调用方（confirmImportShift）先关表单 sheet，
    // 等关闭动画收尾之后再显示，避免正在滑出的 sheet（z-index 更高）盖住 toast。
    return {
      imported: plan.imported,
      skipped: plan.skipped,
      resolvedConflicts: plan.resolvedConflicts || 0,
      quotesFailure: quotes.ok ? '' : quotes.reason
    };
  }

  function confirmImportShift() {
    const input = document.getElementById('import-shift-hours');
    importShiftMinutes = parseImportShiftHours(input ? input.value : '0');
    const imported = pendingImport;
    if (!imported) return;
    const result = applyImportedData(imported, importShiftMinutes);
    if (!result) return;
    resetImport();
    deps.closeForm();
    const quotesWarning = result.quotesFailure === 'denied' ? t('io.quotesImportDenied')
      : result.quotesFailure === 'invalid' ? t('io.quotesImportInvalid')
      : result.quotesFailure === 'concurrent' ? t('io.quotesImportChanged')
        : result.quotesFailure ? t('io.quotesNotImported') : '';
    const message = t('io.importDone', { imported: result.imported, skipped: result.skipped, conflicts: conflictCountLabel(result.resolvedConflicts) })
      + quotesWarning;
    // SPEC-012：sheet 关闭动画播完（或 reduced-motion 下没有动画）之后才亮 toast，
    // 让它出现在一个干净的、没有 sheet 遮挡的屏幕上；而不是和 v73 一样在 sheet
    // 还在滑出时就亮起、被半透明遮罩盖过去。
    // 句库单独写入。部分成功时在返回的备份面板保留说明，避免只闪过三秒。
    if (quotesWarning) showBackupError(t('io.partialImport', { reason: quotesWarning.trim() }));
    if (prefersReducedMotion()) deps.showInfoToast(message);
    else setTimeout(() => deps.showInfoToast(message), SHEET_CLOSE_MS);
  }

  function handleImport(event) {
    const file = event.target.files[0];
    if (!file) return;
    // 返回、重开或重新选文件后，旧回调不能把正在使用的面板换成导入检查。
    const opener = document.querySelector('#form-sheet [data-action="import-json"]');
    if (!opener) return;
    const request = ++importRequest;
    const current = () => request === importRequest && opener.isConnected;
    const reader = new FileReader();
    const fail = () => {
      if (current()) deps.openFormSheet({ mode: 'import-shift', importEarlyError: t('io.readFileFailed') });
    };
    reader.onerror = fail;
    reader.onabort = fail;
    reader.onload = e => {
      if (!current()) return;
      let imported;
      try { imported = JSON.parse(e.target.result); }
      catch {
        deps.openFormSheet({ mode: 'import-shift', importEarlyError: t('io.parseFailed') });
        return;
      }
      const checked = deps.validateImportData(imported);
      if (!checked.ok) {
        deps.openFormSheet({ mode: 'import-shift', importEarlyError: checked.msg });
        return;
      }
      pendingImport = imported;
      importShiftMinutes = suggestedShiftMinutes(imported);
      importResolutions = {};
      deps.openFormSheet({
        mode: 'import-shift',
        importShiftHours: formatShiftHours(importShiftMinutes),
        importShiftHint: importShiftHint(imported, importShiftMinutes)
      });
      requestAnimationFrame(() => {
        if (pendingImport !== imported) return;
        const plan = importPlan(imported, importShiftMinutes);
        if (plan) paintImportPlan(plan);
      });
    };
    event.target.value = '';
    try { reader.readAsText(file); }
    catch (error) {
      if (!(error instanceof DOMException)) throw error;
      fail();
    }
  }

  function canUseSystemShare() {
    return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  }

  function isShareCancellation(error) {
    return Boolean(error && error.name === 'AbortError');
  }

  async function shareJSON() {
    // v43: 分享按钮常显（不再靠能力检测 reveal——那套在 footer→更多 迁移后时序丢失，
    // iOS 上卡在隐藏态，P24）。无 Web Share 能力时回退下载完整备份，保证永远不是死按钮。
    const artifact = backupArtifact();
    if (!artifact) return;
    const btn = document.getElementById('backup-send-btn');
    const attempt = backupAttempt;
    if (!canUseSystemShare()) return directDownloadBackup(artifact, btn, t('more.share'));
    if (canShareFile(artifact.file)) {
      try {
        await navigator.share({ files: [artifact.file], title: t('io.backupShareTitle', { name: artifact.fname }) });
        if (attempt === backupAttempt) setCopyFeedback(btn, true, t('io.shareDone'), t('more.share'));
        return;
      } catch (error) {
        if (isShareCancellation(error)) return;
      }
    }
    try {
      if (attempt !== backupAttempt || !btn.isConnected) return;
      await navigator.share({ title: t('io.backupShareTitle', { name: artifact.fname }), text: artifact.json });
      if (attempt === backupAttempt) setCopyFeedback(btn, true, t('io.shareDone'), t('more.share'));
      return;
    } catch (error) {
      if (isShareCancellation(error)) return;
    }
    if (attempt === backupAttempt && btn.isConnected) directDownloadBackup(artifact, btn, t('more.share'));
  }

  return {
    copyBootDiagnostics,
    copyCurrentViewSummary,
    copyJSON,
    downloadJSON,
    importJSON,
    cancelImportShift,
    confirmImportShift,
    handleImport,
    previewImportShift,
    retryImportPreview,
    resolveImportConflict,
    shareJSON
  };
}
