/**
 * Yabl1ch Masker — Local Secret, PII, Finance & Custom Stop-Word Detector Engine
 * Pure zero-dependency module compatible with both Chrome MV3 content scripts (globalThis)
 * and Node.js ESM/CJS test runners (`node --test`).
 */

const CATEGORIES = Object.freeze({
  SECRETS: 'secrets',
  PII: 'pii',
  FINANCE: 'finance',
  CUSTOM: 'custom',
});

const CATEGORY_PRIORITY = Object.freeze({
  [CATEGORIES.SECRETS]: 4,
  [CATEGORIES.CUSTOM]: 3,
  [CATEGORIES.PII]: 2,
  [CATEGORIES.FINANCE]: 1,
});

const DEFAULT_CONFIG = Object.freeze({
  secrets: true,
  pii: true,
  finance: false,
  customWords: [],
  blurPx: 8,
});

/**
 * Escapes special RegExp characters in user-supplied strings.
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Validates a numeric string using the Luhn checksum algorithm.
 * Rejects sequences of identical digits (e.g., 0000000000000000).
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

  // Standard major card network leading digits:
  // 2 (Mir / Mastercard 2-series), 3 (Amex/JCB/Diners), 4 (Visa), 5 (Mastercard), 6 (Discover/Maestro/UnionPay)
  if (!/^[23456]/.test(digits)) {
    return false;
  }

  // Reject ISO-like dates or timestamps (e.g. 2026-12-11 14:22:10 or 2026-12-11-123456)
  if (/^(?:19|20)\d{2}[-./](?:0[1-9]|1[0-2])[-./](?:0[1-9]|[12]\d|3[01])/.test(trimmed)) {
    return false;
  }

  // If separators exist, enforce sane card grouping (4-4-4-4, 4-6-5, 4-4-4-4-3, etc.)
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
    // Bare continuous numbers must be standard 15 or 16 digit card length
    return false;
  }

  return isValidLuhn(digits);
}

/**
 * Checks whether an IPv4 match is likely a software version like "v1.2.3.4" or "ver 1.0.0.1".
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
 * Validates Russian and international phone matches to avoid matching random integers or dates.
 * @param {string} raw
 * @returns {boolean}
 */
function isLikelyPhone(raw) {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');

  // Russian phone: +7... or 8... (11 digits)
  if (trimmed.startsWith('+7')) {
    return digits.length === 11;
  }
  if (trimmed.startsWith('8')) {
    // Require formatting separators for leading 8 so raw 11-digit numeric IDs aren't flagged
    return digits.length === 11 && /[\s()-]/.test(trimmed);
  }

  // Other international phone numbers (+1, +44, +49, +380, +375, etc.)
  if (trimmed.startsWith('+')) {
    if (digits.length < 10 || digits.length > 15) {
      return false;
    }
    // Reject obvious mathematical expressions like "+1000000000" without separators if > 12 or repeating zeros
    if (/^(\d)\1{6,}$/.test(digits.slice(1))) {
      return false;
    }
    return true;
  }

  return false;
}

const SECRET_RULES = [
  {
    id: 'openai',
    category: CATEGORIES.SECRETS,
    regex: /\bsk-(?:proj|svcacct|admin|ant)-[A-Za-z0-9_-]{16,}\b|\bsk-[A-Za-z0-9]{20,}\b/g,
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
    id: 'telegram_bot',
    category: CATEGORIES.SECRETS,
    regex: /\b\d{8,11}:AA[A-Za-z0-9_-]{30,45}\b/g,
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
];

const PII_RULES = [
  {
    id: 'email',
    category: CATEGORIES.PII,
    regex: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}\b/g,
  },
  {
    id: 'card',
    category: CATEGORIES.PII,
    regex: /(?<![\dA-Za-z])(?:\d[ -]?){13,19}(?![\dA-Za-z])/g,
    validate: (matchText) => isLikelyCardNumber(matchText),
  },
  {
    id: 'phone_ru',
    category: CATEGORIES.PII,
    regex: /(?<![\dA-Za-z+])(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)/g,
    validate: (matchText) => isLikelyPhone(matchText),
  },
  {
    id: 'phone_intl',
    category: CATEGORIES.PII,
    regex: /(?<![\dA-Za-z+])\+[1-9]\d{0,2}[\s(-]+\d{2,4}[\s)-]+\d{2,4}(?:[\s-]+\d{2,4}){1,2}(?!\d)/g,
    validate: (matchText) => isLikelyPhone(matchText),
  },
  {
    id: 'ipv4',
    category: CATEGORIES.PII,
    regex: /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\d.])/g,
    validate: (_matchText, text, index) => !isVersionPrefixed(text, index),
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

