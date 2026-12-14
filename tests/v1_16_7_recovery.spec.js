import { test, expect } from '@playwright/test';
import { boot, FIXED_NOW, openBackupSheet, routeStaticOrigin } from './ui_fixture.js';
import { bootLocale, TODAY_KEY } from './i18n_fixture.js';
import { openCfgRow } from './cfg_fixture.js';

const raw = page => page.evaluate(() => ['timelog.v1', 'timelog.config'].map(k => localStorage.getItem(k)));
const action = (page, name) => page.locator(`#form-sheet [data-action="${name}"]`);
const failure = (page, name) => page.locator(`[data-role="${name}-error"]`);
const choose = async (page, value) => {
  const picker = page.waitForEvent('filechooser');
  await action(page, 'import-json').click();
  await (await picker).setFiles({ name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(value) });
};

async function rejectWrite(page, key, race = false) {
  await page.evaluate(({ key, race }) => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, value) {
      if (this === localStorage && k === key) {
        if (race) {
          const d = JSON.parse(localStorage.getItem('timelog.v1'));
          d.entries.push({ id: 'parallel', what: '别处新增', tags: [], ts: '2026-06-28T07:15' });
          set.call(this, 'timelog.v1', JSON.stringify(d));
        }
        throw new DOMException('Synthetic', 'QuotaExceededError');
      }
      return set.call(this, k, value);
    };
    window.restoreWrite = () => { Storage.prototype.setItem = set; };
  }, { key, race });
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('failed backup output provides an alternative, and a retry checks Downloads even offline', async ({ page, context }) => {
  await boot(page, 320, 'two-records', false, FIXED_NOW);
  await openBackupSheet(page);
  const before = await raw(page);
  await context.setOffline(true);
  await page.evaluate(() => {
    const create = URL.createObjectURL;
    URL.createObjectURL = () => { throw new DOMException('Synthetic', 'SecurityError'); };
    window.restoreUrl = () => { URL.createObjectURL = create; };
    Object.defineProperty(navigator, 'share', { value: undefined });
  });
  await page.locator('#backup-send-btn').click();
  await expect(failure(page, 'backup')).toContainText('复制');
  await expect(failure(page, 'backup')).toBeInViewport();
  await page.evaluate(() => window.restoreUrl());
  const download = page.waitForEvent('download');
  await page.locator('#backup-send-btn').click();
  expect((await download).suggestedFilename()).toMatch(/^timelog-.*\.json$/);
  await expect(page.locator('#backup-send-btn')).toContainText('请在下载项确认');
  await expect(failure(page, 'backup')).toBeHidden();
  expect(await raw(page)).toEqual(before);
});

test('clipboard denial leaves a persistent alternative and a successful retry clears it', async ({ page }) => {
  await boot(page, 375, 'two-records', false, FIXED_NOW);
  await openBackupSheet(page);
  await page.evaluate(() => {
    document.execCommand = () => false;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new DOMException('Synthetic', 'NotAllowedError'); } } });
  });
  await page.locator('#copy-btn').click();
  await expect(failure(page, 'backup')).toContainText('存储备份');
  await page.evaluate(() => { navigator.clipboard.writeText = async () => {}; });
  await page.locator('#copy-btn').click();
  await expect(page.locator('#copy-btn')).toContainText('已复制');
  await expect(failure(page, 'backup')).toBeHidden();
});

test('unreadable or malformed files can be reselected directly and cancel returns one level', async ({ page }) => {
  await boot(page, 320, 'two-records', false, FIXED_NOW);
  await openBackupSheet(page);
  const before = await raw(page);
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsText;
    FileReader.prototype.readAsText = function() {
      FileReader.prototype.readAsText = read;
      this.dispatchEvent(new Event('error'));
    };
  });
  await choose(page, 'broken');
  await expect(page.locator('.import-conflicts')).toContainText('读取文件');
  await choose(page, '{');
  await expect(page.locator('.import-conflicts')).toContainText('文件解析失败');
  await expect(action(page, 'confirm-import-shift')).toHaveCount(0);
  await choose(page, JSON.stringify({ version: 1, entries: JSON.parse(before[0]).entries }));
  await expect(page.locator('#import-confirm-btn')).toBeEnabled();
  await action(page, 'cancel-import-shift').click();
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
  expect(await raw(page)).toEqual(before);
});

