// WOTS+ one-time signatures over keccak256 (n = 32, w = 16, 67 chains), matching
// contracts/pq/WOTS.sol, plus the QuantumVault v2 digests.
//
// Keys are derived from a 32-byte slot seed and a key index, so a signer only backs up the
// seed. Key #k of a slot signs that slot's k-th approval; the vault stores the commitment of
// the slot's current key, and every accepted signature rotates the slot to key #k+1.
import { concat, encodeAbiParameters, keccak256, toBytes, toHex, type Address, type Hex } from "viem";

export const LEN = 67;
const W = 16;

export type VaultCall = { target: Address; value: bigint; data: Hex };
export type WotsSignature = { seed: Hex; chains: Hex[] };
export type VaultSignature = { slot: number; seed: Hex; nextPkHash: Hex; chains: Hex[] };

const SK_DOMAIN = keccak256(toBytes("QUDIT_WOTS_SK_V1"));
const SEED_DOMAIN = keccak256(toBytes("QUDIT_WOTS_PUBSEED_V1"));

const u256 = (x: bigint) => x.toString(16).padStart(64, "0");

function skOf(master: Hex, index: bigint, i: number): Hex {
  return keccak256(`0x${SK_DOMAIN.slice(2)}${master.slice(2)}${u256(index)}${u256(BigInt(i))}`);
}

/** Public seed of key #index (part of the public key, revealed with each signature). */
export function pubSeed(master: Hex, index: bigint): Hex {
  return keccak256(`0x${SEED_DOMAIN.slice(2)}${master.slice(2)}${u256(index)}`);
}

/** One chain step: keccak256(seed || uint256(i << 8 | j) || x). */
function step(seed: Hex, i: number, j: number, x: Hex): Hex {
  return keccak256(`0x${seed.slice(2)}${u256(BigInt((i << 8) | j))}${x.slice(2)}`);
}

function chain(seed: Hex, i: number, from: number, to: number, x: Hex): Hex {
  for (let j = from; j < to; j++) x = step(seed, i, j, x);
  return x;
}

/** The 67 base-16 digits signed for a digest: 64 message digits + 3 checksum digits. */
export function digits(digest: Hex): number[] {
  const hex = digest.slice(2).padStart(64, "0");
  const d = [...hex].map((c) => parseInt(c, 16));
  const csum = d.reduce((s, x) => s + (W - 1 - x), 0);
  d.push((csum >> 8) & 0xf, (csum >> 4) & 0xf, csum & 0xf);
  return d;
}

function compress(seed: Hex, ends: Hex[]): Hex {
  return keccak256(concat([seed, ...ends]));
}

/** Commitment stored on chain for key #index. */
export function pkHash(master: Hex, index: bigint): Hex {
  const seed = pubSeed(master, index);
  const ends: Hex[] = [];
  for (let i = 0; i < LEN; i++) ends.push(chain(seed, i, 0, W - 1, skOf(master, index, i)));
  return compress(seed, ends);
}

/** Sign a 32-byte digest with key #index. Each index must sign exactly one digest. */
export function sign(master: Hex, index: bigint, digest: Hex): WotsSignature {
  const seed = pubSeed(master, index);
  const d = digits(digest);
  return { seed, chains: d.map((di, i) => chain(seed, i, 0, di, skOf(master, index, i))) };
}

/** Same algorithm as WOTS.recoverPkHash. */
export function recoverPkHash(digest: Hex, s: WotsSignature): Hex {
  const d = digits(digest);
  return compress(s.seed, d.map((di, i) => chain(s.seed, i, di, W - 1, s.chains[i])));
}

export function verify(expectedPkHash: Hex, digest: Hex, s: WotsSignature): boolean {
  return recoverPkHash(digest, s).toLowerCase() === expectedPkHash.toLowerCase();
}

/** Find which key index of `master` the vault currently expects, searching forward. */
export function findKeyIndex(master: Hex, current: Hex, start = 0n, max = 512n): bigint | null {
  for (let k = start; k < start + max; k++) if (pkHash(master, k).toLowerCase() === current.toLowerCase()) return k;
  return null;
}

/** A fresh random 32-byte seed (browser or Node). */
export function randomSeed(): Hex {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return toHex(b);
}

// ---------------------------------------------------------------- QuantumVault v2 digests

const EXEC_TYPE = keccak256(toBytes("QUDIT_VAULT_EXECUTE_V2"));
const SIGNER_TYPE = keccak256(toBytes("QUDIT_VAULT_SIGNER_V2"));
const RECOVERY_TYPE = keccak256(toBytes("QUDIT_VAULT_RECOVERY_V2"));

const CALLS_ABI = [
  {
    type: "tuple[]",
    components: [
      { name: "target", type: "address" },
      { name: "value", type: "uint256" },
      { name: "data", type: "bytes" },
    ],
  },
] as const;

/** QuantumVault.digest(calls, nonce). */
export function vaultDigest(chainId: bigint, vault: Address, nonce: bigint, calls: VaultCall[]): Hex {
  const callsHash = keccak256(encodeAbiParameters(CALLS_ABI, [calls]));
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }],
      [EXEC_TYPE, chainId, vault, nonce, callsHash],
    ),
  );
}

/** QuantumVault.signerDigest(batchDigest, slot, nextPkHash). */
export function signerDigest(batchDigest: Hex, slot: number, nextPkHash: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint8" }, { type: "bytes32" }],
      [SIGNER_TYPE, batchDigest, slot, nextPkHash],
    ),
  );
}

/** One signer's approval of a batch: uses key #keyIndex of the slot and commits key #keyIndex+1. */
export function signApproval(master: Hex, keyIndex: bigint, slot: number, batchDigest: Hex): VaultSignature {
  const nextPkHash = pkHash(master, keyIndex + 1n);
  const s = sign(master, keyIndex, signerDigest(batchDigest, slot, nextPkHash));
  return { slot, seed: s.seed, nextPkHash, chains: s.chains };
}

/** abi.encode(newSigners, newThreshold) hashed, as QuantumVault stores for a pending recovery. */
export function recoveryConfigHash(newSigners: Hex[], threshold: number): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32[]" }, { type: "uint8" }], [newSigners, threshold]));
}

/** QuantumVault.recoveryMessage(newSigners, newThreshold, recoveryNonce): what the SLH-DSA key signs. */
export function recoveryMessage(chainId: bigint, vault: Address, recoveryNonce: bigint, newSigners: Hex[], threshold: number): Hex {
  return encodeAbiParameters(
    [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }],
    [RECOVERY_TYPE, chainId, vault, recoveryNonce, recoveryConfigHash(newSigners, threshold)],
  );
}
