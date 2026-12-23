import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGateway } from '../server/gateway.js';
import { lookupModelPricing, lookupPricingForCandidates, normaliseModelId } from '../server/pricing.js';

const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

test('normalises provider prefixes, date suffixes, and free tags when looking up reference pricing', () => {
  assert.equal(normaliseModelId('anthropic/claude-opus-5-6-20260901'), 'claude-opus-5-6');
  assert.equal(normaliseModelId('models/gemini-4-neon:free'), 'gemini-4-neon');
  assert.equal(normaliseModelId('openai/gpt-6.3-astra-free'), 'gpt-6.3-astra');

  assert.deepEqual(lookupModelPricing('gpt-6.3-astra'), {
    inputUsdPerMillion: 10,
    outputUsdPerMillion: 50,
    cacheReadUsdPerMillion: 1,
    cacheWriteUsdPerMillion: 12.5,
  });
  assert.deepEqual(lookupModelPricing('claude-opus-5-6'), {
    inputUsdPerMillion: 4,
    outputUsdPerMillion: 20,
    cacheReadUsdPerMillion: 0.4,
    cacheWriteUsdPerMillion: 5,
  });
  assert.deepEqual(lookupModelPricing('claude-sonnet-5-6'), {
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 10,
    cacheReadUsdPerMillion: 0.2,
    cacheWriteUsdPerMillion: 2.5,
  });
  assert.deepEqual(lookupModelPricing('claude-fable-5-2'), {
    inputUsdPerMillion: 10,
    outputUsdPerMillion: 50,
    cacheReadUsdPerMillion: 0.25,
    cacheWriteUsdPerMillion: 12.5,
  });
  assert.deepEqual(lookupModelPricing('gemini-4-neon'), {
    inputUsdPerMillion: 3,
    outputUsdPerMillion: 15,
    cacheReadUsdPerMillion: 0.15,
    cacheWriteUsdPerMillion: 3,
  });
  assert.equal(lookupPricingForCandidates('unknown-custom', 'claude-fable-5-2').outputUsdPerMillion, 50);
  assert.equal(lookupModelPricing('completely-unknown-model'), null);
});

