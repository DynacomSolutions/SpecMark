import assert from 'node:assert/strict';
import test from 'node:test';
import { createRunner, safeStream } from '../server/runner.js';
import { redactText } from '../server/storage/redact.js';

const defaultKey = 'fixture-default.credential';
const writerKey = 'fixture-writer+credential';
const readerKey = 'fixture-reader/credential';
const env = {
  SPECMARK_GATEWAY_KEY: defaultKey,
  SPECMARK_GATEWAY_KEY_WRITER: ` ${writerKey} `,
  SPECMARK_GATEWAY_KEY_READER_2: readerKey,
};
const models = [
  { id: 'good', label: 'Good', provider: 'fixture' },
  { id: 'bad', label: 'Bad', provider: 'fixture' },
];
const scenario = {
  id: 'fixture', version: 1, title: 'A fixture', prompt: 'Describe the result.',
  criteria: [{ id: 'AC-1', label: 'Explain the result.' }],
};
const input = { scenarioId: scenario.id, modelIds: ['good'] };

function fixture(run, overrides = {}) {
  const snapshots = new Map();
  const events = new Map();
  const store = {
    async create(snapshot) {
      snapshots.set(snapshot.id, structuredClone(snapshot));
      events.set(snapshot.id, []);
    },
    async save(snapshot) { snapshots.set(snapshot.id, structuredClone(snapshot)); },
    async get(id) {
      if (!snapshots.has(id)) return null;
      return structuredClone({ ...snapshots.get(id), events: events.get(id) });
    },
    async append(id, event) {
      const log = events.get(id);
      const saved = { ...structuredClone(event), sequence: log.length + 1, occurredAt: new Date().toISOString() };
      log.push(saved);
      return saved;
    },
  };
  const runner = createRunner({
    store, env,
    gateway: { models, configured: true, run },
    catalogue: {
      scenarios: [scenario], materializeScenario: () => scenario,
      evaluateScenario: () => ({ score: 50, checks: [{ id: 'AC-1', evidence: defaultKey }] }),
    },
    startTelemetry: async () => ({ stop: async () => ({ detail: [readerKey] }) }),
    ...overrides,
  });
  return { runner, snapshots, events };
}

function assertSafe(value) {
  const json = JSON.stringify(value);
  for (const key of [defaultKey, writerKey, readerKey]) assert.ok(!json.includes(key), 'Gateway key reached a public boundary');
}

test('retains chart evidence, strips credential headers and hides incomplete protected objects', () => {
  const draft = 'X-axis: elapsed seconds\nX-API-Key: hidden\n  folded\nX-session-id: hidden\nX-axis: count';
  assert.equal(redactText(draft), 'X-axis: elapsed seconds\nX-API-Key: [REDACTED]\nX-session-id: [REDACTED]\nX-axis: count');
  assert.equal(redactText('X-CSRFToken: csrf\nX-JFrog-Art-Api: jfrog\nX-axis: elapsed seconds'),
    'X-CSRFToken: [REDACTED]\nX-JFrog-Art-Api: [REDACTED]\nX-axis: elapsed seconds');
  assert.deepEqual(JSON.parse(redactText('{"X-CSRFToken":"csrf","X-JFrog-Art-Api":"jfrog","X-axis":"kept"}')),
    { 'X-CSRFToken': '[REDACTED]', 'X-JFrog-Art-Api': '[REDACTED]', 'X-axis': 'kept' });
  assert.equal(redactText('X-Private-Access: opaque key\n  continued\nX-axis: time'),
    'X-Private-Access: [REDACTED]\nX-axis: time');
  assert.deepEqual(JSON.parse(redactText('{"API_KEY":{"nested":["private"]},"status":"kept"}')),
    { API_KEY: '[REDACTED]', status: 'kept' });
  const json = redactText('{"outer":{"X-Private-Access":{"opaque":"private"},"X-Session-Id":"session"},"X-axis":"kept"}');
  assert.deepEqual(JSON.parse(json), {
    outer: { 'X-Private-Access': '[REDACTED]', 'X-Session-Id': '[REDACTED]' }, 'X-axis': 'kept',
  });
  for (const input of ['{"credentials":[{"data":"private"}', '{"headers":{"field":"private"]more']) {
    const cleaned = redactText(input);
    assert.doesNotMatch(cleaned, /private|more/);
    assert.equal(redactText(cleaned), cleaned);
  }
});

