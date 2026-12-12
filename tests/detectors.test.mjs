import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  CATEGORIES,
  DEFAULT_CONFIG,
  isDomainPaused,
  setDomainPaused,
  isValidLuhn,
  isLikelyCardNumber,
  isLikelyPhone,
  isLikelyDynamicId,
  isSafeSelectorString,
  buildSelectorFromChain,
  findMatches,
  scanText,
} from '../src/detectors.js';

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
  assert.equal(isLikelyCardNumber('9988776655443322'), false); // Leading 9 not a card network
  assert.equal(isLikelyCardNumber('4532 0151 1283 0367'), false);
});

test('03. Detects OpenAI and Anthropic API keys', () => {
  const openaiProj = ['sk', 'proj', 'AbCdEf1234567890_XyZ9876543210abcd'].join('-');
  const openaiLegacy = ['sk', 'AbCdEf1234567890GhIjKlMnOpQr'].join('-');
  const anthropicKey = ['sk', 'ant', 'api03', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'].join('-');

  const m1 = findMatches(`OPENAI_API_KEY=${openaiProj}`, { secrets: true, pii: false });
  const m2 = findMatches(`legacy ${openaiLegacy}`, { secrets: true, pii: false });
  const m3 = findMatches(`ANTHROPIC_API_KEY=${anthropicKey}`, { secrets: true, pii: false });

  assert.equal(m1[0]?.rule, 'openai');
  assert.equal(m2[0]?.rule, 'openai');
  assert.equal(m3[0]?.rule, 'anthropic');
});

test('04. Detects GitHub, Google, AWS, Slack, Stripe, JWT and Bearer tokens', () => {
  // Dynamically assembled synthetic tokens prevent static secret scanners from false-positiving on test fixtures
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
    const matches = findMatches(text, { secrets: true, pii: false, finance: false });
    assert.ok(
      matches.some((m) => m.category === CATEGORIES.SECRETS && m.rule === expectedRule),
      `Expected rule "${expectedRule}" to match in: ${text}`
    );
  }
});

test('05. Detects Telegram Bot tokens (plain and bot-prefixed), initData, and Supabase keys', () => {
  const tgPlain = '7123456789' + ':AA' + 'HdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_';
  const tgUrl = `https://api.telegram.org/${'bot7123456789' + ':AA' + 'HdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_'}/getMe`;
  const tgInitData =
    'query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A279058397%7D&auth_date=1700000000&hash=' +
    'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const sbPub = ['sb', 'publishable', 'AbCdEfGhIjKlMnOpQrStUv'].join('_');
  const sbSec = ['sb', 'secret', '9kLmN2pQrStUvWxYz0123456789'].join('_');

  assert.equal(findMatches(tgPlain, { secrets: true, pii: false })[0]?.rule, 'telegram_bot');
  assert.equal(findMatches(tgUrl, { secrets: true, pii: false })[0]?.rule, 'telegram_bot');
  assert.equal(findMatches(tgInitData, { secrets: true, pii: false })[0]?.rule, 'telegram_initdata');
  assert.equal(findMatches(`SUPABASE_KEY=${sbPub}`, { secrets: true, pii: false })[0]?.rule, 'supabase_key');
  assert.equal(findMatches(`SUPABASE_SECRET=${sbSec}`, { secrets: true, pii: false })[0]?.rule, 'supabase_key');
});

test('06. Detects emails across subdomains and plus-addressing', () => {
  const text = 'Отправьте отчёт на alexey.morozov+vip@billing.vector-crm.ru или support@company.io.';
  const matches = findMatches(text, { secrets: false, pii: true, finance: false });
  assert.deepEqual(
    matches.map((m) => m.text),
    ['alexey.morozov+vip@billing.vector-crm.ru', 'support@company.io']
  );
});

test('07. Detects Russian and international phone numbers without flagging bare numeric IDs', () => {
  assert.equal(isLikelyPhone('+7 (916) 482-19-30'), true);
  assert.equal(isLikelyPhone('+79151112233'), true);
  assert.equal(isLikelyPhone('8-999-555-44-33'), true);
  assert.equal(isLikelyPhone('+1 415 555 2671'), true);
  assert.equal(isLikelyPhone('81234567890'), false); // Unformatted 11-digit integer ID

  const sample = 'Телефоны: +7 (916) 482-19-30, 8-999-555-44-33, +79151112233, +1 415 555 2671. Заказ 81234567890.';
  const matches = findMatches(sample, { secrets: false, pii: true, finance: false });
  assert.equal(matches.length, 4);
});

test('08. Detects IPv4 addresses while ignoring version numbers and invalid octets', () => {
  const text = 'Узел 185.42.104.19 (резерв 10.0.14.22), сборка v2.4.1.0, релиз ver 10.2.0.1, ошибка 999.10.20.30';
  const matches = findMatches(text, { secrets: false, pii: true, finance: false });
  assert.deepEqual(
    matches.map((m) => m.text),
    ['185.42.104.19', '10.0.14.22']
  );
});

