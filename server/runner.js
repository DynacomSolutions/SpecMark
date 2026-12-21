import { createHash, randomUUID } from 'node:crypto';
import { createAdmissionPolicy } from './admission.js';
import { terminalRunEvent } from './store.js';
import { endsWithProtectedName, redact, redactText } from './storage/redact.js';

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

const settingFields = ['temperature', 'effort', 'maxTokens', 'deadlineMs', 'timeoutMs', 'maxCostUsd'];
const timerMaximum = 2 ** 31 - 1;

function settingsFor(input) {
  fields(input, settingFields);
  const { temperature, effort, maxTokens, deadlineMs, timeoutMs, maxCostUsd } = input;
  requireInput(temperature === undefined || (Number.isFinite(temperature) && temperature >= 0),
    'Temperature must be a non-negative number.');
  requireInput(effort === undefined || validText(effort), 'Effort must be a non-empty string.');
  requireInput(effort?.trim().toLowerCase() !== 'ultracode', 'UltraCode is unavailable for benchmark runs.');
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
    const effort = effectiveSettings(settings, id).effort?.trim();
    if (effort === undefined) continue;
    const model = byId.get(id);
    const supported = model.efforts?.includes(effort) ?? (!model.steps
      || model.steps.some(step => byId.get(step).efforts?.includes(effort)));
    requireInput(supported, 'Select a supported reasoning effort for each model.');
  }
  return settings;
}

const tariffFields = ['inputUsdPerMillion', 'outputUsdPerMillion', 'cacheReadUsdPerMillion',
  'cacheWriteUsdPerMillion', 'reasoningUsdPerMillion'];

function publicModel(model) {
  const { id, label, provider, steps, efforts } = model;
  const tariffs = Object.fromEntries(tariffFields.filter(field => Object.hasOwn(model, field))
    .map(field => [field, model[field]]));
  return { id, label, provider, steps, efforts, ...tariffs };
}

