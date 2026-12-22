import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { RequestError } from './runner.js';

const WHOIS_PATH = '/localapi/v0/whois?addr=';
const SESSION_COOKIE = 'specmark_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

const clientRange = new BlockList();
clientRange.addSubnet('100.64.0.0', 10, 'ipv4');
clientRange.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

function addressFamily(address) {
  if (typeof address !== 'string' || address.includes('%')) return null;
  const version = isIP(address);
  return version ? 'ipv' + version : null;
}

function contains(addresses, address) {
  const family = addressFamily(address);
  return family !== null && addresses.check(address, family);
}

function validDnsName(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 253) return false;
  return value.split('.').every(label => label.length >= 1 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
}

function parseNetwork(value) {
  const [address, prefix, ...extra] = value.split('/');
  const family = addressFamily(address);
  if (!family || extra.length) return null;
  const maxBits = family === 'ipv4' ? 32 : 128;
  const bits = prefix === undefined ? maxBits : Number(prefix);
  if (prefix !== undefined && (!/^\d+$/.test(prefix) || bits < 1 || bits > maxBits)) return null;
  return { address, family, bits, maxBits };
}

function optionalList(value, key) {
  if (value === undefined) return [];
  if (typeof value !== 'string') throw new Error('Invalid ' + key + '.');
  const values = value.split(',').map(item => item.trim());
  if (values.some(item => !item)) throw new Error('Invalid ' + key + '.');
  return values;
}

function configured(env) {
  const requested = Object.keys(env).some(key => key.startsWith('SPECMARK_TAILSCALE_'));
  if (!requested) return null;
  const socket = env.SPECMARK_TAILSCALE_SOCKET;
  const proxies = env.SPECMARK_TAILSCALE_TRUSTED_PROXIES;
  const tailnet = env.SPECMARK_TAILSCALE_TAILNET;
  const values = [socket, proxies, tailnet];
  if (!values.every(value => typeof value === 'string' && value.trim())) {
    throw new Error('SPECMARK_TAILSCALE_SOCKET, SPECMARK_TAILSCALE_TRUSTED_PROXIES and SPECMARK_TAILSCALE_TAILNET are required together.');
  }
  if (!socket.startsWith('/') || socket.includes('\0')) throw new Error('Invalid SPECMARK_TAILSCALE_SOCKET.');
  const trustedProxies = new BlockList();
  for (const value of proxies.split(',')) {
    const network = parseNetwork(value.trim());
    if (!network) throw new Error('SPECMARK_TAILSCALE_TRUSTED_PROXIES must contain valid addresses or CIDRs.');
    trustedProxies.addSubnet(network.address, network.bits, network.family);
  }
  const normalizedTailnet = tailnet.trim().toLowerCase().replace(/\.$/, '');
  if (!validDnsName(normalizedTailnet)) throw new Error('SPECMARK_TAILSCALE_TAILNET must be a valid DNS name.');
  const allowedUsers = optionalList(env.SPECMARK_TAILSCALE_USERS, 'SPECMARK_TAILSCALE_USERS')
    .map(user => user.toLowerCase());
  const excludedIPs = new BlockList();
  for (const address of optionalList(env.SPECMARK_TAILSCALE_EXCLUDED_IPS, 'SPECMARK_TAILSCALE_EXCLUDED_IPS')) {
    const family = addressFamily(address);
    if (!family) throw new Error('SPECMARK_TAILSCALE_EXCLUDED_IPS must contain valid IP addresses.');
    excludedIPs.addAddress(address, family);
  }
  return { socket, trustedProxies, tailnet: normalizedTailnet, allowedUsers, excludedIPs };
}

function immediatePeer(req, config) {
  if (!contains(config.trustedProxies, req.socket.remoteAddress)) {
    throw new RequestError(403, 'Unauthorised gateway peer.');
  }
  const headers = req.headersDistinct['x-forwarded-for'];
  if (headers?.length !== 1) throw new RequestError(403, 'A trusted client address is required.');
  // The trusted edge appends the actual TCP client after any earlier entries.
  const chain = headers[0].split(',').map(value => value.trim());
  const client = chain.at(-1);
  if (chain.some(address => !addressFamily(address)) ||
      !contains(clientRange, client) || contains(config.excludedIPs, client)) {
    throw new RequestError(403, 'Invalid trusted client address.');
  }
  return client;
}

function localApiOptions(socketPath) {
  return {
    socketPath,
    headers: { Host: 'local-tailscaled.sock' },
    signal: AbortSignal.timeout(2000),
  };
}

export function verifyReadOnlyLocalAPI(socket) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('Could not verify read-only access to the Tailscale LocalAPI.'));
    const req = httpRequest({ ...localApiOptions(socket), agent: false,
      method: 'HEAD', path: '/localapi/v0/check-prefs' }, response => {
      response.on('error', fail);
      response.on('end', () => {
        // LocalAPI rejects invalid hosts before adding its version header.
        // check-prefs then checks write permission before checking the method.
        if (response.statusCode === 403 && response.headers['tailscale-version']) resolve();
        else fail();
      });
      response.resume();
    });
    req.on('error', fail);
    req.end();
  });
}

