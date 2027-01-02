const replacement = '[REDACTED]';
const sensitiveKey = /^(?:proxyauthenticate|proxyconnection|xforwarded.*|headers|rawheaders|requestheaders|responseheaders|providerheaders|authorization|proxyauthorization|cookie|setcookie|cookies|xapikey|apikey|xauthtoken|xsessiontoken|xsessionid|xprivateaccess|xcsrftoken|xjfrogartapi|authtoken|accesstoken|refreshtoken|idtoken|sessiontoken|sessionid|bearertoken|token|password|passwd|secret|clientsecret|privatekey|credentials|accesskeyid|secretaccesskey|providerrequestid|upstreamrequestid)$/;

function protectedName(name) {
  return sensitiveKey.test(name.toLowerCase().replace(/[^a-z0-9]/g, ''));
}

function protectedJsonName(raw) {
  try {
    const key = JSON.parse(raw);
    // Model output may quote any raw X- header. Keep the chart axis exception.
    return /^x-(?!axis$)[\w-]+$/i.test(key) || protectedName(key);
  }
  catch { return false; }
}

// A valid JSON object can put the colon on the line after its property name.
export function endsWithProtectedName(text) {
  const match = text.match(/("(?:[^"\\\r\n]|\\.)*")\s*$/);
  return Boolean(match && protectedJsonName(match[1]));
}

// A routed draft can contain JSON between prose and Markdown. Skip complete
// protected values in place, retaining formatting and unrelated evidence.
function scanValue(text, start) {
  if (start >= text.length) return { end: text.length, complete: false };
  let quoted = false;
  const closers = [];
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') {
        quoted = false;
        if (!closers.length) return { end: i + 1, complete: true };
      }
    } else if (c === '"') quoted = true;
    else if (c === '{') closers.push('}');
    else if (c === '[') closers.push(']');
    else if (c === '}' || c === ']') {
      if (!closers.length) return { end: i, complete: i > start };
      if (closers.pop() !== c) return { end: text.length, complete: false };
      if (!closers.length) return { end: i + 1, complete: true };
    } else if (!closers.length && /[\s,]/.test(c)) {
      return { end: i, complete: i > start };
    }
  }
  // Incomplete protected values must never expose their remaining contents.
  return { end: text.length, complete: false };
}

function valueEnd(text, start) {
  return scanValue(text, start).end;
}

export function hasIncompleteProtectedValue(text) {
  if (endsWithProtectedName(text)) return true;
  const fields = /("(?:[^"\\\r\n]|\\.)*")\s*:\s*/g;
  for (let field; (field = fields.exec(text));) {
    if (!protectedJsonName(field[1])) continue;
    const { end, complete } = scanValue(text, fields.lastIndex);
    if (!complete) return true;
    fields.lastIndex = end;
  }
  return false;
}

function redactJsonFields(text) {
  const fields = /("(?:[^"\\\r\n]|\\.)*")\s*:\s*/g;
  let result = '';
  let offset = 0;
  for (let field; (field = fields.exec(text));) {
    if (!protectedJsonName(field[1])) continue;
    result += text.slice(offset, fields.lastIndex) + JSON.stringify(replacement);
    offset = fields.lastIndex = valueEnd(text, fields.lastIndex);
  }
  return offset ? result + text.slice(offset) : text;
}

export function redactText(text) {
  return redactJsonFields(text)
    .replace(/-----BEGIN [^\r\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n-]*PRIVATE KEY-----|$)/gi, replacement)
    .replace(/\b(?:https?|postgres(?:ql)?):\/\/[^\s/<>"']+@/gi, (value) => value.replace(/\/\/.*@/, `//${replacement}@`))
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi, replacement)
    .replace(/(\b(?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?)Basic[ \t]+[A-Za-z0-9+/=]+/gi,
      `$1${replacement}`)
    .replace(/(?:^|[\r\n])([ \t]*(?:authorization|proxy-(?:authorization|authenticate|connection)|cookie|set-cookie|x-(?!axis[ \t]*:)[\w-]+)[ \t]*:)[^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*/gi,
      (value, header) => `${value.slice(0, value.indexOf(header))}${header} ${replacement}`)
    .replace(/(\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrftoken|x-jfrog-art-api|(?:api[_ -]?key|(?:access|refresh|session|bearer)[_ -]?token|session[_ -]?id|(?:client[_ -]?)?secret|password|passwd|token))["']?[ \t]*[:=][ \t]*)(?:\[REDACTED\]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&"'\]}]+)/gi,
      (value, prefix, offset, whole) => {
        const raw = value.slice(prefix.length).trimStart();
        const quote = raw.startsWith('"') || raw.startsWith("'") ? raw[0] : '';
        const keyQuote = quote === '"'
          ? /"(?:[^"\\\r\n:=,{}[\]]|\\.)*$/
          : /'(?:[^'\\\r\n:=,{}[\]]|\\.)*$/;
        const jsonKey = quote && keyQuote.test(whole.slice(0, offset));
        return quote && jsonKey ? `${prefix}${quote}${replacement}${quote}` : `${prefix}${replacement}`;
      })
    .replace(/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+|eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, replacement);
}

export function redact(value) {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(redact);
  if (value instanceof Date) return value.toJSON();
  if (typeof value !== 'object' || value === null) return value;

  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !protectedName(key))
    .map(([key, entry]) => [redactText(key), redact(entry)]));
}
