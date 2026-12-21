import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createRunner } from '../server/runner.js';
import { createStore } from '../server/store.js';

function sampleRun(id = 'run-1', modelIds = ['model-a', 'model-b']) {
  return {
    id,
    scenario: { id: 'BM-01', title: 'Fixture', version: 1, extra: 'private summary detail' },
    modelIds,
    createdAt: '2026-12-22T12:00:00+07:00',
    prompt: 'Describe the fixture.',
    settings: { temperature: 0 },
    status: 'queued',
    lanes: modelIds.map((modelId) => ({ modelId, status: 'queued', output: '', metrics: {}, evaluation: null })),
  };
}

async function fixture(t) {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-store-'));
  const path = join(dir, 'runs.sqlite');
  const env = { SPECMARK_DB_PATH: path };
  const stores = [];

  t.after(async () => {
    await Promise.all(stores.map((store) => store.close()));
    await rm(dir, { recursive: true });
  });

  return {
    dir, path, env,
    async open() {
      const store = await createStore(env);
      stores.push(store);
      return store;
    },
  };
}

test('recovers original snapshot, latest snapshot and history after reopen', async (t) => {
  const files = await fixture(t);
  const first = await files.open();
  const run = sampleRun('single', ['model-a']);
  run.events = [{ type: 'untrusted.initial.event' }];
  const created = await first.create(run);
  assert.equal(created.createdAt, '2026-12-22T05:00:00.000Z');
  assert.equal((await first.get(run.id)).events.length, 0);
  assert.deepEqual(run.events, [{ type: 'untrusted.initial.event' }]);

  const event = await first.append(run.id, {
    type: 'output.delta', laneId: 'model-a', text: 'first',
    sequence: 500, occurredAt: 'spoofed', runId: 'spoofed',
  });
  assert.deepEqual(event, {
    type: 'output.delta', laneId: 'model-a', text: 'first', runId: run.id,
    sequence: 1, occurredAt: event.occurredAt,
  });
  assert.equal(event.occurredAt, new Date(event.occurredAt).toISOString());
  run.createdAt = '2027-01-01T00:00:00.000Z';
  run.scenario.title = 'changed scenario';
  run.modelIds.push('changed-model');
  run.prompt = 'changed prompt';
  run.settings.temperature = 1;
  run.status = 'running';
  await first.save(run);
  run.status = 'completed';
  run.lanes[0].status = 'completed';
  run.lanes[0].output = 'first';
  run.lanes[0].metrics = { outputTokens: 1 };
  await first.save(run);
  run.lanes[0].output = 'mutated after saving';
  await first.close();
  await first.close();
  await assert.rejects(first.get(run.id), /closed/);

  const second = await files.open();
  const restored = await second.get(run.id);
  assert.equal(restored.createdAt, created.createdAt);
  assert.equal(restored.status, 'completed');
  for (const key of ['scenario', 'modelIds', 'prompt', 'settings']) {
    assert.deepEqual(restored[key], created[key]);
  }
  assert.equal(restored.lanes[0].output, 'first');
  assert.deepEqual(restored.events, [event]);
  restored.events[0].text = 'mutated read';
  assert.equal((await second.get(run.id)).events[0].text, 'first');
  assert.deepEqual(await second.list(), [{
    id: run.id, createdAt: created.createdAt, status: 'completed',
    scenario: { id: 'BM-01', title: 'Fixture', version: 1 }, modelIds: ['model-a'],
  }]);

  const db = new DatabaseSync(files.path, { readOnly: true });
  try {
    const row = db.prepare('SELECT initial_snapshot FROM specmark_runs WHERE id = ?').get(run.id);
    assert.deepEqual(JSON.parse(row.initial_snapshot), created);
  } finally {
    db.close();
  }
});

