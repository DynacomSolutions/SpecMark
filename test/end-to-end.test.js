import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createGateway } from '../server/gateway.js';
import { createApplication } from '../server/index.js';
import { evaluateScenario, exampleOutput, materializeScenario, scenarios } from '../src/scenarios.js';
import { apiClient, isActive, laneScore, rankedLanes, requestBody, timeline } from '../src/ui/runs.js';

const anchorUtc = '2026-07-15T23:30:00Z';
const settings = { temperature: 0, maxTokens: 4096 };
const gatewayKey = 'synthetic-e2e-placeholder';
const directModels = ['baseline', 'draft', 'review'].map(id => ({
  id, label: id, inputUsdPerMillion: 1, outputUsdPerMillion: 2,
}));
const models = [...directModels, { id: 'staged', steps: ['draft', 'review'] }];
const partial = 'Partial answer before cancellation.\n';
const timeouts = { timeout: 15_000 };

function frame(content, usage) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content } }], usage })}\n\n`;
}

function sse(parts) {
  const encoder = new TextEncoder();
  return new Response(ReadableStream.from((async function* () {
    for await (const part of parts) yield encoder.encode(part);
  })()), { headers: { 'Content-Type': 'text/event-stream' } });
}

function answer(...parts) {
  return sse([...parts.map(part => frame(part)), frame(undefined, {
    prompt_tokens: 20, completion_tokens: 30,
  }), 'data: [DONE]\n\n']);
}

async function fixture(t, respond) {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-e2e-'));
  const env = {
    HOST: '127.0.0.1', PORT: '0', SPECMARK_DB_PATH: join(dir, 'runs.sqlite'),
    SPECMARK_GATEWAY_URL: 'https://gateway.example/v1', SPECMARK_GATEWAY_KEY: gatewayKey,
    SPECMARK_MODELS: JSON.stringify(models),
  };
  const cleanup = new AbortController();
  let app;
  t.after(async () => {
    cleanup.abort();
    try {
      await app?.close();
    } finally {
      await rm(dir, { recursive: true });
    }
  });
  const calls = [];
  const gateway = createGateway(env, async (url, { body, signal }) => {
    assert.equal(String(url), 'https://gateway.example/v1/chat/completions');
    const request = JSON.parse(body);
    calls.push(request);
    return respond(request, AbortSignal.any([signal, cleanup.signal]));
  });
  async function open() {
    app = await createApplication({ env, gateway });
    const { port } = await app.listen();
    const origin = `http://127.0.0.1:${port}`;
    const ready = await fetch(new URL('/readyz', origin), { signal: AbortSignal.timeout(15000) });
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { ready: true });
    // Node fetch needs the document URL and the Origin a browser adds for POST.
    return apiClient((path, options) => fetch(new URL(path, origin), {
      ...options,
      headers: options.method === 'POST' ? { ...options.headers, Origin: origin } : options.headers,
      signal: AbortSignal.timeout(15000),
    }));
  }
  const client = await open();
  return { client, calls, async restart() { await app.close(); return open(); } };
}

async function snapshotWhen(client, id, predicate) {
  const deadline = performance.now() + 15000;
  let run;
  do {
    run = await client.run(id);
    if (predicate(run)) return run;
    await delay(10);
  } while (performance.now() < deadline);
  assert.fail(`Run ${id} did not reach the expected state. Last status was ${run.status}.`);
}

async function start(client, scenario, modelIds, prompt = scenario.prompt) {
  const queued = await client.create(requestBody(scenario, anchorUtc, modelIds, prompt, settings));
  assert.equal(queued.status, 'queued');
  return queued;
}

const finish = (client, id) => snapshotWhen(client, id, run => !isActive(run));

test('browser client completes a single-model baseline and compares it with a staged lane', timeouts, async t => {
  const scenario = materializeScenario('BM-01', anchorUtc);
  const reference = exampleOutput(scenario.id, 0, scenario);
  const draft = 'Draft evidence to pass to the reviewer.';
  const { client, calls } = await fixture(t, ({ model }) => answer(model === 'draft' ? draft : reference));
  const config = await client.config();
  assert.equal(config.configured, true);
  assert.deepEqual(config.models.map(({ id }) => id), models.map(({ id }) => id));

  const baseline = await start(client, scenario, ['baseline']);
  const single = await finish(client, baseline.id);
  assert.equal(single.status, 'completed');
  assert.equal(single.lanes[0].output, reference);
  assert.equal(single.lanes[0].evaluation.scoreBasis, 'quality-coverage-cost-latency');
  assert.equal(single.lanes[0].evaluation.firstPassClean, null);
  assert.equal(single.lanes[0].evaluation.manualChecks[0].passed, null);
  assert.ok(laneScore(single.lanes[0]) > 0);
  assert.deepEqual(calls.map(({ model }) => model), ['baseline']);

  const comparison = await start(client, scenario, ['staged', 'baseline']);
  const compared = await finish(client, comparison.id);
  assert.equal(compared.status, 'completed');
  const [staged, direct] = compared.lanes;
  assert.deepEqual(compared.modelIds, ['staged', 'baseline']);
  assert.equal(staged.output, direct.output);
  assert.deepEqual(staged.evaluation.checks, direct.evaluation.checks);
  assert.deepEqual(staged.evaluation.manualChecks, direct.evaluation.manualChecks);
  assert.equal(staged.evaluation.dimensions.quality, direct.evaluation.dimensions.quality);
  assert.deepEqual(staged.metrics.models.map(({ id }) => id), ['draft', 'review']);
  assert.equal(staged.metrics.inputTokens, 2 * direct.metrics.inputTokens);
  assert.equal(staged.metrics.outputTokens, 2 * direct.metrics.outputTokens);
  assert.deepEqual(compared.events.filter(({ type, laneId }) => type === 'agent.started' && laneId === 'staged')
    .map(({ modelId }) => modelId), ['draft', 'review']);
  assert.ok(timeline(compared, staged).some(item => item.type === 'agent.completed' && item.text === draft));
  const review = calls.find(({ model }) => model === 'review');
  assert.ok(review.messages[0].content.includes(scenario.prompt));
  assert.ok(review.messages[0].content.includes(draft));
  assert.deepEqual(new Set((await client.history()).runs.map(({ id }) => id)), new Set([single.id, compared.id]));
});

