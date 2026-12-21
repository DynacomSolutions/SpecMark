import test from 'node:test';
import assert from 'node:assert/strict';

const nodes = [];
function fakeNode(name) {
  return {
    nodeName: name,
    attributes: {},
    children: [],
    setAttribute(key, value) { this.attributes[key] = String(value); },
    append(...items) { this.children.push(...items); },
  };
}
globalThis.document = { createElementNS(_namespace, name) { const item = fakeNode(name); nodes.push(item); return item; } };

const { providerLogo } = await import('../src/ui/logos.js');

test('returns accessible provider SVGs for provider and model aliases', () => {
  for (const model of [
    { provider: 'Anthropic', id: 'opus', label: 'Claude Opus' },
    { provider: 'OpenAI', id: 'astra', label: 'GPT-6 Astra' },
    { provider: 'Google', id: 'helium', label: 'Gemini Helium' },
    'codex',
    'claude-sonnet',
    'gemini-2.5-pro',
  ]) {
    const svg = providerLogo(model);
    assert.equal(svg.nodeName, 'svg');
    assert.equal(svg.attributes.class, 'provider-logo');
    assert.equal(svg.attributes.role, 'img');
    assert.match(svg.attributes['aria-label'], /Claude|OpenAI|Gemini/);
    assert.equal(svg.attributes.viewBox, '0 0 24 24');
    assert.ok(svg.children.length > 0);
  }
});

test('does not label unrelated Google or unknown models as Gemini', () => {
  assert.equal(providerLogo({ provider: 'Google', id: 'palm', label: 'PaLM' }), null);
  assert.equal(providerLogo({ provider: 'fixture', id: 'unknown', label: 'Unknown' }), null);
  assert.equal(providerLogo(null), null);
});

test('builds SVG nodes without markup parsing', () => {
  assert.equal(nodes.some(item => item.nodeName === 'script'), false);
  assert.equal(nodes.some(item => item.nodeName === 'foreignObject'), false);
});
