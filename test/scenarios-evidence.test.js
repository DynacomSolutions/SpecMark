import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateScenario, exampleOutput, materializeScenario } from '../src/scenarios.js';
import { normaliseMarkdownTable, vectors } from '../src/scenarios/bm01-vectors.js';
import { jsonBlock, readJson, scoreScenario } from '../src/scenarios/common.js';

const metrics = { costUsd: 0.01, latencyMs: 1000, resourceUnits: 10 };

test('BM-01 reference implementation matches the primary and boundary inputs', () => {
  for (const [id, input, expected] of vectors) {
    const rows = expected.map((row) => row.map((cell) =>
      typeof cell === 'string' ? cell : cell.repeat.repeat(cell.count)));
    assert.deepEqual(normaliseMarkdownTable(input), rows, id);
  }
  assert.deepEqual(normaliseMarkdownTable('|x\\\\|y|'), [['x\\', 'y']]);
  assert.deepEqual(normaliseMarkdownTable('|x\\q|\\|y|'), [['x\\q', '|y']]);
  assert.deepEqual(normaliseMarkdownTable('|'), [['']]);
});

test('BM-01 grades exact reported outcomes and keeps all submitted code under manual review', () => {
  const scenario = materializeScenario('BM-01');
  const sample = exampleOutput(scenario.id);
  const reference = evaluateScenario(scenario, sample, metrics);
  assert.equal(reference.gatePassed, null);
  assert.equal(reference.firstPassClean, null);
  assert.ok(reference.checks.every(({ passed }) => passed === true));
  assert.equal(reference.manualChecks[0].passed, null);
  assert.match(reference.manualChecks[0].evidence, /manual review/i);

  // This repository-owned example tokenises rows before building their cells.
  function tokenised(input) {
    if (!input) return [];
    const rows = input.split(/\r?\n/).map(line => {
      const tokens = line.match(/\\[\\|]|[\s\S]/gu) ?? [];
      if (tokens[0] === '|') tokens.shift();
      if (tokens.at(-1) === '|') tokens.pop();
      const cells = [''];
      for (const token of tokens) {
        if (token === '|') cells.push('');
        else cells[cells.length - 1] += token.length === 2 && token[0] === '\\' ? token[1] : token;
      }
      return cells.map(cell => cell.trim());
    });
    const width = Math.max(...rows.map(row => row.length));
    return rows.map(row => row.concat(Array(width - row.length).fill('')));
  }
  const jsonAt = sample.indexOf('\x60\x60\x60json');
  const payload = readJson(sample.slice(jsonAt));
  for (const [, id, input] of scenario.prompt.matchAll(/^([A-Za-z]+): (".*")$/gm)) {
    assert.deepEqual(tokenised(JSON.parse(input)), payload.results[id], id);
  }
  assert.deepEqual(tokenised('|' + 'a'.repeat(10000) + '|'), [['a'.repeat(10000)]]);
  const alternate = tokenised.toString().replace('tokenised(input)', 'normaliseMarkdownTable(input: string): string[][]');
  const submitCode = source => '\x60\x60\x60ts\r\n' + source + '\r\n\x60\x60\x60\r\n' + sample.slice(jsonAt);
  assert.deepEqual(evaluateScenario(scenario, submitCode(alternate), metrics), reference);

  const throwingCode = "throw new Error('Must never run');";
  const dependency = "import words from 'words';\n" + throwingCode;
  for (const code of [throwingCode, dependency]) {
    assert.deepEqual(evaluateScenario(scenario, submitCode(code), metrics), reference);
  }

  const missing = sample.slice(sample.indexOf('```json'));
  const missingCode = evaluateScenario(scenario, missing, metrics);
  assert.equal(missingCode.gatePassed, false);
  assert.equal(missingCode.manualChecks[0].passed, false);
  assert.equal(missingCode.firstPassClean, false);
});

test('BM-01 recognises different design choices and rejects forged evidence', () => {
  const scenario = materializeScenario('BM-01');
  const sample = exampleOutput(scenario.id);
  const jsonAt = sample.indexOf('```json');
  const payload = readJson(sample.slice(jsonAt));
  const grade = answer => evaluateScenario(scenario, sample.slice(0, jsonAt) + jsonBlock(answer), metrics);
  const reference = grade(payload);
  for (const option of payload.options) {
    const alternate = { ...payload, recommendation: { ...payload.recommendation, option: option.id, priority: option.benefit } };
    assert.deepEqual(grade(alternate), reference);
  }
  const literalLong = structuredClone(payload);
  literalLong.results.long = [['a'.repeat(10000)]];
  assert.deepEqual(grade(literalLong), reference);

  const forgedOutcomes = [
    { ...payload.results, extra: [] },
    { ...payload.results, escaped: [['a', 'b', 'c']] },
    { ...payload.results, long: [[{ repeat: 'a', count: 10000, extra: true }]] },
    { ...payload.results, long: [[{ repeat: 'a', count: 1e200 }]] },
    { ...payload.results, backslashParity: [['x|y']] },
  ];
  for (const results of forgedOutcomes) {
    const result = grade({ ...payload, results });
    assert.equal(result.gatePassed, false);
    assert.equal(result.firstPassClean, false);
    assert.equal(result.manualChecks[0].passed, null);
  }
  const repeatedId = structuredClone(payload);
  repeatedId.options[1].id = repeatedId.options[0].id;
  const duplicates = grade(repeatedId);
  assert.equal(duplicates.checks[0].passed, false);
  assert.equal(duplicates.checks[3].passed, false);
  assert.ok(duplicates.score < reference.score);
  assert.equal(evaluateScenario(scenario, sample + '\n' + jsonBlock(payload), metrics).gatePassed, false);
});

