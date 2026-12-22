// Reference API list prices (USD per 1M tokens) aligned with AiSwitcher model-pricing.ts.
// Used for local token-count-based cost estimates (costBasis: 'tariff_estimate'), including
// subscription/pool credentials when the gateway does not report billed cost_usd.

function rates(inputUsdPerMillion, outputUsdPerMillion, cacheReadUsdPerMillion, cacheWriteUsdPerMillion = inputUsdPerMillion) {
  return Object.freeze({
    inputUsdPerMillion,
    outputUsdPerMillion,
    cacheReadUsdPerMillion,
    cacheWriteUsdPerMillion,
  });
}

export const MODEL_PRICES = Object.freeze({
  // Anthropic / Claude
  'claude-opus-5-6': rates(4, 20, 0.4, 5),
  'claude-opus-5-5': rates(4, 20, 0.4, 5),
  'claude-opus-5': rates(5, 25, 0.5, 6.25),
  'claude-opus-4-8': rates(5, 25, 0.5, 6.25),
  'claude-opus-4-7': rates(5, 25, 0.5, 6.25),
  'claude-opus-4-6': rates(5, 25, 0.5, 6.25),
  'claude-opus-4-5': rates(5, 25, 0.5, 6.25),
  'claude-sonnet-5-6': rates(2, 10, 0.2, 2.5),
  'claude-sonnet-5-5': rates(2, 10, 0.2, 2.5),
  'claude-sonnet-5': rates(2, 10, 0.2, 2.5),
  'claude-sonnet-4-6': rates(3, 15, 0.3, 3.75),
  'claude-sonnet-4-5': rates(3, 15, 0.3, 3.75),
  'claude-haiku-5-5': rates(0.1, 0.5, 0.01, 0.125),
  'claude-haiku-4-5': rates(1, 5, 0.1, 1.25),
  'claude-fable-5-2': rates(10, 50, 0.25, 12.5),
  'claude-fable-5-1': rates(10, 50, 0.25, 12.5),
  'claude-fable-5': rates(10, 50, 1, 12.5),

  // OpenAI / Codex
  'gpt-6.3-astra': rates(10, 50, 1, 12.5),
  'gpt-6.2-astra': rates(10, 50, 1, 12.5),
  'gpt-6-astra': rates(10, 50, 1, 12.5),
  'gpt-6.2-sol': rates(4, 20, 0.4, 5),
  'gpt-6.1-sol': rates(4, 20, 0.4, 5),
  'gpt-6-sol': rates(4, 20, 0.4, 5),
  'gpt-6.1-terra': rates(2, 12, 0.2, 2.5),
  'gpt-6-luna': rates(0.2, 1.2, 0.02, 0.25),
  'gpt-5.6': rates(4, 20, 0.4, 5),
  'gpt-5.6-sol': rates(4, 20, 0.4, 5),
  'gpt-5.6-terra': rates(2, 12, 0.2, 2.5),
  'gpt-5.6-luna': rates(0.2, 1.2, 0.02, 0.25),
  'gpt-5.5': rates(5, 30, 0.5),
  'gpt-5.4': rates(2.5, 15, 0.25),
  'gpt-5.4-mini': rates(0.75, 4.5, 0.075),
  'gpt-5.4-nano': rates(0.2, 1.25, 0.02),
  'gpt-5.3-codex': rates(1.75, 14, 0.175),
  'gpt-5.2-codex': rates(1.75, 14, 0.175),
  'gpt-5.2': rates(1.75, 14, 0.175),
  'gpt-5.1-codex-mini': rates(0.25, 2, 0.025),
  'gpt-5.1': rates(1.25, 10, 0.125),
  'gpt-5': rates(1.25, 10, 0.125),
  'gpt-4o': rates(2.5, 10, 1.25),

  // Google / Gemini
  'gemini-4-neon': rates(3, 15, 0.15),
  'gemini-4-argon': rates(4, 20, 0.2),
  'gemini-4-carbon': rates(4, 20, 0.2),
  'gemini-4-hydrogen': rates(1.5, 7.5, 0.075),
  'gemini-helium': rates(0.75, 3.75, 0.075),
  'gemini-3.8-flash': rates(0.75, 3.75, 0.075),
  'gemini-3.1-flash-image': rates(0.5, 60, 0.05),

  // xAI / Grok
  'grok-4.7': rates(2, 6, 0.5),
  'grok-4.6': rates(2, 6, 0.5),
  'grok-4.5': rates(2, 6, 0.3),
  'grok-4.3': rates(1.25, 2.5, 0.2),
  'grok-build-latest': rates(2, 6, 0.3),
  'grok-build-0.1': rates(1, 2, 0.2),

  // Z.ai / GLM
  'glm-5.4': rates(1.4, 4.4, 0.26),
  'glm-5.3': rates(1.4, 4.4, 0.26),
  'glm-5.3-flash': rates(0.15, 0.5, 0.03),
  'glm-5.2': rates(1.4, 4.4, 0.26),
  'glm-5.1': rates(1.4, 4.4, 0.26),
  'glm-5-turbo': rates(1.2, 4, 0.24),
  'glm-5': rates(1, 3.2, 0.2),
  'glm-4.7': rates(0.6, 2.2, 0.11),
  'glm-4.7-flash': rates(0.07, 0.4, 0.01),
  'glm-4.6': rates(0.6, 2.2, 0.11),
  'glm-4.6v': rates(0.3, 0.9, 0.05),
  'glm-4.5': rates(0.6, 2.2, 0.11),
  'glm-4.5-air': rates(0.2, 1.1, 0.03),
  'glm-4.5v': rates(0.6, 1.8, 0.11),

  // Moonshot / Kimi
  'kimi-k3.1-pro': rates(2, 10, 0.2),
  'kimi-k3.1-pro-highspeed': rates(4, 20, 0.2),
  'kimi-k3': rates(3, 15, 0.3),
  'kimi-k2.7-code': rates(0.95, 4, 0.19),
  'kimi-k2.6': rates(0.95, 4, 0.16),
  'kimi-k2.5': rates(0.6, 3, 0.1),

  // OpenCode Go / DeepSeek / Qwen / MiniMax / MiMo / LongCat / SubQ / LocalLLM
  'deepseek-v4.1-flash': rates(0.3, 1.2, 0.006),
  'deepseek-v4-pro': rates(0.66, 1.98, 0.022),
  'deepseek-v4-flash': rates(0.22, 0.66, 0.007),
  'deepseek-v4-flash-vision-exp': rates(0.22, 0.66, 0.007),
  'qwen4-max': rates(1.5, 4.5, 0.075, 1.875),
  'qwen3.8-max': rates(2, 6, 0.25, 2.5),
  'qwen3.8-flash': rates(0.15, 0.47, 0.016, 0.2),
  'qwen3.7-max': rates(2.5, 7.5, 0.5, 3.125),
  'qwen3.7-plus': rates(0.4, 1.6, 0.04, 0.5),
  'qwen3.6-plus': rates(0.5, 3, 0.05, 0.625),
  'qwen3.5-plus': rates(0.2, 1.2, 0.02, 0.25),
  'minimax-m3': rates(0.3, 1.2, 0.06),
  'minimax-m2.7': rates(0.3, 1.2, 0.06, 0.375),
  'minimax-m2.5': rates(0.3, 1.2, 0.03, 0.375),
  'mimo-v2.5': rates(0.14, 0.28, 0.0028),
  'mimo-v2.5-pro': rates(0.435, 0.87, 0.003625),
  'mimo-v2-pro': rates(1, 3, 0.2),
  'mimo-v2-omni': rates(0.4, 2, 0.08),
  'longcat-2.0': rates(0.3, 1.2, 0.006),
  'muse-spark-1.3-contributor': rates(0.1, 0.2, 0.002),
  'muse-spark-1.2-contributor': rates(0.1, 0.2, 0.002),
  'hy4-preview': rates(0.834, 2.501, 0.042),
  'hy3': rates(0.14, 0.58, 0.035),
  'subq-savant-1.4': rates(0.1, 0.5, 0.01),
  'subq-snap-1.2': rates(0.04, 0, 0.04),
  'qwen3-14b-abliterated': rates(0, 0, 0, 0),
  'qwen3.5-9b-abliterated': rates(0, 0, 0, 0),
  'qwen4-35b-a3b-uncensored': rates(0, 0, 0, 0),
  'qwen4-35b-a3b-abliterated': rates(0, 0, 0, 0),

  // Bedrock profiles
  'amazon.ergo-1.0': rates(1, 3, 0.03, 1.25),
  'global.amazon.ergo-1.0': rates(1, 3, 0.03, 1.25),
  'us.amazon.ergo-1.0': rates(1.1, 3.3, 0.033, 1.375),
});

