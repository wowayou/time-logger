// Real install/waiting/activate boundaries, using the actual sw.js and runtime
// assets. Versions and the failed response are fixture-only, never disk edits.
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { extname } from 'node:path';
import { openAdvancedSheet } from './ui_fixture.js';

const swSource = await readFile('sw.js', 'utf8');
const files = [...swSource.match(/const FILES = \[([\s\S]*?)\];/)[1].matchAll(/'\.\/([^']*)'/g)].map(m => m[1]);
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };
const OLD = swSource.match(/const CACHE = '([^']+)'/)[1], NEXT = 'timelog-v9.8.2';

const test = base.extend({
  runtimeServer: async ({}, use) => {
    const state = { version: OLD, failPath: '', failedRequests: 0, requests: 0, brokenProbe: false, probes: [], unavailable: false };
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const path = url.pathname.slice(1);
      const probe = path === 'sw.js' && url.searchParams.has('probe');
      if (probe) {
        state.probes.push(req.method);
        if (state.holdProbe) {
          state.failProbe = () => { res.writeHead(503); res.end(); };
          return;
        }
      }
      state.requests += 1;
      if ((req.method !== 'GET' && !(probe && req.method === 'HEAD')) || !files.includes(path) || state.requests > 200) { res.writeHead(404); res.end(); return; }
      if (state.unavailable || (state.failPath && path === state.failPath)) { state.failedRequests += 1; res.writeHead(503); res.end('synthetic install failure'); return; }
      try {
        const file = path || 'index.html';
        const isDocument = file === 'index.html' && req.headers.accept?.includes('text/html');
        if (isDocument && state.holdNavigation) {
          state.navigationStarted = true;
          state.releaseNavigation = () => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<p>late document</p>'); };
          return;
        }
        let body = await readFile(file);
        if (file === 'src/ui.js' && !state.stalePage) {
          body = body.toString().replace(/export const APP_VERSION = '[^']+';/, `export const APP_VERSION = '${state.version.slice('timelog-v'.length)}';`);
        }
        // Make the next document's entry module distinct from WebKit's preload.
        if (isDocument && state.breakEntry) {
          body = body.toString().replace('type="module" src="src/app.js"', 'type="module" src="src/app.js?broken"');
        }
        if (file === 'src/app.js' && url.searchParams.has('broken')) {
          if (state.breakEntry === 'hold') await new Promise(resolve => { state.releaseEntry = resolve; });
          else if (state.breakEntry) { res.writeHead(503); res.end(); return; }
        }
        if (file === 'sw.js') {
          let worker = swSource.replace(/const CACHE = '[^']+';/, `const CACHE = '${state.version}';`);
          // A faulty old worker rejects probes handled by its cache-first GET path.
          if (state.brokenProbe && state.version === OLD) worker = worker.replace('caches.match(e.request)',
            "url.searchParams.has('probe') ? Response.error() : caches.match(e.request)");
          body = Buffer.from(worker);
        }
        res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(body);
      } catch { res.writeHead(404); res.end(); }
    });
    // Bound to loopback, port allocated by the OS; no closed-port HTTP probe.
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try { await use({ state, url: `http://127.0.0.1:${server.address().port}/` }); }
    finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  }
});
test.use({ serviceWorkers: 'allow' });

async function bootWorker(page, runtimeServer) {
  await page.addInitScript(() => {
    const RealDate = Date, fixed = new RealDate('2026-06-29T12:34:30').getTime();
    window.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } };
    if (!localStorage.getItem('timelog.v1')) {
      localStorage.setItem('timelog.v1', JSON.stringify({ version: 1, entries: [
        { id: 'sw-original', ts: '2026-06-29T08:00', what: '合成 SW 原记录', tags: ['合成主线'] },
        { id: 'sw-gap', ts: '2026-06-29T09:00', what: '', tags: [] }
      ] }));
      localStorage.setItem('timelog.config', JSON.stringify({ version: 1, mainline: ['合成主线'], chips: [] }));
      localStorage.setItem('timelog.selectedDate', '2026-06-29');
      localStorage.setItem('timelog.openDate', '2026-06-29');
      localStorage.setItem('timelog.view', 'day');
      localStorage.setItem('timelog.locale', 'zh');
    }
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(runtimeServer.url);
  await page.waitForFunction(() => document.body.classList.contains('app-ready') && Boolean(navigator.serviceWorker.controller));
  await expectCache(page, OLD);
}

