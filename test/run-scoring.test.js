import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSummary, firstPassClean, rankedLanes, runTotals, settingsFrom } from '../src/ui/runs.js';

function completed(modelId, gatePassed, firstPass, score) {
  return {
    modelId, status: 'completed',
    evaluation: { gatePassed, firstPassClean: firstPass, score, scoreBasis: 'full' },
  };
}

test('clean lanes outrank failures and manual scores cannot override gate evidence', () => {
  const failed = { ...completed('failed', false, false, 60), reviewedScore: 100 };
  const pending = completed('pending', null, null, 99);
  const clean = completed('clean', true, true, 30);
  const recovered = completed('retried', true, true, 90);
  const run = {
    lanes: [failed, pending, clean, recovered],
    events: [{ type: 'lane.retried', laneId: 'retried' }],
  };
  assert.deepEqual(rankedLanes(run).map(lane => lane.modelId), ['clean', 'retried', 'pending', 'failed']);
  assert.equal(firstPassClean(run, recovered), false);
  assert.deepEqual(run.lanes, [failed, pending, clean, recovered]);
});

test('different score bases compare on shared quality and coverage', () => {
  const reduced = completed('reduced', true, true, 98);
  reduced.evaluation.scoreBasis = 'quality-coverage-cost-latency';
  reduced.evaluation.dimensions = { quality: 95, coverage: 90 };
  const full = completed('full', true, true, 81);
  full.evaluation.dimensions = { quality: 100, coverage: 90 };
  const run = { lanes: [reduced, full], scenario: { weights: { quality: .45, coverage: .35 } } };
  assert.deepEqual(rankedLanes(run).map(lane => lane.modelId), ['full', 'reduced']);
});

test('cost per clean pass includes measured spend on failed lanes', () => {
  const clean = { ...completed('clean', true, true, 90), metrics: { costUsd: 2 } };
  const failed = { modelId: 'failed', status: 'failed', metrics: { costUsd: 1 } };
  const pending = { ...completed('pending', null, null, 85), metrics: { costUsd: 1 } };
  const totals = runTotals({ lanes: [clean, failed, pending] });
  assert.equal(totals.costUsd, 4);
  assert.equal(totals.knownCostUsd, 4);
  assert.equal(totals.partialSpend, false);
  assert.equal(totals.firstPassCleanCount, 1);
  assert.equal(totals.firstPassUnknownCount, 1);
  assert.equal(totals.costPerCleanPass, 4);
  assert.equal(runTotals({ lanes: [failed, pending] }).costPerCleanPass, null);
});

test('partial spend preserves known subtotals and zero values', () => {
  const clean = { ...completed('clean', true, true, 90), metrics: { costUsd: 0 } };
  const partial = { status: 'failed', metrics: { costUsd: null, knownCostUsd: 3, models: [{ costUsd: 2 }] } };
  const legacyPartial = { status: 'failed', metrics: { costUsd: null, models: [{ costUsd: 1 }, { costUsd: null }] } };
  const unknown = { status: 'failed', metrics: { costUsd: -1 } };
  const totals = runTotals({ lanes: [clean, partial, legacyPartial, unknown] });
  assert.equal(totals.costUsd, null);
  assert.equal(totals.cost, '—');
  assert.equal(totals.knownCostUsd, 4);
  assert.equal(totals.partialSpend, true);
  assert.equal(totals.costPerCleanPass, null);
  assert.equal(runTotals({ lanes: [clean, unknown] }).knownCostUsd, 0);
  assert.equal(runTotals({ lanes: [unknown] }).knownCostUsd, null);
  assert.equal(runTotals({ lanes: [clean] }).costPerCleanPass, 0);
});

test('historical and running snapshots leave unrecorded first-pass status unknown', () => {
  const historical = { status: 'completed', metrics: { costUsd: 1 },
    evaluation: { gatePassed: true, score: 100 } };
  const running = { status: 'running', metrics: { costUsd: 2 } };
  assert.equal(firstPassClean({}, historical), null);
  assert.equal(runTotals({ lanes: [historical] }).costPerCleanPass, null);
  const totals = runTotals({ status: 'running', lanes: [historical, running] });
  assert.equal(totals.firstPassUnknownCount, 2);
  assert.equal(totals.costUsd, null);
  assert.equal(totals.knownCostUsd, 3);
  assert.equal(totals.partialSpend, true);
});

test('advanced settings preserve explicit zero cost and omit blank values', () => {
  const fields = new FormData();
  fields.set('deadlineMs', '30000');
  fields.set('timeoutMs', '10000');
  fields.set('maxCostUsd', '0');
  fields.set('temperature', '  ');
  fields.set('effort', ' low ');
  assert.deepEqual(settingsFrom(fields), {
    effort: 'low', deadlineMs: 30000, timeoutMs: 10000, maxCostUsd: 0,
  });
});

test('automated outcome passes still show pending verification in the summary', () => {
  assert.equal(checkSummary({ checks: [{ passed: true }], manualChecks: [{ passed: null }] }),
    '1/1 passed · 1 pending');
});