test('a late import file read cannot reopen a dismissed backup sheet', async ({ page }) => {
  await boot(page, 375, 'two-records', false, FIXED_NOW);
  await openBackupSheet(page);
  await page.evaluate(() => {
    FileReader.prototype.readAsText = function() {
      window.finishOldRead = () => this.onload({ target: { result: '{' } });
    };
  });
  await choose(page, '{');
  await page.locator('#form-sheet .sh-cancel').click();
  await page.evaluate(() => window.finishOldRead());
  await expect(page.locator('#form-sheet-title')).toHaveText('更多');
});

async function conflict(page) {
  await boot(page, 375, 'two-records', false, FIXED_NOW);
  await openBackupSheet(page);
  const before = await raw(page);
  const incoming = { ...JSON.parse(before[0]).entries[0], what: '备份内容' };
  await choose(page, JSON.stringify({ version: 1, entries: [incoming] }));
  await action(page, 'resolve-import-conflict').filter({ hasText: '合并文字' }).click();
  return before;
}

for (const key of ['timelog.v1', 'timelog.config']) {
  test('failed import preserves the reviewed conflict and retries once after ' + key, async ({ page }) => {
    const before = await conflict(page);
    await rejectWrite(page, key);
    await page.locator('#import-confirm-btn').click();
    await expect(failure(page, 'import')).toContainText('存储空间不足');
    if (key === 'timelog.config') await expect(failure(page, 'import')).toContainText('已恢复');
    expect(await raw(page)).toEqual(before);
    await expect(page.getByRole('button', { name: '合并文字', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => window.restoreWrite());
    await page.locator('#import-confirm-btn').click();
    await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
    expect(JSON.parse((await raw(page))[0]).entries[0].what).toBe('写代码\n\n备份内容');
  });
}

async function merge(page) {
  await bootLocale(page, { locale: 'zh', config: { version: 1, mainline: ['主线'], chips: [
    { name: '睡觉', bucket: 'maintain', longOk: true }, { name: 'Sleep', bucket: 'leak', longOk: false }
  ] }, entries: [{ id: 'a', ts: TODAY_KEY + 'T08:00', what: '午睡', tags: ['Sleep'] }] });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator('[data-action="open-more"]').click();
  await action(page, 'open-tag-config').click();
  await openCfgRow(page, 'Sleep');
  await page.locator('.cfg-row[data-original-name="Sleep"] .cfg-name').fill('睡觉');
  await action(page, 'save-tag-config').click();
  await expect(action(page, 'confirm-tag-merge')).toBeVisible();
  return raw(page);
}

for (const mode of ['config', 'import']) {
  test(mode + ' stops stale submission on incomplete rollback and keeps concurrent data', async ({ page }) => {
    const config = mode === 'config';
    const before = await (config ? merge(page) : conflict(page));
    await rejectWrite(page, 'timelog.config', true);
    await action(page, config ? 'confirm-tag-merge' : 'confirm-import-shift').click();
    await expect(failure(page, mode)).toContainText('记录回滚也未完成');
    await expect(failure(page, mode)).toBeInViewport();
    await expect(action(page, config ? 'save-tag-config' : 'confirm-import-shift')).toBeDisabled();
    const after = await raw(page);
    expect(after[1]).toBe(before[1]);
    expect(JSON.parse(after[0]).entries.at(-1).id).toBe('parallel');
    await page.keyboard.press('Escape');
    expect(await raw(page)).toEqual(after);
  });
}

test('failed tag merge restores originals, preserves edits and requires fresh consent', async ({ page }) => {
  const before = await merge(page);
  await rejectWrite(page, 'timelog.config');
  await action(page, 'confirm-tag-merge').click();
  await expect(failure(page, 'config')).toContainText('已恢复');
  await expect(failure(page, 'config')).toBeInViewport();
  await expect(action(page, 'confirm-tag-merge')).toHaveCount(0);
  expect(await raw(page)).toEqual(before);
  await page.evaluate(() => window.restoreWrite());
  await action(page, 'save-tag-config').click();
  await action(page, 'confirm-tag-merge').click();
  expect(JSON.parse((await raw(page))[0]).entries[0].tags).toEqual(['睡觉']);
});

test('failed deletion stays reviewable and a missing source can only be closed', async ({ page }) => {
  await boot(page, 320, 'three-labels', false, FIXED_NOW);
  await page.locator('.entry[data-id="tl-b"]').click();
  await action(page, 'request-delete').click();
  const before = await raw(page);
  await rejectWrite(page, 'timelog.v1');
  await action(page, 'confirm-delete').click();
  await expect(failure(page, 'delete')).toContainText('删除没有执行');
  await expect(failure(page, 'delete')).toBeInViewport();
  expect(await raw(page)).toEqual(before);
  await page.evaluate(() => {
    window.restoreWrite();
    const d = JSON.parse(localStorage.getItem('timelog.v1'));
    d.entries = d.entries.filter(e => e.id !== 'tl-b');
    localStorage.setItem('timelog.v1', JSON.stringify(d));
  });
  const newer = await raw(page);
  await action(page, 'confirm-delete').click();
  await expect(action(page, 'confirm-delete')).toBeDisabled();
  await action(page, 'cancel-delete').click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  await expect(page.locator('.entry[data-id="tl-b"]')).toHaveCount(0);
  expect(await raw(page)).toEqual(newer);
});

test('same count but different affected entry requires a new merge review', async ({ page }) => {
  await merge(page);
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('timelog.v1'));
    d.entries[0].id = 'replacement';
    d.entries[0].what = '另一条午睡';
    localStorage.setItem('timelog.v1', JSON.stringify(d));
  });
  const newer = await raw(page);
  await action(page, 'confirm-tag-merge').click();
  await expect(failure(page, 'config')).toContainText('重新核对');
  await expect(action(page, 'dismiss-tag-merge')).toBeFocused();
  await expect(action(page, 'confirm-tag-merge')).toBeInViewport();
  expect(await raw(page)).toEqual(newer);
  await action(page, 'dismiss-tag-merge').click();
  await expect(page.locator('.cfg-row[data-original-name="Sleep"] .cfg-name')).toBeFocused();
  expect(await raw(page)).toEqual(newer);
});

