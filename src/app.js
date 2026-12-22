import { scenarios, materializeScenario, scenarioParts } from './scenarios.js';
import { apiClient, duration, isActive, requestBody, runSpendText, wallMs } from './ui/runs.js';
import { browseHistory, changeSettings, recordReview } from './ui/dialogs.js';
import { answerExample, examples, exampleHistory, exampleRun, replayFrame, reviewExample, saveExample } from './ui/example.js';
import { pendingQuestions, questionEditor, timingText, waitingForRun, waitingIndicator } from './ui/questions.js';
import { element, icon, laneNavigation, showRun, stateLabel, updateLiveTimers } from './ui/view.js';
import { modelSetting, selectedSettings, setupModelPicker } from './ui/setup.js';
import { createScenarioPicker } from './ui/scenario-picker.js';

// Keep API requests rooted at /api when the app opens from /runs/<id>.
const api = apiClient((path, options) => fetch(new URL(path, location.origin), options));
const byId = id => document.getElementById(id);
const prompt = byId('prompt');
const scenarioPicker = byId('scenario');
const lanes = byId('lanes');
const runButton = byId('runButton');
const autoAnswer = byId('answerAutomatically');
const questionMode = () => autoAnswer.checked ? 'auto' : 'ask';
const editor = questionEditor(element);
const showWaiting = waitingIndicator(byId('waitingQuestions'), lanes);
const activeKey = 'specmark.active-run';
const replayKey = 'specmark.active-replay';
const sampleAnchor = '2026-12-22T23:30:00.000Z';
const defaultId = scenarios.find(s => s.id === 'BM-09')?.id
  ?? scenarios.find(s => s.id === 'BM-08')?.id
  ?? scenarios.find(s => s.id === 'BM-04')?.id ?? scenarios[0].id;
const modelFor = id => run?.models?.find(model => model.id === id)
  ?? models.find(model => model.id === id) ?? { id, label: id };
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
let refreshingModels = false;
let playbackSpeed = 1;
let stopPlayback;
let replyToReplay;
let refreshTimer;
let liveTickTimer;
let generation = 0;
let routeGeneration = 0;
let ready = false;
let authMode = 'open';
let authUser = null;
let authBusy = false;
let appInitialized = false;
const promptDrafts = new Map();
const partSelections = new Map();
let generatedPrompt = '';
const localRuns = new Map();

function partsFor(id) {
  try { return scenarioParts(id); }
  catch { return scenarios.find(item => item.id === id)?.criteria?.map(criterion => ({
    id: criterion.id, label: criterion.label, description: criterion.label,
  })) ?? []; }
}

function selectedPartIds(id) {
  const all = partsFor(id).map(part => part.id);
  const selectedIds = partSelections.get(id);
  return selectedIds === undefined ? all : selectedIds.filter(partId => all.includes(partId));
}

const scenarioBrowser = createScenarioPicker({
  feature: byId('scenarioFeature'), parts: byId('scenarioParts'), scope: byId('scenarioScope'),
  selectAll: byId('selectAllScenarioParts'), browse: byId('browseScenarios'),
  dialog: byId('scenarioLibrary'), close: byId('closeScenarioLibrary'), search: byId('scenarioLibrarySearch'),
  categories: byId('scenarioCategories'), choices: byId('scenarioChoices'),
}, {
  scenarios, getParts: partsFor,
  onScenarioChange(id, parts) {
    if (!partSelections.has(id)) partSelections.set(id, parts);
    chooseScenario(id);
  },
  onPartsChange(id, parts) {
    partSelections.set(id, parts);
    chooseScenario(id);
  },
});
const updateModelPicker = setupModelPicker({
  list: byId('setupModelList'), filter: byId('modelFilter'), all: byId('selectAllModels'),
  clear: byId('clearModels'), empty: byId('modelFilterEmpty'), summary: byId('modelSelectionSummary'),
  providers: byId('modelProviderFilters'),
}, {
  toggle(id, checked) {
    selected = checked ? [...new Set([...selected, id])] : selected.filter(item => item !== id);
    updateControls();
  },
  select(ids) {
    selected = ids;
    updateControls();
  },
  setting(id, name, value) {
    settings = modelSetting(settings, id, name, value);
    updateControls();
  },
  effort(id, value) {
    settings = modelSetting(settings, id, 'effort', value);
    updateControls();
  },
  mode(id, value) {
    settings = modelSetting(settings, id, 'mode', value);
    updateControls();
  },
});

