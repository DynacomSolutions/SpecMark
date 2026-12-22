export const DIMENSION_WEIGHTS = Object.freeze({ quality: 0.45, coverage: 0.35, efficiency: 0.20 });

export const MANDATORY_ENGINEERING_QA_PASS = [
  'Mandatory QA pass (required before emitting the final response).',
  'Perform a full self-QA pass before returning your answer:',
  'verify the required output format and schema (valid JSON or Markdown with zero syntax errors),',
  'check every calculation, boundary condition, line citation, and constraint against the supplied context,',
  'and confirm the response is complete and not truncated.',
].join(' ');

export function withMandatoryQaPass(prompt) {
  return `${prompt}\n\n${MANDATORY_ENGINEERING_QA_PASS}`;
}

export function cloneScenario(scenario) {
  return JSON.parse(JSON.stringify(scenario));
}

export function normaliseText(value) {
  return String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function hasAny(text, terms) {
  const value = normaliseText(text);
  return terms.some((term) => value.includes(normaliseText(term)));
}

export function metricNumber(metrics, name) {
  const value = metrics?.[name];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function measureEfficiency(config, metrics, qualityGateFactor) {
  const ratios = [
    ['costUsd', 'cost'],
    ['latencyMs', 'latency'],
    ['resourceUnits', 'resource'],
  ].map(([metricName, budgetName]) => {
    const actual = metricNumber(metrics, metricName);
    const budget = config.budgets[budgetName];
    const weight = config.efficiencyWeights[budgetName];
    return { budgetName, weight, ratio: actual === null || !(budget > 0) ? null : Math.min(2, actual / budget) };
  }).filter(({ weight }) => weight > 0);
  const missing = ratios.filter(({ ratio }) => ratio === null);
  const measured = ratios.filter(({ ratio }) => ratio !== null);
  const reduced = missing.length === 1 && missing[0].budgetName === 'resource'
    && measured.some(({ budgetName }) => budgetName === 'cost')
    && measured.some(({ budgetName }) => budgetName === 'latency');
  if (!measured.length || (missing.length && !reduced)) return { value: null, basis: null };
  const weightTotal = measured.reduce((sum, item) => sum + item.weight, 0);
  const weightedRatio = measured.reduce((sum, item) => sum + item.ratio * item.weight, 0) / weightTotal;
  return {
    value: Math.max(0, Math.min(100, 100 * (1 - 0.5 * weightedRatio) * qualityGateFactor)),
    basis: reduced ? 'cost-latency' : 'full',
  };
}

export function efficiencyScore(config, metrics, qualityGateFactor) {
  return measureEfficiency(config, metrics, qualityGateFactor).value;
}

export function evaluateChecks(scenario, outputString, checkers) {
  return scenario.criteria.map((criterion) => {
    const checker = checkers[criterion.id];
    const result = checker ? checker(outputString, scenario) : { passed: null, evidence: 'No automated check is configured.' };
    return { id: criterion.id, label: criterion.label, passed: result.passed, evidence: result.evidence, covered: result.covered ?? result.passed === true };
  });
}

export function scoreScenario(scenario, outputString, metrics, checkers, gateIds = [], assessment = {}) {
  const results = evaluateChecks(scenario, outputString, checkers);
  const checks = results.map(({ covered, ...check }) => check);
  const answered = checks.filter((check) => check.passed !== null);
  const passed = checks.filter((check) => check.passed === true).length;
  const covered = results.filter((check) => check.covered === true).length;
  const coverage = checks.length && (answered.length || covered) ? (covered / checks.length) * 100 : null;
  if (scenario.partIds) {
    const quality = answered.length ? (passed / checks.length) * 100 : null;
    const { quality: qualityWeight, coverage: coverageWeight } = scenario.weights;
    const score = quality === null ? null
      : (quality * qualityWeight + coverage * coverageWeight) / (qualityWeight + coverageWeight);
    return {
      score: score === null ? null : Number(score.toFixed(2)),
      scoreBasis: score === null ? 'manual' : 'focused',
      efficiencyBasis: null,
      checks, dimensions: { quality, coverage, efficiency: null },
      gatePassed: null, firstPassClean: null,
    };
  }
  const quality = assessment.quality ?? (answered.length ? (passed / checks.length) * 100 : null);
  const gateChecks = gateIds.map((id) => checks.find((check) => check.id === id));
  const gatePassed = Object.hasOwn(assessment, 'gatePassed') ? assessment.gatePassed : gateChecks.length ? (gateChecks.every((check) => check?.passed === true) ? true : gateChecks.some((check) => check?.passed === false) ? false : null) : null;
  const hardGateRequired = Object.hasOwn(assessment, 'gatePassed') || gateChecks.length > 0;
  const firstPassClean = gatePassed === false || checks.some(check => check.passed === false) ? false
    : checks.length && passed === checks.length && (!hardGateRequired || gatePassed === true) ? true : null;
  const minimumCoverage = scenario.minimumEfficiencyCoverage ?? 100;
  const qualityGateFactor = quality === null || coverage === null || quality === 0 || gatePassed === false ? 0
    : Math.min(1, minimumCoverage > 0 ? coverage / minimumCoverage : 1);
  const { value: efficiency, basis: efficiencyBasis } = quality === null ? { value: null, basis: null }
    : measureEfficiency(scenario, metrics, qualityGateFactor);
  const dimensions = { quality, coverage, efficiency };
  const weighted = [
    [quality, scenario.weights.quality],
    [coverage, scenario.weights.coverage],
    [efficiency, scenario.weights.efficiency],
  ].filter(([value]) => value !== null);
  let score = quality !== null && weighted.length ? weighted.reduce((sum, [value, weight]) => sum + value * weight, 0) / weighted.reduce((sum, [, weight]) => sum + weight, 0) : null;
  if (score !== null && gatePassed === false) score = Math.min(score, scenario.gateCeiling);
  const scoreBasis = score === null ? 'manual' : efficiency === null ? 'quality-coverage'
    : efficiencyBasis === 'cost-latency' ? 'quality-coverage-cost-latency' : 'full';
  return {
    score: score === null ? null : Number(score.toFixed(2)), scoreBasis, efficiencyBasis,
    checks, dimensions, gatePassed, firstPassClean,
  };
}

export function readJson(output) {
  const text = String(output ?? '').trim();
  const payload = /^\x60\x60\x60json\s*\n([\s\S]*?)\n\x60\x60\x60$/i.exec(text)?.[1] ?? text;
  try {
    const value = JSON.parse(payload);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function evidence(passed, success, failure, covered = passed === true) {
  return { passed, covered, evidence: passed === true ? success : failure };
}

export function jsonBlock(value) {
  return '\x60\x60\x60json\n' + JSON.stringify(value, null, 2) + '\n\x60\x60\x60';
}
