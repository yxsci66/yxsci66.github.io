import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptResumeOwner, decryptResumeOwner } from '../src/lib/resume-crypto.ts';

const key = Buffer.alloc(32, 7).toString('base64url');
const revision = 'a'.repeat(64);
const phone = '+86 100 0000 0000';
const owner = { name: '示例本名', phone };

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
