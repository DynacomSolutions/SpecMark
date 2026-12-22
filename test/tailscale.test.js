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
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'ts-'));
  const socket = join(dir, 'whois.sock');
  const server = createServer((req, res) => {
    assert.equal(req.headers.host, 'local-tailscaled.sock');
    assert.equal(req.method, 'GET');
    assert.match(req.url, /^\/localapi\/v0\/whois\?addr=/);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(typeof response === 'function' ? response(req) : response));
  }).listen(socket);
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true }); });
  return socket;
}

function fixture(t, env) {
  const store = { get: async () => null, list: async () => [], close: async () => {} };
  const application = createApplication({
    env: { HOST: proxy, PORT: '0', ...env }, store,
    gateway: { configured: true, models: [{ id: 'offline', label: 'Offline', provider: 'test' }], run: async () => ({ output: '', metrics: {} }) },
    startTelemetry: async () => ({ stop: async () => {} }),
  });
  t.after(async () => (await application).close());
  return application;
}

const user = {
  Node: { Name: 'laptop-a.tail-example.ts.net.', User: 123, Addresses: ['100.64.0.5/32', 'fd7a:115c:a1e0::5/128'] },
  UserProfile: { ID: 123, LoginName: 'alice@example.com' },
};
const config = {
  SPECMARK_TAILSCALE_TRUSTED_PROXIES: '127.0.0.1/32',
  SPECMARK_TAILSCALE_TAILNET: 'tail-example.ts.net',
  SPECMARK_ORIGIN: 'https://bench.example',
};
const clientHeaders = { Host: 'bench.example', 'X-Forwarded-For': '100.64.0.5' };

test('tailscale guard protects static and API routes and retains minimal probes', async t => {
  const socket = await whoisSocket(t, user);
  const app = await fixture(t, { ...config, SPECMARK_TAILSCALE_SOCKET: socket, SPECMARK_METRICS_PORT: '0' });
  const { port } = await app.listen();
  assert.equal((await call(port, '/healthz')).status, 200);
  assert.equal((await call(port, '/readyz', { method: 'HEAD' })).status, 200);
  assert.equal((await call(app.metricsServer.address().port, '/metrics')).status, 200);
  assert.equal((await call(port, '/metrics')).status, 403);
  for (const path of ['/', '/runs/example', '/src/app.js', '/api/config']) {
    assert.equal((await call(port, path, { headers: { Host: 'bench.example' } })).status, 403);
    const response = await call(port, path, { headers: clientHeaders });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers['referrer-policy'], 'same-origin');
  }
});

test('app accepts canonical POST origins and rejects null or foreign origins', async t => {
  const socket = await whoisSocket(t, user);
  const app = await fixture(t, { ...config, SPECMARK_TAILSCALE_SOCKET: socket });
  const { port } = await app.listen();
  const post = Origin => call(port, '/api/config', {
    method: 'POST',
    headers: { ...clientHeaders, Origin, 'Content-Type': 'application/json' },
    body: '{}',
  });
  // The origin check passed. The route itself only supports GET and HEAD.
  assert.equal((await post('https://bench.example')).status, 405);
  for (const origin of ['null', 'https://foreign.example']) {
    assert.equal((await post(origin)).status, 403);
  }
});

test('tailscale guard checks only the final address added by the trusted gateway', async t => {
  const lookups = [];
  const socket = await whoisSocket(t, req => {
    lookups.push(new URL(req.url, 'http://local-tailscaled.sock').searchParams.get('addr'));
    return user;
  });
  const app = await fixture(t, { ...config, SPECMARK_TAILSCALE_SOCKET: socket });
  const { port } = await app.listen();
  const get = (forwarded, Host = 'bench.example') => call(port, '/', {
    headers: { Host, 'X-Forwarded-For': forwarded },
  });
  assert.equal((await get('192.0.2.44, 100.64.0.5')).status, 200);
  assert.equal((await get('fd7a:115c:a1e0::5')).status, 200);
  assert.equal((await get('100.64.0.5, 192.0.2.44')).status, 403);
  assert.equal((await get(['100.64.0.5', '100.64.0.5'])).status, 403);
  assert.equal((await get('100.64.0.5,')).status, 403);
  assert.equal((await get('100.64.0.5', 'foreign.example')).status, 403);
  assert.deepEqual(lookups, ['100.64.0.5', 'fd7a:115c:a1e0::5']);

  const cni = _test.configured({ ...config, SPECMARK_TAILSCALE_SOCKET: socket, SPECMARK_TAILSCALE_TRUSTED_PROXIES: '192.0.2.0/31,2001:db8::2' });
  const forwarded = { 'x-forwarded-for': ['100.64.0.5'] };
  for (const remoteAddress of ['192.0.2.1', '::ffff:192.0.2.1', '2001:db8::2']) {
    assert.equal(_test.immediatePeer({ socket: { remoteAddress }, headersDistinct: forwarded }, cni), '100.64.0.5');
  }
  assert.throws(() => _test.immediatePeer({
    socket: { remoteAddress: '192.0.2.2' }, headersDistinct: forwarded,
  }, cni), /Unauthorised gateway peer/);
});

