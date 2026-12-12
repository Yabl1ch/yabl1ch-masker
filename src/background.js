/**
 * Yabl1ch Masker — Manifest V3 Service Worker
 * Stateless architecture: all persisted preferences live in chrome.storage.local.
 */

const STORAGE_KEY = 'yabl1chMaskerConfig';

const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  secrets: true,
  pii: true,
  finance: false,
  customWords: [],
  blurPx: 8,
});

function isInjectableUrl(url) {
  if (typeof url !== 'string' || url.length === 0) {
    return false;
  }
  return (
    url.startsWith('http://') ||
    url.startsWith('https://') ||
    url.startsWith('file://')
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
  };
}

async function updateTabBadge(tabId, totalCount) {
  if (typeof tabId !== 'number') {
    return;
  }
  const text = totalCount > 0 ? String(totalCount > 999 ? '999+' : totalCount) : '';
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#22C55E' });
    await chrome.action.setBadgeTextColor({ tabId, color: '#052014' });
    await chrome.action.setBadgeText({ tabId, text });
  } catch (err) {
    console.warn('[Yabl1ch Masker] Failed to update badge:', err);
  }
}

async function ensureContentScript(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'YM_PING' });
    if (ping && ping.ok) {
      return true;
    }
  } catch (err) {
    // Content script is not injected yet in this tab — inject it cleanly below.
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
      console.warn('[Yabl1ch Masker] Prepare screenshot notice:', err);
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
        console.warn('[Yabl1ch Masker] Restore after screenshot notice:', err);
      }
    }
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    const existing = await chrome.storage.local.get(STORAGE_KEY);
    if (!existing[STORAGE_KEY]) {
      await chrome.storage.local.set({ [STORAGE_KEY]: DEFAULT_CONFIG });
    }
    await chrome.action.setBadgeBackgroundColor({ color: '#22C55E' });
    await chrome.action.setBadgeTextColor({ color: '#052014' });
  } catch (err) {
    console.error('[Yabl1ch Masker] onInstalled setup error:', details.reason, err);
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-pipette') {
    return;
  }
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || typeof tab.id !== 'number' || !isInjectableUrl(tab.url)) {
      console.warn('[Yabl1ch Masker] Pipette shortcut skipped on restricted page.');
      return;
    }
    await ensureContentScript(tab.id);
    const config = await getStoredConfig();
    const state = await chrome.tabs.sendMessage(tab.id, {
      type: 'YM_TOGGLE_PIPETTE',
      config,
    });
    if (state && state.counts) {
      await updateTabBadge(tab.id, state.counts.total);
    }
  } catch (err) {
    console.error('[Yabl1ch Masker] Pipette command failed:', err);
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
