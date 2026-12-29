type SecureRandomSource = {
  randomUUID?: () => string;
  getRandomValues?: Crypto['getRandomValues'];
};

export class SecureRandomUnavailableError extends Error {
  constructor() { super('Secure random generation is unavailable.'); this.name = 'SecureRandomUnavailableError'; }
}

/** A v4 write ID from browser cryptographic randomness, including non-secure LAN origins. */
export function createSecureUuid(source: SecureRandomSource | null = globalThis.crypto): string {
  try {
    if (typeof source?.randomUUID === 'function') return source.randomUUID();
  } catch { /* Use getRandomValues when randomUUID is unavailable or fails. */ }
  if (typeof source?.getRandomValues !== 'function') throw new SecureRandomUnavailableError();
  let bytes: Uint8Array;
  try { bytes = source.getRandomValues(new Uint8Array(16)); }
  catch { throw new SecureRandomUnavailableError(); }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