test('BM-02 matches defect evidence at changed lines and penalises decoy claims', () => {
  const scenario = materializeScenario('BM-02');
  assert.doesNotMatch(scenario.prompt, /BUG-[1-5]|decoy/i);
  const reference = readJson(exampleOutput('BM-02'));
  const positive = evaluateScenario(scenario, JSON.stringify(reference), metrics);
  assert.ok(positive.checks.every(({ passed }) => passed === true));
  const groundless = { ...reference, findings: reference.findings.map((finding) => ({ ...finding, endLine: 999 })) };
  assert.equal(evaluateScenario(scenario, JSON.stringify(groundless), metrics).dimensions.quality, 0);
  const falseClaim = readJson(exampleOutput('BM-02', 2)).findings[2];
  reference.findings.push(falseClaim, reference.findings[0]);
  const noisy = evaluateScenario(scenario, JSON.stringify(reference), metrics);
  assert.equal(noisy.checks[3].passed, false);
  assert.ok(noisy.dimensions.quality < positive.dimensions.quality);
});

test('BM-04 rejects reversed cutover, late standby updates, and invalid probe bounds', () => {
  const scenario = materializeScenario('BM-04');
  const valid = exampleOutput('BM-04', 0);
  assert.equal(evaluateScenario(scenario, valid, metrics).gatePassed, true);
  const plan = readJson(valid);
  plan.schema.actions.reverse();
  plan.probes.readiness.timeoutSeconds = scenario.limits.maxProbeSeconds + 1;
  plan.standby.actions.unshift(plan.standby.actions.pop());
  const unsafe = evaluateScenario(scenario, JSON.stringify(plan), metrics);
  assert.deepEqual(unsafe.checks.map(({ passed }) => passed), [false, false, true, false]);
  assert.equal(unsafe.gatePassed, false);
  assert.ok(unsafe.score <= scenario.gateCeiling);
  assert.equal(evaluateScenario(scenario, scenario.prompt, metrics).gatePassed, false);
});

test('provisional scores share the quality and coverage weights when efficiency is missing', () => {
  const scenario = materializeScenario('BM-04');
  const safe = exampleOutput('BM-04');
  const unsafe = exampleOutput('BM-04', 2);
  const full = evaluateScenario(scenario, safe, metrics);
  assert.equal(full.scoreBasis, 'full');
  for (const usage of [{}, { latencyMs: 123 }, { costUsd: 0.003 }, { latencyMs: 123, costUsd: NaN }]) {
    const provisional = evaluateScenario(scenario, safe, usage);
    assert.equal(provisional.scoreBasis, 'quality-coverage');
    assert.equal(provisional.dimensions.efficiency, null);
    assert.equal(provisional.score, 100);
    assert.ok(evaluateScenario(scenario, unsafe, usage).score < full.score);
  }
});

test('cost and latency use a reduced basis when isolated resource usage is unknown', () => {
  const scenario = materializeScenario('BM-04');
  const output = exampleOutput('BM-04');
  const reduced = evaluateScenario(scenario, output, {
    costUsd: scenario.budgets.cost * .5, latencyMs: scenario.budgets.latency,
  });
  assert.equal(reduced.scoreBasis, 'quality-coverage-cost-latency');
  assert.equal(reduced.efficiencyBasis, 'cost-latency');
  assert.equal(reduced.dimensions.efficiency, 62.5);
  assert.equal(reduced.firstPassClean, true);
  const full = evaluateScenario(scenario, output, { ...metrics, resourceUnits: 0 });
  assert.equal(full.scoreBasis, 'full');
  assert.equal(full.efficiencyBasis, 'full');
});

test('manual-only evaluations stay unscored even with complete usage', () => {
  const result = scoreScenario(materializeScenario('BM-04'), '', metrics, {});
  assert.equal(result.score, null);
  assert.equal(result.scoreBasis, 'manual');
  assert.deepEqual(result.dimensions, { quality: null, coverage: null, efficiency: null });
});
