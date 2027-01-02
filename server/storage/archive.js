import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { endsWithProtectedName, hasIncompleteProtectedValue, redact, redactText } from './redact.js';

const sensitiveKey = /(?:authorization|cookie|apikey|accesskey|secret|token|password|credential|privatekey|usercycle|header)/;
const tokenCount = /^(?:input|output|total|cached|reasoning|cachewrite|cacheread|prompt|completion|max)tokens$/;
const fields = ['text', 'delta', 'content', 'output', 'value'];
const streamTypes = new Set(['output.delta', 'reasoning.summary']);
const privateKeyStart = /-----BEGIN [^\r\n-]*PRIVATE KEY-----/gi;
const privateKeyEnd = /-----END [^\r\n-]*PRIVATE KEY-----/i;
const sensitiveQuotedStart = /\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrftoken|x-jfrog-art-api|(?:api[_ -]?key|(?:access|refresh|session|bearer)[_ -]?token|session[_ -]?id|(?:client[_ -]?)?secret|password|passwd|token))["']?[ \t]*[:=][ \t]*(['"])/gi;
const foldableHeaderLine = /^[ \t]*(?:authorization|proxy-(?:authorization|authenticate|connection)|cookie|set-cookie|x-(?!axis[ \t]*:)[\w-]+)[ \t]*:/i;
const protectedJsonFieldRe = /("(?:[^"\\\r\n]|\\.)*")\s*:\s*/g;
const protectedKeyRe = /^(?:proxyauthenticate|proxyconnection|xforwarded.*|headers|rawheaders|requestheaders|responseheaders|providerheaders|authorization|proxyauthorization|cookie|setcookie|cookies|xapikey|apikey|xauthtoken|xsessiontoken|xsessionid|xprivateaccess|xcsrftoken|xjfrogartapi|authtoken|accesstoken|refreshtoken|idtoken|sessiontoken|sessionid|bearertoken|token|password|passwd|secret|clientsecret|privatekey|credentials|accesskeyid|secretaccesskey|providerrequestid|upstreamrequestid)$/;
const openUrlCredRe = /\b(?:https?|postgres(?:ql)?):\/\/[^\s/<>"'@]*$/i;
const trailingQueryParamRe = /([?&](?:token|key|secret|password)=)[^&\s]*$/i;
const trailingBearerBasicRe = /\b(Bearer|Basic)(?:([ \t]+[A-Za-z0-9._~+\/=-]*)|(\s+))$/i;
const trailingKvRe = /(\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrftoken|x-jfrog-art-api|(?:api[_ -]?key|(?:access|refresh|session|bearer)[_ -]?token|session[_ -]?id|(?:client[_ -]?)?secret|password|passwd|token))["']?[ \t]*[:=][ \t]*)([^\s,;&"'\]}]*)$/i;
const trailingSecretTokenRe = /(?:\b(?:sk-(?:proj-)?|sk_|pk_|gh[pousr]_|github_pat_|eyJ)[A-Za-z0-9._~+\/=-]*|\[REDACTED\][A-Za-z0-9._~+\/=-]*)$/;
const trailingSensitiveContext = /(?:^|[\s"'({[,?&;])(?:Bearer|Basic|sk-|sk_|pk_|gh[pousr]_|github_pat_|eyJ|-----BEGIN|https?:\/\/|postgres(?:ql)?:\/\/|\[REDACTED\]|authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrftoken|x-jfrog-art-api|api[_ -]?key|(?:access|refresh|session|bearer)[_ -]?token|session[_ -]?id|(?:client[_ -]?)?secret|password|passwd|token|key)[^\r\n]*$/i;
const trailingAuthWordNewlineRe = /\b(?:Bearer|Basic)\s*$/i;
export const STREAM_REDACT_WINDOW = 2048;
export const STREAM_FLUSH_STEP = 2048;
export const STREAM_PENDING_MAX = 64 * 1024;
export const MAX_PENDING_EVENTS = 1024;

export function safeText(text) {
  return redactText(text)
    .replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, '[REDACTED]')
    .replace(/\b(?:sk|pk)_[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]')
    .replace(/([?&](?:token|key|secret|password)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\[REDACTED\][A-Za-z0-9._~+\/=-]+/g, '[REDACTED]');
}

function safe(value) {
  if (typeof value === 'string') return safeText(value);
  if (Array.isArray(value)) return value.map(safe);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
    const normal = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (sensitiveKey.test(normal) && !(tokenCount.test(normal) && Number.isFinite(entry))) return [];
    return [[safeText(key), safe(entry)]];
  }));
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(item => stableJson(item) ?? 'null').join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().flatMap(key => {
      const entry = stableJson(value[key]);
      return entry === undefined ? [] : [JSON.stringify(key) + ':' + entry];
    }).join(',') + '}';
  }
  return JSON.stringify(value);
}

function isProtectedJsonKey(raw) {
  try {
    const key = JSON.parse(raw);
    return /^x-(?!axis$)[\w-]+$/i.test(key) || protectedKeyRe.test(key.toLowerCase().replace(/[^a-z0-9]/g, ''));
  } catch {
    return false;
  }
}

function scanJsonValueState(text, start) {
  if (start >= text.length) {
    return { end: text.length, complete: false, started: false, quoted: false, escaped: false, closers: [] };
  }
  let started = false;
  let quoted = false;
  let escaped = false;
  const closers = [];
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (!started) {
      if (/\s/.test(c)) continue;
      started = true;
      if (c === '"') { quoted = true; continue; }
      if (c === '{') { closers.push('}'); continue; }
      if (c === '[') { closers.push(']'); continue; }
      if (c === '}' || c === ']' || c === ',') {
        return { end: i, complete: false, started: false, quoted: false, escaped: false, closers: [] };
      }
      continue;
    }
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') {
        quoted = false;
        if (!closers.length) {
          return { end: i + 1, complete: true, started: true, quoted: false, escaped: false, closers: [] };
        }
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === '{') {
      closers.push('}');
    } else if (c === '[') {
      closers.push(']');
    } else if (c === '}' || c === ']') {
      if (!closers.length) {
        return { end: i, complete: i > start, started: true, quoted: false, escaped: false, closers: [] };
      }
      if (closers.pop() !== c) {
        return { end: text.length, complete: false, started: true, quoted: false, escaped: false, closers };
      }
      if (!closers.length) {
        return { end: i + 1, complete: true, started: true, quoted: false, escaped: false, closers: [] };
      }
    } else if (!closers.length && /[\s,]/.test(c)) {
      return { end: i, complete: i > start, started: true, quoted: false, escaped: false, closers: [] };
    }
  }
  return { end: text.length, complete: false, started, quoted, escaped, closers };
}

