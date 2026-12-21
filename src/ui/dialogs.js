import { element, icon, action, modelMark, stateLabel } from './view.js';
import { settingsFrom, laneScore, formatNumber } from './runs.js';

const dialog = document.getElementById('dialog');
const form = document.getElementById('dialogForm');
const dismiss = document.getElementById('dismiss');
dismiss.addEventListener('click', () => dialog.close());

function field(label, name, value, attributes = {}) {
  const { multiline = false, ...props } = attributes;
  const input = element(multiline ? 'textarea' : 'input');
  Object.assign(input, { name, value: value ?? '', ...props });
  return element('label', 'field', label, input);
}

function open(symbol, title, controls, saveLabel, onSave) {
  document.getElementById('dialogTitle').replaceChildren(icon(symbol), title);
  const error = element('p', 'dialog-error');
  error.setAttribute('role', 'alert');
  const submit = element('button', 'primary', icon('check'), saveLabel);
  submit.type = 'submit';
  form.replaceChildren(...controls, error);
  if (saveLabel) {
    const cancel = action('Cancel', 'cross', () => dialog.close());
    form.append(element('footer', '', cancel, submit));
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (!onSave || submit.disabled) return;
    error.textContent = '';
    submit.disabled = dismiss.disabled = true;
    dialog.oncancel = event => event.preventDefault();
    try {
      await onSave(new FormData(form));
      dialog.close();
    } catch (reason) {
      error.textContent = reason.message;
    } finally {
      submit.disabled = dismiss.disabled = false;
      dialog.oncancel = null;
    }
  };
  dialog.showModal();
  return submit;
}

export function chooseModels(models, selected, apply) {
  const filter = element('input');
  filter.type = 'search';
  filter.placeholder = 'Filter models and routes';
  filter.setAttribute('aria-label', 'Filter models and routes');
  const options = element('div', 'options');
  const choices = models.map(model => {
    const input = element('input');
    Object.assign(input, { type: 'checkbox', name: 'model', value: model.id, checked: selected.includes(model.id) });
    const subtitle = model.steps?.map(id => models.find(item => item.id === id)?.label || id).join(' → ')
      || [model.provider, model.id].filter(Boolean).join(' · ');
    const text = element('span', '', element('strong', '', model.label ?? model.id), element('small', '', subtitle));
    const option = element('label', 'option', modelMark(model), text, input);
    options.append(option);
    return { input, option };
  });
  const empty = element('p', 'empty', 'No matching models.');
  options.append(empty);
  const all = action('Select all', 'layers', () => toggle(true));
  const none = action('Clear', 'cross', () => toggle(false));
  const search = element('label', 'search', icon('search'), filter);
  const controls = [search, element('div', 'select-actions', all, none), options];
  const submit = open('layers', 'Models and routes', controls, 'Apply', data => apply(data.getAll('model')));
  function refresh() {
    const count = choices.filter(({ input }) => input.checked).length;
    submit.replaceChildren(icon('check'), `Use ${count} model${count === 1 ? '' : 's'}`);
    submit.disabled = count === 0;
    const visible = choices.filter(({ option }) => !option.hidden);
    empty.hidden = visible.length > 0;
    all.disabled = visible.every(({ input }) => input.checked);
    none.disabled = visible.every(({ input }) => !input.checked);
  }
  function toggle(checked) {
    for (const { input, option } of choices) if (!option.hidden) input.checked = checked;
    refresh();
  }
  filter.oninput = () => {
    for (const { option } of choices) {
      option.hidden = !option.textContent.toLowerCase().includes(filter.value.trim().toLowerCase());
    }
    refresh();
  };
  options.onchange = refresh;
  refresh();
  filter.focus();
}

