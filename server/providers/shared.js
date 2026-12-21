export function numberOrUndefined(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

export function normalUsage(usage, fields) {
  if (!usage || typeof usage !== 'object') return undefined;
  const { input, output, extraInput = [], extraOutput = [] } = fields;
  const sum = (base, extras) => {
    const value = numberOrUndefined(base);
    if (value === undefined) return undefined;
    return extras.reduce((total, extra) => total + (numberOrUndefined(extra) ?? 0), value);
  };
  return {
    inputTokens: sum(input, extraInput),
    outputTokens: sum(output, extraOutput),
    costUsd: numberOrUndefined(usage.cost_usd ?? usage.costUsd ?? usage.total_cost ?? usage.cost),
  };
}

export function text(value) {
  return typeof value === 'string' && value ? value : undefined;
}