test('09. Detects financial amounts only when finance category is enabled', () => {
  const text = 'Баланс: 482 950 ₽, Выплата: $12,450.00, Списание: -1 200 руб., Евро: €890.50, Крипто: 1 540 USDT, USD: 250 USD';
  const offMatches = findMatches(text, { secrets: true, pii: true, finance: false });
  assert.equal(offMatches.length, 0);

  const onMatches = findMatches(text, { secrets: false, pii: false, finance: true });
  assert.equal(onMatches.length, 6);
  assert.ok(onMatches.every((m) => m.category === CATEGORIES.FINANCE));
});

test('10. Detects custom stop-words with Cyrillic, Latin, phrases and regex symbols', () => {
  const text = 'Договор с ООО "Вектор+" (client-vip.ru). Контакт: Сергей Петров. Короткое "а" не скрываем.';
  const matches = findMatches(text, {
    secrets: false,
    pii: false,
    finance: false,
    customWords: ['ооо "вектор+"', 'Сергей Петров', 'client-vip.ru', 'а'],
  });

  assert.deepEqual(
    matches.map((m) => m.text),
    ['ООО "Вектор+"', 'client-vip.ru', 'Сергей Петров']
  );
});

test('11. Zero false positives on dates, order IDs, invalid cards, versions, and plain numbers', () => {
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
    secrets: true,
    pii: true,
    finance: true,
    customWords: [],
  });

  assert.deepEqual(matches, []);
});

test('12. Resolves overlapping matches by longest span and returns accurate category counts', () => {
  const key = ['sk', 'proj', 'AbCdEf1234567890_XyZ9876543210abcd'].join('-');
  const text = `Ключ ${key} для client@example.com баланс 50 000 ₽`;
  const { matches, counts } = scanText(text, {
    secrets: true,
    pii: true,
    finance: true,
    customWords: ['AbCdEf123456', 'example.com'],
  });

  assert.equal(matches.length, 3);
  assert.equal(matches[0].category, CATEGORIES.SECRETS);
  assert.equal(matches[0].text, key);
  assert.equal(matches[1].category, CATEGORIES.PII);
  assert.equal(matches[1].text, 'client@example.com');
  assert.equal(matches[2].category, CATEGORIES.FINANCE);
  assert.equal(counts.total, 3);
  assert.ok(matches[0].end <= matches[1].start && matches[1].end <= matches[2].start);
});

test('13. Dynamic ID detector rejects auto-generated React IDs, UUIDs and hashes', () => {
  assert.equal(isLikelyDynamicId('billing-summary'), false);
  assert.equal(isLikelyDynamicId('manualDemoBlock'), false);

  assert.equal(isLikelyDynamicId(':r0:'), true);
  assert.equal(isLikelyDynamicId('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isLikelyDynamicId('chunk_a1b2c3d4e5f6a7b8'), true);
  assert.equal(isLikelyDynamicId('12345678'), true);
});

test('14. Stable CSS selector builder prefers clean IDs and data-testid, strips ym-* classes', () => {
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

test('15. Selector syntax validator rejects unbalanced or unsafe selector strings', () => {
  assert.equal(isSafeSelectorString('#manualDemoBlock'), true);
  assert.equal(isSafeSelectorString('div.card > p:nth-of-type(2)'), true);
  assert.equal(isSafeSelectorString('section[data-testid="balance"]'), true);

  assert.equal(isSafeSelectorString(''), false);
  assert.equal(isSafeSelectorString('div[data-x="1"'), false);
  assert.equal(isSafeSelectorString('div:nth-of-type(2'), false);
  assert.equal(isSafeSelectorString('body { display: none; }'), false);
});

test('16. Performance benchmark: scans 50 KB of realistic mixed text in under 20 ms', () => {
  const key = ['sk', 'proj', 'AbCdEf1234567890_XyZ9876543210abcd'].join('-');
  const line =
    `Отчёт 2026-12-11 v2.4.1.0 | ООО "Вектор Плюс" | Клиент: a.morozov@vector-plus.ru | ` +
    `Тел: +7 (916) 482-19-30 | Баланс: 482 950 ₽ | Ключ: ${key} | IP: 185.42.104.19 | Карта: 4532 0151 1283 0366.\n`;
  const repeatCount = Math.ceil((50 * 1024) / Buffer.byteLength(line, 'utf8'));
  const payload = line.repeat(repeatCount);
  assert.ok(Buffer.byteLength(payload, 'utf8') >= 50 * 1024, 'Payload should be at least 50 KB');

  // Warmup pass for V8 JIT
  findMatches(line, { secrets: true, pii: true, finance: true, customWords: ['ООО "Вектор Плюс"'] });

  const t0 = performance.now();
  const matches = findMatches(payload, {
    secrets: true,
    pii: true,
    finance: true,
    customWords: ['ООО "Вектор Плюс"'],
  });
  const elapsedMs = performance.now() - t0;

  assert.ok(matches.length >= repeatCount * 7, `Expected >= ${repeatCount * 7} matches, got ${matches.length}`);
  assert.ok(elapsedMs < 20, `50 KB scan took ${elapsedMs.toFixed(2)} ms (limit: 20 ms)`);
});

test('17. DEFAULT_CONFIG enables passive Stream Mode by default', () => {
  assert.equal(DEFAULT_CONFIG.streamMode, true);
  assert.equal(DEFAULT_CONFIG.secrets, true);
  assert.equal(DEFAULT_CONFIG.pii, true);
  assert.deepEqual(DEFAULT_CONFIG.pausedDomains, []);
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
