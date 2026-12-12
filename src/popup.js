/**
 * Yabl1ch Masker v1.1.0 — Popup Controller (MV3)
 * Uses async/await exclusively; manages mask style (blur / redact),
 * auto-detection toggles, per-site selector persistence, stop-words, pipette, and PNG screenshot.
 */

const STORAGE_KEY = 'yabl1chMaskerConfig';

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

const ui = {
  totalCount: document.getElementById('totalCount'),
  statusDot: document.getElementById('statusDot'),
  pageNotice: document.getElementById('pageNotice'),
  pageNoticeText: document.getElementById('pageNoticeText'),
  btnStyleBlur: document.getElementById('btnStyleBlur'),
  btnStyleRedact: document.getElementById('btnStyleRedact'),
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
  blurSliderWrap: document.getElementById('blurSliderWrap'),
  blurRange: document.getElementById('blurRange'),
  blurValue: document.getElementById('blurValue'),
  siteHostLabel: document.getElementById('siteHostLabel'),
  countSiteRules: document.getElementById('countSiteRules'),
  btnClearSite: document.getElementById('btnClearSite'),
  toggleSiteRemember: document.getElementById('toggleSiteRemember'),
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

function getHostnameLabel(url) {
  if (!url) {
    return 'Текущий домен';
  }
  try {
    const parsed = new URL(url);
    return parsed.hostname || 'local-file';
  } catch (err) {
    console.debug('[Yabl1ch Masker] URL parse fallback:', err?.message);
    return 'Текущий домен';
  }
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
      ui.statusMessage.textContent = '100% локально · Alt+Shift+M авто-маскировка';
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

function renderSiteState(siteRemember, siteRuleCount, hostname) {
  if (hostname) {
    ui.siteHostLabel.textContent = hostname;
    ui.siteHostLabel.title = hostname;
  }
  ui.toggleSiteRemember.checked = Boolean(siteRemember);
  const count = Number(siteRuleCount) || 0;
  setCounter(ui.countSiteRules, count);
  ui.btnClearSite.disabled = count === 0 && !siteRemember;
}

function renderConfig(config, pipetteActive = false) {
  const isRedact = config.maskStyle === 'redact';

  ui.btnStyleBlur.classList.toggle('is-active', !isRedact);
  ui.btnStyleBlur.setAttribute('aria-checked', String(!isRedact));
  ui.btnStyleRedact.classList.toggle('is-active', isRedact);
  ui.btnStyleRedact.setAttribute('aria-checked', String(isRedact));

  ui.toggleSecrets.checked = Boolean(config.secrets);
  ui.togglePii.checked = Boolean(config.pii);
  ui.btnFinance.classList.toggle('is-active', Boolean(config.finance));
  ui.btnFinance.setAttribute('aria-pressed', String(Boolean(config.finance)));

  ui.btnPipette.classList.toggle('is-active', Boolean(pipetteActive));
  ui.btnPipette.setAttribute('aria-pressed', String(Boolean(pipetteActive)));

  const blurPx = Number(config.blurPx) || 8;
  ui.blurRange.value = String(blurPx);
  ui.blurRange.disabled = isRedact;
  ui.blurSliderWrap.classList.toggle('is-dimmed', isRedact);
  ui.blurValue.textContent = isRedact ? 'Заливка' : `${blurPx} px`;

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
    maskStyle: stored.maskStyle === 'redact' ? 'redact' : 'blur',
  };
}

async function saveConfig(nextConfig) {
  currentConfig = {
    ...currentConfig,
    ...nextConfig,
    customWords: Array.isArray(nextConfig.customWords)
      ? nextConfig.customWords
      : currentConfig.customWords,
    maskStyle:
      nextConfig.maskStyle === 'redact'
        ? 'redact'
        : nextConfig.maskStyle === 'blur'
        ? 'blur'
        : currentConfig.maskStyle,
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

function applyResponseToUi(response, config = currentConfig) {
  if (!response || !response.ok) {
    return;
  }
  renderConfig(config, response.pipetteActive);
  renderCounts(response.counts);
  renderSiteState(response.siteRemember, response.siteRuleCount, response.hostname);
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
    applyResponseToUi(response, config);
  } catch (err) {
    console.error('[Yabl1ch Masker] Sync config error:', err);
    setStatus('Не удалось применить маски на этой вкладке', 'error');
  }
}

async function setStyle(maskStyle) {
  const updated = await saveConfig({ maskStyle });
  await syncConfigToPage(updated);
  setStatus(
    maskStyle === 'redact' ? 'Включена чёрная плашка' : 'Включён режим размытия',
    'success'
  );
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
  setStatus('Словарь стоп-слов обновлён', 'success');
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
    applyResponseToUi(response, currentConfig);
    if (response?.pipetteActive) {
      setStatus('Пипетка включена: клик по блоку, Ctrl+Z отмена', 'success');
    } else {
      setStatus('Режим пипетки выключен', 'default');
    }
  } catch (err) {
    console.error('[Yabl1ch Masker] Toggle pipette failed:', err);
    setStatus('Не удалось запустить пипетку', 'error');
  }
}

async function handleToggleSiteRemember() {
  if (!isPageInjectable || !currentTab) {
    ui.toggleSiteRemember.checked = false;
    setStatus('Правила сайта недоступны на служебных страницах', 'error');
    return;
  }
  try {
    await ensureInjected(currentTab.id);
    const response = await chrome.tabs.sendMessage(currentTab.id, {
      type: 'YM_SET_SITE_REMEMBER',
      enabled: ui.toggleSiteRemember.checked,
    });
    applyResponseToUi(response, currentConfig);
    setStatus(
      ui.toggleSiteRemember.checked
        ? 'Скрытые блоки запомнены для этого сайта'
        : 'Автоприменение для сайта выключено',
      'success'
    );
  } catch (err) {
    console.error('[Yabl1ch Masker] Toggle site remember failed:', err);
    setStatus('Не удалось сохранить правила сайта', 'error');
  }
}

async function handleClearSiteRules() {
  if (!isPageInjectable || !currentTab) {
    return;
  }
  try {
    await ensureInjected(currentTab.id);
    const response = await chrome.tabs.sendMessage(currentTab.id, {
      type: 'YM_CLEAR_SITE_RULES',
    });
    applyResponseToUi(response, currentConfig);
    setStatus('Правила для этого сайта очищены', 'success');
  } catch (err) {
    console.error('[Yabl1ch Masker] Clear site rules failed:', err);
    setStatus('Не удалось очистить правила сайта', 'error');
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
        renderSiteState(response.siteRemember, response.siteRuleCount, response.hostname);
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
  ui.btnStyleBlur.addEventListener('click', () => setStyle('blur'));
  ui.btnStyleRedact.addEventListener('click', () => setStyle('redact'));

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

  ui.toggleSiteRemember.addEventListener('change', handleToggleSiteRemember);
  ui.btnClearSite.addEventListener('click', handleClearSiteRules);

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
  renderSiteState(false, 0, 'Текущий домен');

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
        'На служебных страницах браузера (chrome://, edge://, Web Store) маскировка недоступна.';
      renderCounts({});
      renderSiteState(false, 0, 'Служебная вкладка');
      return;
    }

    renderSiteState(false, 0, getHostnameLabel(currentTab.url));
    await ensureInjected(currentTab.id);
    const response = await chrome.tabs.sendMessage(currentTab.id, {
      type: 'YM_APPLY_CONFIG',
      config: currentConfig,
    });

    applyResponseToUi(response, currentConfig);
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
