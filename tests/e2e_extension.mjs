/**
 * Yabl1ch Masker v1.2.0 — Real Chromium MV3 Extension E2E Test Suite
 * Verifies:
 *  1. Service Worker boot & default passive Stream Mode
 *  2. Passive auto-masking on Page A WITHOUT opening popup or manual injection
 *  3. Passive auto-masking across navigation to Page B (multi-page streaming)
 *  4. Per-site pause ("Пауза на этом сайте"): live unmask via storage.onChanged, stays unmasked after reload, re-masks on unpause
 *  5. Stream Mode OFF (streamMode: false): live unmask on open tab + fresh tab stays untouched
 *  6. Dual style ("Чёрная плашка"), Pipette + Ctrl+Z undo + Esc, "Запомнить для сайта" across reload, "Сбросить всё" + DOM normalize()
 *  7. Real extension popup (chrome-extension://<id>/src/popup.html): compact height <= 585px (0 vertical scroll in Brave/Chrome!) + 0 console/page errors
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXT_DIR = path.resolve(__dirname, '..');

function buildPageBHtml() {
  const stripeKey = ['sk', 'live', '51H7xYzAbCdEfGhIjKlMnOpQrStUv'].join('_');
  const openaiKey = ['sk', 'proj', 'ZzYyXx9876543210AbCdEfGhIjKlMnOpQrSt'].join('-');
  return `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="UTF-8"><title>CRM Страница B</title></head>
<body>
  <h1>Вторая вкладка CRM</h1>
  <p id="b-openai">Ключ: ${openaiKey}</p>
  <p id="b-stripe">Stripe: ${stripeKey}</p>
  <p id="b-contact">Менеджер: manager@second-crm.ru, +7 (926) 777-88-99</p>
  <p id="b-benign">Дата 2026-12-12 · Сборка v1.2.0.0 · Заказ #81234567890</p>
</body>
</html>`;
}

function startDemoServer() {
  return new Promise((resolve, reject) => {
    const pageBHtml = buildPageBHtml();
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      if (reqPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (reqPath === '/page-b.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(pageBHtml);
        return;
      }

      const safePath = reqPath === '/' ? '/demo-test-page.html' : reqPath;
      const fullPath = path.join(EXT_DIR, safePath);

      if (!fullPath.startsWith(EXT_DIR) || !fs.existsSync(fullPath)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      const types = {
        '.html': 'text/html; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
      };
      res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        pageAUrl: `http://127.0.0.1:${addr.port}/demo-test-page.html`,
        pageBUrl: `http://127.0.0.1:${addr.port}/page-b.html`,
      });
    });
  });
}

async function sendTabMessageFromSW(serviceWorker, message) {
  return serviceWorker.evaluate(async (msg) => {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (typeof tab.id !== 'number') continue;
      try {
        const ping = await chrome.tabs.sendMessage(tab.id, { type: 'YM_PING' });
        if (ping && ping.ok) {
          return chrome.tabs.sendMessage(tab.id, msg);
        }
      } catch {
        // Skip tabs without content script
      }
    }
    throw new Error('No tab with active Yabl1ch Masker content script found');
  }, message);
}

async function patchStorageConfig(serviceWorker, patch) {
  return serviceWorker.evaluate(async (p) => {
    const res = await chrome.storage.local.get('yabl1chMaskerConfig');
    const prev = res.yabl1chMaskerConfig || {};
    const next = { ...prev, ...p };
    await chrome.storage.local.set({ yabl1chMaskerConfig: next });
    return next;
  }, patch);
}

async function runE2E() {
  const { server, pageAUrl, pageBUrl } = await startDemoServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-e2e-v120-'));
  const pageErrors = [];
  const consoleErrors = [];
  let context = null;

  try {
    console.log('[E2E] Launching real Chromium with unpacked MV3 extension v1.2.0...');
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        '--headless=new',
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });

    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15000 });
    }
    const extIdMatch = serviceWorker.url().match(/^chrome-extension:\/\/([a-z]{32})\//);
    assert.ok(extIdMatch, `Failed to extract extension ID from SW URL: ${serviceWorker.url()}`);
    const extensionId = extIdMatch[1];
    console.log(`[E2E] 1/7 Service Worker active (extensionId: ${extensionId})`);

    const pageA = await context.newPage();
    pageA.on('pageerror', (err) => pageErrors.push(`pageA: ${err}`));
    pageA.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`pageA: ${msg.text()}`);
    });

    // 2. PASSIVE STREAM MODE ON PAGE A — NO POPUP, NO MANUAL INJECTION!
    await pageA.goto(pageAUrl, { waitUntil: 'networkidle' });
    await pageA.waitForFunction(() => document.querySelectorAll('span.ym-mask').length >= 10, {
      timeout: 8000,
    });
    const passiveA = await pageA.evaluate(() => {
      const spans = Array.from(document.querySelectorAll('span.ym-mask'));
      const cats = { secrets: 0, pii: 0 };
      for (const s of spans) {
        const c = s.getAttribute('data-ym-cat');
        if (c === 'secrets') cats.secrets += 1;
        if (c === 'pii') cats.pii += 1;
      }
      const texts = spans.map((s) => s.textContent || '');
      return { total: spans.length, cats, texts };
    });
    assert.ok(passiveA.cats.secrets >= 5, `Passive Page A: expected >=5 secrets, got ${passiveA.cats.secrets}`);
    assert.ok(passiveA.cats.pii >= 5, `Passive Page A: expected >=5 PII, got ${passiveA.cats.pii}`);
    assert.ok(!passiveA.texts.some((t) => t.includes('2026-12-11')), 'Date must stay readable');
    assert.ok(!passiveA.texts.some((t) => t.includes('2.4.1.0')), 'Version must stay readable');
    assert.ok(!passiveA.texts.some((t) => t.includes('81234567890')), 'Order ID must stay readable');
    console.log(
      `[E2E] 2/7 Passive Stream Mode on Page A verified WITHOUT opening popup (secrets=${passiveA.cats.secrets}, pii=${passiveA.cats.pii})`
    );

    // 3. PASSIVE STREAM MODE ON PAGE B — NAVIGATION ACROSS BROWSER
    await pageA.goto(pageBUrl, { waitUntil: 'networkidle' });
    await pageA.waitForFunction(() => document.querySelectorAll('span.ym-mask').length >= 4, {
      timeout: 8000,
    });
    const passiveB = await pageA.evaluate(() => {
      const texts = Array.from(document.querySelectorAll('span.ym-mask')).map((s) => s.textContent || '');
      return { count: texts.length, texts };
    });
    assert.equal(passiveB.count, 4, `Passive Page B: expected 4 masked items, got ${passiveB.count}`);
    assert.ok(!passiveB.texts.some((t) => t.includes('2026-12-12')), 'Page B date must stay readable');
    console.log('[E2E] 3/7 Passive Stream Mode on Page B verified across navigation (4/4 masked)');

    // Return to Page A for Pause, Stream OFF, Pipette, Redact, Site Rules & Reset tests
    await pageA.goto(pageAUrl, { waitUntil: 'networkidle' });
    await pageA.waitForFunction(() => document.querySelectorAll('span.ym-mask').length >= 10, {
      timeout: 8000,
    });

    // 4. PER-SITE PAUSE ("Пауза на этом сайте") -> live unmask -> survives reload -> unpause re-masks
    await patchStorageConfig(serviceWorker, { pausedDomains: ['127.0.0.1'] });
    await pageA.waitForFunction(() => document.querySelectorAll('span.ym-mask').length === 0, {
      timeout: 5000,
    });
    await pageA.reload({ waitUntil: 'networkidle' });
    await pageA.waitForTimeout(350);
    const maskedWhilePaused = await pageA.evaluate(() => document.querySelectorAll('span.ym-mask').length);
    assert.equal(maskedWhilePaused, 0, 'Paused domain must stay unmasked after reload');

    await patchStorageConfig(serviceWorker, { pausedDomains: [] });
    await pageA.waitForFunction(() => document.querySelectorAll('span.ym-mask').length >= 10, {
      timeout: 5000,
    });
    console.log('[E2E] 4/7 Per-site Pause verified (live unmask -> reload stays clean -> unpause re-masks)');

    // 5. STREAM MODE OFF (streamMode: false) -> live unmask on open tab + fresh Page B stays untouched
    await patchStorageConfig(serviceWorker, { streamMode: false, enabled: false });
    await pageA.waitForFunction(() => document.querySelectorAll('span.ym-mask').length === 0, {
      timeout: 5000,
    });

    const pageB = await context.newPage();
    pageB.on('pageerror', (err) => pageErrors.push(`pageB: ${err}`));
    await pageB.goto(pageBUrl, { waitUntil: 'networkidle' });
    await pageB.waitForTimeout(400);
    const masksWhenStreamOff = await pageB.evaluate(() => document.querySelectorAll('span.ym-mask').length);
    assert.equal(masksWhenStreamOff, 0, 'Fresh tab must NOT auto-mask when streamMode is false');
    await pageB.close();

    // Turn Stream Mode back ON -> Page A immediately re-masks via storage.onChanged
    await patchStorageConfig(serviceWorker, { streamMode: true, enabled: true, finance: true });
    await pageA.waitForFunction(() => document.querySelectorAll('span.ym-mask').length >= 14, {
      timeout: 5000,
    });
    console.log('[E2E] 5/7 Stream Mode OFF/ON cross-tab sync verified via chrome.storage.onChanged');

    // 6. Black Redaction Bar + Pipette (Ctrl+Z undo + Esc) + Site Selector Persistence + Reset All
    await patchStorageConfig(serviceWorker, { maskStyle: 'redact' });
    await pageA.waitForFunction(() => document.documentElement.classList.contains('ym-style-redact'), {
      timeout: 5000,
    });
    const redactBg = await pageA.evaluate(() => {
      const m = document.querySelector('span.ym-mask');
      return m ? getComputedStyle(m).backgroundColor : '';
    });
    assert.equal(redactBg, 'rgb(7, 12, 10)', `Expected solid #070C0A redaction bar, got ${redactBg}`);

    await sendTabMessageFromSW(serviceWorker, {
      type: 'YM_TOGGLE_PIPETTE',
      force: true,
      config: { blurPx: 8, maskStyle: 'redact' },
    });
    await pageA.waitForSelector('.ym-hud-root', { timeout: 5000 });
    await pageA.click('#manualDemoBlock');
    await pageA.waitForFunction(() =>
      document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual')
    );
    await pageA.keyboard.press('Control+z');
    await pageA.waitForFunction(
      () => !document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual')
    );
    await pageA.click('#manualDemoBlock');
    await pageA.waitForFunction(() =>
      document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual')
    );
    await pageA.keyboard.press('Escape');
    await pageA.waitForFunction(() => !document.querySelector('.ym-hud-root'));

    await sendTabMessageFromSW(serviceWorker, { type: 'YM_SET_SITE_REMEMBER', enabled: true });
    await pageA.reload({ waitUntil: 'networkidle' });
    await pageA.waitForFunction(
      () => document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual'),
      { timeout: 6000 }
    );
    await sendTabMessageFromSW(serviceWorker, { type: 'YM_CLEAR_SITE_RULES' });

    const resetRes = await sendTabMessageFromSW(serviceWorker, { type: 'YM_RESET_ALL' });
    assert.equal(resetRes.counts.total, 0);
    const domNormalized = await pageA.evaluate(() => {
      const leftover = document.querySelectorAll('.ym-mask, .ym-blur-manual').length;
      const singleText = Array.from(document.querySelectorAll('.secret-code')).every(
        (el) => el.childNodes.length === 1
      );
      return { leftover, singleText };
    });
    assert.equal(domNormalized.leftover, 0);
    assert.equal(domNormalized.singleText, true, 'DOM must normalize back to single TextNodes');
    console.log('[E2E] 6/7 Black bar, Pipette+Ctrl+Z, Site Selector Reload & Reset All verified');

    // 7. REAL EXTENSION POPUP + ZERO-SCROLL HEIGHT ASSERTION (<= 585px at 360px width!)
    await patchStorageConfig(serviceWorker, {
      streamMode: true,
      enabled: true,
      secrets: true,
      pii: true,
      finance: true,
      maskStyle: 'blur',
      customWords: ['ООО "Вектор Плюс"', 'Алексей Морозов'],
    });

    const popupPage = await context.newPage();
    await popupPage.setViewportSize({ width: 360, height: 600 });
    popupPage.on('pageerror', (err) => pageErrors.push(`popup: ${err}`));
    popupPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`popup: ${msg.text()}`);
    });

    await popupPage.goto(`chrome-extension://${extensionId}/src/popup.html`, { waitUntil: 'networkidle' });
    await popupPage.waitForTimeout(250);

    const popupMetrics = await popupPage.evaluate(() => {
      const notice = document.getElementById('pageNotice');
      const shell = document.querySelector('.ym-shell');
      const fullHeightWithNotice = Math.ceil(shell.getBoundingClientRect().height);
      const hasVerticalScrollWithNotice = document.documentElement.scrollHeight > window.innerHeight;
      // Measure normal webpage height (when restricted-page notice is hidden)
      if (notice) notice.hidden = true;
      const normalHeight = Math.ceil(shell.getBoundingClientRect().height);
      const hasVerticalScrollNormal = document.documentElement.scrollHeight > window.innerHeight;
      return {
        version: document.querySelector('.ym-version')?.textContent?.trim(),
        hasStreamToggle: Boolean(document.getElementById('toggleStreamMode')),
        streamChecked: Boolean(document.getElementById('toggleStreamMode')?.checked),
        hasSitePause: Boolean(document.getElementById('toggleSitePause')),
        hasStyleRedact: Boolean(document.getElementById('btnStyleRedact')),
        hasSiteRemember: Boolean(document.getElementById('toggleSiteRemember')),
        hasScreenshot: Boolean(document.getElementById('btnScreenshot')),
        chipCount: document.querySelectorAll('.ym-chip').length,
        normalHeight,
        fullHeightWithNotice,
        hasVerticalScrollNormal,
        hasVerticalScrollWithNotice,
      };
    });

    assert.equal(popupMetrics.version, 'v1.2');
    assert.equal(popupMetrics.hasStreamToggle, true);
    assert.equal(popupMetrics.streamChecked, true);
    assert.equal(popupMetrics.hasSitePause, true);
    assert.equal(popupMetrics.hasStyleRedact, true);
    assert.equal(popupMetrics.hasSiteRemember, true);
    assert.equal(popupMetrics.hasScreenshot, true);
    assert.equal(popupMetrics.chipCount, 2);
    assert.ok(
      popupMetrics.normalHeight <= 575,
      `Popup normal height ${popupMetrics.normalHeight}px exceeded <= 575px zero-scroll target!`
    );
    assert.equal(popupMetrics.hasVerticalScrollNormal, false, 'Normal popup must have 0 vertical scroll!');
    assert.equal(popupMetrics.hasVerticalScrollWithNotice, false, 'Popup with notice must have 0 vertical scroll!');
    console.log(
      `[E2E] 7/7 Real extension popup verified (version=v1.2, normalHeight=${popupMetrics.normalHeight}px <= 575px, withNotice=${popupMetrics.fullHeightWithNotice}px, 0 scrollbars!)`
    );

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log('[E2E] ALL 7 PASSIVE STREAM MODE & POPUP E2E SCENARIOS PASSED (0 console/page errors).');
  } finally {
    if (context) {
      await context.close();
    }
    server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

runE2E().catch((err) => {
  console.error('[E2E] FAILED:', err);
  process.exit(1);
});
