import { test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toBytes, type Hex } from "viem";
import { expandSeed, extract, toeplitzOutputBits, toeplitzRawBitsNeeded } from "./toeplitz.ts";

const SEED = keccak256(toBytes("block-hash-stand-in")) as Hex;
const bytes = (n: number, tag: string) => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 32) out.set(toBytes(keccak256(toBytes(`${tag}:${i}`))).subarray(0, Math.min(32, n - i)), i);
  return out;
};
const bit = (b: Uint8Array, k: number) => (b[k >> 3] >> (7 - (k & 7))) & 1;

/** Straight matrix-vector product, T[i][j] = s[N-1+i-j]. */
function naive(raw: Uint8Array, m: number, seed: Hex) {
  const N = raw.length * 8;
  const s = expandSeed(seed, N + m - 1);
  const out = new Uint8Array(Math.ceil(m / 8));
  for (let i = 0; i < m; i++) {
    let acc = 0;
    for (let j = 0; j < N; j++) acc ^= bit(s, N - 1 + i - j) & bit(raw, j);
    if (acc) out[i >> 3] |= 0x80 >> (i & 7);
  }
  return out;
}

test("matches the textbook Toeplitz matrix-vector product", () => {
  for (const [n, m] of [[1, 1], [3, 7], [17, 64], [40, 129], [64, 200]] as const) {
    const raw = bytes(n, `raw${n}`);
    assert.deepEqual(extract(raw, m, SEED), naive(raw, m, SEED), `${n} bytes -> ${m} bits`);
  }
});

test("linear over GF(2): extract(a xor b) = extract(a) xor extract(b)", () => {
  const a = bytes(500, "a"), b = bytes(500, "b");
  const ab = a.map((x, i) => x ^ b[i]);
  const ea = extract(a, 1000, SEED), eb = extract(b, 1000, SEED), eab = extract(ab, 1000, SEED);
  assert.deepEqual(eab, ea.map((x, i) => x ^ eb[i]));
  assert.ok(extract(new Uint8Array(500), 1000, SEED).every((x) => x === 0));
});

test("deterministic for the same seed, different for another seed", () => {
  const raw = bytes(256, "raw");
  assert.deepEqual(extract(raw, 512, SEED), extract(raw, 512, SEED));
  assert.notDeepEqual(extract(raw, 512, SEED), extract(raw, 512, keccak256(SEED)));
});

test("output length: ceil(outBits/8) bytes with zero padding", () => {
  const raw = bytes(64, "len");
  for (const m of [1, 8, 9, 255, 256, 511]) {
    const out = extract(raw, m, SEED);
    assert.equal(out.length, Math.ceil(m / 8));
    if (m % 8) assert.equal(out[out.length - 1] & (0xff >> (m % 8)), 0);
  }
  assert.throws(() => extract(raw, 513, SEED), /cannot extract/);
  assert.throws(() => extract(raw, 0, SEED));
});

test("output looks balanced on a large input", () => {
  const out = extract(bytes(4096, "big"), 16384, SEED);
  let ones = 0;
  for (let k = 0; k < 16384; k++) ones += bit(out, k);
  assert.ok(Math.abs(ones / 16384 - 0.5) < 0.02, `ones fraction ${ones / 16384}`);
});

test("min-entropy sizing follows the leftover hash lemma", () => {
  assert.equal(toeplitzOutputBits(10_000, 0.5, 64), 5000 - 128);
  assert.equal(toeplitzOutputBits(100, 0.5, 64), 0);
  const need = toeplitzRawBitsNeeded(16384, 0.42, 64);
  assert.ok(toeplitzOutputBits(need, 0.42, 64) >= 16384);
  assert.ok(toeplitzOutputBits(need - 3, 0.42, 64) < 16384);
  assert.throws(() => toeplitzOutputBits(10, 0));
  assert.throws(() => toeplitzOutputBits(10, 1.5));
});
