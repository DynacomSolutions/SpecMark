import test from 'node:test';
import assert from 'node:assert/strict';

import enGB from '../src/ui/locales/en-GB.js';
import th from '../src/ui/locales/th.js';
import { creativeBriefs } from '../src/scenarios/creative-briefs.js';
import { formatEffortValue } from '../src/ui/view.js';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  detectLocale,
  formatCurrencyIntl,
  formatDateTimeIntl,
  formatNumberIntl,
  getLocale,
  interpolate,
  onLocaleChange,
  setLocale,
  t,
  tp,
} from '../src/ui/i18n.js';

function placeholders(str) {
  return [...String(str).matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
}

// Keys where identical text in en-GB and th is intentional (proper nouns, acronyms, language switch labels, punctuation-only).
const ALLOWED_IDENTICAL_KEYS = new Set([
  'lang.en',
  'lang.th',
  'scenarios.cat.3D',
  'effort.xhigh',
  'mode.ultracode',
  'rich.code',
]);

test('i18n catalogues have exact key parity between en-GB and th', () => {
  const enKeys = Object.keys(enGB).sort();
  const thKeys = Object.keys(th).sort();

  const missingInTh = enKeys.filter(key => !Object.hasOwn(th, key));
  const extraInTh = thKeys.filter(key => !Object.hasOwn(enGB, key));

  assert.deepEqual(missingInTh, [], `Keys missing in th: ${missingInTh.join(', ')}`);
  assert.deepEqual(extraInTh, [], `Extra keys in th not present in en-GB: ${extraInTh.join(', ')}`);
  assert.equal(enKeys.length, thKeys.length);
  assert.ok(enKeys.length > 200, 'Expected comprehensive translation coverage');
});

test('i18n catalogues have placeholder parity and no empty strings', () => {
  for (const key of Object.keys(enGB)) {
    const enValue = enGB[key];
    const thValue = th[key];

    assert.equal(typeof enValue, 'string', `en-GB[${key}] must be a string`);
    assert.equal(typeof thValue, 'string', `th[${key}] must be a string`);
    assert.ok(enValue.trim().length > 0, `en-GB[${key}] must not be empty`);
    assert.ok(thValue.trim().length > 0, `th[${key}] must not be empty`);

    assert.deepEqual(
      placeholders(thValue),
      placeholders(enValue),
      `Placeholder mismatch for key "${key}": en-GB=${enValue} | th=${thValue}`,
    );
  }
});

test('Thai catalogue contains no untranslated English chrome strings', () => {
  const untranslated = [];
  for (const key of Object.keys(enGB)) {
    if (ALLOWED_IDENTICAL_KEYS.has(key)) continue;
    const enValue = enGB[key].trim();
    const thValue = th[key].trim();
    // Check keys that are purely technical placeholders like "{id} · v{version}" or "{value} · {label}".
    const stripped = thValue.replace(/\{[^}]+\}/g, '').replace(/[\s·\/:×v()—–\-+.,!?…0-9]/g, '');
    if (!stripped) continue;
    if (enValue === thValue) {
      untranslated.push(`${key}: "${enValue}"`);
      continue;
    }
    // Every visible Thai UI string should contain Thai script unless it's an intentional allowed key.
    const hasThai = /[\u0E00-\u0E7F]/.test(stripped);
    if (!hasThai) {
      untranslated.push(`${key}: "${thValue}" (no Thai script)`);
    }
  }
  assert.deepEqual(untranslated, [], `Untranslated strings in th:\n${untranslated.join('\n')}`);
});

test('i18n uses UK English spelling in en-GB', () => {
  const usPatterns = [
    /\bcolor\b/i,
    /\bcanceled\b/i,
    /\bcanceling\b/i,
    /\bsummarized\b/i,
    /\boptimize\b/i,
    /\bartifact\b/i,
    /\borganize\b/i,
    /\bprioritize\b/i,
    /\bbehavior\b/i,
  ];
  const violations = [];
  for (const [key, value] of Object.entries(enGB)) {
    for (const pattern of usPatterns) {
      if (pattern.test(value)) {
        violations.push(`${key}: "${value}" matched ${pattern}`);
      }
    }
  }
  assert.deepEqual(violations, [], `US English spellings found in en-GB:\n${violations.join('\n')}`);
});

