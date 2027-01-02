import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { createArchive } from '../server/archive.js';

const config = () => ({
  SPECMARK_ARCHIVE_ENABLED: 'true', SPECMARK_ARCHIVE_BUCKET: 'benchmarks',
  SPECMARK_ARCHIVE_ENDPOINT: 'https://objects.example.test', SPECMARK_ARCHIVE_ACCESS_KEY_ID: 'test-key',
  SPECMARK_ARCHIVE_SECRET_ACCESS_KEY: 'test-secret', ARCHIVE_TRANSPORT: null
});

function transport() {
  const objects = new Map();
  return { objects, async putObject(request) { objects.set(request.key, Buffer.from(request.body)); } };
}

test('disabled archive returns null and enabled archive publishes durable objects then manifest', async () => {
  assert.equal(createArchive({}), null);
  const store = transport();
  const archive = createArchive({ ...config(), ARCHIVE_TRANSPORT: store });
  const manifest = await archive.write({ runId: 'run-1', metadata: { scenario: 'demo', authorization: 'secret' }, events: [
    { kind: 'output.delta', laneId: 'a', sequence: 1, payload: { text: 'Bearer ' } },
    { kind: 'output.delta', laneId: 'a', sequence: 2, payload: { text: 'abc123456789' } },
    { kind: 'usage.recorded', payload: { inputTokens: 4, toolCredential: 'hidden' } }
  ] });
  assert.deepEqual(manifest.runId, 'run-1');
  assert.deepEqual([...store.objects.keys()], ['run-1/events.ndjson.gz', 'run-1/metadata.json', 'run-1/manifest.json']);
  const events = gunzipSync(store.objects.get('run-1/events.ndjson.gz')).toString();
  assert.match(events, /\[REDACTED\]/);
  assert.doesNotMatch(events, /Bearer abc123/);
  assert.match(events, /\"inputTokens\":4/);
  assert.doesNotMatch(store.objects.get('run-1/metadata.json').toString(), /secret/);
});

test('failed object write rejects and does not publish manifest', async () => {
  const store = transport();
  store.putObject = async request => { if (request.key.endsWith('metadata.json')) throw new Error('offline'); store.objects.set(request.key, Buffer.from(request.body)); };
  const archive = createArchive({ ...config(), ARCHIVE_TRANSPORT: store });
  await assert.rejects(() => archive.write({ runId: 'run-2', events: [] }), /offline/);
  assert.equal(store.objects.has('run-2/manifest.json'), false);
});

test('repeat publish uses stable keys and stable manifest', async () => {
  const store = transport();
  const archive = createArchive({ ...config(), ARCHIVE_TRANSPORT: store });
  const input = { runId: 'stable', metadata: { scenario: 'x' }, events: [{ kind: 'run.completed', sequence: 1 }] };
  const first = await archive.write(input);
  const second = await archive.write(input);
  assert.deepEqual(second, first);
  assert.equal(store.objects.size, 3);
});

test('enabled archive rejects incomplete configuration', () => {
  assert.throws(() => createArchive({ SPECMARK_ARCHIVE_ENABLED: '1' }), /requires bucket/);
});

test('production archive requires HTTPS without exposing endpoint values', () => {
  const env = {
    ...config(), NODE_ENV: 'production', SPECMARK_ARCHIVE_ENDPOINT: 'http://secret.example.test/path',
  };
  assert.throws(() => createArchive(env), error => {
    assert.match(error.message, /trusted HTTPS endpoint/);
    assert.doesNotMatch(error.message, /secret\.example\.test/);
    return true;
  });
  assert.throws(() => createArchive({ ...env, SPECMARK_ARCHIVE_ENDPOINT: 'not a URL' }), error => {
    assert.match(error.message, /valid HTTP or HTTPS endpoint/);
    assert.doesNotMatch(error.message, /not a URL/);
    return true;
  });
});

test('redacts interleaved model streams and retains usable NDJSON and checksums', async () => {
  const store = transport();
  const archive = createArchive({ ...config(), ARCHIVE_TRANSPORT: store });
  const input = [
    { type: 'output.delta', modelId: 'a', text: 'Bea' },
    { type: 'output.delta', modelId: 'b', text: 'Answer ' },
    { type: 'reasoning.summary', modelId: 'a', text: 'password=\u0022' },
    { type: 'output.delta', modelId: 'a', text: 'rer synthetic-value' },
    { type: 'output.delta', modelId: 'b', text: 'retained' },
    { type: 'reasoning.summary', modelId: 'a', text: 'synthetic-passphrase\u0022' },
    { type: 'output.delta', modelId: 'c', text: '[REDACTED]' },
    { type: 'output.delta', modelId: 'c', text: 'synthetic-tail' },
  ].map((event, index) => ({ ...event, sequence: index + 1 }));
  const manifest = await archive.write({ runId: 'interleaved', events: input });
  const ndjson = gunzipSync(store.objects.get('interleaved/events.ndjson.gz')).toString();
  assert.doesNotMatch(ndjson, /synthetic-(?:value|passphrase|tail)/);
  const records = ndjson.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(records.map(event => event.sequence), input.map(event => event.sequence));
  assert.deepEqual(records.filter(event => event.modelId === 'b'), [input[1], input[4]]);
  for (const { key, bytes, sha256 } of manifest.objects) {
    const body = store.objects.get(key);
    assert.equal(bytes, body.length);
    assert.equal(sha256, createHash('sha256').update(body).digest('hex'));
  }
});

test('streams large event volumes incrementally while redacting secrets split across chunk boundaries', async () => {
  const store = transport();
  const archive = createArchive({ ...config(), ARCHIVE_TRANSPORT: store });
  const totalEvents = 3000;
  let yieldedCount = 0;

  async function* generateEvents() {
    let seq = 1;
    // Early quiet stream with first half of a split secret before 1500+ events on another lane.
    yield { type: 'output.delta', modelId: 'quiet', text: 'Bea', sequence: seq++ };
    yield { type: 'reasoning.summary', modelId: 'quiet', text: 'password="', sequence: seq++ };
    yieldedCount += 2;

    for (let i = 0; i < totalEvents; i++) {
      if (i === 500) {
        yield { type: 'output.delta', modelId: 'fast', text: 'prefix sk-proj-', sequence: seq++ };
        yield { type: 'output.delta', modelId: 'fast', text: 'syntheticLargeStreamSecret999\n', sequence: seq++ };
      } else if (i === 1500) {
        yield { type: 'reasoning.summary', modelId: 'fast', text: '-----BEGIN PRIVATE KEY-----\nTOPSECRET', sequence: seq++ };
        yield { type: 'reasoning.summary', modelId: 'fast', text: 'LINE2\n-----END PRIVATE KEY-----\nafter\n', sequence: seq++ };
      } else {
        yield {
          type: 'output.delta',
          modelId: 'fast',
          text: `Safe chunk line ${i} with ordinary benchmark text.\n`,
          sequence: seq++,
        };
      }
      yieldedCount++;
    }

    // Close the split secrets on the quiet stream after >1024 interleaved events.
    yield { type: 'output.delta', modelId: 'quiet', text: 'rer syntheticQuietBearerToken\n', sequence: seq++ };
    yield { type: 'reasoning.summary', modelId: 'quiet', text: 'syntheticQuietPasswordValue"\n', sequence: seq++ };
    yieldedCount += 2;
  }

  const manifest = await archive.write({
    runId: 'large-stream',
    metadata: { status: 'completed' },
    eventStream: generateEvents(),
  });

  assert.equal(yieldedCount, totalEvents + 4);
  const compressed = store.objects.get('large-stream/events.ndjson.gz');
  assert.ok(compressed.length > 0);
  assert.equal(manifest.objects[0].bytes, compressed.length);
  assert.equal(manifest.objects[0].sha256, createHash('sha256').update(compressed).digest('hex'));

  const ndjson = gunzipSync(compressed).toString('utf8');
  assert.doesNotMatch(ndjson, /syntheticLargeStreamSecret999/);
  assert.doesNotMatch(ndjson, /TOPSECRET|LINE2/);
  assert.doesNotMatch(ndjson, /syntheticQuietBearerToken/);
  assert.doesNotMatch(ndjson, /syntheticQuietPasswordValue/);
  assert.match(ndjson, /\[REDACTED\]/);

  const lines = ndjson.trimEnd().split('\n');
  assert.equal(lines.length, totalEvents + 6);
  const first = JSON.parse(lines[0]);
  const last = JSON.parse(lines.at(-1));
  assert.equal(first.sequence, 1);
  assert.equal(last.sequence, totalEvents + 6);
});
