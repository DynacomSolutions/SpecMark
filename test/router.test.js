import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApplication } from '../server/index.js';
import { createStore } from '../server/store.js';
import { createUrlNavigator, formatRoute, isSpaPath, normalizeProviderKey, parseBlindSlot, parseRoute } from '../src/ui/router.js';
import { recordReview } from '../src/ui/dialogs.js';
import { filterBenchmarkRuns } from '../src/ui/benchmarks.js';

const sampleUuid = '11111111-1111-4111-8111-111111111111';

test('parseRoute and formatRoute round-trip setup, history, scenarios, run, and blind-review URLs', () => {
  assert.deepEqual(parseRoute('/'), { view: 'setup', provider: 'all', q: '', scenario: '' });
  assert.equal(formatRoute({ view: 'setup', provider: 'all', q: '', scenario: 'BM-09' }, { defaultScenarioId: 'BM-09' }), '/');

  assert.deepEqual(parseRoute('/?provider=claude&q=sonnet&scenario=BM-04'), {
    view: 'setup',
    provider: 'anthropic',
    q: 'sonnet',
    scenario: 'BM-04',
  });
  assert.equal(
    formatRoute({ view: 'setup', provider: 'claude', q: 'sonnet', scenario: 'BM-04' }, { defaultScenarioId: 'BM-09' }),
    '/?provider=anthropic&q=sonnet&scenario=BM-04',
  );

  assert.deepEqual(parseRoute('/benchmarks?q=kestrel&status=completed&scenario=BM-09'), {
    view: 'benchmarks',
    aliasedFromRuns: false,
    q: 'kestrel',
    status: 'completed',
    scenario: 'BM-09',
  });
  assert.equal(
    formatRoute({ view: 'benchmarks', q: 'kestrel', status: 'completed', scenario: 'BM-09' }),
    '/benchmarks?q=kestrel&status=completed&scenario=BM-09',
  );
  assert.equal(formatRoute({ view: 'benchmarks', q: '', status: 'all', scenario: '' }), '/benchmarks');

  assert.deepEqual(parseRoute('/runs?status=failed'), {
    view: 'benchmarks',
    aliasedFromRuns: true,
    q: '',
    status: 'failed',
    scenario: '',
  });
  assert.equal(formatRoute({ view: 'runs', status: 'failed' }), '/benchmarks?status=failed');

  assert.deepEqual(parseRoute('/settings?provider=openai'), {
    view: 'settings',
    provider: 'openai',
    q: '',
    scenario: '',
  });
  assert.equal(formatRoute({ view: 'settings', provider: 'openai' }), '/settings?provider=openai');

  assert.deepEqual(parseRoute('/scenarios?category=Creative&sq=racer'), {
    view: 'scenarios',
    provider: 'all',
    q: '',
    scenario: '',
    category: 'Creative',
    sq: 'racer',
  });
  assert.equal(
    formatRoute({ view: 'scenarios', category: 'Creative', sq: 'racer' }),
    '/scenarios?category=Creative&sq=racer',
  );

  assert.deepEqual(parseRoute(`/runs/${sampleUuid}?model=opus&summary=closed`), {
    view: 'run',
    runId: sampleUuid,
    example: false,
    model: 'opus',
    summaryOpen: false,
  });
  assert.equal(
    formatRoute({ view: 'run', runId: sampleUuid, model: 'opus', summaryOpen: false }),
    `/runs/${sampleUuid}?model=opus&summary=closed`,
  );

  assert.deepEqual(parseRoute('/runs/example'), {
    view: 'run',
    runId: 'example',
    example: true,
    model: '',
    summaryOpen: true,
  });
  assert.equal(formatRoute({ view: 'run', runId: 'sample-123', example: true }), '/runs/example');

  assert.deepEqual(parseRoute(`/runs/${sampleUuid}/blind-review`), {
    view: 'blind-review',
    runId: sampleUuid,
    example: false,
    slot: 1,
    explicitSlot: false,
    blindView: 'preview',
  });

  assert.deepEqual(parseRoute(`/runs/${sampleUuid}/blind-review/2?view=source`), {
    view: 'blind-review',
    runId: sampleUuid,
    example: false,
    slot: 2,
    explicitSlot: true,
    blindView: 'source',
  });

  assert.deepEqual(parseRoute(`/runs/${sampleUuid}/blind-review/b?source=1`), {
    view: 'blind-review',
    runId: sampleUuid,
    example: false,
    slot: 2,
    explicitSlot: true,
    blindView: 'source',
  });

  assert.deepEqual(parseRoute('/runs/example/blind-review/3?view=poster'), {
    view: 'blind-review',
    runId: 'example',
    example: true,
    slot: 3,
    explicitSlot: true,
    blindView: 'poster',
  });
});

