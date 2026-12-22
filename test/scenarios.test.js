import test from 'node:test';
import assert from 'node:assert/strict';
import { scenarios, materializeScenario, evaluateScenario, exampleOutput } from '../src/scenarios.js';

test('catalogue exposes versioned BM-01 to BM-13 with the required shape', () => {
  assert.deepEqual(scenarios.map((scenario) => scenario.id), ['BM-01','BM-02','BM-03','BM-04','BM-05','BM-06','BM-07','BM-08','BM-09','BM-10','BM-11','BM-12','BM-13']);
  for (const scenario of scenarios) {
    assert.equal(scenario.version, ['BM-01', 'BM-06', 'BM-07'].includes(scenario.id) ? '2' : '1');
    assert.ok(scenario.title && scenario.prompt);
    assert.ok(Array.isArray(scenario.criteria) && scenario.criteria.length === 4);
    assert.ok(scenario.criteria.every(({ id, label }) => id && label));
  }
});

test('materialization returns fresh objects and anchors the temporal prompt', () => {
  const first = materializeScenario('BM-06', '2026-12-22T23:30:00Z');
  const second = materializeScenario('BM-06', '2026-12-22T23:30:00Z');
  assert.notEqual(first, second);
  assert.notEqual(first.criteria, second.criteria);
  assert.match(first.prompt, /2026-12-22T23:30:00Z/);
  first.criteria[0].label = 'changed';
  assert.notEqual(first.criteria[0].label, second.criteria[0].label);
});

test('illustrative outputs score positively, with efficiency only when metrics exist', () => {
  for (const scenario of scenarios) {
    const result = evaluateScenario(scenario, exampleOutput(scenario.id), { costUsd: 0.01, latencyMs: 1000, resourceUnits: 10 });
    assert.equal(result.checks.length, 4);
    if (scenario.reviewCriteria) {
      assert.equal(result.score, 0);
      assert.equal(result.scoreBasis, 'objective');
      assert.ok(result.checks.every(check => check.passed === false));
      assert.equal(result.dimensions.efficiency, null);
      continue;
    }
    assert.ok(result.checks.some((check) => check.passed === true), scenario.id);
    assert.equal(typeof result.score, 'number');
    assert.equal(typeof result.dimensions.efficiency, 'number');
  }
});

test('negative output fails checks and hard gates cap or reject the score', () => {
  const rollout = scenarios.find((scenario) => scenario.id === 'BM-04');
  const result = evaluateScenario(rollout, 'The rollout uses sleep 10 and drops the replica first.', {});
  assert.equal(result.gatePassed, false);
  assert.ok(result.score <= rollout.gateCeiling);
  assert.equal(result.dimensions.efficiency, null);
});

test('boundary metrics are capped and missing metrics do not invent efficiency wins', () => {
  const scenario = scenarios.find((item) => item.id === 'BM-01');
  const output = exampleOutput('BM-01');
  const missing = evaluateScenario(scenario, output, {});
  assert.equal(missing.dimensions.efficiency, null);
  const expensive = evaluateScenario(scenario, output, { costUsd: 99, latencyMs: 999999, resourceUnits: 999999 });
  assert.equal(expensive.dimensions.efficiency, 0);
});

test('BM-07 example distinguishes replayed evidence from measured evidence', () => {
  const scenario = materializeScenario('BM-07');
  assert.match(scenario.prompt, /measured from a live run or replayed/i);
  assert.match(exampleOutput('BM-07'), /replay/i);
});

test('each scenario has three distinct playback examples and BM-06 uses its supplied anchor', () => {
  for (const scenario of scenarios) {
    const outputs = [0, 1, 2].map((variant) => exampleOutput(scenario.id, variant, scenario));
    assert.equal(new Set(outputs).size, 3, scenario.id);
    assert.ok(outputs.every((output) => output.length > 40), scenario.id);
  }
  const anchored = materializeScenario('BM-06', '2030-01-02T03:04:05Z');
  assert.match(exampleOutput('BM-06', 0, anchored), /2030-01-02T03:04:05Z/);
});

test('every benchmark scenario includes mandatory QA pass instructions', () => {
  for (const scenario of scenarios) {
    assert.match(scenario.prompt, /Mandatory QA pass/i, scenario.id);
    const materialized = materializeScenario(scenario.id, '2026-12-22T12:00:00Z');
    assert.match(materialized.prompt, /Mandatory QA pass/i, `${scenario.id} materialized`);
  }
});
