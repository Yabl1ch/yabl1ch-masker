import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  CATEGORIES,
  DEFAULT_CONFIG,
  migrateConfig,
  isDomainPaused,
  setDomainPaused,
  shouldMaskMediaSize,
  isValidLuhn,
  isLikelyCardNumber,
  isLikelyPhone,
  isLikelyDynamicId,
  isSafeSelectorString,
  buildSelectorFromChain,
  findMatches,
  scanText,
} from '../src/detectors.js';

const ALL_OFF = Object.freeze({
  finance: false,
  contacts: false,
  cards: false,
  secrets: false,
  customWords: [],
});

test('01. Luhn validator accepts valid cards and rejects invalid/all-zero sequences', () => {
  assert.equal(isValidLuhn('4532 0151 1283 0366'), true);  // Visa
  assert.equal(isValidLuhn('5425 2334 3010 9903'), true);  // Mastercard
  assert.equal(isValidLuhn('2200 7004 1234 5679'), true);  // Mir
  assert.equal(isValidLuhn('3782 822463 10005'), true);    // Amex 15 digits

  assert.equal(isValidLuhn('4532 0151 1283 0367'), false); // Bad check digit
  assert.equal(isValidLuhn('0000 0000 0000 0000'), false); // All zeros
  assert.equal(isValidLuhn('4444 4444 4444 4444'), false); // Repeating digits
  assert.equal(isValidLuhn('1234567890'), false);          // Too short
});

test('02. Card heuristic distinguishes real grouped/16-digit cards from dates and IDs', () => {
  assert.equal(isLikelyCardNumber('4532 0151 1283 0366'), true);
  assert.equal(isLikelyCardNumber('4532-0151-1283-0366'), true);
  assert.equal(isLikelyCardNumber('4532015112830366'), true);

  assert.equal(isLikelyCardNumber('2026-12-11-123456'), false);
  assert.equal(isLikelyCardNumber('9988776655443322'), false);
  assert.equal(isLikelyCardNumber('4532 0151 1283 0367'), false);
});

