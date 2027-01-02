import { createHash, randomUUID } from 'node:crypto';
import { createAdmissionPolicy } from './admission.js';
import { isTruncationStopReason } from './providers/shared.js';
import { decodeListCursor, MAX_LIST_LIMIT, terminalRunEvent } from './store.js';
import { endsWithProtectedName, hasIncompleteProtectedValue, redact, redactText } from './storage/redact.js';

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireInput(condition, message) {
  if (!condition) throw new RequestError(400, message);
}

function fields(value, allowed) {
  requireInput(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => allowed.includes(key)), 'Invalid or unsupported request fields.');
}

function validText(value) {
  return typeof value === 'string' && value.trim() && !value.includes('\0') && redactText(value) === value;
}

const settingFields = ['temperature', 'effort', 'mode', 'maxTokens', 'deadlineMs', 'timeoutMs', 'maxCostUsd'];
const timerMaximum = 2 ** 31 - 1;

function settingsFor(input) {
  fields(input, settingFields);
  const { temperature, effort, mode, maxTokens, deadlineMs, timeoutMs, maxCostUsd } = input;
  requireInput(temperature === undefined || (Number.isFinite(temperature) && temperature >= 0),
    'Temperature must be a non-negative number.');
  requireInput(mode === undefined || (validText(mode) && /^[A-Za-z][A-Za-z0-9_-]*$/.test(mode)), 'Select a valid model mode.');
  requireInput(effort === undefined || validText(effort), 'Effort must be a non-empty string.');
  requireInput(!/^ultra[\s_-]*code$/i.test(effort?.trim() ?? ''), 'UltraCode is a mode, not a reasoning effort.');
  requireInput(maxTokens === undefined || (Number.isSafeInteger(maxTokens) && maxTokens > 0),
    'The output token limit must be a positive integer.');
  requireInput([deadlineMs, timeoutMs].every(value => value === undefined
    || (Number.isInteger(value) && value > 0 && value <= timerMaximum)),
    'The deadline and timeout must be positive integer milliseconds.');
  requireInput(maxCostUsd === undefined || (Number.isFinite(maxCostUsd) && maxCostUsd > 0),
    'The cost limit must be a positive number in USD.');
  return { ...input };
}

function effectiveSettings(settings, modelId) {
  const { byModel, ...shared } = settings;
  return { ...shared, ...(byModel && Object.hasOwn(byModel, modelId) ? byModel[modelId] : {}) };
}

// Model IDs are data. Store the override keys as values so that a public
// model named "token" or "headers" survives the store's credential filter.
function snapshotForStore(run) {
  if (!run.settings?.byModel) return run;
  return { ...run, settings: { ...run.settings, byModel: Object.entries(run.settings.byModel) } };
}

function restoreSettings(run) {
  if (Array.isArray(run.settings?.byModel)) run.settings.byModel = Object.fromEntries(run.settings.byModel);
  return run;
}

function inputSettings(input, modelIds, models) {
  if (input === undefined) return {};
  fields(input, [...settingFields, 'byModel']);
  const { byModel, ...shared } = input;
  const settings = settingsFor(shared);
  if (byModel !== undefined) {
    fields(byModel, modelIds);
    settings.byModel = Object.fromEntries(Object.entries(byModel).map(([id, overrides]) =>
      [id, settingsFor(overrides)]));
  }
  const byId = new Map(models.map(model => [model.id, model]));
  for (const id of modelIds) {
    const applied = effectiveSettings(settings, id);
    const model = byId.get(id);
    if (applied.mode !== undefined) {
      requireInput(model.modes?.includes(applied.mode)
        && (!model.steps || model.steps.every(step => byId.get(step)?.modes?.includes(applied.mode))),
      'Select a mode supported by the model and every step of its route.');
    }
    const effort = applied.effort?.trim();
    if (effort === undefined) continue;
    const supported = model.efforts?.includes(effort) ?? (!model.steps
      || model.steps.some(step => byId.get(step).efforts?.includes(effort)));
    requireInput(supported, 'Select a supported reasoning effort for each model.');
  }
  return settings;
}

const tariffFields = ['inputUsdPerMillion', 'outputUsdPerMillion', 'cacheReadUsdPerMillion',
  'cacheWriteUsdPerMillion', 'reasoningUsdPerMillion'];

function publicModel(model) {
  const { id, label, provider, steps, efforts, modes } = model;
  const tariffs = Object.fromEntries(tariffFields.filter(field => Object.hasOwn(model, field))
    .map(field => [field, model[field]]));
  return { id, label, provider, steps, efforts, ...(modes && { modes }), ...tariffs };
}

function prepareRun(input, config, catalogue) {
  fields(input, ['scenarioId', 'scenarioVersion', 'modelIds', 'prompt', 'settings', 'anchorUtc', 'questionMode', 'partIds']);
  const { modelIds, scenarioId, scenarioVersion } = input;
  requireInput(Array.isArray(modelIds) && modelIds.length && new Set(modelIds).size === modelIds.length
    && modelIds.every(id => config.models.some(model => model.id === id)), 'Select distinct registered models.');
  const registered = catalogue.scenarios.find(s => s.id === scenarioId);
  requireInput(registered, 'Select a registered scenario.');
  const createdAt = new Date().toISOString();
  const anchor = input.anchorUtc === undefined ? createdAt : input.anchorUtc;
  requireInput(typeof anchor === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(anchor)
    && Number.isFinite(Date.parse(anchor)) && new Date(anchor).toISOString().slice(0, 19) === anchor.slice(0, 19),
    'Use an ISO timestamp in UTC for anchorUtc.');
  const anchorUtc = anchor;
  requireInput(input.questionMode === undefined || input.questionMode === 'auto' || input.questionMode === 'ask',
    'Question mode must be auto or ask.');
  const { partIds } = input;
  requireInput(partIds === undefined || (Array.isArray(partIds) && partIds.length > 0
    && new Set(partIds).size === partIds.length
    && [...partIds].every(id => registered.criteria.some(criterion => criterion.id === id))),
    'Select distinct criterion IDs from the registered scenario.');
  const scenario = catalogue.materializeScenario(scenarioId, anchorUtc, partIds);
  if (scenarioVersion !== undefined && (!['string', 'number'].includes(typeof scenarioVersion)
    || String(scenarioVersion) !== String(scenario.version))) {
    throw new RequestError(409, 'The scenario has changed. Reload the catalogue before running it.');
  }
  const prompt = input.prompt === undefined ? scenario.prompt : input.prompt;
  requireInput(validText(prompt), 'Supply a non-empty anonymised prompt without credentials.');
  const { id, version, title, criteria, weights, budgets, efficiencyWeights, gateCeiling } = scenario;
  const run = {
    id: randomUUID(), createdAt, anchorUtc, status: 'queued',
    scenario: {
      id, version, title, criteria: criteria.map(({ id, label }) => ({ id, label })),
      ...(scenario.reviewCriteria && {
        reviewCriteria: scenario.reviewCriteria.map(({ id, label, description }) => ({ id, label, description })),
      }),
      ...(scenario.partIds && { partIds: [...scenario.partIds] }),
      weights, budgets, efficiencyWeights, gateCeiling,
    },
    models: modelIds.map(id => config.models.find(model => model.id === id)),
    modelIds: [...modelIds], settings: inputSettings(input.settings, modelIds, config.models), prompt,
    ...(input.questionMode !== undefined && { questionMode: input.questionMode }),
    promptHash: createHash('sha256').update(prompt).digest('hex'),
    customPrompt: prompt !== scenario.prompt,
    lanes: modelIds.map(modelId => ({ modelId, status: 'queued', output: '', metrics: {}, evaluation: null })),
  };
  return { run, scenario };
}

function manualEvaluation(scenario) {
  return {
    score: null, scoreBasis: 'manual', gatePassed: null, dimensions: { quality: null, coverage: null, efficiency: null },
    checks: scenario.criteria.map(({ id, label }) => ({
      id, label, passed: null, evidence: 'The prompt was edited. This check needs human review.',
    })),
  };
}

const terminal = new Set(['completed', 'partial', 'failed', 'cancelled']);
const archiveOutcome = new Map([['archive.published', 'published'], ['archive.failed', 'failed']]);

