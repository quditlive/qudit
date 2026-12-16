// Lamport one-time signatures over keccak256, matching contracts/vault/Lamport.sol.
// Keys are derived deterministically from a 32-byte master seed and a key index,
// so a vault only needs the seed backed up; key #n signs the vault's n-th execution.
import { concat, encodeAbiParameters, keccak256, toBytes, type Address, type Hex } from "viem";

export type LamportSignature = { sig: Hex[]; other: Hex[] };
export type VaultCall = { target: Address; value: bigint; data: Hex };

const DOMAIN = keccak256(toBytes("QUDIT_LAMPORT_SK_V1"));

function skOf(seed: Hex, index: bigint, i: number, b: number): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "uint16" }, { type: "uint8" }],
      [DOMAIN, seed, index, i, b],
    ),
  );
}

/** Public key: 256 pairs [pk0, pk1]. */
export function publicKey(seed: Hex, index: bigint): [Hex, Hex][] {
  const pk: [Hex, Hex][] = [];
  for (let i = 0; i < 256; i++) pk.push([keccak256(skOf(seed, index, i, 0)), keccak256(skOf(seed, index, i, 1))]);
  return pk;
}

export function pkHashOf(pk: [Hex, Hex][]): Hex {
  return keccak256(concat(pk.flat()));
}

export function pkHash(seed: Hex, index: bigint): Hex {
  return pkHashOf(publicKey(seed, index));
}

function bitAt(digest: Hex, i: number): number {
  return Number((BigInt(digest) >> BigInt(255 - i)) & 1n);
}

/** Sign a 32-byte digest with key #index. Each index must sign exactly one digest. */
export function sign(seed: Hex, index: bigint, digest: Hex): LamportSignature {
  const sig: Hex[] = [];
  const other: Hex[] = [];
  for (let i = 0; i < 256; i++) {
    const bit = bitAt(digest, i);
    sig.push(skOf(seed, index, i, bit));
    other.push(keccak256(skOf(seed, index, i, 1 - bit)));
  }
  return { sig, other };
}

/** Off-chain verification, same algorithm as Lamport.recoverPkHash. */
export function verify(expectedPkHash: Hex, digest: Hex, s: LamportSignature): boolean {
  const parts: Hex[] = [];
  for (let i = 0; i < 256; i++) {
    const revealed = keccak256(s.sig[i]);
    parts.push(...(bitAt(digest, i) === 0 ? [revealed, s.other[i]] : [s.other[i], revealed]));
  }
  return keccak256(concat(parts)).toLowerCase() === expectedPkHash.toLowerCase();
}

const VAULT_DOMAIN = keccak256(toBytes("QUDIT_QUANTUM_VAULT_V1"));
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

/** Same as QuantumVault.digest(calls, nextPkHash, nonce). */
export function vaultDigest(chainId: bigint, vault: Address, nonce: bigint, calls: VaultCall[], nextPkHash: Hex): Hex {
  const callsHash = keccak256(encodeAbiParameters(CALLS_ABI, [calls]));
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "bytes32" }],
      [VAULT_DOMAIN, chainId, vault, nonce, callsHash, nextPkHash],
    ),
  );
}

/** Everything needed for QuantumVault.execute at the vault's current nonce. */
export function signVaultExecution(seed: Hex, chainId: bigint, vault: Address, nonce: bigint, calls: VaultCall[]) {
  const nextPkHash = pkHash(seed, nonce + 1n);
  const digest = vaultDigest(chainId, vault, nonce, calls, nextPkHash);
  const { sig, other } = sign(seed, nonce, digest);
  return { calls, nextPkHash, sig, other, digest };
}
