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
  SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: 'codex,claude,gemini,grok',
  SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
  SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
  SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
  SPECMARK_GATEWAY_KEY_GROK: 'grok-key',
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
    '/gateway/specmark-codex/models': {
      models: [
        {
          slug: 'gpt-6.2-sol',
          display_name: 'GPT-6.2 Sol',
          supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }],
        },
        { slug: 'text-embedding-3-large' },
      ],
    },
    '/gateway/specmark-claude/v1/models': { data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }] },
    '/gateway/specmark-gemini/v1beta/models': {
      models: [
        { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-004', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
      ],
    },
    '/gateway/specmark-grok/xai/v1/models': { data: [{ id: 'grok-4-reasoning' }] },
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
  assert.deepEqual(byId.get('gpt-6.2-sol').modes, ['fast']);
  assert.equal(byId.get('gpt-6.2-sol').provider, 'OpenAI');
  assert.deepEqual(byId.get('claude-opus-5-5').efforts, ['low', 'medium', 'high', 'max']);
  assert.deepEqual(byId.get('claude-opus-5-5').modes, ['fast']);
  assert.equal(byId.get('claude-opus-5-5').label, 'Claude Opus 5.5');
  assert.equal(byId.get('claude-opus-5-5').provider, 'Anthropic');
  assert.deepEqual(byId.get('gemini-4-neon').efforts, ['minimal', 'low', 'medium', 'high']);
  assert.equal(byId.get('gemini-4-neon').label, 'Gemini 4 Neon');
  assert.equal(byId.get('gemini-4-neon').provider, 'Google');
  assert.deepEqual(byId.get('grok-4-reasoning').efforts, ['low', 'medium', 'high']);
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
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: 'codex,claude,gemini,grok',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_MODELS: JSON.stringify(staticModels),
  };

  const gateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    if (pathname === '/gateway/specmark-codex/models') {
      return Response.json({ models: [{ slug: 'gpt-6.2-sol' }, { slug: 'gpt-6.2-astra' }] });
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
    SPECMARK_DIRECT_API_KEY_CODEX: '1',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_MODEL_DISCOVERY_TTL_MS: '60000',
  };
  const gateway = createGateway(env, async (url, init) => {
    const pathname = new URL(url).pathname;
    if (init.method === 'GET' && pathname === '/gateway/specmark-codex/models') {
      listCalls += 1;
      return Response.json({ models: dynamicList });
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

test('discovers Codex slug models with supported_reasoning_levels, skips hidden entries, and falls back between /models and /v1/models on 404', async () => {
  const requestedPaths = [];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_DIRECT_API_KEY_CODEX: '1',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
  };

  // Primary /gateway/specmark-codex/models returns Codex { models: [{ slug, display_name, supported_reasoning_levels }] }.
  const primaryGateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    requestedPaths.push(pathname);
    assert.equal(pathname, '/gateway/specmark-codex/models');
    return Response.json({
      models: [
        {
          slug: 'gpt-6.3-astra',
          display_name: 'GPT-6.3 Astra',
          visibility: 'list',
          supported_reasoning_levels: [
            { effort: 'low', description: 'Fast' },
            { effort: 'medium', description: 'Balanced' },
            { effort: 'high', description: 'Deep' },
            { effort: 'xhigh', description: 'Maximum' },
            { effort: 'UltraCode', description: 'Filtered out' },
          ],
        },
        {
          slug: 'gpt-6.3-mini',
          display_name: 'GPT-6.3 Mini',
          supported_reasoning_levels: ['low', 'medium'],
        },
        {
          slug: 'gpt-6.3-internal',
          display_name: 'Hidden Model',
          visibility: 'hide',
        },
      ],
    });
  });

  await primaryGateway.refreshModels({ force: true });
  assert.deepEqual(requestedPaths, ['/gateway/specmark-codex/models']);
  const byId = new Map(primaryGateway.models.map(model => [model.id, model]));
  assert.equal(byId.has('gpt-6.3-internal'), false);
  assert.equal(byId.get('gpt-6.3-astra').label, 'GPT-6.3 Astra');
  assert.deepEqual(byId.get('gpt-6.3-astra').efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(byId.get('gpt-6.3-mini').label, 'GPT-6.3 Mini');
  assert.deepEqual(byId.get('gpt-6.3-mini').efforts, ['low', 'medium']);

  // Fallback to /gateway/specmark-codex/v1/models when /gateway/specmark-codex/models returns 404.
  const fallbackPaths = [];
  const fallbackGateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    fallbackPaths.push(pathname);
    if (pathname === '/gateway/specmark-codex/models') {
      return new Response('not found', { status: 404 });
    }
    if (pathname === '/gateway/specmark-codex/v1/models') {
      return Response.json({
        models: [{ slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra', reasoning_levels: ['medium', 'high'] }],
      });
    }
    throw new Error('Unexpected path: ' + pathname);
  });

  await fallbackGateway.refreshModels({ force: true });
  assert.deepEqual(fallbackPaths, ['/gateway/specmark-codex/models', '/gateway/specmark-codex/v1/models']);
  assert.equal(fallbackGateway.models.length, 1);
  assert.equal(fallbackGateway.models[0].id, 'gpt-6.3-astra');
  assert.deepEqual(fallbackGateway.models[0].efforts, ['medium', 'high']);
});

test('discovers OpenCode, Grok, Z.ai, and GrokBuild models across /v1/models fallback paths and items[] payloads', async () => {
  const seen = [];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: 'grok,grokbuild',
    SPECMARK_GATEWAY_KEY_OPENCODE: 'opencode-key',
    SPECMARK_GATEWAY_KEY_GROK: 'grok-key',
    SPECMARK_GATEWAY_KEY_ZAI: 'zai-key',
    SPECMARK_GATEWAY_KEY_GROKBUILD: 'grokbuild-key',
  };

  const gateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    seen.push(pathname);
    if (pathname === '/gateway/specmark-opencode/v1/models') return new Response('not found', { status: 404 });
    if (pathname === '/gateway/specmark-opencode/models') {
      return Response.json({ data: [{ id: 'opencode-go-1', display_name: 'OpenCode Go 1', efforts: ['low', 'high'] }] });
    }
    if (pathname === '/gateway/specmark-grok/xai/v1/models') return new Response('not found', { status: 404 });
    if (pathname === '/gateway/specmark-grok/xai/models') {
      return Response.json({ data: [{ id: 'grok-4.1-fast', display_name: 'Grok 4.1 Fast' }] });
    }
    if (pathname === '/gateway/specmark-zai/v1/models') return new Response('not found', { status: 404 });
    if (pathname === '/gateway/specmark-zai/models') {
      return Response.json({ data: [{ id: 'glm-5-turbo', display_name: 'GLM-5 Turbo' }] });
    }
    if (pathname === '/gateway/specmark-grokbuild/v1/models') {
      return Response.json({ items: [{ id: 'cursor-grok-build', display_name: 'Cursor Grok Build' }] });
    }
    throw new Error('Unexpected path: ' + pathname);
  });

  await gateway.refreshModels({ force: true });
  const byId = new Map(gateway.models.map(model => [model.id, model]));
  assert.equal(byId.get('opencode-go-1').label, 'OpenCode Go 1');
  assert.deepEqual(byId.get('opencode-go-1').efforts, ['low', 'high']);
  assert.equal(byId.get('grok-4.1-fast').label, 'Grok 4.1 Fast');
  assert.deepEqual(byId.get('grok-4.1-fast').efforts, ['low', 'medium', 'high']);
  assert.equal(byId.get('glm-5-turbo').label, 'GLM-5 Turbo');
  assert.deepEqual(byId.get('glm-5-turbo').efforts, ['low', 'medium', 'high']);
  assert.equal(byId.get('cursor-grok-build').label, 'Cursor Grok Build');
  assert.deepEqual(byId.get('cursor-grok-build').efforts, ['low', 'medium', 'high']);
  assert.ok(seen.includes('/gateway/specmark-opencode/models'));
  assert.ok(seen.includes('/gateway/specmark-grok/xai/models'));
  assert.ok(seen.includes('/gateway/specmark-zai/models'));
});

