import assert from 'node:assert/strict';
import { test } from 'node:test';
import { materializeScenario } from '../src/scenarios.js';
import { answerExample, exampleRun, replayFrame } from '../src/ui/example.js';
import { answerDraft, pendingQuestions, questionContext, submitAnswer, timingText, waitingForLane, waitingForRun, workStatus } from '../src/ui/questions.js';
import { apiClient, requestBody, timeline } from '../src/ui/runs.js';

const question = {
  id: 'question-1', laneId: 'route', modelId: 'child-model', step: 2,
  text: 'Which configured date should I use?', scope: 'lane', blocking: true,
};

test('only active lanes with a pending blocking question wait for the operator', () => {
  const lane = { id: 'route', modelId: 'parent', status: 'running' };
  const other = { modelId: 'child-model', status: 'running' };
  const run = { status: 'running', lanes: [lane, other], pendingQuestions: [question] };
  assert.equal(waitingForLane(run, lane), true);
  assert.equal(waitingForLane(run, other), false);
  assert.equal(waitingForRun(run), false);
  assert.match(workStatus(run), /another lane waited/);
  assert.equal(waitingForLane(run, { ...lane, status: 'completed' }), false);
  assert.equal(waitingForLane({ ...run, status: 'cancelled' }, lane), false);
  assert.equal(waitingForLane({ ...run, pendingQuestions: [] }, lane), false);
  assert.equal(waitingForLane({ ...run, pendingQuestions: [{ blocking: true }] }, other), false);
  assert.equal(waitingForLane({ ...run, pendingQuestions: [{ ...question, blocking: false }] }, lane), false);
  const both = { ...run, pendingQuestions: [question, { ...question, id: 'q2', laneId: other.modelId }] };
  assert.equal(waitingForRun(both), true);
  assert.match(workStatus(both), /Whole run stalled/);
});

test('run creation sends the selected question mode outside model settings', () => {
  const scenario = { id: 'test', version: 1 };
  const settings = { temperature: 0 };
  for (const mode of ['auto', 'ask']) {
    const body = requestBody(scenario, 'now', ['model'], 'Prompt', settings, mode);
    assert.equal(body.questionMode, mode);
    assert.deepEqual(body.settings, settings);
  }
});

test('answer requests send only the question ID and answer to the same-origin run endpoint', async () => {
  const api = apiClient(async (path, options) => {
    assert.equal(path, './api/runs/run%2Fid/answers');
    assert.equal(options.method, 'POST');
    assert.equal(options.mode, 'same-origin');
    assert.deepEqual(JSON.parse(options.body), { questionId: question.id, answer: 'Use the configured date.' });
    return Response.json({ id: 'run/id', pendingQuestions: [] });
  });
  assert.equal((await api.answer('run/id', question.id, 'Use the configured date.')).id, 'run/id');
});

test('the asking route shows one question in order with a fallback for missing journal entries', () => {
  const asked = { type: 'question.asked', sequence: 1, laneId: question.laneId,
    modelId: question.modelId, questionId: question.id, text: question.text, scope: question.scope, step: 2,
    blocking: true, runBlocked: true };
  const output = { type: 'output.delta', sequence: 2, laneId: question.laneId, text: 'Partial response' };
  const run = { status: 'running', pendingQuestions: [question], events: [output, asked] };
  const lane = { modelId: question.laneId, status: 'running' };
  const [entry, partial] = timeline(run, lane);
  assert.deepEqual(entry.question, question);
  assert.equal(entry.runBlocked, true);
  assert.equal(partial.text, 'Partial response');
  assert.deepEqual(timeline(run, { modelId: 'other' }), []);
  assert.deepEqual(timeline({ ...run, events: [] }, lane)[0].question, question);

  const answered = { type: 'question.answered', sequence: 3, laneId: question.laneId,
    questionId: question.id, answer: 'Use the configured date.', source: 'auto' };
  const finished = { ...run, status: 'cancelled', events: [asked, output, answered] };
  assert.deepEqual(pendingQuestions(finished), []);
  const transcript = timeline(finished, lane);
  assert.equal(transcript[0].question, undefined);
  assert.equal(transcript[0].scope, 'lane');
  assert.equal(transcript[0].step, 2);
  assert.equal(transcript[0].blocking, true);
  assert.equal(transcript[0].runBlocked, true);
  assert.equal(transcript[2].title, 'Automatic answer');
  assert.equal(transcript[2].text, answered.answer);
});

