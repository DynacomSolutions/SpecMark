import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createGateway } from '../server/gateway.js';
import { createApplication } from '../server/index.js';

const prompt = 'Synthetic question-flow integration prompt.';
const timeouts = { timeout: 15_000 };
const models = [
  { id: 'baseline', label: 'Baseline', provider: 'Synthetic', inputUsdPerMillion: 1, outputUsdPerMillion: 2 },
  { id: 'draft', label: 'Draft', provider: 'Synthetic', inputUsdPerMillion: 1, outputUsdPerMillion: 2 },
  { id: 'review', label: 'Review', provider: 'Synthetic', inputUsdPerMillion: 1, outputUsdPerMillion: 2 },
  { id: 'route', label: 'Route', provider: 'Synthetic', steps: ['draft', 'review'] },
];
const encode = new TextEncoder();

const frame = (content, costUsd) => `data: ${JSON.stringify({
  choices: [{ delta: content === undefined ? {} : { content } }],
  ...(costUsd !== undefined && { usage: { prompt_tokens: 10, completion_tokens: 5, cost_usd: costUsd } }),
})}\n\n`;

function stream(content, costUsd) {
  return new Response(ReadableStream.from([
    encode.encode(frame(content.slice(0, 12))),
    encode.encode(frame(content.slice(12))),
    encode.encode(frame(undefined, costUsd)),
    encode.encode('data: [DONE]\n\n'),
  ]), { headers: { 'content-type': 'text/event-stream' } });
}

const question = text => JSON.stringify({ specmark_question: 1, text });

