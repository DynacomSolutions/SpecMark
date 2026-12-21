import { promises as fs } from 'node:fs';
import os from 'node:os';
import process from 'node:process';

const GIB = 1024 ** 3;
const safeNumber = value => Number.isFinite(value) ? value : null;
const metric = (value, unit, provenance) => ({ value: safeNumber(value), unit, provenance });
const unavailable = (unit, provenance) => metric(null, unit, provenance);

function parseCounter(text, key) {
  if (typeof text !== 'string') return null;
  const line = text.split(/\r?\n/).find(item => item.startsWith(`${key} `));
  if (!line) return null;
  const value = Number(line.slice(key.length + 1).trim());
  return Number.isFinite(value) && value >= 0 ? value : null;
}
function sumProcNet(text) {
  if (typeof text !== 'string') return null;
  let total = 0; let found = false;
  for (const line of text.split(/\r?\n/).slice(2)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10) continue;
    const rx = Number(fields[1]); const tx = Number(fields[9]);
    if (Number.isFinite(rx) && Number.isFinite(tx)) { total += rx + tx; found = true; }
  }
  return found ? total : null;
}
function parseNet(text) {
  if (typeof text !== 'string') return { rx: null, tx: null };
  let rx = 0; let tx = 0; let found = false;
  for (const line of text.split(/\r?\n/).slice(2)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10) continue;
    const received = Number(fields[1]); const transmitted = Number(fields[9]);
    if (Number.isFinite(received) && Number.isFinite(transmitted)) { rx += received; tx += transmitted; found = true; }
  }
  return found ? { rx, tx } : { rx: null, tx: null };
}
function parsePressure(text) {
  if (typeof text !== 'string') return null;
  const result = {};
  for (const line of text.split(/\r?\n/)) {
    const [kind, ...parts] = line.trim().split(/\s+/);
    if (!kind) continue;
    const total = parts.find(part => part.startsWith('total='));
    result[kind] = total ? Number(total.slice(6)) : null;
  }
  return Object.keys(result).length ? result : null;
}
async function storageFootprint(path, stat = fs.lstat, readdir = fs.readdir) {
  if (!path) return null;
  let total = 0;
  async function visit(entry) {
    const info = await stat(entry, { bigint: false });
    if (info.isSymbolicLink?.()) return;
    if (info.isDirectory()) {
      const children = await readdir(entry);
      for (const child of children) await visit(`${entry}/${child}`);
    } else if (info.isFile()) total += info.size;
  }
  try { await visit(path); return total; } catch { return null; }
}