function isLaneTruncated(lane) {
  if (lane?.truncated === true || lane?.metrics?.truncated === true) return true;
  const reason = lane?.stopReason ?? lane?.metrics?.stopReason ?? lane?.metrics?.models?.at(-1)?.stopReason ?? null;
  return typeof reason === 'string' && isTruncationStopReason(reason);
}

function isLaneRetryable(lane, { includeTruncated = true } = {}) {
  if (!lane) return false;
  if (lane.status === 'failed' || lane.status === 'cancelled') return true;
  return Boolean(includeTruncated && lane.status === 'completed' && isLaneTruncated(lane));
}

function resetLaneForRetry(target) {
  target.status = 'queued';
  target.output = '';
  target.metrics = {};
  target.evaluation = null;
  delete target.error;
  delete target.failure;
  delete target.truncated;
  delete target.stopReason;
  delete target.startedAt;
  delete target.finishedAt;
  delete target.reviewedScore;
  delete target.reviewSummary;
}

function reopenRunForRetry(target, occurredAt) {
  target.status = 'running';
  delete target.finishedAt;
  if (!target.startedAt) target.startedAt = occurredAt;
}
const byteLength = value => Buffer.byteLength(JSON.stringify(value));
const sensitiveLine = /\bBearer\s*$|\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|api[_ -]?key|(?:(?:access|refresh|session|bearer)[_ -]?)token|session[_ -]?id|(?:client[_ -]?)?secret|password|passwd)["']?[ \t]*[:=]/i;
const sensitivePartialLine = /-----BEGIN|\bBearer\b|\b(?:https?|postgres(?:ql)?):\/\/|\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|eyJ)/i;
const foldableHeaderLine = /^[ \t]*(?:authorization|proxy-(?:authorization|authenticate|connection)|cookie|set-cookie|x-(?!axis[ \t]*:)[\w-]+)[ \t]*:/i;
const trailingBearer = /\bBearer\s*$/i;
const privateKeyStart = /-----BEGIN [^\r\n-]*PRIVATE KEY-----/gi;
const privateKeyEnd = /-----END [^\r\n-]*PRIVATE KEY-----/gi;
const sensitiveQuotedStart = /\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrftoken|x-jfrog-art-api|(?:api[_ -]?key|(?:access|refresh|session|bearer)[_ -]?token|session[_ -]?id|(?:client[_ -]?)?secret|password|passwd|token))["']?[ \t]*[:=][ \t]*(['"])/gi;
const STREAM_GUARD_MIN = 32;
const STREAM_PARTIAL_FLUSH_MIN = 48;
const failureKinds = new Set(['cancelled', 'timeout', 'invalid_request', 'budget_exhausted', 'not_configured',
  'upstream_unavailable', 'upstream_error', 'rate_limited']);
const metricNumbers = ['inputTokens', 'outputTokens', 'uncachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens',
  'reasoningTokens', 'costUsd', 'knownCostUsd', 'latencyMs', 'ttftMs', 'resourceUnits', 'step', 'attempt'];
const metricText = ['id', 'label', 'provider', 'costBasis', 'requestedModel', 'forwardedModel', 'responseModel',
  'modelSource', 'outcome', 'appliedMode', 'requestedMode', 'requestedServiceTier', 'responseServiceTier',
  'requestedSpeed', 'responseSpeed', 'stopReason'];

function selectFields(source, names, accepts) {
  return Object.fromEntries(names.filter(name => Object.hasOwn(source, name) && accepts(source[name]))
    .map(name => [name, source[name]]));
}

function modelMetrics(source) {
  return {
    ...selectFields(source, metricNumbers, value => value === null || Number.isFinite(value)),
    ...selectFields(source, metricText, value => value === null || typeof value === 'string'),
    ...selectFields(source, ['partialUsage', 'appliedEffort', 'truncated'], value =>
      value === null || ['boolean', 'string', 'number'].includes(typeof value)),
    ...(source.effectiveSettings && { effectiveSettings: selectFields(source.effectiveSettings,
      [...settingFields, 'requestedEffort', 'requestedMode', 'stream', 'json', 'reasoningSummaries', 'serviceTier', 'speed'],
      value => value === null || ['boolean', 'string', 'number'].includes(typeof value)) }),
  };
}

function gatewayMetrics(source = {}) {
  if (!source || typeof source !== 'object') return {};
  return {
    ...modelMetrics(source),
    ...(Array.isArray(source.models) && { models: source.models.filter(model => model && typeof model === 'object').map(modelMetrics) }),
    ...(Array.isArray(source.attempts) && { attempts: source.attempts.filter(attempt => attempt && typeof attempt === 'object').map(modelMetrics) }),
    ...(source.failedStep && typeof source.failedStep === 'object' && { failedStep: modelMetrics(source.failedStep) }),
  };
}

function gatewayFailure(error) {
  if (!failureKinds.has(error.failureKind)) return null;
  const { failureKind, status, retryAfterMs, retryable, timeoutScope, stopReason } = error;
  return {
    failureKind,
    ...(Number.isInteger(status) && status >= 100 && status <= 599 && { status }),
    ...(retryAfterMs === null || Number.isSafeInteger(retryAfterMs) && retryAfterMs >= 0 ? { retryAfterMs } : {}),
    ...(typeof retryable === 'boolean' && { retryable }),
    ...(['step', 'route'].includes(timeoutScope) && { timeoutScope }),
    ...(['max_tokens', 'max_output_tokens', 'incomplete', 'length', 'MAX_TOKENS', 'end_turn', 'stop_sequence', 'tool_use', 'STOP', 'stop'].includes(stopReason) && { stopReason }),
  };
}

export function gatewayFailureMessage(error) {
  if (error?.name !== 'GatewayError') return 'The model request failed.';
  const status = Number.isInteger(error.status) && error.status >= 100 && error.status <= 599 ? error.status : null;
  if (error.failureKind === 'rate_limited' || status === 429) {
    return 'Rate limited by upstream provider (HTTP 429).';
  }
  if (error.code === 'MAX_TOKENS_EXHAUSTED' || (error.code === 'EMPTY_RESPONSE' && error.stopReason === 'max_tokens')) {
    return error.thinkingExhausted !== false
      ? 'Model exhausted max_tokens during thinking before emitting text.'
      : 'Model exhausted max_tokens before emitting text.';
  }
  if (error.code === 'EMPTY_RESPONSE') {
    return 'Model returned an empty response.';
  }
  if (error.failureKind === 'timeout' || error.code === 'TIMEOUT') {
    if (error.timeoutScope === 'route') return 'The route timed out before finishing.';
    return status ? `Upstream provider timed out (HTTP ${status}).` : 'The model request timed out.';
  }
  if (error.failureKind === 'budget_exhausted' || error.code === 'BUDGET_EXCEEDED') {
    return 'The cost budget was reached.';
  }
  if (error.failureKind === 'upstream_unavailable' || error.code === 'UPSTREAM_UNAVAILABLE') {
    return 'The upstream provider is unavailable.';
  }
  if (error.code === 'INCOMPLETE_STREAM') {
    return 'The model stream ended before completion.';
  }
  if (error.code === 'INVALID_UPSTREAM_RESPONSE') {
    return 'The upstream provider returned an invalid response.';
  }
  if (error.failureKind === 'invalid_request' && status) {
    return `Upstream provider rejected the request (HTTP ${status}).`;
  }
  if (status) {
    return `Upstream provider returned HTTP ${status}.`;
  }
  return 'The model request failed.';
}

function credentialProtection(env) {
  const keys = [...new Set(Object.entries(env)
    .filter(([name, value]) => /^SPECMARK_GATEWAY_KEY(?:_[A-Z][A-Z0-9_]*)?$/.test(name)
      && typeof value === 'string' && value.trim())
    .map(([, value]) => value.trim()))].sort((a, b) => b.length - a.length);
  const escaped = keys.map(key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = keys.length ? new RegExp(escaped.join('|'), 'g') : null;
  const replaceKeys = text => pattern ? text.replace(pattern, '[REDACTED]') : text;
  function replaceTree(value) {
    if (typeof value === 'string') return replaceKeys(value);
    if (Array.isArray(value)) return value.map(replaceTree);
    if (value === null || typeof value !== 'object' || value instanceof Date) return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [replaceKeys(key), replaceTree(entry)]));
  }
  return {
    safe: value => redact(replaceTree(value)),
    safeText: text => redactText(replaceKeys(text)),
    multilineKey: keys.some(key => /[\r\n]/.test(key)),
    maxKeyLength: keys.length ? keys[0].length : 0,
  };
}

