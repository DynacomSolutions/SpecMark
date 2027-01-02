import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateScenario, exampleOutput, materializeScenario, scenarios } from '../src/scenarios.js';
import { examples, exampleRun, replayFrame, reviewExample } from '../src/ui/example.js';
import { answerBlocks, apiClient, isActive, laneScore, requestBody, timeline } from '../src/ui/runs.js';

const anchor = '2026-12-22T23:30:00.000Z';

test('structured answers format JSON without changing its original token spelling or key order', () => {
  const output = ' {"9":[{},[],-0,9007199254740993],"2":"a  \\"b\\"","2":"\\u0061"}\n';
  const expected = [
    '{', '  "9": [', '    {},', '    [],', '    -0,', '    9007199254740993',
    '  ],', '  "2": "a  \\"b\\"",', '  "2": "\\u0061"', '}',
  ].join('\n');
  assert.deepEqual(answerBlocks(output), [{ kind: 'code', language: 'json', text: expected }]);
  assert.deepEqual(answerBlocks('```JSON\n{}\n```'), [{ kind: 'code', language: 'json', text: '{}' }]);
});

test('answer fences preserve source spacing and ordinary backticks in prose', () => {
  const prose = '  ## Heading\r\n\r\n- **Text** with `inline code` and <img onerror=alert(1)>.\r\n';
  const code = '  const value = "```";  \r\n```\r\n\r\n';
  const suffix = '\r\n  Remaining text  ';
  const output = prose + '````js\r\n' + code + '````\r\n' + suffix;
  assert.deepEqual(answerBlocks(output), [
    { kind: 'prose', text: prose },
    { kind: 'code', language: 'js', text: code },
    { kind: 'prose', text: suffix },
  ]);
  assert.deepEqual(answerBlocks('~~~json\n{"unfinished":\n'), [
    { kind: 'code', language: 'json', text: '{"unfinished":\n' },
  ]);
  assert.deepEqual(answerBlocks('inline ``` stays inline'), [{ kind: 'prose', text: 'inline ``` stays inline' }]);
});

test('replays use catalogue answers and distinguish simulated product evidence from direct text checks', async () => {
  for (const { id } of scenarios) {
    const scenario = materializeScenario(id, anchor);
    const run = exampleRun(scenario, examples.map(model => model.id), { id, createdAt: anchor, anchorUtc: anchor });
    assert.equal(run.example, true);
    for (const [index, lane] of run.lanes.entries()) {
      assert.equal(lane.output, await exampleOutput(id, index % 3, scenario));
      if (scenario.reviewCriteria) {
        assert.deepEqual(lane.evaluation.checks.map(check => check.id), scenario.criteria.map(item => item.id));
        assert.ok(lane.evaluation.checks.every(check => check.evidence.startsWith('Simulated replay evidence.')));
      } else {
        assert.deepEqual(lane.evaluation, await evaluateScenario(scenario, lane.output, lane.metrics));
      }
      assert.equal(laneScore(lane), lane.evaluation.score ?? null);
    }
  }
});

test('replays reveal ordered activity, preserve partial output when stopped, and apply manual scores separately', () => {
  const scenario = materializeScenario('BM-04', anchor);
  const run = exampleRun(scenario, ['opus', 'route'], { id: scenario.id, createdAt: anchor, anchorUtc: anchor });
  const running = replayFrame(run, 4_000);
  assert.equal(isActive(running), true);
  const lane = running.lanes[0];
  assert.equal(lane.evaluation, null);
  const activity = timeline(running, lane);
  assert.deepEqual(activity.map(item => item.type), [
    'lane.started', 'tool.called', 'tool.completed', 'reasoning.summary', 'output.delta',
  ]);
  assert.ok(run.lanes[0].output.startsWith(activity.at(-1).text));
  const stopped = replayFrame(run, 4_000, true);
  assert.equal(stopped.status, 'cancelled');
  assert.equal(timeline(stopped, stopped.lanes[0]).at(-1).type, 'lane.cancelled');
  assert.equal(replayFrame(run, Date.parse(run.finishedAt) - Date.parse(anchor)), run);

  const input = { modelId: 'opus', score: 0, reviewer: 'Test', reason: 'Check the evidence.' };
  const reviewed = reviewExample(run, input);
  assert.equal(laneScore(reviewed.lanes[0]), 0);
  assert.equal(reviewed.lanes[0].evaluation, run.lanes[0].evaluation);
  assert.equal(reviewed.reviews.at(-1).previousScore, laneScore(run.lanes[0]));
});

test('the transcript keeps agent responses in sequence and renders the final snapshot once', () => {
  const lane = { modelId: 'route', status: 'completed', output: 'Final answer' };
  const events = [
    { sequence: 1, type: 'agent.started', modelId: 'repeated' },
    { sequence: 2, type: 'output.delta', modelId: 'repeated', text: 'Draft answer' },
    { sequence: 3, type: 'agent.completed', modelId: 'repeated', output: 'Draft answer' },
    { sequence: 4, type: 'agent.started', modelId: 'repeated' },
    { sequence: 5, type: 'reasoning.summary', modelId: 'repeated', text: 'Review complete.' },
    { sequence: 6, type: 'output.delta', modelId: 'repeated', text: 'Final answer' },
    { sequence: 7, type: 'agent.completed', modelId: 'repeated', output: 'Final answer' },
  ].map(event => ({ ...event, laneId: lane.modelId })).reverse();
  events.unshift({ sequence: 0, laneId: 'other', type: 'output.delta', text: 'Another lane' });
  const activity = timeline({ events }, lane);
  assert.deepEqual(activity.map(item => item.sequence), [1, 3, 4, 5]);
  assert.equal(activity[1].text, 'Draft answer');
});

test('the browser sends the server contract for config, history, runs, cancellation and review', async () => {
  const requests = [];
  const api = apiClient(async (path, options) => {
    requests.push([path, options.method ?? 'GET', options.body && JSON.parse(options.body)]);
    assert.equal(options.mode, 'same-origin');
    return Response.json({ ok: true });
  });
  const scenario = materializeScenario('BM-04', anchor);
  const selected = Array.from({ length: 12 }, (_, index) => `model-${index + 1}`);
  const settings = { temperature: 0, effort: 'medium' };
  const body = requestBody(scenario, anchor, selected, scenario.prompt, settings);
  const review = { modelId: selected[0], score: 88, reviewer: 'Test', reason: 'Check the evidence.' };

  await api.session();
  await api.tailscaleSignIn();
  await api.logout();
  await api.config();
  await api.history();
  await api.history({ limit: 25, cursor: 'abc_123' });
  await api.create(body);
  await api.run('run-id');
  await api.cancel('run-id');
  await api.review('run-id', review);

  assert.deepEqual(requests, [
    ['./api/auth/session', 'GET', undefined],
    ['./api/auth/tailscale', 'POST', {}],
    ['./api/auth/logout', 'POST', {}],
    ['./api/config', 'GET', undefined],
    ['./api/runs', 'GET', undefined],
    ['./api/runs?limit=25&cursor=abc_123', 'GET', undefined],
    ['./api/runs', 'POST', {
      scenarioId: scenario.id, anchorUtc: anchor, scenarioVersion: scenario.version,
      modelIds: selected, prompt: scenario.prompt, settings,
    }],
    ['./api/runs/run-id', 'GET', undefined],
    ['./api/runs/run-id/cancel', 'POST', {}],
    ['./api/runs/run-id/reviews', 'POST', review],
  ]);
});
