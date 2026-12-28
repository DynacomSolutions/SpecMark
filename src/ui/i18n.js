import enGB from './locales/en-GB.js';
import th from './locales/th.js';

export const DEFAULT_LOCALE = 'en-GB';
export const SUPPORTED_LOCALES = ['en-GB', 'th'];
export const LOCALE_STORAGE_KEY = 'specmark.locale';

export const catalogues = {
  'en-GB': enGB,
  th,
};

const listeners = new Set();

function normalizeLocale(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === 'th' || trimmed.startsWith('th-')) return 'th';
  if (trimmed === 'en' || trimmed.startsWith('en-')) return 'en-GB';
  return null;
}

function readStoredLocale() {
  try {
    return normalizeLocale(globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function detectBrowserLocale() {
  try {
    return normalizeLocale(globalThis.navigator?.language);
  } catch {
    return null;
  }
}

export function detectLocale() {
  return readStoredLocale() ?? detectBrowserLocale() ?? DEFAULT_LOCALE;
}

let currentLocale = detectLocale();

function syncDocumentLang(locale) {
  try {
    if (globalThis.document?.documentElement) {
      globalThis.document.documentElement.lang = locale;
    }
  } catch {
    // Safe no-op in non-DOM environments.
  }
}

export function getLocale() {
  return currentLocale;
}

export function setLocale(locale, { persist = true, notify = true } = {}) {
  const next = normalizeLocale(locale) ?? DEFAULT_LOCALE;
  currentLocale = next;
  if (persist) {
    try {
      globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Storage may be disabled or unavailable.
    }
  }
  syncDocumentLang(next);
  if (notify) {
    for (const listener of [...listeners]) {
      listener(next);
    }
  }
  return next;
}

export function onLocaleChange(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function interpolate(template, params) {
  if (!params || typeof template !== 'string') return template;
  return template.replace(/\{(\w+)\}/g, (match, name) => (
    Object.hasOwn(params, name) ? String(params[name]) : match
  ));
}

export function t(key, params) {
  const active = catalogues[currentLocale] ?? catalogues[DEFAULT_LOCALE];
  const fallback = catalogues[DEFAULT_LOCALE];
  const template = Object.hasOwn(active, key)
    ? active[key]
    : (Object.hasOwn(fallback, key) ? fallback[key] : key);
  return interpolate(template, params);
}

export function tp(baseKey, count, params = {}) {
  const key = count === 1 ? `${baseKey}.one` : `${baseKey}.other`;
  return t(key, { count, ...params });
}

export function formatNumberIntl(value, options = {}) {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat(currentLocale, options).format(value);
}

export function formatCurrencyIntl(value, currency = 'USD', options = {}) {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat(currentLocale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    ...options,
  }).format(value);
}

export function formatDateTimeIntl(value, options = {}) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(typeof value === 'number' ? value : Date.parse(value));
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(currentLocale, options).format(date);
}

export function applyStaticTranslations(root = globalThis.document) {
  syncDocumentLang(currentLocale);
  if (!root?.querySelectorAll) return;
  for (const node of root.querySelectorAll('[data-i18n]')) {
    node.textContent = t(node.getAttribute('data-i18n'));
  }
  for (const node of root.querySelectorAll('[data-i18n-title]')) {
    node.setAttribute('title', t(node.getAttribute('data-i18n-title')));
  }
  for (const node of root.querySelectorAll('[data-i18n-aria-label]')) {
    node.setAttribute('aria-label', t(node.getAttribute('data-i18n-aria-label')));
  }
  for (const node of root.querySelectorAll('[data-i18n-placeholder]')) {
    node.setAttribute('placeholder', t(node.getAttribute('data-i18n-placeholder')));
  }
  const metaDesc = root.querySelector?.('meta[name="description"]');
  if (metaDesc) metaDesc.setAttribute('content', t('meta.description'));
}
