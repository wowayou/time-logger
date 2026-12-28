import { expect, test } from './startup_fixture.js';
import { readFile } from 'node:fs/promises';
import { openCfgRow } from './cfg_fixture.js';
import { FIXED_NOW, STATES, VIEWPORTS, boot, expectNoHorizontalOverflow, openAdvancedSheet, openBackupMenu, openBackupSheet, routeStaticOrigin, trackDialogs } from './ui_fixture.js';

async function setFormTimestamp(page, selector, value) {
  await page.locator(selector).evaluate((input, next) => {
    input.value = next;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

async function setPlannedEditTimestamp(page, value) {
  const input = page.locator('[data-role="edit-wheel"] [data-role="text"]');
  await input.fill(value.replace('T', ' '));
  await input.evaluate(element => element.dispatchEvent(new Event('change', { bubbles: true })));
}

async function selectSleepTag(page) {
  await page.locator('[data-action="pick-form-bucket"][data-bucket="maintain"]').click();
  // 正文「睡觉」已触发预选。重按当前归类保留预选，再显式取消并手选回来。
  const sleep = page.getByRole('button', { name: '选择标签：睡觉' });
  await expect(sleep).toHaveAttribute('aria-pressed', 'true');
  await sleep.click();
  await expect(sleep).toHaveAttribute('aria-pressed', 'false');
  await sleep.click();
  await expect(sleep).toHaveAttribute('aria-pressed', 'true');
}

for (const width of VIEWPORTS) {
  for (const state of STATES) {
    test(`no horizontal overflow at ${width}px with ${state}`, async ({ page }) => {
      await boot(page, width, state);
      await expectNoHorizontalOverflow(page);
      await page.getByRole('button', { name: '周视图' }).click();
      await expect(page.locator('#period-label')).toHaveAttribute('aria-label', /周/);
      await expectNoHorizontalOverflow(page);
      if (state === 'yesterday-residual') {
        await page.getByRole('button', { name: '天视图' }).click();
        await expect(page.locator('#ruler')).toContainText('这一天还没有记录');
      }
    });
  }
}

for (const share of [false, true]) {
  test(`more sheet keeps layout and always shows the send button (share ${share ? 'present' : 'absent'})`, async ({ page }) => {
    await boot(page, 320, 'one-record', share);
    await openBackupSheet(page);
    // v43: 分享按钮常显——不再随 Web Share 能力显隐（旧 reveal 时序在 footer→更多
    // 迁移后丢失，iOS 卡隐藏态，P24）；无能力时点击回退下载。两种能力状态下都在。
    await expect(page.locator('#backup-send-btn')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    // P21: every visible cell row must sit fully inside its own cell-group —
    // the group must never clip a trailing row (更多菜单「分享备份」被拦腰裁半).
    const clipped = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('.more-body .cell-group').forEach(group => {
        const g = group.getBoundingClientRect();
        group.querySelectorAll(':scope > *').forEach(row => {
          if (row.hidden) return;
          const r = row.getBoundingClientRect();
          if (r.bottom > g.bottom + 1 || r.top < g.top - 1) out.push(row.textContent.trim().slice(0, 12));
        });
      });
      return out;
    });
    expect(clipped).toEqual([]);
  });
}

test('mobile more sheet follows the grabber: short pulls rebound and long pulls dismiss', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await openBackupMenu(page);
  const grabberBox = await page.locator('.sh-grab').boundingBox();
  // CSS 写的是 height:44px，但 boundingBox() 会随视口宽度产生亚像素浮动——实测
  // 375px→44.000003814、390px→44、412px→43.999998092，最后一个就会让原来的
  // `>= 44` 假红（本仓库两次全量里都飘过）。取整后比较：44px 可点区红线一字
  // 不放宽（真的 43px 取整仍是 43、照样红），被吸收的只有浮点噪声。
  expect(Math.round(grabberBox.height)).toBeGreaterThanOrEqual(44);
  const dragGrabber = async distance => {
    await page.evaluate(({ box, dy }) => {
      const grabber = document.elementFromPoint(box.x + box.width / 2, box.y + box.height - 6);
      if (!grabber) throw new Error('expanded grabber hit target is missing');
      const fire = (type, y) => grabber.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 17,
        pointerType: 'touch',
        clientX: 180,
        clientY: y
      }));
      const startY = box.y + box.height - 6;
      fire('pointerdown', startY);
      fire('pointermove', startY + dy);
      fire('pointerup', startY + dy);
    }, { box: grabberBox, dy: distance });
  };

  await dragGrabber(30);
  await expect(page.locator('#form-sheet')).toBeVisible();
  await expect(page.locator('.form-sheet-panel')).toHaveAttribute('data-mode', 'more');
  await dragGrabber(100);
  await expect(page.locator('#form-sheet')).toBeHidden();
});

test('375px header hides title without overflowing', async ({ page }) => {
  await boot(page, 375, 'one-record');
  await expect(page.locator('.hdr-title')).toBeHidden();
  await expect(page.locator('#usage-day')).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

// v61：里程碑改从数据派生。安装日只做诊断，不再上 header——所以导入更早的历史
// 现在**应该**把「记录历程」拉长，这与 v60 之前「不倒拨」的旧语义正好相反。
test('milestones derive from records, not from the local install date', async ({ page }) => {
  await boot(page, 375, 'yesterday-residual', false, FIXED_NOW);
  // 只有 06-28T23:00 一条真实记录（今天的尾占位不算）：历程 06-28→06-29 = 2 天。
  await expect(page.locator('#usage-day')).toHaveText('记录历程第 2 天 · 已记录 1 天');
  // 安装日仍写入备查，但不再驱动任何用户可见文案。
  expect(await page.evaluate(() => localStorage.getItem('timelog.firstUsedDate'))).toBe('2026-06-28');

  await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries.push({ id: 'imported-old', ts: '2026-05-01T08:00', what: '更早历史', tags: ['求职推进'] });
    localStorage.setItem('timelog.v1', JSON.stringify(data));
  });
  await page.getByRole('button', { name: '周视图' }).click();
  // 最早真实记录退到 05-01：历程按数据拉长到 60 天，已记录 +1（多了 05-01 这天）。
  await expect(page.locator('#usage-day')).toHaveText('记录历程第 60 天 · 已记录 2 天');
  expect(await page.evaluate(() => localStorage.getItem('timelog.firstUsedDate'))).toBe('2026-06-28');
});

test('milestones ignore planned entries and empty placeholders', async ({ page }) => {
  await boot(page, 375, 'empty', false, FIXED_NOW);
  // 空数据：不编造里程碑。
  await expect(page.locator('#usage-day')).toBeHidden();

  await page.evaluate(() => {
    localStorage.setItem('timelog.v1', JSON.stringify({
      entries: [
        // 空占位＝「这段没记」，不算记过。
        { id: 'ph', ts: '2026-06-20T08:00', what: '', tags: [] },
        // 计划＝未来意图，不算记过。
        { id: 'plan', ts: '2026-06-21T08:00', what: '未来计划', tags: ['求职推进'], planned: true },
        { id: 'real', ts: '2026-06-27T08:00', what: '真实记录', tags: ['求职推进'] }
      ]
    }));
  });
  // 不能 reload：fixture 走 addInitScript，每次导航都会把数据重写回 empty。
  await page.getByRole('button', { name: '周视图' }).click();
  // 只有 06-27 那条算数：历程 06-27→06-29 = 3 天，已记录 1 天。
  await expect(page.locator('#usage-day')).toHaveText('记录历程第 3 天 · 已记录 1 天');
});

test('回到今天 only appears after leaving today, with a persistent 今天 badge while on it (R5)', async ({ page }) => {
  await boot(page, 500, 'one-record', false, FIXED_NOW);
  // FIXED_NOW = 2026-06-29T12:34:30 → boots on today; button hidden, badge shown.
  await expect(page.locator('#today-btn')).toBeHidden();
  await expect(page.locator('.period-today-badge')).toHaveText('今天');
  await expectNoHorizontalOverflow(page);

  // While on today, the button is hidden — the date-nav grid must collapse to 3
  // explicit columns, not leave its 4th (76px+) track reserved as dead space
  // (explicit grid tracks otherwise stay reserved even when their item is
  // display:none — R5's .date-nav:has(#today-btn[hidden]) fix).
  const colsWhileHidden = await page.evaluate(() =>
    getComputedStyle(document.querySelector('.date-nav')).gridTemplateColumns.split(' ').length);
  expect(colsWhileHidden).toBe(3);

  // Leaving today (shift to yesterday) reveals the button, drops the badge, and
  // the grid regains its 4th column now that there's a real item for it.
  await page.locator('[data-action="shift-period"][data-delta="-1"]').click();
  await expect(page.locator('#today-btn')).toBeVisible();
  await expect(page.locator('.period-today-badge')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  const colsWhileVisible = await page.evaluate(() =>
    getComputedStyle(document.querySelector('.date-nav')).gridTemplateColumns.split(' ').length);
  expect(colsWhileVisible).toBe(4);

  // 回到今天 returns to today and restores the collapsed/badge state.
  await page.locator('#today-btn').click();
  await expect(page.locator('#today-btn')).toBeHidden();
  await expect(page.locator('.period-today-badge')).toHaveText('今天');
});

test('回到本周/本月/本年 stay hidden while the current period still contains today', async ({ page }) => {
  await boot(page, 500, 'empty', false, FIXED_NOW);
  for (const tab of ['周视图', '月视图', '年视图']) {
    await page.getByRole('button', { name: tab }).click();
    await expect(page.locator('#today-btn')).toBeHidden();
    await page.locator('[data-action="shift-period"][data-delta="-1"]').click();
    await expect(page.locator('#today-btn')).toBeVisible();
    await page.locator('#today-btn').click();
    await expect(page.locator('#today-btn')).toBeHidden();
  }
});

test('new entry shows continuation context and recomputes start', async ({ page }) => {
  await boot(page, 768, 'tail-placeholder', false, FIXED_NOW);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  const panel = page.locator('.form-sheet-panel');
  await expect(panel).toBeFocused();
  await expect(page.locator('[data-role="start-time-label"]')).toHaveText('10:00');
  await expect(page.locator('[data-role="duration-label"]')).not.toBeEmpty();
  // v47 R6：记录卡不再有常驻图标按钮；tooltip 不自动显示的不变量改测一个仍带
  // data-tip 的按钮（header「···」）——无 hover 时自定义 tooltip 的 ::after 应隐藏。
  const tooltipVisibility = await page.locator('[data-action="open-more"]').first()
    .evaluate(btn => getComputedStyle(btn, '::after').visibility);
  expect(tooltipVisibility).toBe('hidden');

  await page.locator('[data-action="toggle-start-time"]').click();
  // SPEC-006 C: the log-mode wheel/desktop picker mounts inside start-time-section,
  // not plan-time-row — `.first()` used to mask a wrong-mount bug (both rows carry
  // their own [data-role="form-wheel-mount"], and only one is supposed to be the
  // real target). Scope explicitly to the section the trigger actually reveals.
  const startSection = page.locator('[data-role="start-time-section"]');
  await expect(startSection.locator('[data-role="form-wheel-mount"]')).toBeVisible();
  await expect(startSection.locator('[data-role="text"]')).toBeVisible();

  await startSection.locator('[data-role="text"]').fill('2026-06-29 09:30');
  await startSection.locator('[data-role="text"]').blur();
  await expect(page.locator('[data-role="start-time-label"]')).toHaveText('09:30');
});

test('new entry in log mode keeps plan-time-row genuinely hidden on first render (SPEC-006 C)', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  const planRow = page.locator('[data-role="plan-time-row"]');
  // Before the fix this row was hidden only via a CSS class with no matching
  // stylesheet rule (styles.css never defines .hidden) — genuinely visible despite
  // looking hidden in the template. The real `hidden` attribute is what both the
  // mount-routing logic (getFormWheelMount) and the browser's rendering agree on.
  await expect(planRow).toHaveAttribute('hidden', '');
  await expect(planRow).toBeHidden();
});

test('past-day continuation settles at day end and restores selected date', async ({ page }) => {
  await boot(page, 768, 'yesterday-residual', false, FIXED_NOW, -1);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();

  await expect(page.locator('#form-sheet-title')).toHaveText('补记 · 6月28日');
  await expect(page.locator('.form-sheet-what')).toHaveText('写下这一段做了什么');
  // v77：起点由 23:00 改为 23:01。本用例的主张是「结算终点落在日末」，起点只是
  // 顺带写死的——而写死的那个值正是本次判定为缺陷的旧默认（尾点 23:00 是真实
  // 记录，返回它自身的 ts 会恒撞同刻冲突）。终点仍必须是 24:00，时长随之 59min。
  await expect(page.locator('[data-role="start-time-label"]')).toHaveText('23:01');
  await expect(page.locator('[data-role="end-label"]')).toHaveText('24:00');
  await expect(page.locator('[data-role="duration-label"]')).toHaveText('59min');
});

test('continuation save fills tail placeholder and opens unrecorded segment', async ({ page }) => {
  await boot(page, 768, 'tail-placeholder', false, FIXED_NOW);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.locator('#form-what').fill('写方案');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  const completed = entries.find(entry => entry.id === 'today-open');
  const opened = entries.find(entry => entry.ts === '2026-06-29T12:34' && entry.what === '');
  expect(completed).toMatchObject({ ts: '2026-06-29T10:00', what: '写方案', tags: ['求职推进'] });
  expect(opened).toMatchObject({ what: '', tags: [] });
  // v56 文案单职责：占位行标题「还没记」，时长列「已 X」——不再有「未记录·进行中」复读。
  await expect(page.locator('.entry.placeholder .e-what')).toHaveText('还没记');
  await expect(page.locator('.entry.placeholder .e-dur')).toContainText('已 ');
});

test('yesterday tail explicitly saved only to 24:00 does not create today placeholder', async ({ page }) => {
  await boot(page, 768, 'yesterday-placeholder', false, FIXED_NOW, -1);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.getByRole('button', { name: '只记到 24:00' }).click();
  await page.locator('#form-what').fill('补完昨天');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ id: 'yesterday-open', ts: '2026-06-28T23:00', what: '补完昨天', tags: ['求职推进'] });
  await expect(page.locator('#period-label')).toContainText('2026/06/28');
});

test('first record with earlier start creates real segment and open placeholder', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.locator('[data-action="toggle-start-time"]').click();
  await page.locator('[data-role="text"]').fill('2026-06-29 06:30');
  await page.locator('[data-role="text"]').blur();
  await page.locator('#form-what').fill('准备面试');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries).toHaveLength(2);
  expect(entries.find(entry => entry.ts === '2026-06-29T06:30')).toMatchObject({ what: '准备面试', tags: ['求职推进'] });
  expect(entries.find(entry => entry.ts === '2026-06-29T12:34')).toMatchObject({ what: '', tags: [] });
});

test('reverse backfill settles at the right neighbor entry', async ({ page }) => {
  await boot(page, 768, 'empty', false, '2026-06-29T20:30:00');
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.locator('[data-action="toggle-start-time"]').click();
  await page.locator('[data-role="text"]').fill('2026-06-29 18:00');
  await page.locator('[data-role="text"]').blur();
  await page.locator('#form-what').fill('晚间推进');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();

  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.locator('[data-action="toggle-start-time"]').click();
  await page.locator('[data-role="text"]').fill('2026-06-29 14:00');
  await page.locator('[data-role="text"]').blur();

  await expect(page.locator('[data-role="start-time-label"]')).toHaveText('14:00');
  await expect(page.locator('[data-role="end-label"]')).toHaveText('18:00');
  await expect(page.locator('[data-role="duration-label"]')).toHaveText('4h');

  await page.locator('#form-what').fill('午后补录');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries.find(entry => entry.ts === '2026-06-29T14:00')).toMatchObject({ what: '午后补录', tags: ['求职推进'] });
  expect(entries.find(entry => entry.ts === '2026-06-29T18:00')).toMatchObject({ what: '晚间推进', tags: ['求职推进'] });
  expect(entries.find(entry => entry.ts === '2026-06-29T20:30')).toMatchObject({ what: '', tags: [] });
});

test('cross-day reload restores the previously selected date', async ({ page }) => {
  await boot(page, 768, 'yesterday-residual', false, '2026-06-30T00:05:00', -1);
  await expect(page.locator('#period-label')).toContainText('2026/06/29');
  await expect(page.locator('#timeline')).toContainText('昨日残留记录');

  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));

  await expect(page.locator('#period-label')).toContainText('2026/06/29');
  await expect(page.locator('#timeline')).toContainText('昨日残留记录');
});

test('closed cross-day segment is sliced into the selected day timeline', async ({ page }) => {
  await boot(page, 768, 'cross-day-shifted', false, '2026-06-30T12:34:30');

  await expect(page.locator('#period-label')).toContainText('2026/06/30');
  await expect(page.locator('#timeline')).toContainText('跨日切片记录');
  await expect(page.locator('.entry.placeholder .e-what')).toHaveText('还没记');
  // v47 R4：日视图尺子改 hero 结论卡——不再有百分比文字。切片生效＝维持有非零净时长
  // （2h35m 的睡觉从昨日切进今天），而非整天未记录（那样维持会是 0）。
  await expect(page.locator('#ruler')).toContainText(/维持 2h/);

  const visibleTimes = await page.locator('.entry .e-time').allTextContents();
  expect(visibleTimes).toEqual(['02:35', '00:00']);
});

test('same-minute placeholder save reuses timestamp without duplicate', async ({ page }) => {
  await boot(page, 768, 'now-placeholder', false, FIXED_NOW);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.locator('#form-what').fill('刚开始');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ id: 'open-now', ts: '2026-06-29T12:34', what: '刚开始', tags: ['求职推进'] });
});

test('new entry still shows inline same-time conflict', async ({ page }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.locator('[data-action="toggle-start-time"]').click();
  await page.locator('[data-role="text"]').fill('2026-06-29 09:00');
  await page.locator('[data-role="text"]').blur();
  await page.locator('#form-what').fill('重复时间');
  await page.getByRole('button', { name: '保存时间记录' }).click();

  await expect(page.locator('[data-role="conflict-error"]')).toContainText('同一时刻已有');
  await expect(page.locator('[data-role="conflict-error"]')).toContainText('编辑那条');
  await expect(page.locator('[data-role="conflict-error"]')).toContainText('用+1min');
});

test('clicking 编辑那条 on a conflict closes-and-reopens cleanly (R1 close-animation reentrancy)', async ({ page }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.locator('[data-action="toggle-start-time"]').click();
  await page.locator('[data-role="text"]').fill('2026-06-29 09:00');
  await page.locator('[data-role="text"]').blur();
  await page.locator('#form-what').fill('重复时间');
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('[data-role="conflict-error"]')).toContainText('编辑那条');

  // editConflictEntry closes the new-sheet and immediately reopens an edit-sheet
  // for the conflicting entry in the same tick — R1's close animation must not
  // leave the sheet hidden or wipe the freshly-opened edit content.
  await page.locator('[data-role="conflict-error"] button', { hasText: '编辑那条' }).click();
  await expect(page.locator('#form-sheet')).toBeVisible();
  await expect(page.locator('.form-sheet-panel')).toHaveAttribute('data-mode', 'edit');
  await expect(page.locator('.form-sheet-panel')).toHaveAttribute('data-id', 'today-1');
  await expect(page.locator('#form-sheet')).not.toHaveClass(/sheet-closing/);
});

