import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRunner } from '../server/runner.js';
import { createStore } from '../server/store.js';
import { exampleHistory, replayFrame, reviewExample, saveExample } from '../src/ui/example.js';

const anchorUtc = '2026-12-22T12:00:00.000Z';
const scenario = {
  id: 'creative-review-fixture',
  version: 1,
  title: 'Product page review',
  prompt: 'Write a product page for a desk lamp.',
  criteria: [{ id: 'C1', label: 'Includes a product title' }],
  reviewCriteria: [
    { id: 'R1', label: 'Clarity', description: 'Explain the main benefit.' },
    { id: 'R2', label: 'Visual hierarchy', description: 'Make important information easy to find.' },
  ],
};
const modelIds = ['writer', 'editor'];
const automated = {
  score: 61,
  gatePassed: false,
  checks: [{ id: 'C1', passed: false }],
};
const catalogue = {
  scenarios: [scenario],
  materializeScenario: () => structuredClone(scenario),
  evaluateScenario: () => structuredClone(automated),
};

const visible = {
  modelId: 'writer', reviewer: 'Alex', blind: false, ratings: { R1: 2, R2: 2 },
  notes: { R1: '  Open with the main benefit.  ' },
};
const shuffled = [
  { modelId: 'editor', reviewer: 'Sam', blind: true, ratings: { R2: 4, R1: 3 }, notes: { R2: 'Clear heading order.' } },
  { modelId: 'writer', reviewer: 'Sam', blind: true, ratings: { R2: 4, R1: 4 } },
];
const corrected = {
  modelId: 'writer', reviewer: ' alex ', blind: true, ratings: { R2: 4, R1: 5 },
  notes: { R2: 'The revised order works.' },
};

async function submitReviews(review, initial) {
  const inline = await review(initial, visible);
  assert.equal(inline.lanes[0].reviewedScore, 25);
  const otherLane = await review(inline, shuffled[0]);
  assert.equal(otherLane.lanes[0].reviewedScore, 25);
  assert.equal(otherLane.lanes[1].reviewedScore, 62.5);
  const both = await review(otherLane, shuffled[1]);
  assert.equal(both.lanes[0].reviewedScore, 50);
  return review(both, corrected);
}

function assertReviews(run) {
  const submissions = [visible, ...shuffled, corrected];
  assert.deepEqual(run.scenario.reviewCriteria, scenario.reviewCriteria);
  assert.deepEqual(run.reviews.map(({ modelId, blind, ratings }) => ({ modelId, blind, ratings })),
    submissions.map(({ modelId, blind, ratings }) => ({ modelId, blind, ratings })));
  assert.deepEqual(run.reviews.map(({ notes }) => notes), [
    { R1: 'Open with the main benefit.' }, shuffled[0].notes, undefined, corrected.notes,
  ]);
  assert.deepEqual(run.reviews.map(({ previousScore, score }) => [previousScore, score]),
    [[61, 25], [61, 62.5], [25, 75], [50, 87.5]]);
  assert.deepEqual(run.lanes[0].reviewSummary, { median: 81.25, spread: 12.5, reviewerCount: 2 });
  assert.deepEqual(run.lanes[1].reviewSummary, { median: 62.5, spread: 0, reviewerCount: 1 });
  assert.deepEqual(run.lanes.map(lane => lane.reviewedScore), [81.25, 62.5]);
  assert.deepEqual(run.lanes.map(lane => lane.evaluation), [automated, automated]);
}

const invalidReviews = [
  ['notes on an automatic criterion', { ...visible, notes: { C1: 'Wrong rubric.' } }],
  ['notes on an unknown criterion', { ...visible, notes: { R3: 'Unknown criterion.' } }],
  ['an empty note', { ...visible, notes: { R1: '   ' } }],
  ['an array of notes', { ...visible, notes: ['Out of order.'] }],
  ['a non-text note', { ...visible, notes: { R1: 5 } }],
  ['a non-boolean blind flag', { ...visible, blind: 'false' }],
  ['a missing blind flag', { modelId: visible.modelId, reviewer: visible.reviewer, ratings: visible.ratings }],
  ['an unknown field', { ...visible, unknown: true }],
  ['a blind flag without ratings', { modelId: visible.modelId, reviewer: visible.reviewer, score: 75, reason: 'Review.', blind: true }],
  ['notes without ratings', { modelId: visible.modelId, reviewer: visible.reviewer, score: 75, reason: 'Review.', notes: visible.notes }],
];