test('untagged infrastructure NAT addresses are denied before WhoIs', async t => {
  let lookups = 0;
  const socket = await whoisSocket(t, () => { lookups++; return user; });
  const app = await fixture(t, {
    ...config,
    SPECMARK_TAILSCALE_SOCKET: socket,
    SPECMARK_TAILSCALE_EXCLUDED_IPS: '100.64.0.5, fd7a:115c:a1e0:0:0:0:0:5',
  });
  const { port } = await app.listen();
  for (const address of ['100.64.0.5', 'fd7a:115c:a1e0::5', '::ffff:100.64.0.5']) {
    assert.equal((await call(port, '/', { headers: { ...clientHeaders, 'X-Forwarded-For': address } })).status, 403);
  }
  assert.equal(lookups, 0);
});

test('partial or malformed tailscale settings fail closed at startup', async () => {
  for (const env of [
    { SPECMARK_TAILSCALE_SOCKET: '' },
    { SPECMARK_TAILSCALE_USERS: 'alice@example.com' },
    { SPECMARK_TAILSCALE_EXCLUDED_IPS: '100.64.0.5' },
  ]) await assert.rejects(createApplication({ env }), /required together/);

  const full = { ...config, SPECMARK_TAILSCALE_SOCKET: '/var/run/tailscale/tailscaled.sock' };
  for (const cidr of ['192.0.2.0/33', '2001:db8::/129', '192.0.2.0/nope', '2001:db8:::1/64', '192.0.2.0/0', '192.0.2.0/31,']) {
    await assert.rejects(createApplication({ env: { ...full, SPECMARK_TAILSCALE_TRUSTED_PROXIES: cidr } }),
      /valid addresses or CIDRs/);
  }
  await assert.rejects(createApplication({ env: { ...full, SPECMARK_TAILSCALE_TAILNET: 'bad..example' } }), /valid DNS name/);
  await assert.rejects(createApplication({ env: { ...full, SPECMARK_TAILSCALE_EXCLUDED_IPS: '100.64.0.5/32' } }), /valid IP addresses/);
});

test('WhoIs requires a matching untagged user, direct IP, and correct node DNS suffix', async t => {
  let identity = user;
  const socket = await whoisSocket(t, () => identity);
  const app = await fixture(t, {
    ...config, SPECMARK_TAILSCALE_SOCKET: socket, SPECMARK_TAILSCALE_USERS: 'alice@example.com',
  });
  const { port } = await app.listen();
  const get = () => call(port, '/', { headers: clientHeaders });
  assert.equal((await get()).status, 200);
  for (const patch of [
    { Tags: null }, { Tags: 'tag:ci' }, { Tags: [42] }, { Tags: ['tag:ci'] }, { User: '123' }, { Sharer: 456 },
    { Name: 'bad_name.tail-example.ts.net.' }, { Name: 'laptop.other-tail.ts.net.' }, { Name: 'tail-example.ts.net.' },
    { Addresses: [] }, { Addresses: ['100.64.0.0/10'] },
  ]) {
    identity = { ...user, Node: { ...user.Node, ...patch } };
    assert.equal((await get()).status, 403, JSON.stringify(patch));
  }
  for (const patch of [{ ID: 456 }, { ID: undefined }, { LoginName: 'tag:ci' }, { LoginName: 'bob@example.com' }, { LoginName: '' }]) {
    identity = { ...user, UserProfile: { ...user.UserProfile, ...patch } };
    assert.equal((await get()).status, 403, JSON.stringify(patch));
  }
});