test('enriches multiple static Gemini entries sharing an upstream model when discovered', async () => {
  const staticModels = [
    {
      id: 'gemini-helium-a',
      upstreamModel: 'gemini-4-helium',
      label: 'Gemini Helium A',
      provider: 'Google Gemini',
      protocol: 'gemini-generate-content',
      route: '/gateway/specmark-gemini/v1beta',
      credential: 'GEMINI',
    },
    {
      id: 'gemini-helium-b',
      upstreamModel: 'gemini-4-helium',
      label: 'Gemini Helium B',
      provider: 'Google Gemini',
      protocol: 'gemini-generate-content',
      route: '/gateway/specmark-gemini/v1beta',
      credential: 'GEMINI',
    },
  ];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_DIRECT_API_KEY_GEMINI: '1',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_MODELS: JSON.stringify(staticModels),
  };

  const gateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    assert.equal(pathname, '/gateway/specmark-gemini/v1beta/models');
    return Response.json({
      models: [
        {
          name: 'models/gemini-4-helium',
          displayName: 'Gemini 4 Helium',
          supportedGenerationMethods: ['generateContent'],
          supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh'],
        },
      ],
    });
  });

  await gateway.refreshModels({ force: true });
  const byId = new Map(gateway.models.map(model => [model.id, model]));
  assert.deepEqual(byId.get('gemini-helium-a').efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(byId.get('gemini-helium-b').efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(byId.get('gemini-helium-a').provider, 'Google');
  assert.equal(byId.get('gemini-helium-b').provider, 'Google');
});

