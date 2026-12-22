import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateScenario, exampleOutput, materializeScenario } from '../src/scenarios.js';
import { analyseGraph, criticalPathDays, percentile } from '../src/scenarios/plan-validation.js';
import { readJson } from '../src/scenarios/common.js';

test('percentile uses linear interpolation over sorted samples', () => {
  assert.equal(percentile([4, 1, 9, 2], 0.5), 3);
  assert.ok(Math.abs(percentile([1, 2, 4, 9], 0.9) - 7.5) < 1e-12);
});

test('graph analysis rejects duplicate IDs, unknown parents and cycles', () => {
  assert.match(analyseGraph([{ id: 'a', dependsOn: [] }, { id: 'a', dependsOn: [] }], ['a', 'b']).error, /one task/);
  assert.match(analyseGraph([{ id: 'a', dependsOn: ['missing'] }], ['a']).error, /Invalid dependencies/);
  assert.match(analyseGraph([{ id: 'a', dependsOn: ['b'] }, { id: 'b', dependsOn: ['a'] }], ['a', 'b']).error, /cycle/);
});

test('critical path must start at a root, end at a leaf and include every edge', () => {
  const graph = analyseGraph([
    { id: 'a', dependsOn: [] }, { id: 'b', dependsOn: ['a'] }, { id: 'c', dependsOn: ['b'] },
  ], ['a', 'b', 'c']);
  assert.equal(criticalPathDays(graph, ['b', 'c'], () => 1), null);
  assert.equal(criticalPathDays(graph, ['a', 'b'], () => 1), null);
  assert.equal(criticalPathDays(graph, ['a', 'b', 'c'], () => 1), 3);
});

test('BM-03 rejects missing estimate objects and zero duration counterexamples', () => {
  const scenario = materializeScenario('BM-03');
  const plan = readJson(exampleOutput('BM-03'));
  delete plan.tasks[0].estimates.p90;
  assert.equal(evaluateScenario(scenario, JSON.stringify(plan), {}).checks[1].passed, false);
  const zero = readJson(exampleOutput('BM-03'));
  zero.tasks[0].estimates.p50.elapsedDays = 0;
  assert.equal(evaluateScenario(scenario, JSON.stringify(zero), {}).checks[1].passed, false);
});

test('BM-05 requires explicit workspace ownership and rejects a wrong workspace', () => {
  const scenario = materializeScenario('BM-05');
  const plan = readJson(exampleOutput('BM-05'));
  assert.equal(evaluateScenario(scenario, JSON.stringify(plan), {}).checks[0].passed, true);
  plan.intervals.find(({ step }) => step === 'B').workspace = 'integration';
  assert.equal(evaluateScenario(scenario, JSON.stringify(plan), {}).checks[0].passed, false);
});