test('concurrent writers keep gap-free ordered events per run and preserve telemetry', async (t) => {
  const files = await fixture(t);
  const store = await files.open();
  await store.create(sampleRun());
  await store.create(sampleRun('run-2'));
  const workerCount = 4;
  const samplesPerWorker = 12;
  const gate = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const workers = Array.from({ length: workerCount }, (_, index) => new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      const { createStore } = await import(workerData.module);
      const store = await createStore(workerData.env);
      const gate = new Int32Array(workerData.gate);
      try {
        parentPort.postMessage('ready');
        Atomics.wait(gate, 0, 0);
        for (let sample = 0; sample < workerData.samples; sample++) {
          await store.append('run-1', {
            type: 'resource.sample', laneId: 'model-' + workerData.index,
            metrics: { cpuMs: sample },
          });
        }
        await store.append('run-2', { type: 'lane.completed', laneId: 'model-' + workerData.index });
      } finally {
        await store.close();
      }
    })().catch((error) => setImmediate(() => { throw error; }));
  `, {
    eval: true,
    workerData: {
      module: new URL('../server/store.js', import.meta.url).href,
      env: files.env, gate, samples: samplesPerWorker, index,
    },
  }));

  const completed = workers.map((worker) => new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Writer exited with status ${code}`)));
  }));
  const allCompleted = Promise.all(completed);
  const ready = Promise.all(workers.map((worker) => new Promise((resolve) => worker.once('message', resolve))));
  try {
    await Promise.race([ready, allCompleted]);
    const signal = new Int32Array(gate);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
    await allCompleted;
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }

  const first = await store.get('run-1');
  assert.deepEqual(first.events.map(({ sequence }) => sequence),
    Array.from({ length: workerCount * samplesPerWorker }, (_, index) => index + 1));
  for (let index = 0; index < workerCount; index++) {
    const laneEvents = first.events.filter(({ laneId }) => laneId === `model-${index}`);
    assert.deepEqual(laneEvents.map(({ metrics }) => metrics.cpuMs),
      Array.from({ length: samplesPerWorker }, (_, sample) => sample));
  }
  assert.deepEqual((await store.get('run-2')).events.map(({ sequence }) => sequence), [1, 2, 3, 4]);
});

test('redacts nested inputs and credential text before either snapshot or history is written', async (t) => {
  const files = await fixture(t);
  const store = await files.open();
  const run = sampleRun();
  run.prompt = 'Bearer fake-credential-one';
  run.settings = { 'API_KEY': 'fake-credential-two', maxTokens: 123 };
  run.lanes[0].evaluation = { providerRequestId: 'fake-credential-three', score: 1 };
  const inputEvent = {
    type: 'output.delta', laneId: 'model-a',
    text: 'Set-Cookie: sid=fake-credential-four; Path=/\npassword="fake-credential five"',
    metrics: { tokens: 10 }, headers: { 'X-Internal': 'fake-credential-six' },
  };
  const originalRun = structuredClone(run);
  const originalEvent = structuredClone(inputEvent);
  const pending = store.create(run);
  assert.deepEqual(run, originalRun);
  run.settings.maxTokens = 456;
  await pending;
  assert.deepEqual((await store.get(run.id)).settings, { maxTokens: 123 });

  const append = store.append(run.id, inputEvent);
  assert.deepEqual(inputEvent, originalEvent);
  inputEvent.metrics.tokens = 20;
  const event = await append;
  assert.deepEqual(event.metrics, { tokens: 10 });
  assert.equal(event.headers, undefined);
  assert.equal(event.text, 'Set-Cookie: [REDACTED]\npassword=[REDACTED]');

  run.lanes[0].output = 'password=fake-credential-seven';
  await store.save(run);
  const stored = await store.get(run.id);
  assert.equal(stored.lanes[0].output, 'password=[REDACTED]');
  assert.deepEqual(stored.lanes[0].evaluation, { score: 1 });
  await store.close();
  assert.doesNotMatch((await readFile(files.path)).toString(), /fake-credential/);
});

test('rolls back a rejected append and rejects missing runs and duplicates', async (t) => {
  const files = await fixture(t);
  const store = await files.open();
  const run = sampleRun();
  await store.create(run);
  await assert.rejects(store.create({ ...run, status: 'failed' }));
  assert.equal(await store.get('missing'), null);
  await assert.rejects(store.save(sampleRun('missing')), /does not exist/);
  await assert.rejects(store.append('missing', { type: 'output.delta' }), /does not exist/);
  await assert.rejects(store.append(run.id, { text: 'missing type' }), /Event type/);

  const db = new DatabaseSync(files.path);
  try {
    db.exec(`
      CREATE TRIGGER fail_append BEFORE INSERT ON specmark_events
      WHEN json_extract(NEW.payload, '$.forceFailure') = 1
      BEGIN SELECT RAISE(ROLLBACK, 'forced insert failure'); END;
    `);
  } finally {
    db.close();
  }
  await assert.rejects(store.append(run.id, { type: 'output.delta', forceFailure: true }), /forced insert failure/);
  assert.deepEqual((await store.get(run.id)).events, []);
  const good = await store.append(run.id, { type: 'output.delta', text: 'accepted' });
  assert.equal(good.sequence, 1);
  assert.equal((await store.get(run.id)).status, 'queued');
});

