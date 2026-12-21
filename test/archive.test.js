import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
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
