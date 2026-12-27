import { test, expect } from '@playwright/test';
import { bootLocale, TODAY_KEY } from './i18n_fixture.js';
import { boot, FIXED_NOW, routeStaticOrigin } from './ui_fixture.js';

const entries = [
  ['08:15', '写作提纲', '写作'], ['09:45', '阅读参考材料', '阅读'],
  ['11:00', '', '未知'], ['11:40', '整理资料', '写作']
].map(([time, what, tag], i) => ({ id: `e${i}`, ts: `${TODAY_KEY}T${time}`, what, tags: [tag] }));

async function enable(page, opts = {}) {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await bootLocale(page, { width: 1366, height: 820, locale: 'zh', entries,
    config: { mainline: ['阅读', '写作'], chips: [{ name: '吃饭', bucket: 'maintain' }] }, ...opts });
  await chooseGlass(page);
  await expect(page.locator('.docked #form-what')).toBeVisible();
}

async function chooseGlass(page) {
  await page.locator('[data-action="open-more"]').click();
  await page.locator('#desktop-seg [data-layout="glass"]').click();
  await page.locator('.sh-cancel').click();
}

test('深空：日视图双栏，快捷录入复用标签预选、校验、存储和连续新建', async ({ page }) => {
  await enable(page);
  const dock = page.locator('.docked');
  const area = dock.locator('#form-what');
  await expect(page.locator('#add-btn')).toBeHidden();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('region', { name: '记一条' })).toBeVisible();
  const left = await page.locator('#timeline').boundingBox();
  const right = await dock.boundingBox();
  expect(left.x + left.width).toBeLessThan(right.x);
  await dock.locator('.dock-save').click();
  await expect(area).toBeFocused();
  await expect(dock.locator('[data-role="what-error"]')).toBeVisible();
  await area.fill('阅读');
  await expect(dock.locator('.chip.sel')).toHaveText('阅读');
  await area.press('Control+Enter');
  await expect(area).toHaveValue('');
  await expect(area).toBeFocused();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('timelog.v1')).entries);
  expect(stored.filter(e => e.what === '阅读')).toMatchObject([{tags: ['阅读']}]);
  await expect(page.locator('.entry .e-what').filter({hasText: /^阅读$/})).toHaveCount(1);
});

test('深空：编辑、复盘、完整表单及缩窄窗口保留草稿，启动快照不收录输入', async ({ page }) => {
  await enable(page);
  const area = page.locator('#form-what');
  await area.fill('草稿不能进快照');
  await page.locator('.hero-switch').click();
  await expect(page.locator('.hero-heat')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('timelog.bootSnapshot.v1'))).not.toContain('草稿不能进快照');
  await page.locator('.entry[data-id="e1"]').click();
  await expect(page.locator('#edit-what')).toHaveValue('阅读参考材料');
  await page.keyboard.press('Escape');
  await expect(area).toHaveValue('草稿不能进快照');
  await page.locator('[data-view="week"]').first().click();
  await expect(page.locator('.docked')).toHaveCount(0);
  await page.locator('#view-tabs [data-view="day"]').click();
  await expect(area).toHaveValue('草稿不能进快照');
  await page.locator('[data-action="expand-record"]').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(area).toHaveValue('草稿不能进快照');
  await page.locator('.sh-cancel').click();
  await page.setViewportSize({width: 390, height: 820});
  await expect(page.locator('html')).not.toHaveAttribute('data-desktop', 'glass');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(area).toHaveValue('草稿不能进快照');
  await page.locator('.sh-cancel').click();
  await expect(page.locator('#add-btn')).toBeVisible();
  await page.setViewportSize({width: 960, height: 640});
  await expect(page.locator('.docked #form-what')).toHaveValue('草稿不能进快照');
});

test('深空：英文空态、回到经典、窄屏及保存偏好后的启动快照', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 660 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.waitForSelector('body.app-ready');
  await page.evaluate(() => {
    localStorage.setItem('timelog.desktopGlass', '1');
    localStorage.setItem('timelog.locale', 'en');
    localStorage.setItem('timelog.surface', 'tactile');
  });
  await page.reload();
  await expect(page.locator('.docked')).toBeVisible();
  await expect(page.locator('.dock-tip')).toBeVisible();
  await page.reload();
  await expect(page.locator('.docked')).toBeVisible();
  await expect(page.locator('#meta-theme-color')).toHaveAttribute('content', '#050910');
  for (const width of [959, 390, 960, 1440]) {
    await page.setViewportSize({ width, height: 660 });
    await expect(page.locator('.docked')).toHaveCount(width < 960 ? 0 : 1);
    const fits = await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth <= Math.min(root.clientWidth, root.getBoundingClientRect().width);
    });
    expect(fits).toBe(true);
  }
  await page.locator('[data-action="open-more"]').click();
  await page.locator('[data-layout="classic"]').click();
  await page.locator('.sh-cancel').click();
  await expect(page.locator('#add-btn')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-surface', 'tactile');
  await expect(page.locator('#form-sheet')).toBeHidden();
});

