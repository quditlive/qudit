// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title WOTS+ one-time signatures over keccak256 (n = 32 bytes, w = 16)
/// @notice A 256-bit digest is written as 64 base-16 digits, followed by a 3-digit checksum
///         (sum of 15 - d_i, at most 960 < 16^3), giving LEN = 67 hash chains of length 15.
///
///         Chain step (tweakable, so every hash call in every key is domain separated):
///             F(seed, i, j, x) = keccak256(seed || uint256(i << 8 | j) || x)
///         where seed is the key's public seed, i the chain index and j the step index.
///         The signer reveals x_i = F^{d_i}(sk_i); the verifier completes each chain to step 15
///         and compresses the chain ends:
///             pkHash = keccak256(seed || end_0 || end_1 || ... || end_66)
///
/// @dev Security relies on second-preimage resistance of keccak256 only, which survives
///      quantum attackers (Grover: ~2^128 work). A key MUST sign exactly one digest: two
///      signatures from the same key over different digests let an attacker forge.
///      Signature size 67 * 32 = 2144 bytes (Lamport: 16384 bytes).
library WOTS {
    uint256 internal constant LEN = 67;
    uint256 internal constant W_MAX = 15;

    /// @notice Recompute the public key commitment implied by a signature on `digest`.
    /// @param seed The key's public seed (part of the public key).
    /// @param sig  The 67 revealed chain values.
    function recoverPkHash(bytes32 digest, bytes32 seed, bytes32[67] calldata sig) internal pure returns (bytes32 pk) {
        assembly ("memory-safe") {
            // Layout: [scratch: seed | tweak | x] (96 bytes) followed by [seed | end_0..end_66].
            let buf := mload(0x40)
            let ends := add(buf, 96)
            mstore(0x40, add(ends, add(32, mul(67, 32))))
            mstore(buf, seed)
            mstore(ends, seed)

            let d := digest
            let csum := 0
            for { let i := 0 } lt(i, 67) { i := add(i, 1) } {
                let digit
                switch lt(i, 64)
                case 1 {
                    digit := and(shr(sub(252, mul(i, 4)), d), 0xf)
                    csum := add(csum, sub(15, digit))
                }
                default {
                    // checksum digits, most significant first: i = 64, 65, 66
                    digit := and(shr(mul(sub(66, i), 4), csum), 0xf)
                }
                let x := calldataload(add(sig, mul(i, 32)))
                for { let j := digit } lt(j, 15) { j := add(j, 1) } {
                    mstore(add(buf, 32), or(shl(8, i), j))
                    mstore(add(buf, 64), x)
                    x := keccak256(buf, 96)
                }
                mstore(add(ends, add(32, mul(i, 32))), x)
            }
            pk := keccak256(ends, add(32, mul(67, 32)))
        }
    }
}