test('commits redacted initial events in order and continues their sequence from another store', async (t) => {
  const files = await fixture(t);
  const writer = await files.open();
  const reader = await files.open();
  const run = sampleRun();
  const events = await writer.createWithEvents(run, [
    { type: 'run.queued', sequence: 9, runId: 'other-run', occurredAt: 'spoofed' },
    { type: 'lane.queued', laneId: 'model-a', headers: { password: 'fixture-value' } },
    { type: 'lane.queued', laneId: 'model-b', text: 'password=fixture-value' },
  ]);
  assert.deepEqual(events.map(({ type, laneId, sequence }) => [type, laneId, sequence]), [
    ['run.queued', undefined, 1], ['lane.queued', 'model-a', 2], ['lane.queued', 'model-b', 3],
  ]);
  for (const event of events) {
    assert.equal(event.runId, run.id);
    assert.equal(new Date(event.occurredAt).toISOString(), event.occurredAt);
  }
  assert.equal(events[1].headers, undefined);
  assert.equal(events[2].text, 'password=[REDACTED]');
  assert.deepEqual(await reader.get(run.id), { ...run, createdAt: '2026-12-22T05:00:00.000Z', events });
  const started = await reader.transition(run.id, { type: 'run.started' }, event => ({
    ...run, status: 'running', startedAt: event.occurredAt,
  }));
  assert.equal(started.sequence, 4);
  assert.deepEqual((await writer.get(run.id)).events, [...events, started]);
});

test('rejects a competing terminal transition after a stale recovery read without consuming a sequence', async t => {
  const files = await fixture(t);
  const first = await files.open();
  const second = await files.open();
  const original = sampleRun();
  await first.create(original);
  const stale = await second.get(original.id);
  await first.transition(original.id, { type: 'run.completed' }, event =>
    ({ ...original, status: 'completed', finishedAt: event.occurredAt }));
  await assert.rejects(second.transition(original.id, { type: 'run.failed' }, () =>
    ({ ...stale, status: 'failed' })), /already settled/);
  assert.equal((await first.append(original.id, { type: 'archive.published' })).sequence, 2);
  const saved = await second.get(original.id);
  assert.equal(saved.status, 'completed');
  assert.deepEqual(saved.events.map(event => event.type), ['run.completed', 'archive.published']);
});

test('rolls back an inserted transition and its sequence when the snapshot write fails', async (t) => {
  const files = await fixture(t);
  const store = await files.open();
  const run = sampleRun();
  const initial = await store.create(run);
  const db = new DatabaseSync(files.path);
  try {
    db.exec(`
      CREATE TRIGGER fail_snapshot BEFORE UPDATE OF snapshot ON specmark_runs
      WHEN json_extract(NEW.snapshot, '$.status') = 'failed'
        AND EXISTS (SELECT 1 FROM specmark_events
          WHERE run_id = NEW.id AND sequence = NEW.last_sequence)
      BEGIN SELECT RAISE(ABORT, 'forced snapshot failure'); END;
    `);
  } finally {
    db.close();
  }

  await assert.rejects(store.transition(run.id, { type: 'run.failed' }, event => ({
    ...run, status: 'failed', finishedAt: event.occurredAt,
  })), /forced snapshot failure/);
  await assert.rejects(store.transition(run.id, { type: 'run.completed' }, async () => {
    throw new Error('rejected async fixture');
  }), /must be synchronous/);
  assert.deepEqual(await store.get(run.id), { ...initial, events: [] });

  const event = await store.transition(run.id, {
    type: 'run.completed', text: 'password=synthetic-value', sequence: 9, occurredAt: 'spoofed',
  }, saved => {
    assert.equal(saved.sequence, 1);
    assert.equal(saved.text, 'password=[REDACTED]');
    return { ...run, status: 'completed', finishedAt: saved.occurredAt, output: 'password=synthetic-value',
      prompt: 'Changed prompt.' };
  });
  assert.equal(run.status, 'queued');
  await store.close();
  const reopened = await files.open();
  assert.deepEqual(await reopened.get(run.id), {
    ...initial, status: 'completed', finishedAt: event.occurredAt, output: 'password=[REDACTED]', events: [event],
  });
});

