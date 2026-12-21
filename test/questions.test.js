import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHttpServer } from '../server/http.js';
import { createRunner } from '../server/runner.js';
import { createStore } from '../server/store.js';

const models = [
  { id: 'writer', label: 'Writer', provider: 'fixture' },
  { id: 'reviewer', label: 'Reviewer', provider: 'fixture' },
  { id: 'route', label: 'Route', provider: 'fixture', steps: ['writer', 'reviewer'] },
];
const scenario = { id: 'fixture', version: 1, title: 'Fixture', prompt: 'Write a plan.', criteria: [] };
const finished = new Set(['completed', 'cancelled', 'failed', 'partial']);
const result = { output: 'The plan.', metrics: { latencyMs: 60, costUsd: 0.01 } };

async function fixture(t, run, cleanup) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-22T00:00:00Z') });
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-questions-'));
  const env = { SPECMARK_DB_PATH: join(dir, 'state.db') };
  const observed = [];
  const listeners = new Set();
  const replicas = [];
  t.after(async () => {
    cleanup?.();
    await Promise.all(replicas.map(replica => replica.close()));
    await rm(dir, { recursive: true });
  });
  async function replica(gatewayRun) {
    const store = await createStore(env);
    const append = store.append;
    const transition = store.transition;
    function notify(entry) {
      observed.push(entry);
      for (const listener of listeners) listener(entry);
    }
    store.append = async (id, event) => {
      const saved = await append(id, event);
      if (saved.type.startsWith('question.')) notify(saved);
      return saved;
    };
    store.transition = async (id, event, deriveSnapshot) => {
      const saved = await transition(id, event, deriveSnapshot);
      notify({ type: 'snapshot', run: await store.get(id) });
      return saved;
    };
    const runner = createRunner({
      env, store, gateway: { configured: true, models, run: gatewayRun },
      catalogue: {
        scenarios: [scenario], materializeScenario: () => scenario,
        evaluateScenario(_, output, metrics) {
          return { score: metrics.latencyMs, checks: [] };
        },
      },
      startTelemetry: async () => ({ stop: async () => ({}) }),
    });
    const server = await createHttpServer({ runner, env });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    let closing;
    const api = {
      get: async id => (await fetch(origin + '/api/runs/' + id)).json(),
      post: (path, body, headers) => fetch(origin + '/api/runs' + path, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
      close() {
        closing ??= (async () => {
          runner.beginDrain();
          await new Promise(resolve => server.close(resolve));
          await runner.drain();
          await store.close();
        })();
        return closing;
      },
    };
    replicas.push(api);
    return api;
  }
  function waitFor(matches) {
    const existing = observed.find(matches);
    if (existing) return Promise.resolve(existing);
    return new Promise(resolve => {
      const listener = event => {
        if (!matches(event)) return;
        listeners.delete(listener);
        resolve(event);
      };
      listeners.add(listener);
    });
  }
  const owner = await replica(run);
  return {
    ...owner,
    replica: () => replica(() => assert.fail('A second worker must never launch duplicate inference.')),
    advance: ms => t.mock.timers.setTime(Date.now() + ms),
    question: laneId => waitFor(event => event.type === 'question.asked' && event.laneId === laneId),
    laneDone: laneId => waitFor(event => event.type === 'snapshot'
      && event.run.lanes.some(lane => lane.modelId === laneId && lane.status === 'completed')),
    completed: id => waitFor(event => event.type === 'snapshot' && event.run.id === id && finished.has(event.run.status)),
    async start(modelIds, questionMode = 'ask') {
      const response = await owner.post('', { scenarioId: scenario.id, modelIds, questionMode });
      assert.equal(response.status, 202);
      return (await response.json()).id;
    },
  };
}

