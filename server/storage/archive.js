import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { redact, redactText } from './redact.js';

const compress = promisify(gzip);
const sensitiveKey = /(?:authorization|cookie|apikey|accesskey|secret|token|password|credential|privatekey|usercycle|header)/;
const tokenCount = /^(?:input|output|total|cached|reasoning|cachewrite|cacheread|prompt|completion|max)tokens$/;
const fields = ['text', 'delta', 'content', 'output', 'value'];
const streamTypes = new Set(['output.delta', 'reasoning.summary']);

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

async function archiveEvents(source) {
  const events = [];
  const streams = new Map();
  for await (const event of source) {
    const cleaned = safe(redact(event));
    events.push(cleaned);
    const type = event?.type ?? event?.kind;
    if (!streamTypes.has(type)) continue;
    const raw = event.payload ?? event;
    const target = cleaned.payload ?? cleaned;
    const lane = event.laneId ?? event.modelId ?? null;
    for (const field of fields) {
      if (typeof raw[field] !== 'string' || typeof target[field] !== 'string') continue;
      const key = JSON.stringify([lane, type, field]);
      if (!streams.has(key)) streams.set(key, []);
      streams.get(key).push({ text: raw[field], target, field });
    }
  }
  // A lane can emit many chunks between events from other lanes. Join each
  // stream once and preserve original chunk boundaries when they are safe.
  for (const fragments of streams.values()) {
    const original = fragments.map(({ text }) => text).join('');
    const redacted = safeText(original);
    if (redacted === original) continue;
    const [first, ...rest] = fragments;
    first.target[first.field] = redacted;
    for (const { target, field } of rest) target[field] = '';
  }
  return events;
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
    const cleaned = await archiveEvents(events);
    const eventBody = await compress(cleaned.map(event => stableJson(event) + '\n').join(''));
    const metadataBody = Buffer.from(stableJson(safe(redact({ ...metadata, runId }))) + '\n');
    async function put(name, body, contentType, contentEncoding) {
      const key = runId + '/' + name;
      const sha256 = createHash('sha256').update(body).digest('hex');
      await transport.putObject({
        bucket: config.bucket, key, body, contentType, contentEncoding, ifNoneMatch: '*', sha256,
      });
      return { key, sha256, bytes: body.length };
    }

    const objects = [
      await put('events.ndjson.gz', eventBody, 'application/x-ndjson', 'gzip'),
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
