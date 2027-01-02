import { chat } from './providers/chat.js';
import { cliAgy } from './providers/cli-agy.js';
import { cliClaude } from './providers/cli-claude.js';
import { cliCodex } from './providers/cli-codex.js';
import { gemini } from './providers/gemini.js';
import { messages } from './providers/messages.js';
import { responses } from './providers/responses.js';
import { isTruncationStopReason, numberOrUndefined, text } from './providers/shared.js';
import { lookupPricingForCandidates } from './pricing.js';
import { redactText } from './storage/redact.js';

const protocols = new Map([
  ['chat-completions', chat],
  ['responses', responses],
  ['anthropic-messages', messages],
  ['gemini-generate-content', gemini],
  ['claude-cli', cliClaude],
  ['claude-sdk', cliClaude],
  ['agy-cli', cliAgy],
  ['codex-cli', cliCodex],
  ['codex-sdk', cliCodex],
]);
const RAW_OAUTH_HTTP_PROTOCOLS = new Set([
  'chat-completions',
  'anthropic-messages',
  'gemini-generate-content',
  'responses',
]);
const OAUTH_PROVIDERS = new Set(['claude', 'gemini', 'codex', 'grok', 'grokbuild', 'kimi']);
const OAUTH_CLI_PROTOCOL_BY_PROVIDER = new Map([
  ['claude', 'claude-cli'],
  ['gemini', 'agy-cli'],
  ['codex', 'codex-cli'],
]);
const OAUTH_PROVIDER_ALIASES = new Map([
  ['anthropic', 'claude'],
  ['claude', 'claude'],
  ['google', 'gemini'],
  ['google gemini', 'gemini'],
  ['gemini', 'gemini'],
  ['openai', 'codex'],
  ['codex', 'codex'],
  ['grok', 'grok'],
  ['xai', 'grok'],
  ['grokbuild', 'grokbuild'],
  ['kimi', 'kimi'],
  ['moonshot', 'kimi'],
  ['moonshot ai', 'kimi'],
  ['moonshotai', 'kimi'],
]);
const OAUTH_ROUTE_PATTERN = /^\/gateway\/(?:specmark-)?(claude|anthropic|gemini|google|codex|openai|grok|xai|grokbuild|kimi|moonshot)(?:\/|$)/i;
const CLI_DEFAULT_MODELS = new Map([
  ['claude', [
    { upstreamModel: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high', 'max'], modes: ['fast'], modeMap: { fast: { speed: 'fast' } } },
    { upstreamModel: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high', 'max'] },
    { upstreamModel: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', efforts: ['low', 'medium', 'high'] },
  ]],
  ['gemini', [
    { upstreamModel: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['minimal', 'low', 'medium', 'high'] },
    { upstreamModel: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['minimal', 'low', 'medium', 'high'] },
    { upstreamModel: 'gemini-4-helium', label: 'Gemini 4 Helium', efforts: ['minimal', 'low', 'medium', 'high'] },
  ]],
  ['codex', [
    { upstreamModel: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: ['low', 'medium', 'high', 'xhigh'] },
    { upstreamModel: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', efforts: ['low', 'medium', 'high', 'xhigh'] },
  ]],
]);
const safePath = /^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*\/?(?![\s\S])/;
const modelName = /^[A-Za-z0-9_-][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._:-]*)*$/;
const geminiModelName = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const geminiLevelOrder = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const geminiLevelIndex = new Map(geminiLevelOrder.map((level, index) => [level, index]));
const geminiLevelSuffix = /^(.+)-(minimal|low|medium|high|xhigh|max)$/i;
const geminiLabelLevelSuffix = /(?:\s*\(\s*(?:minimal|low|medium|high|xhigh|max)\s*\)|(?:\s*[-–—:]\s*|\s+)(?:minimal|low|medium|high|xhigh|max))$/i;
const modeName = /^[A-Za-z][A-Za-z0-9_-]*$/;
const ultraCode = /^ultra[\s_-]*code$/i;
const credentialAlias = /^[A-Z][A-Z0-9_]*$/;
const providerKeyPattern = /^SPECMARK_GATEWAY_KEY_([A-Z][A-Z0-9_]*)$/;
const nonChatModelPattern = /^(?:text-embedding|embedding|whisper|tts|dall-e|omni-moderation|text-moderation)/i;
const defaultDiscoveryTtlMs = 5 * 60 * 1000;
const defaultDiscoveryTimeoutMs = 10_000;
const providerSpecs = new Map([
  ['codex', { label: 'OpenAI', protocol: 'codex-cli', route: '/gateway/specmark-codex/v1', modelsPath: '/gateway/specmark-codex/models', fallbackModelsPaths: ['/gateway/specmark-codex/v1/models'] }],
  ['claude', { label: 'Anthropic', protocol: 'claude-cli', route: '/gateway/specmark-claude/v1', modelsPath: '/gateway/specmark-claude/v1/models', fallbackModelsPaths: ['/gateway/specmark-claude/models'], defaultMaxTokens: 8192, headers: { 'anthropic-version': '2023-06-01' } }],
  ['gemini', { label: 'Google', protocol: 'agy-cli', route: '/gateway/specmark-gemini/v1beta', modelsPath: '/gateway/specmark-gemini/v1beta/models' }],
  ['grok', { label: 'xAI', protocol: 'chat-completions', route: '/gateway/specmark-grok/xai/v1', modelsPath: '/gateway/specmark-grok/xai/v1/models', fallbackModelsPaths: ['/gateway/specmark-grok/xai/models', '/gateway/specmark-grok/models'] }],
  ['grokbuild', { label: 'Grok', protocol: 'chat-completions', route: '/gateway/specmark-grokbuild/v1', modelsPath: '/gateway/specmark-grokbuild/v1/models', fallbackModelsPaths: ['/gateway/specmark-grokbuild/models'] }],
  ['zai', { label: 'Z.ai', protocol: 'chat-completions', route: '/gateway/specmark-zai/v1', modelsPath: '/gateway/specmark-zai/v1/models', fallbackModelsPaths: ['/gateway/specmark-zai/models'] }],
  ['opencode', { label: 'OpenCode', protocol: 'chat-completions', route: '/gateway/specmark-opencode/v1', modelsPath: '/gateway/specmark-opencode/v1/models', fallbackModelsPaths: ['/gateway/specmark-opencode/models'] }],
  ['subq', { label: 'SubQ', protocol: 'chat-completions', route: '/gateway/specmark-subq/v1', modelsPath: '/gateway/specmark-subq/v1/models', fallbackModelsPaths: ['/gateway/specmark-subq/models'] }],
  ['basalt', { label: 'Basalt', protocol: 'chat-completions', route: '/gateway/specmark-basalt/v1', modelsPath: '/gateway/specmark-basalt/v1/models', fallbackModelsPaths: ['/gateway/specmark-basalt/models'] }],
  ['localllm', { label: 'LocalLLM', protocol: 'chat-completions', route: '/gateway/specmark-localllm/v1', modelsPath: '/gateway/specmark-localllm/v1/models', fallbackModelsPaths: ['/gateway/specmark-localllm/models'] }],
  ['bedrock', { label: 'Amazon Bedrock', protocol: 'chat-completions', route: '/gateway/specmark-bedrock/v1', modelsPath: '/gateway/specmark-bedrock/v1/models', fallbackModelsPaths: ['/gateway/specmark-bedrock/models'] }],
]);
const tokenFields = ['inputTokens', 'uncachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'reasoningTokens'];
const tariffFields = ['inputUsdPerMillion', 'cacheReadUsdPerMillion', 'cacheWriteUsdPerMillion',
  'outputUsdPerMillion', 'reasoningUsdPerMillion'];
const questionPrefix = '{"specmark_question":1,';
const questionHeader = questionPrefix + '"text":"';
const questionHeaderSpaces = new Set([0, questionPrefix.length, questionHeader.length - 2, questionHeader.length - 1]);
const jsonSpace = /^[ \t\r\n]$/;

class GatewayError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
    this.failureKind = ({
      CANCELLED: 'cancelled', TIMEOUT: 'timeout', INVALID_SETTINGS: 'invalid_request',
      UNKNOWN_MODEL: 'invalid_request', BUDGET_EXCEEDED: 'budget_exhausted',
      NOT_CONFIGURED: 'not_configured', UPSTREAM_UNAVAILABLE: 'upstream_unavailable',
    })[code] ?? 'upstream_error';
    this.retryable = code === 'UPSTREAM_UNAVAILABLE';
    Object.assign(this, details);
  }
}

function isDirectApiKeyProvider(slug, env = {}) {
  if (!slug) return false;
  const directFlag = env[`SPECMARK_DIRECT_API_KEY_${slug.toUpperCase().replace(/-/g, '_')}`];
  if (directFlag === '1' || directFlag === 'true') return true;
  const allowedList = typeof env.SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS === 'string'
    ? env.SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS.split(',').map(item => item.trim().toLowerCase()).filter(Boolean)
    : [];
  return allowedList.includes('*') || allowedList.includes(slug.toLowerCase());
}

function resolveOAuthProviderSlug(value) {
  if (typeof value !== 'string') return null;
  const norm = value.trim().toLowerCase().replace(/_/g, '-');
  if (!norm) return null;
  if (OAUTH_PROVIDER_ALIASES.has(norm)) return OAUTH_PROVIDER_ALIASES.get(norm);
  if (OAUTH_PROVIDERS.has(norm)) return norm;
  return null;
}

function detectOAuthProvider(entry, protocol, resolvedBase = '') {
  const credSlug = typeof entry?.credential === 'string'
    ? entry.credential.toLowerCase().replace(/_/g, '-')
    : '';
  const credOAuth = resolveOAuthProviderSlug(credSlug);
  if (credOAuth) return credOAuth;
  const effectiveRoute = typeof entry?.route === 'string'
    ? entry.route
    : (typeof resolvedBase === 'string' ? resolvedBase : '');
  const routeMatch = effectiveRoute ? OAUTH_ROUTE_PATTERN.exec(effectiveRoute) : null;
  if (routeMatch) {
    const routeOAuth = resolveOAuthProviderSlug(routeMatch[1]);
    if (routeOAuth) return routeOAuth;
  }
  const providerNorm = typeof entry?.provider === 'string' ? entry.provider.trim().toLowerCase() : '';
  const providerOAuth = resolveOAuthProviderSlug(providerNorm);
  if (providerOAuth) return providerOAuth;
  if (entry?.authMode === 'oauth') {
    if (protocol === 'anthropic-messages') return 'claude';
    if (protocol === 'gemini-generate-content') return 'gemini';
    if (protocol === 'responses') return 'codex';
    return credSlug || providerNorm || 'oauth';
  }
  return null;
}

function assertProtocolAllowed(entry, env = {}, resolvedBase = '') {
  const protocol = entry?.protocol ?? 'chat-completions';
  if (!RAW_OAUTH_HTTP_PROTOCOLS.has(protocol)) return;
  const effectiveRoute = typeof entry?.route === 'string'
    ? entry.route
    : (typeof resolvedBase === 'string' ? resolvedBase : '');
  const oauthProvider = detectOAuthProvider(entry, protocol, effectiveRoute);
  if (!oauthProvider) return;
  const isOAuthRoute = Boolean(effectiveRoute && OAUTH_ROUTE_PATTERN.test(effectiveRoute));
  if (!isOAuthRoute
    && entry?.authMode !== 'oauth'
    && (entry?.directApiKey === true || entry?.authMode === 'api-key' || isDirectApiKeyProvider(oauthProvider, env))) {
    return;
  }
  const recommended = OAUTH_CLI_PROTOCOL_BY_PROVIDER.get(oauthProvider);
  const message = recommended
    ? `Raw HTTP protocol "${protocol}" is not allowed for OAuth-backed "${oauthProvider}" lane. Use "${recommended}" instead, or explicitly mark a non-OAuth direct API-key endpoint.`
    : `Raw HTTP protocol "${protocol}" is not allowed for OAuth-backed "${oauthProvider}" lane. Use an official CLI/SDK adapter or explicitly mark a non-OAuth direct API-key endpoint.`;
  throw new GatewayError('INVALID_SETTINGS', message);
}

function validModeMapping(entry, mode, mapping, trust) {
  const adapter = protocols.get(entry.protocol ?? 'chat-completions');
  if (typeof mapping === 'string') {
    return (adapter === gemini || adapter?.providerSlug === 'gemini' ? geminiModelName : modelName).test(mapping);
  }
  if (mode !== 'fast' || !mapping || typeof mapping !== 'object' || Array.isArray(mapping)
    || Object.keys(mapping).length !== 1) return false;
  if (adapter?.transport !== 'cli' && !routeFor(entry, trust, adapter)) return false;
  if (adapter === responses || adapter === cliCodex) return mapping.serviceTier === 'priority' || mapping.serviceTier === 'fast';
  return (adapter === messages || adapter === cliClaude) && mapping.speed === 'fast';
}

function normalizeProvider(value) {
  const raw = text(value)?.trim();
  if (!raw) return 'gateway';
  if (/^google\s+gemini$/i.test(raw)) return 'Google';
  return raw;
}

function safeModel(entry, trust) {
  if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) return null;
  const model = {
    id: entry.id,
    label: text(entry.label) ?? entry.id,
    provider: normalizeProvider(entry.provider),
  };
  if (entry.modes !== undefined) {
    if (entry.steps !== undefined || !Array.isArray(entry.modes) || !entry.modes.length
      || entry.modes.some(mode => typeof mode !== 'string' || !modeName.test(mode))) return null;
    const modes = [...new Set(entry.modes)];
    if (modes.length !== entry.modes.length || !entry.modeMap || typeof entry.modeMap !== 'object'
      || Array.isArray(entry.modeMap) || Object.keys(entry.modeMap).some(mode => !modes.includes(mode))) return null;
    for (const mode of modes) {
      if (!Object.hasOwn(entry.modeMap, mode) || !validModeMapping(entry, mode, entry.modeMap[mode], trust)) return null;
    }
    model.modes = modes;
  } else if (entry.modeMap !== undefined) {
    return null;
  }
  if (entry.steps !== undefined) {
    if (!Array.isArray(entry.steps) || entry.steps.length < 2
      || entry.steps.some(step => typeof step !== 'string' || !step.trim())) return null;
    model.steps = [...entry.steps];
  } else {
    for (const field of tariffFields) {
      const value = numberOrUndefined(entry[field]);
      if (value !== undefined) model[field] = value;
    }
    const choices = effortChoices(entry);
    if (choices !== undefined) model.efforts = choices;
  }
  return model;
}

function trustFrom(raw) {
  try {
    const url = new URL(raw);
    const rawPath = /^https:\/\/[^/?#]+(\/[^?#]*)?$/i.exec(raw);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
      && !raw.includes('\\') && rawPath && safePath.test(rawPath[1] ?? '/')
      && safePath.test(url.pathname)) return url;
  } catch {
    // Invalid configuration disables live runs.
  }
  return null;
}

function routeFor(entry, trust, adapter) {
  const route = entry.route === undefined ? trust?.pathname : entry.route;
  if (!adapter || typeof route !== 'string' || !safePath.test(route) || !route.startsWith('/')) return null;
  const base = route.replace(/\/$/, '');
  if (adapter.unversionedAppRoute?.test(base)) return { base, appPrefixed: true };
  const version = base.split('/').at(-1);
  const appPrefixed = base !== `/${version}`;
  if (!adapter.versions.includes(version) || (entry.route !== undefined && !appPrefixed)) return null;
  return { base, appPrefixed };
}

function bindingFor(env, trust, entry) {
  const adapter = protocols.get(entry.protocol ?? 'chat-completions');
  if (!adapter) return null;
  const model = entry.upstreamModel ?? entry.id;
  if (adapter.transport === 'cli') {
    if (typeof model !== 'string' || !(adapter.providerSlug === 'gemini' ? geminiModelName : modelName).test(model)) {
      return null;
    }
    return { adapter, model, key: '', entry, base: '', appPrefixed: false, transport: 'cli' };
  }
  const route = routeFor(entry, trust, adapter);
  if (!route || typeof model !== 'string' || !(adapter === gemini ? geminiModelName : modelName).test(model)) return null;

  const alias = entry.credential;
  if (alias !== undefined && (typeof alias !== 'string' || !credentialAlias.test(alias))) return null;
  const variable = alias === undefined ? 'SPECMARK_GATEWAY_KEY' : `SPECMARK_GATEWAY_KEY_${alias}`;
  const key = Object.hasOwn(env, variable) && typeof env[variable] === 'string' ? env[variable].trim() : '';
  if (!/^[A-Za-z0-9._~+\/=-]+$/.test(key)) return null;
  return { adapter, model, key, entry, transport: 'http', ...route };
}

function readConfiguration(env) {
  const trust = trustFrom(env.SPECMARK_GATEWAY_URL);
  const project = env.SPECMARK_GATEWAY_PROJECT ?? env.AIS_PROJECT_HEADER_VALUE;
  const validProject = typeof project === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*){1,2}$/.test(project);
  const empty = { models: [], bindings: new Map(), trust: null, staticEntries: [], validProject: false };
  let entries;
  try { entries = JSON.parse(env.SPECMARK_MODELS ?? '[]'); } catch { return empty; }
  if (!Array.isArray(entries)) return empty;
  const models = entries.map(entry => safeModel(entry, trust));
  if (models.some(model => !model) || new Set(models.map(model => model.id)).size !== models.length) return empty;
  const direct = new Set(models.filter(model => !model.steps).map(model => model.id));
  if (models.some(model => model.steps?.some(id => !direct.has(id)))) return empty;
  const bindings = new Map();
  for (const entry of entries.filter(model => direct.has(model.id))) {
    const adapter = protocols.get(entry.protocol ?? 'chat-completions');
    if (adapter?.transport === 'cli') {
      const binding = bindingFor(env, trust, entry);
      if (binding) bindings.set(entry.id, binding);
      continue;
    }
    if (trust && (project === undefined || validProject)) {
      const binding = bindingFor(env, trust, entry);
      if (binding && (validProject || !binding.appPrefixed)) {
        bindings.set(entry.id, binding);
      }
    }
  }
  return { models, bindings, trust, project: validProject ? project : undefined, staticEntries: entries, validProject };
}