test('03. Detects OpenAI and Anthropic API keys', () => {
  const openaiProj = ['sk', 'proj', 'AbCdEf1234567890_XyZ9876543210abcd'].join('-');
  const openaiLegacy = ['sk', 'AbCdEf1234567890GhIjKlMnOpQr'].join('-');
  const anthropicKey = ['sk', 'ant', 'api03', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'].join('-');

  const m1 = findMatches(`OPENAI_API_KEY=${openaiProj}`, { ...ALL_OFF, secrets: true });
  const m2 = findMatches(`legacy ${openaiLegacy}`, { ...ALL_OFF, secrets: true });
  const m3 = findMatches(`ANTHROPIC_API_KEY=${anthropicKey}`, { ...ALL_OFF, secrets: true });

  assert.equal(m1[0]?.rule, 'openai');
  assert.equal(m2[0]?.rule, 'openai');
  assert.equal(m3[0]?.rule, 'anthropic');
});

test('04. Detects GitHub, Google, AWS, Slack, Stripe, JWT and Bearer tokens', () => {
  const samples = [
    ['github', `token ${['ghp', '1234567890abcdefABCDEF1234567890abcd'].join('_')}`],
    ['github', `pat ${['github', 'pat', '11ABCDEF0123456789', 'abcdefghijklmnopQRSTUV1234567890'].join('_')}`],
    ['google_api', `key ${'AIza' + 'SyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe'}`],
    ['jwt', ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6Ikl2YW4ifQ', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('.')],
    ['aws_key', `AWS_ACCESS_KEY_ID=${'AKIA' + 'IOSFODNN7EXAMPLE'}`],
    ['slack_token', ['xoxb', '123456789012', '123456789012', 'abcdefABCDEF1234567890ab'].join('-')],
    ['stripe_key', ['sk', 'live', '51H7xYzAbCdEfGhIjKlMnOpQrStUv'].join('_')],
    ['bearer_token', `Authorization: ${'Bearer ' + 'AbCdEf1234567890_xyz9876543210+/=='}`],
  ];

  for (const [expectedRule, text] of samples) {
    const matches = findMatches(text, { ...ALL_OFF, secrets: true });
    assert.ok(
      matches.some((m) => m.category === CATEGORIES.SECRETS && m.rule === expectedRule),
      `Expected rule "${expectedRule}" to match in: ${text}`
    );
  }
});

test('05. Detects Telegram Bot tokens, initData, and Supabase keys', () => {
  const tgPlain = '7123456789' + ':AA' + 'HdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_';
  const tgUrl = `https://api.telegram.org/${'bot7123456789' + ':AA' + 'HdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_'}/getMe`;
  const tgInitData =
    'query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A279058397%7D&auth_date=1700000000&hash=' +
    'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const sbPub = ['sb', 'publishable', 'AbCdEfGhIjKlMnOpQrStUv'].join('_');
  const sbSec = ['sb', 'secret', '9kLmN2pQrStUvWxYz0123456789'].join('_');

  assert.equal(findMatches(tgPlain, { ...ALL_OFF, secrets: true })[0]?.rule, 'telegram_bot');
  assert.equal(findMatches(tgUrl, { ...ALL_OFF, secrets: true })[0]?.rule, 'telegram_bot');
  assert.equal(findMatches(tgInitData, { ...ALL_OFF, secrets: true })[0]?.rule, 'telegram_initdata');
  assert.equal(findMatches(`SUPABASE_KEY=${sbPub}`, { ...ALL_OFF, secrets: true })[0]?.rule, 'supabase_key');
  assert.equal(findMatches(`SUPABASE_SECRET=${sbSec}`, { ...ALL_OFF, secrets: true })[0]?.rule, 'supabase_key');
});

test('06. Contacts toggle detects emails and RU/international phones independently from cards', () => {
  const sample =
    'Почта alexey.morozov+vip@billing.vector-crm.ru, тел +7 (916) 482-19-30, 8-999-555-44-33, +1 415 555 2671. Карта 4532 0151 1283 0366. Заказ 81234567890.';
  assert.equal(isLikelyPhone('81234567890'), false);

  const contactsOnly = findMatches(sample, { ...ALL_OFF, contacts: true });
  assert.equal(contactsOnly.length, 4);
  assert.ok(contactsOnly.every((m) => m.category === CATEGORIES.CONTACTS));

  const cardsOnly = findMatches(sample, { ...ALL_OFF, cards: true });
  assert.equal(cardsOnly.length, 1);
  assert.equal(cardsOnly[0].category, CATEGORIES.CARDS);
  assert.equal(cardsOnly[0].text, '4532 0151 1283 0366');
});

test('07. IPv4 addresses belong to secrets toggle and skip software versions', () => {
  const text = 'Узел 185.42.104.19 (резерв 10.0.14.22), сборка v2.4.1.0, релиз ver 10.2.0.1, ошибка 999.10.20.30';
  const contactsOnly = findMatches(text, { ...ALL_OFF, contacts: true, cards: true });
  assert.equal(contactsOnly.length, 0);

  const secretsOnly = findMatches(text, { ...ALL_OFF, secrets: true });
  assert.deepEqual(
    secretsOnly.map((m) => m.text),
    ['185.42.104.19', '10.0.14.22']
  );
  assert.ok(secretsOnly.every((m) => m.category === CATEGORIES.SECRETS));
});

test('08. Finance toggle detects currency amounts independently', () => {
  const text = 'Баланс: 482 950 ₽, Выплата: $12,450.00, Списание: -1 200 руб., Евро: €890.50, Крипто: 1 540 USDT, USD: 250 USD';
  assert.equal(findMatches(text, { ...ALL_OFF, secrets: true, contacts: true, cards: true }).length, 0);

  const onMatches = findMatches(text, { ...ALL_OFF, finance: true });
  assert.equal(onMatches.length, 6);
  assert.ok(onMatches.every((m) => m.category === CATEGORIES.FINANCE));
});

test('09. Custom words support Cyrillic, Latin, multi-word phrases and regex metacharacters', () => {
  const text = 'Договор с ООО "Вектор+" (client-vip.ru). Контакт: Сергей Петров. Короткое "а" не скрываем.';
  const matches = findMatches(text, {
    ...ALL_OFF,
    customWords: ['ооо "вектор+"', 'Сергей Петров', 'client-vip.ru', 'а'],
  });

  assert.deepEqual(
    matches.map((m) => m.text),
    ['ООО "Вектор+"', 'client-vip.ru', 'Сергей Петров']
  );
});

test('10. Zero false positives on dates, order IDs, invalid cards, versions, and plain numbers', () => {
  const benignText = [
    'Дата отчёта: 2026-12-11 и 11.12.2026 14:35:00',
    'Временная метка: 20261211142210',
    'Номер заказа #81234567890 и транзакция ID 9988776655443322',
    'Невалидная карта: 4532 0151 1283 0367',
    'Версия сборки v1.2.3.4 и релиз ver 10.2.0.1',
    'Невалидный IP: 999.10.20.30',
    'Обычные числа: 1500 пользователей, 42 задачи, 100% готово',
  ].join('\n');

  const matches = findMatches(benignText, {
    finance: true,
    contacts: true,
    cards: true,
    secrets: true,
    customWords: [],
  });

  assert.deepEqual(matches, []);
});

test('11. Resolves overlapping matches by longest span and returns per-category counts', () => {
  const key = ['sk', 'proj', 'AbCdEf1234567890_XyZ9876543210abcd'].join('-');
  const text = `Ключ ${key} для client@example.com карта 4532 0151 1283 0366 баланс 50 000 ₽`;
  const { matches, counts } = scanText(text, {
    finance: true,
    contacts: true,
    cards: true,
    secrets: true,
    customWords: ['AbCdEf123456', 'example.com'],
  });

  assert.equal(matches.length, 4);
  assert.equal(counts.secrets, 1);
  assert.equal(counts.contacts, 1);
  assert.equal(counts.cards, 1);
  assert.equal(counts.finance, 1);
  assert.equal(counts.total, 4);
});

test('12. Dynamic ID detector rejects auto-generated React IDs, UUIDs and hashes', () => {
  assert.equal(isLikelyDynamicId('billing-summary'), false);
  assert.equal(isLikelyDynamicId('manualDemoBlock'), false);

  assert.equal(isLikelyDynamicId(':r0:'), true);
  assert.equal(isLikelyDynamicId('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isLikelyDynamicId('chunk_a1b2c3d4e5f6a7b8'), true);
  assert.equal(isLikelyDynamicId('12345678'), true);
});

test('13. Stable CSS selector builder prefers clean IDs and data-testid, strips ym-* classes', () => {
  const byId = buildSelectorFromChain([
    { tag: 'div', id: 'manualDemoBlock', classes: ['note-box', 'ym-blur-manual'], nthOfType: 1 },
  ]);
  assert.equal(byId, '#manualDemoBlock');

  const byTestId = buildSelectorFromChain([
    { tag: 'section', id: ':r12:', testId: 'client-balance-card', classes: ['ym-blur-manual'], nthOfType: 2 },
  ]);
  assert.equal(byTestId, 'section[data-testid="client-balance-card"]');

  const byChain = buildSelectorFromChain([
    { tag: 'div', id: '', classes: ['kv-row', 'ym-blur-manual', 'active'], nthOfType: 3 },
    { tag: 'div', id: '', classes: ['kv-list'], nthOfType: 1 },
    { tag: 'section', id: 'crm-panel', classes: ['card'], nthOfType: 1 },
  ]);
  assert.equal(byChain, '#crm-panel > div.kv-list:nth-of-type(1) > div.kv-row:nth-of-type(3)');
});

test('14. Selector syntax validator rejects unbalanced or unsafe selector strings', () => {
  assert.equal(isSafeSelectorString('#manualDemoBlock'), true);
  assert.equal(isSafeSelectorString('div.card > p:nth-of-type(2)'), true);
  assert.equal(isSafeSelectorString('section[data-testid="balance"]'), true);

  assert.equal(isSafeSelectorString(''), false);
  assert.equal(isSafeSelectorString('div[data-x="1"'), false);
  assert.equal(isSafeSelectorString('div:nth-of-type(2'), false);
  assert.equal(isSafeSelectorString('body { display: none; }'), false);
});

test('15. DEFAULT_CONFIG enables Stream Mode, finance, contacts, cards, secrets and disables inputs/media by default', () => {
  assert.equal(DEFAULT_CONFIG.streamMode, true);
  assert.equal(DEFAULT_CONFIG.finance, true);
  assert.equal(DEFAULT_CONFIG.contacts, true);
  assert.equal(DEFAULT_CONFIG.cards, true);
  assert.equal(DEFAULT_CONFIG.secrets, true);
  assert.equal(DEFAULT_CONFIG.inputs, false);
  assert.equal(DEFAULT_CONFIG.media, false);
  assert.deepEqual(DEFAULT_CONFIG.pausedDomains, []);
});

test('16. migrateConfig smoothly upgrades legacy v1.0-v1.2 `pii` setting into `contacts` + `cards`', () => {
  const fromLegacyOff = migrateConfig({ pii: false, secrets: true, finance: false });
  assert.equal(fromLegacyOff.contacts, false);
  assert.equal(fromLegacyOff.cards, false);
  assert.equal(fromLegacyOff.secrets, true);
  assert.equal(fromLegacyOff.finance, false);
  assert.equal(fromLegacyOff.inputs, false);
  assert.equal(fromLegacyOff.media, false);

  const fromLegacyOn = migrateConfig({ pii: true });
  assert.equal(fromLegacyOn.contacts, true);
  assert.equal(fromLegacyOn.cards, true);
  assert.equal(fromLegacyOn.streamMode, true);

  // Explicit new flags take precedence over legacy pii
  const mixed = migrateConfig({ pii: true, cards: false, contacts: true });
  assert.equal(mixed.contacts, true);
  assert.equal(mixed.cards, false);
});

test('17. Legacy findMatches({ pii: true }) remains backward-compatible', () => {
  const sample = 'mail@test.ru и карта 4532 0151 1283 0366';
  const m = findMatches(sample, { pii: true, secrets: false, finance: false });
  assert.equal(m.length, 2);
});

test('18. Per-domain pause helpers normalize case, deduplicate, and toggle cleanly', () => {
  assert.equal(isDomainPaused('App.Example.COM', ['app.example.com']), true);
  assert.equal(isDomainPaused('other.example.com', ['app.example.com']), false);
  assert.equal(isDomainPaused('example.com', []), false);

  const added = setDomainPaused('Dashboard.Site.RU', ['github.com'], true);
  assert.deepEqual(added, ['github.com', 'dashboard.site.ru']);

  const deduped = setDomainPaused('dashboard.site.ru', added, true);
  assert.deepEqual(deduped, ['github.com', 'dashboard.site.ru']);

  const removed = setDomainPaused('DASHBOARD.SITE.RU', deduped, false);
  assert.deepEqual(removed, ['github.com']);
});

test('19. shouldMaskMediaSize skips tiny UI icons (<= 24x24px) and masks photos/avatars', () => {
  assert.equal(shouldMaskMediaSize(16, 16), false);
  assert.equal(shouldMaskMediaSize(24, 24), false);
  assert.equal(shouldMaskMediaSize(0, 0), false);

  assert.equal(shouldMaskMediaSize(25, 24), true);
  assert.equal(shouldMaskMediaSize(64, 64), true);
  assert.equal(shouldMaskMediaSize(320, 180), true);
});

test('20. Performance benchmark: scans 50 KB of realistic mixed text in under 20 ms', () => {
  const key = ['sk', 'proj', 'AbCdEf1234567890_XyZ9876543210abcd'].join('-');
  const line =
    `Отчёт 2026-12-11 v2.4.1.0 | ООО "Вектор Плюс" | Клиент: a.morozov@vector-plus.ru | ` +
    `Тел: +7 (916) 482-19-30 | Баланс: 482 950 ₽ | Ключ: ${key} | IP: 185.42.104.19 | Карта: 4532 0151 1283 0366.\n`;
  const repeatCount = Math.ceil((50 * 1024) / Buffer.byteLength(line, 'utf8'));
  const payload = line.repeat(repeatCount);
  assert.ok(Buffer.byteLength(payload, 'utf8') >= 50 * 1024);

  findMatches(line, { finance: true, contacts: true, cards: true, secrets: true, customWords: ['ООО "Вектор Плюс"'] });

  const t0 = performance.now();
  const matches = findMatches(payload, {
    finance: true,
    contacts: true,
    cards: true,
    secrets: true,
    customWords: ['ООО "Вектор Плюс"'],
  });
  const elapsedMs = performance.now() - t0;

  assert.ok(matches.length >= repeatCount * 7, `Expected >= ${repeatCount * 7} matches, got ${matches.length}`);
  assert.ok(elapsedMs < 20, `50 KB scan took ${elapsedMs.toFixed(2)} ms (limit: 20 ms)`);
});
