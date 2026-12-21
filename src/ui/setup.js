import { action, element, modelMark } from './view.js';

export function effortChoices(model) {
  return (model.efforts ?? []).filter(value => !/^ultra[\s_-]*code$/i.test(value.trim()));
}

export function modelSetting(settings, id, name, value) {
  const entries = new Map(Object.entries(settings.byModel ?? {}));
  const values = { ...entries.get(id) };
  if (value) values[name] = value;
  else delete values[name];
  if (Object.keys(values).length) entries.set(id, values);
  else entries.delete(id);
  return { ...settings, byModel: Object.fromEntries(entries) };
}

export function selectedSettings(settings, selected) {
  const { byModel, ...shared } = settings;
  const entries = Object.entries(byModel ?? {}).filter(([id]) => selected.includes(id));
  return entries.length ? { ...shared, byModel: Object.fromEntries(entries) } : shared;
}

function createRow(model, labels, callbacks) {
  const name = model.label ?? model.id;
  const subtitle = model.steps?.map(step => labels.get(step) ?? step).join(' → ')
    || [model.provider, model.id].filter(Boolean).join(' · ');
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  checkbox.setAttribute('aria-label', `Use ${name}`);
  checkbox.onchange = () => callbacks.toggle(model.id, checkbox.checked);
  const mark = element('span', 'setup-model-mark', modelMark(model));
  mark.setAttribute('aria-hidden', 'true');
  const label = element('label', 'setup-model-label', checkbox, mark,
    element('span', 'setup-model-name', element('strong', '', name), element('small', '', subtitle)));
  const advanced = action(`Advanced settings for ${name}`, 'manage', () => callbacks.advanced(model), true);
  advanced.classList.add('settings-button');
  advanced.setAttribute('aria-haspopup', 'dialog');
  advanced.title = `Settings for ${name}`;
  const controls = element('div', 'setup-model-controls');
  const efforts = effortChoices(model);
  let effort;
  if (efforts.length) {
    effort = element('select');
    effort.setAttribute('aria-label', `Reasoning effort for ${name}`);
    effort.append(new Option('Default effort', ''), ...efforts.map(value => new Option(value, value)));
    effort.onchange = () => callbacks.effort(model.id, effort.value);
    controls.append(effort);
  }
  controls.append(advanced);
  const row = element('li', 'setup-model-row', label, controls);
  row.dataset.modelId = model.id;
  return { row, checkbox, effort, efforts, advanced, model, search: `${name} ${model.id} ${subtitle}`.toLowerCase() };
}

export function setupModelPicker({ list, filter, all, clear, empty, summary }, callbacks) {
  let catalogue;
  let rows = [];
  let selected = [];
  let locked = true;
  let visible = [];

  function filterRows() {
    const needle = filter.value.trim().toLowerCase();
    visible = rows.filter(item => {
      item.row.hidden = !item.search.includes(needle);
      return !item.row.hidden;
    });
    empty.hidden = !catalogue || visible.length > 0;
    all.disabled = locked || visible.every(item => item.checkbox.checked);
    clear.disabled = locked || visible.every(item => !item.checkbox.checked);
  }

  filter.oninput = filterRows;
  filter.onkeydown = event => {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) event.preventDefault();
  };
  all.onclick = () => callbacks.select([...new Set([...selected, ...visible.map(item => item.model.id)])]);
  clear.onclick = () => {
    const hidden = new Set(rows.filter(item => item.row.hidden).map(item => item.model.id));
    callbacks.select(selected.filter(id => hidden.has(id)));
  };

  return (models, selection, settings, disabled) => {
    if (catalogue !== models) {
      catalogue = models;
      const labels = new Map(models.map(model => [model.id, model.label ?? model.id]));
      rows = models.map(model => createRow(model, labels, callbacks));
      list.replaceChildren(...rows.map(item => item.row));
    }
    selected = selection;
    locked = disabled;
    filter.disabled = locked;
    for (const { checkbox, effort, efforts, advanced, model } of rows) {
      const checked = selected.includes(model.id);
      checkbox.checked = checked;
      checkbox.disabled = locked;
      if (effort) {
        const value = Object.hasOwn(settings.byModel ?? {}, model.id) ? settings.byModel[model.id]?.effort : undefined;
        effort.value = efforts.includes(value) ? value : '';
        effort.disabled = locked || !checked;
      }
      advanced.disabled = locked || !checked;
    }
    const label = `${selected.length} selected`;
    if (summary.textContent !== label) summary.textContent = label;
    filterRows();
  };
}
