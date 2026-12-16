// SLH-DSA-SHA2-128s (FIPS 205) helpers on top of @noble/post-quantum, matching
// contracts/pq/SLHDSA.sol byte-for-byte: "pure" mode with an empty context string,
// i.e. the signed message is M' = 0x00 || 0x00 || M.
//
// Sizes: public key 32 bytes (PK.seed || PK.root), secret key 64 bytes
// (SK.seed || SK.prf || PK.seed || PK.root), signature 7856 bytes.
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import { bytesToHex, concat, hexToBytes, sha256, size, toBytes, type Hex } from "viem";

export type SlhKeyPair = { publicKey: Hex; secretKey: Hex };

export const SLH_PK_BYTES = 32;
export const SLH_SK_BYTES = 64;
export const SLH_SIG_BYTES = 7856;

const KEYGEN_DOMAIN = toBytes("QUDIT_SLHDSA_SHA2_128S_KEYGEN_V1");

/**
 * Deterministic key generation from a 32-byte master seed.
 *
 * The 48-byte FIPS 205 keygen seed (SK.seed || SK.prf || PK.seed, 16 bytes each) is
 *   sha256(DOMAIN || seed || 0x00) || sha256(DOMAIN || seed || 0x01)[0:16]
 * with DOMAIN = utf8("QUDIT_SLHDSA_SHA2_128S_KEYGEN_V1"). The same seed always gives the same keys.
 */
export function keygenFromSeed(seed: Hex): SlhKeyPair {
  if (size(seed) !== 32) throw new Error("seed must be 32 bytes");
  const s = hexToBytes(seed);
  const block = (i: number) => hexToBytes(sha256(concat([KEYGEN_DOMAIN, s, new Uint8Array([i])])));
  const kgSeed = concat([block(0), block(1).subarray(0, 16)]);
  const { publicKey, secretKey } = slh_dsa_sha2_128s.keygen(kgSeed);
  kgSeed.fill(0);
  return { publicKey: bytesToHex(publicKey), secretKey: bytesToHex(secretKey) };
}

/**
 * Sign `message` (pure mode, empty context). By default uses noble's hedged signing
 * (fresh 16-byte randomness per signature, FIPS 205 default); pass `{ deterministic: true }`
 * for the deterministic variant (opt_rand = PK.seed). Both verify the same way on-chain.
 */
export function sign(secretKey: Hex, message: Hex, opts: { deterministic?: boolean } = {}): Hex {
  const sig = slh_dsa_sha2_128s.sign(hexToBytes(message), hexToBytes(secretKey), {
    extraEntropy: opts.deterministic ? false : undefined,
  });
  return bytesToHex(sig);
}

/** Off-chain verification; same result as SLHDSA.verify on-chain. Wrong lengths return false. */
export function verify(publicKey: Hex, message: Hex, signature: Hex): boolean {
  if (size(publicKey) !== SLH_PK_BYTES || size(signature) !== SLH_SIG_BYTES) return false;
  try {
    return slh_dsa_sha2_128s.verify(hexToBytes(signature), hexToBytes(message), hexToBytes(publicKey));
  } catch {
    return false;
  }
}

/** Public key (32 bytes) contained in a 64-byte secret key. */
export function publicKeyOf(secretKey: Hex): Hex {
  return bytesToHex(slh_dsa_sha2_128s.getPublicKey(hexToBytes(secretKey)));
}