test('holds split protected JSON values through persistence in the run journal', async () => {
  const pieces = ['{\n  "headers"\n', '  : [\n', '    {"data": "private-contents"}\n',
    '  ],\n  "nested": {\n    "X-Private-Access": "opaque-access",\n',
    '    "X-Session-Id": "opaque-session"\n  },\n  "note": "kept"\n}'];
  const { runner, events, snapshots } = fixture(async ({ onEvent }) => {
    for (const text of pieces) await onEvent({ type: 'output.delta', text });
    return { output: pieces.join(''), metrics: {} };
  });
  const { id } = await runner.create(input);
  await runner.drain();
  const log = events.get(id);
  const stream = log.filter(event => event.type === 'output.delta').map(event => event.text).join('');
  assert.deepEqual(JSON.parse(stream), {
    headers: '[REDACTED]',
    nested: { 'X-Private-Access': '[REDACTED]', 'X-Session-Id': '[REDACTED]' },
    note: 'kept',
  });
  assert.doesNotMatch(JSON.stringify([log, snapshots.get(id)]), /private-contents|opaque-(?:access|session)/);
});

test('holds a multiline session header even when it is the first sensitive field', async () => {
  const draft = '{\n "nested": {\n  "X-Session-Id"\n  :\n  "opaque-session",\n'
    + '  "X-Custom-Auth"\n  : {"nested": "opaque-custom"},\n  "X-axis": "elapsed"\n }\n}';
  const { runner, events, snapshots } = fixture(async ({ onEvent }) => {
    for (const text of draft) await onEvent({ type: 'output.delta', text });
    return { output: draft, metrics: {} };
  });
  const { id } = await runner.create(input);
  await runner.drain();
  const log = events.get(id);
  const journal = log.filter(event => event.type === 'output.delta').map(event => event.text).join('');
  const snapshot = snapshots.get(id);
  const expected = {
    nested: { 'X-Session-Id': '[REDACTED]', 'X-Custom-Auth': '[REDACTED]', 'X-axis': 'elapsed' },
  };
  assert.deepEqual(JSON.parse(journal), expected);
  assert.deepEqual(JSON.parse(snapshot.lanes[0].output), expected);
  assert.doesNotMatch(JSON.stringify([log, snapshot]), /opaque-(?:session|custom)/);
});

test('filters public model metadata and rejects inputs containing any gateway key', async () => {
  for (const key of [defaultKey, writerKey, readerKey]) {
    const { runner } = fixture(undefined, {
      gateway: { models: [...models, { id: 'unsafe', label: key, provider: 'fixture' }], configured: true },
    });
    assert.equal(runner.config.configured, false);
    assert.deepEqual(runner.config.models.map(model => model.id), ['good', 'bad']);
    assertSafe(runner.config);
  }
  const { runner, snapshots } = fixture(() => assert.fail('The gateway must not execute'));
  for (const key of [defaultKey, writerKey, readerKey]) {
    await assert.rejects(runner.create({ ...input, prompt: key }), { status: 400 });
    await assert.rejects(runner.create({ ...input, settings: { effort: key } }), { status: 400 });
    await assert.rejects(runner.review('unknown', { modelId: 'good', score: 50, reason: key, reviewer: 'A' }), { status: 400 });
    await assert.rejects(runner.review('unknown', { modelId: 'good', score: 50, reason: 'Reviewed.', reviewer: key }), { status: 400 });
  }
  assert.equal(snapshots.size, 0);
});

