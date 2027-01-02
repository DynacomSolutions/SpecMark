import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRunner } from '../server/runner.js';
import { createStore } from '../server/store.js';
import * as catalogue from '../src/scenarios.js';
import { requestBody } from '../src/ui/runs.js';

const { materializeScenario, scenarioParts } = catalogue;
const anchorUtc = '2026-12-22T23:30:00.000Z';
const metrics = { latencyMs: 4000, costUsd: .002, resourceUnits: 10 };
const checkIds = evaluation => evaluation.checks.map(check => check.id);

const badParts = [null, 'AC-08.1', [], ['AC-08.1', 'AC-08.1'], ['AC-06.1'], [8], [{ id: 'AC-08.1' }]];
const review = {
  modelId: 'one', reason: 'The selected evidence is clear.', reviewer: 'Reviewer',
  ratings: { 'AC-08.2': 3, 'AC-08.4': 5 }, blind: true,
};

test('runner validates scope before calling the gateway and retains it across a SQLite reopen', async t => {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-parts-'));
  const env = { SPECMARK_DB_PATH: join(dir, 'runs.sqlite') };
  let store = await createStore(env);
  t.after(async () => {
    await store.close();
    await rm(dir, { recursive: true });
  });
  const calls = [];
  const gateway = {
    configured: true,
    models: [
      { id: 'one', label: 'One', provider: 'Fixture', efforts: ['low', 'high'] },
      { id: 'two', label: 'Two', provider: 'Fixture', efforts: ['low'] },
    ],
    async run({ runId, modelId, prompt, settings, questionMode }) {
      calls.push({ runId, modelId, prompt, settings, questionMode });
      return { output: '**QA:** 18/24 passed (75%).\n**Support coverage:** Unconfirmed.', metrics };
    },
  };
  const open = () => createRunner({ gateway, store, catalogue, env, startTelemetry: async () => null });
  const runner = open();
  const scenarioId = 'BM-08';
  const input = { scenarioId, anchorUtc, modelIds: ['one'] };
  for (const partIds of badParts) {
    assert.throws(() => materializeScenario(scenarioId, anchorUtc, partIds), RangeError);
    await assert.rejects(runner.create({ ...input, partIds }), { status: 400 });
  }
  await assert.rejects(runner.create({ ...input, criteria: [] }), { status: 400 });
  assert.deepEqual(calls, []);
  assert.deepEqual(await runner.list(), { runs: [], nextCursor: null });

  const partIds = ['AC-08.2', 'AC-08.4'];
  const focused = materializeScenario(scenarioId, anchorUtc, partIds);
  const settings = { effort: 'low', temperature: 0, byModel: { one: { effort: 'high', maxTokens: 512 } } };
  const body = requestBody(focused, anchorUtc, ['one', 'two'], focused.prompt, settings, 'auto');
  assert.deepEqual(body.partIds, partIds);
  const queued = await runner.create({ ...body, partIds: partIds.toReversed() });
  const custom = await runner.create({ ...input, partIds, prompt: 'Summarise the QA evidence.', questionMode: 'ask' });
  const full = await runner.create({ ...input, partIds: scenarioParts(scenarioId).map(part => part.id).reverse() });
  await runner.drain();
  await store.close();
  store = await createStore(env);
  const reopened = open();

  const saved = await reopened.get(queued.id);
  assert.equal(saved.customPrompt, false);
  assert.equal(saved.prompt, focused.prompt);
  assert.deepEqual(saved.scenario.partIds, partIds);
  assert.deepEqual(saved.scenario.criteria, focused.criteria);
  assert.deepEqual(saved.settings, settings);
  assert.equal(saved.questionMode, 'auto');
  assert.equal(saved.status, 'completed');
  for (const lane of saved.lanes) {
    assert.equal(lane.evaluation.score, 100);
    assert.deepEqual(checkIds(lane.evaluation), partIds);
    assert.deepEqual(saved.events.filter(event => event.laneId === lane.modelId && event.type === 'criterion.checked')
      .map(event => event.id), partIds);
  }
  assert.equal(calls.length, 4);
  const selectedCalls = calls.filter(call => call.runId === queued.id).sort((a, b) => a.modelId.localeCompare(b.modelId));
  assert.deepEqual(selectedCalls.map(call => [call.settings, call.questionMode]), [
    [{ effort: 'high', temperature: 0, maxTokens: 512 }, 'auto'],
    [{ effort: 'low', temperature: 0 }, 'auto'],
  ]);
  assert.ok(selectedCalls.every(call => call.prompt === focused.prompt));
  const edited = await reopened.get(custom.id);
  assert.equal(edited.customPrompt, true);
  assert.equal(edited.questionMode, 'ask');
  assert.equal(edited.lanes[0].evaluation.scoreBasis, 'manual');
  assert.deepEqual(checkIds(edited.lanes[0].evaluation), partIds);
  const all = await reopened.get(full.id);
  assert.equal(all.customPrompt, false);
  assert.equal(all.scenario.partIds, undefined);
  assert.equal(all.scenario.criteria.length, 4);
  assert.equal(all.lanes[0].evaluation.gatePassed, false);
  await assert.rejects(reopened.review(saved.id, {
    ...review, ratings: { ...review.ratings, 'AC-08.1': 5 },
  }), { status: 400 });
  const reviewed = await reopened.review(saved.id, review);
  assert.equal(reviewed.lanes[0].reviewedScore, 75);
  assert.deepEqual(reviewed.reviews[0].ratings, review.ratings);
});
