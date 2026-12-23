import { tmpdir } from 'node:os';
import { createAgentGatewayClient } from '@ergondev/agent-gateway';
import { streamThroughAgentGateway } from './agent-gateway.js';
import { buildSanitizedCliEnv, resolveCliBinary } from './cli-shared.js';
import { text } from './shared.js';

const AGY_ALLOWED_ENV_KEYS = [
  'AGY_HOME',
  'AGY_CONFIG_DIR',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
];
const AGY_ALLOWED_ENV_PREFIXES = ['AGY_'];
const AGY_STRIPPED_ENV_KEYS = [
  'AGY_LLM_GATEWAY_URL',
  'AGY_ACP_ENABLE_GATEWAY_AUTH',
];
const AGY_ALLOWED_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'none']);

function resolveBaseTmp(env) {
  return text(env?.TMPDIR)?.trim() || tmpdir();
}

export function buildAgyCliEnv(env = process.env) {
  return buildSanitizedCliEnv(env, {
    allowKeys: AGY_ALLOWED_ENV_KEYS,
    allowPrefixes: AGY_ALLOWED_ENV_PREFIXES,
    stripKeys: AGY_STRIPPED_ENV_KEYS,
  });
}

function normalizeAgyEffort(effort) {
  const lower = text(effort)?.trim().toLowerCase();
  if (!lower) return undefined;
  if (lower === 'minimal') return 'low';
  return AGY_ALLOWED_EFFORTS.has(lower) ? lower : undefined;
}

function buildAgyPrompt(prompt, settings) {
  const instructions = text(settings?.instructions);
  if (instructions && settings?.explicitInstructions === true) {
    return `${instructions}\n\n${prompt}`;
  }
  return prompt;
}

export const cliAgy = {
  transport: 'cli',
  providerSlug: 'gemini',
  defaultBin: 'agy',
  binEnvVar: 'SPECMARK_AGY_BIN',
  async run({ model, prompt, settings, env, signal, consume, killGraceMs, spawn }) {
    const binary = resolveCliBinary(env, 'SPECMARK_AGY_BIN', 'agy');
    const cliEnv = buildAgyCliEnv(env);
    const reasoningEffort = normalizeAgyEffort(settings?.effort);
    const combinedPrompt = buildAgyPrompt(prompt, settings);
    const extraArgs = [
      '--disable-slash-commands',
      ...(reasoningEffort ? ['--effort', reasoningEffort] : []),
      `-p=${combinedPrompt}`,
    ];
    const client = createAgentGatewayClient({
      agy: {
        binary,
        extraArgs,
        cwd: resolveBaseTmp(env),
        env: cliEnv,
        inheritProcessEnv: false,
        ...(killGraceMs !== undefined ? { killGraceMs } : {}),
        ...(spawn ? { spawn } : {}),
      },
    });

    // Omit reasoningEffort and maxTokens from the adapter request because
    // unmodified `agy` accepts `--effort` (passed above) and rejects
    // `--thought-level` and `--max-tokens`.
    const request = {
      provider: 'agy',
      authMode: 'cli',
      model,
      prompt: combinedPrompt,
      signal,
    };

    await streamThroughAgentGateway({
      client,
      request,
      consume,
      providerLabel: 'agy CLI',
      cacheTokensAddToInput: false,
    });
  },
};