function prepareRun(input, config, catalogue) {
  fields(input, ['scenarioId', 'scenarioVersion', 'modelIds', 'prompt', 'settings', 'anchorUtc', 'questionMode']);
  const { modelIds, scenarioId, scenarioVersion } = input;
  requireInput(Array.isArray(modelIds) && modelIds.length && new Set(modelIds).size === modelIds.length
    && modelIds.every(id => config.models.some(model => model.id === id)), 'Select distinct registered models.');
  requireInput(catalogue.scenarios.some(s => s.id === scenarioId), 'Select a registered scenario.');
  const createdAt = new Date().toISOString();
  const anchor = input.anchorUtc === undefined ? createdAt : input.anchorUtc;
  requireInput(typeof anchor === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(anchor)
    && Number.isFinite(Date.parse(anchor)) && new Date(anchor).toISOString().slice(0, 19) === anchor.slice(0, 19),
    'Use an ISO timestamp in UTC for anchorUtc.');
  const anchorUtc = anchor;
  requireInput(input.questionMode === undefined || input.questionMode === 'auto' || input.questionMode === 'ask',
    'Question mode must be auto or ask.');
  const scenario = catalogue.materializeScenario(scenarioId, anchorUtc);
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
const byteLength = value => Buffer.byteLength(JSON.stringify(value));
const sensitiveLine = /\bBearer\s*$|\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|api[_ -]?key|(?:(?:access|refresh|session|bearer)[_ -]?)token|session[_ -]?id|(?:client[_ -]?)?secret|password|passwd)["']?[ \t]*[:=]/i;
const failureKinds = new Set(['cancelled', 'timeout', 'invalid_request', 'budget_exhausted', 'not_configured',
  'upstream_unavailable', 'upstream_error', 'rate_limited']);
const metricNumbers = ['inputTokens', 'outputTokens', 'uncachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens',
  'reasoningTokens', 'costUsd', 'knownCostUsd', 'latencyMs', 'ttftMs', 'resourceUnits', 'step', 'attempt'];
const metricText = ['id', 'label', 'provider', 'costBasis', 'requestedModel', 'forwardedModel', 'responseModel', 'modelSource', 'outcome'];

function selectFields(source, names, accepts) {
  return Object.fromEntries(names.filter(name => Object.hasOwn(source, name) && accepts(source[name]))
    .map(name => [name, source[name]]));
}

function modelMetrics(source) {
  return {
    ...selectFields(source, metricNumbers, value => value === null || Number.isFinite(value)),
    ...selectFields(source, metricText, value => value === null || typeof value === 'string'),
    ...selectFields(source, ['partialUsage', 'appliedEffort'], value =>
      value === null || ['boolean', 'string', 'number'].includes(typeof value)),
    ...(source.effectiveSettings && { effectiveSettings: selectFields(source.effectiveSettings,
      [...settingFields, 'requestedEffort', 'stream', 'json', 'reasoningSummaries'],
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
  const { failureKind, status, retryAfterMs, retryable, timeoutScope } = error;
  return {
    failureKind,
    ...(Number.isInteger(status) && status >= 100 && status <= 599 && { status }),
    ...(retryAfterMs === null || Number.isSafeInteger(retryAfterMs) && retryAfterMs >= 0 ? { retryAfterMs } : {}),
    ...(typeof retryable === 'boolean' && { retryable }),
    ...(['step', 'route'].includes(timeoutScope) && { timeoutScope }),
  };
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
  };
}

// A bearer token, a folded header or a private key can span gateway chunks.
// Only complete, clean lines can be persisted early. Hold a sensitive suffix
// for the whole agent step so that credentials are never redacted piecemeal.
function safeStream(publish, safeText, multilineKey) {
  const pending = new Map();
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
      event: { type: event.type, modelId: event.modelId }, text: '', held: false,
    };
    pending.set(event.type, state);
    state.text += event.text;
    if (multilineKey || state.held || !event.text.includes('\n')) return;
    const end = state.text.lastIndexOf('\n') + 1;
    const lines = state.text.slice(0, end);
    if (safeText(lines) !== lines || sensitiveLine.test(lines) || endsWithProtectedName(lines)) {
      state.held = true;
      return;
    }
    await publish({ ...state.event, text: lines });
    state.text = state.text.slice(end);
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
    if (type === 'lane.started') {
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
  run.reviews = [];
  if (archiveEnabled && terminal.has(run.status)) run.archive = { status: 'pending' };
  for (const event of run.events) {
    const outcome = archiveOutcome.get(event.type);
    if (outcome && run.archive?.status !== 'published') run.archive = { status: outcome };
    const lane = lanes.get(event.laneId);
    if (!lane) continue;
    if (event.type === 'review.recorded') {
      const { laneId: modelId, score, reason, reviewer, sequence, occurredAt, ratings, blind } = event;
      const previousScore = lane.reviewedScore ?? lane.evaluation?.score ?? null;
      const review = { modelId, score, reason, reviewer, previousScore, sequence, occurredAt };
      if (blind === true && ratings) {
        Object.assign(review, { ratings, blind });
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
  const pendingAdmissions = new Set();
  const archiveWrites = new Map();
  const runs = { completed: 0, partial: 0, failed: 0, cancelled: 0 };
  const lanes = { completed: 0, failed: 0, cancelled: 0 };
  let draining = false;
  let settlementUncertain = false;
  const { safe, safeText, multilineKey } = credentialProtection(env);
  const admission = createAdmissionPolicy(env, safeText);
  const registered = gateway.models.map(publicModel);
  const models = registered.filter(model =>
    [model.id, model.label, model.provider, ...(model.steps ?? []), ...(model.efforts ?? [])]
      .every(value => validText(value) && safeText(value) === value)
    && tariffFields.every(field => model[field] === undefined || Number.isFinite(model[field])))
    .map(model => structuredClone(model));
  const direct = new Set(models.filter(model => !model.steps).map(model => model.id));
  const configured = Boolean(gateway.configured && registered.length === models.length && direct.size && models.every(model =>
    validText(model.id) && (!model.steps || model.steps.every(id => direct.has(id))))
    && new Set(models.map(model => model.id)).size === models.length);
  const config = { configured, models, ...(admission.releaseId && { releaseId: admission.releaseId }) };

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
      if (run.events.some(event => event.type === 'archive.published')) return { status: 'published' };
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
    return saved;
  }

  function enqueue(job, operation) {
    const write = job.writes.then(operation);
    job.writes = write.catch(() => { job.writeFailed = true; });
    return write;
  }

  function record(job, event, update) {
    return enqueue(job, async () => {
      if (!update) return append(job, event);
      const { run } = job;
      const snapshot = saved => {
        const draft = structuredClone(run);
        update(saved, draft);
        return safe(snapshotForStore(draft));
      };
      let saved;
      if (typeof store.transition === 'function') {
        saved = await store.transition(run.id, safe(event), snapshot);
        job.eventBytes += byteLength(saved);
      } else {
        // Injected stores can use the original append and save interface.
        saved = await append(job, event);
        await store.save(snapshot(saved));
      }
      // Apply the committed fields without replacing lanes held by active work.
      update(saved, run);
      return saved;
    });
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
    }, safeText, multilineKey);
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
      await emit({ type: 'lane.completed', metrics: lane.metrics, score: evaluation.score }, (event, target) => {
        target.status = 'completed';
        target.evaluation = evaluation;
        target.finishedAt = event.occurredAt;
      });
    } catch (error) {
      const status = signal.aborted ? 'cancelled' : 'failed';
      const text = signal.aborted ? 'Cancelled by the operator.'
        : phase === 'gateway' ? 'The model request failed.' : 'The evaluator failed.';
      const expected = phase === 'gateway' && error?.name === 'GatewayError';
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

  async function execute(job) {
    const { run } = job;
    await record(job, { type: 'run.started' }, (event, target) => {
      target.status = 'running';
      target.startedAt = event.occurredAt;
    });
    let telemetry;
    try {
      telemetry = await startTelemetry({
        env, onSample: sample => record(job, { type: 'resource.sample', sample }),
      });
    } catch {
      await record(job, { type: 'telemetry.failed', text: 'Could not start resource sampling.' });
    }
    const results = await Promise.allSettled(run.lanes.map(lane => runLane(job, lane)));
    if (telemetry) {
      try {
        run.resources = await telemetry.stop({ storageBytes: byteLength(run) + job.eventBytes });
      } catch {
        await record(job, { type: 'telemetry.failed', text: 'Could not finish resource sampling.' });
      }
    }
    if (job.writeFailed || results.some(result => result.status === 'rejected')) {
      throw new Error('Incomplete run journal.');
    }
    const completed = run.lanes.filter(lane => lane.status === 'completed').length;
    const status = completed === run.lanes.length ? 'completed'
      : job.controller.signal.aborted ? 'cancelled' : completed ? 'partial' : 'failed';
    await record(job, { type: 'run.' + status }, (event, target) => {
      target.status = status;
      target.finishedAt = event.occurredAt;
    });
  }

  async function recoverRun(job) {
    // A transaction can commit before the client loses its acknowledgement.
    // Keep the process fenced even if another read can recover the outcome.
    if (job.writeFailed) settlementUncertain = true;
    const saved = await store.get(job.run.id);
    if (!saved) throw new Error('Missing run during recovery');
    const outcomes = saved.events.filter(event => terminalRunEvent(event.type));
    if (outcomes.length || terminal.has(saved.status)) {
      if (outcomes.length !== 1 || outcomes[0].type !== 'run.' + saved.status
        || outcomes[0].occurredAt !== saved.finishedAt) {
        throw new Error('Inconsistent terminal snapshot and journal');
      }
      job.run.status = saved.status;
      job.run.finishedAt = saved.finishedAt;
      job.run.lanes = saved.lanes;
      return;
    }
    // Only the owner can write snapshots. The store also checks the latest
    // snapshot under its write lock in case the original commit is still in flight.
    await record(job, { type: 'run.failed' }, (event, target) => {
      target.status = 'failed';
      target.finishedAt = event.occurredAt;
      for (const lane of target.lanes) {
        if (!terminal.has(lane.status)) lane.status = 'failed';
      }
    });
  }

  async function create(input) {
    requireAdmission();
    if (!config.configured) throw new RequestError(503, 'The model gateway is not configured.');
    const { run: prepared, scenario } = prepareRun(input, config, catalogue);
    const efforts = [prepared.settings.effort, ...Object.values(prepared.settings.byModel ?? {}).map(item => item.effort)];
    requireInput(safeText(prepared.prompt) === prepared.prompt
      && efforts.every(effort => effort === undefined || safeText(effort) === effort), 'Supply inputs without credentials.');
    const snapshot = safe(snapshotForStore(prepared));
    const run = restoreSettings(structuredClone(snapshot));
    const job = { run, scenario, controller: new AbortController(), writes: Promise.resolve(), eventBytes: 0,
      questions: new Map(), answers: new Map(), commandCursor: 0 };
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
        for (const event of events) job.eventBytes += byteLength(event);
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
    const poll = setInterval(() => {
      syncCommands(job).catch(() => {});
    }, commandPollMs);
    poll.unref();
    job.done = execute(job).catch(() => recoverRun(job)).catch(() => {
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
        if (Object.hasOwn(lanes, lane.status)) lanes[lane.status]++;
      }
    });
    return accepted;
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
    fields(input, ['modelId', 'score', 'reason', 'reviewer', 'ratings', 'blind']);
    const { modelId, score, reason, reviewer, ratings, blind } = input;
    const rubric = Object.hasOwn(input, 'ratings');
    if (rubric) requireInput(blind === true && !Object.hasOwn(input, 'score'), 'Submit blind criterion ratings without a score.');
    else requireInput(!Object.hasOwn(input, 'blind') && Number.isFinite(score) && score >= 0 && score <= 100,
      'Supply a score between 0 and 100 or submit blind criterion ratings.');
    requireInput(validText(reason) && validText(reviewer), 'Specify a reviewer and a reason without credentials.');
    requireInput(safeText(reason) === reason && safeText(reviewer) === reviewer,
      'Specify a reviewer and a reason without credentials.');
    const run = await get(id);
    const lane = run.lanes.find(candidate => candidate.modelId === modelId);
    requireInput(lane, 'Select a model from this run.');
    if (!terminal.has(run.status) || lane.status !== 'completed') {
      throw new RequestError(409, 'Only completed answers in a finished run can be reviewed.');
    }
    const recorded = {
      type: 'review.recorded', laneId: modelId, score, reason: reason.trim(), reviewer: reviewer.trim(),
    };
    if (rubric) Object.assign(recorded, { score: criterionScore(ratings, run.scenario.criteria), ratings, blind });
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

  return {
    get config() { return structuredClone(config); },
    create, get, list: async () => safe(await store.list()), cancel, answer, review, retryArchive,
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
