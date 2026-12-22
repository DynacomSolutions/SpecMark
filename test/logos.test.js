import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { providerLogo } from '../src/ui/logos.js';

function fakeNode(namespace, name) {
  return {
    namespace,
    nodeName: name,
    attributes: {},
    children: [],
    setAttribute(key, value) { this.attributes[key] = String(value); },
    getAttribute(key) { return this.attributes[key]; },
    append(...items) { this.children.push(...items); },
  };
}
globalThis.document = { createElementNS: fakeNode };

const modelsByProvider = [
  ['Anthropic Claude', [
    { provider: 'Anthropic', id: 'opus', label: 'Claude Opus' },
    'claude-sonnet', 'anthropic/claude-opus-5', 'haiku', 'sonnet',
  ]],
  ['OpenAI', [
    { provider: 'OpenAI', id: 'astra', label: 'GPT-6 Astra' },
    'codex', 'chatgpt', 'openai/gpt-6', 'gpt6', 'astra',
  ]],
  ['Google Gemini', [
    { provider: 'Google', id: 'helium', label: 'Gemini Helium' },
    { provider: 'Google', id: 'neon', label: 'Gemini Neon' },
    { provider: 'Google', id: 'model-id', label: 'Gemini Pro' },
    'gemini-2.5-pro', 'google/gemini-2.5-pro', 'helium', 'neon',
  ]],
  ['Grok', [
    { provider: 'Grok', id: 'grok-4' }, { provider: 'gateway', id: 'xai/grok-4' }, 'grok-4',
  ]],
  ['xAI', [
    { provider: 'xAI', id: 'grok' }, { provider: 'x.ai', id: 'grok' }, 'xai',
  ]],
  ['Kimi', [
    { provider: 'Kimi', id: 'kimi-k2' }, 'kimi-k2', 'moonshot/kimi-k2',
  ]],
  ['Z.ai', [
    { provider: 'Z.ai', id: 'glm-4.5' }, 'zai/glm-4.5', 'z.ai/glm-4.5',
  ]],
  ['OpenCode', [
    { provider: 'OpenCode', id: 'opencode' }, 'opencode', 'opencode/model',
  ]],
  ['Amazon Bedrock', [
    { provider: 'Bedrock', id: 'claude-3.7' }, { provider: 'AWS Bedrock', id: 'model' },
    'bedrock/claude-3.7',
  ]],
];

test('returns an accessible SVG for each provider and model alias', () => {
  for (const [label, models] of modelsByProvider) {
    for (const model of models) {
      const svg = providerLogo(model);
      assert.ok(svg, JSON.stringify(model));
      assert.equal(svg.nodeName, 'svg');
      assert.equal(svg.namespace, 'http://www.w3.org/2000/svg');
      assert.equal(svg.attributes.class, 'provider-logo');
      assert.equal(svg.attributes.role, 'img');
      assert.equal(svg.attributes['aria-label'], label);
      assert.equal(svg.attributes.viewBox, '0 0 24 24');
      assert.equal(svg.attributes.focusable, 'false');
    }
  }
});

test('reserves provider marks for identifiable providers and direct models', () => {
  for (const model of [
    { provider: 'Google', id: 'palm', label: 'PaLM' },
    { provider: 'Google', id: 'astra' },
    { provider: 'fixture', id: 'unknown', label: 'Unknown' },
    { provider: 'Two steps', id: 'route', label: 'Sonnet → Opus', steps: ['sonnet', 'opus'] },
    { provider: 'OpenCode', id: 'opencode', steps: ['first', 'second'] },
    { provider: 'Local', id: 'bedrock-test' },
    { provider: 'SubQ', id: 'subq' },
    'paraneon', 'neon-database', 'helium-3', 'octopus', 'codexsmith', 'geminiature',
    'grokking', 'kimiko', 'glm-forecast', 'opencoder', 'bedrocks', 'subq',
    'test uses claude', { id: 1 }, null,
  ]) {
    assert.equal(providerLogo(model), null, JSON.stringify(model));
  }
  assert.equal(providerLogo({ provider: 'OpenAI', id: 'sonnet' }).attributes['aria-label'], 'OpenAI');
});