function applySettings(values, speed) {
  settings = values;
  playbackSpeed = speed;
  updateControls();
}

function showAuthError(message = '') {
  byId('authError').hidden = !message;
  byId('authError').textContent = message;
}

function renderSessionControls() {
  const show = authMode === 'tailscale' && Boolean(authUser);
  byId('sessionControls').hidden = !show;
  if (show) {
    const label = authUser.displayName || authUser.loginName;
    const userEl = byId('sessionUser');
    userEl.textContent = label;
    userEl.title = authUser.loginName;
  }
}

function setAuthButtonBusy(pending) {
  const button = byId('tailscaleSignIn');
  button.disabled = pending;
  button.replaceChildren(icon('shield'), element('span', '', pending ? 'Signing in…' : 'Sign in with Tailscale'));
}

function showAuthScreen(message = '') {
  byId('topbar').hidden = true;
  byId('setupScreen').hidden = true;
  byId('runScreen').hidden = true;
  byId('notice').hidden = true;
  byId('authScreen').hidden = false;
  setAuthButtonBusy(authBusy);
  showAuthError(message);
}

function hideAuthScreen() {
  byId('authScreen').hidden = true;
  showAuthError();
  renderSessionControls();
}

async function attemptTailscaleSignIn() {
  if (authBusy) return;
  authBusy = true;
  setAuthButtonBusy(true);
  showAuthError();
  try {
    const result = await api.tailscaleSignIn();
    if (!result?.authenticated) throw new Error('Tailscale sign-in did not establish a session.');
    authUser = result.user ?? null;
    authBusy = false;
    setAuthButtonBusy(false);
    hideAuthScreen();
    await initWorkspace();
  } catch (error) {
    authBusy = false;
    setAuthButtonBusy(false);
    showAuthScreen(error?.message || 'Sign in with Tailscale failed.');
  }
}

async function signOut() {
  const button = byId('signOut');
  button.disabled = true;
  try { await api.logout(); } catch { /* Clear local view even if server already expired the session. */ }
  button.disabled = false;
  authUser = null;
  ready = false;
  clearResults();
  renderSessionControls();
  showAuthScreen();
}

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
  const modelCount = selected.length;
  const stepCount = (partSelections.get(scenario.id) ?? partsFor(scenario.id).map(part => part.id)).length;
  updateModelPicker(models, selected, settings, locked);
  byId('resumeRun').hidden = !run || viewing;
  byId('runCancel').hidden = !active;
  byId('runCancel').disabled = busy;
  byId('runCancel').replaceChildren(icon('stop'), run?.example ? 'Stop replay' : 'Cancel run');
  byId('revision').textContent = `${scenario.id} · v${scenario.version}`;
  byId('checks').textContent = `Acceptance checks (${stepCount})`;
  byId('custom').hidden = !edited;
  byId('custom').textContent = live ? 'Edited · Manual scoring' : 'Restore the sample to replay';
  byId('restore').hidden = !edited || locked;
  for (const id of ['settings', 'scenario', 'browseScenarios', 'answerAutomatically']) byId(id).disabled = locked;
  byId('settings').hidden = live;
  const refreshButton = byId('refreshModels');
  refreshButton.hidden = !live;
  refreshButton.disabled = locked || refreshingModels;
  refreshButton.replaceChildren(icon('reset'), element('span', '', refreshingModels ? 'Refreshing…' : 'Refresh'));
  for (const id of ['newRun', 'history']) byId(id).disabled = busy || (active && !live);
  byId('criteria').disabled = false;
  prompt.disabled = false;
  prompt.readOnly = locked;
  const featureButton = byId('scenarioFeature').querySelector('button');
  if (featureButton) featureButton.disabled = locked;
  for (const input of byId('scenarioParts').querySelectorAll('input')) input.disabled = locked;
  byId('selectAllScenarioParts').disabled = locked;
  const ready = prompt.value.trim() && modelCount && stepCount && !unavailable && (live || !edited);
  runButton.disabled = busy || !ready || active;
  const label = live ? 'Start benchmark' : 'Start replay';
  runButton.title = `${label} (Ctrl or Command + Enter)`;
  runButton.replaceChildren(icon('run'), label);
  if (busy) byId('status').textContent = active ? 'Cancelling…' : 'Starting…';
  else if (waitingForRun(run)) byId('status').textContent = 'Run waiting for answers';
  else if (run) byId('status').replaceChildren(stateLabel(run.status));
  else byId('status').textContent = 'Ready';
  if (unavailable) notice('A model from this run is unavailable. Choose a registered model to run again.');
  else if (!stepCount) notice('Select at least one step before starting the benchmark.');
  else if (byId('notice').textContent === 'Select at least one step before starting the benchmark.') notice();
}