test('blind-review URLs never leak real model IDs in path or query string', () => {
  const secretModelId = 'anthropic/claude-opus-secret-42';
  const formatted = formatRoute({
    view: 'blind-review',
    runId: sampleUuid,
    slot: 2,
    blindView: 'source',
    model: secretModelId,
    modelId: secretModelId,
  });
  assert.equal(formatted, `/runs/${sampleUuid}/blind-review/2?view=source`);
  assert.ok(!formatted.includes('anthropic'));
  assert.ok(!formatted.includes('claude'));
  assert.ok(!formatted.includes('secret'));
  assert.equal(parseBlindSlot('1'), 1);
  assert.equal(parseBlindSlot('c'), 3);
  assert.equal(parseBlindSlot('0'), null);
  assert.equal(parseBlindSlot(secretModelId), null);
  assert.equal(normalizeProviderKey('Gemini'), 'google');
});

test('isSpaPath accepts valid client routes and rejects API, artifact, and unknown paths', () => {
  for (const valid of [
    '/',
    '/benchmarks',
    '/runs',
    '/scenarios',
    '/settings',
    '/runs/example',
    '/runs/example/blind-review',
    '/runs/example/blind-review/1',
    '/runs/example/blind-review/b',
    `/runs/${sampleUuid}`,
    `/runs/${sampleUuid}/blind-review`,
    `/runs/${sampleUuid}/blind-review/1`,
    `/runs/${sampleUuid}/blind-review/2`,
    `/runs/${sampleUuid}/blind-review/a`,
  ]) {
    assert.equal(isSpaPath(valid), true, `expected SPA path: ${valid}`);
  }

  for (const invalid of [
    '/api/runs',
    '/api/unknown',
    '/auth/login',
    '/healthz',
    '/src/app.js',
    '/src/missing.js',
    '/runs/not-a-uuid',
    `/runs/${sampleUuid}/artifacts/claude-opus`,
    `/runs/${sampleUuid}/blind-review/0`,
    `/runs/${sampleUuid}/blind-review/claude-opus`,
    `/runs/${sampleUuid}/unknown`,
    '/does-not-exist',
  ]) {
    assert.equal(isSpaPath(invalid), false, `expected non-SPA path: ${invalid}`);
  }
});

