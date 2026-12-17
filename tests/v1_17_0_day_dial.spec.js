import { test, expect } from './startup_fixture.js';
import { boot, FIXED_NOW, expectNoHorizontalOverflow } from './ui_fixture.js';

const today = FIXED_NOW.slice(0, 10);
const raw = page => page.evaluate(() => localStorage.getItem('timelog.v1'));
const toggle = page => page.locator('#ruler .dial-toggle');

async function seed(page, entries) {
  await page.evaluate(list => {
    localStorage.setItem('timelog.v1', JSON.stringify({ version: 1, entries: list }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'timelog.v1', storageArea: localStorage }));
  }, entries);
}

test('dial is opt-in, remembers the chart and restores focus without changing records', async ({ page }) => {
  await boot(page, 390, 'tail-placeholder', false, FIXED_NOW);
  const before = await raw(page);
  await expect(page.locator('.hero-bar')).toBeVisible();
  await page.locator('.hero-switch').click();
  await toggle(page).press('Enter');
  await expect(toggle(page)).toBeFocused();
  await expect(page.locator('.dial-face')).toHaveAccessibleName(/今日主线.*1h.*现在 12:34/);
  await expect(page.locator('.dial-gap')).toHaveText('本段未记 2h35min');
  await page.locator('#view-tabs [data-view="week"]').click();
  await expect(page.locator('.hh-week')).toBeVisible();
  await expect(toggle(page)).toHaveCount(0);
  await page.locator('#view-tabs [data-view="day"]').click();
  await expect(page.locator('.dial-face')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('timelog.dayDial'))).toBe('1');
  await toggle(page).press('Space');
  await expect(toggle(page)).toBeFocused();
  await expect(page.locator('.hh-day')).toBeVisible();
  expect(await raw(page)).toBe(before);
});

test('minute positions include small gaps, distinguish plans, and link to the correct row without editing', async ({ page }) => {
  await boot(page, 390, 'empty', false, today + 'T14:38:00');
  await expect(toggle(page)).toHaveCount(0);
  await seed(page, [
    { id: 'a', ts: today + 'T00:05', what: '早餐', tags: ['吃饭'] },
    { id: 'b', ts: today + 'T10:05', what: '', tags: [] },
    { id: 'c', ts: today + 'T10:30', what: '写方案', tags: ['求职推进'] },
    { id: 'd', ts: today + 'T14:00', what: '', tags: [] },
    { id: 'p', ts: today + 'T18:00', what: '以后做', tags: ['求职推进'], planned: true }
  ]);
  const before = await raw(page);
  await toggle(page).click();
  await expect(page.locator('.dial-face')).toHaveAccessibleName(/3h30min.*未记 1h8min（3段）/);
  await expect(page.locator('.dial-gap')).toHaveText('本段未记 38min');
  await expect(page.locator('.dial-plan')).toHaveAttribute('cx', '60.00');
  await expect(page.locator('.dial-segment')).toHaveCount(5);
  await expect(page.locator('.dial-segment').first()).not.toHaveAttribute('data-action');
  const arc = page.locator('.dial-segment[data-dial-id="c"]');
  expect(await arc.evaluate(el => el.getTotalLength())).toBeCloseTo(2 * Math.PI * 120 * 210 / 1440, 1);
  const point = await arc.evaluate(el => {
    const { x, y } = el.getPointAtLength(el.getTotalLength() / 2).matrixTransform(el.getScreenCTM());
    return { x, y };
  });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('.entry[data-id="c"]')).toBeFocused();
  await expect(page.locator('#form-sheet')).toBeHidden();
  expect(await raw(page)).toBe(before);
  await page.evaluate(() => {
    window.__setFixedNow('2026-06-29T14:39:00');
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.locator('.dial-time')).toHaveText('现在 14:39');
  await expect(page.locator('.dial-gap')).toHaveText('本段未记 39min');
});

test('a whole past day makes a full ring, with no current time, and a plan alone stays out of totals', async ({ page }) => {
  await boot(page, 320, 'empty', false, FIXED_NOW, -1);
  await seed(page, [
    { id: 'full', ts: '2026-06-28T00:00', what: '全天', tags: ['求职推进'] },
    { id: 'plan', ts: '2026-06-30T16:00', what: '预约', tags: ['吃饭'], planned: true }
  ]);
  await toggle(page).click();
  await expect(page.locator('.dial-value')).toHaveText('24h');
  await expect(page.locator('.dial-now')).toHaveCount(0);
  expect(await page.locator('.dial-segment').evaluate(el => el.getTotalLength())).toBeCloseTo(240 * Math.PI, 0);
  for (let i = 0; i < 2; i++) await page.locator('[data-action="shift-period"][data-delta="1"]').click();
  await expect(page.locator('.entry.planned')).toHaveCount(1);
  await expect(page.locator('.dial-face')).toHaveCount(0);
});

test('restoring a different dial preference rejects the old snapshot, with a narrow English layout', async ({ page }) => {
  await boot(page, 320, 'tail-placeholder', false, FIXED_NOW);
  await page.addInitScript(() => localStorage.setItem('timelog.locale', 'en'));
  await page.reload();
  await expect(toggle(page)).toHaveText('Dial');
  await page.addInitScript(() => localStorage.setItem('timelog.dayDial', '1'));
  await page.reload();
  await expect(page.locator('.dial-time')).toHaveText('Now 12:34');
  await expect(toggle(page)).toHaveText('Summary');
  await expectNoHorizontalOverflow(page);
  await toggle(page).click();
  await expect(page.locator('.hero-bar')).toBeVisible();
});

