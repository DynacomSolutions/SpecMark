import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { createApplication } from '../server/index.js';

const host = '127.0.0.1';
const runPath = '/runs/3b1e19a4-75f5-4c03-b800-fc295083ef06';

function http(port, path, { body, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host, port, path, ...options }, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
    req.end(body);
  });
}

function fixture(t, { env = {}, run, list, archiveRun, cleanup } = {}) {
  const runs = new Map();
  const store = {
    async get(id) { return runs.get(id) ?? null; },
    async list() { return list ? list() : []; },
    async create(run) {
      runs.set(run.id, { ...structuredClone(run), events: [] });
    },
    async append(id, event) {
      const saved = { ...event, runId: id, occurredAt: new Date(0).toISOString() };
      runs.get(id).events.push(saved);
      return saved;
    },
    save: t.mock.fn(async run => {
      const { events } = runs.get(run.id);
      runs.set(run.id, { ...structuredClone(run), events });
    }),
    close: t.mock.fn(async () => {}),
  };
  const application = createApplication({
    env: { HOST: host, PORT: '0', ...env },
    gateway: {
      configured: true,
      models: [{ id: 'offline', label: 'Offline model', provider: 'test' }],
      run,
    },
    store,
    archiveRun,
    startTelemetry: async () => ({ stop: async () => ({}) }),
  });
  t.after(async () => {
    cleanup?.();
    const app = await application.catch(() => {});
    await app?.close();
  });
  return { application, store };
}

test('metrics stay on the app listener by default', async t => {
  const { application } = fixture(t);
  const app = await application;
  const { port } = await app.listen();
  assert.equal(app.metricsServer, undefined);
  const metrics = await http(port, '/metrics');
  assert.equal(metrics.status, 200);
  assert.match(metrics.body, /^specmark_active_runs 0$/m);
});

