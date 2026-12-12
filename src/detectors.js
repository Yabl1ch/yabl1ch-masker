/**
 * Yabl1ch Masker v1.3.0 — Local Detector Engine, Config Migration & Selector Utilities
 * Pure zero-dependency module compatible with both Chrome MV3 content scripts (globalThis)
 * and Node.js ESM/CJS test runners (`node --test`).
 */

const CATEGORIES = Object.freeze({
  FINANCE: 'finance',
  CONTACTS: 'contacts',
  CARDS: 'cards',
  SECRETS: 'secrets',
  CUSTOM: 'custom',
});

const MASK_STYLES = Object.freeze({
  BLUR: 'blur',
  REDACT: 'redact',
});

const CATEGORY_PRIORITY = Object.freeze({
  [CATEGORIES.SECRETS]: 5,
  [CATEGORIES.CUSTOM]: 4,
  [CATEGORIES.CARDS]: 3,
  [CATEGORIES.CONTACTS]: 2,
  [CATEGORIES.FINANCE]: 1,
});

const DEFAULT_CONFIG = Object.freeze({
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
  maskStyle: MASK_STYLES.BLUR,
});

/**
 * Normalizes and migrates stored settings from older versions (v1.0-v1.2 `pii` -> `contacts` + `cards`).
 * @param {Record<string, any> | null | undefined} raw
 */
function migrateConfig(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_CONFIG,
      customWords: [],
      pausedDomains: [],
    };
  }

  const legacyPii = typeof raw.pii === 'boolean' ? raw.pii : undefined;
  const contacts =
    typeof raw.contacts === 'boolean'
      ? raw.contacts
      : legacyPii !== undefined
      ? legacyPii
      : DEFAULT_CONFIG.contacts;
  const cards =
    typeof raw.cards === 'boolean'
      ? raw.cards
      : legacyPii !== undefined
      ? legacyPii
      : DEFAULT_CONFIG.cards;

  return {
    ...DEFAULT_CONFIG,
    ...raw,
    streamMode: typeof raw.streamMode === 'boolean' ? raw.streamMode : DEFAULT_CONFIG.streamMode,
    finance: typeof raw.finance === 'boolean' ? raw.finance : DEFAULT_CONFIG.finance,
    contacts,
    cards,
    secrets: typeof raw.secrets === 'boolean' ? raw.secrets : DEFAULT_CONFIG.secrets,
    inputs: typeof raw.inputs === 'boolean' ? raw.inputs : DEFAULT_CONFIG.inputs,
    media: typeof raw.media === 'boolean' ? raw.media : DEFAULT_CONFIG.media,
    customWords: Array.isArray(raw.customWords) ? raw.customWords : [],
    pausedDomains: Array.isArray(raw.pausedDomains) ? raw.pausedDomains : [],
    blurPx: Number.isFinite(Number(raw.blurPx)) ? Number(raw.blurPx) : DEFAULT_CONFIG.blurPx,
    maskStyle: raw.maskStyle === MASK_STYLES.REDACT ? MASK_STYLES.REDACT : MASK_STYLES.BLUR,
  };
}

/**
 * Normalizes a hostname string for domain pause-list comparisons.
 * @param {string} hostname
 * @returns {string}
 */
function normalizeHostname(hostname) {
  if (typeof hostname !== 'string') {
    return '';
  }
  return hostname.trim().toLowerCase();
}

/**
 * Checks whether passive masking is paused on a given hostname.
 * @param {string} hostname
 * @param {string[]} pausedDomains
 * @returns {boolean}
 */
function isDomainPaused(hostname, pausedDomains) {
  const host = normalizeHostname(hostname);
  if (!host || !Array.isArray(pausedDomains) || pausedDomains.length === 0) {
    return false;
  }
  for (const entry of pausedDomains) {
    if (normalizeHostname(entry) === host) {
      return true;
    }
  }
  return false;
}

/**
 * Pure helper returning an updated deduplicated pausedDomains array.
 * @param {string} hostname
 * @param {string[]} pausedDomains
 * @param {boolean} shouldPause
 * @returns {string[]}
 */
