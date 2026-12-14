import { expect, test } from '@playwright/test';
import { boot, FIXED_NOW, expectNoHorizontalOverflow } from './ui_fixture.js';

for (const width of [320, 375, 768]) {
  test(`only the selected time mode exposes controls at ${width}px`, async ({ page }) => {
    await boot(page, width, 'empty', false, FIXED_NOW);
    await page.locator('#add-btn').click();
    const log = page.locator('[data-role="log-time-row"]');
    await log.locator('button').click();
    await page.locator('.record-mode-seg [data-mode="plan"]').click();
    await expect(log).toBeHidden({ timeout: 1200 });
    await expect(page.locator('[data-role="plan-time-row"]')).toBeVisible();
    await page.locator('.record-mode-seg [data-mode="log"]').click();
    await expect(log).toBeVisible();
    await expect(log.locator('button')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('[data-role="start-time-section"]')).toBeHidden();
    await expect(page.locator('[data-role="plan-time-row"]')).toBeHidden();
  });

  test(`ongoing hides the end picker and fixed restores the selected time at ${width}px`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: width === 320 ? 'dark' : 'light' });
    await boot(page, width, 'ongoing-tail', false, FIXED_NOW);
    if (width === 320) {
      await page.addInitScript(() => localStorage.setItem('timelog.locale', 'en'));
      await page.reload();
    }
    await page.locator('.entry[data-id="ongoing"] .e-what').click();
    await page.locator('[data-action="toggle-edit-start-time"]').click();
    const end = page.locator('[data-role="edit-end-picker"]');
    const fixed = page.locator('.end-mode-seg [data-mode="fixed"]');
    await expect(end).toBeHidden({ timeout: 1200 });
    await fixed.click();
    await expect(end).toBeVisible();
    const value = page.locator('[data-role="edit-end-ts"]');
    if (width < 720) {
      for (const group of ['start', 'end']) {
        const mount = page.locator(`[data-role="edit-${group}-wheel"]`);
        const button = mount.locator('.wheel-now-btn');
        await button.scrollIntoViewIfNeeded();
        const metrics = await button.evaluate(el => {
          const rect = el.getBoundingClientRect();
          const picker = el.closest('.boundary-picker');
          const title = picker.querySelector('.fl-label').getBoundingClientRect();
          const face = el.firstElementChild.getBoundingClientRect();
          const wheel = picker.querySelector('.wheel-picker').getBoundingClientRect();
          return {
            gap: wheel.top - face.bottom, height: rect.height, width: rect.width,
            offset: Math.abs((title.top + title.bottom - rect.top - rect.bottom) / 2),
            hits: [rect.top + 2, rect.bottom - 2].every(y =>
              el.contains(document.elementFromPoint(rect.left + rect.width / 2, y)))
          };
        });
        expect(metrics.gap).toBeGreaterThanOrEqual(8);
        expect(metrics.height).toBeGreaterThanOrEqual(44);
        expect(metrics.width).toBeGreaterThanOrEqual(44);
        expect(metrics.offset).toBeLessThanOrEqual(1);
        expect(metrics.hits).toBe(true);
      }
      await end.locator('.wheel-col').last().press('ArrowUp');
      await expect(value).toHaveValue('2026-06-29T12:33');
    }
    const selected = await value.inputValue();
    await page.locator('.end-mode-seg [data-mode="now"]').click();
    await expect(end).toBeHidden();
    await fixed.click();
    await expect(value).toHaveValue(selected);
    if (width < 720) {
      await expect(end.locator('.wheel-col').last().locator('.is-selected')).toHaveText('33');
      await end.locator('.wheel-now-btn').click();
      await expect(value).toHaveValue('2026-06-29T12:34');
      await expect(page.locator('[data-role="edit-ts"]')).toHaveValue('2026-06-29T10:00');
    }
    await expectNoHorizontalOverflow(page);
  });
}

for (const locale of ['zh', 'en']) {
  test(`200% font tokens keep date and time legible and centered (${locale})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await boot(page, 320, 'ongoing-tail', false, '2026-12-13T16:37:00');
    await page.addInitScript(lang => localStorage.setItem('timelog.locale', lang), locale);
    await page.reload();
    await page.locator('.entry[data-id="ongoing"] .e-what').click();
    await page.locator('[data-action="toggle-edit-start-time"]').click();
    const mount = page.locator('[data-role="edit-start-wheel"]');
    const tokens = ['cap', 'ui', 'ui-strong', 'body', 'input', 'title'];
    await page.evaluate(keys => {
      const root = document.documentElement;
      for (const token of keys) {
        const name = '--fs-' + token;
        root.style.setProperty(name, parseFloat(getComputedStyle(root).getPropertyValue(name)) * 2 + 'px');
      }
    }, tokens);
    const body = page.locator('#form-sheet .form-sheet-body');
    expect(await body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const centered = () => mount.evaluate(el => {
      const cols = [...el.querySelectorAll('.wheel-col')];
      return cols.length === 3 && cols.every(col => {
        const cell = col.querySelector('.is-selected');
        const rect = col.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(cell);
        const text = range.getBoundingClientRect();
        return text.left >= rect.left && text.right <= rect.right
          && Math.abs((text.top + text.bottom - rect.top - rect.bottom) / 2) <= 3;
      });
    });
    await expect.poll(centered).toBe(true);
    await expect(mount.locator('.wheel-col-date .is-selected')).toContainText(locale === 'zh' ? '12月13日' : '12/13');
    await expect(page.locator('[data-role="edit-ts"]')).toHaveValue('2026-12-13T10:00');
    await mount.locator('.wheel-col').last().press('ArrowDown');
    await expect(page.locator('[data-role="edit-ts"]')).toHaveValue('2026-12-13T10:01');
    // WebKit can anchor to text rather than the chosen row when the font shrinks.
    await page.setViewportSize({ width: 719, height: 690 });
    await expect.poll(centered).toBe(true);
    await page.evaluate(keys => {
      for (const token of keys) {
        document.documentElement.style.removeProperty('--fs-' + token);
      }
    }, tokens);
    await page.setViewportSize({ width: 320, height: 690 });
    await expect.poll(centered).toBe(true);
    await expect(page.locator('[data-role="edit-ts"]')).toHaveValue('2026-12-13T10:01');
    await expectNoHorizontalOverflow(page);
  });
}
