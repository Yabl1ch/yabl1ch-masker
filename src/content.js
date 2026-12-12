/**
 * Yabl1ch Masker — Content Script
 * Safe TreeWalker text-node masking, lossless DOM restoration,
 * Click-to-Blur pipette mode (Alt+Shift+B / Esc), and SPA MutationObserver.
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

  const state = {
    config: {
      enabled: true,
      secrets: true,
      pii: true,
      finance: false,
      customWords: [],
      blurPx: 8,
    },
    pipetteActive: false,
    hoveredElement: null,
    hudElement: null,
    isMutating: false,
    observer: null,
    observerTimer: null,
    counts: {
      secrets: 0,
      pii: 0,
      finance: 0,
      custom: 0,
      manual: 0,
      total: 0,
    },
  };

  function setBlurStrength(px) {
    const safePx = Math.min(20, Math.max(4, Number(px) || 8));
    document.documentElement.style.setProperty('--ym-blur-px', `${safePx}px`);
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
    if (el.closest('.ym-mask, .ym-hud-root')) {
      return true;
    }
    return false;
  }

  function recomputeCounts() {
    const counts = {
      secrets: 0,
      pii: 0,
      finance: 0,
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

    const manualNodes = document.querySelectorAll('.ym-blur-manual');
    counts.manual = manualNodes.length;
    counts.total = counts.secrets + counts.pii + counts.finance + counts.custom + counts.manual;
    state.counts = counts;
    updateHudCounter();
    syncBadgeToBackground();
    return counts;
  }

  function syncBadgeToBackground() {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime
        .sendMessage({ type: 'YM_UPDATE_BADGE', total: state.counts.total })
        .catch((err) => {
          console.debug('[Yabl1ch Masker] Badge sync skipped:', err?.message);
        });
    }
  }

  /**
   * Restores all auto-masked spans back into plain text nodes and normalizes parents.
   */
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

  /**
   * Batches DOM replacements with requestAnimationFrame to keep large pages responsive.
   */
  async function scanAndMaskRoot(rootNode, config) {
    const hasAnyRule =
      Boolean(config.enabled) &&
      (Boolean(config.secrets) ||
        Boolean(config.pii) ||
        Boolean(config.finance) ||
        (Array.isArray(config.customWords) && config.customWords.length > 0));

    if (!hasAnyRule) {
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
    state.config = {
      ...state.config,
      ...nextConfig,
      customWords: Array.isArray(nextConfig.customWords)
        ? nextConfig.customWords
        : state.config.customWords,
    };

    setBlurStrength(state.config.blurPx);
    clearAutoMasks();

    if (state.config.enabled && document.body) {
      await scanAndMaskRoot(document.body, state.config);
      startObserver();
    } else {
      stopObserver();
    }

    return getPublicState();
  }

  function startObserver() {
    if (state.observer || !document.body) {
      return;
    }

    state.observer = new MutationObserver((mutations) => {
      if (state.isMutating || !state.config.enabled) {
        return;
      }
      let hasRelevantChange = false;
      for (const m of mutations) {
        if (m.target && m.target.nodeType === Node.ELEMENT_NODE && m.target.closest('.ym-hud-root')) {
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
      if (!hasRelevantChange) {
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
          recomputeCounts();
        } catch (err) {
          console.error('[Yabl1ch Masker] Dynamic scan error:', err);
        }
      }, 260);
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
   * Click-to-Blur Pipette Mode (Alt+Shift+B / Esc)
   * ====================================================================== */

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
    hint.textContent = 'Клик — скрыть или вернуть блок';

    const badge = document.createElement('span');
    badge.className = 'ym-hud-badge';
    badge.id = 'ym-hud-count';
    badge.textContent = `Блоков: ${state.counts.manual}`;

    const kbd = document.createElement('span');
    kbd.className = 'ym-hud-kbd';
    kbd.textContent = 'Esc';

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

    hud.append(dot, title, hint, badge, kbd, closeBtn);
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
    if (rawTarget.closest('.ym-hud-root')) {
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

    target.classList.toggle('ym-blur-manual');
    recomputeCounts();
  }

  function handlePipetteKeyDown(event) {
    if (!state.pipetteActive) {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      disablePipette();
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
    }
  }

  function resetAll() {
    disablePipette();
    stopObserver();
    clearAutoMasks();
    clearManualBlurs();
    state.config = {
      ...state.config,
      enabled: false,
      secrets: false,
      pii: false,
      finance: false,
      customWords: [],
    };
    return getPublicState();
  }

  function getPublicState() {
    const counts = recomputeCounts();
    return {
      ok: true,
      pipetteActive: state.pipetteActive,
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

  // Expose helper API for local demo preview & automated testing
  globalThis.__Yabl1chMaskerAPI = {
    applyConfig,
    enablePipette,
    disablePipette,
    resetAll,
    getPublicState,
    clearAutoMasks,
    clearManualBlurs,
  };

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
            if (message.config && typeof message.config.blurPx === 'number') {
              setBlurStrength(message.config.blurPx);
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