test('infers native fast modes for discovered Claude Opus and Codex models and forwards wire fields', async () => {
  const requests = [];
  const staticModels = [
    {
      id: 'codex-baseline',
      upstreamModel: 'gpt-6.2-sol',
      label: 'GPT-6.2 Sol Baseline',
      provider: 'OpenAI',
      protocol: 'responses',
      route: '/gateway/specmark-codex/v1',
      credential: 'CODEX',
      efforts: ['medium', 'high'],
    },
  ];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: 'codex,claude',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_MODELS: JSON.stringify(staticModels),
  };

  const gateway = createGateway(env, async (url, init) => {
    const pathname = new URL(url).pathname;
    if (init.method === 'GET' && pathname === '/gateway/specmark-codex/models') {
      return Response.json({
        models: [
          { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol' },
          { slug: 'gpt-6.2-astra', display_name: 'GPT-6.2 Astra' },
        ],
      });
    }
    if (init.method === 'GET' && pathname === '/gateway/specmark-claude/v1/models') {
      return Response.json({
        data: [
          { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
          { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
        ],
      });
    }
    const body = JSON.parse(init.body);
    requests.push({ pathname, body });
    if (pathname.endsWith('/responses')) {
      return Response.json({
        model: body.model,
        service_tier: body.service_tier ?? 'default',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex fast ok' }] }],
        usage: { input_tokens: 5, output_tokens: 3 },
      });
    }
    return Response.json({
      model: body.model,
      content: [{ type: 'text', text: 'Claude fast ok' }],
      usage: { input_tokens: 5, output_tokens: 3, speed: body.speed ?? 'standard' },
    });
  });

  await gateway.refreshModels({ force: true });
  const byId = new Map(gateway.models.map(model => [model.id, model]));
  assert.deepEqual(byId.get('codex-baseline').modes, ['fast']);
  assert.deepEqual(byId.get('gpt-6.2-astra').modes, ['fast']);
  assert.deepEqual(byId.get('claude-opus-5-5').modes, ['fast']);
  assert.equal(byId.get('claude-sonnet-5-5').modes, undefined);
  assert.doesNotMatch(JSON.stringify(gateway.models), /modeMap|serviceTier|"speed"/);

  const codexResult = await gateway.run({
    modelId: 'gpt-6.2-astra',
    prompt: 'Hello Codex',
    settings: { mode: 'fast', stream: false },
  });
  assert.equal(codexResult.output, 'Codex fast ok');
  assert.equal(requests[0].body.service_tier, 'fast');
  assert.equal(codexResult.metrics.models[0].responseServiceTier, 'fast');

  const claudeResult = await gateway.run({
    modelId: 'claude-opus-5-5',
    prompt: 'Hello Claude',
    settings: { mode: 'fast', stream: false },
  });
  assert.equal(claudeResult.output, 'Claude fast ok');
  assert.equal(requests[1].body.speed, 'fast');
  assert.equal(claudeResult.metrics.models[0].responseSpeed, 'fast');
});

test('collapses Gemini level-suffixed models into one base model with canonical efforts and clean labels', async () => {
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_DIRECT_API_KEY_GEMINI: '1',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
  };

  const gateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    assert.equal(pathname, '/gateway/specmark-gemini/v1beta/models');
    return Response.json({
      models: [
        { name: 'models/gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-4-neon-low', displayName: 'Gemini 4 Neon (Low)', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-4-neon-medium', displayName: 'Gemini 4 Neon Medium', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-4-carbon-high', displayName: 'Gemini 4 Carbon - High', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-4-carbon-low', displayName: 'Gemini 4 Carbon Low', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-4-helium-max', displayName: 'Gemini 4 Helium (Max)', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-4-helium-xhigh', displayName: 'Gemini 4 Helium (XHigh)', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-4-helium-minimal', displayName: 'Gemini 4 Helium (Minimal)', supportedGenerationMethods: ['generateContent'] },
      ],
    });
  });

  await gateway.refreshModels({ force: true });
  assert.deepEqual(gateway.models.map(model => model.id), ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-helium']);
  const byId = new Map(gateway.models.map(model => [model.id, model]));
  assert.equal(byId.get('gemini-4-neon').label, 'Gemini 4 Neon');
  assert.deepEqual(byId.get('gemini-4-neon').efforts, ['low', 'medium', 'high']);
  assert.equal(byId.get('gemini-4-carbon').label, 'Gemini 4 Carbon');
  assert.deepEqual(byId.get('gemini-4-carbon').efforts, ['low', 'high']);
  assert.equal(byId.get('gemini-4-helium').label, 'Gemini 4 Helium');
  assert.deepEqual(byId.get('gemini-4-helium').efforts, ['minimal', 'xhigh', 'max']);
});