function setDomainPaused(hostname, pausedDomains, shouldPause) {
  const host = normalizeHostname(hostname);
  const clean = Array.isArray(pausedDomains)
    ? Array.from(new Set(pausedDomains.map(normalizeHostname).filter(Boolean)))
    : [];
  if (!host) {
    return clean;
  }
  if (shouldPause) {
    if (!clean.includes(host)) {
      clean.push(host);
    }
    return clean;
  }
  return clean.filter((d) => d !== host);
}

/**
 * Escapes special RegExp characters in user-supplied strings.
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Escapes a CSS identifier safely in both browser and Node environments.
 * @param {string} ident
 * @returns {string}
 */
function escapeCssIdent(ident) {
  const str = String(ident);
  if (typeof globalThis.CSS !== 'undefined' && typeof globalThis.CSS.escape === 'function') {
    return globalThis.CSS.escape(str);
  }
  return str.replace(/([^\w-])/g, '\\$1').replace(/^(\d)/, '\\3$1 ');
}

/**
 * Detects auto-generated / unstable DOM IDs (React :r0:, UUIDs, long hex hashes, pure numbers)
 * so persisted per-site selectors remain resilient across reloads.
 * @param {string} id
 * @returns {boolean}
 */
function isLikelyDynamicId(id) {
  if (typeof id !== 'string') {
    return true;
  }
  const trimmed = id.trim();
  if (trimmed.length === 0 || trimmed.length > 64) {
    return true;
  }
  if (/^:r[0-9a-z]+:$/i.test(trimmed)) {
    return true;
  }
  if (/^\d+$/.test(trimmed)) {
    return true;
  }
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(trimmed)) {
    return true;
  }
  if (/[0-9a-f]{12,}/i.test(trimmed) || /\d{6,}/.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Validates that a saved CSS selector is non-empty, bounded, and free of dangerous patterns.
 * @param {string} selector
 * @returns {boolean}
 */
function isSafeSelectorString(selector) {
  if (typeof selector !== 'string') {
    return false;
  }
  const trimmed = selector.trim();
  if (trimmed.length === 0 || trimmed.length > 512) {
    return false;
  }
  if (/[\r\n{}]/.test(trimmed)) {
    return false;
  }
  let brackets = 0;
  let parens = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '[') brackets += 1;
    else if (ch === ']') brackets -= 1;
    else if (ch === '(') parens += 1;
    else if (ch === ')') parens -= 1;
    if (brackets < 0 || parens < 0) {
      return false;
    }
  }
  return brackets === 0 && parens === 0;
}

/**
 * Builds a stable CSS selector from an ancestor chain of descriptor objects.
 * @param {Array<{tag: string, id?: string, testId?: string, classes?: string[], nthOfType?: number}>} chain
 * @returns {string}
 */
function buildSelectorFromChain(chain) {
  if (!Array.isArray(chain) || chain.length === 0) {
    return '';
  }

  const segments = [];
  for (const node of chain) {
    if (!node || typeof node.tag !== 'string') {
      continue;
    }
    const tag = node.tag.toLowerCase();
    if (tag === 'html' || tag === 'body') {
      break;
    }

    if (node.id && !isLikelyDynamicId(node.id)) {
      segments.unshift(`#${escapeCssIdent(node.id)}`);
      break;
    }

    if (node.testId && typeof node.testId === 'string' && node.testId.trim().length > 0) {
      const safeVal = node.testId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      segments.unshift(`${tag}[data-testid="${safeVal}"]`);
      break;
    }

    const stableClasses = Array.isArray(node.classes)
      ? node.classes
          .filter(
            (c) =>
              typeof c === 'string' &&
              c.length >= 2 &&
              c.length <= 42 &&
              !c.startsWith('ym-') &&
              !/^(active|hover|focus|selected|open|is-|has-)/i.test(c) &&
              !/^[a-z]{1,3}-[0-9a-f]{6,}$/i.test(c) &&
              !/[0-9a-f]{8,}/i.test(c)
          )
          .slice(0, 2)
      : [];

    let part = tag;
    if (stableClasses.length > 0) {
      part += stableClasses.map((c) => `.${escapeCssIdent(c)}`).join('');
    }
    if (typeof node.nthOfType === 'number' && node.nthOfType >= 1) {
      part += `:nth-of-type(${node.nthOfType})`;
    }

    segments.unshift(part);
    if (segments.length >= 5) {
      break;
    }
  }

  return segments.join(' > ');
}