test('help close is a text button and import shift dialog stays custom', async ({ page }) => {
  await boot(page, 375, 'empty');
  // v38：header「?」已删，说明入口在「···」更多菜单里。
  await openBackupMenu(page);
  await page.getByRole('button', { name: '打开说明' }).click();
  await expect(page.locator('.help-body')).toBeVisible();
  await expect(page.locator('.form-sheet-panel')).toBeFocused();
  // v34 C 语法：sheet 头部是「关闭」文字按钮，不再是 icon。
  await expect(page.getByRole('button', { name: '关闭说明' })).toHaveText('关闭');

  // v41 导航栈：说明从「更多」下钻进入，Esc 返回「更多」而非整层关闭；
  // 因此无需再次点 header，直接在「更多」里点导入即可。
  await page.keyboard.press('Escape');
  await expect(page.locator('#form-sheet-title')).toHaveText('更多');

  // v84：备份四项移进「备份与导入」二级页，导入从那里进。
  await page.locator('[data-action="open-backup"]').click();
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入 JSON 备份' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'timelog-empty.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ version: 1, entries: [] }))
  });
  await expect(page.locator('#form-sheet-title')).toContainText('导入检查');
  await expect(page.locator('#import-shift-hours')).toBeVisible();
  // 导入弹框同样从「更多」下钻，取消返回「更多」。
  await page.getByRole('button', { name: '取消导入' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
});

// 首用日自 v61 起是**纯诊断值**（不再驱动 header 里程碑），但仍必须随完整备份
// 往返——删掉主屏 PWA 换图标会清掉 localStorage，诊断线索不该就此断掉。
// 导入只准把它往更早挪，不得倒拨。
test('full backup carries the diagnostic firstUsedDate and import never rolls it back', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW, null, -480);
  const dialogs = trackDialogs(page);

  await openBackupSheet(page);
  const restore = async payload => {
    // 导入从「更多」下钻进入，成功后按 v41 导航栈回到「更多」而不是整层关闭，
    // 所以第二轮直接复用同一张「更多」，不需要重开 header 菜单。
    await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '导入 JSON 备份' }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles({
      name: 'timelog-restore.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(payload))
    });
    await expect(page.locator('#form-sheet-title')).toContainText('导入检查');
    await page.getByRole('button', { name: '确认导入' }).click();
  };

  await restore({
    version: 1,
    firstUsedDate: '2026-06-28',
    entries: [{ id: 'restored', ts: '2026-06-29T09:00', what: '恢复的记录', tags: ['求职推进'] }]
  });
  await expect.poll(async () => page.evaluate(() => localStorage.getItem('timelog.firstUsedDate'))).toBe('2026-06-28');

  // 再导入一份起始日更晚的备份：诊断值不得倒拨回去。
  await restore({
    version: 1,
    firstUsedDate: '2026-06-29',
    entries: [{ id: 'restored-2', ts: '2026-06-29T11:00', what: '第二份备份', tags: ['求职推进'] }]
  });
  await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.length)).toBe(2);
  expect(await page.evaluate(() => localStorage.getItem('timelog.firstUsedDate'))).toBe('2026-06-28');

  // 导出侧必须真的把起始日写进备份，否则上面的恢复路径永远拿不到它。
  await page.evaluate(() => {
    window.__exported = null;
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: payload => Boolean(payload.files) });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async payload => { window.__exported = await payload.files[0].text(); }
    });
  });
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
  await page.locator('#backup-send-btn').click();
  await expect.poll(() => page.evaluate(() => window.__exported && JSON.parse(window.__exported).firstUsedDate)).toBe('2026-06-28');
  expect(dialogs.count).toBe(0);
});

test('JSON import shifts time, merges config, and export stays sorted', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW, null, -480);
  const imported = {
    version: 1,
    entries: [
      { id: 'later', ts: '2026-06-28T20:00', what: '晚间导入', tags: ['导入主线'] },
      { id: 'earlier', ts: '2026-06-28T08:00', what: '清晨导入', tags: ['拉伸'] }
    ],
    config: {
      mainline: ['导入主线'],
      chips: [{ name: '拉伸', bucket: 'maintain', longOk: true }]
    }
  };
  const dialogs = trackDialogs(page);

  const chooserPromise = page.waitForEvent('filechooser');
  await openBackupSheet(page);
  await page.getByRole('button', { name: '导入 JSON 备份' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'timelog-import.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(imported))
  });
  await expect(page.locator('#form-sheet-title')).toContainText('导入检查');
  await expect(page.locator('#import-shift-hours')).toHaveValue('0');
  await page.locator('#import-shift-hours').fill('1');
  await page.getByRole('button', { name: '确认导入' }).click();

  await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.length)).toBe(2);
  // SPEC-006 B: import success now surfaces via #info-toast, not a native alert().
  // SPEC-012: toContainText matches hidden/occluded text too (v73's regression
  // slipped through exactly this gap) — assert real visibility, and that the
  // toast is genuinely the topmost element at its own position (it must render
  // above the "更多" sheet that returnToMore reopens, see styles.css note).
  const importToast = page.locator('#info-toast');
  await expect(importToast).toBeVisible();
  await expect(importToast.locator('[data-role="info-message"]')).toContainText('导入完成');
  const importToastOnTop = await page.evaluate(() => {
    const el = document.getElementById('info-toast');
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top === el || el.contains(top);
  });
  expect(importToastOnTop).toBe(true);
  expect(dialogs.count).toBe(0);
  const stored = await page.evaluate(() => ({
    data: JSON.parse(localStorage.getItem('timelog.v1')),
    config: JSON.parse(localStorage.getItem('timelog.config'))
  }));
  expect(stored.data.entries.map(entry => entry.ts)).toEqual(['2026-06-28T09:00', '2026-06-28T21:00']);
  expect(stored.config.mainline).toContain('导入主线');
  expect(stored.config.chips).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: '拉伸', bucket: 'maintain', longOk: true })
  ]));

  const downloadPromise = page.waitForEvent('download');
  // v41：确认导入后导航栈返回「更多」，无需再点 header，直接在此点下载。
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
  await page.getByRole('button', { name: '存储 JSON 备份' }).click();
  const download = await downloadPromise;
  const exportPath = await download.path();
  const exported = JSON.parse(await readFile(exportPath, 'utf8'));
  expect(exported.entries.map(entry => entry.ts)).toEqual(['2026-06-28T09:00', '2026-06-28T21:00']);
  expect(exported.config.mainline).toContain('导入主线');
  expect(exported.meta.sourceTimezoneOffsetMinutes).toBe(-480);
  expect(exported.meta.sourceTimeZone).toBeTruthy();
});

// SPEC-012: v73 regression — confirming an import showed nothing at all. Root
// cause: confirmImportShift() lit #info-toast, then closeForm() immediately
// followed. For import specifically, closeForm() hits the v41 returnToMore
// breadcrumb (self-test item 7, kept intact — import is drilled into from
// "更多", so confirming/cancelling returns there rather than fully closing the
// sheet), which synchronously swaps #form-sheet's content back to "更多" — the
// sheet never actually becomes hidden. So no fixed timing coordination with a
// sheet-close animation can make the toast "appear after the sheet is gone";
// what actually has to be true is that the toast renders on top of whatever
// #form-sheet is showing when it fires (see the SPEC-012 z-index note in
// styles.css). This test locks both halves of the fix: the toast stays hidden
// through the SHEET_CLOSE_MS window (proving the delay is real, not a no-op),
// and once it fires it is visible and unoccluded above the reopened "更多".
test('import success toast is delayed past the close window and lands above the reopened 更多 sheet (SPEC-012)', async ({ page }) => {
  await page.clock.install({ time: new Date(FIXED_NOW) });
  await boot(page, 768, 'empty', false, '', null, -480);
  const imported = {
    version: 1,
    entries: [{ id: 'solo', ts: '2026-06-28T20:00', what: '晚间导入', tags: ['导入主线'] }]
  };
  const dialogs = trackDialogs(page);

  const chooserPromise = page.waitForEvent('filechooser');
  await openBackupSheet(page);
  await page.getByRole('button', { name: '导入 JSON 备份' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'timelog-import.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(imported))
  });
  await expect(page.locator('#form-sheet-title')).toContainText('导入检查');
  await page.getByRole('button', { name: '确认导入' }).click();

  // The breadcrumb swap back to "更多" happens synchronously on click; the
  // toast must not have surfaced yet.
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
  await expect(page.locator('#info-toast')).toBeHidden();

  await page.clock.runFor(400);

  const toast = page.locator('#info-toast');
  await expect(toast).toBeVisible();
  await expect(toast.locator('[data-role="info-message"]')).toContainText('导入完成');
  const onTop = await page.evaluate(() => {
    const el = document.getElementById('info-toast');
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top === el || el.contains(top);
  });
  expect(onTop).toBe(true);
  expect(dialogs.count).toBe(0);
});

test('JSON import uses timezone metadata to suggest default shift', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW, null, -480);
  const imported = {
    version: 1,
    meta: {
      exportedAt: '2026-06-29T15:00:00.000Z',
      sourceTimezoneOffsetMinutes: -540,
      sourceTimeZone: 'Asia/Tokyo'
    },
    entries: [
      { id: 'tokyo-entry', ts: '2026-06-29T09:00', what: '东京设备记录', tags: ['求职推进'] }
    ]
  };
  const dialogs = trackDialogs(page);

  const chooserPromise = page.waitForEvent('filechooser');
  await openBackupSheet(page);
  await page.getByRole('button', { name: '导入 JSON 备份' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'timelog-tokyo.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(imported))
  });

  await expect(page.locator('#form-sheet-title')).toContainText('导入检查');
  await expect(page.locator('#import-shift-hours')).toHaveValue('-1');
  await expect(page.locator('.import-shift-body')).toContainText('Asia/Tokyo');
  await page.getByRole('button', { name: '确认导入' }).click();

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ id: 'tokyo-entry', ts: '2026-06-29T08:00' });
  expect(dialogs.count).toBe(0);
});

test('a malformed JSON file opens an inline import error, not a native alert (SPEC-006 B)', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW);
  const dialogs = trackDialogs(page);

  const chooserPromise = page.waitForEvent('filechooser');
  await openBackupSheet(page);
  await page.getByRole('button', { name: '导入 JSON 备份' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from('not valid json{')
  });

  await expect(page.locator('#form-sheet-title')).toContainText('导入检查');
  await expect(page.locator('.import-conflicts')).toContainText('文件解析失败');
  await expect(page.locator('[data-action="confirm-import-shift"]')).toHaveCount(0);
  await page.locator('[data-action="cancel-import-shift"]').click();
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
  expect(dialogs.count).toBe(0);
});

test('a schema-invalid backup opens an inline import error, not a native alert (SPEC-006 B)', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW);
  const dialogs = trackDialogs(page);

  const chooserPromise = page.waitForEvent('filechooser');
  await openBackupSheet(page);
  await page.getByRole('button', { name: '导入 JSON 备份' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'no-entries.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ version: 1 }))
  });

  await expect(page.locator('#form-sheet-title')).toContainText('导入检查');
  await expect(page.locator('.import-conflicts')).toContainText('缺少 entries 数组');
  await expect(page.locator('[data-action="confirm-import-shift"]')).toHaveCount(0);
  await page.locator('[data-action="cancel-import-shift"]').click();
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
  expect(dialogs.count).toBe(0);
});

test('stale segment confirmation shows an inline toast, not a native alert (SPEC-006 B)', async ({ page }) => {
  await boot(page, 768, 'pending-confirm-lunch', false, FIXED_NOW);
  const dialogs = trackDialogs(page);

  const confirmBtn = page.locator('[data-action="confirm-segment"]');
  await expect(confirmBtn).toBeVisible();
  // Go stale behind the DOM's back: insert a record inside the pending segment
  // directly in storage (no save()/render() cycle), so the confirm button on
  // screen still carries the now-outdated data-end.
  await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    const now = new Date();
    const p2 = n => String(n).padStart(2, '0');
    const dateKey = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
    data.entries.push({ id: 'lunch-interrupt', ts: `${dateKey}T10:00`, what: '临时插入', tags: ['求职推进'] });
    localStorage.setItem('timelog.v1', JSON.stringify(data));
  });
  await confirmBtn.click();

  await expect(page.locator('#info-toast')).toBeVisible();
  await expect(page.locator('#info-toast [data-role="info-message"]')).toHaveText('这段时间已经变化，请重新查看后再确认。');
  expect(dialogs.count).toBe(0);
});

test('plan mode uses plan copy and is hidden on historical days', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.getByRole('button', { name: '记录计划中' }).click();
  await expect(page.locator('#form-sheet-title')).toContainText('计划 · 6月29日');
  await expect(page.locator('.form-sheet-what')).toHaveText('写下计划要做什么');
  await expect(page.locator('[data-role="what-label"]')).toHaveText('计划做什么');
  await expect(page.locator('#form-what')).toHaveAttribute('placeholder', '准备面试 / 写方案…');
  await page.locator('#form-what').fill('准备面试');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();

  // v47 R2+FAB：入口是悬浮 FAB；计划模式下主文案切「＋ 计划一条」（fab-main）。
  await expect(page.locator('#add-btn .fab-main')).toHaveText('＋ 计划一条');
  // v56：tag 是素色 #标签，桶色走竖脊（data-b），脊为虚线。v1.8.1：有「标记已发生」时
  // 右列只放这枚链接，不再显示「计划」二字（只读页没有链接时仍显示）。
  await expect(page.locator('#timeline')).toContainText('#求职推进');
  await expect(page.locator('.entry.planned')).toHaveAttribute('data-b', 'job');
  await expect(page.locator('.entry.planned [data-action="confirm-planned"]')).toBeVisible();
  await expect(page.locator('.entry.planned .e-dur')).toHaveCount(0);
  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ what: '准备面试', tags: ['求职推进'], planned: true });

  await boot(page, 768, 'empty', false, FIXED_NOW, -1);
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await expect(page.locator('[data-role="record-mode-seg"]')).toHaveCount(0);
  await expect(page.locator('#form-sheet-title')).toHaveText('补记 · 6月28日');
});

test('planned-only day has honest ruler copy and confirm opens placeholder', async ({ page }) => {
  await boot(page, 768, 'planned-only', false, FIXED_NOW);
  await expect(page.locator('#ruler')).toContainText('今日有计划，不计入统计');
  await expect(page.locator('#timeline')).toContainText('准备面试');

  await page.getByRole('button', { name: '标记计划为已发生' }).click();
  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries.find(entry => entry.id === 'plan-1')).toMatchObject({ ts: '2026-06-29T09:30', what: '准备面试', tags: ['求职推进'] });
  expect(entries.find(entry => entry.ts === '2026-06-29T12:34' && entry.what === '')).toMatchObject({ tags: [] });
  await expect(page.locator('.entry.placeholder .e-what')).toHaveText('还没记');
});

test('summary includes a plan section for day view', async ({ page }) => {
  await page.addInitScript(() => {
    window.__copiedSummary = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: text => { window.__copiedSummary = text; return Promise.resolve(); } }
    });
  });
  await boot(page, 768, 'planned-only', false, FIXED_NOW);
  await openBackupMenu(page);
  await page.getByRole('button', { name: '复制当前视图摘要' }).click();
  const text = await page.evaluate(() => window.__copiedSummary);
  expect(text).toContain('## 计划');
  expect(text).toContain('- 09:30 | 计划 | 准备面试 | #求职推进');
});

test('config rename migrates existing tags and removes replacement UI', async ({ page }) => {
  await boot(page, 768, 'custom-chip', false, FIXED_NOW);
  await openBackupMenu(page);
  await page.getByRole('button', { name: '配置标签' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('标签高级设置');
  await expect(page.locator('.config-body')).not.toContainText('替换');
  await expect(page.locator('.cfg-migrate')).toHaveCount(0);
  // SPEC-007 起 sheet 里多了主线分组且排在最前，`.first()` 会命中主线行而不是
  // 目标 chip。按行的 data-original-name 显式定位——本仓库已经被 `.first()`
  // 掩盖真实定位坑过一次（v73）。
  await openCfgRow(page, '拉伸');
  await page.locator('.cfg-row[data-original-name="拉伸"] .cfg-name').fill('活动拉伸');
  await page.getByRole('button', { name: '保存标签配置' }).click();

  const stored = await page.evaluate(() => ({
    data: JSON.parse(localStorage.getItem('timelog.v1')),
    config: JSON.parse(localStorage.getItem('timelog.config'))
  }));
  expect(stored.data.entries.find(entry => entry.id === 'stretch-1')).toMatchObject({ tags: ['活动拉伸'] });
  expect(stored.config.chips).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: '活动拉伸', bucket: 'maintain', longOk: false })
  ]));
});

test('secondary sheets opened from 更多 return to 更多 on close (v41 nav stack)', async ({ page }) => {
  await boot(page, 375, 'empty', false, FIXED_NOW);
  await openBackupMenu(page);

  // 标签设置：取消回「更多」，不整层退回主界面。
  await page.getByRole('button', { name: '配置标签' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('标签高级设置');
  await page.getByRole('button', { name: '取消配置' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('更多');

  // 说明：关闭回「更多」。
  await page.getByRole('button', { name: '打开说明' }).click();
  await expect(page.locator('.help-body')).toBeVisible();
  await page.getByRole('button', { name: '关闭说明' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('更多');

  // 只有在「更多」这一层关闭才整层退出。
  await page.getByRole('button', { name: '关闭更多菜单' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();
});

test('custom tags pin immediately on first use in the same bucket', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW);

  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.getByRole('button', { name: '维持' }).click();
  await page.locator('#form-what').fill('第一次拉伸');
  await page.locator('#form-ctag').fill('临时拉伸');
  await page.getByRole('button', { name: '保存时间记录' }).click();
  let config = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.config') || '{"chips":[]}'));
  expect(config.chips).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: '临时拉伸', bucket: 'maintain' })
  ]));

  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.getByRole('button', { name: '维持' }).click();
  await page.locator('#form-what').fill('第二次拉伸');
  await page.locator('#form-ctag').fill('临时拉伸');
  await page.getByRole('button', { name: '保存时间记录' }).click();
  config = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.config')));
  expect(config.chips.filter(chip => chip.name === '临时拉伸').length).toBe(1);
});

test('typing a custom tag selects it as a draft chip (unified current tag)', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW);

  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await page.getByRole('button', { name: '维持' }).click();

  // A new custom value shows as a selected draft chip in the chosen bucket.
  await page.locator('#form-ctag').fill('整理桌面');
  const draft = page.locator('#form-chips .chip.chip-draft');
  await expect(draft).toHaveText('整理桌面');
  await expect(draft).toHaveClass(/sel/);
  await expect(draft).toHaveClass(/chip-maintain/);

  // Typing an existing chip name highlights that chip instead of duplicating it.
  await page.locator('#form-ctag').fill('睡觉');
  await expect(page.locator('#form-chips .chip-draft')).toHaveCount(0);
  await expect(page.locator('#form-chips .chip.sel')).toHaveText('睡觉');

  // Clearing the input restores the normal picker with nothing selected.
  await page.locator('#form-ctag').fill('');
  await expect(page.locator('#form-chips .chip.sel')).toHaveCount(0);
});

