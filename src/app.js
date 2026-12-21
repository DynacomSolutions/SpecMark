import { scenarios, materializeScenario } from './scenarios.js';
import { apiClient, isActive, requestBody } from './ui/runs.js';
import { browseHistory, chooseModels, changeSettings, recordReview } from './ui/dialogs.js';
import { examples, exampleHistory, exampleRun, replayFrame, reviewExample, saveExample } from './ui/example.js';
import { element, icon, showRun, stateLabel } from './ui/view.js';

const api = apiClient();
const byId = id => document.getElementById(id);
const prompt = byId('prompt');
const scenarioPicker = byId('scenario');
const lanes = byId('lanes');
const runButton = byId('runButton');
const activeKey = 'specmark.active-run';
const sampleAnchor = '2026-12-22T23:30:00.000Z';
const defaultId = scenarios.find(s => s.id === 'BM-04')?.id ?? scenarios[0].id;
const modelFor = id => run?.models?.find(model => model.id === id)
  ?? models.find(model => model.id === id) ?? { id, label: id };
const announce = text => { byId('announcement').textContent = text; };

let live = false;
let models = [];
let selected = [];
let scenario;
let settings = {};
let anchorUtc;
let run;
let busy = false;
let playbackSpeed = 1;
let stopPlayback;
let refreshTimer;
let generation = 0;

function notice(text = '') {
  byId('notice').hidden = !text;
  byId('notice').textContent = text;
}

function rememberActive(id) {
  try {
    if (id) sessionStorage.setItem(activeKey, id);
    else sessionStorage.removeItem(activeKey);
  } catch {
    // History on the server remains available when session storage is disabled.
  }
}

function updateControls() {
  const active = isActive(run);
  const locked = busy || active;
  const edited = run ? run.customPrompt : prompt.value !== scenario.prompt;
  const recorded = run?.scenario ?? scenario;
  const archived = String(recorded.version) !== String(scenario.version) || recorded.id !== scenario.id;
  const unavailable = selected.some(id => !models.some(model => model.id === id));
  const count = selected.length;
  const modelLabel = count === 1 ? (modelFor(selected[0]).label ?? selected[0]) : `${count} models`;
  byId('models').replaceChildren(icon('layers'), element('span', '', modelLabel), icon('chevron'));
  byId('models').title = selected.map(id => modelFor(id).label ?? id).join(', ');
  byId('revision').textContent = `${recorded.id} · v${recorded.version}`;
  byId('checks').textContent = `${recorded.criteria.length} checks`;
  byId('custom').hidden = !edited;
  byId('custom').textContent = live ? 'Edited · Manual scoring' : 'Restore the sample to replay';
  byId('restore').hidden = !edited || locked;
  for (const id of ['models', 'settings', 'scenario']) byId(id).disabled = locked;
  for (const id of ['newRun', 'history']) byId(id).disabled = busy || (active && !live);
  byId('criteria').disabled = false;
  prompt.disabled = false;
  prompt.readOnly = locked;
  const ready = prompt.value.trim() && count && !archived && !unavailable && (live || !edited);
  runButton.disabled = busy || (!active && !ready);
  const label = active ? (live ? 'Cancel run' : 'Stop replay') : (live ? 'Run benchmark' : 'Replay example');
  runButton.title = active ? label : `${label} (Ctrl or Command + Enter)`;
  runButton.replaceChildren(icon(active ? 'stop' : 'run'), label);
  if (busy) byId('status').textContent = active ? 'Cancelling…' : 'Starting…';
  else if (run) byId('status').replaceChildren(stateLabel(run.status));
  else byId('status').textContent = 'Ready';
  if (archived) notice('This run uses an archived scenario. Select New run to use the current version.');
  else if (unavailable) notice('A model from this run is unavailable. Choose a registered model to run again.');
}

function buildChecklist() {
  const pinned = run?.scenario ?? scenario;
  const rows = element('ul', 'checks');
  for (const check of pinned.criteria) {
    rows.append(element('li', '', icon('task'), element('strong', '', check.id), element('span', '', check.label)));
  }
  byId('checklist').replaceChildren(element('h2', '', icon('shield'), 'Acceptance criteria'), rows);
}

