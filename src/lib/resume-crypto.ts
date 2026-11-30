/** Protect the owner-only name and contact as an authenticated envelope. */
export interface ResumeOwnerEnvelope {
  version: 2;
  algorithm: 'AES-GCM';
  iv: string;
  ciphertext: string;
}

export interface ResumeOwner { name: string; phone: string }

const encoder = new TextEncoder();
const revisionPattern = /^[a-f0-9]{64}$/;
const maxOwnerBytes = 1024;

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
  return encoder.encode(`harlen-resume:owner:v2:${revision}`);
}

function validateName(name: unknown): asserts name is string {
  check(typeof name === 'string' && name.trim() === name && /^[\p{L} ·-]{1,60}$/u.test(name));
}

export async function encryptResumeOwner(owner: ResumeOwner, key: string, revision: string): Promise<ResumeOwnerEnvelope> {
  const aad = additionalData(revision);
  validateName(owner.name);
  const plaintext = encoder.encode(JSON.stringify({ name: owner.name, phone: normalizePhone(owner.phone) }));
  const cryptoKey = await importKey(key, 'encrypt');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  try {
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, cryptoKey, plaintext);
    return { version: 2, algorithm: 'AES-GCM', iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext)) };
  } finally {
    plaintext.fill(0);
  }
}

export async function decryptResumeOwner(envelope: ResumeOwnerEnvelope, key: string, revision: string): Promise<ResumeOwner> {
  const aad = additionalData(revision);
  check(envelope && envelope.version === 2 && envelope.algorithm === 'AES-GCM');
  const iv = decode(envelope.iv, 12);
  const ciphertext = decode(envelope.ciphertext, maxOwnerBytes + 16);
  check(iv.length === 12 && ciphertext.length >= 17);
  const cryptoKey = await importKey(key, 'decrypt');
  const plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, cryptoKey, ciphertext));
  try {
    const owner = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)) as ResumeOwner;
    validateName(owner.name);
    check(normalizePhone(owner.phone) === owner.phone);
    return owner;
  } finally {
    plaintext.fill(0);
  }
}
