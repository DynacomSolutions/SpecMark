import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('desktop setup layout scrolls scenario brief and model list independently while keeping actions visible', () => {
  const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const modelStyles = readFileSync(new URL('../src/ui/model-settings.css', import.meta.url), 'utf8');

  assert.match(styles, /@media\s*\(min-width:\s*50\.0625rem\)/);
  assert.match(styles, /body:has\(#setupScreen:not\(\[hidden\]\)\)[\s\S]*height:\s*100dvh;[\s\S]*overflow:\s*hidden;/);
  assert.match(styles, /\.setup-brief\s*\{[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;/);
  assert.match(styles, /\.setup-grid\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\)\s+auto;/);
  assert.match(styles, /\.setup-actions\s*\{[^}]*flex:\s*none;/);

  assert.match(modelStyles, /@media\s*\(min-width:\s*50\.0625rem\)/);
  assert.match(modelStyles, /\.setup-models\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*min-height:\s*0;[^}]*overflow:\s*hidden;/);
  assert.match(modelStyles, /#setupModelList\s*\{[^}]*flex:\s*1\s+1\s+auto;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;/);
});