test('honours aisThinkingLevels on Gemini base models, merges with suffixed variants, and preserves non-level suffixes', async () => {
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_DIRECT_API_KEY_GEMINI: '1',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
  };

  const gateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    assert.equal(pathname, '/gateway/specmark-gemini/v1beta/models');
    return Response.json({
      models: [
        {
          name: 'models/gemini-4-neon',
          displayName: 'Gemini 4 Neon',
          supportedGenerationMethods: ['generateContent'],
          aisThinkingLevels: ['HIGH', 'LOW'],
        },
        {
          name: 'models/gemini-4-neon-medium',
          displayName: 'Gemini 4 Neon (Medium)',
          supportedGenerationMethods: ['generateContent'],
        },
        {
          name: 'models/gemini-3.5-flash-lite',
          displayName: 'Gemini 3.5 Flash Lite',
          supportedGenerationMethods: ['generateContent'],
          aisThinkingLevels: ['minimal', 'low'],
        },
        {
          name: 'models/gemini-3.5-pro-preview',
          displayName: 'Gemini 3.5 Pro Preview',
          supportedGenerationMethods: ['generateContent'],
        },
        {
          name: 'models/gemini-3.5-pro-001',
          displayName: 'Gemini 3.5 Pro 001',
          supportedGenerationMethods: ['generateContent'],
        },
      ],
    });
  });

  await gateway.refreshModels({ force: true });
  const byId = new Map(gateway.models.map(model => [model.id, model]));
  assert.deepEqual(
    gateway.models.map(model => model.id),
    ['gemini-4-neon', 'gemini-3.5-flash-lite', 'gemini-3.5-pro-preview', 'gemini-3.5-pro-001'],
  );
  assert.equal(byId.get('gemini-4-neon').label, 'Gemini 4 Neon');
  assert.deepEqual(byId.get('gemini-4-neon').efforts, ['low', 'medium', 'high']);
  assert.equal(byId.get('gemini-3.5-flash-lite').label, 'Gemini 3.5 Flash Lite');
  assert.deepEqual(byId.get('gemini-3.5-flash-lite').efforts, ['minimal', 'low']);
  assert.equal(byId.get('gemini-3.5-pro-preview').label, 'Gemini 3.5 Pro Preview');
  assert.deepEqual(byId.get('gemini-3.5-pro-preview').efforts, ['minimal', 'low', 'medium', 'high']);
  assert.equal(byId.get('gemini-3.5-pro-001').label, 'Gemini 3.5 Pro 001');
});

