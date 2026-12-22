import test from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from '../server/gateway.js';

const question = text => JSON.stringify({ specmark_question: 1, text });
const models = [
  { id: 'draft', provider: 'Writer' },
  { id: 'review', provider: 'Reviewer' },
  { id: 'route', steps: ['draft', 'review'] },
];
const env = {
  SPECMARK_GATEWAY_URL: 'https://gateway.example/v1',
  SPECMARK_GATEWAY_KEY: 'fixture-key',
  SPECMARK_GATEWAY_KEY_UNUSED: 'other-key',
  SPECMARK_MODELS: JSON.stringify(models),
};
const encoder = new TextEncoder();
const frame = (content, usage) => 'data: ' + JSON.stringify({
  choices: [{ delta: content === undefined ? {} : { content } }], usage,
}) + '\n\n';

function sse(chunks) {
  return {
    ok: true,
    headers: new Headers({ 'content-type': 'text/event-stream' }),
    body: ReadableStream.from((async function* () {
      for await (const chunk of chunks) yield encoder.encode(chunk);
    })()),
  };
}

function response(output, cost = 0.01) {
  return sse([
    frame(output.slice(0, 9)),
    frame(output.slice(9)),
    frame(undefined, { prompt_tokens: 12, completion_tokens: 6, cost_usd: cost }),
    'data: [DONE]\n\n',
  ]);
}

function fixture(...replies) {
  const requests = [];
  const events = [];
  const gateway = createGateway(env, async (_url, { body }) => {
    const { model, messages } = JSON.parse(body);
    requests.push({ model, prompt: messages[0].content });
    const next = replies.shift();
    assert.ok(next, 'unexpected provider request');
    return typeof next === 'function' ? next() : next;
  });
  return {
    requests,
    events,
    run: options => gateway.run({ modelId: 'draft', prompt: 'Original task', onEvent: event => events.push(event), ...options }),
  };
}

test('ask mode resumes the same direct step with one safe question and its answer', async () => {
  const encoded = question('Use fixture-key or Bearer fake-secret for the example?').replace('fixture-key', '\\u0066ixture-key');
  const { run, requests, events } = fixture(response(encoded, 0.02), response('Use the mock instead.', 0.03));
  const questions = [];
  const result = await run({
    questionMode: 'ask',
    onQuestion: async details => {
      questions.push(details);
      return 'Use the mock instead of other-key.';
    },
  });
  assert.deepEqual(questions, [{ text: 'Use [REDACTED] or [REDACTED] for the example?', modelId: 'draft', step: 1 }]);
  assert.deepEqual(requests.map(item => item.model), ['draft', 'draft']);
  assert.ok(requests.every(item => item.prompt.includes('SpecMark question protocol v1 (ask mode)')));
  assert.match(requests[0].prompt, /Original task/);
  assert.match(requests[1].prompt, /Original task/);
  assert.match(requests[1].prompt, /Use the mock instead of \[REDACTED\]/);
  assert.doesNotMatch(requests[1].prompt, /fixture-key|other-key|fake-secret/);
  assert.equal(result.output, 'Use the mock instead.');
  assert.equal(events.filter(event => event.type === 'agent.started').length, 1);
  assert.equal(events.filter(event => event.type === 'agent.completed').length, 1);
  assert.equal(events.filter(event => event.type === 'output.delta').map(event => event.text).join(''), result.output);
  assert.deepEqual(result.metrics.attempts.map(({ step, attempt, outcome, costUsd }) => [step, attempt, outcome, costUsd]),
    [[1, 1, 'question', 0.02], [1, 2, 'completed', 0.03]]);
  assert.equal(result.metrics.models[0].costUsd, 0.05);
  assert.equal(result.metrics.costUsd, 0.05);
  assert.equal(result.metrics.inputTokens, 24);
});

test('staged routes forward answers to reviewers and resume the reviewer with the original draft', async () => {
  const { run, requests } = fixture(
    response(question('Which region?')), response('The draft is for Europe'),
    response(question('Which audience?')), response('Final plan for the public'),
  );
  const asked = [];
  const result = await run({
    modelId: 'route', questionMode: 'ask',
    onQuestion: async ({ modelId, step }) => {
      asked.push([modelId, step]);
      return step === 1 ? 'Europe' : 'Public';
    },
  });
  assert.deepEqual(asked, [['draft', 1], ['review', 2]]);
  assert.deepEqual(requests.map(item => item.model), ['draft', 'draft', 'review', 'review']);
  assert.ok(requests.every(item => item.prompt.includes('SpecMark question protocol v1 (ask mode)')));
  assert.match(requests[2].prompt, /Clarifications from previous steps.*\n.*"answer":"Europe"/);
  assert.match(requests[3].prompt, /Draft response:\nThe draft is for Europe/);
  assert.match(requests[3].prompt, /"answer":"Public"/);
  assert.deepEqual(result.metrics.models.map(({ id, step, costUsd }) => [id, step, costUsd]),
    [['draft', 1, 0.02], ['review', 2, 0.02]]);
  assert.equal(result.output, 'Final plan for the public');
  assert.equal(result.metrics.costUsd, 0.04);
});

