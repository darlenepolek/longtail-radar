import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base58Decode, base58Encode, isValidSolanaAddress } from './solana.js';

test('base58 roundtrip preserves bytes', () => {
  const addr = '8Hg5yhRpLAuV4aYvJ6sj73PJjA2x7DTzu2at765EgAV6';
  const bytes = base58Decode(addr);
  assert.equal(bytes.length, 32);
  assert.equal(base58Encode(bytes), addr);
});

test('base58 handles leading ones (zero bytes)', () => {
  const addr = '11111111111111111111111111111111';
  assert.equal(base58Encode(base58Decode(addr)), addr);
});

test('address validation', () => {
  assert.equal(isValidSolanaAddress('8Hg5yhRpLAuV4aYvJ6sj73PJjA2x7DTzu2at765EgAV6'), true);
  assert.equal(isValidSolanaAddress('not an address'), false);
  assert.equal(isValidSolanaAddress(''), false);
});
