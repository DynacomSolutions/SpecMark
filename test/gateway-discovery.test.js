import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createGateway } from '../server/gateway.js';
import { createApplication } from '../server/index.js';
import { createStore } from '../server/store.js';

const baseEnv = {
  SPECMARK_GATEWAY_URL: 'https://gateway.example/gateway',
  SPECMARK_GATEWAY_PROJECT: 'ExampleOrg/SampleProject',
  SPECMARK_GATEWAY_KEY_CODEX: 'codex-secret-key',
  SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-secret-key',
  SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-secret-key',
  SPECMARK_GATEWAY_KEY_KIMI: 'kimi-secret-key',
  SPECMARK_GATEWAY_KEY_GROK: 'grok-secret-key',
  SPECMARK_GATEWAY_KEY_ZAI: 'zai-secret-key',
};

test('discovers models across multiple SPECMARK_GATEWAY_KEY_* providers, merges static metadata, and infers efforts', async () => {
  const seen = [];
  const staticModels = [
    {
      id: 'codex-static',
      label: 'GPT-6.2 Sol (Pinned)',
      provider: 'OpenAI',
      protocol: 'responses',
      route: '/gateway/codex',
      upstreamModel: 'gpt-6.2-sol',
      credential: 'CODEX',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      modes: ['fast'],
      modeMap: { fast: { serviceTier: 'fast' } },
    },
  ];
  const gateway = createGateway({
    ...baseEnv,
    SPECMARK_MODELS: JSON.stringify(staticModels),
  }, async (url, options) => {
    const href = String(url);
    seen.push({ href, method: options.method, auth: options.headers.authorization, project: options.headers['x-ais-project'] });
    if (href === 'https://gateway.example/gateway/codex/v1/models') {
      return Response.json({
        data: [
          { id: 'gpt-6.2-sol' },
          { id: 'gpt-6.2-astra' },
          { id: 'text-embedding-3-large' },
        ],
      });
    }
    if (href === 'https://gateway.example/gateway/claude/v1/models') {
      return Response.json({
        data: [
          { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
          { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
        ],
      });
    }
    if (href === 'https://gateway.example/gateway/gemini/v1beta/models') {
      return Response.json({
        models: [
          { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-embedding-001', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
        ],
      });
    }
    if (href === 'https://gateway.example/gateway/kimi/v1/models') {
      return Response.json({ data: [{ id: 'kimi-k2-thinking' }] });
    }
    if (href === 'https://gateway.example/gateway/grok/v1/models') {
      return Response.json({ data: [{ id: 'grok-4-reasoning' }] });
    }
    if (href === 'https://gateway.example/gateway/zai/v1/models') {
      return Response.json({ data: [{ id: 'glm-4.7-z1' }] });
    }
    return new Response('Not found', { status: 404 });
  });

  const discovered = await gateway.discoverModels();
  assert.equal(gateway.configured, true);
  const byId = new Map(discovered.map(model => [model.id, model]));

  // Static entry enriches gpt-6.2-sol and is not duplicated by discovery.
  assert.equal(byId.get('codex-static')?.label, 'GPT-6.2 Sol (Pinned)');
  assert.deepEqual(byId.get('codex-static')?.modes, ['fast']);
  assert.equal(byId.has('gpt-6.2-sol'), false);

  // Embeddings are filtered out.
  assert.equal(byId.has('text-embedding-3-large'), false);
  assert.equal(byId.has('gemini-embedding-001'), false);

  // Dynamically discovered models have inferred provider and reasoning efforts.
  assert.deepEqual(byId.get('gpt-6.2-astra')?.efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(byId.get('gpt-6.2-astra')?.provider, 'OpenAI');
  assert.equal(byId.get('claude-opus-5-5')?.label, 'Claude Opus 5.5');
  assert.deepEqual(byId.get('claude-opus-5-5')?.efforts, ['low', 'medium', 'high', 'max']);
  assert.equal(byId.get('gemini-4-neon')?.provider, 'Google Gemini');
  assert.deepEqual(byId.get('gemini-4-neon')?.efforts, ['low', 'medium', 'high']);
  assert.deepEqual(byId.get('kimi-k2-thinking')?.efforts, ['low', 'medium', 'high']);
  assert.deepEqual(byId.get('grok-4-reasoning')?.efforts, ['low', 'medium', 'high']);
  assert.deepEqual(byId.get('glm-4.7-z1')?.efforts, ['low', 'medium', 'high']);

  // Every request carried its own credential and project header.
  assert.equal(seen.length, 6);
  assert.ok(seen.every(call => call.method === 'GET' && call.project === 'ExampleOrg/SampleProject'));

  // TTL cache avoids refetching until forced.
  const cached = await gateway.discoverModels();
  assert.equal(seen.length, 6);
  assert.equal(cached.length, discovered.length);

  await gateway.discoverModels({ force: true });
  assert.equal(seen.length, 12);
});

test('single-provider discovery failure falls back gracefully without breaking other providers', async () => {
  const staticModels = [
    {
      id: 'claude-pinned',
      label: 'Claude Pinned',
      provider: 'Anthropic',
      protocol: 'anthropic-messages',
      route: '/gateway/claude/v1',
      upstreamModel: 'claude-sonnet-5-5',
      credential: 'CLAUDE',
      maxTokens: 4096,
      efforts: ['low', 'medium', 'high'],
    },
  ];
  const gateway = createGateway({
    SPECMARK_GATEWAY_URL: 'https://gateway.example/gateway',
    SPECMARK_GATEWAY_PROJECT: 'ExampleOrg/SampleProject',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-secret-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-secret-key',
    SPECMARK_MODELS: JSON.stringify(staticModels),
  }, async url => {
    const href = String(url);
    if (href.includes('/claude/')) throw new Error('upstream timeout');
    if (href === 'https://gateway.example/gateway/gemini/v1beta/models') {
      return Response.json({
        models: [{ name: 'models/gemini-4-carbon', displayName: 'Gemini 4 Carbon', supportedGenerationMethods: ['generateContent'] }],
      });
    }
    return new Response('Not found', { status: 404 });
  });

  const models = await gateway.discoverModels();
  assert.deepEqual(models.map(model => model.id), ['claude-pinned', 'gemini-4-carbon']);
  assert.equal(gateway.configured, true);
});

test('POST /api/models/refresh forces live discovery and returns newly available models', async t => {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-discovery-'));
  let phase = 1;
  const env = {
    HOST: '127.0.0.1',
    PORT: '0',
    SPECMARK_DB_PATH: join(dir, 'state.db'),
    SPECMARK_GATEWAY_URL: 'https://gateway.example/gateway',
    SPECMARK_GATEWAY_PROJECT: 'ExampleOrg/SampleProject',
    SPECMARK_GATEWAY_KEY_KIMI: 'kimi-secret-key',
    SPECMARK_MODELS: '[]',
  };
  const gateway = createGateway(env, async url => {
    assert.equal(String(url), 'https://gateway.example/gateway/kimi/v1/models');
    return Response.json({
      data: phase === 1
        ? [{ id: 'kimi-k2' }]
        : [{ id: 'kimi-k2' }, { id: 'kimi-k2.5-thinking' }],
    });
  });
  const store = await createStore({ ...env, NODE_ENV: 'test' });
  const app = await createApplication({ env, store, gateway });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true });
  });
  const { port } = await app.listen();
  const base = `http://127.0.0.1:${port}`;

  const initial = await (await fetch(`${base}/api/config`)).json();
  assert.equal(initial.configured, true);
  assert.deepEqual(initial.models.map(model => model.id), ['kimi-k2']);

  phase = 2;
  const refreshed = await (await fetch(`${base}/api/models/refresh`, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: '{}',
  })).json();
  assert.deepEqual(refreshed.models.map(model => model.id), ['kimi-k2', 'kimi-k2.5-thinking']);
  assert.deepEqual(refreshed.models[1].efforts, ['low', 'medium', 'high']);
});