/**
 * Runs a list of regex rules against text and collects candidate matches.
 * @param {string} text
 * @param {Array} rules
 * @returns {Array<{start: number, end: number, text: string, category: string, rule: string}>}
 */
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

/**
 * Builds and runs custom stop-word matching (case-insensitive, Unicode-safe).
 * @param {string} text
 * @param {string[]} customWords
 * @returns {Array<{start: number, end: number, text: string, category: string, rule: string}>}
 */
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

/**
 * Resolves overlapping matches by priority, then span length, returning sorted non-overlapping ranges.
 * @param {Array<{start: number, end: number, text: string, category: string, rule: string}>} candidates
 * @returns {Array<{start: number, end: number, text: string, category: string, rule: string}>}
 */
function resolveOverlaps(candidates) {
  if (candidates.length <= 1) {
    return candidates;
  }

  const ranked = [...candidates].sort((a, b) => {
    const lenDiff = (b.end - b.start) - (a.end - a.start);
    if (lenDiff !== 0) {
      return lenDiff;
    }
    const prioDiff = (CATEGORY_PRIORITY[b.category] || 0) - (CATEGORY_PRIORITY[a.category] || 0);
    if (prioDiff !== 0) {
      return prioDiff;
    }
    return a.start - b.start;
  });

  const accepted = [];
  for (const item of ranked) {
    const overlaps = accepted.some(
      (existing) => item.start < existing.end && item.end > existing.start
    );
    if (!overlaps) {
      accepted.push(item);
    }
  }

  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}

/**
 * Finds all non-overlapping sensitive spans in a text string according to config.
 * @param {string} text
 * @param {Partial<typeof DEFAULT_CONFIG>} [config]
 * @returns {Array<{start: number, end: number, text: string, category: string, rule: string}>}
 */
function findMatches(text, config = DEFAULT_CONFIG) {
  if (typeof text !== 'string' || text.length === 0) {
    return [];
  }

  const opts = {
    secrets: config.secrets ?? DEFAULT_CONFIG.secrets,
    pii: config.pii ?? DEFAULT_CONFIG.pii,
    finance: config.finance ?? DEFAULT_CONFIG.finance,
    customWords: config.customWords ?? DEFAULT_CONFIG.customWords,
  };

  const candidates = [];

  if (opts.secrets) {
    candidates.push(...runRules(text, SECRET_RULES));
  }
  if (opts.pii) {
    candidates.push(...runRules(text, PII_RULES));
  }
  if (opts.finance) {
    candidates.push(...runRules(text, FINANCE_RULES));
  }
  if (Array.isArray(opts.customWords) && opts.customWords.length > 0) {
    candidates.push(...runCustomWords(text, opts.customWords));
  }

  return resolveOverlaps(candidates);
}

/**
 * Convenience helper returning matches and per-category counts.
 * @param {string} text
 * @param {Partial<typeof DEFAULT_CONFIG>} [config]
 */
function scanText(text, config = DEFAULT_CONFIG) {
  const matches = findMatches(text, config);
  const counts = {
    [CATEGORIES.SECRETS]: 0,
    [CATEGORIES.PII]: 0,
    [CATEGORIES.FINANCE]: 0,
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
  DEFAULT_CONFIG,
  escapeRegExp,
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
    DEFAULT_CONFIG,
    escapeRegExp,
    isValidLuhn,
    isLikelyCardNumber,
    isLikelyPhone,
    findMatches,
    scanText,
  };
}
