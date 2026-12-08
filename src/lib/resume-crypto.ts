import { isEnglishResumeExportName, validateResumeDocument, type ResumeDocument } from './resume-dsl.ts';
import { isValidPassphrase } from './passphrase.ts';

const kdfIterations = 600_000;

interface ResumeOwnerCiphertext {
  algorithm: 'AES-GCM';
  iv: string;
  ciphertext: string;
}

interface ResumeOwnerPassphraseEnvelope extends ResumeOwnerCiphertext {
  version: 3;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: typeof kdfIterations; salt: string };
}

/** Protect the owner identity and optional full resume as a revision-bound envelope. */
export type ResumeOwnerEnvelope = (ResumeOwnerCiphertext & { version: 2 }) | ResumeOwnerPassphraseEnvelope;

export interface ResumeOwner {
  name: string;
  phone: string;
  englishName?: string;
  full?: { document: ResumeDocument; englishDocument?: ResumeDocument; fonts: { regular: string; bold: string } };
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
const invalidOwner = 'Invalid resume owner credentials or envelope';

function check(value: unknown): asserts value {
  if (!value) throw new Error(invalidOwner);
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

async function importLegacyKey(value: string): Promise<CryptoKey> {
  const bytes = decode(value, 32);
  check(value.length === 43 && bytes.length === 32);
  try {
    return await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);
  } finally {
    bytes.fill(0);
  }
}

async function deriveKey(value: string, salt: Uint8Array<ArrayBuffer>, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  check(isValidPassphrase(value));
  const bytes = encoder.encode(value);
  let material: CryptoKey;
  try {
    material = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey']);
  } finally {
    bytes.fill(0);
  }
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: kdfIterations, salt },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

function readSalt(kdf: ResumeOwnerPassphraseEnvelope['kdf']): Uint8Array<ArrayBuffer> {
  check(kdf?.name === 'PBKDF2' && kdf.hash === 'SHA-256' && kdf.iterations === kdfIterations);
  const salt = decode(kdf.salt, 16);
  check(salt.length === 16);
  return salt;
}

function additionalData(version: ResumeOwnerEnvelope['version'], revision: string): Uint8Array<ArrayBuffer> {
  check(revisionPattern.test(revision));
  return encoder.encode(`harlen-resume:owner:v${version}:${revision}`);
}

function validateName(name: unknown): asserts name is string {
  check(typeof name === 'string' && name.trim() === name && /^[\p{L} ·-]{1,60}$/u.test(name));
}

function validateFull(full: NonNullable<ResumeOwner['full']>): void {
  check(full && typeof full === 'object' && full.document && full.fonts);
  const fields = Object.keys(full).sort().join(',');
  check(fields === 'document,fonts' || fields === 'document,englishDocument,fonts');
  check(typeof full.fonts === 'object' && Object.keys(full.fonts).length === 2);
  validateEncoding(full.fonts.regular, maxFontBytes);
  validateEncoding(full.fonts.bold, maxFontBytes);
  const json = JSON.stringify(full.document) + (full.englishDocument === undefined ? '' : JSON.stringify(full.englishDocument));
  if (fields === 'document,englishDocument,fonts') {
    validateResumeDocument(full.englishDocument, { allowPrivateText: true });
  }
  check(json.length <= maxDocumentBytes && encoder.encode(json).length <= maxDocumentBytes);
  validateResumeDocument(full.document, { allowPrivateText: true });
}

export async function encryptResumeOwner(owner: ResumeOwner, passphrase: string, revision: string): Promise<ResumeOwnerPassphraseEnvelope> {
  let plaintext: Uint8Array<ArrayBuffer> | undefined;
  try {
    const aad = additionalData(3, revision);
    validateName(owner.name);
    if (owner.englishName !== undefined) check(isEnglishResumeExportName(owner.englishName));
    if (owner.full !== undefined) validateFull(owner.full);
    plaintext = encoder.encode(JSON.stringify({ name: owner.name, phone: normalizePhone(owner.phone), englishName: owner.englishName, full: owner.full }));
    check(plaintext.length <= maxOwnerBytes);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt, 'encrypt');
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key, plaintext);
    return {
      version: 3,
      algorithm: 'AES-GCM',
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: kdfIterations, salt: encode(salt) },
      iv: encode(iv),
      ciphertext: encode(new Uint8Array(ciphertext)),
    };
  } catch {
    throw new Error(invalidOwner);
  } finally {
    plaintext?.fill(0);
  }
}

export async function decryptResumeOwner(envelope: ResumeOwnerEnvelope, passphrase: string, revision: string): Promise<ResumeOwner> {
  let plaintext: Uint8Array<ArrayBuffer> | undefined;
  try {
    check(envelope && (envelope.version === 2 || envelope.version === 3) && envelope.algorithm === 'AES-GCM');
    const aad = additionalData(envelope.version, revision);
    const iv = decode(envelope.iv, 12);
    const ciphertext = decode(envelope.ciphertext, maxOwnerBytes + 16);
    check(iv.length === 12 && ciphertext.length >= 17);
    const key = envelope.version === 2
      ? await importLegacyKey(passphrase)
      : await deriveKey(passphrase, readSalt(envelope.kdf), 'decrypt');
    plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key, ciphertext));
    const owner = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)) as ResumeOwner;
    validateName(owner.name);
    if (owner.englishName !== undefined) check(isEnglishResumeExportName(owner.englishName));
    check(normalizePhone(owner.phone) === owner.phone);
    if (owner.full !== undefined) validateFull(owner.full);
    check(Object.keys(owner).length === 2 + Number(owner.full !== undefined) + Number(owner.englishName !== undefined));
    return owner;
  } catch {
    throw new Error(invalidOwner);
  } finally {
    plaintext?.fill(0);
  }
}