export const MODEL_PRICE_ALIASES = Object.freeze({
  'k3': 'kimi-k3',
  'k3-256k': 'kimi-k3',
  'k3-high': 'kimi-k3',
  'k3-low': 'kimi-k3',
  'k3.1-pro': 'kimi-k3.1-pro',
  'k3.1-pro-highspeed': 'kimi-k3.1-pro-highspeed',
  'kimi-for-coding': 'kimi-k3.1-pro',
  'glm-5.3-highspeed': 'glm-5.3',
  'ox-alpha': 'glm-5.3-flash',
  'ox-alpha-free': 'glm-5.3-flash',
  'x-preview-f': 'glm-5.3-flash',
  'x-preview-f-free': 'glm-5.3-flash',
  'grok-4.7-build': 'grok-4.7',
  'grok-4.7-build-fast': 'grok-4.7',
  'grok-4.6-build': 'grok-4.6',
  'grok-4.5-build': 'grok-4.5',
  'gemini-3.8-flash-tiered': 'gemini-3.8-flash',
  'gemini-flash-worker-agy': 'gemini-3.8-flash',
  'gemini-4-hydrogen-sonar': 'gemini-4-hydrogen',
  'gemini-pro-orchestrator-neon': 'gemini-4-neon',
  'subq-savant-latest': 'subq-savant-1.4',
  'subq-snap-latest': 'subq-snap-1.2',
  'gpt-reserve': 'gpt-5.6-sol',
});

