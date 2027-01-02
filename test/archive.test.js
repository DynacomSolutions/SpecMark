import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { createArchive } from '../server/archive.js';
import { safeText } from '../server/storage/archive.js';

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

async function archiveAndReconstruct(events) {
  const store = transport();
  const archive = createArchive({ ...config(), ARCHIVE_TRANSPORT: store });
  await archive.write({ runId: 'prop-test', events });
  const ndjson = gunzipSync(store.objects.get('prop-test/events.ndjson.gz')).toString('utf8');
  const records = ndjson ? ndjson.trimEnd().split('\n').map(line => JSON.parse(line)) : [];
  const byStream = new Map();
  for (const rec of records) {
    if (rec.type !== 'output.delta' && rec.type !== 'reasoning.summary') continue;
    const key = `${rec.modelId ?? rec.laneId ?? ''}:${rec.type}`;
    byStream.set(key, (byStream.get(key) ?? '') + (rec.text ?? ''));
  }
  return { ndjson, records, byStream };
}

test('streaming redaction hides multi-chunk private keys on one lane and across forced flushes', async () => {
  const keyBodyLines = Array.from({ length: 40 }, (_, i) => `KEYBODYLINE${String(i).padStart(2, '0')}MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj`);
  const pem = `prefix line\n-----BEGIN PRIVATE KEY-----\n${keyBodyLines.join('\n')}\n-----END PRIVATE KEY-----\nsuffix line\n`;
  const padded = 'ordinary safe intro line\n'.repeat(150) + pem + 'ordinary safe outro line\n'.repeat(150);

  // 1. Single lane split into 400-char chunks.
  const singleLaneEvents = [];
  for (let i = 0, seq = 1; i < padded.length; i += 400, seq++) {
    singleLaneEvents.push({ type: 'output.delta', modelId: 'lane-a', text: padded.slice(i, i + 400), sequence: seq });
  }
  const single = await archiveAndReconstruct(singleLaneEvents);
  assert.doesNotMatch(single.ndjson, /KEYBODYLINE/);
  assert.equal(single.byStream.get('lane-a:output.delta'), safeText(padded));

  // 2. Private key started on lane A, followed by 1,100+ events on lane B (forced flush), then rest on lane A.
  const interleaved = [];
  let seq = 1;
  interleaved.push({ type: 'output.delta', modelId: 'lane-a', text: 'before\n-----BEGIN RSA PRIVATE KEY-----\nKEYBODYLINE00SECRET\n', sequence: seq++ });
  for (let i = 0; i < 1150; i++) {
    interleaved.push({ type: 'output.delta', modelId: 'lane-b', text: `lane b line ${i}\n`, sequence: seq++ });
  }
  interleaved.push({ type: 'output.delta', modelId: 'lane-a', text: 'KEYBODYLINE01SECRET\nKEYBODYLINE02SECRET\n', sequence: seq++ });
  interleaved.push({ type: 'output.delta', modelId: 'lane-a', text: '-----END RSA PRIVATE KEY-----\nafter key\n', sequence: seq++ });

  const multi = await archiveAndReconstruct(interleaved);
  assert.doesNotMatch(multi.ndjson, /KEYBODYLINE/);
  assert.equal(multi.byStream.get('lane-a:output.delta'), 'before\n[REDACTED]\nafter key\n');
});

test('streaming redaction protects URL password split across a forced flush', async () => {
  const fullUrl = 'connect https://user:secretpass@example.test/api done\n';
  for (let split = 1; split < fullUrl.length; split++) {
    const events = [];
    let seq = 1;
    events.push({ type: 'output.delta', modelId: 'lane-a', text: fullUrl.slice(0, split), sequence: seq++ });
    for (let i = 0; i < 1100; i++) {
      events.push({ type: 'output.delta', modelId: 'lane-b', text: `filler ${i}\n`, sequence: seq++ });
    }
    events.push({ type: 'output.delta', modelId: 'lane-a', text: fullUrl.slice(split), sequence: seq++ });
    const { ndjson, byStream } = await archiveAndReconstruct(events);
    assert.doesNotMatch(ndjson, /secretpass|secret|pass@/, `split=${split} leaked password`);
    const out = byStream.get('lane-a:output.delta');
    assert.match(out, /\[REDACTED\]@example\.test\/api done\n$/, `split=${split} output=${JSON.stringify(out)}`);
  }
});

