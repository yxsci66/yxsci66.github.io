import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { prepareResume } from '../scripts/cms/resume.ts';
import type { ResumeDocument } from '../src/lib/resume-dsl.ts';
import { encryptResumeOwner, decryptResumeOwner, decodeResumeOwnerFont } from '../src/lib/resume-crypto.ts';

const key = Buffer.alloc(32, 7).toString('base64url');
const shortPassphrase = 'A测😀b c7!';
const revision = 'a'.repeat(64);
const phone = '+86 100 0000 0000';
const owner = { name: '示例本名', phone };
const document: ResumeDocument = { name: 'Example', role: 'Engineer', email: 'me@example.org', intro: [{ type: 'text', text: 'Intro' }], sections: [] };
const fullDocument: ResumeDocument = { ...document, sections: [{ title: 'Project', blocks: [{ type: 'paragraph', content: [{ type: 'text', text: '鲸 19900000000' }] }] }] };

function v2Envelope(details: unknown) {
  const iv = Buffer.alloc(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), iv);
  cipher.setAAD(Buffer.from(`harlen-resume:owner:v2:${revision}`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(details), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { version: 2, algorithm: 'AES-GCM', iv: iv.toString('base64url'), ciphertext: ciphertext.toString('base64url') } as const;
}

test('previously prepared v2 assets with only the owner name and phone still unlock', async () => {
  const envelope = v2Envelope(owner);
  assert.deepEqual(await decryptResumeOwner(envelope, key, revision), owner);
  for (const invalid of [shortPassphrase, `${key}=`, `${key.slice(0, -1)}d`, ` ${key}`]) {
    await assert.rejects(() => decryptResumeOwner(envelope, invalid, revision), { message: 'Invalid resume owner credentials or envelope' });
  }
});

test('the writer accepts an eight-character Unicode export passphrase and produces v3', async () => {
  assert.equal([...shortPassphrase].length, 8);
  const envelope = await encryptResumeOwner(owner, shortPassphrase, revision);
  assert.equal(envelope.version, 3);
  assert.deepEqual(await decryptResumeOwner(envelope, shortPassphrase, revision), owner);
});

test('resume v3 uses AES-256-GCM and a fresh PBKDF2 salt and IV with version and revision binding', async () => {
  const first = await encryptResumeOwner({ ...owner, phone: `  ${phone}  ` }, key, revision);
  const second = await encryptResumeOwner(owner, key, revision);
  assert.equal(first.algorithm, 'AES-GCM');
  const { salt: encodedSalt, ...kdf } = first.kdf;
  assert.deepEqual(kdf, { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000 });
  const salt = Buffer.from(encodedSalt, 'base64url');
  const iv = Buffer.from(first.iv, 'base64url');
  const bytes = Buffer.from(first.ciphertext, 'base64url');
  assert.equal(salt.length, 16);
  assert.equal(iv.length, 12);
  assert.notEqual(first.kdf.salt, second.kdf.salt);
  assert.equal(JSON.stringify(first).includes(phone), false);
  assert.notEqual(first.iv, second.iv);
  assert.deepEqual(await decryptResumeOwner(first, key, revision), owner);
  assert.equal(JSON.stringify(first).includes(owner.name), false);
  const independentKey = pbkdf2Sync(key, salt, 600_000, 32, 'sha256');
  const decipher = createDecipheriv('aes-256-gcm', independentKey, iv);
  decipher.setAAD(Buffer.from(`harlen-resume:owner:v3:${revision}`));
  decipher.setAuthTag(bytes.subarray(-16));
  assert.deepEqual(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString('utf8')), owner);

  const invalidOwner = { message: 'Invalid resume owner credentials or envelope' };
  await assert.rejects(() => decryptResumeOwner(first, Buffer.alloc(32, 8).toString('base64url'), revision), invalidOwner);
  await assert.rejects(() => decryptResumeOwner(first, key, 'b'.repeat(64)), invalidOwner);
  await assert.rejects(() => decryptResumeOwner({ ...first, version: 2 }, key, revision), invalidOwner);
  bytes[0] ^= 1;
  await assert.rejects(() => decryptResumeOwner({ ...first, ciphertext: bytes.toString('base64url') }, key, revision), invalidOwner);
});

test('v3 preserves the exact spelling of a Unicode passphrase and permits 512 UTF-16 units', async () => {
  const decomposed = 'Te\u0301st测😀!?';
  const sealed = await encryptResumeOwner(owner, decomposed, revision);
  assert.deepEqual(await decryptResumeOwner(sealed, decomposed, revision), owner);
  await assert.rejects(() => decryptResumeOwner(sealed, decomposed.normalize('NFC'), revision), { message: 'Invalid resume owner credentials or envelope' });
  await assert.rejects(() => decryptResumeOwner(sealed, ` ${decomposed} `, revision), { message: 'Invalid resume owner credentials or envelope' });
  const longest = '😀'.repeat(256);
  assert.equal(longest.length, 512);
  assert.deepEqual(await decryptResumeOwner(await encryptResumeOwner(owner, longest, revision), longest, revision), owner);
});

