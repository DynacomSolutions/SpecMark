import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateScenario, exampleOutput, materializeScenario, scenarioParts, scenarios } from '../src/scenarios.js';
import { readJson } from '../src/scenarios/common.js';
import { exampleHistory, exampleRun, replayFrame, reviewExample, saveExample } from '../src/ui/example.js';
import { requestBody } from '../src/ui/runs.js';

const anchorUtc = '2026-12-22T23:30:00.000Z';
const metrics = { latencyMs: 4000, costUsd: .002, resourceUnits: 10 };
const checkIds = evaluation => evaluation.checks.map(check => check.id);

test('each version offers its four criterion IDs in order and preserves the full benchmark', () => {
  for (const entry of scenarios) {
    const { id } = entry;
    const parts = scenarioParts(id);
    const allIds = entry.criteria.map(criterion => criterion.id);
    assert.equal(parts.length, 4);
    assert.deepEqual(parts.map(part => part.id), allIds);
    assert.ok(parts.every(part => part.label && part.description));
    const full = materializeScenario(id, anchorUtc);
    assert.deepEqual(materializeScenario(id, anchorUtc, allIds.toReversed()), full);
    assert.equal(Object.hasOwn(requestBody(full, anchorUtc, ['model'], full.prompt, {}), 'partIds'), false);
    const focused = materializeScenario(id, anchorUtc, [allIds[3], allIds[1]]);
    assert.deepEqual(focused.partIds, [allIds[1], allIds[3]]);
    assert.deepEqual(focused.criteria, [entry.criteria[1], entry.criteria[3]]);
    assert.equal(focused.version, full.version);
    const taskSection = focused.prompt.split('Selected tasks for this run.')[1];
    for (const partId of focused.partIds) assert.ok(taskSection.includes(partId));
    for (const partId of [allIds[0], allIds[2]]) assert.ok(!taskSection.includes(partId));
  }
});

test('focused Markdown and structured answers can pass without supplying the other checks', () => {
  const markdown = materializeScenario('BM-08', anchorUtc, ['AC-08.4']);
  const answer = '**Support coverage:** Unconfirmed.';
  const focused = evaluateScenario(markdown, answer, metrics);
  assert.deepEqual(checkIds(focused), ['AC-08.4']);
  assert.equal(focused.score, 100);
  assert.equal(focused.scoreBasis, 'focused');
  assert.equal(focused.gatePassed, null);
  assert.equal(focused.firstPassClean, null);
  assert.equal(focused.dimensions.efficiency, null);
  assert.equal(focused.manualChecks, undefined);
  assert.equal(evaluateScenario(markdown, '**Support coverage:** Confirmed.', metrics).score, 35 / .8);
  const full = materializeScenario('BM-08', anchorUtc);
  assert.equal(evaluateScenario(full, answer, metrics).gatePassed, false);
  const complete = evaluateScenario(full, exampleOutput(full.id), metrics);
  assert.equal(complete.gatePassed, true);
  assert.equal(complete.firstPassClean, true);

  const temporal = materializeScenario('BM-06', anchorUtc, ['AC-06.3']);
  const { timezone_display } = readJson(exampleOutput(temporal.id, 0, temporal));
  const local = evaluateScenario(temporal, JSON.stringify({ timezone_display }), metrics);
  assert.deepEqual(checkIds(local), temporal.partIds);
  assert.equal(local.score, 100);
  assert.equal(local.gatePassed, null);

  const patch = materializeScenario('BM-01', anchorUtc, ['AC-01.4']);
  const [, json] = exampleOutput(patch.id).split('```json');
  const { options, recommendation } = readJson(json.split('```')[0]);
  const result = evaluateScenario(patch,
    '```json\n' + JSON.stringify({ options: options.slice(0, 1), recommendation }) + '\n```', metrics);
  assert.equal(result.score, 100);
  assert.deepEqual(checkIds(result), patch.partIds);
});

const review = {
  modelId: 'one', reason: 'The selected evidence is clear.', reviewer: 'Reviewer',
  ratings: { 'AC-08.2': 3, 'AC-08.4': 5 }, blind: true,
};

test('offline replay stores the chosen tasks and reviews only the persisted criteria', t => {
  const store = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  const partIds = ['AC-08.2', 'AC-08.4'];
  const focused = materializeScenario('BM-08', anchorUtc, partIds);
  const settings = { effort: 'medium', byModel: { opus: { effort: 'high' } } };
  const run = exampleRun(focused, ['opus'], { id: 'focused', createdAt: anchorUtc, anchorUtc, settings, questionMode: 'auto' });
  assert.deepEqual(replayFrame(run, 1000).scenario.partIds, partIds);
  assert.equal(replayFrame(run, 1000).status, 'running');
  assert.deepEqual(replayFrame(run, run.elapsedMs), run);
  saveExample(run);
  const [saved] = exampleHistory();
  assert.deepEqual(saved.scenario.partIds, partIds);
  assert.deepEqual(saved.settings, settings);
  assert.equal(saved.questionMode, 'auto');
  assert.equal(saved.lanes[0].evaluation.score, 100);
  assert.deepEqual(checkIds(saved.lanes[0].evaluation), partIds);
  assert.throws(() => reviewExample(saved, { ...review, modelId: 'opus', ratings: { 'AC-08.1': 5 } }));
  const rated = reviewExample(saved, { ...review, modelId: 'opus' });
  assert.equal(rated.lanes[0].reviewedScore, 75);
});
