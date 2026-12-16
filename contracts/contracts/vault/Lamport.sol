// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Lamport one-time signatures over keccak256
/// @notice A Lamport public key is 256 pairs of 32-byte hashes: pk[i][b] = keccak256(sk[i][b]).
///         Only its commitment is stored on chain:
///             pkHash = keccak256(pk[0][0] || pk[0][1] || pk[1][0] || ... || pk[255][1])
///         To sign a 256-bit digest, the signer reveals sk[i][bit_i] for every bit (MSB first),
///         and also supplies the unrevealed half pk[i][1 - bit_i] so the verifier can rebuild
///         the full public key and compare it with the commitment.
/// @dev Security rests only on the preimage resistance of keccak256, which is believed to hold
///      against quantum adversaries (Grover gives at most a square-root speedup).
///      A key MUST sign exactly one digest. Callers are responsible for rotating keys.
library Lamport {
    uint256 internal constant BITS = 256;

    /// @return h the public key commitment implied by (digest, sig, other)
    function recoverPkHash(bytes32 digest, bytes32[256] calldata sig, bytes32[256] calldata other)
        internal
        pure
        returns (bytes32 h)
    {
        bytes memory buf = new bytes(BITS * 64);
        uint256 d = uint256(digest);
        for (uint256 i = 0; i < BITS; ++i) {
            uint256 bit = (d >> (255 - i)) & 1;
            bytes32 revealed = keccak256(abi.encodePacked(sig[i]));
            bytes32 o = other[i];
            (bytes32 a, bytes32 b) = bit == 0 ? (revealed, o) : (o, revealed);
            assembly ("memory-safe") {
                let p := add(add(buf, 32), mul(i, 64))
                mstore(p, a)
                mstore(add(p, 32), b)
            }
        }
        h = keccak256(buf);
    }
}
