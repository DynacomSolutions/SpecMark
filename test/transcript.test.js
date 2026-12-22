import assert from 'node:assert/strict';
import test from 'node:test';
import { costText, isLaneTruncated, runSpendText, runTotals, timeline, truncationNotice, wallMs } from '../src/ui/runs.js';
import { buildLane, createStickyScrollTracker, isNearBottom, laneNavigation, updateLiveTimers } from '../src/ui/view.js';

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
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 568 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 567 }), false);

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

  // Sticky auto-scroll pins active open reasoning-content container to bottom,
  // pauses when the user scrolls up (> 32px), preserves exact scrollTop on new chunks,
  // and resumes when the user scrolls back to bottom (<= 32px).
  const reasoningTracker = createStickyScrollTracker(32);
  reasoningTracker.syncRun('run-reasoning');
  const makeReasoningTranscript = (reasoningEl, transcriptOpts = { scrollHeight: 900, clientHeight: 400, scrollTop: 500 }) => {
    const block = {
      dataset: { entry: 'reasoning-1' },
      getAttribute: name => (name === 'data-entry' ? 'reasoning-1' : null),
      querySelector: sel => (sel === '.reasoning-content' ? reasoningEl : null),
    };
    return {
      ...fakeTranscript(transcriptOpts),
      querySelectorAll(selector) {
        if (selector === '.reasoning-block[open]') return [block];
        if (selector === '.reasoning-block[open] .reasoning-content') return [reasoningEl];
        return [];
      },
    };
  };

  const rc1 = fakeTranscript({ scrollHeight: 600, clientHeight: 200, scrollTop: 0 });
  const rt1 = makeReasoningTranscript(rc1);
  reasoningTracker.bind('gemini', rt1);
  reasoningTracker.apply('gemini', rt1, undefined, { follow: true });
  assert.equal(rt1.scrollTop, 900);
  assert.equal(rc1.scrollTop, 600);
  assert.equal(reasoningTracker.isReasoningSticky('gemini', 'reasoning-1'), true);

  // User scrolls up inside reasoning-content (> 32px from bottom) while transcript stays at bottom.
  rc1.scrollToTop(140);
  assert.equal(reasoningTracker.isReasoningSticky('gemini', 'reasoning-1'), false);

  // Capture pre-update scroll state and apply new chunk -> must preserve scrollTop 140!
  const captured = reasoningTracker.capture('gemini', rt1);
  assert.equal(captured.previousReasoningScrollTops.get('reasoning-1'), 140);

  const rc2 = fakeTranscript({ scrollHeight: 950, clientHeight: 200, scrollTop: 0 });
  const rt2 = makeReasoningTranscript(rc2, { scrollHeight: 1100, clientHeight: 400, scrollTop: 0 });
  reasoningTracker.bind('gemini', rt2);
  reasoningTracker.apply('gemini', rt2, captured.previousScrollTop, {
    follow: true,
    previousReasoningScrollTops: captured.previousReasoningScrollTops,
  });
  assert.equal(rc2.scrollTop, 140, 'Scrolled-up reasoning block must NOT be yanked back to bottom');
  assert.equal(reasoningTracker.isReasoningSticky('gemini', 'reasoning-1'), false);

  // User scrolls back within <= 32px of bottom -> resumes auto-scroll on next chunk.
  rc2.scrollToTop(730);
  assert.equal(reasoningTracker.isReasoningSticky('gemini', 'reasoning-1'), true);
  const rc3 = fakeTranscript({ scrollHeight: 1200, clientHeight: 200, scrollTop: 0 });
  const rt3 = makeReasoningTranscript(rc3);
  reasoningTracker.bind('gemini', rt3);
  reasoningTracker.apply('gemini', rt3, rt2.scrollTop, {
    follow: true,
    previousReasoningScrollTops: new Map([['reasoning-1', rc2.scrollTop]]),
  });
  assert.equal(rc3.scrollTop, 1200);

  // Per-code-block sticky scroll follows streaming <pre> to bottom, pauses on manual scroll up, and preserves expanded state.
  const pre1 = fakeTranscript({ scrollHeight: 1400, clientHeight: 350, scrollTop: 0 });
  const codeBlock1 = {
    dataset: { codeIndex: '0' },
    getAttribute: name => (name === 'data-code-index' ? '0' : null),
    querySelector: sel => (sel === 'pre' ? pre1 : null),
  };
  const withCode = {
    ...fakeTranscript({ scrollHeight: 1600, clientHeight: 500, scrollTop: 0 }),
    querySelectorAll: sel => (sel === '.answer-code' ? [codeBlock1] : []),
  };
  tracker.bind('astra', withCode);
  tracker.apply('astra', withCode, undefined, { follow: true, streaming: true });
  assert.equal(pre1.scrollTop, 1400);
  assert.equal(tracker.isCodeSticky('astra', 0), true);

  // User scrolls up inside <pre> -> pauses code block auto-scroll across re-renders.
  pre1.scrollToTop(200);
  assert.equal(tracker.isCodeSticky('astra', 0), false);

  const pre2 = fakeTranscript({ scrollHeight: 2200, clientHeight: 350, scrollTop: 0 });
  const codeBlock2 = {
    dataset: { codeIndex: '0' },
    getAttribute: name => (name === 'data-code-index' ? '0' : null),
    querySelector: sel => (sel === 'pre' ? pre2 : null),
  };
  const withCode2 = {
    ...fakeTranscript({ scrollHeight: 2400, clientHeight: 500, scrollTop: 0 }),
    querySelectorAll: sel => (sel === '.answer-code' ? [codeBlock2] : []),
  };
  tracker.bind('astra', withCode2);
  tracker.apply('astra', withCode2, undefined, {
    follow: true,
    streaming: true,
    previousCodeScrollTops: new Map([[0, pre1.scrollTop]]),
  });
  assert.equal(pre2.scrollTop, 200);

  // User scrolls back near bottom -> resumes auto-scroll.
  pre2.scrollToTop(1830);
  assert.equal(tracker.isCodeSticky('astra', 0), true);

  // Expanded code block state and manual reasoning toggle persist per lane and reset on new run.
  tracker.setCodeExpanded('astra', 0, true);
  assert.equal(tracker.expandedCodes('astra').get(0), true);
  tracker.setDetailToggled('astra', 'reasoning-1', true);
  assert.equal(tracker.detailToggle('astra', 'reasoning-1'), true);
  tracker.syncRun('run-3');
  assert.equal(tracker.expandedCodes('astra').get(0), undefined);
  assert.equal(tracker.detailToggle('astra', 'reasoning-1'), undefined);
});