test('estimates USD cost from reference pricing table on direct API-key endpoints and native transport', async () => {
  const gateway = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: 'codex,claude,gemini',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_MODELS: JSON.stringify([
      {
        id: 'gpt-6.3-astra',
        upstreamModel: 'gpt-6.3-astra',
        label: 'GPT-6.3 Astra',
        provider: 'OpenAI',
        protocol: 'responses',
        route: '/direct/codex/v1',
        credential: 'CODEX',
        modes: ['fast'],
        modeMap: { fast: { serviceTier: 'fast' } },
      },
      {
        id: 'claude-opus-5-6',
        upstreamModel: 'claude-opus-5-6',
        label: 'Claude Opus 5.6',
        provider: 'Anthropic',
        protocol: 'anthropic-messages',
        route: '/direct/claude/v1',
        credential: 'CLAUDE',
      },
      {
        id: 'claude-sonnet-5-6',
        upstreamModel: 'claude-sonnet-5-6',
        label: 'Claude Sonnet 5.6',
        provider: 'Anthropic',
        protocol: 'anthropic-messages',
        route: '/direct/claude/v1',
        credential: 'CLAUDE',
      },
      {
        id: 'claude-fable-5-2',
        upstreamModel: 'claude-fable-5-2',
        label: 'Claude Fable 5.2',
        provider: 'Anthropic',
        protocol: 'anthropic-messages',
        route: '/direct/claude/v1',
        credential: 'CLAUDE',
      },
      {
        id: 'gemini-4-neon',
        upstreamModel: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        provider: 'Google',
        protocol: 'gemini-generate-content',
        route: '/direct/gemini/v1beta',
        credential: 'GEMINI',
      },
    ]),
  }, async (url, init) => {
    const pathname = new URL(url).pathname;
    const body = JSON.parse(init.body);
    if (pathname.includes('/direct/codex/')) {
      return json({
        status: 'completed',
        model: body.model,
        service_tier: body.service_tier,
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Astra answer' }] }],
        usage: {
          input_tokens: 100_000,
          input_tokens_details: { cached_tokens: 40_000 },
          output_tokens: 20_000,
        },
      });
    }
    if (pathname.includes('/direct/claude/')) {
      return json({
        type: 'message',
        model: body.model,
        content: [{ type: 'text', text: 'Claude answer' }],
        usage: {
          input_tokens: 50_000,
          cache_read_input_tokens: 20_000,
          cache_creation_input_tokens: 10_000,
          output_tokens: 10_000,
        },
      });
    }
    return json({
      modelVersion: 'gemini-4-neon',
      candidates: [{ content: { parts: [{ text: 'Gemini answer' }] }, finishReason: 'STOP' }],
      usageMetadata: {
        promptTokenCount: 100_000,
        cachedContentTokenCount: 20_000,
        candidatesTokenCount: 10_000,
      },
    });
  });

  // GPT-6.3 Astra with native fast transport:
  // uncached input: 60k * $10/1M = $0.60, cache read: 40k * $1/1M = $0.04, output: 20k * $50/1M = $1.00 -> $1.64
  const astra = await gateway.run({ modelId: 'gpt-6.3-astra', prompt: 'Hi', settings: { stream: false, mode: 'fast' } });
  assert.equal(astra.metrics.costUsd, 1.64);
  assert.equal(astra.metrics.costBasis, 'tariff_estimate');

  // Claude Opus 5.6:
  // uncached input: 50k * $4/1M = $0.20, cache read: 20k * $0.4/1M = $0.008, cache write: 10k * $5/1M = $0.05, output: 10k * $20/1M = $0.20 -> $0.458
  const opus = await gateway.run({ modelId: 'claude-opus-5-6', prompt: 'Hi', settings: { stream: false } });
  assert.equal(opus.metrics.costUsd, 0.458);
  assert.equal(opus.metrics.costBasis, 'tariff_estimate');

  // Claude Sonnet 5.6:
  // uncached input: 50k * $2/1M = $0.10, cache read: 20k * $0.2/1M = $0.004, cache write: 10k * $2.5/1M = $0.025, output: 10k * $10/1M = $0.10 -> $0.229
  const sonnet = await gateway.run({ modelId: 'claude-sonnet-5-6', prompt: 'Hi', settings: { stream: false } });
  assert.equal(sonnet.metrics.costUsd, 0.229);
  assert.equal(sonnet.metrics.costBasis, 'tariff_estimate');

  // Claude Fable 5.2:
  // uncached input: 50k * $10/1M = $0.50, cache read: 20k * $0.25/1M = $0.005, cache write: 10k * $12.5/1M = $0.125, output: 10k * $50/1M = $0.50 -> $1.13
  const fable = await gateway.run({ modelId: 'claude-fable-5-2', prompt: 'Hi', settings: { stream: false } });
  assert.equal(fable.metrics.costUsd, 1.13);
  assert.equal(fable.metrics.costBasis, 'tariff_estimate');

  // Gemini 4 Neon:
  // uncached input: 80k * $3/1M = $0.24, cache read: 20k * $0.15/1M = $0.003, output: 10k * $15/1M = $0.15 -> $0.393
  const gemini = await gateway.run({ modelId: 'gemini-4-neon', prompt: 'Hi', settings: { stream: false } });
  assert.equal(gemini.metrics.costUsd, 0.393);
  assert.equal(gemini.metrics.costBasis, 'tariff_estimate');
});

test('prefers gateway-reported cost_usd over reference pricing table', async () => {
  const gateway = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_MODELS: JSON.stringify([{
      id: 'opus-billed',
      protocol: 'anthropic-messages',
      route: '/direct/claude/v1',
      upstreamModel: 'claude-opus-5-6',
      credential: 'CLAUDE',
      directApiKey: true,
    }]),
  }, async () => json({
    type: 'message',
    model: 'claude-opus-5-6',
    content: [{ type: 'text', text: 'Billed' }],
    usage: { input_tokens: 50_000, output_tokens: 10_000, cost_usd: 0.1234 },
  }));

  const result = await gateway.run({ modelId: 'opus-billed', prompt: 'Hi', settings: { stream: false } });
  assert.equal(result.metrics.costUsd, 0.1234);
  assert.equal(result.metrics.costBasis, 'gateway_reported');
});