/**
 * Validates a numeric string using the Luhn checksum algorithm.
 * @param {string} rawDigits
 * @returns {boolean}
 */
function isValidLuhn(rawDigits) {
  const digits = String(rawDigits).replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  if (/^(\d)\1+$/.test(digits)) {
    return false;
  }

  let sum = 0;
  let shouldDouble = false;

  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }

  return sum % 10 === 0;
}

/**
 * Checks whether a candidate bank card string looks like a real card number
 * rather than a timestamp, order ID, or hyphenated date.
 * @param {string} raw
 * @returns {boolean}
 */
function isLikelyCardNumber(raw) {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }

  if (!/^[23456]/.test(digits)) {
    return false;
  }

  if (/^(?:19|20)\d{2}[-./](?:0[1-9]|1[0-2])[-./](?:0[1-9]|[12]\d|3[01])/.test(trimmed)) {
    return false;
  }

  const hasSeparators = /[ -]/.test(trimmed);
  if (hasSeparators) {
    const groups = trimmed.split(/[ -]+/);
    const validGrouped =
      (groups.length === 4 && groups.every((g) => g.length === 4)) ||
      (groups.length === 3 && groups[0].length === 4 && groups[1].length === 6 && groups[2].length === 5) ||
      (groups.length >= 4 && groups.length <= 5 && groups[0].length === 4 && groups[1].length === 4 && groups[2].length === 4);
    if (!validGrouped) {
      return false;
    }
  } else if (digits.length !== 15 && digits.length !== 16) {
    return false;
  }

  return isValidLuhn(digits);
}

/**
 * Checks whether an IPv4 match is preceded by a software version prefix like "v1.2.3.4".
 * @param {string} text
 * @param {number} startIndex
 * @returns {boolean}
 */