export function changeSettings(live, settings, speed, models, apply) {
  if (!live) {
    const controls = [
      element('p', 'subtle', 'Replay uses sample transcripts and timings. It does not send prompts to a model.'),
      field('Playback speed (×)', 'speed', speed, { type: 'number', step: 'any', required: true }),
    ];
    open('manage', 'Playback settings', controls, 'Apply', data => {
      const factor = Number(data.get('speed'));
      if (!Number.isFinite(factor) || factor <= 0) throw new Error('Enter a positive playback speed.');
      apply({}, factor);
    });
    return;
  }

  const defaults = { placeholder: 'Provider default' };
  const efforts = new Set(models.flatMap(model => model.efforts || []));
  const effort = field('Reasoning effort', 'effort', settings.effort, defaults);
  if (efforts.size) {
    const choices = element('datalist');
    choices.id = 'efforts';
    for (const value of efforts) choices.append(new Option(value, value));
    effort.querySelector('input').setAttribute('list', choices.id);
    effort.append(choices);
  }
  const controls = [
    element('p', 'subtle', 'Settings apply to every selected model. Leave a field blank to use its provider default.'),
    effort,
    field('Temperature', 'temperature', settings.temperature, { ...defaults, type: 'number', min: '0', step: 'any' }),
    field('Maximum output tokens', 'maxTokens', settings.maxTokens, { ...defaults, type: 'number', min: '1', step: '1' }),
  ];
  open('manage', 'Run settings', controls, 'Apply', data => apply(settingsFrom(data), speed));
}

export function recordReview(lane, model, example, save) {
  const controls = [
    element('p', 'subtle', `Automatic score ${formatNumber(lane.evaluation?.score)} / 100. ` +
      (example ? 'Sample reviews are stored in this browser.' : 'Your review is stored with this run.')),
    field('Score out of 100', 'score', laneScore(lane), { type: 'number', min: '0', max: '100', step: 'any', required: true }),
    field('Reviewer', 'reviewer', '', { required: true, autocomplete: 'off', placeholder: 'Name or alias' }),
    field('Reason', 'reason', '', { required: true, multiline: true, rows: 3, placeholder: 'Explain your score against the criteria' }),
  ];
  open('edit', `Score ${model.label ?? model.id}`, controls, 'Save review', async data => {
    const reviewer = data.get('reviewer').trim();
    const reason = data.get('reason').trim();
    if (!reviewer || !reason) throw new Error('Enter a reviewer and a reason.');
    await save({ modelId: lane.modelId, reviewer, reason, score: Number(data.get('score')) });
  });
}

export async function browseHistory(live, load, select) {
  const list = element('div', 'options', element('p', 'subtle', 'Loading runs…'));
  const description = live ? 'Previous runs and reviews' : 'Simulated runs saved in this browser';
  open('history', 'Run history', [element('p', 'subtle', description), list]);
  try {
    const runs = await load();
    list.replaceChildren();
    if (!runs.length) list.append(element('p', 'empty', live ? 'No runs yet.' : 'Replay an example to save it here.'));
    for (const run of runs) {
      const { title, id, version } = run.scenario;
      const created = new Date(run.createdAt).toLocaleString();
      const count = run.modelIds.length;
      const date = element('small', '', `${created} · ${count} model${count === 1 ? '' : 's'} · v${version}`);
      const titleBlock = element('span', '', element('strong', '', title ?? id), date);
      const item = element('button', 'history-row', icon('history'), titleBlock, stateLabel(run.status));
      item.type = 'button';
      item.onclick = async () => {
        if (list.hasAttribute('inert')) return;
        list.inert = true;
        try {
          const show = await select(run);
          if (dialog.open && list.isConnected) {
            show();
            dialog.close();
          }
        } catch (error) {
          if (list.isConnected) form.querySelector('.dialog-error').textContent = error.message;
        } finally {
          list.inert = false;
        }
      };
      list.append(item);
    }
  } catch (error) {
    list.replaceChildren(element('p', 'empty', `Could not load history. ${error.message}`));
  }
}
