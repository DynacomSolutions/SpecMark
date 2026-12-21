import assert from 'node:assert/strict';
import { test } from 'node:test';
import { materializeScenario } from '../src/scenarios.js';
import { exampleRun, examples, reviewExample } from '../src/ui/example.js';

const anchor = '2026-12-22T23:30:00.000Z';

test('blind rubric reviews calculate a 0-100 score and median latest reviewers', () => {
  const scenario = materializeScenario('BM-04', anchor);
  const run = exampleRun(scenario, [examples[0].id], { id: 'review-test', createdAt: anchor, anchorUtc: anchor });
  const ratings = (...values) => Object.fromEntries(scenario.criteria.map(({ id }, index) => [id, values[index]]));
  const first = reviewExample(run, {
    modelId: 'opus', reviewer: 'A', reason: 'Covers the criteria.', ratings: ratings(5, 4, 5, 4), blind: true,
  });
  const second = reviewExample(first, {
    modelId: 'opus', reviewer: 'B', reason: 'Mostly complete.', ratings: ratings(3, 3, 3, 3), blind: true,
  });
  const latestA = reviewExample(second, {
    modelId: 'opus', reviewer: 'a', reason: 'Updated after reread.', ratings: ratings(4, 4, 4, 4), blind: true,
  });
  assert.equal(latestA.lanes[0].reviewedScore, 62.5);
  assert.deepEqual(latestA.lanes[0].reviewSummary, { median: 62.5, spread: 25, reviewerCount: 2 });
  assert.equal(latestA.reviews.length, 3);
});

