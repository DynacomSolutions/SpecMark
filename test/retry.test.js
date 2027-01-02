import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApplication } from '../server/index.js';
import { createStore } from '../server/store.js';
import { exampleOutput } from '../src/scenarios.js';
import { apiClient, hasRetryableLanes, isLaneRetryable, retryableLanes } from '../src/ui/runs.js';
import { buildLane } from '../src/ui/view.js';
import { createBenchmarksView } from '../src/ui/benchmarks.js';

const models = [
  { id: 'first', label: 'First', provider: 'test' },
  { id: 'second', label: 'Second', provider: 'test' },
  { id: 'third', label: 'Third', provider: 'test' },
];
const settings = { temperature: 0, effort: 'medium', maxTokens: 1024 };
const metrics = { inputTokens: 12, outputTokens: 5, latencyMs: 400, ttftMs: 50, costUsd: 0.0001, resourceUnits: 10 };

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-retry-'));
  const env = { HOST: '127.0.0.1', PORT: '0', SPECMARK_DB_PATH: join(dir, 'state.db'), ...options.env };
  const store = await createStore({ ...env, NODE_ENV: 'test' });
  const terminalCounts = new Map();
  let terminalWaiters = [];
  const transition = store.transition;
  store.transition = async (id, event, deriveSnapshot) => {
    const saved = await transition(id, event, deriveSnapshot);
    if (['run.completed', 'run.partial', 'run.failed', 'run.cancelled'].includes(saved.type)) {
      const count = (terminalCounts.get(id) ?? 0) + 1;
      terminalCounts.set(id, count);
      const ready = terminalWaiters.filter(item => item.id === id && count >= item.targetCount);
      terminalWaiters = terminalWaiters.filter(item => !(item.id === id && count >= item.targetCount));
      for (const item of ready) item.resolve(saved);
    }
    return saved;
  };
  function waitForTerminal(id, targetCount = (terminalCounts.get(id) ?? 0) + 1) {
    if ((terminalCounts.get(id) ?? 0) >= targetCount) return Promise.resolve();
    const deferred = Promise.withResolvers();
    terminalWaiters.push({ id, targetCount, resolve: deferred.resolve });
    return deferred.promise;
  }
  const app = await createApplication({
    env,
    store,
    startTelemetry: async () => ({ async stop({ storageBytes }) { return { durationMs: 10, storageBytes }; } }),
    gateway: options.gateway ?? { models, configured: true, run: options.run ?? (async () => ({ output: exampleOutput('BM-01'), metrics })) },
  });
  t.after(async () => {
    options.cleanup?.();
    await app.close();
    await rm(dir, { recursive: true });
  });
  const { port } = await app.listen();
  const base = 'http://127.0.0.1:' + port;
  const get = path => fetch(base + path);
  const post = (path, data = {}, headers = {}) => fetch(base + path, {
    method: 'POST',
    headers: { Origin: env.SPECMARK_ORIGIN ?? base, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(data),
  });
  const read = async id => (await get('/api/runs/' + id)).json();
  return { app, base, env, get, post, read, store, waitForTerminal };
}