export async function startTelemetry({ onSample, env = process.env, sources = {} } = {}) {
  const readFile = sources.readFile || ((path, encoding) => fs.readFile(path, encoding));
  const stat = sources.lstat || sources.stat || fs.lstat;
  const readdir = sources.readdir || fs.readdir;
  const now = sources.now || (() => Date.now());
  const warnings = [];
  const sampleValues = [];
  const previousCounters = new Map();
  const started = now();
  let stopped = false;
  let running = false;
  let samplingPending = false;
  let timer = null;
  let inFlight = Promise.resolve();
  const cgroupRoot = env.SPECMARK_CGROUP_ROOT || '/sys/fs/cgroup';
  const storagePath = env.SPECMARK_STORAGE_PATH || null;
  const intervalMs = Number(env.SPECMARK_SAMPLE_MS);
  const configuredInterval = Number.isFinite(intervalMs) && intervalMs > 0 ? Math.max(1, Math.floor(intervalMs)) : null;
  const storageRate = Number(env.SPECMARK_STORAGE_USD_GIB_HOUR);
  const configuredStorageRate = Number.isFinite(storageRate) && storageRate >= 0 ? storageRate : null;
  const read = async (path) => { try { return await readFile(path, 'utf8'); } catch { return null; } };
  const readNumber = async (path) => { const text = await read(path); const value = text == null ? null : Number(String(text).trim()); return Number.isFinite(value) ? value : null; };
  const readProcStatusRss = async () => { const text = await read('/proc/self/status'); if (!text) return null; const line = text.split(/\r?\n/).find(item => item.startsWith('VmRSS:')); if (!line) return null; const value = Number(line.replace(/[^0-9.]/g, '')); return Number.isFinite(value) ? value * 1024 : null; };
  async function sample(phase = 'interval', force = false) {
    if ((stopped && !force) || running) return null;
    running = true;
    try {
      const [cpuText, memory, peak, ioText, memoryEvents, cpuPressure, memoryPressure, ioPressure, procCpuPressure, procMemoryPressure, procIoPressure, netText, rss, storage] = await Promise.all([
        read(`${cgroupRoot}/cpu.stat`), readNumber(`${cgroupRoot}/memory.current`), readNumber(`${cgroupRoot}/memory.peak`), read(`${cgroupRoot}/io.stat`),
        read(`${cgroupRoot}/memory.events`), read(`${cgroupRoot}/cpu.pressure`), read(`${cgroupRoot}/memory.pressure`), read(`${cgroupRoot}/io.pressure`),
        read('/proc/pressure/cpu'), read('/proc/pressure/memory'), read('/proc/pressure/io'), read('/proc/net/dev'), readProcStatusRss(), storageFootprint(storagePath, stat, readdir),
      ]);
      const io = { read: null, write: null };
      if (ioText) for (const line of ioText.split(/\r?\n/)) for (const part of line.trim().split(/\s+/)) {
        const [key, raw] = part.split('='); const value = Number(raw);
        if (key === 'rbytes' && Number.isFinite(value)) io.read = (io.read || 0) + value;
        if (key === 'wbytes' && Number.isFinite(value)) io.write = (io.write || 0) + value;
      }
      const net = parseNet(netText);
      const pressureSource = (cgroup, proc, type) => ({ value: parsePressure(cgroup) || parsePressure(proc), provenance: parsePressure(cgroup) ? `Linux cgroup v2 ${type}.pressure` : `Linux /proc/pressure/${type} fallback` });
      const pressures = { cpu: pressureSource(cpuPressure, procCpuPressure, 'cpu'), memory: pressureSource(memoryPressure, procMemoryPressure, 'memory'), io: pressureSource(ioPressure, procIoPressure, 'io') };
      const oomKill = parseCounter(memoryEvents, 'oom_kill');
      const throttled = parseCounter(cpuText, 'throttled_usec');
      const timestamp = now();
      const sampleValue = {
        phase, at: new Date(timestamp).toISOString(), elapsedMs: timestamp - started,
        cpuTime: metric(parseCounter(cpuText, 'usage_usec'), 'µs', 'Linux cgroup v2 cpu.stat usage_usec'),
        throttledTime: metric(throttled, 'µs', 'Linux cgroup v2 cpu.stat throttled_usec'),
        oomKill: metric(oomKill, 'events', 'Linux cgroup v2 memory.events oom_kill'),
        memory: metric(memory ?? rss, 'bytes', memory != null ? 'Linux cgroup v2 memory.current' : '/proc/self/status VmRSS'),
        peakMemory: metric(peak ?? rss, 'bytes', peak != null ? 'Linux cgroup v2 memory.peak' : '/proc/self/status VmRSS fallback'),
        ioRead: metric(io.read, 'bytes', 'Linux cgroup v2 io.stat rbytes'), ioWrite: metric(io.write, 'bytes', 'Linux cgroup v2 io.stat wbytes'),
        pressureCpuSome: metric(pressures.cpu.value?.some ?? null, 'µs', `${pressures.cpu.provenance} some total`), pressureCpuFull: metric(pressures.cpu.value?.full ?? null, 'µs', `${pressures.cpu.provenance} full total`), pressureMemorySome: metric(pressures.memory.value?.some ?? null, 'µs', `${pressures.memory.provenance} some total`), pressureMemoryFull: metric(pressures.memory.value?.full ?? null, 'µs', `${pressures.memory.provenance} full total`), pressureIoSome: metric(pressures.io.value?.some ?? null, 'µs', `${pressures.io.provenance} some total`), pressureIoFull: metric(pressures.io.value?.full ?? null, 'µs', `${pressures.io.provenance} full total`),
        networkRx: metric(net.rx, 'bytes', 'Linux /proc/net/dev aggregate RX'), networkTx: metric(net.tx, 'bytes', 'Linux /proc/net/dev aggregate TX'),
        storage: metric(storage, 'bytes', storagePath ? `filesystem footprint at configured path` : 'unconfigured'),
      };
      for (const [name, value] of Object.entries(sampleValue).filter(([, value]) => value && typeof value === 'object' && 'unit' in value).map(([name, value]) => [name, value.value])) {
        const previous = previousCounters.get(name);
        if (value != null && previous != null && value < previous) warnings.push(`${name} counter reset observed`);
        if (value != null) previousCounters.set(name, value);
      }
      sampleValues.push(sampleValue);
      if (typeof onSample === 'function') {
        try { await onSample(JSON.parse(JSON.stringify(sampleValue))); } catch { warnings.push('onSample callback failed'); }
      }
      return sampleValue;
    } catch { warnings.push('resource sample failed'); return null; } finally { running = false; }
  }
  const queueSample = (phase = 'interval', force = false) => {
    if (samplingPending && !force) return inFlight;
    samplingPending = true;
    inFlight = inFlight.then(() => sample(phase, force)).finally(() => { samplingPending = false; });
    return inFlight;
  };
  await queueSample('start');
  if (configuredInterval) timer = setInterval(queueSample, configuredInterval);
  return {
    async stop({ storageBytes } = {}) {
      if (this._stopPromise) return this._stopPromise;
      this._stopPromise = (async () => {
      stopped = true; if (timer) clearInterval(timer); await inFlight; await queueSample('stop', true);
      const durationMs = Math.max(0, now() - started);
      const lastSample = sampleValues.at(-1); const measured = Number.isFinite(storageBytes) && storageBytes >= 0 ? storageBytes : lastSample?.storage?.value ?? null;
      const first = sampleValues[0]; const last = sampleValues.at(-1);
      const delta = (name, unit, provenance) => {
        const startValue = first?.[name]?.value; const endValue = last?.[name]?.value;
        return metric(startValue == null || endValue == null || endValue < startValue ? null : endValue - startValue, unit, provenance);
      };
      const storageCostUsd = configuredStorageRate == null || measured == null ? null : measured / GIB * (durationMs / 3600000) * configuredStorageRate;
      this._summary = { durationMs, samples: sampleValues, warnings: [...new Set(warnings)], storageBytes: measured, storageCostUsd: metric(storageCostUsd, 'USD', 'configured SPECMARK_STORAGE_USD_GIB_HOUR × measured bytes × duration'), counterDeltas: { cpuTime: delta('cpuTime', 'µs', 'end minus start cgroup CPU counter'), throttledTime: delta('throttledTime', 'µs', 'end minus start cgroup throttled counter'), oomKill: delta('oomKill', 'events', 'end minus start cgroup OOM counter'), ioRead: delta('ioRead', 'bytes', 'end minus start cgroup read counter'), ioWrite: delta('ioWrite', 'bytes', 'end minus start cgroup write counter'), pressureCpuSome: delta('pressureCpuSome', 'µs', 'end minus start PSI some counter'), pressureCpuFull: delta('pressureCpuFull', 'µs', 'end minus start PSI full counter'), pressureMemorySome: delta('pressureMemorySome', 'µs', 'end minus start PSI some counter'), pressureMemoryFull: delta('pressureMemoryFull', 'µs', 'end minus start PSI full counter'), pressureIoSome: delta('pressureIoSome', 'µs', 'end minus start PSI some counter'), pressureIoFull: delta('pressureIoFull', 'µs', 'end minus start PSI full counter'), networkRx: delta('networkRx', 'bytes', 'end minus start /proc/net/dev counter'), networkTx: delta('networkTx', 'bytes', 'end minus start /proc/net/dev counter') } };
      return this._summary;
      })();
      return this._stopPromise;
    },
    _summary: null,
  };
}