test('sheet controls stay inside rounded panel bounds', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await openBackupMenu(page);
  const bounds = await page.evaluate(() => {
    const panel = document.querySelector('.form-sheet-panel').getBoundingClientRect();
    const head = document.querySelector('.form-sheet-head');
    const headRect = head.getBoundingClientRect();
    const close = document.querySelector('.sh-cancel').getBoundingClientRect();
    const first = document.querySelector('.more-body .cell-btn').getBoundingClientRect();
    return {
      closeTop: close.top,
      closeRight: close.right,
      firstLeft: first.left,
      firstTop: first.top,
      firstBottom: first.bottom,
      headBottom: headRect.bottom,
      headShadow: getComputedStyle(head).boxShadow,
      panelTop: panel.top,
      panelRight: panel.right,
      panelLeft: panel.left,
      panelBottom: panel.bottom
    };
  });
  expect(bounds.closeTop).toBeGreaterThanOrEqual(bounds.panelTop);
  expect(bounds.closeRight).toBeLessThanOrEqual(bounds.panelRight);
  expect(bounds.firstLeft).toBeGreaterThanOrEqual(bounds.panelLeft);
  expect(bounds.firstBottom).toBeLessThanOrEqual(bounds.panelBottom);
  // ① the sticky head must not bleed a box-shadow over the first body item, and the
  // first item must sit below the head (no clipped top edge).
  expect(bounds.headShadow).toBe('none');
  expect(bounds.firstTop).toBeGreaterThanOrEqual(bounds.headBottom - 1);
});

test('reload starts with has-entries boot state and reaches app-ready', async ({ page }) => {
  await boot(page, 768, 'one-record', false, FIXED_NOW);
  await expect(page.locator('html')).toHaveAttribute('data-boot', 'has-entries');
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));
  await expect(page.locator('html')).toHaveAttribute('data-boot', 'has-entries');
  await expect(page.locator('#timeline')).toContainText('响应式测试记录');
});

test('Safari-style reload restores the last rendered frame before app.js arrives', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await expect(page.locator('#timeline')).toContainText('响应式测试记录');
  await expect(page.locator('.swipe-actions')).toBeHidden();
  await page.evaluate(() => {
    document.querySelector('.entry').dataset.bootSentinel = 'kept';
    const snapshot = JSON.parse(sessionStorage.getItem('timelog.bootSnapshot.v1'));
    snapshot.appHtml = document.querySelector('.app').innerHTML;
    sessionStorage.setItem('timelog.bootSnapshot.v1', JSON.stringify(snapshot));
  });

  // v58 modulepreload lets WebKit reuse app.js without passing the reload request
  // through page.route. Cache-bust only this test navigation's module script so
  // the hold remains deterministic; production index.html stays untouched.
  const reloadToken = '__snapshot_reload';
  await page.route(url => url.pathname === '/' && url.searchParams.get(reloadToken) === '1', async route => {
    const response = await route.fetch();
    const html = await response.text();
    const moduleScript = '<script type="module" src="src/app.js"></script>';
    if (!html.includes(moduleScript)) throw new Error('snapshot reload could not find the app module script');
    await route.fulfill({
      response,
      body: html.replace(moduleScript, `<script type="module" src="src/app.js?${reloadToken}=1"></script>`)
    });
  });

  let releaseApp;
  let markAppRequested;
  const appRequested = new Promise(resolve => { markAppRequested = resolve; });
  await page.route(url => url.pathname.endsWith('/src/app.js') && url.searchParams.get(reloadToken) === '1', async route => {
    markAppRequested();
    await new Promise(resolve => { releaseApp = resolve; });
    await route.continue();
  });

  await page.evaluate(token => history.replaceState(null, '', `/?${token}=1`), reloadToken);
  const reload = page.reload({ waitUntil: 'load' });
  await appRequested;
  await expect(page.locator('body')).toHaveClass(/boot-restored/);
  await expect(page.locator('#timeline')).toContainText('响应式测试记录');
  await expect(page.locator('#today-btn')).toBeHidden();
  // 里程碑必须由快照带回来：静态壳里是空的 hidden span，露出即证明恢复失败。
  await expect(page.locator('#usage-day')).toHaveText('记录历程第 1 天 · 已记录 1 天');
  await expect(page.locator('.swipe-actions')).toBeHidden();
  releaseApp();
  await reload;
  await expect(page.locator('body')).toHaveClass(/app-ready/);
  await expect(page.locator('.entry[data-boot-sentinel="kept"]')).toHaveCount(1);
  await expect(page.locator('body')).not.toHaveClass(/boot-restored/);
});

test('v79: the privacy-policy cell is an <a> but must not look different from its sibling cells', async ({ page }) => {
  // v78 的隐私政策 cell 是本仓库第一个用 .cell-btn 的 <a>。UA 给链接的默认下划线
  // 随即露出来（真机截图：文字与右侧 › 一起被划上），同组里只有那一行长得不一样。
  await boot(page, 390, 'one-record', false, FIXED_NOW);
  await page.locator('[data-action="open-more"]').click();
  const privacy = page.locator('.cell-btn[href*="privacy"]');
  await expect(privacy).toBeVisible();
  const help = page.locator('.cell-btn[data-action="open-help"]');
  const deco = el => el.evaluate(node => getComputedStyle(node).textDecorationLine);
  expect(await deco(privacy)).toBe('none');
  // 与同组的兄弟 cell 逐项一致，而不是只断言「没有下划线」——外观归 class 管。
  expect(await deco(privacy)).toBe(await deco(help));
  const box = el => el.evaluate(node => { const r = node.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; });
  expect(await box(privacy)).toEqual(await box(help));
});

test('SPEC-013: a snapshot written under another locale is rejected instead of restored', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await expect(page.locator('#timeline')).toContainText('响应式测试记录');

  // 打上 sentinel 并把快照的 locale 篡改成 'en'：数据/日期/视图/记录模式全部没变，
  // 除 locale 外的每一道门都会放行——只有 locale 门能拦住它。
  await page.evaluate(() => {
    document.querySelector('.entry').dataset.localeSentinel = 'stale';
    const snapshot = JSON.parse(sessionStorage.getItem('timelog.bootSnapshot.v1'));
    snapshot.appHtml = document.querySelector('.app').innerHTML;
    snapshot.locale = 'en';
    sessionStorage.setItem('timelog.bootSnapshot.v1', JSON.stringify(snapshot));
  });

  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));

  // 被拒＝没有恢复上一语言的整块 DOM：sentinel 节点不复用，页面按 zh 正常重建。
  await expect(page.locator('.entry[data-locale-sentinel="stale"]')).toHaveCount(0);
  await expect(page.locator('#timeline')).toContainText('响应式测试记录');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh');
});

test('editing an existing record persists content and tag (① commitEdit single load)', async ({ page }) => {
  await boot(page, 768, 'one-record', false, FIXED_NOW);

  // Open the existing record's edit sheet — v47 R6：点整卡即编辑。
  await page.locator('.entry[data-id="today-1"] .e-what').click();
  const what = page.locator('[data-role="edit-what"]');
  await expect(what).toBeVisible();
  await expect(what).toHaveValue('响应式测试记录');

  // Change both content and tag, then save with the ✓ (commit-edit).
  await what.fill('改后的内容');
  await page.locator('[data-role="edit-custom-tag"]').fill('改后标签');
  await page.getByRole('button', { name: '保存修改' }).click();

  // Regression guard for the double-load bug: the mutation must land in the same
  // graph that deps.save() writes to localStorage, not a throwaway second load().
  // (No reload assertion here: the fixture's addInitScript re-seeds localStorage
  // on every navigation, so a reload would restore the original seed.)
  const afterSave = await page.evaluate(
    () => JSON.parse(localStorage.getItem('timelog.v1')).entries.find(e => e.id === 'today-1')
  );
  expect(afterSave).toMatchObject({ what: '改后的内容', tags: ['改后标签'] });
  await expect(page.locator('#timeline')).toContainText('改后的内容');
});

test('editing a long-note record keeps the save button on screen (SE2 textarea cap)', async ({ page }) => {
  // iPhone SE2-ish width; the edit sheet renders the wheel picker inline, so a
  // long note growing an uncapped textarea used to push the save ✓ off-screen.
  await boot(page, 375, 'long-note', false, FIXED_NOW);

  // v47 R6：点整卡即编辑（.e-what 是卡内非交互区，点它冒泡到卡片的 start-edit）。
  await page.locator('.entry[data-id="today-long"] .e-what').click();
  const what = page.locator('[data-role="edit-what"]');
  await expect(what).toBeVisible();

  const metrics = await page.evaluate(() => {
    const ta = document.querySelector('[data-role="edit-what"]');
    const save = document.querySelector('.sh-done');
    const panel = document.querySelector('.form-sheet-panel');
    const s = save.getBoundingClientRect();
    return {
      taHeight: ta.getBoundingClientRect().height,
      taScrollHeight: ta.scrollHeight,
      capped: ta.classList.contains('ta-capped'),
      saveLeft: s.left,
      saveRight: s.right,
      saveTop: s.top,
      saveBottom: s.bottom,
      panelRight: panel.getBoundingClientRect().right,
      viewW: window.innerWidth,
      viewH: window.innerHeight
    };
  });
  // The textarea is capped well below its full content height and marked scrollable.
  expect(metrics.taScrollHeight).toBeGreaterThan(metrics.taHeight + 20);
  expect(metrics.capped).toBe(true);
  // The panel must not blow out past the viewport width (grid/flex min-content
  // guard) — this is what shoved the save ✓ off the right edge on SE2.
  expect(metrics.panelRight).toBeLessThanOrEqual(metrics.viewW + 1);
  // The save ✓ stays fully within the viewport on all sides — reachable.
  expect(metrics.saveTop).toBeGreaterThanOrEqual(0);
  expect(metrics.saveBottom).toBeLessThanOrEqual(metrics.viewH + 1);
  expect(metrics.saveLeft).toBeGreaterThanOrEqual(0);
  expect(metrics.saveRight).toBeLessThanOrEqual(metrics.viewW + 1);

  // And editing still persists through the ✓.
  await what.fill('短内容');
  await page.getByRole('button', { name: '保存修改' }).click();
  const saved = await page.evaluate(
    () => JSON.parse(localStorage.getItem('timelog.v1')).entries.find(e => e.id === 'today-long')
  );
  expect(saved.what).toBe('短内容');
});

test('② backfill on today forces log mode even when plan pref leaked', async ({ page }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW, null, null, 'plan');

  // Backfill the gap before the first record on *today*. Previously the leaked
  // plan pref opened the form in 计划 mode with a past ts, so ✓ silently failed.
  // v47 R6：点整张 gap 卡即补录。
  await page.locator('.entry.gap[data-action="backfill-seg"]').first().click();
  // The record-mode toggle must be hidden, and the form is in log mode.
  await expect(page.locator('[data-role="record-mode-seg"]')).toHaveCount(0);
  await page.locator('#form-what').fill('补一下');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  const saved = entries.find(e => e.what === '补一下');
  expect(saved).toBeTruthy();
  expect(saved.planned).toBeFalsy();
  expect(saved.tags).toEqual(['求职推进']);
});

test('③ backfilling a middle placeholder fills it in place via its 补录 entry point', async ({ page }) => {
  await boot(page, 768, 'mid-placeholder', false, FIXED_NOW);

  // The stranded mid-day placeholder (09:00→11:00) now carries its own 补录
  // entry point, prefilled with the segment bounds. planSegmentSplit reuses the
  // placeholder (start == its ts) so it fills in place and keeps id 'mid-open'.
  await page.locator('[data-action="backfill-seg"][data-ts="2026-06-29T09:00"]').click();
  await expect(page.locator('#form-sheet-title')).toContainText('补录');
  await page.locator('#form-what').fill('补中段');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  const atNine = entries.filter(e => e.ts === '2026-06-29T09:00');
  expect(atNine).toHaveLength(1);
  expect(atNine[0]).toMatchObject({ id: 'mid-open', what: '补中段', tags: ['求职推进'] });
});

test('splitting a labeled segment makes three parts and leaves neighbors intact', async ({ page }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW);

  // 写代码 spans 09:00→10:00. Carve 09:20→09:40 as a different activity; the
  // original 写代码 must resume at 09:40 and 改bug (10:00) must be untouched.
  // v56：切一刀入口在编辑 sheet 里（行内不再逐行常显）。
  await page.locator('.entry[data-id="today-1"] .e-what').click();
  await page.getByRole('button', { name: '在这条记录内部切一刀' }).click();
  // v1.5.0：段内区间选择器——宽屏是两枚 HH:MM 文本框，日期恒为原段所在日。
  await page.locator('[data-role="range-start-text"]').fill('09:20');
  await page.locator('[data-role="range-start-text"]').blur();
  await page.locator('[data-role="range-end-text"]').fill('09:40');
  await page.locator('[data-role="range-end-text"]').blur();
  await page.locator('#form-what').fill('刷会手机');
  await page.locator('#form-ctag').fill('刷手机');
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries
    .filter(e => !e.planned).sort((a, b) => (a.ts < b.ts ? -1 : 1)));
  const slices = entries.map(e => `${e.ts.slice(11)}|${(e.tags[0] || '')}`);
  expect(slices).toContain('09:00|求职推进');
  expect(slices).toContain('09:20|刷手机');
  expect(slices).toContain('09:40|求职推进');
  // The split never touched the next real record.
  expect(entries.find(e => e.ts === '2026-06-29T10:00')).toMatchObject({ what: '改 bug', tags: ['求职推进'] });
});

test('deleting a standalone middle record turns its span 未记录, never the previous label', async ({ page }) => {
  await boot(page, 768, 'three-labels', false, FIXED_NOW);

  // 睡一会 | 写代码 | 吃早饭. Deleting 写代码 (distinct neighbors) must not stretch
  // 睡觉 over 09:00→10:00 — that span becomes an honest 未记录 placeholder.
  // v47 R6：删除移进编辑 sheet——点整卡进编辑，再点「删除这条记录」。
  await page.locator('.entry[data-id="tl-b"] .e-what').click();
  await page.getByRole('button', { name: '删除这条记录' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('删除记录');
  await expect(page.locator('.delete-result')).toContainText('未记录');
  await page.getByRole('button', { name: '确认删除记录' }).click();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.filter(e => !e.planned));
  expect(entries.find(e => e.id === 'tl-b')).toMatchObject({ what: '', tags: [] });
  expect(entries.find(e => e.id === 'tl-a')).toMatchObject({ tags: ['睡觉'] });
  expect(entries.find(e => e.id === 'tl-c')).toMatchObject({ tags: ['吃饭'] });
});

test('⑥ confirming a plan onto a taken now-minute nudges forward', async ({ page }) => {
  await boot(page, 768, 'plan-collides-now', false, FIXED_NOW);

  // Confirm the future plan: it collapses to "now", which is already occupied by
  // now-entry. It must shift forward to a free minute, never overwrite/duplicate.
  await page.getByRole('button', { name: '标记计划为已发生' }).click();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  const original = entries.find(e => e.id === 'now-entry');
  const confirmed = entries.find(e => e.id === 'plan-future');
  expect(original).toMatchObject({ ts: '2026-06-29T12:34', what: '正在做的事' });
  expect(confirmed.planned).toBeFalsy();
  // Pushed off the taken minute, no two entries share a timestamp.
  expect(confirmed.ts).not.toBe('2026-06-29T12:34');
  const stamps = entries.map(e => e.ts);
  expect(new Set(stamps).size).toBe(stamps.length);
});

test('tapping a gap card opens the bounded backfill sheet', async ({ page }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW);
  await page.locator('.entry.gap[data-action="backfill-seg"]').click();
  await expect(page.locator('#form-sheet-title')).toContainText('补录');
  await expect(page.locator('#form-ts')).toHaveValue('2026-06-29T00:00');
  await expect(page.locator('#form-end-ts')).toHaveValue('2026-06-29T09:00');
});

test('v56 continuous log: single surface, bucket rails, now line, split lives in the edit sheet', async ({ page }) => {
  await boot(page, 375, 'two-records', false, FIXED_NOW);
  // 日视图时间轴收进一个连续容器；行按 data-b 上通高桶色竖脊。
  await expect(page.locator('#timeline .log')).toHaveCount(1);
  await expect(page.locator('.entry[data-id="today-1"]')).toHaveAttribute('data-b', 'job');
  await expect(page.locator('.entry.gap').first()).toHaveAttribute('data-b', 'unrecorded');
  // 今天视图有「现在」一线；已发生普通段行内不再有切一刀动作词。
  await expect(page.locator('.tl-now')).toHaveCount(1);
  await expect(page.locator('.tl-now')).toContainText('现在 12:34');
  await expect(page.locator('#timeline')).not.toContainText('切一刀');
  // 竖脊在容器左缘通高铺满（top≈行 top、bottom≈行 bottom），发丝分隔线避开它。
  const rail = await page.locator('.entry[data-id="today-1"]').evaluate(card => {
    const cardRect = card.getBoundingClientRect();
    const railStyle = getComputedStyle(card, '::before');
    return {
      width: railStyle.width,
      height: parseFloat(railStyle.height),
      cardHeight: cardRect.height
    };
  });
  expect(rail.width).toBe('4px');
  expect(Math.abs(rail.height - rail.cardHeight)).toBeLessThanOrEqual(1);
  // 切一刀住进编辑 sheet；打开后可见。
  await page.locator('.entry[data-id="today-1"] .e-what').click();
  await expect(page.getByRole('button', { name: '在这条记录内部切一刀' })).toBeVisible();
  await page.keyboard.press('Escape');
  // 离开今天：「现在」一线只属于今天。
  await page.locator('[data-action="shift-period"][data-delta="-1"]').click();
  await expect(page.locator('.tl-now')).toHaveCount(0);
});

test('wheel columns paint above the highlight band (P22)', async ({ page }) => {
  // 亮色 --accent-bg 不透明：高亮带若盖在列文字上方，选中行整行被涂掉。
  // paint 可见性无法直接断言（elementFromPoint 跳过 pointer-events:none），
  // 断言层序不变量：列必须建立高于高亮带的堆叠层。
  await page.emulateMedia({ colorScheme: 'light' });
  await boot(page, 375, 'two-records', false, FIXED_NOW);
  await page.locator('.entry.gap[data-action="backfill-seg"]').click();
  await expect(page.locator('.wheel-picker').first()).toBeVisible();
  const stacking = await page.evaluate(() => {
    const col = document.querySelector('.wheel-col');
    const hl = document.querySelector('.wheel-highlight');
    const colStyle = getComputedStyle(col);
    const hlStyle = getComputedStyle(hl);
    return {
      colPosition: colStyle.position,
      colZ: Number(colStyle.zIndex),
      hlZ: Number(hlStyle.zIndex)
    };
  });
  expect(stacking.colPosition).not.toBe('static');
  expect(stacking.colZ).toBeGreaterThan(stacking.hlZ);
});

test('editing a record can change its start time via the wheel', async ({ page }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW);
  await page.locator('.entry[data-id="today-1"] .e-what').click();
  // R3: 编辑态时间滚轮折叠为触发行，先点开才能看到 picker。
  await expect(page.locator('[data-role="edit-time-section"]')).toBeHidden();
  await page.locator('[data-action="toggle-edit-start-time"]').click();
  await expect(page.locator('[data-role="edit-time-section"]')).toBeVisible();
  await page.locator('[data-role="edit-start-wheel"] [data-role="text"]').fill('2026-06-29 09:10');
  await page.locator('[data-role="edit-start-wheel"] [data-role="text"]').blur();
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries.find(e => e.id === 'today-1').ts).toBe('2026-06-29T09:10');
});

test('editing a saved record without touching time keeps its timestamp unchanged (R3 collapsed by default)', async ({ page }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW);
  await page.locator('.entry[data-id="today-1"] .e-what').click();
  await expect(page.locator('[data-role="edit-time-section"]')).toBeHidden();
  await page.locator('[data-role="edit-what"]').fill('改了内容没碰时间');
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  const saved = entries.find(e => e.id === 'today-1');
  expect(saved.ts).toBe('2026-06-29T09:00');
  expect(saved.what).toBe('改了内容没碰时间');
});