test('sends thinkingConfig.thinkingLevel on collapsed Gemini base model requests', async () => {
  const requests = [];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_DIRECT_API_KEY_GEMINI: '1',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
  };

  const gateway = createGateway(env, async (url, init) => {
    const parsedUrl = new URL(url);
    if (init.method === 'GET' && parsedUrl.pathname === '/gateway/specmark-gemini/v1beta/models') {
      return Response.json({
        models: [
          { name: 'models/gemini-4-neon-low', displayName: 'Gemini 4 Neon (Low)', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-4-neon-medium', displayName: 'Gemini 4 Neon (Medium)', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', supportedGenerationMethods: ['generateContent'] },
        ],
      });
    }
    requests.push({
      pathname: parsedUrl.pathname,
      body: JSON.parse(init.body),
    });
    return Response.json({
      modelVersion: 'gemini-4-neon-high',
      candidates: [{
        content: { parts: [{ text: 'Gemini answer' }] },
        finishReason: 'STOP',
      }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 2 },
    });
  });

  await gateway.refreshModels({ force: true });
  const result = await gateway.run({
    modelId: 'gemini-4-neon',
    prompt: 'Hello Gemini',
    settings: { effort: 'high', stream: false },
  });

  assert.equal(result.output, 'Gemini answer');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].pathname, '/gateway/specmark-gemini/v1beta/models/gemini-4-neon:generateContent');
  assert.deepEqual(requests[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'HIGH', includeThoughts: true });
});

