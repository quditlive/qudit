// Toeplitz-hashing randomness extractor (a 2-universal hash family; strong seeded extractor by the
// leftover hash lemma). The seed is public (e.g. a block hash) and expanded to N+m-1 bits with keccak256.
//
//   out[i] = XOR_j T[i][j] · x[j],   T[i][j] = s[N - 1 + i - j]   (i < m, j < N)
//
// Bit conventions: input and output are packed MSB-first (bit k of the stream = byte k>>3, mask 0x80 >> (k&7)).
// Every bit of `rawBits` is used. Output is ceil(outBits/8) bytes; unused trailing bits are zero.
import { concat, keccak256, toBytes, toHex, type Hex } from "viem";

/** Expand a public seed into `nBits` pseudo-random bits: keccak256(seed ‖ uint32 counter) blocks. */
export function expandSeed(seed: Hex, nBits: number): Uint8Array {
  const bytes = new Uint8Array(Math.ceil(nBits / 8));
  for (let ctr = 0, off = 0; off < bytes.length; ctr++, off += 32) {
    const block = toBytes(keccak256(concat([seed, toHex(ctr, { size: 4 })])));
    bytes.set(block.subarray(0, Math.min(32, bytes.length - off)), off);
  }
  return bytes;
}

const bitAt = (b: Uint8Array, k: number) => (b[k >> 3] >> (7 - (k & 7))) & 1;

function popcount32(x: number) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Pack a 0/1 array into 32-bit words, bit k -> word k>>5, bit position k&31 (LSB first inside the word). */
function packWords(get: (k: number) => number, nBits: number): Uint32Array {
  const w = new Uint32Array(Math.ceil(nBits / 32) + 1);
  for (let k = 0; k < nBits; k++) if (get(k)) w[k >> 5] |= 1 << (k & 31);
  return w;
}

/**
 * Extract `outBits` nearly uniform bits from `rawBits` (packed bytes) with a Toeplitz matrix built from `seed`.
 * Linear over GF(2): extract(a ⊕ b) = extract(a) ⊕ extract(b) for the same seed.
 */
export function extract(rawBits: Uint8Array, outBits: number, seed: Hex): Uint8Array {
  const N = rawBits.length * 8;
  const m = outBits;
  if (!Number.isInteger(m) || m < 1) throw new Error("outBits must be a positive integer");
  if (m > N) throw new Error(`cannot extract ${m} bits from ${N} raw bits`);
  const s = expandSeed(seed, N + m - 1);
  // out[i] = Σ_k s[i + k] · x[N - 1 - k]  (substituting j = N-1-k): a sliding window over s against reversed x.
  const xr = packWords((k) => bitAt(rawBits, N - 1 - k), N);
  const words = Math.ceil(N / 32);
  // 32 bit-shifted copies of s so every window s[i .. i+N) starts on a word boundary.
  const sBits = N + m - 1;
  const base = packWords((k) => bitAt(s, k), sBits + 32);
  const shifted: Uint32Array[] = [];
  for (let r = 0; r < 32; r++) {
    const w = new Uint32Array(base.length);
    for (let i = 0; i < base.length - 1; i++) w[i] = r === 0 ? base[i] : ((base[i] >>> r) | (base[i + 1] << (32 - r))) >>> 0;
    shifted.push(w);
  }
  // xr is zero past bit N, so the window tail never contributes.
  const out = new Uint8Array(Math.ceil(m / 8));
  for (let i = 0; i < m; i++) {
    const w = shifted[i & 31];
    const o = i >> 5;
    let acc = 0;
    for (let k = 0; k < words; k++) acc ^= w[o + k] & xr[k];
    if (popcount32(acc) & 1) out[i >> 3] |= 0x80 >> (i & 7);
  }
  return out;
}

/**
 * Output length allowed by the leftover hash lemma: m = floor(n·h) − 2·securityBits,
 * where h is the (estimated) min-entropy per raw bit and the output is 2^-securityBits close to uniform.
 */
export function toeplitzOutputBits(rawBits: number, minEntropyPerBit: number, securityBits = 64): number {
  if (!(minEntropyPerBit > 0 && minEntropyPerBit <= 1)) throw new Error("minEntropyPerBit must be in (0, 1]");
  return Math.max(0, Math.floor(rawBits * minEntropyPerBit) - 2 * securityBits);
}

/** Smallest raw-bit count that yields `outBits` at the given min-entropy rate (inverse of toeplitzOutputBits). */
export function toeplitzRawBitsNeeded(outBits: number, minEntropyPerBit: number, securityBits = 64): number {
  if (!(minEntropyPerBit > 0 && minEntropyPerBit <= 1)) throw new Error("minEntropyPerBit must be in (0, 1]");
  return Math.ceil((outBits + 2 * securityBits) / minEntropyPerBit);
}
