// v1.18.0：可选立体质感（timelog.surface：默认 flat 零变化 / 开启 tactile 启用光影与 20px 圆角）。
import { expect, test } from '@playwright/test';
import { bootLocale } from './i18n_fixture.js';
import { composedContrast } from './accessibility_helpers.js';

test('v1.18.0: 默认不启用立体质感，开启后切换圆角、拨片与主按钮光影且刷新保留、不进备份', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/');
  await page.waitForSelector('body.app-ready');
  // 种两条记录以渲染统计结论卡（不用 boot() 的 addInitScript，免得 reload 时清空 localStorage）。
  await page.locator('#add-btn').click();
  await page.locator('#form-what').fill('上午推进');
  await page.locator('#form-chips .chip').first().click();
  await page.locator('#form-sheet .sh-done').click();

  // 默认态：无 data-surface，卡片圆角 16px，theme-color 仍为 #eceef3。
  await expect(page.locator('html')).not.toHaveAttribute('data-surface', /.+/);
  expect(await page.locator('.ruler').evaluate(el => getComputedStyle(el).borderTopLeftRadius)).toBe('16px');
  expect(await page.locator('#meta-theme-color').getAttribute('content')).toBe('#eceef3');

  // 打开「更多」，检查「质感」开关选中样式确实区分（不只看 aria-pressed）。
  await page.locator('[data-action="open-more"]').click();
  const flatBtn = page.locator('#surface-seg button[data-surface="flat"]');
  const tactileBtn = page.locator('#surface-seg button[data-surface="tactile"]');
  await expect(flatBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(tactileBtn).toHaveAttribute('aria-pressed', 'false');
  const beforeBg = await Promise.all([
    flatBtn.evaluate(el => getComputedStyle(el).backgroundColor),
    tactileBtn.evaluate(el => getComputedStyle(el).backgroundColor)
  ]);
  expect(beforeBg[0]).not.toBe(beforeBg[1]);

  // 切换到「立体」：20px 圆角生效、首屏卡无右上角柔光伪元素、亮色翻页拨片纯白浮起、FAB 带立体阴影。
  await tactileBtn.click();
  await expect(tactileBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(flatBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('html')).toHaveAttribute('data-surface', 'tactile');
  expect(await page.evaluate(() => localStorage.getItem('timelog.surface'))).toBe('tactile');
  expect(await page.locator('#meta-theme-color').getAttribute('content')).toBe('#eef0f5');

  const styles = await page.evaluate(() => {
    const ruler = document.querySelector('.ruler');
    const rulerBefore = getComputedStyle(ruler, '::before');
    const navBtn = document.querySelector('.nav-btn');
    const fab = document.getElementById('add-btn');
    const log = document.querySelector('.log');
    return {
      rulerRadius: getComputedStyle(ruler).borderTopLeftRadius,
      rulerGlow: rulerBefore.content,
      navBg: getComputedStyle(navBtn).backgroundColor,
      fabShadow: getComputedStyle(fab).boxShadow,
      logShadow: getComputedStyle(log).boxShadow
    };
  });
  expect(styles.rulerRadius).toBe('20px');
  expect(styles.rulerGlow).toBe('none');
  expect(styles.navBg).toBe('rgb(255, 255, 255)');
  expect(styles.fabShadow).toContain('inset');
  // 连续时间轴仍无外投影（仅含内顶光 inset）。
  expect(styles.logShadow).toContain('inset');
  expect(styles.logShadow.split('inset').length - 1).toBe(1);

  // 关闭更多、重载页面：首绘内联脚本立即恢复 data-surface 与 theme-color。
  await page.locator('#form-sheet .sh-cancel').click();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('body.app-ready');
  await expect(page.locator('html')).toHaveAttribute('data-surface', 'tactile');
  expect(await page.locator('#meta-theme-color').getAttribute('content')).toBe('#eef0f5');
  expect(await page.locator('.ruler').evaluate(el => getComputedStyle(el).borderTopLeftRadius)).toBe('20px');

  // 备份隔离：完整 JSON 备份不含 surface 字段。
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  await page.locator('[data-action="open-more"]').click();
  await page.locator('[data-action="open-backup"]').click();
  await page.locator('#copy-btn').click();
  const hasSurfaceInStorageBackup = await page.evaluate(async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) return Object.prototype.hasOwnProperty.call(JSON.parse(txt), 'surface');
    } catch {}
    return false;
  });
  expect(hasSurfaceInStorageBackup).toBe(false);

  // 返回「更多」切回「默认」，恢复原状。
  await page.locator('#form-sheet .sh-cancel').click();
  await page.locator('#surface-seg button[data-surface="flat"]').click();
  await expect(page.locator('html')).not.toHaveAttribute('data-surface', /.+/);
  expect(await page.locator('.ruler').evaluate(el => getComputedStyle(el).borderTopLeftRadius)).toBe('16px');
  expect(await page.locator('#meta-theme-color').getAttribute('content')).toBe('#eceef3');
});

for (const theme of ['light', 'dark']) {
  test(`v1.18.0: 立体质感下亮暗对比度、减少动效与窄屏不溢出（${theme}）`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await bootLocale(page, { locale: 'en', width: 320, height: 700 });
    await page.locator('[data-action="open-more"]').click();
    await page.locator(`#theme-seg button[data-theme="${theme}"]`).click();
    await page.locator('#surface-seg button[data-surface="tactile"]').click();
    await page.locator('#form-sheet .sh-cancel').click();
    // 种一条记录使统计卡与表盘切换键可见
    await page.locator('#add-btn').click();
    await page.locator('#form-what').fill('Tactile contrast check');
    await page.locator('#form-chips .chip').first().click();
    await page.locator('#form-sheet .sh-done').click();

    await expect(page.locator('html')).toHaveAttribute('data-surface', 'tactile');
    for (const sel of ['.fab-main', '.fab-sub', '.hero-switch', '.dial-toggle', '.nav-btn']) {
      const report = await composedContrast(page.locator(sel).first());
      expect.soft(report.ratio, `${sel}: ${JSON.stringify(report)}`).toBeGreaterThanOrEqual(report.textMinimum);
    }

    // 减少动效下 .nav-btn 不得残留位移类过渡
    const navTransition = await page.locator('.nav-btn').first().evaluate(el => getComputedStyle(el).transitionProperty);
    expect(navTransition === 'none' || !/transform|all/.test(navTransition)).toBe(true);

    // 320px 英文无横向溢出
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}
