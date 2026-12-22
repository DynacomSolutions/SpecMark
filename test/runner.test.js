import assert from 'node:assert/strict';
import test from 'node:test';
import { createRunner, gatewayFailureMessage } from '../server/runner.js';

const scenario = {
  id: 'fixture', version: 1, title: 'A fixture', prompt: 'Describe the result.',
  criteria: [
    { id: 'AC-F.1', label: 'Explain the result.' },
    { id: 'AC-F.2', label: 'Show the evidence.' },
    { id: 'AC-F.3', label: 'Document the limitations.' },
  ],
};
const automated = {
  score: 62, gatePassed: false, checks: scenario.criteria.map(({ id }) => ({ id, passed: false })),
};

function fixture(options = {}) {
  const snapshots = new Map();
  const events = new Map();
  const saved = Promise.withResolvers();
  const store = {
    async create(run) {
      snapshots.set(run.id, structuredClone(run));
      events.set(run.id, []);
    },
    async save(run) {
      snapshots.set(run.id, structuredClone(run));
      if (['completed', 'partial', 'failed', 'cancelled'].includes(run.status)) saved.resolve();
    },
    async get(id) { return structuredClone({ ...snapshots.get(id), events: events.get(id) }); },
    async append(id, event) {
      const log = events.get(id);
      const stored = { ...structuredClone(event), sequence: log.length + 1, occurredAt: new Date().toISOString() };
      log.push(stored);
      return stored;
    },
  };
  const configuration = {
    store,
    env: {},
    gateway: {
      configured: true, models: [{ id: 'first', label: 'First', provider: 'fixture' }],
      run: async () => ({ output: 'An answer.', metrics: {} }),
    },
    catalogue: {
      scenarios: [scenario], materializeScenario: () => scenario, evaluateScenario: () => automated,
    },
    startTelemetry: async () => ({ stop: async () => ({}) }),
    ...options,
  };
  const runner = createRunner(configuration);
  async function start(input = {}) {
    const queued = await runner.create({ scenarioId: scenario.id, modelIds: ['first'], ...input });
    await saved.promise;
    return runner.get(queued.id);
  }
  return { runner, reopen: () => createRunner(configuration), start };
}

const rubric = (reviewer, ratings) => ({ modelId: 'first', reviewer, reason: 'Evidence assessed.', blind: true, ratings });
const rate = (...values) => Object.fromEntries(scenario.criteria.map(({ id }, index) => [id, values[index]]));

test('validates exact recorded criterion IDs and integer ratings on both input paths', async () => {
  const { runner, start } = fixture();
  const completed = await start({ prompt: 'Custom fixture prompt.' });
  const good = rubric('A', rate(1, 2, 5));
  for (const input of [
    { ...good, blind: false }, { ...good, blind: undefined }, { ...good, score: 80 },
    { ...good, ratings: [] }, { ...good, ratings: null }, rubric('A', rate(1, 0, 5)),
    rubric('A', rate(1, 6, 5)), rubric('A', rate(1, 3.5, 5)), rubric('A', rate(1, '3', 5)),
    rubric('A', { 'AC-F.1': 1, 'AC-F.2': 2 }), rubric('A', { ...good.ratings, other: 3 }),
    { modelId: 'first', reviewer: 'A', reason: 'Reviewed.', score: 80, blind: true },
  ]) {
    await assert.rejects(runner.review(completed.id, input), { status: 400 });
  }
  assert.deepEqual((await runner.get(completed.id)).reviews, []);
  const reviewed = await runner.review(completed.id, good);
  assert.equal(reviewed.lanes[0].evaluation.score, null);
  assert.equal(reviewed.lanes[0].reviewedScore, 125 / 3);
  assert.deepEqual(reviewed.reviews[0].ratings, good.ratings);
  assert.equal(reviewed.reviews[0].blind, true);
});

