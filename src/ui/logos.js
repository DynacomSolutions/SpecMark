const SVG_NS = 'http://www.w3.org/2000/svg';
let geminiInstance = 0;

function node(name, attributes = {}) {
  const item = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, value);
  return item;
}

function logo(label, children, attributes = {}) {
  const svg = node('svg', {
    class: 'provider-logo',
    viewBox: '0 0 24 24',
    role: 'img',
    'aria-label': label,
    focusable: 'false',
    ...attributes,
  });
  svg.append(...children);
  return svg;
}

function monochromeLogo(label, paths) {
  return logo(label, paths.map(d => node('path', { d })), {
    fill: 'currentColor',
    'fill-rule': 'evenodd',
  });
}

// Paths and paint attributes are copied from @lobehub/icons-static-svg 1.107.0.
// Copyright (c) 2023 LobeHub. MIT licence in THIRD_PARTY_NOTICES.md.
// The elements and attributes are fixed here. Model data only selects a mark.
function anthropicLogo() {
  return logo('Anthropic Claude', [
    node('path', {
      d: 'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z',
      fill: '#D97757',
      'fill-rule': 'nonzero',
    }),
  ]);
}

function openAiLogo() {
  return logo('OpenAI', [
    node('path', {
      color: 'white',
      d: 'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z',
    }),
  ], { fill: 'currentColor', 'fill-rule': 'evenodd' });
}

function grokLogo() {
  return monochromeLogo('Grok', [
    'M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815',
  ]);
}

function xaiLogo() {
  return monochromeLogo('xAI', [
    'M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z',
  ]);
}

function kimiLogo() {
  return monochromeLogo('Kimi', [
    'M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z',
    'M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z',
  ]);
}

function zaiLogo() {
  return monochromeLogo('Z.ai', [
    'M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z',
  ]);
}

function opencodeLogo() {
  return monochromeLogo('OpenCode', [
    'M16 6H8v12h8V6zm4 16H4V2h16v20z',
  ]);
}

function bedrockLogo() {
  return monochromeLogo('Amazon Bedrock', [
    'M13.05 15.513h3.08c.214 0 .389.177.389.394v1.82a1.704 1.704 0 011.296 1.661c0 .943-.755 1.708-1.685 1.708-.931 0-1.686-.765-1.686-1.708 0-.807.554-1.484 1.297-1.662v-1.425h-2.69v4.663a.395.395 0 01-.188.338l-2.69 1.641a.385.385 0 01-.405-.002l-4.926-3.086a.395.395 0 01-.185-.336V16.3L2.196 14.87A.395.395 0 012 14.555L2 14.528V9.406c0-.14.073-.27.192-.34l2.465-1.462V4.448c0-.129.062-.249.165-.322l.021-.014L9.77 1.058a.385.385 0 01.407 0l2.69 1.675a.395.395 0 01.185.336V7.6h3.856V5.683a1.704 1.704 0 01-1.296-1.662c0-.943.755-1.708 1.685-1.708.931 0 1.685.765 1.685 1.708 0 .807-.553 1.484-1.296 1.662v2.311a.391.391 0 01-.389.394h-4.245v1.806h6.624a1.69 1.69 0 011.64-1.313c.93 0 1.685.764 1.685 1.707 0 .943-.754 1.708-1.685 1.708a1.69 1.69 0 01-1.64-1.314H13.05v1.937h4.953l.915 1.18a1.66 1.66 0 01.84-.227c.931 0 1.685.764 1.685 1.707 0 .943-.754 1.708-1.685 1.708-.93 0-1.685-.765-1.685-1.708 0-.346.102-.668.276-.937l-.724-.935H13.05v1.806zM9.973 1.856L7.93 3.122V6.09h-.778V3.604L5.435 4.669v2.945l2.11 1.36L9.712 7.61V5.334h.778V7.83c0 .136-.07.263-.184.335L7.963 9.638v2.081l1.422 1.009-.446.646-1.406-.998-1.53 1.005-.423-.66 1.605-1.055v-1.99L5.038 8.29l-2.26 1.34v1.676l1.972-1.189.398.677-2.37 1.429V14.3l2.166 1.258 2.27-1.368.397.677-2.176 1.311V19.3l1.876 1.175 2.365-1.426.398.678-2.017 1.216 1.918 1.201 2.298-1.403v-5.78l-4.758 2.893-.4-.675 5.158-3.136V3.289L9.972 1.856zM16.13 18.47a.913.913 0 00-.908.92c0 .507.406.918.908.918a.913.913 0 00.907-.919.913.913 0 00-.907-.92zm3.63-3.81a.913.913 0 00-.908.92c0 .508.406.92.907.92a.913.913 0 00.908-.92.913.913 0 00-.908-.92zm1.555-4.99a.913.913 0 00-.908.92c0 .507.407.918.908.918a.913.913 0 00.907-.919.913.913 0 00-.907-.92zM17.296 3.1a.913.913 0 00-.907.92c0 .508.406.92.907.92a.913.913 0 00.908-.92.913.913 0 00-.908-.92z',
  ]);
}