async function expectCache(page, cacheName) {
  await expect.poll(() => page.evaluate(async name => {
    if (!(await caches.keys()).includes(name)) return 0;
    return (await (await caches.open(name)).keys()).length;
  }, cacheName)).toBe(files.length);
}

async function waitForUpdate(page) {
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    window.__controllerBeforeUpdate = navigator.serviceWorker.controller;
    await reg.update();
  });
  await page.waitForFunction(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting));
  await expect(page.locator('#update-banner')).toBeVisible();
}

async function applyUpdate(page) {
  await Promise.all([
    page.waitForEvent('load'),
    page.locator('#update-banner [data-action="update-app"]').click()
  ]);
  await page.waitForFunction(() => document.body.classList.contains('app-ready') && Boolean(navigator.serviceWorker.controller));
  await expectCache(page, NEXT);
  expect(await page.evaluate(() => caches.keys())).not.toContain(OLD);
}

async function prepareRepairedUpdate(page, runtimeServer) {
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await btn.click();
  runtimeServer.state.version = NEXT;
  await page.evaluate(() => { window.__repairPage = true; });
  await btn.click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  await expect(page.locator('#update-banner')).toBeVisible();
  expect(await page.evaluate(() => window.__repairPage)).toBe(true);
  await expectCache(page, NEXT);
  expect(await page.evaluate(() => caches.keys())).toContain(OLD);
  expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting))).toBe(true);
  return page.locator('[data-action="update-app"]');
}

test('repair bypasses a broken GET handler, replaces the worker in place and preserves entries', async ({ page, runtimeServer }) => {
  runtimeServer.state.brokenProbe = true;
  await page.setViewportSize({ width: 375, height: 667 });
  await bootWorker(page, runtimeServer);
  const raw = await page.evaluate(() => localStorage.getItem('timelog.v1'));
  expect(await page.evaluate(() => fetch('sw.js?probe=control', { cache: 'no-store' }).then(() => false, () => true))).toBe(true);
  runtimeServer.state.brokenProbe = false;
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  runtimeServer.state.holdNavigation = true;
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => { window.__beforeRepair = navigator.serviceWorker.controller; });
    await btn.click();
    expect(runtimeServer.state.probes).toHaveLength(i);
    await btn.click({ noWaitAfter: true });
    await expect(btn).toBeEnabled();
    await expect(page.locator('#info-toast')).toBeVisible();
    await expect(page.locator('#info-toast')).toContainText('更新通道已恢复 · 当前版本 v');
    expect(await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return !!window.__beforeRepair && reg.active !== window.__beforeRepair && reg.active === navigator.serviceWorker.controller && reg.active.state === 'activated';
    })).toBe(true);
    expect(runtimeServer.state.navigationStarted).toBeFalsy();
    await expect(page.locator('#update-banner')).toBeHidden();
    await expect(page.locator('#repair-boot')).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('timelog.v1'))).toBe(raw);
  }
  expect(runtimeServer.state.probes).toEqual(['HEAD', 'HEAD']);
  await expectCache(page, OLD);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.locator('#add-btn').click();
  await page.locator('#form-what').fill('修复后直接输入');
  await expect(page.locator('#form-what')).toHaveValue('修复后直接输入');
});

