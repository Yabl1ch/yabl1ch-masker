/**
 * Yabl1ch Masker v1.1.0 — Manifest V3 Service Worker
 * Stateless architecture: all persisted preferences & per-site rules live in chrome.storage.local.
 * Handles context menu, hotkeys (Alt+Shift+B, Alt+Shift+M), toolbar badge, and clean PNG screenshot.
 */

const STORAGE_KEY = 'yabl1chMaskerConfig';
const SITE_RULES_KEY = 'yabl1chMaskerSiteRules';
const CONTEXT_MENU_ID = 'ym-mask-element';

const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  secrets: true,
  pii: true,
  finance: false,
  customWords: [],
  blurPx: 8,
  maskStyle: 'blur',
});

const RESTRICTED_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'about:',
  'devtools://',
  'view-source:',
  'https://chrome.google.com/webstore',
  'https://chromewebstore.google.com',
];

function isInjectableUrl(url) {
  if (typeof url !== 'string' || url.length === 0) {
    return false;
  }
  const lower = url.toLowerCase();
  for (const prefix of RESTRICTED_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return false;
    }
  }
  return (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('file://')
  );
}

async function getStoredConfig() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const stored = result[STORAGE_KEY];
  if (!stored || typeof stored !== 'object') {
    return { ...DEFAULT_CONFIG };
  }
  return {
    ...DEFAULT_CONFIG,
    ...stored,
    customWords: Array.isArray(stored.customWords) ? stored.customWords : [],
    maskStyle: stored.maskStyle === 'redact' ? 'redact' : 'blur',
  };
}

async function saveStoredConfig(nextConfig) {
  const merged = {
    ...DEFAULT_CONFIG,
    ...nextConfig,
    customWords: Array.isArray(nextConfig.customWords) ? nextConfig.customWords : [],
    maskStyle: nextConfig.maskStyle === 'redact' ? 'redact' : 'blur',
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: merged });
  return merged;
}

async function updateTabBadge(tabId, totalCount) {
  if (typeof tabId !== 'number') {
    return;
  }
  const count = Number(totalCount) || 0;
  const text = count > 0 ? String(count > 999 ? '999+' : count) : '';
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#22C55E' });
    await chrome.action.setBadgeTextColor({ tabId, color: '#052014' });
    await chrome.action.setBadgeText({ tabId, text });
  } catch (err) {
    console.warn('[Yabl1ch Masker] Failed to update badge:', err?.message || err);
  }
}

async function ensureContentScript(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'YM_PING' });
    if (ping && ping.ok) {
      return true;
    }
  } catch (err) {
    console.debug('[Yabl1ch Masker] Injecting content script into tab', tabId, err?.message);
  }

  await chrome.scripting.insertCSS({
    target: { tabId },
    files: ['src/content.css'],
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['src/detectors.js', 'src/content.js'],
  });
  return true;
}

function setupContextMenu() {
  chrome.contextMenus.removeAll(() => {
    if (chrome.runtime.lastError) {
      console.warn('[Yabl1ch Masker] contextMenus.removeAll warning:', chrome.runtime.lastError.message);
    }
    chrome.contextMenus.create(
      {
        id: CONTEXT_MENU_ID,
        title: 'Скрыть этот элемент (Yabl1ch Masker)',
        contexts: ['all'],
      },
      () => {
        if (chrome.runtime.lastError) {
          console.warn('[Yabl1ch Masker] contextMenus.create warning:', chrome.runtime.lastError.message);
        }
      }
    );
  });
}

function buildScreenshotFilename() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `yabl1ch-masker-${stamp}.png`;
}

