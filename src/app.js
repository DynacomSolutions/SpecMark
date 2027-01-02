import { scenarios, materializeScenario, scenarioParts } from './scenarios.js';
import {
  apiClient, duration, hasRetryableLanes, isActive, requestBody, retryableLanes, runSpendText, settingsFrom, wallMs,
} from './ui/runs.js';
import { recordReview } from './ui/dialogs.js';
import { createBenchmarksView } from './ui/benchmarks.js';
import { answerExample, examples, exampleHistory, exampleRun, replayFrame, reviewExample, saveExample } from './ui/example.js';
import { pendingQuestions, questionEditor, timingText, waitingForRun, waitingIndicator } from './ui/questions.js';
import { element, icon, laneNavigation, reviewableAnswers, showRun, stateLabel, updateLiveTimers } from './ui/view.js';
import { modelSetting, selectedSettings, setupModelPicker } from './ui/setup.js';
import { createScenarioPicker } from './ui/scenario-picker.js';
import { createUrlNavigator } from './ui/router.js';
import { applyStaticTranslations, getLocale, onLocaleChange, setLocale, t } from './ui/i18n.js';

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
let retryingRun = false;
const retryingLanes = new Set();
let refreshingModels = false;
let playbackSpeed = 1;
let stopPlayback;
let replyToReplay;
let refreshTimer;
let eventSource;
let sseRefreshTimer;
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
let benchmarksQuery = '';
let benchmarksStatus = 'all';
let benchmarksScenario = '';
let benchmarksGeneration = 0;
let scenarioLibraryCategory = 'All';
let scenarioLibraryQuery = '';
let benchmarkSelectedModel = '';
let benchmarkSummaryOpen = true;
let activePage = 'setup';
let activeBlindReview = null;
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
  screen: byId('scenariosScreen'), close: byId('closeScenarioLibrary'), search: byId('scenarioLibrarySearch'),
  categories: byId('scenarioCategories'), choices: byId('scenarioChoices'),
}, {
  scenarios, getParts: partsFor,
  onScenarioChange(id, parts) {
    if (!partSelections.has(id)) partSelections.set(id, parts);
    chooseScenario(id, { syncUrl: false });
  },
  onPartsChange(id, parts) {
    partSelections.set(id, parts);
    chooseScenario(id);
  },
  onLibraryOpen({ category, query }) {
    scenarioLibraryCategory = category;
    scenarioLibraryQuery = query;
    if (!syncingFromRoute && ready) {
      nav.push(scenariosRouteState(), { fromSetup: true });
      setActivePage('scenarios');
      updateControls();
    }
  },
  onLibraryFilterChange({ category, query }) {
    scenarioLibraryCategory = category;
    scenarioLibraryQuery = query;
    if (!syncingFromRoute && ready && nav.read().view === 'scenarios') nav.replace(scenariosRouteState());
  },
  onLibraryClose() {
    if (!syncingFromRoute && ready && nav.read().view === 'scenarios') {
      nav.push(setupRouteState());
      setActivePage('setup');
      updateControls();
    }
  },
});

