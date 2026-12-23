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
  SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: '*',
  SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
  SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
  SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
  SPECMARK_GATEWAY_KEY_GROK: 'grok-key',
  SPECMARK_GATEWAY_KEY_GROKBUILD: 'grokbuild-key',
  SPECMARK_GATEWAY_KEY_KIMI: 'kimi-key',
  SPECMARK_GATEWAY_KEY_ZAI: 'zai-key',
  SPECMARK_GATEWAY_KEY_OPENCODE: 'opencode-key',
  SPECMARK_GATEWAY_KEY_SUBQ: 'subq-key',
  SPECMARK_GATEWAY_KEY_BASALT: 'basalt-key',
  SPECMARK_GATEWAY_KEY_LOCALLLM: 'localllm-key',
  SPECMARK_GATEWAY_KEY_BEDROCK: 'bedrock-key',
};

test('discovers non-OAuth HTTP providers and CLI-backed OAuth defaults without issuing HTTP requests to OAuth routes', async () => {
  const seen = new Map();
  const responsesByPath = {
    '/gateway/specmark-zai/v1/models': { data: [{ id: 'glm-4.7' }, { id: 'text-embedding-3-large' }] },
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
    assert.ok(Object.hasOwn(responsesByPath, pathname), `Unexpected HTTP discovery path: ${pathname}`);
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
  assert.deepEqual(byId.get('gpt-6.2-sol').efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(byId.get('gpt-6.2-sol').provider, 'OpenAI');
  assert.deepEqual(byId.get('claude-opus-5-5').efforts, ['low', 'medium', 'high', 'max']);
  assert.deepEqual(byId.get('claude-opus-5-5').modes, ['fast']);
  assert.equal(byId.get('claude-opus-5-5').label, 'Claude Opus 5.5');
  assert.equal(byId.get('claude-opus-5-5').provider, 'Anthropic');
  assert.deepEqual(byId.get('gemini-4-neon').efforts, ['minimal', 'low', 'medium', 'high']);
  assert.equal(byId.get('gemini-4-neon').label, 'Gemini 4 Neon');
  assert.equal(byId.get('gemini-4-neon').provider, 'Google');
  assert.deepEqual(byId.get('glm-4.7').efforts, ['low', 'medium', 'high']);
  assert.deepEqual(byId.get('deepseek-r1-local').efforts, ['low', 'medium', 'high']);
  assert.deepEqual(byId.get('bedrock-claude-sonnet').efforts, ['low', 'medium', 'high', 'max']);
});

test('refreshModels makes zero HTTP calls for all OAuth providers even with SPECMARK_DIRECT_API_KEY_* and wildcard allow-list', async () => {
  let fetchCalls = 0;
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_DIRECT_API_KEY_CLAUDE: '1',
    SPECMARK_DIRECT_API_KEY_CODEX: '1',
    SPECMARK_DIRECT_API_KEY_GEMINI: '1',
    SPECMARK_DIRECT_API_KEY_GROK: '1',
    SPECMARK_DIRECT_API_KEY_GROKBUILD: '1',
    SPECMARK_DIRECT_API_KEY_KIMI: '1',
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: '*',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_GATEWAY_KEY_GROK: 'grok-key',
    SPECMARK_GATEWAY_KEY_GROKBUILD: 'grokbuild-key',
    SPECMARK_GATEWAY_KEY_KIMI: 'kimi-key',
  };

  const gateway = createGateway(env, async url => {
    fetchCalls += 1;
    throw new Error(`Zero HTTP discovery calls allowed for OAuth providers, saw ${url}`);
  });

  const result = await gateway.refreshModels({ force: true });
  assert.equal(fetchCalls, 0);
  assert.equal(result.configured, true);
  const ids = result.models.map(model => model.id);
  assert.ok(ids.includes('claude-opus-5-5'));
  assert.ok(ids.includes('gpt-6.2-sol'));
  assert.ok(ids.includes('gemini-4-neon'));
});

test('merges static SPECMARK_MODELS with discovered non-OAuth models and falls back gracefully when a provider fails', async () => {
  const staticModels = [
    {
      id: 'zai-static',
      upstreamModel: 'glm-4.7',
      label: 'Z.ai Curated',
      provider: 'Z.ai',
      protocol: 'chat-completions',
      route: '/gateway/specmark-zai/v1',
      credential: 'ZAI',
      efforts: ['medium', 'high'],
    },
    {
      id: 'opencode-static',
      upstreamModel: 'opencode-go-1',
      label: 'OpenCode Curated',
      provider: 'OpenCode',
      protocol: 'chat-completions',
      route: '/gateway/specmark-opencode/v1',
      credential: 'OPENCODE',
      maxTokens: 4096,
    },
  ];

  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_ZAI: 'zai-key',
    SPECMARK_GATEWAY_KEY_OPENCODE: 'opencode-key',
    SPECMARK_GATEWAY_KEY_BEDROCK: 'bedrock-key',
    SPECMARK_MODELS: JSON.stringify(staticModels),
  };

  const gateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    if (pathname === '/gateway/specmark-zai/v1/models') {
      return Response.json({ data: [{ id: 'glm-4.7' }, { id: 'glm-5-turbo' }] });
    }
    if (pathname === '/gateway/specmark-opencode/v1/models') {
      return new Response('upstream failure', { status: 503 });
    }
    if (pathname === '/gateway/specmark-bedrock/v1/models') {
      return Response.json({
        data: [{ id: 'bedrock-sonnet', display_name: 'Bedrock Sonnet' }],
      });
    }
    throw new Error('Unexpected path: ' + pathname);
  });

  await gateway.refreshModels({ force: true });
  const ids = gateway.models.map(model => model.id);
  assert.deepEqual(ids, ['zai-static', 'opencode-static', 'bedrock-sonnet', 'glm-5-turbo']);
  assert.deepEqual(gateway.models.find(m => m.id === 'zai-static').efforts, ['medium', 'high']);
  assert.deepEqual(gateway.models.find(m => m.id === 'glm-5-turbo').efforts, ['low', 'medium', 'high']);
});

