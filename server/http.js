import { constants } from 'node:buffer';
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractProductArtifacts } from '../src/scenarios/product-parser.js';
import { isSpaPath } from '../src/ui/router.js';
import { RequestError } from './runner.js';
import { decodeListCursor, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT } from './store.js';
import { createTailscaleAuthenticator } from './tailscale.js';

export const DEFAULT_MAX_REQUEST_BYTES = 8 * 1024 * 1024;
export const MAX_SSE_PENDING_EVENTS = 256;
export const MAX_SSE_PENDING_BYTES = 2 * 1024 * 1024;
export const SSE_DRAIN_TIMEOUT_MS = 30_000;

const entries = [
  '/index.html', '/favicon.svg', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png',
  '/src/app.js', '/src/styles.css', '/src/scenarios.js',
  '/src/ui/kestrel-r1.webp', '/src/ui/scenario-picker.css', '/src/ui/model-settings.css',
  '/src/ui/blind-review.css',
];
const files = new Set([...entries, '/docs/benchmark-plan.md', '/docs/benchmark-catalog.md', '/docs/api.md']);
const clientModule = /^\/src\/(?:ui|scenarios)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.js$/;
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
      await route(req, send, path, read, res);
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

function parseRunListQuery(rawUrl) {
  const url = new URL(rawUrl, 'http://localhost');
  const allowed = new Set(['limit', 'cursor']);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key)) throw new RequestError(400, 'Unsupported query parameter.');
  }
  const limitValues = url.searchParams.getAll('limit');
  if (limitValues.length > 1) throw new RequestError(400, 'Specify limit at most once.');
  let limit = DEFAULT_LIST_LIMIT;
  if (limitValues.length === 1) {
    const rawLimit = limitValues[0];
    if (!/^[1-9]\d*$/.test(rawLimit)) {
      throw new RequestError(400, `Limit must be an integer between 1 and ${MAX_LIST_LIMIT}.`);
    }
    const parsedLimit = Number(rawLimit);
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_LIST_LIMIT) {
      throw new RequestError(400, `Limit must be an integer between 1 and ${MAX_LIST_LIMIT}.`);
    }
    limit = parsedLimit;
  }
  const cursorValues = url.searchParams.getAll('cursor');
  if (cursorValues.length > 1) throw new RequestError(400, 'Specify cursor at most once.');
  let cursor;
  if (cursorValues.length === 1) {
    const rawCursor = cursorValues[0];
    try {
      decodeListCursor(rawCursor);
    } catch {
      throw new RequestError(400, 'Invalid pagination cursor.');
    }
    cursor = rawCursor;
  }
  return { limit, ...(cursor !== undefined && { cursor }) };
}

function serializeSseItem(item) {
  if (typeof item === 'string') return { sequence: undefined, chunk: item, bytes: Buffer.byteLength(item) };
  const idLine = item.sequence !== undefined ? `id: ${item.sequence}\n` : '';
  const chunk = `${idLine}event: ${item.type}\ndata: ${JSON.stringify(item)}\n\n`;
  return { sequence: item.sequence, chunk, bytes: Buffer.byteLength(chunk) };
}

async function writeChunkWithBackpressure(res, chunk, isClosed, drainTimeoutMs = SSE_DRAIN_TIMEOUT_MS) {
  if (isClosed() || res.destroyed || res.writableEnded) return false;
  if (res.write(chunk)) return true;
  return new Promise(resolve => {
    let timer;
    const finish = ok => {
      clearTimeout(timer);
      res.off('drain', onDrain);
      res.off('close', onEnd);
      res.off('error', onEnd);
      resolve(ok);
    };
    const onDrain = () => finish(!isClosed() && !res.destroyed && !res.writableEnded);
    const onEnd = () => finish(false);
    res.once('drain', onDrain);
    res.once('close', onEnd);
    res.once('error', onEnd);
    timer = setTimeout(onEnd, drainTimeoutMs);
    timer.unref();
  });
}

