import { creativeBriefs } from '../scenarios/creative-briefs.js';

const imageUrl = '/src/ui/kestrel-r1.webp';
const legacyDetails = {
  'BM-01': ['Planning', 'Compare implementation approaches and report exact parser behaviour.', 'file'],
  'BM-02': ['Engineering', 'Review a changed parser, find defects and propose fixes supported by evidence.', 'term'],
  'BM-03': ['Planning', 'Build a migration plan with dependencies, calibrated estimates and rollback gates.', 'patch'],
  'BM-04': ['Infrastructure', 'Plan a reliable service rollout with readiness, drain and router retry checks.', 'checks'],
  'BM-05': ['Engineering', 'Coordinate parallel work with isolated files, retries, tests and a clean merge.', 'layers'],
  'BM-06': ['Operations', 'Calculate an anchored time window with local ICT and UK display requirements.', 'clock'],
  'BM-07': ['Operations', 'Analyse a replayed resource trace and report budgets, pressure and cleanup.', 'chart'],
  'BM-08': ['Release', 'Make a release decision from QA results, handover actions and support coverage.', 'shield'],
};

function imageClass(entry) {
  if (entry.image == null) return `scenario-art scenario-art-symbol scenario-art-${entry.icon ?? 'file'}`;
  const x = entry.image % 2 ? 'right' : 'left';
  const y = ['top', 'center', 'bottom'][Math.floor(entry.image / 2)] ?? 'top';
  return `scenario-art scenario-art-image scenario-art-${x}-${y}`;
}