test('owner envelope round-trips full private text and both fonts beyond the size of a JS argument list', async () => {
  const fonts = { regular: Buffer.alloc(160_000, 0xfb).toString('base64url'), bold: 'AQID' };
  const details = { ...owner, full: { document: fullDocument, fonts } };
  const sealed = await encryptResumeOwner(details, key, revision);
  assert.ok(!JSON.stringify(sealed).includes('鲸'));
  const opened = await decryptResumeOwner(sealed, key, revision);
  assert.ok(opened.full, 'full resume missing after decryption');
  assert.deepEqual(opened.full, details.full);
  assert.deepEqual(Buffer.from(decodeResumeOwnerFont(opened.full.fonts.regular)), Buffer.alloc(160_000, 0xfb));
});

test('invalid full documents and noncanonical fonts are rejected before use, even in an authenticated envelope', async () => {
  for (const full of [
    { document: { ...document, sections: [{}] }, fonts: { regular: 'AQID', bold: 'AQID' } },
    { document, fonts: { regular: 'AB', bold: 'AQID' } }, // Nonzero trailing bits.
    { document, fonts: { regular: 'AQID', bold: 'AQID=' } },
    { document, fonts: { regular: 'AQID', bold: '' } },
    { document: { ...document, intro: [{ type: 'text', text: 'a'.repeat(4 * 1024 * 1024) }] }, fonts: { regular: 'AQID', bold: 'AQID' } },
  ]) {
    const details = { ...owner, full };
    await assert.rejects(() => encryptResumeOwner(details as never, key, revision));
    await assert.rejects(() => decryptResumeOwner(v2Envelope(details), key, revision));
  }
});

test('publication exposes only the filtered document and embeds private-only font glyphs in the encrypted owner asset', async (t) => {
  const cache = path.resolve('.cache');
  await mkdir(cache, { recursive: true });
  const fixture = await mkdtemp(path.join(cache, 'resume-crypto-'));
  t.after(async () => { assert.equal(path.dirname(fixture), cache); await rm(fixture, { recursive: true }); });
  execFileSync('git', ['init', '--quiet'], { cwd: fixture });
  const raw = [
    '---', 'resumeVersion: 1', 'publish: true', `ownerPhone: "${phone}"`, 'publicName: Example', '---',
    `# ${owner.name} · Engineer`, '', '[me@example.org](mailto:me@example.org)', '', 'Intro', '',
    '::: hidden', '## Project', '', '鲸 19900000000', ':::',
  ].join('\n');
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: fixture, input: raw, encoding: 'utf8' }).trim();
  const prepared = path.join(fixture, 'prepared');
  assert.ok((await prepareResume(fixture, prepared, blob, shortPassphrase)).includes(shortPassphrase));
  const snapshot = JSON.parse(await readFile(path.join(prepared, 'resume.json'), 'utf8'));
  assert.deepEqual(snapshot, { revision: snapshot.revision, document });
  const assets = path.join(prepared, 'public', 'resume-assets');
  const sealed = await readFile(path.join(assets, 'owner.json'), 'utf8');
  const envelope = JSON.parse(sealed);
  assert.equal(sealed.includes(shortPassphrase), false);
  assert.equal(envelope.version, 3);
  assert.equal(envelope.owner.version, envelope.version);
  assert.equal(envelope.revision, snapshot.revision);
  const opened = await decryptResumeOwner(envelope.owner, shortPassphrase, snapshot.revision);
  assert.ok(opened.full, 'published asset is missing full resume');
  assert.deepEqual(opened.full.document, fullDocument);
  for (const face of ['regular', 'bold'] as const) {
    const name = face === 'regular' ? 'Regular' : 'Bold';
    const publicFont = await readFile(path.join(assets, `NotoSansSC-${name}.ttf`));
    assert.equal(fontkit.create(publicFont).hasGlyphForCodePoint('鲸'.codePointAt(0)!), false);
    const privateFont = decodeResumeOwnerFont(opened.full.fonts[face]);
    assert.equal(fontkit.create(privateFont).hasGlyphForCodePoint('鲸'.codePointAt(0)!), true);
  }
});

test('v3 rejects invalid passphrases, KDF metadata and noncanonical binary fields', async () => {
  for (const invalid of ['1234567', 'x'.repeat(257), '😀'.repeat(257), ' leading-space', 'tail-space ', 'tab\tinside', 'lone\ud800surrogate']) {
    await assert.rejects(() => encryptResumeOwner(owner, invalid, revision));
  }
  await assert.rejects(() => encryptResumeOwner(owner, key, 'not-a-revision'));
  for (const invalid of ['', '   ', 'one\ntwo', 'x'.repeat(129)]) {
    await assert.rejects(() => encryptResumeOwner({ ...owner, phone: invalid }, key, revision));
  }
  const envelope = await encryptResumeOwner(owner, key, revision);
  await assert.rejects(() => decryptResumeOwner({ ...envelope, iv: `${envelope.iv}=` }, key, revision));
  await assert.rejects(() => decryptResumeOwner({ ...envelope, ciphertext: 'A'.repeat(1000) }, key, revision));
  await assert.rejects(() => decryptResumeOwner({ ...envelope, version: 1 } as never, key, revision));
  for (const kdf of [
    { ...envelope.kdf, salt: 'AQID' },
    { ...envelope.kdf, salt: `${envelope.kdf.salt}=` },
    { ...envelope.kdf, name: 'scrypt' },
    { ...envelope.kdf, hash: 'SHA-1' },
    { ...envelope.kdf, iterations: 1 },
  ]) {
    await assert.rejects(() => decryptResumeOwner({ ...envelope, kdf } as never, key, revision));
  }
});