test('POST /api/runs/:runId/lanes/:modelId/retry resets only the failed lane in-place and preserves completed siblings', async t => {
  const calls = [];
  let failFirst = true;
  const api = await fixture(t, {
    async run({ modelId, onEvent }) {
      calls.push(modelId);
      if (modelId === 'first' && failFirst) {
        await onEvent({ type: 'output.delta', text: 'partial failed text\n' });
        throw new Error('transient upstream failure');
      }
      await onEvent({ type: 'output.delta', text: `${modelId} answer\n` });
      return { output: exampleOutput('BM-01'), metrics };
    },
  });

  const createRes = await api.post('/api/runs', { scenarioId: 'BM-01', modelIds: ['first', 'second'], settings });
  assert.equal(createRes.status, 202);
  const created = await createRes.json();
  await api.waitForTerminal(created.id, 1);

  const partial = await api.read(created.id);
  assert.equal(partial.status, 'partial');
  assert.equal(partial.lanes[0].status, 'failed');
  assert.equal(partial.lanes[1].status, 'completed');
  const siblingFinishedAt = partial.lanes[1].finishedAt;
  const siblingEval = structuredClone(partial.lanes[1].evaluation);

  // Completed sibling cannot be retried (409).
  const completedRetry = await api.post(`/api/runs/${created.id}/lanes/second/retry`, {});
  assert.equal(completedRetry.status, 409);

  // Unknown run or model returns 404.
  assert.equal((await api.post(`/api/runs/00000000-0000-4000-8000-000000000000/lanes/first/retry`, {})).status, 404);
  assert.equal((await api.post(`/api/runs/${created.id}/lanes/nonexistent/retry`, {})).status, 404);

  // Retry the failed lane.
  failFirst = false;
  const donePromise = api.waitForTerminal(created.id, 2);
  const retryRes = await api.post(`/api/runs/${created.id}/lanes/first/retry`, {});
  assert.equal(retryRes.status, 202);
  const retriedSnapshot = await retryRes.json();
  assert.equal(retriedSnapshot.status, 'running');
  assert.equal(retriedSnapshot.lanes[0].status, 'queued');
  assert.equal(retriedSnapshot.lanes[0].output, '');
  assert.equal(retriedSnapshot.lanes[0].error, undefined);
  assert.equal(retriedSnapshot.lanes[0].evaluation, null);
  assert.equal(retriedSnapshot.lanes[1].status, 'completed');
  assert.equal(retriedSnapshot.lanes[1].finishedAt, siblingFinishedAt);

  await donePromise;
  const completed = await api.read(created.id);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.lanes[0].status, 'completed');
  assert.equal(completed.lanes[0].error, undefined);
  assert.equal(typeof completed.lanes[0].evaluation?.score, 'number');
  // Sibling lane was NOT re-executed and kept its exact state.
  assert.equal(completed.lanes[1].finishedAt, siblingFinishedAt);
  assert.deepEqual(completed.lanes[1].evaluation, siblingEval);
  assert.deepEqual(calls, ['first', 'second', 'first']);
  assert.ok(completed.events.some(event => event.type === 'lane.retried' && event.laneId === 'first'));

  // Persists cleanly across reopen.
  await api.app.close();
  const reopened = await createApplication({ env: api.env, gateway: { models, configured: false } });
  try {
    const persisted = await reopened.runner.get(created.id);
    assert.equal(persisted.status, 'completed');
    assert.equal(persisted.lanes[0].status, 'completed');
    assert.equal(persisted.lanes[1].finishedAt, siblingFinishedAt);
  } finally {
    await reopened.close();
  }
});

test('POST /api/runs/:runId/retry retries failed, cancelled, and truncated lanes while preserving clean siblings', async t => {
  const calls = [];
  let attempt = 1;
  const api = await fixture(t, {
    async run({ modelId }) {
      calls.push(`${attempt}:${modelId}`);
      if (attempt === 1) {
        if (modelId === 'first') throw new Error('first failed');
        if (modelId === 'second') {
          return { output: exampleOutput('BM-01'), metrics: { ...metrics, stopReason: 'max_tokens', truncated: true } };
        }
      }
      return { output: exampleOutput('BM-01'), metrics };
    },
  });

  const createRes = await api.post('/api/runs', { scenarioId: 'BM-01', modelIds: ['first', 'second', 'third'], settings });
  const created = await createRes.json();
  await api.waitForTerminal(created.id, 1);

  const initial = await api.read(created.id);
  assert.equal(initial.status, 'partial');
  assert.equal(initial.lanes[0].status, 'failed');
  assert.equal(initial.lanes[1].status, 'completed');
  assert.equal(initial.lanes[1].truncated, true);
  assert.equal(initial.lanes[2].status, 'completed');
  assert.equal(initial.lanes[2].truncated, undefined);

  // List reports hasTruncated for runs with truncated lanes.
  const list = await (await api.get('/api/runs')).json();
  assert.equal(list.runs[0].hasTruncated, true);

  // Retry the run (should retry failed 'first' and truncated 'second', skipping clean 'third').
  attempt = 2;
  const donePromise = api.waitForTerminal(created.id, 2);
  const retryRes = await api.post(`/api/runs/${created.id}/retry`, {});
  assert.equal(retryRes.status, 202);
  const accepted = await retryRes.json();
  assert.equal(accepted.status, 'running');
  assert.equal(accepted.lanes[0].status, 'queued');
  assert.equal(accepted.lanes[1].status, 'queued');
  assert.equal(accepted.lanes[1].truncated, undefined);
  assert.equal(accepted.lanes[2].status, 'completed');

  await donePromise;
  const finalRun = await api.read(created.id);
  assert.equal(finalRun.status, 'completed');
  assert.ok(finalRun.lanes.every(lane => lane.status === 'completed' && !lane.truncated));
  assert.deepEqual(calls, ['1:first', '1:second', '1:third', '2:first', '2:second']);

  // Retrying when all lanes completed cleanly returns 409.
  const noOpRetry = await api.post(`/api/runs/${created.id}/retry`, {});
  assert.equal(noOpRetry.status, 409);
  assert.equal((await api.post('/api/runs/00000000-0000-4000-8000-000000000000/retry', {})).status, 404);
});

