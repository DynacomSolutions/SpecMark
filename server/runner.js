import { createHash, randomUUID } from 'node:crypto';
import { redact, redactText } from './storage/redact.js';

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

function settingsFor(input) {
  const settings = input === undefined ? {} : input;
  fields(settings, ['temperature', 'effort', 'maxTokens']);
  const { temperature, effort, maxTokens } = settings;
  requireInput(temperature === undefined || (Number.isFinite(temperature) && temperature >= 0),
    'Temperature must be a non-negative number.');
  requireInput(effort === undefined || validText(effort), 'Effort must be a non-empty string.');
  requireInput(maxTokens === undefined || (Number.isSafeInteger(maxTokens) && maxTokens > 0),
    'The output token limit must be a positive integer.');
  return { ...settings };
}

function publicModel({ id, label, provider, inputUsdPerMillion, outputUsdPerMillion, steps, efforts }) {
  return { id, label, provider, inputUsdPerMillion, outputUsdPerMillion, steps, efforts };
}

function prepareRun(input, config, catalogue) {
  fields(input, ['scenarioId', 'scenarioVersion', 'modelIds', 'prompt', 'settings', 'anchorUtc']);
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
    modelIds: [...modelIds], settings: settingsFor(input.settings), prompt,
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
    if (safeText(lines) !== lines || sensitiveLine.test(lines)) {
      state.held = true;
      return;
    }
    await publish({ ...state.event, text: lines });
    state.text = state.text.slice(end);
  }
  return { accept, flush };
}

// Read the ordered log for unfinished output and human reviews. The immutable
// automated evaluation stays available even after several reviewers score a lane.
function projectRun(run, archiveEnabled) {
  const lanes = new Map(run.lanes.map(lane => [lane.modelId, lane]));
  const streaming = new Map();
  run.reviews = [];
  if (archiveEnabled && terminal.has(run.status)) run.archive = { status: 'pending' };
  for (const event of run.events) {
    const outcome = archiveOutcome.get(event.type);
    if (outcome && run.archive?.status !== 'published') run.archive = { status: outcome };
    const lane = lanes.get(event.laneId);
    if (!lane) continue;
    if (event.type === 'review.recorded') {
      const { laneId: modelId, score, reason, reviewer, sequence, occurredAt } = event;
      const previousScore = lane.reviewedScore ?? lane.evaluation?.score ?? null;
      run.reviews.push({ modelId, score, reason, reviewer, previousScore, sequence, occurredAt });
      lane.reviewedScore = score;
    }
    if (lane.status !== 'running') continue;
    if (event.type === 'agent.started') streaming.set(lane, '');
    if (event.type === 'output.delta') streaming.set(lane, (streaming.get(lane) ?? '') + event.text);
    if (event.type === 'agent.completed') streaming.set(lane, event.output);
  }
  for (const [lane, output] of streaming) lane.output = output;
  return run;
}

