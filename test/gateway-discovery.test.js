import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGateway } from '../server/gateway.js';
import { createApplication } from '../server/index.js';
import { createStore } from '../server/store.js';

const baseEnv = {
  SPECMARK_GATEWAY_URL: 'https://ais.example',
  SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
  SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
  SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
  SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
  SPECMARK_GATEWAY_KEY_GROK: 'grok-key',
  SPECMARK_GATEWAY_KEY_KIMI: 'kimi-key',
  SPECMARK_GATEWAY_KEY_ZAI: 'zai-key',
  SPECMARK_GATEWAY_KEY_OPENCODE: 'opencode-key',
  SPECMARK_GATEWAY_KEY_SUBQ: 'subq-key',
  SPECMARK_GATEWAY_KEY_BASALT: 'basalt-key',
  SPECMARK_GATEWAY_KEY_LOCALLLM: 'localllm-key',
  SPECMARK_GATEWAY_KEY_BEDROCK: 'bedrock-key',
};

test('discovers models across all SPECMARK_GATEWAY_KEY_* providers using exact AIS routes and infers reasoning efforts', async () => {
  const seen = new Map();
  const responsesByPath = {
    '/gateway/specmark-codex/v1/models': { data: [{ id: 'gpt-6.2-sol' }, { id: 'text-embedding-3-large' }] },
    '/gateway/specmark-claude/v1/models': { data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }] },
    '/gateway/specmark-gemini/v1beta/models': {
      models: [
        { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-004', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
      ],
    },
    '/gateway/specmark-grok/xai/v1/models': { data: [{ id: 'grok-4-reasoning' }] },
    '/gateway/specmark-kimi/v1/models': { data: [{ id: 'kimi-k2-thinking' }] },
    '/gateway/specmark-zai/v1/models': { data: [{ id: 'glm-4.7' }] },
    '/gateway/specmark-opencode/v1/models': { data: [{ id: 'opencode-reasoner' }] },
    '/gateway/specmark-subq/v1/models': { data: [{ id: 'subq-alpha' }] },
    '/gateway/specmark-basalt/v1/models': { data: [{ id: 'basalt-v1' }] },
    '/gateway/specmark-localllm/v1/models': { data: [{ id: 'deepseek-r1-local' }] },
    '/gateway/specmark-bedrock/v1/models': { data: [{ id: 'bedrock-claude-sonnet' }] },
  };

  const gateway = createGateway(baseEnv, async (url, init) => {
    const pathname = new URL(url).pathname;
    seen.set(pathname, init);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.headers['x-ais-project'], 'DynacomSolutions/SpecMark');
    return Response.json(responsesByPath[pathname]);
  });

  assert.equal(gateway.hasDynamicProviders, true);
  assert.equal(gateway.configured, false);
  const result = await gateway.refreshModels({ force: true });
  assert.equal(result.configured, true);
  assert.equal(gateway.configured, true);
  assert.deepEqual([...seen.keys()].sort(), Object.keys(responsesByPath).sort());

  const byId = new Map(gateway.models.map(model => [model.id, model]));
  assert.equal(byId.has('text-embedding-3-large'), false);
  assert.equal(byId.has('text-embedding-004'), false);
  assert.deepEqual(byId.get('gpt-6.2-sol').efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(byId.get('gpt-6.2-sol').provider, 'OpenAI');
  assert.deepEqual(byId.get('claude-opus-5-5').efforts, ['low', 'medium', 'high', 'max']);
  assert.equal(byId.get('claude-opus-5-5').label, 'Claude Opus 5.5');
  assert.equal(byId.get('claude-opus-5-5').provider, 'Anthropic');
  assert.deepEqual(byId.get('gemini-4-neon').efforts, ['minimal', 'low', 'medium', 'high']);
  assert.equal(byId.get('gemini-4-neon').label, 'Gemini 4 Neon');
  assert.equal(byId.get('gemini-4-neon').provider, 'Google Gemini');
  assert.deepEqual(byId.get('grok-4-reasoning').efforts, ['low', 'medium', 'high']);
  assert.deepEqual(byId.get('kimi-k2-thinking').efforts, ['low', 'medium', 'high']);
  assert.deepEqual(byId.get('glm-4.7').efforts, ['low', 'medium', 'high']);
  assert.deepEqual(byId.get('deepseek-r1-local').efforts, ['low', 'medium', 'high']);
  assert.deepEqual(byId.get('bedrock-claude-sonnet').efforts, ['low', 'medium', 'high', 'max']);
});

