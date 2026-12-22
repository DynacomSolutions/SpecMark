const uuidPattern = /^[\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12}$/;
const runSegmentPattern = /^(?:example|[\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12})$/;
const blindViews = new Set(['preview', 'poster', 'source']);

export function normalizeProviderKey(raw) {
  if (typeof raw !== 'string') return 'all';
  const lower = raw.trim().toLowerCase();
  if (!lower || lower === 'all') return 'all';
  if (lower === 'routes' || lower === 'route') return 'routes';
  if (lower === 'openai' || lower === 'codex') return 'openai';
  if (lower === 'anthropic' || lower === 'anthropic claude' || lower === 'claude') return 'anthropic';
  if (lower === 'google gemini' || lower === 'gemini' || lower === 'google') return 'google';
  if (['kimi', 'moonshot', 'moonshot ai', 'moonshotai'].includes(lower)) return 'kimi';
  if (lower === 'xai' || lower === 'x.ai' || lower === 'grok') return 'xai';
  if (lower === 'z.ai' || lower === 'zai' || lower === 'zhipu') return 'zai';
  if (['amazon bedrock', 'aws bedrock', 'bedrock'].includes(lower)) return 'bedrock';
  return lower;
}

export function parseBlindSlot(raw) {
  if (raw == null || raw === '') return 1;
  const text = String(raw).trim();
  if (/^[1-9]\d*$/.test(text)) return Number(text);
  if (/^[a-zA-Z]$/.test(text)) return text.toLowerCase().charCodeAt(0) - 96;
  return null;
}

export function isValidRunId(id) {
  return typeof id === 'string' && (id === 'example' || uuidPattern.test(id));
}

export function isSpaPath(pathname) {
  const clean = normalizePathname(pathname);
  if (clean === '/' || clean === '/benchmarks' || clean === '/runs' || clean === '/scenarios' || clean === '/settings') return true;
  const match = /^\/runs\/([^/]+)(?:\/blind-review(?:\/([^/]+))?)?$/.exec(clean);
  if (!match) return false;
  if (!runSegmentPattern.test(match[1])) return false;
  if (match[2] !== undefined && parseBlindSlot(match[2]) === null) return false;
  return true;
}

function normalizePathname(pathname) {
  if (typeof pathname !== 'string' || !pathname) return '/';
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return clean || '/';
}

function toParts(input) {
  if (typeof input === 'string') {
    const parsed = new URL(input, 'http://specmark.local');
    return { pathname: parsed.pathname, searchParams: parsed.searchParams };
  }
  if (input instanceof URL) {
    return { pathname: input.pathname, searchParams: input.searchParams };
  }
  const pathname = input?.pathname ?? '/';
  const search = input?.search ?? '';
  return { pathname, searchParams: new URLSearchParams(search) };
}

function parseSetupParams(searchParams) {
  const provider = normalizeProviderKey(searchParams.get('provider'));
  const q = searchParams.get('q') ?? '';
  const scenario = (searchParams.get('scenario') ?? '').trim();
  return { provider, q, scenario };
}

function parseBlindView(searchParams) {
  const rawView = (searchParams.get('view') ?? '').trim().toLowerCase();
  if (blindViews.has(rawView)) return rawView;
  const rawSource = (searchParams.get('source') ?? '').trim().toLowerCase();
  if (rawSource === '1' || rawSource === 'true') return 'source';
  return 'preview';
}