const benchmarksView = createBenchmarksView({
  subtitle: byId('benchmarksSubtitle'),
  count: byId('benchmarksCount'),
  search: byId('benchmarksSearch'),
  statusFilter: byId('benchmarksStatus'),
  scenarioFilter: byId('benchmarksScenario'),
  clearFilters: byId('benchmarksClearFilters'),
  refresh: byId('benchmarksRefresh'),
  newRun: byId('benchmarksNewRun'),
  list: byId('benchmarksList'),
}, {
  onFilterChange({ q, status, scenario: scenarioId }) {
    benchmarksQuery = q;
    benchmarksStatus = status;
    benchmarksScenario = scenarioId;
    if (!syncingFromRoute && ready && nav.read().view === 'benchmarks') {
      nav.replace(benchmarksRouteState());
    }
  },
  onRefresh() {
    loadBenchmarks();
  },
  onLoadMore(cursor) {
    loadMoreBenchmarks(cursor);
  },
  onNewRun() {
    openSetupPage({ pushUrl: true });
  },
  async onSelectRun(item) {
    const saved = live ? await api.run(item.id) : item;
    displaySaved(saved);
  },
  async onRetryRun(item) {
    await retryRunAction(item, { fromBenchmarks: true });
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

function benchmarksRouteState() {
  return {
    view: 'benchmarks',
    q: benchmarksQuery,
    status: benchmarksStatus,
    scenario: benchmarksScenario,
  };
}

function settingsRouteState() {
  return { view: 'settings', provider: setupProvider, q: setupFilterQuery, scenario: scenario?.id };
}

function currentSetupViewRoute() {
  const current = nav.read().view;
  if (current === 'scenarios') return scenariosRouteState();
  if (current === 'settings') return settingsRouteState();
  if (current === 'benchmarks') return benchmarksRouteState();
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

function closeDialogsSilently({ keepBlind = false } = {}) {
  if (!keepBlind && activeBlindReview?.isOpen()) {
    activeBlindReview.close({ silent: true });
    activeBlindReview = null;
  }
  if (!keepBlind && byId('dialog').open) {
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
  button.replaceChildren(icon('shield'), element('span', '', pending ? t('auth.signingIn') : t('auth.signIn')));
}

function syncLangSwitcher() {
  const current = getLocale();
  for (const btn of document.querySelectorAll('.lang-switcher [data-lang]')) {
    const active = btn.dataset.lang === current;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
}

for (const btn of document.querySelectorAll('.lang-switcher [data-lang]')) {
  btn.addEventListener('click', () => {
    const next = btn.dataset.lang;
    if (next && next !== getLocale()) setLocale(next);
  });
}

function showAuthScreen(message = '') {
  byId('topbar').hidden = true;
  byId('setupScreen').hidden = true;
  byId('benchmarksScreen').hidden = true;
  byId('scenariosScreen').hidden = true;
  byId('settingsScreen').hidden = true;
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
    if (!result?.authenticated) throw new Error(t('auth.noSession'));
    authUser = result.user ?? null;
    authBusy = false;
    setAuthButtonBusy(false);
    hideAuthScreen();
    await initWorkspace();
  } catch (error) {
    authBusy = false;
    setAuthButtonBusy(false);
    showAuthScreen(error?.message || t('auth.failed'));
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

const PAGE_TITLE_KEYS = {
  setup: 'pageTitle.setup',
  benchmarks: 'pageTitle.benchmarks',
  scenarios: 'pageTitle.scenarios',
  settings: 'pageTitle.settings',
  run: 'pageTitle.run',
};

function updateDocumentTitle(page = activePage) {
  document.title = t(PAGE_TITLE_KEYS[page] ?? 'pageTitle.setup');
}

function setActivePage(page) {
  activePage = page;
  byId('setupScreen').hidden = page !== 'setup';
  byId('benchmarksScreen').hidden = page !== 'benchmarks';
  byId('scenariosScreen').hidden = page !== 'scenarios';
  byId('settingsScreen').hidden = page !== 'settings';
  byId('runScreen').hidden = page !== 'run';
  byId('topbar').hidden = page === 'run';
  if (page === 'run') byId('runPromptDetails').open = false;
  for (const [id, target] of [
    ['newRun', 'setup'],
    ['benchmarksNav', 'benchmarks'],
    ['scenariosNav', 'scenarios'],
    ['settingsNav', 'settings'],
  ]) {
    const btn = byId(id);
    if (!btn) continue;
    const isCurrent = page === target;
    btn.classList.toggle('is-active', isCurrent);
    if (isCurrent) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
  updateDocumentTitle(page);
}

function setScreen(showRun) {
  setActivePage(showRun ? 'run' : 'setup');
}

function openRunPath({ resetBenchmarkState = false } = {}) {
  if (resetBenchmarkState) {
    benchmarkSelectedModel = '';
    benchmarkSummaryOpen = true;
  }
  const currentView = nav.read().view;
  const fromBenchmarks = currentView === 'benchmarks' || history.state?.fromBenchmarks === true;
  const fromSetup = currentView === 'setup' || currentView === 'scenarios' || currentView === 'settings'
    || history.state?.fromSetup === true;
  nav.push(runRouteState(run), { runId: run.id, fromSetup, fromBenchmarks });
  setActivePage('run');
}

let lastNoticeKey = '';

function notice(text = '', key = '') {
  lastNoticeKey = key;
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
  byId('runCancel').replaceChildren(icon('stop'), run?.example ? t('run.stopReplay') : t('run.cancelRun'));
  const retryButton = byId('runRetry');
  const retryable = run && !run.example ? retryableLanes(run) : [];
  const showRetry = Boolean(live && run && !run.example && !active && hasRetryableLanes(run));
  retryButton.hidden = !showRetry;
  retryButton.disabled = busy || retryingRun;
  const retryLabel = retryingRun
    ? t('run.retrying')
    : (run?.lanes?.length && retryable.length === run.lanes.length ? t('run.retryRun') : t('run.retryFailed'));
  retryButton.replaceChildren(icon('reset'), element('span', '', retryLabel));
  byId('revision').textContent = t('setup.revision', { id: scenario.id, version: scenario.version });
  byId('checks').textContent = t('setup.acceptanceChecksCount', { count: stepCount });
  byId('custom').hidden = !edited;
  byId('custom').textContent = live ? t('setup.editedManualScoring') : t('setup.restoreSampleToReplay');
  byId('restore').hidden = !edited || locked;
  for (const id of ['settings', 'scenario', 'browseScenarios', 'answerAutomatically']) byId(id).disabled = locked;
  const refreshButton = byId('refreshModels');
  refreshButton.hidden = !live;
  refreshButton.disabled = locked || refreshingModels;
  refreshButton.replaceChildren(icon('reset'), element('span', '', refreshingModels ? t('setup.refreshing') : t('setup.refresh')));
  for (const id of ['newRun', 'benchmarksNav', 'scenariosNav', 'settingsNav']) byId(id).disabled = busy || (active && !live);
  byId('settingsSave').disabled = locked;
  byId('settingsReset').disabled = locked;
  byId('criteria').disabled = false;
  prompt.disabled = false;
  prompt.readOnly = locked;
  const featureButton = byId('scenarioFeature').querySelector('button');
  if (featureButton) featureButton.disabled = locked;
  for (const input of byId('scenarioParts').querySelectorAll('input')) input.disabled = locked;
  byId('selectAllScenarioParts').disabled = locked;
  const ready = prompt.value.trim() && modelCount && stepCount && !unavailable && (live || !edited);
  runButton.disabled = busy || !ready || active;
  const label = live ? t('setup.startBenchmark') : t('setup.startReplay');
  runButton.title = t('setup.startTitle', { label });
  runButton.replaceChildren(icon('run'), label);
  if (busy) byId('status').textContent = active ? t('status.cancelling') : t('status.starting');
  else if (waitingForRun(run)) byId('status').textContent = t('status.waitingForAnswers');
  else if (run) byId('status').replaceChildren(stateLabel(run.status));
  else byId('status').textContent = t('status.ready');
  if (unavailable) notice(t('setup.modelUnavailable'), 'setup.modelUnavailable');
  else if (!stepCount) notice(t('setup.selectStepWarning'), 'setup.selectStepWarning');
  else if (lastNoticeKey === 'setup.selectStepWarning' || lastNoticeKey === 'setup.modelUnavailable') notice();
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
          t('run.wallPrefix', { duration: duration(wallMs(run)) }),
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
    run?.example || !live ? t('run.modeReplay') : t('run.modeLive'));
  const timing = run && [
    t('run.wallPrefix', { duration: duration(wallMs(run)) }),
    timingText({ activeMs: run.activeMs, humanWaitMs: run.humanWaitMs }),
    runSpendText(run),
  ].filter(Boolean).join(' · ');
  byId('runTiming').textContent = timing ?? '';
  byId('runTiming').hidden = !timing;
  if (run?.example && !isActive(run)) localRuns.set(run.id, run);
  showRun({
    run, selected, modelFor, lanes, benchmarkPanel: byId('benchmark'),
    review, saveReview, announce, editor, answer, busy: busy || retryingRun,
    selectedModelId: benchmarkSelectedModel || undefined,
    summaryOpen: benchmarkSummaryOpen,
    onRetryLane: live && run && !run.example ? retryLaneAction : undefined,
    retryingLanes,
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

function closeEventStream() {
  clearTimeout(sseRefreshTimer);
  sseRefreshTimer = undefined;
  if (eventSource) {
    eventSource.close();
    eventSource = undefined;
  }
}

function clearResults() {
  generation++;
  clearTimeout(refreshTimer);
  closeEventStream();
  clearInterval(liveTickTimer);
  liveTickTimer = undefined;
  stopPlayback = undefined;
  replyToReplay = undefined;
  retryingRun = false;
  retryingLanes.clear();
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
    catch { notice(t('run.reviewSaveStorageError')); }
  }
  if (run?.id === current.id) {
    run = updated;
    render();
    announce(t('run.reviewSaved'));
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
  if (sequence(next) < sequence(run) || (sequence(next) === sequence(run) && !isActive(run) && isActive(next))) return false;
  run = next;
  if (!isActive(run)) {
    rememberActive(null);
    closeEventStream();
  }
  notice();
  render();
  return true;
}

async function answer(runId, questionId, text) {
  if (busy || run?.id !== runId || !pendingQuestions(run).some(question => question.id === questionId)) {
    throw new Error(t('question.noLongerAvailable'));
  }
  if (run.example) {
    if (!replyToReplay) throw new Error(t('question.startReplayToAnswer'));
    replyToReplay(questionId, text);
    announce(t('question.simulatedSent'));
    return;
  }
  const expected = generation;
  try {
    const next = await api.answer(runId, questionId, text);
    if (applySnapshot(next, expected)) announce(t('question.sent'));
  } catch (error) {
    if (generation === expected) {
      const next = await api.run(runId).catch(() => null);
      if (next && applySnapshot(next, expected) && !pendingQuestions(next).some(question => question.id === questionId)) {
        announce(t('question.closed'));
        return;
      }
    }
    throw error;
  }
}

function connectRunEvents(id, expected = generation) {
  closeEventStream();
  if (!live || run?.example || !isActive(run) || typeof EventSource !== 'function') return;
  const source = new EventSource(new URL(`./api/runs/${encodeURIComponent(id)}/events`, location.origin));
  eventSource = source;
  const scheduleFetch = (immediate = false) => {
    if (generation !== expected || eventSource !== source) return;
    if (immediate) {
      clearTimeout(sseRefreshTimer);
      sseRefreshTimer = undefined;
      api.run(id).then(next => applySnapshot(next, expected)).catch(() => {});
      return;
    }
    if (sseRefreshTimer) return;
    sseRefreshTimer = setTimeout(() => {
      sseRefreshTimer = undefined;
      if (generation !== expected || eventSource !== source) return;
      api.run(id).then(next => applySnapshot(next, expected)).catch(() => {});
    }, 120);
  };
  source.addEventListener('run.snapshot', event => {
    if (generation !== expected || eventSource !== source) return;
    try {
      const next = JSON.parse(event.data);
      applySnapshot(next, expected);
    } catch { /* ignore malformed snapshot */ }
  });
  for (const type of [
    'run.retried', 'lane.retried', 'lane.started', 'lane.completed', 'lane.failed', 'lane.cancelled',
    'agent.started', 'agent.completed', 'agent.failed', 'output.delta', 'reasoning.summary',
    'usage.recorded', 'question.asked', 'question.answered', 'question.cancelled',
  ]) {
    source.addEventListener(type, () => scheduleFetch(type.startsWith('lane.') || type.startsWith('question.')));
  }
  for (const type of ['run.completed', 'run.partial', 'run.failed', 'run.cancelled']) {
    source.addEventListener(type, () => {
      scheduleFetch(true);
      if (eventSource === source) closeEventStream();
    });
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
      notice(t('run.connectionInterrupted'));
    }
    scheduleRefresh();
  }, 1000);
}

function displaySaved(saved, navigate = true) {
  const changedRun = run?.id !== saved.id;
  generation++;
  clearTimeout(refreshTimer);
  closeEventStream();
  run = saved;
  if (!saved.example && isActive(saved)) rememberActive(saved.id);
  if (navigate) openRunPath({ resetBenchmarkState: changedRun });
  else setScreen(true);
  render();
  connectRunEvents(saved.id, generation);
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
      catch { notice(t('run.replaySaveError')); }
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
    const message = cancelling ? t('run.cancelError') : t('run.createError');
    notice(`${message} ${error.message}`);
  } finally {
    busy = false;
    render();
    if (run && isActive(run)) connectRunEvents(run.id, generation);
    scheduleRefresh();
  }
}

async function retryLaneAction(modelId) {
  if (!live || !run || run.example || busy || retryingRun || retryingLanes.has(modelId)) return;
  const runId = run.id;
  retryingLanes.add(modelId);
  notice();
  render();
  try {
    const updated = await api.retryLane(runId, modelId);
    if (run?.id !== runId) return;
    generation++;
    clearTimeout(refreshTimer);
    closeEventStream();
    run = updated;
    rememberActive(isActive(run) ? run.id : null);
    announce(t('run.retryingLaneAnnounce', { model: modelFor(modelId).label ?? modelId }));
    render();
    connectRunEvents(run.id, generation);
    scheduleRefresh();
  } catch (error) {
    notice(t('run.retryLaneError', { message: error.message }));
  } finally {
    retryingLanes.delete(modelId);
    render();
  }
}

async function retryRunAction(target = run, { fromBenchmarks = false } = {}) {
  if (!live || !target || target.example || busy || retryingRun) return;
  retryingRun = true;
  notice();
  if (!fromBenchmarks) render();
  try {
    const updated = await api.retryRun(target.id);
    generation++;
    clearTimeout(refreshTimer);
    closeEventStream();
    run = updated;
    rememberActive(isActive(run) ? run.id : null);
    if (fromBenchmarks) {
      openRunPath({ resetBenchmarkState: true });
    }
    announce(t('run.retryingFailedAnnounce'));
    render();
    connectRunEvents(run.id, generation);
    scheduleRefresh();
  } catch (error) {
    if (fromBenchmarks) throw error;
    notice(t('run.retryRunError', { message: error.message }));
  } finally {
    retryingRun = false;
    render();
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
    ? t('setup.questionHelpAuto')
    : t('setup.questionHelpAsk');
}
autoAnswer.addEventListener('change', updateQuestionMode);
byId('restore').onclick = () => {
  promptDrafts.delete(scenario.id);
  chooseScenario(scenario.id, { stashDraft: false });
};
byId('expand').onclick = () => {
  const expanded = prompt.classList.toggle('expanded');
  const label = expanded ? t('setup.collapsePrompt') : t('setup.expandPrompt');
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
function hydrateSettingsForm() {
  byId('settingsAutoAnswer').checked = autoAnswer.checked;
  byId('settingsQuestionHelp').textContent = autoAnswer.checked
    ? t('setup.questionHelpAuto')
    : t('setup.questionHelpAsk');
  byId('settingsSpeed').value = String(playbackSpeed);
  byId('settingsReplayGroup').hidden = live;
  for (const [id, key] of [
    ['settingsTemperature', 'temperature'],
    ['settingsMaxTokens', 'maxTokens'],
    ['settingsDeadlineMs', 'deadlineMs'],
    ['settingsTimeoutMs', 'timeoutMs'],
    ['settingsMaxCostUsd', 'maxCostUsd'],
  ]) {
    const val = settings[key];
    byId(id).value = val !== undefined && val !== null ? String(val) : '';
  }
  byId('settingsError').textContent = '';
  byId('settingsStatus').textContent = '';
}

function openSetupPage({ pushUrl = true, reset = false } = {}) {
  closeDialogsSilently();
  if (reset) {
    settings = {};
    autoAnswer.checked = true;
    updateQuestionMode();
    selected = selected.filter(id => models.some(model => model.id === id));
    if (!selected.length) selected = models.slice(0, 1).map(model => model.id);
    promptDrafts.clear();
    partSelections.clear();
    chooseScenario(scenario.id, { stashDraft: false, syncUrl: false });
  }
  if (pushUrl && !syncingFromRoute && ready) {
    nav.push(setupRouteState());
  }
  setActivePage('setup');
  updateControls();
}

async function loadBenchmarks() {
  const expected = ++benchmarksGeneration;
  benchmarksView.setLoading(true, { live });
  try {
    if (live) {
      const page = await api.history();
      if (expected !== benchmarksGeneration) return;
      const runs = Array.isArray(page) ? page : (page?.runs ?? []);
      const nextCursor = Array.isArray(page) ? null : (page?.nextCursor ?? null);
      benchmarksView.setRuns(runs, { live, scenarios, nextCursor });
    } else {
      const list = exampleHistory();
      if (expected !== benchmarksGeneration) return;
      benchmarksView.setRuns(list, { live, scenarios, nextCursor: null });
    }
  } catch (error) {
    if (expected !== benchmarksGeneration) return;
    benchmarksView.setError(t('benchmarks.loadErrorWithMessage', { message: error.message }), { live });
  }
}

async function loadMoreBenchmarks(cursor) {
  if (!live || !cursor) return;
  const expected = benchmarksGeneration;
  benchmarksView.setLoadingMore(true);
  try {
    const page = await api.history({ cursor });
    if (expected !== benchmarksGeneration) return;
    const runs = Array.isArray(page) ? page : (page?.runs ?? []);
    const nextCursor = Array.isArray(page) ? null : (page?.nextCursor ?? null);
    benchmarksView.appendRuns(runs, { scenarios, nextCursor });
  } catch (error) {
    if (expected !== benchmarksGeneration) return;
    benchmarksView.setLoadMoreError(t('benchmarks.loadMoreError', { message: error.message }));
  }
}

async function openBenchmarksPage({ pushUrl = true } = {}) {
  closeDialogsSilently();
  if (pushUrl && !syncingFromRoute && ready) {
    nav.push(benchmarksRouteState(), { fromSetup: true });
  }
  setActivePage('benchmarks');
  benchmarksView.setFilters({ q: benchmarksQuery, status: benchmarksStatus, scenario: benchmarksScenario });
  updateControls();
  await loadBenchmarks();
}

function openScenariosPage({ pushUrl = true } = {}) {
  closeDialogsSilently();
  scenarioBrowser.openLibrary({
    initialCategory: scenarioLibraryCategory,
    initialQuery: scenarioLibraryQuery,
    silent: true,
  });
  if (pushUrl && !syncingFromRoute && ready) {
    nav.push(scenariosRouteState(), { fromSetup: true });
  }
  setActivePage('scenarios');
  updateControls();
}

function openSettingsPage({ pushUrl = true } = {}) {
  closeDialogsSilently();
  hydrateSettingsForm();
  if (pushUrl && !syncingFromRoute && ready) {
    nav.push(settingsRouteState(), { fromSetup: true });
  }
  setActivePage('settings');
  updateControls();
}

byId('newRun').onclick = () => {
  openSetupPage({ pushUrl: true, reset: activePage === 'setup' });
};
byId('benchmarksNav').onclick = () => { openBenchmarksPage({ pushUrl: true }); };
byId('scenariosNav').onclick = () => { openScenariosPage({ pushUrl: true }); };
byId('settingsNav').onclick = () => { openSettingsPage({ pushUrl: true }); };
byId('settings').onclick = () => { openSettingsPage({ pushUrl: true }); };
byId('settingsBack').onclick = () => { openSetupPage({ pushUrl: true }); };
byId('settingsAutoAnswer').addEventListener('change', () => {
  byId('settingsQuestionHelp').textContent = byId('settingsAutoAnswer').checked
    ? t('setup.questionHelpAuto')
    : t('setup.questionHelpAsk');
});
byId('settingsForm').addEventListener('submit', event => {
  event.preventDefault();
  const errorEl = byId('settingsError');
  const statusEl = byId('settingsStatus');
  errorEl.textContent = '';
  statusEl.textContent = '';
  const data = new FormData(event.currentTarget);
  let nextSpeed = playbackSpeed;
  if (!live) {
    const factor = Number(data.get('speed'));
    if (!Number.isFinite(factor) || factor <= 0) {
      errorEl.textContent = t('settings.invalidSpeed');
      return;
    }
    nextSpeed = factor;
  }
  const shared = settingsFrom(data);
  const nextSettings = {
    ...shared,
    ...(settings.byModel ? { byModel: settings.byModel } : {}),
  };
  autoAnswer.checked = byId('settingsAutoAnswer').checked;
  updateQuestionMode();
  applySettings(nextSettings, nextSpeed);
  statusEl.textContent = t('settings.saved');
  announce(t('settings.saved'));
});
byId('settingsReset').onclick = () => {
  autoAnswer.checked = true;
  updateQuestionMode();
  const nextSettings = settings.byModel ? { byModel: settings.byModel } : {};
  applySettings(nextSettings, 1);
  hydrateSettingsForm();
  byId('settingsStatus').textContent = t('settings.defaultsRestored');
  announce(t('settings.defaultsRestoredAnnounce'));
};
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
      announce(t('setup.modelsRefreshed', { count: models.length }));
    }
  } catch (error) {
    notice(t('setup.modelsRefreshError', { message: error.message }));
  } finally {
    refreshingModels = false;
    updateControls();
  }
};

byId('backToSetup').onclick = () => {
  closeDialogsSilently();
  if (history.state?.fromBenchmarks || history.state?.fromSetup) history.back();
  else {
    routeGeneration++;
    nav.push(setupRouteState());
    setActivePage('setup');
    updateControls();
  }
};
byId('runCancel').onclick = () => submitRun(true);
byId('runRetry').onclick = () => retryRunAction();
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
  if (event.isComposing || event.repeat || byId('dialog').open || byId('setupScreen').hidden) return;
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
      setActivePage('setup');
      updateControls();
    } finally {
      syncingFromRoute = false;
    }
    return;
  }

  if (route.view === 'benchmarks') {
    syncingFromRoute = true;
    try {
      closeDialogsSilently();
      benchmarksQuery = route.q ?? '';
      benchmarksStatus = route.status ?? 'all';
      benchmarksScenario = route.scenario ?? '';
      if (route.aliasedFromRuns) {
        nav.replace(benchmarksRouteState());
      }
      setActivePage('benchmarks');
      benchmarksView.setFilters({ q: benchmarksQuery, status: benchmarksStatus, scenario: benchmarksScenario });
      updateControls();
    } finally {
      syncingFromRoute = false;
    }
    await loadBenchmarks();
    return;
  }

  if (route.view === 'scenarios') {
    syncingFromRoute = true;
    try {
      closeDialogsSilently();
      applySetupFromRoute(route);
      scenarioLibraryCategory = route.category ?? 'All';
      scenarioLibraryQuery = route.sq ?? '';
      scenarioBrowser.openLibrary({
        initialCategory: scenarioLibraryCategory,
        initialQuery: scenarioLibraryQuery,
        silent: true,
      });
      setActivePage('scenarios');
      updateControls();
    } finally {
      syncingFromRoute = false;
    }
    return;
  }

  if (route.view === 'settings') {
    syncingFromRoute = true;
    try {
      closeDialogsSilently();
      applySetupFromRoute(route);
      hydrateSettingsForm();
      setActivePage('settings');
      updateControls();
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
          notice(t('run.noAnswersForBlind'));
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
    notice(t('run.openSavedError'));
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
  const isSetupFamily = initial.view === 'setup' || initial.view === 'scenarios' || initial.view === 'settings';
  setupProvider = isSetupFamily ? (initial.provider ?? 'all') : 'all';
  setupFilterQuery = isSetupFamily ? (initial.q ?? '') : '';
  updateModelPicker.setFilterState({ provider: setupProvider, query: setupFilterQuery });
  const initialScenario = isSetupFamily && initial.scenario && scenarios.some(item => item.id === initial.scenario)
    ? initial.scenario
    : defaultId;
  chooseScenario(initialScenario, { syncUrl: false });
  ready = true;
  if (initial.view !== 'setup') await restoreRoute();
  else {
    setActivePage('setup');
    if (live) {
      let active;
      try { active = sessionStorage.getItem(activeKey); } catch { /* Storage can be disabled. */ }
      if (active) {
        try {
          run = await api.run(active);
          if (!isActive(run)) rememberActive(null);
          render();
          scheduleRefresh();
        } catch { notice(t('run.reopenActiveError')); }
      }
    }
  }
}

onLocaleChange(() => {
  applyStaticTranslations();
  syncLangSwitcher();
  updateDocumentTitle();
  setAuthButtonBusy(authBusy);
  if (ready && scenario) {
    scenarioBrowser.render(scenarios, scenario.id, selectedPartIds(scenario.id));
    if (activePage === 'scenarios') {
      scenarioBrowser.openLibrary({
        initialCategory: scenarioLibraryCategory,
        initialQuery: scenarioLibraryQuery,
        silent: true,
      });
    }
    benchmarksView.render();
    updateQuestionMode();
    if (activePage === 'settings') {
      byId('settingsQuestionHelp').textContent = byId('settingsAutoAnswer').checked
        ? t('setup.questionHelpAuto')
        : t('setup.questionHelpAsk');
    }
    const expanded = prompt.classList.contains('expanded');
    const expandLabel = expanded ? t('setup.collapsePrompt') : t('setup.expandPrompt');
    const expandBtn = byId('expand');
    expandBtn.title = expandLabel;
    expandBtn.setAttribute('aria-label', expandLabel);
    render();
    activeBlindReview?.refresh?.();
  }
});

applyStaticTranslations();
syncLangSwitcher();
updateDocumentTitle();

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

start().catch(() => notice(t('run.loadWorkspaceError')));
