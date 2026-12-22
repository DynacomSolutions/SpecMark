import { scenarios, materializeScenario, scenarioParts } from './scenarios.js';
import { apiClient, duration, isActive, requestBody, runSpendText, wallMs } from './ui/runs.js';
import { browseHistory, changeSettings, recordReview } from './ui/dialogs.js';
import { answerExample, examples, exampleHistory, exampleRun, replayFrame, reviewExample, saveExample } from './ui/example.js';
import { pendingQuestions, questionEditor, timingText, waitingForRun, waitingIndicator } from './ui/questions.js';
import { element, icon, laneNavigation, reviewableAnswers, showRun, stateLabel, updateLiveTimers } from './ui/view.js';
import { modelSetting, selectedSettings, setupModelPicker } from './ui/setup.js';
import { createScenarioPicker } from './ui/scenario-picker.js';
import { createUrlNavigator } from './ui/router.js';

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
const nav = createUrlNavigator({ defaultScenarioId: defaultId });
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
let setupProvider = 'all';
let setupFilterQuery = '';
let scenarioLibraryCategory = 'All';
let scenarioLibraryQuery = '';
let benchmarkSelectedModel = '';
let benchmarkSummaryOpen = true;
let activeBlindReview = null;
let activeHistoryDialog = null;
let blindReturnRoute = null;
let syncingFromRoute = false;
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
  onLibraryOpen({ category, query }) {
    scenarioLibraryCategory = category;
    scenarioLibraryQuery = query;
    if (!syncingFromRoute && ready) nav.push(scenariosRouteState(), { fromSetup: true });
  },
  onLibraryFilterChange({ category, query }) {
    scenarioLibraryCategory = category;
    scenarioLibraryQuery = query;
    if (!syncingFromRoute && ready && nav.read().view === 'scenarios') nav.replace(scenariosRouteState());
  },
  onLibraryClose() {
    if (!syncingFromRoute && ready && nav.read().view === 'scenarios') nav.push(setupRouteState());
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
  onProviderChange(provider) {
    setupProvider = provider;
    if (!syncingFromRoute && ready && byId('runScreen').hidden) nav.replace(currentSetupViewRoute());
  },
  onFilterChange(query) {
    setupFilterQuery = query;
    if (!syncingFromRoute && ready && byId('runScreen').hidden) nav.replace(currentSetupViewRoute());
  },
});

function setupRouteState() {
  return { view: 'setup', provider: setupProvider, q: setupFilterQuery, scenario: scenario?.id };
}

function scenariosRouteState() {
  return {
    view: 'scenarios',
    provider: setupProvider,
    q: setupFilterQuery,
    scenario: scenario?.id,
    category: scenarioLibraryCategory,
    sq: scenarioLibraryQuery,
  };
}

function runsRouteState() {
  return { view: 'runs', provider: setupProvider, q: setupFilterQuery, scenario: scenario?.id };
}

function currentSetupViewRoute() {
  const current = nav.read().view;
  if (current === 'scenarios') return scenariosRouteState();
  if (current === 'runs') return runsRouteState();
  return setupRouteState();
}

function runRouteState(target = run) {
  return {
    view: 'run',
    runId: target.id,
    example: Boolean(target.example),
    model: benchmarkSelectedModel,
    summaryOpen: benchmarkSummaryOpen,
  };
}

function blindRouteState(target = run, slot = 1, blindView = 'preview') {
  return {
    view: 'blind-review',
    runId: target.id,
    example: Boolean(target.example),
    slot,
    blindView,
  };
}

function closeDialogsSilently({ keepBlind = false, keepHistory = false, keepScenarios = false } = {}) {
  if (!keepBlind && activeBlindReview?.isOpen()) {
    activeBlindReview.close({ silent: true });
    activeBlindReview = null;
  }
  if (!keepHistory && activeHistoryDialog?.isOpen()) {
    activeHistoryDialog.close({ silent: true });
    activeHistoryDialog = null;
  }
  if (!keepScenarios && scenarioBrowser.isLibraryOpen()) {
    scenarioBrowser.closeLibrary({ silent: true });
  }
  if (!keepBlind && !keepHistory && byId('dialog').open) {
    byId('dialog').close();
  }
}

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