test('深空：已有记录变更必须复核，不能覆盖；补记仍用区间面板', async ({ page }) => {
  await enable(page);
  await page.locator('.entry.placeholder .mini-btn').click();
  await expect(page.locator('[data-role="backfill-range-mount"]')).toBeVisible();
  await page.locator('.sh-cancel').click();
  await page.locator('#form-what').fill('待复核');
  const changed = await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries[0].what = '另一页面改写';
    localStorage.setItem('timelog.v1', JSON.stringify(data));
    return JSON.stringify(data);
  });
  await page.locator('.dock-save').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('[data-role="conflict-error"]')).toContainText('请核对');
  await expect(page.locator('#form-what')).toHaveValue('待复核');
  expect(await page.evaluate(() => localStorage.getItem('timelog.v1'))).toBe(changed);
});

test('深空：分钟刷新不丢输入，时间调整沿用同一份表单，跨日回到原日期的完整表单', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page, 1280, 'tail-placeholder', false, FIXED_NOW);
  await chooseGlass(page);
  const what = page.locator('#form-what');
  await what.fill('跨分钟的输入');
  const tick = time => page.evaluate(value => {
    window.__setFixedNow(value);
    window.dispatchEvent(new Event('focus'));
  }, time);
  await tick('2026-06-29T12:37:00');
  await expect(page.locator('.tl-now')).toContainText('12:37');
  await expect(what).toBeFocused();
  await expect(what).toHaveValue('跨分钟的输入');
  await page.locator('[data-action="toggle-start-time"]').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('[data-role="start-time-section"]')).toBeVisible();
  await expect(what).toHaveValue('跨分钟的输入');
  await page.locator('.sh-cancel').click();
  await tick('2026-06-30T00:02:00');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(what).toHaveValue('跨分钟的输入');
  await expect(page.locator('#form-ts')).toHaveValue('2026-06-29T10:00');
  await page.locator('.sh-cancel').click();
  await expect(page.locator('#add-btn')).toBeVisible();
});

test('深空：空闲时同步外部更新，输入期间提示而不覆盖，切换到计划日不留快捷写入口', async ({ page }) => {
  await enable(page);
  const change = what => page.evaluate(value => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries[0].what = value;
    localStorage.setItem('timelog.v1', JSON.stringify(data));
    window.dispatchEvent(new StorageEvent('storage', { key: 'timelog.v1', storageArea: localStorage }));
  }, what);
  await change('外部更新');
  await expect(page.locator('#timeline')).toContainText('外部更新');
  await expect(page.locator('#cross-tab-banner')).toBeHidden();
  await page.locator('#form-what').fill('本页输入');
  await change('另一笔修改');
  await expect(page.locator('#cross-tab-banner')).toBeVisible();
  await expect(page.locator('#form-what')).toHaveValue('本页输入');
  await page.locator('[data-action="dismiss-cross-tab-banner"]').click();
  await page.locator('[data-delta="1"]').click();
  await expect(page.locator('.docked')).toHaveCount(0);
  await expect(page.locator('#add-btn')).toContainText('计划一条');
  await page.locator('#today-btn').click();
  await expect(page.locator('#form-what')).toHaveValue('本页输入');
});

test('深空：缩窄或跨午夜时，只有标签选择的空草稿也会保留', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page, 1280, 'empty', false, FIXED_NOW);
  await chooseGlass(page);
  await page.locator('[data-role="form-bucket-seg"] [data-bucket="maintain"]').click();
  await page.setViewportSize({ width: 959, height: 820 });
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('[data-role="form-bucket-seg"] [data-bucket="maintain"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.sh-cancel').click();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.locator('.docked [data-role="form-bucket-seg"] [data-bucket="maintain"]')).toHaveAttribute('aria-pressed', 'true');
});

test('深空：旧站只读，入口不能因桌面偏好恢复', async ({ page }) => {
  const origin = 'https://wowayou.github.io';
  await routeStaticOrigin(page, origin, '/time-logger/');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page, 1280, 'one-record', false, FIXED_NOW, null, null, null, `${origin}/time-logger/`);
  await chooseGlass(page);
  await expect(page.locator('html')).toHaveAttribute('data-desktop', 'glass');
  await expect(page.locator('#migration-notice')).toBeVisible();
  await expect(page.locator('.docked, .entry[data-action], #form-what, #now-strip[data-action]')).toHaveCount(0);
  await expect(page.locator('#add-btn')).toBeHidden();
});