function updateNavigation() {
  const overflow = lanes.scrollWidth - lanes.clientWidth;
  byId('navigation').hidden = overflow <= 1;
  byId('previous').disabled = lanes.scrollLeft <= 1;
  byId('next').disabled = lanes.scrollLeft >= overflow - 1;
}

function render() {
  updateControls();
  showRun({ run, selected, modelFor, lanes, benchmarkPanel: byId('benchmark'), review, announce });
  updateNavigation();
}

function clearResults() {
  generation++;
  clearTimeout(refreshTimer);
  stopPlayback = undefined;
  run = null;
  rememberActive(null);
  lanes.scrollLeft = 0;
  notice();
}

function chooseScenario(id) {
  clearResults();
  anchorUtc = live ? new Date().toISOString() : sampleAnchor;
  scenario = materializeScenario(id, anchorUtc);
  scenarioPicker.value = id;
  prompt.value = scenario.prompt;
  prompt.scrollTop = 0;
  buildChecklist();
  render();
}

function review(lane, model) {
  const original = run;
  recordReview(lane, model, !live, async input => {
    const updated = live ? await api.review(original.id, input) : reviewExample(original, input);
    if (!live) saveExample(updated);
    if (run === original) {
      run = updated;
      render();
      announce('Review saved.');
    }
  });
}

// Only the currently displayed run can update the view. Leaving a live run never cancels it.
function scheduleRefresh() {
  if (!live || !isActive(run)) return;
  const expected = generation;
  const id = run.id;
  refreshTimer = setTimeout(async () => {
    try {
      const next = await api.run(id);
      if (generation !== expected) return;
      run = next;
      if (!isActive(run)) rememberActive(null);
      notice();
      render();
    } catch {
      if (generation !== expected) return;
      notice('Connection interrupted. Retrying the status check. The server may still be running this benchmark.');
    }
    scheduleRefresh();
  }, 1000);
}

function displaySaved(saved) {
  clearResults();
  run = saved;
  const known = scenarios.some(item => item.id === saved.scenario.id);
  anchorUtc = saved.anchorUtc ?? saved.createdAt;
  scenario = materializeScenario(known ? saved.scenario.id : defaultId, anchorUtc);
  for (const option of [...scenarioPicker.options]) {
    if (option.disabled) option.remove();
  }
  if (!known) {
    const archived = new Option(saved.scenario.title, saved.scenario.id);
    archived.disabled = true;
    scenarioPicker.add(archived);
  }
  scenarioPicker.value = saved.scenario.id;
  selected = [...saved.modelIds];
  settings = { ...saved.settings };
  prompt.value = saved.prompt;
  prompt.scrollTop = 0;
  if (live && isActive(run)) rememberActive(run.id);
  buildChecklist();
  render();
  scheduleRefresh();
}

function replay() {
  clearResults();
  const record = exampleRun(scenario, selected, {
    id: `sample-${Date.now()}`, createdAt: new Date().toISOString(), anchorUtc,
  });
  const started = performance.now();
  const elapsed = () => Math.floor((performance.now() - started) * playbackSpeed);
  const expected = generation;
  let timer;
  function showFrame(cancel = false) {
    if (generation !== expected) return;
    const offset = elapsed();
    run = replayFrame(record, offset, cancel);
    render();
    if (!isActive(run)) {
      stopPlayback = undefined;
      try { saveExample(run); }
      catch { notice('The sample is visible, but this browser could not save it in history.'); }
      return;
    }
    const next = record.events[run.events.length];
    const gap = Date.parse(next.occurredAt) - Date.parse(record.createdAt) - offset;
    timer = setTimeout(showFrame, Math.ceil(gap / playbackSpeed));
  }
  stopPlayback = () => { clearTimeout(timer); showFrame(true); };
  showFrame();
}

async function submitRun() {
  if (busy || runButton.disabled) return;
  const cancelling = isActive(run);
  if (!live) {
    if (cancelling) stopPlayback();
    else replay();
    return;
  }

  generation++;
  clearTimeout(refreshTimer);
  const input = requestBody(scenario, anchorUtc, selected, prompt.value, settings);
  busy = true;
  notice();
  updateControls();
  try {
    run = cancelling ? await api.cancel(run.id) : await api.create(input);
    rememberActive(isActive(run) ? run.id : null);
    if (!cancelling) lanes.scrollLeft = 0;
  } catch (error) {
    const message = cancelling ? 'Could not confirm cancellation.' : 'Could not confirm the run. Check history before retrying.';
    notice(`${message} ${error.message}`);
  } finally {
    busy = false;
    render();
    scheduleRefresh();
  }
}