function geminiGradient(id, coordinates, colour, endOffset) {
  const gradient = node('linearGradient', { id, gradientUnits: 'userSpaceOnUse', ...coordinates });
  gradient.append(
    node('stop', { 'stop-color': colour }),
    node('stop', { offset: endOffset, 'stop-color': colour, 'stop-opacity': '0' }),
  );
  return gradient;
}

function geminiLogo() {
  const d = 'M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z';
  const prefix = `specmark-gemini-${++geminiInstance}`;
  const gradients = [
    geminiGradient(`${prefix}-0`, { x1: '7', x2: '11', y1: '15.5', y2: '12' }, '#08B962', '1'),
    geminiGradient(`${prefix}-1`, { x1: '8', x2: '11.5', y1: '5.5', y2: '11' }, '#F94543', '1'),
    geminiGradient(`${prefix}-2`, { x1: '3.5', x2: '17.5', y1: '13.5', y2: '12' }, '#FABC12', '.46'),
  ];
  const defs = node('defs');
  defs.append(...gradients);
  return logo('Google Gemini', [
    node('path', { d, fill: '#3186FF' }),
    ...gradients.map(gradient => node('path', { d, fill: `url(#${gradient.getAttribute('id')})` })),
    defs,
  ]);
}

const claudeModel = /^(?:anthropic$|(?:anthropic[/:])?claude(?=$|[-_.\s])|opus$|sonnet$|haiku$)/i;
const geminiModel = /^(?:(?:google[/:])?gemini(?=$|[-_.\s])|helium$|neon$)/i;
const openAiModel = /^(?:openai$|(?:openai[/:])?(?:gpt(?=\d)|(?:codex|chatgpt|gpt)(?=$|[-_.\s]))|astra$)/i;
const grokModel = /^(?:x\.?ai[/:])?grok(?=$|[-_.\s])/i;
const xaiModel = /^x\.?ai$/i;
const kimiModel = /^(?:(?:moonshot(?:ai)?|kimi)[/:])?kimi(?=$|[-_.\s])/i;
const zaiModel = /^(?:(?:z\.?ai|zhipu)[/:])?(?:glm[-_.]\d|z\.?ai(?=$|[-_.\s]))/i;
const opencodeModel = /^opencode(?=$|[-_./:\s])/i;
const bedrockModel = /^(?:(?:amazon|aws)[ /:])?bedrock(?=$|[-_./:\s])/i;

export function providerLogo(model) {
  if (model?.steps?.length) return null;
  const provider = typeof model?.provider === 'string' ? model.provider.trim().toLowerCase() : '';
  if (provider === 'anthropic' || provider === 'anthropic claude') return anthropicLogo();
  if (provider === 'openai') return openAiLogo();
  if (provider === 'google gemini' || provider === 'gemini') return geminiLogo();
  if (provider === 'xai' || provider === 'x.ai') return xaiLogo();
  if (provider === 'grok') return grokLogo();
  if (['kimi', 'moonshot', 'moonshot ai', 'moonshotai'].includes(provider)) return kimiLogo();
  if (provider === 'z.ai' || provider === 'zai' || provider === 'zhipu') return zaiLogo();
  if (provider === 'opencode') return opencodeLogo();
  if (provider === 'bedrock' || provider === 'amazon bedrock' || provider === 'aws bedrock') return bedrockLogo();

  const names = typeof model === 'string' ? [model] : [model?.id, model?.label, model?.name];
  for (const name of names) {
    if (typeof name !== 'string') continue;
    const text = name.trim();
    if (geminiModel.test(text)) return geminiLogo();
    if (provider === 'google') continue;
    if (claudeModel.test(text)) return anthropicLogo();
    if (openAiModel.test(text)) return openAiLogo();
    if (provider && provider !== 'gateway') continue;
    if (grokModel.test(text)) return grokLogo();
    if (xaiModel.test(text)) return xaiLogo();
    if (kimiModel.test(text)) return kimiLogo();
    if (zaiModel.test(text)) return zaiLogo();
    if (opencodeModel.test(text)) return opencodeLogo();
    if (bedrockModel.test(text)) return bedrockLogo();
  }
  return null;
}