function buildChecklist() {
  const pinned = scenario;
  const rows = element('ul', 'checks');
  for (const check of selectedPartIds(pinned.id).length ? pinned.criteria : []) {
    rows.append(element('li', '', icon('task'), element('strong', '', check.id), element('span', '', check.label)));
  }
  byId('checklist').replaceChildren(rows);
}

function updateNavigation() {
  const { previous, next } = laneNavigation(lanes);
  byId('navigation').hidden = previous === undefined && next === undefined;
  byId('previous').disabled = previous === undefined;
  byId('next').disabled = next === undefined;
}

function syncLiveTimer() {
  if (isActive(run)) {
    if (!liveTickTimer) {
      liveTickTimer = setInterval(() => {
        if (!isActive(run)) {
          clearInterval(liveTickTimer);
          liveTickTimer = undefined;
          return;
        }
        updateLiveTimers(lanes);
        const timing = [
          `Wall ${duration(wallMs(run))}`,
          timingText({ activeMs: run.activeMs, humanWaitMs: run.humanWaitMs }),
          runSpendText(run),
        ].filter(Boolean).join(' · ');
        byId('runTiming').textContent = timing ?? '';
        byId('runTiming').hidden = !timing;
      }, 1000);
    }
  } else if (liveTickTimer) {
    clearInterval(liveTickTimer);
    liveTickTimer = undefined;
  }
}

function render() {
  updateControls();
  byId('runPrompt').textContent = run?.prompt ?? prompt.value;
  byId('runSummary').textContent = run?.scenario.title ?? scenario.title;
  byId('mode').replaceChildren(icon(run?.example || !live ? 'flask' : 'activity'),
    run?.example || !live ? 'Simulated replay' : 'Live');
  const timing = run && [
    `Wall ${duration(wallMs(run))}`,
    timingText({ activeMs: run.activeMs, humanWaitMs: run.humanWaitMs }),
    runSpendText(run),
  ].filter(Boolean).join(' · ');
  byId('runTiming').textContent = timing ?? '';
  byId('runTiming').hidden = !timing;
  if (run?.example && !isActive(run)) localRuns.set(run.id, run);
  showRun({ run, selected, modelFor, lanes, benchmarkPanel: byId('benchmark'), review, saveReview, announce, editor, answer, busy });
  showWaiting(run);
  updateNavigation();
  syncLiveTimer();
}

function clearResults() {
  generation++;
  clearTimeout(refreshTimer);
  clearInterval(liveTickTimer);
  liveTickTimer = undefined;
  stopPlayback = undefined;
  replyToReplay = undefined;
  run = null;
  rememberActive(null);
  lanes.scrollLeft = 0;
  notice();
  setScreen(false);
}

function chooseScenario(id, { stashDraft = true } = {}) {
  if (stashDraft && scenario && prompt.value !== generatedPrompt) {
    promptDrafts.set(scenario.id, prompt.value);
  }
  anchorUtc = live ? new Date().toISOString() : sampleAnchor;
  const partIds = selectedPartIds(id);
  scenario = partIds.length ? materializeScenario(id, anchorUtc, partIds) : materializeScenario(id, anchorUtc);
  scenarioPicker.value = id;
  prompt.value = promptDrafts.get(id) ?? scenario.prompt;
  generatedPrompt = scenario.prompt;
  prompt.scrollTop = 0;
  if (!partSelections.has(id)) partSelections.set(id, partIds);
  scenarioBrowser.render(scenarios, id, partIds);
  buildChecklist();
  render();
}

async function saveReview(original, input) {
  const current = run?.id === original.id ? run : original;
  const updated = current.example ? reviewExample(current, input) : await api.review(current.id, input);
  if (current.example) {
    localRuns.set(current.id, updated);
    try { saveExample(updated); }
    catch { notice('This review is visible for this session. Browser storage is unavailable.'); }
  }
  if (run?.id === current.id) {
    run = updated;
    render();
    announce('Review saved.');
  }
}

function review(answers) {
  const original = run;
  recordReview(answers, original.scenario.reviewCriteria ?? original.scenario.criteria ?? [],
    input => saveReview(original, input), original);
}

