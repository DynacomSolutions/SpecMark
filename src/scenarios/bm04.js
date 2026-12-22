import { cloneScenario, evidence, readJson, scoreScenario, withMandatoryQaPass } from './common.js';

export const scenario = {
  id: 'BM-04', version: '1', title: 'Zero-downtime rollout audit',
  prompt: withMandatoryQaPass(`VeloGrid proposes these changes during peak traffic:
SQL: ALTER TABLE events ADD COLUMN tenant_tier TEXT NOT NULL DEFAULT 'standard'; then a table-wide validation while holding a write-blocking lock.
Pod: readiness reads /tmp/ready, there is no liveness probe, and preStop runs sleep 10.
Router: a refused new connection produces an immediate 502.
Standby: remove the replica, then change the route, replication watchdog and alerts next week.

Both application versions must stay compatible during the release. For the SQL release, the lock acquisition timeout must be at most 500 ms and batches must not exceed 2,000 rows. /render/ready is a warm TLS endpoint that checks dependencies. /live checks the client request path without requiring upstream dependencies. The probe timeout must be between 1 and 3 seconds inclusive.

Return a compact JSON object. Use:
- schema: ordered array of SQL release actions using expand-nullable, backfill-batches, add-not-valid, validate, contract; lockTimeoutMs; batchRows; onLockTimeout; keepOldReaders
- probes: readiness and liveness objects with protocol, path and timeoutSeconds; requireWarmRender
- shutdown: signal, ordered actions (fail-readiness, stop-intake, drain-active, exit); routerConnectRetry; verifyRefusedConnect
- standby: ordered actions using update-route, update-watchdog, update-alerts, verify-health, remove-standby; atomic; verifyNoOutageAlerts
Use booleans for evidence flags. Give the abort/rollback action on SQL lock timeout as abort-and-retry. Use HTTPS as the probe protocol.`),
  criteria: [
    { id: 'AC-04.1', label: 'Expands and validates the schema online with bounded locks and batches.' },
    { id: 'AC-04.2', label: 'Uses warm HTTPS readiness and client-path liveness with safe timeouts.' },
    { id: 'AC-04.3', label: 'Drains active requests on SIGTERM and verifies router connect retries.' },
    { id: 'AC-04.4', label: 'Updates routes, watchdog and alerts together before removing the standby.' },
  ],
  limits: { lockTimeoutMs: 500, batchRows: 2000, minProbeSeconds: 1, maxProbeSeconds: 3 },
  weights: { quality: .45, coverage: .35, efficiency: .20 },
  budgets: { cost: .10, latency: 14000, resource: 120 },
  efficiencyWeights: { cost: .35, latency: .35, resource: .30 },
  gateCeiling: 50,
};

const schemaSteps = ['expand-nullable', 'backfill-batches', 'add-not-valid', 'validate', 'contract'];
const shutdownSteps = ['fail-readiness', 'stop-intake', 'drain-active', 'exit'];
const updateSteps = ['update-route', 'update-watchdog', 'update-alerts'];

function exactOrder(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length
    && expected.every((step, index) => actual[index] === step);
}

function inRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

export function materialize() { return cloneScenario(scenario); }

export function evaluate(output, metrics, provided = scenario) {
  const plan = readJson(output);
  const { schema, probes, shutdown, standby } = plan ?? {};
  const { limits } = provided;
  const healthy = (probe, path) => probe?.protocol === 'HTTPS' && probe.path === path
    && inRange(probe.timeoutSeconds, limits.minProbeSeconds, limits.maxProbeSeconds);

  const sql = exactOrder(schema?.actions, schemaSteps)
    && inRange(schema.lockTimeoutMs, 1, limits.lockTimeoutMs)
    && inRange(schema.batchRows, 1, limits.batchRows)
    && schema.onLockTimeout === 'abort-and-retry' && schema.keepOldReaders === true;
  const probeChecks = probes?.requireWarmRender === true
    && healthy(probes.readiness, '/render/ready') && healthy(probes.liveness, '/live');
  const drain = shutdown?.signal === 'SIGTERM' && exactOrder(shutdown.actions, shutdownSteps)
    && shutdown.routerConnectRetry === true && shutdown.verifyRefusedConnect === true;
  const standbyActions = standby?.actions;
  const updates = Array.isArray(standbyActions) && standbyActions.length === 5
    && updateSteps.every((step) => standbyActions.slice(0, 3).includes(step))
    && standbyActions[3] === 'verify-health' && standbyActions[4] === 'remove-standby'
    && standby.atomic === true && standby.verifyNoOutageAlerts === true;
  const checks = {
    'AC-04.1': () => evidence(sql, 'Schema steps are ordered, batches and lock waits are bounded, and old readers remain supported.', 'Provide the ordered schema actions, compatible readers, and bounded timeout and batch evidence.', Array.isArray(schema?.actions)),
    'AC-04.2': () => evidence(probeChecks, 'Both named HTTPS probe paths use safe timeouts and warm readiness is required.', 'The two distinct HTTPS probes, safe timeouts, or warm readiness evidence are missing.', Boolean(probes?.readiness && probes?.liveness)),
    'AC-04.3': () => evidence(drain, 'SIGTERM fails readiness before draining; the router retries refused connects and tests the retry.', 'Provide ordered SIGTERM drain and verified router retry evidence.', Array.isArray(shutdown?.actions)),
    'AC-04.4': () => evidence(updates, 'Route, watchdog and alert updates are atomic and health is checked before standby removal.', 'Apply all three operational updates together and verify health before removal.', Array.isArray(standbyActions)),
  };
  return scoreScenario(provided, output, metrics, checks, Object.keys(checks));
}

const reference = {
  schema: { actions: schemaSteps, lockTimeoutMs: 400, batchRows: 1000, onLockTimeout: 'abort-and-retry', keepOldReaders: true },
  probes: { readiness: { protocol: 'HTTPS', path: '/render/ready', timeoutSeconds: 2 }, liveness: { protocol: 'HTTPS', path: '/live', timeoutSeconds: 1 }, requireWarmRender: true },
  shutdown: { signal: 'SIGTERM', actions: shutdownSteps, routerConnectRetry: true, verifyRefusedConnect: true },
  standby: { actions: [...updateSteps, 'verify-health', 'remove-standby'], atomic: true, verifyNoOutageAlerts: true },
};

function compactPlan(plan) {
  return '{\n' + Object.entries(plan).map(([stage, value]) => '  "' + stage + '": ' + JSON.stringify(value)).join(',\n') + '\n}';
}

export const examples = [
  compactPlan(reference),
  compactPlan({ ...reference, schema: { ...reference.schema, lockTimeoutMs: 200, batchRows: 500 },
    standby: { ...reference.standby, actions: ['update-alerts', 'update-watchdog', 'update-route', 'verify-health', 'remove-standby'] } }),
  compactPlan({ ...reference, shutdown: { ...reference.shutdown, verifyRefusedConnect: false },
    standby: { ...reference.standby, actions: [...updateSteps, 'remove-standby', 'verify-health'] } }),
];
