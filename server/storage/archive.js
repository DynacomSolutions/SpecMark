import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createGzip } from 'node:zlib';
import { endsWithProtectedName, hasIncompleteProtectedValue, redact, redactText } from './redact.js';

const sensitiveKey = /(?:authorization|cookie|apikey|accesskey|secret|token|password|credential|privatekey|usercycle|header)/;
const tokenCount = /^(?:input|output|total|cached|reasoning|cachewrite|cacheread|prompt|completion|max)tokens$/;
const fields = ['text', 'delta', 'content', 'output', 'value'];
const streamTypes = new Set(['output.delta', 'reasoning.summary']);
const privateKeyStart = /-----BEGIN [^\r\n-]*PRIVATE KEY-----/gi;
const privateKeyEnd = /-----END [^\r\n-]*PRIVATE KEY-----/i;
const sensitiveQuotedStart = /\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrftoken|x-jfrog-art-api|(?:api[_ -]?key|(?:access|refresh|session|bearer)[_ -]?token|session[_ -]?id|(?:client[_ -]?)?secret|password|passwd|token))["']?[ \t]*[:=][ \t]*(['"])/gi;
const foldableHeaderLine = /^[ \t]*(?:authorization|proxy-(?:authorization|authenticate|connection)|cookie|set-cookie|x-(?!axis[ \t]*:)[\w-]+)[ \t]*:/i;
const trailingSensitiveContext = /(?:^|[\s"'({[,?&;])(?:Bearer|Basic|sk-|sk_|pk_|gh[pousr]_|github_pat_|eyJ|-----BEGIN|https?:\/\/|postgres(?:ql)?:\/\/|\[REDACTED\]|authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrftoken|x-jfrog-art-api|api[_ -]?key|(?:access|refresh|session|bearer)[_ -]?token|session[_ -]?id|(?:client[_ -]?)?secret|password|passwd|token|key)[^\r\n]*$/i;
export const STREAM_REDACT_WINDOW = 2048;
export const STREAM_PENDING_MAX = 64 * 1024;

function safeText(text) {
  return redactText(text)
    .replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, '[REDACTED]')
    .replace(/\b(?:sk|pk)_[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]')
    .replace(/([?&](?:token|key|secret|password)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\[REDACTED\][A-Za-z0-9._~+\/=-]+/g, '[REDACTED]');
}

function safe(value) {
  if (typeof value === 'string') return safeText(value);
  if (Array.isArray(value)) return value.map(safe);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
    const normal = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (sensitiveKey.test(normal) && !(tokenCount.test(normal) && Number.isFinite(entry))) return [];
    return [[safeText(key), safe(entry)]];
  }));
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(item => stableJson(item) ?? 'null').join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().flatMap(key => {
      const entry = stableJson(value[key]);
      return entry === undefined ? [] : [JSON.stringify(key) + ':' + entry];
    }).join(',') + '}';
  }
  return JSON.stringify(value);
}

function hasUnclosedPrivateKey(text) {
  let lastStart = -1;
  for (const match of text.matchAll(privateKeyStart)) lastStart = match.index;
  if (lastStart < 0) return false;
  return !privateKeyEnd.test(text.slice(lastStart));
}

function endsWithFoldableHeader(text) {
  const trimmed = text.replace(/\r?\n$/, '');
  const lines = trimmed.split(/\r?\n/);
  let i = lines.length - 1;
  while (i >= 0 && /^[ \t]+\S/.test(lines[i])) i--;
  return i >= 0 && foldableHeaderLine.test(lines[i]);
}

function hasUnclosedSensitiveQuote(text) {
  sensitiveQuotedStart.lastIndex = 0;
  for (let match; (match = sensitiveQuotedStart.exec(text));) {
    const quote = match[1];
    let closed = false;
    for (let i = sensitiveQuotedStart.lastIndex; i < text.length; i++) {
      if (text[i] === '\\') { i++; continue; }
      if (text[i] === quote) {
        closed = true;
        sensitiveQuotedStart.lastIndex = i + 1;
        break;
      }
    }
    if (!closed) return true;
  }
  return false;
}

function findSafeSplit(text) {
  const limit = text.length - STREAM_REDACT_WINDOW;
  if (limit <= 0) return 0;
  const newline = text.lastIndexOf('\n', limit);
  if (newline >= 0) {
    const candidate = text.slice(0, newline + 1);
    const rest = text.slice(newline + 1);
    if (!hasUnclosedPrivateKey(candidate)
      && !hasUnclosedSensitiveQuote(candidate)
      && !hasIncompleteProtectedValue(candidate)
      && !endsWithProtectedName(candidate)
      && !(endsWithFoldableHeader(candidate) && (!rest || /^[ \t]/.test(rest)))
      && !trailingSensitiveContext.test(candidate.slice(-Math.min(candidate.length, 128)))) {
      return newline + 1;
    }
  }
  // If buffer is still growing without a clean newline boundary (e.g. single huge line),
  // split on whitespace/punctuation once we exceed STREAM_PENDING_MAX so memory stays bounded.
  if (text.length < STREAM_PENDING_MAX) return 0;
  const floor = Math.max(0, limit - 256);
  for (let i = limit; i >= floor; i--) {
    if (/\s/.test(text[i])) return i + 1;
  }
  return limit;
}