export async function createHttpServer({
  runner,
  env,
  serveMetrics = true,
  sseDrainTimeoutMs = SSE_DRAIN_TIMEOUT_MS,
}) {
  const canonical = allowedOrigin(env);
  const production = env.NODE_ENV === 'production';
  const authenticate = createTailscaleAuthenticator(env);
  if (authenticate && !canonical) throw new Error('SPECMARK_ORIGIN is required when Tailscale access is enabled.');
  if (production && !canonical?.startsWith('https://')) {
    throw new Error('Production requires a trusted HTTPS origin.');
  }
  const warmed = production ? await warmClient() : new Map();
  const maxBytes = Number(env.SPECMARK_MAX_REQUEST_BYTES ?? DEFAULT_MAX_REQUEST_BYTES);
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > constants.MAX_STRING_LENGTH) {
    throw new Error('Invalid SPECMARK_MAX_REQUEST_BYTES.');
  }

  const sseClients = new Set();

  const server = createRequestServer(async (req, send, path, read, res) => {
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
      if (read && path === '/api/runs') return send(200, await runner.list(parseRunListQuery(req.url)));
      const match = /^\/api\/runs\/([\da-f-]+)(?:\/(cancel|reviews|answers|retry|events))?$/.exec(path);
      const laneRetryMatch = /^\/api\/runs\/([\da-f-]+)\/lanes\/([^/]+)\/retry$/.exec(path);
      if (read && match && !match[2]) return send(200, await runner.get(match[1]));
      if (read && match?.[2] === 'events') {
        const runId = match[1];
        if (req.method === 'HEAD') {
          await runner.get(runId);
          return send(200, '', 'text/event-stream');
        }
        const pendingQueue = [];
        let pendingBytes = 0;
        let readyForLive = false;
        let pumping = false;
        let closed = false;
        let lastSentSeq = 0;
        let keepalive;
        let unsubscribe = () => {};

        const isClosed = () => closed || res.destroyed || res.writableEnded;
        const cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(keepalive);
          pendingQueue.length = 0;
          pendingBytes = 0;
          unsubscribe();
          sseClients.delete(closeClient);
        };
        const closeClient = () => {
          cleanup();
          if (!res.destroyed && !res.writableEnded) res.end();
        };
        const dropSlowClient = () => {
          cleanup();
          if (!res.destroyed) res.destroy();
        };

        const pumpQueue = async () => {
          if (pumping || isClosed()) return;
          pumping = true;
          try {
            while (!isClosed() && pendingQueue.length > 0) {
              const next = pendingQueue.shift();
              pendingBytes -= next.bytes;
              if (next.sequence !== undefined) {
                if (next.sequence <= lastSentSeq) continue;
                lastSentSeq = next.sequence;
              }
              const ok = await writeChunkWithBackpressure(res, next.chunk, isClosed, sseDrainTimeoutMs);
              if (!ok) {
                dropSlowClient();
                return;
              }
            }
          } catch {
            dropSlowClient();
          } finally {
            pumping = false;
            if (!isClosed() && pendingQueue.length > 0) void pumpQueue();
          }
        };

        const enqueueEvent = (item) => {
          if (isClosed()) return;
          const entry = serializeSseItem(item);
          if (pendingQueue.length >= MAX_SSE_PENDING_EVENTS || pendingBytes + entry.bytes > MAX_SSE_PENDING_BYTES) {
            dropSlowClient();
            return;
          }
          pendingQueue.push(entry);
          pendingBytes += entry.bytes;
          if (readyForLive) void pumpQueue();
        };

        unsubscribe = runner.subscribe
          ? runner.subscribe(runId, (event) => enqueueEvent(event))
          : () => {};
        let current;
        try {
          current = await runner.get(runId);
        } catch (error) {
          cleanup();
          throw error;
        }
        if (isClosed()) {
          cleanup();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        sseClients.add(closeClient);
        req.once('close', cleanup);
        res.once('close', cleanup);
        res.once('error', cleanup);

        const lastEventId = Number(req.headers['last-event-id']);
        const replayAfter = Number.isSafeInteger(lastEventId) && lastEventId > 0 ? lastEventId : null;
        const snapshotSent = await writeChunkWithBackpressure(
          res,
          `event: run.snapshot\ndata: ${JSON.stringify(current)}\n\n`,
          isClosed,
          sseDrainTimeoutMs,
        );
        if (!snapshotSent) {
          dropSlowClient();
          return;
        }
        if (replayAfter !== null) {
          lastSentSeq = replayAfter;
          for (const event of current.events ?? []) {
            if (event.sequence > replayAfter) {
              const entry = serializeSseItem(event);
              lastSentSeq = event.sequence;
              const ok = await writeChunkWithBackpressure(res, entry.chunk, isClosed, sseDrainTimeoutMs);
              if (!ok) {
                dropSlowClient();
                return;
              }
            }
          }
        } else {
          lastSentSeq = current.events?.at(-1)?.sequence ?? 0;
        }
        if (isClosed()) {
          cleanup();
          return;
        }
        readyForLive = true;
        keepalive = setInterval(() => {
          if (isClosed() || pumping || pendingQueue.length > 0) return;
          enqueueEvent(': keepalive\n\n');
        }, 15_000);
        keepalive.unref();
        void pumpQueue();
        return;
      }
      if (req.method === 'POST') {
        const body = await jsonBody(req, maxBytes);
        if (path === '/api/models/refresh') {
          return send(200, await (runner.refreshModels ? runner.refreshModels({ force: true }) : runner.config));
        }
        if (path === '/api/runs') return send(202, await runner.create(body));
        if (match?.[2] === 'cancel') return send(200, await runner.cancel(match[1], body));
        if (match?.[2] === 'answers') return send(200, await runner.answer(match[1], body));
        if (match?.[2] === 'reviews') return send(200, await runner.review(match[1], body));
        if (match?.[2] === 'retry') return send(202, await runner.retryRun(match[1], body));
        if (laneRetryMatch) {
          let modelId;
          try {
            modelId = decodeURIComponent(laneRetryMatch[2]);
          } catch {
            throw new RequestError(400, 'Invalid model identifier.');
          }
          return send(202, await runner.retryLane(laneRetryMatch[1], modelId, body));
        }
      }
      if (match || laneRetryMatch || path === '/api/config' || path === '/api/runs' || path === '/api/models/refresh') {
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
      const assetPath = isSpaPath(path) ? '/' : path;
      const file = warmed.get(assetPath) ?? await asset(assetPath);
      if (file) return send(200, file.body, file.type);
    }
  });
  const originalClose = server.close.bind(server);
  server.close = (...args) => {
    for (const closeClient of [...sseClients]) closeClient();
    return originalClose(...args);
  };
  return server;
}