function whois(socket, address) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ ...localApiOptions(socket),
      path: WHOIS_PATH + encodeURIComponent(address) }, response => {
      const chunks = [];
      response.setEncoding('utf8');
      response.on('error', reject);
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(new Error('WhoIs request failed.'));
        try { resolve(JSON.parse(chunks.join(''))); } catch { reject(new Error('Invalid WhoIs response.')); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function nodeNameAllowed(nodeName, tailnet) {
  if (!validDnsName(nodeName)) return false;
  if (nodeName.endsWith('.' + tailnet)) return true;
  // Tailscale MagicDNS node names end in .ts.net (e.g. <host>.<tailnet>.ts.net)
  // even when SPECMARK_TAILSCALE_TAILNET is a custom organisation domain (e.g. dynacom.solutions).
  if (!tailnet.endsWith('.ts.net') && nodeName.endsWith('.ts.net') && nodeName.split('.').length >= 4) {
    return true;
  }
  return false;
}

function checkIdentity(data, config, address) {
  const node = data?.Node;
  const profile = data?.UserProfile;
  if (!Number.isSafeInteger(node?.User) || node.User <= 0 || profile?.ID !== node.User) {
    return { ok: false, reason: 'invalid_user_id' };
  }
  if (node.Sharer !== undefined && node.Sharer !== 0) {
    return { ok: false, reason: 'shared_node' };
  }
  if (node.Tags !== undefined && (!Array.isArray(node.Tags) || node.Tags.length !== 0)) {
    return { ok: false, reason: 'tagged_node' };
  }

  if (typeof profile.LoginName !== 'string' || !profile.LoginName || /[\s\p{Cc}]/u.test(profile.LoginName)) {
    return { ok: false, reason: 'invalid_login_name' };
  }
  const login = profile.LoginName.toLowerCase();
  if (login === 'tagged-devices' || /^(tag|svc|service):/.test(login)) {
    return { ok: false, reason: 'service_or_tagged_login' };
  }
  if (config.allowedUsers.length && !config.allowedUsers.includes(login)) {
    return { ok: false, reason: 'user_not_allowlisted' };
  }

  if (node.Name !== undefined && node.Name !== '') {
    const nodeName = typeof node.Name === 'string' ? node.Name.toLowerCase().replace(/\.$/, '') : '';
    if (!nodeNameAllowed(nodeName, config.tailnet)) {
      return { ok: false, reason: 'node_name_not_allowed' };
    }
  }

  // Compare with the directly assigned addresses when present, never with subnet routes.
  if (node.Addresses !== undefined) {
    if (!Array.isArray(node.Addresses)) return { ok: false, reason: 'invalid_addresses' };
    const assigned = new BlockList();
    for (const value of node.Addresses) {
      const network = typeof value === 'string' ? parseNetwork(value) : null;
      if (!network || !value.includes('/') || network.bits !== network.maxBits) {
        return { ok: false, reason: 'invalid_addresses' };
      }
      assigned.addAddress(network.address, network.family);
    }
    if (!contains(assigned, address)) return { ok: false, reason: 'address_mismatch' };
  }

  const displayName = typeof profile.DisplayName === 'string' && profile.DisplayName.trim()
    ? profile.DisplayName.trim()
    : profile.LoginName;
  return { ok: true, user: { loginName: profile.LoginName, displayName } };
}

function identityAllowed(data, config, address) {
  return checkIdentity(data, config, address).ok;
}

function deriveSessionKey(env) {
  if (typeof env.SPECMARK_SESSION_SECRET === 'string' && env.SPECMARK_SESSION_SECRET.trim()) {
    return createHmac('sha256', 'specmark-session-secret-v1')
      .update(env.SPECMARK_SESSION_SECRET.trim())
      .digest();
  }
  if (typeof env.SPECMARK_DATABASE_URL === 'string' && env.SPECMARK_DATABASE_URL.trim()) {
    return createHmac('sha256', 'specmark-session-db-v1')
      .update(env.SPECMARK_DATABASE_URL.trim())
      .digest();
  }
  return randomBytes(32);
}

function signSession(user, key, now = Date.now()) {
  const payload = {
    loginName: user.loginName,
    displayName: user.displayName,
    exp: now + SESSION_TTL_SECONDS * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', key).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

function parseCookie(header, name) {
  if (typeof header !== 'string' || !header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) return part.slice(idx + 1).trim();
  }
  return null;
}

function verifySession(req, key, allowedUsers = [], now = Date.now()) {
  const token = parseCookie(req.headers?.cookie, SESSION_COOKIE);
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [encoded, sig] = parts;
  const expected = createHmac('sha256', key).update(encoded).digest();
  const actual = Buffer.from(sig, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof payload?.loginName !== 'string' || !payload.loginName) return null;
  if (typeof payload?.displayName !== 'string' || !payload.displayName) return null;
  if (!Number.isSafeInteger(payload?.exp) || payload.exp <= now) return null;
  if (allowedUsers.length && !allowedUsers.includes(payload.loginName.toLowerCase())) return null;
  return { loginName: payload.loginName, displayName: payload.displayName };
}

function sessionCookieHeader(value, { secure, maxAge }) {
  const parts = [`${SESSION_COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function createTailscaleAuthenticator(env) {
  const config = configured(env);
  if (!config) return null;
  const sessionKey = deriveSessionKey(env);
  const authenticate = async req => {
    const address = immediatePeer(req, config);
    let data;
    try { data = await whois(config.socket, address); } catch {
      console.warn('Tailscale identity rejected (whois_failed).');
      throw new RequestError(403, 'Tailscale identity could not be verified.');
    }
    const result = checkIdentity(data, config, address);
    if (!result.ok) {
      console.warn(`Tailscale identity rejected (${result.reason}).`);
      throw new RequestError(403, 'Tailscale identity is not authorised.');
    }
    return result.user;
  };
  authenticate.readSession = req => verifySession(req, sessionKey, config.allowedUsers);
  authenticate.issueSessionCookie = (user, secure) =>
    sessionCookieHeader(signSession(user, sessionKey), { secure, maxAge: SESSION_TTL_SECONDS });
  authenticate.clearSessionCookie = secure =>
    sessionCookieHeader('', { secure, maxAge: 0 });
  return authenticate;
}

export const _test = { configured, immediatePeer, identityAllowed, checkIdentity, deriveSessionKey, signSession, verifySession };