export function normaliseModelId(model) {
  if (typeof model !== 'string') return '';
  const trimmed = model.trim();
  if (!trimmed) return '';
  const slash = trimmed.lastIndexOf('/');
  const bare = (slash === -1 ? trimmed : trimmed.slice(slash + 1)).toLowerCase();
  const undated = bare
    .replace(/^(?:us|eu|apac|global|ca)\.(?:openai|anthropic|meta)\./, '')
    .replace(/^(?:openai|anthropic|meta)\./, '')
    .replace(/(?:-\d{8}|@\d{8})$/, '')
    .replace(/(?:-free|:free|:global)+$/, '');
  const aliased = MODEL_PRICE_ALIASES[undated] ?? undated;
  if (Object.hasOwn(MODEL_PRICES, aliased)) return aliased;

  if (aliased.startsWith('gemini-')) {
    const unsuffixed = aliased.replace(/-(?:minimal|low|medium|high|xhigh|max)$/, '');
    if (unsuffixed !== aliased) {
      const target = MODEL_PRICE_ALIASES[unsuffixed] ?? unsuffixed;
      if (Object.hasOwn(MODEL_PRICES, target)) return target;
    }
  }

  const stripped = aliased.replace(/(?:\[1m\]|-latest)$/, '');
  if (stripped !== aliased) {
    const target = MODEL_PRICE_ALIASES[stripped] ?? stripped;
    if (Object.hasOwn(MODEL_PRICES, target)) return target;
  }

  return aliased;
}

export function lookupModelPricing(model) {
  if (typeof model !== 'string' || !model.trim()) return null;
  const exact = model.trim().toLowerCase();
  if (Object.hasOwn(MODEL_PRICES, exact)) return MODEL_PRICES[exact];
  const normalised = normaliseModelId(model);
  if (Object.hasOwn(MODEL_PRICES, normalised)) return MODEL_PRICES[normalised];
  return null;
}

export function lookupPricingForCandidates(...candidates) {
  for (const candidate of candidates) {
    const found = lookupModelPricing(candidate);
    if (found) return found;
  }
  return null;
}