test('streaming redaction handles JSON token split at every offset without leaking or corrupting JSON', async () => {
  const secretJson = '{"token": "abcdef123456"}';
  const padding = 'safe line content here.\n'.repeat(120);

  for (let split = 1; split < secretJson.length; split++) {
    // 1. Normal streaming flush boundary near secret.
    const normalEvents = [
      { type: 'output.delta', modelId: 'a', text: padding + secretJson.slice(0, split), sequence: 1 },
      { type: 'output.delta', modelId: 'a', text: secretJson.slice(split) + '\n' + padding, sequence: 2 },
    ];
    const normal = await archiveAndReconstruct(normalEvents);
    assert.doesNotMatch(normal.ndjson, /abcdef|123456|\[REDACTED\]"[a-z0-9]/i, `normal split=${split}`);
    assert.equal(normal.byStream.get('a:output.delta'), safeText(padding + secretJson + '\n' + padding));

    // 2. Forced flush right at the split point via 1,100 events on another lane.
    const forcedEvents = [{ type: 'output.delta', modelId: 'a', text: secretJson.slice(0, split), sequence: 1 }];
    let seq = 2;
    for (let i = 0; i < 1100; i++) {
      forcedEvents.push({ type: 'output.delta', modelId: 'b', text: `b${i}\n`, sequence: seq++ });
    }
    forcedEvents.push({ type: 'output.delta', modelId: 'a', text: secretJson.slice(split), sequence: seq++ });
    const forced = await archiveAndReconstruct(forcedEvents);
    const outA = forced.byStream.get('a:output.delta');
    assert.doesNotMatch(forced.ndjson, /abcdef|123456|\[REDACTED\]"[a-z0-9]/i, `forced split=${split} out=${outA}`);
    assert.deepEqual(JSON.parse(outA), { token: '[REDACTED]' }, `forced split=${split} invalid JSON: ${outA}`);
  }
});

test('deterministic randomized chunking across interleaved lanes matches whole-stream safeText', async () => {
  let seed = 0x51a7c0de;
  const rand = (max) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };

  const laneTexts = {
    a: [
      'intro text\n',
      '{"token": "tokSecretAlpha99", "keep": 1}\n',
      'normal paragraph '.repeat(140) + '\n',
      '-----BEGIN EC PRIVATE KEY-----\n' + 'ECSECRETBODY123456\n'.repeat(25) + '-----END EC PRIVATE KEY-----\n',
      'Authorization: Bearer bearerSecretBeta88\n',
      'more safe text '.repeat(140) + '\n',
      'https://alice:urlSecretGamma77@db.example.test/app\n',
      'password="quotedSecretDelta66"\n',
      'tail text\n',
    ].join(''),
    b: [
      'lane b start\n',
      'x-api-key: headerSecretEps55\n  foldedSecretEps56\n',
      'filler words '.repeat(160) + '\n',
      'https://example.test/p?token=querySecretZeta44&ok=1\n',
      'sk-proj-standaloneSecretEta33 end\n',
      'lane b finish\n',
    ].join(''),
  };

  for (let trial = 0; trial < 5; trial++) {
    const pos = { a: 0, b: 0 };
    const events = [];
    let seq = 1;
    while (pos.a < laneTexts.a.length || pos.b < laneTexts.b.length) {
      const lane = pos.a < laneTexts.a.length && (pos.b >= laneTexts.b.length || rand(2) === 0) ? 'a' : 'b';
      const chunkLen = 1 + rand(350);
      const slice = laneTexts[lane].slice(pos[lane], pos[lane] + chunkLen);
      pos[lane] += slice.length;
      events.push({ type: 'output.delta', modelId: lane, text: slice, sequence: seq++ });
    }
    const { ndjson, byStream } = await archiveAndReconstruct(events);
    assert.doesNotMatch(
      ndjson,
      /tokSecretAlpha99|ECSECRETBODY123456|bearerSecretBeta88|urlSecretGamma77|quotedSecretDelta66|headerSecretEps55|foldedSecretEps56|querySecretZeta44|standaloneSecretEta33/,
      `trial=${trial} leaked a secret`,
    );
    assert.equal(byStream.get('a:output.delta'), safeText(laneTexts.a), `trial=${trial} lane a mismatch`);
    assert.equal(byStream.get('b:output.delta'), safeText(laneTexts.b), `trial=${trial} lane b mismatch`);
  }
});

test('archive.write rejects promptly when eventStream throws mid-stream', { timeout: 2000 }, async () => {
  const store = transport();
  const archive = createArchive({ ...config(), ARCHIVE_TRANSPORT: store });
  const boom = new Error('mid-stream generator failure');
  async function* failingEvents() {
    yield { type: 'output.delta', modelId: 'a', text: 'first chunk\n', sequence: 1 };
    yield { type: 'output.delta', modelId: 'a', text: 'second chunk\n', sequence: 2 };
    throw boom;
  }

  const started = Date.now();
  await assert.rejects(
    archive.write({ runId: 'failing-stream', eventStream: failingEvents() }),
    error => error === boom,
  );
  assert.ok(Date.now() - started < 1000, 'archive.write must reject promptly without hanging');
  assert.equal(store.objects.size, 0);
});

test('forced flush inside folded header whitespace-only indent redacts continuation secret', async () => {
  for (const [firstChunk, secondChunk, secretToken] of [
    ['x-api-key: AAA\n ', ' SECRET_KEY_VALUE\nnext line\n', 'SECRET_KEY_VALUE'],
    ['Authorization: Basic AAA\n ', ' SECRET_BASIC_VALUE\nnext line\n', 'SECRET_BASIC_VALUE'],
    ['x-api-key: AAA\n\t', '  \tSECRET_TAB_VALUE\nnext line\n', 'SECRET_TAB_VALUE'],
    ['x-api-key: AAA\n \n ', ' SECRETVALUE9\nnext\n', 'SECRETVALUE9'],
    ['x-api-key: AAA\n \n B', ' SECRETVALUE9\nnext\n', 'SECRETVALUE9'],
    ['Authorization: Basic AAA\n\t\n ', ' SECRETVALUE9\nnext\n', 'SECRETVALUE9'],
    ['x-api-key: AAA\r\n \r\n ', ' SECRETVALUE9\nnext\n', 'SECRETVALUE9'],
    ['  x-api-key: AAA', '\n SECRETVALUE9\nnext\n', 'SECRETVALUE9'],
    ['  x-api-key: AAA\n ', '\n SECRETVALUE9\nnext\n', 'SECRETVALUE9'],
    ['intro\n  x-api-key: AAA\n \n ', ' SECRETVALUE9\nnext\n', 'SECRETVALUE9'],
  ]) {
    const events = [{ type: 'output.delta', modelId: 'lane-a', text: firstChunk, sequence: 1 }];
    let seq = 2;
    for (let i = 0; i < 1030; i++) {
      events.push({ type: 'output.delta', modelId: 'lane-b', text: `line ${i}\n`, sequence: seq++ });
    }
    events.push({ type: 'output.delta', modelId: 'lane-a', text: secondChunk, sequence: seq++ });

    const { ndjson, byStream } = await archiveAndReconstruct(events);
    assert.doesNotMatch(ndjson, new RegExp(secretToken), `leaked ${secretToken}`);
    assert.match(byStream.get('lane-a:output.delta'), /next(?: line)?\n$/);
  }
});