test('editing a planned entry keeps its time wheel always expanded (R3 exemption)', async ({ page }) => {
  await boot(page, 768, 'planned-only', false, FIXED_NOW);
  await page.locator('.entry.planned[data-id="plan-1"] .e-what').click();
  await expect(page.locator('.form-sheet-panel')).toHaveAttribute('data-mode', 'edit');
  // 计划编辑不折叠：没有触发行/edit-time-section 包装，picker 直接可见。
  await expect(page.locator('[data-action="toggle-edit-start-time"]')).toHaveCount(0);
  await expect(page.locator('[data-role="edit-time-section"]')).toHaveCount(0);
  await expect(page.locator('[data-role="edit-wheel"] [data-role="text"]')).toBeVisible();
});

test.describe('swipe-left action track (mobile gesture)', () => {
  test.use({ hasTouch: true });
  test('swiping a record card reveals 2x72 actions and edit remains explicit', async ({ page }) => {
    await boot(page, 375, 'two-records', false, FIXED_NOW);
    const card = page.locator('.entry[data-id="today-2"]');
    const row = page.locator('.swipe-row[data-swipe-id="today-2"]');
    await expect(card).toBeVisible();
    await expect(row.locator('.swipe-actions')).toBeHidden();
    const box = await card.boundingBox();
    const y = box.y + box.height / 2;
    await page.evaluate(({ startX, y }) => {
      const body = document.querySelector('.entry[data-id="today-2"] .e-body');
      const mk = x => ({ identifier: 1, target: body, clientX: x, clientY: y, pageX: x, pageY: y });
      const fire = (type, x) => {
        const tl = type === 'touchend' ? [] : [mk(x)];
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          touches: { value: tl },
          targetTouches: { value: tl },
          changedTouches: { value: [mk(x)] }
        });
        body.dispatchEvent(event);
      };
      fire('touchstart', startX);
      for (let i = 1; i <= 8; i++) fire('touchmove', startX - i * 12);
      fire('touchend', startX - 96);
    }, { startX: box.x + box.width * 0.6, y });
    await expect(row).toHaveClass(/swipe-open/);
    await expect(row.locator('.swipe-actions')).toBeVisible();
    await expect(row.locator('.swipe-actions')).toHaveAttribute('aria-hidden', 'false');
    const widths = await row.locator('.swipe-action').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().width));
    expect(widths).toEqual([72, 72]);
    await row.getByRole('button', { name: '编辑记录' }).click();
    await expect(page.locator('#form-sheet')).toBeVisible();
    await expect(page.locator('.form-sheet-panel')).toHaveAttribute('data-mode', 'edit');
    await expect(page.locator('.form-sheet-panel')).toHaveAttribute('data-id', 'today-2');
  });
});

test('full interval edit previews previous/current/next and moves the shared end boundary', async ({ page }) => {
  await boot(page, 768, 'interval-three', false, '2026-06-29T20:00:30');
  await page.locator('.entry[data-id="various"] .e-what').click();
  await page.locator('[data-action="toggle-edit-start-time"]').click();
  await expect(page.locator('[data-role="edit-limits"]')).toContainText('前一段');
  await expect(page.locator('[data-role="edit-limits"]')).toContainText('下一段');

  const startInput = page.locator('[data-role="edit-start-wheel"] [data-role="text"]');
  const endInput = page.locator('[data-role="edit-end-wheel"] [data-role="text"]');
  await startInput.fill('2026-06-29 15:50');
  await startInput.blur();
  await endInput.fill('2026-06-29 18:11');
  await endInput.blur();

  const rows = page.locator('[data-role="interval-preview"] .preview-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('14:30-15:50');
  await expect(rows.nth(1)).toContainText('15:50-18:11');
  await expect(rows.nth(2)).toContainText('18:11-19:11');
  await page.getByRole('button', { name: '保存修改' }).click();

  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries.find(entry => entry.id === 'various').ts).toBe('2026-06-29T15:50');
  expect(entries.find(entry => entry.id === 'focus').ts).toBe('2026-06-29T18:11');
  expect(entries.find(entry => entry.id === 'after').ts).toBe('2026-06-29T19:11');
});

test('today tail switches between a true ongoing end and a fixed unrecorded tail', async ({ page }) => {
  await boot(page, 768, 'ongoing-tail', false, FIXED_NOW);
  await page.locator('.entry[data-id="ongoing"] .e-what').click();
  await page.locator('[data-action="toggle-edit-start-time"]').click();
  await expect(page.locator('[data-role="edit-end-mode"]')).toHaveValue('now');
  await page.getByRole('button', { name: '固定结束' }).click();
  const endInput = page.locator('[data-role="edit-end-wheel"] [data-role="text"]');
  await endInput.fill('2026-06-29 11:30');
  await endInput.blur();
  await expect(page.locator('[data-role="interval-preview"]')).toContainText('未记录');
  await page.getByRole('button', { name: '保存修改' }).click();

  let entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries.find(entry => entry.id === 'ongoing').ongoing).toBeFalsy();
  expect(entries).toEqual(expect.arrayContaining([expect.objectContaining({ ts: '2026-06-29T11:30', what: '', tags: [] })]));

  await page.locator('.entry[data-id="ongoing"] .e-what').click();
  await page.locator('[data-action="toggle-edit-start-time"]').click();
  await page.getByRole('button', { name: '至今' }).click();
  await page.getByRole('button', { name: '保存修改' }).click();
  entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries.find(entry => entry.id === 'ongoing').ongoing).toBe(true);
  expect(entries.some(entry => entry.what === '')).toBe(false);
});

test('split sheet freezes bounds and labels whole, edge, and internal previews', async ({ page }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW);
  // v56：从编辑 sheet 进入切一刀（openFormSheet('new') 会清 sheetEditId 并整面换内容）。
  await page.locator('.entry[data-id="today-1"] .e-what').click();
  await page.getByRole('button', { name: '在这条记录内部切一刀' }).click();
  await expect(page.locator('#form-sheet-title')).toContainText('切一刀');
  await expect(page.locator('[data-role="cut-source"]')).toContainText('09:00–10:00');
  // v1.5.0：真实原段默认切出中间三分之一，一打开就是三段；整段/贴边靠贴边捷径一键到位。
  await expect(page.locator('.preview-head')).toHaveText('切分后为三段');
  await page.getByRole('button', { name: '开始时刻贴到原段起点 09:00' }).click();
  await page.getByRole('button', { name: '结束时刻贴到原段终点 10:00' }).click();
  await expect(page.locator('.preview-head')).toHaveText('整段改为');

  const start = page.locator('[data-role="range-start-text"]');
  const end = page.locator('[data-role="range-end-text"]');
  // 段外的值夹回原段边界（冻结边界仍由 planner 兜底）。
  await start.fill('08:30');
  await start.blur();
  await expect(start).toHaveValue('09:00');
  await start.fill('09:20');
  await start.blur();
  await expect(page.locator('.preview-head')).toHaveText('贴边后为两段');
  await end.fill('09:40');
  await end.blur();
  await expect(page.locator('.preview-head')).toHaveText('切分后为三段');
  await expect(page.locator('[data-role="interval-preview"] .preview-row')).toHaveCount(3);
});

test('delete confirmation is exact and the saved deletion can be undone for 8 seconds', async ({ page }) => {
  await boot(page, 768, 'three-labels', false, FIXED_NOW);
  await page.locator('.entry[data-id="tl-b"] .e-what').click();
  await page.getByRole('button', { name: '删除这条记录' }).click();
  await expect(page.locator('.delete-target')).toContainText('09:00-10:00');
  await expect(page.locator('.delete-result')).toContainText('未记录');
  await page.getByRole('button', { name: '确认删除记录' }).click();
  await expect(page.locator('#undo-toast')).toBeVisible();
  await page.getByRole('button', { name: '撤销' }).click();
  const restored = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.find(entry => entry.id === 'tl-b'));
  expect(restored).toMatchObject({ what: '写代码', tags: ['求职推进'] });
  await expect(page.locator('#undo-toast')).toBeHidden();
});

test('delete reconnects only exactly matching neighbors', async ({ page }) => {
  await boot(page, 768, 'same-neighbors', false, FIXED_NOW);
  await page.locator('.entry[data-id="same-middle"] .e-what').click();
  await page.getByRole('button', { name: '删除这条记录' }).click();
  await expect(page.locator('.delete-result')).toContainText('接回一段');
  await page.getByRole('button', { name: '确认删除记录' }).click();
  const ids = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.map(entry => entry.id));
  expect(ids).not.toContain('same-middle');
  expect(ids).not.toContain('same-right');
  expect(ids).toContain('same-left');
});

test('cross-tab data change cancels delete undo instead of overwriting newer data', async ({ page, context }) => {
  await boot(page, 768, 'three-labels', false, FIXED_NOW);
  const other = await context.newPage();
  await other.goto('/');
  await other.waitForFunction(() => document.body.classList.contains('app-ready'));

  await page.locator('.entry[data-id="tl-b"] .e-what').click();
  await page.getByRole('button', { name: '删除这条记录' }).click();
  await page.getByRole('button', { name: '确认删除记录' }).click();
  await expect(page.locator('#undo-toast')).toBeVisible();
  await other.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries.push({ id: 'other-tab', ts: '2026-06-29T11:30', what: '另一标签页', tags: ['求职推进'] });
    localStorage.setItem('timelog.v1', JSON.stringify(data));
  });
  await expect(page.locator('#undo-toast')).toContainText('撤销已取消');
  await expect(page.locator('#undo-toast [data-action="undo-delete"]')).toBeHidden();
  await other.close();
});

test('interval save recomputes against latest cross-tab data and requires reconfirmation', async ({ page, context }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW);
  const other = await context.newPage();
  await other.goto('/');
  await other.waitForFunction(() => document.body.classList.contains('app-ready'));
  await page.locator('.entry[data-id="today-1"] .e-what').click();
  await page.locator('[data-action="toggle-edit-start-time"]').click();
  await page.locator('[data-role="edit-what"]').fill('跨标签确认');

  await other.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries.find(entry => entry.id === 'today-2').what = '另一标签页改了后一段';
    localStorage.setItem('timelog.v1', JSON.stringify(data));
  });
  await expect(page.locator('#cross-tab-banner')).toBeVisible();
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.locator('[data-role="conflict-error"]')).toContainText('请再次确认');
  await expect(page.locator('#form-sheet')).toBeVisible();
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  await other.close();
});

test('conflicting import shows safe side-by-side cards, blocks writing, and replans live', async ({ page }) => {
  await boot(page, 375, 'two-records', false, FIXED_NOW);
  await page.evaluate(() => { window.__importPwned = 0; });
  const maliciousId = '<img src=x onerror="window.__importPwned=1">';
  const chooserPromise = page.waitForEvent('filechooser');
  await openBackupSheet(page);
  await page.getByRole('button', { name: '导入 JSON 备份' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'timelog-conflict.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      version: 1,
      entries: [
        { id: maliciousId, ts: '2026-06-29T09:00', what: '<script>bad()</script>', tags: ['求职推进'] },
        { id: 'incoming-2', ts: '2026-06-29T10:00', what: '备份里的另一条', tags: ['吃饭'] }
      ]
    }))
  });
  await expect(page.locator('[data-role="import-summary"]')).toHaveText('2 条冲突 · 已处理 0/2');
  await expect(page.locator('.import-conflict-card')).toHaveCount(2);
  await expect(page.locator('[data-role="import-error"]')).toContainText('备份中');
  await expect(page.locator('[data-role="import-error"]')).toContainText('本机中');
  await expect(page.locator('[data-role="import-error"]')).toContainText('<script>bad()</script>');
  await expect(page.locator('[data-role="import-error"]')).toContainText('写代码');
  await expect(page.locator('[data-role="import-error"]')).not.toContainText(maliciousId);
  await expect(page.locator('[data-role="import-error"] img')).toHaveCount(0);
  await expect(page.locator('#import-confirm-btn')).toBeDisabled();

  await page.locator('#import-shift-hours').fill('2');
  await expect(page.locator('[data-role="import-summary"]')).toHaveText('可导入 2 条 · 已存在跳过 0 条');
  await expect(page.locator('#import-confirm-btn')).toBeEnabled();
  await expect(page.locator('[data-role="import-error"]')).toBeHidden();
  await page.locator('#import-shift-hours').fill('0');
  await expect(page.locator('#import-confirm-btn')).toBeDisabled();

  const result = await page.evaluate(() => ({
    pwned: window.__importPwned,
    entries: JSON.parse(localStorage.getItem('timelog.v1')).entries
  }));
  expect(result.pwned).toBe(0);
  expect(result.entries).toHaveLength(2);
});

test('import conflicts can be resolved per item with local, backup, or conservative text merge', async ({ page }) => {
  await boot(page, 375, 'interval-three', false, '2026-06-29T20:00:30');
  const chooserPromise = page.waitForEvent('filechooser');
  await openBackupSheet(page);
  await page.getByRole('button', { name: '导入 JSON 备份' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'timelog-resolve-conflicts.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      version: 1,
      entries: [
        { id: 'backup-a', ts: '2026-06-29T14:30', what: '备份想替换前一段', tags: ['吃饭'] },
        { id: 'backup-b', ts: '2026-06-29T15:39', what: '使用备份这一条', tags: ['睡觉'] },
        { id: 'backup-c', ts: '2026-06-29T16:14', what: '补充的备份文字', tags: ['吃饭'] }
      ]
    }))
  });

  const cards = page.locator('.import-conflict-card');
  await expect(cards).toHaveCount(3);
  await cards.nth(0).getByRole('button', { name: '保留本机' }).click();
  await cards.nth(1).getByRole('button', { name: '使用备份' }).click();
  await cards.nth(2).getByRole('button', { name: '合并文字' }).click();
  await expect(page.locator('[data-role="import-summary"]')).toHaveText('3 条冲突 · 已处理 3/3');
  await expect(page.locator('#import-confirm-btn')).toBeEnabled();
  await expect(cards.nth(2)).toContainText('保留本机时间、标签和状态');

  page.once('dialog', dialog => dialog.accept());
  await page.locator('#import-confirm-btn').click();
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries.find(entry => entry.ts === '2026-06-29T14:30')).toMatchObject({ id: 'before', what: '前一段', tags: ['睡觉'] });
  expect(entries.find(entry => entry.ts === '2026-06-29T15:39')).toMatchObject({ id: 'backup-b', what: '使用备份这一条', tags: ['睡觉'] });
  expect(entries.find(entry => entry.ts === '2026-06-29T16:14')).toMatchObject({
    id: 'focus',
    what: '专注\n\n补充的备份文字',
    tags: ['求职推进']
  });
});

test('ten import conflicts all render, stay atomic, and reject stale resolution signatures', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  const localEntries = Array.from({ length: 10 }, (_, index) => ({
    id: `local-${index}`,
    ts: `2026-06-29T${String(index + 8).padStart(2, '0')}:00`,
    what: `本机 ${index + 1}`,
    tags: ['求职推进']
  }));
  const incomingEntries = localEntries.map((entry, index) => ({
    id: `incoming-${index}`,
    ts: entry.ts,
    what: `备份 ${index + 1}`,
    tags: ['吃饭']
  }));
  await page.evaluate(entries => {
    localStorage.setItem('timelog.v1', JSON.stringify({ version: 1, entries }));
  }, localEntries);

  const chooserPromise = page.waitForEvent('filechooser');
  await openBackupSheet(page);
  await page.getByRole('button', { name: '导入 JSON 备份' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'timelog-ten-conflicts.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ version: 1, entries: incomingEntries }))
  });

  const cards = page.locator('.import-conflict-card');
  await expect(cards).toHaveCount(10);
  for (let index = 0; index < 9; index++) {
    await cards.nth(index).getByRole('button', { name: '使用备份' }).click();
  }
  await expect(page.locator('[data-role="import-summary"]')).toHaveText('10 条冲突 · 已处理 9/10');
  await expect(page.locator('#import-confirm-btn')).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.map(entry => entry.id))).toEqual(localEntries.map(entry => entry.id));

  await cards.nth(9).getByRole('button', { name: '使用备份' }).click();
  await expect(page.locator('#import-confirm-btn')).toBeEnabled();
  await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries[0].what = '另一标签页改过';
    localStorage.setItem('timelog.v1', JSON.stringify(data));
  });
  await page.locator('#import-confirm-btn').click();
  await expect(page.locator('[data-role="import-summary"]')).toHaveText('10 条冲突 · 已处理 0/10');
  await expect(page.locator('[data-role="import-error"]')).toContainText('本机数据或平移结果已变化');
  await expect(page.locator('#import-confirm-btn')).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.some(entry => entry.id.startsWith('incoming-')))).toBe(false);

  for (let index = 0; index < 10; index++) {
    await cards.nth(index).getByRole('button', { name: '使用备份' }).click();
  }
  await expect(page.locator('#import-confirm-btn')).toBeEnabled();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#import-confirm-btn').click();
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
  const finalIds = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.map(entry => entry.id));
  expect(finalIds).toEqual(incomingEntries.map(entry => entry.id));
});

test('renamed defaults stay renamed and mainline/chip duplicates are rejected safely', async ({ page }) => {
  await boot(page, 768, 'renamed-default', false, FIXED_NOW);
  await openBackupMenu(page);
  await page.getByRole('button', { name: '配置标签' }).click();
  // SPEC-007：sheet 里现在还有主线分组，.cfg-name 不再唯一——按行显式定位。
  const chipName = page.locator('.cfg-row[data-kind="chip"] .cfg-name');
  await expect(chipName).toHaveValue('休息');
  // 改过名的默认标签不会被自动种回：任何一行的名字都不是「睡觉」。v1.5.1 起，缺默认
  // 标签时底部会出现一个需要预览+确认的「补回默认标签（N 个：睡觉…）」入口——它是
  // 唯一允许提到「睡觉」的地方，且不写入任何东西（旧断言「整页不含睡觉」因此收窄）。
  const rowNames = await page.locator('.cfg-row .cfg-name').evaluateAll(inputs => inputs.map(input => input.value));
  expect(rowNames).not.toContain('睡觉');
  await expect(page.locator('.config-body .cfg-row', { hasText: '睡觉' })).toHaveCount(0);
  await expect(page.locator('[data-action="preview-locale-defaults"] [data-role="cell-label"]')).toContainText('补回默认标签');
  await page.locator('.cfg-row[data-kind="chip"] > .cfg-chip').click();
  await chipName.fill('求职推进');
  await page.getByRole('button', { name: '保存标签配置' }).click();
  // v85：把一个已有标签改成另一个已有标签的名字，不再是死路一条的「重复」，而是
  // 问「要不要合并」。**保护的不变量没变**：没点确认之前一个字都不写入。
  // v1.5.3：这是「把休息改成了求职推进」的改名撞名，提示改说「你把 A 改成了 B」
  // （「是同一个标签名」只留给存量大小写变体并存，见 v1_5_3_tag_cloud.spec.js）。
  await expect(page.locator('[data-role="config-error"]')).toContainText('你把「休息」改成了「求职推进」');
  await expect(page.locator('[data-action="confirm-tag-merge"]')).toBeVisible();
  const config = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.config')));
  expect(config.chips).toEqual([expect.objectContaining({ name: '休息' })]);
});

test('quota failure keeps edited form content and existing data intact', async ({ page }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW);
  await page.locator('.entry[data-id="today-1"] .e-what').click();
  await page.locator('[data-role="edit-what"]').fill('配额失败仍保留');
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'timelog.v1') throw new DOMException('quota', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.locator('#form-sheet')).toBeVisible();
  await expect(page.locator('[data-role="edit-what"]')).toHaveValue('配额失败仍保留');
  await expect(page.locator('[data-role="conflict-error"]')).toContainText('存储空间不足');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.find(entry => entry.id === 'today-1').what);
  expect(stored).toBe('写代码');
});