test('the separate metrics socket accepts only GET and HEAD /metrics', async t => {
  const { application } = fixture(t, {
    env: { SPECMARK_METRICS_PORT: '0', NODE_ENV: 'production', SPECMARK_ORIGIN: 'https://bench.example' },
  });
  const app = await application;
  const { port } = await app.listen();
  const metricsPort = app.metricsServer.address().port;
  assert.notEqual(port, metricsPort);

  const metrics = await http(metricsPort, '/metrics');
  assert.equal(metrics.status, 200);
  assert.equal(metrics.headers['content-type'], 'text/plain; version=0.0.4; charset=utf-8');
  assert.match(metrics.body, /^specmark_active_runs 0$/m);
  const head = await http(metricsPort, '/metrics', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-type'], metrics.headers['content-type']);
  assert.ok(Number(head.headers['content-length']) > 0);
  assert.equal(head.body, '');

  for (const path of ['/', runPath, '/runs/example', '/src/app.js', '/api/config', '/healthz', '/readyz', '/metrics/']) {
    assert.equal((await http(metricsPort, path)).status, 404, path);
  }
  assert.equal((await http(metricsPort, '/metrics', { method: 'POST' })).status, 404);
  assert.equal((await http(port, '/metrics')).status, 404);
  assert.equal((await http(port, '/metrics', { method: 'HEAD' })).status, 404);
  assert.deepEqual(JSON.parse((await http(port, '/healthz')).body), { alive: true });
  assert.deepEqual(JSON.parse((await http(port, '/readyz')).body), { ready: true });
  assert.equal((await http(port, '/src/app.js')).status, 200);
  assert.equal((await http(port, '/api/config')).status, 403);
  const trusted = await http(port, '/api/config', { headers: { Host: 'bench.example' } });
  assert.equal(trusted.status, 200);
  assert.equal(JSON.parse(trusted.body).configured, true);

  const index = await http(port, '/');
  assert.equal(index.status, 200);
  for (const path of ['/runs', '/scenarios', runPath, `${runPath}/blind-review`, `${runPath}/blind-review/1`, '/runs/example?source=wizard']) {
    const page = await http(port, path);
    assert.equal(page.status, 200);
    assert.equal(page.body, index.body);
    const headPage = await http(port, path, { method: 'HEAD' });
    assert.equal(headPage.status, 200);
    assert.equal(headPage.headers['content-length'], index.headers['content-length']);
    assert.equal(headPage.body, '');
    assert.equal((await http(port, path, { method: 'POST' })).status, 404);
  }
  for (const path of ['/runs/EXAMPLE', '/runs/not-an-id', runPath + '/extra', runPath + '/blind-review/model-id', '/anything']) {
    assert.equal((await http(port, path)).status, 404, path);
  }
});

test('invalid metrics ports fail during configuration', async () => {
  for (const value of ['', ' ', '-1', '65536', '1.5', '1e3', '0x10', 'metrics', '10\n']) {
    await assert.rejects(createApplication({ env: { SPECMARK_METRICS_PORT: value } }),
      { message: 'Invalid SPECMARK_METRICS_PORT.' }, JSON.stringify(value));
  }
});

for (const key of ['PORT', 'SPECMARK_METRICS_PORT']) {
  test(`bind failure on ${key} rolls back startup and releases storage`, async t => {
    const occupied = createServer().listen(0, host);
    t.after(() => new Promise(resolve => occupied.close(resolve)));
    await once(occupied, 'listening');
    const { application, store } = fixture(t, {
      env: { SPECMARK_METRICS_PORT: '0', [key]: String(occupied.address().port) },
    });
    const app = await application;
    const appListened = t.mock.fn();
    app.server.on('listening', appListened);
    let metricsPort;
    app.metricsServer.on('listening', () => { metricsPort = app.metricsServer.address().port; });

    await assert.rejects(app.listen(), { code: 'EADDRINUSE' });
    assert.equal(appListened.mock.callCount(), 0);
    assert.equal(app.server.listening, false);
    assert.equal(app.metricsServer.listening, false);
    if (key === 'PORT') {
      assert.ok(metricsPort);
      await assert.rejects(http(metricsPort, '/metrics'), { code: 'ECONNREFUSED' });
    } else {
      assert.equal(metricsPort, undefined);
    }
    await app.close();
    assert.equal(store.close.mock.callCount(), 1);
  });
}

test('metrics remain available through the last app request, run and archive write', async t => {
  const requestStarted = Promise.withResolvers();
  const releaseRequest = Promise.withResolvers();
  const runStarted = Promise.withResolvers();
  const releaseRun = Promise.withResolvers();
  const archiveStarted = Promise.withResolvers();
  const releaseArchive = Promise.withResolvers();
  const { application, store } = fixture(t, {
    env: { SPECMARK_METRICS_PORT: '0' },
    cleanup() {
      releaseRequest.resolve();
      releaseRun.resolve();
      releaseArchive.resolve();
    },
    async list() {
      requestStarted.resolve();
      await releaseRequest.promise;
      return [];
    },
    async run() {
      runStarted.resolve();
      await releaseRun.promise;
      return { output: 'Offline answer.', metrics: {} };
    },
    async archiveRun() {
      archiveStarted.resolve();
      await releaseArchive.promise;
    },
  });
  const app = await application;
  const { port } = await app.listen();
  const metricsPort = app.metricsServer.address().port;
  const accepted = await http(port, '/api/runs', {
    method: 'POST',
    headers: { Origin: `http://${host}:${port}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenarioId: 'BM-01', modelIds: ['offline'], prompt: 'Offline prompt.' }),
  });
  assert.equal(accepted.status, 202, accepted.body);
  await runStarted.promise;
  const finalRequest = http(port, '/api/runs');
  await requestStarted.promise;

  const intakeClosed = once(app.server, 'close');
  const closing = app.close();
  assert.equal(app.close(), closing);
  const checkMetrics = async () => {
    const scraping = await http(metricsPort, '/metrics');
    assert.equal(scraping.status, 200);
    assert.match(scraping.body, /^specmark_active_runs 1$/m);
    assert.equal(store.close.mock.callCount(), 0);
  };
  await checkMetrics();
  releaseRequest.resolve();
  const finalResponse = await finalRequest;
  assert.equal(finalResponse.status, 200);
  assert.equal(finalResponse.headers.connection, 'close');
  await intakeClosed;
  await assert.rejects(http(port, '/healthz', { agent: false }), { code: 'ECONNREFUSED' });
  await checkMetrics();

  releaseRun.resolve();
  await archiveStarted.promise;
  await checkMetrics();
  releaseArchive.resolve();
  await closing;
  assert.equal(store.save.mock.calls.at(-1).arguments[0].status, 'completed');
  assert.equal(store.close.mock.callCount(), 1);
  await assert.rejects(http(metricsPort, '/metrics', { agent: false }), { code: 'ECONNREFUSED' });
});
