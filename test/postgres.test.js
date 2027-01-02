import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { rootCertificates } from 'node:tls';
import pg from 'pg';
import { openPostgres } from '../server/storage/postgres.js';
import { buildRunSummary, queries, schema } from '../server/storage/schema.js';
import { createStore, encodeListCursor } from '../server/store.js';

const productionStore = (url) => createStore({
  NODE_ENV: 'production',
  SPECMARK_DATABASE_URL: url,
});
const caError = { message: 'SPECMARK_DATABASE_URL must use verify-full TLS with a readable CA' };

test('PostgreSQL creates the snapshot and all queue events on one transaction client', async (t) => {
  const calls = [];
  const payloads = [{ type: 'run.queued' }, { type: 'lane.queued', laneId: 'model-a' }].map(value => JSON.stringify(value));
  const id = 'run-1';
  const createdAt = '2026-12-22T05:00:00.000Z';
  const state = JSON.stringify({ status: 'queued' });
  const initial = JSON.stringify({ id, createdAt, status: 'queued' });
  const summary = buildRunSummary(JSON.parse(initial), JSON.parse(state), createdAt);
  const failure = new Error('forced second queue insert failure');
  let sequence;
  let failWrite = true;
  const client = {
    async query(query, params) {
      calls.push([query, params]);
      if (query === queries.reserveSequence) return { rows: [{ last_sequence: String(++sequence), created_at: createdAt, summary }] };
      if (query === queries.insertEvent && sequence === 2 && failWrite) throw failure;
      return { rowCount: 1, rows: [] };
    },
    release() { calls.push(['release', undefined]); },
  };
  t.mock.method(pg.Pool.prototype, 'connect', async () => client);
  t.mock.method(pg.Pool.prototype, 'query', () => assert.fail('Create must use the transaction client'));
  t.mock.method(pg.Pool.prototype, 'end', async () => {});
  const backend = await openPostgres('postgresql://fixture.invalid/specmark');
  t.after(() => backend.close());

  for (const outcome of ['ROLLBACK', 'COMMIT']) {
    sequence = 0;
    calls.length = 0;
    const operation = backend.create(id, createdAt, initial, state, payloads, summary);
    let events;
    if (failWrite) await assert.rejects(operation, error => error === failure);
    else events = await operation;
    const [, , firstOccurredAt] = calls[3][1];
    const [, , secondOccurredAt] = calls[5][1];
    assert.deepEqual(calls, [
      ['BEGIN', undefined],
      [queries.create, [id, createdAt, initial, state, summary]],
      [queries.reserveSequence, [id]],
      [queries.insertEvent, [id, 1, firstOccurredAt, payloads[0]]],
      [queries.reserveSequence, [id]],
      [queries.insertEvent, [id, 2, secondOccurredAt, payloads[1]]],
      [outcome, undefined],
      ['release', undefined],
    ]);
    if (events) assert.deepEqual(events, [
      { sequence: 1, occurred_at: firstOccurredAt, payload: payloads[0] },
      { sequence: 2, occurred_at: secondOccurredAt, payload: payloads[1] },
    ]);
    failWrite = false;
  }
});

test('PostgreSQL commits and rolls back transitions on the client that reserved and inserted the event', async (t) => {
  const calls = [];
  const payload = JSON.stringify({ type: 'run.completed' });
  const failure = new Error('forced snapshot failure');
  let failWrite = true;
  const createdAt = '2026-12-22T05:00:00.000Z';
  const existingSummary = buildRunSummary(
    { id: 'run-1', scenario: { id: 'BM-01', title: 'Fixture', version: 1 }, modelIds: ['model-a'] },
    { status: 'running' },
    createdAt,
  );
  const expectedSummary = buildRunSummary(
    { id: 'run-1', scenario: { id: 'BM-01', title: 'Fixture', version: 1 }, modelIds: ['model-a'] },
    { status: 'completed' },
    createdAt,
  );
  const client = {
    async query(query, params) {
      calls.push([query, params]);
      if (query === queries.reserveSequence) {
        return { rows: [{ last_sequence: '1', created_at: createdAt, summary: existingSummary }] };
      }
      if (query === queries.save && failWrite) throw failure;
      return { rowCount: 1, rows: [] };
    },
    release() { calls.push(['release', undefined]); },
  };
  t.mock.method(pg.Pool.prototype, 'connect', async () => client);
  t.mock.method(pg.Pool.prototype, 'end', async () => {});
  const backend = await openPostgres('postgresql://fixture.invalid/specmark');
  t.after(() => backend.close());

  for (const outcome of ['ROLLBACK', 'COMMIT']) {
    calls.length = 0;
    let event;
    let snapshot;
    const operation = backend.append('run-1', payload, saved => {
      event = saved;
      snapshot = JSON.stringify({ status: 'completed', finishedAt: saved.occurred_at });
      return snapshot;
    });
    if (failWrite) await assert.rejects(operation, error => error === failure);
    else assert.equal(await operation, event);
    assert.deepEqual(calls, [
      ['BEGIN', undefined],
      [queries.reserveSequence, ['run-1']],
      [queries.insertEvent, ['run-1', 1, event.occurred_at, payload]],
      [queries.save, ['run-1', snapshot, expectedSummary]],
      [outcome, undefined],
      ['release', undefined],
    ]);
    failWrite = false;
  }
});

