import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { rm, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { test } from 'node:test';
import { createApplication } from '../server/index.js';
import { _test } from '../server/tailscale.js';

const proxy = '127.0.0.1';
function call(port, path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: proxy, port, path, ...options }, async response => {
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString() });
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

async function whoisSocket(t, response) {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-tailscale-'));
  const socket = join(dir, 'tailscaled.sock');
  const server = createServer((req, res) => {
    assert.match(req.url, /^\/localapi\/v0\/whois\?addr=/);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(response));
  }).listen(socket);
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true }); });
  return socket;
}

function fixture(t, env) {
  const store = { get: async () => null, list: async () => [], close: async () => {} };
  const application = createApplication({
    env: { HOST: proxy, PORT: '0', ...env }, store,
    gateway: { configured: true, models: [], run: async () => ({ output: '', metrics: {} }) },
    startTelemetry: async () => ({ stop: async () => {} }),
  });
  t.after(async () => (await application).close());
  return application;
}

const user = { Node: { Name: 'laptop.example.tailnet.invalid', Tags: [] }, UserProfile: { LoginName: 'alice@example.com' } };

test('tailscale guard protects static and API routes but leaves probes and metrics', async t => {
  const socket = await whoisSocket(t, user);
  const app = await fixture(t, {
    SPECMARK_TAILSCALE_SOCKET: socket,
    SPECMARK_TAILSCALE_TRUSTED_PROXIES: '127.0.0.1/32',
    SPECMARK_TAILSCALE_TAILNET: 'example.tailnet.invalid',
    SPECMARK_ORIGIN: 'https://bench.example',
  });
  const server = await app;
  const { port } = await server.listen();
  assert.equal((await call(port, '/healthz')).status, 200);
  assert.equal((await call(port, '/metrics')).status, 200);
  assert.equal((await call(port, '/')).status, 403);
  const headers = { 'X-Forwarded-For': '100.64.0.5', Host: 'bench.example' };
  const page = await call(port, '/', { headers });
  assert.equal(page.status, 200);
  assert.equal((await call(port, '/api/config', { headers })).status, 200);
  assert.equal(page.headers['referrer-policy'], 'same-origin');
});

test('tailscale guard rejects missing or ambiguous proxy metadata', async t => {
  const socket = await whoisSocket(t, user);
  const app = await fixture(t, {
    SPECMARK_TAILSCALE_SOCKET: socket,
    SPECMARK_TAILSCALE_TRUSTED_PROXIES: '127.0.0.1/32',
    SPECMARK_TAILSCALE_TAILNET: 'example.tailnet.invalid',
    SPECMARK_ORIGIN: 'https://bench.example',
  });
  const server = await app;
  const { port } = await server.listen();
  assert.equal((await call(port, '/')).status, 403);
  assert.equal((await call(port, '/', { headers: { 'X-Forwarded-For': '100.64.0.5, 100.64.0.6', Host: 'bench.example' } })).status, 403);
  assert.equal((await call(port, '/api/config', { method: 'POST', headers: { ...{ 'X-Forwarded-For': '100.64.0.5', Host: 'bench.example', Origin: 'null', 'Content-Type': 'application/json' }, }, body: '{}' })).status, 403);
});

test('partial tailscale settings fail closed at startup', async () => {
  await assert.rejects(createApplication({ env: { SPECMARK_TAILSCALE_SOCKET: '/var/run/tailscale/tailscaled.sock' } }), /required together/);
});

test('tagged and non-tailnet nodes are denied', async t => {
  const socket = await whoisSocket(t, { ...user, Node: { Name: 'laptop.example.tailnet.invalid', Tags: ['tag:ci'] } });
  const app = await fixture(t, { SPECMARK_TAILSCALE_SOCKET: socket, SPECMARK_TAILSCALE_TRUSTED_PROXIES: '127.0.0.1/32', SPECMARK_TAILSCALE_TAILNET: 'example.tailnet.invalid', SPECMARK_ORIGIN: 'https://bench.example' });
  const server = await app;
  const { port } = await server.listen();
  assert.equal((await call(port, '/', { headers: { 'X-Forwarded-For': '100.64.0.5', Host: 'bench.example' } })).status, 403);
});

test('invalid proxy CIDR lengths and malformed tailnet settings fail at startup', async () => {
  for (const cidr of ['10.42.0.0/33', '2001:db8::/129', '10.42.0.0/nope', '2001:db8:::1/64']) {
    await assert.rejects(createApplication({ env: {
      SPECMARK_TAILSCALE_SOCKET: '/var/run/tailscale/tailscaled.sock',
      SPECMARK_TAILSCALE_TRUSTED_PROXIES: cidr,
      SPECMARK_TAILSCALE_TAILNET: 'example.tailnet.invalid',
      SPECMARK_ORIGIN: 'https://bench.example',
    } }), /valid CIDRs/);
  }
  await assert.rejects(createApplication({ env: { SPECMARK_TAILSCALE_SOCKET: '' } }), /required together/);
});

test('malformed WhoIs identities and tags fail closed', () => {
  const config = _test.configured({
    SPECMARK_TAILSCALE_SOCKET: '/var/run/tailscale/tailscaled.sock',
    SPECMARK_TAILSCALE_TRUSTED_PROXIES: '10.42.0.0/31',
    SPECMARK_TAILSCALE_TAILNET: 'example.tailnet.invalid',
  });
  for (const identity of [
    { Node: { Name: 'laptop.example.tailnet.invalid', Tags: 'tag:ci' }, UserProfile: { LoginName: 'alice@example.com' } },
    { Node: { Name: 'laptop.example.tailnet.invalid', Tags: [42] }, UserProfile: { LoginName: 'alice@example.com' } },
    { Node: { Name: 'bad_name.example.tailnet.invalid', Tags: [] }, UserProfile: { LoginName: 'alice@example.com' } },
    { Node: { Name: 'laptop.example.tailnet.invalid', Tags: [] }, UserProfile: { LoginName: 'tag:ci' } },
    { Node: { Name: 'laptop.example.tailnet.invalid', Tags: [] }, UserProfile: {} },
  ]) assert.equal(_test.identityAllowed(identity, config), false);
  assert.equal(_test.identityAllowed(user, config), true);
});
