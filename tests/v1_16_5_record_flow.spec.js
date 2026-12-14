import { expect, test } from '@playwright/test';
import { boot, FIXED_NOW } from './ui_fixture.js';

async function openNew(page, width = 375) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page, width, 'tail-placeholder', false, FIXED_NOW);
  await page.setViewportSize({ width, height: width === 320 ? 568 : 667 });
  await page.locator('#add-btn').click();
}

const stored = page => page.evaluate(() => localStorage.getItem('timelog.v1'));
const selected = '#form-chips .chip[aria-pressed="true"]';

test('a short entry keeps common tags and the custom field in reach', async ({ page }) => {
  await openNew(page);
  const what = page.locator('#form-what');
  await what.fill('整理资料');
  const layout = await page.locator('.form-sheet-body').evaluate(body => {
    const rect = s => body.querySelector(s).getBoundingClientRect();
    const field = rect('#form-what'), bucket = rect('.bucket-seg'), tag = rect('#form-chips .chip');
    return { fieldGap: bucket.top - field.bottom, tagGap: tag.top - bucket.bottom,
      hit: tag.height, last: rect('#form-ctag').bottom, bottom: body.getBoundingClientRect().bottom };
  });
  expect(layout.fieldGap).toBeGreaterThanOrEqual(8);
  expect(layout.fieldGap).toBeLessThanOrEqual(20);
  expect(layout.tagGap).toBeLessThanOrEqual(40);
  expect(layout.hit).toBeGreaterThanOrEqual(44);
  expect(layout.last).toBeLessThanOrEqual(layout.bottom);
  await page.locator('[data-role="what-label"]').click();
  await expect(what).toBeFocused();
  await expect(what).toHaveAccessibleName('做了什么');
});

test('long historical tag leaves the task readable and the whole suggestion tappable', async ({ page }) => {
  await openNew(page, 320);
  await page.addInitScript(() => {
    const key = 'timelog.v1';
    const data = JSON.parse(localStorage.getItem(key));
    data.entries.unshift({ id: 'past', ts: '2026-06-28T12:00', what: '写方案', tags: ['特别长的历史标签'.repeat(8)] });
    localStorage.setItem(key, JSON.stringify(data));
  });
  await page.reload();
  await page.locator('#add-btn').click();
  await page.locator('#form-what').fill('方案');
  const item = page.locator('.what-sug');
  const geometry = await item.evaluate(el => {
    const body = el.closest('.form-sheet-body');
    const text = el.querySelector('.what-sug-text');
    return { overflow: body.scrollWidth - body.clientWidth, task: text.clientWidth,
      natural: text.scrollWidth, height: el.getBoundingClientRect().height };
  });
  expect(geometry.overflow).toBeLessThanOrEqual(1);
  expect(geometry.task).toBe(geometry.natural);
  expect(geometry.task).toBeGreaterThan(0);
  expect(geometry.height).toBeGreaterThanOrEqual(44);
  await expect(item).toHaveAccessibleName(/写方案.*特别长的历史标签/);
  await item.click();
  await expect(page.locator('#form-what')).toHaveValue('写方案');
  await expect(page.locator(selected)).toHaveCount(0);
});

test('reselecting a category preserves the tag and keyboard selection keeps focus', async ({ page }) => {
  await openNew(page);
  await page.locator('#form-what').fill('整理资料');
  const chip = page.locator('#form-chips .chip').first();
  await chip.press('Space');
  await expect(chip).toBeFocused({ timeout: 1200 });
  await page.locator('.bucket-seg .active').click();
  await expect(page.locator(selected)).toHaveText('求职推进');
  await page.locator('.sh-done').click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  expect(JSON.parse(await stored(page)).entries.filter(e => e.what === '整理资料').map(e => e.tags)).toEqual([['求职推进']]);
});

test('deselecting a tag matched by custom text clears the saved choice as well', async ({ page }) => {
  await openNew(page);
  await page.locator('#form-what').fill('整理资料');
  await page.locator('#form-ctag').fill('求职推进');
  await page.locator('.bucket-seg .active').click();
  await expect(page.locator('#form-ctag')).toHaveValue('求职推进', { timeout: 1200 });
  await page.locator(selected).click();
  await expect(page.locator('#form-ctag')).toHaveValue('');
  await expect(page.locator('[data-role="no-tag-hint"]')).toBeVisible();
  await page.locator('.sh-done').click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  expect(JSON.parse(await stored(page)).entries.find(e => e.what === '整理资料').tags).toEqual(['未知']);
});

