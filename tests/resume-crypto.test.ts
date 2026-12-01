import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { prepareResume } from '../scripts/cms/resume.ts';
import type { ResumeDocument } from '../src/lib/resume-dsl.ts';
import { encryptResumeOwner, decryptResumeOwner, decodeResumeOwnerFont } from '../src/lib/resume-crypto.ts';

const key = Buffer.alloc(32, 7).toString('base64url');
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
  assert.deepEqual(await decryptResumeOwner(v2Envelope(owner), key, revision), owner);
});

test('resume phone uses authenticated encryption with a fresh IV and revision binding', async () => {
  const first = await encryptResumeOwner({ ...owner, phone: `  ${phone}  ` }, key, revision);
  const second = await encryptResumeOwner(owner, key, revision);
  assert.equal(JSON.stringify(first).includes(phone), false);
  assert.notEqual(first.iv, second.iv);
  assert.deepEqual(await decryptResumeOwner(first, key, revision), owner);
  assert.equal(JSON.stringify(first).includes(owner.name), false);
  await assert.rejects(() => decryptResumeOwner(first, Buffer.alloc(32, 8).toString('base64url'), revision));
  await assert.rejects(() => decryptResumeOwner(first, key, 'b'.repeat(64)));
  const bytes = Buffer.from(first.ciphertext, 'base64url');
  bytes[0] ^= 1;
  await assert.rejects(() => decryptResumeOwner({ ...first, ciphertext: bytes.toString('base64url') }, key, revision));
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
  await prepareResume(fixture, prepared, blob, key);
  const snapshot = JSON.parse(await readFile(path.join(prepared, 'resume.json'), 'utf8'));
  assert.deepEqual(snapshot, { revision: snapshot.revision, document });
  const assets = path.join(prepared, 'public', 'resume-assets');
  const envelope = JSON.parse(await readFile(path.join(assets, 'owner.json'), 'utf8'));
  const opened = await decryptResumeOwner(envelope.owner, key, snapshot.revision);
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

test('resume key and envelope require canonical bounded base64url', async () => {
  for (const invalid of ['password', `${key}=`, `${key.slice(0, -1)}d`, ' '.repeat(43)]) {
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
});