test('repair: a stalled explicit update releases the old page for editing and keeps registration', async ({ page, runtimeServer }) => {
  await bootWorker(page, runtimeServer);
  const update = await prepareRepairedUpdate(page, runtimeServer);
  // The new worker already precached the document. Simulate an evicted navigation
  // entry so the explicit update actually has to wait for the stalled origin.
  expect(await page.evaluate(async name => (await caches.open(name)).delete('./'), NEXT)).toBe(true);
  runtimeServer.state.holdNavigation = true;
  // Chromium can defer a fresh page.evaluate until the stalled navigation has
  // already been stopped. Capture the lock at the actual navigation boundary.
  await update.evaluate(btn => window.addEventListener('beforeunload', () => {
    window.__lockedAtNavigation = btn.disabled && history.state?.timelogRepairVersion;
  }, { once: true }));
  await update.click({ noWaitAfter: true });
  await expect.poll(() => runtimeServer.state.navigationStarted).toBe(true);
  // window.stop() cancels the document navigation, not necessarily the worker's
  // independent fetch. Verify cancellation at the page, then release the server.
  await expect.poll(() => page.evaluate(() => document.querySelector('#info-toast')?.innerText),
    { timeout: 14000 }).toContain('页面没有重新加载');
  runtimeServer.state.releaseNavigation();
  await expect(page.locator('#info-toast')).toBeVisible();
  await expect(update).toBeEnabled();
  expect(await page.evaluate(() => window.__lockedAtNavigation)).toBe(NEXT);
  expect(await page.evaluate(() => history.state)).toBeNull();
  await page.locator('#add-btn').click();
  await expect(page.locator('#form-what')).toBeVisible();
  await page.waitForFunction(async () => Boolean(await navigator.serviceWorker.getRegistration()));
  expect(await page.evaluate(() => window.__repairPage)).toBe(true);
});

test('repair: an inert snapshot after module failure has a working standalone reload button', async ({ page, runtimeServer }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await bootWorker(page, runtimeServer);
  await page.evaluate(() => history.replaceState({ keep: 42 }, ''));
  const raw = await page.evaluate(() => localStorage.getItem('timelog.v1'));
  const update = await prepareRepairedUpdate(page, runtimeServer);
  runtimeServer.state.breakEntry = true;
  // The new worker already precached the shell. Inject a broken module URL in
  // that cached navigation too, without altering the runtime on disk.
  await breakCachedEntry(page);
  await Promise.all([page.waitForEvent('load'), update.click()]);
  await expect(page.locator('body')).toHaveClass(/boot-restored/);
  await expect(page.locator('body')).not.toHaveClass(/app-ready/);
  await expect(page.locator('#repair-boot')).toContainText('页面还没准备好');
  const retry = page.getByRole('button', { name: '重新加载', exact: true });
  await expect(retry).toBeVisible();
  runtimeServer.state.breakEntry = false;
  await page.evaluate(async name => {
    const cache = await caches.open(name);
    await cache.put('./', await cache.match('./index.html'));
  }, NEXT);
  await retry.click();
  await expect(page.locator('body')).toHaveClass(/app-ready/);
  await expect(page.locator('#info-toast')).toContainText(`更新通道已恢复 · 当前版本 v${NEXT.slice('timelog-v'.length)}`);
  expect(await page.evaluate(() => history.state)).toEqual({ keep: 42 });
  expect(await page.evaluate(() => localStorage.getItem('timelog.v1'))).toBe(raw);
  await page.locator('#add-btn').click();
  await expect(page.locator('#form-what')).toBeVisible();
  await page.reload();
  await expect(page.locator('body')).toHaveClass(/app-ready/);
  await expect(page.locator('#repair-boot')).toBeHidden();
  await expect(page.locator('#info-toast')).not.toContainText('更新通道已恢复');
});

async function breakCachedEntry(page) {
  await page.evaluate(async name => {
    const cache = await caches.open(name);
    const html = await (await cache.match('./index.html')).text();
    await cache.put('./', new Response(html.replace('type="module" src="src/app.js"', 'type="module" src="src/app.js?broken"'), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    }));
  }, NEXT);
}

test('repair: a slow module offers a manual retry, then finishes without a second reload', async ({ page, runtimeServer }) => {
  await page.clock.install();
  await bootWorker(page, runtimeServer);
  const update = await prepareRepairedUpdate(page, runtimeServer);
  runtimeServer.state.breakEntry = 'hold';
  await breakCachedEntry(page);
  await update.click({ noWaitAfter: true });
  await expect.poll(() => typeof runtimeServer.state.releaseEntry).toBe('function');
  const banner = page.locator('#repair-boot');
  await expect(banner.getByText('正在重新加载时间尺…')).toBeVisible();
  await expect(banner.locator('button')).toBeHidden();
  await page.clock.fastForward(8001);
  await expect(banner.locator('button')).toBeVisible();
  await page.evaluate(() => { window.__sameRepairPage = true; });
  runtimeServer.state.releaseEntry();
  await expect(page.locator('body')).toHaveClass(/app-ready/);
  await expect(banner).toBeHidden();
  expect(await page.evaluate(() => window.__sameRepairPage)).toBe(true);
  await openAdvancedSheet(page);
});