test('createUrlNavigator pushes content routes, replaces filter queries, and supports back/forward popstate', () => {
  const stack = [{ url: '/', state: {} }];
  let index = 0;
  const listeners = new Map();

  const win = {
    location: {
      get pathname() { return new URL(stack[index].url, 'http://specmark.local').pathname; },
      get search() { return new URL(stack[index].url, 'http://specmark.local').search; },
    },
    history: {
      get state() { return stack[index].state; },
      get length() { return stack.length; },
      pushState(state, _title, url) {
        stack.splice(index + 1);
        stack.push({ url, state });
        index = stack.length - 1;
      },
      replaceState(state, _title, url) {
        stack[index] = { url, state };
      },
      back() {
        if (index > 0) {
          index -= 1;
          for (const fn of listeners.get('popstate') ?? []) fn({ state: stack[index].state });
        }
      },
      forward() {
        if (index < stack.length - 1) {
          index += 1;
          for (const fn of listeners.get('popstate') ?? []) fn({ state: stack[index].state });
        }
      },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };

  const nav = createUrlNavigator({ win, defaultScenarioId: 'BM-09' });
  const observed = [];
  win.addEventListener('popstate', () => observed.push(nav.read()));

  // Replace filter on Setup (does not grow history stack)
  nav.replace({ view: 'setup', provider: 'anthropic', q: 'opus' });
  assert.equal(stack.length, 1);
  assert.equal(nav.currentUrl(), '/?provider=anthropic&q=opus');

  // Push Run view
  nav.push({ view: 'run', runId: sampleUuid }, { runId: sampleUuid, fromSetup: true });
  assert.equal(stack.length, 2);
  assert.equal(nav.currentUrl(), `/runs/${sampleUuid}`);

  // Replace model focus in Run view (does not grow history stack)
  nav.replace({ view: 'run', runId: sampleUuid, model: 'opus' });
  assert.equal(stack.length, 2);
  assert.equal(nav.currentUrl(), `/runs/${sampleUuid}?model=opus`);

  // Push Blind Review slot 1, then replace view=source, then push slot 2
  nav.push({ view: 'blind-review', runId: sampleUuid, slot: 1, blindView: 'preview' });
  assert.equal(stack.length, 3);
  assert.equal(nav.currentUrl(), `/runs/${sampleUuid}/blind-review/1`);

  nav.replace({ view: 'blind-review', runId: sampleUuid, slot: 1, blindView: 'source' });
  assert.equal(stack.length, 3);
  assert.equal(nav.currentUrl(), `/runs/${sampleUuid}/blind-review/1?view=source`);

  nav.push({ view: 'blind-review', runId: sampleUuid, slot: 2, blindView: 'preview' });
  assert.equal(stack.length, 4);
  assert.equal(nav.currentUrl(), `/runs/${sampleUuid}/blind-review/2`);

  // Back: slot 2 -> slot 1 (source) -> run (opus) -> setup (anthropic + opus)
  win.history.back();
  win.history.back();
  win.history.back();
  assert.deepEqual(observed.map(r => [r.view, r.slot ?? null, r.blindView ?? null, r.model ?? null, r.provider ?? null]), [
    ['blind-review', 1, 'source', null, null],
    ['run', null, null, 'opus', null],
    ['setup', null, null, null, 'anthropic'],
  ]);

  // Forward: setup -> run -> blind-review slot 1
  win.history.forward();
  win.history.forward();
  assert.equal(nav.currentUrl(), `/runs/${sampleUuid}/blind-review/1?view=source`);
});

test('blind review hydrates initial slot and view deterministically and syncs controller callbacks', t => {
  const originalDocument = globalThis.document;
  const makeNode = tag => {
    const listeners = new Map();
    const classes = new Set();
    const attrs = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      childNodes: [],
      dataset: {},
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      scrollTop: 0,
      classList: {
        add: (...c) => c.forEach(x => x && classes.add(x)),
        remove: (...c) => c.forEach(x => classes.delete(x)),
        contains: c => classes.has(c),
      },
      set className(v) { classes.clear(); String(v ?? '').split(/\s+/).filter(Boolean).forEach(x => classes.add(x)); },
      get className() { return [...classes].join(' '); },
      set textContent(v) { node.childNodes = v ? [String(v)] : []; },
      get textContent() { return node.childNodes.map(c => typeof c === 'string' ? c : c.textContent).join(''); },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      append: (...kids) => kids.filter(Boolean).forEach(k => node.childNodes.push(k)),
      replaceChildren: (...kids) => { node.childNodes = []; node.append(...kids); },
      addEventListener: (k, fn) => { if (!listeners.has(k)) listeners.set(k, []); listeners.get(k).push(fn); },
      removeEventListener: (k, fn) => { const list = listeners.get(k); if (list) { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); } },
      dispatch: (k, e = {}) => { for (const fn of [...(listeners.get(k) ?? [])]) fn(e); },
      click: () => node.dispatch('click', { preventDefault() {} }),
      focus: () => {},
      querySelectorAll: selector => {
        const res = [];
        const walk = n => {
          for (const c of n.childNodes) {
            if (!c || typeof c === 'string') continue;
            const match = selector.startsWith('.') ? c.classList.contains(selector.slice(1)) : c.tagName === selector.toUpperCase();
            if (match) res.push(c);
            walk(c);
          }
        };
        walk(node);
        return res;
      },
      querySelector: selector => node.querySelectorAll(selector)[0] ?? null,
      showModal() { node.open = true; },
      close() { if (!node.open) return; node.open = false; node.dispatch('close'); },
    };
    return node;
  };

  const dialog = makeNode('dialog');
  const dialogTitle = makeNode('h2');
  const dismiss = makeNode('button');
  const dialogForm = makeNode('form');
  const workspace = makeNode('main');
  const announcement = makeNode('div');
  const byId = new Map([
    ['dialog', dialog], ['dialogTitle', dialogTitle], ['dismiss', dismiss],
    ['dialogForm', dialogForm], ['announcement', announcement],
  ]);

  globalThis.document = {
    createElement: makeNode,
    createElementNS: (_ns, tag) => makeNode(tag),
    createTextNode: text => String(text),
    getElementById: id => byId.get(id) ?? null,
    querySelector: selector => (selector === 'main' ? workspace : null),
  };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });

  const html = '```html\n<!doctype html><html><body><h1>Demo</h1></body></html>\n```';
  const answers = [
    { modelId: 'model-alpha', output: html },
    { modelId: 'model-beta', output: html },
  ];
  const run = { id: sampleUuid, scenario: { id: 'BM-09', title: 'Demo' } };
  const events = [];

  const controller = recordReview(answers, [{ id: 'R1', label: 'Craft' }], async () => {}, run, {
    shuffle: true,
    initialIndex: 1,
    initialView: 'source',
    onCandidateChange: (slot, view) => events.push(['candidate', slot, view]),
    onViewChange: (view, slot) => events.push(['view', view, slot]),
    onClose: () => events.push(['close']),
  });

  assert.equal(controller.isOpen(), true);
  assert.deepEqual(controller.getState(), { slot: 2, view: 'source' });
  assert.ok(dialogForm.querySelector('.blind-review-stage-source'), 'initial view=source should render source panel');

  // Switch back to slot 1 via tab click
  const tabs = dialogForm.querySelectorAll('.blind-review-candidate');
  tabs[0].click();
  assert.deepEqual(controller.getState(), { slot: 1, view: 'preview' });
  assert.deepEqual(events[0], ['candidate', 1, 'preview']);

  // Programmatic setState (as on popstate) does not fire duplicate callbacks
  controller.setState({ slot: 2, view: 'source' });
  assert.deepEqual(controller.getState(), { slot: 2, view: 'source' });
  assert.equal(events.length, 1);

  // Silent close (as on popstate leaving blind review) does not fire onClose
  controller.close({ silent: true });
  assert.equal(controller.isOpen(), false);
  assert.equal(events.length, 1);
});

