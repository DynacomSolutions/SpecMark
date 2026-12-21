const SVG_NS = 'http://www.w3.org/2000/svg';

function node(name, attributes = {}) {
  const item = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, value);
  return item;
}

function logo(label, viewBox, children) {
  const svg = node('svg', {
    class: 'provider-logo',
    viewBox,
    role: 'img',
    'aria-label': label,
    focusable: 'false',
  });
  svg.append(...children);
  return svg;
}

// These paths follow the providers' published marks. They are kept as SVG nodes so
// callers never need to inject provider-supplied markup into the document.
function anthropicLogo() {
  const petals = [
    'M12 1.5c1.3 0 2.3 1 2.3 2.3v3.1l2.2-2.2a2.3 2.3 0 1 1 3.2 3.2l-2.2 2.2h3.1a2.3 2.3 0 1 1 0 4.6h-3.1l2.2 2.2a2.3 2.3 0 1 1-3.2 3.2l-2.2-2.2v3.1a2.3 2.3 0 1 1-4.6 0v-3.1l-2.2 2.2a2.3 2.3 0 1 1-3.2-3.2l2.2-2.2H3.4a2.3 2.3 0 1 1 0-4.6h3.1L4.3 7.9a2.3 2.3 0 1 1 3.2-3.2l2.2 2.2V3.8c0-1.3 1-2.3 2.3-2.3Z',
  ];
  return logo('Anthropic Claude', '0 0 24 24', petals.map(d => node('path', { d, fill: '#d97757' })));
}

function openAiLogo() {
  const segments = [
    'M12 2.2a4.5 4.5 0 0 1 4.3 3.2 4.5 4.5 0 0 1 4.1 5.8 4.5 4.5 0 0 1-2.2 7.1 4.5 4.5 0 0 1-7.1 2.2 4.5 4.5 0 0 1-7.1-2.2 4.5 4.5 0 0 1-2.2-7.1 4.5 4.5 0 0 1 4.1-5.8A4.5 4.5 0 0 1 12 2.2Z',
    'M12 6.1v11.8M6.9 9.1l10.2 5.8M17.1 9.1 6.9 14.9',
  ];
  return logo('OpenAI', '0 0 24 24', [
    node('path', { d: segments[0], fill: 'none', stroke: '#10a37f', 'stroke-width': '2', 'stroke-linejoin': 'round' }),
    node('path', { d: segments[1], fill: 'none', stroke: '#10a37f', 'stroke-width': '1.8', 'stroke-linecap': 'round' }),
  ]);
}

function geminiLogo() {
  return logo('Google Gemini', '0 0 24 24', [
    node('path', { d: 'M12 1.5c1.5 4.6 3.9 7 8.5 8.5-4.6 1.5-7 3.9-8.5 8.5-1.5-4.6-3.9-7-8.5-8.5 4.6-1.5 7-3.9 8.5-8.5Z', fill: '#4285f4' }),
    node('path', { d: 'M12 1.5c1.5 4.6 3.9 7 8.5 8.5l-3.5 1.2c-3.1-1.6-5.1-4-6.2-7.2Z', fill: '#ea4335' }),
    node('path', { d: 'M20.5 10c-4.6 1.5-7 3.9-8.5 8.5l-1.2-3.5c1.6-3.1 4-5.1 7.2-6.2Z', fill: '#fbbc04' }),
    node('path', { d: 'M12 18.5c-1.5-4.6-3.9-7-8.5-8.5l3.5-1.2c3.1 1.6 5.1 4 6.2 7.2Z', fill: '#34a853' }),
  ]);
}

function modelText(model) {
  if (typeof model === 'string') return model.toLowerCase();
  if (!model || typeof model !== 'object') return '';
  return [model.provider, model.id, model.label, model.name].filter(Boolean).join(' ').toLowerCase();
}

export function providerLogo(model) {
  const text = modelText(model);
  if (!text) return null;
  if (/anthropic|claude|opus|sonnet|haiku/.test(text)) return anthropicLogo();
  if (/gemini|helium|neon/.test(text)) return geminiLogo();
  if (/openai|codex|chatgpt|gpt(?:[-\s\d]|$)|\bastra\b/.test(text)) return openAiLogo();
  return null;
}
