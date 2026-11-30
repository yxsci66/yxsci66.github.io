import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptResumePhone, decryptResumePhone } from '../src/lib/resume-crypto.ts';

const key = Buffer.alloc(32, 7).toString('base64url');
const revision = 'a'.repeat(64);
const phone = '+86 100 0000 0000';

test('resume phone uses authenticated encryption with a fresh IV and revision binding', async () => {
  const first = await encryptResumePhone(`  ${phone}  `, key, revision);
  const second = await encryptResumePhone(phone, key, revision);
  assert.equal(JSON.stringify(first).includes(phone), false);
  assert.notEqual(first.iv, second.iv);
  assert.equal(await decryptResumePhone(first, key, revision), phone);
  await assert.rejects(() => decryptResumePhone(first, Buffer.alloc(32, 8).toString('base64url'), revision));
  await assert.rejects(() => decryptResumePhone(first, key, 'b'.repeat(64)));
  const bytes = Buffer.from(first.ciphertext, 'base64url');
  bytes[0] ^= 1;
  await assert.rejects(() => decryptResumePhone({ ...first, ciphertext: bytes.toString('base64url') }, key, revision));
});

test('resume key and envelope require canonical bounded base64url', async () => {
  for (const invalid of ['password', `${key}=`, `${key.slice(0, -1)}d`, ' '.repeat(43)]) {
    await assert.rejects(() => encryptResumePhone(phone, invalid, revision));
  }
  await assert.rejects(() => encryptResumePhone(phone, key, 'not-a-revision'));
  for (const invalid of ['', '   ', 'one\ntwo', 'x'.repeat(129)]) {
    await assert.rejects(() => encryptResumePhone(invalid, key, revision));
  }
  const envelope = await encryptResumePhone(phone, key, revision);
  await assert.rejects(() => decryptResumePhone({ ...envelope, iv: `${envelope.iv}=` }, key, revision));
  await assert.rejects(() => decryptResumePhone({ ...envelope, ciphertext: 'A'.repeat(1000) }, key, revision));
  await assert.rejects(() => decryptResumePhone({ ...envelope, version: 2 } as never, key, revision));
});
