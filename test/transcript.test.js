import assert from 'node:assert/strict';
import test from 'node:test';
import { costText, runSpendText, runTotals, timeline, wallMs } from '../src/ui/runs.js';
import { createStickyScrollTracker, isNearBottom, laneNavigation } from '../src/ui/view.js';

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

test('sticky transcript auto-scroll follows output at bottom, pauses on manual scroll up, and resumes at bottom', () => {
  function fakeTranscript({ scrollHeight, clientHeight, scrollTop = 0 }) {
    const listeners = new Map();
    return {
      isConnected: true,
      scrollHeight,
      clientHeight,
      scrollTop,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      scrollToTop(nextTop) {
        this.scrollTop = nextTop;
        for (const fn of listeners.get('scroll') ?? []) fn();
      },
    };
  }

  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 552 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 551 }), false);

  const tracker = createStickyScrollTracker(48);
  tracker.syncRun('run-1');

  // Defaults to sticky=true when a lane opens and follows streaming output to the bottom.
  const first = fakeTranscript({ scrollHeight: 800, clientHeight: 400, scrollTop: 0 });
  tracker.bind('claude', first);
  assert.equal(tracker.isSticky('claude'), true);
  tracker.apply('claude', first, undefined, { follow: true });
  assert.equal(first.scrollTop, 800);

  // User scrolls up away from the bottom -> pauses auto-scroll.
  first.scrollToTop(120);
  assert.equal(tracker.isSticky('claude'), false);

  // New streaming output renders a replacement transcript -> preserves user scroll position.
  const second = fakeTranscript({ scrollHeight: 1200, clientHeight: 400, scrollTop: 0 });
  tracker.bind('claude', second);
  tracker.apply('claude', second, first.scrollTop, { follow: true });
  assert.equal(second.scrollTop, 120);
  assert.equal(tracker.isSticky('claude'), false);

  // User scrolls back within 48px of bottom -> resumes auto-scroll.
  second.scrollToTop(760);
  assert.equal(tracker.isSticky('claude'), true);

  // Next streaming delta pins back to the bottom.
  const third = fakeTranscript({ scrollHeight: 1500, clientHeight: 400, scrollTop: 0 });
  tracker.bind('claude', third);
  tracker.apply('claude', third, second.scrollTop, { follow: true });
  assert.equal(third.scrollTop, 1500);

  // Opening a new run resets sticky state to true.
  third.scrollToTop(50);
  assert.equal(tracker.isSticky('claude'), false);
  tracker.syncRun('run-2');
  assert.equal(tracker.isSticky('claude'), true);

  // Sticky auto-scroll also pins active open reasoning-content container to bottom.
  const reasoningContent = { scrollHeight: 600, scrollTop: 0 };
  const withReasoning = {
    ...fakeTranscript({ scrollHeight: 900, clientHeight: 400, scrollTop: 0 }),
    querySelectorAll(selector) {
      return selector === '.reasoning-block[open] .reasoning-content' ? [reasoningContent] : [];
    },
  };
  tracker.bind('gemini', withReasoning);
  tracker.apply('gemini', withReasoning, undefined, { follow: true });
  assert.equal(withReasoning.scrollTop, 900);
  assert.equal(reasoningContent.scrollTop, 600);
});
