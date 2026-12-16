// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title SLH-DSA-SHA2-128s verifier (FIPS 205)
/// @notice Verifies "pure" SLH-DSA signatures with an empty context string, i.e. the signed
///         message is M' = 0x00 || 0x00 || M (FIPS 205 Alg. 24/22, ctx = "").
/// @dev Parameter set SLH-DSA-SHA2-128s: n=16, h=63, d=7, h'=9, a=12, k=14, lg_w=4, m=30.
///      All tweakable hashes use SHA-256 (precompile 0x02) as in FIPS 205 §11.2.1 (category 1):
///        F / H / T_l(PK.seed, ADRS, M) = Trunc_16(SHA-256(PK.seed || 0^48 || ADRSc || M))
///        H_msg(R, PK.seed, PK.root, M') = MGF1-SHA-256(R || PK.seed || SHA-256(R || PK.seed || PK.root || M'), 30)
///      ADRSc (22 bytes) = layer(1) || tree(8) || type(1) || keypair(4) || chain/height(4) || hash/index(4).
///      Internally an ADRSc is kept as a 176-bit integer and written with mstore at offset 54 of a
///      hash buffer, so it lands exactly at bytes 64..85 without touching the message bytes after it
///      (bytes 54..63 are part of the zero padding of PK.seed, so the extra zeros are harmless).
///      n-byte values are kept left-aligned in a bytes32 word (low 16 bytes zero).
library SLHDSA {
    uint256 internal constant PK_BYTES = 32;
    uint256 internal constant SIG_BYTES = 7856;

    /// @param pk      PK.seed (16 bytes) || PK.root (16 bytes)
    /// @param message the message M (any length)
    /// @param sig     the 7856-byte signature: R || SIG_FORS || SIG_HT
    /// @return ok     true iff the signature is valid; false for wrong-length pk/sig
    function verify(bytes calldata pk, bytes calldata message, bytes calldata sig) internal view returns (bool ok) {
        if (pk.length != PK_BYTES || sig.length != SIG_BYTES) return false;
        assembly ("memory-safe") {
            // Truncate a SHA-256 of memory[ptr, ptr+len) to its first 16 bytes (left-aligned).
            function hashN(ptr, len) -> r {
                if iszero(staticcall(gas(), 0x02, ptr, len, 0x00, 0x20)) { revert(0, 0) }
                r := and(mload(0x00), 0xffffffffffffffffffffffffffffffff00000000000000000000000000000000)
            }
            // F(PK.seed, ADRS, x): one n-byte input.
            function hF(buf, adrs, x) -> r {
                mstore(add(buf, 54), adrs)
                mstore(add(buf, 86), x)
                r := hashN(buf, 102)
            }
            // H(PK.seed, ADRS, l || r): two n-byte inputs.
            function hH(buf, adrs, l, rt) -> r {
                mstore(add(buf, 54), adrs)
                mstore(add(buf, 86), l)
                mstore(add(buf, 102), rt)
                r := hashN(buf, 118)
            }
            // Climb an authentication path of `height` nodes read from calldata at `authPtr`.
            // `base` is ADRSc with layer/tree/type/keypair set and chain/index zero.
            function authRoot(buf, node, idx, base, authPtr, height) -> r {
                r := node
                for { let j := 0 } lt(j, height) { j := add(j, 1) } {
                    let auth := and(calldataload(add(authPtr, shl(4, j))), 0xffffffffffffffffffffffffffffffff00000000000000000000000000000000)
                    let bit := and(idx, 1)
                    idx := shr(1, idx)
                    let adrs := or(base, or(shl(32, add(j, 1)), idx))
                    switch bit
                    case 0 { r := hH(buf, adrs, r, auth) }
                    default { r := hH(buf, adrs, auth, r) }
                }
            }
            // WOTS+ chain from step `start` to w-1 = 15; `adrs` has chain index set, hash = 0.
            function chain(buf, x, start, adrs) -> r {
                r := x
                for { let k := start } lt(k, 15) { k := add(k, 1) } { r := hF(buf, or(adrs, k), r) }
            }

            let MASK := 0xffffffffffffffffffffffffffffffff00000000000000000000000000000000
            // a: 118-byte buffer for F/H.  b: buffer for T_l (86 + 35*16 = 646 bytes, + slack).
            // p: scratch for H_msg input (50 + |M| bytes). All above the free memory pointer.
            let a := mload(0x40)
            let b := add(a, 0xc0)
            let p := add(b, 0x2c0)
            let seed := and(calldataload(pk.offset), MASK)
            mstore(a, seed)
            mstore(add(a, 0x20), 0)
            mstore(b, seed)
            mstore(add(b, 0x20), 0)

            // ---- H_msg ----
            let R := and(calldataload(sig.offset), MASK)
            mstore(p, R)
            calldatacopy(add(p, 16), pk.offset, 32)
            mstore(add(p, 48), 0) // M' prefix: 0x00 (pure) || 0x00 (|ctx| = 0)
            calldatacopy(add(p, 50), message.offset, message.length)
            // inner = SHA-256(R || PK.seed || PK.root || M'), written over PK.root at p+32
            if iszero(staticcall(gas(), 0x02, p, add(50, message.length), add(p, 32), 0x20)) { revert(0, 0) }
            // MGF1 with a single block (m = 30 <= 32): SHA-256(R || PK.seed || inner || I2OSP(0, 4))
            mstore(add(p, 64), 0)
            if iszero(staticcall(gas(), 0x02, p, 68, 0x00, 0x20)) { revert(0, 0) }
            let digest := mload(0x00)
            // digest bytes: md = [0,21), tree = [21,28) mod 2^54, leaf = [28,30) mod 2^9
            let tree := and(shr(32, digest), 0x3fffffffffffff)
            let leaf := and(shr(16, digest), 0x1ff)

            // ---- FORS (layer 0, keypair = leaf) ----
            let off := add(sig.offset, 16)
            {
                let base := or(shl(104, tree), or(shl(96, 3), shl(64, leaf))) // type FORS_TREE
                for { let i := 0 } lt(i, 14) { i := add(i, 1) } {
                    let idx := or(shl(12, i), and(shr(sub(244, mul(12, i)), digest), 0xfff))
                    let node := hF(a, or(base, idx), and(calldataload(off), MASK))
                    node := authRoot(a, node, idx, base, add(off, 16), 12)
                    mstore(add(b, add(86, shl(4, i))), node)
                    off := add(off, 208)
                }
                mstore(add(b, 54), or(shl(104, tree), or(shl(96, 4), shl(64, leaf)))) // type FORS_ROOTS
            }
            let root := hashN(b, 310) // 86 + 14*16

            // ---- Hypertree: d = 7 layers of WOTS+ (len = 35) + Merkle (h' = 9) ----
            for { let layer := 0 } lt(layer, 7) { layer := add(layer, 1) } {
                let base := or(shl(168, layer), or(shl(104, tree), shl(64, leaf))) // type WOTS_HASH
                let csum := 0
                for { let j := 0 } lt(j, 32) { j := add(j, 1) } {
                    let d := and(shr(sub(252, shl(2, j)), root), 0xf)
                    csum := add(csum, sub(15, d))
                    let x := and(calldataload(add(off, shl(4, j))), MASK)
                    mstore(add(b, add(86, shl(4, j))), chain(a, x, d, or(base, shl(32, j))))
                }
                for { let j := 32 } lt(j, 35) { j := add(j, 1) } {
                    let d := and(shr(sub(8, shl(2, sub(j, 32))), csum), 0xf)
                    let x := and(calldataload(add(off, shl(4, j))), MASK)
                    mstore(add(b, add(86, shl(4, j))), chain(a, x, d, or(base, shl(32, j))))
                }
                mstore(add(b, 54), or(base, shl(96, 1))) // type WOTS_PK
                let wpk := hashN(b, 646) // 86 + 35*16
                root := authRoot(a, wpk, leaf, or(shl(168, layer), or(shl(104, tree), shl(96, 2))), add(off, 560), 9)
                off := add(off, 704)
                leaf := and(tree, 0x1ff)
                tree := shr(9, tree)
            }
            ok := eq(root, and(calldataload(add(pk.offset, 16)), MASK))
        }
    }
}
