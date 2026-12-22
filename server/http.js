import { constants } from 'node:buffer';
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractProductArtifacts } from '../src/scenarios/product-parser.js';
import { RequestError } from './runner.js';
import { createTailscaleAuthenticator } from './tailscale.js';

const entries = [
  '/index.html', '/favicon.svg', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png',
  '/src/app.js', '/src/styles.css', '/src/scenarios.js',
  '/src/ui/kestrel-r1.webp', '/src/ui/scenario-picker.css', '/src/ui/model-settings.css',
  '/src/ui/blind-review.css',
];
const files = new Set([...entries, '/docs/benchmark-plan.md', '/docs/benchmark-catalog.md', '/docs/api.md']);
const clientModule = /^\/src\/(?:ui|scenarios)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.js$/;
const runPage = /^\/runs\/[\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12}$/;
const artifactRoute = /^\/runs\/([\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12})\/artifacts\/([^/]+)$/;
const artifactCsp = "sandbox allow-scripts allow-downloads; default-src 'none'; script-src 'unsafe-inline' blob: https://esm.sh https://cdn.jsdelivr.net https://unpkg.com; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; connect-src data: blob: https:; worker-src blob:; media-src data: blob: https:; object-src 'none'; base-uri 'none'";
const mime = {
  html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', md: 'text/plain',
  webmanifest: 'application/manifest+json', png: 'image/png', webp: 'image/webp',
};

async function asset(route) {
  const name = route === '/' ? '/index.html' : route;
  if (!files.has(name) && (!clientModule.test(name) || /\.(?:test|spec)\.js$/.test(name))) return null;
  const path = fileURLToPath(new URL('..' + name, import.meta.url));
  try {
    if (await realpath(path) !== path) return null;
    return { body: await readFile(path), type: mime[name.split('.').at(-1)] };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

// The client consists of native ESM files. Validate and warm this asset graph
// before a production replica accepts traffic. Development reads files afresh.
async function warmClient() {
  const cache = new Map();
  const required = new Set(entries);
  for (const path of required) {
    const file = await asset(path);
    if (!file?.body.length) throw new Error('Missing required client asset: ' + path);
    cache.set(path, file);
    if (!path.endsWith('.js')) continue;
    const imports = /^\s*import\s+(?:[^'";]+?\bfrom\s*)?['"]([^'"]+)['"]/gm;
    for (const [, specifier] of file.body.toString('utf8').matchAll(imports)) {
      required.add(posix.resolve(posix.dirname(path), specifier));
    }
  }
  cache.set('/', cache.get('/index.html'));
  return cache;
}

async function isReady(runner) {
  if (!runner.ready) return false;
  // Probe an indexed miss through the normal store path without scanning run history.
  try {
    await runner.get('specmark-readiness');
  } catch (error) {
    if (!(error instanceof RequestError) || error.status !== 404) return false;
  }
  return runner.ready;
}

function allowedOrigin(env) {
  if (!env.SPECMARK_ORIGIN) return null;
  const url = new URL(env.SPECMARK_ORIGIN);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin + '/' !== url.href) {
    throw new Error('SPECMARK_ORIGIN must be an HTTP or HTTPS origin.');
  }
  return url.origin;
}

function checkOrigin(req, canonical) {
  const { origin, host, 'sec-fetch-site': site } = req.headers;
  if (!host || (site && !['same-origin', 'none'].includes(site))) {
    throw new RequestError(403, 'Same-origin requests only.');
  }
  const expected = canonical ?? 'http://' + host;
  if (!canonical && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) {
    throw new RequestError(403, 'Configure a trusted origin for this host.');
  }
  if ((origin || req.method === 'POST') && origin !== expected) {
    throw new RequestError(403, 'Same-origin requests only.');
  }
}

async function jsonBody(req, maxBytes) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Send application/json.');
  }
  if (Number(req.headers['content-length']) > maxBytes) throw new RequestError(413, 'Request too large.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new RequestError(413, 'Request too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new RequestError(400, 'Send a valid UTF-8 JSON body.');
  }
}

