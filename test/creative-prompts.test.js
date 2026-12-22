import assert from 'node:assert/strict';
import test from 'node:test';
import { creativeBenchmarks } from '../src/scenarios/creative.js';
import { materializeScenario } from '../src/scenarios.js';

test('focused creative prompts name only selected fields and required shapes', () => {
  for (const module of creativeBenchmarks) {
    const selected = module.parts[1].id;
    const scenario = materializeScenario(module.scenario.id, '2026-12-22T00:00:00.000Z', [selected]);
    const other = module.parts.filter(part => part.id !== selected);
    assert.match(scenario.prompt, new RegExp(selected));
    for (const part of other) assert.doesNotMatch(scenario.prompt, new RegExp(`${part.id}\\b`));
    assert.doesNotMatch(scenario.prompt, /pass(?:ed|es)?\s*=/i);
  }
});

test('creative fixtures include inert type-specific markup and preserve product evidence', () => {
  for (const module of creativeBenchmarks) {
    const fixture = module.fixtureFor(0);
    const type = { 'BM-09': 'site', 'BM-10': 'promo', 'BM-11': 'cinematic', 'BM-12': 'game', 'BM-13': 'models' }[module.scenario.id];
    assert.match(fixture, new RegExp(`data-type="${type}"`));
    assert.equal((fixture.match(/<script\b/gi) ?? []).length, 1);
    assert.equal(module.evaluateExample(0).score, 100);
  }
});

test('creative prompts specify AAA visual craft, allow Three.js CDNs, and do not require an SVG poster', () => {
  for (const module of creativeBenchmarks) {
    const { prompt } = module.scenario;
    assert.match(prompt, /Three\.js/i);
    assert.match(prompt, /https:\/\/esm\.sh\/three/);
    assert.match(prompt, /https:\/\/cdn\.jsdelivr\.net\/npm\/three/);
    assert.match(prompt, /ACESFilmicToneMapping/);
    assert.match(prompt, /SVG block is NOT required/);
    assert.match(prompt, /Mandatory QA pass/i);
    assert.match(prompt, /<!doctype html>/i);
    assert.match(prompt, /THREE\.\*/);
    assert.match(prompt, /zero runtime errors on first load/i);
    assert.doesNotMatch(prompt, /offline HTML document/i);
  }
});

test('focused creative evaluations leave first-pass status unset', () => {
  for (const module of creativeBenchmarks) {
    const scenario = materializeScenario(module.scenario.id, '2026-12-22T00:00:00.000Z', [module.parts[0].id]);
    assert.equal(module.evaluate(module.fixtureFor(0), {}, scenario).firstPassClean, null);
    assert.equal(module.evaluate(module.fixtureFor(0), {}, scenario).gatePassed, null);
  }
});