test('an outdated merge button cannot commit a rename when the name clash is gone', async ({ page }) => {
  const before = await merge(page);
  await page.locator('.cfg-row[data-original-name="Sleep"] .cfg-name').fill('午睡');
  await action(page, 'confirm-tag-merge').click();
  await expect(failure(page, 'config')).toContainText('本次未合并');
  await expect(action(page, 'confirm-tag-merge')).toHaveCount(0);
  expect(await raw(page)).toEqual(before);
});

test('failed second write restores both missing and noncanonical record storage exactly', async ({ page }) => {
  await boot(page, 375, 'two-records', false, FIXED_NOW);
  const before = await raw(page);
  await openBackupSheet(page);
  await rejectWrite(page, 'timelog.config');
  for (const original of [null, JSON.stringify(JSON.parse(before[0]), null, 2)]) {
    await page.evaluate(value => {
      if (value === null) localStorage.removeItem('timelog.v1');
      else localStorage.setItem('timelog.v1', value);
    }, original);
    await choose(page, JSON.stringify({ version: 1, entries: [{ id: 'synthetic', ts: '2026-06-28T07:00', what: '新增', tags: [] }] }));
    await page.locator('#import-confirm-btn').click();
    await expect(failure(page, 'import')).toContainText('已恢复');
    expect(await raw(page)).toEqual([original, before[1]]);
    await action(page, 'cancel-import-shift').click();
  }
});

test('an older copy cannot replace a later failure with a stale success', async ({ page }) => {
  await boot(page, 375, 'two-records', false, FIXED_NOW);
  await openBackupSheet(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: () => new Promise(resolve => { window.finishCopy = resolve; })
    } });
  });
  await page.locator('#copy-btn').click();
  await page.evaluate(() => localStorage.setItem('timelog.v1', '{'));
  await page.locator('#copy-btn').click();
  await page.evaluate(() => window.finishCopy());
  await expect(page.locator('#copy-btn')).not.toContainText('已复制');
  await expect(failure(page, 'backup')).toContainText('未生成备份');
  expect((await raw(page))[0]).toBe('{');
});