test('share prefers files, survives canShare exceptions, and preserves cell structure', async ({ page }) => {
  await boot(page, 768, 'one-record', false, FIXED_NOW);
  await page.evaluate(() => {
    window.__shareCalls = [];
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => { throw new Error('probe failed'); } });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: payload => { window.__shareCalls.push({ files: Boolean(payload.files), text: Boolean(payload.text) }); return Promise.resolve(); }
    });
  });
  await openBackupSheet(page);
  await page.locator('#backup-send-btn').click();
  // v1.16.0（SPEC-016 D）：按钮内成功反馈统一为「✓ 已…」。
  await expect(page.locator('#backup-send-btn [data-role="cell-label"]')).toHaveText('✓ 已分享备份');
  await expect(page.locator('#backup-send-btn .cell-chevron')).toHaveCount(1);
  expect(await page.evaluate(() => window.__shareCalls)).toEqual([{ files: false, text: true }]);

  await page.evaluate(() => {
    window.__shareCalls = [];
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: payload => Boolean(payload.files) });
  });
  await page.locator('#backup-send-btn').click();
  await expect.poll(() => page.evaluate(() => window.__shareCalls)).toEqual([{ files: true, text: false }]);
});

test('iOS storage uses the system file sheet, while cancellation never creates a hidden download', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await page.evaluate(() => {
    window.__shareCalls = [];
    window.__fallbackClicks = 0;
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)' });
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'iPhone' });
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: payload => Boolean(payload.files) });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: payload => { window.__shareCalls.push({ files: Boolean(payload.files), name: payload.files?.[0]?.name || '' }); return Promise.resolve(); }
    });
    HTMLAnchorElement.prototype.click = function () { window.__fallbackClicks += 1; };
  });
  await openBackupSheet(page);
  await expect(page.locator('#backup-download-btn')).toHaveText(/存储备份/);
  await expect(page.locator('#backup-send-btn')).toBeVisible();
  await page.locator('#backup-download-btn').click();
  await expect.poll(() => page.evaluate(() => window.__shareCalls)).toEqual([
    { files: true, name: expect.stringMatching(/^timelog-\d{8}-\d{6}\.json$/) }
  ]);
  expect(await page.evaluate(() => window.__fallbackClicks)).toBe(0);

  await page.evaluate(() => {
    window.__shareCalls = [];
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: payload => {
        window.__shareCalls.push({ files: Boolean(payload.files) });
        return Promise.reject(new DOMException('cancelled', 'AbortError'));
      }
    });
  });
  await page.locator('#backup-download-btn').click();
  await expect.poll(() => page.evaluate(() => window.__shareCalls)).toEqual([{ files: true }]);
  expect(await page.evaluate(() => window.__fallbackClicks)).toBe(0);
});

test('desktop storage remains a direct JSON download', async ({ page }) => {
  await boot(page, 768, 'one-record', false, FIXED_NOW);
  await openBackupSheet(page);
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#backup-download-btn').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^timelog-\d{8}-\d{6}\.json$/);
});

test('share falls back to download without Web Share and cancellation never downloads', async ({ page }) => {
  await boot(page, 768, 'one-record', false, FIXED_NOW);
  await openBackupSheet(page);

  const downloadPromise = page.waitForEvent('download');
  await page.locator('#backup-send-btn').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^timelog-\d{8}-\d{6}\.json$/);

  await page.evaluate(() => {
    window.__shareCalls = 0;
    window.__fallbackClicks = 0;
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: payload => Boolean(payload.files) });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: () => {
        window.__shareCalls += 1;
        return Promise.reject(new DOMException('cancelled', 'AbortError'));
      }
    });
    HTMLAnchorElement.prototype.click = function () { window.__fallbackClicks += 1; };
  });
  await page.locator('#backup-send-btn').click();
  await expect.poll(() => page.evaluate(() => window.__shareCalls)).toBe(1);
  expect(await page.evaluate(() => window.__fallbackClicks)).toBe(0);
  await expect(page.locator('#backup-send-btn [data-role="cell-label"]')).toHaveText('分享备份');
});

test('dismissing a cross-tab notice renders the latest stored data', async ({ page, context }) => {
  await boot(page, 768, 'two-records', false, FIXED_NOW);
  const other = await context.newPage();
  await other.goto('/');
  await other.waitForFunction(() => document.body.classList.contains('app-ready'));

  await page.locator('.entry[data-id="today-1"] .e-what').click();
  await other.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries.find(entry => entry.id === 'today-2').what = '另一标签页的新内容';
    localStorage.setItem('timelog.v1', JSON.stringify(data));
  });
  await expect(page.locator('#cross-tab-banner')).toBeVisible();
  await page.locator('[data-action="dismiss-cross-tab-banner"]').click();
  await expect(page.locator('#cross-tab-banner')).toBeHidden();
  await expect(page.locator('.entry[data-id="today-2"] .e-what')).toHaveText('另一标签页的新内容');
  await expect(page.locator('#form-sheet')).toBeVisible();
  await other.close();
});

test('checkForUpdate skips reg.update() while offline, avoiding the iOS airplane-mode dialog (SPEC-006 A)', async ({ page }) => {
  await page.addInitScript(() => {
    window.__swUpdates = 0;
    window.__online = false;
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => window.__online });
    window.__visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__visibility });
    const registration = new EventTarget();
    registration.waiting = null;
    registration.installing = null;
    registration.update = () => { window.__swUpdates += 1; return Promise.resolve(); };
    const serviceWorker = new EventTarget();
    serviceWorker.controller = {};
    serviceWorker.register = () => Promise.resolve(registration);
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorker });
  });
  await boot(page, 375, 'one-record', false, FIXED_NOW);

  // Cold start ran with onLine=false — must not have called update() at all.
  expect(await page.evaluate(() => window.__swUpdates)).toBe(0);

  // Coming to foreground while still offline must not call update() either
  // (this request is exactly what triggers iOS's airplane-mode system dialog).
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(await page.evaluate(() => window.__swUpdates)).toBe(0);

  // Back online: the next foreground event checks normally, unchanged from v72.
  await page.evaluate(() => { window.__online = true; });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => page.evaluate(() => window.__swUpdates)).toBe(1);
});

test('waiting service worker prompt has a reachable update button above the mobile FAB', async ({ page }) => {
  await page.addInitScript(() => {
    window.__swUpdates = 0;
    window.__swMessages = [];
    window.__visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => window.__visibility
    });
    // waiting 必须是 EventTarget：v64 起 applyUpdate 会挂 statechange 第二成功路径。
    const waiting = new EventTarget();
    waiting.state = 'installed';
    waiting.postMessage = message => { window.__swMessages.push(message); };
    const registration = new EventTarget();
    registration.waiting = waiting;
    registration.installing = null;
    registration.update = () => {
      window.__swUpdates += 1;
      return Promise.resolve();
    };
    const serviceWorker = new EventTarget();
    serviceWorker.controller = {};
    serviceWorker.register = () => Promise.resolve(registration);
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: serviceWorker
    });
  });
  await boot(page, 375, 'one-record', false, FIXED_NOW);

  await expect(page.locator('#update-banner')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__swUpdates)).toBe(1);
  const promptOverlapsFab = await page.evaluate(() => {
    const prompt = document.getElementById('update-banner').getBoundingClientRect();
    const fab = document.getElementById('add-btn').getBoundingClientRect();
    return prompt.left < fab.right && prompt.right > fab.left && prompt.top < fab.bottom && prompt.bottom > fab.top;
  });
  expect(promptOverlapsFab).toBe(false);
  await expect(page.locator('#update-banner')).toHaveCSS('position', 'fixed');
  const updateButtonReceivesHit = await page.locator('[data-action="update-app"]').evaluate(button => {
    const box = button.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return Boolean(hit && hit.closest('[data-action="update-app"]') === button);
  });
  expect(updateButtonReceivesHit).toBe(true);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => page.evaluate(() => window.__swUpdates)).toBe(2);
  await page.locator('[data-action="update-app"]').click();
  expect(await page.evaluate(() => window.__swMessages)).toEqual([{ type: 'SKIP_WAITING' }]);
});

test('unacknowledged update click times out into an actionable full-quit hint', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-06-29T12:34:30') });
  await page.addInitScript(() => {
    // C1 现场复刻：SKIP_WAITING 石沉大海，statechange 与 controllerchange 都不来。
    const waiting = new EventTarget();
    waiting.state = 'installed';
    waiting.postMessage = () => {};
    const registration = new EventTarget();
    registration.waiting = waiting;
    registration.installing = null;
    registration.update = () => Promise.resolve();
    const serviceWorker = new EventTarget();
    serviceWorker.controller = {};
    serviceWorker.register = () => Promise.resolve(registration);
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorker });
  });
  await boot(page, 375, 'one-record');
  await expect(page.locator('#update-banner')).toBeVisible();
  await page.locator('[data-action="update-app"]').click();
  await page.clock.runFor(8000);
  const stuck = page.locator('[data-role="update-stuck"]');
  await expect(stuck).toBeVisible();
  await expect(stuck).toContainText('完全退出');
  await expect(page.locator('[data-action="update-app"]')).toBeHidden();
  await page.locator('[data-action="dismiss-update-banner"]').click();
  await expect(page.locator('#update-banner')).toBeHidden();
});

test('update click reloads when the waiting worker activates without controllerchange', async ({ page }) => {
  await page.addInitScript(() => {
    // C1 第二成功路径：iOS 丢 controllerchange 时，waiting worker 自身的
    // statechange→activated 仍应触发 reload，不能吊死在超时指引上。
    const waiting = new EventTarget();
    waiting.state = 'installed';
    waiting.postMessage = message => {
      if (message && message.type === 'SKIP_WAITING') {
        setTimeout(() => {
          waiting.state = 'activated';
          registration.active = waiting;
          registration.waiting = null;
          waiting.dispatchEvent(new Event('statechange'));
        }, 0);
      }
    };
    const registration = new EventTarget();
    registration.waiting = waiting;
    registration.installing = null;
    registration.update = () => Promise.resolve();
    const serviceWorker = new EventTarget();
    serviceWorker.controller = {};
    serviceWorker.register = () => Promise.resolve(registration);
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorker });
  });
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await expect(page.locator('#update-banner')).toBeVisible();
  await page.evaluate(() => { window.__preReloadSentinel = true; });
  await page.locator('[data-action="update-app"]').click();
  // reload 后 window 属性清空——sentinel 消失即证明页面真的重载了。
  await page.waitForFunction(() => window.__preReloadSentinel === undefined);
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));
});

test('update click ignores a timed-out worker and an unrelated controller during a second attempt', async ({ page }) => {
  await page.clock.install({ time: new Date(FIXED_NOW) });
  await page.addInitScript(() => {
    const sw = new EventTarget();
    const reg = new EventTarget();
    const candidate = () => Object.assign(new EventTarget(), { state: 'installed', postMessage() {} });
    const first = reg.waiting = candidate();
    sw.controller = reg.active = { state: 'activated' };
    sw.register = async () => reg;
    reg.update = async () => {};
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: sw });
    window.__nextUpdate = () => {
      const second = reg.installing = candidate();
      reg.dispatchEvent(new Event('updatefound'));
      reg.waiting = second;
      reg.installing = null;
      second.dispatchEvent(new Event('statechange'));
    };
    window.__lateActivation = () => {
      sw.controller = reg.active = first;
      first.state = 'activated';
      first.dispatchEvent(new Event('statechange'));
      sw.dispatchEvent(new Event('controllerchange'));
    };
    window.__activateSilently = () => {
      sw.controller = reg.active = reg.waiting;
      reg.waiting = null;
      reg.active.state = 'activated';
    };
  });
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  const update = page.locator('[data-action="update-app"]');
  await update.click();
  await page.clock.runFor(8001);
  await expect(page.locator('[data-role="update-stuck"]')).toBeVisible();
  await page.evaluate(() => { window.__stillHere = true; window.__nextUpdate(); });
  await update.click();
  await page.evaluate(() => window.__lateActivation());
  await page.clock.runFor(300);
  expect(await page.evaluate(() => window.__stillHere)).toBe(true);
  await expect(update).toBeDisabled();
  await page.evaluate(() => window.__activateSilently());
  await page.waitForFunction(() => !window.__stillHere && document.body.classList.contains('app-ready'));
});

test('an uncontrolled startup reuses the existing repair registration and observes its current installation', async ({ page }) => {
  await page.addInitScript(() => {
    window.__registrations = 0;
    const sw = new EventTarget();
    const reg = new EventTarget();
    reg.scope = new URL('./', location.href).href;
    reg.active = { state: 'activated', scriptURL: new URL('sw.js?repair=1', location.href).href };
    reg.installing = Object.assign(new EventTarget(), { state: 'installing', scriptURL: reg.active.scriptURL });
    reg.update = async () => {};
    sw.register = async () => { window.__registrations++; return reg; };
    sw.getRegistration = async () => reg;
    window.__completeInstall = () => {
      sw.controller = reg.active;
      reg.waiting = reg.installing;
      reg.installing = null;
      reg.waiting.state = 'installed';
      reg.waiting.dispatchEvent(new Event('statechange'));
    };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: sw });
  });
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await page.evaluate(() => window.__completeInstall());
  expect(await page.evaluate(() => window.__registrations)).toBe(0);
  await expect(page.locator('#update-banner')).toBeVisible();
});

// A repair replaces the worker, not the document. It must also work when iOS
// does not deliver controllerchange, and never unregister the offline fallback.
test('repair-update-channel replaces the worker only after confirmation and does not reload', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  const { version } = JSON.parse(await readFile('manifest.webmanifest', 'utf8'));
  await page.evaluate(version => {
    const previous = { state: 'activated', scriptURL: new URL('sw.js', location.href).href };
    const reg = { active: previous, unregister() { window.__repairCalls.push('unregister'); } };
    const sw = {
      controller: previous,
      async getRegistration() { return reg; },
      async register(scriptURL) {
        window.__repairCalls.push('register');
        reg.waiting = {
          scriptURL, state: 'installed',
          postMessage({ type }, ports) {
            window.__repairCalls.push(type);
            if (type === 'GET_CACHE_VERSION') ports[0].postMessage(`timelog-v${version}`);
            if (type === 'SKIP_WAITING') {
              this.state = 'activated';
              sw.controller = reg.active = this;
              reg.waiting = null;
            }
          }
        };
        return reg;
      }
    };
    window.__repairCalls = [];
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: sw });
  }, version);
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await expect(btn).toBeVisible();

  // First click only arms the confirmation — must not unregister or reload yet.
  await btn.click();
  await expect(btn.locator('[data-role="cell-label"]')).toContainText('再次点击确认');
  expect(await page.evaluate(() => window.__repairCalls)).toEqual([]);
  await expect(btn).toHaveAttribute('aria-label', /不刷新页面/);
  await btn.click();
  await expect(page.locator('#info-toast')).toContainText(`更新通道已恢复 · 当前版本 v${version}`);
  await expect(page.locator('#info-toast')).toBeVisible();
  await expect(btn).toBeEnabled();
  expect(await page.evaluate(() => window.__repairCalls)).toEqual(['register', 'GET_CACHE_VERSION', 'SKIP_WAITING']);
  expect(await page.evaluate(() => history.state?.timelogRepairAt)).toBeUndefined();
});

test('repair-update-channel rejects login pages and failed responses, then allows retry', async ({ page }) => {
  await boot(page, 320, 'one-record', false, FIXED_NOW);
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  const probes = [];
  await page.route('**/sw.js?probe=*', route => {
    probes.push(route.request().method());
    return route.fulfill(probes.length === 1
      ? { status: 200, contentType: 'text/html', body: 'Sign in' }
      : { status: 503, contentType: 'application/javascript' });
  });
  for (let i = 1; i <= 2; i++) {
    await btn.click();
    await expect(btn).toContainText('再次点击确认');
    await btn.press('Enter');
    await expect(btn).toHaveAttribute('aria-label', /^修复更新通道：/);
    await expect(btn).toBeEnabled();
    await expect(page.locator('#info-toast')).toContainText('没有返回有效的更新文件');
    expect(probes).toHaveLength(i);
  }
  expect(probes).toEqual(['HEAD', 'HEAD']);
});

test('repair-update-channel stops a stalled check and restores the button', async ({ page }) => {
  await page.clock.install({ time: new Date(FIXED_NOW) });
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await page.route('**/sw.js?probe=*', () => {});
  await btn.click();
  await Promise.all([page.waitForRequest('**/sw.js?probe=*'), btn.click()]);
  await expect(btn).toBeDisabled();
  await page.clock.fastForward(10001);
  await expect(page.locator('#info-toast')).toContainText('无法连接更新站点');
  await expect(btn).toBeEnabled();
  await expect(btn).toHaveAttribute('aria-label', /^修复更新通道：/);
});

for (const step of ['getRegistration', 'register', 'version']) {
  test(`repair-update-channel: stalled ${step} releases the button and a late result cannot reload`, async ({ page }) => {
    await page.clock.install({ time: new Date(FIXED_NOW) });
    await boot(page, 375, 'one-record', false, FIXED_NOW);
    await page.evaluate(stalled => {
      window.__repairCalls = [];
      const wait = new Promise(resolve => { window.__resumeRepair = resolve; });
      const reg = { unregister() { window.__repairCalls.push('unregister'); } };
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
        async getRegistration() {
          window.__repairCalls.push('getRegistration');
          if (stalled === 'getRegistration') await wait;
          return reg;
        },
        async register(scriptURL) {
          window.__repairCalls.push('register');
          if (stalled === 'register') await wait;
          reg.waiting = { scriptURL, state: 'installed', async postMessage({ type }, ports) {
            if (type !== 'GET_CACHE_VERSION') { window.__repairCalls.push(type); return; }
            window.__repairCalls.push('version');
            await wait;
            ports[0].postMessage('timelog-v9.9.9');
          } };
          return reg;
        }
      } });
    }, step);
    await openAdvancedSheet(page);
    const btn = page.locator('#repair-update-btn');
    await btn.click();
    await btn.click();
    await page.waitForFunction(key => window.__repairCalls.includes(key), step);
    await expect(btn).toBeDisabled();
    await page.clock.fastForward(10001);
    await expect(btn).toBeEnabled();
    await expect(page.locator('#info-toast')).toContainText('可以继续使用');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.locator('#add-btn').click();
    await page.locator('#form-what').fill('继续输入');
    await page.evaluate(() => window.__resumeRepair());
    await page.clock.runFor(300);
    const steps = ['getRegistration', 'register', 'version'];
    expect(await page.evaluate(() => window.__repairCalls)).toEqual(steps.slice(0, steps.indexOf(step) + 1));
    await expect(page.locator('#update-banner')).toBeHidden();
    await expect(page.locator('#form-what')).toHaveValue('继续输入');
  });
}

test('repair-update-channel: no takeover means no success even with a stale controller', async ({ page }) => {
  await page.clock.install({ time: new Date(FIXED_NOW) });
  await page.addInitScript(() => {
    const sw = new EventTarget();
    sw.controller = { state: 'activated' };
    const reg = new EventTarget();
    reg.active = { state: 'activated' };
    reg.update = async () => {};
    sw.ready = Promise.resolve(reg);
    sw.register = async () => reg;
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: sw });
  });
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await page.evaluate(() => history.replaceState({ timelogRepairAt: Date.now() }, ''));
  await page.reload();
  await expect(page.locator('#info-toast')).toContainText('正在确认更新通道');
  await page.locator('#add-btn').click();
  await page.locator('#form-what').fill('确认期间可正常输入');
  await page.clock.fastForward(10001);
  await expect(page.locator('#info-toast')).toContainText('更新通道尚未确认');
  await expect(page.locator('#form-what')).toHaveValue('确认期间可正常输入');
});