test('PostgreSQL checks the locked snapshot before a competing terminal write', async t => {
  const calls = [];
  const client = {
    async query(query) {
      calls.push(query);
      if (query === queries.reserveTerminal) {
        return { rows: [{ last_sequence: '9', snapshot: JSON.stringify({ status: 'completed' }) }] };
      }
      return { rowCount: 1 };
    },
    release() { calls.push('release'); },
  };
  t.mock.method(pg.Pool.prototype, 'connect', async () => client);
  t.mock.method(pg.Pool.prototype, 'end', async () => {});
  const store = await createStore({ SPECMARK_DATABASE_URL: 'postgresql://fixture.invalid/specmark' });
  t.after(() => store.close());
  calls.length = 0;
  await assert.rejects(store.transition('run-1', { type: 'run.failed' }, () => assert.fail('Already settled')),
    /already settled/);
  assert.deepEqual(calls, ['BEGIN', queries.reserveTerminal, 'ROLLBACK', 'release']);
});

test('production PostgreSQL rejects unsafe or invalid connection settings', async (t) => {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-postgres-'));
  t.after(() => rm(dir, { recursive: true }));
  const invalidCA = join(dir, 'invalid-ca.pem');
  await writeFile(invalidCA, 'This is not a certificate.');
  const target = 'postgresql://fixture:example@localhost/specmark';
  const tls = `sslmode=verify-full&sslrootcert=${encodeURIComponent(invalidCA)}`;
  for (const query of ['sslmode=require', 'sslmode=verify-full', tls, `${tls}&sslmode=disable`,
    `${tls}&sslrootcert=duplicate`, `${tls}&ssl=no-verify`, `${tls}&sslkey=private-key`,
    `sslmode=verify-full&sslrootcert=${encodeURIComponent(join(dir, 'absent.pem'))}`]) {
    await assert.rejects(productionStore(`${target}?${query}`), caError);
  }
  await assert.rejects(productionStore(`${target}?${tls}&host=%2Fprivate%2Fsocket`), {
    message: 'SPECMARK_DATABASE_URL must specify a TCP host for verify-full TLS',
  });
  await assert.rejects(productionStore(`${target}/%XX`), {
    message: 'SPECMARK_DATABASE_URL must be a PostgreSQL URL',
  });
});

test('bundled pg requests TLS and refuses a server that only accepts plaintext', { timeout: 15_000 }, async (t) => {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-postgres-'));
  t.after(() => rm(dir, { recursive: true }));
  const caPath = join(dir, 'fixture CA.pem');
  await writeFile(caPath, rootCertificates[0]);
  const requests = [];
  const server = createServer((socket) => {
    let request = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      request = Buffer.concat([request, chunk]);
      if (request.length < 8) return;
      requests.push(request);
      socket.end('N');
    });
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `postgresql://fixture@127.0.0.1:${server.address().port}/specmark`;
  await assert.rejects(productionStore(`${url}?sslmode=verify-full&sslrootcert=${encodeURIComponent(caPath)}`), {
    message: 'Unable to initialise PostgreSQL storage',
  });
  assert.deepEqual(requests, [Buffer.from('0000000804d2162f', 'hex')]);
});

