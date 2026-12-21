export const DIMENSION_WEIGHTS = Object.freeze({ quality: 0.45, coverage: 0.35, efficiency: 0.20 });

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

export function efficiencyScore(config, metrics, qualityGateFactor) {
  const names = [['costUsd', 'cost', config.efficiencyWeights.cost], ['latencyMs', 'latency', config.efficiencyWeights.latency], ['resourceUnits', 'resource', config.efficiencyWeights.resource]];
  const ratios = [];
  for (const [metricName, budgetName, weight] of names) {
    const actual = metricNumber(metrics, metricName);
    const budget = Number(config.budgets[budgetName]);
    if (actual === null || !(budget > 0) || !(weight > 0)) continue;
    ratios.push({ ratio: Math.min(2, actual / budget), weight });
  }
  if (!ratios.length || ratios.length !== names.filter(([, , weight]) => weight > 0).length) return null;
  const weightTotal = ratios.reduce((sum, item) => sum + item.weight, 0);
  const weightedRatio = ratios.reduce((sum, item) => sum + item.ratio * item.weight, 0) / weightTotal;
  return Math.max(0, Math.min(100, 100 * (1 - 0.5 * weightedRatio) * qualityGateFactor));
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
  const quality = assessment.quality ?? (answered.length ? (passed / checks.length) * 100 : null);
  const gateChecks = gateIds.map((id) => checks.find((check) => check.id === id));
  const gatePassed = Object.hasOwn(assessment, 'gatePassed') ? assessment.gatePassed : gateChecks.length ? (gateChecks.every((check) => check?.passed === true) ? true : gateChecks.some((check) => check?.passed === false) ? false : null) : null;
  const minimumCoverage = scenario.minimumEfficiencyCoverage ?? 100;
  const qualityGateFactor = quality === null || coverage === null ? 0
    : quality === 0 ? 0 : Math.min(1, minimumCoverage > 0 ? coverage / minimumCoverage : 1);
  const efficiency = quality === null ? null : efficiencyScore(scenario, metrics, qualityGateFactor);
  const dimensions = { quality, coverage, efficiency };
  const weighted = [
    [quality, scenario.weights.quality],
    [coverage, scenario.weights.coverage],
    [efficiency, scenario.weights.efficiency],
  ].filter(([value]) => value !== null);
  let score = quality !== null && weighted.length ? weighted.reduce((sum, [value, weight]) => sum + value * weight, 0) / weighted.reduce((sum, [, weight]) => sum + weight, 0) : null;
  if (score !== null && gatePassed === false) score = Math.min(score, scenario.gateCeiling);
  // Provisional results omit the efficiency weight. Compare gated lanes by
  // gatePassed before comparing scores, and compare like score bases.
  const scoreBasis = score === null ? 'manual' : efficiency === null ? 'quality-coverage' : 'full';
  return { score: score === null ? null : Number(score.toFixed(2)), scoreBasis, checks, dimensions, gatePassed };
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