test('keeps all reviews and the automated gate while taking the median of distinct latest rubric reviews', async () => {
  const { runner, reopen, start } = fixture();
  const { id } = await start();
  const legacy = { modelId: 'first', reviewer: 'A', reason: 'Historical score.', score: 90 };
  const initial = await runner.review(id, legacy);
  assert.equal(initial.lanes[0].reviewedScore, 90);
  assert.equal(initial.lanes[0].reviewSummary, undefined);

  await runner.review(id, rubric('A', rate(1, 1, 1)));
  await runner.review(id, rubric('B', rate(5, 5, 5)));
  const corrected = await runner.review(id, rubric(' a ', rate(3, 3, 3)));
  assert.deepEqual(corrected.lanes[0].reviewSummary, { median: 75, spread: 50, reviewerCount: 2 });
  await runner.review(id, rubric('C', rate(4, 4, 4)));
  await runner.review(id, { ...legacy, score: 20 });

  const restored = await reopen().get(id);
  assert.equal(restored.lanes[0].reviewedScore, 75);
  assert.deepEqual(restored.lanes[0].reviewSummary, { median: 75, spread: 50, reviewerCount: 3 });
  assert.deepEqual(restored.lanes[0].evaluation, automated);
  assert.deepEqual(restored.reviews.map(({ previousScore, score }) => [previousScore, score]),
    [[62, 90], [90, 0], [0, 100], [50, 50], [75, 75], [75, 20]]);
  assert.ok(restored.reviews.every(({ sequence }, index, reviews) => !index || sequence > reviews[index - 1].sequence));
  assert.equal(restored.reviews[3].reviewer, 'a');
  assert.equal(restored.reviews[5].ratings, undefined);
});

test('records shared settings and forwards only the selected model overrides', async () => {
  const calls = new Map();
  const models = [
    { id: 'first', label: 'First', provider: 'fixture', efforts: ['low'] },
    { id: 'headers', label: 'Second', provider: 'fixture', efforts: ['high'], cacheReadUsdPerMillion: 0.15 },
    { id: 'no-effort', label: 'No effort', provider: 'fixture', efforts: [] },
    { id: 'route', label: 'Route', provider: 'fixture', steps: ['first', 'headers'], efforts: ['low', 'high'] },
  ];
  const { runner, reopen, start } = fixture({
    gateway: {
      models, configured: true,
      async run({ modelId, settings }) {
        calls.set(modelId, settings);
        return { output: 'An answer.', metrics: {} };
      },
    },
  });
  const input = { scenarioId: scenario.id, modelIds: ['first', 'headers', 'route'] };
  for (const settings of [
    { deadlineMs: 0 }, { timeoutMs: 0.25 }, { timeoutMs: 2 ** 31 }, { maxCostUsd: -1 },
    { timeoutMs: '50' }, { maxCostUsd: '0.10' }, { byModel: null }, { byModel: [] },
    { byModel: { missing: { effort: 'low' } } }, { byModel: { 'no-effort': {} } },
    { byModel: { first: { effort: 'high' } } }, { byModel: { route: { effort: 'medium' } } },
    { byModel: { first: { timeoutMs: -1 } } }, { byModel: { first: { reasoningSummaries: true } } },
    { byModel: { first: { byModel: {} } } }, { effort: 'high' }, { stepSettings: [] },
  ]) {
    await assert.rejects(runner.create({ ...input, settings }), { status: 400 });
  }
  await assert.rejects(runner.create({
    ...input, modelIds: ['no-effort'], settings: { byModel: { 'no-effort': { effort: 'low' } } },
  }), { status: 400 });
  assert.equal(calls.size, 0);
  assert.equal(runner.config.models[1].cacheReadUsdPerMillion, 0.15);

  const settings = {
    temperature: 0, effort: 'low', deadlineMs: 900, timeoutMs: 600, maxCostUsd: 0.25,
    byModel: { headers: { effort: 'high', timeoutMs: 100 }, route: { maxTokens: 512, maxCostUsd: 0.5 } },
  };
  const run = await start({ ...input, settings });
  const { byModel, ...shared } = settings;
  assert.deepEqual(calls.get('first'), shared);
  assert.deepEqual(calls.get('headers'), { ...shared, ...byModel.headers });
  assert.deepEqual(calls.get('route'), { ...shared, ...byModel.route });
  assert.deepEqual(run.settings, settings);
  assert.deepEqual((await reopen().get(run.id)).settings, settings);
});

