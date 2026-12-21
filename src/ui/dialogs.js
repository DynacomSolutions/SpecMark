import { element, icon, action, modelMark, renderAnswer, stateLabel } from './view.js';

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

function open(symbol, title, controls, saveLabel, onSave, afterSave) {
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
      afterSave?.();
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
  const defaults = { placeholder: 'Provider default' };
  const byModel = settings.byModel ?? {};
  const numericFields = [
    ['Temperature', 'temperature', '0', 'any'],
    ['Maximum output tokens', 'maxTokens', '1', '1'],
    ['Route deadline (ms)', 'deadlineMs', '1', '1'],
    ['Request timeout (ms)', 'timeoutMs', '1', '1'],
    ['Route spend stop (USD)', 'maxCostUsd', '0', 'any'],
  ];
  const controls = live ? [] : [
    element('p', 'subtle', 'Replay uses simulated answers and usage. Model settings are saved with the replay.'),
    field('Playback speed (×)', 'speed', speed, { type: 'number', step: 'any', required: true }),
  ];
  for (const model of models) {
    const values = { ...settings, ...byModel[model.id] };
    const group = element('fieldset', 'model-settings', element('legend', '', modelMark(model), model.label ?? model.id));
    for (const [label, name, min, step] of numericFields) {
      group.append(field(label, `setting:${model.id}:${name}`, values[name], { ...defaults, type: 'number', min, step }));
    }
    if (model.efforts === undefined) {
      group.append(field('Reasoning effort', `setting:${model.id}:effort`, values.effort, defaults));
    } else if (model.efforts?.length) {
      const effort = element('select');
      effort.name = `setting:${model.id}:effort`;
      effort.append(new Option('Provider default', ''), ...model.efforts.map(value => new Option(value, value)));
      effort.value = model.efforts.includes(values.effort) ? values.effort : '';
      group.append(element('label', 'field', 'Reasoning effort', effort));
    }
    group.append(element('p', 'subtle', 'The spend stop checks known cost between requests. A single request may exceed it.'));
    controls.push(group);
  }
  open('manage', live ? 'Run settings' : 'Replay settings', controls, 'Apply', data => {
    const factor = live ? speed : Number(data.get('speed'));
    if (!Number.isFinite(factor) || factor <= 0) throw new Error('Enter a positive playback speed.');
    const next = { byModel: { ...byModel } };
    for (const model of models) {
      const values = {};
      for (const name of ['temperature', 'maxTokens', 'deadlineMs', 'timeoutMs', 'maxCostUsd', 'effort']) {
        const value = String(data.get(`setting:${model.id}:${name}`) ?? '').trim();
        if (value) values[name] = name === 'effort' ? value : Number(value);
      }
      if (Object.keys(values).length) next.byModel[model.id] = values;
      else delete next.byModel[model.id];
    }
    apply(next, factor);
  });
}

export function recordReview(answers, criteria, save) {
  const queue = [...answers];
  for (let index = queue.length - 1; index > 0; index--) {
    const next = Math.floor(Math.random() * (index + 1));
    [queue[index], queue[next]] = [queue[next], queue[index]];
  }
  let reviewer = '';
  const workspace = document.querySelector('main');
  const announcement = document.getElementById('announcement');
  const restoreWorkspace = () => {
    if (dialog.open) return;
    workspace.hidden = false;
    dialog.removeEventListener('close', restoreWorkspace);
    workspace.querySelector('.answer-review button')?.focus();
    announcement.textContent = 'Blind review closed.';
  };
  dialog.addEventListener('close', restoreWorkspace);
  workspace.hidden = true;

  function showNext() {
    const answer = queue.shift();
    if (!answer) return;
    const ratings = criteria.map(check => {
      const input = element('select');
      input.name = `rating:${check.id}`;
      input.required = true;
      input.append(new Option('Select a rating', ''), ...[1, 2, 3, 4, 5].map(value => new Option(String(value), value)));
      return element('label', 'field rating-field', check.label ?? check.id, input);
    });
    const controls = [
      renderAnswer(answer.output),
      element('p', 'subtle', criteria.length ? 'Rate each criterion from 1 (unmet) to 5 (fully met).' : 'Rate the answer from 0 to 100.'),
      ...(ratings.length ? ratings : [
        field('Score out of 100', 'score', '', { type: 'number', min: '0', max: '100', step: 'any', required: true }),
      ]),
      field('Reviewer', 'reviewer', reviewer, { required: true, autocomplete: 'off', placeholder: 'Name or alias' }),
      field('Reason', 'reason', '', { required: true, multiline: true, rows: 2 }),
    ];
    open('edit', 'Blind review', controls, queue.length ? 'Save and continue' : 'Save review', async data => {
      reviewer = data.get('reviewer').trim();
      const reason = data.get('reason').trim();
      if (!reviewer || !reason) throw new Error('Enter a reviewer and a reason.');
      const input = { modelId: answer.modelId, reviewer, reason };
      if (criteria.length) {
        input.ratings = Object.fromEntries(criteria.map(({ id }) => [id, Number(data.get(`rating:${id}`))]));
        if (Object.values(input.ratings).some(value => !Number.isInteger(value) || value < 1 || value > 5)) {
          throw new Error('Rate every criterion from 1 to 5.');
        }
        input.blind = true;
      } else input.score = Number(data.get('score'));
      await save(input);
    }, showNext);
  }

  showNext();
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
        if (list.inert) return;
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
