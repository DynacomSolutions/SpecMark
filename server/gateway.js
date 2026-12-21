/**
 * Small, server-only OpenAI-compatible gateway client.
 * Credentials are read only from the supplied server environment and are
 * never included in returned errors or events.
 */

const COMPLETIONS_PATH = '/chat/completions';

class GatewayError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
    Object.assign(this, details);
  }
}

function numberOrUndefined(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return undefined;
  return Number.isFinite(Number(value)) ? Number(value) : undefined;
}

function safeModel(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id.trim()) return null;
  if (Array.isArray(entry.steps)) {
    if (entry.steps.length < 2 || entry.steps.some((step) => typeof step !== 'string' || !step.trim())) return null;
    return {
      id: entry.id,
      label: typeof entry.label === 'string' && entry.label ? entry.label : entry.id,
      provider: typeof entry.provider === 'string' && entry.provider ? entry.provider : 'gateway',
      steps: [...entry.steps],
    };
  }
  return {
    id: entry.id,
    label: typeof entry.label === 'string' && entry.label ? entry.label : entry.id,
    provider: typeof entry.provider === 'string' && entry.provider ? entry.provider : 'gateway',
    ...(numberOrUndefined(entry.inputUsdPerMillion) !== undefined
      ? { inputUsdPerMillion: numberOrUndefined(entry.inputUsdPerMillion) }
      : {}),
    ...(numberOrUndefined(entry.outputUsdPerMillion) !== undefined
      ? { outputUsdPerMillion: numberOrUndefined(entry.outputUsdPerMillion) }
      : {}),
  };
}

function readModels(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(safeModel).filter(Boolean);
  } catch {
    return [];
  }
}