export function parseRoute(input) {
  const { pathname: rawPathname, searchParams } = toParts(input);
  const pathname = normalizePathname(rawPathname);

  if (pathname === '/benchmarks' || pathname === '/runs') {
    const status = (searchParams.get('status') ?? '').trim().toLowerCase() || 'all';
    return {
      view: 'benchmarks',
      aliasedFromRuns: pathname === '/runs',
      q: searchParams.get('q') ?? '',
      status,
      scenario: (searchParams.get('scenario') ?? '').trim(),
    };
  }

  if (pathname === '/scenarios') {
    return {
      view: 'scenarios',
      ...parseSetupParams(searchParams),
      category: (searchParams.get('category') ?? '').trim() || 'All',
      sq: searchParams.get('sq') ?? '',
    };
  }

  if (pathname === '/settings') {
    return {
      view: 'settings',
      ...parseSetupParams(searchParams),
    };
  }

  const blindMatch = /^\/runs\/([^/]+)\/blind-review(?:\/([^/]+))?$/.exec(pathname);
  if (blindMatch) {
    let runId;
    try { runId = decodeURIComponent(blindMatch[1]); }
    catch { runId = blindMatch[1]; }
    const parsedSlot = blindMatch[2] === undefined ? 1 : parseBlindSlot(blindMatch[2]);
    return {
      view: 'blind-review',
      runId,
      example: runId === 'example',
      slot: parsedSlot ?? 1,
      explicitSlot: blindMatch[2] !== undefined && parsedSlot !== null,
      blindView: parseBlindView(searchParams),
    };
  }

  const runMatch = /^\/runs\/([^/]+)$/.exec(pathname);
  if (runMatch) {
    let runId;
    try { runId = decodeURIComponent(runMatch[1]); }
    catch { runId = runMatch[1]; }
    const model = (searchParams.get('model') ?? '').trim();
    const summaryRaw = (searchParams.get('summary') ?? '').trim().toLowerCase();
    const summaryOpen = !(summaryRaw === '0' || summaryRaw === 'closed' || summaryRaw === 'false');
    return {
      view: 'run',
      runId,
      example: runId === 'example',
      model,
      summaryOpen,
    };
  }

  return {
    view: 'setup',
    ...parseSetupParams(searchParams),
  };
}

function appendSetupParams(params, route, { defaultScenarioId } = {}) {
  const provider = normalizeProviderKey(route.provider);
  if (provider !== 'all') params.set('provider', provider);
  if (route.q) params.set('q', route.q);
  if (route.scenario && route.scenario !== defaultScenarioId) {
    params.set('scenario', route.scenario);
  }
}

export function formatRoute(route, options = {}) {
  const params = new URLSearchParams();
  let pathname = '/';

  if (route.view === 'benchmarks' || route.view === 'runs') {
    pathname = '/benchmarks';
    if (route.q) params.set('q', route.q);
    if (route.status && route.status !== 'all') params.set('status', route.status);
    if (route.scenario) params.set('scenario', route.scenario);
  } else if (route.view === 'scenarios') {
    pathname = '/scenarios';
    appendSetupParams(params, route, options);
    if (route.category && route.category !== 'All') params.set('category', route.category);
    if (route.sq) params.set('sq', route.sq);
  } else if (route.view === 'settings') {
    pathname = '/settings';
    appendSetupParams(params, route, options);
  } else if (route.view === 'run') {
    const id = route.example ? 'example' : encodeURIComponent(String(route.runId));
    pathname = `/runs/${id}`;
    if (route.model) params.set('model', route.model);
    if (route.summaryOpen === false) params.set('summary', 'closed');
  } else if (route.view === 'blind-review') {
    const id = route.example ? 'example' : encodeURIComponent(String(route.runId));
    const slot = Number.isInteger(route.slot) && route.slot >= 1 ? route.slot : 1;
    // Never include modelId in path or query string for blind review routes.
    pathname = route.omitSlot ? `/runs/${id}/blind-review` : `/runs/${id}/blind-review/${slot}`;
    if (route.blindView && route.blindView !== 'preview' && blindViews.has(route.blindView)) {
      params.set('view', route.blindView);
    }
  } else {
    pathname = '/';
    appendSetupParams(params, route, options);
  }

  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

export function createUrlNavigator({ win = globalThis.window, defaultScenarioId } = {}) {
  const currentUrl = () => {
    if (!win?.location) return '/';
    return `${win.location.pathname || '/'}${win.location.search || ''}`;
  };

  function read() {
    return parseRoute(win?.location ?? '/');
  }

  function push(route, state = {}) {
    const next = formatRoute(route, { defaultScenarioId });
    if (!win?.history?.pushState) return next;
    if (currentUrl() !== next) {
      win.history.pushState(state, '', next);
    }
    return next;
  }

  function replace(route, state) {
    const next = formatRoute(route, { defaultScenarioId });
    if (!win?.history?.replaceState) return next;
    const nextState = state !== undefined ? state : (win.history.state ?? {});
    if (currentUrl() !== next) {
      win.history.replaceState(nextState, '', next);
    }
    return next;
  }

  return { read, push, replace, currentUrl };
}