test('scope and timing describe the user wait separately from active work', () => {
  assert.equal(questionContext(question), 'This lane · Step 2 · Waiting for an answer');
  assert.equal(timingText({ activeMs: 250, humanWaitMs: 1800 }), 'Active 250 ms · User wait 1.8 s');
  assert.equal(timingText({ activeMs: 0, humanWaitMs: 0 }), 'Active 0 ms · User wait 0 ms');
  assert.equal(timingText({}), '');
});

test('answer drafts reject blanks and repeats and keep rejected replies editable', async () => {
  const draft = answerDraft();
  draft.text = '  ';
  assert.equal(await submitAnswer(draft, () => assert.fail('blank answer sent')), false);
  draft.text = '  Use the configured date.  ';
  await submitAnswer(draft, async () => { throw new Error('Connection interrupted.'); });
  assert.equal(draft.text, '  Use the configured date.  ');
  assert.equal(draft.error, 'Connection interrupted.');
  const { promise, resolve } = Promise.withResolvers();
  const send = submitAnswer(draft, answer => {
    assert.equal(answer, 'Use the configured date.');
    return promise;
  });
  assert.equal(await submitAnswer(draft, () => assert.fail('concurrent answer sent')), false);
  resolve();
  assert.equal(await send, true);
  assert.equal(draft.text, '');
  assert.equal(draft.error, '');
  assert.equal(await submitAnswer(draft, () => assert.fail('repeat answer sent')), false);
});

test('ask replay pauses the asking lane, resumes locally, and measures a whole-run wait only after other lanes finish', () => {
  const createdAt = '2026-12-22T23:30:00.000Z';
  const scenario = materializeScenario('BM-04', createdAt);
  const record = exampleRun(scenario, ['opus', 'astra'], {
    id: 'ask-replay', createdAt, anchorUtc: createdAt, questionMode: 'ask',
  });
  const early = replayFrame(record, 1000);
  const [pending] = pendingQuestions(early);
  assert.equal(pending.laneId, 'opus');
  assert.equal(early.lanes[0].humanWaitMs, 760);
  assert.equal(early.lanes[0].activeMs, 240);
  assert.equal(early.humanWaitMs, 0);
  assert.equal(waitingForRun(early), false);

  const late = replayFrame(record, 5000);
  assert.equal(late.lanes[1].status, 'completed');
  assert.equal(late.lanes[0].status, 'running');
  assert.equal(late.humanWaitMs, 800);
  assert.equal(waitingForRun(late), true);
  assert.equal(late.events.some(event => event.laneId === 'opus' && event.type === 'output.delta'), false);
  assert.deepEqual(pendingQuestions(replayFrame(record, 5000, true)), []);
  assert.throws(() => answerExample(record, pending.id, ' ', 5000), /no longer waiting/);

  const resumed = answerExample(JSON.parse(JSON.stringify(record)), pending.id, 'Use the scenario time.', 5000);
  const after = replayFrame(resumed, 5000);
  assert.deepEqual(pendingQuestions(after), []);
  assert.equal(after.events.find(event => event.type === 'question.answered').answer, 'Use the scenario time.');
  assert.equal(waitingForRun(after), false);
  assert.throws(() => answerExample(resumed, pending.id, 'Second reply.', 5000), /no longer waiting/);
  const final = replayFrame(resumed, 15_000);
  assert.equal(final.status, 'completed');
  assert.equal(final.lanes[0].activeMs, 5400);
  assert.equal(final.lanes[0].humanWaitMs, 4760);
  assert.equal(final.activeMs + final.humanWaitMs, final.elapsedMs);
});

test('auto replay records its simulated choice and finishes without a pending answer', () => {
  const createdAt = '2026-12-22T23:30:00.000Z';
  const scenario = materializeScenario('BM-04', createdAt);
  const record = exampleRun(scenario, ['opus'], {
    id: 'auto-replay', createdAt, anchorUtc: createdAt, questionMode: 'auto',
  });
  const frame = replayFrame(record, 1000);
  assert.deepEqual(pendingQuestions(frame), []);
  const entries = timeline(frame, frame.lanes[0]).filter(item => item.type.startsWith('question.'));
  assert.deepEqual(entries.map(item => item.type), ['question.auto_resolved', 'question.answered']);
  assert.equal(entries[1].title, 'Automatic answer');
  assert.equal(replayFrame(record, 5500).status, 'completed');
  assert.equal(record.humanWaitMs, 0);
});
