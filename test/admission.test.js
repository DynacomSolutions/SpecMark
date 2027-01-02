import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApplication } from '../server/index.js';
import { createStore } from '../server/store.js';

const host = '127.0.0.1';
const input = { scenarioId: 'BM-01', modelIds: ['offline'], prompt: 'Offline benchmark.' };
const output = { output: 'Offline answer.', metrics: {} };
const models = [{ id: 'offline', label: 'Offline', provider: 'fixture' }];
const options = { timeout: 15_000 };

async function fixture(t) {
  const root = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-admission-'));
  const apps = [];
  const gates = [];
  t.after(async () => {
    gates.forEach(gate => gate.resolve());
    try {
      await Promise.all(apps.map(app => app.close()));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  return {
    gate() {
      const gate = Promise.withResolvers();
      gates.push(gate);
      return gate;
    },
    async worker(releaseId, {
      run = async () => output, archiveRun, overrides = {}, gatewayModels = models, listen = true,
    } = {}) {
      const path = join(root, (releaseId ?? 'standalone') + '.json');
      const env = {
        HOST: host, PORT: '0', SPECMARK_METRICS_PORT: '0', SPECMARK_DB_PATH: join(root, 'runs.sqlite'),
        ...(releaseId && { SPECMARK_RELEASE_ID: releaseId, SPECMARK_ADMISSION_FILE: path }),
        ...overrides,
      };
      const store = await createStore(env);
      const app = await createApplication({
        env, store, gateway: { configured: true, models: gatewayModels, run }, archiveRun,
        startTelemetry: async () => ({ stop: async () => ({}) }),
      });
      apps.push(app);
      const { runner, server } = app;
      const port = listen ? (await app.listen()).port : undefined;
      const origin = 'http://' + host + ':' + port;
      const metricsUrl = listen ? 'http://' + host + ':' + app.metricsServer.address().port + '/metrics' : undefined;
      async function write(policy) {
        await writeFile(path + '.next', typeof policy === 'string' ? policy : JSON.stringify(policy));
        await rename(path + '.next', path);
      }
      async function scrape() {
        const res = await fetch(metricsUrl);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /^text\/plain/);
        return res.text();
      }
      return {
        runner, store, server, port, origin, write, scrape, dbPath: env.SPECMARK_DB_PATH,
        policy: (admission, revision = 'r1') => write({ releaseId, revision, admission }),
        async get(path) {
          const res = await fetch(origin + path);
          assert.equal(res.status, 200);
          return res.json();
        },
      };
    },
  };
}

async function waitFor(read, matches) {
  const deadline = performance.now() + 3000;
  do {
    const value = await read();
    if (matches(value)) return value;
    await delay(5);
  } while (performance.now() < deadline);
  assert.fail('The worker did not reach the expected state.');
}

const retirement = worker => worker.runner.metrics().retirement;
const ready = worker => waitFor(() => retirement(worker), value => value?.ready);

test('requires an explicit matching policy and exposes only safe rollout identities', options, async t => {
  const { worker } = await fixture(t);
  const old = await worker('old');
  const invalid = [
    '{', null, { releaseId: 'OLD', revision: 'r1', admission: 'open' },
    { releaseId: 'old', revision: 'bad\nrevision', admission: 'open' },
    { releaseId: 'old', revision: 'r1', admission: 'OPEN' },
    { releaseId: 'old', revision: 'r1', admission: true },
    { releaseId: 'old', revision: 'r1', admission: 'open', extra: true },
  ];
  async function expectFenced() {
    await assert.rejects(old.runner.create(input), { status: 503 });
    assert.deepEqual(await old.store.list(), { runs: [], nextCursor: null });
    assert.doesNotMatch(await old.scrape(), /specmark_release_retirement_ready/);
  }
  await expectFenced();
  for (const policy of invalid) {
    await old.write(policy);
    await expectFenced();
  }
  assert.equal((await old.get('/api/config')).releaseId, 'old');
  await old.policy('open');
  const open = retirement(old);
  assert.equal(open.ready, false);
  await old.policy('closed', 'r2');
  assert.match(await old.scrape(), new RegExp(
    '^specmark_release_retirement_ready\\{release_id="old",revision="r2",process_id="'
    + open.processId + '"\\} 1$', 'm'));
  assert.deepEqual(await old.get('/readyz'), { ready: true });

  const standalone = await worker();
  assert.equal((await standalone.get('/api/config')).releaseId, undefined);
  assert.equal(retirement(standalone), undefined);
  await standalone.runner.create(input);
  const incomplete = await worker('incomplete', { overrides: { SPECMARK_ADMISSION_FILE: undefined } });
  await assert.rejects(incomplete.runner.create(input), { status: 503 });
  const unsafe = await worker('unsafe', { overrides: { SPECMARK_RELEASE_ID: 'bad"label' } });
  await unsafe.policy('closed');
  assert.equal((await unsafe.get('/api/config')).releaseId, undefined);
  assert.equal(retirement(unsafe), undefined);
});

test('retirement waits across create and archive writes, with no new write after closure', options, async t => {
  const { worker, gate } = await fixture(t);
  const createStarted = gate();
  const releaseCreate = gate();
  const archiveStarted = gate();
  const releaseArchive = gate();
  let gatewayRunId;
  const old = await worker('old', {
    async run({ runId }) {
      gatewayRunId = runId;
      return output;
    },
    async archiveRun() {
      archiveStarted.resolve();
      await releaseArchive.promise;
    },
  });
  const create = old.store.createWithEvents;
  old.store.createWithEvents = async (run, events) => {
    createStarted.resolve();
    await releaseCreate.promise;
    return create(run, events);
  };
  await old.policy('open');
  const accepted = old.runner.create(input);
  await createStarted.promise;
  await old.policy('closed', 'r2');
  assert.equal(old.runner.metrics().activeRuns, 0);
  assert.equal(retirement(old).ready, false);
  await assert.rejects(old.runner.create(input), { status: 503 });
  assert.deepEqual(await old.store.list(), { runs: [], nextCursor: null });
  releaseCreate.resolve();
  const { id, events } = await accepted;
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.deepEqual(events.map(({ runId, sequence, type }) => [runId, sequence, type]), [
    [id, 1, 'run.queued'],
    [id, 2, 'lane.queued'],
  ]);
  await archiveStarted.promise;
  assert.equal(gatewayRunId, id);
  assert.equal((await old.store.get(id)).status, 'completed');
  assert.equal(retirement(old).ready, false);
  await assert.rejects(old.runner.retryArchive(id), { status: 503 });
  releaseArchive.resolve();
  await ready(old);
  assert.equal((await old.runner.get(id)).archive.status, 'published');
  assert.equal((await old.store.list()).runs.length, 1);
});

test('a rejected initial queue write leaves no run for either worker and holds retirement', options, async t => {
  const { worker } = await fixture(t);
  let calls = 0;
  const old = await worker('old', { async run() { calls++; return output; } });
  const candidate = await worker('candidate');
  await old.policy('open');
  const db = new DatabaseSync(old.dbPath);
  try {
    db.exec(`
      CREATE TRIGGER fail_queue BEFORE INSERT ON specmark_events
      WHEN NEW.sequence = 2 AND EXISTS (
        SELECT 1 FROM specmark_events WHERE run_id = NEW.run_id AND sequence = 1
      )
      BEGIN SELECT RAISE(ABORT, 'forced lane queue failure'); END;
    `);
    await assert.rejects(old.runner.create(input), /forced lane queue failure/);
    assert.deepEqual(await old.store.list(), { runs: [], nextCursor: null });
    assert.deepEqual(await candidate.store.list(), { runs: [], nextCursor: null });
    assert.equal(db.prepare('SELECT count(*) AS count FROM specmark_events').get().count, 0);
    assert.equal(old.runner.metrics().activeRuns, 0);
    assert.equal(calls, 0);
    await old.policy('closed', 'r2');
    assert.equal(retirement(old).ready, false);
  } finally {
    db.close();
  }
});

test('a request still reading its body is fenced before any store admission', options, async t => {
  const { worker } = await fixture(t);
  const old = await worker('old');
  await old.policy('open');
  const body = JSON.stringify(input);
  const req = request({
    host, port: old.port, method: 'POST', path: '/api/runs',
    headers: { Origin: old.origin, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
  });
  t.after(() => req.destroy());
  const incoming = once(old.server, 'request');
  const response = once(req, 'response');
  req.write(body.slice(0, 1));
  await incoming;
  await old.policy('closed', 'r2');
  assert.equal(retirement(old).ready, true);
  req.end(body.slice(1));
  const [res] = await response;
  res.resume();
  await once(res, 'end');
  assert.equal(res.statusCode, 503);
  assert.deepEqual(await old.store.list(), { runs: [], nextCursor: null });
});

test('emergency drain waits for pending admissions to enter the job set', options, async t => {
  const { worker, gate } = await fixture(t);
  const createStarted = gate();
  const releaseCreate = gate();
  const releaseRun = gate();
  const old = await worker('old', {
    async run() {
      await releaseRun.promise;
      return output;
    },
  });
  const create = old.store.createWithEvents;
  old.store.createWithEvents = async (run, events) => {
    createStarted.resolve();
    await releaseCreate.promise;
    return create(run, events);
  };
  await old.policy('open');
  const accepted = old.runner.create(input);
  await createStarted.promise;
  let drained = false;
  const drain = old.runner.drain().then(() => { drained = true; });
  await assert.rejects(old.runner.create(input), { status: 503 });
  assert.equal(drained, false);
  releaseCreate.resolve();
  const { id } = await accepted;
  assert.equal(drained, false);
  releaseRun.resolve();
  await drain;
  assert.equal((await old.store.get(id)).status, 'completed');
});

test('recovers a committed completion after a lost reply without a second terminal event', options, async t => {
  const { worker } = await fixture(t);
  const archives = [];
  const old = await worker('old', { archiveRun: async run => archives.push(run.status) });
  const reader = await worker('reader');
  await old.policy('open');
  const transition = old.store.transition;
  const attempts = [];
  old.store.transition = async (id, event, derive) => {
    attempts.push(event.type);
    const saved = await transition(id, event, derive);
    if (event.type === 'run.completed') throw new Error('Response lost after commit.');
    return saved;
  };
  const { id } = await old.runner.create(input);
  await old.policy('closed', 'r2');
  await waitFor(() => old.runner.metrics(), value => value.activeRuns === 0);
  const saved = await reader.store.get(id);
  assert.equal(saved.status, 'completed');
  assert.equal(saved.finishedAt, saved.events.find(event => event.type === 'run.completed').occurredAt);
  assert.deepEqual(saved.events.filter(event => event.type.startsWith('run.')).map(event => event.type),
    ['run.queued', 'run.started', 'run.completed']);
  assert.equal(attempts.includes('run.failed'), false);
  assert.equal(old.runner.metrics().runs.completed, 1);
  assert.equal(old.runner.metrics().runs.failed, 0);
  assert.deepEqual(archives, ['completed']);
  assert.equal(retirement(old).ready, false);
  assert.match(await old.scrape(), /specmark_release_retirement_ready\{[^}]+\} 0/);
});

test('reconciles a committed lane completion before the queue can write lane.failed', options, async t => {
  const { worker } = await fixture(t);
  const old = await worker('old', { listen: false });
  const reader = await worker('reader', { listen: false });
  await old.policy('open');
  const transition = old.store.transition;
  old.store.transition = async (id, event, derive) => {
    const saved = await transition(id, event, derive);
    if (event.type === 'lane.completed') throw new Error('Response lost after lane commit.');
    return saved;
  };
  const { id } = await old.runner.create(input);
  await old.policy('closed', 'r2');
  await waitFor(() => old.runner.metrics(), value => value.activeRuns === 0);
  const saved = await reader.store.get(id);
  assert.equal(saved.lanes[0].status, 'completed');
  assert.ok(saved.lanes[0].evaluation);
  assert.equal(saved.events.filter(event => event.type.startsWith('lane.')).map(event => event.type).at(-1),
    'lane.completed');
  assert.equal(saved.events.some(event => event.type === 'lane.failed'), false);
  assert.equal(saved.status, 'completed');
});

test('preserves both lane results when another lane queues a write before a lost completion reply', options, async t => {
  const { worker, gate } = await fixture(t);
  const second = { id: 'second', label: 'Second', provider: 'fixture' };
  const secondStarted = gate();
  const firstCommitted = gate();
  const secondQueued = gate();
  const calls = [];
  const old = await worker('old', {
    listen: false,
    gatewayModels: [...models, second],
    async run({ modelId, onEvent }) {
      calls.push(modelId);
      if (modelId === second.id) {
        secondStarted.resolve();
        await firstCommitted.promise;
        const write = onEvent({ type: 'usage.recorded', modelId, outputTokens: 4 });
        secondQueued.resolve();
        await write;
      } else {
        await secondStarted.promise;
      }
      return { ...output, output: 'Answer from ' + modelId };
    },
  });
  await old.policy('open');
  const transition = old.store.transition;
  const attempts = [];
  old.store.transition = async (id, event, derive) => {
    attempts.push([event.type, event.laneId]);
    const saved = await transition(id, event, derive);
    if (event.type === 'lane.completed' && event.laneId === 'offline') {
      firstCommitted.resolve();
      await secondQueued.promise;
      throw new Error('Response lost after lane commit.');
    }
    return saved;
  };
  const { id } = await old.runner.create({ ...input, modelIds: ['offline', second.id] });
  await old.policy('closed', 'r2');
  await waitFor(() => old.runner.metrics(), value => value.activeRuns === 0);
  const saved = await old.store.get(id);
  assert.deepEqual(calls.sort(), ['offline', second.id]);
  assert.equal(saved.status, 'completed');
  for (const lane of saved.lanes) {
    assert.equal(lane.status, 'completed');
    assert.equal(lane.output, 'Answer from ' + lane.modelId);
    assert.ok(lane.evaluation);
  }
  assert.deepEqual(attempts.filter(([type]) => type === 'lane.failed'), []);
  assert.deepEqual(saved.events.filter(event => ['lane.completed', 'usage.recorded'].includes(event.type))
    .map(({ type, laneId }) => [type, laneId]),
  [['lane.completed', 'offline'], ['usage.recorded', second.id], ['lane.completed', second.id]]);
  assert.deepEqual(old.runner.metrics().lanes, { completed: 2, failed: 0, cancelled: 0 });
  assert.equal(retirement(old).ready, true);
});

test('a lane completion rejected before reservation can record one lane failure', options, async t => {
  const { worker } = await fixture(t);
  let calls = 0;
  const old = await worker('old', {
    listen: false,
    async run() {
      calls++;
      return output;
    },
  });
  await old.policy('open');
  const { transition } = old.store;
  old.store.transition = async (id, event, derive) => {
    if (event.type === 'lane.completed') throw new Error('Write rejected before reservation.');
    return transition(id, event, derive);
  };
  const { id } = await old.runner.create(input);
  await waitFor(() => old.runner.metrics(), value => value.activeRuns === 0);
  const saved = await old.store.get(id);
  assert.equal(calls, 1);
  assert.equal(saved.status, 'failed');
  assert.equal(saved.lanes[0].status, 'failed');
  assert.deepEqual(saved.events.filter(event => event.type.startsWith('lane.')).map(event => event.type),
    ['lane.queued', 'lane.started', 'lane.failed']);
});

test('confirms a committed lane after a transient recovery read failure', options, async t => {
  const { worker } = await fixture(t);
  const old = await worker('old', { listen: false });
  await old.policy('open');
  const { transition, get } = old.store;
  const attempts = [];
  old.store.transition = async (id, event, derive) => {
    attempts.push(event.type);
    const saved = await transition(id, event, derive);
    if (event.type === 'lane.completed') {
      old.store.get = async () => {
        old.store.get = get;
        throw new Error('Recovery read temporarily unavailable.');
      };
      throw new Error('Response lost after lane commit.');
    }
    return saved;
  };
  const { id } = await old.runner.create(input);
  await old.policy('closed', 'r2');
  await waitFor(() => old.runner.metrics(), value => value.activeRuns === 0);
  const saved = await get(id);
  assert.equal(saved.status, 'completed');
  assert.equal(saved.lanes[0].status, 'completed');
  assert.ok(saved.lanes[0].evaluation);
  assert.deepEqual(attempts, ['run.started', 'lane.started', 'lane.completed', 'run.completed']);
  assert.equal(retirement(old).ready, false);
});

for (const problem of ['unavailable', 'inconsistent', 'stale']) {
  test('preserves a committed lane and fences retirement when lane recovery evidence is ' + problem, options, async t => {
    const { worker } = await fixture(t);
    const archives = [];
    const old = await worker('old', { listen: false, archiveRun: async run => archives.push(run.status) });
    await old.policy('open');
    const { transition, get } = old.store;
    const attempts = [];
    old.store.transition = async (id, event, derive) => {
      attempts.push(event.type);
      const before = problem === 'stale' && event.type === 'lane.completed' ? await get(id) : undefined;
      const saved = await transition(id, event, derive);
      if (event.type === 'lane.completed') {
        old.store.get = async id => {
          if (problem === 'unavailable') throw new Error('Storage unavailable');
          if (before) return before;
          const durable = await get(id);
          durable.lanes[0].finishedAt = null;
          return durable;
        };
        throw new Error('Response lost after lane commit.');
      }
      return saved;
    };
    const { id } = await old.runner.create(input);
    await old.policy('closed', 'r2');
    await waitFor(() => old.runner.metrics(), value => value.activeRuns === 0);
    const saved = await get(id);
    assert.equal(saved.lanes[0].status, 'completed');
    assert.ok(saved.lanes[0].evaluation);
    assert.equal(saved.status, 'running');
    assert.deepEqual(attempts, ['run.started', 'lane.started', 'lane.completed']);
    assert.deepEqual(archives, []);
    assert.equal(retirement(old).ready, false);
  });
}

test('a rolled-back terminal transition can record one failure and keeps retirement fenced', options, async t => {
  const { worker } = await fixture(t);
  const old = await worker('old', { listen: false });
  const reader = await worker('reader', { listen: false });
  await old.policy('open');
  const transition = old.store.transition;
  old.store.transition = async (id, event, derive) => {
    if (event.type === 'run.completed') throw new Error('Write rejected before commit.');
    return transition(id, event, derive);
  };
  const { id } = await old.runner.create(input);
  await old.policy('closed', 'r2');
  await waitFor(() => old.runner.metrics(), value => value.activeRuns === 0);
  const saved = await reader.store.get(id);
  assert.equal(saved.status, 'failed');
  assert.deepEqual(saved.events.filter(event => event.type.startsWith('run.')).map(event => event.type),
    ['run.queued', 'run.started', 'run.failed']);
  assert.equal(retirement(old).ready, false);
});

for (const problem of ['unavailable', 'inconsistent']) {
  test('holds retirement and skips archival when recovery evidence is ' + problem, options, async t => {
    const { worker } = await fixture(t);
    const archives = [];
    const old = await worker('old', { listen: false, archiveRun: async run => archives.push(run.status) });
    const reader = await worker('reader', { listen: false });
    await old.policy('open');
    const { transition, get } = old.store;
    const attempts = [];
    old.store.transition = async (id, event, derive) => {
      attempts.push(event.type);
      const saved = await transition(id, event, derive);
      if (event.type === 'run.completed') {
        old.store.get = async id => {
          if (problem === 'unavailable') throw new Error('Storage unavailable');
          const durable = await get(id);
          return { ...durable, finishedAt: null };
        };
        throw new Error('Lost response');
      }
      return saved;
    };
    const { id } = await old.runner.create(input);
    await old.policy('closed', 'r2');
    await waitFor(() => old.runner.metrics(), value => value.activeRuns === 0);
    assert.equal((await reader.store.get(id)).status, 'completed');
    assert.equal(attempts.includes('run.failed'), false);
    assert.deepEqual(archives, []);
    assert.equal(old.runner.metrics().runs.completed, 0);
    assert.equal(old.runner.metrics().runs.failed, 0);
    assert.equal(retirement(old).ready, false);
  });
}

for (const stage of ['create', 'terminal', 'archive']) {
  test('an unconfirmed ' + stage + ' write holds retirement', options, async t => {
    const { worker } = await fixture(t);
    const old = await worker('old', { listen: false, archiveRun: stage === 'archive' ? async () => {} : undefined });
    await old.policy('open');
    const ioFailure = new Error('Synthetic lost write acknowledgement.');
    if (stage === 'create') {
      const create = old.store.createWithEvents;
      old.store.createWithEvents = async (run, events) => {
        await create(run, events);
        throw ioFailure;
      };
      await assert.rejects(old.runner.create(input), ioFailure);
    } else {
      const { transition, append } = old.store;
      if (stage === 'terminal') {
        old.store.transition = async (id, event, derive) => {
          if (event.type === 'run.failed') throw ioFailure;
          const saved = await transition(id, event, derive);
          if (event.type === 'run.completed') throw ioFailure;
          return saved;
        };
      } else {
        old.store.append = async (id, event) => {
          const saved = await append(id, event);
          if (event.type === 'archive.published') throw ioFailure;
          return saved;
        };
      }
      await old.runner.create(input);
      await waitFor(() => old.runner.metrics(), value => value.activeRuns === 0);
    }
    const { runs: [saved] } = await old.store.list();
    assert.equal(saved.status, stage === 'create' ? 'queued' : 'completed');
    if (stage === 'create') {
      assert.deepEqual((await old.store.get(saved.id)).events.map(({ type }) => type),
        ['run.queued', 'lane.queued']);
    }
    await old.policy('closed', 'r2');
    assert.equal(retirement(old).ready, false);
  });
}

test('pending and later questions survive fencing and settle through another worker', options, async t => {
  const { worker, gate } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-21T22:00:00Z') });
  const askLater = gate();
  const calls = [];
  const old = await worker('old', {
    async run({ prompt, modelId, onQuestion }) {
      calls.push(prompt);
      if (prompt !== input.prompt) await askLater.promise;
      const answer = await onQuestion({ text: 'Which region?', modelId, step: 1 });
      return { ...output, output: answer };
    },
  });
  const candidateCalls = [];
  const candidate = await worker('candidate', {
    async run({ prompt }) {
      candidateCalls.push(prompt);
      return output;
    },
  });
  await old.policy('open');
  await candidate.policy('open');
  const first = await old.runner.create({ ...input, questionMode: 'ask' });
  const second = await old.runner.create({ ...input, questionMode: 'ask', prompt: 'Ask after closure.' });
  const third = await old.runner.create({ ...input, questionMode: 'ask', prompt: 'Cancel after closure.' });
  const withQuestion = (id) => waitFor(() => candidate.runner.get(id), run => run.pendingQuestions.length === 1);
  const waiting = await withQuestion(first.id);
  await old.policy('closed', 'r2');
  t.mock.timers.tick(901_000);
  assert.equal(retirement(old).ready, false);
  assert.equal((await candidate.runner.get(first.id)).pendingQuestions[0].id, waiting.pendingQuestions[0].id);
  assert.equal((await candidate.runner.get(first.id)).humanWaitMs, 901_000);
  await candidate.runner.create(input);
  askLater.resolve();
  for (const id of [first.id, second.id]) {
    const { pendingQuestions: [question] } = await withQuestion(id);
    const answered = await candidate.runner.answer(id, { questionId: question.id, answer: 'Use Europe.' });
    assert.deepEqual(answered.pendingQuestions, []);
  }
  await withQuestion(third.id);
  const cancelled = await candidate.runner.cancel(third.id, {});
  assert.equal(cancelled.status, 'cancelled');
  await ready(old);
  for (const id of [first.id, second.id]) {
    const saved = await candidate.runner.get(id);
    assert.equal(saved.status, 'completed');
    assert.equal(saved.lanes[0].output, 'Use Europe.');
  }
  assert.deepEqual(calls.sort(), [input.prompt, 'Ask after closure.', 'Cancel after closure.'].sort());
  assert.deepEqual(candidateCalls, [input.prompt]);
});

test('rejects raw UltraCode settings before any storage or model work', options, async t => {
  const { worker } = await fixture(t);
  const local = await worker();
  for (const settings of [
    { effort: ' UltraCode ', byModel: { offline: { effort: 'high' } } },
    { byModel: { offline: { effort: 'ulTrAcOdE' } } },
  ]) {
    await assert.rejects(local.runner.create({ ...input, settings }), { status: 400 });
  }
  assert.deepEqual(await local.store.list(), { runs: [], nextCursor: null });
});
