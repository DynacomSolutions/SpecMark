import { scenarios, materializeScenario } from './scenarios.js';
import { apiClient, isActive, requestBody } from './ui/runs.js';
import { browseHistory, chooseModels, changeSettings, recordReview } from './ui/dialogs.js';
import { examples, exampleHistory, exampleRun, replayFrame, reviewExample, saveExample } from './ui/example.js';
import { element, icon, modelMark, showRun, stateLabel } from './ui/view.js';

// Keep API requests rooted at /api when the app opens from /runs/<id>.
const api = apiClient((path, options) => fetch(new URL(path, location.origin), options));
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
const setupModel = id => models.find(model => model.id === id) ?? { id };
const isExampleRoute = () => location.pathname === '/runs/example';
const routeId = () => location.pathname.match(/^\/runs\/([^/]+)$/)?.[1];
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
let routeGeneration = 0;
let ready = false;
const localRuns = new Map();

function setScreen(showRun) {
  byId('setupScreen').hidden = showRun;
  byId('runScreen').hidden = !showRun;
  byId('topbar').hidden = showRun;
  if (showRun) byId('runPromptDetails').open = false;
}

function openRunPath() {
  const path = run.example ? '/runs/example' : `/runs/${encodeURIComponent(run.id)}`;
  if (location.pathname !== path || history.state?.runId !== run.id) {
    history.pushState({ runId: run.id, fromSetup: !routeId() || history.state?.fromSetup === true }, '', path);
  }
  setScreen(true);
}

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
  const viewing = !byId('runScreen').hidden;
  const locked = busy || (active && !live);
  const edited = prompt.value !== scenario.prompt;
  const unavailable = selected.some(id => !models.some(model => model.id === id));
  const count = selected.length;
  const modelLabel = count === 1 ? (setupModel(selected[0]).label ?? selected[0]) : `${count} models`;
  byId('models').replaceChildren(icon('layers'), element('span', '', modelLabel), icon('chevron'));
  byId('selectedModels').replaceChildren(...selected.map(id => {
    const model = setupModel(id);
    return element('span', 'model-name', modelMark(model), model.label ?? id);
  }));
  byId('resumeRun').hidden = !run || viewing;
  byId('runCancel').hidden = !active;
  byId('runCancel').disabled = busy;
  byId('runCancel').replaceChildren(icon('stop'), run?.example ? 'Stop replay' : 'Cancel run');
  byId('models').title = selected.map(id => setupModel(id).label ?? id).join(', ');
  byId('revision').textContent = `${scenario.id} · v${scenario.version}`;
  byId('checks').textContent = `${scenario.criteria.length} checks`;
  byId('custom').hidden = !edited;
  byId('custom').textContent = live ? 'Edited · Manual scoring' : 'Restore the sample to replay';
  byId('restore').hidden = !edited || locked;
  for (const id of ['models', 'settings', 'scenario']) byId(id).disabled = locked;
  for (const id of ['newRun', 'history']) byId(id).disabled = busy || (active && !live);
  byId('criteria').disabled = false;
  prompt.disabled = false;
  prompt.readOnly = locked;
  const ready = prompt.value.trim() && count && !unavailable && (live || !edited);
  runButton.disabled = busy || !ready || active;
  const label = live ? 'Start benchmark' : 'Start replay';
  runButton.title = `${label} (Ctrl or Command + Enter)`;
  runButton.replaceChildren(icon('run'), label);
  if (busy) byId('status').textContent = active ? 'Cancelling…' : 'Starting…';
  else if (run) byId('status').replaceChildren(stateLabel(run.status));
  else byId('status').textContent = 'Ready';
  if (unavailable) notice('A model from this run is unavailable. Choose a registered model to run again.');
}

function buildChecklist() {
  const pinned = scenario;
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
  byId('runPrompt').textContent = run?.prompt ?? prompt.value;
  byId('runSummary').textContent = run?.scenario.title ?? scenario.title;
  byId('mode').replaceChildren(icon(run?.example || !live ? 'flask' : 'activity'),
    run?.example || !live ? 'Simulated replay' : 'Live');
  if (run?.example && !isActive(run)) localRuns.set(run.id, run);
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
  setScreen(false);
}

function chooseScenario(id) {
  anchorUtc = live ? new Date().toISOString() : sampleAnchor;
  scenario = materializeScenario(id, anchorUtc);
  scenarioPicker.value = id;
  prompt.value = scenario.prompt;
  prompt.scrollTop = 0;
  buildChecklist();
  render();
}

function review(answers) {
  const original = run;
  recordReview(answers, original.scenario.criteria ?? [], async input => {
    const current = run?.id === original.id ? run : original;
    const updated = current.example ? reviewExample(current, input) : await api.review(current.id, input);
    if (current.example) saveExample(updated);
    if (run?.id === current.id) {
      run = updated;
      render();
      announce('Review saved.');
    }
  });
}

