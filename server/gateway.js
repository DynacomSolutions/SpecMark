import { chat } from './providers/chat.js';
import { gemini } from './providers/gemini.js';
import { messages } from './providers/messages.js';
import { responses } from './providers/responses.js';
import { numberOrUndefined, text } from './providers/shared.js';

const protocols = new Map([
  ['chat-completions', chat],
  ['responses', responses],
  ['anthropic-messages', messages],
  ['gemini-generate-content', gemini],
]);
const safePath = /^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*\/?$/;
const modelName = /^[A-Za-z0-9_-][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._:-]*)*$/;
const credentialAlias = /^[A-Z][A-Z0-9_]*$/;

class GatewayError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
    Object.assign(this, details);
  }
}

function safeModel(entry) {
  if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) return null;
  const model = {
    id: entry.id,
    label: text(entry.label) ?? entry.id,
    provider: text(entry.provider) ?? 'gateway',
  };
  if (entry.steps !== undefined) {
    if (!Array.isArray(entry.steps) || entry.steps.length < 2
      || entry.steps.some(step => typeof step !== 'string' || !step.trim())) return null;
    model.steps = [...entry.steps];
  } else {
    for (const field of ['inputUsdPerMillion', 'outputUsdPerMillion']) {
      const value = numberOrUndefined(entry[field]);
      if (value !== undefined) model[field] = value;
    }
    if (Array.isArray(entry.efforts)) model.efforts = entry.efforts.filter(effort => text(effort));
  }
  return model;
}

function trustFrom(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
      && !raw.includes('\\') && safePath.test(url.pathname)) return url;
  } catch {
    // Invalid configuration disables live runs.
  }
  return null;
}

function bindingFor(env, trust, entry) {
  const adapter = protocols.get(entry.protocol ?? 'chat-completions');
  const model = entry.upstreamModel ?? entry.id;
  const route = entry.route ?? trust.pathname;
  if (!adapter || typeof model !== 'string' || !modelName.test(model)
    || typeof route !== 'string' || !safePath.test(route) || !route.startsWith('/')) return null;
  const base = route.replace(/\/$/, '');
  const version = base.split('/').at(-1);
  const appPrefixed = base !== `/${version}`;
  if (!adapter.versions.includes(version) || (entry.route !== undefined && !appPrefixed)) return null;
  if (adapter === gemini && !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(model)) return null;

  const alias = entry.credential;
  if (alias !== undefined && (typeof alias !== 'string' || !credentialAlias.test(alias))) return null;
  const variable = alias === undefined ? 'SPECMARK_GATEWAY_KEY' : `SPECMARK_GATEWAY_KEY_${alias}`;
  const key = Object.hasOwn(env, variable) && typeof env[variable] === 'string' ? env[variable].trim() : '';
  if (!/^[A-Za-z0-9._~+\/=-]+$/.test(key)) return null;
  return { adapter, model, base, key, entry, appPrefixed };
}

function readConfiguration(env) {
  const trust = trustFrom(env.SPECMARK_GATEWAY_URL);
  const project = env.SPECMARK_GATEWAY_PROJECT ?? env.AIS_PROJECT_HEADER_VALUE;
  const validProject = typeof project === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*){1,2}$/.test(project);
  const empty = { models: [], bindings: new Map(), trust: null };
  let entries;
  try { entries = JSON.parse(env.SPECMARK_MODELS ?? '[]'); } catch { return empty; }
  if (!Array.isArray(entries)) return empty;
  const models = entries.map(safeModel);
  if (models.some(model => !model) || new Set(models.map(model => model.id)).size !== models.length) return empty;
  const direct = new Set(models.filter(model => !model.steps).map(model => model.id));
  if (models.some(model => model.steps?.some(id => !direct.has(id)))) return empty;
  const bindings = new Map();
  if (trust && (project === undefined || validProject)) {
    for (const entry of entries.filter(model => direct.has(model.id))) {
      const binding = bindingFor(env, trust, entry);
      if (binding && (validProject || !binding.appPrefixed)) {
        bindings.set(entry.id, binding);
      }
    }
  }
  return { models, bindings, trust, project: validProject ? project : undefined };
}

function cancellation(signal) {
  if (signal?.aborted) throw new GatewayError('CANCELLED', 'Gateway request cancelled');
}

function settingsFor(settings, entry) {
  const effort = text(text(settings.effort)?.trim()) ?? text(entry.effort);
  const map = entry.effortMap;
  const mappedEffort = map && effort !== undefined && Object.hasOwn(map, effort) ? map[effort] : effort;
  const format = settings.responseFormat ?? (settings.json ? 'json_object' : undefined);
  return {
    temperature: entry.allowTemperature === false ? undefined : numberOrUndefined(settings.temperature ?? entry.temperature),
    maxTokens: entry.allowMaxTokens === false ? undefined : numberOrUndefined(settings.maxTokens ?? entry.maxTokens),
    effort: typeof mappedEffort === 'number' || typeof mappedEffort === 'string' ? mappedEffort : undefined,
    json: format === 'json_object' || format?.type === 'json_object',
    instructions: text(entry.instructions),
    reasoningSummaries: entry.reasoningSummaries === true,
  };
}

