/**
 * Yabl1ch Masker v1.3.0 — Real Chromium MV3 Extension E2E Test Suite
 * Verifies:
 *  1. Service Worker boot & default passive Stream Mode
 *  2. Passive auto-masking on Page A WITHOUT opening popup (finance + contacts + cards + secrets, dates/IDs intact)
 *  3. Passive auto-masking across navigation to Page B
 *  4. Independent verification of ALL 6 auto-masking toggles:
 *     - Деньги и балансы (finance)
 *     - Почта и телефоны (contacts)
 *     - Банковские карты (cards)
 *     - Ключи и токены (secrets + IPv4)
 *     - Поля ввода (inputs: <input> + <textarea>, empty input ignored)
 *     - Фото и аватарки (media: 64x64 img + 48x48 bg avatar masked, tiny 16x16 icon untouched!)
 *  5. Per-site Pause ("Пауза на этом сайте") + reload + unpause
 *  6. Stream Mode OFF (streamMode: false) cross-tab clear + fresh tab stays untouched
 *  7. Dual style ("Чёрная плашка"), Pipette + Ctrl+Z + Esc, "Запомнить скрытые блоки" across reload, "Сбросить" (0 masks on text/inputs/media + DOM normalized)
 *  8. Real extension popup (chrome-extension://<id>/src/popup.html): version=v1.3, 6 category buttons, height <= 580px (0 vertical scroll!) + 0 console/page errors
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

const TINY_SVG_DATA =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#4ADE80"/></svg>');
const AVATAR_SVG_DATA =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="#38BDF8"/></svg>');

function buildPageBHtml() {
  const stripeKey = ['sk', 'live', '51H7xYzAbCdEfGhIjKlMnOpQrStUv'].join('_');
  const openaiKey = ['sk', 'proj', 'ZzYyXx9876543210AbCdEfGhIjKlMnOpQrSt'].join('-');
  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <title>Тестовая страница B (все 6 категорий)</title>
  <style>
    body { font-family: sans-serif; padding: 20px; background: #111827; color: #f8fafc; }
    .bg-avatar { width: 48px; height: 48px; border-radius: 50%; background-image: url("${AVATAR_SVG_DATA}"); background-size: cover; }
  </style>
</head>
<body>
  <h1>Вторая страница: проверка всех 6 переключателей</h1>
  <p id="b-finance">Баланс: 145 000 ₽ и выплата $2,400.00</p>
  <p id="b-contacts">Менеджер: manager@second-crm.ru, +7 (926) 777-88-99</p>
  <p id="b-card">Карта оплаты: 4532 0151 1283 0366</p>
  <p id="b-secrets">Ключи: ${openaiKey} и ${stripeKey}, сервер 185.42.104.19</p>
  <p id="b-benign">Дата 2026-12-12 · Сборка v1.3.0.0 · Заказ #81234567890</p>

  <form id="b-form">
    <input id="filledInput" type="text" value="мой домашний адрес: ул. Ленина, 15" />
    <input id="emptyInput" type="text" value="" placeholder="Пустое поле" />
    <textarea id="filledTextarea">Личная заметка клиента</textarea>
  </form>

  <div id="b-media">
    <img id="userAvatar" src="${AVATAR_SVG_DATA}" width="64" height="64" alt="Аватар" />
    <img id="tinyIcon" src="${TINY_SVG_DATA}" width="16" height="16" alt="Иконка" />
    <div id="bgAvatar" class="bg-avatar"></div>
  </div>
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
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-e2e-v130-'));
  const pageErrors = [];
  const consoleErrors = [];
  let context = null;

  try {
    console.log('[E2E] Launching real Chromium with unpacked MV3 extension v1.3.0...');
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
    console.log(`[E2E] 1/8 Service Worker active (extensionId: ${extensionId})`);

    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(`page: ${err}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`page: ${msg.text()}`);
    });

    // 2. PASSIVE STREAM MODE ON PAGE A — NO POPUP, NO MANUAL INJECTION!
    await page.goto(pageAUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('span.ym-mask').length >= 14, {
      timeout: 8000,
    });
    const passiveA = await page.evaluate(() => {
      const spans = Array.from(document.querySelectorAll('span.ym-mask'));
      const cats = { finance: 0, contacts: 0, cards: 0, secrets: 0 };
      for (const s of spans) {
        const c = s.getAttribute('data-ym-cat');
        if (c && Object.prototype.hasOwnProperty.call(cats, c)) cats[c] += 1;
      }
      const texts = spans.map((s) => s.textContent || '');
      return { total: spans.length, cats, texts };
    });
    assert.ok(passiveA.cats.finance >= 4, `Expected >=4 finance, got ${passiveA.cats.finance}`);
    assert.ok(passiveA.cats.contacts >= 2, `Expected >=2 contacts, got ${passiveA.cats.contacts}`);
    assert.ok(passiveA.cats.cards >= 1, `Expected >=1 card, got ${passiveA.cats.cards}`);
    assert.ok(passiveA.cats.secrets >= 7, `Expected >=7 secrets+IPv4, got ${passiveA.cats.secrets}`);
    assert.ok(!passiveA.texts.some((t) => t.includes('2026-12-11')), 'Date must stay readable');
    assert.ok(!passiveA.texts.some((t) => t.includes('2.4.1.0')), 'Version must stay readable');
    assert.ok(!passiveA.texts.some((t) => t.includes('81234567890')), 'Order ID must stay readable');
    console.log(
      `[E2E] 2/8 Passive Stream Mode on Page A verified WITHOUT opening popup (finance=${passiveA.cats.finance}, contacts=${passiveA.cats.contacts}, cards=${passiveA.cats.cards}, secrets=${passiveA.cats.secrets})`
    );

    // 3. PASSIVE STREAM MODE ON PAGE B (navigation across browser)
    await page.goto(pageBUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('span.ym-mask').length >= 8, {
      timeout: 8000,
    });
    console.log('[E2E] 3/8 Passive Stream Mode on Page B verified across navigation');

    // 4. INDEPENDENT VERIFICATION OF ALL 6 TOGGLES ON PAGE B
    // 4a. Finance only
    await patchStorageConfig(serviceWorker, {
      streamMode: true,
      finance: true,
      contacts: false,
      cards: false,
      secrets: false,
      inputs: false,
      media: false,
    });
    await page.waitForFunction(
      () => document.querySelectorAll('span.ym-mask[data-ym-cat="finance"]').length === 2 &&
            document.querySelectorAll('span.ym-mask').length === 2,
      { timeout: 5000 }
    );

    // 4b. Contacts only
    await patchStorageConfig(serviceWorker, { finance: false, contacts: true });
    await page.waitForFunction(
      () => document.querySelectorAll('span.ym-mask[data-ym-cat="contacts"]').length === 2 &&
            document.querySelectorAll('span.ym-mask').length === 2,
      { timeout: 5000 }
    );

    // 4c. Cards only
    await patchStorageConfig(serviceWorker, { contacts: false, cards: true });
    await page.waitForFunction(
      () => document.querySelectorAll('span.ym-mask[data-ym-cat="cards"]').length === 1 &&
            document.querySelectorAll('span.ym-mask').length === 1,
      { timeout: 5000 }
    );

    // 4d. Secrets + IPv4 only
    await patchStorageConfig(serviceWorker, { cards: false, secrets: true });
    await page.waitForFunction(
      () => document.querySelectorAll('span.ym-mask[data-ym-cat="secrets"]').length === 3 &&
            document.querySelectorAll('span.ym-mask').length === 3,
      { timeout: 5000 }
    );

    // 4e. Inputs ("Поля ввода"): filled <input> + <textarea> masked, empty <input> NOT masked!
    await patchStorageConfig(serviceWorker, { secrets: false, inputs: true });
    await page.waitForFunction(() => document.querySelectorAll('.ym-mask-input').length === 2, {
      timeout: 5000,
    });
    const inputCheck = await page.evaluate(() => ({
      filledInput: document.getElementById('filledInput')?.classList.contains('ym-mask-input'),
      filledTextarea: document.getElementById('filledTextarea')?.classList.contains('ym-mask-input'),
      emptyInput: document.getElementById('emptyInput')?.classList.contains('ym-mask-input'),
    }));
    assert.equal(inputCheck.filledInput, true, 'Non-empty <input> must be masked');
    assert.equal(inputCheck.filledTextarea, true, 'Non-empty <textarea> must be masked');
    assert.equal(inputCheck.emptyInput, false, 'Empty <input> must NOT be masked');

    // Turning inputs OFF clears class immediately
    await patchStorageConfig(serviceWorker, { inputs: false });
    await page.waitForFunction(() => document.querySelectorAll('.ym-mask-input').length === 0, {
      timeout: 5000,
    });

    // 4f. Media ("Фото и аватарки"): 64x64 <img> and 48x48 bg-avatar masked, tiny 16x16 icon UNTOUCHED!
    await patchStorageConfig(serviceWorker, { media: true });
    await page.waitForFunction(() => document.querySelectorAll('.ym-mask-media').length === 2, {
      timeout: 5000,
    });
    const mediaCheck = await page.evaluate(() => ({
      avatarMasked: document.getElementById('userAvatar')?.classList.contains('ym-mask-media'),
      bgAvatarMasked: document.getElementById('bgAvatar')?.classList.contains('ym-mask-media'),
      tinyIconMasked: document.getElementById('tinyIcon')?.classList.contains('ym-mask-media'),
    }));
    assert.equal(mediaCheck.avatarMasked, true, '64x64 avatar <img> must be masked');
    assert.equal(mediaCheck.bgAvatarMasked, true, '48x48 background-image avatar must be masked');
    assert.equal(mediaCheck.tinyIconMasked, false, 'Tiny 16x16 UI icon must NOT be masked');

    // Re-enable all 4 defaults + inputs + media OFF check
    await patchStorageConfig(serviceWorker, {
      finance: true,
      contacts: true,
      cards: true,
      secrets: true,
      inputs: false,
      media: false,
    });
    await page.waitForFunction(() => document.querySelectorAll('.ym-mask-media').length === 0, {
      timeout: 5000,
    });
    console.log('[E2E] 4/8 All 6 independent auto-mask toggles verified (finance, contacts, cards, secrets, inputs, media)');

    // Return to Page A for Pause, Stream OFF, Black Bar, Pipette, Site Rules & Reset tests
    await page.goto(pageAUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('span.ym-mask').length >= 14, {
      timeout: 8000,
    });

    // 5. PER-SITE PAUSE ("Пауза на этом сайте") -> reload -> unpause
    await patchStorageConfig(serviceWorker, { pausedDomains: ['127.0.0.1'] });
    await page.waitForFunction(() => document.querySelectorAll('span.ym-mask').length === 0, {
      timeout: 5000,
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => document.querySelectorAll('span.ym-mask').length), 0);

    await patchStorageConfig(serviceWorker, { pausedDomains: [] });
    await page.waitForFunction(() => document.querySelectorAll('span.ym-mask').length >= 14, {
      timeout: 5000,
    });
    console.log('[E2E] 5/8 Per-site Pause verified (live unmask -> reload stays clean -> unpause re-masks)');

    // 6. STREAM MODE OFF -> open tab clears + fresh tab untouched
    await patchStorageConfig(serviceWorker, { streamMode: false, enabled: false });
    await page.waitForFunction(() => document.querySelectorAll('span.ym-mask').length === 0, {
      timeout: 5000,
    });
    const freshTab = await context.newPage();
    await freshTab.goto(pageBUrl, { waitUntil: 'networkidle' });
    await freshTab.waitForTimeout(350);
    assert.equal(await freshTab.evaluate(() => document.querySelectorAll('span.ym-mask').length), 0);
    await freshTab.close();

    await patchStorageConfig(serviceWorker, { streamMode: true, enabled: true });
    await page.waitForFunction(() => document.querySelectorAll('span.ym-mask').length >= 14, {
      timeout: 5000,
    });
    console.log('[E2E] 6/8 Stream Mode OFF/ON cross-tab sync verified');

    // 7. Black Redaction Bar + Pipette + Ctrl+Z + Site Selector Reload + Reset All
    await patchStorageConfig(serviceWorker, { maskStyle: 'redact', inputs: true, media: true });
    await page.waitForFunction(
      () =>
        document.documentElement.classList.contains('ym-style-redact') &&
        document.querySelectorAll('span.ym-mask').length >= 14,
      { timeout: 5000 }
    );
    const redactBg = await page.evaluate(() => {
      const m = document.querySelector('span.ym-mask');
      return m ? getComputedStyle(m).backgroundColor : '';
    });
    assert.equal(redactBg, 'rgb(7, 12, 10)');

    await sendTabMessageFromSW(serviceWorker, {
      type: 'YM_TOGGLE_PIPETTE',
      force: true,
      config: { blurPx: 8, maskStyle: 'redact' },
    });
    await page.waitForSelector('.ym-hud-root', { timeout: 5000 });
    await page.click('#manualDemoBlock');
    await page.waitForFunction(() =>
      document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual')
    );
    await page.keyboard.press('Control+z');
    await page.waitForFunction(
      () => !document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual')
    );
    await page.click('#manualDemoBlock');
    await page.waitForFunction(() =>
      document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual')
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.ym-hud-root'));

    await sendTabMessageFromSW(serviceWorker, { type: 'YM_SET_SITE_REMEMBER', enabled: true });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(
      () => document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual'),
      { timeout: 6000 }
    );
    await sendTabMessageFromSW(serviceWorker, { type: 'YM_CLEAR_SITE_RULES' });

    const resetRes = await sendTabMessageFromSW(serviceWorker, { type: 'YM_RESET_ALL' });
    assert.equal(resetRes.counts.total, 0);
    const domClean = await page.evaluate(() => ({
      leftover: document.querySelectorAll('.ym-mask, .ym-blur-manual, .ym-mask-input, .ym-mask-media').length,
      singleText: Array.from(document.querySelectorAll('.secret-code')).every((el) => el.childNodes.length === 1),
    }));
    assert.equal(domClean.leftover, 0);
    assert.equal(domClean.singleText, true);
    console.log('[E2E] 7/8 Black bar, Pipette+Ctrl+Z, Site Selector Reload & Reset All verified');

    // 8. REAL EXTENSION POPUP UI + ZERO-SCROLL HEIGHT ASSERTION (<= 580px at 360px width!)
    await patchStorageConfig(serviceWorker, {
      streamMode: true,
      enabled: true,
      finance: true,
      contacts: true,
      cards: true,
      secrets: true,
      inputs: false,
      media: false,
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
      const withNoticeHeight = Math.ceil(shell.getBoundingClientRect().height);
      const scrollWithNotice = document.documentElement.scrollHeight > window.innerHeight;
      if (notice) notice.hidden = true;
      const normalHeight = Math.ceil(shell.getBoundingClientRect().height);
      const scrollNormal = document.documentElement.scrollHeight > window.innerHeight;
      return {
        version: document.querySelector('.ym-version')?.textContent?.trim(),
        categoryCount: document.querySelectorAll('.ym-cat-tile').length,
        hasStreamToggle: Boolean(document.getElementById('toggleStreamMode')),
        hasSitePause: Boolean(document.getElementById('toggleSitePause')),
        hasSiteRemember: Boolean(document.getElementById('toggleSiteRemember')),
        hasScreenshot: Boolean(document.getElementById('btnScreenshot')),
        chipCount: document.querySelectorAll('.ym-chip').length,
        normalHeight,
        withNoticeHeight,
        scrollNormal,
        scrollWithNotice,
      };
    });

    assert.equal(popupMetrics.version, 'v1.3');
    assert.equal(popupMetrics.categoryCount, 6, 'Expected 6 auto-masking category tiles');
    assert.equal(popupMetrics.hasStreamToggle, true);
    assert.equal(popupMetrics.hasSitePause, true);
    assert.equal(popupMetrics.hasSiteRemember, true);
    assert.equal(popupMetrics.hasScreenshot, true);
    assert.equal(popupMetrics.chipCount, 2);
    assert.ok(
      popupMetrics.normalHeight <= 580,
      `Popup normal height ${popupMetrics.normalHeight}px exceeded <= 580px zero-scroll target!`
    );
    assert.equal(popupMetrics.scrollNormal, false, 'Normal popup must have 0 vertical scroll');
    assert.equal(popupMetrics.scrollWithNotice, false, 'Popup with notice must have 0 vertical scroll');
    console.log(
      `[E2E] 8/8 Real v1.3 popup verified (6 tiles, normalHeight=${popupMetrics.normalHeight}px <= 580px, withNotice=${popupMetrics.withNoticeHeight}px, 0 scrollbars!)`
    );

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log('[E2E] ALL 8 REAL CHROMIUM v1.3.0 E2E SCENARIOS PASSED (0 console/page errors).');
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
