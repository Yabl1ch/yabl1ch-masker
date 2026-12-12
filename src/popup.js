/**
 * Yabl1ch Masker — Popup Controller (MV3)
 * Uses async/await exclusively; persists config in chrome.storage.local
 * and synchronizes live with the active tab's content script.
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

const ui = {
  totalCount: document.getElementById('totalCount'),
  statusDot: document.getElementById('statusDot'),
  pageNotice: document.getElementById('pageNotice'),
  pageNoticeText: document.getElementById('pageNoticeText'),
  btnPipette: document.getElementById('btnPipette'),
  btnFinance: document.getElementById('btnFinance'),
  countManual: document.getElementById('countManual'),
  countFinance: document.getElementById('countFinance'),
  countSecrets: document.getElementById('countSecrets'),
  countPii: document.getElementById('countPii'),
  countCustom: document.getElementById('countCustom'),
  autoStateTag: document.getElementById('autoStateTag'),
  toggleSecrets: document.getElementById('toggleSecrets'),
  togglePii: document.getElementById('togglePii'),
  blurRange: document.getElementById('blurRange'),
  blurValue: document.getElementById('blurValue'),
  wordForm: document.getElementById('wordForm'),
  wordInput: document.getElementById('wordInput'),
  wordChips: document.getElementById('wordChips'),
  btnScreenshot: document.getElementById('btnScreenshot'),
  btnReset: document.getElementById('btnReset'),
  statusMessage: document.getElementById('statusMessage'),
  footer: document.querySelector('.ym-footer'),
};

let currentTab = null;
let currentConfig = { ...DEFAULT_CONFIG };
let isPageInjectable = false;
let statusResetTimer = null;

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

function setStatus(text, tone = 'default') {
  ui.statusMessage.textContent = text;
  ui.footer.classList.remove('is-success', 'is-error');
  if (tone === 'success') {
    ui.footer.classList.add('is-success');
  } else if (tone === 'error') {
    ui.footer.classList.add('is-error');
  }

  if (statusResetTimer) {
    clearTimeout(statusResetTimer);
    statusResetTimer = null;
  }
  if (tone !== 'default') {
    statusResetTimer = setTimeout(() => {
      ui.statusMessage.textContent = '100% локально · без облаков и телеметрии';
      ui.footer.classList.remove('is-success', 'is-error');
    }, 3200);
  }
}

function setCounter(el, value) {
  const num = Number(value) || 0;
  el.textContent = String(num);
  el.classList.toggle('has-hits', num > 0);
}

function renderCounts(counts = {}) {
  const total = Number(counts.total) || 0;
  ui.totalCount.textContent = String(total);
  ui.statusDot.classList.toggle('is-idle', total === 0);

  setCounter(ui.countSecrets, counts.secrets);
  setCounter(ui.countPii, counts.pii);
  setCounter(ui.countFinance, counts.finance);
  setCounter(ui.countCustom, counts.custom);
  setCounter(ui.countManual, counts.manual);
}

function renderConfig(config, pipetteActive = false) {
  ui.toggleSecrets.checked = Boolean(config.secrets);
  ui.togglePii.checked = Boolean(config.pii);
  ui.btnFinance.classList.toggle('is-active', Boolean(config.finance));
  ui.btnFinance.setAttribute('aria-pressed', String(Boolean(config.finance)));

  ui.btnPipette.classList.toggle('is-active', Boolean(pipetteActive));
  ui.btnPipette.setAttribute('aria-pressed', String(Boolean(pipetteActive)));

  const blurPx = Number(config.blurPx) || 8;
  ui.blurRange.value = String(blurPx);
  ui.blurValue.textContent = `${blurPx} px`;

  const anyAutoOn =
    Boolean(config.enabled) &&
    (Boolean(config.secrets) ||
      Boolean(config.pii) ||
      Boolean(config.finance) ||
      (Array.isArray(config.customWords) && config.customWords.length > 0));

  ui.autoStateTag.textContent = anyAutoOn ? 'АКТИВНА' : 'ПАУЗА';
  ui.autoStateTag.classList.toggle('is-off', !anyAutoOn);

  renderWordChips(config.customWords || []);
}

function renderWordChips(words) {
  ui.wordChips.replaceChildren();
  for (const word of words) {
    const chip = document.createElement('span');
    chip.className = 'ym-chip';

    const label = document.createElement('span');
    label.className = 'ym-chip-text';
    label.textContent = word;
    label.title = word;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'ym-chip-remove';
    removeBtn.setAttribute('aria-label', `Удалить стоп-слово ${word}`);
    removeBtn.innerHTML =
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
    removeBtn.addEventListener('click', async () => {
      await removeCustomWord(word);
    });

    chip.append(label, removeBtn);
    ui.wordChips.appendChild(chip);
  }
}

async function loadStoredConfig() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return { ...DEFAULT_CONFIG };
  }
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

async function saveConfig(nextConfig) {
  currentConfig = {
    ...currentConfig,
    ...nextConfig,
    customWords: Array.isArray(nextConfig.customWords)
      ? nextConfig.customWords
      : currentConfig.customWords,
  };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [STORAGE_KEY]: currentConfig });
  }
  return currentConfig;
}

async function ensureInjected(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'YM_PING' });
    if (ping && ping.ok) {
      return true;
    }
  } catch (err) {
    console.debug('[Yabl1ch Masker] Popup injecting content script:', err?.message);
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

async function syncConfigToPage(config) {
  if (!isPageInjectable || !currentTab) {
    renderConfig(config, false);
    return;
  }
  try {
    await ensureInjected(currentTab.id);
    const response = await chrome.tabs.sendMessage(currentTab.id, {
      type: 'YM_APPLY_CONFIG',
      config,
    });
    if (response && response.ok) {
      renderConfig(config, response.pipetteActive);
      renderCounts(response.counts);
    }
  } catch (err) {
    console.error('[Yabl1ch Masker] Sync config error:', err);
    setStatus('Не удалось применить маски на этой вкладке', 'error');
  }
}

async function addCustomWord(rawInput) {
  const parts = String(rawInput)
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  if (parts.length === 0) {
    setStatus('Введите слово от 2 символов', 'error');
    return;
  }

  const existingLower = new Set(currentConfig.customWords.map((w) => w.toLowerCase()));
  const nextWords = [...currentConfig.customWords];
  for (const part of parts) {
    if (!existingLower.has(part.toLowerCase())) {
      nextWords.push(part);
      existingLower.add(part.toLowerCase());
    }
  }

  const updated = await saveConfig({ enabled: true, customWords: nextWords });
  ui.wordInput.value = '';
  await syncConfigToPage(updated);
  setStatus('Словарь обновлён', 'success');
}

async function removeCustomWord(word) {
  const nextWords = currentConfig.customWords.filter((w) => w !== word);
  const updated = await saveConfig({ customWords: nextWords });
  await syncConfigToPage(updated);
}

async function handleTogglePipette() {
  if (!isPageInjectable || !currentTab) {
    setStatus('Пипетка недоступна на этой странице', 'error');
    return;
  }
  try {
    await ensureInjected(currentTab.id);
    const response = await chrome.tabs.sendMessage(currentTab.id, {
      type: 'YM_TOGGLE_PIPETTE',
      config: currentConfig,
    });
    if (response && response.ok) {
      renderConfig(currentConfig, response.pipetteActive);
      renderCounts(response.counts);
      if (response.pipetteActive) {
        setStatus('Пипетка включена — кликните по нужному блоку', 'success');
      } else {
        setStatus('Режим пипетки выключен', 'default');
      }
    }
  } catch (err) {
    console.error('[Yabl1ch Masker] Toggle pipette failed:', err);
    setStatus('Не удалось запустить пипетку', 'error');
  }
}

async function handleScreenshot() {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    setStatus('Скриншот доступен в расширении Chrome', 'error');
    return;
  }
  ui.btnScreenshot.disabled = true;
  setStatus('Сохраняем чистый скриншот...', 'default');
  try {
    const response = await chrome.runtime.sendMessage({ type: 'YM_CAPTURE_SCREENSHOT' });
    if (response && response.ok) {
      setStatus(`Скриншот сохранён: ${response.filename}`, 'success');
    } else {
      setStatus(response?.error || 'Ошибка при создании скриншота', 'error');
    }
  } catch (err) {
    console.error('[Yabl1ch Masker] Screenshot failed:', err);
    setStatus('Не удалось снять скриншот', 'error');
  } finally {
    ui.btnScreenshot.disabled = false;
  }
}

async function handleResetAll() {
  const cleared = await saveConfig({
    enabled: false,
    secrets: false,
    pii: false,
    finance: false,
    customWords: [],
  });

  if (isPageInjectable && currentTab) {
    try {
      await ensureInjected(currentTab.id);
      const response = await chrome.tabs.sendMessage(currentTab.id, {
        type: 'YM_RESET_ALL',
      });
      if (response && response.ok) {
        renderCounts(response.counts);
      }
    } catch (err) {
      console.error('[Yabl1ch Masker] Reset page error:', err);
    }
  } else {
    renderCounts({});
  }

  renderConfig(cleared, false);
  setStatus('Все маски сняты, страница восстановлена', 'success');
}

function bindEvents() {
  ui.toggleSecrets.addEventListener('change', async () => {
    const updated = await saveConfig({
      enabled: true,
      secrets: ui.toggleSecrets.checked,
    });
    await syncConfigToPage(updated);
  });

  ui.togglePii.addEventListener('change', async () => {
    const updated = await saveConfig({
      enabled: true,
      pii: ui.togglePii.checked,
    });
    await syncConfigToPage(updated);
  });

  ui.btnFinance.addEventListener('click', async () => {
    const nextFinance = !currentConfig.finance;
    const updated = await saveConfig({
      enabled: true,
      finance: nextFinance,
    });
    await syncConfigToPage(updated);
    setStatus(nextFinance ? 'Финансовые суммы скрыты' : 'Показ финансов возвращён', 'success');
  });

  ui.blurRange.addEventListener('input', () => {
    ui.blurValue.textContent = `${ui.blurRange.value} px`;
  });

  ui.blurRange.addEventListener('change', async () => {
    const updated = await saveConfig({
      blurPx: Number(ui.blurRange.value) || 8,
    });
    await syncConfigToPage(updated);
  });

  ui.wordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    await addCustomWord(ui.wordInput.value);
  });

  ui.btnPipette.addEventListener('click', handleTogglePipette);
  ui.btnScreenshot.addEventListener('click', handleScreenshot);
  ui.btnReset.addEventListener('click', handleResetAll);
}

async function initPopup() {
  bindEvents();
  currentConfig = await loadStoredConfig();
  renderConfig(currentConfig, false);

  // Allow demo screenshot harness to hydrate realistic preview state outside Chrome extension runtime
  if (typeof globalThis.__YM_DEMO_STATE__ === 'object' && globalThis.__YM_DEMO_STATE__) {
    const demo = globalThis.__YM_DEMO_STATE__;
    renderConfig(demo.config || currentConfig, Boolean(demo.pipetteActive));
    renderCounts(demo.counts || {});
    return;
  }

  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    return;
  }

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tab || null;
    isPageInjectable = Boolean(currentTab && isInjectableUrl(currentTab.url));

    if (!isPageInjectable) {
      ui.pageNotice.hidden = false;
      ui.pageNoticeText.textContent =
        'На служебных страницах браузера авто-маскировка недоступна. Откройте любой сайт.';
      renderCounts({});
      return;
    }

    await ensureInjected(currentTab.id);
    const response = await chrome.tabs.sendMessage(currentTab.id, {
      type: 'YM_APPLY_CONFIG',
      config: currentConfig,
    });

    if (response && response.ok) {
      renderConfig(currentConfig, response.pipetteActive);
      renderCounts(response.counts);
    }
  } catch (err) {
    console.error('[Yabl1ch Masker] Popup initialization failed:', err);
    ui.pageNotice.hidden = false;
    ui.pageNoticeText.textContent =
      'Не удалось подключиться к вкладке. Попробуйте обновить страницу.';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initPopup().catch((err) => {
    console.error('[Yabl1ch Masker] Unhandled popup error:', err);
  });
});