test('prioritises logged labels over unlogged gaps and keeps 14:38 totals explicit', async ({ page }) => {
  await boot(page, 390, 'empty', false, today + 'T14:38:00');
  await seed(page, [
    { id: 's1', ts: today + 'T00:00', what: '睡眠', tags: ['吃饭'] },
    { id: 's2', ts: today + 'T07:30', what: '早餐', tags: ['吃饭'] },
    { id: 's3', ts: today + 'T08:00', what: '写方案', tags: ['求职推进'] },
    { id: 'g1', ts: today + 'T10:00', what: '', tags: [] },
    { id: 's4', ts: today + 'T10:30', what: '整理资料', tags: ['求职推进'] },
    { id: 's5', ts: today + 'T12:00', what: '午餐', tags: ['吃饭'] },
    { id: 's6', ts: today + 'T13:00', what: '读书', tags: ['求职推进'] },
    { id: 'g2', ts: today + 'T14:00', what: '', tags: [] }
  ]);
  await toggle(page).click();
  await expect(page.locator('.dial-face')).toHaveAccessibleName(/未记 1h8min（2段）/);
  await expect(page.locator('.dial-gap')).toHaveText('本段未记 38min');
  const labels = await page.locator('.dial-labels text').allTextContents();
  for (const name of ['睡眠', '早餐', '写方案', '整理资料', '午餐', '读书']) {
    expect(labels).toContain(name);
  }
  expect(labels).not.toContain('30min');
  expect(labels).not.toContain('38min');
  // Tail segment reaching `now` leaves no dasharray gap before the pointer.
  const tailDash = await page.locator('.dial-segment[data-dial-id="g2"]').evaluate(el => ({
    dash: parseFloat(el.getAttribute('stroke-dasharray') || '0'),
    len: el.getTotalLength()
  }));
  expect(tailDash.dash).toBeCloseTo(tailDash.len, 1);
  // Dynamic pill width expands cleanly without overflow on long English text.
  const pill = await page.locator('.dial-pill').evaluate(el => Number(el.getAttribute('width')));
  expect(pill).toBeGreaterThanOrEqual(96);
  expect(pill).toBeLessThanOrEqual(166);
  await expectNoHorizontalOverflow(page);
});

test('enlarged hit targets locate planned dots near now and isolated short segments', async ({ page }) => {
  await boot(page, 390, 'empty', false, today + 'T14:38:00');
  await seed(page, [
    { id: 'a', ts: today + 'T00:00', what: '早间', tags: ['吃饭'] },
    { id: 's', ts: today + 'T06:00', what: '喝水', tags: ['吃饭'] },
    { id: 'b', ts: today + 'T06:05', what: '上午', tags: ['求职推进'] },
    { id: 'p', ts: today + 'T14:44', what: '开会', tags: ['求职推进'], planned: true }
  ]);
  const before = await raw(page);
  await toggle(page).click();
  // Planned marker paints above the current-time pointer (which ignores pointer events).
  const planAfterNow = await page.evaluate(() => {
    const now = document.querySelector('.dial-now');
    const plan = document.querySelector('.dial-plan[data-dial-id="p"]');
    return Boolean(now && plan && (now.compareDocumentPosition(plan) & Node.DOCUMENT_POSITION_FOLLOWING));
  });
  expect(planAfterNow).toBe(true);
  await expect(page.locator('.dial-now')).toHaveCSS('pointer-events', 'none');
  // Click off-center on the planned dot hit target (outside r=4.5, inside r=14).
  const planPt = await page.locator('.dial-plan-hit[data-dial-id="p"]').evaluate(el => {
    const svg = el.ownerSVGElement;
    const pt = svg.createSVGPoint();
    pt.x = Number(el.getAttribute('cx')) + 10;
    pt.y = Number(el.getAttribute('cy'));
    const screen = pt.matrixTransform(el.getScreenCTM());
    return { x: screen.x, y: screen.y };
  });
  await page.mouse.click(planPt.x, planPt.y);
  await expect(page.locator('.entry[data-id="p"]')).toBeFocused();
  await expect(page.locator('#form-sheet')).toBeHidden();
  // Click off-center on the isolated 5-minute segment hit circle (outside ~2.6px arc, inside r=11).
  const shortPt = await page.locator('.dial-seg-hit[data-dial-id="s"]').evaluate(el => {
    const svg = el.ownerSVGElement;
    const pt = svg.createSVGPoint();
    pt.x = Number(el.getAttribute('cx'));
    pt.y = Number(el.getAttribute('cy')) + 7;
    const screen = pt.matrixTransform(el.getScreenCTM());
    return { x: screen.x, y: screen.y };
  });
  await page.mouse.click(shortPt.x, shortPt.y);
  await expect(page.locator('.entry[data-id="s"]')).toBeFocused();
  await expect(page.locator('#form-sheet')).toBeHidden();
  expect(await raw(page)).toBe(before);
});
