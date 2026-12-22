import { buildSanitizedCliEnv, resolveCliBinary, runCliNdjson } from './cli-shared.js';
import { normalUsage, text } from './shared.js';

const CODEX_ALLOWED_ENV_KEYS = [
  'CODEX_HOME',
  'OPENAI_BASE_URL',
  'OPENAI_API_KEY',
];
const CODEX_ALLOWED_ENV_PREFIXES = ['CODEX_'];

export function buildCodexCliEnv(env = process.env) {
  const extra = {};
  if (!text(env?.OPENAI_API_KEY) && text(env?.OPENAI_BASE_URL) && text(env?.SPECMARK_GATEWAY_KEY_CODEX)) {
    extra.OPENAI_API_KEY = env.SPECMARK_GATEWAY_KEY_CODEX.trim();
  }
  return buildSanitizedCliEnv(env, {
    allowKeys: CODEX_ALLOWED_ENV_KEYS,
    allowPrefixes: CODEX_ALLOWED_ENV_PREFIXES,
    extra,
  });
}

function codexUsageOf(usage, totalCostUsd) {
  if ((!usage || typeof usage !== 'object') && totalCostUsd === undefined) return undefined;
  const source = usage && typeof usage === 'object' ? { ...usage } : {};
  if (totalCostUsd !== undefined && source.cost_usd === undefined && source.costUsd === undefined) {
    source.cost_usd = totalCostUsd;
  }
  return normalUsage(source, {
    inputTokens: source.input_tokens ?? source.inputTokens,
    outputTokens: source.output_tokens ?? source.outputTokens,
    cacheReadTokens: source.cached_input_tokens ?? source.input_tokens_details?.cached_tokens ?? source.cache_read_tokens,
    cacheWriteTokens: source.cache_write_tokens ?? source.input_tokens_details?.cache_write_tokens,
    reasoningTokens: source.reasoning_output_tokens ?? source.output_tokens_details?.reasoning_tokens ?? source.reasoning_tokens,
  });
}

export function buildCodexCliArgs(model, settings = {}) {
  const args = [
    'exec',
    '--json',
    '--sandbox', 'read-only',
    '--ephemeral',
    '--skip-git-repo-check',
  ];
  if (text(model)) args.push('--model', model);
  if (text(settings.effort)) {
    args.push('-c', `model_reasoning_effort=${settings.effort}`);
  }
  args.push('-');
  return args;
}

export function createCodexEventParser() {
  const emittedLengthByItem = new Map();

  function diffItemText(itemId, fullText) {
    if (!text(fullText)) return '';
    if (!itemId) return fullText;
    const previous = emittedLengthByItem.get(itemId) ?? 0;
    if (fullText.length <= previous) return '';
    const nextSlice = fullText.slice(previous);
    emittedLengthByItem.set(itemId, fullText.length);
    return nextSlice;
  }

  function extractItemText(item) {
    if (!item || typeof item !== 'object') return '';
    if (typeof item.text === 'string') return item.text;
    if (Array.isArray(item.content)) {
      return item.content
        .map(part => (typeof part === 'string' ? part : part?.text))
        .filter(Boolean)
        .join('');
    }
    if (Array.isArray(item.summary)) {
      return item.summary
        .map(part => (typeof part === 'string' ? part : part?.text))
        .filter(Boolean)
        .join('');
    }
    return '';
  }

  return function parseCodexCliEvent(event) {
    if (!event || typeof event !== 'object') return {};

    switch (event.type) {
      case 'thread.started':
        return {
          ...(text(event.model) && { responseModel: event.model }),
        };

      case 'turn.started':
        return {
          ...(text(event.model) && { responseModel: event.model }),
          thinkingActive: true,
        };

      case 'agent_message.delta':
      case 'item.agent_message.delta': {
        const chunk = text(event.delta) ?? text(event.text);
        if (chunk && text(event.item_id)) {
          emittedLengthByItem.set(event.item_id, (emittedLengthByItem.get(event.item_id) ?? 0) + chunk.length);
        }
        return chunk ? { output: chunk } : {};
      }

      case 'reasoning.delta':
      case 'item.reasoning.delta': {
        const chunk = text(event.delta) ?? text(event.text);
        if (chunk && text(event.item_id)) {
          emittedLengthByItem.set(event.item_id, (emittedLengthByItem.get(event.item_id) ?? 0) + chunk.length);
        }
        return chunk ? { thinking: chunk, thinkingActive: true } : { thinkingActive: true };
      }

      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const item = event.item;
        if (!item || typeof item !== 'object') return {};
        const itemId = text(item.id);
        const itemType = item.type;

        if (itemType === 'reasoning') {
          const delta = text(event.delta) ?? diffItemText(itemId, extractItemText(item));
          if (text(event.delta) && itemId) {
            emittedLengthByItem.set(itemId, (emittedLengthByItem.get(itemId) ?? 0) + event.delta.length);
          }
          return delta ? { thinking: delta, thinkingActive: true } : { thinkingActive: true };
        }

        if (itemType === 'agent_message' || itemType === 'message') {
          const delta = text(event.delta) ?? diffItemText(itemId, extractItemText(item));
          if (text(event.delta) && itemId) {
            emittedLengthByItem.set(itemId, (emittedLengthByItem.get(itemId) ?? 0) + event.delta.length);
          }
          return delta ? { output: delta } : {};
        }

        if (itemType === 'command_execution' || itemType === 'mcp_tool_call' || itemType === 'web_search' || itemType === 'file_change') {
          const toolName = text(item.tool) ?? text(item.name) ?? itemType;
          return { tools: [{ name: toolName, id: itemId }] };
        }

        return {};
      }

      case 'turn.completed': {
        const usage = codexUsageOf(event.usage, event.total_cost_usd ?? event.cost_usd);
        const stopReason = text(event.stop_reason) ?? 'completed';
        return {
          ...(text(event.model) && { responseModel: event.model }),
          ...(text(event.service_tier) && { responseServiceTier: event.service_tier }),
          ...(usage && { usage }),
          stopReason,
          done: true,
          finished: true,
        };
      }

      case 'turn.failed':
      case 'error':
        return {
          ...(event.usage && { usage: codexUsageOf(event.usage, event.total_cost_usd ?? event.cost_usd) }),
          error: true,
          errorMessage: text(event.error?.message) ?? text(event.message) ?? 'Codex CLI returned an error',
        };

      default:
        return {};
    }
  };
}

export const cliCodex = {
  transport: 'cli',
  providerSlug: 'codex',
  defaultBin: 'codex',
  binEnvVar: 'SPECMARK_CODEX_BIN',
  async run({ model, prompt, settings, env, signal, consume, killGraceMs }) {
    const bin = resolveCliBinary(env, 'SPECMARK_CODEX_BIN', 'codex');
    const args = buildCodexCliArgs(model, settings);
    const cliEnv = buildCodexCliEnv(env);
    const parseEvent = createCodexEventParser();

    await runCliNdjson({
      bin,
      args,
      stdinText: prompt,
      env: cliEnv,
      signal,
      killGraceMs,
      async onEvent(event) {
        const frame = parseEvent(event);
        await consume(frame);
        return frame.done === true;
      },
    });
  },
};
