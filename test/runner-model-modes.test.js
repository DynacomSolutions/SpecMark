import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRunner } from '../server/runner.js';
import { createStore } from '../server/store.js';
import { requestBody } from '../src/ui/runs.js';
import { modelSetting, selectedSettings } from '../src/ui/setup.js';

const scenario = {
  id: 'mode-fixture', title: 'Model mode fixture', version: 1,
  prompt: 'Write one sentence.', criteria: [{ id: 'C1', label: 'One sentence' }],
};
const anchorUtc = '2026-12-22T12:00:00.000Z';
const ultraEfforts = [
  ...['ultra', 'ULTRA', 'Ultra', 'uLtRa'].flatMap(prefix =>
    ['', '-', '_', ' ', '\t', ' _- '].map(separator => `${prefix}${separator}Code`)),
  'ULTraCODE', ' ultracode ', 'ultra\ncode',
];

const direct = [
  { id: 'writer', modes: ['fast', 'ultracode'], efforts: ['low', 'high', ...ultraEfforts],
    modeMap: { fast: { serviceTier: 'priority' }, ultracode: 'writer-ultra' } },
  { id: 'editor', modes: ['fast'], efforts: ['low'], modeMap: { fast: { speed: 'fast' } } },
  { id: 'reader', efforts: ['low'] },
];
const models = [...direct,
  // The runner must check each step even if the route advertises the mode.
  { id: 'pair', steps: ['writer', 'editor'], modes: ['fast', 'ultracode'], efforts: ['low', 'high'] },
].map(model => ({ ...model, label: model.id, provider: 'fixture' }));

async function fixture(t) {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-runner-modes-'));
  const stores = [];
  const calls = [];
  t.after(async () => {
    await Promise.all(stores.map(store => store.close()));
    await rm(dir, { recursive: true });
  });

  const gateway = {
    models, configured: true,
    async run({ modelId, settings, onEvent }) {
      calls.push({ modelId, settings: structuredClone(settings) });
      const selection = models.find(model => model.id === modelId);
      const metrics = [];
      for (const [index, id] of (selection.steps ?? [modelId]).entries()) {
        const model = models.find(item => item.id === id);
        const output = 'One sentence.';
        const requestedMode = settings.mode ?? null;
        const requestedEffort = settings.effort ?? null;
        const mapping = model.modeMap?.[settings.mode];
        const native = {
          ...(mapping?.serviceTier && { requestedServiceTier: mapping.serviceTier, responseServiceTier: 'default' }),
          ...(mapping?.speed && { requestedSpeed: mapping.speed, responseSpeed: null }),
        };
        const metric = {
          id, step: index + 1, inputTokens: 10, outputTokens: 3,
          requestedModel: id, forwardedModel: typeof mapping === 'string' ? mapping : id,
          responseModel: id, appliedMode: requestedMode, appliedEffort: requestedEffort, ...native,
          effectiveSettings: {
            requestedMode, mode: requestedMode, requestedEffort, effort: requestedEffort,
            ...(typeof mapping === 'object' && mapping), stream: true, providerOnly: 'fixture-only value',
          },
          modeMap: model.modeMap,
          providerOnly: 'fixture-only value',
        };
        await onEvent({ type: 'usage.recorded', modelId: id, ...metric });
        await onEvent({ type: 'agent.completed', modelId: id, output, metrics: metric });
        metrics.push(metric);
      }
      return { output: 'One sentence.', metrics: { models: metrics, providerOnly: 'fixture-only value' } };
    },
  };
  async function open() {
    const store = await createStore({ SPECMARK_DB_PATH: join(dir, 'runs.sqlite') });
    stores.push(store);
    return { store, runner: createRunner({
      store, gateway, env: {},
      catalogue: {
        scenarios: [scenario], materializeScenario: () => structuredClone(scenario),
        evaluateScenario: () => ({ score: 100, checks: [] }),
      },
      startTelemetry: async () => ({ stop: async () => ({}) }),
    }) };
  }
  return { ...await open(), open, calls };
}

const body = (modelIds, settings) => requestBody(scenario, anchorUtc, modelIds, scenario.prompt, settings);

