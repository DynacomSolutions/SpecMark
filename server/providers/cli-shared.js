import { spawn } from 'node:child_process';
import { text } from './shared.js';

const STRIPPED_ENV_KEYS = new Set([
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
]);

const BASE_ALLOWED_ENV_KEYS = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'TERM',
  'COLORTERM',
  'TMPDIR',
  'TEMP',
  'TMP',
  'TZ',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NO_PROXY',
  'no_proxy',
]);

const BASE_ALLOWED_ENV_PREFIXES = ['LC_', 'XDG_'];
const DEFAULT_KILL_GRACE_MS = 2000;
const MAX_STDERR_BYTES = 8192;

export function resolveCliBinary(env = process.env, envVar, defaultBin) {
  const configured = typeof env?.[envVar] === 'string' ? env[envVar].trim() : '';
  if (configured && !configured.includes('\0')) return configured;
  return defaultBin;
}

export function buildSanitizedCliEnv(env = process.env, { allowKeys = [], allowPrefixes = [], stripKeys = [], extra = {} } = {}) {
  const allowedKeys = new Set([...BASE_ALLOWED_ENV_KEYS, ...allowKeys]);
  const allowedPrefixes = [...BASE_ALLOWED_ENV_PREFIXES, ...allowPrefixes];
  const stripped = new Set([...STRIPPED_ENV_KEYS, ...stripKeys]);
  const sanitized = {};

  for (const [key, value] of Object.entries(env ?? {})) {
    if (typeof value !== 'string') continue;
    if (stripped.has(key)) continue;
    if (/^SPECMARK_GATEWAY_KEY(?:_|$)/.test(key)) continue;
    if (allowedKeys.has(key) || allowedPrefixes.some(prefix => key.startsWith(prefix))) {
      sanitized[key] = value;
    }
  }

  for (const [key, value] of Object.entries(extra)) {
    if (typeof value === 'string' && !stripped.has(key)) {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

export function classifyCliExitError({ bin, code, signalName, stderr }) {
  const lower = (stderr ?? '').toLowerCase();
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      code: 'UPSTREAM_ERROR',
      message: `${bin} CLI was rate limited`,
      details: { status: 429, failureKind: 'rate_limited', retryable: true },
    };
  }
  if (lower.includes('401') || lower.includes('403') || lower.includes('unauthorized') || lower.includes('not logged in')) {
    return {
      code: 'UPSTREAM_ERROR',
      message: `${bin} CLI authentication failed`,
      details: { failureKind: 'upstream_error', retryable: false },
    };
  }
  const detail = signalName ? `signal ${signalName}` : `exit code ${code ?? 'unknown'}`;
  return {
    code: 'UPSTREAM_ERROR',
    message: `${bin} CLI failed (${detail})`,
    details: { failureKind: 'upstream_error', retryable: false },
  };
}

export async function runCliNdjson({
  bin,
  args,
  stdinText,
  env,
  cwd,
  signal,
  onEvent,
  killGraceMs = DEFAULT_KILL_GRACE_MS,
}) {
  if (signal?.aborted) {
    const abortError = new Error('CLI request cancelled');
    abortError.name = 'AbortError';
    throw abortError;
  }

  let child;
  try {
    child = spawn(bin, args, {
      shell: false,
      env,
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    const err = new Error(`Unable to start ${bin} CLI`);
    err.cliCode = 'UPSTREAM_UNAVAILABLE';
    err.cause = error;
    throw err;
  }

  let killTimer = null;
  let aborted = false;
  let stderr = '';
  let spawnError = null;
  let processingError = null;
  let stdoutDone = false;

  const clearKillTimer = () => {
    if (killTimer !== null) {
      clearTimeout(killTimer);
      killTimer = null;
    }
  };

  const terminateChild = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try { child.kill('SIGTERM'); } catch { /* ignore already-exited */ }
    clearKillTimer();
    killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }, killGraceMs);
    killTimer.unref?.();
  };

  const onAbort = () => {
    aborted = true;
    terminateChild();
  };

  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', chunk => {
    if (stderr.length < MAX_STDERR_BYTES) {
      stderr += chunk.slice(0, MAX_STDERR_BYTES - stderr.length);
    }
  });

  const exitPromise = new Promise(resolve => {
    child.once('error', error => {
      spawnError = error;
      clearKillTimer();
      resolve({ code: null, signalName: null });
    });
    child.once('close', (code, signalName) => {
      clearKillTimer();
      resolve({ code, signalName });
    });
  });

  if (child.stdin) {
    child.stdin.on('error', () => { /* ignore EPIPE if child exits early */ });
    if (typeof stdinText === 'string' && stdinText.length > 0) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  }

  let sawJsonEvent = false;
  let sawDone = false;

  try {
    if (child.stdout) {
      const decoder = new TextDecoder();
      let buffer = '';

      const handleLine = async rawLine => {
        const line = rawLine.trim();
        if (!line) return false;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch {
          return false;
        }
        if (!parsed || typeof parsed !== 'object') return false;
        sawJsonEvent = true;
        const done = await onEvent(parsed);
        if (done === true) sawDone = true;
        return done === true;
      };

      for await (const chunk of child.stdout) {
        if (aborted || signal?.aborted) break;
        buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
        const lines = buffer.split(/\r\n|\n|\r(?!$)/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (aborted || signal?.aborted) break;
          await handleLine(line);
        }
      }

      if (!aborted && !signal?.aborted) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          await handleLine(buffer);
        }
      }
      stdoutDone = true;
    }
  } catch (error) {
    processingError = error;
    terminateChild();
  }

  const { code, signalName } = await exitPromise;
  if (signal) {
    signal.removeEventListener('abort', onAbort);
  }
  clearKillTimer();

  if (aborted || signal?.aborted) {
    const abortError = new Error('CLI request cancelled');
    abortError.name = 'AbortError';
    throw abortError;
  }

  if (processingError) {
    throw processingError;
  }

  if (spawnError) {
    const err = new Error(
      spawnError.code === 'ENOENT'
        ? `${bin} CLI binary is not available`
        : `Unable to run ${bin} CLI`,
    );
    err.cliCode = 'UPSTREAM_UNAVAILABLE';
    err.cause = spawnError;
    throw err;
  }

  if (code !== 0 && !sawDone) {
    const classified = classifyCliExitError({ bin, code, signalName, stderr: text(stderr) });
    const err = new Error(classified.message);
    err.cliCode = classified.code;
    err.cliDetails = classified.details;
    throw err;
  }

  return { code, signalName, sawJsonEvent, sawDone, stdoutDone, stderr };
}