test('a rejected lane transition leaves no completed evaluation and the recovered run can be archived after reopen', async (t) => {
  const files = await fixture(t);
  const store = await files.open();
  const db = new DatabaseSync(files.path);
  try {
    db.exec(`
      CREATE TRIGGER fail_lane BEFORE UPDATE OF snapshot ON specmark_runs
      WHEN json_extract(NEW.snapshot, '$.lanes[0].status') = 'completed'
      BEGIN SELECT RAISE(ABORT, 'forced lane snapshot failure'); END;
    `);
  } finally {
    db.close();
  }
  const scenario = { id: 'fixture', version: 1, title: 'Fixture', prompt: 'Describe the fixture.', criteria: [] };
  let calls = 0;
  const options = {
    env: {},
    gateway: {
      configured: true, models: [{ id: 'model-a', label: 'Model A', provider: 'fixture' }],
      async run() { calls++; return { output: 'Fixture answer.', metrics: {} }; },
    },
    catalogue: {
      scenarios: [scenario], materializeScenario: () => scenario,
      evaluateScenario: () => ({ score: 100, checks: [] }),
    },
    startTelemetry: async () => ({ stop: async () => ({}) }),
  };
  const runner = createRunner({ ...options, store });
  const { id } = await runner.create({ scenarioId: scenario.id, modelIds: ['model-a'] });
  await runner.drain();
  await store.close();

  const archived = [];
  const reopened = createRunner({ ...options, store: await files.open(), archiveRun: run => archived.push(run) });
  const recovered = await reopened.get(id);
  assert.equal(recovered.status, 'failed');
  assert.equal(recovered.lanes[0].status, 'failed');
  assert.equal(recovered.lanes[0].evaluation, null);
  assert.deepEqual(recovered.events.map(({ type }) => type), [
    'run.queued', 'lane.queued', 'run.started', 'lane.started', 'lane.failed', 'run.failed',
  ]);
  assert.equal(recovered.finishedAt, recovered.events.at(-1).occurredAt);
  assert.deepEqual(await reopened.retryArchive(id), { status: 'published' });
  assert.equal(archived.length, 1);
  assert.equal(archived[0].status, 'failed');
  assert.equal(calls, 1);
});

test('rejects unsafe SQLite locations and fails closed for production configuration', async (t) => {
  const files = await fixture(t);
  const root = fileURLToPath(new URL('../', import.meta.url));
  await assert.rejects(createStore({ SPECMARK_DB_PATH: join(root, 'unsafe.sqlite') }), /outside the application/);
  const linked = join(files.dir, 'linked');
  await symlink(root, linked, 'dir');
  await assert.rejects(createStore({ SPECMARK_DB_PATH: join(linked, 'unsafe.sqlite') }), /outside the application/);
  await assert.rejects(createStore({ ...files.env, NODE_ENV: 'production' }), /required in production/);
  await assert.rejects(createStore({ ...files.env, SPECMARK_DATABASE_URL: 'file:///invalid' }), /PostgreSQL URL/);
  await assert.rejects(createStore({
    ...files.env,
    NODE_ENV: 'production',
    SPECMARK_DATABASE_URL: 'postgresql://db/specmark?sslmode=require',
  }), /verify-full TLS/);
  const missingSocket = encodeURIComponent('/dev/null');
  await assert.rejects(createStore({
    ...files.env,
    SPECMARK_DATABASE_URL: `postgresql:///specmark?host=${missingSocket}&sslmode=disable`,
  }), { code: 'ENOTDIR' });
  await assert.rejects(readFile(files.path), { code: 'ENOENT' });
});