test('PostgreSQL list reads only summary column with keyset cursor, no jsonb casts, and backfills null summaries on open', async (t) => {
  assert.match(schema, /CREATE INDEX IF NOT EXISTS specmark_runs_created_at_id_idx\s+ON specmark_runs \(created_at DESC, id DESC\)/);
  assert.match(schema, /summary TEXT/);
  // Ensure list queries use summary for settled runs, fall back conditionally for rolling deploys, and never cast to json/jsonb.
  for (const sql of [queries.list, queries.listAfter]) {
    assert.match(sql, /SELECT[\s\S]*\bsummary\b[\s\S]*FROM\s+specmark_runs/i);
    assert.match(sql, /CASE\s+WHEN\s+summary\s+IS\s+NULL/i);
    assert.doesNotMatch(sql, /::jsonb?\b/i);
  }
  assert.match(queries.listMissingSummaryPostgres, /\bFOR\s+UPDATE\b/i);
  assert.match(queries.updateSummary, /summary_sequence\s*!=\s*last_sequence/i);

  const initCalls = [];
  const backfilled = [];
  const legacyRows = [
    {
      id: 'legacy-nul',
      created_at: '2026-12-22T04:00:00.000Z',
      initial_snapshot: JSON.stringify({
        id: 'legacy-nul',
        createdAt: '2026-12-22T04:00:00.000Z',
        scenario: { id: 'BM-00', title: 'Legacy \u0000', version: 1 },
        modelIds: ['model-z'],
        prompt: 'prompt with \u0000 and lone surrogate \ud83d',
      }),
      snapshot: JSON.stringify({
        status: 'completed',
        lanes: [{ modelId: 'model-z', output: 'output \u0000 \ud83d', stopReason: 'max_tokens' }],
      }),
    },
  ];
  let servedLegacy = false;
  const initClient = {
    async query(query, params) {
      initCalls.push([query, params]);
      if (query === queries.listMissingSummaryPostgres) {
        if (servedLegacy) return { rows: [] };
        servedLegacy = true;
        return { rows: legacyRows };
      }
      if (query === queries.updateSummary) {
        backfilled.push(params);
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  const queryCalls = [];
  const summaryC = buildRunSummary(
    { id: 'run-c', scenario: { id: 'BM-01', title: 'One', version: 1 }, modelIds: ['model-a'] },
    { status: 'completed', lanes: [{ truncated: true }] },
    '2026-12-22T05:02:00.000Z',
  );
  const summaryB = buildRunSummary(
    { id: 'run-b', scenario: { id: 'BM-02', title: 'Two', version: '2' }, modelIds: ['model-b'] },
    { status: 'failed', lanes: [] },
    '2026-12-22T05:01:00.000Z',
  );
  const summaryA = buildRunSummary(
    { id: 'run-a', scenario: { id: 'BM-03', title: 'Three', version: 3 }, modelIds: ['model-c'] },
    { status: 'completed', lanes: [] },
    '2026-12-22T05:00:00.000Z',
  );
  t.mock.method(pg.Pool.prototype, 'connect', async () => initClient);
  t.mock.method(pg.Pool.prototype, 'end', async () => {});
  t.mock.method(pg.Pool.prototype, 'query', async (query, params) => {
    queryCalls.push([query, params]);
    if (query === queries.list) {
      return {
        rows: [
          { id: 'run-c', created_at: '2026-12-22T05:02:00.000Z', summary: summaryC },
          { id: 'run-b', created_at: '2026-12-22T05:01:00.000Z', summary: summaryB },
          { id: 'run-a', created_at: '2026-12-22T05:00:00.000Z', summary: summaryA },
        ],
      };
    }
    if (query === queries.listAfter) {
      return {
        rows: [
          { id: 'run-a', created_at: '2026-12-22T05:00:00.000Z', summary: summaryA },
        ],
      };
    }
    throw new Error('Unexpected query');
  });

  const store = await createStore({ SPECMARK_DATABASE_URL: 'postgresql://fixture.invalid/specmark' });
  t.after(() => store.close());

  assert.ok(initCalls.some(([q]) => q === 'ALTER TABLE specmark_runs ADD COLUMN IF NOT EXISTS summary TEXT'));
  assert.equal(backfilled.length, 1);
  assert.equal(backfilled[0][0], 'legacy-nul');
  assert.deepEqual(JSON.parse(backfilled[0][1]), {
    id: 'legacy-nul',
    createdAt: '2026-12-22T04:00:00.000Z',
    status: 'completed',
    scenario: { id: 'BM-00', title: 'Legacy \u0000', version: 1 },
    modelIds: ['model-z'],
    hasTruncated: true,
  });

  const first = await store.list({ limit: 2 });
  assert.equal(queryCalls.length, 1);
  assert.deepEqual(queryCalls[0], [queries.list, [3]]);
  assert.deepEqual(first, {
    runs: [
      {
        id: 'run-c', createdAt: '2026-12-22T05:02:00.000Z', status: 'completed',
        scenario: { id: 'BM-01', title: 'One', version: 1 }, modelIds: ['model-a'], hasTruncated: true,
      },
      {
        id: 'run-b', createdAt: '2026-12-22T05:01:00.000Z', status: 'failed',
        scenario: { id: 'BM-02', title: 'Two', version: '2' }, modelIds: ['model-b'],
      },
    ],
    nextCursor: encodeListCursor({ createdAt: '2026-12-22T05:01:00.000Z', id: 'run-b' }),
  });

  const second = await store.list({ limit: 2, cursor: first.nextCursor });
  assert.equal(queryCalls.length, 2);
  assert.deepEqual(queryCalls[1], [queries.listAfter, ['2026-12-22T05:01:00.000Z', 'run-b', 3]]);
  assert.deepEqual(second, {
    runs: [
      {
        id: 'run-a', createdAt: '2026-12-22T05:00:00.000Z', status: 'completed',
        scenario: { id: 'BM-03', title: 'Three', version: 3 }, modelIds: ['model-c'],
      },
    ],
    nextCursor: null,
  });
});
