import assert from 'node:assert/strict';
import test from 'node:test';
import { examples } from '../src/ui/example.js';
import { effortChoices, modelSetting, selectedSettings } from '../src/ui/setup.js';
import { requestBody } from '../src/ui/runs.js';

test('the setup offers only advertised named efforts, with no UltraCode option', () => {
  assert.deepEqual(effortChoices({}), []);
  assert.deepEqual(effortChoices({ efforts: [] }), []);
  assert.deepEqual(effortChoices({ efforts: ['off', 'dynamic', 'UltraCode', 'ULTRA_CODE'] }), ['off', 'dynamic']);
  const route = examples.find(model => model.steps);
  const direct = route.steps.flatMap(id => examples.find(model => model.id === id).efforts);
  assert.deepEqual(effortChoices(route), [...new Set(direct)]);
});

test('inline effort preserves advanced settings and sends overrides only for selected routes', () => {
  const initial = { byModel: { opener: { temperature: 0 }, route: { effort: 'max' } } };
  const edited = modelSetting(initial, 'opener', 'effort', 'medium');
  const scope = { id: 'test', version: 1 };
  const body = requestBody(scope, 'now', ['opener'], 'Prompt', selectedSettings(edited, ['opener']), 'ask');
  assert.deepEqual(body.settings, { byModel: { opener: { temperature: 0, effort: 'medium' } } });
  assert.deepEqual(initial.byModel.opener, { temperature: 0 });
  assert.deepEqual(modelSetting(edited, 'opener', 'effort', ''), initial);
  assert.deepEqual(selectedSettings(modelSetting(edited, 'route', 'effort', ''), ['route']), {});
  assert.deepEqual(selectedSettings(edited, ['route']), { byModel: { route: { effort: 'max' } } });
});

test('model overrides use the entire ID as an own property', () => {
  const settings = modelSetting({}, '__proto__', 'effort', 'medium');
  assert.equal(Object.getPrototypeOf(settings.byModel), Object.prototype);
  assert.equal(Object.hasOwn(settings.byModel, '__proto__'), true);
  assert.equal(selectedSettings(settings, ['__proto__']).byModel.__proto__.effort, 'medium');
});