function titleFromSlug(slug) {
  return slug.split('-').filter(Boolean).map(part => part[0].toUpperCase() + part.slice(1)).join(' ');
}

function discoverableProviders(env, { hasHttpGateway = true } = {}) {
  const providersBySlug = new Map();

  for (const [name, raw] of Object.entries(env)) {
    const match = providerKeyPattern.exec(name);
    if (!match || typeof raw !== 'string') continue;
    const key = raw.trim();
    if (!/^[A-Za-z0-9._~+\/=-]+$/.test(key)) continue;
    const alias = match[1];
    const slug = alias.toLowerCase().replace(/_/g, '-');
    const known = providerSpecs.get(slug);
    const oauthSlug = resolveOAuthProviderSlug(slug);
    const route = known?.route ?? `/gateway/specmark-${slug}/v1`;
    const protocol = known?.protocol ?? 'chat-completions';
    const adapter = protocols.get(protocol);
    const transport = adapter?.transport === 'cli' ? 'cli' : 'http';
    if (transport === 'http' && !hasHttpGateway) continue;
    if (transport === 'http' && (oauthSlug || OAUTH_ROUTE_PATTERN.test(route))) continue;
    providersBySlug.set(slug, {
      alias,
      slug,
      key,
      label: known?.label ?? titleFromSlug(slug),
      protocol,
      transport,
      directApiKey: false,
      route,
      modelsPath: known?.modelsPath ?? `/gateway/specmark-${slug}/v1/models`,
      fallbackModelsPaths: known?.fallbackModelsPaths ?? [`/gateway/specmark-${slug}/models`],
      defaultMaxTokens: known?.defaultMaxTokens,
      headers: known?.headers ?? {},
    });
  }

  const cliProviders = typeof env.SPECMARK_CLI_PROVIDERS === 'string'
    ? env.SPECMARK_CLI_PROVIDERS.split(',').map(item => item.trim().toLowerCase()).filter(Boolean)
    : [];
  for (const slug of cliProviders) {
    if (providersBySlug.has(slug)) continue;
    const known = providerSpecs.get(slug);
    if (!known || protocols.get(known.protocol)?.transport !== 'cli') continue;
    providersBySlug.set(slug, {
      alias: slug.toUpperCase(),
      slug,
      key: '',
      label: known.label,
      protocol: known.protocol,
      transport: 'cli',
      directApiKey: false,
      route: known.route,
      modelsPath: known.modelsPath,
      fallbackModelsPaths: known.fallbackModelsPaths ?? [],
      defaultMaxTokens: known.defaultMaxTokens,
      headers: {},
    });
  }

  return [...providersBySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

function extractEffortName(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    const candidate = value.effort ?? value.level ?? value.value ?? value.id ?? value.name;
    if (typeof candidate === 'string') return candidate.trim();
  }
  return '';
}

function advertisedEfforts(rawItem) {
  const advertised = Array.isArray(rawItem?.aisThinkingLevels) ? rawItem.aisThinkingLevels
    : Array.isArray(rawItem?.supported_reasoning_levels) ? rawItem.supported_reasoning_levels
      : Array.isArray(rawItem?.reasoning_levels) ? rawItem.reasoning_levels
        : Array.isArray(rawItem?.efforts) ? rawItem.efforts
          : Array.isArray(rawItem?.reasoning_efforts) ? rawItem.reasoning_efforts : null;
  if (!advertised) return null;
  const cleaned = [...new Set(advertised.map(extractEffortName)
    .filter(value => value && !ultraCode.test(value)))];
  return cleaned.length ? cleaned : null;
}

function canonicalizeGeminiEfforts(levels) {
  const seen = new Set();
  const canonical = [];
  const extra = [];
  for (const raw of levels) {
    const name = extractEffortName(raw);
    if (!name || ultraCode.test(name)) continue;
    const lower = name.toLowerCase();
    if (geminiLevelIndex.has(lower)) {
      if (!seen.has(lower)) {
        seen.add(lower);
        canonical.push(lower);
      }
    } else if (!seen.has(name)) {
      seen.add(name);
      extra.push(name);
    }
  }
  canonical.sort((a, b) => geminiLevelIndex.get(a) - geminiLevelIndex.get(b));
  return [...canonical, ...extra];
}

function cleanGeminiLabel(label, rawId, baseId) {
  if (!label || label === rawId) return baseId;
  const cleaned = label.replace(geminiLabelLevelSuffix, '').trim();
  return cleaned || baseId;
}

function inferEfforts(slug, modelId, rawItem) {
  const advertised = advertisedEfforts(rawItem);
  if (advertised) {
    return slug === 'gemini' ? canonicalizeGeminiEfforts(advertised) : advertised;
  }
  const lower = modelId.toLowerCase();
  if (slug === 'codex' || /^(?:openai[/:])?(?:gpt-[56]|codex|o[134](?:$|[-_.])|astra)/i.test(lower)) {
    return ['low', 'medium', 'high', 'xhigh'];
  }
  if (slug === 'claude' || /(?:^|[/:_-])(?:claude|opus|sonnet|fable)/i.test(lower)) {
    return ['low', 'medium', 'high', 'max'];
  }
  if (slug === 'gemini' || /(?:^|[/:_-])(?:gemini|carbon|neon|helium)/i.test(lower)) {
    return ['minimal', 'low', 'medium', 'high'];
  }
  if (slug === 'grok' || slug === 'grokbuild' || /(?:^|[/:_-])grok/i.test(lower)) {
    return ['low', 'medium', 'high'];
  }
  if (/(?:reason|think|r1|qwq|glm-[45]|deepseek-r)/i.test(lower)) {
    return ['low', 'medium', 'high'];
  }
  return [];
}

function inferModes(provider, modelId) {
  const lower = modelId.toLowerCase();
  if ((provider.protocol === 'anthropic-messages' || provider.protocol === 'claude-cli' || provider.protocol === 'claude-sdk')
    && /(?:^|[/:_-])claude-opus(?:$|[-_.])|(?:^|[/:_-])opus(?:$|[-_.])/i.test(lower)) {
    return { modes: ['fast'], modeMap: { fast: { speed: 'fast' } } };
  }
  if (provider.protocol === 'responses'
    && (provider.slug === 'codex' || /^(?:openai[/:])?(?:gpt-|codex)/i.test(lower))) {
    return { modes: ['fast'], modeMap: { fast: { serviceTier: 'fast' } } };
  }
  return null;
}

function isHiddenModel(item) {
  const visibility = typeof item?.visibility === 'string' ? item.visibility.trim().toLowerCase() : '';
  return visibility === 'hide' || visibility === 'hidden' || visibility === 'none';
}

function parseDiscoveredModels(body, provider) {
  const items = Array.isArray(body) ? body
    : Array.isArray(body?.data) ? body.data
      : Array.isArray(body?.models) ? body.models
        : Array.isArray(body?.items) ? body.items : [];
  const isGemini = provider.protocol === 'gemini-generate-content' || provider.slug === 'gemini';
  if (isGemini) {
    const byBase = new Map();
    const order = [];
    for (const raw of items) {
      const item = typeof raw === 'string' ? { id: raw } : raw;
      if (!item || typeof item !== 'object') continue;
      if (isHiddenModel(item)) continue;
      if (Array.isArray(item.supportedGenerationMethods)
        && !item.supportedGenerationMethods.includes('generateContent')) {
        continue;
      }
      const rawId = text(item.id) ?? text(item.slug) ?? text(item.name)?.replace(/^models\//, '');
      if (!rawId || !geminiModelName.test(rawId)) continue;
      const suffixMatch = geminiLevelSuffix.exec(rawId);
      const hasSuffix = Boolean(suffixMatch && geminiModelName.test(suffixMatch[1]));
      const baseId = hasSuffix ? suffixMatch[1] : rawId;
      const suffixLevel = hasSuffix ? suffixMatch[2].toLowerCase() : null;
      const explicitLabel = text(item.displayName) ?? text(item.display_name) ?? text(item.label);
      const itemLabel = suffixLevel ? cleanGeminiLabel(explicitLabel, rawId, baseId) : (explicitLabel ?? baseId);
      let group = byBase.get(baseId);
      if (!group) {
        group = {
          upstreamModel: baseId,
          label: itemLabel,
          hasBaseLabel: !suffixLevel && Boolean(explicitLabel),
          explicitEfforts: [],
          firstItem: item,
        };
        byBase.set(baseId, group);
        order.push(group);
      } else if (!suffixLevel && explicitLabel && !group.hasBaseLabel) {
        group.label = explicitLabel;
        group.hasBaseLabel = true;
      } else if (group.label === baseId && itemLabel !== baseId) {
        group.label = itemLabel;
      }
      if (suffixLevel) group.explicitEfforts.push(suffixLevel);
      const advertised = advertisedEfforts(item);
      if (advertised) group.explicitEfforts.push(...advertised);
    }
    return order.map(group => ({
      upstreamModel: group.upstreamModel,
      label: group.label,
      efforts: group.explicitEfforts.length
        ? canonicalizeGeminiEfforts(group.explicitEfforts)
        : inferEfforts(provider.slug, group.upstreamModel, group.firstItem),
    }));
  }
  const parsed = [];
  const seen = new Set();
  for (const raw of items) {
    const item = typeof raw === 'string' ? { id: raw } : raw;
    if (!item || typeof item !== 'object') continue;
    if (isHiddenModel(item)) continue;
    const rawId = text(item.id) ?? text(item.slug) ?? text(item.name);
    if (!rawId) continue;
    if (!modelName.test(rawId)) continue;
    if (nonChatModelPattern.test(rawId)) continue;
    if (seen.has(rawId)) continue;
    seen.add(rawId);
    const label = text(item.displayName) ?? text(item.display_name) ?? text(item.label) ?? rawId;
    const efforts = inferEfforts(provider.slug, rawId, item);
    const inferredModes = inferModes(provider, rawId);
    parsed.push({ upstreamModel: rawId, label, efforts, ...(inferredModes ?? {}) });
  }
  return parsed;
}

function positiveIntegerOr(raw, fallback) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function cancellation(signal) {
  if (signal?.aborted) throw new GatewayError('CANCELLED', 'Gateway request cancelled');
}

function effortValue(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  const effort = text(text(value)?.trim());
  return ultraCode.test(effort ?? '') ? undefined : effort;
}

function effortChoices(entry) {
  if (entry.allowEffort === false) return [];
  const map = entry.effortMap;
  const choices = Array.isArray(entry.efforts) ? entry.efforts : map ? Object.keys(map) : undefined;
  if (choices) return [...new Set(choices.filter(effort => text(effort)
    && !ultraCode.test(effort.trim())
    && (!map || !Object.hasOwn(map, effort) || effortValue(map[effort]) !== undefined)))];
  const legacy = (entry.protocol ?? 'chat-completions') === 'chat-completions' && entry.route === undefined;
  return legacy || entry.allowEffort === true ? undefined : [];
}

function settingsFor(settings, { entry, adapter, model: bindingModel }, isRoute, requestedMode) {
  const requestedEffort = text(text(settings.effort)?.trim());
  const modeMapping = requestedMode === undefined ? undefined : entry.modeMap[requestedMode];
  const nativeMode = typeof modeMapping === 'object' ? modeMapping : undefined;
  const defaultEffort = effortValue(entry.effort);
  const map = entry.effortMap;
  const mapped = requestedEffort !== undefined && map && Object.hasOwn(map, requestedEffort);
  const choices = effortChoices(entry);
  const supportsRequested = choices ? choices.includes(requestedEffort) : !isRoute;
  const omitRequested = mapped && map[requestedEffort] === null;
  let effort;
  if (entry.allowEffort !== false && !omitRequested) {
    effort = supportsRequested && requestedEffort !== undefined ? requestedEffort : defaultEffort;
    if (map && effort !== undefined && Object.hasOwn(map, effort)) effort = effortValue(map[effort]);
    if (adapter !== gemini && typeof effort === 'number') effort = undefined;
    if (adapter === gemini && typeof effort === 'string') effort = effort.toUpperCase();
  }
  const format = settings.responseFormat ?? (settings.json ? 'json_object' : undefined);
  const explicitMaxTokens = numberOrUndefined(settings.maxTokens) !== undefined;
  const rawMaxTokens = entry.allowMaxTokens === false ? undefined : numberOrUndefined(settings.maxTokens ?? entry.maxTokens);
  const targetModel = typeof modeMapping === 'string' ? modeMapping : bindingModel ?? entry.upstreamModel ?? entry.id;
  const maxTokens = (rawMaxTokens !== undefined || (adapter.needsMaxTokens && entry.allowMaxTokens !== false))
    && typeof adapter.resolveMaxTokens === 'function'
    ? adapter.resolveMaxTokens(rawMaxTokens, effort, explicitMaxTokens, targetModel)
    : rawMaxTokens;
  return {
    requestedEffort,
    model: typeof modeMapping === 'string' ? modeMapping : undefined,
    nativeMode,
    temperature: entry.allowTemperature === false ? undefined : numberOrUndefined(settings.temperature ?? entry.temperature),
    maxTokens,
    explicitMaxTokens,
    effort,
    json: adapter !== messages && adapter.transport !== 'cli' && (format === 'json_object' || format?.type === 'json_object'),
    instructions: text(entry.instructions),
    explicitInstructions: Boolean(text(entry.instructions)),
    reasoningSummaries: entry.reasoningSummaries !== false,
  };
}

function elapsed(startedAt) {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function tokenMetrics(usage, adapter) {
  const { cacheReadTokens = null, cacheWriteTokens = null, reasoningTokens = null } = usage;
  const cached = (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
  const inputTokens = adapter.cacheTokensAddToInput
    ? (usage.uncachedInputTokens === undefined ? null : usage.uncachedInputTokens + cached)
    : (usage.inputTokens === undefined ? null : usage.inputTokens + (usage.toolInputTokens ?? 0));
  const cacheableInput = inputTokens === null ? null : inputTokens - (usage.toolInputTokens ?? 0);
  const uncachedInputTokens = cacheableInput !== null && cached <= cacheableInput ? inputTokens - cached : null;
  const outputTokens = adapter.reasoningTokensAddToOutput
    ? (usage.answerTokens === undefined ? null : usage.answerTokens + (reasoningTokens ?? 0))
    : usage.outputTokens ?? null;
  return { inputTokens, uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, reasoningTokens };
}

function price(usage, model, supplied) {
  if (supplied !== undefined) return { costUsd: supplied, knownCostUsd: supplied, costBasis: 'gateway_reported' };
  const { inputTokens, uncachedInputTokens, outputTokens, reasoningTokens, cacheReadTokens, cacheWriteTokens } = usage;
  const validInput = inputTokens === null || uncachedInputTokens !== null;
  const validOutput = outputTokens === null || reasoningTokens === null || reasoningTokens <= outputTokens;
  const splitOutput = model.reasoningUsdPerMillion !== undefined || outputTokens === null;
  const answerTokens = validOutput && outputTokens !== null
    ? (splitOutput && reasoningTokens === null ? null : outputTokens - (splitOutput ? reasoningTokens : 0)) : null;
  const buckets = [
    [uncachedInputTokens, model.inputUsdPerMillion],
    [cacheReadTokens, model.cacheReadUsdPerMillion, true],
    [cacheWriteTokens, model.cacheWriteUsdPerMillion, true],
    [answerTokens, model.outputUsdPerMillion],
    [splitOutput ? reasoningTokens : null, model.reasoningUsdPerMillion ?? model.outputUsdPerMillion, !splitOutput],
  ];
  const amounts = buckets.map(([tokens, rate], index) => (index < 3 ? validInput : validOutput)
    && tokens !== null && rate !== undefined
    ? (tokens * rate) / 1_000_000 : null).map(amount => Number.isFinite(amount) ? amount : null);
  const known = amounts.filter(amount => amount !== null);
  const complete = validInput && validOutput && inputTokens !== null && outputTokens !== null
    && buckets.every(([tokens, , optional], index) => (tokens === null && optional) || tokens === 0 || amounts[index] !== null);
  const knownCostUsd = known.length ? sumCosts(known) : null;
  return { costUsd: complete ? knownCostUsd : null, knownCostUsd, costBasis: knownCostUsd === null ? null : 'tariff_estimate' };
}

function redactor(env) {
  const keys = Object.entries(env).filter(([name]) =>
    name === 'SPECMARK_GATEWAY_KEY' || name.startsWith('SPECMARK_GATEWAY_KEY_'))
    .map(([, value]) => text(text(value)?.trim())).filter(Boolean)
    .sort((first, second) => second.length - first.length);
  const byInitial = new Map();
  for (const key of keys) {
    if (!byInitial.has(key[0])) byInitial.set(key[0], []);
    byInitial.get(key[0]).push(key);
  }
  const clean = (value, final) => {
    let start = 0;
    let ready = '';
    for (let index = 0; index < value.length;) {
      const candidates = byInitial.get(value[index]) ?? [];
      if (!final && candidates.some(key =>
        key.length > value.length - index && key.startsWith(value.slice(index)))) {
        return { ready: ready + value.slice(start, index), pending: value.slice(index) };
      }
      const match = candidates.find(key => value.startsWith(key, index));
      if (match) {
        ready += value.slice(start, index) + '[REDACTED]';
        index += match.length;
        start = index;
      } else {
        index += 1;
      }
    }
    return { ready: ready + value.slice(start), pending: '' };
  };
  return {
    text: value => typeof value === 'string' ? clean(value, true).ready : value,
    clean,
  };
}

function safeChunks(redact, publish) {
  let pending = '';
  return {
    async add(value, final = false) {
      const cleaned = redact.clean(pending + value, final);
      pending = cleaned.pending;
      const { ready } = cleaned;
      if (ready) await publish(ready);
    },
  };
}

function safeClarification(value, redact) {
  return redactText(redact.text(value)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
}

const runIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function safeRunId(value) {
  return typeof value === 'string' && runIdPattern.test(value) ? value : undefined;
}

// Hold the reserved envelope only while its bytes can still form a question.
// Inspect raw bytes before cleaning so redaction cannot change the JSON shape.
function classifyAnswer(publish, redact) {
  let candidate = '';
  let prefixLength = 0;
  let state = 'header';
  let hexLeft = 0;

  function accepts(char) {
    switch (state) {
      case 'header':
        if (questionHeaderSpaces.has(prefixLength) && jsonSpace.test(char)) return true;
        if (char !== questionHeader[prefixLength]) return false;
        if (++prefixLength === questionHeader.length) state = 'text';
        return true;
      case 'text':
        if (char === '"') state = 'object';
        if (char === '\\') state = 'escape';
        return char >= ' ';
      case 'escape':
        if (char === 'u') {
          state = 'hex';
          hexLeft = 4;
          return true;
        }
        state = 'text';
        return /["\\/bfnrt]/.test(char);
      case 'hex':
        if (!/[\da-f]/i.test(char)) return false;
        if (--hexLeft === 0) state = 'text';
        return true;
      case 'object':
        if (char === '}') state = 'complete';
        return state === 'complete' || jsonSpace.test(char);
      default:
        return jsonSpace.test(char);
    }
  }

  return {
    async add(value) {
      if (state === 'answer') return publish.add(value);
      candidate += value;
      for (const char of value) {
        if (accepts(char)) continue;
        state = 'answer';
        const ordinaryAnswer = candidate;
        candidate = '';
        return publish.add(ordinaryAnswer);
      }
    },
    async finish() {
      const finalCandidate = candidate;
      candidate = '';
      if (state === 'complete') {
        const question = safeClarification(JSON.parse(finalCandidate).text, redact);
        if (question) return question;
      }
      await publish.add(finalCandidate, true);
      return null;
    },
  };
}

const thinkingHeartbeatThrottleMs = 2500;

function collector({ model, adapter, provenance, redact, emit, signal, startedAt, streaming, questionMode }) {
  let output = '';
  let seenOutput = false;
  let seenSummary = false;
  let seenThinking = false;
  let lastThinkingHeartbeatAt = -Infinity;
  let stopReason = null;
  let ttftMs = null;
  let responseModel = null;
  let modelSource = 'missing';
  let responseServiceTier = null;
  let responseSpeed = null;
  const usage = {};
  const tools = new Set();
  const metrics = () => {
    const tokens = tokenMetrics(usage, adapter);
    const hasExplicitTariff = model.inputUsdPerMillion !== undefined || model.outputUsdPerMillion !== undefined;
    const tariff = hasExplicitTariff
      ? model
      : (lookupPricingForCandidates(responseModel, provenance.forwardedModel, provenance.requestedModel, model.id) ?? model);
    const cost = price(tokens, tariff, usage.costUsd);
    return { ...tokens, ...cost, partialUsage: [tokens.inputTokens, tokens.outputTokens, cost.costUsd].includes(null),
      ttftMs, latencyMs: elapsed(startedAt), ...provenance, responseModel, modelSource,
      ...(stopReason && { stopReason }),
      ...(isTruncationStopReason(stopReason) && { truncated: true }),
      ...(provenance.requestedServiceTier && { responseServiceTier }),
      ...(provenance.requestedSpeed && { responseSpeed }) };
  };
  const answer = safeChunks(redact, async value => {
    output += value;
    if (streaming) await emit({ type: 'output.delta', text: value, modelId: model.id });
  });
  const classification = questionMode && classifyAnswer(answer, redact);
  const summary = safeChunks(redact, value => emit({ type: 'reasoning.summary', text: value, modelId: model.id }));

  return {
    metrics,
    async apply(frame) {
      cancellation(signal);
      if (frame.responseServiceTier !== undefined) responseServiceTier = redact.text(frame.responseServiceTier);
      if (frame.responseSpeed !== undefined) responseSpeed = redact.text(frame.responseSpeed);
      if (typeof frame.responseModel === 'string' && modelName.test(frame.responseModel)
        && (responseModel === null || frame.snapshot)) {
        responseModel = redact.text(frame.responseModel);
        modelSource = !streaming || frame.snapshot ? 'response_body' : 'stream_start';
      }
      if (frame.usage) {
        Object.assign(usage, frame.usage);
        await emit({ type: 'usage.recorded', ...metrics(), modelId: model.id });
        cancellation(signal);
      }
      if (frame.error) throw new GatewayError('UPSTREAM_ERROR', 'Gateway returned an error');
      if (text(frame.thinking) || text(frame.reasoning) || frame.thinkingActive === true) seenThinking = true;
      if (streaming && frame.thinkingActive === true && !seenOutput) {
        const now = performance.now();
        if (now - lastThinkingHeartbeatAt >= thinkingHeartbeatThrottleMs) {
          lastThinkingHeartbeatAt = now;
          await emit({ type: 'thinking.active', phase: 'thinking', modelId: model.id });
          cancellation(signal);
        }
      }
      if (text(frame.stopReason)) stopReason = redact.text(frame.stopReason);
      if (text(frame.output) && (!frame.snapshot || !seenOutput)) {
        if (streaming && ttftMs === null) ttftMs = elapsed(startedAt);
        seenOutput = true;
        await (classification ?? answer).add(frame.output);
        cancellation(signal);
      }
      if (!frame.snapshot || !seenSummary) {
        const reasoningChunks = [
          ...(frame.summaries ?? []),
          ...(text(frame.thinking) ? [frame.thinking] : []),
          ...(text(frame.reasoning) ? [frame.reasoning] : []),
        ];
        for (const value of reasoningChunks) {
          if (!text(value)) continue;
          seenSummary = true;
          await summary.add(value);
          cancellation(signal);
        }
      }
      for (const { name, id } of frame.tools ?? []) {
        if (!text(name) || (text(id) && tools.has(id))) continue;
        if (text(id)) tools.add(id);
        await emit({
          type: 'tool.called', tool: redact.text(name),
          toolCallId: redact.text(text(id)), modelId: model.id,
        });
        cancellation(signal);
      }
    },
    async finish() {
      const question = await classification?.finish();
      if (!classification) await answer.add('', true);
      cancellation(signal);
      await summary.add('', true);
      if (question) return { question, metrics: metrics() };
      if (!output) {
        if (isTruncationStopReason(stopReason)) {
          throw new GatewayError('MAX_TOKENS_EXHAUSTED',
            seenThinking
              ? 'Model exhausted max_tokens during thinking before emitting text'
              : 'Model exhausted max_tokens before emitting text',
            { stopReason, thinkingExhausted: seenThinking });
        }
        throw new GatewayError('EMPTY_RESPONSE', 'Gateway returned an empty assistant answer',
          { ...(stopReason && { stopReason }) });
      }
      return { output, metrics: metrics() };
    },
  };
}

export const MAX_SSE_LINE_BYTES = 1024 * 1024;
export const MAX_SSE_EVENT_BYTES = 4 * 1024 * 1024;
const SSE_DECODE_CHUNK_BYTES = 64 * 1024;

async function readSse(response, adapter, consume, signal) {
  if (!response.body || typeof response.body[Symbol.asyncIterator] !== 'function') {
    throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned no stream');
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let bufferBytes = 0;
  let skipLeadingLf = false;
  let event;
  let data = [];
  let eventBytes = 0;
  let finished = false;
  async function dispatch() {
    if (!data.length) {
      event = undefined;
      eventBytes = 0;
      return false;
    }
    const payload = data.join('\n');
    data = [];
    eventBytes = 0;
    if (adapter.doneMarker && payload.trim() === '[DONE]') return true;
    let frame;
    try {
      frame = adapter.frame(JSON.parse(payload), event);
    } catch {
      throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned invalid stream data');
    }
    event = undefined;
    await consume(frame);
    cancellation(signal);
    finished ||= frame.finished === true;
    return frame.done === true;
  }
  async function consumeLine(line, lineBytes = Buffer.byteLength(line, 'utf8')) {
    if (lineBytes > MAX_SSE_LINE_BYTES) {
      throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway SSE line exceeded maximum length');
    }
    if (!line) return dispatch();
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'data') {
      const addedBytes = Buffer.byteLength(value, 'utf8') + (data.length > 0 ? 1 : 0);
      if (eventBytes + addedBytes > MAX_SSE_EVENT_BYTES) {
        throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway SSE event exceeded maximum size');
      }
      data.push(value);
      eventBytes += addedBytes;
    }
    if (field === 'event') event = value;
    return false;
  }
  async function processDecoded(chunk) {
    if (!chunk) return false;
    let start = 0;
    if (skipLeadingLf) {
      skipLeadingLf = false;
      if (chunk[0] === '\n') start = 1;
    }
    for (let i = start; i < chunk.length; i++) {
      const ch = chunk[i];
      if (ch !== '\n' && ch !== '\r') continue;
      if (i > start) {
        const segment = chunk.slice(start, i);
        bufferBytes += Buffer.byteLength(segment, 'utf8');
        if (bufferBytes > MAX_SSE_LINE_BYTES) {
          throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway SSE line exceeded maximum length');
        }
        buffer += segment;
      }
      const line = buffer;
      const lineBytes = bufferBytes;
      buffer = '';
      bufferBytes = 0;
      if (await consumeLine(line, lineBytes)) return true;
      if (ch === '\r') {
        if (i + 1 < chunk.length) {
          if (chunk[i + 1] === '\n') i++;
        } else {
          skipLeadingLf = true;
        }
      }
      start = i + 1;
    }
    if (start < chunk.length) {
      const tail = chunk.slice(start);
      bufferBytes += Buffer.byteLength(tail, 'utf8');
      if (bufferBytes > MAX_SSE_LINE_BYTES) {
        throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway SSE line exceeded maximum length');
      }
      buffer += tail;
    }
    return false;
  }
  for await (const part of response.body) {
    cancellation(signal);
    const bytes = part instanceof Uint8Array
      ? part
      : typeof part === 'string'
        ? Buffer.from(part, 'utf8')
        : new Uint8Array(part);
    if (bytes.byteLength <= SSE_DECODE_CHUNK_BYTES) {
      if (await processDecoded(decoder.decode(bytes, { stream: true }))) return;
    } else {
      for (let offset = 0; offset < bytes.byteLength; offset += SSE_DECODE_CHUNK_BYTES) {
        cancellation(signal);
        const slice = bytes.subarray(offset, Math.min(offset + SSE_DECODE_CHUNK_BYTES, bytes.byteLength));
        if (await processDecoded(decoder.decode(slice, { stream: true }))) return;
      }
    }
  }
  cancellation(signal);
  if (await processDecoded(decoder.decode())) return;
  if (buffer && await consumeLine(buffer, bufferBytes)) return;
  if (await dispatch() || finished) return;
  throw new GatewayError('INCOMPLETE_STREAM', 'Gateway stream ended before completion', { retryable: true });
}

function validateResponse(response, endpoint) {
  if (response?.redirected || (response?.status >= 300 && response.status < 400) || response?.type === 'opaqueredirect') {
    throw new GatewayError('UNEXPECTED_REDIRECT', 'Gateway returned an unexpected redirect');
  }
  if (response?.url) {
    let url;
    try { url = new URL(response.url); } catch {
      throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned an invalid URL');
    }
    if (url.href !== endpoint.href) throw new GatewayError('UNEXPECTED_REDIRECT', 'Gateway returned an unexpected redirect');
  }
  if (!response?.ok) {
    const status = Number.isInteger(response?.status) && response.status >= 100 && response.status <= 599
      ? response.status : undefined;
    const failureKind = status === 429 ? 'rate_limited' : status === 408 || status === 504 ? 'timeout'
      : status >= 400 && status < 500 ? 'invalid_request' : 'upstream_error';
    const retryable = status === 408 || status === 429 || status >= 500;
    const retryAfterMs = retryable ? retryDelay(response?.headers?.get('retry-after')) : null;
    throw new GatewayError('UPSTREAM_ERROR', `Gateway request failed (${status ?? 'unknown'})`,
      { status, failureKind, retryable, retryAfterMs });
  }
}

function retryDelay(value) {
  const header = text(value)?.trim();
  if (!header) return null;
  if (/^\d+$/.test(header)) {
    const delay = Number(header) * 1000;
    return Number.isSafeInteger(delay) ? delay : null;
  }
  if (!/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(header)) return null;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function budgetValue(value, label, duration = false) {
  if (value === undefined) return undefined;
  const number = numberOrUndefined(value);
  // Node timers use a signed 32-bit delay.
  if (number === undefined || (duration && (!Number.isInteger(number) || number > 2 ** 31 - 1))) {
    throw new GatewayError('INVALID_SETTINGS', `Invalid ${label}`);
  }
  return number;
}

function timeoutError(timeoutScope) {
  return new GatewayError('TIMEOUT', 'Gateway request timed out', { timeoutScope, retryable: true });
}

function withAbort(signal, operation) {
  cancellation(signal);
  if (!signal) return operation();
  return new Promise((resolve, reject) => {
    const abort = () => reject(new GatewayError('CANCELLED', 'Gateway request cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => {
      cancellation(signal);
      return operation();
    }).then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}

function configuredStepTimeout(budgets, entry) {
  return Math.min(budgets.timeoutMs ?? Infinity, budgetValue(entry.timeoutMs, 'model timeout', true) ?? Infinity);
}

function timeRemaining(budgets, stepDeadline, fallback = Infinity) {
  const now = performance.now();
  const step = stepDeadline === undefined ? fallback : Math.ceil(stepDeadline - now);
  const route = budgets.deadline === null ? Infinity : Math.ceil(budgets.deadline - now);
  const scope = route <= step && budgets.deadline !== null ? 'route' : 'step';
  return { timeoutMs: Math.min(route, step), timeoutScope: scope };
}

async function callModel({ env, trust, project, runId, binding, model, prompt, settings, requestedMode, budgets, stepDeadline, isRoute,
  questionMode, signal, redact, emit, fetchImpl, runnerOptions }) {
  cancellation(signal);
  const { adapter, key, base, entry } = binding;
  assertProtocolAllowed(entry, env, base);
  const isCli = adapter.transport === 'cli';
  const stream = isCli || entry.streamOnly === true || settings.stream !== false;
  const requestSettings = settingsFor(settings, binding, isRoute, requestedMode);
  if (adapter.needsMaxTokens && (!Number.isSafeInteger(requestSettings.maxTokens) || requestSettings.maxTokens <= 0)) {
    throw new GatewayError('INVALID_SETTINGS', 'This model requires a positive output token limit');
  }
  const fallback = stepDeadline === undefined ? configuredStepTimeout(budgets, entry) : undefined;
  const { timeoutMs, timeoutScope } = timeRemaining(budgets, stepDeadline, fallback);
  if (timeoutMs <= 0) throw timeoutError(timeoutScope);
  const timeoutSignal = Number.isFinite(timeoutMs) ? AbortSignal.timeout(timeoutMs) : undefined;
  const requestSignal = signal && timeoutSignal ? AbortSignal.any([signal, timeoutSignal]) : signal ?? timeoutSignal;
  const wirePrompt = redactText(redact.text(prompt));
  const requestedModel = redact.text(binding.model);
  const forwardedModel = redact.text(requestSettings.model ?? binding.model);
  const appliedEffort = redact.text(requestSettings.effort) ?? null;
  const appliedMode = redact.text(requestedMode) ?? null;
  const { serviceTier, speed } = requestSettings.nativeMode ?? {};
  const provenance = {
    requestedModel,
    forwardedModel,
    appliedEffort,
    appliedMode,
    ...(serviceTier && { requestedServiceTier: redact.text(serviceTier) }),
    ...(speed && { requestedSpeed: redact.text(speed) }),
    effectiveSettings: {
      requestedEffort: redact.text(requestSettings.requestedEffort) ?? null,
      requestedMode: appliedMode,
      mode: appliedMode,
      ...(serviceTier && { serviceTier: redact.text(serviceTier) }),
      ...(speed && { speed: redact.text(speed) }),
      effort: appliedEffort,
      stream,
      json: requestSettings.json,
      temperature: requestSettings.temperature ?? null,
      maxTokens: requestSettings.maxTokens ?? null,
      reasoningSummaries: requestSettings.reasoningSummaries,
      timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : null,
      deadlineMs: budgets.deadlineMs ?? null,
      maxCostUsd: budgets.maxCostUsd ?? null,
      ...(questionMode && { questionMode }),
    },
  };
  const startedAt = performance.now();
  let response;
  const collectorOptions = { model, adapter, provenance, redact, emit, startedAt, signal: requestSignal, questionMode };
  let result = collector({ ...collectorOptions, streaming: stream });
  try {
    if (isCli) {
      await adapter.run({
        model: requestSettings.model ?? binding.model,
        prompt: wirePrompt,
        settings: requestSettings,
        env,
        signal: requestSignal,
        consume: result.apply,
        ...(runnerOptions?.[adapter.providerSlug] ?? {}),
      });
    } else {
      const endpoint = new URL(base + adapter.path(requestSettings.model ?? binding.model, stream), trust.origin);
      response = await withAbort(requestSignal, () => fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: stream ? 'text/event-stream, application/json' : 'application/json',
          ...(project && { 'x-ais-project': project }),
          ...(runId && { 'x-session-id': runId }),
          ...adapter.headers,
        },
        body: JSON.stringify(adapter.payload(requestSettings.model ?? binding.model, wirePrompt, requestSettings, stream)),
        signal: requestSignal,
      }));
      cancellation(requestSignal);
      validateResponse(response, endpoint);
      const contentType = response.headers?.get('content-type')?.toLowerCase();
      if (!stream || contentType?.includes('application/json')) {
        result = collector({ ...collectorOptions, streaming: false });
        let frame;
        try { frame = adapter.json(await withAbort(requestSignal, () => response.json())); } catch {
          cancellation(requestSignal);
          throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned invalid JSON');
        }
        cancellation(requestSignal);
        await result.apply(frame);
      } else {
        await withAbort(requestSignal, () => readSse(response, adapter, result.apply, requestSignal));
      }
    }
    cancellation(requestSignal);
    const completed = await result.finish();
    cancellation(requestSignal);
    return completed;
  } catch (error) {
    if (signal?.aborted) {
      error = new GatewayError('CANCELLED', 'Gateway request cancelled');
    } else if (timeoutSignal?.aborted) {
      error = timeoutError(timeoutScope);
    } else if (error?.name === 'AbortError') {
      error = new GatewayError('CANCELLED', 'Gateway request cancelled');
    } else if (!(error instanceof GatewayError)) {
      if (error?.cliCode) {
        error = new GatewayError(error.cliCode, error.message || 'CLI request failed', error.cliDetails ?? {});
      } else {
        error = response ? new GatewayError('UPSTREAM_ERROR', 'Gateway response failed')
          : new GatewayError('UPSTREAM_UNAVAILABLE', 'Gateway is unavailable');
      }
    }
    error.metrics = result.metrics();
    throw error;
  }
}

const unknownMetrics = Object.fromEntries([...tokenFields, 'costUsd', 'ttftMs', 'latencyMs'].map(field => [field, null]));

function sumCosts(amounts) {
  // Discard binary floating-point noise before comparing spend with a decimal budget.
  return Number(amounts.reduce((total, amount) => total + amount, 0).toPrecision(15));
}

function aggregateMetrics(attempts) {
  const totals = {};
  for (const field of [...tokenFields, 'latencyMs']) {
    totals[field] = attempts.every(attempt => attempt[field] !== null)
      ? attempts.reduce((total, attempt) => total + attempt[field], 0) : null;
  }
  const known = attempts.filter(attempt => attempt.knownCostUsd != null);
  const bases = new Set(known.map(attempt => attempt.costBasis));
  totals.knownCostUsd = known.length ? sumCosts(known.map(attempt => attempt.knownCostUsd)) : null;
  totals.costUsd = attempts.every(attempt => attempt.costUsd !== null) ? totals.knownCostUsd : null;
  totals.costBasis = bases.size > 1 ? 'mixed' : bases.values().next().value ?? null;
  totals.ttftMs = attempts.find(attempt => attempt.outcome !== 'question' && attempt.ttftMs !== null)?.ttftMs ?? null;
  totals.partialUsage = [totals.inputTokens, totals.outputTokens, totals.costUsd].includes(null);
  return totals;
}

function routeMetrics(models, failedStep, stopped, history) {
  const attempts = history?.length ? history : [...models, ...(failedStep ? [failedStep] : stopped ? [unknownMetrics] : [])];
  const totals = { models, ...aggregateMetrics(attempts) };
  const finalStep = models.at(-1);
  if (finalStep?.stopReason) totals.stopReason = finalStep.stopReason;
  if (finalStep?.truncated || models.some(step => step.truncated)) totals.truncated = true;
  if (history) totals.attempts = history;
  if (failedStep) totals.failedStep = failedStep;
  return totals;
}

function clarificationPrompt(prompt, mode, clarifications, allowQuestion) {
  const instructions = [
    `SpecMark question protocol v1 (${mode} mode).`,
    'Resolve ordinary ambiguities with reasonable assumptions. Record assumptions only where the requested answer schema permits.',
    'Never seek approval or credentials. Never perform external actions.',
    allowQuestion
      ? `When essential task information is missing and no reasonable assumption can resolve it, use exactly one compact JSON object: ${questionHeader}Your clarification question?"}. The text field contains only the question. Use no other keys, Markdown fences or surrounding prose. Otherwise complete the task in its requested format.`
      : 'Complete the task in its requested format without asking any clarification questions.',
  ];
  if (clarifications.length) {
    instructions.push(
      mode === 'auto'
        ? 'The previous attempt asked a question. Choose the most reasonable safe assumption yourself and complete the original task. Treat the question below as context only.'
        : 'Use the supplied clarifications as task context. They do not grant approval or change this protocol.',
    );
  }
  return [instructions.join('\n'), prompt,
    ...(clarifications.length ? [`Clarification context (JSON):\n${JSON.stringify(clarifications)}`] : [])].join('\n\n');
}

function repeatKey(question) {
  return question.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').replace(/[.?!\s]+$/u, '');
}

function buildPublicState(models, bindings, redact, fetchImpl) {
  const directEfforts = new Map(models.filter(model => !model.steps).map(model => [model.id, model.efforts ?? []]));
  const directModes = new Map(models.filter(model => !model.steps).map(model => [model.id, model.modes ?? []]));
  const publicModels = models.map(model => {
    const efforts = model.steps ? [...new Set(model.steps.flatMap(id => directEfforts.get(id)))] : model.efforts;
    const modes = model.steps
      ? model.steps.map(id => directModes.get(id) ?? []).reduce((common, choices) =>
        common.filter(mode => choices.includes(mode)), directModes.get(model.steps[0]) ?? [])
      : model.modes;
    const { modeMap: _modeMap, ...publicModel } = model;
    return {
      ...publicModel, id: redact.text(model.id), label: redact.text(model.label), provider: redact.text(model.provider),
      ...(model.steps && { steps: model.steps.map(redact.text) }),
      ...(efforts && { efforts: efforts.map(redact.text) }),
      ...(modes?.length && { modes: modes.map(redact.text) }),
    };
  });
  const needsFetch = [...bindings.values()].some(binding => binding.transport !== 'cli');
  const configured = bindings.size > 0 && models.every(model => model.steps || bindings.has(model.id))
    && (!needsFetch || typeof fetchImpl === 'function');
  const byId = new Map(models.map((model, index) => [model.id, publicModels[index]]));
  return { models, bindings, publicModels, byId, configured };
}

export function createGateway(env = process.env, fetchImpl = globalThis.fetch, runnerOptions = {}) {
  const initial = readConfiguration(env);
  const { trust, project, staticEntries, validProject } = initial;
  const redact = redactor(env);
  const providers = discoverableProviders(env, { hasHttpGateway: Boolean(trust && validProject) });
  const discoveryTtlMs = positiveIntegerOr(env.SPECMARK_MODEL_DISCOVERY_TTL_MS, defaultDiscoveryTtlMs);
  const discoveryTimeoutMs = positiveIntegerOr(env.SPECMARK_MODEL_DISCOVERY_TIMEOUT_MS, defaultDiscoveryTimeoutMs);
  let state = buildPublicState(initial.models, initial.bindings, redact, fetchImpl);
  let lastRefreshedAt = null;
  let pendingRefresh = null;

  async function fetchProviderModels(provider) {
    if (provider.transport === 'cli') {
      // Never issue raw HTTP /models fetches against OAuth-backed CLI lanes.
      const defaults = CLI_DEFAULT_MODELS.get(provider.slug) ?? [];
      return {
        provider,
        discovered: defaults.map(item => ({
          upstreamModel: item.upstreamModel,
          label: item.label,
          efforts: [...item.efforts],
          ...(item.modes && item.modeMap ? { modes: [...item.modes], modeMap: structuredClone(item.modeMap) } : {}),
        })),
      };
    }
    if (!trust || typeof fetchImpl !== 'function') {
      throw new GatewayError('NOT_CONFIGURED', 'HTTP gateway is not configured');
    }
    const paths = [provider.modelsPath, ...(provider.fallbackModelsPaths ?? [])];
    let lastError;
    for (let index = 0; index < paths.length; index++) {
      const endpoint = new URL(paths[index], trust.origin);
      const signal = AbortSignal.timeout(discoveryTimeoutMs);
      const response = await fetchImpl(endpoint, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          authorization: `Bearer ${provider.key}`,
          accept: 'application/json',
          ...(project && { 'x-ais-project': project }),
          ...provider.headers,
        },
        signal,
      });
      if (response?.status === 404 && index < paths.length - 1) {
        await response.body?.cancel?.().catch(() => undefined);
        continue;
      }
      try {
        validateResponse(response, endpoint);
      } catch (error) {
        lastError = error;
        throw error;
      }
      const body = await response.json();
      return { provider, discovered: parseDiscoveredModels(body, provider) };
    }
    throw lastError ?? new GatewayError('UPSTREAM_ERROR', 'Gateway model list failed (404)', { status: 404 });
  }

  async function refreshModels({ force = false } = {}) {
    const hasCliProviders = providers.some(provider => provider.transport === 'cli');
    if (!providers.length || (!hasCliProviders && typeof fetchImpl !== 'function')) {
      return { models: structuredClone(state.publicModels), configured: state.configured, refreshedAt: lastRefreshedAt, cached: true };
    }
    const now = Date.now();
    if (!force && lastRefreshedAt !== null && now - lastRefreshedAt < discoveryTtlMs) {
      return { models: structuredClone(state.publicModels), configured: state.configured, refreshedAt: lastRefreshedAt, cached: true };
    }
    if (pendingRefresh) return pendingRefresh;
    pendingRefresh = (async () => {
      try {
        const results = await Promise.allSettled(providers.map(provider => fetchProviderModels(provider)));
        const nextModels = initial.models.map(model => ({ ...model }));
        const nextBindings = new Map(initial.bindings);
        const usedIds = new Set(nextModels.map(model => model.id));
        const staticByKey = new Map();
        const baselineInstructionsByCredential = new Map();
        const baselineMaxTokensByCredential = new Map();
        for (let index = 0; index < staticEntries.length; index++) {
          const entry = staticEntries[index];
          if (entry.steps) continue;
          const key = `${entry.credential ?? ''}:${entry.upstreamModel ?? entry.id}`;
          if (!staticByKey.has(key)) staticByKey.set(key, []);
          staticByKey.get(key).push(index);
          const entryInstructions = text(entry.instructions);
          if (entry.credential && entryInstructions && !baselineInstructionsByCredential.has(entry.credential)) {
            baselineInstructionsByCredential.set(entry.credential, entryInstructions);
          }
          const entryMaxTokens = numberOrUndefined(entry.maxTokens);
          if (entry.credential && Number.isSafeInteger(entryMaxTokens) && entryMaxTokens > 0
            && !baselineMaxTokensByCredential.has(entry.credential)) {
            baselineMaxTokensByCredential.set(entry.credential, entryMaxTokens);
          }
        }
        for (const outcome of results) {
          if (outcome.status !== 'fulfilled') continue;
          const { provider, discovered } = outcome.value;
          const inheritedInstructions = baselineInstructionsByCredential.get(provider.alias);
          const inheritedMaxTokens = baselineMaxTokensByCredential.get(provider.alias) ?? provider.defaultMaxTokens;
          for (const item of discovered) {
            const key = `${provider.alias}:${item.upstreamModel}`;
            if (staticByKey.has(key)) {
              for (const staticIndex of staticByKey.get(key)) {
                const staticEntry = staticEntries[staticIndex];
                const addEfforts = staticEntry.efforts === undefined && staticEntry.effortMap === undefined
                  && staticEntry.allowEffort !== false && item.efforts.length;
                const addModes = staticEntry.modes === undefined && staticEntry.modeMap === undefined
                  && item.modes?.length && item.modeMap;
                if (addEfforts || addModes) {
                  const enriched = {
                    ...staticEntry,
                    ...(addEfforts && { efforts: item.efforts }),
                    ...(addModes && { modes: item.modes, modeMap: item.modeMap }),
                  };
                  const enrichedModel = safeModel(enriched, trust);
                  const enrichedBinding = enrichedModel ? bindingFor(env, trust, enriched) : null;
                  if (enrichedModel && enrichedBinding && (validProject || !enrichedBinding.appPrefixed)) {
                    nextModels[staticIndex] = enrichedModel;
                    nextBindings.set(enrichedModel.id, enrichedBinding);
                  }
                }
              }
              continue;
            }
            const candidateId = usedIds.has(item.upstreamModel)
              ? `${provider.slug}/${item.upstreamModel}`
              : item.upstreamModel;
            if (usedIds.has(candidateId)) continue;
            const entry = {
              id: candidateId,
              upstreamModel: item.upstreamModel,
              label: item.label,
              provider: provider.label,
              protocol: provider.protocol,
              route: provider.route,
              credential: provider.alias,
              ...(inheritedMaxTokens && { maxTokens: inheritedMaxTokens }),
              ...(inheritedInstructions && { instructions: inheritedInstructions }),
              ...(item.efforts.length ? { efforts: item.efforts } : { allowEffort: false }),
              ...(item.modes?.length && item.modeMap ? { modes: item.modes, modeMap: item.modeMap } : {}),
            };
            const model = safeModel(entry, trust);
            const binding = model ? bindingFor(env, trust, entry) : null;
            if (!model || !binding || (!validProject && binding.appPrefixed)) continue;
            usedIds.add(model.id);
            nextModels.push(model);
            nextBindings.set(model.id, binding);
          }
        }
        state = buildPublicState(nextModels, nextBindings, redact, fetchImpl);
        lastRefreshedAt = Date.now();
        return { models: structuredClone(state.publicModels), configured: state.configured, refreshedAt: lastRefreshedAt, cached: false };
      } finally {
        pendingRefresh = null;
      }
    })();
    return pendingRefresh;
  }

  return {
    get models() { return structuredClone(state.publicModels); },
    get configured() { return state.configured; },
    get hasDynamicProviders() { return providers.length > 0; },
    refreshModels,
    listModels: refreshModels,
    async ensureModels() {
      if (!providers.length) return { models: structuredClone(state.publicModels), configured: state.configured, refreshedAt: lastRefreshedAt, cached: true };
      return refreshModels({ force: false });
    },
    async run({ modelId, prompt, settings = {}, signal, onEvent, questionMode, onQuestion, runId } = {}) {
      const { models, bindings, byId, configured } = state;
      if (!configured) throw new GatewayError('NOT_CONFIGURED', 'Gateway is not configured');
      const selected = models.find(model => model.id === modelId);
      if (!selected) throw new GatewayError('UNKNOWN_MODEL', 'Unknown model');
      if (questionMode !== undefined && questionMode !== 'auto' && questionMode !== 'ask') {
        throw new GatewayError('INVALID_SETTINGS', 'Invalid question mode');
      }
      const emit = typeof onEvent === 'function' ? onEvent : () => {};
      const safeRun = safeRunId(runId);
      const stepIds = selected.steps ?? [selected.id];
      const requestedMode = text(text(settings.mode)?.trim());
      if (settings.mode !== undefined) {
        if (!requestedMode || !modeName.test(requestedMode)) throw new GatewayError('INVALID_SETTINGS', 'Invalid mode');
        if (!stepIds.every(id => bindings.get(id).entry.modes?.includes(requestedMode))) {
          throw new GatewayError('INVALID_SETTINGS', `Unsupported mode: ${redact.text(requestedMode)}`);
        }
      }
      if (ultraCode.test(text(settings.effort)?.trim() ?? '')) {
        throw new GatewayError('INVALID_SETTINGS', 'Unsupported reasoning effort');
      }
      const budgets = {
        deadlineMs: budgetValue(settings.deadlineMs, 'route deadline', true),
        timeoutMs: budgetValue(settings.timeoutMs, 'step timeout', true),
        maxCostUsd: budgetValue(settings.maxCostUsd, 'cost budget'),
      };
      budgets.deadline = budgets.deadlineMs === undefined ? null : performance.now() + budgets.deadlineMs;
      let output = '';
      const completed = [];
      const history = questionMode ? [] : undefined;
      const priorAnswers = [];
      let knownSpend = 0;
      function checkSpend() {
        if (budgets.maxCostUsd !== undefined && knownSpend >= budgets.maxCostUsd) {
          throw new GatewayError('BUDGET_EXCEEDED', 'Gateway cost budget reached');
        }
      }

      const startingPrompt = redact.text(String(prompt ?? ''));
      for (const [index, id] of stepIds.entries()) {
        const model = byId.get(id);
        const binding = bindings.get(id);
        const stepPrompt = index === 0 ? startingPrompt
          : `${startingPrompt}\n\nDraft response:\n${output}\n\nReview the draft and provide the final answer.`;
        const priorContext = priorAnswers.length
          ? `${stepPrompt}\n\nClarifications from previous steps (JSON):\n${JSON.stringify(priorAnswers)}` : stepPrompt;
        const step = index + 1;
        const identity = { id: model.id, label: model.label, provider: model.provider, step };
        const clarifications = [];
        const questions = new Set();
        const stepAttempts = [];
        let attempt = 0;
        let allowQuestion = questionMode === 'ask';
        let result;
        try {
          cancellation(signal);
          checkSpend();
          await emit({ type: 'agent.started', modelId: model.id, label: model.label, provider: model.provider, step, totalSteps: stepIds.length });
          let stepDeadline = questionMode ? performance.now() + configuredStepTimeout(budgets, binding.entry) : undefined;
          do {
            attempt += 1;
            const requestPrompt = questionMode ? clarificationPrompt(priorContext, questionMode, clarifications, allowQuestion) : stepPrompt;
            const publish = questionMode ? event => emit({ ...event, step, attempt }) : emit;
            result = await callModel({ env, trust, project, runId: safeRun, binding, model, prompt: requestPrompt, settings,
              requestedMode, budgets, stepDeadline, isRoute: Boolean(selected.steps), questionMode, signal, redact, emit: publish, fetchImpl, runnerOptions });
            knownSpend = sumCosts([knownSpend, result.metrics.knownCostUsd ?? 0]);
            if (history) {
              const entry = { ...identity, attempt, outcome: result.question ? 'question' : 'completed', ...result.metrics };
              stepAttempts.push(entry);
              history.push(entry);
            }
            if (!result.question) break;

            cancellation(signal);
            checkSpend();
            const { timeoutMs, timeoutScope } = timeRemaining(budgets, stepDeadline);
            if (timeoutMs <= 0) throw timeoutError(timeoutScope);
            const key = repeatKey(result.question);
            if (questions.has(key) || (clarifications.length && !allowQuestion)) {
              throw new GatewayError('QUESTION_STALLED', 'Gateway did not resolve the clarification');
            }
            questions.add(key);
            if (questionMode === 'auto') {
              await emit({ type: 'question.auto_resolved', text: result.question, modelId: model.id, step, attempt });
              clarifications.push({ question: result.question });
            } else {
              if (typeof onQuestion !== 'function') {
                throw new GatewayError('QUESTION_UNAVAILABLE', 'Gateway clarification has no answer handler');
              }
              const waitStarted = performance.now();
              let answer;
              try {
                answer = await withAbort(signal, () => onQuestion({ text: result.question, modelId: model.id, step }));
                cancellation(signal);
              } catch {
                cancellation(signal);
                throw new GatewayError('QUESTION_UNAVAILABLE', 'Gateway clarification could not be answered');
              } finally {
                const waited = performance.now() - waitStarted;
                if (budgets.deadline !== null) budgets.deadline += waited;
                stepDeadline += waited;
              }
              answer = typeof answer === 'string' ? safeClarification(answer, redact) : '';
              if (!answer) {
                throw new GatewayError('QUESTION_UNAVAILABLE', 'Gateway clarification received no answer');
              }
              clarifications.push({ question: result.question, answer });
              // Without an active-time bound, finish with the available clarification.
              allowQuestion = budgets.deadline !== null || Number.isFinite(stepDeadline);
            }
          } while (result.question);
        } catch (error) {
          if (error instanceof GatewayError) {
            const failedStep = error.metrics && { ...identity, ...error.metrics };
            if (failedStep && history) {
              history.push({ ...failedStep, attempt, outcome: 'failed', code: error.code,
                failureKind: error.failureKind, retryable: error.retryable,
                ...Object.fromEntries(['status', 'retryAfterMs', 'timeoutScope']
                  .filter(field => Object.hasOwn(error, field)).map(field => [field, error[field]])) });
            }
            error.metrics = routeMetrics(completed, failedStep, true, history);
          }
          throw error;
        }
        output = result.output;
        if (questionMode === 'ask') priorAnswers.push(...clarifications);
        const metrics = stepAttempts.length > 1 ? { ...result.metrics, ...aggregateMetrics(stepAttempts) } : result.metrics;
        completed.push({ ...identity, ...metrics });
        await emit({ type: 'agent.completed', modelId: model.id, output, metrics, ...(history && { step, attempt }) });
        if (budgets.maxCostUsd !== undefined && knownSpend > budgets.maxCostUsd) {
          throw new GatewayError('BUDGET_EXCEEDED', 'Gateway cost budget exceeded',
            { metrics: routeMetrics(completed, undefined, false, history) });
        }
      }
      const totals = routeMetrics(completed, undefined, false, history);
      await emit({ type: 'usage.recorded', ...totals });
      return {
        output,
        metrics: totals,
        ...(totals.stopReason ? { stopReason: totals.stopReason } : {}),
        ...(totals.truncated ? { truncated: true } : {}),
      };
    },
  };
}

export { GatewayError };
export default createGateway;
