import assert from 'node:assert/strict';
import test from 'node:test';
import { costText, runSpendText, runTotals, timeline, wallMs } from '../src/ui/runs.js';
import { laneNavigation } from '../src/ui/view.js';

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

test('run header labels partial, complete and unknown spend once', () => {
  const lane = { status: 'completed', metrics: { costUsd: 0.02, costBasis: 'gateway_reported' } };
  const pending = { status: 'running', metrics: {} };
  assert.equal(runSpendText({ lanes: [lane, pending] }), 'Known spend subtotal $0.02 · reported');
  assert.equal(runSpendText({ lanes: [lane] }), 'Spend $0.02 · reported');
  assert.equal(runSpendText({ lanes: [pending] }), 'Spend Unknown');
});

test('recorded wall time excludes queue time and mixed bases stay explicit', () => {
  const run = {
    createdAt: '2026-12-22T00:00:00.000Z',
    startedAt: '2026-12-22T00:00:05.000Z',
    finishedAt: '2026-12-22T00:00:08.000Z',
    wallMs: 3000,
    lanes: [
      { status: 'completed', metrics: { costUsd: 1, costBasis: 'gateway_reported' } },
      { status: 'completed', metrics: { costUsd: 2, costBasis: 'tariff_estimate' } },
    ],
  };
  assert.equal(wallMs(run), 3000);
  assert.equal(runTotals(run).wall, '3 s');
  assert.equal(runTotals(run).costBasis, 'mixed');
  assert.equal(costText(runTotals(run)), '$3.00 · mixed basis');
  assert.equal(wallMs({ ...run, wallMs: 0, elapsedMs: 4000 }), 0);
  assert.equal(wallMs({ ...run, wallMs: null, elapsedMs: 4000 }), 4000);
  assert.equal(wallMs({ ...run, wallMs: null }), 3000);
  assert.equal(wallMs({ createdAt: run.createdAt, finishedAt: run.finishedAt }), null);
});

test('lane navigation follows the gaps and clamps the last stop to the scrollable range', () => {
  const lanes = { clientWidth: 340, scrollWidth: 1044, scrollLeft: 0 };
  lanes.children = [24, 376, 728].map(start => ({
    classList: { contains: name => name === 'lane' },
    getBoundingClientRect: () => ({ left: start - lanes.scrollLeft }),
  }));
  assert.deepEqual(laneNavigation(lanes), { previous: undefined, next: 352 });
  lanes.scrollLeft = 352;
  assert.deepEqual(laneNavigation(lanes), { previous: 0, next: 704 });
  lanes.scrollLeft = 704;
  assert.deepEqual(laneNavigation(lanes), { previous: 352, next: undefined });
  lanes.clientWidth = 680;
  lanes.scrollLeft = 364;
  assert.deepEqual(laneNavigation(lanes), { previous: 352, next: undefined });
});

test('automatic and operator answers remain distinct in the recorded transcript', () => {
  const base = { laneId: 'a', modelId: 'a' };
  const entries = timeline({ status: 'completed', events: [
    { ...base, type: 'question.answered', sequence: 1, source: 'auto', text: 'Assume UTC.' },
    { ...base, type: 'question.answered', sequence: 2, text: 'Use the configured date.' },
  ] }, { modelId: 'a', status: 'completed' });
  assert.deepEqual(entries.map(entry => entry.title), ['Automatic answer', 'Your answer']);
});
