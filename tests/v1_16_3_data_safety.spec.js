import { test, expect } from '@playwright/test';
import { boot, FIXED_NOW, openBackupSheet } from './ui_fixture.js';

const records = page => page.evaluate(() => localStorage.getItem('timelog.v1'));

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page, 390, 'two-records', false, FIXED_NOW);
});

test('损坏的本机记录不能被新建覆盖，保留草稿，恢复原文后可以保存', async ({ page }) => {
  const before = await records(page);
  await page.locator('#add-btn').click();
  await page.locator('#form-what').fill('保留这份草稿');
  const broken = before.slice(0, -1);
  await page.evaluate(raw => localStorage.setItem('timelog.v1', raw), broken);
  await page.locator('[data-action="save-entry"]').click();
  expect(await records(page)).toBe(broken);
  await expect(page.locator('[data-role="conflict-error"]')).toContainText('格式异常');
  await expect(page.locator('#form-what')).toHaveValue('保留这份草稿');
  await page.evaluate(raw => localStorage.setItem('timelog.v1', raw), before);
  await page.locator('[data-action="save-entry"]').click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  const entries = JSON.parse(await records(page)).entries;
  expect(entries.map(e => e.what)).toEqual(expect.arrayContaining(['写代码', '改 bug', '保留这份草稿']));
});

test('关键快照区分键不存在与损坏，坏句库不被导入覆盖', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const s = await import('/src/storage.js');
    const keys = [
      ['timelog.v1', s.loadSnapshotChecked, '{"entries":{}}'],
      ['timelog.config', s.loadConfigSnapshotChecked, '{"chips":"x"}'],
      ['timelog.quotes', s.loadQuotesSnapshotChecked, '{"items":{}}']
    ];
    return keys.map(([key, read, invalid]) => {
      localStorage.removeItem(key);
      const missing = read().ok;
      const failures = ['', '{', 'null', '[]', invalid].map(raw => {
        localStorage.setItem(key, raw);
        return read().reason;
      });
      if (key === 'timelog.quotes') s.adoptImportedQuotes({ items: ['备份句子'] });
      return { missing, failures, preserved: localStorage.getItem(key) === invalid };
    });
  });
  for (const result of results) expect(result).toEqual({ missing: true, failures: Array(5).fill('invalid'), preserved: true });
});

for (const [button, key] of [['copy-btn', 'timelog.v1'], ['backup-download-btn', 'timelog.config'], ['backup-send-btn', 'timelog.quotes']]) {
  test('完整备份读取被拒时阻止输出，恢复后可重试 ' + key, async ({ page }) => {
    await openBackupSheet(page);
    await page.evaluate(key => {
      const get = Storage.prototype.getItem;
      window.outputs = [];
      Storage.prototype.getItem = function(k) {
        if (this === localStorage && k === key) throw new DOMException('synthetic', 'SecurityError');
        return get.call(this, k);
      };
      window.restore = () => { Storage.prototype.getItem = get; };
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => window.outputs.push(text) } });
      Object.defineProperty(navigator, 'share', { value: async () => window.outputs.push('share') });
      HTMLAnchorElement.prototype.click = () => window.outputs.push('download');
    }, key);
    await page.locator('#' + button).click();
    expect(await page.evaluate(() => window.outputs)).toEqual([]);
    const error = page.locator('[data-role="backup-error"]');
    await expect(error).toContainText('不允许');
    await expect(error).toBeInViewport();
    await page.evaluate(() => window.restore());
    await page.locator('#copy-btn').click();
    await expect(error).toBeHidden();
    expect(JSON.parse(await page.evaluate(() => window.outputs[0])).entries).toEqual(JSON.parse(await records(page)).entries);
  });
}

test('不生成静默丢掉无效时间行的备份', async ({ page }) => {
  await openBackupSheet(page);
  const broken = await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries[1].ts = 'invalid';
    const raw = JSON.stringify(data);
    localStorage.setItem('timelog.v1', raw);
    window.copies = 0;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => window.copies++ } });
    return raw;
  });
  await page.locator('#copy-btn').click();
  await expect(page.locator('[data-role="backup-error"]')).toContainText('未生成备份');
  expect(await page.evaluate(() => window.copies)).toBe(0);
  expect(await records(page)).toBe(broken);
});

async function review(page, what) {
  await openBackupSheet(page);
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-action="import-json"]').click();
  const entry = { ...JSON.parse(await records(page)).entries[0], what };
  await (await chooser).setFiles({ name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 1, entries: [entry] })) });
}

async function changeLocal(page, remove) {
  return page.evaluate(remove => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    if (remove) data.entries.shift();
    else data.entries[0].what = '另一页改过了';
    const raw = JSON.stringify(data);
    localStorage.setItem('timelog.v1', raw);
    return raw;
  }, remove);
}

test('选择前本机记录变化，不能把点旧卡片的操作套在新内容上', async ({ page }) => {
  await review(page, '备份内容');
  const incoming = page.getByRole('button', { name: '使用备份', exact: true });
  await expect(incoming).toBeVisible();
  const newer = await changeLocal(page, false);
  await incoming.click();
  await expect(page.locator('.import-conflict-card')).toContainText('另一页改过了');
  await expect(incoming).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#import-confirm-btn')).toBeDisabled();
  expect(await records(page)).toBe(newer);
});

test('无关新增不影响导入选择，合并同时保留另一页的新记录', async ({ page }) => {
  await review(page, '备份内容');
  await page.getByRole('button', { name: '合并文字', exact: true }).click();
  await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('timelog.v1'));
    data.entries.push({ id: 'other', ts: '2026-06-29T11:00', what: '其他记录', tags: ['吃饭'] });
    localStorage.setItem('timelog.v1', JSON.stringify(data));
  });
  await page.locator('#import-confirm-btn').click();
  await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
  expect(JSON.parse(await records(page)).entries.map(e => e.what)).toEqual(['写代码\n\n备份内容', '改 bug', '其他记录']);
});

for (const conflict of [true, false]) {
  test('确认前本机删除，不能静默把' + (conflict ? '保留本机' : '已跳过') + '改成新增', async ({ page }) => {
    await review(page, conflict ? '备份内容' : '写代码');
    if (conflict) await page.getByRole('button', { name: '保留本机', exact: true }).click();
    const confirm = page.locator('#import-confirm-btn');
    await expect(confirm).toBeEnabled();
    const newer = await changeLocal(page, true);
    await confirm.click();
    expect(await records(page)).toBe(newer);
    await expect(page.locator('[data-role="import-error"]')).toContainText('本机数据或平移结果已变化');
    await expect(page.locator('.import-group-add')).toBeVisible();
    await confirm.click();
    await expect(page.locator('#form-sheet-title')).toHaveText('备份与导入');
    expect(JSON.parse(await records(page)).entries.map(e => e.what)).toEqual([conflict ? '备份内容' : '写代码', '改 bug']);
  });
}
