import assert from 'node:assert/strict';
import test from 'node:test';
import { creativeBenchmarks } from '../src/scenarios/creative.js';
import { checkCreativeProduct, extractCreativeData } from '../src/scenarios/creative-checks.js';
import { evaluateScenario, exampleOutput, materializeScenario } from '../src/scenarios.js';

const modules = new Map(creativeBenchmarks.map(module => [module.scenario.id, module]));

function withProductData(fixture, update) {
  const match = /(<script id="specmark-product" type="application\/json">)([\s\S]*?)(<\/script>)/.exec(fixture);
  const data = JSON.parse(match[2]);
  update(data);
  return fixture.replace(match[0], `${match[1]}${JSON.stringify(data)}${match[3]}`);
}

test('objective fixtures pass every creative product without executing submitted code', () => {
  for (const module of creativeBenchmarks) {
    const evaluation = module.evaluateExample(0);
    assert.equal(evaluation.score, 100, module.scenario.id);
    assert.ok(evaluation.checks.every(check => check.passed === true), module.scenario.id);
    const hostile = module.fixtureFor(0).replace('</body>', '<script>throw new Error("must not run")</script></body>');
    assert.equal(module.evaluate(hostile, {}, module.scenario).score, 100, module.scenario.id);
  }
});

test('visible concepts are not treated as product evidence', () => {
  for (const module of creativeBenchmarks) {
    const result = evaluateScenario(module.scenario, exampleOutput(module.scenario.id), {});
    assert.equal(result.score, 0, module.scenario.id);
    assert.ok(result.checks.every(check => check.passed === false), module.scenario.id);
  }
});

test('strict application/json is required and malformed products score zero', () => {
  const module = modules.get('BM-09');
  const fixture = module.fixtureFor();
  assert.equal(module.evaluate(fixture + '\n```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>\n```', {}, module.scenario).score, 100);
  assert.equal(module.evaluate(fixture.replace('id="specmark-product"', 'id="other"'), {}, module.scenario).score, 0);
  assert.equal(module.evaluate(fixture.replace('{"product"', '{bad'), {}, module.scenario).score, 0);
  assert.equal(module.evaluate('```html\n<html><body><script type="application/json">{"product":{"name":"Kestrel R1"}}</script></body></html>\n```', {}, module.scenario).score, 0);
  assert.equal(extractCreativeData(fixture).data.product.name, 'Kestrel R1');
});

test('focused creative runs retain only selected checks and score selected evidence', () => {
  for (const module of creativeBenchmarks) {
    const id = module.scenario.id;
    const part = module.parts[1].id;
    const scenario = materializeScenario(id, '2026-12-22T00:00:00.000Z', [part]);
    const result = evaluateScenario(scenario, module.fixtureFor(0), {});
    assert.deepEqual(result.checks.map(check => check.id), [part]);
    assert.equal(result.score, 100);
    assert.equal(result.scoreBasis, 'objective');
    assert.equal(result.gatePassed, null);
    assert.equal(result.firstPassClean, null);
  }
});

test('creative checks reject genuine broken outcomes instead of pass flags', () => {
  const site = modules.get('BM-09');
  const siteBad = site.fixtureFor().replace('"confirmation":"flight-kit"', '"confirmation":"drone"');
  assert.equal(checkCreativeProduct('site', siteBad)['AC-09.3'].passed, false);

  const film = modules.get('BM-10');
  const filmBad = film.fixtureFor().replace('"start":1,"duration":1', '"start":4,"duration":1');
  assert.equal(checkCreativeProduct('promo', filmBad)['AC-10.1'].passed, false);

  const cinematic = modules.get('BM-11');
  const cinematicBad = cinematic.fixtureFor().replace('"leaderAfter":"trailer"', '"leaderAfter":"leader"');
  assert.equal(checkCreativeProduct('cinematic', cinematicBad)['AC-11.3'].passed, false);

  const game = modules.get('BM-12');
  const duplicate = game.fixtureFor().replace('{"type":"gate","id":"gate-3"', '{"type":"gate","id":"gate-2"');
  assert.equal(checkCreativeProduct('game', duplicate)['AC-12.3'].passed, false);
  const paused = game.fixtureFor().replace('"elapsed":3,"events"', '"elapsed":4,"events"');
  assert.equal(checkCreativeProduct('game', paused)['AC-12.4'].passed, false);

  const models = modules.get('BM-13');
  const geometry = models.fixtureFor().replace('"vertices":100', '"vertices":0');
  assert.equal(checkCreativeProduct('models', geometry)['AC-13.1'].passed, false);
});