test('matches the upstream SVG path data in rendering order', () => {
  // Extract each direct path's d attribute from the SVG in the pinned npm tarball.
  // Join the values with LF and no final LF before calculating SHA-256.
  const fixtures = [
    ['claude', 'claude-color.svg', '7c9c195500ec3caed3a183d8f8758a2252955ee76af691b3fc5c20b3cd8caa58'],
    ['openai', 'openai.svg', '417519aa39cd4e2360a6c20e5ba802c1e3ee6a38eb8220b02ae8523e1897b21f'],
    ['gemini', 'gemini-color.svg', '46e4b560d21b31d5231d36c9f6524ff5a9a1befafb97f1733696ecd2e6c05eff'],
    ['grok', 'grok.svg', 'b1c7535771ab4ca56c3678ac60cdbaccbcf7f7e53c6343717332e20bbb0c546b'],
    ['xai', 'xai.svg', '87ae7fb842f7b61b028a686ea7d4b6ae659058a5859c2959b96a9f773c38fd5f'],
    ['kimi', 'kimi.svg', 'd0f62b661c08ea23f6b5659205d665509f92dce9d9cf9ff95a7173a7a12be7d6'],
    ['zai', 'zai.svg', 'e603b9fb0a3fd702422c35e7f73353f3811b57a9bcf97885565ae49d6e3129a1'],
    ['opencode', 'opencode.svg', 'c78b291d345c6e9cb7e97b85d399c5c4b7e543377cc0b9e0a570b90f182f72e1'],
    ['bedrock', 'bedrock.svg', '2d61a5d29ccc202f5926a69646a4b7e108f8652eba04516f0edd4253be8841df'],
  ];
  for (const [model, filename, checksum] of fixtures) {
    const svg = providerLogo(model);
    const paths = svg.children.filter(node => node.nodeName === 'path');
    const data = paths.map(node => node.attributes.d).join('\n');
    assert.equal(createHash('sha256').update(data).digest('hex'), checksum, filename);
  }
});

test('preserves the OpenAI and Claude upstream paints', () => {
  const openai = providerLogo('openai');
  const [openaiPath] = openai.children;
  assert.equal(openai.children.length, 1);
  assert.equal(openai.attributes.fill, 'currentColor');
  assert.equal(openai.attributes['fill-rule'], 'evenodd');
  assert.equal(openaiPath.attributes.color, 'white');

  const claude = providerLogo('claude');
  const [claudePath] = claude.children;
  assert.equal(claude.children.length, 1);
  assert.equal(claudePath.attributes.fill, '#D97757');
  assert.equal(claudePath.attributes['fill-rule'], 'nonzero');
});

test('preserves the additional monochrome paints', () => {
  for (const model of ['grok', 'xai', 'kimi', 'zai', 'opencode', 'bedrock']) {
    const svg = providerLogo(model);
    assert.equal(svg.attributes.fill, 'currentColor');
    assert.equal(svg.attributes['fill-rule'], 'evenodd');
    for (const path of svg.children) assert.deepEqual(Object.keys(path.attributes), ['d']);
  }
});

test('preserves the Gemini gradients and scopes paint references to each instance', () => {
  const expectedGradients = [
    [{ x1: '7', x2: '11', y1: '15.5', y2: '12' }, '#08B962', '1'],
    [{ x1: '8', x2: '11.5', y1: '5.5', y2: '11' }, '#F94543', '1'],
    [{ x1: '3.5', x2: '17.5', y1: '13.5', y2: '12' }, '#FABC12', '.46'],
  ];
  const ids = new Set();
  for (const model of ['helium', 'neon']) {
    const [base, ...layers] = providerLogo(model).children;
    const defs = layers.pop();
    assert.equal(base.attributes.fill, '#3186FF');
    assert.equal(defs.nodeName, 'defs');
    assert.equal(defs.children.length, expectedGradients.length);
    assert.equal(layers.length, expectedGradients.length);
    for (const [index, [coordinates, colour, endOffset]] of expectedGradients.entries()) {
      const gradient = defs.children[index];
      assert.equal(gradient.nodeName, 'linearGradient');
      const { id, ...attributes } = gradient.attributes;
      assert.match(id, /^specmark-gemini-/);
      assert.equal(ids.has(id), false);
      ids.add(id);
      assert.equal(layers[index].attributes.fill, `url(#${id})`);
      assert.deepEqual(attributes, { gradientUnits: 'userSpaceOnUse', ...coordinates });
      assert.deepEqual(gradient.children.map(node => [node.nodeName, node.attributes]), [
        ['stop', { 'stop-color': colour }],
        ['stop', { offset: endOffset, 'stop-color': colour, 'stop-opacity': '0' }],
      ]);
    }
  }
});

test('builds only static SVG nodes with local paint references', () => {
  const safeNames = new Set(['svg', 'path', 'defs', 'linearGradient', 'stop']);
  function checkNode(node) {
    assert.ok(safeNames.has(node.nodeName));
    assert.equal(node.namespace, 'http://www.w3.org/2000/svg');
    for (const [name, value] of Object.entries(node.attributes)) {
      assert.doesNotMatch(name, /^(?:on|.*href$)/i);
      if (value.includes('url(')) assert.match(value, /^url\(#specmark-gemini-[\d-]+\)$/);
    }
    node.children.forEach(checkNode);
  }
  for (const provider of ['claude', 'openai', 'gemini', 'grok', 'xai', 'kimi', 'zai', 'opencode', 'bedrock']) {
    checkNode(providerLogo(provider));
  }
});
