import assert from 'node:assert/strict';
import test from 'node:test';
import { costText, runTotals, timeline } from '../src/ui/runs.js';
import { workStatus } from '../src/ui/questions.js';

test('transcript cost labels preserve estimates, partial subtotals, zero and unknown', () => {
  assert.equal(costText({ costUsd: 0, knownCostUsd: 0, costBasis: 'gateway_reported' }), '$0.00 · reported');
  assert.equal(costText({ costUsd: null, knownCostUsd: 0.02, costBasis: 'tariff_estimate' }),
    'Known spend subtotal $0.02 · tariff estimate');
  assert.equal(costText({ costUsd: null, knownCostUsd: null }), 'Unknown');
  const totals = runTotals({ lanes: [{ status: 'failed', metrics: { costUsd: null, knownCostUsd: 0.02, costBasis: 'tariff_estimate' } }] });
  assert.equal(totals.knownCostUsd, 0.02);
  assert.equal(totals.partialSpend, true);
  assert.equal(totals.costBasis, 'tariff_estimate');
});

test('transcript reports continued work or a whole-run stall from recorded timings', () => {
  assert.equal(workStatus({ status: 'completed', lanes: [], activeMs: 100, humanWaitMs: 40 }),
    'Work continued before the run closed.');
  assert.equal(workStatus({ status: 'cancelled', lanes: [], activeMs: 0, humanWaitMs: 40 }),
    'Whole run stalled before it closed.');
  assert.equal(workStatus({ status: 'running', lanes: [{ modelId: 'a', status: 'running' }],
    pendingQuestions: [{ id: 'q', laneId: 'a', blocking: true }] }),
    'Whole run stalled while waiting for an answer.');
});

test('automatic and operator answers remain distinct in the recorded transcript', () => {
  const base = { laneId: 'a', modelId: 'a' };
  const entries = timeline({ status: 'completed', events: [
    { ...base, type: 'question.answered', sequence: 1, source: 'auto', text: 'Assume UTC.' },
    { ...base, type: 'question.answered', sequence: 2, text: 'Use the configured date.' },
  ] }, { modelId: 'a', status: 'completed' });
  assert.deepEqual(entries.map(entry => entry.title), ['Automatic answer', 'Your answer']);
});
