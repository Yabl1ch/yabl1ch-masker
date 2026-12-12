/**
 * Yabl1ch Masker v1.3.0 — Content Script
 * Passive Stream Mode across all tabs + instant cross-tab chrome.storage.onChanged sync,
 * 6 independent auto-masking toggles (finance, contacts, cards, secrets, inputs, media),
 * SPA navigation tracking, lossless DOM restoration, Dual style (blur / redact),
 * Click-to-Blur pipette with Ctrl+Z undo, Context menu, per-site rules & per-domain pause.
 */

(function initYabl1chMaskerContent() {
  if (globalThis.__YABL1CH_MASKER_LOADED__) {
    return;
  }
  globalThis.__YABL1CH_MASKER_LOADED__ = true;

  const detectors = globalThis.Yabl1chDetectors;
  if (!detectors) {
    console.error('[Yabl1ch Masker] Detector engine is not loaded.');
    return;
  }

  const STORAGE_KEY = 'yabl1chMaskerConfig';
  const SITE_RULES_KEY = 'yabl1chMaskerSiteRules';

  const FORBIDDEN_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'IFRAME',
    'OBJECT',
    'EMBED',
    'SVG',
    'CANVAS',
    'TEXTAREA',
    'INPUT',
    'SELECT',
    'OPTION',
    'HEAD',
    'TITLE',
    'META',
    'LINK',
  ]);

  const MASKABLE_INPUT_TYPES = new Set([
    '',
    'text',
    'email',
    'tel',
    'search',
    'url',
    'number',
  ]);

  const state = {
    config: {
      ...detectors.DEFAULT_CONFIG,
      enabled: false,
      customWords: [],
      pausedDomains: [],
    },
    pipetteActive: false,
    hoveredElement: null,
    lastContextTarget: null,
    hudElement: null,
    toastElement: null,
    toastTimer: null,
    isMutating: false,
    observer: null,
    observerTimer: null,
    lastHref: window.location ? window.location.href : '',
    manualHistory: [],
    siteRemember: false,
    siteSelectors: [],
    counts: {
      finance: 0,
      contacts: 0,
      cards: 0,
      secrets: 0,
      inputs: 0,
      media: 0,
      custom: 0,
      manual: 0,
      total: 0,
    },
  };

  function getSiteKey() {
    if (window.location && window.location.hostname) {
      return window.location.hostname.toLowerCase();
    }
    return 'local-file';
  }

  function hasChromeStorage() {
    return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);
  }

  function normalizeConfig(raw) {
    return detectors.migrateConfig(raw);
  }

  function isCurrentSitePaused(cfg = state.config) {
    return detectors.isDomainPaused(getSiteKey(), cfg.pausedDomains);
  }

  function isStreamActiveHere(cfg = state.config) {
    return Boolean(cfg.streamMode) && !isCurrentSitePaused(cfg);
  }

  function setBlurStrength(px) {
    const safePx = Math.min(20, Math.max(4, Number(px) || 8));
    document.documentElement.style.setProperty('--ym-blur-px', `${safePx}px`);
  }

  function setMaskStyle(style) {
    const mode = style === 'redact' ? 'redact' : 'blur';
    state.config.maskStyle = mode;
    document.documentElement.classList.toggle('ym-style-redact', mode === 'redact');
  }

  function isForbiddenElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) {
      return true;
    }
    if (FORBIDDEN_TAGS.has(el.tagName)) {
      return true;
    }
    if (el.isContentEditable) {
      return true;
    }
    if (el.closest('.ym-mask, .ym-hud-root, .ym-toast-root')) {
      return true;
    }
    return false;
  }

  function showToast(message) {
    if (!message || !document.documentElement) {
      return;
    }
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    if (!state.toastElement || !state.toastElement.isConnected) {
      const toast = document.createElement('div');
      toast.className = 'ym-toast-root';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');

      const dot = document.createElement('span');
      dot.className = 'ym-hud-dot';
      const label = document.createElement('span');
      label.className = 'ym-toast-text';
      toast.append(dot, label);
      document.documentElement.appendChild(toast);
      state.toastElement = toast;
    }
    const textEl = state.toastElement.querySelector('.ym-toast-text');
    if (textEl) {
      textEl.textContent = message;
    }
    state.toastTimer = setTimeout(() => {
      if (state.toastElement) {
        state.toastElement.remove();
        state.toastElement = null;
      }
      state.toastTimer = null;
    }, 2400);
  }

  function recomputeCounts() {
    const counts = {
      finance: 0,
      contacts: 0,
      cards: 0,
      secrets: 0,
      inputs: 0,
      media: 0,
      custom: 0,
      manual: 0,
      total: 0,
    };

    const autoSpans = document.querySelectorAll('span.ym-mask[data-ym-cat]');
    for (const span of autoSpans) {
      const cat = span.getAttribute('data-ym-cat');
      if (cat && Object.prototype.hasOwnProperty.call(counts, cat)) {
        counts[cat] += 1;
      }
    }

    counts.inputs = document.querySelectorAll('.ym-mask-input').length;
    counts.media = document.querySelectorAll('.ym-mask-media').length;
    counts.manual = document.querySelectorAll('.ym-blur-manual').length;
    counts.total =
      counts.finance +
      counts.contacts +
      counts.cards +
      counts.secrets +
      counts.inputs +
      counts.media +
      counts.custom +
      counts.manual;

    state.counts = counts;
    updateHudCounter();
    syncBadgeToBackground();
    return counts;
  }

  function syncBadgeToBackground() {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime
        .sendMessage({
          type: 'YM_UPDATE_BADGE',
          total: state.counts.total,
          streamActive: isStreamActiveHere(),
        })
        .catch((err) => {
          console.debug('[Yabl1ch Masker] Badge sync skipped:', err?.message);
        });
    }
  }

  /* ========================================================================
   * Input Fields & Media (Photos / Avatars) Masking
   * ====================================================================== */

  function isMaskableInputElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }
    if (el.closest('.ym-hud-root, .ym-toast-root')) {
      return false;
    }
    if (el.tagName === 'TEXTAREA') {
      return typeof el.value === 'string' && el.value.trim().length > 0;
    }
    if (el.tagName === 'INPUT') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (!MASKABLE_INPUT_TYPES.has(type)) {
        return false;
      }
      return typeof el.value === 'string' && el.value.trim().length > 0;
    }
    return false;
  }

  function clearInputMasks() {
    const maskedInputs = document.querySelectorAll('.ym-mask-input');
    for (const el of maskedInputs) {
      el.classList.remove('ym-mask-input');
    }
  }

  function applyInputMasks(enabled) {
    clearInputMasks();
    if (!enabled || !document.body) {
      return;
    }
    const candidates = document.querySelectorAll('input, textarea');
    for (const el of candidates) {
      if (isMaskableInputElement(el)) {
        el.classList.add('ym-mask-input');
      }
    }
  }

  function clearMediaMasks() {
    const maskedMedia = document.querySelectorAll('.ym-mask-media');
    for (const el of maskedMedia) {
      el.classList.remove('ym-mask-media');
    }
  }

  function getEffectiveSize(el) {
    const rect = el.getBoundingClientRect();
    let w = rect.width;
    let h = rect.height;
    if (w === 0 && h === 0 && el.tagName === 'IMG') {
      w = el.width || el.naturalWidth || 0;
      h = el.height || el.naturalHeight || 0;
    }
    return { w, h };
  }

  function applyMediaMasks(enabled) {
    clearMediaMasks();
    if (!enabled || !document.body) {
      return;
    }

    const images = document.querySelectorAll('img');
    for (const img of images) {
      if (img.closest('.ym-hud-root, .ym-toast-root')) {
        continue;
      }
      const { w, h } = getEffectiveSize(img);
      if (detectors.shouldMaskMediaSize(w, h)) {
        img.classList.add('ym-mask-media');
      }
    }

    // Background-image avatars & photo containers (skips tiny <= 24x24px icons)
    const bgCandidates = document.querySelectorAll(
      '[style*="background-image"], [class*="avatar" i], [class*="photo" i], [role="img"]'
    );
    for (const el of bgCandidates) {
      if (
        el.tagName === 'IMG' ||
        el.tagName === 'SVG' ||
        el === document.body ||
        el === document.documentElement ||
        el.closest('.ym-hud-root, .ym-toast-root')
      ) {
        continue;
      }
      const bg = getComputedStyle(el).backgroundImage;
      if (!bg || bg === 'none' || !bg.includes('url(')) {
        continue;
      }
      const { w, h } = getEffectiveSize(el);
      if (detectors.shouldMaskMediaSize(w, h)) {
        el.classList.add('ym-mask-media');
      }
    }
  }

  /* ========================================================================
   * Stable CSS Selector Builder & Per-Site Persistence ("Запомнить скрытые блоки")
   * ====================================================================== */

  function getNthOfType(el) {
    let index = 1;
    let sibling = el.previousElementSibling;
    while (sibling) {
      if (sibling.tagName === el.tagName) {
        index += 1;
      }
      sibling = sibling.previousElementSibling;
    }
    return index;
  }

  function buildStableSelector(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) {
      return '';
    }

    const chain = [];
    let current = element;
    let depth = 0;

    while (current && current.nodeType === Node.ELEMENT_NODE && depth < 6) {
      const tag = current.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') {
        break;
      }

      const id = current.id || '';
      const testId =
        current.getAttribute('data-testid') ||
        current.getAttribute('data-test') ||
        current.getAttribute('data-qa') ||
        '';
      const classes = Array.from(current.classList || []);

      chain.push({
        tag,
        id,
        testId,
        classes,
        nthOfType: getNthOfType(current),
      });

      const candidate = detectors.buildSelectorFromChain(chain);
      if (candidate && detectors.isSafeSelectorString(candidate)) {
        try {
          const matched = document.querySelectorAll(candidate);
          if (matched.length === 1 && matched[0] === element) {
            return candidate;
          }
        } catch (err) {
          console.debug('[Yabl1ch Masker] Selector validation retry:', err?.message);
        }
      }

      current = current.parentElement;
      depth += 1;
    }

    const fallback = detectors.buildSelectorFromChain(chain);
    if (fallback && detectors.isSafeSelectorString(fallback)) {
      try {
        const matched = document.querySelectorAll(fallback);
        if (matched.length > 0 && Array.from(matched).includes(element)) {
          return fallback;
        }
      } catch (err) {
        console.warn('[Yabl1ch Masker] Fallback selector invalid:', err?.message);
      }
    }
    return '';
  }

  async function loadAllSiteRules() {
    if (!hasChromeStorage()) {
      return {};
    }
    const res = await chrome.storage.local.get(SITE_RULES_KEY);
    const rules = res[SITE_RULES_KEY];
    return rules && typeof rules === 'object' ? rules : {};
  }

  async function saveSiteRuleForCurrentHost(enabled, selectors) {
    const cleanSelectors = Array.from(
      new Set(
        (selectors || []).filter(
          (sel) => typeof sel === 'string' && detectors.isSafeSelectorString(sel)
        )
      )
    );
    state.siteRemember = Boolean(enabled);
    state.siteSelectors = cleanSelectors;

    if (!hasChromeStorage()) {
      return;
    }
    const siteKey = getSiteKey();
    const allRules = await loadAllSiteRules();
    if (!state.siteRemember && cleanSelectors.length === 0) {
      delete allRules[siteKey];
    } else {
      allRules[siteKey] = {
        enabled: state.siteRemember,
        selectors: cleanSelectors,
        updatedAt: Date.now(),
      };
    }
    await chrome.storage.local.set({ [SITE_RULES_KEY]: allRules });
  }

  async function syncManualElementsToSiteRules() {
    if (!state.siteRemember) {
      return;
    }
    const manualNodes = Array.from(document.querySelectorAll('.ym-blur-manual'));
    const selectors = [...state.siteSelectors];
    const currentSet = new Set();

    for (const el of manualNodes) {
      let sel = el.getAttribute('data-ym-selector') || '';
      if (!sel) {
        sel = buildStableSelector(el);
        if (sel) {
          el.setAttribute('data-ym-selector', sel);
        }
      }
      if (sel) {
        currentSet.add(sel);
      }
    }

    const nextSelectors = [];
    for (const sel of selectors) {
      if (currentSet.has(sel)) {
        nextSelectors.push(sel);
        continue;
      }
      try {
        const present = document.querySelector(sel);
        if (!present) {
          nextSelectors.push(sel);
        }
      } catch (err) {
        console.debug('[Yabl1ch Masker] Dropping invalid stored selector:', sel, err?.message);
      }
    }
    for (const sel of currentSet) {
      if (!nextSelectors.includes(sel)) {
        nextSelectors.push(sel);
      }
    }

    await saveSiteRuleForCurrentHost(true, nextSelectors);
  }

  function applyStoredSiteSelectors(selectors) {
    let applied = 0;
    for (const selector of selectors) {
      if (!detectors.isSafeSelectorString(selector)) {
        continue;
      }
      try {
        const nodes = document.querySelectorAll(selector);
        for (const el of nodes) {
          if (el === document.documentElement || el === document.body) {
            continue;
          }
          if (!el.classList.contains('ym-blur-manual')) {
            el.classList.add('ym-blur-manual');
            applied += 1;
          }
          el.setAttribute('data-ym-selector', selector);
        }
      } catch (err) {
        console.warn('[Yabl1ch Masker] Failed to apply stored selector:', selector, err?.message);
      }
    }
    return applied;
  }

  /* ========================================================================
   * Auto Text-Node Masking & Lossless DOM Restoration
   * ====================================================================== */

  function clearAutoMasks() {
    state.isMutating = true;
    try {
      const spans = Array.from(document.querySelectorAll('span.ym-mask[data-ym-auto="1"]'));
      const parentsToNormalize = new Set();

      for (const span of spans) {
        const parent = span.parentNode;
        if (!parent) {
          continue;
        }
        const textNode = document.createTextNode(span.textContent || '');
        parent.replaceChild(textNode, span);
        parentsToNormalize.add(parent);
      }

      for (const parent of parentsToNormalize) {
        if (typeof parent.normalize === 'function') {
          parent.normalize();
        }
      }
      clearInputMasks();
      clearMediaMasks();
    } finally {
      state.isMutating = false;
    }
  }

  function collectCandidateTextNodes(rootNode) {
    const nodes = [];
    if (!rootNode) {
      return nodes;
    }

    const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || node.nodeValue.trim().length < 2) {
          return NodeFilter.FILTER_REJECT;
        }
        const parent = node.parentElement;
        if (!parent || isForbiddenElement(parent)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let current;
    while ((current = walker.nextNode()) !== null) {
      nodes.push(current);
    }
    return nodes;
  }

  function applyMatchesToTextNode(textNode, matches) {
    const parent = textNode.parentNode;
    if (!parent || matches.length === 0) {
      return;
    }
    const text = textNode.nodeValue || '';
    const fragment = document.createDocumentFragment();
    let cursor = 0;

    for (const match of matches) {
      if (match.start > cursor) {
        fragment.appendChild(document.createTextNode(text.slice(cursor, match.start)));
      }
      const span = document.createElement('span');
      span.className = 'ym-mask';
      span.setAttribute('data-ym-auto', '1');
      span.setAttribute('data-ym-cat', match.category);
      span.setAttribute('data-ym-rule', match.rule);
      span.textContent = text.slice(match.start, match.end);
      fragment.appendChild(span);
      cursor = match.end;
    }

    if (cursor < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(cursor)));
    }

    parent.replaceChild(fragment, textNode);
  }

  async function scanAndMaskRoot(rootNode, config) {
    const hasTextRules =
      Boolean(config.enabled) &&
      (Boolean(config.finance) ||
        Boolean(config.contacts) ||
        Boolean(config.cards) ||
        Boolean(config.secrets) ||
        (Array.isArray(config.customWords) && config.customWords.length > 0));

    if (!hasTextRules) {
      return;
    }

    const textNodes = collectCandidateTextNodes(rootNode);
    const workQueue = [];

    for (const node of textNodes) {
      const value = node.nodeValue || '';
      const matches = detectors.findMatches(value, config);
      if (matches.length > 0) {
        workQueue.push({ node, matches });
      }
    }

    if (workQueue.length === 0) {
      return;
    }

    const BATCH_SIZE = 40;
    state.isMutating = true;
    try {
      for (let i = 0; i < workQueue.length; i += BATCH_SIZE) {
        const batch = workQueue.slice(i, i + BATCH_SIZE);
        await new Promise((resolve) => {
          requestAnimationFrame(() => {
            for (const item of batch) {
              if (item.node.isConnected) {
                applyMatchesToTextNode(item.node, item.matches);
              }
            }
            resolve();
          });
        });
      }
    } finally {
      state.isMutating = false;
    }
  }

  async function applyConfig(nextConfig) {
    const normalized = normalizeConfig({ ...state.config, ...nextConfig });
    const sitePaused = isCurrentSitePaused(normalized);
    const shouldMask = !sitePaused && Boolean(nextConfig.enabled ?? normalized.streamMode);

    state.config = {
      ...normalized,
      enabled: shouldMask,
    };

    setBlurStrength(state.config.blurPx);
    setMaskStyle(state.config.maskStyle);
    clearAutoMasks();

    if (shouldMask && document.body) {
      await scanAndMaskRoot(document.body, state.config);
      applyInputMasks(Boolean(state.config.inputs));
      applyMediaMasks(Boolean(state.config.media));
      startObserver();
    } else {
      stopObserver();
    }

    return getPublicState();
  }

  function scheduleDynamicRescan() {
    if (state.isMutating || !state.config.enabled || !document.body) {
      return;
    }
    if (state.observerTimer) {
      clearTimeout(state.observerTimer);
    }
    state.observerTimer = setTimeout(async () => {
      if (state.isMutating || !state.config.enabled || !document.body) {
        return;
      }
      try {
        await scanAndMaskRoot(document.body, state.config);
        applyInputMasks(Boolean(state.config.inputs));
        applyMediaMasks(Boolean(state.config.media));
        if (state.siteRemember && state.siteSelectors.length > 0 && !isCurrentSitePaused()) {
          applyStoredSiteSelectors(state.siteSelectors);
        }
        recomputeCounts();
      } catch (err) {
        console.error('[Yabl1ch Masker] Dynamic scan error:', err);
      }
    }, 220);
  }

  function startObserver() {
    if (state.observer || !document.body) {
      return;
    }

    state.observer = new MutationObserver((mutations) => {
      if (state.isMutating || !state.config.enabled) {
        return;
      }
      const currentHref = window.location ? window.location.href : '';
      if (currentHref !== state.lastHref) {
        state.lastHref = currentHref;
        scheduleDynamicRescan();
        return;
      }

      let hasRelevantChange = false;
      for (const m of mutations) {
        if (
          m.target &&
          m.target.nodeType === Node.ELEMENT_NODE &&
          m.target.closest('.ym-hud-root, .ym-toast-root')
        ) {
          continue;
        }
        if (m.type === 'childList' && m.addedNodes.length > 0) {
          hasRelevantChange = true;
          break;
        }
        if (m.type === 'characterData') {
          hasRelevantChange = true;
          break;
        }
      }
      if (hasRelevantChange) {
        scheduleDynamicRescan();
      }
    });

    state.observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function stopObserver() {
    if (state.observerTimer) {
      clearTimeout(state.observerTimer);
      state.observerTimer = null;
    }
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
  }

  /* ========================================================================
   * Passive Stream Mode Bootstrap + Cross-Tab chrome.storage.onChanged Sync
   * ====================================================================== */

  async function bootstrapOnLoad() {
    if (!hasChromeStorage()) {
      return;
    }
    try {
      const [rulesRes, cfgRes] = await Promise.all([
        chrome.storage.local.get(SITE_RULES_KEY),
        chrome.storage.local.get(STORAGE_KEY),
      ]);

      const cfg = normalizeConfig(cfgRes[STORAGE_KEY]);
      const siteKey = getSiteKey();
      const sitePaused = detectors.isDomainPaused(siteKey, cfg.pausedDomains);

      state.config = { ...cfg, enabled: Boolean(cfg.streamMode) && !sitePaused };
      setBlurStrength(cfg.blurPx);
      setMaskStyle(cfg.maskStyle);

      const allRules = rulesRes[SITE_RULES_KEY] || {};
      const rule = allRules[siteKey];
      if (rule && rule.enabled && Array.isArray(rule.selectors) && rule.selectors.length > 0) {
        state.siteRemember = true;
        state.siteSelectors = rule.selectors.filter((s) => detectors.isSafeSelectorString(s));
        if (!sitePaused) {
          applyStoredSiteSelectors(state.siteSelectors);
        }
      }

      if (cfg.streamMode && !sitePaused && document.body) {
        await scanAndMaskRoot(document.body, state.config);
        applyInputMasks(Boolean(state.config.inputs));
        applyMediaMasks(Boolean(state.config.media));
        startObserver();
      }

      recomputeCounts();

      if (!sitePaused && (cfg.streamMode || (state.siteRemember && state.siteSelectors.length > 0))) {
        setTimeout(async () => {
          if (isCurrentSitePaused()) {
            return;
          }
          try {
            if (state.config.enabled && document.body) {
              await scanAndMaskRoot(document.body, state.config);
              applyInputMasks(Boolean(state.config.inputs));
              applyMediaMasks(Boolean(state.config.media));
            }
            if (state.siteRemember && state.siteSelectors.length > 0) {
              applyStoredSiteSelectors(state.siteSelectors);
            }
            recomputeCounts();
          } catch (err) {
            console.error('[Yabl1ch Masker] Secondary SPA scan error:', err);
          }
        }, 450);
      }
    } catch (err) {
      console.error('[Yabl1ch Masker] Startup bootstrap failed:', err);
    }
  }

  function setupStorageSyncListener() {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
      return;
    }

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes[STORAGE_KEY]) {
        return;
      }

      const oldCfg = normalizeConfig(changes[STORAGE_KEY].oldValue);
      const newCfg = normalizeConfig(changes[STORAGE_KEY].newValue);
      const siteKey = getSiteKey();
      const wasPaused = detectors.isDomainPaused(siteKey, oldCfg.pausedDomains);
      const isPaused = detectors.isDomainPaused(siteKey, newCfg.pausedDomains);

      (async () => {
        try {
          if (isPaused) {
            state.config = { ...newCfg, enabled: false };
            stopObserver();
            clearAutoMasks();
            if (!wasPaused) {
              clearManualBlurs();
            }
            recomputeCounts();
            return;
          }

          if (!newCfg.streamMode) {
            if (oldCfg.streamMode) {
              state.config = { ...newCfg, enabled: false };
              stopObserver();
              clearAutoMasks();
              recomputeCounts();
              return;
            }
            if (state.config.enabled) {
              await applyConfig({ ...newCfg, enabled: true });
            } else {
              state.config = { ...newCfg, enabled: false };
              setBlurStrength(newCfg.blurPx);
              setMaskStyle(newCfg.maskStyle);
              recomputeCounts();
            }
            return;
          }

          if (wasPaused && state.siteRemember && state.siteSelectors.length > 0) {
            applyStoredSiteSelectors(state.siteSelectors);
          }
          await applyConfig({ ...newCfg, enabled: true });
        } catch (err) {
          console.error('[Yabl1ch Masker] Cross-tab storage sync failed:', err);
        }
      })();
    });
  }

  window.addEventListener('popstate', () => {
    state.lastHref = window.location.href;
    scheduleDynamicRescan();
  });
  window.addEventListener('hashchange', () => {
    state.lastHref = window.location.href;
    scheduleDynamicRescan();
  });

  // Live masking while typing into inputs when "Поля ввода" is enabled
  document.addEventListener(
    'input',
    (event) => {
      if (!state.config.enabled || !state.config.inputs) {
        return;
      }
      const target = event.target;
      if (!target || target.nodeType !== Node.ELEMENT_NODE) {
        return;
      }
      if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA') {
        return;
      }
      if (isMaskableInputElement(target)) {
        target.classList.add('ym-mask-input');
      } else {
        target.classList.remove('ym-mask-input');
      }
      recomputeCounts();
    },
    true
  );

  /* ========================================================================
   * Manual Element Hide / Undo (Ctrl+Z) / Context Menu / Pipette Mode
   * ====================================================================== */

  async function toggleManualMaskOnElement(target, forceAdd = null) {
    if (!target || target === document.documentElement || target === document.body) {
      return false;
    }

    const currentlyHidden = target.classList.contains('ym-blur-manual');
    const shouldHide = typeof forceAdd === 'boolean' ? forceAdd : !currentlyHidden;

    if (shouldHide) {
      target.classList.add('ym-blur-manual');
      const selector = target.getAttribute('data-ym-selector') || buildStableSelector(target);
      if (selector) {
        target.setAttribute('data-ym-selector', selector);
      }
      state.manualHistory.push({ element: target, selector });
    } else {
      target.classList.remove('ym-blur-manual');
      state.manualHistory = state.manualHistory.filter((item) => item.element !== target);
    }

    recomputeCounts();
    if (state.siteRemember) {
      await syncManualElementsToSiteRules();
    }
    return shouldHide;
  }

  async function undoLastManualMask() {
    while (state.manualHistory.length > 0) {
      const last = state.manualHistory.pop();
      if (last && last.element && last.element.isConnected && last.element.classList.contains('ym-blur-manual')) {
        last.element.classList.remove('ym-blur-manual');
        recomputeCounts();
        if (state.siteRemember) {
          await syncManualElementsToSiteRules();
        }
        showToast('Последнее скрытие отменено');
        return true;
      }
    }
    return false;
  }

  function clearPipetteHover() {
    if (state.hoveredElement) {
      state.hoveredElement.classList.remove('ym-pipette-hover');
      state.hoveredElement = null;
    }
  }

  function createHudElement() {
    if (state.hudElement && state.hudElement.isConnected) {
      return state.hudElement;
    }

    const hud = document.createElement('div');
    hud.className = 'ym-hud-root';
    hud.setAttribute('role', 'status');
    hud.setAttribute('aria-live', 'polite');

    const dot = document.createElement('span');
    dot.className = 'ym-hud-dot';

    const title = document.createElement('span');
    title.className = 'ym-hud-title';
    title.textContent = 'Пипетка активна';

    const hint = document.createElement('span');
    hint.className = 'ym-hud-hint';
    hint.textContent = 'Клик: скрыть блок';

    const badge = document.createElement('span');
    badge.className = 'ym-hud-badge';
    badge.id = 'ym-hud-count';
    badge.textContent = `Блоков: ${state.counts.manual}`;

    const kbdUndo = document.createElement('span');
    kbdUndo.className = 'ym-hud-kbd';
    kbdUndo.textContent = 'Ctrl+Z';

    const kbdEsc = document.createElement('span');
    kbdEsc.className = 'ym-hud-kbd';
    kbdEsc.textContent = 'Esc';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ym-hud-close';
    closeBtn.setAttribute('aria-label', 'Выйти из режима пипетки');
    closeBtn.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      disablePipette();
    });

    hud.append(dot, title, hint, badge, kbdUndo, kbdEsc, closeBtn);
    document.documentElement.appendChild(hud);
    state.hudElement = hud;
    return hud;
  }

  function removeHudElement() {
    if (state.hudElement) {
      state.hudElement.remove();
      state.hudElement = null;
    }
  }

  function updateHudCounter() {
    if (!state.hudElement) {
      return;
    }
    const badge = state.hudElement.querySelector('#ym-hud-count');
    if (badge) {
      badge.textContent = `Блоков: ${state.counts.manual}`;
    }
  }

  function resolvePipetteTarget(rawTarget) {
    if (!rawTarget || rawTarget.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }
    if (rawTarget.closest('.ym-hud-root, .ym-toast-root')) {
      return null;
    }
    if (rawTarget === document.documentElement || rawTarget === document.body) {
      return null;
    }
    return rawTarget;
  }

  function handlePipetteMouseMove(event) {
    if (!state.pipetteActive) {
      return;
    }
    const target = resolvePipetteTarget(event.target);
    if (target === state.hoveredElement) {
      return;
    }
    clearPipetteHover();
    if (target) {
      target.classList.add('ym-pipette-hover');
      state.hoveredElement = target;
    }
  }

  function handlePipetteMouseDown(event) {
    if (!state.pipetteActive) {
      return;
    }
    const target = resolvePipetteTarget(event.target);
    if (!target) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  function handlePipetteClick(event) {
    if (!state.pipetteActive) {
      return;
    }
    const target = resolvePipetteTarget(event.target);
    if (!target) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    toggleManualMaskOnElement(target).catch((err) => {
      console.error('[Yabl1ch Masker] Pipette click toggle failed:', err);
    });
  }

  function handlePipetteKeyDown(event) {
    if (!state.pipetteActive) {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      disablePipette();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      event.stopPropagation();
      undoLastManualMask().catch((err) => {
        console.error('[Yabl1ch Masker] Pipette Ctrl+Z undo failed:', err);
      });
    }
  }

  function enablePipette() {
    if (state.pipetteActive) {
      return;
    }
    state.pipetteActive = true;
    document.documentElement.classList.add('ym-pipette-active');
    createHudElement();
    document.addEventListener('mousemove', handlePipetteMouseMove, true);
    document.addEventListener('mousedown', handlePipetteMouseDown, true);
    document.addEventListener('click', handlePipetteClick, true);
    document.addEventListener('keydown', handlePipetteKeyDown, true);
  }

  function disablePipette() {
    if (!state.pipetteActive) {
      return;
    }
    state.pipetteActive = false;
    document.documentElement.classList.remove('ym-pipette-active');
    clearPipetteHover();
    removeHudElement();
    document.removeEventListener('mousemove', handlePipetteMouseMove, true);
    document.removeEventListener('mousedown', handlePipetteMouseDown, true);
    document.removeEventListener('click', handlePipetteClick, true);
    document.removeEventListener('keydown', handlePipetteKeyDown, true);
  }

  function clearManualBlurs() {
    const manualNodes = document.querySelectorAll('.ym-blur-manual');
    for (const node of manualNodes) {
      node.classList.remove('ym-blur-manual');
      node.removeAttribute('data-ym-selector');
    }
    state.manualHistory = [];
  }

  async function clearSiteRules() {
    clearManualBlurs();
    await saveSiteRuleForCurrentHost(false, []);
    return getPublicState();
  }

  function resetAll() {
    disablePipette();
    stopObserver();
    clearAutoMasks();
    clearManualBlurs();
    state.config = {
      ...state.config,
      streamMode: false,
      enabled: false,
      finance: false,
      contacts: false,
      cards: false,
      secrets: false,
      inputs: false,
      media: false,
      customWords: [],
    };
    return getPublicState();
  }

  function getPublicState() {
    const counts = recomputeCounts();
    return {
      ok: true,
      hostname: getSiteKey(),
      streamActive: isStreamActiveHere(),
      sitePaused: isCurrentSitePaused(),
      pipetteActive: state.pipetteActive,
      siteRemember: state.siteRemember,
      siteRuleCount: state.siteSelectors.length,
      config: { ...state.config },
      counts,
    };
  }

  function waitTwoFrames() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(resolve);
      });
    });
  }

  document.addEventListener(
    'contextmenu',
    (event) => {
      const target = resolvePipetteTarget(event.target);
      if (target) {
        state.lastContextTarget = target;
      }
    },
    true
  );

  document.addEventListener(
    'keydown',
    (event) => {
      if (state.pipetteActive || state.manualHistory.length === 0) {
        return;
      }
      const active = document.activeElement;
      if (
        active &&
        (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
      ) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        undoLastManualMask().catch((err) => {
          console.error('[Yabl1ch Masker] Global Ctrl+Z undo failed:', err);
        });
      }
    },
    true
  );

  globalThis.__Yabl1chMaskerAPI = {
    applyConfig,
    setMaskStyle,
    enablePipette,
    disablePipette,
    toggleManualMaskOnElement,
    undoLastManualMask,
    clearSiteRules,
    saveSiteRuleForCurrentHost,
    syncManualElementsToSiteRules,
    buildStableSelector,
    resetAll,
    getPublicState,
    clearAutoMasks,
    clearManualBlurs,
  };

  setupStorageSyncListener();
  bootstrapOnLoad();

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message.type !== 'string') {
        return false;
      }

      if (message.type === 'YM_PING') {
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === 'YM_GET_STATE') {
        sendResponse(getPublicState());
        return false;
      }

      if (message.type === 'YM_APPLY_CONFIG') {
        (async () => {
          try {
            const nextState = await applyConfig(message.config || {});
            if (message.toast) {
              showToast(message.toast);
            }
            sendResponse(nextState);
          } catch (err) {
            console.error('[Yabl1ch Masker] Apply config failed:', err);
            sendResponse({ ok: false, error: err.message });
          }
        })();
        return true;
      }

      if (message.type === 'YM_TOGGLE_PIPETTE') {
        (async () => {
          try {
            if (message.config) {
              setBlurStrength(message.config.blurPx);
              setMaskStyle(message.config.maskStyle);
            }
            if (typeof message.force === 'boolean') {
              if (message.force) {
                enablePipette();
              } else {
                disablePipette();
              }
            } else if (state.pipetteActive) {
              disablePipette();
            } else {
              enablePipette();
            }
            sendResponse(getPublicState());
          } catch (err) {
            console.error('[Yabl1ch Masker] Toggle pipette failed:', err);
            sendResponse({ ok: false, error: err.message });
          }
        })();
        return true;
      }

      if (message.type === 'YM_MASK_CONTEXT_TARGET') {
        (async () => {
          try {
            if (message.config) {
              setBlurStrength(message.config.blurPx);
              setMaskStyle(message.config.maskStyle);
            }
            const target = state.lastContextTarget;
            if (!target || !target.isConnected) {
              showToast('Не удалось определить элемент для скрытия');
              sendResponse(getPublicState());
              return;
            }
            const hidden = await toggleManualMaskOnElement(target, true);
            if (hidden) {
              showToast('Элемент скрыт · Ctrl+Z для отмены');
            }
            sendResponse(getPublicState());
          } catch (err) {
            console.error('[Yabl1ch Masker] Context target mask failed:', err);
            sendResponse({ ok: false, error: err.message });
          }
        })();
        return true;
      }

      if (message.type === 'YM_UNDO_LAST_MANUAL') {
        (async () => {
          try {
            await undoLastManualMask();
            sendResponse(getPublicState());
          } catch (err) {
            console.error('[Yabl1ch Masker] Undo manual failed:', err);
            sendResponse({ ok: false, error: err.message });
          }
        })();
        return true;
      }

      if (message.type === 'YM_SET_SITE_REMEMBER') {
        (async () => {
          try {
            const enable = Boolean(message.enabled);
            state.siteRemember = enable;
            if (enable) {
              await syncManualElementsToSiteRules();
              showToast(`Правила сохранены для ${getSiteKey()}`);
            } else {
              await saveSiteRuleForCurrentHost(false, state.siteSelectors);
              showToast(`Автоприменение для ${getSiteKey()} выключено`);
            }
            sendResponse(getPublicState());
          } catch (err) {
            console.error('[Yabl1ch Masker] Set site remember failed:', err);
            sendResponse({ ok: false, error: err.message });
          }
        })();
        return true;
      }

      if (message.type === 'YM_CLEAR_SITE_RULES') {
        (async () => {
          try {
            const nextState = await clearSiteRules();
            showToast(`Правила для ${getSiteKey()} очищены`);
            sendResponse(nextState);
          } catch (err) {
            console.error('[Yabl1ch Masker] Clear site rules failed:', err);
            sendResponse({ ok: false, error: err.message });
          }
        })();
        return true;
      }

      if (message.type === 'YM_RESET_ALL') {
        try {
          sendResponse(resetAll());
        } catch (err) {
          console.error('[Yabl1ch Masker] Reset all failed:', err);
          sendResponse({ ok: false, error: err.message });
        }
        return false;
      }

      if (message.type === 'YM_PREPARE_SCREENSHOT') {
        (async () => {
          try {
            clearPipetteHover();
            document.documentElement.classList.add('ym-screenshot-mode');
            await waitTwoFrames();
            sendResponse({ ok: true });
          } catch (err) {
            console.error('[Yabl1ch Masker] Prepare screenshot failed:', err);
            sendResponse({ ok: false, error: err.message });
          }
        })();
        return true;
      }

      if (message.type === 'YM_RESTORE_AFTER_SCREENSHOT') {
        document.documentElement.classList.remove('ym-screenshot-mode');
        sendResponse({ ok: true });
        return false;
      }

      return false;
    });
  }
})();
