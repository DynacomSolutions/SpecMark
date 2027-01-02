import assert from 'node:assert/strict';
import { constants } from 'node:buffer';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { get as httpGet, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApplication } from '../server/index.js';
import { createGateway } from '../server/gateway.js';
import {
  createHttpServer,
  DEFAULT_MAX_REQUEST_BYTES,
  MAX_SSE_PENDING_BYTES,
  MAX_SSE_PENDING_EVENTS,
} from '../server/http.js';
import { createStore } from '../server/store.js';
import { materializeScenario, exampleOutput } from '../src/scenarios.js';

const models = [
  { id: 'first', label: 'First', provider: 'test', metadata: { private: 'internal-only' } },
  { id: 'second', label: 'Second', provider: 'test' },
  { id: 'route', label: 'Draft and review', provider: 'test', steps: ['first', 'second'] },
];
const settings = { temperature: 0, effort: 'medium', maxTokens: 1024 };
const request = { scenarioId: 'BM-01', modelIds: ['first'], settings };
const metrics = { inputTokens: 12, outputTokens: 5, latencyMs: 900, ttftMs: 100, costUsd: 0.0001, resourceUnits: 18 };
const success = async () => ({ output: exampleOutput('BM-01'), metrics });

async function sample({ onSample }) {
  await onSample({ phase: 'start' });
  return {
    async stop({ storageBytes }) {
      await onSample({ phase: 'stop' });
      return { durationMs: 350, storageBytes };
    },
  };
}

// Use the production SQLite store and real HTTP parsing. Completion follows
// the last saved transition, without polling or depending on elapsed time.
async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-api-'));
  const env = { HOST: '127.0.0.1', PORT: '0', SPECMARK_DB_PATH: join(dir, 'state.db'), ...options.env };
  const store = await createStore({ ...env, NODE_ENV: 'test' });
  const completions = new Map();
  const transition = store.transition;
  store.transition = async (id, event, deriveSnapshot) => {
    const saved = await transition(id, event, deriveSnapshot);
    if (['run.completed', 'run.partial', 'run.failed', 'run.cancelled'].includes(saved.type)) completion(id).resolve();
    return saved;
  };
  function completion(id) {
    if (!completions.has(id)) completions.set(id, Promise.withResolvers());
    return completions.get(id);
  }
  const app = await createApplication({
    env, store, startTelemetry: options.startTelemetry ?? sample,
    gateway: options.gateway ?? { models, configured: true, run: options.run ?? success },
  });
  t.after(async () => {
    options.cleanup?.();
    await app.close();
    await rm(dir, { recursive: true });
  });
  const { port } = await app.listen();
  const base = 'http://127.0.0.1:' + port;
  const get = path => fetch(base + path);
  const post = (path, data, headers = {}) => fetch(base + path, {
    method: 'POST', headers: { Origin: env.SPECMARK_ORIGIN ?? base, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(data),
  });
  async function start(data = request) {
    const response = await post('/api/runs', data);
    assert.equal(response.status, 202);
    const run = await response.json();
    assert.equal(run.status, 'queued');
    return run;
  }
  const read = async id => (await get('/api/runs/' + id)).json();
  async function finish(id) {
    await completion(id).promise;
    return read(id);
  }
  return { app, base, env, get, post, start, finish, read, store };
}

