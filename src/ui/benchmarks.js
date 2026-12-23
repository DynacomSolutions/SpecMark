import { element, icon, stateLabel } from './view.js';
import { duration, hasRetryableLanes, isLaneTruncated, runSpendText, wallMs } from './runs.js';

const STATUS_OPTIONS = [
  ['all', 'All statuses'],
  ['completed', 'Completed'],
  ['running', 'Running'],
  ['queued', 'Queued'],
  ['partial', 'Partial'],
  ['failed', 'Failed'],
  ['cancelled', 'Cancelled'],
];

function formatTimestamp(iso) {
  if (!iso) return '—';
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '—';
  return new Date(time).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function runSpendSummary(run) {
  if (Array.isArray(run?.lanes) && run.lanes.length) {
    return runSpendText(run);
  }
  return null;
}

function runDurationSummary(run) {
  const ms = wallMs(run);
  return Number.isFinite(ms) ? duration(ms) : null;
}

export function filterBenchmarkRuns(runs, { q = '', status = 'all', scenario = '' } = {}) {
  const query = String(q ?? '').trim().toLowerCase();
  const statusFilter = String(status ?? 'all').trim().toLowerCase() || 'all';
  const scenarioFilter = String(scenario ?? '').trim();

  return (runs ?? []).filter(run => {
    if (statusFilter !== 'all' && String(run.status ?? '').toLowerCase() !== statusFilter) {
      return false;
    }
    if (scenarioFilter && run.scenario?.id !== scenarioFilter) {
      return false;
    }
    if (!query) return true;
    const haystack = [
      run.id,
      run.status,
      run.scenario?.id,
      run.scenario?.title,
      ...(run.modelIds ?? []),
    ].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(query);
  });
}

export function createBenchmarksView(elements, callbacks) {
  let runs = [];
  let loading = false;
  let errorMessage = '';
  let liveMode = false;
  let selecting = false;
  let retryingRunId = null;
  let filters = { q: '', status: 'all', scenario: '' };

  function syncScenarioOptions(scenarios = []) {
    if (!elements.scenarioFilter) return;
    const current = filters.scenario;
    const seen = new Map();
    for (const item of scenarios) {
      if (item?.id && !seen.has(item.id)) seen.set(item.id, item.title ?? item.id);
    }
    for (const run of runs) {
      if (run.scenario?.id && !seen.has(run.scenario.id)) {
        seen.set(run.scenario.id, run.scenario.title ?? run.scenario.id);
      }
    }
    const options = [new Option('All scenarios', '')];
    for (const [id, title] of seen.entries()) {
      options.push(new Option(`${id} · ${title}`, id));
    }
    elements.scenarioFilter.replaceChildren(...options);
    elements.scenarioFilter.value = seen.has(current) ? current : '';
  }

  function syncStatusOptions() {
    if (!elements.statusFilter) return;
    if (!elements.statusFilter.options.length) {
      elements.statusFilter.replaceChildren(...STATUS_OPTIONS.map(([value, label]) => new Option(label, value)));
    }
    elements.statusFilter.value = STATUS_OPTIONS.some(([value]) => value === filters.status) ? filters.status : 'all';
  }

  function updateClearButton() {
    if (!elements.clearFilters) return;
    const hasFilter = Boolean(filters.q.trim() || filters.status !== 'all' || filters.scenario);
    elements.clearFilters.hidden = !hasFilter;
  }

  function render() {
    syncStatusOptions();
    if (elements.search && elements.search.value !== filters.q) {
      elements.search.value = filters.q;
    }
    if (elements.subtitle) {
      elements.subtitle.textContent = liveMode
        ? 'Previous benchmark runs and reviews'
        : 'Simulated benchmark runs saved in this browser';
    }
    updateClearButton();

    if (loading) {
      if (elements.count) elements.count.textContent = 'Loading…';
      elements.list.replaceChildren(element('p', 'benchmarks-state subtle', 'Loading benchmarks…'));
      return;
    }

    if (errorMessage) {
      if (elements.count) elements.count.textContent = '';
      const retry = element('button', '', icon('reset'), 'Retry');
      retry.type = 'button';
      retry.onclick = () => callbacks.onRefresh?.();
      elements.list.replaceChildren(
        element('div', 'benchmarks-empty',
          element('p', 'dialog-error', errorMessage),
          retry),
      );
      return;
    }

    const filtered = filterBenchmarkRuns(runs, filters);
    if (elements.count) {
      if (!runs.length) {
        elements.count.textContent = '0 runs';
      } else if (filtered.length === runs.length) {
        elements.count.textContent = `${runs.length} ${runs.length === 1 ? 'run' : 'runs'}`;
      } else {
        elements.count.textContent = `${filtered.length} of ${runs.length} runs`;
      }
    }

    if (!runs.length) {
      const startBtn = element('button', 'primary', icon('plus'), 'Start a benchmark');
      startBtn.type = 'button';
      startBtn.onclick = () => callbacks.onNewRun?.();
      elements.list.replaceChildren(
        element('div', 'benchmarks-empty',
          element('p', 'subtle', liveMode
            ? 'No benchmarks have been run yet.'
            : 'No simulated benchmarks saved yet. Start a replay to see it here.'),
          startBtn),
      );
      return;
    }

    if (!filtered.length) {
      const clearBtn = element('button', '', 'Clear filters');
      clearBtn.type = 'button';
      clearBtn.onclick = () => {
        filters = { q: '', status: 'all', scenario: '' };
        if (elements.search) elements.search.value = '';
        if (elements.statusFilter) elements.statusFilter.value = 'all';
        if (elements.scenarioFilter) elements.scenarioFilter.value = '';
        render();
        callbacks.onFilterChange?.({ ...filters });
      };
      elements.list.replaceChildren(
        element('div', 'benchmarks-empty',
          element('p', 'subtle', 'No benchmarks match the current filters.'),
          clearBtn),
      );
      return;
    }

    const cards = filtered.map(run => {
      const title = run.scenario?.title ?? run.scenario?.id ?? 'Benchmark run';
      const scenarioMeta = [run.scenario?.id, run.scenario?.version ? `v${run.scenario.version}` : '']
        .filter(Boolean).join(' · ');
      const modelIds = Array.isArray(run.modelIds) ? run.modelIds : [];
      const modelChips = element('div', 'benchmark-run-models',
        ...modelIds.map(id => element('span', 'benchmark-model-chip', id)));
      const spend = runSpendSummary(run);
      const elapsed = runDurationSummary(run);
      const metaItems = [
        element('span', 'benchmark-run-meta-item', icon('clock'), formatTimestamp(run.createdAt)),
        element('span', 'benchmark-run-meta-item', icon('model'),
          `${modelIds.length} ${modelIds.length === 1 ? 'model' : 'models'}`),
        elapsed && element('span', 'benchmark-run-meta-item', icon('activity'), elapsed),
        spend && element('span', 'benchmark-run-meta-item', icon('cost'), spend),
      ].filter(Boolean);

      const hasTruncated = Boolean(run.hasTruncated)
        || (Array.isArray(run.lanes) && run.lanes.some(lane => isLaneTruncated(lane)));
      const header = element('div', 'benchmark-run-card-header',
        element('div', 'benchmark-run-title',
          scenarioMeta && element('small', 'benchmark-run-code', scenarioMeta),
          element('strong', '', title)),
        element('div', 'benchmark-run-statuses',
          hasTruncated && element('span', 'truncation-badge', 'Truncated'),
          stateLabel(run.status)));

      const metaRow = element('div', 'benchmark-run-meta', ...metaItems);

      const openButton = element('button', 'benchmark-run-open', header, modelChips, metaRow);
      openButton.type = 'button';
      openButton.disabled = Boolean(selecting || retryingRunId);
      openButton.onclick = async () => {
        if (selecting || retryingRunId) return;
        selecting = true;
        elements.list.inert = true;
        try {
          await callbacks.onSelectRun?.(run);
        } catch (error) {
          errorMessage = error?.message || 'Could not open this benchmark run.';
          render();
        } finally {
          selecting = false;
          elements.list.inert = false;
        }
      };

      let actions = null;
      if (liveMode && callbacks.onRetryRun && hasRetryableLanes(run)) {
        const isRetrying = retryingRunId === run.id;
        const retryBtn = element('button', 'benchmark-run-retry', icon('reset'),
          element('span', '', isRetrying ? 'Retrying…' : 'Retry'));
        retryBtn.type = 'button';
        retryBtn.dataset.retryRunId = run.id;
        retryBtn.title = `Retry failed lanes in ${title}`;
        retryBtn.setAttribute('aria-label', `Retry ${title}`);
        retryBtn.disabled = Boolean(selecting || retryingRunId);
        retryBtn.onclick = async () => {
          if (selecting || retryingRunId) return;
          retryingRunId = run.id;
          render();
          try {
            await callbacks.onRetryRun(run);
          } catch (error) {
            errorMessage = error?.message || 'Could not retry this benchmark run.';
          } finally {
            retryingRunId = null;
            render();
          }
        };
        actions = element('div', 'benchmark-run-actions', retryBtn);
      }

      const card = element('div', 'benchmark-run-card', openButton, actions);
      card.dataset.runId = run.id;
      return card;
    });

    elements.list.replaceChildren(...cards);
  }

  elements.search?.addEventListener('input', () => {
    filters.q = elements.search.value;
    render();
    callbacks.onFilterChange?.({ ...filters });
  });

  elements.statusFilter?.addEventListener('change', () => {
    filters.status = elements.statusFilter.value || 'all';
    render();
    callbacks.onFilterChange?.({ ...filters });
  });

  elements.scenarioFilter?.addEventListener('change', () => {
    filters.scenario = elements.scenarioFilter.value || '';
    render();
    callbacks.onFilterChange?.({ ...filters });
  });

  elements.clearFilters?.addEventListener('click', () => {
    filters = { q: '', status: 'all', scenario: '' };
    if (elements.search) elements.search.value = '';
    if (elements.statusFilter) elements.statusFilter.value = 'all';
    if (elements.scenarioFilter) elements.scenarioFilter.value = '';
    render();
    callbacks.onFilterChange?.({ ...filters });
  });

  elements.refresh?.addEventListener('click', () => {
    callbacks.onRefresh?.();
  });

  elements.newRun?.addEventListener('click', () => {
    callbacks.onNewRun?.();
  });

  return {
    setFilters(next = {}) {
      filters = {
        q: next.q ?? filters.q,
        status: next.status || 'all',
        scenario: next.scenario ?? '',
      };
      if (elements.search && elements.search.value !== filters.q) elements.search.value = filters.q;
      if (elements.statusFilter) elements.statusFilter.value = filters.status;
      if (elements.scenarioFilter) elements.scenarioFilter.value = filters.scenario;
      render();
    },
    getFilters() {
      return { ...filters };
    },
    setLoading(isLoading, { live } = {}) {
      loading = Boolean(isLoading);
      if (live !== undefined) liveMode = Boolean(live);
      if (loading) errorMessage = '';
      render();
    },
    setRuns(nextRuns, { live, scenarios } = {}) {
      runs = Array.isArray(nextRuns) ? nextRuns : [];
      loading = false;
      errorMessage = '';
      if (live !== undefined) liveMode = Boolean(live);
      if (scenarios) syncScenarioOptions(scenarios);
      render();
    },
    setError(message, { live } = {}) {
      loading = false;
      errorMessage = message || 'Could not load benchmarks.';
      if (live !== undefined) liveMode = Boolean(live);
      render();
    },
  };
}
