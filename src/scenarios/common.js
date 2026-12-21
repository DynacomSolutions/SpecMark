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
  if (!ratios.length) return null;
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

export function scoreScenario(scenario, outputString, metrics, checkers, gateIds = []) {
  const checks = evaluateChecks(scenario, outputString, checkers);
  const answered = checks.filter((check) => check.passed !== null);
  const passed = checks.filter((check) => check.passed === true).length;
  const covered = checks.filter((check) => check.covered === true).length;
  const coverage = checks.length ? (covered / checks.length) * 100 : null;
  const quality = answered.length ? (passed / answered.length) * 100 : null;
  const gateChecks = gateIds.map((id) => checks.find((check) => check.id === id));
  const gatePassed = gateChecks.length ? (gateChecks.every((check) => check?.passed === true) ? true : gateChecks.some((check) => check?.passed === false) ? false : null) : null;
  const qualityGateFactor = coverage === null ? 0 : Math.max(0, Math.min(1, coverage / 100));
  const efficiency = efficiencyScore(scenario, metrics, qualityGateFactor);
  const dimensions = { quality, coverage, efficiency };
  const weighted = [
    [quality, scenario.weights.quality],
    [coverage, scenario.weights.coverage],
    [efficiency, scenario.weights.efficiency],
  ].filter(([value]) => value !== null);
  let score = weighted.length ? weighted.reduce((sum, [value, weight]) => sum + value * weight, 0) / weighted.reduce((sum, [, weight]) => sum + weight, 0) : null;
  if (score !== null && gatePassed === false) score = Math.min(score, scenario.gateCeiling);
  return { score: score === null ? null : Number(score.toFixed(2)), checks, dimensions, gatePassed };
}
