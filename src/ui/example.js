import { evaluateScenario, exampleOutput } from '../scenarios.js';
import { creativeBriefs } from '../scenarios/creative-briefs.js';
import { creativeBenchmarks } from '../scenarios/creative.js';
import { effortChoices, modeChoices, modelSettings } from './setup.js';

// Illustrative records for local playback. Nothing here is a provider measurement or price.
export const examples = [
  { id: 'opus', label: 'Claude Opus 5.5', provider: 'Anthropic', efforts: ['low', 'medium', 'high', 'max'], modes: ['fast', 'ultracode'] },
  { id: 'astra', label: 'GPT-6 Astra', provider: 'OpenAI', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'], modes: ['fast'] },
  { id: 'helium', label: 'Gemini Helium', provider: 'Google', efforts: ['off', 'dynamic'] },
  { id: 'neon', label: 'Gemini Neon', provider: 'Google', efforts: ['low', 'medium', 'high'] },
  { id: 'sonnet', label: 'Claude Sonnet 5.5', provider: 'Anthropic', efforts: ['low', 'medium', 'high'], modes: ['fast'] },
  { id: 'route', label: 'Sonnet → Opus', provider: 'Two steps', steps: ['sonnet', 'opus'] },
];

for (const model of examples) {
  if (model.steps) {
    model.efforts = [...new Set(model.steps.flatMap(id => examples.find(item => item.id === id).efforts))];
  }
}

const samples = [
  { latencyMs: 5400, ttftMs: 720, inputTokens: 784, outputTokens: 610, costUsd: .0246 },
  { latencyMs: 4200, ttftMs: 570, inputTokens: 761, outputTokens: 488, costUsd: .0134 },
  { latencyMs: 3300, ttftMs: 410, inputTokens: 796, outputTokens: 302, costUsd: .0068 },
];

const creativeReplayModules = new Map(creativeBenchmarks.map(module => [module.scenario.id, module]));

function replayEvaluation(scenario, variant, output, metrics) {
  const module = creativeReplayModules.get(scenario.id);
  if (!module) return evaluateScenario(scenario, output, metrics);
  const evaluation = module.evaluateExample(variant, scenario);
  return {
    ...evaluation,
    checks: evaluation.checks.map(check => ({
      ...check,
      evidence: `Simulated replay evidence. ${check.evidence}`,
    })),
  };
}

const creativeQuestions = {
  site: [
    ['Where should the opening call to action lead?', 'Lead to the kit builder.'],
    ['Which component should the explorer show first?', 'Show the recessed camera first.'],
    ['Which kit should the builder select initially?', 'Start with the drone-only kit.'],
    ['How should the page behave when reduced motion is enabled?', 'Show the same content with immediate transitions.'],
  ],
  promo: [
    ['What should the opening lens reflect?', 'Show a lit coastal gate in the lens.'],
    ['Which move should show what the drone can do?', 'Bank low over the water after launch.'],
    ['What should the pack shot show?', 'Frame the drone, controller and goggles together.'],
    ['Where should playback start after a replay?', 'Restart from the first lens shot.'],
  ],
  cinematic: [
    ['Which landmark should establish the race direction?', 'Frame the stone arch along the racing line.'],
    ['How close should the drones fly during the chase?', 'Keep a visible gap as they bank in formation.'],
    ['Where should the camera cut during the pass?', 'Cut to the trailing pilot as both drones enter the arch.'],
    ['How should the camera settle at the finish?', 'Hold a fixed wide view after the lead drone crosses.'],
  ],
  game: [
    ['How should the course mark the next gate?', 'Light the next gate more brightly than the others.'],
    ['Which touch controls should be available in flight?', 'Give the pilot separate steering and throttle controls.'],
    ['How should a missed gate affect the run?', 'Return to the last gate.'],
    ['Should a restart keep the best valid time?', 'Keep the best time and reset the current lap.'],
  ],
  models: [
    ['Which airframe part should move separately during inspection?', 'Keep each rotor independent from its guard.'],
    ['How should the kit accessories be presented?', 'Place the controller and goggles beside the airframe at the same scale.'],
    ['Which lighting best reveals the difference between carbon and gloss?', 'Use a broad studio light with a narrow rim light.'],
    ['What state should reset restore in the viewer?', 'Reassemble the model and restore the opening camera.'],
  ],
};

function replayQuestion(scenario) {
  const brief = creativeBriefs.find(item => item.id === scenario.id);
  if (!brief) return [
    'Should I use the time already specified in this scenario?',
    'Use the time already specified in the scenario.',
  ];
  const selected = scenario.partIds?.length
    ? brief.parts.findIndex((_, index) => scenario.partIds.includes(`AC-${brief.id.slice(3)}.${index + 1}`))
    : -1;
  return creativeQuestions[brief.type][selected < 0 ? (brief.type === 'game' ? 2 : 0) : selected];
}

function sortEvents(events) {
  events.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  return events.map((event, index) => ({ ...event, sequence: index + 1 }));
}

export function exampleRun(scenario, modelIds, { id, createdAt, anchorUtc, settings = {}, questionMode }) {
  const time = offset => new Date(Date.parse(createdAt) + offset).toISOString();
  const events = [];
  const lanes = modelIds.map(modelId => {
    const index = examples.findIndex(model => model.id === modelId);
    const model = examples[index];
    const variant = index % samples.length;
    const overrides = modelSettings(settings, modelId);
    const effort = overrides.effort ?? settings.effort;
    const mode = overrides.mode;
    const effectiveSettings = {
      ...(effortChoices(model).includes(effort) && { effort, requestedEffort: effort }),
      ...(modeChoices(model).includes(mode) && { mode, requestedMode: mode }),
    };
    const metrics = { ...samples[variant], effectiveSettings };
    const tool = 'Read scenario criteria';
    const summary = scenario.criteria[variant % scenario.criteria.length].label;
    const output = exampleOutput(scenario.id, variant, scenario);
    const evaluation = replayEvaluation(scenario, variant, output, metrics);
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
  const laneId = modelIds[0];
  const clarification = laneId && questionMode && replayQuestion(scenario);
  const question = clarification && {
    id: 'sample-clarification', laneId, modelId: examples.find(model => model.id === laneId).steps?.[0] ?? laneId,
    step: 1, text: clarification[0], scope: 'main',
    askedAt: time(240), blocking: true,
  };
  if (question) {
    const { id: questionId, askedAt: occurredAt, ...fields } = question;
    events.push({ ...fields, questionId, occurredAt,
      type: questionMode === 'ask' ? 'question.asked' : 'question.auto_resolved' });
    if (questionMode === 'auto') {
      events.push({ ...fields, questionId, occurredAt, type: 'question.answered', source: 'auto',
        answer: clarification[1] });
    }
  }
  const sorted = sortEvents(events);
  const record = {
    id, createdAt, anchorUtc, example: true, status: 'completed', prompt: scenario.prompt,
    scenario: structuredClone(scenario),
    models: modelIds.map(id => examples.find(model => model.id === id)), modelIds: [...modelIds], lanes,
    events: sorted, settings: structuredClone(settings), reviews: [],
    finishedAt: sorted.at(-1).occurredAt,
  };
  if (!question) return record;
  return { ...record, questionMode, ...(questionMode === 'ask' && { demoQuestion: question }),
    ...replayTiming(record, Date.parse(record.finishedAt), lanes) };
}

export function answerExample(example, questionId, answer, elapsedMs) {
  const question = example.demoQuestion;
  const reply = answer.trim();
  const cutoff = Date.parse(example.createdAt) + elapsedMs;
  const asked = Date.parse(question?.askedAt);
  if (!question || question.id !== questionId || example.demoAnsweredAt || !reply || cutoff < asked) {
    throw new Error('This simulated question is no longer waiting for an answer.');
  }
  const shift = time => new Date(Date.parse(time) + cutoff - asked).toISOString();
  const answeredAt = new Date(cutoff).toISOString();
  const events = sortEvents([
    ...example.events.map(event => event.laneId === question.laneId && Date.parse(event.occurredAt) > asked
      ? { ...event, occurredAt: shift(event.occurredAt) } : event),
    { type: 'question.answered', questionId, occurredAt: answeredAt, laneId: question.laneId,
      modelId: question.modelId, text: question.text, scope: question.scope, step: question.step, answer: reply },
  ]);
  const lanes = example.lanes.map(lane => lane.modelId === question.laneId
    ? { ...lane, finishedAt: shift(lane.finishedAt) } : lane);
  const finishedAt = events.at(-1).occurredAt;
  const resumed = { ...example, events, lanes, finishedAt, demoAnsweredAt: answeredAt };
  return { ...resumed, ...replayTiming(resumed, Date.parse(finishedAt), lanes) };
}

function replayTiming(example, cutoff, lanes) {
  const start = Date.parse(example.createdAt);
  const question = example.demoQuestion;
  const asked = Date.parse(question?.askedAt);
  const waitsUntil = Math.min(cutoff, Date.parse(example.demoAnsweredAt ?? '') || cutoff);
  const othersEnd = Math.max(asked, ...example.lanes
    .filter(lane => lane.modelId !== question?.laneId).map(lane => Date.parse(lane.finishedAt)));
  const humanWaitMs = question ? Math.max(0, waitsUntil - othersEnd) : 0;
  const elapsedMs = Math.max(0, cutoff - start);
  return { elapsedMs, humanWaitMs, activeMs: elapsedMs - humanWaitMs, lanes: lanes.map(lane => {
    const elapsed = Math.min(cutoff, Date.parse(lane.finishedAt) || cutoff) - start;
    const waiting = lane.modelId === question?.laneId ? Math.max(0, waitsUntil - asked) : 0;
    return { ...lane, elapsedMs: elapsed, humanWaitMs: waiting, activeMs: elapsed - waiting };
  }) };
}

export function replayFrame(example, elapsedMs, cancel = false) {
  const cutoff = Date.parse(example.createdAt) + elapsedMs;
  const question = example.demoQuestion;
  const asked = Date.parse(question?.askedAt);
  const waiting = question && !example.demoAnsweredAt && cutoff >= asked;
  const events = example.events.filter(event => Date.parse(event.occurredAt) <= cutoff
    && (!waiting || event.laneId !== question.laneId || Date.parse(event.occurredAt) <= asked));
  const status = cancel ? 'cancelled' : 'running';
  const lanes = example.lanes.map(lane => Date.parse(lane.finishedAt) <= cutoff
    && !(waiting && lane.modelId === question.laneId) ? lane
    : { modelId: lane.modelId, status, startedAt: example.createdAt, output: '',
      metrics: lane.metrics?.effectiveSettings ? { effectiveSettings: lane.metrics.effectiveSettings } : {}, evaluation: null });
  if (lanes.every(lane => lane.status === 'completed')) return example;
  if (cancel) {
    for (const lane of lanes.filter(lane => lane.status === 'cancelled')) {
      events.push({
        type: 'lane.cancelled', laneId: lane.modelId, sequence: (events.at(-1)?.sequence ?? 0) + 1,
        occurredAt: new Date(cutoff).toISOString(), text: 'Replay stopped.',
      });
    }
  }
  return { ...example, status, lanes, events, finishedAt: cancel ? new Date(cutoff).toISOString() : null,
    ...(example.questionMode && replayTiming(example, cutoff, lanes)),
    ...(example.questionMode && { pendingQuestions: waiting && !cancel ? [question] : [] }) };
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
  const fields = ['modelId', 'score', 'reason', 'reviewer', 'ratings', 'blind', 'notes'];
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !fields.includes(key))) throw new Error('Unknown review field.');
  const rubric = Object.hasOwn(input, 'ratings');
  if (typeof input.reviewer !== 'string' || !input.reviewer.trim()) throw new Error('Specify a reviewer.');
  if ((!rubric || input.reason !== undefined) && (typeof input.reason !== 'string' || !input.reason.trim())) {
    throw new Error('Supply a non-empty reason.');
  }
  const lane = run.lanes.find(item => item.modelId === input.modelId);
  if (!lane) throw new Error('Unknown answer.');
  if (lane.status !== 'completed' || !lane.output?.trim() || ['queued', 'running'].includes(run.status)) {
    throw new Error('Only completed answers in a finished run can be reviewed.');
  }
  let score = input.score;
  let notes;
  if (!rubric && (Object.hasOwn(input, 'blind') || Object.hasOwn(input, 'notes'))) {
    throw new Error('Review type and criterion notes require criterion ratings.');
  }
  if (rubric) {
    const criteria = run.scenario.reviewCriteria ?? run.scenario.criteria ?? [];
    const ids = criteria.map(check => check.id);
    const ratings = input.ratings;
    const valid = (input.blind === true || (input.blind === false && run.scenario.reviewCriteria?.length))
      && !Object.hasOwn(input, 'score') && ratings && !Array.isArray(ratings)
      && Object.keys(ratings).length === ids.length && ids.length
      && ids.every(id => Object.hasOwn(ratings, id) && Number.isInteger(ratings[id]) && ratings[id] >= 1 && ratings[id] <= 5);
    if (!valid) throw new Error('Rate every criterion from 1 to 5.');
    if (input.notes !== undefined) {
      if (!input.notes || typeof input.notes !== 'object' || Array.isArray(input.notes)
        || Object.keys(input.notes).some(id => !ids.includes(id))
        || Object.values(input.notes).some(note => typeof note !== 'string' || !note.trim())) {
        throw new Error('Criterion notes must be non-empty text keyed by reviewed criterion ID.');
      }
      notes = Object.fromEntries(Object.entries(input.notes).map(([id, note]) => [id, note.trim()]));
    }
    score = ids.reduce((sum, id) => sum + ratings[id] - 1, 0) * 25 / ids.length;
  }
  if (!Number.isFinite(score) || score < 0 || score > 100) throw new Error('Enter a score from 0 to 100.');
  const review = {
    modelId: lane.modelId, reviewer: input.reviewer.trim(), score,
    ...(input.reason !== undefined && { reason: input.reason.trim() }),
    ...(rubric && { blind: input.blind, ratings: input.ratings }),
    ...(notes && Object.keys(notes).length && { notes }),
    previousScore: lane.reviewedScore ?? lane.evaluation?.score ?? null,
    occurredAt: new Date().toISOString(),
  };
  const reviews = [...(run.reviews ?? []), review];
  const byReviewer = new Map();
  for (const item of reviews) {
    if (item.modelId === lane.modelId && typeof item.blind === 'boolean' && item.ratings) {
      byReviewer.set(item.reviewer.trim().toLowerCase(), item.score);
    }
  }
  const scores = [...byReviewer.values()].filter(Number.isFinite).sort((a, b) => a - b);
  const middle = Math.floor(scores.length / 2);
  const median = scores.length ? (scores.length % 2 ? scores[middle] : (scores[middle - 1] + scores[middle]) / 2) : null;
  const summary = median == null ? null : {
    median, spread: scores.at(-1) - scores[0], reviewerCount: scores.length,
  };
  return {
    ...run, reviews,
    lanes: run.lanes.map(item => item === lane ? { ...item, reviewedScore: median ?? score, ...(summary && { reviewSummary: summary }) } : item),
  };
}