test('chat-feed lane renders live waiting phase, UI Arc reasoning transitions, and respects manual reasoning toggle', () => {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.childNodes = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.className = '';
      this.open = false;
      this.classList = {
        add: name => {
          const list = new Set(this.className.split(/\s+/).filter(Boolean));
          list.add(name);
          this.className = [...list].join(' ');
        },
        toggle: (name, force) => {
          const list = new Set(this.className.split(/\s+/).filter(Boolean));
          const shouldAdd = force === undefined ? !list.has(name) : Boolean(force);
          if (shouldAdd) list.add(name);
          else list.delete(name);
          this.className = [...list].join(' ');
          return shouldAdd;
        },
        contains: name => this.className.split(/\s+/).includes(name),
      };
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    click() {
      for (const fn of this.listeners.get('click') ?? []) fn();
    }
    append(...children) {
      for (const child of children.flat()) {
        if (child == null) continue;
        this.childNodes.push(child);
      }
    }
    set textContent(value) { this.childNodes = [String(value)]; }
    get textContent() { return this.childNodes.map(c => typeof c === 'string' ? c : c.textContent).join(''); }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[key] = String(value);
      }
    }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    get children() { return this.childNodes.filter(c => typeof c !== 'string'); }
    querySelectorAll(selector) {
      const matches = [];
      const visit = item => {
        if (typeof item === 'string') return;
        const ok = selector.startsWith('.')
          ? item.className.split(/\s+/).includes(selector.slice(1))
          : selector.startsWith('[')
            ? (() => {
                const attr = selector.slice(1, -1);
                const dataKey = attr.startsWith('data-')
                  ? attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
                  : null;
                return item.attributes.has(attr) || (dataKey !== null && item.dataset[dataKey] !== undefined);
              })()
            : item.tagName === selector.toUpperCase();
        if (ok) matches.push(item);
        for (const child of item.childNodes) visit(child);
      };
      visit(this);
      return matches;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  }

  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: tag => new FakeEl(tag),
    createElementNS: (_ns, tag) => new FakeEl(tag),
    createTextNode: text => String(text),
  };
  try {
    const model = { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', provider: 'Anthropic' };
    const startedAt = '2026-12-22T10:00:00.000Z';
    const now = Date.parse('2026-12-22T10:00:15.000Z');

    // 1. Connecting before provider acknowledges.
    const connectingLane = buildLane(
      { id: 'run-live', status: 'running', startedAt, events: [] },
      { modelId: 'claude-opus-5-6', status: 'running', startedAt, output: '', metrics: {} },
      model, null, null, null, false, { now },
    );
    const connectingRow = connectingLane.querySelector('.chat-status-row');
    assert.ok(connectingRow);
    assert.match(connectingRow.textContent, /Connecting to provider…/);

    // 2. Connected after usage.recorded arrives.
    const connectedLane = buildLane(
      {
        id: 'run-live',
        status: 'running',
        startedAt,
        events: [{ laneId: 'claude-opus-5-6', modelId: 'claude-opus-5-6', type: 'usage.recorded', sequence: 1, occurredAt: startedAt }],
      },
      { modelId: 'claude-opus-5-6', status: 'running', startedAt, output: '', metrics: {} },
      model, null, null, null, false, { now },
    );
    assert.match(connectedLane.querySelector('.chat-status-row').textContent, /Connected · model is thinking…/);

    // Timer updates elapsed text smoothly.
    const timerEl = connectedLane.querySelector('[data-timer-start]');
    assert.ok(timerEl);
    updateLiveTimers(connectedLane, Date.parse(startedAt) + 65_000);
    assert.equal(timerEl.textContent, '1m 05s');

    // 2b. Silent thinking heartbeat (thinking.active) shows Reasoning active… and live activity recency.
    const heartbeatAt = '2026-12-22T10:00:14.000Z';
    const heartbeatLane = buildLane(
      {
        id: 'run-live',
        status: 'running',
        startedAt,
        events: [
          { laneId: 'claude-opus-5-6', modelId: 'claude-opus-5-6', type: 'usage.recorded', sequence: 1, occurredAt: startedAt },
          { laneId: 'claude-opus-5-6', modelId: 'claude-opus-5-6', type: 'thinking.active', phase: 'thinking', sequence: 2, occurredAt: heartbeatAt },
        ],
      },
      { modelId: 'claude-opus-5-6', status: 'running', startedAt, output: '', metrics: { reasoningTokens: 420 } },
      model, null, null, null, false, { now },
    );
    const heartbeatRow = heartbeatLane.querySelector('.chat-status-row');
    assert.ok(heartbeatRow);
    assert.equal(heartbeatRow.dataset.heartbeat, 'active');
    assert.match(heartbeatRow.textContent, /Reasoning active…/);
    assert.match(heartbeatRow.textContent, /Active now/);
    assert.match(heartbeatRow.textContent, /420 tok/);
    updateLiveTimers(heartbeatLane, Date.parse(heartbeatAt) + 12_000);
    assert.match(heartbeatLane.querySelector('[data-activity-at]').textContent, /Active 12s ago/);

    // 3. Actively reasoning: auto-open, shimmer "Thinking…", clean paragraphs and live metrics.
    const thinkingStart = '2026-12-22T10:00:00.000Z';
    const thinkingEnd = '2026-12-22T10:00:42.000Z';
    const reasoningLane = buildLane(
      {
        id: 'run-live',
        status: 'running',
        startedAt: thinkingStart,
        events: [
          { laneId: 'claude-opus-5-6', modelId: 'claude-opus-5-6', type: 'reasoning.summary', sequence: 1, occurredAt: thinkingStart, text: 'Evaluating architecture...\n\nChecking edge cases.' },
        ],
      },
      { modelId: 'claude-opus-5-6', status: 'running', startedAt: thinkingStart, output: '', metrics: {} },
      model, null, null, null, false, { now },
    );
    const reasoningBlock = reasoningLane.querySelector('.reasoning-block');
    assert.ok(reasoningBlock);
    assert.equal(reasoningBlock.open, true);
    assert.match(reasoningBlock.querySelector('.reasoning-label').textContent, /Thinking…/);
    assert.equal(reasoningBlock.querySelectorAll('.event-text').length, 2);
    assert.match(reasoningBlock.querySelector('.reasoning-meta').textContent, /chars/);

    // 4. Answer starts streaming -> transitions to "Thought for 42s" and auto-collapses.
    const answeredRun = {
      id: 'run-live',
      status: 'running',
      startedAt: thinkingStart,
      events: [
        { laneId: 'claude-opus-5-6', modelId: 'claude-opus-5-6', type: 'reasoning.summary', sequence: 1, occurredAt: thinkingStart, text: 'Evaluating architecture...' },
        { laneId: 'claude-opus-5-6', modelId: 'claude-opus-5-6', type: 'reasoning.summary', sequence: 2, occurredAt: thinkingEnd, text: ' Ready.' },
        { laneId: 'claude-opus-5-6', modelId: 'claude-opus-5-6', type: 'output.delta', sequence: 3, occurredAt: thinkingEnd, text: 'Here is the plan.' },
      ],
    };
    const answeredLane = buildLane(
      answeredRun,
      { modelId: 'claude-opus-5-6', status: 'running', startedAt: thinkingStart, output: 'Here is the plan.', metrics: {} },
      model, null, null, null, false, { now: Date.parse(thinkingEnd) },
    );
    const collapsedBlock = answeredLane.querySelector('.reasoning-block');
    assert.equal(collapsedBlock.open, false);
    assert.equal(collapsedBlock.querySelector('.reasoning-label').textContent, 'Thought for 42s');
    assert.ok(answeredLane.querySelector('.chat-message'));
    const streamIndicator = answeredLane.querySelector('.chat-streaming-indicator');
    assert.ok(streamIndicator);
    assert.match(streamIndicator.textContent, /Streaming response…/);
    assert.match(streamIndicator.textContent, /17 chars · 1 line/);

    // 4b. Delayed summary arrival (Opus 5.6): lane starts at T=0, summary arrives at T=120s, output at T=394s.
    // Must stay anchored to laneStartedAt (one continuous clock: 2m 30s live -> 6m 34s completed, never jumping backward).
    const delayedStart = '2026-12-22T10:00:00.000Z';
    const delayedSummaryAt = '2026-12-22T10:02:00.000Z';
    const delayedLiveNow = Date.parse('2026-12-22T10:02:30.000Z');
    const delayedOutputAt = '2026-12-22T10:06:34.000Z';
    const delayedLiveLane = buildLane(
      {
        id: 'run-delayed',
        status: 'running',
        startedAt: delayedStart,
        events: [
          { laneId: 'claude-opus-5-6', modelId: 'claude-opus-5-6', type: 'reasoning.summary', sequence: 1, occurredAt: delayedSummaryAt, text: 'Deep reasoning summary.' },
        ],
      },
      { modelId: 'claude-opus-5-6', status: 'running', startedAt: delayedStart, output: '', metrics: {} },
      model, null, null, null, false, { now: delayedLiveNow },
    );
    const liveElapsed = delayedLiveLane.querySelector('.reasoning-elapsed');
    assert.equal(liveElapsed.textContent, '· 2m 30s');
    assert.equal(liveElapsed.dataset.timerStart, String(Date.parse(delayedStart)));

    const delayedDoneLane = buildLane(
      {
        id: 'run-delayed',
        status: 'completed',
        startedAt: delayedStart,
        events: [
          { laneId: 'claude-opus-5-6', modelId: 'claude-opus-5-6', type: 'reasoning.summary', sequence: 1, occurredAt: delayedSummaryAt, text: 'Deep reasoning summary.' },
          { laneId: 'claude-opus-5-6', modelId: 'claude-opus-5-6', type: 'output.delta', sequence: 2, occurredAt: delayedOutputAt, text: 'Final answer.' },
        ],
      },
      { modelId: 'claude-opus-5-6', status: 'completed', startedAt: delayedStart, finishedAt: delayedOutputAt, output: 'Final answer.', metrics: {} },
      model, null, null, null, false, { now: Date.parse(delayedOutputAt) },
    );
    assert.equal(delayedDoneLane.querySelector('.reasoning-label').textContent, 'Thought for 6m 34s');

    // 4c. Astra-style late summary: lane starts at T=0, summary arrives at T=44s, output at T=45s -> Thought for 45s (not 1s).
    const astraStart = '2026-12-22T10:00:00.000Z';
    const astraSummaryAt = '2026-12-22T10:00:44.000Z';
    const astraOutputAt = '2026-12-22T10:00:45.000Z';
    const astraLane = buildLane(
      {
        id: 'run-astra',
        status: 'completed',
        startedAt: astraStart,
        events: [
          { laneId: 'gpt-6.3-astra', modelId: 'gpt-6.3-astra', type: 'reasoning.summary', sequence: 1, occurredAt: astraSummaryAt, text: 'Concise summary.' },
          { laneId: 'gpt-6.3-astra', modelId: 'gpt-6.3-astra', type: 'output.delta', sequence: 2, occurredAt: astraOutputAt, text: 'Astra response.' },
        ],
      },
      { modelId: 'gpt-6.3-astra', status: 'completed', startedAt: astraStart, finishedAt: astraOutputAt, output: 'Astra response.', metrics: {} },
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', provider: 'OpenAI' },
      null, null, null, false, { now: Date.parse(astraOutputAt) },
    );
    assert.equal(astraLane.querySelector('.reasoning-label').textContent, 'Thought for 45s');

    // 5. Truncated lane (stopReason: max_tokens) renders Truncated (max_tokens) badge and warning banner, never Complete.
    const truncatedLaneData = {
      modelId: 'claude-opus-5-6',
      status: 'completed',
      stopReason: 'max_tokens',
      truncated: true,
      output: '```html\n<!doctype html><html><body><div>Cut off mid-stream',
      metrics: { outputTokens: 64000, stopReason: 'max_tokens', truncated: true, effectiveSettings: { maxTokens: 64000 } },
    };
    assert.equal(isLaneTruncated(truncatedLaneData), true);
    const notice = truncationNotice(truncatedLaneData);
    assert.equal(notice.label, 'Truncated (max_tokens)');
    assert.equal(notice.unclosedDeliverable, true);
    assert.match(notice.detail, /64,000/);

    const truncatedEl = buildLane(
      { id: 'run-trunc', status: 'completed', events: [] },
      truncatedLaneData,
      model, null, null, null, false,
    );
    assert.equal(truncatedEl.dataset.status, 'truncated');
    assert.equal(truncatedEl.dataset.truncated, 'true');
    const stateBadge = truncatedEl.querySelector('.lane-header').querySelector('.state');
    assert.ok(stateBadge);
    assert.match(stateBadge.textContent, /Truncated \(max_tokens\)/);
    assert.doesNotMatch(stateBadge.textContent, /Complete/);
    const banner = truncatedEl.querySelector('.lane-truncation-banner');
    assert.ok(banner);
    assert.match(banner.textContent, /Truncated \(max_tokens\)/);
    assert.match(banner.textContent, /64,000/);
    assert.match(banner.textContent, /HTML or SVG deliverable was cut off/);
  } finally {
    globalThis.document = prevDoc;
  }
});
