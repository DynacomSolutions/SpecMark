const criteria = ['Names at least three viable options', 'States concrete trade-offs', 'Addresses every supplied risk', 'Recommendation is traceable to criteria'];
const weights = { decision: 45, coverage: 35, efficiency: 20 };
const laneData = {
  opus: { name: 'Claude Opus 5.5', provider: 'Anthropic · frontier', avatar: 'O', tone: 'opus', subtask: 'Generate three options and make a recommendation grounded in the brief.', tools: ['prompt.parse', 'criteria.check'], reasoning: 'Mapping the brief to the four acceptance checks before comparing options.', output: 'Three options are viable. Option B is the strongest fit because it reduces delivery risk while preserving the core outcome.', tokens: 2840, cost: 0.085, time: 18.4, criteria: [true, true, true, true] },
  astra: { name: 'GPT-6 Astra', provider: 'OpenAI · frontier', avatar: 'A', tone: 'astra', subtask: 'Stress-test the options and expose hidden assumptions or risks.', tools: ['prompt.parse', 'risk.scan'], reasoning: 'Testing each proposal against failure modes and the stated constraint set.', output: 'Option B has the best risk-adjusted profile. Add an explicit rollback path before implementation.', tokens: 2310, cost: 0.061, time: 15.8, criteria: [true, true, true, true] },
  helium: { name: 'Gemini Helium', provider: 'Google · large', avatar: 'H', tone: 'helium', subtask: 'Create a concise decision matrix with evidence for each criterion.', tools: ['prompt.parse', 'matrix.build'], reasoning: 'Building a criterion-by-option matrix to keep the recommendation traceable.', output: 'The matrix favours Option B on feasibility and Option C on flexibility. B wins on total weighted score.', tokens: 1980, cost: 0.031, time: 12.2, criteria: [true, true, false, true] },
  neon: { name: 'Gemini Neon', provider: 'Google · frontier', avatar: 'N', tone: 'neon', subtask: 'Produce an independent answer and flag ambiguity in the brief.', tools: ['prompt.parse', 'ambiguity.scan'], reasoning: 'Looking for underspecified terms that could change the recommendation.', output: 'The brief leaves the success metric open. Under the stated constraints, Option B remains the safest recommendation.', tokens: 2570, cost: 0.072, time: 17.1, criteria: [true, false, true, true] },
};
const laneGrid = document.querySelector('#laneGrid');
const recommendation = document.querySelector('#recommendation');
const initialRecommendation = recommendation.innerHTML;
const icon = name => `<svg class="event-icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
const selectedModels = () => [...document.querySelectorAll('[data-model]')].filter(input => input.checked).map(input => input.dataset.model);
const fmtCost = value => `$${value.toFixed(3)}`;
function laneTemplate(id, state = 'queued') {
  const lane = laneData[id];
  const stateLabel = state === 'complete' ? 'Returned' : state === 'running' ? 'Running' : state === 'error' ? 'Retrying' : 'Queued';
  const stateIcon = { queued: 'clock', running: 'run', error: 'reset', complete: 'event' }[state];
  const toolRows = lane.tools.map((tool, index) => {
    const active = state === 'running' && index === 0;
    const status = state === 'complete' ? 'done' : active ? 'active' : 'queued';
    const symbol = state === 'complete' ? 'event' : active ? 'run' : 'clock';
    return `<li class="tool-event ${status === 'queued' ? 'muted' : ''}">
      ${icon(symbol)}<span>${tool}</span><span class="lane-state-time">${status}</span>
    </li>`;
  }).join('');
  const output = state === 'complete' ? lane.output : state === 'error' ? 'A transient provider response was retried. No answer was discarded.' : state === 'running' ? lane.reasoning : 'Waiting for a concurrency slot…';
  const criteriaRows = criteria.map((label, index) => {
    const result = state !== 'complete' ? 'pending' : lane.criteria[index] ? 'pass' : 'fail';
    const symbol = { pending: 'clock', pass: 'check', fail: 'cross' }[result];
    return `<div class="criteria-pill ${result}">
      ${icon(symbol)}<span><span class="sr-only">${result}: </span>${label}</span>
    </div>`;
  }).join('');
  return `<article class="lane-card ${state}" data-lane="${id}">
    <div class="lane-top">
      <div class="lane-agent">
        <span class="model-avatar ${lane.tone}" aria-hidden="true">${lane.avatar}</span>
        <div><strong>${lane.name}</strong><small>${lane.provider}</small></div>
        <span class="lane-state">${icon(stateIcon)}${stateLabel}</span>
      </div>
    </div>
    <div class="lane-body">
      <div class="lane-subtask">${icon('task')}<span>${lane.subtask}</span></div>
      <div class="lane-section-label">${icon('tool')}Activity</div>
      <ol class="tool-events">${toolRows}</ol>
      <div class="lane-section-label">${icon('thought')}Reasoning summary</div>
      <div class="reasoning">${state === 'queued' ? 'Will appear when this lane starts.' : lane.reasoning}</div>
      <div class="lane-section-label">${icon('message')}Final output</div>
      <div class="lane-output ${state !== 'complete' ? 'placeholder' : ''}">${output}</div>
    </div>
    <div class="lane-metrics">
      <span><b>${state === 'complete' ? lane.tokens.toLocaleString() : '—'}</b><small>tokens</small></span>
      <span><b>${state === 'complete' ? fmtCost(lane.cost) : '—'}</b><small>est. cost</small></span>
      <span><b>${state === 'complete' ? `${lane.time}s` : '—'}</b><small>latency</small></span>
    </div>
    <div class="lane-criteria">${criteriaRows}</div>
  </article>`;
}
function renderLanes(states = {}) { const ids = selectedModels(); laneGrid.innerHTML = ids.length ? ids.map(id => laneTemplate(id, states[id] || 'queued')).join('') : `<div class="empty-lanes">Select at least one model lane to run a benchmark.</div>`; document.querySelector('#selectedCount').textContent = ids.length; }
renderLanes();

document.querySelectorAll('[data-model]').forEach(input => input.addEventListener('change', () => { input.closest('.model-select').classList.toggle('selected', input.checked); renderLanes(); }));
document.querySelectorAll('.tag').forEach(tag => tag.addEventListener('click', () => { if (!tag.classList.contains('add-tag')) tag.classList.toggle('active'); }));
let runTimer; let startedAt; const pendingTimers = new Set();
const queueTimer = callback => { const timer = setTimeout(() => { pendingTimers.delete(timer); callback(); }, 750); pendingTimers.add(timer); };
const clearPendingTimers = () => { pendingTimers.forEach(timer => clearTimeout(timer)); pendingTimers.clear(); };
function setScores() { const ids = selectedModels(); const lanes = ids.map(id => { const data = laneData[id]; const passed = data.criteria.filter(Boolean).length; const decision = (data.criteria[0] && data.criteria[1]) ? weights.decision : data.criteria[0] ? Math.round(weights.decision / 2) : 0; const coverage = Math.round((passed / data.criteria.length) * weights.coverage); const efficiency = Math.max(0, Math.round(weights.efficiency * (1 - data.time / 30))); return { ...data, id, score: decision + coverage + efficiency }; }); if (!lanes.length) return; const avg = Math.round(lanes.reduce((sum, lane) => sum + lane.score, 0) / lanes.length); const leader = [...lanes].sort((a, b) => b.score - a.score || a.time - b.time)[0]; document.querySelector('#overallScore').textContent = avg; document.querySelector('#scoreState').textContent = 'Scored'; document.querySelector('#scoreState').classList.add('done'); document.querySelector('#comparisonRows').innerHTML = lanes.map(lane => `<tr><td class="model-name">${lane.name}</td><td>${lane.score}</td><td>${lane.tokens.toLocaleString()}</td><td>${fmtCost(lane.cost)}</td><td>${lane.time}s</td></tr>`).join(''); const others = lanes.filter(lane => lane.id !== leader.id); const margin = others.length ? leader.score - Math.max(...others.map(lane => lane.score)) : 0; const tied = others.some(lane => lane.score === leader.score); const leadText = tied ? 'shares the top score' : others.length ? `leads this run by ${margin} points` : 'is the only selected lane'; recommendation.innerHTML = `<span class="recommendation-icon">${icon('event')}</span><div><strong>${leader.name} ${leadText}.</strong><p>Scores use the documented 45% decision quality, 35% criteria coverage, and 20% efficiency weights.</p></div>`; }
function finishRun() { clearInterval(runTimer); document.querySelectorAll('[data-model]').forEach(input => { input.disabled = false; }); const ids = selectedModels(); const totalTokens = ids.reduce((sum, id) => sum + laneData[id].tokens, 0); const totalCost = ids.reduce((sum, id) => sum + laneData[id].cost, 0); const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1); document.querySelector('#wallTime').textContent = `00:${String(Math.max(1, Math.round(elapsed))).padStart(2, '0')}`; document.querySelector('#totalTokens').textContent = totalTokens.toLocaleString(); document.querySelector('#totalCost').textContent = `$${totalCost.toFixed(3)}`; document.querySelector('#runState').textContent = 'Run complete'; document.querySelector('#runButtonLabel').textContent = 'Run again'; setScores(); }
function startRun() { const ids = selectedModels(); if (!ids.length) return; clearPendingTimers(); startedAt = Date.now(); let step = 0; document.querySelector('#runState').textContent = 'Running benchmark'; document.querySelector('#runButtonLabel').textContent = 'Running…'; document.querySelector('#runButton').disabled = true; document.querySelectorAll('[data-model]').forEach(input => { input.disabled = true; }); document.querySelector('#scoreState').textContent = 'Scoring after run'; document.querySelector('#scoreState').classList.remove('done'); renderLanes(Object.fromEntries(ids.map(id => [id, 'queued']))); const states = {}; runTimer = setInterval(() => { if (step < ids.length) { const currentId = ids[step]; states[currentId] = currentId === 'neon' ? 'error' : 'running'; renderLanes(states); queueTimer(() => { states[currentId] = 'complete'; renderLanes(states); }); step += 1; } else { clearInterval(runTimer); queueTimer(() => { document.querySelector('#runButton').disabled = false; finishRun(); }); } }, 900); }
document.querySelector('#runButton').addEventListener('click', startRun); document.querySelector('#resetRun').addEventListener('click', () => { clearInterval(runTimer); clearPendingTimers(); document.querySelector('#runButton').disabled = false; document.querySelectorAll('[data-model]').forEach(input => { input.disabled = false; }); document.querySelector('#runButtonLabel').textContent = 'Run benchmark'; document.querySelector('#runState').textContent = 'Ready to run'; document.querySelector('#wallTime').textContent = '00:00'; document.querySelector('#totalTokens').textContent = '0'; document.querySelector('#totalCost').textContent = '$0.00'; document.querySelector('#overallScore').textContent = '—'; document.querySelector('#comparisonRows').innerHTML = '<tr><td colspan="5">Run the benchmark to compare selected models.</td></tr>'; document.querySelector('#scoreState').textContent = 'Awaiting run'; document.querySelector('#scoreState').classList.remove('done'); recommendation.innerHTML = initialRecommendation; renderLanes(); });
document.querySelector('#saveScenario').addEventListener('click', () => { const label = document.querySelector('#saveScenarioLabel'); label.textContent = 'Scenario saved'; queueTimer(() => { label.textContent = 'Save scenario'; }); });
document.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); if (!document.querySelector('#runButton').disabled) startRun(); } });