function findIncompleteJsonField(text) {
  protectedJsonFieldRe.lastIndex = 0;
  for (let field; (field = protectedJsonFieldRe.exec(text));) {
    if (!isProtectedJsonKey(field[1])) continue;
    const scanned = scanJsonValueState(text, protectedJsonFieldRe.lastIndex);
    if (!scanned.complete) {
      return {
        kind: 'jsonValue',
        start: field.index,
        valueStart: protectedJsonFieldRe.lastIndex,
        state: {
          kind: 'jsonValue',
          started: scanned.started,
          quoted: scanned.quoted,
          escaped: scanned.escaped,
          closers: scanned.closers,
        },
      };
    }
    protectedJsonFieldRe.lastIndex = scanned.end;
  }
  return null;
}

function findUnclosedPrivateKey(text) {
  let lastMatch = null;
  for (const match of text.matchAll(privateKeyStart)) lastMatch = match;
  if (!lastMatch) return null;
  const bodyStart = lastMatch.index + lastMatch[0].length;
  if (privateKeyEnd.test(text.slice(bodyStart))) return null;
  return {
    kind: 'privateKey',
    start: lastMatch.index,
    bodyStart,
    tail: text.slice(Math.max(bodyStart, text.length - 64)),
  };
}

function findFoldableHeaderStart(text) {
  const trimmed = text.replace(/\r?\n$/, '');
  const lines = trimmed.split(/\r?\n/);
  let i = lines.length - 1;
  if (i >= 0 && /^[ \t]+$/.test(lines[i])) i--;
  while (i >= 0 && /^[ \t]+\S/.test(lines[i])) i--;
  if (i < 0 || !foldableHeaderLine.test(lines[i])) return -1;
  let offset = 0;
  for (let k = 0; k < i; k++) {
    const nextNl = text.indexOf('\n', offset);
    offset = nextNl >= 0 ? nextNl + 1 : text.length;
  }
  return offset;
}

function findUnclosedSensitiveQuote(text) {
  sensitiveQuotedStart.lastIndex = 0;
  for (let match; (match = sensitiveQuotedStart.exec(text));) {
    const quote = match[1];
    const valueStart = sensitiveQuotedStart.lastIndex;
    let closed = false;
    let escaped = false;
    for (let i = valueStart; i < text.length; i++) {
      if (escaped) {
        escaped = false;
      } else if (text[i] === '\\') {
        escaped = true;
      } else if (text[i] === quote) {
        closed = true;
        sensitiveQuotedStart.lastIndex = i + 1;
        break;
      }
    }
    if (!closed) {
      const keyQuote = quote === '"'
        ? /"(?:[^"\\\r\n:=,{}[\]]|\\.)*$/
        : /'(?:[^'\\\r\n:=,{}[\]]|\\.)*$/;
      const keyQuoted = keyQuote.test(text.slice(0, match.index));
      return {
        kind: 'quotedValue',
        start: match.index,
        openQuotePos: valueStart - 1,
        quote,
        keyQuoted,
        escaped,
      };
    }
  }
  return null;
}

