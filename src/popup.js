/**
 * Yabl1ch Masker v1.3.0 — Popup Controller (MV3)
 * Controls passive Stream Mode, 6 auto-masking toggles (finance, contacts, cards, secrets, inputs, media),
 * per-domain pause, mask style (blur / redact), per-site saved blocks, custom words, pipette, and PNG screenshot.
 */

(function initYabl1chMaskerPopup() {
  const STORAGE_KEY = 'yabl1chMaskerConfig';
  const detectors = globalThis.Yabl1chDetectors;

  const DEFAULT_CONFIG = detectors
    ? detectors.DEFAULT_CONFIG
    : Object.freeze({
        streamMode: true,
        enabled: true,
        finance: true,
        contacts: true,
        cards: true,
        secrets: true,
        inputs: false,
        media: false,
        customWords: [],
        pausedDomains: [],
        blurPx: 8,
        maskStyle: 'blur',
      });

  const RESTRICTED_PREFIXES = [
    'chrome://',
    'chrome-extension://',
    'edge://',
    'brave://',
    'about:',
    'devtools://',
    'view-source:',
    'https://chrome.google.com/webstore',
    'https://chromewebstore.google.com',
  ];

  const CATEGORY_KEYS = ['finance', 'contacts', 'cards', 'secrets', 'inputs', 'media'];

  const ui = {
    totalCount: document.getElementById('totalCount'),
    statusDot: document.getElementById('statusDot'),
    pageNotice: document.getElementById('pageNotice'),
    pageNoticeText: document.getElementById('pageNoticeText'),
    streamCard: document.getElementById('streamCard'),
    streamDesc: document.getElementById('streamDesc'),
    streamTag: document.getElementById('streamTag'),
    toggleStreamMode: document.getElementById('toggleStreamMode'),
    btnStyleBlur: document.getElementById('btnStyleBlur'),
    btnStyleRedact: document.getElementById('btnStyleRedact'),
    btnPipette: document.getElementById('btnPipette'),
    countManual: document.getElementById('countManual'),
    autoStateTag: document.getElementById('autoStateTag'),
    toggles: {
      finance: document.getElementById('toggleFinance'),
      contacts: document.getElementById('toggleContacts'),
      cards: document.getElementById('toggleCards'),
      secrets: document.getElementById('toggleSecrets'),
      inputs: document.getElementById('toggleInputs'),
      media: document.getElementById('toggleMedia'),
    },
    counters: {
      finance: document.getElementById('countFinance'),
      contacts: document.getElementById('countContacts'),
      cards: document.getElementById('countCards'),
      secrets: document.getElementById('countSecrets'),
      inputs: document.getElementById('countInputs'),
      media: document.getElementById('countMedia'),
      custom: document.getElementById('countCustom'),
    },
    blurSliderWrap: document.getElementById('blurSliderWrap'),
    blurRange: document.getElementById('blurRange'),
    blurValue: document.getElementById('blurValue'),
    siteHostLabel: document.getElementById('siteHostLabel'),
    toggleSitePause: document.getElementById('toggleSitePause'),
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
  let currentHostname = '';
  let currentConfig = { ...DEFAULT_CONFIG, customWords: [], pausedDomains: [] };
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

  function getHostnameFromUrl(url) {
    if (!url) {
      return '';
    }
    try {
      const parsed = new URL(url);
      return (parsed.hostname || 'local-file').toLowerCase();
    } catch (err) {
      console.debug('[Yabl1ch Masker] URL parse fallback:', err?.message);
      return '';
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
        ui.statusMessage.textContent = '100% локально · без облаков и сбора данных';
        ui.footer.classList.remove('is-success', 'is-error');
      }, 3200);
    }
  }

  function setCounter(el, value) {
    if (!el) return;
    const num = Number(value) || 0;
    el.textContent = String(num);
    el.classList.toggle('has-hits', num > 0);
  }

  function isCurrentHostPaused() {
    if (!currentHostname || !detectors) {
      return false;
    }
    return detectors.isDomainPaused(currentHostname, currentConfig.pausedDomains);
  }

  function renderCounts(counts = {}) {
    const total = Number(counts.total) || 0;
    ui.totalCount.textContent = String(total);
    const streamOn = Boolean(currentConfig.streamMode) && !isCurrentHostPaused();
    ui.statusDot.classList.toggle('is-idle', total === 0 && !streamOn);

    for (const key of CATEGORY_KEYS) {
      setCounter(ui.counters[key], counts[key]);
    }
    setCounter(ui.counters.custom, counts.custom);
    setCounter(ui.countManual, counts.manual);
  }

  function renderSiteState(siteRemember, siteRuleCount, hostname) {
    if (hostname) {
      currentHostname = hostname;
      ui.siteHostLabel.textContent = hostname;
      ui.siteHostLabel.title = hostname;
    }
    ui.toggleSitePause.checked = isCurrentHostPaused();
    ui.toggleSitePause.disabled = !isPageInjectable;

    ui.toggleSiteRemember.checked = Boolean(siteRemember);
    ui.toggleSiteRemember.disabled = !isPageInjectable;

    const count = Number(siteRuleCount) || 0;
    setCounter(ui.countSiteRules, count);
    ui.btnClearSite.disabled = !isPageInjectable || (count === 0 && !siteRemember);
  }

  function renderConfig(config, pipetteActive = false) {
    const isRedact = config.maskStyle === 'redact';
    const streamOn = Boolean(config.streamMode);
    const sitePaused = isCurrentHostPaused();

    ui.toggleStreamMode.checked = streamOn;
    ui.streamCard.classList.toggle('is-on', streamOn && !sitePaused);
    ui.streamCard.classList.toggle('is-paused', streamOn && sitePaused);

    if (streamOn && sitePaused) {
      ui.streamTag.textContent = 'ПАУЗА';
      ui.streamTag.className = 'ym-pill-tag is-warn';
      ui.streamDesc.textContent = 'На этом сайте защита на паузе';
    } else if (streamOn) {
      ui.streamTag.textContent = 'ВКЛ';
      ui.streamTag.className = 'ym-pill-tag';
      ui.streamDesc.textContent = 'Защита сама работает на всех сайтах';
    } else {
      ui.streamTag.textContent = 'РУЧНОЙ';
      ui.streamTag.className = 'ym-pill-tag is-off';
      ui.streamDesc.textContent = 'Включается только по клику или хоткею';
    }

    ui.btnStyleBlur.classList.toggle('is-active', !isRedact);
    ui.btnStyleBlur.setAttribute('aria-checked', String(!isRedact));
    ui.btnStyleRedact.classList.toggle('is-active', isRedact);
    ui.btnStyleRedact.setAttribute('aria-checked', String(isRedact));

    ui.btnPipette.classList.toggle('is-active', Boolean(pipetteActive));
    ui.btnPipette.setAttribute('aria-pressed', String(Boolean(pipetteActive)));

    let anyCategoryOn = false;
    for (const key of CATEGORY_KEYS) {
      const btn = ui.toggles[key];
      const active = Boolean(config[key]);
      if (active) anyCategoryOn = true;
      if (btn) {
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-checked', String(active));
      }
    }

    const blurPx = Number(config.blurPx) || 8;
    ui.blurRange.value = String(blurPx);
    ui.blurRange.disabled = isRedact;
    ui.blurSliderWrap.classList.toggle('is-dimmed', isRedact);
    ui.blurValue.textContent = isRedact ? 'Заливка' : `${blurPx} px`;

    const hasCustomWords = Array.isArray(config.customWords) && config.customWords.length > 0;
    const anyAutoOn =
      !sitePaused && Boolean(config.enabled || config.streamMode) && (anyCategoryOn || hasCustomWords);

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
      removeBtn.setAttribute('aria-label', `Удалить слово ${word}`);
      removeBtn.innerHTML =
        '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
      removeBtn.addEventListener('click', async () => {
        await removeCustomWord(word);
      });

      chip.append(label, removeBtn);
      ui.wordChips.appendChild(chip);
    }
  }

  async function loadStoredConfig() {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) {
      return detectors ? detectors.migrateConfig(null) : { ...DEFAULT_CONFIG };
    }
    const result = await chrome.storage.local.get(STORAGE_KEY);
    return detectors ? detectors.migrateConfig(result[STORAGE_KEY]) : { ...DEFAULT_CONFIG, ...(result[STORAGE_KEY] || {}) };
  }

  async function saveConfig(patch) {
    const merged = { ...currentConfig, ...patch };
    currentConfig = detectors ? detectors.migrateConfig(merged) : merged;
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
    if (response.hostname) {
      currentHostname = response.hostname;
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

  async function handleToggleStreamMode() {
    const nextStream = ui.toggleStreamMode.checked;
    const updated = await saveConfig({
      streamMode: nextStream,
      enabled: nextStream,
    });

    if (typeof chrome !== 'undefined' && chrome.action?.setBadgeText) {
      try {
        await chrome.action.setBadgeText({ text: nextStream ? 'ON' : '' });
      } catch (err) {
        console.debug('[Yabl1ch Masker] Global badge update skipped:', err?.message);
      }
    }

    await syncConfigToPage(updated);
    setStatus(
      nextStream
        ? 'Стриминг-мод включён на всех сайтах'
        : 'Стриминг-мод выключен, переход в ручной режим',
      'success'
    );
  }

  async function handleToggleCategory(key) {
    const nextValue = !Boolean(currentConfig[key]);
    const updated = await saveConfig({
      enabled: true,
      [key]: nextValue,
    });
    await syncConfigToPage(updated);
  }

  async function handleToggleSitePause() {
    if (!isPageInjectable || !currentHostname || !detectors) {
      ui.toggleSitePause.checked = false;
      return;
    }
    const shouldPause = ui.toggleSitePause.checked;
    const nextPaused = detectors.setDomainPaused(
      currentHostname,
      currentConfig.pausedDomains,
      shouldPause
    );
    const updated = await saveConfig({ pausedDomains: nextPaused });
    await syncConfigToPage({
      ...updated,
      enabled: !shouldPause && updated.streamMode,
    });
    setStatus(
      shouldPause
        ? `Пауза включена для ${currentHostname}`
        : `Защита возобновлена для ${currentHostname}`,
      'success'
    );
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
    setStatus('Список своих слов обновлён', 'success');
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
      setStatus('Сохранение недоступно на служебных страницах', 'error');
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
      setStatus('Сохранённые блоки для этого сайта очищены', 'success');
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
      streamMode: false,
      enabled: false,
      finance: false,
      contacts: false,
      cards: false,
      secrets: false,
      inputs: false,
      media: false,
      customWords: [],
    });

    if (typeof chrome !== 'undefined' && chrome.action?.setBadgeText) {
      try {
        await chrome.action.setBadgeText({ text: '' });
      } catch (err) {
        console.debug('[Yabl1ch Masker] Badge clear skipped:', err?.message);
      }
    }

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
    ui.toggleStreamMode.addEventListener('change', handleToggleStreamMode);
    ui.toggleSitePause.addEventListener('change', handleToggleSitePause);
    ui.btnStyleBlur.addEventListener('click', () => setStyle('blur'));
    ui.btnStyleRedact.addEventListener('click', () => setStyle('redact'));

    for (const key of CATEGORY_KEYS) {
      const btn = ui.toggles[key];
      if (btn) {
        btn.addEventListener('click', () => handleToggleCategory(key));
      }
    }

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
    renderSiteState(false, 0, 'Текущий сайт');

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
          'На служебных страницах браузера маскировка недоступна.';
        renderCounts({});
        renderSiteState(false, 0, 'Служебная вкладка');
        return;
      }

      currentHostname = getHostnameFromUrl(currentTab.url);
      renderSiteState(false, 0, currentHostname);
      await ensureInjected(currentTab.id);

      const stateRes = await chrome.tabs.sendMessage(currentTab.id, { type: 'YM_GET_STATE' });
      if (stateRes && stateRes.ok) {
        applyResponseToUi(stateRes, currentConfig);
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
})();
