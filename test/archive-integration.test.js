import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApplication } from '../server/index.js';

test('archive failure is durable and retry publishes without rerunning a benchmark', async t => {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-archive-'));
  let app;
  t.after(async () => {
    await app?.close();
    await rm(dir, { recursive: true });
  });

  const objects = new Map();
  const requests = [];
  let offline = true;
  let gatewayCalls = 0;
  const env = {
    PORT: '0', SPECMARK_DB_PATH: join(dir, 'runs.sqlite'),
    SPECMARK_ARCHIVE_ENABLED: '1',
    SPECMARK_ARCHIVE_BUCKET: 'test',
    SPECMARK_ARCHIVE_ENDPOINT: 'https://objects.example.test',
    SPECMARK_ARCHIVE_ACCESS_KEY_ID: 'synthetic-id',
    SPECMARK_ARCHIVE_SECRET_ACCESS_KEY: 'synthetic-value',
    ARCHIVE_TRANSPORT: {
      async putObject(object) {
        requests.push(object.key);
        assert.equal(object.ifNoneMatch, '*');
        if (offline && object.key.endsWith('/metadata.json')) throw new Error('internal fixture error');
        const old = objects.get(object.key);
        if (old) assert.deepEqual(object.body, old);
        else objects.set(object.key, object.body);
      },
    },
  };
  const options = {
    env,
    gateway: {
      configured: true, models: [{ id: 'model-a', provider: 'test', label: 'Model A' }],
      async run({ onEvent }) {
        gatewayCalls++;
        await onEvent({ type: 'output.delta', modelId: 'model-a', text: 'Answer.' });
        return { output: 'Answer.', metrics: {} };
      },
    },
    startTelemetry: async () => ({ stop: async () => ({}) }),
  };
  app = await createApplication(options);
  await app.listen();
  const { id } = await app.runner.create({
    scenarioId: 'BM-01', modelIds: ['model-a'], prompt: 'Test prompt.',
  });
  await app.close();
  assert.deepEqual([...objects.keys()], [id + '/events.ndjson.gz']);

  app = await createApplication(options);
  const failed = await app.runner.get(id);
  assert.equal(failed.status, 'completed');
  assert.deepEqual(failed.archive, { status: 'failed' });
  assert.doesNotMatch(JSON.stringify(failed), /internal fixture error/);
  await app.runner.review(id, { modelId: 'model-a', score: 95, reason: 'Test review.', reviewer: 'Operator' });

  offline = false;
  assert.deepEqual(await Promise.all([app.runner.retryArchive(id), app.runner.retryArchive(id)]),
    [{ status: 'published' }, { status: 'published' }]);
  const published = await app.runner.get(id);
  assert.deepEqual(published.archive, { status: 'published' });
  assert.equal(published.status, 'completed');
  assert.equal(published.reviews.length, 1);
  assert.equal(gatewayCalls, 1);
  assert.deepEqual(requests, [
    'events.ndjson.gz', 'metadata.json',
    'events.ndjson.gz', 'metadata.json', 'manifest.json',
  ].map(name => id + '/' + name));
  assert.equal(JSON.parse(objects.get(id + '/metadata.json')).status, 'completed');
});
