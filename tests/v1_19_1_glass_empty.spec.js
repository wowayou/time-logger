import { test, expect } from '@playwright/test';
import { bootLocale, TODAY_KEY, YESTERDAY_KEY } from './i18n_fixture.js';
import { boot, FIXED_NOW, routeStaticOrigin } from './ui_fixture.js';

async function enableGlass(page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('[data-action="open-more"]').click();
  await page.locator('#desktop-seg [data-layout="glass"]').click();
  await page.locator('.sh-cancel').click();
  await expect(page.locator('html')).toHaveAttribute('data-desktop', 'glass');
}

async function checkEmptyLayout(page) {
  const add = page.locator('#add-btn');
  await expect(add).toBeVisible();
  await expect(page.locator('#timeline .empty-tip')).toBeHidden();
  await expect(page.locator('.tl-head')).toBeHidden();
  await expect(page.locator('.fab-sub')).toBeHidden();
  await expect(page.locator('.empty-day .muted-note')).toBeVisible();
  const rect = selector => page.locator(selector).boundingBox();
  const header = await rect('.hdr');
  const label = await rect('#period-label');
  const today = await rect('#today-btn');
  expect(Math.abs(today.y - label.y)).toBeLessThan(1);
  expect(today.x + today.width).toBeLessThanOrEqual((await rect('#view-tabs')).x);
  expect(today.y + today.height).toBeLessThanOrEqual(header.y + header.height);
  const frame = await rect('.desktop-frame');
  const title = await rect('.empty-day .muted-note');
  const action = await add.boundingBox();
  expect(action.y).toBeGreaterThanOrEqual(title.y + title.height);
  expect(action.y + action.height).toBeLessThan(frame.y + frame.height);
  expect(Math.abs(action.x + action.width / 2 - frame.x - frame.width / 2)).toBeLessThan(1);
  await expect(add).toBeInViewport({ ratio: 1 });
}

test('深空空白历史日：日期与返回同行，面板内补记仍写入所选日，回今天恢复记录台', async ({ page }) => {
  // 1920 × 869 截图按 125% 缩放对应的 CSS 视口。
  await bootLocale(page, { width: 1536, height: 695, locale: 'zh', selectedDate: YESTERDAY_KEY });
  await enableGlass(page);
  await checkEmptyLayout(page);
  const add = page.locator('#add-btn');
  await add.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('#form-ts')).toHaveValue(`${YESTERDAY_KEY}T00:00`);
  await page.locator('#form-what').fill('补记昨天');
  await page.locator('#form-what').press('Control+Enter');
  await expect(page.locator('#timeline')).toContainText('补记昨天');
  await expect(page.locator('.empty-day')).toHaveCount(0);
  await expect(add).toHaveCSS('position', 'fixed');
  await page.locator('#today-btn').click();
  await expect(page.locator('.docked #form-what')).toBeVisible();
  await expect(page.locator('.dock-tip')).toBeVisible();
  await expect(add).toBeHidden();
  await expect(page.locator('#today-btn')).toBeHidden();
  const entries = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(entries.find(e => e.what === '补记昨天').ts.slice(0, 10)).toBe(YESTERDAY_KEY);
  expect(entries.some(e => e.ts.startsWith(TODAY_KEY))).toBe(false);
});

test('深空空白计划日：960px 英文可打开计划，缩窄恢复经典提示，超出计划范围不显示写入口', async ({ page }) => {
  await bootLocale(page, { width: 960, height: 680, locale: 'en', selectedDate: '2026-06-30' });
  await enableGlass(page);
  await checkEmptyLayout(page);
  const add = page.locator('#add-btn');
  await expect(add).toContainText('Plan one');
  await add.click();
  await expect(page.locator('[data-role="plan-time-row"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 959, height: 680 });
  await expect(page.locator('#timeline .empty-tip')).toBeVisible();
  await expect(add).toHaveCSS('position', 'fixed');
  await page.setViewportSize({ width: 960, height: 680 });
  await checkEmptyLayout(page);
  for (let i = 0; i < 7; i++) await page.locator('[data-delta="1"]').click();
  await expect(page.locator('.empty-day .muted-note')).toBeVisible();
  await expect(add).toBeHidden();
  await expect(page.locator('.docked')).toHaveCount(0);
});

test('深空空白日：只读站无新增提示和写入口', async ({ page }) => {
  const origin = 'https://wowayou.github.io';
  await routeStaticOrigin(page, origin, '/time-logger/');
  await boot(page, 1280, 'empty', false, FIXED_NOW, -1, null, null, `${origin}/time-logger/`);
  await enableGlass(page);
  await expect(page.locator('#migration-notice')).toBeVisible();
  await expect(page.locator('.empty-day .muted-note')).toBeVisible();
  await expect(page.locator('#add-btn, .dock-tip, .docked, .empty-tip').filter({ visible: true })).toHaveCount(0);
});