function hasUnclosedPrivateKey(text) {
  let lastStart = -1;
  for (const match of text.matchAll(privateKeyStart)) lastStart = match.index;
  if (lastStart < 0) return false;
  privateKeyEnd.lastIndex = lastStart;
  return !privateKeyEnd.test(text);
}

function endsWithFoldableHeader(text) {
  const trimmed = text.replace(/\r?\n$/, '');
  const lines = trimmed.split(/\r?\n/);
  let i = lines.length - 1;
  while (i >= 0 && /^[ \t]+\S/.test(lines[i])) i--;
  return i >= 0 && foldableHeaderLine.test(lines[i]);
}

function hasUnclosedSensitiveQuote(text) {
  sensitiveQuotedStart.lastIndex = 0;
  for (let match; (match = sensitiveQuotedStart.exec(text));) {
    const quote = match[1];
    let closed = false;
    for (let i = sensitiveQuotedStart.lastIndex; i < text.length; i++) {
      if (text[i] === '\\') { i++; continue; }
      if (text[i] === quote) {
        closed = true;
        sensitiveQuotedStart.lastIndex = i + 1;
        break;
      }
    }
    if (!closed) return true;
  }
  return false;
}

function needsMoreLines(lines, tail) {
  if (hasUnclosedPrivateKey(lines)) return true;
  if (hasUnclosedSensitiveQuote(lines)) return true;
  if (hasIncompleteProtectedValue(lines) || endsWithProtectedName(lines)) return true;
  if (trailingBearer.test(lines)) return true;
  if (endsWithFoldableHeader(lines) && (!tail || /^[ \t]/.test(tail))) return true;
  return false;
}

function partialFlushIndex(text, guard) {
  if (text.length < STREAM_PARTIAL_FLUSH_MIN) return 0;
  const maxCut = text.length - guard;
  if (maxCut <= 0) return 0;
  const searchFloor = Math.max(0, maxCut - 24);
  for (let i = maxCut - 1; i >= searchFloor; i--) {
    if (/[\s.,;!?)\]}:>]/.test(text[i])) return i + 1;
  }
  return maxCut;
}

// A bearer token, a folded header, a private key or a multiline JSON value can
// span gateway chunks. Hold only the incomplete sensitive construct until it
// completes, redact it with safeText, and resume normal live streaming.
export function safeStream(publish, safeText, multilineKey, maxKeyLength = 0) {
  const pending = new Map();
  const guard = Math.max(STREAM_GUARD_MIN, maxKeyLength);
  async function flush() {
    for (const { event, text } of pending.values()) {
      if (text) await publish({ ...event, text: safeText(text) });
    }
    pending.clear();
  }
  async function accept(event) {
    if (event.type === 'agent.started' || event.type === 'agent.completed') await flush();
    if (event.type !== 'output.delta' && event.type !== 'reasoning.summary') {
      return publish(event);
    }
    if (typeof event.text !== 'string') return;
    const state = pending.get(event.type) ?? {
      event: { type: event.type, modelId: event.modelId }, text: '',
    };
    pending.set(event.type, state);
    state.text += event.text;
    if (multilineKey) return;

    const newline = state.text.lastIndexOf('\n');
    if (newline >= 0) {
      const end = newline + 1;
      const lines = state.text.slice(0, end);
      const tail = state.text.slice(end);
      if (!needsMoreLines(lines, tail)) {
        const cleaned = safeText(lines);
        if (cleaned) await publish({ ...state.event, text: cleaned });
        state.text = tail;
      } else {
        return;
      }
    }

    const tail = state.text;
    if (!tail) return;
    if (hasUnclosedPrivateKey(tail) || hasIncompleteProtectedValue(tail)
      || sensitiveLine.test(tail) || sensitivePartialLine.test(tail)
      || safeText(tail) !== tail) {
      return;
    }
    const cut = partialFlushIndex(tail, guard);
    if (cut > 0) {
      const chunk = tail.slice(0, cut);
      await publish({ ...state.event, text: safeText(chunk) });
      state.text = tail.slice(cut);
    }
  }
  return { accept, flush };
}

function criterionScore(ratings, criteria) {
  const ids = criteria.map(criterion => criterion.id);
  fields(ratings, ids);
  requireInput(ids.length && Object.keys(ratings).length === ids.length && ids.every(id =>
    Object.hasOwn(ratings, id) && Number.isInteger(ratings[id]) && ratings[id] >= 1 && ratings[id] <= 5),
  'Rate every criterion from 1 to 5 using its recorded ID.');
  return ids.reduce((sum, id) => sum + ratings[id] - 1, 0) * 25 / ids.length;
}

function reviewCriteriaFor(run) {
  return run.scenario?.reviewCriteria ?? run.scenario?.criteria ?? [];
}

function reviewNotes(notes, criteria, safeText) {
  if (notes === undefined) return undefined;
  requireInput(notes && typeof notes === 'object' && !Array.isArray(notes),
    'Criterion notes must be an object keyed by recorded criterion ID.');
  const ids = new Set(criteria.map(criterion => criterion.id));
  requireInput(Object.keys(notes).every(id => ids.has(id)), 'Criterion notes must use recorded criterion IDs.');
  const cleaned = {};
  for (const [id, value] of Object.entries(notes)) {
    requireInput(validText(value), 'Criterion notes must be non-empty text.');
    const note = value.trim();
    requireInput(safeText(note) === note, 'Criterion notes must not contain credentials.');
    cleaned[id] = note;
  }
  return cleaned;
}

function reviewSummary(scores) {
  const sorted = [...scores.values()].sort((a, b) => a - b);
  const count = sorted.length;
  const middle = Math.floor(count / 2);
  const median = count % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  return { median, spread: sorted.at(-1) - sorted[0], reviewerCount: count };
}

function projectQuestions(run, now) {
  const pending = new Map();
  const states = new Map(run.lanes.map(lane => [lane.modelId, { status: 'queued', waiting: 0, wait: 0 }]));
  let previous;
  let runWait = 0;
  function advance(at) {
    const elapsed = previous === undefined ? 0 : Math.max(0, at - previous);
    previous = previous === undefined ? at : Math.max(previous, at);
    let blocked = false;
    let available = false;
    for (const lane of states.values()) {
      if (lane.status === 'running' && lane.waiting) {
        lane.wait += elapsed;
        blocked = true;
      } else if (lane.status === 'running' || lane.status === 'queued') {
        available = true;
      }
    }
    if (blocked && !available) runWait += elapsed;
  }
  for (const event of run.events) {
    const { type, laneId, questionId, modelId, step, text, scope, blocking, occurredAt } = event;
    const lane = states.get(laneId);
    if (!lane) continue;
    const at = Date.parse(occurredAt);
    if (type === 'lane.retried') {
      advance(at);
      lane.status = 'queued';
    } else if (type === 'lane.started') {
      advance(at);
      lane.status = 'running';
    } else if (['lane.completed', 'lane.failed', 'lane.cancelled'].includes(type)) {
      advance(at);
      lane.status = 'finished';
    } else if (type === 'question.asked' && !event.reused) {
      advance(at);
      pending.set(questionId, { id: questionId, laneId, modelId, step, text, scope, askedAt: occurredAt, blocking });
      lane.waiting++;
    } else if (['question.answered', 'question.cancelled'].includes(type) && pending.has(questionId)) {
      advance(at);
      pending.delete(questionId);
      lane.waiting--;
    }
  }
  advance(run.finishedAt ? Date.parse(run.finishedAt) : now);
  run.pendingQuestions = terminal.has(run.status) ? [] : [...pending.values()];
  run.humanWaitMs = runWait;
  setTiming(run, runWait, now);
  for (const lane of run.lanes) setTiming(lane, states.get(lane.modelId).wait, now);
}