function openRunPath({ resetBenchmarkState = false } = {}) {
  if (resetBenchmarkState) {
    benchmarkSelectedModel = '';
    benchmarkSummaryOpen = true;
  }
  const currentView = nav.read().view;
  const fromSetup = currentView === 'setup' || currentView === 'runs' || currentView === 'scenarios'
    || history.state?.fromSetup === true;
  nav.push(runRouteState(run), { runId: run.id, fromSetup });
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
  showRun({
    run, selected, modelFor, lanes, benchmarkPanel: byId('benchmark'),
    review, saveReview, announce, editor, answer, busy,
    selectedModelId: benchmarkSelectedModel || undefined,
    summaryOpen: benchmarkSummaryOpen,
    onBenchmarkModelSelect(modelId) {
      benchmarkSelectedModel = modelId;
      if (!syncingFromRoute && ready && run && nav.read().view === 'run') {
        nav.replace(runRouteState(run));
      }
    },
    onBenchmarkSummaryToggle(open) {
      benchmarkSummaryOpen = open;
      if (!syncingFromRoute && ready && run && nav.read().view === 'run') {
        nav.replace(runRouteState(run));
      }
    },
  });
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

function chooseScenario(id, { stashDraft = true, syncUrl = true } = {}) {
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
  if (syncUrl && !syncingFromRoute && ready && byId('runScreen').hidden) {
    nav.replace(currentSetupViewRoute());
  }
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

function openBlindReview(answers, { slot = 1, blindView = 'preview', pushUrl = true } = {}) {
  const original = run;
  if (!original || !answers?.length) return null;
  const clampedSlot = Math.max(1, Math.min(answers.length, Number.isInteger(slot) ? slot : 1));
  if (pushUrl) {
    blindReturnRoute = { model: benchmarkSelectedModel, summaryOpen: benchmarkSummaryOpen };
  }
  const returnRoute = blindReturnRoute ?? history.state?.returnRoute ?? { model: '', summaryOpen: true };
  if (pushUrl && !syncingFromRoute && ready) {
    nav.push(blindRouteState(original, clampedSlot, blindView), { runId: original.id, returnRoute });
  }
  activeBlindReview = recordReview(
    answers,
    original.scenario.reviewCriteria ?? original.scenario.criteria ?? [],
    input => saveReview(original, input),
    original,
    {
      initialIndex: clampedSlot - 1,
      initialView: blindView,
      onCandidateChange(nextSlot, nextView) {
        if (!syncingFromRoute && ready && run?.id === original.id) {
          nav.push(blindRouteState(original, nextSlot, nextView), { runId: original.id, returnRoute });
        }
      },
      onViewChange(nextView, currentSlot) {
        if (!syncingFromRoute && ready && run?.id === original.id) {
          nav.replace(blindRouteState(original, currentSlot, nextView));
        }
      },
      onClose() {
        activeBlindReview = null;
        if (!syncingFromRoute && ready && run?.id === original.id) {
          const restored = history.state?.returnRoute ?? blindReturnRoute ?? {};
          blindReturnRoute = null;
          benchmarkSelectedModel = restored.model ?? '';
          benchmarkSummaryOpen = restored.summaryOpen ?? true;
          nav.push(runRouteState(original), { runId: original.id });
          setScreen(true);
          render();
        }
      },
    },
  );
  return activeBlindReview;
}

function review(answers) {
  openBlindReview(answers, { slot: 1, blindView: 'preview', pushUrl: true });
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
  const changedRun = run?.id !== saved.id;
  generation++;
  clearTimeout(refreshTimer);
  run = saved;
  if (!saved.example && isActive(saved)) rememberActive(saved.id);
  if (navigate) openRunPath({ resetBenchmarkState: changedRun });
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
async function openHistoryDialog({ pushUrl = true } = {}) {
  if (pushUrl && !syncingFromRoute && ready) {
    nav.push(runsRouteState(), { fromSetup: true });
  }
  activeHistoryDialog = await browseHistory(live, live ? api.history : exampleHistory, async item => {
    const saved = live ? await api.run(item.id) : item;
    return () => displaySaved(saved);
  }, {
    onClose({ selected: pickedRun } = {}) {
      activeHistoryDialog = null;
      if (!pickedRun && !syncingFromRoute && ready && nav.read().view === 'runs') {
        nav.push(setupRouteState());
      }
    },
  });
}

byId('history').onclick = () => { openHistoryDialog({ pushUrl: true }); };
byId('backToSetup').onclick = () => {
  closeDialogsSilently();
  if (history.state?.fromSetup) history.back();
  else {
    routeGeneration++;
    nav.push(setupRouteState());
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

function applySetupFromRoute(route) {
  setupProvider = route.provider ?? 'all';
  setupFilterQuery = route.q ?? '';
  updateModelPicker.setFilterState({ provider: setupProvider, query: setupFilterQuery });
  if (route.scenario && scenarios.some(item => item.id === route.scenario) && scenario?.id !== route.scenario) {
    chooseScenario(route.scenario, { syncUrl: false });
  }
}

async function loadRunForRoute(route) {
  const localId = history.state?.runId;
  if (route.example && localId && run?.id !== localId) {
    let replayState;
    try { replayState = JSON.parse(sessionStorage.getItem(replayKey)); }
    catch { /* Saved examples remain available when session storage is disabled. */ }
    if (replayState?.record?.example && replayState.record.id === localId
      && Number.isFinite(replayState.speed) && replayState.speed > 0) {
      generation++;
      clearTimeout(refreshTimer);
      setScreen(true);
      playReplay(replayState.record, replayState.speed);
      return { replaying: true, saved: run };
    }
  }
  const saved = route.example
    ? (run?.example && (!localId || run.id === localId) ? run : null)
      ?? localRuns.get(localId) ?? exampleHistory().find(item => item.id === (localId ?? 'sample-preview'))
      ?? exampleRun(materializeScenario(defaultId, sampleAnchor), ['opus', 'astra', 'helium'],
        { id: 'sample-preview', createdAt: sampleAnchor, anchorUtc: sampleAnchor, questionMode: 'auto' })
    : run?.id === route.runId ? run : await api.run(route.runId);
  return { replaying: false, saved };
}

async function restoreRoute() {
  const expected = ++routeGeneration;
  const route = nav.read();
  notice();

  if (route.view === 'setup') {
    syncingFromRoute = true;
    try {
      closeDialogsSilently();
      applySetupFromRoute(route);
      setScreen(false);
      updateControls();
    } finally {
      syncingFromRoute = false;
    }
    return;
  }

  if (route.view === 'runs') {
    syncingFromRoute = true;
    try {
      closeDialogsSilently({ keepHistory: true });
      applySetupFromRoute(route);
      setScreen(false);
      updateControls();
    } finally {
      syncingFromRoute = false;
    }
    if (!activeHistoryDialog?.isOpen()) await openHistoryDialog({ pushUrl: false });
    return;
  }

  if (route.view === 'scenarios') {
    syncingFromRoute = true;
    try {
      closeDialogsSilently({ keepScenarios: true });
      applySetupFromRoute(route);
      scenarioLibraryCategory = route.category ?? 'All';
      scenarioLibraryQuery = route.sq ?? '';
      setScreen(false);
      updateControls();
      if (scenarioBrowser.isLibraryOpen()) {
        scenarioBrowser.setLibraryFilters({ category: scenarioLibraryCategory, query: scenarioLibraryQuery });
      } else {
        scenarioBrowser.openLibrary({
          initialCategory: scenarioLibraryCategory,
          initialQuery: scenarioLibraryQuery,
          silent: true,
        });
      }
    } finally {
      syncingFromRoute = false;
    }
    return;
  }

  const keepBlind = route.view === 'blind-review'
    && activeBlindReview?.isOpen()
    && (route.example ? Boolean(run?.example) : activeBlindReview.runId === route.runId);

  syncingFromRoute = true;
  try {
    closeDialogsSilently({ keepBlind });
  } finally {
    syncingFromRoute = false;
  }

  try {
    const { replaying, saved } = await loadRunForRoute(route);
    if (expected !== routeGeneration) return;
    if (replaying) {
      if (route.view === 'blind-review') {
        nav.replace(runRouteState(run), { runId: run.id });
      }
      return;
    }

    syncingFromRoute = true;
    try {
      if (route.view === 'run') {
        benchmarkSelectedModel = route.model || '';
        benchmarkSummaryOpen = route.summaryOpen;
      }
      if (saved === run) { setScreen(true); render(); }
      else displaySaved(saved, false);

      if (route.view === 'blind-review') {
        const answers = reviewableAnswers(run);
        if (!answers.length) {
          closeDialogsSilently();
          nav.replace(runRouteState(run), { runId: run.id });
          notice('This run has no completed answers ready for blind review.');
          return;
        }
        if (activeBlindReview?.isOpen() && activeBlindReview.runId === run.id) {
          activeBlindReview.setState({ slot: route.slot, view: route.blindView });
        } else {
          openBlindReview(answers, { slot: route.slot, blindView: route.blindView, pushUrl: false });
        }
      }
    } finally {
      syncingFromRoute = false;
    }
  } catch {
    if (expected !== routeGeneration) return;
    syncingFromRoute = true;
    try {
      closeDialogsSilently();
      setScreen(false);
      updateControls();
    } finally {
      syncingFromRoute = false;
    }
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
  const initial = nav.read();
  setupProvider = initial.provider ?? 'all';
  setupFilterQuery = initial.q ?? '';
  updateModelPicker.setFilterState({ provider: setupProvider, query: setupFilterQuery });
  const initialScenario = initial.scenario && scenarios.some(item => item.id === initial.scenario)
    ? initial.scenario
    : defaultId;
  chooseScenario(initialScenario, { syncUrl: false });
  ready = true;
  if (initial.view !== 'setup') await restoreRoute();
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