test('merges static SPECMARK_MODELS with discovered models and falls back gracefully when a provider fails', async () => {
  const staticModels = [
    {
      id: 'codex-static',
      upstreamModel: 'gpt-6.2-sol',
      label: 'Codex Curated',
      provider: 'OpenAI',
      protocol: 'responses',
      route: '/gateway/specmark-codex/v1',
      credential: 'CODEX',
      efforts: ['medium', 'high'],
    },
    {
      id: 'claude-static',
      upstreamModel: 'claude-sonnet-5-5',
      label: 'Claude Curated',
      provider: 'Anthropic',
      protocol: 'anthropic-messages',
      route: '/gateway/specmark-claude/v1',
      credential: 'CLAUDE',
      maxTokens: 4096,
    },
  ];

  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_MODELS: JSON.stringify(staticModels),
  };

  const gateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    if (pathname === '/gateway/specmark-codex/v1/models') {
      return Response.json({ data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra' }] });
    }
    if (pathname === '/gateway/specmark-claude/v1/models') {
      return new Response('upstream failure', { status: 503 });
    }
    if (pathname === '/gateway/specmark-gemini/v1beta/models') {
      return Response.json({
        models: [{ name: 'models/gemini-4-carbon', displayName: 'Gemini 4 Carbon', supportedGenerationMethods: ['generateContent'] }],
      });
    }
    throw new Error('Unexpected path: ' + pathname);
  });

  await gateway.refreshModels({ force: true });
  const ids = gateway.models.map(model => model.id);
  assert.deepEqual(ids, ['codex-static', 'claude-static', 'gpt-6.2-astra', 'gemini-4-carbon']);
  assert.deepEqual(gateway.models.find(m => m.id === 'codex-static').efforts, ['medium', 'high']);
  assert.deepEqual(gateway.models.find(m => m.id === 'gpt-6.2-astra').efforts, ['low', 'medium', 'high', 'xhigh']);
});

test('caches discovered models until TTL expires and POST /api/models/refresh forces immediate reload', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-discovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  let listCalls = 0;
  let dynamicList = [{ id: 'gpt-6.2-sol' }];
  const env = {
    HOST: '127.0.0.1',
    PORT: '0',
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_MODEL_DISCOVERY_TTL_MS: '60000',
  };
  const gateway = createGateway(env, async (url, init) => {
    const pathname = new URL(url).pathname;
    if (init.method === 'GET' && pathname === '/gateway/specmark-codex/v1/models') {
      listCalls += 1;
      return Response.json({ data: dynamicList });
    }
    throw new Error(`Unexpected ${init.method} ${pathname}`);
  });
  const store = await createStore({ SPECMARK_DB_PATH: join(dir, 'runs.sqlite') });
  const app = await createApplication({ env, gateway, store });
  t.after(() => app.close());
  const address = await app.listen();
  const base = `http://127.0.0.1:${address.port}`;

  // Initial startup refresh ran once.
  assert.equal(listCalls, 1);

  // GET /api/config uses TTL cache (no second upstream fetch).
  const firstConfig = await (await fetch(`${base}/api/config`)).json();
  assert.equal(firstConfig.configured, true);
  assert.deepEqual(firstConfig.models.map(m => m.id), ['gpt-6.2-sol']);
  assert.equal(listCalls, 1);

  // Add a new model upstream and call POST /api/models/refresh.
  dynamicList = [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra' }];
  const refreshResponse = await fetch(`${base}/api/models/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: '{}',
  });
  assert.equal(refreshResponse.status, 200);
  const refreshed = await refreshResponse.json();
  assert.equal(listCalls, 2);
  assert.deepEqual(refreshed.models.map(m => m.id), ['gpt-6.2-sol', 'gpt-6.2-astra']);

  // Non-POST to /api/models/refresh returns 405.
  const badMethod = await fetch(`${base}/api/models/refresh`);
  assert.equal(badMethod.status, 405);
});
