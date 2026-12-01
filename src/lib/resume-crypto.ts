import { validateResumeDocument, type ResumeDocument } from './resume-dsl.ts';

/** Protect the owner identity and optional full resume as a revision-bound envelope. */
export interface ResumeOwnerEnvelope {
  version: 2;
  algorithm: 'AES-GCM';
  iv: string;
  ciphertext: string;
}

export interface ResumeOwner {
  name: string;
  phone: string;
  full?: { document: ResumeDocument; fonts: { regular: string; bold: string } };
}

const encoder = new TextEncoder();
const revisionPattern = /^[a-f0-9]{64}$/;
const base64urlAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
// Allow both vendored TTFs even when nearly every glyph is needed, plus a
// tokenized document from the 64 KiB source. owner.json also base64-encodes the ciphertext.
const maxFontBytes = 12 * 1024 * 1024;
const maxDocumentBytes = 3 * 1024 * 1024;
const maxOwnerBytes = 2 * Math.ceil(maxFontBytes * 4 / 3) + maxDocumentBytes + 1024;
export const maxResumeOwnerAssetBytes = 48 * 1024 * 1024;

function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid resume owner credentials or envelope');
}

function encode(bytes: Uint8Array): string {
  const chunks: string[] = [];
  // A multiple of three keeps padding confined to the final chunk.
  const chunkSize = 24 * 1024;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = btoa(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
    chunks.push(chunk.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  }
  return chunks.join('');
}

function validateEncoding(value: unknown, maxBytes: number): asserts value is string {
  check(typeof value === 'string' && value.length > 0 && value.length <= Math.ceil(maxBytes * 4 / 3));
  const remainder = value.length % 4;
  check(remainder !== 1 && !/[^A-Za-z0-9_-]/.test(value));
  const last = base64urlAlphabet.indexOf(value[value.length - 1]);
  // Canonical unpadded encodings have no nonzero bits after the last byte.
  if (remainder === 2) check((last & 15) === 0);
  if (remainder === 3) check((last & 3) === 0);
}

function decode(value: unknown, maxBytes: number): Uint8Array<ArrayBuffer> {
  validateEncoding(value, maxBytes);
  const bytes = new Uint8Array(Math.floor(value.length * 3 / 4));
  const chunkSize = 32 * 1024;
  let offset = 0;
  for (let i = 0; i < value.length; i += chunkSize) {
    const chunk = atob(value.slice(i, i + chunkSize).replace(/-/g, '+').replace(/_/g, '/'));
    for (let j = 0; j < chunk.length; j++) bytes[offset++] = chunk.charCodeAt(j);
  }
  return bytes;
}

export function decodeResumeOwnerFont(value: string): Uint8Array<ArrayBuffer> {
  return decode(value, maxFontBytes);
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

function validateFull(full: NonNullable<ResumeOwner['full']>): void {
  check(full && typeof full === 'object' && Object.keys(full).length === 2 && full.document && full.fonts);
  check(typeof full.fonts === 'object' && Object.keys(full.fonts).length === 2);
  validateEncoding(full.fonts.regular, maxFontBytes);
  validateEncoding(full.fonts.bold, maxFontBytes);
  const json = JSON.stringify(full.document);
  check(json.length <= maxDocumentBytes && encoder.encode(json).length <= maxDocumentBytes);
  validateResumeDocument(full.document, { allowPrivateText: true });
}

export async function encryptResumeOwner(owner: ResumeOwner, key: string, revision: string): Promise<ResumeOwnerEnvelope> {
  const aad = additionalData(revision);
  validateName(owner.name);
  if (owner.full !== undefined) validateFull(owner.full);
  const cryptoKey = await importKey(key, 'encrypt');
  const plaintext = encoder.encode(JSON.stringify({ name: owner.name, phone: normalizePhone(owner.phone), full: owner.full }));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  try {
    check(plaintext.length <= maxOwnerBytes);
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
    if (owner.full !== undefined) validateFull(owner.full);
    check(Object.keys(owner).length === (owner.full === undefined ? 2 : 3));
    return owner;
  } finally {
    plaintext.fill(0);
  }
}