// Only the currently displayed run can update the view. Leaving a live run never cancels it.
function scheduleRefresh() {
  if (!live || run?.example || !isActive(run)) return;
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

function displaySaved(saved, navigate = true) {
  generation++;
  clearTimeout(refreshTimer);
  run = saved;
  if (!saved.example && isActive(saved)) rememberActive(saved.id);
  if (navigate) openRunPath();
  else setScreen(true);
  render();
  scheduleRefresh();
}

function selectedSettings() {
  const { byModel, ...shared } = settings;
  const entries = Object.entries(byModel ?? {}).filter(([id]) => selected.includes(id));
  return entries.length ? { ...shared, byModel: Object.fromEntries(entries) } : shared;
}

function replay() {
  clearResults();
  const record = exampleRun(scenario, selected, {
    id: `sample-${Date.now()}`, createdAt: new Date().toISOString(), anchorUtc, settings: selectedSettings(),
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
  openRunPath();
  render();
}

async function submitRun(cancel = false) {
  if (busy || (cancel ? !isActive(run) : runButton.disabled)) return;
  const cancelling = cancel;
  if (cancel && run.example) { stopPlayback?.(); return; }
  if (!live) { replay(); return; }

  generation++;
  clearTimeout(refreshTimer);
  const input = requestBody(scenario, anchorUtc, selected, prompt.value, selectedSettings());
  busy = true;
  notice();
  updateControls();
  try {
    run = cancelling ? await api.cancel(run.id) : await api.create(input);
    rememberActive(isActive(run) ? run.id : null);
    if (!cancelling) {
      lanes.scrollLeft = 0;
      openRunPath();
    }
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
prompt.addEventListener('input', updateControls);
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
  render();
});
byId('settings').onclick = () => changeSettings(live, settings, playbackSpeed, selected.map(setupModel), (values, speed) => {
  playbackSpeed = speed;
  if (JSON.stringify(values) === JSON.stringify(settings)) return;
  settings = values;
  render();
});
byId('history').onclick = () => browseHistory(live, live ? api.history : exampleHistory, async item => {
  const saved = live ? await api.run(item.id) : item;
  return () => displaySaved(saved);
});
byId('backToSetup').onclick = () => {
  if (history.state?.fromSetup) history.back();
  else {
    routeGeneration++;
    history.replaceState({}, '', '/');
    setScreen(false);
    updateControls();
  }
};
byId('runCancel').onclick = () => submitRun(true);
byId('resumeRun').onclick = () => { openRunPath(); render(); };
window.addEventListener('popstate', () => { if (ready) restoreRoute(); });

lanes.addEventListener('scroll', updateNavigation, { passive: true });
window.addEventListener('resize', updateNavigation);
for (const [name, direction] of [['previous', -1], ['next', 1]]) {
  byId(name).onclick = () => {
    const width = lanes.firstElementChild?.getBoundingClientRect().width ?? lanes.clientWidth;
    lanes.scrollBy({ left: direction * width, behavior: 'instant' });
  };
}
document.addEventListener('keydown', event => {
  if (event.isComposing || event.repeat || byId('dialog').open || byId('setupScreen').hidden) return;
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !isActive(run)) {
    event.preventDefault();
    if (!runButton.disabled) byId('composer').requestSubmit();
  }
});

async function restoreRoute() {
  const expected = ++routeGeneration;
  const id = routeId();
  notice();
  if (!id) {
    setScreen(false);
    updateControls();
    return;
  }
  try {
    const localId = history.state?.runId;
    const saved = isExampleRoute()
      ? (run?.example && run.id === localId ? run : null)
        ?? localRuns.get(localId) ?? exampleHistory().find(item => item.id === (localId ?? 'sample-preview'))
        ?? exampleRun(materializeScenario(defaultId, sampleAnchor), ['opus', 'astra', 'helium'],
          { id: 'sample-preview', createdAt: sampleAnchor, anchorUtc: sampleAnchor })
      : run?.id === id ? run : await api.run(id);
    if (expected !== routeGeneration) return;
    if (saved === run) { setScreen(true); render(); }
    else displaySaved(saved, false);
  } catch {
    if (expected !== routeGeneration) return;
    setScreen(false);
    notice('Could not open this saved run. Check run history.');
  }
}

async function start() {
  for (const item of scenarios) scenarioPicker.add(new Option(item.title, item.id));
  let config;
  try { config = await api.config(); }
  catch { /* A static copy supports local replay without an API. */ }
  live = Boolean(config?.configured && config.models?.length);
  models = live ? config.models : examples;
  selected = live ? [models[0].id] : ['opus', 'astra', 'helium'];
  chooseScenario(defaultId);
  ready = true;
  if (routeId()) await restoreRoute();
  else if (live) {
    let active;
    try { active = sessionStorage.getItem(activeKey); } catch { /* Storage can be disabled. */ }
    if (active) {
      try {
        run = await api.run(active);
        if (!isActive(run)) rememberActive(null);
        render();
        scheduleRefresh();
      } catch { notice('Could not reopen the active run. Check run history.'); }
    }
  }
}

start().catch(() => notice('Could not load the benchmark workspace. Reload the page to reconnect.'));
