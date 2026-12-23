import { isGatewayClientError } from '@ergondev/agent-gateway';
import { normalUsage, text } from './shared.js';

export function mapGatewayUsage(usage, { cacheTokensAddToInput = false, includeZeroTokens = false } = {}) {
  if (!usage || typeof usage !== 'object') return undefined;
  const source = {};
  if (typeof usage.costUsdMicros === 'number' && Number.isFinite(usage.costUsdMicros) && usage.costUsdMicros > 0) {
    source.cost_usd = usage.costUsdMicros / 1_000_000;
  }

  const pick = value => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return undefined;
    if (!includeZeroTokens && value === 0) return undefined;
    return value;
  };

  const fields = {
    ...(cacheTokensAddToInput
      ? { uncachedInputTokens: pick(usage.inputTokens) }
      : { inputTokens: pick(usage.inputTokens) }),
    outputTokens: pick(usage.outputTokens),
    cacheReadTokens: pick(usage.cacheReadTokens),
    cacheWriteTokens: pick(usage.cacheWriteTokens),
    reasoningTokens: pick(usage.reasoningTokens),
  };

  return normalUsage(source, fields);
}

export function mapGatewayClientError(error, { providerLabel = 'Agent gateway', signal } = {}) {
  if (signal?.aborted || error?.name === 'AbortError') {
    const abortError = new Error(`${providerLabel} request cancelled`);
    abortError.name = 'AbortError';
    return abortError;
  }

  if (isGatewayClientError(error)) {
    switch (error.code) {
      case 'cancelled': {
        const abortError = new Error(`${providerLabel} request cancelled`);
        abortError.name = 'AbortError';
        return abortError;
      }
      case 'timeout': {
        const err = new Error(`${providerLabel} request timed out`);
        err.cliCode = 'TIMEOUT';
        err.cliDetails = { failureKind: 'timeout', retryable: true };
        return err;
      }
      case 'rate_limited': {
        const err = new Error(`${providerLabel} was rate limited`);
        err.cliCode = 'UPSTREAM_ERROR';
        err.cliDetails = {
          status: error.statusCode ?? 429,
          failureKind: 'rate_limited',
          retryable: true,
        };
        return err;
      }
      case 'overload': {
        const err = new Error(`${providerLabel} is temporarily overloaded`);
        err.cliCode = 'UPSTREAM_ERROR';
        err.cliDetails = {
          status: error.statusCode ?? 503,
          failureKind: 'upstream_error',
          retryable: true,
        };
        return err;
      }
      case 'provider_unavailable': {
        const err = new Error(`${providerLabel} is not available`);
        err.cliCode = 'UPSTREAM_UNAVAILABLE';
        err.cliDetails = { failureKind: 'upstream_unavailable', retryable: true };
        return err;
      }
      case 'auth_failed': {
        const err = new Error(`${providerLabel} authentication failed`);
        err.cliCode = 'NOT_CONFIGURED';
        err.cliDetails = { failureKind: 'not_configured', retryable: false };
        return err;
      }
      case 'invalid_request':
      case 'oauth_direct_http_forbidden': {
        const err = new Error(`${providerLabel} request settings are invalid`);
        err.cliCode = 'INVALID_SETTINGS';
        err.cliDetails = { failureKind: 'invalid_request', retryable: false };
        return err;
      }
      default: {
        const err = new Error(`${providerLabel} request failed`);
        err.cliCode = 'UPSTREAM_ERROR';
        err.cliDetails = {
          ...(error.statusCode ? { status: error.statusCode } : {}),
          failureKind: 'upstream_error',
          retryable: Boolean(error.retryable),
        };
        return err;
      }
    }
  }

  const err = new Error(`${providerLabel} request failed`);
  err.cliCode = 'UPSTREAM_ERROR';
  err.cliDetails = { failureKind: 'upstream_error', retryable: false };
  return err;
}

export function mapGatewayStreamEvent(event, { cacheTokensAddToInput = false, sawUsage = false } = {}) {
  if (!event || typeof event !== 'object') return {};

  switch (event.type) {
    case 'start':
      return {
        ...(text(event.model) && { responseModel: event.model }),
      };

    case 'thinking_delta': {
      const chunk = text(event.delta);
      return chunk ? { thinking: chunk, thinkingActive: true } : { thinkingActive: true };
    }

    case 'text_delta': {
      const chunk = text(event.delta);
      return chunk ? { output: chunk } : {};
    }

    case 'tool_call': {
      const name = text(event.toolCall?.name);
      if (!name) return {};
      const id = text(event.toolCall?.id);
      return { tools: [{ name, id }] };
    }

    case 'usage': {
      const usage = mapGatewayUsage(event.usage, { cacheTokensAddToInput, includeZeroTokens: true });
      return usage ? { usage } : {};
    }

    case 'done': {
      const stopReason = text(event.finishReason) && event.finishReason !== 'unknown'
        ? event.finishReason
        : undefined;
      const usage = sawUsage
        ? (typeof event.usage?.costUsdMicros === 'number' && event.usage.costUsdMicros > 0
          ? mapGatewayUsage({ costUsdMicros: event.usage.costUsdMicros }, { cacheTokensAddToInput })
          : undefined)
        : mapGatewayUsage(event.usage, { cacheTokensAddToInput, includeZeroTokens: false });
      return {
        ...(text(event.model) && { responseModel: event.model }),
        ...(usage && { usage }),
        ...(stopReason && { stopReason }),
        done: true,
        finished: true,
      };
    }

    default:
      return {};
  }
}

export async function streamThroughAgentGateway({
  client,
  request,
  consume,
  providerLabel,
  cacheTokensAddToInput = false,
}) {
  if (request.signal?.aborted) {
    throw mapGatewayClientError(null, { providerLabel, signal: request.signal });
  }

  let sawUsage = false;
  try {
    for await (const event of client.stream(request)) {
      if (event.type === 'error') {
        throw mapGatewayClientError(event.error, { providerLabel, signal: request.signal });
      }
      const frame = mapGatewayStreamEvent(event, { cacheTokensAddToInput, sawUsage });
      if (event.type === 'usage' && frame.usage) {
        sawUsage = true;
      }
      if (Object.keys(frame).length > 0) {
        await consume(frame);
      }
      if (event.type === 'done') {
        break;
      }
    }
  } catch (error) {
    if (error?.name === 'AbortError' || error?.cliCode) {
      throw error;
    }
    throw mapGatewayClientError(error, { providerLabel, signal: request.signal });
  }
}