test('repair-update-channel ignores a late response after leaving Advanced', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  const original = await btn.elementHandle();
  let finish;
  await page.route('**/sw.js?probe=*', route => {
    finish = () => route.fulfill({ status: 200, contentType: 'application/javascript' });
  });
  await btn.click();
  await btn.click();
  await expect(btn).toBeDisabled();
  await expect.poll(() => typeof finish).toBe('function');
  await page.keyboard.press('Escape');
  await expect(page.locator('#form-sheet-title')).toHaveText('更多');
  await finish();
  await expect.poll(() => original.getAttribute('aria-disabled')).toBeNull();
  await expect(page.locator('#form-sheet-title')).toHaveText('更多');
});

test('repair-update-channel cell refuses to act while offline and never touches the registration', async ({ page }) => {
  await page.addInitScript(() => {
    window.__unregisterCalls = 0;
    window.__online = false;
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => window.__online });
    const registration = new EventTarget();
    registration.unregister = () => { window.__unregisterCalls += 1; return Promise.resolve(true); };
    const serviceWorker = new EventTarget();
    serviceWorker.controller = {};
    serviceWorker.register = () => Promise.resolve(registration);
    serviceWorker.getRegistration = () => Promise.resolve(registration);
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorker });
  });
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await expect(btn).toBeVisible();

  await page.evaluate(() => { window.__preReloadSentinel = true; });
  await btn.click();

  const toast = page.locator('#info-toast');
  await expect(toast).toBeVisible();
  await expect(toast.locator('[data-role="info-message"]')).toContainText('联网');
  // Never armed (label unchanged), never unregistered, never navigated away.
  await expect(btn.locator('[data-role="cell-label"]')).toHaveText('修复更新通道');
  expect(await page.evaluate(() => window.__unregisterCalls)).toBe(0);
  expect(await page.evaluate(() => window.__preReloadSentinel)).toBe(true);
});

// Returning the existing worker without actually installing a replacement is
// not a successful repair. The old offline registration must still be usable.
test('repair-update-channel admits failure if register returns only the previous worker', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await page.evaluate(() => {
    window.__unregisterCalls = 0;
    const registration = { active: { state: 'activated' }, unregister() { window.__unregisterCalls += 1; } };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
      controller: registration.active,
      register: async () => registration,
      getRegistration: async () => registration
    } });
  });
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await expect(btn).toBeVisible();

  await page.evaluate(() => { window.__preReloadSentinel = true; });
  await btn.click();
  await expect(btn.locator('[data-role="cell-label"]')).toContainText('再次点击确认');
  // 武装态的可访问名必须跟着可见文字走，否则读屏用户停留在旧名称上。
  await expect(btn).toHaveAttribute('aria-label', /再次点击确认/);
  await btn.click();

  const toast = page.locator('#info-toast');
  await expect(toast).toBeVisible();
  await expect(toast.locator('[data-role="info-message"]')).toContainText('未能确认修复');
  expect(await page.evaluate(() => window.__unregisterCalls)).toBe(0);
  // sentinel 还在＝没有 reload；标签与可访问名都复位，可以再试。
  expect(await page.evaluate(() => window.__preReloadSentinel)).toBe(true);
  await expect(btn.locator('[data-role="cell-label"]')).toHaveText('修复更新通道');
  await expect(btn).toHaveAttribute('aria-label', /^修复更新通道：/);
});

// v77：历史日的默认续记起点。旧行为对「尾点是真实记录」的历史日返回该记录自身的
// ts——而历史日的最后一条按定义覆盖到 24:00，那天没有可续的尾巴，于是默认值恒撞
// 同刻冲突（点 FAB 进表单直接保存必被拦）。现在分两种形态：占位尾点仍是「续」，
// 真实尾点改为「补记 + 1min」，压线到 23:59 则当天无位、整块隐藏 FAB。
test('v77 historical day with a real tail defaults one minute later and says 补记, not 续', async ({ page }) => {
  await boot(page, 375, 'yesterday-residual', false, FIXED_NOW, -1);
  const sub = page.locator('#add-btn .fab-sub');
  await expect(sub).toBeVisible();
  await expect(sub).toHaveText('补记 23:01 起');

  // 默认起点必须是可用的：点开表单直接填内容保存，不得出现同刻冲突提示。
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await expect(page.locator('#form-sheet-title')).toContainText('补记');
  await page.locator('#form-what').fill('补一段');
  // 刻意不选标签：本用例验的是「默认时间可用」，选桶/选标签是另一条路径的事，
  // 而默认桶随尾点标签变化（v27），依赖它会让用例测到别的东西。
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  await expect(page.locator('.entry', { hasText: '补一段' })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries
    .filter(e => e.what === '补一段').map(e => e.ts));
  expect(saved).toHaveLength(1);
  expect(saved[0].slice(11)).toBe('23:01');
});

test('v77 historical day with a placeholder tail still says 续 (unchanged continuation)', async ({ page }) => {
  await boot(page, 375, 'yesterday-placeholder', false, FIXED_NOW, -1);
  await expect(page.locator('#add-btn .fab-sub')).toHaveText('续 23:00 起');
});

test('v77 historical day covered to 23:59 hides the FAB instead of offering a colliding default', async ({ page }) => {
  await boot(page, 375, 'yesterday-full-tail', false, FIXED_NOW, -1);
  await expect(page.locator('.entry', { hasText: '压线记录' })).toBeVisible();
  await expect(page.locator('#add-btn')).toBeHidden();
  await expect(page.locator('#list-fade')).toBeHidden();
});

test('v57 date entry matrix forces history/future modes and hides creation at +8', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW, null, null, 'log');
  await expect(page.locator('#add-btn')).toContainText('记一条');

  await page.locator('[data-action="shift-period"][data-delta="1"]').click();
  await expect(page.locator('#add-btn')).toContainText('计划一条');
  await page.locator('#add-btn').click();
  await expect(page.locator('#form-sheet-title')).toContainText('计划');
  await expect(page.locator('[data-role="record-mode-seg"]')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('timelog.recordMode'))).toBe('log');
  await page.getByRole('button', { name: '取消新增记录' }).click();

  for (let i = 0; i < 6; i += 1) await page.locator('[data-action="shift-period"][data-delta="1"]').click();
  await expect(page.locator('#add-btn')).toBeVisible();
  await expect(page.locator('#add-btn')).toContainText('计划一条');
  await page.locator('[data-action="shift-period"][data-delta="1"]').click();
  await expect(page.locator('#add-btn')).toBeHidden();
  await expect(page.locator('#list-fade')).toBeHidden();

  await page.locator('#today-btn').click();
  await page.locator('[data-action="shift-period"][data-delta="-1"]').click();
  await expect(page.locator('#add-btn')).toContainText('记一条');
  await page.locator('#add-btn').click();
  await expect(page.locator('#form-sheet-title')).toContainText('补记');
  await expect(page.locator('[data-role="record-mode-seg"]')).toHaveCount(0);
  await page.getByRole('button', { name: '取消新增记录' }).click();

  await page.locator('#today-btn').click();
  await page.locator('#add-btn').click();
  await expect(page.locator('[data-role="record-mode-seg"]')).toBeVisible();
  await expect(page.locator('[data-role="record-mode-seg"] [data-mode="log"]')).toHaveClass(/active/);
});

test('+8 day keeps existing plans viewable and editable while FAB stays hidden', async ({ page }) => {
  await boot(page, 768, 'planned-far', false, FIXED_NOW, 8);
  await expect(page.locator('#add-btn')).toBeHidden();
  await expect(page.locator('.entry[data-id="plan-far"]')).toBeVisible();
  await page.locator('.entry[data-id="plan-far"]').click();
  await expect(page.locator('#form-sheet-title')).toContainText('编辑');
});

test('plan defaults use the first valid five-minute tick, including midnight rollover', async ({ page }) => {
  await boot(page, 768, 'empty', false, '2026-06-29T12:56:00', null, null, 'plan');
  await page.locator('#add-btn').click();
  await expect(page.locator('#form-ts')).toHaveValue('2026-06-29T13:05');
  await page.getByRole('button', { name: '取消新增记录' }).click();
  await page.evaluate(() => window.__setFixedNow('2026-06-29T23:58:00'));
  await page.locator('#add-btn').click();
  await expect(page.locator('#form-ts')).toHaveValue('2026-06-30T00:05');
});

test('changing a new-plan date and cancelling leaves the main page date untouched; saving switches only after success', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW, null, null, 'log');
  await page.locator('#add-btn').click();
  await page.getByRole('button', { name: '记录计划中' }).click();
  await setFormTimestamp(page, '#form-ts', '2026-07-06T23:59');
  await page.getByRole('button', { name: '取消新增记录' }).click();
  await expect(page.locator('#period-label')).toHaveAttribute('aria-label', /2026\/06\/29/);
  expect(await page.evaluate(() => localStorage.getItem('timelog.selectedDate'))).toBe('2026-06-29');

  await page.locator('#add-btn').click();
  await setFormTimestamp(page, '#form-ts', '2026-07-06T23:59');
  await page.locator('#form-what').fill('第七天计划');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('timelog.selectedDate'))).toBe('2026-07-06');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.find(entry => entry.what === '第七天计划'));
  expect(saved).toMatchObject({ ts: '2026-07-06T23:59', planned: true });
});

test('+8 plan time stays in the sheet with an inline error and never writes', async ({ page }) => {
  await boot(page, 768, 'empty', false, FIXED_NOW, null, null, 'plan');
  await page.locator('#add-btn').click();
  await setFormTimestamp(page, '#form-ts', '2026-07-07T00:00');
  await page.locator('#form-what').fill('越界计划');
  await page.getByRole('button', { name: '选择标签：求职推进' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('#form-sheet')).toBeVisible();
  await expect(page.locator('[data-role="time-error"]')).toContainText('第 7 天 23:59');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.some(entry => entry.what === '越界计划'))).toBe(false);
});

for (const planCase of [
  { name: 'expired', state: 'planned-expired', offset: null, id: 'plan-expired', invalid: '2026-06-29T09:01' },
  { name: 'within-five-minutes', state: 'planned-near', offset: null, id: 'plan-near', invalid: '2026-06-29T12:38' },
  { name: 'beyond-seven-days', state: 'planned-far', offset: 8, id: 'plan-far', invalid: '2026-07-07T10:00' }
]) {
  test(`existing ${planCase.name} plan can edit text unchanged but any time change revalidates`, async ({ page }) => {
    await boot(page, 768, planCase.state, false, FIXED_NOW, planCase.offset);
    await page.locator(`.entry[data-id="${planCase.id}"]`).click();
    await expect(page.locator('.plan-expired-hint')).toBeVisible();
    await page.locator('[data-role="edit-what"]').fill(`${planCase.name} 文案已改`);
    await page.getByRole('button', { name: '保存修改' }).click();
    await expect(page.locator('#form-sheet')).toBeHidden();
    expect(await page.evaluate(id => JSON.parse(localStorage.getItem('timelog.v1')).entries.find(entry => entry.id === id).what, planCase.id)).toBe(`${planCase.name} 文案已改`);

    await page.locator(`.entry[data-id="${planCase.id}"]`).click();
    await setPlannedEditTimestamp(page, planCase.invalid);
    await page.getByRole('button', { name: '保存修改' }).click();
    await expect(page.locator('[data-role="time-error"]')).toBeVisible();
    await setPlannedEditTimestamp(page, '2026-06-30T09:00');
    await page.getByRole('button', { name: '保存修改' }).click();
    await expect(page.locator('#form-sheet')).toBeHidden();
    expect(await page.evaluate(id => JSON.parse(localStorage.getItem('timelog.v1')).entries.find(entry => entry.id === id).ts, planCase.id)).toBe('2026-06-30T09:00');
  });
}

test('planned edit exemption compares against the latest entry from the same load graph', async ({ page }) => {
  await boot(page, 768, 'planned-expired', false, FIXED_NOW);
  await page.locator('.entry[data-id="plan-expired"]').click();
  await page.locator('[data-role="edit-what"]').fill('只改文字');
  await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries.find(entry => entry.id === 'plan-expired').ts = '2026-06-29T08:00';
    localStorage.setItem('timelog.v1', JSON.stringify(data));
  });
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.locator('[data-role="conflict-error"]')).toContainText('重新打开');
  await expect(page.locator('[data-role="edit-what"]')).toHaveValue('只改文字');
  const latest = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries.find(entry => entry.id === 'plan-expired'));
  expect(latest).toMatchObject({ ts: '2026-06-29T08:00', what: '过期计划' });
});

test('DST planning window uses a real Playwright timezone context', async ({ browser }) => {
  const context = await browser.newContext({ timezoneId: 'America/New_York' });
  const page = await context.newPage();
  await boot(page, 768, 'empty', false, '2026-03-07T12:00:00');
  const result = await page.evaluate(async () => {
    const { planningWindow, validateTsForMode } = await import('/src/time.js');
    const now = new Date(2026, 2, 7, 12, 0, 0);
    const window = planningWindow(now);
    return {
      max: `${window.maxExclusive.getFullYear()}-${String(window.maxExclusive.getMonth() + 1).padStart(2, '0')}-${String(window.maxExclusive.getDate()).padStart(2, '0')}T${String(window.maxExclusive.getHours()).padStart(2, '0')}:${String(window.maxExclusive.getMinutes()).padStart(2, '0')}`,
      calendarHours: (window.maxExclusive - new Date(2026, 2, 7, 0, 0, 0)) / 3600000,
      lastMinuteOk: validateTsForMode('2026-03-14T23:59', { planned: true, now }).ok,
      boundaryOk: validateTsForMode('2026-03-15T00:00', { planned: true, now }).ok,
      offsetBefore: new Date(2026, 2, 7, 12).getTimezoneOffset(),
      offsetAfter: new Date(2026, 2, 9, 12).getTimezoneOffset()
    };
  });
  expect(result).toMatchObject({ max: '2026-03-15T00:00', calendarHours: 191, lastMinuteOk: true, boundaryOk: false });
  expect(result.offsetBefore).not.toBe(result.offsetAfter);
  await context.close();
});

test('overnight FAB defaults to today, writes two day-local segments, and switches to today', async ({ page }) => {
  await boot(page, 768, 'yesterday-placeholder', false, '2026-06-29T08:00:00', -1);
  await page.locator('#add-btn').click();
  await expect(page.locator('#form-sheet-title')).toContainText('过夜续记');
  await expect(page.locator('[data-role="overnight-summary"]')).toContainText('续昨晚 23:00 起 · 到今天 08:00 · 9h');
  await page.locator('#form-what').fill('睡觉');
  await selectSleepTag(page);
  await page.getByRole('button', { name: '保存时间记录' }).click();
  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ ts: '2026-06-28T23:00', what: '睡觉', tags: ['睡觉'] }),
    expect.objectContaining({ ts: '2026-06-29T00:00', what: '睡觉', tags: ['睡觉'] }),
    expect.objectContaining({ ts: '2026-06-29T08:00', what: '', tags: [] })
  ]));
  expect(await page.evaluate(() => localStorage.getItem('timelog.selectedDate'))).toBe('2026-06-29');
});

test('overnight can explicitly stop at 24:00 and remain on yesterday', async ({ page }) => {
  await boot(page, 768, 'yesterday-placeholder', false, '2026-06-29T08:00:00', -1);
  await page.locator('#add-btn').click();
  await page.getByRole('button', { name: '只记到 24:00' }).click();
  await page.locator('#form-what').fill('睡觉');
  await selectSleepTag(page);
  await page.getByRole('button', { name: '保存时间记录' }).click();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(stored.find(entry => entry.id === 'yesterday-open')).toMatchObject({ ts: '2026-06-28T23:00', what: '睡觉', tags: ['睡觉'] });
  expect(stored.some(entry => entry.ts.startsWith('2026-06-29'))).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem('timelog.selectedDate'))).toBe('2026-06-28');
});

test('moving overnight start into today creates one today segment and removes the day-end choice', async ({ page }) => {
  await boot(page, 768, 'yesterday-placeholder', false, '2026-06-29T08:00:00', -1);
  await page.locator('#add-btn').click();
  await setFormTimestamp(page, '#form-ts', '2026-06-29T02:00');
  await expect(page.getByRole('button', { name: '只记到 24:00' })).toBeHidden();
  await page.locator('#form-what').fill('睡觉');
  await selectSleepTag(page);
  await page.getByRole('button', { name: '保存时间记录' }).click();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(stored.find(entry => entry.id === 'yesterday-open')).toMatchObject({ what: '', tags: [] });
  expect(stored).toEqual(expect.arrayContaining([
    expect.objectContaining({ ts: '2026-06-29T02:00', what: '睡觉' }),
    expect.objectContaining({ ts: '2026-06-29T08:00', what: '' })
  ]));
  expect(stored.some(entry => entry.ts === '2026-06-29T00:00')).toBe(false);
});

test('overnight uses the first real today entry as hard end and preserves it', async ({ page }) => {
  await boot(page, 768, 'overnight-with-today-real', false, '2026-06-29T08:00:00', -1);
  await page.locator('#add-btn').click();
  await expect(page.locator('[data-role="overnight-summary"]')).toContainText('到今天 07:30');
  await page.locator('#form-what').fill('睡觉');
  await selectSleepTag(page);
  await page.getByRole('button', { name: '保存时间记录' }).click();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(stored.find(entry => entry.id === 'today-real')).toMatchObject({ ts: '2026-06-29T07:30', what: '洗漱' });
  expect(stored.some(entry => entry.ts === '2026-06-29T08:00')).toBe(false);
});

test('overnight boundary plan blocks today branch but leaves the 24:00 branch usable', async ({ page }) => {
  await boot(page, 768, 'overnight-midnight-plan', false, '2026-06-29T08:00:00', -1);
  await page.locator('#add-btn').click();
  await page.locator('#form-what').fill('睡觉');
  await selectSleepTag(page);
  await expect(page.locator('.preview-head.is-error')).toContainText('00:00');
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('[data-role="conflict-error"]')).toContainText('00:00');
  await page.getByRole('button', { name: '只记到 24:00' }).click();
  await page.getByRole('button', { name: '保存时间记录' }).click();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(stored.find(entry => entry.id === 'midnight-plan')).toMatchObject({ planned: true, what: '午夜计划' });
  expect(stored.find(entry => entry.id === 'yesterday-open')).toMatchObject({ what: '睡觉' });
  expect(await page.evaluate(() => localStorage.getItem('timelog.selectedDate'))).toBe('2026-06-28');
});

test('overnight preview invalidates after latest data changes and requires a second confirmation', async ({ page }) => {
  await boot(page, 768, 'yesterday-placeholder', false, '2026-06-29T08:00:00', -1);
  await page.locator('#add-btn').click();
  await page.locator('#form-what').fill('睡觉');
  await selectSleepTag(page);
  await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries.push({ id: 'cross-tab-real', ts: '2026-06-29T07:00', what: '洗漱', tags: ['洗漱'] });
    localStorage.setItem('timelog.v1', JSON.stringify(data));
  });
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('[data-role="conflict-error"]')).toContainText('请再次确认');
  await expect(page.locator('[data-role="overnight-summary"]')).toContainText('到今天 07:00');
  await page.getByRole('button', { name: '保存时间记录' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(stored.some(entry => entry.id === 'cross-tab-real')).toBe(true);
  expect(stored.some(entry => entry.ts === '2026-06-29T08:00')).toBe(false);
});