test('caches discovered models until TTL expires and POST /api/models/refresh forces immediate reload', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-discovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  let listCalls = 0;
  let dynamicList = [{ id: 'glm-4.7' }];
  const env = {
    HOST: '127.0.0.1',
    PORT: '0',
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_ZAI: 'zai-key',
    SPECMARK_MODEL_DISCOVERY_TTL_MS: '60000',
  };
  const gateway = createGateway(env, async (url, init) => {
    const pathname = new URL(url).pathname;
    if (init.method === 'GET' && pathname === '/gateway/specmark-zai/v1/models') {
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
  assert.deepEqual(firstConfig.models.map(m => m.id), ['glm-4.7']);
  assert.equal(listCalls, 1);

  // Add a new model upstream and call POST /api/models/refresh.
  dynamicList = [{ id: 'glm-4.7' }, { id: 'glm-5-turbo' }];
  const refreshResponse = await fetch(`${base}/api/models/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: '{}',
  });
  assert.equal(refreshResponse.status, 200);
  const refreshed = await refreshResponse.json();
  assert.equal(listCalls, 2);
  assert.deepEqual(refreshed.models.map(m => m.id), ['glm-4.7', 'glm-5-turbo']);

  // Non-POST to /api/models/refresh returns 405.
  const badMethod = await fetch(`${base}/api/models/refresh`);
  assert.equal(badMethod.status, 405);
});

test('discovers slug models with supported_reasoning_levels, skips hidden entries, and falls back from /v1/models to /models on 404', async () => {
  const requestedPaths = [];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_OPENCODE: 'opencode-key',
  };

  const primaryGateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    requestedPaths.push(pathname);
    assert.equal(pathname, '/gateway/specmark-opencode/v1/models');
    return Response.json({
      models: [
        {
          slug: 'opencode-astra',
          display_name: 'OpenCode Astra',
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
          slug: 'opencode-mini',
          display_name: 'OpenCode Mini',
          supported_reasoning_levels: ['low', 'medium'],
        },
        {
          slug: 'opencode-internal',
          display_name: 'Hidden Model',
          visibility: 'hide',
        },
      ],
    });
  });

  await primaryGateway.refreshModels({ force: true });
  assert.deepEqual(requestedPaths, ['/gateway/specmark-opencode/v1/models']);
  const byId = new Map(primaryGateway.models.map(model => [model.id, model]));
  assert.equal(byId.has('opencode-internal'), false);
  assert.equal(byId.get('opencode-astra').label, 'OpenCode Astra');
  assert.deepEqual(byId.get('opencode-astra').efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(byId.get('opencode-mini').label, 'OpenCode Mini');
  assert.deepEqual(byId.get('opencode-mini').efforts, ['low', 'medium']);

  const fallbackPaths = [];
  const fallbackGateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    fallbackPaths.push(pathname);
    if (pathname === '/gateway/specmark-opencode/v1/models') {
      return new Response('not found', { status: 404 });
    }
    if (pathname === '/gateway/specmark-opencode/models') {
      return Response.json({
        models: [{ slug: 'opencode-astra', display_name: 'OpenCode Astra', reasoning_levels: ['medium', 'high'] }],
      });
    }
    throw new Error('Unexpected path: ' + pathname);
  });

  await fallbackGateway.refreshModels({ force: true });
  assert.deepEqual(fallbackPaths, ['/gateway/specmark-opencode/v1/models', '/gateway/specmark-opencode/models']);
  assert.equal(fallbackGateway.models.length, 1);
  assert.equal(fallbackGateway.models[0].id, 'opencode-astra');
  assert.deepEqual(fallbackGateway.models[0].efforts, ['medium', 'high']);
});

test('discovers OpenCode, Z.ai, and SubQ models across /v1/models fallback paths and items[] payloads while skipping OAuth Grok lanes', async () => {
  const seen = [];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: 'grok,grokbuild',
    SPECMARK_GATEWAY_KEY_OPENCODE: 'opencode-key',
    SPECMARK_GATEWAY_KEY_GROK: 'grok-key',
    SPECMARK_GATEWAY_KEY_ZAI: 'zai-key',
    SPECMARK_GATEWAY_KEY_GROKBUILD: 'grokbuild-key',
    SPECMARK_GATEWAY_KEY_SUBQ: 'subq-key',
  };

  const gateway = createGateway(env, async url => {
    const pathname = new URL(url).pathname;
    seen.push(pathname);
    if (pathname === '/gateway/specmark-opencode/v1/models') return new Response('not found', { status: 404 });
    if (pathname === '/gateway/specmark-opencode/models') {
      return Response.json({ data: [{ id: 'opencode-go-1', display_name: 'OpenCode Go 1', efforts: ['low', 'high'] }] });
    }
    if (pathname === '/gateway/specmark-zai/v1/models') return new Response('not found', { status: 404 });
    if (pathname === '/gateway/specmark-zai/models') {
      return Response.json({ data: [{ id: 'glm-5-turbo', display_name: 'GLM-5 Turbo' }] });
    }
    if (pathname === '/gateway/specmark-subq/v1/models') {
      return Response.json({ items: [{ id: 'subq-reasoner', display_name: 'SubQ Reasoner' }] });
    }
    throw new Error('Unexpected path: ' + pathname);
  });

  await gateway.refreshModels({ force: true });
  const byId = new Map(gateway.models.map(model => [model.id, model]));
  assert.equal(byId.get('opencode-go-1').label, 'OpenCode Go 1');
  assert.deepEqual(byId.get('opencode-go-1').efforts, ['low', 'high']);
  assert.equal(byId.get('glm-5-turbo').label, 'GLM-5 Turbo');
  assert.deepEqual(byId.get('glm-5-turbo').efforts, ['low', 'medium', 'high']);
  assert.equal(byId.get('subq-reasoner').label, 'SubQ Reasoner');
  assert.deepEqual(byId.get('subq-reasoner').efforts, ['low', 'medium', 'high']);
  assert.ok(seen.includes('/gateway/specmark-opencode/models'));
  assert.ok(seen.includes('/gateway/specmark-zai/models'));
  assert.ok(!seen.some(path => path.includes('grok')));
});

test('enriches multiple static Gemini CLI entries sharing an upstream model with zero HTTP calls', async () => {
  let fetchCalls = 0;
  const staticModels = [
    {
      id: 'gemini-helium-a',
      upstreamModel: 'gemini-4-helium',
      label: 'Gemini Helium A',
      provider: 'Google Gemini',
      protocol: 'agy-cli',
      credential: 'GEMINI',
    },
    {
      id: 'gemini-helium-b',
      upstreamModel: 'gemini-4-helium',
      label: 'Gemini Helium B',
      provider: 'Google Gemini',
      protocol: 'agy-cli',
      credential: 'GEMINI',
    },
  ];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_MODELS: JSON.stringify(staticModels),
  };

  const gateway = createGateway(env, async () => {
    fetchCalls += 1;
    throw new Error('Zero HTTP calls allowed for CLI-backed Gemini');
  });

  await gateway.refreshModels({ force: true });
  assert.equal(fetchCalls, 0);
  const byId = new Map(gateway.models.map(model => [model.id, model]));
  assert.deepEqual(byId.get('gemini-helium-a').efforts, ['minimal', 'low', 'medium', 'high']);
  assert.deepEqual(byId.get('gemini-helium-b').efforts, ['minimal', 'low', 'medium', 'high']);
  assert.equal(byId.get('gemini-helium-a').provider, 'Google');
  assert.equal(byId.get('gemini-helium-b').provider, 'Google');
});

test('forwards native fast mode wire fields on genuine non-OAuth direct API-key endpoints', async () => {
  const requests = [];
  const staticModels = [
    {
      id: 'gpt-6.2-astra',
      upstreamModel: 'gpt-6.2-astra',
      label: 'GPT-6.2 Astra',
      provider: 'OpenAI',
      protocol: 'responses',
      route: '/direct/openai/v1',
      credential: 'CODEX',
      directApiKey: true,
      modes: ['fast'],
      modeMap: { fast: { serviceTier: 'fast' } },
    },
    {
      id: 'claude-opus-5-5',
      upstreamModel: 'claude-opus-5-5',
      label: 'Claude Opus 5.5',
      provider: 'Anthropic',
      protocol: 'anthropic-messages',
      route: '/direct/anthropic/v1',
      credential: 'CLAUDE',
      directApiKey: true,
      maxTokens: 8192,
      modes: ['fast'],
      modeMap: { fast: { speed: 'fast' } },
    },
  ];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_MODELS: JSON.stringify(staticModels),
  };

  const gateway = createGateway(env, async (url, init) => {
    const pathname = new URL(url).pathname;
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

test('sends thinkingConfig.thinkingLevel on direct API-key Gemini requests over non-OAuth route', async () => {
  const requests = [];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_DIRECT_API_KEY_GEMINI: '1',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_MODELS: JSON.stringify([
      {
        id: 'gemini-4-neon',
        upstreamModel: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        provider: 'Google',
        protocol: 'gemini-generate-content',
        route: '/direct/gemini/v1beta',
        credential: 'GEMINI',
        efforts: ['low', 'medium', 'high'],
      },
    ]),
  };

  const gateway = createGateway(env, async (url, init) => {
    const parsedUrl = new URL(url);
    requests.push({
      pathname: parsedUrl.pathname,
      body: JSON.parse(init.body),
    });
    return Response.json({
      modelVersion: 'gemini-4-neon',
      candidates: [{
        content: { parts: [{ text: 'Gemini answer' }] },
        finishReason: 'STOP',
      }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 2 },
    });
  });

  const result = await gateway.run({
    modelId: 'gemini-4-neon',
    prompt: 'Hello Gemini',
    settings: { effort: 'high', stream: false },
  });

  assert.equal(result.output, 'Gemini answer');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].pathname, '/direct/gemini/v1beta/models/gemini-4-neon:generateContent');
  assert.deepEqual(requests[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'HIGH', includeThoughts: true });
});

test('discovered non-OAuth models inherit baseline maxTokens while explicit per-model settings take precedence', async () => {
  const requests = [];
  const staticModels = [
    {
      id: 'glm-4.7',
      upstreamModel: 'glm-4.7',
      label: 'GLM 4.7',
      provider: 'Z.ai',
      protocol: 'chat-completions',
      route: '/gateway/specmark-zai/v1',
      credential: 'ZAI',
      maxTokens: 4096,
      efforts: ['low', 'medium', 'high'],
    },
    {
      id: 'zai-custom',
      upstreamModel: 'glm-4.7-custom',
      label: 'Z.ai Custom',
      provider: 'Z.ai',
      protocol: 'chat-completions',
      route: '/gateway/specmark-zai/v1',
      credential: 'ZAI',
      maxTokens: 2048,
      efforts: ['low', 'medium', 'high'],
    },
  ];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_ZAI: 'zai-key',
    SPECMARK_MODELS: JSON.stringify(staticModels),
  };

  const gateway = createGateway(env, async (url, init) => {
    const pathname = new URL(url).pathname;
    if (init.method === 'GET' && pathname === '/gateway/specmark-zai/v1/models') {
      return Response.json({
        data: [
          { id: 'glm-4.7', display_name: 'GLM 4.7' },
          { id: 'glm-5-turbo', display_name: 'GLM 5 Turbo' },
        ],
      });
    }
    const body = JSON.parse(init.body);
    requests.push({ pathname, body });
    return Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'Z.ai ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 3 },
    });
  });

  await gateway.refreshModels({ force: true });

  await gateway.run({ modelId: 'glm-5-turbo', prompt: 'Hello Turbo', settings: { stream: false } });
  await gateway.run({ modelId: 'zai-custom', prompt: 'Hello Custom', settings: { stream: false } });

  assert.equal(requests[0].body.max_tokens, 4096);
  assert.equal(requests[1].body.max_tokens, 2048);
});

test('direct API-key Claude models on non-OAuth routes do not inject spoofed Claude Code system instructions', async () => {
  const requests = [];
  const env = {
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_DIRECT_API_KEY_CLAUDE: '1',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_MODELS: JSON.stringify([
      {
        id: 'claude-fable-5-2',
        upstreamModel: 'claude-fable-5-2',
        label: 'Claude Fable 5.2',
        provider: 'Anthropic',
        protocol: 'anthropic-messages',
        route: '/direct/claude/v1',
        credential: 'CLAUDE',
        maxTokens: 8192,
      },
      {
        id: 'claude-haiku-5-5',
        upstreamModel: 'claude-haiku-5-5',
        label: 'Claude Haiku 5.5',
        provider: 'Anthropic',
        protocol: 'anthropic-messages',
        route: '/direct/claude/v1',
        credential: 'CLAUDE',
        maxTokens: 8192,
      },
    ]),
  };

  const gateway = createGateway(env, async (url, init) => {
    const pathname = new URL(url).pathname;
    const body = JSON.parse(init.body);
    requests.push({ pathname, body });
    return Response.json({
      model: body.model,
      content: [{ type: 'text', text: 'Claude default ok' }],
      usage: { input_tokens: 4, output_tokens: 2 },
    });
  });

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

test('allows direct API-key grok on non-OAuth routes via directApiKey flag, authMode api-key, and SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS while authMode oauth overrides opt-in', async () => {
  let fetchCalls = 0;
  const okFetch = async (url, init) => {
    fetchCalls += 1;
    assert.equal(init.method, 'POST');
    assert.ok(
      new URL(url).pathname === '/direct/grok/v1/chat/completions'
      || new URL(url).pathname === '/v1/chat/completions',
    );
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
    route: '/direct/grok/v1',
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

  const gatewayRootV1 = createGateway({
    SPECMARK_GATEWAY_URL: 'https://api.x.ai/v1',
    SPECMARK_GATEWAY_KEY_GROK: 'grok-direct-key',
    SPECMARK_MODELS: JSON.stringify([{
      id: 'grok-direct-v1',
      upstreamModel: 'grok-4-reasoning',
      label: 'Grok 4 Direct v1',
      provider: 'xAI',
      protocol: 'chat-completions',
      credential: 'GROK',
      directApiKey: true,
    }]),
  }, okFetch);
  const resRootV1 = await gatewayRootV1.run({ modelId: 'grok-direct-v1', prompt: 'Hello Grok', settings: { stream: false } });
  assert.equal(resRootV1.output, 'Grok direct ok');
  assert.equal(fetchCalls, 4);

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
  assert.equal(fetchCalls, 4);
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