function art(entry) {
  const node = document.createElement('span');
  node.className = imageClass(entry);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function title(entry) {
  const copy = document.createElement('span');
  copy.className = 'scenario-card-copy';
  const meta = document.createElement('small');
  meta.textContent = `${entry.category} · ${entry.parts.length} steps`;
  const heading = document.createElement('strong');
  heading.textContent = entry.title;
  const summary = document.createElement('span');
  summary.textContent = entry.summary;
  copy.append(meta, heading, summary);
  return copy;
}

function catalogue(scenarios) {
  const registered = new Set(scenarios.map(scenario => scenario.id));
  const creative = creativeBriefs.filter(brief => registered.has(brief.id)).map(brief => ({
    id: brief.id, title: brief.title, category: brief.category, summary: brief.summary,
    image: brief.image, parts: brief.parts.map(([label, description], index) => ({
      id: `AC-${brief.id.slice(3)}.${index + 1}`, label, description,
    })),
  }));
  const legacy = scenarios.filter(scenario => !creative.some(entry => entry.id === scenario.id)).map(scenario => {
    const [category, summary, icon] = legacyDetails[scenario.id] ?? ['Benchmark', scenario.title, 'file'];
    return { id: scenario.id, title: scenario.title, category, summary, icon, parts: scenario.criteria ?? [] };
  });
  return [...creative, ...legacy];
}

function partList(id, scenarios, getParts) {
  return getParts(id) ?? scenarios.find(scenario => scenario.id === id)?.criteria?.map(({ id: partId, label }) => ({
    id: partId, label, description: label,
  })) ?? [];
}

export function createScenarioPicker(elements, callbacks) {
  let entries = [];
  let category = 'All';
  let currentId = '';
  let selectedParts;
  let returnFocus;
  let suppressCloseCallback = false;
  let closedBySelection = false;

  const openLibrary = (trigger, { initialCategory = 'All', initialQuery = '', silent = false } = {}) => {
    returnFocus = trigger ?? returnFocus;
    category = initialCategory || 'All';
    elements.search.value = initialQuery ?? '';
    renderLibrary();
    if (!elements.dialog.open) {
      elements.dialog.showModal();
      elements.search.focus();
    }
    if (!silent) callbacks.onLibraryOpen?.({ category, query: elements.search.value });
  };

  const closeLibrary = ({ silent = false } = {}) => {
    if (!elements.dialog.open) return;
    suppressCloseCallback = silent;
    elements.dialog.close();
  };

  const setLibraryFilters = ({ category: nextCategory, query } = {}) => {
    if (nextCategory !== undefined) category = nextCategory || 'All';
    if (query !== undefined && elements.search.value !== query) elements.search.value = query;
    renderLibrary();
  };

  const renderParts = () => {
    const parts = partList(currentId, callbacks.scenarios, callbacks.getParts);
    const selected = selectedParts === undefined ? new Set(parts.map(part => part.id)) : new Set(selectedParts);
    elements.parts.replaceChildren(...parts.map((part, index) => {
      const label = document.createElement('label');
      label.className = 'scenario-part';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.partId = part.id;
      input.checked = selected.has(part.id);
      input.setAttribute('aria-label', `${part.id} ${part.label}`);
      const text = document.createElement('span');
      const number = document.createElement('small');
      number.textContent = String(index + 1).padStart(2, '0');
      text.append(number, document.createTextNode(` ${part.label}`));
      if (part.description) label.title = part.description;
      label.append(input, text);
      return label;
    }));
    const count = [...selected].filter(id => parts.some(part => part.id === id)).length;
    elements.scope.textContent = `${count} of ${parts.length}`;
    elements.selectAll.textContent = count === parts.length ? 'Clear all' : 'Select all';
  };

  const renderFeature = () => {
    const entry = entries.find(item => item.id === currentId);
    if (!entry) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'scenario-feature-button';
    button.setAttribute('aria-haspopup', 'dialog');
    button.append(art(entry), title(entry));
    elements.feature.replaceChildren(button);
  };

  const renderLibrary = () => {
    const query = elements.search.value.trim().toLowerCase();
    const categories = ['All', ...new Set(entries.map(entry => entry.category))];
    elements.categories.replaceChildren(...categories.map(item => {
      const button = document.createElement('button');
      button.type = 'button'; button.dataset.category = item; button.setAttribute('aria-pressed', String(item === category));
      button.textContent = item;
      return button;
    }));
    const visible = entries.filter(entry => (category === 'All' || entry.category === category)
      && [entry.id, entry.title, entry.category, entry.summary, ...entry.parts.flatMap(part => [part.label, part.description])]
        .join(' ').toLowerCase().includes(query));
    elements.choices.replaceChildren(...(visible.length ? visible.map(entry => {
      const button = document.createElement('button');
      button.type = 'button'; button.dataset.scenarioId = entry.id; button.setAttribute('aria-pressed', String(entry.id === currentId));
      button.append(art(entry), title(entry));
      return button;
    }) : [Object.assign(document.createElement('p'), { className: 'scenario-library-empty', textContent: 'No matching scenarios. Try a different search or category.' })]));
  };

  const render = (scenarios, id, partIds) => {
    entries = catalogue(scenarios);
    currentId = id;
    selectedParts = partIds;
    renderFeature(); renderParts();
  };

  elements.feature.addEventListener('click', event => { if (event.target.closest('button')) openLibrary(event.currentTarget.querySelector('button')); });
  if (elements.browse !== elements.feature) elements.browse.addEventListener('click', event => openLibrary(event.currentTarget));
  elements.close.addEventListener('click', () => elements.dialog.close());
  elements.dialog.addEventListener('close', () => {
    const silent = suppressCloseCallback;
    const selectedScenario = closedBySelection;
    suppressCloseCallback = false;
    closedBySelection = false;
    const trigger = returnFocus?.isConnected ? returnFocus : elements.feature.querySelector('button');
    trigger?.focus();
    if (!silent) callbacks.onLibraryClose?.({ selectedScenario });
  });
  elements.search.addEventListener('input', () => {
    renderLibrary();
    callbacks.onLibraryFilterChange?.({ category, query: elements.search.value });
  });
  elements.categories.addEventListener('click', event => {
    const button = event.target.closest('[data-category]');
    if (!button) return;
    category = button.dataset.category; renderLibrary();
    elements.categories.querySelector(`[data-category="${CSS.escape(category)}"]`)?.focus();
    callbacks.onLibraryFilterChange?.({ category, query: elements.search.value });
  });
  elements.choices.addEventListener('click', event => {
    const button = event.target.closest('[data-scenario-id]');
    if (!button) return;
    const id = button.dataset.scenarioId;
    const parts = partList(id, callbacks.scenarios, callbacks.getParts).map(part => part.id);
    selectedParts = parts;
    currentId = id;
    closedBySelection = true;
    elements.dialog.close();
    callbacks.onScenarioChange(id, parts);
  });
  elements.parts.addEventListener('change', event => {
    if (!event.target.matches('input[data-part-id]')) return;
    const parts = partList(currentId, callbacks.scenarios, callbacks.getParts).map(part => part.id);
    const selected = new Set([...elements.parts.querySelectorAll('input:checked')].map(input => input.dataset.partId));
    selectedParts = parts.filter(id => selected.has(id));
    const partId = event.target.dataset.partId;
    callbacks.onPartsChange(currentId, selectedParts);
    elements.parts.querySelector(`[data-part-id="${CSS.escape(partId)}"]`)?.focus();
  });
  elements.selectAll.addEventListener('click', () => {
    const parts = partList(currentId, callbacks.scenarios, callbacks.getParts).map(part => part.id);
    selectedParts = selectedParts?.length === parts.length ? [] : parts;
    callbacks.onPartsChange(currentId, selectedParts);
  });

  return {
    render,
    renderLibrary,
    openLibrary: options => openLibrary(elements.browse, options),
    closeLibrary,
    setLibraryFilters,
    isLibraryOpen: () => Boolean(elements.dialog.open),
  };
}

export { catalogue, imageUrl, imageClass };