test('repair allows explicit retry when the browser still reports offline on a reachable site', async ({ page, runtimeServer }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await bootWorker(page, runtimeServer);
  await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { value: false }));
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await btn.click();
  const notice = page.locator('#info-toast');
  await expect(notice).toContainText('浏览器显示离线');
  await expect(notice).toBeVisible();
  // Don't let Playwright silently wait for the three-second toast to disappear.
  expect(await btn.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
  await btn.click();
  await expect(btn).toContainText('再次点击确认');
  expect(runtimeServer.state.probes).toEqual([]);
  await btn.click();
  await expect(page.locator('#info-toast')).toContainText('更新通道已恢复');
  expect(runtimeServer.state.probes).toEqual(['HEAD']);
  await expect(btn).toBeEnabled();
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('app-ready') && navigator.serviceWorker.controller);
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect(page.locator('#update-banner')).toBeHidden();
  expect(await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return !reg.installing && !reg.waiting && reg.active.scriptURL.endsWith('sw.js?repair=1');
  })).toBe(true);
  runtimeServer.state.version = NEXT;
  await waitForUpdate(page);
  await applyUpdate(page);
});

test('same-version repair does not interrupt another tab or advertise a fake update', async ({ page, context, runtimeServer }) => {
  await bootWorker(page, runtimeServer);
  const other = await context.newPage();
  await other.goto(runtimeServer.url);
  await other.waitForSelector('body.app-ready');
  await other.locator('#add-btn').click();
  await other.locator('#form-what').fill('另一标签页的草稿');
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await btn.click();
  await btn.click();
  await expect(page.locator('#info-toast')).toContainText('更新通道已恢复');
  await other.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('sw.js?repair=1'));
  await expect(other.locator('#form-what')).toHaveValue('另一标签页的草稿');
  await other.keyboard.press('Escape');
  await expect(other.locator('#form-sheet')).toBeHidden();
  await expect(other.locator('#update-banner')).toBeHidden();
});

test('repair: a stale page after explicit update cannot report a successful recovery', async ({ page, runtimeServer }) => {
  await bootWorker(page, runtimeServer);
  runtimeServer.state.stalePage = true;
  const update = await prepareRepairedUpdate(page, runtimeServer);
  await Promise.all([page.waitForEvent('load'), update.click()]);
  await expect(page.locator('body')).toHaveClass(/app-ready/);
  await expect(page.locator('#info-toast')).toContainText('更新通道尚未确认');
  await expect(page.locator('#info-toast')).toBeVisible();
  await page.locator('#add-btn').click();
  await page.locator('#form-what').fill('版本不符时仍可输入');
});

test('repair failure still offers a normal update that became ready during the probe', async ({ page, runtimeServer }) => {
  await bootWorker(page, runtimeServer);
  runtimeServer.state.holdProbe = true;
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await btn.click();
  await btn.click();
  await expect.poll(() => typeof runtimeServer.state.failProbe).toBe('function');
  runtimeServer.state.version = NEXT;
  await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update(); });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration()).waiting?.state === 'installed');
  runtimeServer.state.failProbe();
  await expect(btn).toBeEnabled();
  await expect(page.locator('#info-toast')).toContainText('没有返回有效的更新文件');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('#update-banner')).toBeVisible();
  await applyUpdate(page);
});

test('repair preserves an already waiting update until separately confirmed', async ({ page, runtimeServer }) => {
  await bootWorker(page, runtimeServer);
  runtimeServer.state.version = NEXT;
  await waitForUpdate(page);
  await page.evaluate(async () => { window.__waitingBeforeRepair = (await navigator.serviceWorker.getRegistration()).waiting; });
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await btn.click();
  await btn.click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  expect(await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return Boolean(window.__waitingBeforeRepair && reg.waiting === window.__waitingBeforeRepair && navigator.serviceWorker.controller === window.__controllerBeforeUpdate);
  })).toBe(true);
  await expect(page.locator('#update-banner')).toBeVisible();
  await applyUpdate(page);
});