test('ask and auto modes stream ordinary text and disqualified envelopes before the response ends', { timeout: 10_000 }, async () => {
  for (const questionMode of ['ask', 'auto']) {
    for (const [first, second] of [
      ['What breaks?', ' Here is the answer: nothing.'],
      ['{"specmark_question":1,', '"text":"Example?","example":true}'],
    ]) {
      const drained = Promise.withResolvers();
      const upstream = sse((async function* () {
        yield frame(first);
        if (first.startsWith('{')) yield frame(second);
        await drained.promise;
        if (!first.startsWith('{')) yield frame(second);
        yield 'data: [DONE]\n\n';
      })());
      const { run } = fixture(upstream);
      let firstDelta;
      const result = await run({
        questionMode, onQuestion: () => assert.fail('ordinary text must not ask'),
        onEvent(event) {
          if (event.type === 'output.delta' && firstDelta === undefined) {
            firstDelta = event.text;
            drained.resolve();
          }
        },
      });
      assert.equal(firstDelta, first.startsWith('{') ? first + second : first);
      assert.equal(result.output, first + second);
    }
  }
});

test('only the reserved whole envelope can pause the step', async () => {
  const envelope = question('Which region?');
  for (const answer of [
    'Sample clarification: ' + envelope,
    '~~~json\n' + envelope + '\n~~~',
    envelope + '\nHere is a useful answer.',
    '{"specmark_question":1,"text":"First?","text":"Second?"}',
    '{"specmark_question":1,"text":"Wrong escape: \\w"}',
    '{"specmark_question":1,"text":" "}',
    '{"text":"Which region?","specmark_question":1}',
  ]) {
    const { run } = fixture(response(answer));
    const result = await run({ questionMode: 'ask', onQuestion: () => assert.fail(answer) });
    assert.equal(result.output, answer);
  }
  const { run, requests } = fixture(response(envelope));
  const result = await run({ onQuestion: () => assert.fail('legacy mode should ignore the callback') });
  assert.equal(result.output, envelope);
  assert.equal(requests[0].prompt, 'Original task');
  assert.equal(result.metrics.attempts, undefined);
});

test('buffered provider responses use the same protocol', async () => {
  const buffered = value => ({
    ok: true, async json() {
      return { choices: [{ message: { content: value } }], usage: { cost_usd: 0.5 } };
    },
  });
  const { run, events } = fixture(buffered(' \n{"specmark_question":1, "text" : "Which \\"label\\"?" }\r\n'), buffered('Label A'));
  const result = await run({
    questionMode: 'ask', settings: { stream: false },
    onQuestion: async ({ text }) => {
      assert.equal(text, 'Which "label"?');
      return 'A';
    },
  });
  assert.equal(result.output, 'Label A');
  assert.equal(result.metrics.costUsd, 1);
  assert.equal(events.some(event => event.type === 'output.delta'), false);
});

test('auto resolves explicit questions without a human wait or a phantom model completion', async () => {
  const { run, requests, events } = fixture(response(question('Choose a region?')), response('Assume Europe.'));
  const result = await run({ questionMode: 'auto', onQuestion: () => assert.fail('auto mode must not ask') });
  assert.match(requests[0].prompt, /Resolve ordinary ambiguities/);
  assert.match(requests[0].prompt, /Never seek approval or credentials. Never perform external actions./);
  assert.match(requests[1].prompt, /Choose the most reasonable safe assumption yourself/);
  assert.match(requests[1].prompt, /Original task/);
  assert.deepEqual(events.filter(event => event.type === 'question.auto_resolved'), [
    { type: 'question.auto_resolved', text: 'Choose a region?', modelId: 'draft', step: 1, attempt: 1 },
  ]);
  assert.deepEqual(events.filter(event => event.type === 'agent.completed').map(event => event.output), ['Assume Europe.']);
  assert.equal(result.metrics.models.length, 1);
  assert.equal(result.metrics.costUsd, 0.02);
});