test('overnight form is data-shape only: midnight hard end and backfill do not trigger it', async ({ page }) => {
  await boot(page, 768, 'overnight-hardend-midnight', false, '2026-06-29T08:00:00', -1);
  await page.locator('#add-btn').click();
  await expect(page.locator('#form-sheet-title')).not.toContainText('过夜续记');
  await page.getByRole('button', { name: '取消新增记录' }).click();
});

test('backfill on yesterday placeholder remains ordinary backfill, not overnight continuation', async ({ page }) => {
  await boot(page, 768, 'yesterday-placeholder', false, '2026-06-29T08:00:00', -1);
  await page.locator('[data-action="backfill-seg"]').first().click();
  await expect(page.locator('#form-sheet-title')).toContainText('补录');
  await expect(page.locator('[data-role="overnight-end-mode"]')).toHaveCount(0);
});

test('boottrace is absent without the exact fragment', async ({ page }) => {
  await boot(page, 768, 'one-record', false, FIXED_NOW);
  await expect(page.locator('#boottrace-hud')).toHaveCount(0);
  expect(await page.evaluate(() => window.__timelogBootTrace)).toBeUndefined();
});

test('boottrace reports ordered phases and snapshot outcomes outside the v53 snapshot range', async ({ page }) => {
  await boot(page, 768, 'one-record', false, FIXED_NOW, null, null, null, '/#boottrace=1');
  const hud = page.locator('#boottrace-hud');
  await expect(hud).toBeVisible();
  let text = await hud.textContent();
  for (const mark of ['html_inline_start', 'app_module_body_start', 'init_start', 'first_render_complete', 'app_ready']) {
    expect(text).toContain(mark);
  }
  expect(text).toContain('snapshot=pending → no-snapshot');
  expect(text).toContain('不含点击主屏图标');
  expect(text).not.toContain('响应式测试记录');
  const placement = await page.locator('#boottrace-hud').evaluate(node => ({
    bodyChild: node.parentElement === document.body,
    insideApp: document.querySelector('.app').contains(node),
    insideFab: document.getElementById('add-btn').contains(node)
  }));
  expect(placement).toEqual({ bodyChild: true, insideApp: false, insideFab: false });

  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));
  text = await page.locator('#boottrace-hud').textContent();
  expect(text).toContain('snapshot=pending → dom-restored → adopted');
  expect(text).toContain('snapshot_adopted');

  await page.evaluate(() => {
    const snapshot = JSON.parse(sessionStorage.getItem('timelog.bootSnapshot.v1'));
    snapshot.appVersion = 'old';
    sessionStorage.setItem('timelog.bootSnapshot.v1', JSON.stringify(snapshot));
  });
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));
  await expect(page.locator('#boottrace-hud')).toContainText('dom-restored → rejected:version');

  await page.evaluate(() => {
    const snapshot = JSON.parse(sessionStorage.getItem('timelog.bootSnapshot.v1'));
    snapshot.today = '1999-01-01';
    sessionStorage.setItem('timelog.bootSnapshot.v1', JSON.stringify(snapshot));
  });
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));
  await expect(page.locator('#boottrace-hud')).toContainText('rejected:date');

  await page.evaluate(() => {
    const snapshot = JSON.parse(sessionStorage.getItem('timelog.bootSnapshot.v1'));
    snapshot.dataRaw = 'different';
    sessionStorage.setItem('timelog.bootSnapshot.v1', JSON.stringify(snapshot));
  });
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));
  await expect(page.locator('#boottrace-hud')).toContainText('rejected:data');

  await page.goto('/');
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));
  await expect(page.locator('#boottrace-hud')).toHaveCount(0);
});

test('boot diagnostics are off by default and write nothing', async ({ page }) => {
  await boot(page, 768, 'one-record', false, FIXED_NOW);
  expect(await page.evaluate(() => localStorage.getItem('timelog.bootDiag.v1'))).toBeNull();
});

test('enabled boot diagnostics append one privacy-bounded sample per boot with retention', async ({ page }) => {
  await boot(page, 768, 'one-record', false, FIXED_NOW);
  // boot() 的 init script 每次导航都 localStorage.clear() 后重新播种，所以诊断
  // key 必须由**之后注册**（因此之后执行）的 init script 写入，再 reload 生效。
  await page.addInitScript(() => {
    // 35 条旧样本挤压 30 条环形上限；at 递增让新样本的 gapMin 可计算。
    const samples = Array.from({ length: 35 }, (_, i) => ({ at: 1000000 + i * 60000, readyMs: 100 }));
    localStorage.setItem('timelog.bootDiag.v1', JSON.stringify({ enabled: true, samples }));
  });
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));
  await page.waitForFunction(() => {
    const parsed = JSON.parse(localStorage.getItem('timelog.bootDiag.v1') || 'null');
    return Boolean(parsed && parsed.samples.length && parsed.samples[parsed.samples.length - 1].ver);
  });
  const raw = await page.evaluate(() => localStorage.getItem('timelog.bootDiag.v1'));
  const parsed = JSON.parse(raw);
  expect(parsed.enabled).toBe(true);
  expect(parsed.samples.length).toBe(30);
  const sample = parsed.samples[parsed.samples.length - 1];
  // 字段白名单：只允许计时/布尔/命中数/固定枚举 SW 态，任何新增字段都必须在这里显式过审。
  expect(Object.keys(sample).sort()).toEqual([
    'at', 'cache', 'cacheCount', 'cacheFiles', 'controlled', 'fcpMs', 'gapMin', 'htmlMs',
    'moduleMs', 'nav', 'persisted', 'readyMs', 'snapshot', 'standalone', 'sw', 'ver'
  ]);
  // 诊断 v2（v68）：sw 只能是固定枚举拼接（i/w/a + Worker.state），fcpMs 数值或 -1。
  expect(sample.sw).toMatch(/^(|none|empty|[iwa]:[a-z]+(\+[iwa]:[a-z]+){0,2})$/);
  expect(typeof sample.fcpMs).toBe('number');
  expect(sample.fcpMs).toBeGreaterThanOrEqual(-1);
  expect(typeof sample.at).toBe('number');
  expect(typeof sample.controlled).toBe('boolean');
  expect(typeof sample.standalone).toBe('boolean');
  // same-tab reload 可能命中 v53 启动快照，snapshot 如实为 true；只锁类型。
  expect(typeof sample.snapshot).toBe('boolean');
  expect(sample.moduleMs).toBeGreaterThanOrEqual(0);
  expect(sample.readyMs).toBeGreaterThanOrEqual(sample.moduleMs);
  expect(typeof sample.gapMin).toBe('number');
  // 隐私金丝雀：样本串里绝不能出现任何记录内容。
  expect(raw).not.toContain('响应式测试记录');
});

test('more sheet toggles boot diagnostics, copies samples, and disable wipes them', async ({ page }) => {
  await page.addInitScript(() => {
    window.__copiedDiag = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: text => { window.__copiedDiag = text; return Promise.resolve(); } }
    });
  });
  await boot(page, 768, 'one-record', false, FIXED_NOW);
  await openAdvancedSheet(page);
  await expect(page.locator('[data-action="toggle-boot-diag"]')).toContainText('启动诊断：关');
  await expect(page.locator('#boot-diag-copy-btn')).toHaveCount(0);
  await page.locator('[data-action="toggle-boot-diag"]').click();
  await expect(page.locator('[data-action="toggle-boot-diag"]')).toContainText('启动诊断：开');
  await expect(page.locator('#boot-diag-copy-btn')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.bootDiag.v1')).enabled)).toBe(true);

  // boot() 的 init script 每次导航都 clear() 存储，reload 前用后注册的 init
  // script 把 UI 刚打开的开关接回去，才能覆盖「开着开关重启会记样本」。
  await page.addInitScript(() => {
    localStorage.setItem('timelog.bootDiag.v1', JSON.stringify({ enabled: true, samples: [] }));
  });
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('app-ready'));
  await page.waitForFunction(() => {
    const parsed = JSON.parse(localStorage.getItem('timelog.bootDiag.v1') || 'null');
    return Boolean(parsed && parsed.samples.length >= 1);
  });
  await openAdvancedSheet(page);
  await page.locator('#boot-diag-copy-btn').click();
  await page.waitForFunction(() => window.__copiedDiag !== '');
  const text = await page.evaluate(() => window.__copiedDiag);
  expect(text).toContain('# 时间尺启动诊断');
  expect(text).toContain('- UA: ');
  expect(text).toContain('SW接管');
  expect(text).not.toContain('响应式测试记录');

  await page.locator('[data-action="toggle-boot-diag"]').click();
  await expect(page.locator('[data-action="toggle-boot-diag"]')).toContainText('启动诊断：关');
  await expect(page.locator('#boot-diag-copy-btn')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('timelog.bootDiag.v1'))).toBeNull();
});

test('short viewport more sheet scrolls instead of compressing cell groups', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  // 最坏内容量：开启启动诊断（第四个分组 + 提示行），并压到 SE 级矮视口，
  // 让内容总高必然超过面板可用高度——v62 真机上这会把所有分组压扁裁切（P34）。
  await page.evaluate(() => localStorage.setItem('timelog.bootDiag.v1', JSON.stringify({ enabled: true, samples: [] })));
  await page.setViewportSize({ width: 375, height: 600 });
  // v84：主「更多」瘦身到 9 行、运维项下沉到「高级」，所以最坏内容量分布在两层，
  // 两层都要按 P34 判据看一遍（逐个分组比 scrollHeight/clientHeight）。
  await openBackupMenu(page);
  const clipped = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('.more-body .cell-group').forEach(group => {
      if (group.scrollHeight > group.clientHeight + 1) {
        out.push(`${group.textContent.trim().slice(0, 10)}: ${group.scrollHeight}>${group.clientHeight}`);
      }
    });
    return out;
  });
  expect(clipped).toEqual([]);
  // 超高必须转为正文滚动：滚到底后版本号可见，证明尾部内容可达而非被裁。
  const version = page.locator('.app-version');
  await version.scrollIntoViewIfNeeded();
  await expect(version).toBeVisible();
  // 第二现场：「高级」二级页在启动诊断开启时是两组 + 两段提示，同样按 P34 判据看。
  await page.locator('[data-action="open-advanced"]').click();
  await expect(page.locator('#form-sheet-title')).toHaveText('高级');
  const advClipped = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('.more-body .cell-group').forEach(group => {
      if (group.scrollHeight > group.clientHeight + 1) {
        out.push(`${group.textContent.trim().slice(0, 10)}: ${group.scrollHeight}>${group.clientHeight}`);
      }
    });
    return out;
  });
  expect(advClipped).toEqual([]);
  await page.getByRole('button', { name: '关闭高级设置' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('更多');

  // 第三现场：标签高级设置同样是 cell-group 装在 grid 正文里（且为 .tall 定高
  // 面板），矮视口下分组同样不得被压缩裁切。
  await page.getByRole('button', { name: '配置标签' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('标签高级设置');
  const configClipped = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('.config-body .cell-group').forEach(group => {
      if (group.scrollHeight > group.clientHeight + 1) {
        out.push(`${group.textContent.trim().slice(0, 10)}: ${group.scrollHeight}>${group.clientHeight}`);
      }
    });
    return out;
  });
  expect(configClipped).toEqual([]);
});

test('persistent storage is requested at app-ready', async ({ page }) => {
  await page.addInitScript(() => {
    if (window.StorageManager && StorageManager.prototype.persist) {
      StorageManager.prototype.persist = function () { window.__persistRequested = true; return Promise.resolve(false); };
    } else {
      window.__persistRequested = 'unsupported';
    }
  });
  await boot(page, 768, 'one-record', false, FIXED_NOW);
  await page.waitForFunction(() => window.__persistRequested !== undefined);
  const requested = await page.evaluate(() => window.__persistRequested);
  expect(requested === true || requested === 'unsupported').toBe(true);
});

test('ongoing minutes update on the minute without reopening the page', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-06-29T12:34:30') });
  await boot(page, 768, 'ongoing-tail');
  const before = await page.locator('.entry[data-id="ongoing"] .e-dur').textContent();
  await page.clock.fastForward(60_000);
  await expect.poll(() => page.locator('.entry[data-id="ongoing"] .e-dur').textContent()).not.toBe(before);
});

test('PWA resume immediately catches an ongoing duration up to the current minute', async ({ page }) => {
  await boot(page, 375, 'tail-placeholder', false, '2026-06-29T12:34:30');
  await expect(page.locator('.hero-aux')).toContainText('截至 12:34');
  await expect(page.locator('#add-btn .fab-sub')).toContainText('已 2h34min');

  await page.evaluate(() => {
    window.__setFixedNow('2026-06-29T18:55:10');
    window.dispatchEvent(new Event('focus'));
  });

  await expect(page.locator('.hero-aux')).toContainText('截至 18:55');
  await expect(page.locator('#add-btn .fab-sub')).toContainText('已 8h55min');
});

test('minute tick re-render keeps the day view scroll position (P35)', async ({ page }) => {
  // P35：WebKit 无 scroll anchoring，分钟 tick 的整页重渲染会把窗口滚动钳回顶部
  // ——回看今天早些的记录时每分钟被拽回一次。走真实 tick 路径（page.clock 快进
  // 跨分钟触发 setTimeout → refreshLiveClock → render），断言滚动位置不动。
  await page.clock.install({ time: new Date('2026-06-29T20:53:30') });
  await boot(page, 375, 'interval-three');
  // 压矮视口让今天视图必然可滚动，再滚进较早的记录。
  await page.setViewportSize({ width: 375, height: 420 });
  const target = await page.evaluate(() => {
    const max = document.scrollingElement.scrollHeight - window.innerHeight;
    window.scrollTo(0, Math.min(300, max - 20));
    return window.scrollY;
  });
  expect(target).toBeGreaterThan(100);
  const nowBefore = await page.locator('.tl-now-label').textContent();
  await page.clock.fastForward(60_000);
  // 渲染确实发生了（「现在」一线跨过分钟），而滚动位置纹丝不动。
  await expect.poll(() => page.locator('.tl-now-label').textContent()).not.toBe(nowBefore);
  expect(Math.abs(await page.evaluate(() => window.scrollY) - target)).toBeLessThanOrEqual(1);
});

// ---- v69 阶段格言（C13）：默认/自定义/隐藏三态、更多入口、导入合并、注入惰性 ----

const DEFAULT_MOTTO = '记录是手段，推进主线才是目的。';

test('day view shows the default stage motto; other views hide it (C13 ①)', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  const motto = page.locator('#motto-line');
  await expect(motto).toBeVisible();
  await expect(motto).toHaveText(DEFAULT_MOTTO);
  // 静态壳纪律：文案由 JS 填充，视觉引号来自 CSS 生成内容，不进 DOM 文本。
  await page.getByRole('button', { name: '周视图' }).click();
  await expect(motto).toBeHidden();
  await page.getByRole('button', { name: '天视图' }).click();
  await expect(motto).toBeVisible();
});

test('motto edits persist to config and clearing hides the line (C13 ②③)', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  await page.locator('#motto-line').click();
  await expect(page.locator('#form-sheet-title')).toHaveText('阶段格言');
  const input = page.locator('[data-role="motto-input"]');
  await expect(input).toHaveValue(DEFAULT_MOTTO);
  await input.fill('先投三份简历，再谈打磨');
  await page.getByRole('button', { name: '保存阶段格言' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  await expect(page.locator('#motto-line')).toHaveText('先投三份简历，再谈打磨');
  let config = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.config')));
  expect(config.motto).toBe('先投三份简历，再谈打磨');

  // 清空保存＝显式隐藏：行消失，config 落 ''（不是删键——删键会退回默认）。
  await page.locator('#motto-line').click();
  await page.locator('[data-role="motto-input"]').fill('');
  await page.getByRole('button', { name: '保存阶段格言' }).click();
  config = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.config')));
  expect(config.motto).toBe('');
  await expect(page.locator('#motto-line')).toBeHidden();
});

test('hidden motto stays reachable from 更多 and 恢复默认 round-trips to unset (C13 ③④)', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  // 先显式隐藏。
  await page.locator('#motto-line').click();
  await page.locator('[data-role="motto-input"]').fill('');
  await page.getByRole('button', { name: '保存阶段格言' }).click();
  await expect(page.locator('#motto-line')).toBeHidden();

  // 隐藏后唯一入口：「···」更多 → 阶段格言；从更多进入，取消要回到更多。
  await openBackupMenu(page);
  await page.getByRole('button', { name: '设置阶段格言' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('阶段格言');
  await expect(page.locator('[data-role="motto-input"]')).toHaveValue('');
  await page.getByRole('button', { name: '取消编辑阶段格言' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('更多');

  // 恢复默认 → 保存：行回到默认文案，且恰等于默认的值归一化回「未设置」（无 motto 键）。
  await page.getByRole('button', { name: '设置阶段格言' }).click();
  await page.getByRole('button', { name: '恢复默认格言' }).click();
  await expect(page.locator('[data-role="motto-input"]')).toHaveValue(DEFAULT_MOTTO);
  await page.getByRole('button', { name: '保存阶段格言' }).click();
  await expect(page.locator('#form-sheet-title')).toHaveText('更多');
  await page.getByRole('button', { name: '关闭更多菜单' }).click();
  await expect(page.locator('#motto-line')).toHaveText(DEFAULT_MOTTO);
  const config = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.config')));
  expect('motto' in config).toBe(false);
});

test('motto import merge keeps the local explicit value and adopts only when unset (C13 ⑤)', async ({ page }) => {
  await boot(page, 375, 'empty', false, FIXED_NOW);
  const merged = await page.evaluate(async () => {
    const s = await import('/src/storage.js');
    const importedCfg = { version: 1, mainline: [], chips: [], motto: '备份里的格言' };
    return {
      // 本机未设置 → 采备份值。
      adopt: s.mergeImportedConfig({ version: 1, mainline: [], chips: [] }, importedCfg).motto,
      // 本机自定义 → 本机优先。
      keepCustom: s.mergeImportedConfig({ version: 1, mainline: [], chips: [], motto: '本机格言' }, importedCfg).motto,
      // 本机显式隐藏('') → 同样是显式值，保留。
      keepHidden: s.mergeImportedConfig({ version: 1, mainline: [], chips: [], motto: '' }, importedCfg).motto,
      // 备份也没有 → 维持未设置。
      bothUnset: s.mergeImportedConfig({ version: 1, mainline: [], chips: [] }, { version: 1, mainline: [], chips: [] }).motto,
      // 导出面：config 进完整备份时 motto 一并携带（validateImportData 只认字符串）。
      validateBad: s.validateImportData({ entries: [], config: { motto: 42 } }).ok,
      validateGood: s.validateImportData({ entries: [], config: { motto: '好句子' } }).ok
    };
  });
  expect(merged.adopt).toBe('备份里的格言');
  expect(merged.keepCustom).toBe('本机格言');
  expect(merged.keepHidden).toBe('');
  expect(merged.bothUnset).toBeUndefined();
  expect(merged.validateBad).toBe(false);
  expect(merged.validateGood).toBe(true);
});

test('injected motto content renders inert via textContent/esc (C13 ⑥)', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  const payload = '<img src=x onerror=window.__pwned=1>';
  await page.locator('#motto-line').click();
  await page.locator('[data-role="motto-input"]').fill(payload);
  await page.getByRole('button', { name: '保存阶段格言' }).click();
  await expect(page.locator('#motto-line')).toHaveText(payload);
  // 行内不得出现真实 <img>；重开编辑 sheet（value 属性经 esc）同样惰性。
  expect(await page.locator('#motto-line img').count()).toBe(0);
  await page.locator('#motto-line').click();
  await expect(page.locator('[data-role="motto-input"]')).toHaveValue(payload);
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
});

// ---- v69 C14：第三桶显示名 漏损→偏航，内部键 leak 不变 ----

test('the third bucket reads 偏航 everywhere while its stored key stays leak (C14)', async ({ page }) => {
  // hero 只在当天有可统计记录时渲染（排除 empty）；又需要一个尾占位让续记能落库，
  // 否则续记起点与既有记录同刻会被同刻冲突拦下（那是既有行为，不是本用例的靶子）。
  await boot(page, 768, 'tail-placeholder', false, FIXED_NOW);

  // hero 次要数字标签 + 归类段控件都用新显示名；旧词不得残留在日视图。
  await expect(page.locator('.hero-label').nth(1)).toHaveText('偏航');
  await page.getByRole('button', { name: '记一条新的时间记录' }).click();
  await expect(page.locator('[data-action="pick-form-bucket"][data-bucket="leak"]')).toHaveText('偏航');

  // 选新桶 + 自定义标签保存：UI 说「偏航」，落库的桶键必须仍是 'leak'——存量备份和
  // CSS 令牌都按键走，改键会要求数据迁移。
  await page.getByRole('button', { name: '偏航' }).click();
  await expect(page.locator('[data-role="mainline-hint"]')).toContainText('偏航');
  await page.locator('#form-what').fill('放空一会');
  await page.locator('#form-ctag').fill('放空');
  await page.getByRole('button', { name: '保存时间记录' }).click();
  const config = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.config')));
  expect(config.chips).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: '放空', bucket: 'leak' })
  ]));

  // 摘要 Markdown 与标签高级设置也走新显示名。
  const summary = await page.evaluate(async () => {
    const { BUCKETS } = await import('/src/storage.js');
    return BUCKETS.leak;
  });
  expect(summary).toBe('偏航');
  await openBackupMenu(page);
  await page.getByRole('button', { name: '配置标签' }).click();
  await expect(page.locator('.config-body')).toContainText('偏航标签');
  await expect(page.locator('.config-body')).not.toContainText('漏损');
});