function endpointFrom(env) {
  if (typeof env.SPECMARK_GATEWAY_URL !== 'string' || !env.SPECMARK_GATEWAY_URL.trim()) return null;
  try {
    const url = new URL(env.SPECMARK_GATEWAY_URL);
    // A bearer key must never be sent to a clear-text or malformed endpoint.
    if (url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (!/(?:^|\/)v1\/?$/.test(url.pathname)) return null;
    url.pathname = `${url.pathname.replace(/\/$/, '')}${COMPLETIONS_PATH}`;
    url.search = '';
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

function configuredFor(env, endpoint, models) {
  return Boolean(endpoint && typeof env.SPECMARK_GATEWAY_KEY === 'string' && env.SPECMARK_GATEWAY_KEY.trim() && models.length);
}

function cancellation(signal) {
  if (signal?.aborted) throw new GatewayError('CANCELLED', 'Gateway request cancelled');
}

function usageValues(usage) {
  if (!usage || typeof usage !== 'object') return { inputTokens: null, outputTokens: null };
  return {
    inputTokens: numberOrUndefined(usage.prompt_tokens ?? usage.input_tokens) ?? null,
    outputTokens: numberOrUndefined(usage.completion_tokens ?? usage.output_tokens) ?? null,
  };
}

function suppliedCost(usage) {
  if (!usage || typeof usage !== 'object') return undefined;
  return numberOrUndefined(usage.cost_usd ?? usage.costUsd ?? usage.total_cost ?? usage.cost);
}

function makePayload(modelId, prompt, settings = {}, streaming) {
  const payload = {
    model: modelId,
    messages: [{ role: 'user', content: String(prompt ?? '') }],
    stream: streaming,
  };
  if (numberOrUndefined(settings.temperature) !== undefined) payload.temperature = numberOrUndefined(settings.temperature);
  if (numberOrUndefined(settings.maxTokens) !== undefined) payload.max_tokens = numberOrUndefined(settings.maxTokens);
  if (typeof settings.effort === 'string' && settings.effort.trim()) payload.reasoning_effort = settings.effort.trim();
  const responseFormat = settings.responseFormat ?? (settings.json ? 'json_object' : undefined);
  if (responseFormat === 'json_object') payload.response_format = { type: 'json_object' };
  else if (responseFormat && typeof responseFormat === 'object' && responseFormat.type === 'json_object') {
    payload.response_format = { type: 'json_object' };
  }
  if (streaming) payload.stream_options = { include_usage: true };
  return payload;
}

function eventText(value) {
  return typeof value === 'string' && value ? value : undefined;
}

function extractContent(choice) {
  return eventText(choice?.delta?.content) ?? eventText(choice?.message?.content);
}

async function parseJsonResponse(response, emit, startedAt, model, tariff) {
  let body;
  try {
    body = await response.json();
  } catch {
    throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned invalid JSON');
  }
  if (body?.error) throw new GatewayError('UPSTREAM_ERROR', 'Gateway returned an error');
  const content = extractContent(body.choices?.[0]) ?? '';
  if (!content) throw new GatewayError('EMPTY_RESPONSE', 'Gateway returned an empty assistant answer');
  const summary = eventText(body.choices?.[0]?.message?.reasoning_summary ?? body.reasoning_summary);
  if (summary) await emit({ type: 'reasoning.summary', text: summary, modelId: model.id });
  for (const tool of body.choices?.[0]?.message?.tool_calls ?? []) {
    const name = eventText(tool.function?.name);
    if (name) await emit({ type: 'tool.called', tool: name, toolCallId: eventText(tool.id), modelId: model.id });
  }
  const usage = usageValues(body.usage);
  const cost = suppliedCost(body.usage) ?? tariffCost(usage, tariff);
  if (body.usage) await emit({ type: 'usage.recorded', ...usage, costUsd: cost, modelId: model.id });
  return { output: content, usage, costUsd: cost, ttftMs: undefined, latencyMs: elapsed(startedAt) };
}

function elapsed(startedAt) {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function tariffCost(usage, model) {
  const input = numberOrUndefined(model.inputUsdPerMillion);
  const output = numberOrUndefined(model.outputUsdPerMillion);
  if (input === undefined || output === undefined || usage.inputTokens === null || usage.outputTokens === null) return null;
  return Number((((usage.inputTokens * input) + (usage.outputTokens * output)) / 1_000_000).toFixed(8));
}

async function readSse(response, emit, startedAt, model, tariff, signal) {
  if (!response.body || typeof response.body[Symbol.asyncIterator] !== 'function') {
    throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned no stream');
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let output = '';
  let usage = { inputTokens: null, outputTokens: null };
  let cost;
  let ttftMs;
  let done = false;
  const partial = () => ({ inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, costUsd: cost ?? null, latencyMs: elapsed(startedAt), ttftMs: ttftMs ?? null });
  const consume = async (line) => {
    if (!line.startsWith('data:')) return false;
    const data = line.slice(5).trim();
    if (data === '[DONE]') { done = true; return true; }
    let chunk;
    try { chunk = JSON.parse(data); } catch { throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned invalid stream data', { metrics: partial() }); }
    if (chunk.error) throw new GatewayError('UPSTREAM_ERROR', 'Gateway returned an error', { metrics: partial() });
    const content = extractContent(chunk.choices?.[0]);
    if (content) {
      if (ttftMs === undefined) ttftMs = elapsed(startedAt);
      output += content;
      await emit({ type: 'output.delta', text: content, modelId: model.id });
    }
    const summary = eventText(chunk.choices?.[0]?.delta?.reasoning_summary ?? chunk.reasoning_summary);
    if (summary) await emit({ type: 'reasoning.summary', text: summary, modelId: model.id });
    for (const tool of chunk.choices?.[0]?.delta?.tool_calls ?? []) {
      const name = eventText(tool.function?.name);
      if (name) await emit({ type: 'tool.called', tool: name, toolCallId: eventText(tool.id), modelId: model.id });
    }
    if (chunk.usage) {
      usage = usageValues(chunk.usage);
      cost = suppliedCost(chunk.usage) ?? tariffCost(usage, tariff);
      await emit({ type: 'usage.recorded', ...usage, costUsd: cost, modelId: model.id });
    }
    return false;
  };
  try {
    for await (const part of response.body) {
      cancellation(signal);
      buffer += decoder.decode(part, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) if (await consume(line)) {
        if (!output) throw new GatewayError('EMPTY_RESPONSE', 'Gateway returned an empty assistant answer', { metrics: partial() });
        return { output, usage, costUsd: cost ?? tariffCost(usage, tariff), ttftMs, latencyMs: elapsed(startedAt) };
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) await consume(buffer.trim());
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw new GatewayError('CANCELLED', 'Gateway request cancelled', { metrics: partial() });
    if (error instanceof GatewayError) throw error;
    throw new GatewayError('UPSTREAM_ERROR', 'Gateway stream failed', { metrics: partial() });
  }
  if (!done) throw new GatewayError('INCOMPLETE_STREAM', 'Gateway stream ended before completion', { metrics: partial() });
  if (!output) throw new GatewayError('EMPTY_RESPONSE', 'Gateway returned an empty assistant answer', { metrics: partial() });
  return { output, usage, costUsd: cost ?? tariffCost(usage, tariff), ttftMs, latencyMs: elapsed(startedAt) };
}

async function callModel({ endpoint, key, model, prompt, settings, signal, emit, fetchImpl }) {
  cancellation(signal);
  const streaming = settings.stream !== false;
  const startedAt = performance.now();
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: streaming ? 'text/event-stream, application/json' : 'application/json' },
      body: JSON.stringify(makePayload(model.id, prompt, settings, streaming)),
      signal,
    });
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw new GatewayError('CANCELLED', 'Gateway request cancelled');
    throw new GatewayError('UPSTREAM_UNAVAILABLE', 'Gateway is unavailable');
  }
  if (response?.redirected) throw new GatewayError('UNEXPECTED_REDIRECT', 'Gateway returned an unexpected redirect');
  if (response?.url) {
    try {
      const returned = new URL(response.url);
      if (returned.origin !== endpoint.origin || returned.pathname !== endpoint.pathname) {
        throw new GatewayError('UNEXPECTED_REDIRECT', 'Gateway returned an unexpected redirect');
      }
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned an invalid URL');
    }
  }
  if (!response?.ok) throw new GatewayError('UPSTREAM_ERROR', `Gateway request failed (${response?.status || 'unknown'})`, { status: response?.status });
  const contentType = typeof response.headers?.get === 'function' ? response.headers.get('content-type')?.toLowerCase() : '';
  const jsonResponse = !streaming || contentType?.includes('application/json');
  return jsonResponse ? parseJsonResponse(response, emit, startedAt, model, model) : readSse(response, emit, startedAt, model, model, signal);
}

export function createGateway(env = process.env, fetchImpl = globalThis.fetch) {
  const models = readModels(env.SPECMARK_MODELS);
  const endpoint = endpointFrom(env);
  const key = typeof env.SPECMARK_GATEWAY_KEY === 'string' ? env.SPECMARK_GATEWAY_KEY.trim() : '';
  const configured = configuredFor(env, endpoint, models) && typeof fetchImpl === 'function';
  const byId = new Map(models.map((model) => [model.id, model]));
  const emitEvent = async (onEvent, event) => { if (typeof onEvent === 'function') await onEvent(event); };

  return {
    models,
    configured,
    async run({ modelId, prompt, settings = {}, signal, onEvent } = {}) {
      if (!configured) throw new GatewayError('NOT_CONFIGURED', 'Gateway is not configured');
      const selected = byId.get(modelId);
      if (!selected) throw new GatewayError('UNKNOWN_MODEL', 'Unknown model');
      const stepIds = selected.steps ?? [selected.id];
      const missing = stepIds.find((id) => !byId.has(id) || byId.get(id).steps);
      if (missing) throw new GatewayError('UNKNOWN_MODEL', 'Route contains an unknown model');
      let previousOutput = '';
      const totals = { inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 0, ttftMs: undefined, models: [] };
      for (let index = 0; index < stepIds.length; index += 1) {
        cancellation(signal);
        const model = byId.get(stepIds[index]);
        const stepPrompt = index === 0 ? String(prompt ?? '') : `${String(prompt ?? '')}\n\nDraft response:\n${previousOutput}\n\nReview the draft and provide the final answer.`;
        await emitEvent(onEvent, { type: 'agent.started', modelId: model.id, label: model.label, provider: model.provider, step: index + 1, totalSteps: stepIds.length });
        let result;
        try {
          result = await callModel({ endpoint, key, model, prompt: stepPrompt, settings, signal, emit: (event) => emitEvent(onEvent, event), fetchImpl });
        } catch (error) {
          if (error instanceof GatewayError) {
            error.metrics = error.metrics ? { ...totals, ...error.metrics, models: totals.models } : totals;
          }
          throw error;
        }
        previousOutput = result.output;
        totals.inputTokens = totals.inputTokens === null || result.usage.inputTokens === null
          ? null : totals.inputTokens + result.usage.inputTokens;
        totals.outputTokens = totals.outputTokens === null || result.usage.outputTokens === null
          ? null : totals.outputTokens + result.usage.outputTokens;
        totals.costUsd = totals.costUsd === null || result.costUsd === null || result.costUsd === undefined
          ? null : totals.costUsd + result.costUsd;
        totals.latencyMs += result.latencyMs;
        if (totals.ttftMs === undefined && result.ttftMs !== undefined) totals.ttftMs = result.ttftMs;
        totals.models.push({ id: model.id, label: model.label, provider: model.provider, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, costUsd: result.costUsd });
        await emitEvent(onEvent, { type: 'agent.completed', modelId: model.id, output: result.output, metrics: { ...result.usage, costUsd: result.costUsd, latencyMs: result.latencyMs, ttftMs: result.ttftMs } });
      }
      const metrics = { ...totals };
      await emitEvent(onEvent, { type: 'usage.recorded', ...metrics });
      return { output: previousOutput, metrics };
    },
  };
}

export { GatewayError };
export default createGateway;
