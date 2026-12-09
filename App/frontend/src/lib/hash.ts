export const GENESIS_HASH = '0'.repeat(64);

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toHex(digest);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') + '}';
}

export async function chainHash(previousHash: string, payload: unknown): Promise<string> {
  return sha256Hex(previousHash + canonicalJson(payload));
}

export interface ChainRecord {
  hash: string;
  prevHash: string | null;
  payload: unknown;
}

export async function verifyChain(records: ChainRecord[]): Promise<boolean> {
  for (let i = 0; i < records.length; i++) {
    const prev = i === 0 ? GENESIS_HASH : records[i - 1].hash;
    if (records[i].prevHash !== prev) return false;
    if ((await chainHash(prev, records[i].payload)) !== records[i].hash) return false;
  }
  return true;
}

export async function hashChain(items: unknown[]): Promise<string> {
  let acc = GENESIS_HASH;
  for (const item of items) {
    acc = await chainHash(acc, item);
  }
  return acc;
}