test('discovered direct API-key Claude and Codex models inherit baseline instructions while explicit per-model instructions take precedence', async () => {
  const requests = [];
  const staticModels = [
    {
      id: 'claude-opus-5-5',
      upstreamModel: 'claude-opus-5-5',
      label: 'Claude Opus 5.5',
      provider: 'Anthropic',
      protocol: 'anthropic-messages',
      route: '/gateway/specmark-claude/v1',
      credential: 'CLAUDE',
      maxTokens: 8192,
      instructions: 'Answer the supplied benchmark task concisely.',
      efforts: ['low', 'medium', 'high', 'max'],
    },
    {
      id: 'claude-custom',
      upstreamModel: 'claude-sonnet-5-5',
      label: 'Claude Custom',
      provider: 'Anthropic',
      protocol: 'anthropic-messages',
      route: '/gateway/specmark-claude/v1',
      credential: 'CLAUDE',
      maxTokens: 8192,
      instructions: 'Custom per-model Claude instructions.',
      efforts: ['low', 'medium', 'high'],
    },
    {
      id: 'gpt-6.3-astra',
      upstreamModel: 'gpt-6.3-astra',
      label: 'GPT-6.3 Astra',
      provider: 'OpenAI',
      protocol: 'responses',
      route: '/gateway/specmark-codex/v1',
      credential: 'CODEX',
      instructions: 'Answer the supplied benchmark task.',
      efforts: ['low', 'medium', 'high', 'xhigh'],
    },
  ];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: 'claude,codex',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_MODELS: JSON.stringify(staticModels),
  };

  const gateway = createGateway(env, async (url, init) => {
    const pathname = new URL(url).pathname;
    if (init.method === 'GET' && pathname === '/gateway/specmark-claude/v1/models') {
      return Response.json({
        data: [
          { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
          { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
          { id: 'claude-fable-5-2', display_name: 'Claude Fable 5.2' },
          { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' },
        ],
      });
    }
    if (init.method === 'GET' && pathname === '/gateway/specmark-codex/models') {
      return Response.json({
        models: [
          { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra' },
          { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol' },
        ],
      });
    }
    const body = JSON.parse(init.body);
    requests.push({ pathname, body });
    if (pathname.endsWith('/responses')) {
      return Response.json({
        model: body.model,
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex ok' }] }],
        usage: { input_tokens: 5, output_tokens: 3 },
      });
    }
    return Response.json({
      model: body.model,
      content: [{ type: 'text', text: 'Claude ok' }],
      usage: { input_tokens: 5, output_tokens: 3 },
    });
  });

  await gateway.refreshModels({ force: true });

  await gateway.run({ modelId: 'claude-fable-5-2', prompt: 'Hello Fable', settings: { stream: false } });
  await gateway.run({ modelId: 'claude-haiku-5-5', prompt: 'Hello Haiku', settings: { stream: false } });
  await gateway.run({ modelId: 'claude-custom', prompt: 'Hello Custom', settings: { stream: false } });
  await gateway.run({ modelId: 'gpt-6.2-sol', prompt: 'Hello Sol', settings: { stream: false } });

  assert.deepEqual(requests[0].body.system, [
    { type: 'text', text: 'Answer the supplied benchmark task concisely.' },
  ]);
  assert.deepEqual(requests[1].body.system, [
    { type: 'text', text: 'Answer the supplied benchmark task concisely.' },
  ]);
  assert.deepEqual(requests[2].body.system, [
    { type: 'text', text: 'Custom per-model Claude instructions.' },
  ]);
  assert.equal(requests[3].body.instructions, 'Answer the supplied benchmark task.');
});

test('discovered direct API-key Claude models do not inject spoofed Claude Code system instructions', async () => {
  const requests = [];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_DIRECT_API_KEY_CLAUDE: '1',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
  };

  const gateway = createGateway(env, async (url, init) => {
    const pathname = new URL(url).pathname;
    if (init.method === 'GET' && pathname === '/gateway/specmark-claude/v1/models') {
      return Response.json({
        data: [
          { id: 'claude-fable-5-2', display_name: 'Claude Fable 5.2' },
          { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' },
        ],
      });
    }
    const body = JSON.parse(init.body);
    requests.push({ pathname, body });
    return Response.json({
      model: body.model,
      content: [{ type: 'text', text: 'Claude default ok' }],
      usage: { input_tokens: 4, output_tokens: 2 },
    });
  });

  await gateway.refreshModels({ force: true });
  await gateway.run({ modelId: 'claude-fable-5-2', prompt: 'Hello Fable', settings: { stream: false } });
  await gateway.run({ modelId: 'claude-haiku-5-5', prompt: 'Hello Haiku', settings: { stream: false } });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].body.system, undefined);
  assert.equal(requests[1].body.system, undefined);
});

test('blocks raw HTTP inference and /models discovery on OAuth-backed grok lane', async () => {
  let fetchCalls = 0;
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_GROK: 'grok-oauth-key',
    SPECMARK_MODELS: JSON.stringify([
      {
        id: 'grok-oauth-model',
        upstreamModel: 'grok-4-reasoning',
        label: 'Grok 4 Reasoning',
        provider: 'xAI',
        protocol: 'chat-completions',
        route: '/gateway/specmark-grok/xai/v1',
        credential: 'GROK',
      },
    ]),
  };

  const gateway = createGateway(env, async () => {
    fetchCalls += 1;
    throw new Error('fetch must not be called for OAuth-backed grok');
  });

  await gateway.refreshModels({ force: true });
  assert.equal(fetchCalls, 0);

  await assert.rejects(
    () => gateway.run({ modelId: 'grok-oauth-model', prompt: 'Hello Grok', settings: { stream: false } }),
    error => {
      assert.equal(error.code, 'INVALID_SETTINGS');
      assert.match(error.message, /Raw HTTP protocol "chat-completions" is not allowed for OAuth-backed "grok" lane/);
      assert.match(error.message, /official CLI\/SDK adapter/);
      return true;
    },
  );
  assert.equal(fetchCalls, 0);
});

test('allows direct API-key grok via directApiKey flag, authMode api-key, and SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS while authMode oauth overrides opt-in', async () => {
  let fetchCalls = 0;
  const okFetch = async (url, init) => {
    fetchCalls += 1;
    assert.equal(init.method, 'POST');
    assert.equal(new URL(url).pathname, '/gateway/specmark-grok/xai/v1/chat/completions');
    return Response.json({
      model: 'grok-4-reasoning',
      choices: [{ message: { role: 'assistant', content: 'Grok direct ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 2 },
    });
  };

  const baseModel = {
    id: 'grok-direct-model',
    upstreamModel: 'grok-4-reasoning',
    label: 'Grok 4 Direct',
    provider: 'xAI',
    protocol: 'chat-completions',
    route: '/gateway/specmark-grok/xai/v1',
    credential: 'GROK',
  };

  const gatewayFlag = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_GROK: 'grok-direct-key',
    SPECMARK_MODELS: JSON.stringify([{ ...baseModel, directApiKey: true }]),
  }, okFetch);
  const resFlag = await gatewayFlag.run({ modelId: 'grok-direct-model', prompt: 'Hello Grok', settings: { stream: false } });
  assert.equal(resFlag.output, 'Grok direct ok');
  assert.equal(fetchCalls, 1);

  const gatewayAuthMode = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_GROK: 'grok-direct-key',
    SPECMARK_MODELS: JSON.stringify([{ ...baseModel, authMode: 'api-key' }]),
  }, okFetch);
  const resAuthMode = await gatewayAuthMode.run({ modelId: 'grok-direct-model', prompt: 'Hello Grok', settings: { stream: false } });
  assert.equal(resAuthMode.output, 'Grok direct ok');
  assert.equal(fetchCalls, 2);

  const gatewayEnv = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_GROK: 'grok-direct-key',
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: 'grok',
    SPECMARK_MODELS: JSON.stringify([baseModel]),
  }, okFetch);
  const resEnv = await gatewayEnv.run({ modelId: 'grok-direct-model', prompt: 'Hello Grok', settings: { stream: false } });
  assert.equal(resEnv.output, 'Grok direct ok');
  assert.equal(fetchCalls, 3);

  const gatewayOAuthOverride = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_GROK: 'grok-direct-key',
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: 'grok',
    SPECMARK_MODELS: JSON.stringify([{ ...baseModel, directApiKey: true, authMode: 'oauth' }]),
  }, okFetch);
  await assert.rejects(
    () => gatewayOAuthOverride.run({ modelId: 'grok-direct-model', prompt: 'Hello Grok', settings: { stream: false } }),
    error => error.code === 'INVALID_SETTINGS' && /OAuth-backed "grok" lane/.test(error.message),
  );
  assert.equal(fetchCalls, 3);
});