test('server/http.js serves index.html for SPA routes while preserving artifacts and 404s', async t => {
  const dir = await mkdtemp(join(process.env.SPECMARK_TEST_STATE_DIR || tmpdir(), 'specmark-spa-'));
  const env = { HOST: '127.0.0.1', PORT: '0', SPECMARK_DB_PATH: join(dir, 'state.db') };
  const store = await createStore({ ...env, NODE_ENV: 'test' });
  const htmlOutput = '```html\n<!doctype html><html><body><h1>Artifact</h1></body></html>\n```';
  const app = await createApplication({
    env,
    store,
    gateway: {
      configured: true,
      models: [{ id: 'first', label: 'First', provider: 'test' }],
      run: async () => ({ output: htmlOutput, metrics: { inputTokens: 5, outputTokens: 10, latencyMs: 100 } }),
    },
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true });
  });

  const { port } = await app.listen();
  const base = `http://127.0.0.1:${port}`;

  // Create a real run so we can verify both SPA routes and /artifacts/:modelId on the same UUID
  const createRes = await fetch(`${base}/api/runs`, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenarioId: 'BM-01', modelIds: ['first'] }),
  });
  assert.equal(createRes.status, 202);
  const created = await createRes.json();

  // Wait briefly for the fast mock run to complete
  let snapshot = created;
  for (let i = 0; i < 40 && (snapshot.status === 'queued' || snapshot.status === 'running'); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25));
    snapshot = await (await fetch(`${base}/api/runs/${created.id}`)).json();
  }
  assert.equal(snapshot.status, 'completed');

  // All SPA routes must return index.html (200 text/html) with root-relative asset paths
  for (const spaPath of [
    '/',
    '/benchmarks',
    '/runs',
    '/scenarios',
    '/settings',
    `/runs/${created.id}`,
    `/runs/${created.id}/blind-review`,
    `/runs/${created.id}/blind-review/1`,
    `/runs/${created.id}/blind-review/2`,
    '/runs/example',
    '/runs/example/blind-review',
    '/runs/example/blind-review/1',
  ]) {
    const res = await fetch(`${base}${spaPath}`);
    assert.equal(res.status, 200, spaPath);
    assert.match(res.headers.get('content-type') ?? '', /^text\/html/i, spaPath);
    const body = await res.text();
    assert.match(body, /href="\/src\/styles\.css"/, spaPath);
    assert.match(body, /href="\/src\/ui\/blind-review\.css"/, spaPath);
    assert.match(body, /src="\/src\/app\.js"/, spaPath);
  }

  // Artifact route must still serve extracted HTML with sandboxed CSP
  const artifactRes = await fetch(`${base}/runs/${created.id}/artifacts/first`);
  assert.equal(artifactRes.status, 200);
  assert.match(artifactRes.headers.get('content-security-policy') ?? '', /sandbox allow-scripts/);
  assert.match(await artifactRes.text(), /<h1>Artifact<\/h1>/);

  // Unknown API, auth, invalid run/slot, and unknown asset routes must return 404
  for (const missing of [
    '/api/unknown',
    '/api/runs/not-a-valid-route/extra',
    '/auth/login',
    '/src/does-not-exist.js',
    '/runs/not-a-uuid',
    `/runs/${created.id}/blind-review/first`,
    `/runs/${created.id}/blind-review/0`,
    '/unknown-page',
  ]) {
    const res = await fetch(`${base}${missing}`);
    assert.equal(res.status, 404, missing);
  }
});