test('parallel lanes stream independent output and survive a failed neighbour', async t => {
  const release = Promise.withResolvers();
  const allStarted = Promise.withResolvers();
  const calls = [];
  const api = await fixture(t, {
    cleanup: release.resolve,
    async run({ modelId, prompt, settings, onEvent }) {
      await onEvent({ type: 'output.delta', text: modelId + ' partial\n' });
      calls.push({ modelId, prompt, settings });
      if (calls.length === 2) allStarted.resolve();
      await release.promise;
      if (modelId === 'first') throw new Error('internal-only upstream failure');
      await onEvent({ type: 'reasoning.summary', text: 'Compared the options.' });
      return success();
    },
  });
  const queued = await api.start({ ...request, modelIds: ['first', 'second'] });
  await allStarted.promise;
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.settings), [settings, settings]);
  assert.ok(calls.every(call => call.prompt === queued.prompt));
  const active = await api.read(queued.id);
  assert.equal(active.status, 'running');
  assert.deepEqual(active.lanes.map(lane => lane.output), ['first partial\n', 'second partial\n']);
  assert.ok(active.lanes.every(lane => lane.status === 'running'));
  assert.match(await (await api.get('/metrics')).text(), /specmark_active_runs 1/);
  release.resolve();
  const done = await api.finish(queued.id);
  assert.equal(done.status, 'partial');
  assert.equal(done.lanes[0].status, 'failed');
  assert.equal(done.lanes[0].output, 'first partial\n');
  assert.equal(done.lanes[0].evaluation, null);
  assert.equal(done.lanes[1].status, 'completed');
  assert.deepEqual(done.lanes[1].metrics, metrics);
  assert.equal(typeof done.lanes[1].evaluation.score, 'number');
  assert.equal(done.lanes[1].evaluation.scoreBasis, 'full');
  assert.equal(done.events.filter(event => event.type === 'criterion.checked').length, done.scenario.criteria.length);
  assert.equal(done.events.at(-1).type, 'run.partial');
  assert.ok(done.resources.storageBytes > 0);
  assert.deepEqual(done.events.filter(event => event.type === 'resource.sample').map(event => event.sample.phase), ['start', 'stop']);
  done.events.forEach((event, index) => {
    assert.equal(event.sequence, index + 1);
    assert.equal(event.runId, done.id);
    assert.ok(Number.isFinite(Date.parse(event.occurredAt)));
  });
  assert.doesNotMatch(JSON.stringify(done), /internal-only/);
  const summaries = await (await api.get('/api/runs')).json();
  assert.equal(summaries.runs[0].id, done.id);
  assert.equal(summaries.runs[0].prompt, undefined);
  assert.equal(summaries.nextCursor, null);
  const report = await (await api.get('/metrics')).text();
  assert.match(report, /specmark_lanes_total\{outcome="failed"\} 1/);
  assert.doesNotMatch(report, /\bfirst\b|\bsecond\b|BM-01|partial output/);
  assert.ok(!report.includes(done.id));
});

