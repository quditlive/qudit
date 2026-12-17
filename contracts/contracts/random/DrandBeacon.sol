// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IRandomBeacon} from "./IRandomBeacon.sol";

/// @title DrandBeacon
/// @notice Stores drand rounds after verifying their BLS signature on chain.
///         Network: drand "evmnet" (League of Entropy), scheme bls-bn254-unchained-on-g1:
///           message   = keccak256(uint64 round, big-endian)
///           H(message) on G1 via expand_message_xmd(keccak256) + Shallue–van de Woestijne (RFC 9380),
///                       DST "BLS_SIG_BN254G1_XMD:KECCAK-256_SVDW_RO_NUL_"
///           signature = G1 point (x ‖ y, 64 bytes); public key on G2
///           check       e(sig, −G2) · e(H(m), pk) == 1   (EIP-197 pairing precompile)
///           randomness = sha256(signature)
///         Algorithm follows randa-mu/bls-solidity and kevincharm/bls-bn254 (both MIT), rewritten here.
contract DrandBeacon is IRandomBeacon {
    uint256 internal constant P = 0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47;
    // SVDW constants for y² = x³ + 3 with Z = 1.
    uint256 internal constant C1 = 4; // g(Z)
    uint256 internal constant C2 = 0x183227397098d014dc2822db40c0ac2ecbc0b548b438e5469e10460b6c3e7ea3; // -Z/2
    uint256 internal constant C3 = 0x16789af3a83522eb353c98fc6b36d713d5d8d1cc5dffffffa; // sqrt(-g(Z)·3Z²), sgn0 = 0
    uint256 internal constant C4 = 0x10216f7ba065e00de81ac1e7808072c9dd2b2385cd7b438469602eb24829a9bd; // -4g(Z)/(3Z²)
    uint256 internal constant TWO_256_MOD_P = 0x0e0a77c19a07df2f666ea36f7879462c0a78eb28f5c70b3dd35d438dc58f0d9d;

    // −G2 generator, EIP-197 order (x_imag, x_real, y_imag, y_real).
    uint256 internal constant NG2_X_IM = 11559732032986387107991004021392285783925812861821192530917403151452391805634;
    uint256 internal constant NG2_X_RE = 10857046999023057135944570762232829481370756359578518086990519993285655852781;
    uint256 internal constant NG2_Y_IM = 17805874995975841540914202342111839520379459829704422454583296818431106115052;
    uint256 internal constant NG2_Y_RE = 13392588948715843804641432497768002650278120570034223513918757245338268106653;

    bytes internal constant DST = "BLS_SIG_BN254G1_XMD:KECCAK-256_SVDW_RO_NUL_";

    uint256 public immutable genesisTime;
    uint256 public immutable period;
    // Group public key in EIP-197 order (drand's hex is already x_im ‖ x_re ‖ y_im ‖ y_re).
    uint256 internal immutable PK_X_IM;
    uint256 internal immutable PK_X_RE;
    uint256 internal immutable PK_Y_IM;
    uint256 internal immutable PK_Y_RE;

    mapping(uint64 => bytes32) internal _values;

    event RoundStored(uint64 indexed round, bytes32 value, bytes signature);

    error InvalidSignature();
    error BadSignatureLength();
    error PrecompileFailed();

    constructor(bytes memory publicKey, uint256 genesisTime_, uint256 period_) {
        require(publicKey.length == 128 && period_ > 0, "bad params");
        (PK_X_IM, PK_X_RE, PK_Y_IM, PK_Y_RE) = abi.decode(publicKey, (uint256, uint256, uint256, uint256));
        genesisTime = genesisTime_;
        period = period_;
    }

    /// @inheritdoc IRandomBeacon
    function roundAt(uint256 timestamp) public view returns (uint64) {
        if (timestamp < genesisTime) return 0;
        return uint64((timestamp - genesisTime) / period + 1);
    }

    /// @inheritdoc IRandomBeacon
    function valueOf(uint64 round) external view returns (bytes32) {
        return _values[round];
    }

    /// @notice Unix time at which `round` is published.
    function timeOf(uint64 round) external view returns (uint256) {
        return genesisTime + (uint256(round) - 1) * period;
    }

    /// @inheritdoc IRandomBeacon
    function submit(uint64 round, bytes calldata signature) external returns (bytes32 value) {
        value = _values[round];
        if (value != bytes32(0)) return value;
        if (!verify(round, signature)) revert InvalidSignature();
        value = sha256(signature);
        _values[round] = value;
        emit RoundStored(round, value, signature);
    }

    /// @notice True if `signature` is the group's signature on `round`.
    function verify(uint64 round, bytes calldata signature) public view returns (bool) {
        if (signature.length != 64) revert BadSignatureLength();
        (uint256 sx, uint256 sy) = abi.decode(signature, (uint256, uint256));
        if (sx >= P || sy >= P) return false;
        (uint256 hx, uint256 hy) = hashToPoint(abi.encodePacked(keccak256(abi.encodePacked(round))));
        uint256[12] memory input =
            [sx, sy, NG2_X_IM, NG2_X_RE, NG2_Y_IM, NG2_Y_RE, hx, hy, PK_X_IM, PK_X_RE, PK_Y_IM, PK_Y_RE];
        uint256[1] memory out;
        bool ok;
        assembly ("memory-safe") {
            ok := staticcall(gas(), 0x08, input, 384, out, 32)
        }
        // A point that is not on the curve makes the precompile fail: that is an invalid signature.
        return ok && out[0] == 1;
    }

    // ---------------------------------------------------------------- hash to G1

    function hashToPoint(bytes memory message) public view returns (uint256 x, uint256 y) {
        (uint256 u0, uint256 u1) = hashToField(message);
        (uint256 x0, uint256 y0) = mapToPoint(u0);
        (uint256 x1, uint256 y1) = mapToPoint(u1);
        uint256[4] memory input = [x0, y0, x1, y1];
        uint256[2] memory out;
        bool ok;
        assembly ("memory-safe") {
            ok := staticcall(gas(), 0x06, input, 128, out, 64)
        }
        if (!ok) revert PrecompileFailed();
        return (out[0], out[1]);
    }

    /// @dev hash_to_field with expand_message_xmd(keccak256), 96 bytes -> two 48-byte elements mod p.
    function hashToField(bytes memory message) public pure returns (uint256 u0, uint256 u1) {
        bytes memory dstPrime = abi.encodePacked(DST, uint8(DST.length));
        bytes32 b0 = keccak256(abi.encodePacked(new bytes(136), message, uint16(96), uint8(0), dstPrime));
        bytes32 b1 = keccak256(abi.encodePacked(b0, uint8(1), dstPrime));
        bytes32 b2 = keccak256(abi.encodePacked(b0 ^ b1, uint8(2), dstPrime));
        bytes32 b3 = keccak256(abi.encodePacked(b0 ^ b2, uint8(3), dstPrime));
        // bytes 0..47 = b1 ‖ b2[0..16) ; bytes 48..95 = b2[16..32) ‖ b3
        u0 = _reduce48(uint256(b1) >> 128, (uint256(b1) << 128) | (uint256(b2) >> 128));
        u1 = _reduce48(uint256(b2) & type(uint128).max, uint256(b3));
    }

    /// @dev (hi·2^256 + lo) mod p, for hi < 2^128.
    function _reduce48(uint256 hi, uint256 lo) internal pure returns (uint256) {
        return addmod(mulmod(hi, TWO_256_MOD_P, P), lo % P, P);
    }

    /// @dev Shallue–van de Woestijne map to y² = x³ + 3 (RFC 9380 §6.6.1, straight-line form).
    function mapToPoint(uint256 u) public view returns (uint256 x, uint256 y) {
        uint256 tv1 = mulmod(mulmod(u, u, P), C1, P);
        uint256 tv2 = addmod(1, tv1, P);
        tv1 = addmod(1, P - tv1, P);
        uint256 tv3 = _inv0(mulmod(tv1, tv2, P));
        uint256 tv4 = mulmod(mulmod(mulmod(u, tv1, P), tv3, P), C3, P);
        uint256 x1 = addmod(C2, P - tv4, P);
        uint256 x2 = addmod(C2, tv4, P);
        uint256 t = mulmod(mulmod(tv2, tv2, P), tv3, P);
        uint256 x3 = addmod(mulmod(mulmod(t, t, P), C4, P), 1, P);
        if (_isSquare(_g(x1))) x = x1;
        else if (_isSquare(_g(x2))) x = x2;
        else x = x3;
        y = _modexp(_g(x), (P + 1) / 4);
        if ((u & 1) != (y & 1)) y = P - y;
    }

    function _g(uint256 x) internal pure returns (uint256) {
        return addmod(mulmod(mulmod(x, x, P), x, P), 3, P);
    }

    function _isSquare(uint256 a) internal view returns (bool) {
        return a == 0 || _modexp(a, (P - 1) / 2) == 1;
    }

    function _inv0(uint256 a) internal view returns (uint256) {
        return a == 0 ? 0 : _modexp(a, P - 2);
    }

    function _modexp(uint256 base, uint256 e) internal view returns (uint256 r) {
        bool ok;
        assembly ("memory-safe") {
            let m := mload(0x40)
            mstore(m, 32)
            mstore(add(m, 0x20), 32)
            mstore(add(m, 0x40), 32)
            mstore(add(m, 0x60), base)
            mstore(add(m, 0x80), e)
            mstore(add(m, 0xa0), P)
            ok := staticcall(gas(), 0x05, m, 0xc0, m, 0x20)
            r := mload(m)
        }
        if (!ok) revert PrecompileFailed();
    }
}