function validateChunkBoundary(combined, cutOffset) {
  const candidate = combined.slice(0, cutOffset);
  const rest = combined.slice(cutOffset);

  if (candidate.endsWith('\r') && rest.startsWith('\n')) {
    return { safe: false, jumpBefore: cutOffset - 1 };
  }

  const unclosedKey = findUnclosedPrivateKey(candidate);
  if (unclosedKey) return { safe: false, jumpBefore: unclosedKey.start };

  const unclosedQuote = findUnclosedSensitiveQuote(candidate);
  if (unclosedQuote) return { safe: false, jumpBefore: unclosedQuote.start };

  const incompleteJson = findIncompleteJsonField(candidate);
  if (incompleteJson) return { safe: false, jumpBefore: incompleteJson.start };

  if (hasIncompleteProtectedValue(candidate) || endsWithProtectedName(candidate)) {
    const lastNl = candidate.lastIndexOf('\n');
    return { safe: false, jumpBefore: lastNl >= 0 ? lastNl + 1 : 0 };
  }

  const headerStart = findFoldableHeaderStart(candidate);
  if (headerStart >= 0 && (!rest || /^[ \t]/.test(rest))) {
    return { safe: false, jumpBefore: headerStart };
  }

  if (trailingAuthWordNewlineRe.test(candidate.slice(-Math.min(candidate.length, 32)))) {
    const lastNl = candidate.lastIndexOf('\n');
    const prevNl = lastNl > 0 ? candidate.lastIndexOf('\n', lastNl - 1) : -1;
    return { safe: false, jumpBefore: prevNl >= 0 ? prevNl + 1 : 0 };
  }

  const lastNl = candidate.lastIndexOf('\n');
  const tailLine = candidate.slice(lastNl + 1);
  if (tailLine.length > 0) {
    const tailWindow = tailLine.slice(-Math.min(tailLine.length, 256));
    if (trailingSensitiveContext.test(tailWindow)) {
      return { safe: false, jumpBefore: lastNl + 1 };
    }
    const restLineEnd = rest.indexOf('\n');
    const restLine = restLineEnd >= 0 ? rest.slice(0, restLineEnd + 1) : rest;
    const seam = tailLine + restLine;
    const seamKey = findUnclosedPrivateKey(seam);
    if (seamKey && seamKey.start < tailLine.length) {
      return { safe: false, jumpBefore: lastNl + 1 };
    }
    const seamQuote = findUnclosedSensitiveQuote(seam);
    if (seamQuote && seamQuote.start < tailLine.length) {
      return { safe: false, jumpBefore: lastNl + 1 };
    }
    const seamJson = findIncompleteJsonField(seam);
    if (seamJson && seamJson.start < tailLine.length) {
      return { safe: false, jumpBefore: lastNl + 1 };
    }
    const urlMatch = openUrlCredRe.exec(seam);
    if (urlMatch && urlMatch.index < tailLine.length) {
      return { safe: false, jumpBefore: lastNl + 1 };
    }
    if (safeText(tailLine) + safeText(restLine) !== safeText(seam)) {
      return { safe: false, jumpBefore: lastNl + 1 };
    }
  }

  return { safe: true };
}