async function captureCleanScreenshot(tab) {
  if (!tab || typeof tab.id !== 'number') {
    throw new Error('Активная вкладка не найдена.');
  }

  const canMessageTab = isInjectableUrl(tab.url);
  if (canMessageTab) {
    try {
      await ensureContentScript(tab.id);
      await chrome.tabs.sendMessage(tab.id, { type: 'YM_PREPARE_SCREENSHOT' });
    } catch (err) {
      console.warn('[Yabl1ch Masker] Prepare screenshot notice:', err?.message || err);
    }
  }

  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: 'png',
    });
    const filename = buildScreenshotFilename();
    const downloadId = await chrome.downloads.download({
      url: dataUrl,
      filename,
      saveAs: false,
    });
    return { ok: true, filename, downloadId };
  } finally {
    if (canMessageTab) {
      try {
        await chrome.tabs.sendMessage(tab.id, { type: 'YM_RESTORE_AFTER_SCREENSHOT' });
      } catch (err) {
        console.warn('[Yabl1ch Masker] Restore after screenshot notice:', err?.message || err);
      }
    }
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    const existing = await chrome.storage.local.get([STORAGE_KEY, SITE_RULES_KEY]);
    if (!existing[STORAGE_KEY]) {
      await chrome.storage.local.set({ [STORAGE_KEY]: DEFAULT_CONFIG });
    } else {
      await saveStoredConfig(existing[STORAGE_KEY]);
    }
    if (!existing[SITE_RULES_KEY]) {
      await chrome.storage.local.set({ [SITE_RULES_KEY]: {} });
    }
    await chrome.action.setBadgeBackgroundColor({ color: '#22C55E' });
    await chrome.action.setBadgeTextColor({ color: '#052014' });
    setupContextMenu();
  } catch (err) {
    console.error('[Yabl1ch Masker] onInstalled setup error:', details.reason, err);
  }
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenu();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID) {
    return;
  }
  if (!tab || typeof tab.id !== 'number' || !isInjectableUrl(tab.url)) {
    console.warn('[Yabl1ch Masker] Context menu skipped on restricted page.');
    return;
  }
  try {
    await ensureContentScript(tab.id);
    const config = await getStoredConfig();
    const response = await chrome.tabs.sendMessage(tab.id, {
      type: 'YM_MASK_CONTEXT_TARGET',
      config,
    });
    if (response && response.counts) {
      await updateTabBadge(tab.id, response.counts.total);
    }
  } catch (err) {
    console.error('[Yabl1ch Masker] Context menu action failed:', err);
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || typeof tab.id !== 'number' || !isInjectableUrl(tab.url)) {
      console.warn('[Yabl1ch Masker] Shortcut skipped on restricted page:', command);
      return;
    }

    await ensureContentScript(tab.id);
    const config = await getStoredConfig();

    if (command === 'toggle-pipette') {
      const state = await chrome.tabs.sendMessage(tab.id, {
        type: 'YM_TOGGLE_PIPETTE',
        config,
      });
      if (state && state.counts) {
        await updateTabBadge(tab.id, state.counts.total);
      }
      return;
    }

    if (command === 'toggle-auto-mask') {
      const nextEnabled = !config.enabled;
      const updated = await saveStoredConfig({
        ...config,
        enabled: nextEnabled,
        secrets: nextEnabled ? (config.secrets || true) : config.secrets,
        pii: nextEnabled ? (config.pii || true) : config.pii,
      });
      const state = await chrome.tabs.sendMessage(tab.id, {
        type: 'YM_APPLY_CONFIG',
        config: updated,
        toast: nextEnabled ? 'Авто-маскировка включена' : 'Авто-маскировка на паузе',
      });
      if (state && state.counts) {
        await updateTabBadge(tab.id, state.counts.total);
      }
    }
  } catch (err) {
    console.error('[Yabl1ch Masker] Command execution failed:', command, err);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') {
    return false;
  }

  if (message.type === 'YM_UPDATE_BADGE') {
    (async () => {
      try {
        const tabId = typeof message.tabId === 'number' ? message.tabId : sender.tab?.id;
        await updateTabBadge(tabId, Number(message.total) || 0);
        sendResponse({ ok: true });
      } catch (err) {
        console.error('[Yabl1ch Masker] Badge message error:', err);
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'YM_CAPTURE_SCREENSHOT') {
    (async () => {
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const result = await captureCleanScreenshot(activeTab);
        sendResponse(result);
      } catch (err) {
        console.error('[Yabl1ch Masker] Screenshot capture failed:', err);
        sendResponse({ ok: false, error: err.message || 'Не удалось снять скриншот.' });
      }
    })();
    return true;
  }

  return false;
});