byId('composer').addEventListener('submit', event => {
  event.preventDefault();
  submitRun();
});
scenarioPicker.addEventListener('change', () => chooseScenario(scenarioPicker.value));
prompt.addEventListener('input', () => {
  if (run) {
    clearResults();
    buildChecklist();
    render();
  } else updateControls();
});
byId('restore').onclick = () => chooseScenario(scenario.id);
byId('expand').onclick = () => {
  const expanded = prompt.classList.toggle('expanded');
  const label = expanded ? 'Collapse prompt' : 'Expand prompt';
  const button = byId('expand');
  button.title = label;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-expanded', String(expanded));
  button.replaceChildren(icon(expanded ? 'collapse' : 'expand'));
};
byId('criteria').onclick = () => {
  const list = byId('checklist');
  list.hidden = !list.hidden;
  byId('criteria').setAttribute('aria-expanded', String(!list.hidden));
};
byId('newRun').onclick = () => {
  settings = {};
  selected = selected.filter(id => models.some(model => model.id === id));
  if (!selected.length) selected = models.slice(0, 1).map(model => model.id);
  chooseScenario(scenario.id);
  prompt.focus();
};
byId('models').onclick = () => chooseModels(models, selected, ids => {
  if (JSON.stringify(ids) === JSON.stringify(selected)) return;
  selected = ids;
  clearResults();
  buildChecklist();
  render();
});
byId('settings').onclick = () => changeSettings(live, settings, playbackSpeed, selected.map(modelFor), (values, speed) => {
  playbackSpeed = speed;
  if (JSON.stringify(values) === JSON.stringify(settings)) return;
  settings = values;
  clearResults();
  buildChecklist();
  render();
});
byId('history').onclick = () => browseHistory(live, live ? api.history : exampleHistory, async item => {
  const saved = live ? await api.run(item.id) : item;
  return () => displaySaved(saved);
});
lanes.addEventListener('scroll', updateNavigation, { passive: true });
window.addEventListener('resize', updateNavigation);
for (const [name, direction] of [['previous', -1], ['next', 1]]) {
  byId(name).onclick = () => {
    const width = lanes.firstElementChild?.getBoundingClientRect().width ?? lanes.clientWidth;
    lanes.scrollBy({ left: direction * width, behavior: 'instant' });
  };
}
document.addEventListener('keydown', event => {
  if (event.isComposing || event.repeat || byId('dialog').open) return;
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !isActive(run)) {
    event.preventDefault();
    if (!runButton.disabled) byId('composer').requestSubmit();
  }
});

async function start() {
  for (const item of scenarios) scenarioPicker.add(new Option(item.title, item.id));
  let config;
  try { config = await api.config(); }
  catch { /* A static copy supports local replay without an API. */ }
  live = Boolean(config?.configured && config.models?.length);
  models = live ? config.models : examples;
  selected = live ? [models[0].id] : ['opus', 'astra', 'helium'];
  byId('mode').replaceChildren(icon(live ? 'activity' : 'flask'),
    live ? 'Live gateway' : 'Simulated data · No model calls');
  if (!live) {
    const demo = materializeScenario(defaultId, sampleAnchor);
    displaySaved(exampleRun(demo, selected, { id: 'sample-preview', createdAt: sampleAnchor, anchorUtc: sampleAnchor }));
    return;
  }

  let active;
  try { active = sessionStorage.getItem(activeKey); } catch { /* Private sessions can disable storage. */ }
  if (active) {
    try {
      displaySaved(await api.run(active));
      return;
    } catch {
      chooseScenario(defaultId);
      notice('Could not reopen the active run. Check history to see its current status.');
      return;
    }
  }
  chooseScenario(defaultId);
}

start().catch(() => notice('Could not load the benchmark workspace. Reload the page to reconnect.'));
