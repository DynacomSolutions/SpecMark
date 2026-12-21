import { evaluateScenario, exampleOutput } from '../scenarios.js';

// Illustrative records for local playback. Nothing here is a provider measurement or price.
export const examples = [
  { id: 'opus', label: 'Claude Opus 5.5', provider: 'Anthropic' },
  { id: 'astra', label: 'GPT-6 Astra', provider: 'OpenAI' },
  { id: 'helium', label: 'Gemini Helium', provider: 'Google' },
  { id: 'neon', label: 'Gemini Neon', provider: 'Google' },
  { id: 'sonnet', label: 'Claude Sonnet 5.5', provider: 'Anthropic' },
  { id: 'route', label: 'Sonnet → Opus', provider: 'Two steps', steps: ['sonnet', 'opus'] },
];

const samples = [
  { latencyMs: 5400, ttftMs: 720, inputTokens: 784, outputTokens: 610, costUsd: .0246 },
  { latencyMs: 4200, ttftMs: 570, inputTokens: 761, outputTokens: 488, costUsd: .0134 },
  { latencyMs: 3300, ttftMs: 410, inputTokens: 796, outputTokens: 302, costUsd: .0068 },
];

export function exampleRun(scenario, modelIds, { id, createdAt, anchorUtc }) {
  const time = offset => new Date(Date.parse(createdAt) + offset).toISOString();
  const events = [];
  const lanes = modelIds.map(modelId => {
    const index = examples.findIndex(model => model.id === modelId);
    const model = examples[index];
    const variant = index % samples.length;
    const metrics = { ...samples[variant] };
    const tool = 'Read scenario criteria';
    const summary = scenario.criteria[variant % scenario.criteria.length].label;
    const output = exampleOutput(scenario.id, variant, scenario);
    const evaluation = evaluateScenario(scenario, output, metrics);
    function emit(offset, type, payload) {
      events.push({ type, laneId: modelId, occurredAt: time(offset), ...payload });
    }
    emit(0, 'lane.started');
    if (model.steps) emit(60, 'agent.started', { modelId: 'sonnet', label: 'Sonnet · Draft the answer' });
    emit(120, 'tool.called', { tool, text: `${scenario.id} · ${scenario.title}\n${scenario.criteria.map(c => c.label).join('\n')}` });
    emit(240, 'tool.completed', { tool, text: `${scenario.criteria.length} criteria loaded.` });
    emit(metrics.ttftMs, 'reasoning.summary', { text: summary });
    if (model.steps) {
      emit(1200, 'agent.completed', { modelId: 'sonnet', label: 'Sonnet', output: summary });
      emit(1300, 'agent.started', { modelId: 'opus', label: 'Opus · Review the draft' });
    }
    if (modelId === 'neon') emit(1500, 'lane.retried', { text: 'The first response was interrupted. Retried once.' });
    const firstBreak = output.indexOf('\n');
    const split = firstBreak > 0 ? firstBreak : Math.ceil(output.length / 2);
    const outputModel = model.steps?.at(-1) ?? modelId;
    emit(metrics.latencyMs * .65, 'output.delta', { modelId: outputModel, text: output.slice(0, split) });
    emit(metrics.latencyMs * .9, 'output.delta', { modelId: outputModel, text: output.slice(split) });
    if (model.steps) emit(metrics.latencyMs * .95, 'agent.completed', { modelId: 'opus', label: 'Opus', output });
    emit(metrics.latencyMs, 'lane.completed');
    return {
      modelId, output, evaluation, metrics, status: 'completed',
      startedAt: createdAt, finishedAt: time(metrics.latencyMs),
    };
  });
  events.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  events.forEach((event, index) => { event.sequence = index + 1; });
  return {
    id, createdAt, anchorUtc, example: true, status: 'completed', prompt: scenario.prompt,
    scenario, models: modelIds.map(id => examples.find(model => model.id === id)), modelIds: [...modelIds], lanes, events, settings: {}, reviews: [],
    finishedAt: events.at(-1).occurredAt,
  };
}

export function replayFrame(example, elapsedMs, cancel = false) {
  const cutoff = Date.parse(example.createdAt) + elapsedMs;
  const events = example.events.filter(event => Date.parse(event.occurredAt) <= cutoff);
  const status = cancel ? 'cancelled' : 'running';
  const lanes = example.lanes.map(lane => Date.parse(lane.finishedAt) <= cutoff ? lane
    : { modelId: lane.modelId, status, output: '', metrics: {}, evaluation: null });
  if (lanes.every(lane => lane.status === 'completed')) return example;
  if (cancel) {
    for (const lane of lanes.filter(lane => lane.status === 'cancelled')) {
      events.push({
        type: 'lane.cancelled', laneId: lane.modelId, sequence: events.length + 1,
        occurredAt: new Date(cutoff).toISOString(), text: 'Replay stopped.',
      });
    }
  }
  return { ...example, status, lanes, events, finishedAt: cancel ? new Date(cutoff).toISOString() : null };
}

// A sample review never crosses the network. Only fictional example runs use this store.
const historyKey = 'specmark.example-history.v1';
export function exampleHistory() {
  try {
    const runs = JSON.parse(localStorage.getItem(historyKey) || '[]');
    return Array.isArray(runs) ? runs.filter(run => run?.example && Array.isArray(run.lanes)) : [];
  } catch {
    return [];
  }
}

export function saveExample(run) {
  if (!run.example) throw new Error('Only sample runs can be stored locally.');
  const previous = exampleHistory().filter(item => item.id !== run.id);
  localStorage.setItem(historyKey, JSON.stringify([run, ...previous]));
}

export function reviewExample(run, input) {
  const lane = run.lanes.find(item => item.modelId === input.modelId);
  const review = {
    ...input, previousScore: lane.reviewedScore ?? lane.evaluation?.score ?? null,
    occurredAt: new Date().toISOString(),
  };
  return {
    ...run, reviews: [...run.reviews, review],
    lanes: run.lanes.map(item => item === lane ? { ...item, reviewedScore: input.score } : item),
  };
}
