import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway } from '../server/gateway.js';

const base = {
  SPECMARK_GATEWAY_URL: 'https://gateway.example/gateway',
  SPECMARK_GATEWAY_PROJECT: 'ExampleOrg/SampleProject',
  SPECMARK_GATEWAY_KEY: 'example-key',
};

const responseModel = {
  id: 'writer', protocol: 'responses', route: '/gateway/writer/v1',
  upstreamModel: 'codex-default', modes: ['fast', 'ultracode'],
  modeMap: { fast: 'codex-fast', ultracode: 'codex-ultracode' },
};

const response = () => Response.json({
  model: 'codex-effective', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }],
  usage: { input_tokens: 1, output_tokens: 1 },
});

test('advertises modes and forwards the mapped upstream model without changing effort', async () => {
  const calls = [];
  const gateway = createGateway({ ...base, SPECMARK_MODELS: JSON.stringify([responseModel]) }, async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    return response();
  });

  assert.deepEqual(gateway.models[0].modes, ['fast', 'ultracode']);
  const result = await gateway.run({ modelId: 'writer', settings: { mode: 'fast' } });
  assert.equal(calls[0].body.model, 'codex-fast');
  assert.deepEqual(calls[0].body.reasoning, { summary: 'detailed' });
  assert.equal(calls[0].body.reasoning.effort, undefined);
  assert.equal(result.metrics.models[0].requestedModel, 'codex-default');
  assert.equal(result.metrics.models[0].forwardedModel, 'codex-fast');
  assert.equal(result.metrics.models[0].appliedMode, 'fast');
  assert.equal(result.metrics.models[0].appliedEffort, null);
  assert.equal(result.metrics.models[0].effectiveSettings.requestedMode, 'fast');
  assert.equal(result.metrics.models[0].effectiveSettings.mode, 'fast');
});

test('keeps effort independent when mode is absent and rejects unsupported modes', async () => {
  const calls = [];
  const gateway = createGateway({ ...base, SPECMARK_MODELS: JSON.stringify([
    { ...responseModel, efforts: ['low', 'high'] },
  ]) }, async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return response();
  });

  const result = await gateway.run({ modelId: 'writer', settings: { effort: 'high' } });
  assert.equal(calls[0].model, 'codex-default');
  assert.equal(calls[0].reasoning.effort, 'high');
  assert.equal(result.metrics.models[0].appliedMode, null);
  await assert.rejects(gateway.run({ modelId: 'writer', settings: { mode: 'turbo' } }), {
    code: 'INVALID_SETTINGS', message: 'Unsupported mode: turbo',
  });
});

test('rejects malformed mode catalogues before enabling the gateway', () => {
  const gateway = createGateway({ ...base, SPECMARK_MODELS: JSON.stringify([
    { ...responseModel, modeMap: { fast: 'not a model id', ultracode: 'codex-ultracode' } },
  ]) }, async () => response());
  assert.equal(gateway.configured, false);
  assert.deepEqual(gateway.models, []);
});

test('forwards an explicitly configured OpenAI Fast service tier and records the reported tier', async () => {
  const calls = [];
  const model = {
    id: 'fast-writer', protocol: 'responses', route: '/gateway/fast-writer/v1',
    upstreamModel: 'gpt-6.2-sol', modes: ['fast'],
    modeMap: { fast: { serviceTier: 'fast' } },
  };
  const gateway = createGateway({ ...base, SPECMARK_MODELS: JSON.stringify([model]) }, async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return Response.json({
      model: 'gpt-6.2-sol', service_tier: 'fast',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }],
      usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.02 },
    });
  });
  const result = await gateway.run({ modelId: model.id, settings: { mode: 'fast' } });
  assert.equal(calls[0].service_tier, 'fast');
  assert.equal(result.metrics.models[0].responseServiceTier, 'fast');
  assert.equal(result.metrics.models[0].costBasis, 'gateway_reported');
  assert.equal(result.metrics.models[0].costUsd, 0.02);
});

test('forwards Anthropic Fast speed only when explicitly mapped', async () => {
  const calls = [];
  const model = {
    id: 'fast-reviewer', protocol: 'anthropic-messages', route: '/gateway/fast-reviewer/v1',
    upstreamModel: 'claude-opus-5-5', maxTokens: 100, modes: ['fast'],
    modeMap: { fast: { speed: 'fast' } },
  };
  const gateway = createGateway({ ...base, SPECMARK_MODELS: JSON.stringify([model]) }, async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return Response.json({
      model: model.upstreamModel, content: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 1, output_tokens: 1, speed: 'fast', cost_usd: 0.03 },
    });
  });
  const result = await gateway.run({ modelId: model.id, settings: { mode: 'fast' } });
  assert.equal(calls[0].speed, 'fast');
  assert.equal(result.metrics.models[0].responseSpeed, 'fast');
});

test('rejects native Fast mappings for unsupported protocols and UltraCode as a mode', () => {
  const unsupported = createGateway({ ...base, SPECMARK_MODELS: JSON.stringify([{
    id: 'chat', protocol: 'chat-completions', route: '/gateway/chat/v1',
    modes: ['fast'], modeMap: { fast: { serviceTier: 'fast' } },
  }]) }, async () => response());
  assert.equal(unsupported.configured, false);
  const ultra = createGateway({ ...base, SPECMARK_MODELS: JSON.stringify([{
    id: 'writer', protocol: 'responses', route: '/gateway/writer/v1',
    modes: ['ultracode'], modeMap: { ultracode: { serviceTier: 'fast' } },
  }]) }, async () => response());
  assert.equal(ultra.configured, false);
});
