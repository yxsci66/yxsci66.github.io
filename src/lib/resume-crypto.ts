/** The only private field in the published resume is an authenticated phone envelope. */
export interface ResumePhoneEnvelope {
  version: 1;
  algorithm: 'AES-GCM';
  iv: string;
  ciphertext: string;
}

const encoder = new TextEncoder();
const revisionPattern = /^[a-f0-9]{64}$/;
const maxPhoneBytes = 512;

function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid resume owner credentials or envelope');
}

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(value: unknown, maxBytes: number): Uint8Array<ArrayBuffer> {
  check(typeof value === 'string' && value.length > 0 && value.length <= Math.ceil(maxBytes * 4 / 3) && /^[A-Za-z0-9_-]+$/.test(value));
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  check(bytes.length <= maxBytes && encode(bytes) === value);
  return bytes;
}

function normalizePhone(value: string): string {
  check(typeof value === 'string');
  const phone = value.trim();
  check(phone.length > 0 && phone.length <= 128 && !/[\x00-\x1f\x7f]/.test(phone));
  return phone;
}

async function importKey(value: string, usage: KeyUsage): Promise<CryptoKey> {
  const bytes = decode(value, 32);
  check(value.length === 43 && bytes.length === 32);
  try {
    return await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [usage]);
  } finally {
    bytes.fill(0);
  }
}

function additionalData(revision: string): Uint8Array<ArrayBuffer> {
  check(revisionPattern.test(revision));
  return encoder.encode(`harlen-resume:owner:v1:${revision}`);
}

export async function encryptResumePhone(phone: string, key: string, revision: string): Promise<ResumePhoneEnvelope> {
  const aad = additionalData(revision);
  const plaintext = encoder.encode(normalizePhone(phone));
  const cryptoKey = await importKey(key, 'encrypt');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  try {
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, cryptoKey, plaintext);
    return { version: 1, algorithm: 'AES-GCM', iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext)) };
  } finally {
    plaintext.fill(0);
  }
}

export async function decryptResumePhone(envelope: ResumePhoneEnvelope, key: string, revision: string): Promise<string> {
  const aad = additionalData(revision);
  check(envelope && envelope.version === 1 && envelope.algorithm === 'AES-GCM');
  const iv = decode(envelope.iv, 12);
  const ciphertext = decode(envelope.ciphertext, maxPhoneBytes + 16);
  check(iv.length === 12 && ciphertext.length >= 17);
  const cryptoKey = await importKey(key, 'decrypt');
  const plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, cryptoKey, ciphertext));
  try {
    const phone = new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
    check(normalizePhone(phone) === phone);
    return phone;
  } finally {
    plaintext.fill(0);
  }
}