test('redacts nested values and split output before writing snapshots and journal events', async () => {
  const paused = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const { runner, snapshots, events } = fixture(async ({ modelId, onEvent }) => {
    if (modelId === 'bad') {
      await onEvent({ type: 'agent.started', modelId });
      await onEvent({ type: 'output.delta', text: readerKey.slice(0, 16) });
      await onEvent({ type: 'output.delta', text: readerKey.slice(16) });
      throw Object.assign(new Error(`Private failure ${writerKey}`), {
        name: 'GatewayError', metrics: { costUsd: null, models: [{ detail: [defaultKey, readerKey] }] },
      });
    }
    await onEvent({ type: 'agent.started', modelId });
    await onEvent({ type: 'output.delta', modelId, text: 'A clean line.\n' + writerKey.slice(0, 16) });
    await onEvent({ type: 'reasoning.summary', modelId, text: defaultKey.slice(0, 16) });
    paused.resolve();
    await proceed.promise;
    await onEvent({ type: 'output.delta', modelId, text: writerKey.slice(16) });
    await onEvent({ type: 'reasoning.summary', modelId, text: defaultKey.slice(16) });
    await onEvent({ type: 'tool.called', tool: readerKey, extra: [{ [writerKey]: readerKey }] });
    await onEvent({ type: 'agent.completed', modelId, output: `An answer ${writerKey}` });
    return { output: `An answer ${writerKey}`, metrics: { costUsd: 0, detail: [readerKey] } };
  });

  const created = await runner.create({ ...input, modelIds: ['good', 'bad'] });
  await paused.promise;
  try {
    const active = await runner.get(created.id);
    assert.equal(active.lanes[0].output, 'A clean line.\n');
    assert.ok(!JSON.stringify(events.get(created.id)).includes(writerKey.slice(0, 16)));
  } finally {
    proceed.resolve();
    await runner.drain();
  }

  const done = await runner.get(created.id);
  assert.equal(done.status, 'partial');
  assert.equal(done.lanes[0].output, 'An answer [REDACTED]');
  assert.equal(done.lanes[0].evaluation.checks[0].evidence, '[REDACTED]');
  assert.equal(done.lanes[1].metrics.costUsd, null);
  assert.equal(done.lanes[1].error, 'The model request failed.');
  const log = events.get(created.id);
  assert.deepEqual(log.find(event => event.type === 'tool.called').extra, [{ '[REDACTED]': '[REDACTED]' }]);
  assert.equal(log.find(event => event.type === 'reasoning.summary').text, '[REDACTED]');
  assertSafe({ done, log, snapshot: snapshots.get(created.id) });
  assert.ok(!JSON.stringify(log).includes('Private failure'));
});

test('safeStream never permanently freezes after sensitive lines and flushes safe partial chunks without newlines', async () => {
  const published = [];
  const stream = safeStream(async event => { published.push(event); }, redactText, false, 0);

  // 1. A line containing token:/key:/secret: is redacted on newline and does NOT freeze subsequent streaming.
  await stream.accept({ type: 'output.delta', modelId: 'm1', text: 'token: super-secret-value\n' });
  assert.equal(published.length, 1);
  assert.equal(published[0].text, 'token: [REDACTED]\n');

  await stream.accept({ type: 'output.delta', modelId: 'm1', text: 'api_key: another-secret\n' });
  assert.equal(published.length, 2);
  assert.equal(published[1].text, 'api_key: [REDACTED]\n');

  await stream.accept({ type: 'output.delta', modelId: 'm1', text: 'Normal live line right after sensitive lines.\n' });
  assert.equal(published.length, 3);
  assert.equal(published[2].text, 'Normal live line right after sensitive lines.\n');

  // 2. Long paragraph without newlines flushes progressively instead of stalling until completion.
  const longParagraph = 'This is a long streaming paragraph with no newline characters at all, designed to verify real-time chunk flushing in the chat feed.';
  await stream.accept({ type: 'output.delta', modelId: 'm1', text: longParagraph });
  assert.equal(published.length, 4, 'Should flush a safe prefix before any newline arrives');
  assert.ok(published[3].text.length > 0 && published[3].text.length < longParagraph.length);

  // 3. Folded HTTP header holds until a non-indented line arrives, redacts completely, and resumes streaming.
  await stream.flush();
  const beforeFold = published.length;
  await stream.accept({ type: 'output.delta', modelId: 'm1', text: 'X-API-Key: hidden-top\n' });
  assert.equal(published.length, beforeFold, 'Foldable header waits for next line to check continuation');
  await stream.accept({ type: 'output.delta', modelId: 'm1', text: '  folded-continuation\n' });
  assert.equal(published.length, beforeFold, 'Still waiting while continuation lines arrive');
  await stream.accept({ type: 'output.delta', modelId: 'm1', text: 'Next clean line.\n' });
  assert.ok(published.length > beforeFold, 'Flushes immediately once non-indented line arrives');
  const foldedCombined = published.slice(beforeFold).map(e => e.text).join('');
  assert.equal(foldedCombined, 'X-API-Key: [REDACTED]\nNext clean line.\n');
  assert.doesNotMatch(foldedCombined, /hidden-top|folded-continuation/);
});