function commonPrefixLength(a, b) {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

function consumeOpenSecret(openSecret, text) {
  if (!text) return { consumed: 0, openSecret, prepend: '' };
  switch (openSecret.kind) {
    case 'privateKey': {
      const merged = openSecret.tail + text;
      const match = privateKeyEnd.exec(merged);
      if (!match) {
        return {
          consumed: text.length,
          openSecret: { kind: 'privateKey', tail: merged.slice(-64) },
          prepend: '',
        };
      }
      const endInText = Math.max(0, match.index + match[0].length - openSecret.tail.length);
      return { consumed: endInText, openSecret: null, prepend: '' };
    }
    case 'jsonValue': {
      let { started, quoted, escaped } = openSecret;
      const closers = [...openSecret.closers];
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (!started) {
          if (/\s/.test(c)) continue;
          started = true;
          if (c === '"') { quoted = true; continue; }
          if (c === '{') { closers.push('}'); continue; }
          if (c === '[') { closers.push(']'); continue; }
          if (c === '}' || c === ']' || c === ',') {
            return { consumed: i, openSecret: null, prepend: '' };
          }
          continue;
        }
        if (quoted) {
          if (escaped) escaped = false;
          else if (c === '\\') escaped = true;
          else if (c === '"') {
            quoted = false;
            if (!closers.length) return { consumed: i + 1, openSecret: null, prepend: '' };
          }
        } else if (c === '"') {
          quoted = true;
        } else if (c === '{') {
          closers.push('}');
        } else if (c === '[') {
          closers.push(']');
        } else if (c === '}' || c === ']') {
          if (!closers.length) return { consumed: i, openSecret: null, prepend: '' };
          if (closers.pop() !== c) return { consumed: i + 1, openSecret: null, prepend: '' };
          if (!closers.length) return { consumed: i + 1, openSecret: null, prepend: '' };
        } else if (!closers.length && /[\s,]/.test(c)) {
          return { consumed: i, openSecret: null, prepend: '' };
        }
      }
      return {
        consumed: text.length,
        openSecret: { kind: 'jsonValue', started, quoted, escaped, closers },
        prepend: '',
      };
    }
    case 'quotedValue': {
      let escaped = openSecret.escaped;
      const { quote } = openSecret;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === quote) return { consumed: i + 1, openSecret: null, prepend: '' };
      }
      return { consumed: text.length, openSecret: { kind: 'quotedValue', quote, escaped }, prepend: '' };
    }
    case 'urlCred': {
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '@' || /[\s/<>"']/.test(c)) {
          return { consumed: i, openSecret: null, prepend: '' };
        }
      }
      return { consumed: text.length, openSecret, prepend: '' };
    }
    case 'partialBegin': {
      const merged = openSecret.prefix + text;
      const startMatch = /-----BEGIN [^\r\n-]*PRIVATE KEY-----/i.exec(merged);
      if (startMatch) {
        const tail = merged.slice(startMatch.index + startMatch[0].length);
        const endMatch = privateKeyEnd.exec(tail);
        if (endMatch) {
          const endInText = Math.max(0, startMatch.index + startMatch[0].length + endMatch.index + endMatch[0].length - openSecret.prefix.length);
          return { consumed: endInText, openSecret: null, prepend: '[REDACTED]' };
        }
        return {
          consumed: text.length,
          openSecret: { kind: 'privateKey', tail: tail.slice(-64) },
          prepend: '[REDACTED]',
        };
      }
      if (/^-----BEGIN[^\r\n]*$/i.test(merged) && merged.length < 128) {
        return {
          consumed: text.length,
          openSecret: { kind: 'partialBegin', prefix: merged },
          prepend: '',
        };
      }
      if (/^-{2,5}(?:B(?:E(?:G(?:I(?:N)?)?)?)?)?$/i.test(merged)) {
        return {
          consumed: text.length,
          openSecret: { kind: 'partialBegin', prefix: merged },
          prepend: '',
        };
      }
      return { consumed: 0, openSecret: null, prepend: openSecret.prefix };
    }
    case 'kvValue': {
      let i = 0;
      if (openSecret.allowLeadingSpace) {
        while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
        if (i >= text.length) return { consumed: text.length, openSecret, prepend: '' };
      }
      if (text[i] === '"' || text[i] === "'") {
        const inner = consumeOpenSecret({ kind: 'quotedValue', quote: text[i], escaped: false }, text.slice(i + 1));
        return { consumed: i + 1 + inner.consumed, openSecret: inner.openSecret, prepend: '' };
      }
      const inner = consumeOpenSecret(
        { kind: 'token', allowLeadingSpace: false, charRe: /[^\s,;&"'\]}]/ },
        text.slice(i),
      );
      return { consumed: i + inner.consumed, openSecret: inner.openSecret, prepend: '' };
    }
    case 'token': {
      let i = 0;
      let allowLeadingSpace = openSecret.allowLeadingSpace;
      if (allowLeadingSpace) {
        while (i < text.length && /\s/.test(text[i])) i++;
        if (i >= text.length) return { consumed: text.length, openSecret, prepend: '' };
        allowLeadingSpace = false;
      }
      while (i < text.length && openSecret.charRe.test(text[i])) i++;
      if (i >= text.length) {
        return {
          consumed: text.length,
          openSecret: { kind: 'token', allowLeadingSpace, charRe: openSecret.charRe },
          prepend: '',
        };
      }
      return { consumed: i, openSecret: null, prepend: '' };
    }
    case 'header': {
      let { atLineStart, emittedNewline, savedNewline } = openSecret;
      let i = 0;
      while (i < text.length) {
        if (atLineStart) {
          if (text[i] === ' ' || text[i] === '\t') {
            atLineStart = false;
            savedNewline = '';
            i++;
            continue;
          }
          return { consumed: i, openSecret: null, prepend: emittedNewline ? '' : savedNewline };
        }
        if (text[i] === '\r' && i + 1 < text.length && text[i + 1] === '\n') {
          if (i + 2 < text.length) {
            if (text[i + 2] === ' ' || text[i + 2] === '\t') {
              i += 3;
              continue;
            }
            return { consumed: emittedNewline ? i + 2 : i, openSecret: null, prepend: '' };
          }
          return {
            consumed: text.length,
            openSecret: { kind: 'header', atLineStart: true, emittedNewline, savedNewline: '\r\n' },
            prepend: '',
          };
        }
        if (text[i] === '\n') {
          if (i + 1 < text.length) {
            if (text[i + 1] === ' ' || text[i + 1] === '\t') {
              i += 2;
              continue;
            }
            return { consumed: emittedNewline ? i + 1 : i, openSecret: null, prepend: '' };
          }
          return {
            consumed: text.length,
            openSecret: { kind: 'header', atLineStart: true, emittedNewline, savedNewline: '\n' },
            prepend: '',
          };
        }
        i++;
      }
      return {
        consumed: text.length,
        openSecret: { kind: 'header', atLineStart, emittedNewline, savedNewline },
        prepend: '',
      };
    }
    default:
      return { consumed: 0, openSecret: null, prepend: '' };
  }
}