test('a routed question pauses its lane while another lane works and resumes through another HTTP instance', async t => {
  const release = Promise.withResolvers();
  const answered = [];
  const api = await fixture(t, async ({ modelId, questionMode, onQuestion, onEvent }) => {
    assert.equal(questionMode, 'ask');
    if (modelId === 'writer') {
      await release.promise;
      await onEvent({ type: 'output.delta', text: 'Independent progress.\n' });
    } else {
      answered.push(await onQuestion({ text: 'Use fixture data or Bearer test-value?', modelId: 'reviewer',
        step: 2, blocking: false, scope: 'main' }));
    }
    return result;
  }, release.resolve);
  const other = await api.replica();
  const id = await api.start(['writer', 'route']);
  const asked = await api.question('route');
  const path = '/' + id + '/answers';
  assert.equal(asked.scope, 'subagent');
  assert.equal(asked.blocking, true);
  assert.equal(asked.runBlocked, false);
  assert.deepEqual(asked.concurrentLaneIds, ['writer']);
  api.advance(100);
  const active = await other.get(id);
  assert.deepEqual(active.pendingQuestions, [{
    id: asked.questionId, laneId: 'route', modelId: 'reviewer', step: 2,
    text: 'Use fixture data or [REDACTED]?', scope: 'subagent', askedAt: asked.occurredAt, blocking: true,
  }]);
  assert.deepEqual(active.lanes.map(lane => [lane.activeMs, lane.humanWaitMs]), [[100, 0], [0, 100]]);
  assert.deepEqual([active.activeMs, active.humanWaitMs], [100, 0]);
  release.resolve();
  await api.laneDone('writer');
  api.advance(300);
  const stalled = await other.get(id);
  assert.deepEqual(stalled.lanes.map(lane => [lane.wallMs, lane.activeMs, lane.humanWaitMs]),
    [[100, 100, 0], [400, 0, 400]]);
  assert.deepEqual([stalled.wallMs, stalled.activeMs, stalled.humanWaitMs], [400, 100, 300]);

  const answer = { questionId: asked.questionId, answer: 'Use fixture data.' };
  assert.equal((await other.post(path, answer, { Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await other.post(path, { ...answer, answer: 'Bearer forbidden' })).status, 400);
  assert.equal((await other.post(path, { ...answer, modelId: 'writer' })).status, 400);
  const response = await other.post(path, answer);
  assert.equal(response.status, 200);
  const updated = await response.json();
  assert.deepEqual(updated.pendingQuestions, []);
  assert.equal(updated.events.find(event => event.type === 'question.answered').questionId, asked.questionId);
  await api.completed(id);
  const done = await other.get(id);
  assert.deepEqual(answered, [answer.answer]);
  assert.equal(done.questionMode, 'ask');
  assert.equal(done.status, 'completed');
  assert.equal(done.lanes[1].evaluation.score, result.metrics.latencyMs);
  assert.equal(done.lanes[1].metrics.costUsd, result.metrics.costUsd);
  assert.doesNotMatch(JSON.stringify(done), /test-value|forbidden/);
  assert.equal((await other.post(path, answer)).status, 409);
});

test('simultaneous and later repeated questions reuse the first decision and count overlapping waits once', async t => {
  const releaseReviewer = Promise.withResolvers();
  const values = [];
  const api = await fixture(t, async ({ modelId, onQuestion }) => {
    if (modelId === 'reviewer') await releaseReviewer.promise;
    values.push(await onQuestion({ text: '__proto__', modelId, step: 1 }));
    if (modelId === 'writer') values.push(await onQuestion({ text: '__PROTO__?', modelId, step: 1 }));
    return result;
  }, releaseReviewer.resolve);
  const id = await api.start(['writer', 'reviewer']);
  const first = await api.question('writer');
  api.advance(100);
  releaseReviewer.resolve();
  const second = await api.question('reviewer');
  api.advance(200);
  assert.equal(first.runBlocked, false);
  assert.equal(second.runBlocked, true);
  assert.equal(first.scope, 'main');
  const pending = await api.get(id);
  assert.equal(pending.humanWaitMs, 200);
  assert.deepEqual(pending.lanes.map(lane => lane.humanWaitMs), [300, 200]);
  const path = '/' + id + '/answers';
  const replies = await Promise.all([
    api.post(path, { questionId: first.questionId, answer: 'Use A.' }),
    api.post(path, { questionId: second.questionId, answer: 'Use B.' }),
  ]);
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 409]);
  await api.completed(id);
  const done = await api.get(id);
  assert.equal(new Set(values).size, 1);
  assert.equal(values.length, 3);
  const asked = done.events.filter(event => event.type === 'question.asked');
  const answers = done.events.filter(event => event.type === 'question.answered');
  assert.equal(asked.length, 3);
  assert.deepEqual(asked.map(event => event.questionId).sort(), answers.map(event => event.questionId).sort());
  assert.equal(done.humanWaitMs, 200);
  assert.deepEqual(done.lanes.map(lane => lane.humanWaitMs), [300, 200]);
});

test('remote cancel and local drain settle outstanding question callbacks', async t => {
  const api = await fixture(t, async ({ modelId, onQuestion }) => {
    await onQuestion({ text: 'Which format?', modelId, step: 1 });
    assert.fail('Cancelled work must not continue.');
  });
  const other = await api.replica();
  const id = await api.start(['writer']);
  await api.question('writer');
  api.advance(500);
  const response = await other.post('/' + id + '/cancel', {});
  assert.equal(response.status, 200);
  const cancelled = await response.json();
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.humanWaitMs, 500);
  assert.deepEqual(cancelled.pendingQuestions, []);
  assert.ok(cancelled.events.some(event => event.type === 'question.cancelled'));

  const next = await api.start(['reviewer']);
  await api.question('reviewer');
  await api.close();
  const drained = await other.get(next);
  assert.equal(drained.status, 'cancelled');
  assert.deepEqual(drained.pendingQuestions, []);
  assert.ok(drained.events.some(event => event.type === 'question.cancelled'));
});

test('automatic mode delegates recovery and an omitted mode preserves the direct protocol', async t => {
  const api = await fixture(t, async ({ modelId, questionMode, onQuestion, onEvent }) => {
    assert.equal(onQuestion, undefined);
    if (questionMode === 'auto') {
      await onEvent({ type: 'question.auto_resolved', text: 'Which format?', modelId, step: 1, attempt: 1 });
    } else assert.equal(questionMode, undefined);
    return result;
  });
  assert.equal((await api.post('', { scenarioId: scenario.id, modelIds: ['writer'], questionMode: 'direct' })).status, 400);
  const auto = await api.start(['writer'], 'auto');
  await api.completed(auto);
  const resolved = await api.get(auto);
  assert.equal(resolved.humanWaitMs, 0);
  assert.deepEqual(resolved.pendingQuestions, []);
  assert.ok(resolved.events.some(event => event.type === 'question.auto_resolved' && event.attempt === 1));
  const response = await api.post('', { scenarioId: scenario.id, modelIds: ['writer'] });
  assert.equal(response.status, 202);
  const direct = (await response.json()).id;
  await api.completed(direct);
  assert.equal((await api.get(direct)).questionMode, undefined);
});