test('repair install failure leaves the old offline worker and the current page intact', async ({ page, runtimeServer }) => {
  await bootWorker(page, runtimeServer);
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await page.evaluate(() => { window.__beforeRepair = navigator.serviceWorker.controller; });
  runtimeServer.state.failPath = 'packs/focus-zh.txt';
  await btn.click();
  await btn.click();
  await expect.poll(() => runtimeServer.state.failedRequests).toBeGreaterThan(0);
  await expect(btn).toBeEnabled();
  await expect(page.locator('#info-toast')).toContainText('可以继续使用');
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).active === window.__beforeRepair)).toBe(true);
  await expectCache(page, OLD);
  runtimeServer.state.unavailable = true;
  await page.reload();
  await expect(page.locator('body')).toHaveClass(/app-ready/);
  await expect(page.locator('.entry', { hasText: '合成 SW 原记录' })).toBeVisible();
});

test('repair cannot use cached sw.js as proof of connectivity when offline', async ({ page, context, browserName, runtimeServer }) => {
  await bootWorker(page, runtimeServer);
  await openAdvancedSheet(page);
  const btn = page.locator('#repair-update-btn');
  await btn.click();
  await expect(btn).toContainText('再次点击确认');
  await context.setOffline(true);
  await btn.click();
  await expect(page.locator('#info-toast')).toContainText('无法连接更新站点');
  await expect(btn.locator('[data-role="cell-label"]')).toHaveText('修复更新通道');
  expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.active))).toBe(true);
  await expectCache(page, OLD);
  // Playwright WebKit blocks even SW-served navigations in offline mode. Keep
  // the origin unavailable (all requests return 503) for its reload instead.
  runtimeServer.state.unavailable = true;
  if (browserName === 'webkit') await context.setOffline(false);
  await page.reload();
  await expect(page.locator('.entry', { hasText: '合成 SW 原记录' })).toBeVisible();
});

test('R05: a real waiting worker changes neither the controller nor data before the update click', async ({ page, runtimeServer }) => {
  await bootWorker(page, runtimeServer);
  const raw = await page.evaluate(() => localStorage.getItem('timelog.v1'));
  runtimeServer.state.version = NEXT;
  await waitForUpdate(page);
  await expectCache(page, NEXT);
  expect(await page.evaluate(() => navigator.serviceWorker.controller === window.__controllerBeforeUpdate)).toBe(true);
  expect(await page.evaluate(() => caches.keys())).toContain(OLD);
  expect(await page.evaluate(() => localStorage.getItem('timelog.v1'))).toBe(raw);
  await applyUpdate(page);
  expect(await page.evaluate(() => localStorage.getItem('timelog.v1'))).toBe(raw);
  expect(runtimeServer.state.requests).toBeLessThanOrEqual(200);
});

test('R05: one failed precache rejects installation, preserves the active worker, then recovers on an explicit new check', async ({ page, runtimeServer }) => {
  await bootWorker(page, runtimeServer);
  runtimeServer.state.version = NEXT;
  runtimeServer.state.failPath = 'packs/focus-zh.txt';
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    window.__failedInstallState = '';
    window.__controllerBeforeUpdate = navigator.serviceWorker.controller;
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      worker.addEventListener('statechange', () => { window.__failedInstallState = worker.state; });
    }, { once: true });
    await reg.update();
  });
  await page.waitForFunction(() => window.__failedInstallState === 'redundant');
  expect(runtimeServer.state.failedRequests).toBeGreaterThan(0);
  expect(await page.evaluate(() => navigator.serviceWorker.controller === window.__controllerBeforeUpdate)).toBe(true);
  expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting))).toBe(false);
  await expectCache(page, OLD);
  await page.locator('#add-btn').click();
  await page.locator('#form-what').fill('安装失败后仍可记录的合成内容');
  await page.getByRole('button', { name: '选择标签：合成主线' }).click();
  await page.locator('[data-action="save-entry"]').click();
  await expect(page.locator('#form-sheet')).toBeHidden();
  const raw = await page.evaluate(() => localStorage.getItem('timelog.v1'));
  expect(JSON.parse(raw).entries.find(e => e.id === 'sw-original').what).toBe('合成 SW 原记录');
  // This is the recovery branch under test, not a retry of a failed assertion.
  runtimeServer.state.failPath = '';
  await waitForUpdate(page);
  await applyUpdate(page);
  expect(await page.evaluate(() => localStorage.getItem('timelog.v1'))).toBe(raw);
  expect(runtimeServer.state.requests).toBeLessThanOrEqual(200);
});