function setTiming(record, wait, now) {
  const start = Date.parse(record.startedAt);
  const end = record.finishedAt ? Date.parse(record.finishedAt) : now;
  record.wallMs = Number.isFinite(start) ? Math.max(0, end - start) : 0;
  record.humanWaitMs = Math.min(record.wallMs, wait);
  record.activeMs = record.wallMs - record.humanWaitMs;
}

// Read the ordered log for unfinished output and human reviews. The immutable
// automated evaluation stays available even after several reviewers score a lane.
function projectRun(run, archiveEnabled, now) {
  const lanes = new Map(run.lanes.map(lane => [lane.modelId, lane]));
  const streaming = new Map();
  const ratingsByLane = new Map();
  const lastRunRetryIdx = run.events.findLastIndex(event => event.type === 'run.retried');
  run.reviews = [];
  if (archiveEnabled && terminal.has(run.status)) run.archive = { status: 'pending' };
  for (let index = 0; index < run.events.length; index++) {
    const event = run.events[index];
    const outcome = archiveOutcome.get(event.type);
    if (outcome && index > lastRunRetryIdx && run.archive?.status !== 'published') run.archive = { status: outcome };
    const lane = lanes.get(event.laneId);
    if (!lane) continue;
    if (event.type === 'lane.retried') {
      ratingsByLane.delete(lane);
      delete lane.reviewedScore;
      delete lane.reviewSummary;
      if (lane.status === 'running') {
        streaming.set(lane, '');
        lane.metrics = {};
      }
      continue;
    }
    if (event.type === 'review.recorded') {
      const { laneId: modelId, score, reason, reviewer, sequence, occurredAt, ratings, blind, notes } = event;
      const previousScore = lane.reviewedScore ?? lane.evaluation?.score ?? null;
      const review = { modelId, score, ...(reason !== undefined && { reason }), reviewer, previousScore, sequence, occurredAt };
      if (ratings && (blind === true || (blind === false && run.scenario.reviewCriteria?.length))) {
        Object.assign(review, { ratings, blind, ...(notes && { notes }) });
        const scores = ratingsByLane.get(lane) ?? new Map();
        scores.set(reviewer.trim().toLowerCase(), score);
        ratingsByLane.set(lane, scores);
        lane.reviewSummary = reviewSummary(scores);
      }
      lane.reviewedScore = lane.reviewSummary?.median ?? score;
      run.reviews.push(review);
    }
    if (lane.status !== 'running') continue;
    if (event.type === 'agent.started') streaming.set(lane, '');
    if (event.type === 'output.delta') streaming.set(lane, (streaming.get(lane) ?? '') + event.text);
    if (event.type === 'agent.completed') streaming.set(lane, event.output);
    if (event.type === 'usage.recorded') lane.metrics = gatewayMetrics(event);
  }
  for (const [lane, output] of streaming) lane.output = output;
  projectQuestions(run, now);
  return run;
}