function elapsed(startedAt) {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function tariffCost({ inputTokens, outputTokens }, model) {
  const { inputUsdPerMillion: input, outputUsdPerMillion: output } = model;
  if (input === undefined || output === undefined || inputTokens === null || outputTokens === null) return null;
  return Number((((inputTokens * input) + (outputTokens * output)) / 1_000_000).toFixed(8));
}

function safeChunks(key, publish) {
  let pending = '';
  return {
    async add(value, final = false) {
      const cleaned = (pending + value).replaceAll(key, '[REDACTED]');
      let keep = final ? 0 : Math.min(cleaned.length, key.length - 1);
      while (keep && !cleaned.endsWith(key.slice(0, keep))) keep -= 1;
      pending = keep ? cleaned.slice(-keep) : '';
      const ready = keep ? cleaned.slice(0, -keep) : cleaned;
      if (ready) await publish(ready);
    },
  };
}

function collector({ model, key, emit, startedAt, streaming }) {
  let output = '';
  let seenOutput = false;
  let seenSummary = false;
  let ttftMs = null;
  let costUsd;
  const usage = { inputTokens: null, outputTokens: null };
  const tools = new Set();
  const metrics = () => ({
    ...usage, costUsd: costUsd ?? tariffCost(usage, model), ttftMs, latencyMs: elapsed(startedAt),
  });
  const answer = safeChunks(key, async value => {
    output += value;
    if (streaming) await emit({ type: 'output.delta', text: value, modelId: model.id });
  });
  const summary = safeChunks(key, value => emit({ type: 'reasoning.summary', text: value, modelId: model.id }));

  return {
    metrics,
    async apply(frame) {
      if (frame.usage) {
        const { inputTokens, outputTokens, costUsd: supplied } = frame.usage;
        usage.inputTokens = inputTokens ?? usage.inputTokens;
        usage.outputTokens = outputTokens ?? usage.outputTokens;
        costUsd = supplied ?? costUsd;
        await emit({ type: 'usage.recorded', ...usage, costUsd: metrics().costUsd, modelId: model.id });
      }
      if (frame.error) throw new GatewayError('UPSTREAM_ERROR', 'Gateway returned an error');
      if (text(frame.output) && (!frame.snapshot || !seenOutput)) {
        if (streaming && ttftMs === null) ttftMs = elapsed(startedAt);
        seenOutput = true;
        await answer.add(frame.output);
      }
      if (!frame.snapshot || !seenSummary) {
        for (const value of frame.summaries ?? []) {
          if (!text(value)) continue;
          seenSummary = true;
          await summary.add(value);
        }
      }
      for (const { name, id } of frame.tools ?? []) {
        if (!text(name) || (text(id) && tools.has(id))) continue;
        if (text(id)) tools.add(id);
        await emit({
          type: 'tool.called', tool: name.replaceAll(key, '[REDACTED]'),
          toolCallId: text(id)?.replaceAll(key, '[REDACTED]'), modelId: model.id,
        });
      }
    },
    async finish() {
      await answer.add('', true);
      await summary.add('', true);
      if (!output) throw new GatewayError('EMPTY_RESPONSE', 'Gateway returned an empty assistant answer');
      return { output, metrics: metrics() };
    },
  };
}

async function readSse(response, adapter, consume, signal) {
  if (!response.body || typeof response.body[Symbol.asyncIterator] !== 'function') {
    throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned no stream');
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let event;
  let data = [];
  let finished = false;
  async function dispatch() {
    if (!data.length) {
      event = undefined;
      return false;
    }
    const payload = data.join('\n');
    data = [];
    if (adapter.doneMarker && payload.trim() === '[DONE]') return true;
    let frame;
    try {
      frame = adapter.frame(JSON.parse(payload), event);
    } catch {
      throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned invalid stream data');
    }
    event = undefined;
    await consume(frame);
    cancellation(signal);
    finished ||= frame.finished === true;
    return frame.done === true;
  }
  async function consumeLine(line) {
    if (!line) return dispatch();
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'data') data.push(value);
    if (field === 'event') event = value;
    return false;
  }
  for await (const part of response.body) {
    cancellation(signal);
    buffer += decoder.decode(part, { stream: true });
    const lines = buffer.split(/\r\n|\n|\r(?!$)/);
    buffer = lines.pop() ?? '';
    for (const line of lines) if (await consumeLine(line)) return;
  }
  cancellation(signal);
  buffer += decoder.decode();
  if (buffer && await consumeLine(buffer.replace(/\r$/, ''))) return;
  if (await dispatch() || finished) return;
  throw new GatewayError('INCOMPLETE_STREAM', 'Gateway stream ended before completion');
}

function validateResponse(response, endpoint) {
  if (response?.redirected || (response?.status >= 300 && response.status < 400) || response?.type === 'opaqueredirect') {
    throw new GatewayError('UNEXPECTED_REDIRECT', 'Gateway returned an unexpected redirect');
  }
  if (response?.url) {
    let url;
    try { url = new URL(response.url); } catch {
      throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned an invalid URL');
    }
    if (url.href !== endpoint.href) throw new GatewayError('UNEXPECTED_REDIRECT', 'Gateway returned an unexpected redirect');
  }
  if (!response?.ok) {
    const status = Number.isInteger(response?.status) ? response.status : undefined;
    throw new GatewayError('UPSTREAM_ERROR', `Gateway request failed (${status ?? 'unknown'})`, { status });
  }
}

async function callModel({ trust, project, binding, model, prompt, settings, signal, emit, fetchImpl }) {
  cancellation(signal);
  const { adapter, key, base, entry } = binding;
  const stream = entry.streamOnly === true || settings.stream !== false;
  const requestSettings = settingsFor(settings, entry);
  if (adapter.needsMaxTokens && (!Number.isSafeInteger(requestSettings.maxTokens) || requestSettings.maxTokens <= 0)) {
    throw new GatewayError('INVALID_SETTINGS', 'This model requires a positive output token limit');
  }
  const endpoint = new URL(base + adapter.path(binding.model, stream), trust.origin);
  const startedAt = performance.now();
  let response;
  let result = collector({ model, key, emit, startedAt, streaming: stream });
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: stream ? 'text/event-stream, application/json' : 'application/json',
        ...(project && { 'x-ais-project': project }),
        ...adapter.headers,
      },
      body: JSON.stringify(adapter.payload(binding.model, prompt, requestSettings, stream)),
      signal,
    });
    cancellation(signal);
    validateResponse(response, endpoint);
    const contentType = response.headers?.get('content-type')?.toLowerCase();
    if (!stream || contentType?.includes('application/json')) {
      result = collector({ model, key, emit, startedAt, streaming: false });
      let frame;
      try { frame = adapter.json(await response.json()); } catch {
        throw new GatewayError('INVALID_UPSTREAM_RESPONSE', 'Gateway returned invalid JSON');
      }
      cancellation(signal);
      await result.apply(frame);
    } else {
      await readSse(response, adapter, result.apply, signal);
    }
    cancellation(signal);
    return await result.finish();
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') {
      error = new GatewayError('CANCELLED', 'Gateway request cancelled');
    } else if (!(error instanceof GatewayError)) {
      error = response ? new GatewayError('UPSTREAM_ERROR', 'Gateway response failed')
        : new GatewayError('UPSTREAM_UNAVAILABLE', 'Gateway is unavailable');
    }
    error.metrics = result.metrics();
    throw error;
  }
}

