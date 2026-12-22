import test from 'node:test';
import assert from 'node:assert/strict';
import { startTelemetry } from '../server/telemetry.js';

function sources(values) {
  let index = 0;
  return {
    now: () => values.times[Math.min(index, values.times.length - 1)],
    readFile: async path => {
      const set = values.files[Math.min(index++, values.files.length - 1)] || {};
      if (!(path in set)) throw new Error('missing');
      return set[path];
    },
    stat: async () => ({ isDirectory: () => false, isFile: () => true, size: 4096 }),
    readdir: async () => [],
  };
}

test('captures start and stop samples with units, provenance, and cost', async () => {
  const root = '/synthetic';
  const files = [
    { [`${root}/cpu.stat`]: 'usage_usec 10\n', [`${root}/memory.current`]: '100', [`${root}/memory.peak`]: '120', [`${root}/io.stat`]: '8:0 rbytes=20 wbytes=30', '/proc/pressure/cpu': 'some avg10=0 total=4', '/proc/pressure/memory': 'some avg10=0 total=5', '/proc/pressure/io': 'some avg10=0 total=6', '/proc/net/dev': 'Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast |bytes packets errs drop fifo colls carrier compressed\n eth0: 40 0 0 0 0 0 0 0 50 0 0 0 0 0 0 0 0', '/proc/self/status': 'VmRSS: 1 kB' },
    { [`${root}/cpu.stat`]: 'usage_usec 15\n', [`${root}/memory.current`]: '110', [`${root}/memory.peak`]: '130', [`${root}/io.stat`]: '8:0 rbytes=25 wbytes=35', '/proc/pressure/cpu': 'some avg10=0 total=8', '/proc/pressure/memory': 'some avg10=0 total=9', '/proc/pressure/io': 'some avg10=0 total=10', '/proc/net/dev': 'Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast |bytes packets errs drop fifo colls carrier compressed\n eth0: 45 0 0 0 0 0 0 0 55 0 0 0 0 0 0 0 0', '/proc/self/status': 'VmRSS: 1 kB' },
  ];
  const seen = [];
  const telemetry = await startTelemetry({ env: { SPECMARK_CGROUP_ROOT: root, SPECMARK_STORAGE_USD_GIB_HOUR: '2' }, onSample: sample => seen.push(sample), sources: sources({ times: [1000, 3601000], files }) });
  const summary = await telemetry.stop({ storageBytes: 1024 ** 3 });
  assert.equal(summary.samples[0].phase, 'start');
  assert.equal(summary.samples.at(-1).phase, 'stop');
  assert.equal(summary.samples.at(-1).cpuTime.unit, 'µs');
  assert.equal(summary.samples.at(-1).cpuTime.provenance.includes('cgroup v2'), true);
  assert.equal(summary.storageCostUsd.value, 2);
  assert.equal(seen.length, 2);
});

test('handles counter rollover and unavailable sources without negative values', async () => {
  const root = '/synthetic';
  const files = [
    { [`${root}/cpu.stat`]: 'usage_usec 90\n', [`${root}/memory.current`]: '100', [`${root}/memory.peak`]: '100', [`${root}/io.stat`]: '8:0 rbytes=9 wbytes=9' },
    { [`${root}/cpu.stat`]: 'usage_usec 2\n', [`${root}/memory.current`]: '110', [`${root}/memory.peak`]: '110', [`${root}/io.stat`]: '8:0 rbytes=2 wbytes=2' },
  ];
  const telemetry = await startTelemetry({ env: { SPECMARK_CGROUP_ROOT: root }, sources: sources({ times: [0, 10], files }) });
  const summary = await telemetry.stop();
  assert.equal(summary.samples.at(-1).cpuTime.value, 2);
  assert.equal(summary.warnings.includes('cpuTime counter reset observed'), true);
  assert.equal(summary.samples.at(-1).networkRx.value, null);
  assert.equal(summary.storageCostUsd.value, null);
});

test('serialises callback sampling and returns one summary for repeated stop', async () => {
  let active = 0; let maxActive = 0;
  const telemetry = await startTelemetry({ onSample: async () => { active += 1; maxActive = Math.max(maxActive, active); await new Promise(resolve => setTimeout(resolve, 2)); active -= 1; }, env: { SPECMARK_SAMPLE_MS: '1' }, sources: { readFile: async () => { throw new Error('unavailable'); }, now: (() => { let n = 0; return () => n += 1; })() } });
  await new Promise(resolve => setTimeout(resolve, 5));
  const [first, second] = await Promise.all([telemetry.stop(), telemetry.stop()]);
  assert.equal(first, second);
  assert.equal(maxActive, 1);
  assert.equal(first.samples.some(sample => sample.phase === 'start'), true);
  assert.equal(first.samples.some(sample => sample.phase === 'stop'), true);
});

test('reports cgroup OOM, throttling, PSI some/full, and end-to-end deltas', async () => {
  const root = '/synthetic'; let phase = 0;
  const readFile = async path => {
    if (path === `${root}/cpu.stat`) phase += 1;
    const values = [
      { cpu: 'usage_usec 10\nthrottled_usec 3\n', events: 'oom_kill 1\n', pressure: 'some avg10=0 total=4\nfull avg10=0 total=2\n' },
      { cpu: 'usage_usec 20\nthrottled_usec 8\n', events: 'oom_kill 2\n', pressure: 'some avg10=0 total=9\nfull avg10=0 total=5\n' },
    ][Math.min(phase - 1, 1)];
    if (path === `${root}/cpu.stat`) return values.cpu;
    if (path === `${root}/memory.events`) return values.events;
    if (path.endsWith('.pressure')) return values.pressure;
    if (path === `${root}/io.stat`) return '8:0 rbytes=1 wbytes=2';
    if (path.endsWith('memory.current') || path.endsWith('memory.peak')) return '10';
    throw new Error('missing');
  };
  const telemetry = await startTelemetry({ env: { SPECMARK_CGROUP_ROOT: root }, sources: { readFile, now: (() => { let n = 0; return () => n += 10; })() } });
  const summary = await telemetry.stop();
  assert.equal(summary.samples.at(-1).oomKill.value, 2);
  assert.equal(summary.samples.at(-1).pressureCpuFull.value, 5);
  assert.equal(summary.samples.at(-1).pressureCpuFull.provenance.includes('cgroup v2'), true);
  assert.equal(summary.counterDeltas.cpuTime.value, 10);
  assert.equal(summary.counterDeltas.throttledTime.value, 5);
  assert.equal(summary.counterDeltas.oomKill.value, 1);
});
