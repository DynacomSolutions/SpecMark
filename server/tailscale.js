import { request as httpRequest } from 'node:http';
import { isIP } from 'node:net';
import { RequestError } from './runner.js';

const WHOIS_PATH = '/localapi/v0/whois?addr=';

function parseAddress(value) {
  let address = String(value ?? '').trim();
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
  const zone = address.indexOf('%');
  if (zone >= 0) address = address.slice(0, zone);
  return address;
}

function ipv4Number(address) {
  return address.split('.').reduce((value, part) => (value * 256) + Number(part), 0) >>> 0;
}

function ipv6Words(address) {
  const [left = '', right = ''] = address.split('::');
  const expand = part => part ? part.split(':').flatMap(word => word.includes('.')
    ? ipv4Number(word).toString(16).padStart(8, '0').match(/.{4}/g) : [word]).map(word => parseInt(word || '0', 16)) : [];
  const words = address.includes('::') ? [...expand(left), ...Array(8 - expand(left).length - expand(right).length).fill(0), ...expand(right)] : expand(address);
  return words.length === 8 ? words : null;
}

function inCidr(address, cidr) {
  const [networkText, bitsText] = cidr.split('/');
  const network = parseAddress(networkText);
  const bits = Number(bitsText);
  const version = isIP(address);
  if (!version || version !== isIP(network) || !Number.isInteger(bits) || bits < 0 || bits > (version === 4 ? 32 : 128)) return false;
  if (version === 4) {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (ipv4Number(address) & mask) === (ipv4Number(network) & mask);
  }
  const a = ipv6Words(address);
  const n = ipv6Words(network);
  let remaining = bits;
  for (let index = 0; index < 8 && remaining > 0; index += 1) {
    const width = Math.min(remaining, 16);
    const mask = width === 16 ? 0xffff : (0xffff << (16 - width)) & 0xffff;
    if ((a[index] & mask) !== (n[index] & mask)) return false;
    remaining -= width;
  }
  return true;
}

function validDnsName(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 253) return false;
  return value.split('.').every(label => label.length >= 1 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
}

function parseCidr(value) {
  const parts = value.split('/');
  if (parts.length !== 2) return null;
  const address = parseAddress(parts[0]);
  const version = isIP(address);
  const bits = Number(parts[1]);
  if (!version || !/^\d+$/.test(parts[1]) || !Number.isInteger(bits) || bits < 0 || bits > (version === 4 ? 32 : 128)) return null;
  return { address, bits };
}

function configured(env) {
  const requested = ['SPECMARK_TAILSCALE_SOCKET', 'SPECMARK_TAILSCALE_TRUSTED_PROXIES', 'SPECMARK_TAILSCALE_TAILNET']
    .some(key => Object.hasOwn(env, key));
  if (!requested) return null;
  const socket = env.SPECMARK_TAILSCALE_SOCKET;
  const proxies = env.SPECMARK_TAILSCALE_TRUSTED_PROXIES;
  const tailnet = env.SPECMARK_TAILSCALE_TAILNET;
  const values = [socket, proxies, tailnet];
  if (!values.every(value => typeof value === 'string' && value.trim())) {
    throw new Error('SPECMARK_TAILSCALE_SOCKET, SPECMARK_TAILSCALE_TRUSTED_PROXIES and SPECMARK_TAILSCALE_TAILNET are required together.');
  }
  if (!socket.startsWith('/') || socket.includes('\0')) throw new Error('Invalid SPECMARK_TAILSCALE_SOCKET.');
  const proxyCidrs = proxies.split(',').map(value => value.trim()).filter(Boolean);
  if (!proxyCidrs.length || proxyCidrs.some(value => !parseCidr(value))) {
    throw new Error('SPECMARK_TAILSCALE_TRUSTED_PROXIES must contain valid CIDRs.');
  }
  const normalizedTailnet = tailnet.trim().toLowerCase().replace(/\.$/, '');
  if (!validDnsName(normalizedTailnet)) throw new Error('SPECMARK_TAILSCALE_TAILNET must be a valid DNS name.');
  const allowedUsers = String(env.SPECMARK_TAILSCALE_USERS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  return { socket, proxyCidrs, tailnet: normalizedTailnet, allowedUsers };
}

function immediatePeer(req, config) {
  const peer = parseAddress(req.socket.remoteAddress);
  if (!peer || !config.proxyCidrs.some(cidr => inCidr(peer, cidr))) {
    throw new RequestError(403, 'Unauthorised gateway peer.');
  }
  const header = req.headers['x-forwarded-for'];
  if (typeof header !== 'string' || !header.trim() || header.split(',').length !== 1) {
    throw new RequestError(403, 'A single trusted client address is required.');
  }
  const client = parseAddress(header);
  if (!isIP(client)) throw new RequestError(403, 'Invalid trusted client address.');
  return client;
}

function whois(socket, address) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath: socket, path: WHOIS_PATH + encodeURIComponent(address), method: 'GET' }, response => {
      const chunks = [];
      response.setEncoding('utf8');
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(new Error('WhoIs request failed.'));
        try { resolve(JSON.parse(chunks.join(''))); } catch { reject(new Error('Invalid WhoIs response.')); }
      });
    });
    req.setTimeout(2000, () => req.destroy(new Error('WhoIs request timed out.')));
    req.on('error', reject);
    req.end();
  });
}

function identityAllowed(data, config) {
  const node = data?.Node;
  const profile = data?.UserProfile;
  if (!node || !profile || typeof profile.LoginName !== 'string' || !profile.LoginName.trim()) return false;
  const login = profile.LoginName.trim().toLowerCase();
  if (config.allowedUsers.length && !config.allowedUsers.some(user => user.toLowerCase() === login)) return false;
  const rawNodeName = node.Name;
  const nodeName = typeof rawNodeName === 'string' ? rawNodeName.toLowerCase().replace(/\.$/, '') : '';
  if (!validDnsName(nodeName) || !(nodeName === config.tailnet || nodeName.endsWith('.' + config.tailnet))) return false;
  if (!Array.isArray(node.Tags) || node.Tags.some(tag => typeof tag !== 'string')) return false;
  if (node.Tags.length || login.startsWith('tag:') || login.startsWith('svc:') || login.startsWith('service:')) return false;
  if (node.User !== undefined && (typeof node.User !== 'string' || node.User.startsWith('tag:'))) return false;
  return true;
}

export function createTailscaleAuthenticator(env) {
  const config = configured(env);
  if (!config) return null;
  return async req => {
    const address = immediatePeer(req, config);
    let data;
    try { data = await whois(config.socket, address); } catch { throw new RequestError(403, 'Tailscale identity could not be verified.'); }
    if (!identityAllowed(data, config)) throw new RequestError(403, 'Tailscale identity is not authorised.');
  };
}

export const _test = { configured, inCidr, identityAllowed, immediatePeer, parseCidr, validDnsName };