test('POST /api/runs/:runId/lanes/:modelId/retry rejects active lanes with 409 and allows retrying a failed sibling while run is active', async t => {
  const releaseSecond = Promise.withResolvers();
  const secondStarted = Promise.withResolvers();
  const firstFailed = Promise.withResolvers();
  let failFirst = true;

  const api = await fixture(t, {
    cleanup: releaseSecond.resolve,
    async run({ modelId }) {
      if (modelId === 'second') {
        secondStarted.resolve();
        await releaseSecond.promise;
        return { output: exampleOutput('BM-01'), metrics };
      }
      if (failFirst) {
        failFirst = false;
        setTimeout(() => firstFailed.resolve(), 10);
        throw new Error('first failed quickly');
      }
      return { output: exampleOutput('BM-01'), metrics };
    },
  });

  const createRes = await api.post('/api/runs', { scenarioId: 'BM-01', modelIds: ['first', 'second'], settings });
  const created = await createRes.json();
  await Promise.all([secondStarted.promise, firstFailed.promise]);

  // Wait briefly for first's lane.failed transition to commit.
  let snapshot;
  for (let i = 0; i < 30; i++) {
    snapshot = await api.read(created.id);
    if (snapshot.lanes[0].status === 'failed') break;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.equal(snapshot.lanes[0].status, 'failed');
  assert.equal(snapshot.lanes[1].status, 'running');

  // Cannot retry a running lane (409) or retry the whole run while active (409).
  assert.equal((await api.post(`/api/runs/${created.id}/lanes/second/retry`, {})).status, 409);
  assert.equal((await api.post(`/api/runs/${created.id}/retry`, {})).status, 409);

  // Can retry the failed sibling while second is still running.
  const donePromise = api.waitForTerminal(created.id, 1);
  const laneRetryRes = await api.post(`/api/runs/${created.id}/lanes/first/retry`, {});
  assert.equal(laneRetryRes.status, 202);
  releaseSecond.resolve();
  await donePromise;

  const finished = await api.read(created.id);
  assert.equal(finished.status, 'completed');
  assert.ok(finished.lanes.every(lane => lane.status === 'completed'));
});

test('GET /api/runs/:runId/events streams live SSE events during a lane retry', async t => {
  const releaseRetry = Promise.withResolvers();
  let failOnce = true;
  const api = await fixture(t, {
    cleanup: releaseRetry.resolve,
    async run({ onEvent }) {
      if (failOnce) {
        failOnce = false;
        throw new Error('initial failure');
      }
      await releaseRetry.promise;
      await onEvent({ type: 'output.delta', text: 'streamed retry line\n' });
      return { output: exampleOutput('BM-01'), metrics };
    },
  });

  const createRes = await api.post('/api/runs', { scenarioId: 'BM-01', modelIds: ['first'], settings });
  const created = await createRes.json();
  await api.waitForTerminal(created.id, 1);

  // 404 for missing run SSE stream.
  assert.equal((await api.get('/api/runs/00000000-0000-4000-8000-000000000000/events')).status, 404);

  const sseController = new AbortController();
  const sseResponse = await fetch(`${api.base}/api/runs/${created.id}/events`, { signal: sseController.signal });
  assert.equal(sseResponse.status, 200);
  assert.match(sseResponse.headers.get('content-type'), /^text\/event-stream/);

  const receivedTypes = [];
  const reader = sseResponse.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const gotTerminal = Promise.withResolvers();

  (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const match = /^event:\s*(.+)$/m.exec(frame);
          if (match) {
            receivedTypes.push(match[1].trim());
            if (match[1].trim() === 'run.completed') gotTerminal.resolve();
          }
        }
      }
    } catch { /* aborted after completion */ }
  })();

  const retryRes = await api.post(`/api/runs/${created.id}/lanes/first/retry`, {});
  assert.equal(retryRes.status, 202);
  releaseRetry.resolve();
  await gotTerminal.promise;
  sseController.abort();

  assert.ok(receivedTypes.includes('run.snapshot'));
  assert.ok(receivedTypes.includes('lane.retried'));
  assert.ok(receivedTypes.includes('lane.started'));
  assert.ok(receivedTypes.includes('output.delta'));
  assert.ok(receivedTypes.includes('lane.completed'));
  assert.ok(receivedTypes.includes('run.completed'));
});