const sum = (total, value) => total === null || value === null ? null : total + value;
const unknownMetrics = { inputTokens: null, outputTokens: null, costUsd: null, ttftMs: null, latencyMs: null };

function addMetrics(totals, metrics) {
  for (const field of ['inputTokens', 'outputTokens', 'costUsd', 'latencyMs']) {
    totals[field] = sum(totals[field], metrics[field]);
  }
  totals.ttftMs ??= metrics.ttftMs;
}

export function createGateway(env = process.env, fetchImpl = globalThis.fetch) {
  const { models, bindings, trust, project } = readConfiguration(env);
  const configured = bindings.size > 0 && models.every(model => model.steps || bindings.has(model.id))
    && typeof fetchImpl === 'function';
  const byId = new Map(models.map(model => [model.id, model]));

  return {
    models: structuredClone(models),
    configured,
    async run({ modelId, prompt, settings = {}, signal, onEvent } = {}) {
      if (!configured) throw new GatewayError('NOT_CONFIGURED', 'Gateway is not configured');
      const selected = byId.get(modelId);
      if (!selected) throw new GatewayError('UNKNOWN_MODEL', 'Unknown model');
      const emit = typeof onEvent === 'function' ? onEvent : () => {};
      const stepIds = selected.steps ?? [selected.id];
      let output = '';
      const totals = { inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 0, ttftMs: null, models: [] };
      for (const [index, id] of stepIds.entries()) {
        const model = byId.get(id);
        const stepPrompt = index === 0 ? String(prompt ?? '') : `${String(prompt ?? '')}\n\nDraft response:\n${output}\n\nReview the draft and provide the final answer.`;
        let result;
        try {
          cancellation(signal);
          await emit({ type: 'agent.started', modelId: id, label: model.label, provider: model.provider, step: index + 1, totalSteps: stepIds.length });
          result = await callModel({ trust, project, binding: bindings.get(id), model, prompt: stepPrompt, settings, signal, emit, fetchImpl });
        } catch (error) {
          if (error instanceof GatewayError) {
            addMetrics(totals, error.metrics ?? unknownMetrics);
            error.metrics = totals;
          }
          throw error;
        }
        output = result.output;
        const { inputTokens, outputTokens, costUsd } = result.metrics;
        addMetrics(totals, result.metrics);
        totals.models.push({ id, label: model.label, provider: model.provider, inputTokens, outputTokens, costUsd });
        await emit({ type: 'agent.completed', modelId: id, output, metrics: result.metrics });
      }
      await emit({ type: 'usage.recorded', ...totals });
      return { output, metrics: totals };
    },
  };
}

export { GatewayError };
export default createGateway;
