const replacement = '[REDACTED]';
const sensitiveKey = /^(?:proxyauthenticate|proxyconnection|xforwarded.*|headers|rawheaders|requestheaders|responseheaders|providerheaders|authorization|proxyauthorization|cookie|setcookie|cookies|xapikey|apikey|xauthtoken|xsessiontoken|authtoken|accesstoken|refreshtoken|idtoken|sessiontoken|sessionid|bearertoken|token|password|passwd|secret|clientsecret|privatekey|credentials|accesskeyid|secretaccesskey|providerrequestid|upstreamrequestid)$/;

export function redactText(text) {
  return text
    .replace(/-----BEGIN [^\r\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n-]*PRIVATE KEY-----|$)/gi, replacement)
    .replace(/\b(?:https?|postgres(?:ql)?):\/\/[^\s/<>"']+@/gi, (value) => value.replace(/\/\/.*@/, `//${replacement}@`))
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi, replacement)
    .replace(/(\b(?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?)Basic[ \t]+[A-Za-z0-9+/=]+/gi,
      `$1${replacement}`)
    .replace(/(?:^|[\r\n])([ \t]*(?:authorization|proxy-[\w-]+|cookie|set-cookie|x-[\w-]+)[ \t]*:)[^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*/gi,
      (value, header) => `${value.slice(0, value.indexOf(header))}${header} ${replacement}`)
    .replace(/(\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|(?:api[_ -]?key|(?:access|refresh|session|bearer)[_ -]?token|session[_ -]?id|(?:client[_ -]?)?secret|password|passwd|token))["']?[ \t]*[:=][ \t]*)(?:\[REDACTED\]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&"'\]}]+)/gi,
      (value, prefix, offset, whole) => {
        const raw = value.slice(prefix.length).trimStart();
        const quote = raw.startsWith('"') || raw.startsWith("'") ? raw[0] : '';
        const jsonKey = offset > 0 && (whole[offset - 1] === '"' || whole[offset - 1] === "'");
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
    .filter(([key]) => !sensitiveKey.test(key.toLowerCase().replace(/[^a-z0-9]/g, '')))
    .map(([key, entry]) => [redactText(key), redact(entry)]));
}
