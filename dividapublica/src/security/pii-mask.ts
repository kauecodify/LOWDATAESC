const SENSITIVE_KEY_PATTERNS: RegExp[] = [
  /cpf/i, /cnpj/i, /nationalid/i, /national_id/i,
  /devicefingerprint/i, /devicesig/i, /device_signature/i,
  /privatekey/i, /private_key/i, /secret/i, /password/i, /passwd/i,
  /kyc.*token/i, /kyctoken/i, /authorization/i, /cookie/i,
  /biometr/i, /pixkey/i, /pix_key/i, /accountnumber/i, /conta/i, /api[_-]?key/i
];

const CPF_RE = /\b(\d{3})\.?(\d{3})\.?(\d{3})-?(\d{2})\b/g;
const CNPJ_RE = /\b(\d{2})\.?(\d{3})\.?(\d{3})\/?(\d{4})-?(\d{2})\b/g;
const EMAIL_RE = /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const PEM_PRIVATE_KEY_RE = /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g;
const HEX_SECRET_RE = /\b[0-9a-fA-F]{32,128}\b/g;
const LONG_TOKEN_RE = /\b[A-Za-z0-9+\/_=-]*[0-9][A-Za-z0-9+\/_=-]{23,}\b/g;

export function maskMiddle(value: string, visible: number): string {
  if (value.length <= visible * 2) return '*'.repeat(Math.max(value.length, 3));
  return value.slice(0, visible) + '***' + value.slice(-visible);
}

export function maskFreeText(text: string): string {
  return text
    .replace(PEM_PRIVATE_KEY_RE, '***PEM_PRIVATE_KEY_REDACTED***')
    .replace(CPF_RE, function (_m, a: string, b: string, c: string, d: string) { return a + '.***.***-' + d; })
    .replace(CNPJ_RE, function (_m, a: string, b: string, c: string, d: string, e: string) { return a + '.***.***/****-' + e; })
    .replace(EMAIL_RE, function (_m, first: string, domain: string) { return first + '***' + domain; })
    .replace(HEX_SECRET_RE, function (m: string) { return maskMiddle(m, 4); })
    .replace(LONG_TOKEN_RE, function (m: string) { return maskMiddle(m, 4); });
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some(function (re) { return re.test(key); });
}

export function maskValue(value: string): string {
  if (/-----BEGIN/.test(value)) return '***PEM_PRIVATE_KEY_REDACTED***';
  if (value.length >= 32 && /^[0-9a-fA-F]+$/.test(value)) return maskMiddle(value, 4);
  return maskMiddle(value, 2);
}

export function maskDeep<T>(input: T): T {
  return maskNode(input, '', 0) as T;
}

const MAX_DEPTH = 12;

function maskNode(value: unknown, key: string, depth: number): unknown {
  if (depth > MAX_DEPTH) return '[DEPTH_LIMIT]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (isSensitiveKey(key)) return maskValue(value);
    return maskFreeText(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map(function (item) { return maskNode(item, key, depth + 1); });
  }
  if (value instanceof Error) {
    return { name: value.name, message: maskFreeText(value.message) };
  }
  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(source)) {
      out[k] = isSensitiveKey(k) && typeof source[k] === 'string' ? maskValue(source[k] as string) : maskNode(source[k], k, depth + 1);
    }
    return out;
  }
  return '[UNSERIALIZABLE]';
}

export type LogSink = (line: string) => void;

export interface SafeLogger {
  info(event: string, data?: Record<string, unknown>): void;
  warn(event: string, data?: Record<string, unknown>): void;
  error(event: string, data?: Record<string, unknown>): void;
}

export function createSafeLogger(sink: LogSink): SafeLogger {
  function emit(level: string, event: string, data?: Record<string, unknown>): void {
    const entry = {
      ts: new Date().toISOString(),
      level: level,
      event: event,
      data: data === undefined ? {} : maskDeep(data)
    };
    sink(JSON.stringify(entry));
  }
  return {
    info: function (event, data) { emit('info', event, data); },
    warn: function (event, data) { emit('warn', event, data); },
    error: function (event, data) { emit('error', event, data); }
  };
}

export const consoleSafeLogger: SafeLogger = createSafeLogger(function (line) {
  process.stdout.write(line + '\n');
});