test('blocks OAuth-backed grokbuild, alias credentials (XAI), and explicit authMode oauth on chat-completions', async () => {
  let fetchCalls = 0;
  const failFetch = async () => {
    fetchCalls += 1;
    throw new Error('fetch must not be called for OAuth-backed lanes');
  };

  const gateway = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_GROKBUILD: 'grokbuild-key',
    SPECMARK_GATEWAY_KEY_XAI: 'xai-alias-key',
    SPECMARK_MODELS: JSON.stringify([
      {
        id: 'grokbuild-oauth',
        upstreamModel: 'cursor-grok-build',
        label: 'GrokBuild OAuth',
        provider: 'Grok',
        protocol: 'chat-completions',
        route: '/gateway/specmark-grokbuild/v1',
        credential: 'GROKBUILD',
      },
      {
        id: 'xai-alias-oauth',
        upstreamModel: 'grok-4',
        label: 'xAI Alias',
        provider: 'CustomLabel',
        protocol: 'chat-completions',
        route: '/gateway/custom/v1',
        credential: 'XAI',
      },
    ]),
  }, failFetch);

  await gateway.refreshModels({ force: true });
  assert.equal(fetchCalls, 0);

  for (const modelId of ['grokbuild-oauth', 'xai-alias-oauth']) {
    await assert.rejects(
      () => gateway.run({ modelId, prompt: 'Hi', settings: { stream: false } }),
      error => error.code === 'INVALID_SETTINGS' && /Raw HTTP protocol "chat-completions" is not allowed/.test(error.message),
    );
  }

  const customGateway = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CUSTOM: 'custom-key',
    SPECMARK_MODELS: JSON.stringify([
      {
        id: 'custom-authmode-oauth',
        upstreamModel: 'custom-model',
        label: 'Custom OAuth',
        provider: 'CustomProvider',
        protocol: 'chat-completions',
        route: '/gateway/custom/v1',
        credential: 'CUSTOM',
        authMode: 'oauth',
      },
    ]),
  }, failFetch);

  await assert.rejects(
    () => customGateway.run({ modelId: 'custom-authmode-oauth', prompt: 'Hi', settings: { stream: false } }),
    error => error.code === 'INVALID_SETTINGS' && /Raw HTTP protocol "chat-completions" is not allowed/.test(error.message),
  );
  assert.equal(fetchCalls, 0);
});