export function createRunner({ gateway, store, catalogue, startTelemetry, env, archiveRun, now = Date.now }) {
  const jobs = new Map();
  const retryingRuns = new Set();
  const retryingLanes = new Set();
  const subscribers = new Map();
  const pendingAdmissions = new Set();
  const archiveWrites = new Map();
  const runs = { completed: 0, partial: 0, failed: 0, cancelled: 0 };
  const lanes = { completed: 0, failed: 0, cancelled: 0 };
  let draining = false;
  let settlementUncertain = false;
  function notifySubscribers(runId, event) {
    const listeners = subscribers.get(runId);
    if (!listeners?.size) return;
    for (const listener of [...listeners]) {
      try { listener(event); } catch { /* ignore subscriber errors */ }
    }
  }

  function subscribe(runId, listener) {
    let listeners = subscribers.get(runId);
    if (!listeners) {
      listeners = new Set();
      subscribers.set(runId, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) subscribers.delete(runId);
    };
  }
  const { safe, safeText, multilineKey, maxKeyLength } = credentialProtection(env);
  const admission = createAdmissionPolicy(env, safeText);
  function buildConfig() {
    const registered = gateway.models.map(publicModel);
    const models = registered.filter(model =>
      [model.id, model.label, model.provider, ...(model.steps ?? []), ...(model.efforts ?? []), ...(model.modes ?? [])]
        .every(value => validText(value) && safeText(value) === value)
      && tariffFields.every(field => model[field] === undefined || Number.isFinite(model[field])))
      .map(model => structuredClone(model));
    const direct = new Set(models.filter(model => !model.steps).map(model => model.id));
    const configured = Boolean(gateway.configured && registered.length === models.length && direct.size && models.every(model =>
      validText(model.id) && (!model.steps || model.steps.every(id => direct.has(id))))
      && new Set(models.map(model => model.id)).size === models.length);
    return { configured, models, ...(admission.releaseId && { releaseId: admission.releaseId }) };
  }
  let config = buildConfig();

  async function refreshModels({ force = true } = {}) {
    if (typeof gateway.refreshModels === 'function') {
      await gateway.refreshModels({ force });
      config = buildConfig();
    }
    return structuredClone(config);
  }

  async function getConfig() {
    if (typeof gateway.ensureModels === 'function') {
      await gateway.ensureModels();
      config = buildConfig();
    }
    return structuredClone(config);
  }

  function requireAdmission() {
    if (draining) throw new RequestError(503, 'This server is draining.');
    if (admission.read()?.admission !== 'open') {
      throw new RequestError(503, 'This release is closed to new work.');
    }
  }

  async function get(id) {
    const run = await store.get(id);
    if (!run) throw new RequestError(404, 'Run not found.');
    return projectRun(restoreSettings(safe(run)), Boolean(archiveRun), now());
  }

  function publishArchive(id) {
    if (archiveWrites.has(id)) return archiveWrites.get(id);
    const write = Promise.resolve().then(async () => {
      const saved = await store.get(id);
      if (!saved) throw new RequestError(404, 'Run not found.');
      const run = safe(saved);
      if (!terminal.has(run.status)) throw new RequestError(409, 'Only finished runs can be archived.');
      let lastRunRetryIdx = -1;
      for (let i = run.events.length - 1; i >= 0; i--) {
        if (run.events[i]?.type === 'run.retried') { lastRunRetryIdx = i; break; }
      }
      const archiveScope = lastRunRetryIdx >= 0 ? run.events.slice(lastRunRetryIdx + 1) : run.events;
      if (archiveScope.some(event => event.type === 'archive.published')) return { status: 'published' };
      run.events = run.events.filter(event => !archiveOutcome.has(event.type) && event.type !== 'review.recorded');
      projectQuestions(run, now());
      let status = 'published';
      try {
        await archiveRun(run);
      } catch {
        status = 'failed';
        console.error('Unable to archive the run.');
      }
      try {
        await store.append(id, { type: 'archive.' + status });
      } catch (error) {
        settlementUncertain = true;
        throw error;
      }
      return { status };
    }).finally(() => archiveWrites.delete(id));
    archiveWrites.set(id, write);
    return write;
  }

  async function retryArchive(id) {
    requireAdmission();
    if (!archiveRun) throw new RequestError(503, 'Run archiving is disabled.');
    return publishArchive(id);
  }

  // Serialise only this run's journal writes. Gateway requests and other runs
  // remain independent. Persist snapshots at transitions, never per token.
  async function append(job, event) {
    const saved = await store.append(job.run.id, safe(event));
    job.eventBytes += byteLength(saved);
    notifySubscribers(job.run.id, saved);
    return saved;
  }

  const terminalLaneEvent = type => /^lane\.(?:completed|failed|cancelled)$/.test(type);
  const matchesOutcome = (event, kind, state) => event.type === kind + '.' + state.status
    && typeof event.occurredAt === 'string' && event.occurredAt === state.finishedAt;

  function rejectedByConstraint(error) {
    // Both backends roll back on a database constraint rejection.
    // SQLite stores the primary result code in the low byte of the extended code.
    const sqliteConstraint = 19;
    return (error?.code === 'ERR_SQLITE_ERROR' && (error.errcode & 0xff) === sqliteConstraint)
      || (error?.severity === 'ERROR' && /^23\d{3}$/.test(error.code));
  }

  function reconcileSnapshot(job, saved) {
    const { run, pendingLaneOutcome } = job;
    if (saved?.id !== run.id) throw new Error('Missing run during write recovery');
    const lastRunRetryIdx = saved.events.findLastIndex(event => event.type === 'run.retried');
    const recentRunEvents = lastRunRetryIdx >= 0 ? saved.events.slice(lastRunRetryIdx + 1) : saved.events;
    const outcomes = recentRunEvents.filter(event => terminalRunEvent(event.type));
    const [outcome] = outcomes;
    if (outcomes.length > 1 || Boolean(outcome) !== terminal.has(saved.status)
      || (outcome && !matchesOutcome(outcome, 'run', saved))
      || (terminal.has(run.status) && (run.status !== saved.status || run.finishedAt !== saved.finishedAt))) {
      throw new Error('Inconsistent terminal run snapshot and journal');
    }

    const savedLanes = new Map(saved.lanes.map(lane => [lane.modelId, lane]));
    const lastLaneRetrySeq = new Map();
    for (const event of saved.events) {
      if (event.type === 'lane.retried') lastLaneRetrySeq.set(event.laneId, event.sequence);
    }
    const laneOutcomes = new Map();
    for (const event of saved.events) {
      if (!terminalLaneEvent(event.type)) continue;
      if (event.sequence <= (lastLaneRetrySeq.get(event.laneId) ?? 0)) continue;
      const lane = savedLanes.get(event.laneId);
      if (!lane || laneOutcomes.has(event.laneId) || !matchesOutcome(event, 'lane', lane)
        || (lane.status === 'completed' && !lane.evaluation)) {
        throw new Error('Inconsistent terminal lane snapshot and journal');
      }
      laneOutcomes.set(event.laneId, event);
    }
    if (savedLanes.size !== run.lanes.length || savedLanes.size !== saved.lanes.length) {
      throw new Error('Inconsistent run lanes during write recovery');
    }
    for (const lane of run.lanes) {
      const durable = savedLanes.get(lane.modelId);
      // Run recovery can mark an unfinished lane failed without a lane event.
      const failedWithRun = outcome?.type === 'run.failed' && durable?.status === 'failed' && !durable.finishedAt;
      if (!durable || (terminal.has(durable.status) && !laneOutcomes.has(lane.modelId) && !failedWithRun)
        || (terminal.has(lane.status) && (lane.status !== durable.status || lane.finishedAt !== durable.finishedAt))) {
        throw new Error('Inconsistent run lanes during write recovery');
      }
    }
    const confirmed = pendingLaneOutcome && laneOutcomes.get(pendingLaneOutcome.laneId);
    if (pendingLaneOutcome) {
      // A read that omits a reserved event can race the original commit.
      if (!confirmed || confirmed.type !== pendingLaneOutcome.type
        || (pendingLaneOutcome.sequence !== undefined && confirmed.sequence !== pendingLaneOutcome.sequence)
        || (pendingLaneOutcome.occurredAt !== undefined && confirmed.occurredAt !== pendingLaneOutcome.occurredAt)) {
        throw new Error('Unable to confirm the pending lane outcome');
      }
    }

    // Other lanes can still hold live output and metrics that are ahead of storage.
    for (const lane of run.lanes) {
      if (outcome || laneOutcomes.has(lane.modelId)) Object.assign(lane, savedLanes.get(lane.modelId));
    }
    run.status = saved.status;
    run.startedAt = saved.startedAt;
    run.finishedAt = saved.finishedAt;
    if (confirmed && pendingLaneOutcome.countBytes) job.eventBytes += byteLength(confirmed);
    job.pendingLaneOutcome = undefined;
    return confirmed;
  }

  async function reconcileWrite(job) {
    try {
      return reconcileSnapshot(job, await store.get(job.run.id));
    } catch (error) {
      settlementUncertain = true;
      throw error;
    }
  }

  function enqueue(job, operation, recovering = false) {
    const write = job.writes.then(async () => {
      if (job.writeFailed || recovering) {
        await reconcileWrite(job);
        job.writeFailed = false;
      }
      return operation();
    });
    job.writes = write.catch(() => { job.writeFailed = true; });
    return write;
  }

  function record(job, event, update, recovering = false) {
    return enqueue(job, async () => {
      const { run } = job;
      const laneTerminal = terminalLaneEvent(event.type);
      if ((terminalRunEvent(event.type) && terminal.has(run.status))
        || (laneTerminal && run.lanes.some(lane => lane.modelId === event.laneId && terminal.has(lane.status)))) {
        return undefined;
      }
      if (!update) return append(job, event);
      let reserved;
      const snapshot = saved => {
        const draft = structuredClone(run);
        update(saved, draft);
        const state = safe(snapshotForStore(draft));
        reserved = saved;
        return state;
      };
      let saved;
      const atomic = typeof store.transition === 'function';
      try {
        if (atomic) {
          saved = await store.transition(run.id, safe(event), snapshot);
          job.eventBytes += byteLength(saved);
          notifySubscribers(run.id, saved);
        } else {
          // Injected stores can use the original append and save interface.
          saved = await append(job, event);
          await store.save(snapshot(saved));
        }
      } catch (error) {
        if (laneTerminal && (!atomic || (reserved && !rejectedByConstraint(error)))) {
          job.pendingLaneOutcome = {
            type: event.type, laneId: event.laneId, sequence: reserved?.sequence,
            occurredAt: reserved?.occurredAt, countBytes: !saved,
          };
          // Try to confirm the lane while this write still owns the queue.
          return reconcileWrite(job);
        }
        if (terminalRunEvent(event.type)) settlementUncertain = true;
        throw error;
      }
      // Apply the committed fields without replacing lanes held by active work.
      update(saved, run);
      return saved;
    }, recovering);
  }

  function questionEvent(type, question, extra = {}) {
    const { id: questionId, laneId, modelId, step, text, scope, blocking } = question;
    return { type, questionId, laneId, modelId, step, text, scope, blocking, ...extra };
  }

  function questionKey(text) {
    return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim().replace(/[.?!\s]+$/u, '') || text;
  }

  function questionContext(job, laneId) {
    const waiting = new Set([...job.questions.values()].map(({ question }) => question.laneId));
    const concurrentLaneIds = job.run.lanes.filter(lane => lane.modelId !== laneId
      && ['queued', 'running'].includes(lane.status) && !waiting.has(lane.modelId)).map(lane => lane.modelId);
    return { concurrentLaneIds, runBlocked: concurrentLaneIds.length === 0 };
  }

  async function askQuestion(job, lane, details) {
    const { signal } = job.controller;
    if (draining && !signal.aborted) job.controller.abort();
    signal.throwIfAborted();
    const { text, modelId, step } = details;
    const model = job.run.models.find(model => model.id === lane.modelId);
    const steps = model.steps ?? [model.id];
    if (typeof text !== 'string' || !text.trim() || text.includes('\0')
      || !Number.isInteger(step) || step < 1 || steps[step - 1] !== modelId) {
      throw new Error('Invalid gateway question.');
    }
    const question = {
      id: randomUUID(), laneId: lane.modelId, modelId, step, text: safeText(text.trim()),
      scope: step === 1 ? 'main' : 'subagent', blocking: true,
    };
    const key = questionKey(question.text);
    const waiter = { question, key, ...Promise.withResolvers() };
    // Register the waiter and journal the question in the same local queue used
    // to apply commands. A concurrent answer can only see a registered question.
    const registered = await enqueue(job, async () => {
      if (signal.aborted || draining) return false;
      const prior = job.answers.get(key);
      const context = questionContext(job, lane.modelId);
      if (prior !== undefined) {
        await append(job, questionEvent('question.asked', question, { ...context, runBlocked: false, reused: true }));
        await append(job, questionEvent('question.answered', question, { answer: prior, reused: true }));
        waiter.resolve(prior);
      } else {
        job.questions.set(question.id, waiter);
        try {
          await append(job, questionEvent('question.asked', question, context));
        } catch (error) {
          job.questions.delete(question.id);
          throw error;
        }
      }
      return true;
    });
    if (!registered) {
      job.controller.abort();
      signal.throwIfAborted();
    }
    return waiter.promise;
  }

  async function cancelQuestions(job) {
    for (const [id, waiter] of job.questions) {
      try {
        await append(job, questionEvent('question.cancelled', waiter.question));
      } catch {
        job.writeFailed = true;
      } finally {
        job.questions.delete(id);
        waiter.reject(job.controller.signal.reason);
      }
    }
  }

  async function applyCommand(job, command) {
    const { commandId, questionId, answer } = command;
    if (command.type === 'run.cancel_requested') {
      if (!terminal.has(job.run.status) && !job.controller.signal.aborted) job.controller.abort();
      await cancelQuestions(job);
      return;
    }
    const waiter = job.questions.get(questionId);
    if (!waiter || job.controller.signal.aborted) return;
    job.answers.set(waiter.key, answer);
    for (const [id, entry] of job.questions) {
      if (entry.key !== waiter.key) continue;
      await append(job, questionEvent('question.answered', entry.question, {
        answer, commandId, ...(id !== questionId && { reused: true }),
      }));
      job.questions.delete(id);
      entry.resolve(answer);
    }
  }

  // Requests routed to another instance write commands only. The owner reads
  // them in journal order and is the sole writer of decisions and snapshots.
  function syncCommands(job) {
    if (job.sync) return job.sync;
    job.sync = (async () => {
      const saved = await store.get(job.run.id);
      for (const event of saved.events) {
        if (event.sequence <= job.commandCursor) continue;
        if (['question.answer_submitted', 'run.cancel_requested'].includes(event.type)) {
          await enqueue(job, () => applyCommand(job, event));
        }
        job.commandCursor = event.sequence;
      }
    })().finally(() => { job.sync = null; });
    return job.sync;
  }

  async function answer(id, input) {
    fields(input, ['questionId', 'answer']);
    requireInput(validText(input.questionId), 'Specify a question ID.');
    requireInput(validText(input.answer) && safeText(input.answer) === input.answer,
      'Supply a non-empty answer without credentials.');
    const run = await get(id);
    if (terminal.has(run.status)) throw new RequestError(409, 'This run has finished.');
    if (!run.pendingQuestions.some(question => question.id === input.questionId)) {
      throw new RequestError(409, 'This question is no longer pending.');
    }
    const commandId = randomUUID();
    await store.append(id, { type: 'question.answer_submitted', commandId,
      questionId: input.questionId, answer: input.answer.trim() });
    return awaitCommand(id, run => {
      if (run.events.some(event => event.type === 'question.answered' && event.commandId === commandId)) return true;
      if (terminal.has(run.status) || !run.pendingQuestions.some(question => question.id === input.questionId)) {
        throw new RequestError(409, 'This question is no longer pending.');
      }
      return false;
    });
  }

  const commandPollMs = 250;
  async function awaitCommand(id, acknowledged) {
    const job = jobs.get(id);
    if (job) await syncCommands(job);
    const deadline = performance.now() + commandPollMs * 8;
    do {
      const run = await get(id);
      if (acknowledged(run)) return run;
      await new Promise(resolve => setTimeout(resolve, commandPollMs));
    } while (performance.now() < deadline);
    throw new RequestError(503, 'The run worker did not acknowledge the request. Reload the run before retrying.');
  }

  async function runLane(job, lane) {
    const { run, scenario, controller: { signal } } = job;
    const laneId = lane.modelId;
    const laneIndex = run.lanes.indexOf(lane);
    const emit = (event, update) => record(job, { ...event, laneId },
      update && ((saved, target) => update(saved, target.lanes[laneIndex])));
    const stream = safeStream(async event => {
      const saved = await emit(event);
      if (saved.type === 'agent.started') lane.output = '';
      if (saved.type === 'output.delta') lane.output += saved.text;
      if (saved.type === 'agent.completed') lane.output = saved.output;
      if (saved.type === 'usage.recorded') lane.metrics = gatewayMetrics(saved);
    }, safeText, multilineKey, maxKeyLength);
    let phase = 'gateway';
    try {
      signal.throwIfAborted();
      await emit({ type: 'lane.started' }, (event, target) => {
        target.status = 'running';
        target.startedAt = event.occurredAt;
      });
      signal.throwIfAborted();
      let result;
      try {
        result = await gateway.run({
          runId: run.id, modelId: laneId, prompt: run.prompt, settings: effectiveSettings(run.settings, laneId), signal,
          async onEvent(event) {
            signal.throwIfAborted();
            if (event.type.startsWith('question.')) {
              if (event.type !== 'question.auto_resolved' || run.questionMode !== 'auto') return;
              const { type, modelId, step, attempt, text } = event;
              event = { type, modelId, step, attempt, text };
            } else if (event.type === 'usage.recorded') {
              event = { type: event.type, modelId: event.modelId, ...gatewayMetrics(event) };
            } else if (event.type === 'agent.completed' && event.metrics) {
              event = { ...event, metrics: gatewayMetrics(event.metrics) };
            }
            await stream.accept(event);
          },
          ...(run.questionMode && { questionMode: run.questionMode }),
          ...(run.questionMode === 'ask' && { onQuestion: async question => {
            await stream.flush();
            return askQuestion(job, lane, question);
          } }),
        });
      } finally {
        await stream.flush();
      }
      signal.throwIfAborted();
      lane.output = safeText(result.output);
      lane.metrics = safe(gatewayMetrics(result.metrics));
      phase = 'evaluation';
      const evaluation = run.customPrompt
        ? manualEvaluation(scenario)
        : await catalogue.evaluateScenario(scenario, lane.output, lane.metrics);
      for (const check of evaluation.checks) {
        signal.throwIfAborted();
        await emit({ type: 'criterion.checked', ...check });
      }
      signal.throwIfAborted();
      const stopReason = lane.metrics?.stopReason;
      const truncated = Boolean(lane.metrics?.truncated || isTruncationStopReason(stopReason));
      await emit({
        type: 'lane.completed',
        metrics: lane.metrics,
        score: evaluation.score,
        ...(stopReason && { stopReason }),
        ...(truncated && { truncated: true }),
      }, (event, target) => {
        target.status = 'completed';
        target.evaluation = evaluation;
        target.finishedAt = event.occurredAt;
        if (stopReason) target.stopReason = stopReason;
        if (truncated) target.truncated = true;
      });
    } catch (error) {
      const status = signal.aborted ? 'cancelled' : 'failed';
      const expected = phase === 'gateway' && error?.name === 'GatewayError';
      const text = signal.aborted ? 'Cancelled by the operator.'
        : phase === 'gateway' ? gatewayFailureMessage(error) : 'The evaluator failed.';
      const failure = expected ? gatewayFailure(error) : null;
      const partial = expected && error.metrics ? safe(gatewayMetrics(error.metrics)) : null;
      const failedStep = partial?.failedStep;
      if (status === 'failed' && failedStep) {
        await emit({ type: 'agent.failed', modelId: failedStep.id, step: failedStep.step, text, ...failure, metrics: failedStep });
      }
      await emit({ type: 'lane.' + status, text, ...failure, ...(partial && { metrics: partial }) }, (event, target) => {
        target.status = status;
        target.finishedAt = event.occurredAt;
        if (status === 'failed') target.error = text;
        if (failure) target.failure = failure;
        if (partial) target.metrics = partial;
      });
    }
  }

  function launchLane(job, lane) {
    job.executedLanes.add(lane.modelId);
    const task = runLane(job, lane).then(
      () => ({ status: 'fulfilled' }),
      reason => ({ status: 'rejected', reason }),
    );
    const tracked = task.finally(() => {
      job.activeLanes.delete(tracked);
    });
    job.activeLanes.add(tracked);
    return tracked;
  }

  async function execute(job, initialLaneIds) {
    const { run } = job;
    if (run.status === 'queued') {
      await record(job, { type: 'run.started' }, (event, target) => {
        target.status = 'running';
        target.startedAt = event.occurredAt;
      });
    }
    let telemetry;
    try {
      telemetry = await startTelemetry({
        env, onSample: sample => record(job, { type: 'resource.sample', sample }),
      });
    } catch {
      await record(job, { type: 'telemetry.failed', text: 'Could not start resource sampling.' });
    }
    const targetIds = initialLaneIds ? new Set(initialLaneIds) : null;
    const initialLanes = targetIds ? run.lanes.filter(lane => targetIds.has(lane.modelId)) : run.lanes;
    for (const lane of initialLanes) launchLane(job, lane);
    const results = [];
    while (job.activeLanes.size > 0) {
      const batch = [...job.activeLanes];
      const settled = await Promise.all(batch);
      results.push(...settled);
    }
    job.settling = true;
    if (telemetry) {
      try {
        run.resources = await telemetry.stop({ storageBytes: byteLength(run) + job.eventBytes });
      } catch {
        await record(job, { type: 'telemetry.failed', text: 'Could not finish resource sampling.' });
      }
    }
    if (job.writeFailed || results.some(result => result?.status === 'rejected')) {
      await enqueue(job, () => {
        if (run.lanes.some(lane => !terminal.has(lane.status))) throw new Error('Incomplete run journal.');
      }, true);
    }
    const completed = run.lanes.filter(lane => lane.status === 'completed').length;
    const status = completed === run.lanes.length ? 'completed'
      : job.controller.signal.aborted ? 'cancelled' : completed ? 'partial' : 'failed';
    await record(job, { type: 'run.' + status }, (event, target) => {
      target.status = status;
      target.finishedAt = event.occurredAt;
    });
  }

  function startJob(job, initialLaneIds) {
    const { run } = job;
    const poll = setInterval(() => {
      syncCommands(job).catch(() => {});
    }, commandPollMs);
    poll.unref();
    job.done = execute(job, initialLaneIds).catch(() => recoverRun(job)).catch(() => {
      settlementUncertain = true;
      console.error('Unable to confirm the final run state.');
    }).then(async () => {
      if (!archiveRun || !terminal.has(run.status)) return;
      try {
        await publishArchive(run.id);
      } catch {
        settlementUncertain = true;
        console.error('Unable to record the run archive status.');
      }
    }).finally(async () => {
      clearInterval(poll);
      await job.sync?.catch(() => {});
      jobs.delete(run.id);
      if (terminal.has(run.status)) runs[run.status]++;
      for (const lane of run.lanes) {
        if (job.executedLanes.has(lane.modelId) && Object.hasOwn(lanes, lane.status)) lanes[lane.status]++;
      }
    });
  }

  async function ensureGatewayConfigured() {
    if (!config.configured && typeof gateway.ensureModels === 'function') {
      await gateway.ensureModels();
      config = buildConfig();
    }
    if (!config.configured) throw new RequestError(503, 'The model gateway is not configured.');
  }

  async function recoverRun(job) {
    // A transaction can commit before the client loses its acknowledgement.
    // Keep the process fenced even if another read can recover the outcome.
    if (job.writeFailed) settlementUncertain = true;
    // Only the owner can write snapshots. The store also checks the latest
    // snapshot under its write lock in case the original commit is still in flight.
    await record(job, { type: 'run.failed' }, (event, target) => {
      target.status = 'failed';
      target.finishedAt = event.occurredAt;
      for (const lane of target.lanes) {
        if (!terminal.has(lane.status)) lane.status = 'failed';
      }
    }, true);
  }

  async function create(input) {
    requireAdmission();
    await ensureGatewayConfigured();
    const { run: prepared, scenario } = prepareRun(input, config, catalogue);
    const efforts = [prepared.settings.effort, ...Object.values(prepared.settings.byModel ?? {}).map(item => item.effort)];
    requireInput(safeText(prepared.prompt) === prepared.prompt
      && efforts.every(effort => effort === undefined || safeText(effort) === effort), 'Supply inputs without credentials.');
    const snapshot = safe(snapshotForStore(prepared));
    const run = restoreSettings(structuredClone(snapshot));
    const job = {
      run, scenario, controller: new AbortController(), writes: Promise.resolve(), eventBytes: 0,
      questions: new Map(), answers: new Map(), commandCursor: 0,
      activeLanes: new Set(), executedLanes: new Set(), settling: false,
    };
    // Keep this request visible before the first store write and until the job
    // is registered. Both a scrape and emergency drain can run during writes.
    const pending = Promise.withResolvers();
    pendingAdmissions.add(pending.promise);
    let accepted;
    try {
      const queue = [
        { type: 'run.queued' },
        ...run.modelIds.map(laneId => ({ type: 'lane.queued', laneId })),
      ];
      let events;
      if (typeof store.createWithEvents === 'function') {
        events = await store.createWithEvents(snapshot, queue.map(event => safe(event)));
        for (const event of events) {
          job.eventBytes += byteLength(event);
          notifySubscribers(run.id, event);
        }
      } else {
        // Injected fixtures can use the original create and append interface.
        await store.create(snapshot);
        events = [];
        for (const event of queue) events.push(await record(job, event));
      }
      accepted = projectRun({ ...structuredClone(run), events }, Boolean(archiveRun), now());
      jobs.set(run.id, job);
    } catch (error) {
      settlementUncertain = true;
      throw error;
    } finally {
      pendingAdmissions.delete(pending.promise);
      pending.resolve();
    }
    startJob(job);
    return accepted;
  }

  function materializeScenarioForRun(run) {
    const scenarioId = run.scenario?.id;
    const registered = catalogue.scenarios.find(item => item.id === scenarioId);
    if (!registered) throw new RequestError(409, 'The scenario for this run is no longer available.');
    return catalogue.materializeScenario(scenarioId, run.anchorUtc ?? run.createdAt, run.scenario?.partIds);
  }

  async function restartLanes(id, targetLaneIds) {
    if (retryingRuns.has(id) || jobs.has(id)) {
      throw new RequestError(409, 'This run is already active.');
    }
    retryingRuns.add(id);
    const pending = Promise.withResolvers();
    pendingAdmissions.add(pending.promise);
    let job;
    let accepted;
    try {
      const saved = await store.get(id);
      if (!saved) throw new RequestError(404, 'Run not found.');
      const restored = restoreSettings(safe(saved));
      if (!terminal.has(restored.status)) {
        throw new RequestError(409, 'This run is already active.');
      }
      const scenario = materializeScenarioForRun(restored);
      for (const modelId of targetLaneIds) {
        if (!config.models.some(model => model.id === modelId)) {
          throw new RequestError(409, `Model "${modelId}" is no longer registered.`);
        }
      }
      const { events: existingEvents = [], ...runState } = restored;
      const run = structuredClone(runState);
      const eventBytes = existingEvents.reduce((sum, event) => sum + byteLength(event), 0);
      const lastSeq = existingEvents.at(-1)?.sequence ?? 0;
      job = {
        run, scenario, controller: new AbortController(), writes: Promise.resolve(), eventBytes,
        questions: new Map(), answers: new Map(), commandCursor: lastSeq,
        activeLanes: new Set(), executedLanes: new Set(), settling: false,
      };
      const newEvents = [];
      const retriedRunEvent = await record(job, { type: 'run.retried', laneIds: [...targetLaneIds] }, (event, target) => {
        reopenRunForRetry(target, event.occurredAt);
        for (const modelId of targetLaneIds) {
          const lane = target.lanes.find(candidate => candidate.modelId === modelId);
          if (lane) resetLaneForRetry(lane);
        }
      });
      if (retriedRunEvent) newEvents.push(retriedRunEvent);
      for (const laneId of targetLaneIds) {
        const laneEvent = await record(job, { type: 'lane.retried', laneId });
        if (laneEvent) newEvents.push(laneEvent);
      }
      accepted = projectRun({
        ...structuredClone(run),
        events: [...existingEvents, ...newEvents],
      }, Boolean(archiveRun), now());
      jobs.set(run.id, job);
    } finally {
      retryingRuns.delete(id);
      pendingAdmissions.delete(pending.promise);
      pending.resolve();
    }
    startJob(job, targetLaneIds);
    return accepted;
  }

  async function retryLane(id, modelId, body = {}) {
    fields(body, []);
    requireAdmission();
    await ensureGatewayConfigured();
    requireInput(typeof modelId === 'string' && modelId.trim().length > 0, 'Specify a model ID.');

    const activeJob = jobs.get(id);
    if (activeJob) {
      if (activeJob.settling || activeJob.controller.signal.aborted) {
        throw new RequestError(409, 'This run is finishing. Wait a moment before retrying.');
      }
      const lane = activeJob.run.lanes.find(candidate => candidate.modelId === modelId);
      if (!lane) throw new RequestError(404, 'Model lane not found in this run.');
      if (lane.status === 'running' || lane.status === 'queued') {
        throw new RequestError(409, 'This lane is already running or queued.');
      }
      if (!isLaneRetryable(lane)) {
        throw new RequestError(409, 'Only failed, cancelled, or truncated lanes can be retried.');
      }
      if (!config.models.some(model => model.id === modelId)) {
        throw new RequestError(409, `Model "${modelId}" is no longer registered.`);
      }
      const laneKey = `${id}:${modelId}`;
      if (retryingLanes.has(laneKey)) {
        throw new RequestError(409, 'This lane is already running or queued.');
      }
      retryingLanes.add(laneKey);
      let releaseHold;
      const holdPromise = new Promise(resolve => { releaseHold = resolve; });
      activeJob.activeLanes.add(holdPromise);
      try {
        if (activeJob.settling || activeJob.controller.signal.aborted) {
          throw new RequestError(409, 'This run is finishing. Wait a moment before retrying.');
        }
        const laneIndex = activeJob.run.lanes.indexOf(lane);
        await record(activeJob, { type: 'lane.retried', laneId: modelId }, (_event, target) => {
          resetLaneForRetry(target.lanes[laneIndex]);
        });
        launchLane(activeJob, lane);
        return get(id);
      } finally {
        activeJob.activeLanes.delete(holdPromise);
        releaseHold({ status: 'fulfilled' });
        retryingLanes.delete(laneKey);
      }
    }

    const run = await get(id);
    const lane = run.lanes.find(candidate => candidate.modelId === modelId);
    if (!lane) throw new RequestError(404, 'Model lane not found in this run.');
    if (lane.status === 'running' || lane.status === 'queued') {
      throw new RequestError(409, 'This lane is already running or queued.');
    }
    if (!isLaneRetryable(lane)) {
      throw new RequestError(409, 'Only failed, cancelled, or truncated lanes can be retried.');
    }
    return restartLanes(id, [modelId]);
  }

  async function retryRun(id, body = {}) {
    fields(body, ['includeTruncated']);
    requireInput(body.includeTruncated === undefined || typeof body.includeTruncated === 'boolean',
      'includeTruncated must be a boolean.');
    const includeTruncated = body.includeTruncated ?? true;
    requireAdmission();
    await ensureGatewayConfigured();

    if (jobs.has(id) || retryingRuns.has(id)) {
      throw new RequestError(409, 'Wait for the current run to finish before retrying.');
    }
    const run = await get(id);
    if (!terminal.has(run.status)) {
      throw new RequestError(409, 'Wait for the current run to finish before retrying.');
    }
    const targetLaneIds = run.lanes
      .filter(lane => isLaneRetryable(lane, { includeTruncated }))
      .map(lane => lane.modelId);
    if (!targetLaneIds.length) {
      throw new RequestError(409, 'No failed, cancelled, or truncated lanes to retry.');
    }
    return restartLanes(id, targetLaneIds);
  }

  async function cancel(id, body) {
    fields(body, []);
    const run = await get(id);
    if (terminal.has(run.status)) return run;
    await store.append(id, { type: 'run.cancel_requested' });
    const job = jobs.get(id);
    if (job) {
      await syncCommands(job);
      await job.done;
      return get(id);
    }
    return awaitCommand(id, run => terminal.has(run.status));
  }

  async function review(id, input) {
    fields(input, ['modelId', 'score', 'reason', 'reviewer', 'ratings', 'blind', 'notes']);
    const { modelId, score, reason, reviewer, ratings, blind, notes } = input;
    const rubric = Object.hasOwn(input, 'ratings');
    if (rubric) requireInput(typeof blind === 'boolean' && !Object.hasOwn(input, 'score'),
      'Specify the review type and submit criterion ratings without a score.');
    else requireInput(!Object.hasOwn(input, 'blind') && !Object.hasOwn(input, 'notes')
      && Number.isFinite(score) && score >= 0 && score <= 100,
    'Supply a score between 0 and 100 or submit criterion ratings.');
    requireInput(validText(reviewer), 'Specify a reviewer without credentials.');
    requireInput(safeText(reviewer) === reviewer, 'Specify a reviewer without credentials.');
    requireInput(rubric ? reason === undefined || validText(reason) : validText(reason),
      rubric ? 'Specify a reviewer and an optional reason without credentials.' : 'Specify a reviewer and a reason without credentials.');
    requireInput(reason === undefined || safeText(reason) === reason,
      'Specify a reason without credentials.');
    const run = await get(id);
    const lane = run.lanes.find(candidate => candidate.modelId === modelId);
    requireInput(lane, 'Select a model from this run.');
    if (!terminal.has(run.status) || lane.status !== 'completed') {
      throw new RequestError(409, 'Only completed answers in a finished run can be reviewed.');
    }
    const recorded = {
      type: 'review.recorded', laneId: modelId, score, ...(reason !== undefined && { reason: reason.trim() }), reviewer: reviewer.trim(),
    };
    if (rubric) {
      requireInput(blind || run.scenario.reviewCriteria?.length, 'Use blind review for this scenario.');
      requireInput(lane.output?.trim(), 'This model returned no final product.');
      const criteria = reviewCriteriaFor(run);
      const cleanedNotes = reviewNotes(notes, criteria, safeText);
      Object.assign(recorded, {
        score: criterionScore(ratings, criteria), ratings, blind,
        ...(cleanedNotes && { notes: cleanedNotes }),
      });
    }
    await store.append(id, safe(recorded));
    return get(id);
  }

  function beginDrain() {
    draining = true;
    for (const job of jobs.values()) {
      enqueue(job, async () => {
        if (!job.questions.size) return;
        job.controller.abort();
        await cancelQuestions(job);
      }).catch(() => {});
    }
  }

  function metrics() {
    const policy = admission.read();
    const retirement = policy?.revision === undefined ? undefined : {
      releaseId: admission.releaseId,
      revision: policy.revision,
      processId: admission.processId,
      ready: policy.admission === 'closed' && !draining && !settlementUncertain
        && !pendingAdmissions.size && !jobs.size && !archiveWrites.size,
    };
    return { activeRuns: jobs.size, runs: { ...runs }, lanes: { ...lanes },
      ...(retirement && { retirement }) };
  }

  async function list(options = {}) {
    if (options && typeof options !== 'object') {
      throw new RequestError(400, 'Invalid list parameters.');
    }
    const query = {};
    if (options?.limit !== undefined) {
      if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > MAX_LIST_LIMIT) {
        throw new RequestError(400, `Limit must be an integer between 1 and ${MAX_LIST_LIMIT}.`);
      }
      query.limit = options.limit;
    }
    if (options?.cursor !== undefined && options?.cursor !== null) {
      try {
        decodeListCursor(options.cursor);
      } catch {
        throw new RequestError(400, 'Invalid pagination cursor.');
      }
      query.cursor = options.cursor;
    }
    const page = await store.list(query);
    if (Array.isArray(page)) {
      return { runs: safe(page), nextCursor: null };
    }
    return {
      runs: safe(page.runs ?? []),
      nextCursor: page.nextCursor ?? null,
    };
  }

  return {
    get config() { return structuredClone(config); },
    getConfig,
    refreshModels,
    create, get, list, cancel, answer, review, retryArchive,
    retryLane, retryRun, subscribe,
    metrics,
    get ready() { return !draining && config.configured; },
    beginDrain,
    async drain() {
      beginDrain();
      await Promise.all(pendingAdmissions);
      await Promise.all([...jobs.values()].map(job => job.done));
      await Promise.allSettled(archiveWrites.values());
    },
  };
}