function prometheus({ activeRuns, runs, lanes, retirement }) {
  const cpu = process.cpuUsage();
  const lines = [
    '# TYPE specmark_active_runs gauge', 'specmark_active_runs ' + activeRuns,
    '# TYPE process_resident_memory_bytes gauge', 'process_resident_memory_bytes ' + process.memoryUsage.rss(),
    '# TYPE process_cpu_seconds_total counter', 'process_cpu_seconds_total ' + (cpu.user + cpu.system) / 1e6,
  ];
  if (retirement) {
    const { releaseId, revision, processId, ready } = retirement;
    const metric = 'specmark_release_retirement_ready';
    lines.push('# TYPE ' + metric + ' gauge',
      metric + '{release_id="' + releaseId + '",revision="' + revision + '",process_id="' + processId
      + '"} ' + Number(ready));
  }
  for (const [name, outcomes] of Object.entries({ runs, lanes })) {
    const metric = 'specmark_' + name + '_total';
    lines.push('# TYPE ' + metric + ' counter');
    for (const [outcome, count] of Object.entries(outcomes)) {
      lines.push(metric + '{outcome="' + outcome + '"} ' + count);
    }
  }
  return lines.join('\n') + '\n';
}

function createRequestServer(route) {
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' blob: https://esm.sh https://cdn.jsdelivr.net https://unpkg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://esm.sh https://cdn.jsdelivr.net https://unpkg.com; font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net https://unpkg.com; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob: https://esm.sh https://cdn.jsdelivr.net https://unpkg.com; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    const send = (status, data, type = 'application/json', extraHeaders = {}) => {
      const body = type === 'application/json' ? JSON.stringify(data) : data;
      const contentType = type === mime.png || type === mime.webmanifest ? type : type + '; charset=utf-8';
      if (!server.listening) res.setHeader('Connection', 'close');
      res.writeHead(status, { ...extraHeaders, 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body) });
      res.end(req.method === 'HEAD' ? undefined : body);
    };

    try {
      const path = req.url.split('?')[0];
      const read = req.method === 'GET' || req.method === 'HEAD';
      await route(req, send, path, read);
      if (!res.headersSent) throw new RequestError(404, 'Not found.');
    } catch (error) {
      req.resume();
      if (res.destroyed || res.headersSent) return;
      if (error instanceof RequestError) return send(error.status, { error: error.message });
      send(500, { error: 'The service could not process this request.' });
    }
  });
  return server;
}

function sendMetrics(runner, send) {
  return send(200, prometheus(runner.metrics()), 'text/plain; version=0.0.4');
}

export function createMetricsServer({ runner }) {
  return createRequestServer((_req, send, path, read) => {
    if (read && path === '/metrics') sendMetrics(runner, send);
  });
}

