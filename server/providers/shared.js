export function numberOrUndefined(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

export function normalUsage(usage, fields) {
  if (!usage || typeof usage !== 'object') return undefined;
  const counts = Object.fromEntries(Object.entries(fields).flatMap(([field, value]) => {
    const tokens = numberOrUndefined(value);
    return Number.isSafeInteger(tokens) ? [[field, tokens]] : [];
  }));
  const costUsd = numberOrUndefined(usage.cost_usd ?? usage.costUsd ?? usage.total_cost ?? usage.cost);
  if (costUsd !== undefined) counts.costUsd = costUsd;
  return Object.keys(counts).length ? counts : undefined;
}

export function text(value) {
  return typeof value === 'string' && value ? value : undefined;
}

export const TRUNCATION_STOP_REASONS = new Set([
  'max_tokens',
  'max_output_tokens',
  'incomplete',
  'length',
  'MAX_TOKENS',
]);

export function isTruncationStopReason(reason) {
  return typeof reason === 'string' && TRUNCATION_STOP_REASONS.has(reason);
}