test('retains partial usage, nullable details and public failure information in the snapshot and journal', async () => {
  const route = { id: 'route', label: 'Route', provider: 'fixture', steps: ['first', 'second'] };
  const known = 0.015;
  const { start } = fixture({
    gateway: {
      models: [route, { id: 'first', label: 'First', provider: 'fixture' },
        { id: 'second', label: 'Second', provider: 'fixture' }],
      configured: true,
      async run({ modelId, onEvent }) {
        if (modelId === 'first') throw new Error('Private unknown exception.');
        const previous = { id: 'first', costUsd: known, knownCostUsd: known, reasoningTokens: 10 };
        const failedStep = {
          id: 'second', label: 'Second', provider: 'fixture', step: 2, knownCostUsd: null,
          costUsd: null, reasoningTokens: null, responseModel: null,
          effectiveSettings: { effort: null, timeoutMs: 75, privateUrl: '/gateway/private' },
          route: '/gateway/private/secret-endpoint', raw: { exception: 'Private error.' },
        };
        await onEvent({ type: 'usage.recorded', modelId: 'second', knownCostUsd: known, costUsd: null, cacheReadTokens: 7 });
        throw Object.assign(new Error('Private provider response.'), {
          name: 'GatewayError', failureKind: 'rate_limited', status: 429, retryAfterMs: 3500,
          retryable: true, internalRoute: '/gateway/private/secret-endpoint',
          metrics: { costUsd: null, knownCostUsd: known, models: [previous], failedStep },
        });
      },
    },
  });
  const done = await start({ modelIds: ['route', 'first'] });
  const [lane, unknown] = done.lanes;
  const failure = { failureKind: 'rate_limited', status: 429, retryAfterMs: 3500, retryable: true };
  assert.equal(lane.status, 'failed');
  assert.deepEqual(lane.failure, failure);
  assert.equal(lane.metrics.knownCostUsd, known);
  assert.equal(lane.metrics.costUsd, null);
  assert.equal(lane.metrics.models[0].reasoningTokens, 10);
  assert.deepEqual(lane.metrics.failedStep.effectiveSettings, { effort: null, timeoutMs: 75 });
  assert.equal(lane.metrics.failedStep.responseModel, null);
  assert.equal(lane.metrics.failedStep.reasoningTokens, null);
  const failed = done.events.find(event => event.type === 'agent.failed');
  assert.equal(failed.modelId, 'second');
  assert.equal(failed.step, 2);
  assert.equal(failed.status, 429);
  assert.deepEqual(failed.metrics, lane.metrics.failedStep);
  assert.deepEqual(done.events.find(event => event.type === 'lane.failed' && event.laneId === 'route').metrics, lane.metrics);
  assert.equal(done.events.find(event => event.type === 'usage.recorded').cacheReadTokens, 7);
  assert.equal(unknown.failure, undefined);
  assert.doesNotMatch(JSON.stringify(done), /Private (?:unknown|provider|error)|\/gateway\/private/);
});

test('runner surfaces specific operator-readable failure messages for HTTP 429 and max_tokens exhaustion', async () => {
  assert.equal(
    gatewayFailureMessage({ name: 'GatewayError', failureKind: 'rate_limited', status: 429 }),
    'Rate limited by upstream provider (HTTP 429).',
  );
  assert.equal(
    gatewayFailureMessage({ name: 'GatewayError', code: 'MAX_TOKENS_EXHAUSTED', stopReason: 'max_tokens', thinkingExhausted: true }),
    'Model exhausted max_tokens during thinking before emitting text.',
  );
  assert.equal(
    gatewayFailureMessage({ name: 'GatewayError', code: 'UPSTREAM_ERROR', status: 503 }),
    'Upstream provider returned HTTP 503.',
  );
  assert.equal(
    gatewayFailureMessage({ name: 'GatewayError', message: 'raw secret detail' }),
    'The model request failed.',
  );

  const { start } = fixture({
    gateway: {
      models: [
        { id: 'rate-limited', label: 'Rate Limited', provider: 'fixture' },
        { id: 'thinking-exhausted', label: 'Thinking Exhausted', provider: 'fixture' },
      ],
      configured: true,
      async run({ modelId }) {
        if (modelId === 'rate-limited') {
          throw Object.assign(new Error('Upstream 429 secret body'), {
            name: 'GatewayError', code: 'UPSTREAM_ERROR', failureKind: 'rate_limited', status: 429, retryable: true,
          });
        }
        throw Object.assign(new Error('Model exhausted max_tokens during thinking'), {
          name: 'GatewayError', code: 'MAX_TOKENS_EXHAUSTED', failureKind: 'upstream_error',
          stopReason: 'max_tokens', thinkingExhausted: true, retryable: false,
        });
      },
    },
  });

  const done = await start({ modelIds: ['rate-limited', 'thinking-exhausted'] });
  const rateLane = done.lanes.find(lane => lane.modelId === 'rate-limited');
  const tokenLane = done.lanes.find(lane => lane.modelId === 'thinking-exhausted');
  assert.equal(rateLane.error, 'Rate limited by upstream provider (HTTP 429).');
  assert.equal(tokenLane.error, 'Model exhausted max_tokens during thinking before emitting text.');
  assert.equal(tokenLane.failure.stopReason, 'max_tokens');
  assert.doesNotMatch(JSON.stringify(done), /Upstream 429 secret body/);
});