test('SQLite reopens and projects visible and shuffled creative rubric reviews from the journal', async t => {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-review-notes-'));
  const env = { SPECMARK_DB_PATH: join(dir, 'runs.sqlite') };
  const stores = [];
  t.after(async () => {
    await Promise.all(stores.map(store => store.close()));
    await rm(dir, { recursive: true });
  });
  let calls = 0;
  async function openRunner() {
    const store = await createStore(env);
    stores.push(store);
    const gateway = {
      configured: true,
      models: modelIds.map(id => ({ id, label: id, provider: 'fixture' })),
      async run({ modelId }) {
        calls++;
        return { output: `Product page by ${modelId}.`, metrics: {} };
      },
    };
    const runner = createRunner({
      store, catalogue, gateway, env: {},
      startTelemetry: async () => ({ stop: async () => ({}) }),
    });
    return { runner, store };
  }

  const { runner, store } = await openRunner();
  const { id } = await runner.create({ scenarioId: scenario.id, modelIds, anchorUtc });
  await runner.drain();
  const initial = await runner.get(id);
  assert.equal(initial.status, 'completed');
  assert.equal(calls, modelIds.length);
  for (const [label, input] of invalidReviews) {
    await assert.rejects(runner.review(id, input), { status: 400 }, label);
  }
  assert.deepEqual((await runner.get(id)).events, initial.events);
  const reviewed = await submitReviews((run, input) => runner.review(run.id, input), initial);
  assertReviews(reviewed);
  await store.close();

  const reopened = await openRunner();
  const restored = await reopened.runner.get(id);
  assertReviews(restored);
  assert.deepEqual(restored.reviews, reviewed.reviews);
  const recorded = (await reopened.store.get(id)).events.filter(event => event.type === 'review.recorded');
  assert.deepEqual(recorded, reviewed.events.filter(event => event.type === 'review.recorded'));
  for (const [index, event] of recorded.entries()) {
    const { sequence, occurredAt, laneId, blind, ratings, notes, score } = event;
    assert.deepEqual(
      { sequence, occurredAt, modelId: laneId, blind, ratings, notes, score },
      Object.fromEntries(['sequence', 'occurredAt', 'modelId', 'blind', 'ratings', 'notes', 'score']
        .map(key => [key, restored.reviews[index][key]])),
    );
    if (index) assert.ok(sequence > recorded[index - 1].sequence);
  }
  assert.equal(calls, modelIds.length);
});

test('local replay saves creative rubric scores and criterion notes in its history', async t => {
  const saved = new Map();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  });

  const finishedAt = '2026-12-22T12:00:01.000Z';
  const fixture = {
    id: 'creative-replay-fixture', example: true, status: 'completed',
    scenario, modelIds, createdAt: anchorUtc, finishedAt, events: [], reviews: [],
    lanes: modelIds.map(modelId => ({
      modelId, status: 'completed', finishedAt, output: `Product page by ${modelId}.`, evaluation: automated,
    })),
  };
  const initial = replayFrame(fixture, Date.parse(finishedAt) - Date.parse(anchorUtc));
  const reviewed = await submitReviews(reviewExample, initial);
  saveExample(reviewed);
  const [restored] = exampleHistory();
  assertReviews(restored);
  assert.deepEqual(restored.reviews, reviewed.reviews);
  for (const [label, input] of invalidReviews) {
    await t.test(label, () => assert.throws(() => reviewExample(restored, input)));
  }
  assert.deepEqual(exampleHistory().map(run => run.reviews), [reviewed.reviews]);
});