// ---- v70：长格言不得撑破窄屏（v69 引入的缺陷，修前 320px 实测必红）----

test('a long unbreakable motto wraps instead of overflowing at 320px', async ({ page }) => {
  await boot(page, 320, 'one-record', false, FIXED_NOW);
  // 中文可任意位置断行、从不暴露；一串不带空格的拉丁字符（粘 URL 即触发）无处可断，
  // 修复前会把 480px 的行挤进 279px 容器并撑出文档横向滚动。
  // 经真实编辑路径写入——不要走 localStorage + reload：boot() 的 addInitScript 会在
  // 每次导航重跑 localStorage.clear()，reload 会把刚写的格言擦掉，测试即变成绿色装饰。
  await page.locator('#motto-line').click();
  await page.locator('[data-role="motto-input"]').fill('a'.repeat(60));
  await page.getByRole('button', { name: '保存阶段格言' }).click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  await expect(page.locator('#motto-line')).toHaveText('a'.repeat(60));
  // 点「完成」后指针停在原坐标，sheet 关闭后那个位置正好压在 header「···」上，触发它
  // 的 hover tooltip——该 tooltip 在 320px 下会把文档撑到 399px（**先于本功能就存在**
  // 的缺陷，见 Git 快照 a11aa3d 中 docs/freeze-candidates.md 的 C15）。先把指针移开，否则这里测到的是那个 bug 而不是格言。
  await page.mouse.move(5, 700);

  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const el = document.getElementById('motto-line');
    return {
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
      lineScrollWidth: el.scrollWidth,
      lineClientWidth: el.clientWidth
    };
  });
  expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.docClientWidth);
  expect(metrics.lineScrollWidth).toBeLessThanOrEqual(metrics.lineClientWidth + 1);
  await expectNoHorizontalOverflow(page);
});

test('a motto truncated exactly on a space keeps no trailing blank', async ({ page }) => {
  await boot(page, 375, 'one-record', false, FIXED_NOW);
  // 第 60 个字符恰是空格时，slice 会留下尾空格并渲染成「…… 」。
  const stored = await page.evaluate(async () => {
    const { normalizeConfig } = await import('/src/storage.js');
    return normalizeConfig({ version: 1, mainline: [], chips: [], motto: 'a'.repeat(59) + ' b' }).motto;
  });
  expect(stored).toBe('a'.repeat(59));
  expect(stored.endsWith(' ')).toBe(false);
});

test.describe('SPEC-001/SPEC-002: legacy-origin permanent read-only banner', () => {
  const LEGACY_ORIGIN = 'https://wowayou.github.io';
  const LEGACY_PATH = '/time-logger/';
  const MIRROR_PATH = '/time-logger-site/app/';

  test('legacy origin shows a permanent, non-dismissable banner with only "打开新地址"', async ({ page }) => {
    await routeStaticOrigin(page, LEGACY_ORIGIN, LEGACY_PATH);
    await boot(page, 768, 'empty', false, FIXED_NOW, null, null, null, `${LEGACY_ORIGIN}${LEGACY_PATH}`);

    const notice = page.locator('#migration-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('只读');
    await expect(notice).toContainText('time.eigentime.org/app/');
    const openNew = notice.locator('[href]');
    await expect(openNew).toHaveAttribute('href', 'https://time.eigentime.org/app/');
    await expect(openNew).toHaveAttribute('target', '_blank');
    await expect(openNew).toHaveAttribute('rel', 'noopener');
    // SPEC-002: 常驻不可关闭——没有「知道了」，没有 dismissed 状态可持久化。
    await expect(page.locator('[data-action="dismiss-migration-notice"]')).toHaveCount(0);
    await expect(notice.getByRole('button')).toHaveCount(0);

    // 切视图/切周期这类日常导航不应让横幅消失——它没有任何可关闭状态。
    await page.getByRole('button', { name: '周视图' }).click();
    await expect(notice).toBeVisible();
    await page.reload();
    await page.waitForFunction(() => document.body.classList.contains('app-ready'));
    await expect(notice).toBeVisible();

    // 「···」更多菜单不再需要重开入口（横幅本身已是常驻的）。
    await openBackupMenu(page);
    await expect(page.locator('[data-action="reopen-migration-notice"]')).toHaveCount(0);
  });

  test('new origin (localhost baseline) never renders the banner', async ({ page }) => {
    await boot(page, 768, 'empty', false, FIXED_NOW);
    await expect(page.locator('#migration-notice')).toBeHidden();
    await openBackupMenu(page);
    await expect(page.locator('[data-action="reopen-migration-notice"]')).toHaveCount(0);
  });

  test('mirror preview path (time-logger-site/app/) does not trigger the legacy gate', async ({ page }) => {
    await routeStaticOrigin(page, LEGACY_ORIGIN, MIRROR_PATH);
    await boot(page, 768, 'empty', false, FIXED_NOW, null, null, null, `${LEGACY_ORIGIN}${MIRROR_PATH}`);
    await expect(page.locator('#migration-notice')).toBeHidden();
    // 镜像预览路径行为与新 origin 完全一致：读写皆不受限。
    await expect(page.locator('#add-btn')).not.toBeHidden();
  });
});

// SPEC-002 (v76): the legacy origin's soak period is over — it becomes a
// full read-only application. Every write-path entry point must be
// unreachable (FAB/list-fade, row-click-to-edit, the swipe edit/delete
// track, the 补一下/标记已发生/确认 action links, and the 更多 menu's 导入
// cell), while every read/export capability (browsing, summary, copy,
// storage backup, share backup, theme, help) keeps working exactly as on
// the new origin. `readOnly` flows from the same isLegacyOrigin() gate
// SPEC-001 introduced — see src/app.js render()/renderChrome() and
// src/ui.js renderTimeline's readOnly branch.
test.describe('SPEC-002: legacy-origin write paths are unreachable', () => {
  const LEGACY_ORIGIN = 'https://wowayou.github.io';
  const LEGACY_PATH = '/time-logger/';

  test('FAB and its fade layer are hidden even on a day that would otherwise allow new entries', async ({ page }) => {
    await routeStaticOrigin(page, LEGACY_ORIGIN, LEGACY_PATH);
    await boot(page, 768, 'one-record', false, FIXED_NOW, null, null, null, `${LEGACY_ORIGIN}${LEGACY_PATH}`);
    await expect(page.locator('#add-btn')).toBeHidden();
    await expect(page.locator('#list-fade')).toBeHidden();
  });

  test('a real record renders read-only: no data-action, no role=button, no swipe track, content still visible', async ({ page }) => {
    await routeStaticOrigin(page, LEGACY_ORIGIN, LEGACY_PATH);
    await boot(page, 768, 'one-record', false, FIXED_NOW, null, null, null, `${LEGACY_ORIGIN}${LEGACY_PATH}`);
    const entry = page.locator('.entry', { hasText: '响应式测试记录' });
    await expect(entry).toBeVisible();
    await expect(page.locator('.entry[data-action]')).toHaveCount(0);
    await expect(page.locator('.entry[role="button"]')).toHaveCount(0);
    await expect(page.locator('.swipe-row')).toHaveCount(0);
    await expect(page.locator('.swipe-actions')).toHaveCount(0);
    // Clicking the (non-interactive) card must not open the form sheet.
    await entry.click();
    await expect(page.locator('#form-sheet')).toBeHidden();
  });

  test('an unrecorded gap shows content without the 补一下 action or a click target', async ({ page }) => {
    await routeStaticOrigin(page, LEGACY_ORIGIN, LEGACY_PATH);
    // two-records leaves a real (>=15min) unrecorded gap before the first
    // 09:00 entry, unlike one-record where the whole day is one ongoing span.
    await boot(page, 768, 'two-records', false, FIXED_NOW, null, null, null, `${LEGACY_ORIGIN}${LEGACY_PATH}`);
    const gap = page.locator('.entry.gap');
    await expect(gap.first()).toBeVisible();
    await expect(page.locator('.entry.gap[data-action]')).toHaveCount(0);
    await expect(page.locator('.e-cta', { hasText: '补一下' })).toHaveCount(0);
  });

  test('a planned entry shows content without 标记已发生 or an edit click target', async ({ page }) => {
    await routeStaticOrigin(page, LEGACY_ORIGIN, LEGACY_PATH);
    await boot(page, 768, 'planned-only', false, FIXED_NOW, null, null, null, `${LEGACY_ORIGIN}${LEGACY_PATH}`);
    const planned = page.locator('.entry.planned');
    await expect(planned).toContainText('准备面试');
    await expect(planned).not.toHaveAttribute('data-action', 'start-edit');
    await expect(page.locator('[data-action="confirm-planned"]')).toHaveCount(0);
    await planned.click();
    await expect(page.locator('#form-sheet')).toBeHidden();
  });

  test('a pending-confirmation long segment shows content without the 确认 action link', async ({ page }) => {
    await routeStaticOrigin(page, LEGACY_ORIGIN, LEGACY_PATH);
    await boot(page, 768, 'pending-confirm-lunch', false, FIXED_NOW, null, null, null, `${LEGACY_ORIGIN}${LEGACY_PATH}`);
    await expect(page.locator('.entry', { hasText: '吃饭' })).toBeVisible();
    await expect(page.locator('[data-action="confirm-segment"]')).toHaveCount(0);
  });

  test('更多 menu drops the 导入备份 cell but keeps copy/storage/share', async ({ page }) => {
    await routeStaticOrigin(page, LEGACY_ORIGIN, LEGACY_PATH);
    await boot(page, 768, 'one-record', false, FIXED_NOW, null, null, null, `${LEGACY_ORIGIN}${LEGACY_PATH}`);
    // v84：摘要留在主「更多」，备份三项在「备份与导入」二级页——只读收敛的判据
    // 不变（导入 cell 不得渲染），只是分两层看。
    await openBackupMenu(page);
    await expect(page.locator('[data-action="copy-summary"]')).toBeVisible();
    await page.locator('[data-action="open-backup"]').click();
    await expect(page.locator('[data-action="import-json"]')).toHaveCount(0);
    await expect(page.locator('[data-action="copy-json"]')).toBeVisible();
    await expect(page.locator('[data-action="download-json"]')).toBeVisible();
    await expect(page.locator('[data-action="send-backup"]')).toBeVisible();
  });

  test('read/export capabilities are fully intact: week/month/year browsing, summary copy, theme', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: () => Promise.resolve() }
      });
    });
    await routeStaticOrigin(page, LEGACY_ORIGIN, LEGACY_PATH);
    await boot(page, 768, 'one-record', false, FIXED_NOW, null, null, null, `${LEGACY_ORIGIN}${LEGACY_PATH}`);
    await page.getByRole('button', { name: '周视图' }).click();
    await expect(page.locator('#period-label')).toHaveAttribute('aria-label', /周/);
    await page.getByRole('button', { name: '月视图' }).click();
    await expect(page.locator('#period-label')).toHaveAttribute('aria-label', /月/);
    await page.getByRole('button', { name: '年视图' }).click();
    await expect(page.locator('#period-label')).toHaveAttribute('aria-label', /年/);
    await page.getByRole('button', { name: '天视图' }).click();
    await openBackupMenu(page);
    await page.locator('[data-action="copy-summary"]').click();
    await expect(page.locator('#summary-btn')).toHaveClass(/copied/);
  });
});

// SPEC-011: standalone + apple-mobile-web-app-status-bar-style=black-translucent
// + viewport-fit=cover lets scrolled content run under the system status bar and
// visually collide with its clock/carrier glyphs (real-machine screenshot
// evidence in the spec). Playwright cannot simulate a non-zero
// env(safe-area-inset-top) — there is no notch/Dynamic Island in a headless or
// desktop browser context — so this suite only covers what a browser context
// *can* prove: the scrim exists, sits outside .app (not part of the v53 boot
// snapshot), is fixed/non-interactive, resolves to zero height with zero
// safe-area (so it has no effect on ordinary browsers/desktops), and its
// z-index sits below the update banner and form sheet per the existing scale.
// The actual "text no longer overlaps the status bar" claim is a real-device,
// real-screenshot verification (aa/dark, standalone, scrolled) — that closes
// the loop, not this suite (see SPEC-011's own P35 note: red-light proof for
// the occlusion claim itself is infeasible headless, and the spec says so
// explicitly rather than faking it).
//
// v76 retro: real-machine screenshots (after the scrim landed) showed a hard
// bottom edge slicing through header glyphs mid-scroll. The spec pre-approved
// an 8–12px --bg-to-transparent fade as the fallback; this adds a ::after on
// the scrim with `height: min(10px, env(safe-area-inset-top, 0px))` so the
// fade's own footprint collapses to 0 wherever the scrim itself does — same
// headless limitation as above (no real safe-area to screenshot), so the
// suite below can only prove the CSS shape (gradient present, zero height and
// non-interactive in a browser context), not the real-device "no more seam"
// claim.
test.describe('SPEC-011: fixed status-bar scrim', () => {
  test('scrim exists outside .app, fixed and non-interactive, z-index below the update banner and form sheet', async ({ page }) => {
    await boot(page, 375, 'empty', false, FIXED_NOW);
    const scrim = page.locator('.statusbar-scrim');
    await expect(scrim).toHaveCount(1);
    const info = await scrim.evaluate(el => {
      const style = getComputedStyle(el);
      return {
        position: style.position,
        pointerEvents: style.pointerEvents,
        top: style.top,
        left: style.left,
        right: style.right,
        zIndex: Number(style.zIndex),
        height: el.getBoundingClientRect().height,
        insideApp: Boolean(el.closest('.app')),
        precedesApp: Boolean(el.compareDocumentPosition(document.querySelector('.app')) & Node.DOCUMENT_POSITION_FOLLOWING)
      };
    });
    expect(info.position).toBe('fixed');
    expect(info.pointerEvents).toBe('none');
    expect(info.top).toBe('0px');
    expect(info.left).toBe('0px');
    expect(info.right).toBe('0px');
    expect(info.insideApp).toBe(false);
    expect(info.precedesApp).toBe(true);
    // No real safe-area in a headless/desktop browser context: env() resolves
    // to 0, so the scrim must have zero footprint there (real-device height —
    // 20/47/59px depending on device — is out of headless's reach).
    expect(info.height).toBe(0);

    const updateBannerZ = await page.locator('#update-banner').evaluate(el => Number(getComputedStyle(el).zIndex));
    const formSheetZ = await page.locator('#form-sheet').evaluate(el => Number(getComputedStyle(el).zIndex));
    expect(info.zIndex).toBeGreaterThan(0);
    expect(info.zIndex).toBeLessThan(updateBannerZ);
    expect(info.zIndex).toBeLessThan(formSheetZ);
  });

  test('scrim never occludes an interactive element in a browser context', async ({ page }) => {
    await boot(page, 375, 'empty', false, FIXED_NOW);
    // This is a defensive invariant (must hold both before and after the fix,
    // since a headless/desktop browser context always resolves the scrim to
    // zero height) rather than a regression check — the P35 red-light proof
    // for "the scrim exists at all" lives in the sibling test above.
    const hitsScrim = await page.evaluate(() => {
      const scrim = document.querySelector('.statusbar-scrim');
      if (!scrim) return false;
      const width = window.innerWidth;
      for (let x = 0; x < width; x += 15) {
        if (document.elementFromPoint(x, 0) === scrim) return true;
      }
      return false;
    });
    expect(hitsScrim).toBe(false);
    const iconReachable = await page.evaluate(() => {
      const icon = document.querySelector('.hdr-icon-link');
      const r = icon.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, Math.max(0, r.top + 1));
      return top === icon || icon.contains(top);
    });
    expect(iconReachable).toBe(true);
  });

  test('bottom-edge fade: gradient exists, non-interactive, and collapses to zero height with zero safe-area', async ({ page }) => {
    await boot(page, 375, 'empty', false, FIXED_NOW);
    const info = await page.evaluate(() => {
      const scrim = document.querySelector('.statusbar-scrim');
      const after = getComputedStyle(scrim, '::after');
      return {
        backgroundImage: after.backgroundImage,
        pointerEvents: after.pointerEvents,
        position: after.position,
        height: after.height
      };
    });
    // A real gradient, not the scrim's own flat --bg fill.
    expect(info.backgroundImage).toMatch(/linear-gradient/);
    expect(info.pointerEvents).toBe('none');
    expect(info.position).toBe('absolute');
    // No real safe-area in a headless/desktop browser context: min(10px, 0px)
    // must resolve to 0 — the fade must not appear as a lingering band on
    // ordinary browsers/desktops just because the scrim above it is gone.
    expect(info.height).toBe('0px');

    // The fade must not create a new hit-testable region either, even though
    // it's zero-height here — reuse the same elementFromPoint sweep just
    // below where the scrim would end.
    const hitsFade = await page.evaluate(() => {
      const width = window.innerWidth;
      for (let x = 0; x < width; x += 15) {
        const el = document.elementFromPoint(x, 0);
        if (el && el.matches && el.matches('.statusbar-scrim')) return true;
      }
      return false;
    });
    expect(hitsFade).toBe(false);
  });
});

// SPEC-014 §1.6 (handed off from SPEC-015 §4): the More sheet's help group
// gains a Privacy Policy link. This covers the zh side (default locale);
// the en side is covered in tests/ui_smoke_en.spec.js. Purely additive test
// appended at the end of the file — no existing assertion is touched.
test('more sheet exposes the Chinese privacy policy link (SPEC-014 §1.6)', async ({ page }) => {
  await boot(page, 768, 'empty');
  await openBackupMenu(page);
  const privacyLink = page.locator('a[href$="/privacy/"]');
  await expect(privacyLink).toContainText('隐私政策');
  await expect(privacyLink).toHaveAttribute('href', 'https://time.eigentime.org/privacy/');
  await expect(privacyLink).toHaveAttribute('target', '_blank');
  await expect(privacyLink).toHaveAttribute('rel', 'noopener');
});
