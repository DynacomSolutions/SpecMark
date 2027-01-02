import { element, icon, stateLabel } from './view.js';
import { duration, hasRetryableLanes, isLaneTruncated, runSpendText, wallMs } from './runs.js';
import { formatDateTimeIntl, t, tp } from './i18n.js';

const STATUS_OPTION_KEYS = [
  ['all', 'benchmarks.allStatuses'],
  ['completed', 'status.completedFilter'],
  ['running', 'status.running'],
  ['queued', 'status.queued'],
  ['partial', 'status.partial'],
  ['failed', 'status.failed'],
  ['cancelled', 'status.cancelled'],
];

function formatTimestamp(iso) {
  return formatDateTimeIntl(iso, {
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
  let nextCursor = null;
  let loading = false;
  let loadingMore = false;
  let errorMessage = '';
  let loadMoreError = '';
  let liveMode = false;
  let selecting = false;
  let retryingRunId = null;
  let filters = { q: '', status: 'all', scenario: '' };

  let knownScenarios = [];

  function syncScenarioOptions(scenarios = knownScenarios) {
    knownScenarios = scenarios;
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
    const options = [new Option(t('benchmarks.allScenarios'), '')];
    for (const [id, title] of seen.entries()) {
      options.push(new Option(`${id} · ${title}`, id));
    }
    elements.scenarioFilter.replaceChildren(...options);
    elements.scenarioFilter.value = seen.has(current) ? current : '';
  }

  function syncStatusOptions() {
    if (!elements.statusFilter) return;
    elements.statusFilter.replaceChildren(...STATUS_OPTION_KEYS.map(([value, key]) => new Option(t(key), value)));
    elements.statusFilter.value = STATUS_OPTION_KEYS.some(([value]) => value === filters.status) ? filters.status : 'all';
  }

  function updateClearButton() {
    if (!elements.clearFilters) return;
    const hasFilter = Boolean(filters.q.trim() || filters.status !== 'all' || filters.scenario);
    elements.clearFilters.hidden = !hasFilter;
  }

  function render() {
    syncStatusOptions();
    syncScenarioOptions();
    if (elements.search && elements.search.value !== filters.q) {
      elements.search.value = filters.q;
    }
    if (elements.subtitle) {
      elements.subtitle.textContent = liveMode
        ? t('benchmarks.subtitleLive')
        : t('benchmarks.subtitleReplay');
    }
    updateClearButton();

    if (loading) {
      if (elements.count) elements.count.textContent = t('benchmarks.loadingBadge');
      elements.list.replaceChildren(element('p', 'benchmarks-state subtle', t('benchmarks.loadingList')));
      return;
    }

    if (errorMessage) {
      if (elements.count) elements.count.textContent = '';
      const retry = element('button', '', icon('reset'), t('benchmarks.retry'));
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
        elements.count.textContent = t('benchmarks.runCountZero');
      } else if (filtered.length === runs.length) {
        elements.count.textContent = tp('benchmarks.runCount', runs.length);
      } else {
        elements.count.textContent = t('benchmarks.runCountFiltered', { filtered: filtered.length, total: runs.length });
      }
    }

    if (!runs.length) {
      const startBtn = element('button', 'primary', icon('plus'), t('benchmarks.startBenchmark'));
      startBtn.type = 'button';
      startBtn.onclick = () => callbacks.onNewRun?.();
      elements.list.replaceChildren(
        element('div', 'benchmarks-empty',
          element('p', 'subtle', liveMode
            ? t('benchmarks.emptyLive')
            : t('benchmarks.emptyReplay')),
          startBtn),
      );
      return;
    }

    if (!filtered.length) {
      const clearBtn = element('button', '', t('benchmarks.clearFilters'));
      clearBtn.type = 'button';
      clearBtn.onclick = () => {
        filters = { q: '', status: 'all', scenario: '' };
        if (elements.search) elements.search.value = '';
        if (elements.statusFilter) elements.statusFilter.value = 'all';
        if (elements.scenarioFilter) elements.scenarioFilter.value = '';
        render();
        callbacks.onFilterChange?.({ ...filters });
      };
      const emptyFilteredChildren = [
        element('p', 'subtle', t('benchmarks.emptyFiltered')),
        clearBtn,
      ];
      if (liveMode && nextCursor && callbacks.onLoadMore) {
        const moreBtn = element('button', 'benchmarks-load-more',
          loadingMore ? t('benchmarks.loadingMore') : t('benchmarks.loadMore'));
        moreBtn.type = 'button';
        moreBtn.disabled = Boolean(loadingMore || selecting || retryingRunId);
        moreBtn.onclick = () => {
          if (loadingMore || selecting || retryingRunId) return;
          callbacks.onLoadMore?.(nextCursor);
        };
        if (loadMoreError) emptyFilteredChildren.push(element('p', 'dialog-error', loadMoreError));
        emptyFilteredChildren.push(moreBtn);
      }
      elements.list.replaceChildren(
        element('div', 'benchmarks-empty', ...emptyFilteredChildren),
      );
      return;
    }

    const cards = filtered.map(run => {
      const title = run.scenario?.title ?? run.scenario?.id ?? t('benchmarks.defaultTitle');
      const scenarioMeta = [run.scenario?.id, run.scenario?.version ? `v${run.scenario.version}` : '']
        .filter(Boolean).join(' · ');
      const modelIds = Array.isArray(run.modelIds) ? run.modelIds : [];
      const modelChips = element('div', 'benchmark-run-models',
        ...modelIds.map(id => element('span', 'benchmark-model-chip', id)));
      const spend = runSpendSummary(run);
      const elapsed = runDurationSummary(run);
      const metaItems = [
        element('span', 'benchmark-run-meta-item', icon('clock'), formatTimestamp(run.createdAt)),
        element('span', 'benchmark-run-meta-item', icon('model'), tp('benchmarks.modelCount', modelIds.length)),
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
          hasTruncated && element('span', 'truncation-badge', t('benchmarks.truncated')),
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
          errorMessage = error?.message || t('benchmarks.openError');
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
          element('span', '', isRetrying ? t('benchmarks.retrying') : t('benchmarks.retry')));
        retryBtn.type = 'button';
        retryBtn.dataset.retryRunId = run.id;
        retryBtn.title = t('benchmarks.retryRunTitle', { title });
        retryBtn.setAttribute('aria-label', t('benchmarks.retryRunAria', { title }));
        retryBtn.disabled = Boolean(selecting || retryingRunId);
        retryBtn.onclick = async () => {
          if (selecting || retryingRunId) return;
          retryingRunId = run.id;
          render();
          try {
            await callbacks.onRetryRun(run);
          } catch (error) {
            errorMessage = error?.message || t('benchmarks.retryError');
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

    const footerItems = [];
    if (liveMode && nextCursor && callbacks.onLoadMore) {
      const moreBtn = element('button', 'benchmarks-load-more',
        loadingMore ? t('benchmarks.loadingMore') : t('benchmarks.loadMore'));
      moreBtn.type = 'button';
      moreBtn.disabled = Boolean(loadingMore || selecting || retryingRunId);
      moreBtn.onclick = () => {
        if (loadingMore || selecting || retryingRunId) return;
        callbacks.onLoadMore?.(nextCursor);
      };
      footerItems.push(element('div', 'benchmarks-pagination',
        loadMoreError ? element('p', 'dialog-error', loadMoreError) : null,
        moreBtn));
    }

    elements.list.replaceChildren(...cards, ...footerItems);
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
      if (loading) {
        loadingMore = false;
        errorMessage = '';
        loadMoreError = '';
      }
      if (live !== undefined) liveMode = Boolean(live);
      render();
    },
    setLoadingMore(isLoadingMore) {
      loadingMore = Boolean(isLoadingMore);
      if (loadingMore) loadMoreError = '';
      render();
    },
    setLoadMoreError(message) {
      loadingMore = false;
      loadMoreError = message || t('benchmarks.loadError');
      render();
    },
    setRuns(nextRuns, { live, scenarios, nextCursor: cursor = null } = {}) {
      runs = Array.isArray(nextRuns) ? nextRuns : [];
      nextCursor = cursor ?? null;
      loading = false;
      loadingMore = false;
      errorMessage = '';
      loadMoreError = '';
      if (live !== undefined) liveMode = Boolean(live);
      if (scenarios) syncScenarioOptions(scenarios);
      render();
    },
    appendRuns(moreRuns, { scenarios, nextCursor: cursor = null } = {}) {
      const seen = new Set(runs.map(item => item.id));
      const added = (Array.isArray(moreRuns) ? moreRuns : []).filter(item => item && !seen.has(item.id));
      runs = [...runs, ...added];
      nextCursor = cursor ?? null;
      loadingMore = false;
      loadMoreError = '';
      if (scenarios) syncScenarioOptions(scenarios);
      render();
    },
    setError(message, { live } = {}) {
      loading = false;
      loadingMore = false;
      errorMessage = message || t('benchmarks.loadError');
      if (live !== undefined) liveMode = Boolean(live);
      render();
    },
    render,
  };
}