test('rejects UltraCode as an effort and unsupported direct and route modes before inference', async t => {
  const { runner, calls } = await fixture(t);
  for (const effort of ultraEfforts) {
    for (const settings of [{ effort }, { byModel: { writer: { effort } } }]) {
      await assert.rejects(runner.create(body(['writer'], settings)), {
        status: 400, message: /UltraCode is a mode/,
      }, JSON.stringify(settings));
    }
  }
  for (const [modelIds, settings] of [
    [['reader'], { mode: 'fast' }],
    [['editor'], { byModel: { editor: { mode: 'ultracode' } } }],
    [['pair'], { byModel: { pair: { mode: 'ultracode' } } }],
    [['writer', 'reader'], { mode: 'fast' }],
  ]) {
    await assert.rejects(runner.create(body(modelIds, settings)), {
      status: 400, message: /mode supported by the model and every step/,
    });
  }
  for (const settings of [{ mode: null }, { byModel: { writer: { mode: 'fast path' } } }]) {
    await assert.rejects(runner.create(body(['writer'], settings)), {
      status: 400, message: /valid model mode/,
    });
  }
  for (const settings of [{ modeMap: {} }, { byModel: { writer: { requestedMode: 'fast' } } }]) {
    await assert.rejects(runner.create(body(['writer'], settings)), {
      status: 400, message: /unsupported request fields/,
    });
  }
  await runner.drain();
  assert.deepEqual(await runner.list(), { runs: [], nextCursor: null });
  assert.deepEqual(calls, []);
});

function expectedMetric(id, step, forwardedModel, mode, effort, { effectiveSettings, ...native } = {}) {
  return {
    id, step, inputTokens: 10, outputTokens: 3,
    requestedModel: id, forwardedModel, responseModel: id, appliedMode: mode, appliedEffort: effort, ...native,
    effectiveSettings: { requestedMode: mode, mode, requestedEffort: effort, effort, stream: true, ...effectiveSettings },
  };
}

test('records caller mode and effort independently from approved per-step metrics and hides mode maps', async t => {
  const { runner, calls, store, open } = await fixture(t);
  const modelIds = ['writer', 'pair', 'reader'];
  let settings = modelSetting({}, 'writer', 'mode', 'ultracode');
  settings = modelSetting(settings, 'writer', 'effort', 'high');
  settings = modelSetting(settings, 'pair', 'mode', 'fast');
  settings = modelSetting(settings, 'reader', 'effort', 'low');
  settings = selectedSettings(settings, modelIds);
  const expectedSettings = {
    byModel: {
      writer: { mode: 'ultracode', effort: 'high' },
      pair: { mode: 'fast' },
      reader: { effort: 'low' },
    },
  };
  assert.deepEqual(settings, expectedSettings);
  assert.deepEqual(runner.config.models.find(model => model.id === 'writer').modes, ['fast', 'ultracode']);
  assert.doesNotMatch(JSON.stringify(runner.config.models), /modeMap|writer-ultra|serviceTier|speed/);

  const { id } = await runner.create(body(modelIds, settings));
  await runner.drain();
  assert.deepEqual(Object.fromEntries(calls.map(call => [call.modelId, call.settings])), expectedSettings.byModel);
  assert.equal(calls.length, modelIds.length);
  await store.close();

  const reopened = await open();
  const run = await reopened.runner.get(id);
  assert.equal(run.status, 'completed');
  assert.deepEqual(run.settings, expectedSettings);
  assert.doesNotMatch(JSON.stringify(run.models), /modeMap|writer-ultra|serviceTier|speed/);
  assert.doesNotMatch(JSON.stringify(run), /modeMap|providerOnly|fixture-only value/);
  const expected = [
    [expectedMetric('writer', 1, 'writer-ultra', 'ultracode', 'high')],
    [
      expectedMetric('writer', 1, 'writer', 'fast', null, {
        requestedServiceTier: 'priority', responseServiceTier: 'default', effectiveSettings: { serviceTier: 'priority' },
      }),
      expectedMetric('editor', 2, 'editor', 'fast', null, {
        requestedSpeed: 'fast', responseSpeed: null, effectiveSettings: { speed: 'fast' },
      }),
    ],
    [expectedMetric('reader', 1, 'reader', null, 'low')],
  ];

  assert.deepEqual(run.lanes.map(lane => lane.metrics.models), expected);
  for (const [index, laneId] of modelIds.entries()) {
    const events = run.events.filter(event => event.laneId === laneId);
    assert.deepEqual(events.filter(event => event.type === 'usage.recorded')
      .map(({ type, modelId, runId, laneId, sequence, occurredAt, ...metric }) => metric), expected[index]);
    assert.deepEqual(events.filter(event => event.type === 'agent.completed').map(event => event.metrics), expected[index]);
    assert.deepEqual(events.find(event => event.type === 'lane.completed').metrics.models, expected[index]);
  }
});