function forceRedactCombined(combined) {
  const candidates = [
    findIncompleteJsonField(combined),
    findUnclosedPrivateKey(combined),
    findUnclosedSensitiveQuote(combined),
  ].filter(Boolean);
  candidates.sort((a, b) => a.start - b.start);

  if (candidates.length > 0) {
    const earliest = candidates[0];
    if (earliest.kind === 'jsonValue') {
      const prefix = safeText(combined.slice(0, earliest.start))
        + combined.slice(earliest.start, earliest.valueStart);
      return { redacted: prefix + '"[REDACTED]"', openSecret: earliest.state };
    }
    if (earliest.kind === 'privateKey') {
      const prefix = safeText(combined.slice(0, earliest.start));
      return {
        redacted: prefix + '[REDACTED]',
        openSecret: { kind: 'privateKey', tail: earliest.tail },
      };
    }
    if (earliest.kind === 'quotedValue') {
      const prefix = safeText(combined.slice(0, earliest.start))
        + combined.slice(earliest.start, earliest.openQuotePos);
      const replacement = earliest.keyQuoted
        ? `${earliest.quote}[REDACTED]${earliest.quote}`
        : '[REDACTED]';
      return {
        redacted: prefix + replacement,
        openSecret: { kind: 'quotedValue', quote: earliest.quote, escaped: earliest.escaped },
      };
    }
  }

  const urlMatch = openUrlCredRe.exec(combined);
  if (urlMatch) {
    const protoEnd = urlMatch.index + urlMatch[0].indexOf('://') + 3;
    return {
      redacted: safeText(combined.slice(0, urlMatch.index))
        + combined.slice(urlMatch.index, protoEnd) + '[REDACTED]',
      openSecret: { kind: 'urlCred' },
    };
  }

  if (findFoldableHeaderStart(combined) >= 0) {
    const endedLine = /\r?\n$/.test(combined);
    return {
      redacted: safeText(combined),
      openSecret: {
        kind: 'header',
        atLineStart: endedLine,
        emittedNewline: endedLine,
        savedNewline: '',
      },
    };
  }

  const queryMatch = trailingQueryParamRe.exec(combined);
  if (queryMatch) {
    return {
      redacted: safeText(combined.slice(0, queryMatch.index)) + queryMatch[1] + '[REDACTED]',
      openSecret: { kind: 'token', allowLeadingSpace: false, charRe: /[^&\s]/ },
    };
  }

  const authMatch = trailingBearerBasicRe.exec(combined);
  if (authMatch) {
    const isBasic = authMatch[1].toLowerCase() === 'basic';
    const hasValue = Boolean(authMatch[2] && authMatch[2].trim().length > 0);
    return {
      redacted: safeText(combined.slice(0, authMatch.index)) + '[REDACTED]',
      openSecret: {
        kind: 'token',
        allowLeadingSpace: !hasValue,
        charRe: isBasic ? /[A-Za-z0-9+/=]/ : /[A-Za-z0-9._~+\/=-]/,
      },
    };
  }

  const kvMatch = trailingKvRe.exec(combined);
  if (kvMatch) {
    if (!kvMatch[2]) {
      return {
        redacted: safeText(combined.slice(0, kvMatch.index)) + kvMatch[1] + '[REDACTED]',
        openSecret: { kind: 'kvValue', allowLeadingSpace: true },
      };
    }
    return {
      redacted: safeText(combined),
      openSecret: { kind: 'token', allowLeadingSpace: false, charRe: /[^\s,;&"'\]}]/ },
    };
  }

  const tokenMatch = trailingSecretTokenRe.exec(combined);
  if (tokenMatch) {
    return {
      redacted: safeText(combined.slice(0, tokenMatch.index)) + '[REDACTED]',
      openSecret: { kind: 'token', allowLeadingSpace: false, charRe: /[A-Za-z0-9._~+\/=-]/ },
    };
  }

  const partialBeginMatch = /(?:-----BEGIN[^\r\n]*|-{2,5}(?:B(?:E(?:G(?:I(?:N)?)?)?)?)?)$/i.exec(combined);
  if (partialBeginMatch) {
    return {
      redacted: safeText(combined.slice(0, partialBeginMatch.index)),
      openSecret: { kind: 'partialBegin', prefix: partialBeginMatch[0] },
    };
  }

  const redacted = safeText(combined);
  if (redacted.endsWith('[REDACTED]')) {
    return {
      redacted,
      openSecret: { kind: 'token', allowLeadingSpace: false, charRe: /[A-Za-z0-9._~+\/=-]/ },
    };
  }

  return { redacted, openSecret: null };
}

function applyRedactionToItems(state, items, force = false) {
  if (!items.length) return;
  const raw = items.map(({ text }) => text).join('');
  const tail = state.tail;
  const combined = tail + raw;
  const { redacted, openSecret } = force
    ? forceRedactCombined(combined)
    : { redacted: safeText(combined), openSecret: null };
  const needsWrite = redacted !== combined || items.some(item => item.stripped);
  if (needsWrite) {
    const prefixLen = commonPrefixLength(tail, redacted);
    const emitted = redacted.slice(prefixLen);
    const [first, ...rest] = items;
    first.target[first.field] = emitted;
    for (const item of rest) item.target[item.field] = '';
  }
  if (openSecret) {
    state.openSecret = openSecret;
    state.tail = '';
  } else {
    state.tail = redacted.length > STREAM_REDACT_WINDOW
      ? redacted.slice(redacted.length - STREAM_REDACT_WINDOW)
      : redacted;
  }
}

function createStreamState() {
  return { pending: [], pendingHead: 0, pendingChars: 0, charsSinceScan: 0, tail: '', openSecret: null };
}

function pendingCount(state) {
  return state.pending.length - state.pendingHead;
}

function finalizeStreamBuffer(state) {
  const count = pendingCount(state);
  if (!count) return;
  const items = state.pendingHead === 0 ? state.pending : state.pending.slice(state.pendingHead);
  for (const item of items) item.resolved = true;
  applyRedactionToItems(state, items, false);
  state.pending.length = 0;
  state.pendingHead = 0;
  state.pendingChars = 0;
  state.charsSinceScan = 0;
}

function forceFlushStreamBuffer(state) {
  const count = pendingCount(state);
  if (!count) return;
  const items = state.pendingHead === 0 ? state.pending : state.pending.slice(state.pendingHead);
  for (const item of items) item.resolved = true;
  applyRedactionToItems(state, items, true);
  state.pending.length = 0;
  state.pendingHead = 0;
  state.pendingChars = 0;
  state.charsSinceScan = 0;
}

function flushSafePrefix(state) {
  if (state.pendingChars < STREAM_REDACT_WINDOW + STREAM_FLUSH_STEP && state.pendingChars < STREAM_PENDING_MAX) {
    return;
  }
  if (state.charsSinceScan < STREAM_FLUSH_STEP && state.pendingChars < STREAM_PENDING_MAX) {
    return;
  }
  state.charsSinceScan = 0;

  const head = state.pendingHead;
  const count = state.pending.length - head;
  const tailLen = state.tail.length;
  let pendingText = '';
  const ends = new Array(count);
  let pos = tailLen;
  const limit = state.pendingChars - STREAM_REDACT_WINDOW;
  let candidateIdx = -1;
  for (let i = 0; i < count; i++) {
    const text = state.pending[head + i].text;
    pendingText += text;
    pos += text.length;
    ends[i] = pos;
    if (pos - tailLen <= limit) candidateIdx = i;
  }
  const combined = state.tail + pendingText;

  let splitCount = 0;
  let idx = candidateIdx;
  while (idx >= 0) {
    const check = validateChunkBoundary(combined, ends[idx]);
    if (check.safe) {
      splitCount = idx + 1;
      break;
    }
    const target = check.jumpBefore;
    let nextIdx = idx - 1;
    while (nextIdx >= 0 && ends[nextIdx] > target) nextIdx--;
    idx = nextIdx;
  }

  if (splitCount > 0) {
    const prefixItems = state.pending.slice(head, head + splitCount);
    applyRedactionToItems(state, prefixItems, false);
    for (const item of prefixItems) {
      item.resolved = true;
      state.pendingChars -= item.text.length;
    }
    state.pendingHead += splitCount;
    if (state.pendingHead === state.pending.length) {
      state.pending.length = 0;
      state.pendingHead = 0;
    } else if (state.pendingHead >= 256 && state.pendingHead * 2 >= state.pending.length) {
      state.pending = state.pending.slice(state.pendingHead);
      state.pendingHead = 0;
    }
    return;
  }

  if (state.pendingChars >= STREAM_PENDING_MAX) {
    forceFlushStreamBuffer(state);
  }
}

async function* archiveEvents(source) {
  const streams = new Map();
  let pendingEvents = [];
  let pendingEventsHead = 0;

  const drainReady = function* () {
    while (pendingEventsHead < pendingEvents.length
      && pendingEvents[pendingEventsHead].refs.every(ref => ref.resolved)) {
      yield pendingEvents[pendingEventsHead++].cleaned;
    }
    if (pendingEventsHead === pendingEvents.length) {
      pendingEvents.length = 0;
      pendingEventsHead = 0;
    } else if (pendingEventsHead >= 256 && pendingEventsHead * 2 >= pendingEvents.length) {
      pendingEvents = pendingEvents.slice(pendingEventsHead);
      pendingEventsHead = 0;
    }
  };

  for await (const event of source) {
    const cleaned = safe(redact(event));
    const type = event?.type ?? event?.kind;
    const refs = [];
    if (streamTypes.has(type)) {
      const raw = event.payload ?? event;
      const target = cleaned.payload ?? cleaned;
      const lane = event.laneId ?? event.modelId ?? null;
      for (const field of fields) {
        if (typeof raw[field] !== 'string' || typeof target[field] !== 'string') continue;
        const key = JSON.stringify([lane, type, field]);
        let state = streams.get(key);
        if (!state) {
          state = createStreamState();
          streams.set(key, state);
        }
        let chunkText = raw[field];
        let stripped = false;
        if (state.openSecret) {
          const result = consumeOpenSecret(state.openSecret, chunkText);
          state.openSecret = result.openSecret;
          if (state.openSecret) {
            target[field] = result.prepend ?? '';
            continue;
          }
          state.tail = '';
          chunkText = (result.prepend ?? '') + chunkText.slice(result.consumed);
          target[field] = safeText(chunkText);
          stripped = true;
        }
        const entry = { text: chunkText, target, field, resolved: false, stripped };
        state.pending.push(entry);
        state.pendingChars += chunkText.length;
        state.charsSinceScan += chunkText.length;
        refs.push(entry);
        flushSafePrefix(state);
      }
    }
    if (pendingEventsHead === pendingEvents.length && refs.every(ref => ref.resolved)) {
      yield cleaned;
    } else {
      pendingEvents.push({ cleaned, refs });
      yield* drainReady();
    }
    // Bound cross-stream head-of-line buffering: if the oldest queued event belongs
    // to a quiet stream while other streams produce lots of events, force-flush it
    // while carrying any active open-secret state forward to later chunks.
    while (pendingEvents.length - pendingEventsHead >= MAX_PENDING_EVENTS) {
      let flushed = false;
      const oldest = pendingEvents[pendingEventsHead];
      for (const state of streams.values()) {
        if (pendingCount(state) > 0 && oldest?.refs.includes(state.pending[state.pendingHead])) {
          forceFlushStreamBuffer(state);
          flushed = true;
        }
      }
      const before = pendingEvents.length - pendingEventsHead;
      yield* drainReady();
      if (!flushed || pendingEvents.length - pendingEventsHead === before) break;
    }
  }

  for (const state of streams.values()) {
    finalizeStreamBuffer(state);
  }
  yield* drainReady();
}

async function streamCompressedEvents(source) {
  const gzip = createGzip();
  const hash = createHash('sha256');
  const chunks = [];
  let bytes = 0;

  async function* serialize() {
    let batch = '';
    for await (const event of archiveEvents(source)) {
      batch += stableJson(event) + '\n';
      if (batch.length >= 16_384) {
        yield batch;
        batch = '';
      }
    }
    if (batch) yield batch;
  }

  await pipeline(serialize(), gzip, async function (compressed) {
    for await (const chunk of compressed) {
      hash.update(chunk);
      chunks.push(chunk);
      bytes += chunk.length;
    }
  });

  return {
    body: Buffer.concat(chunks, bytes),
    sha256: hash.digest('hex'),
    bytes,
  };
}

function defaultTransport(config) {
  let clientPromise;
  return {
    async putObject({ bucket, key, body, contentType, contentEncoding, ifNoneMatch, sha256 }) {
      clientPromise ??= import('@aws-sdk/client-s3').then(({ S3Client, PutObjectCommand, HeadObjectCommand }) => ({
        client: new S3Client({
          region: config.region, endpoint: config.endpoint, forcePathStyle: config.forcePathStyle,
          followRegionRedirects: false,
          credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
        }),
        PutObjectCommand,
        HeadObjectCommand,
      }));
      const { client, PutObjectCommand, HeadObjectCommand } = await clientPromise;
      try {
        await client.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: body, ContentType: contentType,
          ContentEncoding: contentEncoding, IfNoneMatch: ifNoneMatch,
          Metadata: { sha256 },
        }));
      } catch (error) {
        if (error?.name !== 'PreconditionFailed' && error?.$metadata?.httpStatusCode !== 412) throw error;
        const existing = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        if (existing.Metadata?.sha256 !== sha256 || existing.ContentLength !== body.length) {
          throw new Error('An archive object already exists with different content.');
        }
      }
    },
    async close() {
      if (clientPromise) (await clientPromise.catch(() => null))?.client.destroy();
    },
  };
}

