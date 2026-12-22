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

async function localApiSocket(t, response, checkPrefs) {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'ts-'));
  const socket = join(dir, 'whois.sock');
  const server = createServer((req, res) => {
    assert.equal(req.headers.host, 'local-tailscaled.sock');
    if (req.url === '/localapi/v0/check-prefs' && checkPrefs) {
      assert.equal(req.method, 'HEAD');
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers.origin, undefined);
      assert.equal(req.headers.referer, undefined);
      assert.equal(req.headers['content-length'], undefined);
      assert.equal(req.headers['transfer-encoding'], undefined);
      checkPrefs(res);
      return;
    }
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
  UserProfile: { ID: 123, LoginName: 'alice@example.com', DisplayName: 'Alice Example' },
};
const config = {
  SPECMARK_TAILSCALE_TRUSTED_PROXIES: '127.0.0.1/32',
  SPECMARK_TAILSCALE_TAILNET: 'tail-example.ts.net',
  SPECMARK_ORIGIN: 'https://bench.example',
};
const clientHeaders = { Host: 'bench.example', 'X-Forwarded-For': '100.64.0.5' };
const postHeaders = { ...clientHeaders, Origin: 'https://bench.example', 'Content-Type': 'application/json' };

test('unauthenticated requests receive static UI assets while API routes require Tailscale or a session', async t => {
  const socket = await localApiSocket(t, user);
  const app = await fixture(t, { ...config, NODE_ENV: 'development', SPECMARK_TAILSCALE_SOCKET: socket, SPECMARK_METRICS_PORT: '0' });
  const { port } = await app.listen();
  assert.equal((await call(port, '/healthz')).status, 200);
  assert.equal((await call(port, '/readyz', { method: 'HEAD' })).status, 200);
  assert.equal((await call(app.metricsServer.address().port, '/metrics')).status, 200);
  assert.equal((await call(port, '/metrics')).status, 403);

  for (const path of ['/', '/runs/example', '/src/app.js']) {
    const response = await call(port, path, { headers: { Host: 'bench.example' } });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers['referrer-policy'], 'same-origin');
  }
  const home = await call(port, '/', { headers: { Host: 'bench.example' } });
  assert.match(home.headers['content-type'], /^text\/html/);
  assert.match(home.body, /id="authScreen"/);

  const unauthApi = await call(port, '/api/config', { headers: { Host: 'bench.example' } });
  assert.equal(unauthApi.status, 401);
  assert.deepEqual(JSON.parse(unauthApi.body), { error: 'Sign in with Tailscale to continue.' });

  const authApi = await call(port, '/api/config', { headers: clientHeaders });
  assert.equal(authApi.status, 200);
});

const production = { ...config, NODE_ENV: 'production', SPECMARK_METRICS_PORT: '0' };

test('production waits for the read-only LocalAPI check before binding either listener', async t => {
  const probe = Promise.withResolvers();
  let checks = 0;
  let lookups = 0;
  const socket = await localApiSocket(t, () => { lookups++; return user; }, res => {
    checks++;
    probe.resolve(res);
  });
  const app = await fixture(t, { ...production, SPECMARK_TAILSCALE_SOCKET: socket });
  const listening = app.listen();
  const response = await Promise.race([probe.promise, listening.then(() => assert.fail('App bound before the probe'))]);
  assert.equal(app.server.address(), null);
  assert.equal(app.metricsServer.address(), null);
  assert.equal(lookups, 0);
  response.writeHead(403, { 'Tailscale-Version': 'synthetic' }).end();

  const { port } = await listening;
  assert.equal((await call(port, '/', { headers: { Host: 'bench.example' } })).status, 200);
  assert.equal((await call(port, '/api/config', { headers: clientHeaders })).status, 200);
  assert.equal((await call(port, '/api/runs', { headers: clientHeaders })).status, 200);
  assert.equal(lookups, 2);
  assert.equal(checks, 1);
});

test('production leaves both listeners closed when LocalAPI write permission is unverified', async t => {
  for (const [name, status, headers] of [
    ['write-capable', 405, { 'Tailscale-Version': 'synthetic' }],
    ['forbidden before LocalAPI validation', 403, {}],
    ['unexpected success', 200, { 'Tailscale-Version': 'synthetic' }],
    ['redirect', 302, { Location: '/localapi/v0/prefs' }],
    ['authentication required', 401, { 'Tailscale-Version': 'synthetic' }],
    ['unsupported endpoint', 404, { 'Tailscale-Version': 'synthetic' }],
    ['daemon error', 500, {}],
    ['no response'],
    ['missing socket'],
  ]) {
    await t.test(name, async t => {
      let checks = 0;
      const socket = await localApiSocket(t, () => assert.fail('Unexpected WhoIs request'), res => {
        checks++;
        if (status) res.writeHead(status, headers).end();
      });
      const missing = name === 'missing socket';
      const app = await fixture(t, { ...production, SPECMARK_TAILSCALE_SOCKET: missing ? socket + '.missing' : socket });
      app.server.on('listening', () => assert.fail('Application listener started'));
      app.metricsServer.on('listening', () => assert.fail('Metrics listener started'));
      await assert.rejects(app.listen(), /^Error: Could not verify read-only access to the Tailscale LocalAPI\.$/);
      assert.equal(app.server.address(), null);
      assert.equal(app.metricsServer.address(), null);
      assert.equal(checks, missing ? 0 : 1);
    });
  }
});