test('frontend retry helpers, apiClient, buildLane, and benchmarks view render and trigger retry actions', async () => {
  // 1. apiClient endpoints
  const calls = [];
  const api = apiClient(async (path, options) => {
    calls.push([path, options.method ?? 'GET', options.body && JSON.parse(options.body)]);
    return Response.json({ ok: true });
  });
  await api.retryRun('run-1');
  await api.retryLane('run-1', 'openrouter/model-a');
  assert.deepEqual(calls, [
    ['./api/runs/run-1/retry', 'POST', {}],
    ['./api/runs/run-1/lanes/openrouter%2Fmodel-a/retry', 'POST', {}],
  ]);

  // 2. Retryability helpers
  assert.equal(isLaneRetryable({ status: 'failed' }), true);
  assert.equal(isLaneRetryable({ status: 'cancelled' }), true);
  assert.equal(isLaneRetryable({ status: 'completed', truncated: true }), true);
  assert.equal(isLaneRetryable({ status: 'completed', stopReason: 'max_tokens' }), true);
  assert.equal(isLaneRetryable({ status: 'completed' }), false);
  assert.equal(isLaneRetryable({ status: 'running' }), false);
  assert.equal(isLaneRetryable({ status: 'queued' }), false);

  const partialRun = {
    id: 'run-partial',
    status: 'partial',
    lanes: [
      { modelId: 'a', status: 'failed', error: 'Boom' },
      { modelId: 'b', status: 'completed', output: 'Good' },
      { modelId: 'c', status: 'completed', truncated: true, stopReason: 'max_tokens', output: 'Cut' },
    ],
  };
  assert.deepEqual(retryableLanes(partialRun).map(l => l.modelId), ['a', 'c']);
  assert.equal(hasRetryableLanes(partialRun), true);
  assert.equal(hasRetryableLanes({ id: 'r', status: 'running', lanes: [{ status: 'failed' }] }), false);
  assert.equal(hasRetryableLanes({ id: 'r', status: 'completed', lanes: [{ status: 'completed' }] }), false);
  assert.equal(hasRetryableLanes({ id: 'r', status: 'completed', hasTruncated: true }), true);

  // 3. Minimal DOM harness for buildLane and createBenchmarksView
  function createMockNode(tag) {
    const listeners = new Map();
    const attrs = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      children: [],
      dataset: {},
      textContent: '',
      disabled: false,
      hidden: false,
      value: '',
      options: [],
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.get(name) ?? null; },
      append(...items) {
        for (const item of items) {
          if (item === null || item === undefined || item === false) continue;
          if (typeof item === 'string') {
            this.textContent += item;
          } else {
            this.children.push(item);
            this.textContent += item.textContent ?? '';
          }
        }
      },
      replaceChildren(...items) {
        this.children = [];
        this.textContent = '';
        this.append(...items);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      click() {
        if (this.disabled) return;
        this.onclick?.();
        for (const fn of listeners.get('click') ?? []) fn();
      },
      findAll(predicate) {
        const out = [];
        const walk = (el) => {
          if (predicate(el)) out.push(el);
          for (const child of el.children ?? []) walk(child);
        };
        walk(this);
        return out;
      },
    };
    return node;
  }

  const prevDocument = globalThis.document;
  const prevOption = globalThis.Option;
  globalThis.document = {
    createElement: tag => createMockNode(tag),
    createElementNS: (_ns, tag) => createMockNode(tag),
    createTextNode: text => String(text),
  };
  globalThis.Option = function Option(text, value) { return { text, value }; };
  try {
    // buildLane renders Retry button on failed lane and triggers callback
    const retriedLanes = [];
    const failedLaneNode = buildLane(
      partialRun,
      partialRun.lanes[0],
      { id: 'a', label: 'Model A' },
      () => {},
      {},
      () => {},
      false,
      { onRetryLane: id => retriedLanes.push(id), retryingLanes: new Set() },
    );
    const failedRetryBtns = failedLaneNode.findAll(el => el.className === 'lane-retry-button');
    assert.equal(failedRetryBtns.length, 1);
    assert.equal(failedRetryBtns[0].disabled, false);
    failedRetryBtns[0].click();
    assert.deepEqual(retriedLanes, ['a']);

    // buildLane disables Retry button while retrying
    const retryingNode = buildLane(
      partialRun,
      partialRun.lanes[0],
      { id: 'a', label: 'Model A' },
      () => {},
      {},
      () => {},
      false,
      { onRetryLane: id => retriedLanes.push(id), retryingLanes: new Set(['a']) },
    );
    const disabledBtns = retryingNode.findAll(el => el.className === 'lane-retry-button');
    assert.equal(disabledBtns.length, 1);
    assert.equal(disabledBtns[0].disabled, true);

    // buildLane omits Retry button on clean completed lane
    const cleanLaneNode = buildLane(
      partialRun,
      partialRun.lanes[1],
      { id: 'b', label: 'Model B' },
      () => {},
      {},
      () => {},
      false,
      { onRetryLane: () => {}, retryingLanes: new Set() },
    );
    assert.equal(cleanLaneNode.findAll(el => el.className === 'lane-retry-button').length, 0);

    // buildLane renders Retry button on truncated completed lane
    const truncatedLaneNode = buildLane(
      partialRun,
      partialRun.lanes[2],
      { id: 'c', label: 'Model C' },
      () => {},
      {},
      () => {},
      false,
      { onRetryLane: () => {}, retryingLanes: new Set() },
    );
    assert.equal(truncatedLaneNode.findAll(el => el.className === 'lane-retry-button').length, 1);

    // createBenchmarksView renders Retry button on retryable runs in live mode and calls onRetryRun
    const listEl = createMockNode('div');
    const selectedRuns = [];
    const retriedRuns = [];
    const loadedCursors = [];
    const view = createBenchmarksView({ list: listEl }, {
      onSelectRun: r => selectedRuns.push(r.id),
      onRetryRun: r => retriedRuns.push(r.id),
      onLoadMore: cursor => loadedCursors.push(cursor),
    });
    view.setRuns([
      { id: 'run-failed', status: 'failed', createdAt: '2026-12-22T00:00:00Z', modelIds: ['first'], scenario: { id: 'BM-01', title: 'One', version: 1 } },
      { id: 'run-clean', status: 'completed', createdAt: '2026-12-22T00:00:00Z', modelIds: ['first'], scenario: { id: 'BM-01', title: 'Two', version: 1 } },
      { id: 'run-trunc', status: 'completed', hasTruncated: true, createdAt: '2026-12-22T00:00:00Z', modelIds: ['first'], scenario: { id: 'BM-01', title: 'Three', version: 1 } },
      { id: 'run-active', status: 'running', createdAt: '2026-12-22T00:00:00Z', modelIds: ['first'], scenario: { id: 'BM-01', title: 'Four', version: 1 } },
    ], { live: true, nextCursor: 'cursor-page-2' });

    const retryButtons = listEl.findAll(el => el.className === 'benchmark-run-retry');
    assert.deepEqual(retryButtons.map(btn => btn.dataset.retryRunId), ['run-failed', 'run-trunc']);
    retryButtons[0].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(retriedRuns, ['run-failed']);
    assert.deepEqual(selectedRuns, []);

    const loadMoreButtons = listEl.findAll(el => el.className === 'benchmarks-load-more');
    assert.equal(loadMoreButtons.length, 1);
    loadMoreButtons[0].click();
    assert.deepEqual(loadedCursors, ['cursor-page-2']);

    view.appendRuns([
      { id: 'run-page-2', status: 'completed', createdAt: '2026-12-21T00:00:00Z', modelIds: ['first'], scenario: { id: 'BM-01', title: 'Five', version: 1 } },
    ], { nextCursor: null });
    assert.equal(listEl.findAll(el => el.className === 'benchmark-run-card').length, 5);
    assert.equal(listEl.findAll(el => el.className === 'benchmarks-load-more').length, 0);
  } finally {
    globalThis.document = prevDocument;
    globalThis.Option = prevOption;
  }
});
