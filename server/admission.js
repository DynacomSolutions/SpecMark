import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const processId = randomUUID();
const utf8 = new TextDecoder('utf-8', { fatal: true });

function validId(value, safeText) {
  return typeof value === 'string' && /^[A-Za-z0-9]/.test(value)
    && !/[^A-Za-z0-9._-]/.test(value) && safeText(value) === value;
}

export function createAdmissionPolicy(env, safeText) {
  const { SPECMARK_RELEASE_ID: release, SPECMARK_ADMISSION_FILE: file } = env;
  const enabled = release !== undefined || file !== undefined;
  const releaseId = validId(release, safeText) ? release : undefined;

  function read() {
    if (!enabled) return { admission: 'open' };
    if (!releaseId || typeof file !== 'string' || !file) return null;
    try {
      const policy = JSON.parse(utf8.decode(readFileSync(file)));
      if (!policy || Object.keys(policy).length !== 3 || policy.releaseId !== releaseId
        || !validId(policy.revision, safeText) || !['open', 'closed'].includes(policy.admission)) return null;
      return policy;
    } catch {
      return null;
    }
  }

  return { releaseId, processId, read };
}
