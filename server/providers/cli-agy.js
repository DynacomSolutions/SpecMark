import { buildSanitizedCliEnv, resolveCliBinary, runCliNdjson } from './cli-shared.js';
import { messages } from './messages.js';
import { normalUsage, text } from './shared.js';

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

export function buildAgyCliEnv(env = process.env) {
  return buildSanitizedCliEnv(env, {
    allowKeys: AGY_ALLOWED_ENV_KEYS,
    allowPrefixes: AGY_ALLOWED_ENV_PREFIXES,
    stripKeys: AGY_STRIPPED_ENV_KEYS,
  });
}

function agyUsageOf(usage, totalCostUsd) {
  if ((!usage || typeof usage !== 'object') && totalCostUsd === undefined) return undefined;
  const source = usage && typeof usage === 'object' ? { ...usage } : {};
  if (totalCostUsd !== undefined && source.cost_usd === undefined && source.costUsd === undefined) {
    source.cost_usd = totalCostUsd;
  }
  return normalUsage(source, {
    inputTokens: source.input_tokens ?? source.inputTokens ?? source.prompt_tokens ?? source.promptTokenCount,
    outputTokens: source.output_tokens ?? source.outputTokens ?? source.completion_tokens ?? source.candidatesTokenCount,
    cacheReadTokens: source.cache_read_input_tokens ?? source.cached_input_tokens ?? source.cachedContentTokenCount ?? source.cacheReadTokens,
    cacheWriteTokens: source.cache_creation_input_tokens ?? source.cache_write_tokens ?? source.cacheWriteTokens,
    reasoningTokens: source.reasoning_tokens ?? source.thoughts_token_count ?? source.thoughtsTokenCount ?? source.reasoningTokens,
  });
}

export function buildAgyCliArgs(model, settings = {}) {
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--disable-slash-commands',
  ];
  if (text(model)) args.push('--model', model);
  if (text(settings.effort)) args.push('--effort', settings.effort.toLowerCase());
  return args;
}

export function parseAgyCliEvent(event) {
  if (!event || typeof event !== 'object') return {};

  switch (event.type) {
    case 'system':
    case 'init':
      return {
        ...(text(event.model) && { responseModel: event.model }),
      };

    case 'stream_event':
      if (event.event && typeof event.event === 'object') {
        const frame = messages.frame(event.event, event.event.type);
        if (frame.done) {
          const { done: _done, ...rest } = frame;
          return { ...rest, finished: true };
        }
        return frame;
      }
      return {};

    case 'thinking':
    case 'thought':
    case 'reasoning':
    case 'thinking_delta':
    case 'reasoning_delta': {
      const chunk = text(event.delta) ?? text(event.thinking) ?? text(event.text) ?? text(event.content);
      return chunk ? { thinking: chunk, thinkingActive: true } : { thinkingActive: true };
    }

    case 'text':
    case 'text_delta':
    case 'content':
    case 'content_delta':
    case 'output':
    case 'output_delta': {
      const chunk = text(event.delta) ?? text(event.text) ?? text(event.content);
      return chunk ? { output: chunk } : {};
    }

    case 'tool_use':
    case 'tool_call': {
      const name = text(event.name) ?? text(event.tool);
      const id = text(event.id) ?? text(event.call_id) ?? text(event.toolCallId);
      return name ? { tools: [{ name, id }] } : {};
    }

    case 'assistant':
    case 'message': {
      const delta = text(event.delta);
      if (delta) return { output: delta };
      const msg = event.message ?? event;
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const thinking = blocks
        .filter(block => block?.type === 'thinking' || block?.type === 'thought' || block?.thought === true)
        .map(block => block.thinking ?? block.text)
        .filter(Boolean)
        .join('');
      const output = typeof msg.content === 'string'
        ? msg.content
        : blocks.filter(block => block?.type === 'text' && !block?.thought).map(block => block.text).filter(Boolean).join('');
      const tools = blocks
        .filter(block => block?.type === 'tool_use' || block?.type === 'tool_call')
        .map(block => ({ name: block.name, id: block.id }));
      const stopReason = text(msg.stop_reason ?? msg.finish_reason ?? msg.finishReason);
      return {
        ...(text(msg.model) && { responseModel: msg.model }),
        ...(output && { output }),
        ...(thinking && { thinking }),
        ...(tools.length && { tools }),
        ...(stopReason && { stopReason }),
        usage: agyUsageOf(msg.usage ?? event.usage, event.total_cost_usd),
        snapshot: true,
      };
    }

    case 'usage':
      return {
        usage: agyUsageOf(event.usage ?? event, event.total_cost_usd),
      };

    case 'result': {
      const isError = event.is_error === true || (text(event.subtype) && event.subtype !== 'success');
      const stopReason = text(event.stop_reason ?? event.finish_reason ?? event.finishReason);
      const usage = agyUsageOf(event.usage ?? event.usageMetadata, event.total_cost_usd ?? event.cost_usd);
      const resultText = text(event.result) ?? text(event.response) ?? text(event.text);
      const responseModel = text(event.model);
      return {
        ...(responseModel && { responseModel }),
        ...(resultText && !isError && { output: resultText }),
        ...(usage && { usage }),
        ...(stopReason && { stopReason }),
        snapshot: true,
        done: !isError,
        finished: true,
        ...(isError && { error: true, errorMessage: text(event.error?.message) ?? text(event.error) ?? text(event.result) ?? 'agy CLI returned an error' }),
      };
    }

    case 'error':
      return {
        usage: agyUsageOf(event.usage, event.total_cost_usd),
        error: true,
        errorMessage: text(event.error?.message) ?? text(event.message) ?? 'agy CLI returned an error',
      };

    default:
      return {};
  }
}

export const cliAgy = {
  transport: 'cli',
  providerSlug: 'gemini',
  defaultBin: 'agy',
  binEnvVar: 'SPECMARK_AGY_BIN',
  async run({ model, prompt, settings, env, signal, consume, killGraceMs }) {
    const bin = resolveCliBinary(env, 'SPECMARK_AGY_BIN', 'agy');
    const args = buildAgyCliArgs(model, settings);
    const cliEnv = buildAgyCliEnv(env);

    await runCliNdjson({
      bin,
      args,
      stdinText: prompt,
      env: cliEnv,
      signal,
      killGraceMs,
      async onEvent(event) {
        const frame = parseAgyCliEvent(event);
        await consume(frame);
        return frame.done === true;
      },
    });
  },
};