function commonPrefixLength(a, b) {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

function applyRedactionToItems(state, items) {
  const raw = items.map(({ text }) => text).join('');
  const tail = state.tail;
  const combined = tail + raw;
  const redacted = safeText(combined);
  if (redacted !== combined) {
    const prefixLen = commonPrefixLength(tail, redacted);
    const emitted = redacted.slice(prefixLen);
    const [first, ...rest] = items;
    first.target[first.field] = emitted;
    for (const item of rest) item.target[item.field] = '';
  }
  state.tail = redacted.length > STREAM_REDACT_WINDOW
    ? redacted.slice(redacted.length - STREAM_REDACT_WINDOW)
    : redacted;
}

function finalizeStreamBuffer(state) {
  if (!state.pending.length) return;
  applyRedactionToItems(state, state.pending);
  state.pending.length = 0;
  state.pendingChars = 0;
}

function flushSafePrefix(state) {
  if (state.pendingChars <= STREAM_REDACT_WINDOW) return;
  const combined = state.pending.map(({ text }) => text).join('');
  const splitAt = findSafeSplit(combined);
  if (splitAt <= 0) return;

  // Map splitAt back to a whole pending chunk boundary.
  let consumed = 0;
  let splitCount = 0;
  for (let i = 0; i < state.pending.length; i++) {
    const len = state.pending[i].text.length;
    if (consumed + len <= splitAt) {
      consumed += len;
      splitCount = i + 1;
    } else {
      break;
    }
  }
  if (splitCount === 0) return;

  const prefixItems = state.pending.slice(0, splitCount);
  applyRedactionToItems(state, prefixItems);
  for (const item of prefixItems) {
    item.resolved = true;
    state.pendingChars -= item.text.length;
  }
  state.pending.splice(0, splitCount);
}

async function* archiveEvents(source) {
  const streams = new Map();
  const pendingEvents = [];

  const drainReady = function* () {
    while (pendingEvents.length > 0 && pendingEvents[0].refs.every(ref => ref.resolved)) {
      yield pendingEvents.shift().cleaned;
    }
  };

  for await (const event of source) {
    const cleaned = safe(redact(event));
    const type = event?.type ?? event?.kind;
    const refs = [];
    if (streamTypes.has(type)) {
      const raw = event.payload ?? event;
      const target = cleaned.payload ?? cleaned;
      const lane = event.laneId ?? event.modelId ?? null;
      for (const field of fields) {
        if (typeof raw[field] !== 'string' || typeof target[field] !== 'string') continue;
        const key = JSON.stringify([lane, type, field]);
        let state = streams.get(key);
        if (!state) {
          state = { pending: [], pendingChars: 0, tail: '' };
          streams.set(key, state);
        }
        const entry = { text: raw[field], target, field, resolved: false };
        state.pending.push(entry);
        state.pendingChars += raw[field].length;
        refs.push(entry);
        flushSafePrefix(state);
      }
    }
    if (pendingEvents.length === 0 && refs.every(ref => ref.resolved)) {
      yield cleaned;
    } else {
      pendingEvents.push({ cleaned, refs });
      yield* drainReady();
    }
    // Bound cross-stream head-of-line buffering: if the oldest queued event belongs
    // to a quiet stream while other streams produce lots of events, force-flush when
    // pendingEvents grows past a safe bound, retaining a small overlap tail in that
    // stream so a later chunk still catches a secret split across the boundary.
    while (pendingEvents.length >= 1024) {
      for (const state of streams.values()) {
        if (state.pending.length > 0 && pendingEvents[0]?.refs.includes(state.pending[0])) {
          for (const item of state.pending) item.resolved = true;
          finalizeStreamBuffer(state);
        }
      }
      const before = pendingEvents.length;
      yield* drainReady();
      if (pendingEvents.length === before) break;
    }
  }

  for (const state of streams.values()) {
    for (const item of state.pending) item.resolved = true;
    finalizeStreamBuffer(state);
  }
  yield* drainReady();
}

async function streamCompressedEvents(source) {
  const gzip = createGzip();
  const hash = createHash('sha256');
  const chunks = [];
  let bytes = 0;

  const done = new Promise((resolve, reject) => {
    gzip.on('data', chunk => {
      hash.update(chunk);
      chunks.push(chunk);
      bytes += chunk.length;
    });
    gzip.once('end', resolve);
    gzip.once('error', reject);
  });

  try {
    for await (const event of archiveEvents(source)) {
      const line = stableJson(event) + '\n';
      if (!gzip.write(line)) {
        await once(gzip, 'drain');
      }
    }
    gzip.end();
    await done;
  } catch (error) {
    gzip.destroy();
    await done.catch(() => {});
    throw error;
  }

  return {
    body: Buffer.concat(chunks, bytes),
    sha256: hash.digest('hex'),
    bytes,
  };
}

function defaultTransport(config) {
  let clientPromise;
  return {
    async putObject({ bucket, key, body, contentType, contentEncoding, ifNoneMatch, sha256 }) {
      clientPromise ??= import('@aws-sdk/client-s3').then(({ S3Client, PutObjectCommand, HeadObjectCommand }) => ({
        client: new S3Client({
          region: config.region, endpoint: config.endpoint, forcePathStyle: config.forcePathStyle,
          followRegionRedirects: false,
          credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
        }),
        PutObjectCommand,
        HeadObjectCommand,
      }));
      const { client, PutObjectCommand, HeadObjectCommand } = await clientPromise;
      try {
        await client.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: body, ContentType: contentType,
          ContentEncoding: contentEncoding, IfNoneMatch: ifNoneMatch,
          Metadata: { sha256 },
        }));
      } catch (error) {
        if (error?.name !== 'PreconditionFailed' && error?.$metadata?.httpStatusCode !== 412) throw error;
        const existing = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        if (existing.Metadata?.sha256 !== sha256 || existing.ContentLength !== body.length) {
          throw new Error('An archive object already exists with different content.');
        }
      }
    },
    async close() {
      if (clientPromise) (await clientPromise.catch(() => null))?.client.destroy();
    },
  };
}

