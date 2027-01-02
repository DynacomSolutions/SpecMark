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
import { queries, schema } from '../server/storage/schema.js';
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
  const failure = new Error('forced second queue insert failure');
  let sequence;
  let failWrite = true;
  const client = {
    async query(query, params) {
      calls.push([query, params]);
      if (query === queries.reserveSequence) return { rows: [{ last_sequence: String(++sequence) }] };
      if (query === queries.insertEvent && sequence === 2 && failWrite) throw failure;
      return { rowCount: 1 };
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
    const operation = backend.create(id, createdAt, initial, state, payloads);
    let events;
    if (failWrite) await assert.rejects(operation, error => error === failure);
    else events = await operation;
    const [, , firstOccurredAt] = calls[3][1];
    const [, , secondOccurredAt] = calls[5][1];
    assert.deepEqual(calls, [
      ['BEGIN', undefined],
      [queries.create, [id, createdAt, initial, state]],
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
  const client = {
    async query(query, params) {
      calls.push([query, params]);
      if (query === queries.reserveSequence) return { rows: [{ last_sequence: '1' }] };
      if (query === queries.save && failWrite) throw failure;
      return { rowCount: 1 };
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
      [queries.save, ['run-1', snapshot]],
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

test('PostgreSQL list uses projected summary SQL with keyset cursor and limit + 1', async (t) => {
  assert.match(schema, /CREATE INDEX IF NOT EXISTS specmark_runs_created_at_id_idx\s+ON specmark_runs \(created_at DESC, id DESC\)/);
  // Ensure list queries project summary fields rather than selecting raw initial_snapshot/snapshot columns.
  for (const sql of [queries.listPostgres, queries.listPostgresAfter, queries.listSqlite, queries.listSqliteAfter]) {
    assert.doesNotMatch(sql, /SELECT[\s\S]*,\s*(?:initial_snapshot|snapshot)\s*(?:,|FROM)/i);
  }

  const queryCalls = [];
  const initClient = {
    async query() { return { rowCount: 0, rows: [] }; },
    release() {},
  };
  t.mock.method(pg.Pool.prototype, 'connect', async () => initClient);
  t.mock.method(pg.Pool.prototype, 'end', async () => {});
  t.mock.method(pg.Pool.prototype, 'query', async (query, params) => {
    queryCalls.push([query, params]);
    if (query === queries.listPostgres) {
      return {
        rows: [
          {
            id: 'run-c', created_at: '2026-12-22T05:02:00.000Z', status: 'completed',
            scenario_id: 'BM-01', scenario_title: 'One', scenario_version: 1,
            model_ids: ['model-a'], has_truncated: true,
          },
          {
            id: 'run-b', created_at: '2026-12-22T05:01:00.000Z', status: 'failed',
            scenario_id: 'BM-02', scenario_title: 'Two', scenario_version: '2',
            model_ids: ['model-b'], has_truncated: false,
          },
          {
            id: 'run-a', created_at: '2026-12-22T05:00:00.000Z', status: 'completed',
            scenario_id: 'BM-03', scenario_title: 'Three', scenario_version: 3,
            model_ids: ['model-c'], has_truncated: false,
          },
        ],
      };
    }
    if (query === queries.listPostgresAfter) {
      return {
        rows: [
          {
            id: 'run-a', created_at: '2026-12-22T05:00:00.000Z', status: 'completed',
            scenario_id: 'BM-03', scenario_title: 'Three', scenario_version: 3,
            model_ids: ['model-c'], has_truncated: false,
          },
        ],
      };
    }
    throw new Error('Unexpected query');
  });

  const store = await createStore({ SPECMARK_DATABASE_URL: 'postgresql://fixture.invalid/specmark' });
  t.after(() => store.close());

  const first = await store.list({ limit: 2 });
  assert.equal(queryCalls.length, 1);
  assert.deepEqual(queryCalls[0], [queries.listPostgres, [3]]);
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
  assert.deepEqual(queryCalls[1], [queries.listPostgresAfter, ['2026-12-22T05:01:00.000Z', 'run-b', 3]]);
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