test('Benchmarks, Scenarios, and Settings render as full-page sections without dialog popups', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<section id="benchmarksScreen"[^>]*>/);
  assert.match(html, /<section id="scenariosScreen"[^>]*>/);
  assert.match(html, /<section id="settingsScreen"[^>]*>/);
  assert.doesNotMatch(html, /<dialog[^>]*id="scenarioLibrary"/);
  assert.match(html, /id="benchmarksNav"[^>]*>[\s\S]*<span[^>]*>Benchmarks<\/span>/);
  assert.doesNotMatch(html, /<span>History<\/span>/);
  assert.doesNotMatch(html, /aria-haspopup="dialog"/);
});

test('filterBenchmarkRuns filters by search query, status, and scenario', () => {
  const sampleRuns = [
    { id: 'r1', status: 'completed', scenario: { id: 'BM-09', title: 'Kestrel R1 Launch' }, modelIds: ['opus', 'astra'] },
    { id: 'r2', status: 'failed', scenario: { id: 'BM-04', title: 'Zero-downtime Rollout' }, modelIds: ['helium'] },
    { id: 'r3', status: 'completed', scenario: { id: 'BM-04', title: 'Zero-downtime Rollout' }, modelIds: ['opus'] },
  ];
  assert.equal(filterBenchmarkRuns(sampleRuns, {}).length, 3);
  assert.deepEqual(filterBenchmarkRuns(sampleRuns, { status: 'completed' }).map(r => r.id), ['r1', 'r3']);
  assert.deepEqual(filterBenchmarkRuns(sampleRuns, { scenario: 'BM-04' }).map(r => r.id), ['r2', 'r3']);
  assert.deepEqual(filterBenchmarkRuns(sampleRuns, { q: 'helium' }).map(r => r.id), ['r2']);
  assert.deepEqual(filterBenchmarkRuns(sampleRuns, { q: 'rollout', status: 'completed' }).map(r => r.id), ['r3']);
});