test('i18n locale switching, interpolation, pluralisation, and Intl formatting', () => {
  const originalLocale = getLocale();
  const prevDoc = globalThis.document;
  const mockDoc = { documentElement: { lang: 'en-GB' } };
  globalThis.document = mockDoc;

  const events = [];
  const unsubscribe = onLocaleChange(next => events.push(next));

  try {
    assert.equal(DEFAULT_LOCALE, 'en-GB');
    assert.deepEqual(SUPPORTED_LOCALES, ['en-GB', 'th']);

    assert.equal(interpolate('Hello {name} ({count})', { name: 'SpecMark', count: 3 }), 'Hello SpecMark (3)');
    assert.equal(interpolate('Keep {missing}', {}), 'Keep {missing}');

    setLocale('en-GB', { persist: false });
    assert.equal(getLocale(), 'en-GB');
    assert.equal(mockDoc.documentElement.lang, 'en-GB');
    assert.equal(t('nav.benchmarks'), 'Benchmarks');
    assert.equal(tp('benchmarks.runCount', 1), '1 run');
    assert.equal(tp('benchmarks.runCount', 4), '4 runs');
    assert.equal(t('missing.key.check'), 'missing.key.check');

    setLocale('th', { persist: false });
    assert.equal(getLocale(), 'th');
    assert.equal(mockDoc.documentElement.lang, 'th');
    assert.equal(t('nav.benchmarks'), th['nav.benchmarks']);
    assert.equal(t('setup.selectedCount', { count: 3 }), interpolate(th['setup.selectedCount'], { count: 3 }));
    assert.equal(tp('benchmarks.runCount', 1), interpolate(th['benchmarks.runCount.one'], { count: 1 }));
    assert.equal(tp('benchmarks.runCount', 5), interpolate(th['benchmarks.runCount.other'], { count: 5 }));

    assert.ok(formatNumberIntl(1234.5).includes('1'));
    assert.ok(formatCurrencyIntl(1.25, 'USD').includes('1.25'));
    const formattedDate = formatDateTimeIntl('2026-12-22T23:30:00.000Z', { dateStyle: 'medium' });
    assert.ok(formattedDate && formattedDate !== '—');
    assert.equal(formatNumberIntl(NaN), '—');
    assert.equal(formatDateTimeIntl(null), '—');

    assert.deepEqual(events, ['en-GB', 'th']);
  } finally {
    unsubscribe();
    setLocale(originalLocale, { persist: false, notify: false });
    globalThis.document = prevDoc;
  }
});

test('detectLocale respects persisted selection then navigator.language then en-GB default', () => {
  const prevStorage = globalThis.localStorage;
  const prevNavigator = globalThis.navigator;
  const store = new Map();
  globalThis.localStorage = {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => store.set(key, String(value)),
  };

  try {
    Object.defineProperty(globalThis, 'navigator', { value: { language: 'fr-FR' }, configurable: true });
    assert.equal(detectLocale(), 'en-GB');

    Object.defineProperty(globalThis, 'navigator', { value: { language: 'th-TH' }, configurable: true });
    assert.equal(detectLocale(), 'th');

    store.set(LOCALE_STORAGE_KEY, 'en-GB');
    assert.equal(detectLocale(), 'en-GB');

    store.set(LOCALE_STORAGE_KEY, 'th');
    assert.equal(detectLocale(), 'th');
  } finally {
    globalThis.localStorage = prevStorage;
    Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
  }
});

test('all scenario categories in use have en-GB and th translations and Setup differs from Settings', () => {
  const categories = new Set([
    'Benchmark',
    'Planning',
    'Engineering',
    'Infrastructure',
    'Operations',
    'Release',
    ...creativeBriefs.map(brief => brief.category),
  ]);
  for (const category of categories) {
    const key = `scenarios.cat.${category}`;
    assert.ok(Object.hasOwn(enGB, key), `Missing en-GB translation for category "${category}" (${key})`);
    assert.ok(Object.hasOwn(th, key), `Missing th translation for category "${category}" (${key})`);
  }
  assert.notEqual(th['scenarios.backLabel'], th['settings.title'], 'Thai Setup and Settings labels must be distinct');
  assert.notEqual(th['run.backToSetup'], th['settings.title'], 'Thai Run back-to-Setup and Settings labels must be distinct');
});

test('formatEffortValue localises named efforts and preserves numeric budgets including 0', () => {
  const originalLocale = getLocale();
  try {
    setLocale('en-GB', { persist: false, notify: false });
    assert.equal(formatEffortValue('high', 'unconfirmed'), 'High');
    assert.equal(formatEffortValue(8000, 'unconfirmed'), 8000);
    assert.equal(formatEffortValue(0, 'unconfirmed'), 0);
    assert.equal(formatEffortValue(undefined, 'unconfirmed'), 'unconfirmed');
    assert.equal(formatEffortValue(null, 'unconfirmed'), 'unconfirmed');

    setLocale('th', { persist: false, notify: false });
    assert.equal(formatEffortValue('high', 'ยังไม่ยืนยัน'), th['effort.high']);
    assert.equal(formatEffortValue(8000, 'ยังไม่ยืนยัน'), 8000);
    assert.equal(formatEffortValue(0, 'ยังไม่ยืนยัน'), 0);
    assert.equal(formatEffortValue(undefined, 'ยังไม่ยืนยัน'), 'ยังไม่ยืนยัน');
  } finally {
    setLocale(originalLocale, { persist: false, notify: false });
  }
});
