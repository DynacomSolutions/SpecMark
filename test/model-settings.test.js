import assert from 'node:assert/strict';
import test from 'node:test';
import { materializeScenario } from '../src/scenarios.js';
import { exampleRun, replayFrame } from '../src/ui/example.js';
import { requestBody, settingsFrom } from '../src/ui/runs.js';
import { modeChoices, modeLabel, modelSetting, reasoningComparison, selectedSettings } from '../src/ui/setup.js';

test('mode options come from the model catalogue and display readable labels', () => {
  assert.deepEqual(modeChoices({ id: 'opus' }), []);
  assert.deepEqual(modeChoices({ id: 'astra', modes: ['fast'] }), ['fast']);
  assert.deepEqual(modeChoices({ id: 'route', modes: ['ultracode', 'ultrafast', 'custom'] }).map(modeLabel), ['UltraCode', 'Ultra-Fast', 'custom']);
  assert.equal(modeLabel('fast'), 'Fast');
});

test('model edits preserve the other settings and omit the default mode', () => {
  const fields = new FormData();
  fields.set('mode', 'ultracode');
  fields.set('effort', 'high');
  fields.set('maxCostUsd', '0');
  const configured = settingsFrom(fields);
  assert.deepEqual(configured, { mode: 'ultracode', effort: 'high', maxCostUsd: 0 });
  let settings = { byModel: { first: configured, second: { mode: 'fast' } } };
  settings = modelSetting(settings, 'first', 'effort', 'medium');
  settings = modelSetting(settings, 'first', 'maxCostUsd', 0);
  assert.deepEqual(settings.byModel.first, { mode: 'ultracode', effort: 'medium', maxCostUsd: 0 });
  const body = requestBody({ id: 'test', version: 1 }, 'now', ['first'], '', selectedSettings(settings, ['first']));
  assert.deepEqual(body.settings.byModel, { first: settings.byModel.first });
  fields.set('mode', '');
  assert.equal(Object.hasOwn(settingsFrom(fields), 'mode'), false);
  settings = modelSetting(settings, 'first', 'mode', '');
  assert.deepEqual(settings.byModel, { first: { effort: 'medium', maxCostUsd: 0 }, second: { mode: 'fast' } });
});

test('reasoning comparison flags different explicit levels and finds only common supported levels', () => {
  const models = [
    { id: 'first', efforts: ['low', 'high'] },
    { id: 'second', efforts: ['low', 'medium'] },
    { id: 'route', steps: ['first', 'second'], efforts: ['low', 'medium', 'high'] },
  ];
  const settings = { byModel: { first: { effort: 'high' }, second: { effort: 'low' }, route: { effort: 'high' } } };
  const comparison = reasoningComparison(models, ['first', 'second', 'route'], settings);
  assert.equal(comparison.mixed, true);
  assert.equal(comparison.unconfirmed, true);
  assert.deepEqual(comparison.common, ['low']);
  assert.deepEqual(comparison.states.get('route'), { status: 'Partial route support' });
  const matched = reasoningComparison(models, ['first', 'second', 'route'], { effort: 'low' });
  assert.equal(matched.mixed, false);
  assert.equal(matched.unconfirmed, false);
  assert.deepEqual(matched.states.get('route'), { level: 'low' });
});

test('default, dynamic, fixed and unknown reasoning do not create a mismatch', () => {
  const models = [
    { id: 'default', efforts: ['high'] },
    { id: 'dynamic', efforts: ['dynamic'] },
    { id: 'fixed', efforts: [] },
    { id: 'unknown', efforts: ['low'] },
  ];
  const settings = { byModel: { dynamic: { effort: 'dynamic' }, unknown: { effort: 'high' } } };
  const comparison = reasoningComparison(models, models.map(model => model.id), settings);
  assert.equal(comparison.mixed, false);
  assert.equal(comparison.unconfirmed, true);
  assert.deepEqual(comparison.common, []);
  assert.deepEqual([...comparison.states.values()].map(state => state.status),
    ['Provider default', 'Dynamic reasoning', 'No advertised reasoning control', 'Unknown reasoning level']);
});

test('replay keeps each lane’s recorded mode and effort through partial and cancelled frames', () => {
  const anchor = '2026-12-22T23:30:00.000Z';
  const run = exampleRun(materializeScenario('BM-04', anchor), ['opus', 'astra', 'helium'], {
    id: 'mode-replay', createdAt: anchor, anchorUtc: anchor,
    settings: { byModel: { opus: { mode: 'ultracode', effort: 'high' }, astra: { mode: 'fast' } } },
  });
  for (const snapshot of [run, replayFrame(run, 0), replayFrame(run, 500, true)]) {
    const settings = snapshot.lanes.map(lane => lane.metrics.effectiveSettings);
    assert.deepEqual(settings, [
      { mode: 'ultracode', requestedMode: 'ultracode', effort: 'high', requestedEffort: 'high' },
      { mode: 'fast', requestedMode: 'fast' },
      {},
    ]);
    assert.equal(Object.hasOwn(snapshot.lanes[0].metrics, 'appliedMode'), false);
  }
});
