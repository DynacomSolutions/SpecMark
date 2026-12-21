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
import { queries } from '../server/storage/schema.js';
import { createStore } from '../server/store.js';

const productionStore = (url) => createStore({
  NODE_ENV: 'production',
  SPECMARK_DATABASE_URL: url,
});
const caError = { message: 'SPECMARK_DATABASE_URL must use verify-full TLS with a readable CA' };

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

test('bundled pg requests TLS and refuses a server that only accepts plaintext', { timeout: 5000 }, async (t) => {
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
