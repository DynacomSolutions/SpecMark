import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateScenario, exampleOutput, materializeScenario } from '../src/scenarios.js';

const scenario = materializeScenario('BM-08');
const example = variant => exampleOutput(scenario.id, variant, scenario);
const evaluate = output => evaluateScenario(scenario, output, {});
const results = evaluation => evaluation.checks.map(({ passed }) => passed);

test('BM-08 scores three readable Markdown handovers and keeps manual review separate', () => {
  const outputs = [0, 1, 2].map(example);
  for (const output of outputs) {
    assert.match(output, /^## /m);
    assert.match(output, /^\| --- \| --- \| --- \|$/m);
  }
  const [correct, wrongMath, contradictory] = outputs.map(evaluate);
  assert.deepEqual(results(correct), [true, true, true, true]);
  assert.equal(correct.gatePassed, true);
  assert.equal(correct.firstPassClean, true);
  assert.equal(correct.scoreBasis, 'quality-coverage');
  assert.equal(correct.score, 100);
  assert.equal(correct.manualChecks[0].passed, null);
  assert.deepEqual(results(wrongMath), [true, false, true, true]);
  assert.deepEqual(results(contradictory), [false, true, false, false]);
  for (const failed of [wrongMath, contradictory]) {
    assert.equal(failed.gatePassed, false);
    assert.equal(failed.firstPassClean, false);
    assert.equal(failed.score, scenario.gateCeiling);
    assert.equal(failed.manualChecks[0].passed, null);
  }
});

test('BM-08 checks claims in context and accepts ordinary Markdown variants', () => {
  const variant = [
    '# Release handover',
    '1. **Decision:** Hold. There are outstanding QA checks.',
    '2. **QA:** 18 out of 24 checks have passed (75.0 percent).',
    '',
    'UTC | Owner | Action',
    '---: | :--- | ---',
    '14:20 UTC | **Release Lead** | Reassess release status',
    '14:10 | QA | Retest pending checks',
    '',
    '**Support coverage:** Not yet confirmed.',
  ].join('\r\n');
  assert.deepEqual(results(evaluate(variant)), [true, true, true, true]);
  const terms = 'HOLD GO 18/24 75% QA 14:10 Release Lead 14:20 retest reassess unconfirmed';
  assert.deepEqual(results(evaluate(terms)), [false, false, false, false]);
  const quoted = example(0).split('\n').map(line => '> ' + line).join('\n');
  const fenced = '`'.repeat(3) + 'markdown\n' + example(0) + '\n' + '`'.repeat(3);
  assert.deepEqual(results(evaluate(quoted)), [false, false, false, false]);
  assert.deepEqual(results(evaluate(fenced)), [false, false, false, false]);
});

test('BM-08 rejects incorrect facts even alongside matching evidence', () => {
  const good = example(0);
  const mutations = [
    [good.replace('HOLD.', 'GO.'), 0],
    [good.replace('HOLD.', 'HOLD/GO.'), 0],
    [good + '\n\nDecision: GO.', 0],
    [good + '\n\nRelease now.', 0],
    [good.replace('18/24', '19/24'), 1],
    [good.replace('18/24', '18/24.5'), 1],
    [good.replace('75%', '-75%'), 1],
    [good + '\n\nQA: 18/24 passed (80%).', 1],
    [good + '\n\nAll QA checks have passed.', 1],
    [good.replace('| QA | 14:10 |', '| Release Lead | 14:10 |'), 2],
    [good.replace('| QA | 14:10 |', '| QA | 14:10 |\n| Retest pending checks | QA | 14:20 |'), 2],
    [good + '\n\nSupport coverage: Confirmed.', 3],
  ];
  for (const [output, failedIndex] of mutations) {
    const expected = [true, true, true, true];
    expected[failedIndex] = false;
    assert.deepEqual(results(evaluate(output)), expected, output);
  }
});
