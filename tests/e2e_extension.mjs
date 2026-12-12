/**
 * Yabl1ch Masker v1.1.0 — Real Chromium MV3 Extension E2E Test Suite
 * Loads the unpacked extension via --load-extension in Chromium and tests:
 *  1. Service worker boot & zero console/page errors
 *  2. Auto-masking of secrets, PII, finance, custom stop-words (and zero false positives on dates/IDs/versions)
 *  3. Dual style switch: "Размытие" <-> "Чёрная плашка" (computed CSS verification)
 *  4. Pipette mode: click to hide, Ctrl+Z undo, click to re-hide, Esc exit
 *  5. Per-site persistence ("Запомнить для сайта"): survives full page.reload() + clear site rules
 *  6. "Сбросить всё": 0 masks remaining + lossless DOM normalization
 *  7. Real extension popup page (chrome-extension://<id>/src/popup.html) UI & storage sync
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

function startDemoServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      if (reqPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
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
      resolve({ server, url: `http://127.0.0.1:${addr.port}/demo-test-page.html` });
    });
  });
}

async function sendTabMessageFromSW(serviceWorker, _targetUrlPrefix, message) {
  return serviceWorker.evaluate(
    async ({ msg }) => {
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (typeof tab.id !== 'number') continue;
        try {
          const ping = await chrome.tabs.sendMessage(tab.id, { type: 'YM_PING' });
          if (ping && ping.ok) {
            return chrome.tabs.sendMessage(tab.id, msg);
          }
        } catch {
          // Skip tabs without our content script (e.g., about:blank or chrome-extension://)
        }
      }
      throw new Error('No tab with active Yabl1ch Masker content script found');
    },
    { msg: message }
  );
}

async function runE2E() {
  const { server, url: demoUrl } = await startDemoServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-e2e-'));
  const pageErrors = [];
  const consoleErrors = [];
  let context = null;

  try {
    console.log('[E2E] Launching real Chromium with unpacked MV3 extension...');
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
    const swUrl = serviceWorker.url();
    const extIdMatch = swUrl.match(/^chrome-extension:\/\/([a-z]{32})\//);
    assert.ok(extIdMatch, `Failed to extract extension ID from SW URL: ${swUrl}`);
    const extensionId = extIdMatch[1];
    console.log(`[E2E] 1/7 Service Worker active (extensionId: ${extensionId})`);

    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto(demoUrl, { waitUntil: 'networkidle' });
    // Wait for content script ping to confirm injection via manifest content_scripts
    const ping = await sendTabMessageFromSW(serviceWorker, demoUrl, { type: 'YM_PING' });
    assert.equal(ping?.ok, true, 'Content script did not respond to YM_PING');

    // 2. Auto-masking: secrets + PII + finance + custom words, zero false positives on dates/versions/IDs
    const autoState = await sendTabMessageFromSW(serviceWorker, demoUrl, {
      type: 'YM_APPLY_CONFIG',
      config: {
        enabled: true,
        secrets: true,
        pii: true,
        finance: true,
        customWords: ['ООО "Вектор Плюс"', 'Алексей Морозов'],
        blurPx: 8,
        maskStyle: 'blur',
      },
    });
    assert.equal(autoState?.ok, true);
    assert.ok(autoState.counts.secrets >= 5, `Expected >= 5 secrets masked, got ${autoState.counts.secrets}`);
    assert.ok(autoState.counts.pii >= 5, `Expected >= 5 PII masked, got ${autoState.counts.pii}`);
    assert.ok(autoState.counts.finance >= 4, `Expected >= 4 finance masked, got ${autoState.counts.finance}`);
    assert.ok(autoState.counts.custom >= 4, `Expected >= 4 custom words masked, got ${autoState.counts.custom}`);

    const domCheck = await page.evaluate(() => {
      const maskedTexts = Array.from(document.querySelectorAll('span.ym-mask')).map((el) => el.textContent);
      const firstMask = document.querySelector('span.ym-mask');
      const filterValue = firstMask ? getComputedStyle(firstMask).filter : '';
      return { maskedTexts, filterValue };
    });
    assert.ok(domCheck.filterValue.includes('blur(8px)'), `Expected blur(8px), got ${domCheck.filterValue}`);
    assert.ok(!domCheck.maskedTexts.some((t) => t.includes('2026-12-11')), 'Date must not be masked');
    assert.ok(!domCheck.maskedTexts.some((t) => t.includes('2.4.1.0')), 'Version must not be masked');
    assert.ok(!domCheck.maskedTexts.some((t) => t.includes('81234567890')), 'Order ID must not be masked');
    console.log(
      `[E2E] 2/7 Auto-masking verified (secrets=${autoState.counts.secrets}, pii=${autoState.counts.pii}, finance=${autoState.counts.finance}, custom=${autoState.counts.custom}, dates/IDs intact)`
    );

    // 3. Switch style: "Размытие" -> "Чёрная плашка" -> "Размытие"
    await sendTabMessageFromSW(serviceWorker, demoUrl, {
      type: 'YM_APPLY_CONFIG',
      config: {
        enabled: true,
        secrets: true,
        pii: true,
        finance: true,
        customWords: ['ООО "Вектор Плюс"', 'Алексей Морозов'],
        blurPx: 8,
        maskStyle: 'redact',
      },
    });
    const redactCheck = await page.evaluate(() => {
      const hasClass = document.documentElement.classList.contains('ym-style-redact');
      const firstMask = document.querySelector('span.ym-mask');
      const cs = firstMask ? getComputedStyle(firstMask) : null;
      return {
        hasClass,
        filter: cs?.filter,
        color: cs?.color,
        bg: cs?.backgroundColor,
      };
    });
    assert.equal(redactCheck.hasClass, true, 'Expected ym-style-redact class on <html>');
    assert.equal(redactCheck.filter, 'none', `Expected filter:none in redact mode, got ${redactCheck.filter}`);
    assert.equal(redactCheck.color, 'rgba(0, 0, 0, 0)', `Expected transparent text color, got ${redactCheck.color}`);
    assert.equal(redactCheck.bg, 'rgb(7, 12, 10)', `Expected solid #070C0A bar, got ${redactCheck.bg}`);
    console.log('[E2E] 3/7 Dual style switch verified (blur <-> solid black redaction bar)');

    // 4. Pipette mode: click to hide -> Ctrl+Z undo -> click to re-hide -> Esc exit
    const pipOn = await sendTabMessageFromSW(serviceWorker, demoUrl, {
      type: 'YM_TOGGLE_PIPETTE',
      force: true,
      config: { blurPx: 8, maskStyle: 'redact' },
    });
    assert.equal(pipOn.pipetteActive, true);
    await page.waitForSelector('.ym-hud-root', { timeout: 5000 });

    await page.click('#manualDemoBlock');
    await page.waitForFunction(() =>
      document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual')
    );

    // Undo via Ctrl+Z inside pipette mode
    await page.keyboard.press('Control+z');
    await page.waitForFunction(
      () => !document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual')
    );

    // Hide again and exit pipette via Esc
    await page.click('#manualDemoBlock');
    await page.waitForFunction(() =>
      document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual')
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.ym-hud-root'));
    console.log('[E2E] 4/7 Pipette verified (click hide -> Ctrl+Z undo -> re-hide -> Esc exit)');

    // 5. "Запомнить для сайта" persistence across page reload + clear site rules
    const rememberRes = await sendTabMessageFromSW(serviceWorker, demoUrl, {
      type: 'YM_SET_SITE_REMEMBER',
      enabled: true,
    });
    assert.equal(rememberRes.siteRemember, true);
    assert.ok(rememberRes.siteRuleCount >= 1, 'Expected at least 1 saved CSS selector for 127.0.0.1');

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(
      () => document.querySelector('#manualDemoBlock')?.classList.contains('ym-blur-manual'),
      { timeout: 6000 }
    );
    const postReloadState = await sendTabMessageFromSW(serviceWorker, demoUrl, { type: 'YM_GET_STATE' });
    assert.equal(postReloadState.siteRemember, true);
    assert.equal(postReloadState.counts.manual, 1, 'Saved block should auto-hide after reload');

    const clearedSite = await sendTabMessageFromSW(serviceWorker, demoUrl, { type: 'YM_CLEAR_SITE_RULES' });
    assert.equal(clearedSite.siteRemember, false);
    assert.equal(clearedSite.siteRuleCount, 0);
    assert.equal(clearedSite.counts.manual, 0);
    console.log('[E2E] 5/7 Per-site selector persistence verified across full page reload + clear');

    // 6. "Сбросить всё" + lossless DOM normalize() check
    await sendTabMessageFromSW(serviceWorker, demoUrl, {
      type: 'YM_APPLY_CONFIG',
      config: { enabled: true, secrets: true, pii: true, finance: true, customWords: [], blurPx: 8, maskStyle: 'blur' },
    });
    const resetRes = await sendTabMessageFromSW(serviceWorker, demoUrl, { type: 'YM_RESET_ALL' });
    assert.equal(resetRes.counts.total, 0);

    const domClean = await page.evaluate(() => {
      const autoCount = document.querySelectorAll('.ym-mask').length;
      const manualCount = document.querySelectorAll('.ym-blur-manual').length;
      const codeNodes = Array.from(document.querySelectorAll('.secret-code')).map((el) => el.childNodes.length);
      return { autoCount, manualCount, codeNodes };
    });
    assert.equal(domClean.autoCount, 0);
    assert.equal(domClean.manualCount, 0);
    assert.ok(
      domClean.codeNodes.every((n) => n === 1),
      `Expected normalized single TextNode per .secret-code, got ${JSON.stringify(domClean.codeNodes)}`
    );
    console.log('[E2E] 6/7 Reset All verified (0 masks left, DOM cleanly normalized)');

    // 7. Open real extension popup page and verify controls + storage write + zero errors
    const popupPage = await context.newPage();
    popupPage.on('pageerror', (err) => pageErrors.push(`popup: ${err}`));
    popupPage.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(`popup: ${msg.text()}`);
      }
    });

    await popupPage.goto(`chrome-extension://${extensionId}/src/popup.html`, { waitUntil: 'networkidle' });
    const popupCheck = await popupPage.evaluate(() => ({
      version: document.querySelector('.ym-version')?.textContent?.trim(),
      hasBlurBtn: Boolean(document.getElementById('btnStyleBlur')),
      hasRedactBtn: Boolean(document.getElementById('btnStyleRedact')),
      hasPipette: Boolean(document.getElementById('btnPipette')),
      hasFinance: Boolean(document.getElementById('btnFinance')),
      hasSiteRemember: Boolean(document.getElementById('toggleSiteRemember')),
      hasClearSite: Boolean(document.getElementById('btnClearSite')),
      hasScreenshot: Boolean(document.getElementById('btnScreenshot')),
      hasReset: Boolean(document.getElementById('btnReset')),
      noticeVisible: !document.getElementById('pageNotice')?.hidden,
    }));

    assert.equal(popupCheck.version, 'v1.1');
    assert.equal(popupCheck.hasBlurBtn, true);
    assert.equal(popupCheck.hasRedactBtn, true);
    assert.equal(popupCheck.hasPipette, true);
    assert.equal(popupCheck.hasFinance, true);
    assert.equal(popupCheck.hasSiteRemember, true);
    assert.equal(popupCheck.hasClearSite, true);
    assert.equal(popupCheck.hasScreenshot, true);
    assert.equal(popupCheck.hasReset, true);
    // When opened directly as a tab (chrome-extension://), restricted-page notice must appear cleanly without crashing
    assert.equal(popupCheck.noticeVisible, true, 'Expected friendly notice on chrome-extension:// tab');

    await popupPage.click('#btnStyleRedact');
    const storedStyle = await serviceWorker.evaluate(async () => {
      const r = await chrome.storage.local.get('yabl1chMaskerConfig');
      return r.yabl1chMaskerConfig?.maskStyle;
    });
    assert.equal(storedStyle, 'redact', 'Clicking "Чёрная плашка" in popup should persist maskStyle="redact"');
    console.log('[E2E] 7/7 Real extension popup UI & storage persistence verified');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log('[E2E] ALL 7 REAL CHROMIUM E2E SCENARIOS PASSED (0 console/page errors).');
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
