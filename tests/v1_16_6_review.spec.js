import { expect, test } from '@playwright/test';
import { boot, FIXED_NOW, openBackupMenu, expectNoHorizontalOverflow } from './ui_fixture.js';

const tab = (page, view) => page.locator(`#view-tabs [data-view="${view}"]`);
const row = (page, date) => page.locator(`.sum-row[data-date="${date}"]`);
const top = el => el.evaluate(node => node.getBoundingClientRect().top);
const center = el => el.evaluate(node => node.scrollIntoView({ block: 'center' }));

async function start(page, sample = 'analytics-weeks', now = '2026-06-24T14:00:00') {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page, 375, sample, false, now);
  await page.setViewportSize({ width: 375, height: 667 });
}

test('month to day opens at the top and returning restores the source row and keyboard focus', async ({ page }) => {
  await start(page);
  await tab(page, 'month').click();
  const source = row(page, '2026-06-16');
  await center(source);
  const y = await top(source);
  await source.press('Enter');
  await expect(page.locator('#period-label')).toBeInViewport();
  await expect(tab(page, 'day')).toBeFocused();
  await tab(page, 'month').click();
  await expect(source).toBeFocused();
  expect(Math.abs(await top(source) - y)).toBeLessThanOrEqual(1);
  await page.evaluate(() => window.__setFixedNow('2026-06-24T14:01:00'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(source).toBeFocused();
});

test('year to month to day remembers both rows and a period change drops stale positions', async ({ page }) => {
  await start(page);
  await tab(page, 'year').click();
  const month = row(page, '2026-11-01');
  await center(month);
  const y = await top(month);
  await month.click();
  const day = row(page, '2026-11-23');
  await center(day);
  await day.click();
  await tab(page, 'month').click();
  await expect(day).toBeFocused();
  await tab(page, 'year').click();
  await expect(month).toBeFocused();
  expect(Math.abs(await top(month) - y)).toBeLessThanOrEqual(1);
  await month.click();
  await page.locator('[data-action="shift-period"][data-delta="-1"]').click();
  await tab(page, 'year').click();
  await expect(tab(page, 'year')).toBeInViewport();
  await expect(month).not.toBeFocused();
});

test('period rows expose exact minutes and percentages without changing the total or an empty day', async ({ page }) => {
  await start(page, 'tail-placeholder', FIXED_NOW);
  const data = () => page.evaluate(() => localStorage.getItem('timelog.v1'));
  const before = await data();
  await tab(page, 'week').click();
  const today = row(page, '2026-06-29');
  await expect(today.locator('.sum-total')).toHaveText('共 12h35min');
  await expect(today.locator('[data-b="job"]')).toContainText('1h');
  await expect(today.locator('[data-b="job"]')).toContainText('%');
  await expect(today.locator('[data-b="unrecorded"]')).toContainText('11h35min');
  await expect(today).toHaveAccessibleDescription(/主线.*1h.*未记录.*11h35min/);
  await expect(row(page, '2026-06-30')).toHaveAccessibleDescription('无记录');
  expect(await data()).toBe(before);
});

test('returning from a ranked date restores its query, expanded item and scroll only once', async ({ page }) => {
  await start(page);
  const open = async () => {
    await openBackupMenu(page);
    return page.locator('[data-action="open-analytics"]');
  };
  await (await open()).click();
  await page.locator('.an-period [data-period="month"]').click();
  await page.locator('.an-query').fill('写代码');
  await page.locator('.an-item-row').first().click();
  const source = page.locator('.an-occ-row').last();
  await center(source);
  const y = await top(source);
  await source.click();
  const back = await open();
  await expect(back).toContainText('返回时间分析');
  await back.click();
  await expect(page.locator('.an-query')).toHaveValue('写代码');
  await expect(page.locator('.an-period .active')).toHaveAttribute('data-period', 'month');
  await expect(source).toBeFocused();
  expect(Math.abs(await top(source) - y)).toBeLessThanOrEqual(1);
  await page.locator('.sh-cancel').click();
  await page.locator('[data-action="open-analytics"]').click();
  await expect(page.locator('.an-query')).toHaveValue('');
  await expect(page.locator('.an-period .active')).toHaveAttribute('data-period', 'week');
});

for (const lang of ['en', 'zh']) {
  test(`large type keeps dates, current duration and analysis controls readable at 320px (${lang})`, async ({ page }) => {
    await start(page, 'ongoing-tail', '2026-12-13T16:37:00');
    await page.addInitScript(code => localStorage.setItem('timelog.locale', code), lang);
    await page.reload();
    await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() => {
      const root = document.documentElement;
      for (const name of ['cap', 'ui', 'ui-strong', 'body', 'title', 'input']) {
        const key = '--fs-' + name;
        root.style.setProperty(key, parseFloat(getComputedStyle(root).getPropertyValue(key)) * 2 + 'px');
      }
    });
    const fits = async locator => {
      await expect(locator).toBeVisible();
      expect(await locator.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    };
    await fits(page.locator('#now-strip'));
    const entry = page.locator('.entry[data-id="ongoing"]');
    await fits(entry.locator('.e-dur'));
    expect(await entry.evaluate(el => {
      const time = el.querySelector('.e-time').getBoundingClientRect();
      const what = el.querySelector('.e-what').getBoundingClientRect();
      return time.bottom <= what.top || time.right <= what.left;
    })).toBe(true);
    await tab(page, 'year').click();
    await expectNoHorizontalOverflow(page);
    await fits(page.locator('#period-label'));
    // tooltip 伪元素会计入按钮的 scrollWidth，直接核对四个标签的文字边界。
    expect(await page.locator('#view-tabs button').evaluateAll(tabs => tabs.every(button => {
      const text = document.createRange();
      text.selectNodeContents(button);
      const label = text.getBoundingClientRect(), box = button.getBoundingClientRect();
      return label.left >= box.left && label.right <= box.right;
    }))).toBe(true);
    await fits(page.locator('.sum-row.is-current .sum-name'));
    await fits(page.locator('.sum-row.is-current'));
    await page.locator('[data-action="open-more"]').click();
    await page.locator('[data-action="open-analytics"]').click();
    await fits(page.locator('.analytics-body'));
    await fits(page.locator('.an-period'));
  });
}

test('analysis marks rounded hours, keeps exact minutes and distinguishes zero from under a minute', async ({ page }) => {
  await start(page);
  await openBackupMenu(page);
  await page.locator('[data-action="open-analytics"]').click();
  const job = page.locator('.an-tile[data-key="b:job"]');
  await expect(job.locator('.an-big')).toHaveText('≈11h');
  await expect(job).toHaveAccessibleName(/10h30min/);
  await expect(page.locator('.an-headline')).toHaveText('10h30min');
  const empty = page.locator('.an-tile[data-key="b:leak"]');
  await expect(empty).toHaveAccessibleName(/0min/);
  await empty.click();
  await expect(page.locator('.an-headline')).toHaveText('0min');
});

test('leaving the drilled date discards the analysis return and does not store the search', async ({ page }) => {
  await start(page);
  await openBackupMenu(page);
  await page.locator('[data-action="open-analytics"]').click();
  await page.locator('.an-query').fill('写代');
  await page.locator('.an-item-row').first().click();
  await page.locator('.an-occ-row').last().click();
  await page.locator('[data-action="shift-period"][data-delta="1"]').click();
  await openBackupMenu(page);
  const open = page.locator('[data-action="open-analytics"]');
  await expect(open).toHaveAccessibleName('打开时间分析');
  await open.click();
  await expect(page.locator('.an-query')).toHaveValue('');
  const leaked = await page.evaluate(() => [localStorage, sessionStorage].some(store =>
    Object.values(store).some(value => value.includes('"写代"'))));
  expect(leaked).toBe(false);
});
