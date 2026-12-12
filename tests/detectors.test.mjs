import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CATEGORIES,
  isValidLuhn,
  findMatches,
  scanText,
} from '../src/detectors.js';

test('Luhn validator accepts valid cards and rejects invalid/all-zero sequences', () => {
  assert.equal(isValidLuhn('4532 0151 1283 0366'), true);  // Visa
  assert.equal(isValidLuhn('5425 2334 3010 9903'), true);  // Mastercard
  assert.equal(isValidLuhn('2200 7004 1234 5679'), true);  // Mir (valid Luhn)
  assert.equal(isValidLuhn('3782 822463 10005'), true);    // Amex 15 digits

  assert.equal(isValidLuhn('4532 0151 1283 0367'), false); // Bad check digit
  assert.equal(isValidLuhn('0000 0000 0000 0000'), false); // All zeros
  assert.equal(isValidLuhn('1234567890'), false);          // Too short
});

test('Detects all supported API keys and tokens', () => {
  // Build synthetic test tokens dynamically so static repository scanners do not false-positive on test fixtures
  const samples = [
    ['openai', `OPENAI_API_KEY=${['sk', 'proj', 'AbCdEf1234567890_XyZ9876543210abcd'].join('-')}`],
    ['openai', `legacy key ${['sk', 'AbCdEf1234567890GhIjKlMnOpQr'].join('-')}`],
    ['github', `token ${['ghp', '1234567890abcdefABCDEF1234567890abcd'].join('_')}`],
    ['github', `pat ${['github', 'pat', '11ABCDEF0123456789', 'abcdefghijklmnopQRSTUV1234567890'].join('_')}`],
    ['google_api', `key ${'AIza' + 'SyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe'}`],
    ['telegram_bot', `BOT_TOKEN=${'7123456789' + ':AA' + 'HdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'}`],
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

test('Detects PII: emails, RU/international phones, Luhn cards, and IPv4', () => {
  const sample = [
    'Клиент: alexey.morozov@vector-crm.ru',
    'Мобильный: +7 (916) 482-19-30 и резервный 8-999-555-44-33 и +79151112233',
    'Офис US: +1 415 555 2671',
    'Карта оплаты: 4532 0151 1283 0366',
    'Сервер БД: 185.42.104.19',
  ].join('\n');

  const { matches, counts } = scanText(sample, { secrets: false, pii: true, finance: false });
  const rules = matches.map((m) => m.rule);

  assert.ok(rules.includes('email'));
  assert.ok(rules.includes('card'));
  assert.ok(rules.includes('ipv4'));
  assert.equal(rules.filter((r) => r === 'phone_ru').length, 3);
  assert.equal(rules.filter((r) => r === 'phone_intl').length, 1);
  assert.equal(counts.pii, 7);
});

test('Detects financial amounts when finance mode is enabled', () => {
  const text = 'Баланс: 482 950 ₽, Выплата: $12,450.00, Списание: -1 200 руб., Евро: €890.50, Крипто: 1 540 USDT';
  const offMatches = findMatches(text, { secrets: true, pii: true, finance: false });
  assert.equal(offMatches.length, 0);

  const onMatches = findMatches(text, { secrets: false, pii: false, finance: true });
  assert.equal(onMatches.length, 5);
  assert.ok(onMatches.every((m) => m.category === CATEGORIES.FINANCE));
});

test('Detects custom stop-words with Cyrillic, Latin, phrases and regex symbols', () => {
  const text = 'Договор с ООО "Вектор+" (client-vip.ru). Контакт: Сергей Петров.';
  const matches = findMatches(text, {
    secrets: false,
    pii: false,
    finance: false,
    customWords: ['ооо "вектор+"', 'Сергей Петров', 'client-vip.ru'],
  });

  assert.equal(matches.length, 3);
  assert.deepEqual(
    matches.map((m) => m.text),
    ['ООО "Вектор+"', 'client-vip.ru', 'Сергей Петров']
  );
});

test('Zero false positives on dates, order IDs, invalid cards, versions, and plain numbers', () => {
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

test('Resolves overlapping matches deterministically without corrupting indices', () => {
  const text = 'Ключ sk-proj-AbCdEf1234567890_XyZ9876543210abcd для client@example.com';
  const matches = findMatches(text, {
    secrets: true,
    pii: true,
    finance: false,
    customWords: ['AbCdEf123456', 'example.com'],
  });

  assert.equal(matches.length, 2);
  assert.equal(matches[0].category, CATEGORIES.SECRETS);
  assert.equal(matches[0].text, 'sk-proj-AbCdEf1234567890_XyZ9876543210abcd');
  assert.equal(matches[1].category, CATEGORIES.PII);
  assert.equal(matches[1].text, 'client@example.com');
  assert.ok(matches[0].end <= matches[1].start);
});
