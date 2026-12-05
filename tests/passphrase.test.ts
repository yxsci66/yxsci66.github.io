import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidPassphrase } from '../src/lib/passphrase.ts';

test('passphrases accept 8 to 256 Unicode characters with internal spaces', () => {
  for (const value of ['Eight#42', '这句话正好有八字', '字'.repeat(256), '🦉'.repeat(8), 'two words 42']) {
    assert.equal(isValidPassphrase(value), true);
  }
  for (const value of ['Seven#7', '🦉'.repeat(7), '字'.repeat(257), undefined]) {
    assert.equal(isValidPassphrase(value), false);
  }
});

test('passphrases reject surrounding whitespace and control characters without altering the value', () => {
  for (const value of [' passphrase', 'passphrase ', 'pass\nphrase', 'pass\u007fphrase', 'pass\u0085phrase', 'pass\ud800phrase']) {
    assert.equal(isValidPassphrase(value), false);
  }
});