test('the operator can answer several distinct questions and human waits do not use a time budget', async t => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  function after(work, answer) {
    return () => {
      now += work;
      return response(answer);
    };
  }
  const { run, requests } = fixture(
    after(10, question('Which region?')), after(15, question('Which audience?')), after(5, 'Final answer'),
  );
  const waiting = [Promise.withResolvers(), Promise.withResolvers()];
  const slots = [Promise.withResolvers(), Promise.withResolvers()];
  let count = 0;
  const pending = run({
    questionMode: 'ask', settings: { deadlineMs: 50, timeoutMs: 35 },
    onQuestion: detail => {
      const index = count++;
      waiting[index].resolve(detail);
      return slots[index].promise;
    },
  });
  for (const [index, answer] of ['Europe', 'Public'].entries()) {
    assert.equal((await waiting[index].promise).step, 1);
    assert.equal(requests.length, index + 1);
    now += 5000;
    slots[index].resolve(answer);
  }
  const result = await pending;
  assert.equal(result.metrics.latencyMs, 30);
  assert.equal(result.metrics.models[0].latencyMs, 30);
  assert.deepEqual(result.metrics.attempts.map(attempt => attempt.effectiveSettings.timeoutMs), [35, 25, 10]);
  assert.match(requests[2].prompt, /"answer":"Europe".*"answer":"Public"/);
});

test('repeated questions stop without another human wait and retain all provider charges', async () => {
  const { run, requests, events } = fixture(response(question('Which region?'), 0.02), response(question(' WHICH   REGION.'), 0.03));
  let answered = 0;
  await assert.rejects(run({
    questionMode: 'ask', settings: { deadlineMs: 1000 },
    onQuestion: async () => { answered++; return 'Europe'; },
  }), error => {
    assert.equal(error.code, 'QUESTION_STALLED');
    assert.equal(error.metrics.costUsd, 0.05);
    assert.deepEqual(error.metrics.models, []);
    assert.equal(error.metrics.attempts.length, 2);
    return true;
  });
  assert.equal(answered, 1);
  assert.equal(requests.length, 2);
  assert.equal(events.some(event => event.type === 'agent.completed' || event.type === 'output.delta'), false);
});

test('a further question stops auto recovery and an unbounded manual step', async () => {
  for (const questionMode of ['auto', 'ask']) {
    const { run, requests } = fixture(response(question('Which region?')), response(question('Which audience?')));
    let answered = 0;
    await assert.rejects(run({ questionMode, onQuestion: async () => { answered++; return 'Europe'; } }),
      { code: 'QUESTION_STALLED' });
    assert.equal(answered, questionMode === 'ask' ? 1 : 0);
    assert.equal(requests.length, 2);
  }
});

test('reaching a recorded spend limit avoids a question wait or further provider request', async () => {
  const { run, requests } = fixture(response(question('Which region?'), 0.02));
  await assert.rejects(run({
    questionMode: 'ask', settings: { maxCostUsd: 0.02 },
    onQuestion: () => assert.fail('spend limit blocks continuation'),
  }), error => {
    assert.equal(error.code, 'BUDGET_EXCEEDED');
    assert.equal(error.metrics.knownCostUsd, 0.02);
    return true;
  });
  assert.equal(requests.length, 1);
});

test('aborting a paused question stops the lane, preserves usage and ignores a late answer', async () => {
  const { run, requests, events } = fixture(response(question('Which region?'), 0.03));
  const controller = new AbortController();
  const asking = Promise.withResolvers();
  const lateAnswer = Promise.withResolvers();
  const pending = run({
    questionMode: 'ask', signal: controller.signal,
    onQuestion: () => {
      asking.resolve();
      return lateAnswer.promise;
    },
  });
  await asking.promise;
  controller.abort();
  await assert.rejects(pending, error => {
    assert.equal(error.code, 'CANCELLED');
    assert.equal(error.metrics.knownCostUsd, 0.03);
    assert.equal(error.metrics.attempts[0].outcome, 'question');
    assert.equal(error.metrics.models.length, 0);
    return true;
  });
  lateAnswer.resolve('Too late');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1);
  assert.equal(events.some(event => event.type === 'agent.completed'), false);
});

test('a failed continuation preserves charged clarification usage and provider error metadata', async () => {
  const { run } = fixture(response(question('Which region?'), 0.02), {
    ok: false, status: 429, headers: new Headers({ 'retry-after': '1' }),
  });
  await assert.rejects(run({ questionMode: 'ask', onQuestion: async () => 'Europe' }), error => {
    assert.equal(error.metrics.knownCostUsd, 0.02);
    assert.equal(error.metrics.costUsd, null);
    assert.equal(error.metrics.failedStep.step, 1);
    assert.deepEqual(error.metrics.attempts.map(({ outcome, status, retryAfterMs }) => [outcome, status, retryAfterMs]),
      [['question', undefined, undefined], ['failed', 429, 1000]]);
    return true;
  });
});