export function createArchive(env = process.env) {
  if (!['1', 'true'].includes(env.SPECMARK_ARCHIVE_ENABLED)) return null;
  if (!env.SPECMARK_ARCHIVE_BUCKET || !env.SPECMARK_ARCHIVE_ENDPOINT
    || !env.SPECMARK_ARCHIVE_ACCESS_KEY_ID || !env.SPECMARK_ARCHIVE_SECRET_ACCESS_KEY) {
    throw new Error('SpecMark archive requires bucket, endpoint, access key, and secret key');
  }
  let endpoint;
  try {
    endpoint = new URL(env.SPECMARK_ARCHIVE_ENDPOINT);
  } catch {
    throw new Error('SpecMark archive requires a valid HTTP or HTTPS endpoint');
  }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
    || endpoint.search || endpoint.hash) {
    throw new Error('SpecMark archive requires a valid HTTP or HTTPS endpoint');
  }
  if (env.NODE_ENV === 'production' && endpoint.protocol !== 'https:') {
    throw new Error('Production archive storage requires a trusted HTTPS endpoint');
  }
  const config = {
    bucket: env.SPECMARK_ARCHIVE_BUCKET,
    endpoint: endpoint.href,
    accessKeyId: env.SPECMARK_ARCHIVE_ACCESS_KEY_ID,
    secretAccessKey: env.SPECMARK_ARCHIVE_SECRET_ACCESS_KEY,
    region: env.SPECMARK_ARCHIVE_REGION || 'us-east-1',
    forcePathStyle: env.SPECMARK_ARCHIVE_FORCE_PATH_STYLE === '1',
  };
  const transport = env.ARCHIVE_TRANSPORT ?? defaultTransport(config);
  let closed = false;

  async function write({ id, runId = id, metadata, eventStream, events = eventStream ?? [] }) {
    if (closed) throw new Error('Archive is closed');
    if (typeof runId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId) || safeText(runId) !== runId) {
      throw new Error('Archive runId is required and must be stable');
    }
    const eventObject = await streamCompressedEvents(events);
    const metadataBody = Buffer.from(stableJson(safe(redact({ ...metadata, runId }))) + '\n');
    async function put(name, body, contentType, contentEncoding, precomputedSha256) {
      const key = runId + '/' + name;
      const sha256 = precomputedSha256 ?? createHash('sha256').update(body).digest('hex');
      await transport.putObject({
        bucket: config.bucket, key, body, contentType, contentEncoding, ifNoneMatch: '*', sha256,
      });
      return { key, sha256, bytes: body.length };
    }

    const objects = [
      await put('events.ndjson.gz', eventObject.body, 'application/x-ndjson', 'gzip', eventObject.sha256),
      await put('metadata.json', metadataBody, 'application/json'),
    ];
    const manifest = { version: 1, runId, objects };
    await put('manifest.json', Buffer.from(stableJson(manifest) + '\n'), 'application/json');
    return manifest;
  }

  return {
    write,
    async close() {
      closed = true;
      await transport.close?.();
    },
  };
}