test('cancel aborts only the active run, retains partial output and is idempotent', async t => {
  const started = Promise.withResolvers();
  const api = await fixture(t, {
    async run({ signal, onEvent, modelId }) {
      if (modelId === 'second') return success();
      await onEvent({ type: 'output.delta', text: 'Unfinished' });
      started.resolve();
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  const first = await api.start();
  await started.promise;
  const second = await api.start({ ...request, modelIds: ['second'] });
  assert.equal((await api.finish(second.id)).status, 'completed');
  const path = '/api/runs/' + first.id + '/cancel';
  const response = await api.post(path, {});
  assert.equal(response.status, 200);
  const cancelled = await response.json();
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.lanes[0].output, 'Unfinished');
  assert.equal(cancelled.lanes[0].status, 'cancelled');
  assert.equal(cancelled.lanes[0].evaluation, null);
  assert.equal(cancelled.events.at(-1).type, 'run.cancelled');
  assert.deepEqual(await (await api.post(path, {})).json(), cancelled);
  assert.equal((await api.read(second.id)).status, 'completed');
});

test('custom prompts require human scores and retain the history after restart', async t => {
  const api = await fixture(t);
  const queued = await api.start({ ...request, prompt: 'Compare two unnamed alternatives.' });
  const done = await api.finish(queued.id);
  const lane = done.lanes[0];
  assert.equal(done.customPrompt, true);
  assert.equal(lane.evaluation.score, null);
  assert.ok(lane.evaluation.checks.every(check => check.passed === null));
  const path = '/api/runs/' + done.id + '/reviews';
  const review = { modelId: 'first', reviewer: 'Reviewer A', reason: 'Both alternatives identified.', score: 88 };
  assert.equal((await api.post(path, { ...review, score: 101 })).status, 400);
  assert.equal((await api.post(path, { ...review, reason: ' ' })).status, 400);
  assert.equal((await api.post(path, { ...review, modelId: 'second' })).status, 400);
  assert.equal((await api.post(path, review)).status, 200);
  const updated = await (await api.post(path, { ...review, score: 0, reason: 'Evidence missing.' })).json();
  assert.deepEqual(updated.reviews.map(r => [r.previousScore, r.score]), [[null, 88], [88, 0]]);
  assert.equal(updated.lanes[0].evaluation.score, null);
  assert.equal(updated.lanes[0].reviewedScore, 0);
  await api.app.close();
  const reopened = await createApplication({ env: api.env, gateway: { models, configured: false } });
  try {
    assert.deepEqual(await reopened.runner.get(done.id), updated);
  } finally {
    await reopened.close();
  }
});

test('the actual gateway adapter records routed steps while scoring only the final answer', async t => {
  const calls = [];
  const gateway = createGateway({
    SPECMARK_MODELS: JSON.stringify(models), SPECMARK_GATEWAY_URL: 'https://gateway.example/v1',
    SPECMARK_GATEWAY_KEY: 'offline-test-value',
  }, async (_, { body }) => {
    const { model, messages } = JSON.parse(body);
    calls.push(messages[0].content);
    const chunk = { choices: [{ delta: { content: model } }], usage: { prompt_tokens: 8, completion_tokens: 2 } };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const api = await fixture(t, { gateway });
  const scenarioId = 'BM-06';
  const anchorUtc = '2026-12-22T23:30:00Z';
  const scenario = materializeScenario(scenarioId, anchorUtc);
  const queued = await api.start({
    scenarioId, anchorUtc, modelIds: ['route'], scenarioVersion: scenario.version, prompt: scenario.prompt,
  });
  const done = await api.finish(queued.id);
  assert.equal(done.customPrompt, false);
  assert.equal(done.anchorUtc, anchorUtc);
  assert.equal(done.lanes[0].output, 'second');
  assert.equal(done.lanes[0].metrics.inputTokens, 16);
  assert.equal(done.lanes[0].evaluation.scoreBasis, 'quality-coverage');
  assert.deepEqual(done.events.filter(event => event.type === 'output.delta').map(e => [e.laneId, e.modelId]), [
    ['route', 'first'], ['route', 'second'],
  ]);
  assert.equal(calls[0], scenario.prompt);
  assert.ok(calls[1].includes('first'));
  assert.ok(!JSON.stringify(done).includes('offline-test-value'));
});

test('only public browser files and model metadata are served', async t => {
  const api = await fixture(t);
  const config = await (await api.get('/api/config')).json();
  assert.equal(config.configured, true);
  assert.deepEqual(config.models[0], { id: 'first', label: 'First', provider: 'test' });
  assert.deepEqual(config.models[2].steps, ['first', 'second']);
  for (const path of ['/', '/index.html', '/favicon.svg', '/src/app.js', '/src/scenarios.js', '/src/styles.css']) {
    const response = await api.get(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(response.headers.get('content-security-policy'), /https:\/\/esm\.sh/);
    assert.match(response.headers.get('content-security-policy'), /https:\/\/cdn\.jsdelivr\.net/);
    assert.match(response.headers.get('content-security-policy'), /https:\/\/unpkg\.com/);
  }
  for (const path of ['/server/index.js', '/.git/config', '/.env', '/package.json', '/test/api.test.js',
    '/src/scenarios/%2e%2e%2f%2e%2e%2fserver%2findex.js', '/src/ui/data.json', '/api/runs/bad']) {
    assert.equal((await api.get(path)).status, 404, path);
  }
  assert.equal((await api.get('/healthz')).status, 200);
  assert.equal((await api.get('/readyz')).status, 200);
});

test('unconfigured gateways reject live work without creating fallback records', async t => {
  const api = await fixture(t, { gateway: createGateway({}) });
  assert.equal((await api.get('/healthz')).status, 200);
  assert.equal((await api.get('/readyz')).status, 503);
  assert.deepEqual(await (await api.get('/api/config')).json(), { configured: false, models: [] });
  assert.equal((await api.post('/api/runs', request)).status, 503);
  assert.deepEqual(await (await api.get('/api/runs')).json(), { runs: [], nextCursor: null });
});

test('production warms the client modules and serves the API only on its configured host', async t => {
  const api = await fixture(t, { env: { NODE_ENV: 'production', SPECMARK_ORIGIN: 'https://bench.example' } });
  for (const path of ['/', '/src/app.js', '/src/ui/runs.js', '/src/scenarios/bm06.js', '/docs/api.md']) {
    assert.equal((await api.get(path)).status, 200, path);
  }
  const html = await (await api.get('/')).text();
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"\s*\/>/);
  const manifestResponse = await api.get('/manifest.webmanifest');
  assert.equal(manifestResponse.status, 200);
  assert.equal(manifestResponse.headers.get('content-type'), 'application/manifest+json');
  assert.equal(manifestResponse.headers.get('cache-control'), 'no-store');
  const manifest = await manifestResponse.json();
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);
  for (const icon of manifest.icons) {
    const response = await api.get(icon.src);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(icon.type, 'image/png');
    const png = Buffer.from(await response.arrayBuffer());
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.subarray(12, 16).toString(), 'IHDR');
    assert.equal(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20), icon.sizes);
  }
  const ready = await api.get('/readyz');
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get('cache-control'), 'no-store');
  assert.equal((await api.get('/api/config')).status, 403);
  const [trusted] = await once(httpGet(api.base + '/api/config', { headers: { Host: 'bench.example' } }), 'response');
  assert.equal(trusted.statusCode, 200);
  const chunks = [];
  for await (const chunk of trusted) chunks.push(chunk);
  assert.equal(JSON.parse(Buffer.concat(chunks)).configured, true);
  api.app.runner.beginDrain();
  assert.deepEqual(await (await api.get('/readyz')).json(), { ready: false });
});

test('a failed store read makes the application unready while it stays live', async t => {
  const api = await fixture(t, { env: { NODE_ENV: 'production', SPECMARK_ORIGIN: 'https://bench.example' } });
  assert.equal((await api.get('/readyz')).status, 200);
  await api.store.close();
  const ready = await api.get('/readyz');
  assert.equal(ready.status, 503);
  assert.deepEqual(await ready.json(), { ready: false });
  assert.equal((await api.get('/healthz')).status, 200);
});

test('credential fragments are redacted before output and reasoning enter the journal', async t => {
  const released = Promise.withResolvers();
  const streamed = Promise.withResolvers();
  const fakeKey = 'offline-test-shared-value';
  const output = 'Useful line\nauthorization="private-first\nprivate-last"\n' + fakeKey;
  const api = await fixture(t, {
    env: { SPECMARK_GATEWAY_KEY: fakeKey }, cleanup: released.resolve,
    async run({ onEvent }) {
      await onEvent({ type: 'output.delta', text: 'Useful line\n' });
      await onEvent({ type: 'output.delta', text: 'authoriz' });
      await onEvent({ type: 'output.delta', text: 'ation="private-first\n' });
      await onEvent({ type: 'reasoning.summary', text: 'Bearer\n' });
      await onEvent({ type: 'reasoning.summary', text: 'synthetic-reasoning-value' });
      streamed.resolve();
      await released.promise;
      await onEvent({ type: 'output.delta', text: 'private-last"\noffline-test-' });
      await onEvent({ type: 'output.delta', text: 'shared-value' });
      await onEvent({ type: 'agent.completed', output });
      return { output, metrics };
    },
  });
  const queued = await api.start();
  await streamed.promise;
  const active = await api.read(queued.id);
  assert.equal(active.lanes[0].output, 'Useful line\n');
  assert.doesNotMatch(JSON.stringify(active), /private-first|synthetic-reasoning-value/);
  released.resolve();
  const done = await api.finish(queued.id);
  assert.equal(done.lanes[0].status, 'completed');
  assert.match(done.lanes[0].output, /Useful line/);
  assert.doesNotMatch(JSON.stringify(done), /private-first|private-last|synthetic-reasoning-value|offline-test-shared-value/);
});

test('same-origin and request format checks also protect cancellation and reviews', async t => {
  const api = await fixture(t, { env: { SPECMARK_ORIGIN: 'https://bench.example', SPECMARK_MAX_REQUEST_BYTES: '256' } });
  const path = '/api/runs';
  for (const route of [path, path + '/ab/cancel', path + '/ab/reviews']) {
    assert.equal((await api.post(route, request, { Origin: 'https://other.example' })).status, 403);
    assert.equal((await api.post(route, request, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await api.post(route, request, { 'Content-Type': 'text/plain' })).status, 415);
    const absent = await fetch(api.base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(absent.status, 403);
  }
  assert.equal((await api.post(path, { ...request, prompt: 'x'.repeat(257) })).status, 413);
  const malformed = await fetch(api.base + path, {
    method: 'POST', headers: { Origin: 'https://bench.example', 'Content-Type': 'application/json' }, body: '{',
  });
  assert.equal(malformed.status, 400);
  const accepted = await api.start();
  assert.equal((await api.finish(accepted.id)).status, 'completed');
});

test('invalid inputs are rejected before the first gateway request', async t => {
  let calls = 0;
  const api = await fixture(t, { run: async () => { calls++; return success(); } });
  for (const bad of [
    { modelIds: [] }, { modelIds: ['first', 'first'] }, { modelIds: ['unregistered'] }, { settings: null },
    { settings: { temperature: -1 } }, { settings: { maxTokens: 2.5 } }, { settings: { effort: ' ' } },
    { settings: { apiKey: 'example' } }, { scenarioId: 'unregistered' }, { anchorUtc: 'yesterday' },
    { anchorUtc: '2026-02-30T13:15:00Z' }, { prompt: '' }, { prompt: 'Authorization: Bearer redaction-test' },
  ]) assert.equal((await api.post('/api/runs', { ...request, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await api.post('/api/runs', { ...request, scenarioVersion: 'unknown' })).status, 409);
  assert.equal(calls, 0);
  assert.deepEqual(await (await api.get('/api/runs')).json(), { runs: [], nextCursor: null });
});

test('draining rejects new work while an accepted run finishes and remains durable', async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const api = await fixture(t, {
    cleanup: release.resolve,
    async run({ signal }) {
      started.resolve();
      await release.promise;
      assert.equal(signal.aborted, false);
      return success();
    },
  });
  const run = await api.start();
  await started.promise;
  api.app.runner.beginDrain();
  assert.equal((await api.get('/readyz')).status, 503);
  assert.equal((await api.post('/api/runs', request)).status, 503);
  const closing = api.app.close();
  release.resolve();
  await closing;
  const store = await createStore(api.env);
  try {
    const saved = await store.get(run.id);
    assert.equal(saved.status, 'completed');
    assert.equal(saved.events.at(-1).type, 'run.completed');
  } finally {
    await store.close();
  }
});

test('sampling failures do not discard useful answers or reveal exception text', async t => {
  const api = await fixture(t, { startTelemetry: async () => { throw new Error('internal-only'); } });
  const queued = await api.start();
  const done = await api.finish(queued.id);
  assert.equal(done.status, 'completed');
  assert.ok(done.events.some(event => event.type === 'telemetry.failed'));
  assert.doesNotMatch(JSON.stringify(done), /internal-only/);
});

test('the optional archive receives a finished run and drains before shutdown', async t => {
  const objects = [];
  const api = await fixture(t, {
    env: {
      SPECMARK_ARCHIVE_ENABLED: 'true', SPECMARK_ARCHIVE_BUCKET: 'test-archive',
      SPECMARK_ARCHIVE_ENDPOINT: 'https://archive.example',
      SPECMARK_ARCHIVE_ACCESS_KEY_ID: 'offline-test-id', SPECMARK_ARCHIVE_SECRET_ACCESS_KEY: 'offline-test-value',
      ARCHIVE_TRANSPORT: { async putObject(object) { objects.push(object); } },
    },
  });
  const queued = await api.start();
  assert.equal((await api.finish(queued.id)).status, 'completed');
  await api.app.close();
  assert.deepEqual(objects.map(object => object.key), ['events.ndjson.gz', 'metadata.json', 'manifest.json']
    .map(name => queued.id + '/' + name));
  assert.equal(JSON.parse(objects[1].body).status, 'completed');
});

test('artifact route serves extracted HTML with sandboxed CSP and returns 404 when missing', async t => {
  const html = '<!doctype html><html><body>Playable scene</body></html>';
  const api = await fixture(t, {
    async run({ onEvent }) {
      const output = '```html\n' + html + '\n```';
      await onEvent({ type: 'output.delta', text: output });
      return { output, usage: { inputTokens: 10, outputTokens: 20, costUsd: 0.01 } };
    },
  });
  const queued = await api.start();
  const completed = await api.finish(queued.id);
  const modelId = completed.lanes[0].modelId;

  const found = await api.get('/runs/' + queued.id + '/artifacts/' + encodeURIComponent(modelId));
  assert.equal(found.status, 200);
  assert.equal(found.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(found.headers.get('content-security-policy'), /sandbox allow-scripts allow-downloads/);
  assert.equal(found.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(found.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(await found.text(), html + '\n');

  const missingLane = await api.get('/runs/' + queued.id + '/artifacts/does-not-exist');
  assert.equal(missingLane.status, 404);

  const missingRun = await api.get('/runs/00000000-0000-4000-8000-000000000000/artifacts/' + encodeURIComponent(modelId));
  assert.equal(missingRun.status, 404);
});

test('default request body limit enforces 8 MiB and supports validated env override', async t => {
  assert.equal(DEFAULT_MAX_REQUEST_BYTES, 8 * 1024 * 1024);

  const api = await fixture(t);
  // Payload exceeding 8 MiB is rejected with 413.
  const oversize = JSON.stringify({ ...request, prompt: 'a'.repeat(DEFAULT_MAX_REQUEST_BYTES + 1) });
  const overRes = await fetch(api.base + '/api/runs', {
    method: 'POST',
    headers: { Origin: api.base, 'Content-Type': 'application/json' },
    body: oversize,
  });
  assert.equal(overRes.status, 413);

  // Chunked payload (no Content-Length) exceeding 8 MiB is also rejected with 413.
  const chunkedStatus = await new Promise((resolve, reject) => {
    const req = httpRequest(api.base + '/api/runs', {
      method: 'POST',
      headers: { Origin: api.base, 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
    }, res => {
      res.resume();
      res.once('end', () => resolve(res.statusCode));
    });
    req.on('error', err => {
      if (err.code === 'EPIPE' || err.code === 'ECONNRESET') return;
      reject(err);
    });
    const chunk = Buffer.alloc(1024 * 1024, 'a');
    req.write('{"scenarioId":"BM-01","modelIds":["first"],"prompt":"');
    for (let i = 0; i < 9; i++) {
      if (req.destroyed) break;
      req.write(chunk);
    }
    if (!req.destroyed) req.end('"}');
  });
  assert.equal(chunkedStatus, 413);

  // Payload within 8 MiB is accepted.
  const withinLimit = await api.post('/api/runs', { ...request, prompt: 'b'.repeat(256 * 1024) });
  assert.equal(withinLimit.status, 202);
  const accepted = await withinLimit.json();
  await api.finish(accepted.id);

  // Explicit env override above 8 MiB allows larger bodies.
  const overrideLimit = 9 * 1024 * 1024;
  const bigger = await fixture(t, { env: { SPECMARK_MAX_REQUEST_BYTES: String(overrideLimit) } });
  const bigPrompt = 'c'.repeat(DEFAULT_MAX_REQUEST_BYTES + 1024);
  const bigRes = await bigger.post('/api/runs', { ...request, prompt: bigPrompt });
  assert.equal(bigRes.status, 202);
  const bigRun = await bigRes.json();
  await bigger.finish(bigRun.id);

  // Invalid SPECMARK_MAX_REQUEST_BYTES values fail server creation.
  for (const invalid of ['0', '-1', '1.5', 'not-a-number', '', String(constants.MAX_STRING_LENGTH + 1)]) {
    await assert.rejects(
      createHttpServer({ runner: api.app.runner, env: { SPECMARK_MAX_REQUEST_BYTES: invalid } }),
      /Invalid SPECMARK_MAX_REQUEST_BYTES/,
    );
  }
});

test('GET /api/runs paginates summary-only runs and validates limit and cursor', async t => {
  const api = await fixture(t);
  const createdIds = [];
  for (let i = 0; i < 5; i++) {
    const queued = await api.start({ ...request, prompt: `Secret-free prompt ${i}` });
    await api.finish(queued.id);
    createdIds.push(queued.id);
  }

  // Page through 2 at a time.
  const seen = [];
  let cursor = null;
  for (let page = 0; page < 4; page++) {
    const qs = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2';
    const res = await api.get('/api/runs' + qs);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.runs));
    for (const item of body.runs) {
      seen.push(item.id);
      assert.equal(item.prompt, undefined);
      assert.equal(item.lanes, undefined);
      assert.equal(item.events, undefined);
      assert.equal(item.settings, undefined);
    }
    cursor = body.nextCursor;
    if (!cursor) break;
  }
  assert.equal(cursor, null);
  assert.equal(seen.length, 5);
  assert.deepEqual(new Set(seen), new Set(createdIds));

  // Invalid query parameters return 400.
  for (const query of [
    '?limit=0',
    '?limit=-1',
    '?limit=51',
    '?limit=abc',
    '?limit=1.5',
    '?limit=1&limit=2',
    '?cursor=',
    '?cursor=not-valid-cursor',
    '?cursor=e30',
    '?cursor=a&cursor=b',
    '?unknown=1',
  ]) {
    const bad = await api.get('/api/runs' + query);
    assert.equal(bad.status, 400, query);
  }
});

test('GET /api/runs/:id/events handles SSE backpressure and disconnects stalled clients', async t => {
  const subscribers = new Map();
  let unsubscribedCount = 0;
  const runId = '11111111-2222-4333-8444-555555555555';
  const fakeRunner = {
    ready: true,
    config: { configured: true, models: [] },
    metrics: () => ({ activeRuns: 0, runs: {}, lanes: {} }),
    async get(id) {
      assert.equal(id, runId);
      return { id: runId, status: 'running', lanes: [], events: [{ sequence: 1, type: 'run.started' }] };
    },
    subscribe(id, listener) {
      subscribers.set(id, listener);
      return () => {
        if (subscribers.get(id) === listener) {
          subscribers.delete(id);
          unsubscribedCount++;
        }
      };
    },
  };

  const server = await createHttpServer({ runner: fakeRunner, env: {} });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;

  // 1. Slow consumer that pauses reading and later resumes receives events in order without dropping.
  const [slowRes] = await once(httpGet({ host: '127.0.0.1', port, path: `/api/runs/${runId}/events` }), 'response');
  assert.equal(slowRes.statusCode, 200);
  slowRes.pause();
  // Wait briefly until subscription is registered.
  for (let i = 0; i < 20 && !subscribers.has(runId); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const emit = subscribers.get(runId);
  assert.equal(typeof emit, 'function');
  for (let seq = 2; seq <= 25; seq++) {
    emit({ sequence: seq, type: 'output.delta', text: 'x'.repeat(2048) });
  }
  let received = '';
  const allArrived = Promise.withResolvers();
  slowRes.on('data', chunk => {
    received += chunk.toString('utf8');
    if (received.includes('id: 25\n')) allArrived.resolve();
  });
  slowRes.resume();
  await allArrived.promise;
  const ids = [...received.matchAll(/^id: (\d+)$/gm)].map(m => Number(m[1]));
  assert.deepEqual(ids, Array.from({ length: 24 }, (_, i) => i + 2));
  slowRes.destroy();
  for (let i = 0; i < 30 && unsubscribedCount < 1; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(unsubscribedCount, 1);

  // 2. Stalled consumer whose queue overflows MAX_SSE_PENDING_EVENTS is disconnected and unsubscribed.
  const [stalledRes] = await once(httpGet({ host: '127.0.0.1', port, path: `/api/runs/${runId}/events` }), 'response');
  assert.equal(stalledRes.statusCode, 200);
  stalledRes.pause();
  for (let i = 0; i < 20 && !subscribers.has(runId); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const stalledEmit = subscribers.get(runId);
  assert.equal(typeof stalledEmit, 'function');
  // Push large payloads to fill socket send buffer and overflow pending queue.
  const bigChunk = 'z'.repeat(16 * 1024);
  for (let seq = 2; seq <= MAX_SSE_PENDING_EVENTS + 400; seq++) {
    stalledEmit({ sequence: seq, type: 'output.delta', text: bigChunk });
    if (!subscribers.has(runId)) break;
  }
  for (let i = 0; i < 50 && unsubscribedCount < 2; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(unsubscribedCount, 2);
  assert.equal(subscribers.has(runId), false);
  stalledRes.destroy();

  // 3. Stalled consumer whose queued bytes exceed MAX_SSE_PENDING_BYTES is disconnected before hitting event cap.
  const [byteCapRes] = await once(httpGet({ host: '127.0.0.1', port, path: `/api/runs/${runId}/events` }), 'response');
  assert.equal(byteCapRes.statusCode, 200);
  byteCapRes.pause();
  for (let i = 0; i < 20 && !subscribers.has(runId); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const byteCapEmit = subscribers.get(runId);
  assert.equal(typeof byteCapEmit, 'function');
  const hugePayload = 'b'.repeat(256 * 1024);
  let sentForByteCap = 0;
  for (let seq = 2; seq <= 32; seq++) {
    byteCapEmit({ sequence: seq, type: 'output.delta', text: hugePayload });
    sentForByteCap++;
    if (!subscribers.has(runId)) break;
  }
  assert.ok(sentForByteCap < MAX_SSE_PENDING_EVENTS);
  for (let i = 0; i < 50 && unsubscribedCount < 3; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(unsubscribedCount, 3);
  assert.equal(subscribers.has(runId), false);
  assert.ok(MAX_SSE_PENDING_BYTES > 0);
  byteCapRes.destroy();

  // 4. Stalled client on a quiet run times out on drain and is closed cleanly.
  const quietRunId = '22222222-2222-4333-8444-555555555555';
  const quietRunner = {
    ...fakeRunner,
    async get(id) {
      assert.equal(id, quietRunId);
      return {
        id: quietRunId,
        status: 'running',
        lanes: [],
        events: [{ sequence: 1, type: 'run.started' }],
      };
    },
  };
  const shortTimeoutServer = await createHttpServer({ runner: quietRunner, env: {}, sseDrainTimeoutMs: 100 });
  shortTimeoutServer.on('request', (req, res) => {
    if (req.url === `/api/runs/${quietRunId}/events`) {
      // Simulate a full socket send buffer that never emits 'drain'.
      res.write = () => false;
    }
  });
  shortTimeoutServer.listen(0, '127.0.0.1');
  await once(shortTimeoutServer, 'listening');
  t.after(() => new Promise(resolve => shortTimeoutServer.close(resolve)));
  const timeoutPort = shortTimeoutServer.address().port;

  const { createConnection } = await import('node:net');
  const rawSocket = createConnection({ host: '127.0.0.1', port: timeoutPort });
  await once(rawSocket, 'connect');
  t.after(() => rawSocket.destroy());
  rawSocket.write(
    `GET /api/runs/${quietRunId}/events HTTP/1.1\r\n`
    + `Host: 127.0.0.1:${timeoutPort}\r\n`
    + `Connection: keep-alive\r\n\r\n`,
  );
  const closedByServer = once(rawSocket, 'close');
  for (let i = 0; i < 40 && unsubscribedCount < 4; i++) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  await closedByServer;
  assert.equal(unsubscribedCount, 4);
  assert.equal(subscribers.has(quietRunId), false);
  rawSocket.destroy();
});