function isVersionPrefixed(text, startIndex) {
  if (startIndex <= 0) {
    return false;
  }
  const before = text.slice(Math.max(0, startIndex - 10), startIndex);
  return /(?:^|[\s(/])v(?:er(?:sion)?)?\.?\s*$/i.test(before);
}

/**
 * Validates Russian and international phone numbers to prevent false positives on order IDs.
 * @param {string} raw
 * @returns {boolean}
 */
function isLikelyPhone(raw) {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');

  if (trimmed.startsWith('+7')) {
    return digits.length === 11;
  }
  if (trimmed.startsWith('8')) {
    return digits.length === 11 && /[\s()-]/.test(trimmed);
  }
  if (trimmed.startsWith('+')) {
    if (digits.length < 10 || digits.length > 15) {
      return false;
    }
    if (/^(\d)\1{6,}$/.test(digits.slice(1))) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * Checks whether an image/media element dimensions are larger than tiny UI icons (<= 24x24px).
 * @param {number} width
 * @param {number} height
 * @returns {boolean}
 */
function shouldMaskMediaSize(width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  return w > 24 || h > 24;
}

const SECRET_RULES = [
  {
    id: 'anthropic',
    category: CATEGORIES.SECRETS,
    regex: /\bsk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    id: 'openai',
    category: CATEGORIES.SECRETS,
    regex: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{16,}\b|\bsk-[A-Za-z0-9]{20,}\b/g,
  },
  {
    id: 'github',
    category: CATEGORIES.SECRETS,
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  },
  {
    id: 'google_api',
    category: CATEGORIES.SECRETS,
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    id: 'supabase_key',
    category: CATEGORIES.SECRETS,
    regex: /\bsb_(?:publishable|secret)_[A-Za-z0-9_-]{16,}\b/g,
  },
  {
    id: 'telegram_bot',
    category: CATEGORIES.SECRETS,
    regex: /\b(?:bot)?\d{8,11}:AA[A-Za-z0-9_-]{30,45}\b|\bbot\d{8,11}:[A-Za-z0-9_-]{30,45}\b/g,
  },
  {
    id: 'telegram_initdata',
    category: CATEGORIES.SECRETS,
    regex: /\b(?:query_id=[A-Za-z0-9_-]+&user=[^\s"'<>]{8,240}&auth_date=\d{9,12}&hash=[a-f0-9]{64}|auth_date=\d{9,12}&hash=[a-f0-9]{64})\b/g,
  },
  {
    id: 'jwt',
    category: CATEGORIES.SECRETS,
    regex: /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g,
  },
  {
    id: 'aws_key',
    category: CATEGORIES.SECRETS,
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    id: 'slack_token',
    category: CATEGORIES.SECRETS,
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  },
  {
    id: 'stripe_key',
    category: CATEGORIES.SECRETS,
    regex: /\b(?:sk|pk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g,
  },
  {
    id: 'bearer_token',
    category: CATEGORIES.SECRETS,
    regex: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g,
  },
  {
    id: 'ipv4',
    category: CATEGORIES.SECRETS,
    regex: /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\d.])/g,
    validate: (_matchText, text, index) => !isVersionPrefixed(text, index),
  },
];

const CONTACT_RULES = [
  {
    id: 'email',
    category: CATEGORIES.CONTACTS,
    regex: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}\b/g,
  },
  {
    id: 'phone_ru',
    category: CATEGORIES.CONTACTS,
    regex: /(?<![\dA-Za-z+])(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)/g,
    validate: (matchText) => isLikelyPhone(matchText),
  },
  {
    id: 'phone_intl',
    category: CATEGORIES.CONTACTS,
    regex: /(?<![\dA-Za-z+])\+[1-9]\d{0,2}[\s(-]+\d{2,4}[\s)-]+\d{2,4}(?:[\s-]+\d{2,4}){1,2}(?!\d)/g,
    validate: (matchText) => isLikelyPhone(matchText),
  },
];

const CARD_RULES = [
  {
    id: 'card',
    category: CATEGORIES.CARDS,
    regex: /(?<![\dA-Za-z])(?:\d[ -]?){13,19}(?![\dA-Za-z])/g,
    validate: (matchText) => isLikelyCardNumber(matchText),
  },
];

const FINANCE_RULES = [
  {
    id: 'currency_prefix',
    category: CATEGORIES.FINANCE,
    regex: /(?:[+-]\s?)?(?:[$€£¥₽₴₸])\s?\d{1,3}(?:[\s\u00A0,.]\d{3})*(?:[.,]\d{1,2})?(?:\s?(?:[KMBkmb]|тыс\.?|млн\.?|млрд\.?))?(?![A-Za-zА-Яа-яЁё\d])/g,
  },
  {
    id: 'currency_suffix',
    category: CATEGORIES.FINANCE,
    regex: /(?:[+-]\s?)?(?<!\d)\d{1,3}(?:[\s\u00A0,.]\d{3})*(?:[.,]\d{1,2})?(?:\s?(?:[KMBkmb]|тыс\.?|млн\.?|млрд\.?))?\s?(?:₽|\$|€|£|¥|₴|₸|руб\.?|RUB|USD|EUR|USDT|BYN|BTC|ETH)(?![A-Za-zА-Яа-яЁё\d])/g,
  },
];

function runRules(text, rules) {
  const results = [];
  for (const rule of rules) {
    rule.regex.lastIndex = 0;
    let match;
    while ((match = rule.regex.exec(text)) !== null) {
      const matchedText = match[0];
      const start = match.index;
      if (!matchedText) {
        rule.regex.lastIndex += 1;
        continue;
      }
      if (typeof rule.validate === 'function' && !rule.validate(matchedText, text, start)) {
        continue;
      }
      results.push({
        start,
        end: start + matchedText.length,
        text: matchedText,
        category: rule.category,
        rule: rule.id,
      });
    }
  }
  return results;
}

function runCustomWords(text, customWords) {
  if (!Array.isArray(customWords) || customWords.length === 0) {
    return [];
  }

  const normalized = Array.from(
    new Set(
      customWords
        .map((w) => (typeof w === 'string' ? w.trim() : ''))
        .filter((w) => w.length >= 2)
    )
  ).sort((a, b) => b.length - a.length);

  if (normalized.length === 0) {
    return [];
  }

  const pattern = normalized.map(escapeRegExp).join('|');
  const regex = new RegExp(pattern, 'giu');
  const results = [];
  let match;

  while ((match = regex.exec(text)) !== null) {
    if (!match[0]) {
      regex.lastIndex += 1;
      continue;
    }
    results.push({
      start: match.index,
      end: match.index + match[0].length,
      text: match[0],
      category: CATEGORIES.CUSTOM,
      rule: 'custom_word',
    });
  }

  return results;
}

function isBetterMatch(a, b) {
  const lenDiff = (a.end - a.start) - (b.end - b.start);
  if (lenDiff !== 0) {
    return lenDiff > 0;
  }
  const prioDiff = (CATEGORY_PRIORITY[a.category] || 0) - (CATEGORY_PRIORITY[b.category] || 0);
  if (prioDiff !== 0) {
    return prioDiff > 0;
  }
  return a.start < b.start;
}

function resolveOverlaps(candidates) {
  if (candidates.length <= 1) {
    return candidates;
  }

  const sorted = [...candidates].sort((a, b) => {
    if (a.start !== b.start) {
      return a.start - b.start;
    }
    return isBetterMatch(a, b) ? -1 : 1;
  });

  const accepted = [sorted[0]];
  for (let i = 1; i < sorted.length; i += 1) {
    const current = sorted[i];
    const last = accepted[accepted.length - 1];
    if (current.start >= last.end) {
      accepted.push(current);
      continue;
    }
    if (isBetterMatch(current, last)) {
      const prev = accepted.length >= 2 ? accepted[accepted.length - 2] : null;
      if (!prev || current.start >= prev.end) {
        accepted[accepted.length - 1] = current;
      }
    }
  }

  return accepted;
}

function findMatches(text, config = DEFAULT_CONFIG) {
  if (typeof text !== 'string' || text.length === 0) {
    return [];
  }

  const legacyPii = typeof config.pii === 'boolean' ? config.pii : undefined;
  const opts = {
    secrets: config.secrets ?? DEFAULT_CONFIG.secrets,
    contacts: config.contacts ?? (legacyPii !== undefined ? legacyPii : DEFAULT_CONFIG.contacts),
    cards: config.cards ?? (legacyPii !== undefined ? legacyPii : DEFAULT_CONFIG.cards),
    finance: config.finance ?? DEFAULT_CONFIG.finance,
    customWords: config.customWords ?? DEFAULT_CONFIG.customWords,
  };

  const candidates = [];

  if (opts.secrets) {
    candidates.push(...runRules(text, SECRET_RULES));
  }
  if (opts.contacts) {
    candidates.push(...runRules(text, CONTACT_RULES));
  }
  if (opts.cards) {
    candidates.push(...runRules(text, CARD_RULES));
  }
  if (opts.finance) {
    candidates.push(...runRules(text, FINANCE_RULES));
  }
  if (Array.isArray(opts.customWords) && opts.customWords.length > 0) {
    candidates.push(...runCustomWords(text, opts.customWords));
  }

  return resolveOverlaps(candidates);
}

function scanText(text, config = DEFAULT_CONFIG) {
  const matches = findMatches(text, config);
  const counts = {
    [CATEGORIES.FINANCE]: 0,
    [CATEGORIES.CONTACTS]: 0,
    [CATEGORIES.CARDS]: 0,
    [CATEGORIES.SECRETS]: 0,
    [CATEGORIES.CUSTOM]: 0,
    total: matches.length,
  };

  for (const m of matches) {
    if (Object.prototype.hasOwnProperty.call(counts, m.category)) {
      counts[m.category] += 1;
    }
  }

  return { matches, counts };
}

const Yabl1chDetectors = {
  CATEGORIES,
  MASK_STYLES,
  DEFAULT_CONFIG,
  migrateConfig,
  normalizeHostname,
  isDomainPaused,
  setDomainPaused,
  shouldMaskMediaSize,
  escapeRegExp,
  escapeCssIdent,
  isLikelyDynamicId,
  isSafeSelectorString,
  buildSelectorFromChain,
  isValidLuhn,
  isLikelyCardNumber,
  isLikelyPhone,
  findMatches,
  scanText,
};

if (typeof globalThis !== 'undefined') {
  globalThis.Yabl1chDetectors = Yabl1chDetectors;
}

if (typeof module === 'object' && module.exports) {
  module.exports = {
    CATEGORIES,
    MASK_STYLES,
    DEFAULT_CONFIG,
    migrateConfig,
    normalizeHostname,
    isDomainPaused,
    setDomainPaused,
    shouldMaskMediaSize,
    escapeRegExp,
    escapeCssIdent,
    isLikelyDynamicId,
    isSafeSelectorString,
    buildSelectorFromChain,
    isValidLuhn,
    isLikelyCardNumber,
    isLikelyPhone,
    findMatches,
    scanText,
  };
}