export async function createHttpServer({ runner, env, serveMetrics = true }) {
  const canonical = allowedOrigin(env);
  const production = env.NODE_ENV === 'production';
  const authenticate = createTailscaleAuthenticator(env);
  if (authenticate && !canonical) throw new Error('SPECMARK_ORIGIN is required when Tailscale access is enabled.');
  if (production && !canonical?.startsWith('https://')) {
    throw new Error('Production requires a trusted HTTPS origin.');
  }
  const warmed = production ? await warmClient() : new Map();
  const maxBytes = Number(env.SPECMARK_MAX_REQUEST_BYTES ?? constants.MAX_STRING_LENGTH);
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > constants.MAX_STRING_LENGTH) {
    throw new Error('Invalid SPECMARK_MAX_REQUEST_BYTES.');
  }

  return createRequestServer(async (req, send, path, read) => {
    if (read && path === '/healthz') return send(200, { alive: true });
    if (read && path === '/readyz') {
      const ready = await isReady(runner);
      return send(ready ? 200 : 503, { ready });
    }
    if (serveMetrics && read && path === '/metrics') return sendMetrics(runner, send);
    if (authenticate && req.headers.host?.toLowerCase() !== new URL(canonical).host) {
      throw new RequestError(403, 'Unexpected request host.');
    }
    if (path.startsWith('/api/')) {
      if (production && req.headers.host?.toLowerCase() !== new URL(canonical).host) {
        throw new RequestError(403, 'Unexpected request host.');
      }
      checkOrigin(req, canonical);
      const secureCookie = Boolean(canonical?.startsWith('https://') || req.headers['x-forwarded-proto'] === 'https');
      if (path === '/api/auth/session') {
        if (!read) throw new RequestError(405, 'Method not allowed.');
        if (!authenticate) {
          return send(200, { authenticated: true, authMode: 'open', automaticTailscaleEntry: false });
        }
        const user = authenticate.readSession(req);
        return send(200, user
          ? { authenticated: true, user, authMode: 'tailscale', automaticTailscaleEntry: true }
          : { authenticated: false, authMode: 'tailscale', automaticTailscaleEntry: true });
      }
      if (path === '/api/auth/tailscale') {
        if (req.method !== 'POST') throw new RequestError(405, 'Method not allowed.');
        if (!authenticate) return send(200, { authenticated: true, authMode: 'open' });
        const user = await authenticate(req);
        const cookie = authenticate.issueSessionCookie(user, secureCookie);
        return send(200, { authenticated: true, user }, 'application/json', { 'Set-Cookie': cookie });
      }
      if (path === '/api/auth/logout') {
        if (req.method !== 'POST') throw new RequestError(405, 'Method not allowed.');
        const headers = authenticate ? { 'Set-Cookie': authenticate.clearSessionCookie(secureCookie) } : {};
        return send(200, { authenticated: false }, 'application/json', headers);
      }
      if (authenticate && !authenticate.readSession(req)) {
        try {
          await authenticate(req);
        } catch {
          throw new RequestError(401, 'Sign in with Tailscale to continue.');
        }
      }
      if (read && path === '/api/config') return send(200, await (runner.getConfig ? runner.getConfig() : runner.config));
      if (read && path === '/api/runs') return send(200, await runner.list());
      const match = /^\/api\/runs\/([\da-f-]+)(?:\/(cancel|reviews|answers))?$/.exec(path);
      if (read && match && !match[2]) return send(200, await runner.get(match[1]));
      if (req.method === 'POST') {
        const body = await jsonBody(req, maxBytes);
        if (path === '/api/models/refresh') {
          return send(200, await (runner.refreshModels ? runner.refreshModels({ force: true }) : runner.config));
        }
        if (path === '/api/runs') return send(202, await runner.create(body));
        if (match?.[2] === 'cancel') return send(200, await runner.cancel(match[1], body));
        if (match?.[2] === 'answers') return send(200, await runner.answer(match[1], body));
        if (match?.[2] === 'reviews') return send(200, await runner.review(match[1], body));
      }
      if (match || path === '/api/config' || path === '/api/runs' || path === '/api/models/refresh') {
        throw new RequestError(405, 'Method not allowed.');
      }
    } else if (read) {
      const artifactMatch = artifactRoute.exec(path);
      if (artifactMatch) {
        if (authenticate && !authenticate.readSession(req)) {
          try {
            await authenticate(req);
          } catch {
            throw new RequestError(401, 'Sign in with Tailscale to continue.');
          }
        }
        const runId = artifactMatch[1];
        let modelId;
        try {
          modelId = decodeURIComponent(artifactMatch[2]);
        } catch {
          throw new RequestError(400, 'Invalid model identifier.');
        }
        const run = await runner.get(runId);
        const lane = run?.lanes?.find(item => item.modelId === modelId);
        if (!lane?.output?.trim()) throw new RequestError(404, 'Artifact not found.');
        const { html, svg } = extractProductArtifacts(lane.output);
        if (!html && !svg) throw new RequestError(404, 'Artifact not found.');
        const body = (html ?? svg).toWellFormed();
        const type = html ? 'text/html' : 'image/svg+xml';
        return send(200, body, type, {
          'Content-Security-Policy': artifactCsp,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        });
      }
      const assetPath = path === '/runs/example' || runPage.test(path) ? '/' : path;
      const file = warmed.get(assetPath) ?? await asset(assetPath);
      if (file) return send(200, file.body, file.type);
    }
  });
}
