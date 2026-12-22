import { readJson, scoreScenario } from './common.js';

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function sameMembers(values, expected) {
  return Array.isArray(values)
    && values.length === expected.length
    && new Set(values).size === values.length
    && expected.every((value) => values.includes(value));
}

export function scoreStructured(scenario, output, metrics, inspect) {
  const parsed = readJson(output);
  const result = parsed ? inspect(parsed, scenario) : null;
  const checks = Object.fromEntries(scenario.criteria.map(({ id }) => [
    id, () => result?.checks?.[id] ?? check(false, 'Expected one valid JSON object.'),
  ]));
  return scoreScenario(scenario, output, metrics, checks, [], result?.assessment ?? { gatePassed: false });
}

export function check(passed, evidence) {
  return { passed: Boolean(passed), evidence };
}

export function analyseGraph(tasks, expectedIds) {
  if (!Array.isArray(tasks) || tasks.some((task) => !isObject(task))
      || !Array.isArray(expectedIds) || new Set(expectedIds).size !== expectedIds.length
      || !sameMembers(tasks.map(({ id }) => id), expectedIds)) {
    return { error: 'Expected one task for each phase ID.' };
  }

  const byId = new Map(tasks.map((task) => [task.id, task]));
  const children = new Map(expectedIds.map((id) => [id, []]));
  const remaining = new Map();
  for (const task of tasks) {
    const { id, dependsOn } = task;
    if (!Array.isArray(dependsOn) || new Set(dependsOn).size !== dependsOn.length
        || dependsOn.some((parent) => parent === id || !byId.has(parent))) {
      return { error: `Invalid dependencies for ${id}.` };
    }
    remaining.set(id, dependsOn.length);
    for (const parent of dependsOn) children.get(parent).push(id);
  }

  const order = expectedIds.filter((id) => remaining.get(id) === 0);
  const ancestors = new Map();
  for (const id of order) {
    const all = new Set();
    for (const parent of byId.get(id).dependsOn) {
      all.add(parent);
      for (const ancestor of ancestors.get(parent)) all.add(ancestor);
    }
    ancestors.set(id, all);
    for (const child of children.get(id)) {
      remaining.set(child, remaining.get(child) - 1);
      if (remaining.get(child) === 0) order.push(child);
    }
  }

  if (order.length !== expectedIds.length) return { error: 'Dependencies contain a cycle.' };
  return { byId, order, ancestors };
}

export function nearlyEqual(actual, expected) {
  return Number.isFinite(actual) && Number.isFinite(expected)
    && Math.abs(actual - expected) <= Number.EPSILON * Math.max(1, Math.abs(expected)) * 16;
}

export function criticalPathDays(graph, path, duration) {
  if (!Array.isArray(path) || path.length === 0) return null;
  if (new Set(path).size !== path.length) return null;
  const longest = new Map();
  for (const id of graph.order) {
    const days = duration(graph.byId.get(id));
    if (!Number.isFinite(days) || days <= 0) return null;
    const parents = graph.byId.get(id).dependsOn;
    longest.set(id, days + Math.max(0, ...parents.map((parent) => longest.get(parent))));
  }

  let pathDays = 0;
  for (const [index, id] of path.entries()) {
    const task = graph.byId.get(id);
    if (!task || (index > 0 && !task.dependsOn.includes(path[index - 1]))) return null;
    if (index === 0 && task.dependsOn.length > 0) return null;
    pathDays += duration(task);
  }
  const finalTask = graph.byId.get(path.at(-1));
  if (!finalTask || graph.order.some((id) => graph.byId.get(id).dependsOn.includes(finalTask.id))) return null;
  return nearlyEqual(pathDays, Math.max(...longest.values())) ? pathDays : null;
}

export function percentile(samples, probability) {
  const sorted = [...samples].sort((a, b) => a - b);
  const index = (sorted.length - 1) * probability;
  const lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

export function overlap(first, second) {
  return Math.max(0, Math.min(first.endMs, second.endMs) - Math.max(first.startMs, second.startMs));
}