test('creative checks stay safe for null arrays and reject contradictory relationships', () => {
  for (const module of creativeBenchmarks) {
    const output = module.fixtureFor();
    const nullArrays = output.replace(/"(hotspots|options|timeline|landmarks|tracks|events|meshes|materials)":\[/g, '"$1":null');
    const type = { 'BM-09': 'site', 'BM-10': 'promo', 'BM-11': 'cinematic', 'BM-12': 'game', 'BM-13': 'models' }[module.scenario.id];
    assert.doesNotThrow(() => checkCreativeProduct(type, nullArrays));
  }
  const site = modules.get('BM-09');
  assert.equal(checkCreativeProduct('site', site.fixtureFor().replace('"selected":"flight-kit"', '"selected":"drone"').replace('"confirmation":"flight-kit"', '"confirmation":"flight-kit"'))['AC-09.3'].passed, false);
  const promo = modules.get('BM-10');
  assert.equal(checkCreativeProduct('promo', promo.fixtureFor().replace('"copyEnd":4', '"copyEnd":8'))['AC-10.2'].passed, false);
  const models = modules.get('BM-13');
  assert.equal(checkCreativeProduct('models', models.fixtureFor().replace('"accessoryScale":0.8', '"accessoryScale":20'))['AC-13.2'].passed, false);
});

test('script-shaped comments and strings do not replace the product record', () => {
  const module = modules.get('BM-09');
  const fixture = module.fixtureFor();
  const decorated = fixture.replace('<body>', '<body><!-- <script id="specmark-product" type="application/json">{}<\/script> --><script>const fake = `<script id="specmark-product" type="application/json">{}`;</script>');
  assert.equal(module.evaluate(decorated, {}, module.scenario).score, 100);
});

test('product evidence requires useful HTML and a static poster', () => {
  const module = modules.get('BM-09');
  const record = '<script id="specmark-product" type="application/json">{"product":{"name":"Kestrel R1"}}</script>';
  const poster = '```svg\n<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1"/></svg>\n```';
  assert.equal(extractCreativeData(`\x60\x60\x60html\n<html><body>${record}</body></html>\n\x60\x60\x60\n${poster}`).data, null);
  assert.equal(extractCreativeData(`\x60\x60\x60html\n<html><body><main>Product</main>${record}</body></html>\n\x60\x60\x60\n${poster.replace('<path', '<image href="https://example.test/a"')}`).data, null);
  const reordered = poster.replace('<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg">', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">');
  assert.equal(extractCreativeData(`\x60\x60\x60html\n<html><body><main>Product</main>${record}</body></html>\n\x60\x60\x60\n${reordered}`).data.product.name, 'Kestrel R1');
});

test('cinematic checks require independent motion and tolerate malformed tracks', () => {
  const module = modules.get('BM-11');
  const fixture = module.fixtureFor();
  const sameSpeed = fixture.replace('"speed":2,"acceleration":0.3', '"speed":1,"acceleration":0.3').replace('"speed":2,"acceleration":0.2', '"speed":1,"acceleration":0.2');
  assert.equal(checkCreativeProduct('cinematic', sameSpeed)['AC-11.2'].passed, false);
  assert.doesNotThrow(() => checkCreativeProduct('cinematic', fixture.replace('"samples":[', '"samples":null')));
});

test('cinematic checks reject constant tracks even when tracks differ', () => {
  const module = modules.get('BM-11');
  const fixture = withProductData(module.fixtureFor(), data => {
    data.chase.tracks[0].samples = [
      { t: 0, speed: 1, acceleration: 0, bankRadians: 0.1, rotorRpm: 1000 },
      { t: 4, speed: 1, acceleration: 0, bankRadians: 0.2, rotorRpm: 1000 },
    ];
    data.chase.tracks[1].samples = [
      { t: 0, speed: 2, acceleration: 0, bankRadians: 0.1, rotorRpm: 1200 },
      { t: 4, speed: 2, acceleration: 0, bankRadians: 0.2, rotorRpm: 1200 },
    ];
  });
  assert.equal(checkCreativeProduct('cinematic', fixture)['AC-11.2'].passed, false);
});

test('game timing requires movement and a finish before restart', () => {
  const module = modules.get('BM-12');
  const noMoves = withProductData(module.fixtureFor(), data => {
    data.replay.events = data.replay.events.filter(event => event.type !== 'move');
    data.replay.elapsed = 0;
    data.replay.bestFinish.elapsed = 0;
    data.replay.events.find(event => event.type === 'finish').elapsed = 0;
  });
  assert.equal(checkCreativeProduct('game', noMoves)['AC-12.4'].passed, false);

  const badOrder = withProductData(module.fixtureFor(), data => {
    const restart = data.replay.events.find(event => event.type === 'restart');
    const finish = data.replay.events.find(event => event.type === 'finish');
    restart.t = finish.t - 1;
  });
  assert.equal(checkCreativeProduct('game', badOrder)['AC-12.4'].passed, false);
});

test('nested malformed members never throw across creative scenarios', () => {
  for (const module of creativeBenchmarks) {
    const type = { 'BM-09': 'site', 'BM-10': 'promo', 'BM-11': 'cinematic', 'BM-12': 'game', 'BM-13': 'models' }[module.scenario.id];
    const malformed = withProductData(module.fixtureFor(), data => {
      if (type === 'site') { data.explorer.hotspots[0] = null; data.kits.options[0] = null; }
      if (type === 'promo') data.timeline[0] = null;
      if (type === 'cinematic') { data.circuit.landmarks[0] = null; data.chase.tracks[0].samples[0] = null; }
      if (type === 'game') { data.course.gates[0] = null; data.replay.events[0] = null; }
      if (type === 'models') { data.meshes[0] = null; data.materials[0] = null; }
    });
    assert.doesNotThrow(() => checkCreativeProduct(type, malformed), module.scenario.id);
  }
});