test('blank save explains how to recover and leaves the selected time and tag intact', async ({ page }) => {
  await openNew(page);
  const before = await stored(page);
  const what = page.locator('#form-what');
  const time = await page.locator('#form-ts').inputValue();
  await page.locator('#form-chips .chip').first().click();
  await what.fill('  ');
  await page.locator('.sh-done').click();
  await expect(what).toBeFocused();
  await expect(what).toHaveAttribute('aria-invalid', 'true', { timeout: 1200 });
  await expect(what).toHaveAccessibleDescription(/填写/);
  await expect(page.locator('[data-role="what-error"]')).toBeInViewport();
  expect(await stored(page)).toBe(before);
  await what.fill('整理资料');
  await expect(what).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('[data-role="what-error"]')).toBeHidden();
  await expect(page.locator('#form-ts')).toHaveValue(time);
  await expect(page.locator(selected)).toHaveText('求职推进');
  await what.press('Control+Enter');
  await expect(page.locator('#form-sheet')).toBeHidden();
  expect(JSON.parse(await stored(page)).entries.find(e => e.what === '整理资料')).toMatchObject({ ts: time, tags: ['求职推进'] });
});

test('composition keys cannot prematurely save or dismiss an unfinished record', async ({ page }) => {
  await openNew(page);
  const before = await stored(page);
  const what = page.locator('#form-what');
  await what.fill('拼音候选');
  for (const key of ['Enter', 'Escape']) {
    await what.dispatchEvent('keydown', { key, ctrlKey: key === 'Enter', isComposing: true, bubbles: true });
    await expect(page.locator('#form-sheet')).toBeVisible({ timeout: 1200 });
    expect(await stored(page)).toBe(before);
  }
  await what.press('Enter');
  await expect(what).toHaveValue('拼音候选\n');
  await what.press('Control+Enter');
  await expect(page.locator('#form-sheet')).toBeHidden();
});

test('confirming an auto-selected category keeps it when the activity changes', async ({ page }) => {
  await openNew(page);
  const what = page.locator('#form-what');
  await what.fill('睡觉');
  await page.locator('.bucket-seg [data-bucket="maintain"]').click();
  await expect(page.locator(selected)).toHaveText('睡觉');
  await what.fill('刷手机');
  await expect(page.locator('.bucket-seg .active')).toHaveAttribute('data-bucket', 'maintain');
  await expect(page.locator(selected)).toHaveCount(0);
});

test('editing a record clears stale custom chips and recovers from an empty description', async ({ page }) => {
  await boot(page, 320, 'tail-placeholder', false, FIXED_NOW);
  await page.addInitScript(() => localStorage.setItem('timelog.locale', 'en'));
  await page.reload();
  await page.locator('.entry[data-id="today-1"] .e-what').click();
  const what = page.locator('[data-role="edit-what"]');
  const custom = page.locator('[data-role="edit-custom-tag"]');
  const before = await stored(page);
  await expect(what).toHaveAccessibleName('What did you do?');
  await expect(custom).toHaveAccessibleName('Custom tag');
  await custom.fill('临时标签');
  await expect(page.locator('.chip-draft')).toBeVisible();
  await page.locator('[data-action="pick-edit-tag"][data-tag="求职推进"]').click();
  await expect(page.locator('.chip-draft')).toHaveCount(0);
  await expect(custom).toHaveValue('');
  await what.fill('');
  await page.locator('[data-action="commit-edit"]').click();
  await expect(what).toHaveAccessibleDescription('Enter an activity before saving.');
  expect(await stored(page)).toBe(before);
  await what.fill('完成设计稿');
  await page.locator('[data-action="commit-edit"]').click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  expect(JSON.parse(await stored(page)).entries.find(e => e.id === 'today-1')).toMatchObject({ what: '完成设计稿', tags: ['求职推进'] });
});

for (const width of [320, 375]) {
  test(`a quick save keeps the new row clear of the add button at ${width}px`, async ({ page }) => {
    await openNew(page, width);
    await page.locator('.sh-cancel').click();
    await expect(page.locator('#form-sheet')).toBeHidden();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.locator('#add-btn').click();
    await page.locator('#form-what').fill('写周报');
    await page.locator('#form-chips .chip').first().click();
    await page.locator('.sh-done').click();
    await expect(page.locator('#form-sheet')).toBeHidden();
    const result = await page.locator('.entry').filter({ hasText: '写周报' }).evaluate(row => {
      const button = document.getElementById('add-btn').getBoundingClientRect();
      const saved = row.getBoundingClientRect();
      return { gap: button.top - saved.bottom, top: saved.top, scroll: window.scrollY };
    });
    expect(result.gap).toBeGreaterThanOrEqual(8);
    expect(result.top).toBeGreaterThanOrEqual(0);
    if (width === 375) expect(result.scroll).toBe(0);
    else expect(result.gap).toBeLessThan(10);
  });
}