for (const { id } of scenarios) {
  test(`browser client round-trips all three ${id} benchmark examples`, timeouts, async t => {
    const scenario = materializeScenario(id, anchorUtc);
    const outputs = [0, 1, 2].map(variant => exampleOutput(id, variant, scenario));
    const { client, calls } = await fixture(t, () => answer(outputs[calls.length - 1]));
    for (const [index, output] of outputs.entries()) {
      const queued = await start(client, scenario, ['baseline']);
      const run = await finish(client, queued.id);
      assert.equal(run.status, 'completed');
      assert.equal(run.anchorUtc, anchorUtc);
      assert.equal(run.customPrompt, false);
      assert.equal(run.scenario.id, id);
      assert.equal(calls[index].messages[0].content, scenario.prompt);
      const [lane] = run.lanes;
      assert.equal(lane.output, output);
      if (scenario.reviewCriteria) {
        assert.equal(lane.evaluation.scoreBasis, 'objective');
        assert.equal(lane.evaluation.score, 0);
        assert.deepEqual(run.scenario.reviewCriteria, scenario.reviewCriteria);
        assert.ok(lane.evaluation.checks.every(check => check.passed === false));
      } else assert.equal(lane.evaluation.scoreBasis, 'quality-coverage-cost-latency');
      assert.deepEqual(lane.evaluation, evaluateScenario(scenario, output, lane.metrics));
      if (index === 0 && !scenario.reviewCriteria) assert.ok(lane.evaluation.checks.every(({ passed }) => passed === true));
      if (id === 'BM-02' && index === 2) assert.equal(lane.evaluation.checks[3].passed, false);
      assert.deepEqual(run.events.filter(({ type }) => type === 'criterion.checked').map(({ id, passed }) => [id, passed]),
        lane.evaluation.checks.map(({ id, passed }) => [id, passed]));
    }
    assert.equal(calls.length, outputs.length);
  });
}

test('browser client cancels a streamed response and reads the saved run after restart', timeouts, async t => {
  const abortObserved = Promise.withResolvers();
  const { client, restart, calls } = await fixture(t, (_request, signal) => sse((async function* () {
    yield frame(partial);
    if (!signal.aborted) await once(signal, 'abort');
    abortObserved.resolve(signal.aborted);
    signal.throwIfAborted();
  })()));
  const queued = await start(client, materializeScenario('BM-07', anchorUtc), ['baseline']);
  const active = await snapshotWhen(client, queued.id, run => run.lanes[0].output === partial || !isActive(run));
  assert.equal(active.status, 'running');
  assert.equal(active.lanes[0].output, partial);
  const cancelled = await client.cancel(queued.id);
  assert.equal(await abortObserved.promise, true);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.lanes[0].status, 'cancelled');
  assert.equal(cancelled.lanes[0].output, partial);
  assert.equal(cancelled.lanes[0].evaluation, null);
  const reopened = await restart();
  assert.deepEqual(await reopened.run(queued.id), cancelled);
  assert.deepEqual(await reopened.cancel(queued.id), cancelled);
  assert.deepEqual((await reopened.history()).runs.map(({ id, status }) => [id, status]), [[queued.id, 'cancelled']]);
  assert.equal(calls.length, 1);
});

test('browser client reviews edited prompts and reads redacted data after restart', timeouts, async t => {
  const output = 'Answer for human review.\n';
  const offset = Math.floor(gatewayKey.length / 2);
  const { client, restart } = await fixture(t, () => answer(output + gatewayKey.slice(0, offset), gatewayKey.slice(offset)));
  const scenario = materializeScenario('BM-06', anchorUtc);
  const prompt = 'Explain the temporal requirement in your own words.';
  const queued = await start(client, scenario, ['baseline'], prompt);
  const run = await finish(client, queued.id);
  assert.equal(run.status, 'completed');
  assert.equal(run.prompt, prompt);
  assert.equal(run.customPrompt, true);
  assert.equal(run.lanes[0].output, output + '[REDACTED]');
  assert.ok(!JSON.stringify(run).includes(gatewayKey));
  const streamed = run.events.filter(({ type }) => type === 'output.delta').map(({ text }) => text).join('');
  assert.equal(streamed, output + '[REDACTED]');
  assert.equal(run.lanes[0].evaluation.scoreBasis, 'manual');
  assert.equal(laneScore(run.lanes[0]), null);
  assert.ok(run.lanes[0].evaluation.checks.every(({ passed }) => passed === null));

  const reviewed = await client.review(queued.id, {
    modelId: 'baseline', score: 91, reviewer: 'QA reviewer', reason: 'The answer addresses the edited brief.',
  });
  assert.deepEqual(reviewed.reviews.map(({ previousScore, score }) => [previousScore, score]), [[null, 91]]);
  assert.equal(laneScore(rankedLanes(reviewed)[0]), 91);
  assert.deepEqual(reviewed.lanes[0].evaluation, run.lanes[0].evaluation);
  assert.deepEqual(await (await restart()).run(queued.id), reviewed);
});