export function createArchive(env = process.env) {
  if (!['1', 'true'].includes(env.SPECMARK_ARCHIVE_ENABLED)) return null;
  if (!env.SPECMARK_ARCHIVE_BUCKET || !env.SPECMARK_ARCHIVE_ENDPOINT
    || !env.SPECMARK_ARCHIVE_ACCESS_KEY_ID || !env.SPECMARK_ARCHIVE_SECRET_ACCESS_KEY) {
    throw new Error('SpecMark archive requires bucket, endpoint, access key, and secret key');
  }
  let endpoint;
  try {
    endpoint = new URL(env.SPECMARK_ARCHIVE_ENDPOINT);
  } catch {
    throw new Error('SpecMark archive requires a valid HTTP or HTTPS endpoint');
  }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
    || endpoint.search || endpoint.hash) {
    throw new Error('SpecMark archive requires a valid HTTP or HTTPS endpoint');
  }
  if (env.NODE_ENV === 'production' && endpoint.protocol !== 'https:') {
    throw new Error('Production archive storage requires a trusted HTTPS endpoint');
  }
  const config = {
    bucket: env.SPECMARK_ARCHIVE_BUCKET,
    endpoint: endpoint.href,
    accessKeyId: env.SPECMARK_ARCHIVE_ACCESS_KEY_ID,
    secretAccessKey: env.SPECMARK_ARCHIVE_SECRET_ACCESS_KEY,
    region: env.SPECMARK_ARCHIVE_REGION || 'us-east-1',
    forcePathStyle: env.SPECMARK_ARCHIVE_FORCE_PATH_STYLE === '1',
  };
  const transport = env.ARCHIVE_TRANSPORT ?? defaultTransport(config);
  let closed = false;

  async function write({ id, runId = id, metadata, eventStream, events = eventStream ?? [] }) {
    if (closed) throw new Error('Archive is closed');
    if (typeof runId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId) || safeText(runId) !== runId) {
      throw new Error('Archive runId is required and must be stable');
    }
    const eventObject = await streamCompressedEvents(events);
    const metadataBody = Buffer.from(stableJson(safe(redact({ ...metadata, runId }))) + '\n');
    async function put(name, body, contentType, contentEncoding, precomputedSha256) {
      const key = runId + '/' + name;
      const sha256 = precomputedSha256 ?? createHash('sha256').update(body).digest('hex');
      await transport.putObject({
        bucket: config.bucket, key, body, contentType, contentEncoding, ifNoneMatch: '*', sha256,
      });
      return { key, sha256, bytes: body.length };
    }

    const objects = [
      await put('events.ndjson.gz', eventObject.body, 'application/x-ndjson', 'gzip', eventObject.sha256),
      await put('metadata.json', metadataBody, 'application/json'),
    ];
    const manifest = { version: 1, runId, objects };
    await put('manifest.json', Buffer.from(stableJson(manifest) + '\n'), 'application/json');
    return manifest;
  }

  return {
    write,
    async close() {
      closed = true;
      await transport.close?.();
    },
  };
}