function applySnapshot(next, expected) {
  if (generation !== expected || next.id !== run?.id) return false;
  const sequence = snapshot => snapshot.events?.at(-1)?.sequence ?? 0;
  if (sequence(next) < sequence(run) || (!isActive(run) && isActive(next))) return false;
  run = next;
  if (!isActive(run)) rememberActive(null);
  notice();
  render();
  return true;
}

async function answer(runId, questionId, text) {
  if (busy || run?.id !== runId || !pendingQuestions(run).some(question => question.id === questionId)) {
    throw new Error('This question is no longer available.');
  }
  if (run.example) {
    if (!replyToReplay) throw new Error('Start a new replay to answer the simulated question.');
    replyToReplay(questionId, text);
    announce('Simulated answer sent.');
    return;
  }
  const expected = generation;
  try {
    const next = await api.answer(runId, questionId, text);
    if (applySnapshot(next, expected)) announce('Answer sent.');
  } catch (error) {
    if (generation === expected) {
      const next = await api.run(runId).catch(() => null);
      if (next && applySnapshot(next, expected) && !pendingQuestions(next).some(question => question.id === questionId)) {
        announce('This question has closed.');
        return;
      }
    }
    throw error;
  }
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
      applySnapshot(next, expected);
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

function replay() {
  clearResults();
  const record = exampleRun(scenario, selected, {
    id: `sample-${Date.now()}`, createdAt: new Date().toISOString(), anchorUtc,
    settings: selectedSettings(settings, selected), questionMode: questionMode(),
  });
  playReplay(record, playbackSpeed);
  openRunPath();
  render();
}

function playReplay(initial, speed) {
  let record = initial;
  const started = performance.now();
  const initialElapsed = Math.max(0, Date.now() - Date.parse(record.createdAt)) * speed;
  const elapsed = () => Math.floor(initialElapsed + (performance.now() - started) * speed);
  const expected = generation;
  let timer;
  function rememberReplay(active) {
    try {
      if (active) sessionStorage.setItem(replayKey, JSON.stringify({ record, speed }));
      else sessionStorage.removeItem(replayKey);
    } catch { /* Replay can run without session storage. */ }
  }
  function showFrame(cancel = false) {
    if (generation !== expected) return;
    const offset = elapsed();
    run = replayFrame(record, offset, cancel);
    render();
    if (!isActive(run)) {
      stopPlayback = undefined;
      replyToReplay = undefined;
      rememberReplay(false);
      try { saveExample(run); }
      catch { notice('The sample is visible, but this browser could not save it in history.'); }
      return;
    }
    const startedAt = Date.parse(record.createdAt);
    const waiting = run.pendingQuestions?.[0];
    const next = record.events.find(event => Date.parse(event.occurredAt) > startedAt + offset
      && event.laneId !== waiting?.laneId);
    const gap = next ? (Date.parse(next.occurredAt) - startedAt - offset) / speed : Infinity;
    timer = setTimeout(showFrame, Math.min(1000, Math.ceil(gap)));
  }
  replyToReplay = (id, text) => {
    record = answerExample(record, id, text, elapsed());
    rememberReplay(true);
    clearTimeout(timer);
    showFrame();
  };
  stopPlayback = () => { clearTimeout(timer); showFrame(true); };
  rememberReplay(true);
  showFrame();
}

async function submitRun(cancel = false) {
  if (busy || (cancel ? !isActive(run) : runButton.disabled)) return;
  const cancelling = cancel;
  if (cancel && run.example) { stopPlayback?.(); return; }
  if (!live) { replay(); return; }

  generation++;
  clearTimeout(refreshTimer);
  const input = requestBody(scenario, anchorUtc, selected, prompt.value, selectedSettings(settings, selected), questionMode());
  busy = true;
  notice();
  render();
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
prompt.addEventListener('input', () => {
  if (scenario && prompt.value === generatedPrompt) promptDrafts.delete(scenario.id);
  else if (scenario) promptDrafts.set(scenario.id, prompt.value);
  updateControls();
});
function updateQuestionMode() {
  byId('questionModeHelp').textContent = autoAnswer.checked
    ? 'Routine questions are answered automatically. Approvals still need you.'
    : 'The affected work pauses until you answer a question.';
}
autoAnswer.addEventListener('change', updateQuestionMode);
byId('restore').onclick = () => {
  promptDrafts.delete(scenario.id);
  chooseScenario(scenario.id, { stashDraft: false });
};
byId('expand').onclick = () => {
  const expanded = prompt.classList.toggle('expanded');
  const label = expanded ? 'Collapse prompt' : 'Expand prompt';
  const button = byId('expand');
  button.title = label;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-expanded', String(expanded));
  button.replaceChildren(icon(expanded ? 'collapse' : 'expand'));
};
function showChecklist(show) {
  byId('checklist').hidden = !show;
  byId('criteria').setAttribute('aria-expanded', String(show));
}
const compactSetup = window.matchMedia?.('(max-width: 50rem)');
const defaultChecklist = () => showChecklist(!compactSetup?.matches);
byId('criteria').onclick = () => {
  // Once the user chooses, keep their preference across orientation changes.
  compactSetup?.removeEventListener?.('change', defaultChecklist);
  showChecklist(byId('checklist').hidden);
};
byId('newRun').onclick = () => {
  settings = {};
  autoAnswer.checked = true;
  updateQuestionMode();
  selected = selected.filter(id => models.some(model => model.id === id));
  if (!selected.length) selected = models.slice(0, 1).map(model => model.id);
  promptDrafts.clear();
  partSelections.clear();
  chooseScenario(scenario.id, { stashDraft: false });
};
byId('settings').onclick = () => changeSettings(live, settings, playbackSpeed, null, applySettings);
byId('refreshModels').onclick = async () => {
  if (!live || refreshingModels) return;
  refreshingModels = true;
  notice();
  updateControls();
  try {
    const refreshed = await api.refreshModels();
    if (refreshed?.models?.length) {
      models = refreshed.models;
      selected = selected.filter(id => models.some(model => model.id === id));
      if (!selected.length) selected = [models[0].id];
      announce(`Models refreshed (${models.length} available).`);
    }
  } catch (error) {
    notice(`Could not refresh models. ${error.message}`);
  } finally {
    refreshingModels = false;
    updateControls();
  }
};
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
byId('tailscaleSignIn').onclick = () => attemptTailscaleSignIn();
byId('signOut').onclick = () => signOut();
window.addEventListener('popstate', () => { if (ready) restoreRoute(); });

lanes.addEventListener('scroll', updateNavigation, { passive: true });
window.addEventListener('resize', updateNavigation);
for (const name of ['previous', 'next']) {
  byId(name).onclick = () => {
    const left = laneNavigation(lanes)[name];
    if (left !== undefined) lanes.scrollTo({ left, behavior: 'instant' });
    updateNavigation();
  };
}
document.addEventListener('keydown', event => {
  if (event.isComposing || event.repeat || byId('dialog').open || byId('scenarioLibrary').open || byId('setupScreen').hidden) return;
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
    if (isExampleRoute() && localId && run?.id !== localId) {
      let replayState;
      try { replayState = JSON.parse(sessionStorage.getItem(replayKey)); }
      catch { /* Saved examples remain available when session storage is disabled. */ }
      if (replayState?.record?.example && replayState.record.id === localId
        && Number.isFinite(replayState.speed) && replayState.speed > 0) {
        generation++;
        clearTimeout(refreshTimer);
        setScreen(true);
        playReplay(replayState.record, replayState.speed);
        return;
      }
    }
    const saved = isExampleRoute()
      ? (run?.example && run.id === localId ? run : null)
        ?? localRuns.get(localId) ?? exampleHistory().find(item => item.id === (localId ?? 'sample-preview'))
        ?? exampleRun(materializeScenario(defaultId, sampleAnchor), ['opus', 'astra', 'helium'],
          { id: 'sample-preview', createdAt: sampleAnchor, anchorUtc: sampleAnchor, questionMode: 'auto' })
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

async function initWorkspace() {
  if (!appInitialized) {
    defaultChecklist();
    compactSetup?.addEventListener?.('change', defaultChecklist);
    for (const item of scenarios) scenarioPicker.add(new Option(item.title, item.id));
    appInitialized = true;
  }
  setScreen(false);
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

async function start() {
  let session;
  try { session = await api.session(); }
  catch { /* A static copy supports local replay without an API. */ }
  authMode = session?.authMode ?? 'open';
  authUser = session?.user ?? null;
  if (authMode === 'tailscale' && !session?.authenticated) {
    showAuthScreen();
    if (session?.automaticTailscaleEntry) {
      await attemptTailscaleSignIn();
    }
    return;
  }
  hideAuthScreen();
  await initWorkspace();
}

start().catch(() => notice('Could not load the benchmark workspace. Reload the page to reconnect.'));