async function fixture(t, respond) {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'question-flow-e2e-'));
  const env = {
    HOST: '127.0.0.1', PORT: '0', SPECMARK_DB_PATH: join(dir, 'runs.sqlite'),
    SPECMARK_GATEWAY_URL: 'https://synthetic.gateway/v1', SPECMARK_GATEWAY_KEY: 'synthetic-question-e2e-placeholder',
    SPECMARK_MODELS: JSON.stringify(models),
  };
  const cleanup = new AbortController();
  const calls = [];
  const gateway = createGateway(env, async (url, options) => {
    assert.equal(String(url), 'https://synthetic.gateway/v1/chat/completions');
    const request = JSON.parse(options.body);
    calls.push(request);
    return respond(request, AbortSignal.any([options.signal, cleanup.signal]));
  });
  let app;
  let origin;
  t.after(async () => {
    cleanup.abort();
    try {
      await app?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  async function open() {
    app = await createApplication({
      env, gateway, startTelemetry: async () => ({ stop: async () => ({}) }),
    });
    const { port } = await app.listen();
    origin = `http://127.0.0.1:${port}`;
  }
  await open();
  async function request(path, body, status = 200) {
    const options = body === undefined ? {} : {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(body),
    };
    const response = await fetch(origin + path, { ...options, signal: AbortSignal.timeout(5000) });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  return { calls, request, async restart() { await app.close(); await open(); } };
}

async function waitFor(request, id, predicate) {
  const deadline = performance.now() + 5000;
  let run;
  do {
    run = await request(`/api/runs/${id}`);
    if (predicate(run)) return run;
    await delay(10);
  } while (performance.now() < deadline);
  assert.fail(`Run did not reach the expected state. Last state was ${run.status}.`);
}

function start(request, modelIds, questionMode) {
  return request('/api/runs', {
    scenarioId: 'BM-07', anchorUtc: '2026-07-15T23:30:00Z',
    modelIds, prompt, questionMode,
  }, 202);
}

function finish(request, id) {
  return waitFor(request, id, run => !['queued', 'running'].includes(run.status));
}

function timing({ wallMs, humanWaitMs, activeMs }) {
  return [wallMs, humanWaitMs, activeMs];
}

function attempts(lane) {
  return lane.metrics.attempts.map(attempt => [
    attempt.id, attempt.step, attempt.attempt, attempt.outcome,
    attempt.inputTokens, attempt.outputTokens, attempt.knownCostUsd,
  ]);
}

test('HTTP auto mode instructs the lane to proceed independently and recovers from a question', timeouts, async t => {
  const text = 'Which region should the answer use?';
  const outputs = [question(text), 'Assume Europe and continue.'];
  const { request, calls } = await fixture(t, () => stream(outputs.shift(), 0.01));
  const queued = await start(request, ['baseline'], 'auto');
  const run = await finish(request, queued.id);
  const [lane] = run.lanes;
  assert.equal(run.status, 'completed');
  assert.equal(lane.output, 'Assume Europe and continue.');
  assert.deepEqual(run.pendingQuestions, []);
  assert.equal(run.humanWaitMs, 0);
  assert.equal(lane.humanWaitMs, 0);
  assert.deepEqual(run.events.filter(event => event.type.startsWith('question.')).map(event => [event.type, event.text]),
    [['question.auto_resolved', text]]);
  assert.doesNotMatch(JSON.stringify(run), /specmark_question/);
  assert.deepEqual(attempts(lane), [
    ['baseline', 1, 1, 'question', 10, 5, 0.01],
    ['baseline', 1, 2, 'completed', 10, 5, 0.01],
  ]);
  assert.equal(lane.metrics.knownCostUsd, 0.02);
  assert.deepEqual(calls.map(call => call.model), ['baseline', 'baseline']);
  const [first, retry] = calls.map(call => call.messages[0].content);
  assert.match(first, /Resolve ordinary ambiguities with reasonable assumptions/);
  assert.match(first, /Never seek approval or credentials. Never perform external actions/);
  assert.match(first, /without asking any clarification questions/);
  assert.match(retry, /Choose the most reasonable safe assumption yourself/);
  assert.ok(retry.includes(prompt));
  assert.ok(retry.includes(text));
});

test('HTTP ask mode resolves matching direct and routed questions and excludes only fully stalled run time', timeouts, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-07-15T23:30:00Z') });
  const directAsk = Promise.withResolvers();
  const draft = Promise.withResolvers();
  const reviewAsk = Promise.withResolvers();
  const final = Promise.withResolvers();
  const text = 'Which region?';
  const replies = {
    baseline: [[directAsk.promise, question(text), 0.01], [final.promise, 'Baseline answer for Europe.', 0.02]],
    draft: [[draft.promise, 'Draft answer.', 0.03]],
    review: [[reviewAsk.promise, question(text), 0.04], [final.promise, 'Reviewed answer for Europe.', 0.05]],
  };
  const { request, calls } = await fixture(t, async ({ model }, signal) => {
    const [ready, output, cost] = replies[model].shift();
    await ready;
    signal.throwIfAborted();
    return stream(output, cost);
  });
  const queued = await start(request, ['baseline', 'route'], 'ask');
  const path = `/api/runs/${queued.id}`;
  await waitFor(request, queued.id, run => run.lanes.every(lane => lane.status === 'running'));

  t.mock.timers.tick(10);
  directAsk.resolve();
  const first = await waitFor(request, queued.id, run => run.pendingQuestions.length === 1);
  const [direct] = first.pendingQuestions;
  assert.deepEqual([direct.laneId, direct.modelId, direct.step, direct.scope, direct.blocking],
    ['baseline', 'baseline', 1, 'main', true]);

  t.mock.timers.tick(30);
  draft.resolve();
  await waitFor(request, queued.id, run => run.events.some(event =>
    event.type === 'agent.completed' && event.modelId === 'draft'));
  const progressing = await request(path);
  assert.equal(progressing.pendingQuestions[0].id, direct.id);
  assert.deepEqual(timing(progressing), [40, 0, 40]);
  assert.deepEqual(progressing.lanes.map(timing), [[40, 30, 10], [40, 0, 40]]);

  t.mock.timers.tick(20);
  reviewAsk.resolve();
  const stalled = await waitFor(request, queued.id, run => run.pendingQuestions.length === 2);
  const routed = stalled.pendingQuestions.find(item => item.laneId === 'route');
  assert.deepEqual([routed.modelId, routed.step, routed.scope, routed.blocking], ['review', 2, 'subagent', true]);
  assert.deepEqual(stalled.events.filter(event => event.type === 'question.asked').map(event =>
    [event.questionId, event.concurrentLaneIds, event.runBlocked]),
    [[direct.id, ['route'], false], [routed.id, [], true]]);

  t.mock.timers.tick(40);
  const reloaded = await request(path);
  assert.deepEqual(reloaded.pendingQuestions, stalled.pendingQuestions);
  assert.deepEqual(timing(reloaded), [100, 40, 60]);
  assert.deepEqual(reloaded.lanes.map(timing), [[100, 90, 10], [100, 40, 60]]);
  const answered = await request(path + '/answers', { questionId: direct.id, answer: 'Europe' });
  assert.deepEqual(answered.pendingQuestions, []);
  assert.deepEqual(answered.events.filter(event => event.type === 'question.answered').map(event =>
    [event.questionId, event.answer, event.reused ?? false]), [[direct.id, 'Europe', false], [routed.id, 'Europe', true]]);
  await request(path + '/answers', { questionId: routed.id, answer: 'Asia' }, 409);

  t.mock.timers.tick(25);
  final.resolve();
  const finished = await finish(request, queued.id);
  assert.equal(finished.status, 'completed');
  assert.deepEqual(timing(finished), [125, 40, 85]);
  assert.deepEqual(finished.lanes.map(timing), [[125, 90, 35], [125, 40, 85]]);
  assert.deepEqual(finished.lanes.map(lane => lane.output), ['Baseline answer for Europe.', 'Reviewed answer for Europe.']);
  assert.doesNotMatch(JSON.stringify(finished), /specmark_question/);
  assert.deepEqual(finished.events.map(event => event.sequence), finished.events.map((_, index) => index + 1));
  const route = finished.lanes.find(lane => lane.modelId === 'route');
  assert.deepEqual(attempts(route), [
    ['draft', 1, 1, 'completed', 10, 5, 0.03],
    ['review', 2, 1, 'question', 10, 5, 0.04],
    ['review', 2, 2, 'completed', 10, 5, 0.05],
  ]);
  assert.equal(route.metrics.knownCostUsd, 0.12);
  assert.equal(route.metrics.costUsd, 0.12);
  for (const model of ['baseline', 'review']) {
    const retry = calls.findLast(call => call.model === model);
    assert.match(retry.messages[0].content, /"answer":"Europe"/);
  }
});

test('HTTP cancellation closes a blocked question and persists the run after the application reopens', timeouts, async t => {
  const { request, restart, calls } = await fixture(t, () => stream(question('Which region?'), 0.01));
  const queued = await start(request, ['baseline'], 'ask');
  const path = `/api/runs/${queued.id}`;
  const blocked = await waitFor(request, queued.id, run => run.pendingQuestions.length === 1);
  const [pending] = blocked.pendingQuestions;
  assert.equal(blocked.status, 'running');
  assert.equal(calls.length, 1);

  const cancelled = await request(path + '/cancel', {});
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.lanes[0].status, 'cancelled');
  assert.deepEqual(cancelled.pendingQuestions, []);
  assert.deepEqual(cancelled.events.filter(event => event.type === 'question.cancelled').map(event => event.questionId),
    [pending.id]);
  assert.deepEqual(attempts(cancelled.lanes[0]), [['baseline', 1, 1, 'question', 10, 5, 0.01]]);
  assert.equal(cancelled.lanes[0].metrics.knownCostUsd, 0.01);

  await restart();
  assert.deepEqual(await request(path), cancelled);
  await request(path + '/answers', { questionId: pending.id, answer: 'Europe' }, 409);
  assert.equal(calls.length, 1);
});