test('a denied undo can be retried within the original window without a stale error', async ({ page }) => {
  await boot(page, 320, 'three-labels', false, FIXED_NOW);
  const before = await raw(page);
  await page.locator('.entry[data-id="tl-b"]').click();
  await action(page, 'request-delete').click();
  await action(page, 'confirm-delete').click();
  const after = await raw(page);
  await rejectWrite(page, 'timelog.v1');
  const undo = page.locator('[data-action="undo-delete"]');
  await undo.click();
  await expect(page.locator('#info-toast')).toContainText('未能撤销');
  expect(await raw(page)).toEqual(after);
  await page.evaluate(() => window.restoreWrite());
  await undo.click();
  await expect(page.locator('#info-toast')).toContainText('已撤销删除');
  await expect(undo).toBeHidden();
  expect(await raw(page)).toEqual(before);
});

test('legacy read-only view can retry a full backup without exposing file import', async ({ page }) => {
  const origin = 'https://wowayou.github.io', path = '/time-logger/';
  await routeStaticOrigin(page, origin, path);
  await boot(page, 375, 'two-records', false, FIXED_NOW, null, null, null, origin + path);
  const before = await raw(page);
  await openBackupSheet(page);
  await expect(action(page, 'import-json')).toHaveCount(0);
  await page.evaluate(() => {
    let denied = true;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
      if (denied) {
        denied = false;
        throw new DOMException('Synthetic', 'NotAllowedError');
      }
      window.exported = JSON.parse(text);
    } } });
    document.execCommand = () => false;
  });
  await page.locator('#copy-btn').click();
  await expect(failure(page, 'backup')).toBeInViewport();
  await page.locator('#copy-btn').click();
  await expect(failure(page, 'backup')).toBeHidden();
  expect(await page.evaluate(() => window.exported.entries)).toEqual(JSON.parse(before[0]).entries);
  await page.setInputFiles('#import-file', { name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await expect(action(page, 'import-json')).toHaveCount(0);
  expect(await raw(page)).toEqual(before);
});

test('large English text keeps the import retry and long merge review usable', async ({ page }) => {
  const target = 'Reading', source = 'Books'.repeat(12);
  await bootLocale(page, { locale: 'en', width: 320, height: 568,
    config: { version: 1, mainline: [target], chips: [{ name: source, bucket: 'maintain' }] },
    entries: [{ id: 'book', ts: TODAY_KEY + 'T08:00', what: 'Design history', tags: [source] }] });
  await page.evaluate(() => {
    const root = document.documentElement;
    for (const name of ['cap', 'ui', 'ui-strong', 'body', 'title', 'input']) {
      const key = '--fs-' + name;
      root.style.setProperty(key, parseFloat(getComputedStyle(root).getPropertyValue(key)) * 2 + 'px');
    }
  });
  const fits = async () => {
    for (const name of ['.form-sheet-body', '.sh-title']) {
      expect(await page.locator(name).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  };
  await page.locator('[data-action="open-more"]').click();
  await action(page, 'open-backup').click();
  await choose(page, '{');
  await expect(page.locator('.import-conflicts')).toContainText('No changes made');
  const retry = action(page, 'import-json');
  await expect(retry).toBeInViewport();
  expect(await retry.evaluate(btn => btn.scrollHeight - btn.clientHeight)).toBeLessThanOrEqual(1);
  await fits();
  await action(page, 'cancel-import-shift').click();
  await page.locator('#form-sheet .sh-cancel').click();
  await action(page, 'open-tag-config').click();
  await openCfgRow(page, source);
  await page.locator('.cfg-row.is-open .cfg-name').fill(target);
  await action(page, 'save-tag-config').click();
  await expect(failure(page, 'config')).toContainText('Focus');
  await fits();
  await expect(action(page, 'dismiss-tag-merge')).toBeInViewport({ ratio: 1 });
  await expect(action(page, 'confirm-tag-merge')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.cfg-merge-text')).toHaveAttribute('tabindex', '0');
  await action(page, 'dismiss-tag-merge').click();
  await expect(page.locator('.cfg-row.is-open .cfg-name')).toBeFocused();
});
