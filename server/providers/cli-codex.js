import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentGatewayClient } from '@ergondev/agent-gateway';
import { streamThroughAgentGateway } from './agent-gateway.js';
import { buildSanitizedCliEnv } from './cli-shared.js';
import { text } from './shared.js';

const CODEX_ALLOWED_ENV_KEYS = [
  'CODEX_HOME',
  'OPENAI_BASE_URL',
  'OPENAI_API_KEY',
];
const CODEX_ALLOWED_ENV_PREFIXES = ['CODEX_'];

function resolveBaseTmp(env) {
  return text(env?.TMPDIR)?.trim() || tmpdir();
}

export function buildCodexCliEnv(env = process.env) {
  const baseTmp = resolveBaseTmp(env);
  const extra = {};
  if (!text(env?.OPENAI_API_KEY) && text(env?.OPENAI_BASE_URL) && text(env?.SPECMARK_GATEWAY_KEY_CODEX)) {
    extra.OPENAI_API_KEY = env.SPECMARK_GATEWAY_KEY_CODEX.trim();
  }
  if (!text(env?.CODEX_HOME)) {
    extra.CODEX_HOME = join(baseTmp, 'specmark-codex-home');
  }
  if (!text(env?.HOME)) {
    extra.HOME = baseTmp;
  }
  return buildSanitizedCliEnv(env, {
    allowKeys: CODEX_ALLOWED_ENV_KEYS,
    allowPrefixes: CODEX_ALLOWED_ENV_PREFIXES,
    extra,
  });
}

export function buildCodexSdkOptions(env = process.env) {
  const baseTmp = resolveBaseTmp(env);
  const cliEnv = buildCodexCliEnv(env);
  const bin = text(env?.SPECMARK_CODEX_BIN)?.trim();

  const codexOptions = {
    env: cliEnv,
    ...(text(cliEnv.OPENAI_BASE_URL) ? { baseUrl: cliEnv.OPENAI_BASE_URL } : {}),
    ...(text(cliEnv.OPENAI_API_KEY) ? { apiKey: cliEnv.OPENAI_API_KEY } : {}),
    ...(bin && !bin.includes('\0') ? { codexPathOverride: bin } : {}),
  };

  const defaultThreadOptions = {
    sandboxMode: 'read-only',
    approvalPolicy: 'never',
    skipGitRepoCheck: true,
    networkAccessEnabled: false,
    webSearchMode: 'disabled',
    workingDirectory: baseTmp,
  };

  return { codexOptions, defaultThreadOptions };
}

export const cliCodex = {
  transport: 'cli',
  providerSlug: 'codex',
  defaultBin: 'codex',
  binEnvVar: 'SPECMARK_CODEX_BIN',
  async run({ model, prompt, settings, env, signal, consume, createCodex, loadSdk }) {
    const { codexOptions, defaultThreadOptions } = buildCodexSdkOptions(env);
    const client = createAgentGatewayClient({
      codex: {
        codexOptions,
        defaultThreadOptions,
        ...(createCodex ? { createCodex } : {}),
        ...(loadSdk ? { loadSdk } : {}),
      },
    });

    const request = {
      provider: 'codex',
      authMode: 'sdk',
      model,
      prompt,
      signal,
      ...(text(settings?.effort) ? { reasoningEffort: settings.effort } : {}),
      ...(text(settings?.instructions) && settings.explicitInstructions === true
        ? { system: settings.instructions }
        : {}),
    };

    await streamThroughAgentGateway({
      client,
      request,
      consume,
      providerLabel: 'Codex SDK',
      cacheTokensAddToInput: false,
    });
  },
};
