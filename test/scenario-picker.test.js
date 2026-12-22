import assert from 'node:assert/strict';
import test from 'node:test';
import { scenarios } from '../src/scenarios.js';
import { catalogue, imageClass } from '../src/ui/scenario-picker.js';

test('scenario catalogue includes legacy summaries and five creative briefs', () => {
  const entries = catalogue(scenarios);
  assert.equal(new Set(entries.map(entry => entry.id)).size, entries.length);
  assert.deepEqual(entries.slice(0, 5).map(entry => entry.id), ['BM-09', 'BM-10', 'BM-11', 'BM-12', 'BM-13']);
  assert.equal(entries.find(entry => entry.id === 'BM-01').category, 'Planning');
  assert.match(entries.find(entry => entry.id === 'BM-09').summary, /Kestrel R1/);
  assert.equal(entries.find(entry => entry.id === 'BM-09').parts[0].id, 'AC-09.1');
});

test('catalogue omits creative briefs that are not registered', () => {
  assert.equal(catalogue(scenarios.slice(0, 8)).some(entry => entry.id === 'BM-09'), false);
});

test('creative art tiles use the two by three sprite positions', () => {
  assert.match(imageClass({ image: 0 }), /scenario-art-left-top/);
  assert.match(imageClass({ image: 1 }), /scenario-art-right-top/);
  assert.match(imageClass({ image: 2 }), /scenario-art-left-center/);
  assert.match(imageClass({ image: 3 }), /scenario-art-right-center/);
  assert.match(imageClass({ image: 4 }), /scenario-art-left-bottom/);
});
