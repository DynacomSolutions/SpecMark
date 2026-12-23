import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGateway } from '../server/gateway.js';
import { buildAgyCliEnv } from '../server/providers/cli-agy.js';
import {
  buildClaudeCliEnv,
  buildClaudeSdkOptions,
  createClaudeSdkAdapter,
} from '../server/providers/cli-claude.js';
import {
  buildCodexCliEnv,
  buildCodexSdkOptions,
  buildCodexThreadOptions,
  createCodexSdkAdapter,
} from '../server/providers/cli-codex.js';

async function createMockBin(dir, name, scriptBody) {
  const filePath = join(dir, name);
  await writeFile(filePath, `#!${process.execPath}\n${scriptBody}\n`, 'utf8');
  await chmod(filePath, 0o755);
  return filePath;
}

test('gateway.js contains no spoofed defaultClaudeInstructions prompt', async () => {
  const source = await readFile(new URL('../server/gateway.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /defaultClaudeInstructions/);
  assert.doesNotMatch(source, /You are Claude Code, Anthropic's official CLI for Claude\./);
});

test('guardrail refuses raw HTTP protocols on OAuth-backed claude, gemini, and codex lanes with INVALID_SETTINGS', async () => {
  let fetchCalls = 0;
  const fetchSpy = async () => {
    fetchCalls += 1;
    throw new Error('HTTP fetch must not be called for blocked OAuth lanes');
  };

  const models = [
    {
      id: 'oauth-claude',
      provider: 'Anthropic',
      protocol: 'anthropic-messages',
      route: '/gateway/specmark-claude/v1',
      upstreamModel: 'claude-opus-5-5',
      credential: 'CLAUDE',
      maxTokens: 2048,
    },
    {
      id: 'oauth-gemini',
      provider: 'Google',
      protocol: 'gemini-generate-content',
      route: '/gateway/specmark-gemini/v1beta',
      upstreamModel: 'gemini-4-neon',
      credential: 'GEMINI',
    },
    {
      id: 'oauth-codex',
      provider: 'OpenAI',
      protocol: 'responses',
      route: '/gateway/specmark-codex/v1',
      upstreamModel: 'gpt-6.2-sol',
      credential: 'CODEX',
    },
    {
      id: 'oauth-codex-chat',
      provider: 'OpenAI',
      protocol: 'chat-completions',
      route: '/gateway/specmark-codex/v1',
      upstreamModel: 'gpt-6.2-sol',
      credential: 'CODEX',
    },
  ];

  const gateway = createGateway({
    PATH: process.env.PATH,
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_MODELS: JSON.stringify(models),
  }, fetchSpy);

  await assert.rejects(
    gateway.run({ modelId: 'oauth-claude', prompt: 'Hello' }),
    error => error.code === 'INVALID_SETTINGS' && /claude-cli/.test(error.message),
  );
  await assert.rejects(
    gateway.run({ modelId: 'oauth-gemini', prompt: 'Hello' }),
    error => error.code === 'INVALID_SETTINGS' && /agy-cli/.test(error.message),
  );
  await assert.rejects(
    gateway.run({ modelId: 'oauth-codex', prompt: 'Hello' }),
    error => error.code === 'INVALID_SETTINGS' && /codex-cli/.test(error.message),
  );
  await assert.rejects(
    gateway.run({ modelId: 'oauth-codex-chat', prompt: 'Hello' }),
    error => error.code === 'INVALID_SETTINGS' && /codex-cli/.test(error.message),
  );
  assert.equal(fetchCalls, 0);
});

test('allows genuine direct API-key HTTP endpoints and non-OAuth local chat-completions lanes', async () => {
  const seenUrls = [];
  const gateway = createGateway({
    SPECMARK_GATEWAY_URL: 'https://api.example',
    SPECMARK_GATEWAY_PROJECT: 'ExampleOrg/Bench',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'direct-anthropic-key',
    SPECMARK_GATEWAY_KEY_LOCALLLM: 'local-key',
    SPECMARK_MODELS: JSON.stringify([
      {
        id: 'direct-claude',
        provider: 'Anthropic',
        protocol: 'anthropic-messages',
        route: '/gateway/specmark-claude/v1',
        upstreamModel: 'claude-sonnet-5-5',
        credential: 'CLAUDE',
        directApiKey: true,
        maxTokens: 1024,
      },
      {
        id: 'local-chat',
        provider: 'LocalLLM',
        protocol: 'chat-completions',
        route: '/gateway/specmark-localllm/v1',
        upstreamModel: 'local-model',
        credential: 'LOCALLLM',
      },
    ]),
  }, async url => {
    seenUrls.push(new URL(url).pathname);
    if (seenUrls.at(-1).endsWith('/messages')) {
      return Response.json({
        type: 'message',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: 'Direct API ok' }],
        usage: { input_tokens: 10, output_tokens: 5 },
      });
    }
    return Response.json({
      model: 'local-model',
      choices: [{ message: { content: 'Local HTTP ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 8, completion_tokens: 4 },
    });
  });

  const claudeRes = await gateway.run({ modelId: 'direct-claude', prompt: 'Ping', settings: { stream: false } });
  const localRes = await gateway.run({ modelId: 'local-chat', prompt: 'Ping', settings: { stream: false } });
  assert.equal(claudeRes.output, 'Direct API ok');
  assert.equal(localRes.output, 'Local HTTP ok');
  assert.deepEqual(seenUrls, [
    '/gateway/specmark-claude/v1/messages',
    '/gateway/specmark-localllm/v1/chat/completions',
  ]);
});

test('listModels and run make zero HTTP fetches for SDK/CLI-backed claude, gemini, and codex lanes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-cli-zero-http-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const mockClaude = await createMockBin(dir, 'mock-claude', `
    console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }));
    console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Claude SDK zero-http' } } }));
    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Claude SDK zero-http', usage: { input_tokens: 10, output_tokens: 4 }, total_cost_usd: 0.001 }));
  `);
  const mockAgy = await createMockBin(dir, 'mock-agy', `
    console.log(JSON.stringify({ type: 'init', model: 'gemini-4-neon' }));
    console.log(JSON.stringify({ type: 'text_delta', delta: 'Agy CLI zero-http' }));
    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Agy CLI zero-http', usage: { input_tokens: 10, output_tokens: 4 } }));
  `);
  const mockCodex = await createMockBin(dir, 'mock-codex', `
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 'th-1', model: 'gpt-6.2-sol' }));
    console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Codex SDK zero-http' } }));
    console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 4, reasoning_output_tokens: 0 } }));
  `);

  let fetchCalls = 0;
  const gateway = createGateway({
    PATH: process.env.PATH,
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_CLAUDE_BIN: mockClaude,
    SPECMARK_AGY_BIN: mockAgy,
    SPECMARK_CODEX_BIN: mockCodex,
  }, async () => {
    fetchCalls += 1;
    throw new Error('Zero HTTP fetches allowed for SDK/CLI-backed claude/gemini/codex lanes');
  });

  const listed = await gateway.listModels({ force: true });
  assert.equal(listed.configured, true);
  assert.equal(fetchCalls, 0);

  const ids = listed.models.map(m => m.id);
  assert.ok(ids.includes('claude-opus-5-5'));
  assert.ok(ids.includes('gemini-4-neon'));
  assert.ok(ids.includes('gpt-6.2-sol'));

  const [cRes, gRes, xRes] = await Promise.all([
    gateway.run({ modelId: 'claude-opus-5-5', prompt: 'Hi' }),
    gateway.run({ modelId: 'gemini-4-neon', prompt: 'Hi' }),
    gateway.run({ modelId: 'gpt-6.2-sol', prompt: 'Hi' }),
  ]);

  assert.equal(cRes.output, 'Claude SDK zero-http');
  assert.equal(gRes.output, 'Agy CLI zero-http');
  assert.equal(xRes.output, 'Codex SDK zero-http');
  assert.equal(fetchCalls, 0);
});

test('sanitizes child environments, strips proxy vars and secrets, and configures read-only rootfs defaults', () => {
  const dirtyEnv = {
    PATH: '/usr/bin:/bin',
    HOME: '/home/tester',
    HTTP_PROXY: 'http://proxy.invalid:8080',
    HTTPS_PROXY: 'http://proxy.invalid:8080',
    ALL_PROXY: 'socks5://proxy.invalid:1080',
    http_proxy: 'http://proxy.invalid:8080',
    https_proxy: 'http://proxy.invalid:8080',
    all_proxy: 'socks5://proxy.invalid:1080',
    DATABASE_URL: 'postgres://secret@db.invalid/specmark',
    AWS_SECRET_ACCESS_KEY: 'super-secret-aws',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-gw-token',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-gw-token',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-gw-token',
    ANTHROPIC_BASE_URL: 'https://anthropic-endpoint.example',
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
    OPENAI_BASE_URL: 'https://openai-endpoint.example',
    CODEX_HOME: '/var/run/codex',
    AGY_LLM_GATEWAY_URL: 'https://gateway.invalid/v1',
    AGY_ACP_ENABLE_GATEWAY_AUTH: 'true',
    AGY_HOME: '/var/run/agy',
  };

  const claudeEnv = buildClaudeCliEnv(dirtyEnv);
  assert.equal(claudeEnv.ANTHROPIC_BASE_URL, 'https://anthropic-endpoint.example');
  assert.equal(claudeEnv.ANTHROPIC_AUTH_TOKEN, 'claude-gw-token');
  assert.equal(claudeEnv.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY, '1');
  assert.ok(claudeEnv.CLAUDE_CONFIG_DIR.includes('specmark-claude-config'));
  assert.equal(claudeEnv.HTTP_PROXY, undefined);
  assert.equal(claudeEnv.HTTPS_PROXY, undefined);
  assert.equal(claudeEnv.ALL_PROXY, undefined);
  assert.equal(claudeEnv.http_proxy, undefined);
  assert.equal(claudeEnv.DATABASE_URL, undefined);
  assert.equal(claudeEnv.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(claudeEnv.SPECMARK_GATEWAY_KEY_CLAUDE, undefined);

  const codexEnv = buildCodexCliEnv(dirtyEnv);
  assert.equal(codexEnv.OPENAI_BASE_URL, 'https://openai-endpoint.example');
  assert.equal(codexEnv.OPENAI_API_KEY, 'codex-gw-token');
  assert.equal(codexEnv.CODEX_HOME, '/var/run/codex');
  assert.equal(codexEnv.HTTP_PROXY, undefined);
  assert.equal(codexEnv.DATABASE_URL, undefined);
  assert.equal(codexEnv.SPECMARK_GATEWAY_KEY_CODEX, undefined);

  const codexNativeEnv = buildCodexCliEnv({
    PATH: '/usr/bin:/bin',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-gw-token',
  });
  assert.equal(codexNativeEnv.OPENAI_API_KEY, undefined);
  assert.ok(codexNativeEnv.CODEX_HOME.includes('specmark-codex-home'));
  assert.equal(codexNativeEnv.HOME, tmpdir());

  const claudeNativeEnv = buildClaudeCliEnv({
    PATH: '/usr/bin:/bin',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-gw-token',
  });
  assert.equal(claudeNativeEnv.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(claudeNativeEnv.HOME, tmpdir());

  const claudeOptsNoBin = buildClaudeSdkOptions({
    model: 'claude-opus-5-6',
    settings: { effort: 'high', instructions: 'Be concise.', explicitInstructions: true },
    env: { PATH: '/usr/bin:/bin' },
  });
  assert.equal(claudeOptsNoBin.pathToClaudeCodeExecutable, undefined);
  assert.deepEqual(claudeOptsNoBin.tools, []);
  assert.equal(claudeOptsNoBin.permissionMode, 'dontAsk');
  assert.equal(claudeOptsNoBin.maxTurns, 1);
  assert.equal(claudeOptsNoBin.persistSession, false);
  assert.deepEqual(claudeOptsNoBin.settingSources, []);
  assert.equal(claudeOptsNoBin.includePartialMessages, true);
  assert.equal(claudeOptsNoBin.systemPrompt, 'Be concise.');
  assert.equal(claudeOptsNoBin.cwd, tmpdir());

  const codexOptsNoBin = buildCodexSdkOptions({ PATH: '/usr/bin:/bin' });
  assert.equal(codexOptsNoBin.codexPathOverride, undefined);
  assert.equal(codexOptsNoBin.baseUrl, undefined);
  assert.equal(codexOptsNoBin.apiKey, undefined);

  const codexThreadOpts = buildCodexThreadOptions('gpt-6.2-sol', { effort: 'high', nativeMode: { serviceTier: 'fast' } });
  assert.equal(codexThreadOpts.model, 'gpt-6.2-sol');
  assert.equal(codexThreadOpts.sandboxMode, 'read-only');
  assert.equal(codexThreadOpts.skipGitRepoCheck, true);
  assert.equal(codexThreadOpts.approvalPolicy, 'never');
  assert.equal(codexThreadOpts.networkAccessEnabled, false);
  assert.equal(codexThreadOpts.webSearchMode, 'disabled');
  assert.equal(codexThreadOpts.modelReasoningEffort, 'high');
  assert.equal('serviceTier' in codexThreadOpts, false);

  const agyEnv = buildAgyCliEnv(dirtyEnv);
  assert.equal(agyEnv.AGY_HOME, '/var/run/agy');
  assert.equal(agyEnv.AGY_LLM_GATEWAY_URL, undefined);
  assert.equal(agyEnv.AGY_ACP_ENABLE_GATEWAY_AUTH, undefined);
  assert.equal(agyEnv.HTTP_PROXY, undefined);
  assert.equal(agyEnv.HTTPS_PROXY, undefined);
  assert.equal(agyEnv.ALL_PROXY, undefined);
  assert.equal(agyEnv.https_proxy, undefined);
  assert.equal(agyEnv.DATABASE_URL, undefined);
  assert.equal(agyEnv.SPECMARK_GATEWAY_KEY_GEMINI, undefined);
});

test('Claude Agent SDK, Codex SDK, and agy CLI stream reasoning, text deltas, usage, cost, and SDK options end-to-end', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-cli-adapters-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const mockClaude = await createMockBin(dir, 'claude-mock', `
    const args = process.argv.slice(2);
    if (!args.includes('stream-json') || !args.includes('--verbose') || !args.includes('--include-partial-messages')
      || !args.includes('--no-session-persistence') || !args.includes('--tools=')
      || !args.includes('--permission-mode=dontAsk') || !args.includes('--max-turns=1')) {
      console.error('Bad claude SDK args: ' + JSON.stringify(args));
      process.exit(2);
    }
    if (process.env.HTTP_PROXY || process.env.DATABASE_URL) {
      console.error('Forbidden env var leaked to claude SDK');
      process.exit(4);
    }
    let promptText = 'world';
    process.stdin.setEncoding('utf8');
    let buf = '';
    const onData = chunk => {
      buf += chunk;
      for (const line of buf.split('\\n')) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed?.type === 'user' && parsed?.message?.content) {
            const content = parsed.message.content;
            promptText = typeof content === 'string'
              ? content
              : Array.isArray(content)
                ? content.map(block => block?.text ?? '').join('')
                : '';
            emitResponse();
            return;
          }
        } catch {}
      }
    };
    let emitted = false;
    function emitResponse() {
      if (emitted) return;
      emitted = true;
      console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-6' }));
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking', thinking: '' } } }));
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Claude thinking...' } } }));
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } } }));
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: promptText } } }));
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } } }));
      console.log(JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Hello ' + promptText,
        stop_reason: 'end_turn',
        total_cost_usd: 0.0042,
        usage: { input_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 3, output_tokens: 12 },
      }));
      process.exit(0);
    }
    process.stdin.on('data', onData);
    process.stdin.on('end', emitResponse);
    setTimeout(emitResponse, 200);
  `);

  const mockAgy = await createMockBin(dir, 'agy-mock', `
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const stdin = Buffer.concat(chunks).toString('utf8');
    const args = process.argv.slice(2);
    if (!args.includes('-p') || !args.includes('stream-json') || !args.includes('--disable-slash-commands')) {
      console.error('Bad agy args: ' + JSON.stringify(args));
      process.exit(2);
    }
    if (process.env.AGY_LLM_GATEWAY_URL || process.env.AGY_ACP_ENABLE_GATEWAY_AUTH || process.env.HTTP_PROXY) {
      console.error('Forbidden env var leaked to agy');
      process.exit(4);
    }
    console.log(JSON.stringify({ type: 'init', model: 'gemini-4-neon' }));
    console.log(JSON.stringify({ type: 'thinking_delta', delta: 'Agy thought' }));
    console.log(JSON.stringify({ type: 'text_delta', delta: 'Gemini: ' }));
    console.log(JSON.stringify({ type: 'text_delta', delta: stdin }));
    console.log(JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      model: 'gemini-4-neon',
      stop_reason: 'STOP',
      usage: { input_tokens: 100000, cached_input_tokens: 20000, output_tokens: 10000, reasoning_tokens: 2000 },
    }));
  `);

  const mockCodex = await createMockBin(dir, 'codex-mock', `
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const stdin = Buffer.concat(chunks).toString('utf8');
    const args = process.argv.slice(2);
    if (args[0] !== 'exec' || !args.includes('--experimental-json') || !args.includes('--sandbox') || !args.includes('read-only') || !args.includes('--skip-git-repo-check')) {
      console.error('Bad codex SDK args: ' + JSON.stringify(args));
      process.exit(2);
    }
    if (!args.includes('model_reasoning_effort="high"')) {
      console.error('Missing effort config: ' + JSON.stringify(args));
      process.exit(3);
    }
    if (process.env.HTTP_PROXY || process.env.DATABASE_URL) {
      console.error('Forbidden env var leaked to codex SDK');
      process.exit(4);
    }
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 'th-42', model: 'gpt-6.2-sol' }));
    console.log(JSON.stringify({ type: 'turn.started' }));
    console.log(JSON.stringify({ type: 'item.updated', item: { id: 'r1', type: 'reasoning', text: 'Codex step 1.' } }));
    console.log(JSON.stringify({ type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: 'Codex step 1. Step 2.' } }));
    console.log(JSON.stringify({ type: 'item.updated', item: { id: 'm1', type: 'agent_message', text: 'Codex: ' } }));
    console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Codex: ' + stdin } }));
    console.log(JSON.stringify({
      type: 'turn.completed',
      model: 'gpt-6.2-sol',
      usage: { input_tokens: 50000, cached_input_tokens: 10000, cache_write_input_tokens: 0, output_tokens: 5000, reasoning_output_tokens: 1000 },
    }));
  `);

  const gateway = createGateway({
    PATH: process.env.PATH,
    SPECMARK_CLAUDE_BIN: mockClaude,
    SPECMARK_AGY_BIN: mockAgy,
    SPECMARK_CODEX_BIN: mockCodex,
    AGY_LLM_GATEWAY_URL: 'https://forbidden.invalid',
    AGY_ACP_ENABLE_GATEWAY_AUTH: '1',
    HTTP_PROXY: 'http://proxy.invalid:8080',
    DATABASE_URL: 'postgres://secret@db.invalid/specmark',
    SPECMARK_MODELS: JSON.stringify([
      { id: 'c1', upstreamModel: 'claude-opus-5-6', provider: 'Anthropic', protocol: 'claude-cli', efforts: ['low', 'high'] },
      { id: 'c2', upstreamModel: 'claude-opus-5-6', provider: 'Anthropic', protocol: 'claude-sdk', efforts: ['low', 'high'] },
      { id: 'g1', upstreamModel: 'gemini-4-neon', provider: 'Google', protocol: 'agy-cli', efforts: ['low', 'high'] },
      { id: 'x1', upstreamModel: 'gpt-6.2-sol', provider: 'OpenAI', protocol: 'codex-cli', efforts: ['low', 'high'] },
      { id: 'x2', upstreamModel: 'gpt-6.2-sol', provider: 'OpenAI', protocol: 'codex-sdk', efforts: ['low', 'high'] },
    ]),
  }, null);

  assert.equal(gateway.configured, true);

  const claudeEvents = [];
  const claudeResult = await gateway.run({
    modelId: 'c1',
    prompt: 'world',
    settings: { effort: 'high' },
    onEvent: e => claudeEvents.push(e),
  });
  assert.equal(claudeResult.output, 'Hello world');
  assert.equal(claudeResult.metrics.inputTokens, 28);
  assert.equal(claudeResult.metrics.outputTokens, 12);
  assert.equal(claudeResult.metrics.costUsd, 0.0042);
  assert.equal(claudeResult.metrics.costBasis, 'gateway_reported');
  assert.equal(claudeResult.stopReason, 'end_turn');
  assert.deepEqual(claudeEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text), ['Claude thinking...']);
  assert.ok(claudeEvents.some(e => e.type === 'thinking.active'));
  assert.deepEqual(claudeEvents.filter(e => e.type === 'output.delta').map(e => e.text), ['Hello ', 'world']);

  const claudeAliasResult = await gateway.run({ modelId: 'c2', prompt: 'alias', settings: { effort: 'high' } });
  assert.equal(claudeAliasResult.output, 'Hello alias');

  const agyEvents = [];
  const agyResult = await gateway.run({
    modelId: 'g1',
    prompt: 'bench',
    settings: { effort: 'high' },
    onEvent: e => agyEvents.push(e),
  });
  assert.equal(agyResult.output, 'Gemini: bench');
  assert.equal(agyResult.metrics.inputTokens, 100000);
  assert.equal(agyResult.metrics.cacheReadTokens, 20000);
  assert.equal(agyResult.metrics.outputTokens, 10000);
  assert.equal(agyResult.metrics.reasoningTokens, 2000);
  assert.equal(agyResult.metrics.costBasis, 'tariff_estimate');
  assert.equal(agyResult.metrics.costUsd, 0.393);
  assert.deepEqual(agyEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text), ['Agy thought']);
  assert.deepEqual(agyEvents.filter(e => e.type === 'output.delta').map(e => e.text), ['Gemini: ', 'bench']);

  const codexEvents = [];
  const codexResult = await gateway.run({
    modelId: 'x1',
    prompt: 'task',
    settings: { effort: 'high' },
    onEvent: e => codexEvents.push(e),
  });
  assert.equal(codexResult.output, 'Codex: task');
  assert.equal(codexResult.metrics.inputTokens, 50000);
  assert.equal(codexResult.metrics.cacheReadTokens, 10000);
  assert.equal(codexResult.metrics.outputTokens, 5000);
  assert.equal(codexResult.metrics.reasoningTokens, 1000);
  assert.deepEqual(codexEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text), ['Codex step 1.', ' Step 2.']);
  assert.deepEqual(codexEvents.filter(e => e.type === 'output.delta').map(e => e.text), ['Codex: ', 'task']);

  const codexAliasResult = await gateway.run({ modelId: 'x2', prompt: 'alias', settings: { effort: 'high' } });
  assert.equal(codexAliasResult.output, 'Codex: alias');
});

test('injectable Claude Agent SDK mock verifies streaming, cancellation, rate_limited, and not_configured errors', async () => {
  const captured = [];
  let closed = false;
  const adapter = createClaudeSdkAdapter({
    queryFn({ prompt, options }) {
      captured.push({ prompt, options });
      const gen = (async function* () {
        yield { type: 'system', subtype: 'init', model: 'claude-opus-5-6' };
        yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Deep thought' } } };
        yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Answer' } } };
        yield {
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'Answer',
          stop_reason: 'end_turn',
          total_cost_usd: 0.0025,
          usage: { input_tokens: 15, output_tokens: 5 },
        };
      })();
      gen.close = () => { closed = true; };
      return gen;
    },
  });

  const frames = [];
  await adapter.run({
    model: 'claude-opus-5-6',
    prompt: 'Solve X',
    settings: { effort: 'medium', instructions: 'Rule 1', explicitInstructions: true },
    env: {
      PATH: '/usr/bin',
      ANTHROPIC_BASE_URL: 'https://gw.example',
      SPECMARK_GATEWAY_KEY_CLAUDE: 'secret-token',
      HTTP_PROXY: 'http://proxy.invalid',
    },
    consume: frame => frames.push(frame),
  });

  assert.equal(closed, true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].prompt, 'Solve X');
  assert.equal(captured[0].options.model, 'claude-opus-5-6');
  assert.equal(captured[0].options.effort, 'medium');
  assert.equal(captured[0].options.systemPrompt, 'Rule 1');
  assert.deepEqual(captured[0].options.tools, []);
  assert.equal(captured[0].options.permissionMode, 'dontAsk');
  assert.equal(captured[0].options.maxTurns, 1);
  assert.equal(captured[0].options.persistSession, false);
  assert.equal(captured[0].options.includePartialMessages, true);
  assert.equal(captured[0].options.env.ANTHROPIC_AUTH_TOKEN, 'secret-token');
  assert.equal(captured[0].options.env.HTTP_PROXY, undefined);
  assert.equal(captured[0].options.pathToClaudeCodeExecutable, undefined);
  assert.ok(frames.some(f => f.thinking === 'Deep thought'));
  assert.ok(frames.some(f => f.output === 'Answer'));

  // Rate-limit event
  const rlAdapter = createClaudeSdkAdapter({
    queryFn() {
      return (async function* () {
        yield { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } };
      })();
    },
  });
  await assert.rejects(
    rlAdapter.run({ model: 'claude-opus-5-6', prompt: 'Hi', settings: {}, env: {}, consume: () => {} }),
    error => error.cliCode === 'UPSTREAM_ERROR' && error.cliDetails?.failureKind === 'rate_limited' && error.cliDetails?.retryable === true,
  );

  // Not-configured error
  const ncAdapter = createClaudeSdkAdapter({
    queryFn() {
      return (async function* () {
        yield { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['ANTHROPIC_AUTH_TOKEN is not set'] };
      })();
    },
  });
  await assert.rejects(
    ncAdapter.run({ model: 'claude-opus-5-6', prompt: 'Hi', settings: {}, env: {}, consume: () => {} }),
    error => error.cliCode === 'NOT_CONFIGURED' && error.cliDetails?.failureKind === 'not_configured',
  );

  // AbortSignal cancellation
  let abortedInSdk = false;
  const controller = new AbortController();
  const cancelAdapter = createClaudeSdkAdapter({
    queryFn({ options }) {
      options.abortController.signal.addEventListener('abort', () => { abortedInSdk = true; });
      return (async function* () {
        yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Working' } } };
        controller.abort();
        yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Late' } } };
      })();
    },
  });
  await assert.rejects(
    cancelAdapter.run({ model: 'claude-opus-5-6', prompt: 'Hi', settings: {}, env: {}, signal: controller.signal, consume: () => {} }),
    error => error.name === 'AbortError',
  );
  assert.equal(abortedInSdk, true);
});

test('injectable Codex SDK mock verifies streaming, cancellation, rate_limited, and not_configured errors', async () => {
  const ctorCalls = [];
  const threadCalls = [];
  const turnCalls = [];

  class MockCodex {
    constructor(options) {
      ctorCalls.push(options);
    }
    startThread(options) {
      threadCalls.push(options);
      return {
        async runStreamed(prompt, turnOptions) {
          turnCalls.push({ prompt, turnOptions });
          return {
            events: (async function* () {
              yield { type: 'thread.started', thread_id: 'th-1' };
              yield { type: 'turn.started' };
              yield { type: 'item.updated', item: { id: 'r1', type: 'reasoning', text: 'Plan A' } };
              yield { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Done' } };
              yield {
                type: 'turn.completed',
                usage: {
                  input_tokens: 100,
                  cached_input_tokens: 20,
                  cache_write_input_tokens: 5,
                  output_tokens: 40,
                  reasoning_output_tokens: 10,
                },
              };
            })(),
          };
        },
      };
    }
  }

  const adapter = createCodexSdkAdapter({ CodexClass: MockCodex });
  const frames = [];
  await adapter.run({
    model: 'gpt-6.2-sol',
    prompt: 'Build Y',
    settings: { effort: 'high' },
    env: {
      PATH: '/usr/bin',
      OPENAI_BASE_URL: 'https://codex-gw.example',
      SPECMARK_GATEWAY_KEY_CODEX: 'codex-secret',
      HTTP_PROXY: 'http://proxy.invalid',
    },
    consume: frame => frames.push(frame),
  });

  assert.equal(ctorCalls.length, 1);
  assert.equal(ctorCalls[0].baseUrl, 'https://codex-gw.example');
  assert.equal(ctorCalls[0].apiKey, 'codex-secret');
  assert.equal(ctorCalls[0].codexPathOverride, undefined);
  assert.equal(ctorCalls[0].env.HTTP_PROXY, undefined);
  assert.equal(threadCalls[0].sandboxMode, 'read-only');
  assert.equal(threadCalls[0].approvalPolicy, 'never');
  assert.equal(threadCalls[0].modelReasoningEffort, 'high');
  assert.equal(turnCalls[0].prompt, 'Build Y');
  assert.ok(frames.some(f => f.thinking === 'Plan A'));
  assert.ok(frames.some(f => f.output === 'Done'));
  const usageFrame = frames.find(f => f.usage);
  assert.equal(usageFrame.usage.cacheWriteTokens, 5);

  // Rate limit via turn.failed
  class RateLimitedCodex {
    startThread() {
      return {
        async runStreamed() {
          return {
            events: (async function* () {
              yield { type: 'turn.failed', error: { message: 'HTTP 429 Too Many Requests' } };
            })(),
          };
        },
      };
    }
  }
  await assert.rejects(
    createCodexSdkAdapter({ CodexClass: RateLimitedCodex }).run({
      model: 'gpt-6.2-sol',
      prompt: 'Hi',
      settings: {},
      env: {},
      consume: () => {},
    }),
    error => error.cliCode === 'UPSTREAM_ERROR' && error.cliDetails?.failureKind === 'rate_limited' && error.cliDetails?.retryable === true,
  );

  // AbortSignal cancellation
  const controller = new AbortController();
  let receivedSignal = null;
  class SlowCodex {
    startThread() {
      return {
        async runStreamed(_prompt, turnOptions) {
          receivedSignal = turnOptions.signal;
          return {
            events: (async function* () {
              yield { type: 'item.updated', item: { id: 'r1', type: 'reasoning', text: 'Working' } };
              controller.abort();
              yield { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Late' } };
            })(),
          };
        },
      };
    }
  }
  await assert.rejects(
    createCodexSdkAdapter({ CodexClass: SlowCodex }).run({
      model: 'gpt-6.2-sol',
      prompt: 'Hi',
      settings: {},
      env: {},
      signal: controller.signal,
      consume: () => {},
    }),
    error => error.name === 'AbortError',
  );
  assert.equal(receivedSignal, controller.signal);
});

test('SDK and CLI adapters propagate rate-limit errors, missing binary errors, and clean AbortSignal cancellation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-cli-errors-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const rateLimitBin = await createMockBin(dir, 'rate-limit-cli', `
    console.error('Error: HTTP 429 Too Many Requests');
    process.exit(1);
  `);

  const slowBin = await createMockBin(dir, 'slow-cli', `
    console.log(JSON.stringify({ type: 'init', model: 'gemini-4-neon' }));
    console.log(JSON.stringify({ type: 'thinking_delta', delta: 'Still working...' }));
    setInterval(() => {}, 1000);
  `);

  const gateway = createGateway({
    PATH: process.env.PATH,
    SPECMARK_CLAUDE_BIN: rateLimitBin,
    SPECMARK_AGY_BIN: slowBin,
    SPECMARK_CODEX_BIN: join(dir, 'nonexistent-codex-binary'),
    SPECMARK_MODELS: JSON.stringify([
      { id: 'rl', upstreamModel: 'claude-opus-5-5', provider: 'Anthropic', protocol: 'claude-cli' },
      { id: 'slow', upstreamModel: 'gemini-4-neon', provider: 'Google', protocol: 'agy-cli' },
      { id: 'missing', upstreamModel: 'gpt-6.2-sol', provider: 'OpenAI', protocol: 'codex-cli' },
    ]),
  }, null);

  await assert.rejects(
    gateway.run({ modelId: 'rl', prompt: 'Hi' }),
    error => error.code === 'UPSTREAM_ERROR' && error.failureKind === 'rate_limited' && error.retryable === true,
  );

  await assert.rejects(
    gateway.run({ modelId: 'missing', prompt: 'Hi' }),
    error => error.code === 'UPSTREAM_UNAVAILABLE',
  );

  const controller = new AbortController();
  const events = [];
  const runPromise = gateway.run({
    modelId: 'slow',
    prompt: 'Hi',
    signal: controller.signal,
    onEvent: e => {
      events.push(e);
      if (e.type === 'reasoning.summary') controller.abort();
    },
  });

  await assert.rejects(runPromise, error => error.code === 'CANCELLED');
  assert.ok(events.some(e => e.type === 'reasoning.summary'));
});