export function createRunner({ gateway, store, catalogue, startTelemetry, env, archiveRun }) {
  const jobs = new Map();
  const archiveWrites = new Map();
  const runs = { completed: 0, partial: 0, failed: 0, cancelled: 0 };
  const lanes = { completed: 0, failed: 0, cancelled: 0 };
  let draining = false;
  const { safe, safeText, multilineKey } = credentialProtection(env);
  const registered = gateway.models.map(publicModel);
  const models = registered.filter(({ id, label, provider, steps, efforts, inputUsdPerMillion, outputUsdPerMillion }) =>
    [id, label, provider, ...(steps ?? []), ...(efforts ?? [])]
    .every(value => validText(value) && safeText(value) === value)
    && [inputUsdPerMillion, outputUsdPerMillion].every(value => value === undefined || Number.isFinite(value)))
    .map(model => structuredClone(model));
  const direct = new Set(models.filter(model => !model.steps).map(model => model.id));
  const configured = Boolean(gateway.configured && registered.length === models.length && direct.size && models.every(model =>
    validText(model.id) && (!model.steps || model.steps.every(id => direct.has(id))))
    && new Set(models.map(model => model.id)).size === models.length);
  const config = { configured, models };

  async function get(id) {
    const run = await store.get(id);
    if (!run) throw new RequestError(404, 'Run not found.');
    return projectRun(safe(run), Boolean(archiveRun));
  }

  function publishArchive(id) {
    if (archiveWrites.has(id)) return archiveWrites.get(id);
    const write = (async () => {
      const saved = await store.get(id);
      if (!saved) throw new RequestError(404, 'Run not found.');
      const run = safe(saved);
      if (!terminal.has(run.status)) throw new RequestError(409, 'Only finished runs can be archived.');
      if (run.events.some(event => event.type === 'archive.published')) return { status: 'published' };
      run.events = run.events.filter(event => !archiveOutcome.has(event.type) && event.type !== 'review.recorded');
      let status = 'published';
      try {
        await archiveRun(run);
      } catch {
        status = 'failed';
        console.error('Unable to archive the run.');
      }
      await store.append(id, { type: 'archive.' + status });
      return { status };
    })().finally(() => archiveWrites.delete(id));
    archiveWrites.set(id, write);
    return write;
  }

  async function retryArchive(id) {
    if (draining) throw new RequestError(503, 'This server is draining.');
    if (!archiveRun) throw new RequestError(503, 'Run archiving is disabled.');
    return publishArchive(id);
  }

  // Serialise only this run's journal writes. Gateway requests and other runs
  // remain independent. Persist snapshots at transitions, never per token.
  function record(job, event, update) {
    const write = job.writes.then(async () => {
      const saved = await store.append(job.run.id, safe(event));
      job.eventBytes += byteLength(saved);
      if (update) {
        update(saved);
        await store.save(safe(job.run));
      }
      return saved;
    });
    job.writes = write.catch(() => { job.writeFailed = true; });
    return write;
  }

  async function runLane(job, lane) {
    const { run, scenario, controller: { signal } } = job;
    const laneId = lane.modelId;
    const emit = (event, update) => record(job, { ...event, laneId }, update);
    const stream = safeStream(async event => {
      const saved = await emit(event);
      if (saved.type === 'agent.started') lane.output = '';
      if (saved.type === 'output.delta') lane.output += saved.text;
      if (saved.type === 'agent.completed') lane.output = saved.output;
      if (saved.type === 'usage.recorded') {
        const { inputTokens, outputTokens, costUsd, latencyMs, ttftMs } = saved;
        lane.metrics = { inputTokens, outputTokens, costUsd, latencyMs, ttftMs };
      }
    }, safeText, multilineKey);
    let phase = 'gateway';
    try {
      signal.throwIfAborted();
      await emit({ type: 'lane.started' }, event => {
        lane.status = 'running';
        lane.startedAt = event.occurredAt;
      });
      signal.throwIfAborted();
      let result;
      try {
        result = await gateway.run({
          modelId: laneId, prompt: run.prompt, settings: { ...run.settings }, signal,
          async onEvent(event) {
            signal.throwIfAborted();
            await stream.accept(event);
          },
        });
      } finally {
        await stream.flush();
      }
      signal.throwIfAborted();
      lane.output = safeText(result.output);
      lane.metrics = safe(result.metrics);
      phase = 'evaluation';
      const evaluation = run.customPrompt
        ? manualEvaluation(scenario)
        : await catalogue.evaluateScenario(scenario, lane.output, lane.metrics);
      for (const check of evaluation.checks) {
        signal.throwIfAborted();
        await emit({ type: 'criterion.checked', ...check });
      }
      signal.throwIfAborted();
      await emit({ type: 'lane.completed', metrics: lane.metrics, score: evaluation.score }, event => {
        lane.status = 'completed';
        lane.evaluation = evaluation;
        lane.finishedAt = event.occurredAt;
      });
    } catch (error) {
      const status = signal.aborted ? 'cancelled' : 'failed';
      const text = signal.aborted ? 'Cancelled by the operator.'
        : phase === 'gateway' ? 'The model request failed.' : 'The evaluator failed.';
      await emit({ type: 'lane.' + status, text }, event => {
        lane.status = status;
        lane.finishedAt = event.occurredAt;
        if (status === 'failed') lane.error = text;
        if (error?.name === 'GatewayError' && error.metrics) lane.metrics = safe(error.metrics);
      });
    }
  }

  async function execute(job) {
    const { run } = job;
    await record(job, { type: 'run.started' }, event => {
      run.status = 'running';
      run.startedAt = event.occurredAt;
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
    await record(job, { type: 'run.' + status }, event => {
      run.status = status;
      run.finishedAt = event.occurredAt;
    });
  }

  async function create(input) {
    if (draining) throw new RequestError(503, 'This server is draining.');
    if (!config.configured) throw new RequestError(503, 'The model gateway is not configured.');
    const { run: prepared, scenario } = prepareRun(input, config, catalogue);
    requireInput(safeText(prepared.prompt) === prepared.prompt && (!prepared.settings.effort
      || safeText(prepared.settings.effort) === prepared.settings.effort), 'Supply inputs without credentials.');
    const run = safe(prepared);
    const job = { run, scenario, controller: new AbortController(), writes: Promise.resolve(), eventBytes: 0 };
    await store.create(run);
    const events = [await record(job, { type: 'run.queued' })];
    for (const laneId of run.modelIds) events.push(await record(job, { type: 'lane.queued', laneId }));
    const accepted = { ...structuredClone(run), events, reviews: [] };
    jobs.set(run.id, job);
    job.done = execute(job).catch(async () => {
      // Do not repeat a model request after an ambiguous storage failure.
      run.status = 'failed';
      run.finishedAt = new Date().toISOString();
      for (const lane of run.lanes) if (!terminal.has(lane.status)) lane.status = 'failed';
      await store.save(safe(run));
    }).catch(() => {
      console.error('Unable to persist a failed run.');
    }).then(async () => {
      if (!archiveRun) return;
      try {
        await publishArchive(run.id);
      } catch {
        console.error('Unable to record the run archive status.');
      }
    }).finally(() => {
      jobs.delete(run.id);
      runs[run.status]++;
      for (const lane of run.lanes) lanes[lane.status]++;
    });
    return accepted;
  }

  async function cancel(id, body) {
    fields(body, []);
    const job = jobs.get(id);
    if (job) {
      job.controller.abort();
      await job.done;
    }
    const run = await get(id);
    if (!terminal.has(run.status)) throw new RequestError(409, 'This run belongs to another worker.');
    return run;
  }

  async function review(id, input) {
    fields(input, ['modelId', 'score', 'reason', 'reviewer']);
    const { modelId, score, reason, reviewer } = input;
    requireInput(Number.isFinite(score) && score >= 0 && score <= 100, 'Score must be between 0 and 100.');
    requireInput(validText(reason) && validText(reviewer), 'Specify a reviewer and a reason without credentials.');
    requireInput(safeText(reason) === reason && safeText(reviewer) === reviewer,
      'Specify a reviewer and a reason without credentials.');
    const run = await get(id);
    const lane = run.lanes.find(candidate => candidate.modelId === modelId);
    requireInput(lane, 'Select a model from this run.');
    if (!terminal.has(run.status) || lane.status !== 'completed') {
      throw new RequestError(409, 'Only completed answers in a finished run can be reviewed.');
    }
    await store.append(id, safe({
      type: 'review.recorded', laneId: modelId, score, reason: reason.trim(), reviewer: reviewer.trim(),
    }));
    return get(id);
  }

  return {
    get config() { return structuredClone(config); },
    create, get, list: async () => safe(await store.list()), cancel, review, retryArchive,
    metrics: () => ({ activeRuns: jobs.size, runs: { ...runs }, lanes: { ...lanes } }),
    get ready() { return !draining && config.configured; },
    beginDrain() { draining = true; },
    async drain() {
      draining = true;
      await Promise.all([...jobs.values()].map(job => job.done));
      await Promise.allSettled(archiveWrites.values());
    },
  };
}