test('app accepts canonical POST origins and rejects null or foreign origins', async t => {
  const socket = await localApiSocket(t, user);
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
  const socket = await localApiSocket(t, req => {
    lookups.push(new URL(req.url, 'http://local-tailscaled.sock').searchParams.get('addr'));
    return user;
  });
  const app = await fixture(t, { ...config, SPECMARK_TAILSCALE_SOCKET: socket });
  const { port } = await app.listen();
  const signIn = (forwarded, Host = 'bench.example') => call(port, '/api/auth/tailscale', {
    method: 'POST',
    headers: { Host, Origin: 'https://bench.example', 'X-Forwarded-For': forwarded },
  });
  assert.equal((await signIn('192.0.2.44, 100.64.0.5')).status, 200);
  assert.equal((await signIn('fd7a:115c:a1e0::5')).status, 200);
  assert.equal((await signIn('100.64.0.5, 192.0.2.44')).status, 403);
  assert.equal((await signIn(['100.64.0.5', '100.64.0.5'])).status, 403);
  assert.equal((await signIn('100.64.0.5,')).status, 403);
  assert.equal((await signIn('100.64.0.5', 'foreign.example')).status, 403);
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
  const socket = await localApiSocket(t, () => { lookups++; return user; });
  const app = await fixture(t, {
    ...config,
    SPECMARK_TAILSCALE_SOCKET: socket,
    SPECMARK_TAILSCALE_EXCLUDED_IPS: '100.64.0.5, fd7a:115c:a1e0:0:0:0:0:5',
  });
  const { port } = await app.listen();
  for (const address of ['100.64.0.5', 'fd7a:115c:a1e0::5', '::ffff:100.64.0.5']) {
    assert.equal((await call(port, '/api/auth/tailscale', {
      method: 'POST',
      headers: { ...postHeaders, 'X-Forwarded-For': address },
    })).status, 403);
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

test('WhoIs requires a matching untagged user, direct IP, and allows .ts.net MagicDNS names with custom tailnet domain', async t => {
  let identity = user;
  const socket = await localApiSocket(t, () => identity);
  const app = await fixture(t, {
    ...config, SPECMARK_TAILSCALE_SOCKET: socket, SPECMARK_TAILSCALE_USERS: 'alice@example.com',
  });
  const { port } = await app.listen();
  const signIn = () => call(port, '/api/auth/tailscale', { method: 'POST', headers: postHeaders });
  assert.equal((await signIn()).status, 200);
  for (const patch of [
    { Tags: null }, { Tags: 'tag:ci' }, { Tags: [42] }, { Tags: ['tag:ci'] }, { User: '123' }, { Sharer: 456 },
    { Name: 'bad_name.tail-example.ts.net.' }, { Name: 'laptop.other-tail.ts.net.' }, { Name: 'tail-example.ts.net.' },
    { Addresses: [] }, { Addresses: ['100.64.0.0/10'] },
  ]) {
    identity = { ...user, Node: { ...user.Node, ...patch } };
    assert.equal((await signIn()).status, 403, JSON.stringify(patch));
  }
  for (const patch of [
    { ID: 456 }, { ID: undefined }, { LoginName: 'tag:ci' }, { LoginName: 'svc:bot' },
    { LoginName: 'service:bot' }, { LoginName: 'tagged-devices' }, { LoginName: 'bob@example.com' }, { LoginName: '' },
  ]) {
    identity = { ...user, UserProfile: { ...user.UserProfile, ...patch } };
    assert.equal((await signIn()).status, 403, JSON.stringify(patch));
  }

  // MagicDNS .ts.net node names must succeed when SPECMARK_TAILSCALE_TAILNET is a custom domain like dynacom.solutions.
  const dynacomConfig = _test.configured({
    SPECMARK_TAILSCALE_SOCKET: socket,
    SPECMARK_TAILSCALE_TRUSTED_PROXIES: '127.0.0.1/32',
    SPECMARK_TAILSCALE_TAILNET: 'dynacom.solutions',
    SPECMARK_TAILSCALE_USERS: 'thomas.mcfarlane@dynacom.solutions',
  });
  const dynacomUser = {
    Node: { Name: 'macbook-pro.tail1234.ts.net.', User: 77, Addresses: ['100.64.0.9/32'] },
    UserProfile: { ID: 77, LoginName: 'thomas.mcfarlane@dynacom.solutions', DisplayName: 'Thomas McFarlane' },
  };
  assert.equal(_test.identityAllowed(dynacomUser, dynacomConfig, '100.64.0.9'), true);
  assert.equal(_test.identityAllowed(
    { ...dynacomUser, Node: { ...dynacomUser.Node, Tags: ['tag:server'] } },
    dynacomConfig, '100.64.0.9',
  ), false);
  assert.equal(_test.identityAllowed(
    { ...dynacomUser, Node: { ...dynacomUser.Node, Sharer: 99 } },
    dynacomConfig, '100.64.0.9',
  ), false);
  assert.equal(_test.identityAllowed(
    { ...dynacomUser, UserProfile: { ID: 77, LoginName: 'other@dynacom.solutions' } },
    dynacomConfig, '100.64.0.9',
  ), false);
});

test('Tailscale session endpoints issue, verify, persist across restarts, and clear signed cookies', async t => {
  let lookups = 0;
  const socket = await localApiSocket(t, () => {
    lookups++;
    return {
      Node: { Name: 'macbook.tail9999.ts.net.', User: 42, Addresses: ['100.64.0.5/32'] },
      UserProfile: { ID: 42, LoginName: 'thomas.mcfarlane@dynacom.solutions', DisplayName: 'Thomas McFarlane' },
    };
  });
  const sharedEnv = {
    ...config,
    SPECMARK_TAILSCALE_TAILNET: 'dynacom.solutions',
    SPECMARK_TAILSCALE_USERS: 'thomas.mcfarlane@dynacom.solutions',
    SPECMARK_TAILSCALE_SOCKET: socket,
    SPECMARK_DATABASE_URL: 'postgres://specmark:secret@db.internal:5432/specmark',
  };
  const app = await fixture(t, sharedEnv);
  const { port } = await app.listen();

  // Before sign-in, GET /api/auth/session returns 200 with authenticated: false (never 403).
  const before = await call(port, '/api/auth/session', { headers: { Host: 'bench.example' } });
  assert.equal(before.status, 200);
  assert.deepEqual(JSON.parse(before.body), {
    authenticated: false,
    authMode: 'tailscale',
    automaticTailscaleEntry: true,
  });

  // POST /api/auth/tailscale sets a signed HttpOnly SameSite=Lax Secure cookie.
  const signIn = await call(port, '/api/auth/tailscale', { method: 'POST', headers: postHeaders, body: '{}' });
  assert.equal(signIn.status, 200);
  assert.deepEqual(JSON.parse(signIn.body), {
    authenticated: true,
    user: { loginName: 'thomas.mcfarlane@dynacom.solutions', displayName: 'Thomas McFarlane' },
  });
  const setCookie = signIn.headers['set-cookie']?.[0] ?? '';
  assert.match(setCookie, /^specmark_session=[^;]+/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /Max-Age=604800/);
  const cookiePair = setCookie.split(';')[0];

  // GET /api/auth/session with the signed cookie reports authenticated: true without extra WhoIs lookups.
  const lookupsAfterSignIn = lookups;
  const session = await call(port, '/api/auth/session', { headers: { Host: 'bench.example', Cookie: cookiePair } });
  assert.equal(session.status, 200);
  assert.deepEqual(JSON.parse(session.body), {
    authenticated: true,
    user: { loginName: 'thomas.mcfarlane@dynacom.solutions', displayName: 'Thomas McFarlane' },
    authMode: 'tailscale',
    automaticTailscaleEntry: true,
  });

  // GET /api/config works via signed cookie alone (no X-Forwarded-For needed).
  const cfg = await call(port, '/api/config', { headers: { Host: 'bench.example', Cookie: cookiePair } });
  assert.equal(cfg.status, 200);
  assert.equal(lookups, lookupsAfterSignIn);

  // Tampered cookie is rejected.
  const tampered = await call(port, '/api/config', {
    headers: { Host: 'bench.example', Cookie: cookiePair + 'x' },
  });
  assert.equal(tampered.status, 401);

  // A restarted server with the same SPECMARK_DATABASE_URL accepts the existing session cookie.
  const app2 = await fixture(t, sharedEnv);
  const { port: port2 } = await app2.listen();
  const afterRestart = await call(port2, '/api/config', { headers: { Host: 'bench.example', Cookie: cookiePair } });
  assert.equal(afterRestart.status, 200);

  // POST /api/auth/logout clears the cookie.
  const logout = await call(port, '/api/auth/logout', {
    method: 'POST',
    headers: { Host: 'bench.example', Origin: 'https://bench.example', Cookie: cookiePair },
  });
  assert.equal(logout.status, 200);
  assert.deepEqual(JSON.parse(logout.body), { authenticated: false });
  assert.match(logout.headers['set-cookie']?.[0] ?? '', /Max-Age=0/);
});

test('open mode reports authenticated session without Tailscale', async t => {
  const app = await fixture(t, {});
  const { port } = await app.listen();
  const res = await call(port, '/api/auth/session', { headers: { Host: `127.0.0.1:${port}` } });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), {
    authenticated: true,
    authMode: 'open',
    automaticTailscaleEntry: false,
  });
});
