import assert from 'node:assert/strict';
import test from 'node:test';
import { creativeBenchmarks } from '../src/scenarios/creative.js';
import { evaluateScenario, exampleOutput, materializeScenario } from '../src/scenarios.js';
import { exampleRun, examples } from '../src/ui/example.js';

const anchor = '2026-12-22T23:30:00.000Z';

test('creative replays use simulated fixtures for every lane and keep the illustrative answer visible', () => {
  for (const module of creativeBenchmarks) {
    const scenario = materializeScenario(module.scenario.id, anchor);
    const run = exampleRun(scenario, examples.map(model => model.id), {
      id: `replay-${module.scenario.id}`, createdAt: anchor, anchorUtc: anchor,
    });

    for (const [index, lane] of run.lanes.entries()) {
      const variant = index % 3;
      assert.equal(lane.output, exampleOutput(scenario.id, variant, scenario));
      assert.deepEqual(lane.evaluation, {
        ...module.evaluateExample(variant, scenario),
        checks: module.evaluateExample(variant, scenario).checks.map(check => ({
          ...check,
          evidence: `Simulated replay evidence. ${check.evidence}`,
        })),
      });
      assert.ok(lane.evaluation.checks.every(check => check.evidence.startsWith('Simulated replay evidence.')));
    }
  }
});

test('creative replay fixtures honour partial scopes without scoring the visible answer', () => {
  for (const module of creativeBenchmarks) {
    const partId = module.parts[1].id;
    const scenario = materializeScenario(module.scenario.id, anchor, [partId]);
    const run = exampleRun(scenario, ['opus', 'astra'], {
      id: `focused-${module.scenario.id}`, createdAt: anchor, anchorUtc: anchor,
    });

    for (const [index, lane] of run.lanes.entries()) {
      const variant = index % 3;
      const visibleEvaluation = evaluateScenario(scenario, lane.output, lane.metrics);
      const simulatedEvaluation = module.evaluateExample(variant, scenario);
      assert.deepEqual(lane.evaluation.checks.map(check => check.id), [partId]);
      assert.deepEqual(lane.evaluation.checks.map(check => check.passed), simulatedEvaluation.checks.map(check => check.passed));
      assert.equal(visibleEvaluation.score, 0);
      assert.notDeepEqual(lane.evaluation, visibleEvaluation);
    }
  }
});
