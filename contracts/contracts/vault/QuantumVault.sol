// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {WOTS} from "../pq/WOTS.sol";

interface ISLHDSAVerifier {
    function verify(bytes calldata pk, bytes calldata message, bytes calldata sig) external view returns (bool);
}

/// @title QuantumVault
/// @notice A smart account controlled only by hash-based, post-quantum signatures. No ECDSA key
///         can move its funds; any address may relay a signed execution and pay the gas.
///
///   Everyday path: M-of-N WOTS+ signers. Each signer slot holds a commitment to a one-time
///   WOTS+ key. A signature names the slot's next key, and the slot rotates the moment the
///   signature is accepted, so a revealed key is never accepted twice. 1-of-1 is a plain
///   quantum-safe wallet; 2-of-3 is a post-quantum multisig.
///
///   Break-glass path: an optional SLH-DSA-SHA2-128s (FIPS 205) recovery key. It is stateless,
///   so it can sign many times and needs no bookkeeping, at a higher gas cost. A recovery
///   replaces the signer set after a timelock. During the delay the current signers can cancel
///   it, so a stolen recovery key alone cannot take the vault.
///
///   Contract signatures (ERC-1271): the signers approve a message hash through `execute`
///   (a call to `approveHash`); `isValidSignature` then answers for it. One-time keys are never
///   exposed to third-party verifiers.
contract QuantumVault {
    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    struct Signature {
        uint8 slot; // signer slot, strictly increasing across a batch of signatures
        bytes32 seed; // WOTS+ public seed of the key being used
        bytes32 nextPkHash; // commitment to this slot's next key
        bytes32[67] chains; // WOTS+ signature
    }

    struct PendingRecovery {
        bytes32 configHash; // keccak256(abi.encode(newSigners, newThreshold))
        uint64 eta; // earliest finalize time; 0 = none
    }

    bytes32 internal constant EXEC_TYPE = keccak256("QUDIT_VAULT_EXECUTE_V2");
    bytes32 internal constant SIGNER_TYPE = keccak256("QUDIT_VAULT_SIGNER_V2");
    bytes32 internal constant RECOVERY_TYPE = keccak256("QUDIT_VAULT_RECOVERY_V2");
    bytes4 internal constant ERC1271_MAGIC = 0x1626ba7e;
    uint256 public constant MAX_SIGNERS = 16;

    ISLHDSAVerifier public immutable slhdsa;

    bytes32[] internal _signers; // current one-time key commitment per slot
    uint8 public threshold;
    uint256 public nonce;

    bytes public recoveryKey; // 32-byte SLH-DSA public key, empty = disabled
    uint64 public recoveryDelay;
    uint256 public recoveryNonce;
    PendingRecovery public pendingRecovery;

    mapping(bytes32 => bool) public approvedHashes;

    event Executed(uint256 indexed nonce, bytes32 indexed digest, bool success, bytes returnData);
    event SignerRotated(uint8 indexed slot, uint256 indexed nonce, bytes32 newPkHash);
    event SignersSet(bytes32[] signers, uint8 threshold);
    event RecoveryKeySet(bytes key, uint64 delay);
    event RecoveryStarted(uint256 indexed recoveryNonce, bytes32 configHash, uint64 eta);
    event RecoveryCancelled(bytes32 configHash);
    event RecoveryFinalized(bytes32 configHash);
    event HashApproved(bytes32 indexed hash, bool approved);
    event Received(address indexed from, uint256 amount);

    error BadConfig();
    error BadSignature();
    error NotEnoughSignatures();
    error OnlySelf();
    error NoRecovery();
    error RecoveryPending();
    error TooEarly();
    error CallFailed(uint256 index, bytes reason);

    constructor(
        ISLHDSAVerifier verifier,
        bytes32[] memory signers_,
        uint8 threshold_,
        bytes memory recoveryKey_,
        uint64 recoveryDelay_
    ) {
        slhdsa = verifier;
        _setSigners(signers_, threshold_);
        _setRecovery(recoveryKey_, recoveryDelay_);
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    modifier onlySelf() {
        if (msg.sender != address(this)) revert OnlySelf();
        _;
    }

    // ------------------------------------------------------------------ everyday path

    /// @notice Digest of a batch at a given nonce. Every signer signs `signerDigest` of it.
    function digest(Call[] calldata calls, uint256 atNonce) public view returns (bytes32) {
        return keccak256(abi.encode(EXEC_TYPE, block.chainid, address(this), atNonce, keccak256(abi.encode(calls))));
    }

    /// @notice What signer `slot` signs: the batch digest bound to the slot and its next key.
    function signerDigest(bytes32 batchDigest, uint8 slot, bytes32 nextPkHash) public pure returns (bytes32) {
        return keccak256(abi.encode(SIGNER_TYPE, batchDigest, slot, nextPkHash));
    }

    /// @notice Verify `threshold` WOTS+ signatures, rotate the signing slots, then run `calls`
    ///         atomically. Keys rotate even if the calls revert, so a revealed key is burned.
    function execute(Call[] calldata calls, Signature[] calldata sigs) external returns (bool success) {
        uint256 n = nonce;
        bytes32 d = digest(calls, n);
        if (sigs.length < threshold) revert NotEnoughSignatures();

        uint256 last;
        for (uint256 k = 0; k < sigs.length; ++k) {
            Signature calldata s = sigs[k];
            uint8 slot = s.slot;
            if ((k > 0 && slot <= last) || slot >= _signers.length || s.nextPkHash == bytes32(0)) revert BadSignature();
            last = slot;
            bytes32 sd = signerDigest(d, slot, s.nextPkHash);
            if (WOTS.recoverPkHash(sd, s.seed, s.chains) != _signers[slot]) revert BadSignature();
            _signers[slot] = s.nextPkHash;
            emit SignerRotated(slot, n + 1, s.nextPkHash);
        }
        nonce = n + 1;

        bytes memory ret;
        try this.runCalls(calls) {
            success = true;
        } catch (bytes memory reason) {
            ret = reason;
        }
        emit Executed(n, d, success, ret);
    }

    /// @dev Only callable by the vault itself, from `execute`, so a batch is atomic.
    function runCalls(Call[] calldata calls) external onlySelf {
        for (uint256 i = 0; i < calls.length; ++i) {
            (bool ok, bytes memory r) = calls[i].target.call{value: calls[i].value}(calls[i].data);
            if (!ok) revert CallFailed(i, r);
        }
    }

    // ------------------------------------------------------------------ self-administration

    function setSigners(bytes32[] calldata signers_, uint8 threshold_) external onlySelf {
        if (pendingRecovery.eta != 0) revert RecoveryPending();
        _setSigners(signers_, threshold_);
    }

    function setRecovery(bytes calldata key, uint64 delay) external onlySelf {
        _setRecovery(key, delay);
    }

    function cancelRecovery() external onlySelf {
        bytes32 h = pendingRecovery.configHash;
        if (pendingRecovery.eta == 0) revert NoRecovery();
        delete pendingRecovery;
        emit RecoveryCancelled(h);
    }

    function approveHash(bytes32 hash, bool approved) external onlySelf {
        approvedHashes[hash] = approved;
        emit HashApproved(hash, approved);
    }

    // ------------------------------------------------------------------ break-glass path

    /// @notice The message the recovery key signs to start replacing the signer set.
    function recoveryMessage(bytes32[] calldata newSigners, uint8 newThreshold, uint256 atRecoveryNonce)
        public
        view
        returns (bytes memory)
    {
        return abi.encode(
            RECOVERY_TYPE, block.chainid, address(this), atRecoveryNonce, keccak256(abi.encode(newSigners, newThreshold))
        );
    }

    /// @notice Start a recovery with an SLH-DSA signature. Anyone may relay it.
    function startRecovery(bytes32[] calldata newSigners, uint8 newThreshold, bytes calldata sig) external {
        if (recoveryKey.length == 0) revert NoRecovery();
        if (pendingRecovery.eta != 0) revert RecoveryPending();
        _checkConfig(newSigners, newThreshold);
        uint256 rn = recoveryNonce;
        if (!slhdsa.verify(recoveryKey, recoveryMessage(newSigners, newThreshold, rn), sig)) revert BadSignature();
        recoveryNonce = rn + 1;
        bytes32 h = keccak256(abi.encode(newSigners, newThreshold));
        uint64 eta = uint64(block.timestamp) + recoveryDelay;
        pendingRecovery = PendingRecovery(h, eta);
        emit RecoveryStarted(rn, h, eta);
    }

    /// @notice Anyone can finalize a recovery once its timelock has passed.
    function finalizeRecovery(bytes32[] calldata newSigners, uint8 newThreshold) external {
        PendingRecovery memory p = pendingRecovery;
        if (p.eta == 0) revert NoRecovery();
        if (block.timestamp < p.eta) revert TooEarly();
        if (keccak256(abi.encode(newSigners, newThreshold)) != p.configHash) revert BadConfig();
        delete pendingRecovery;
        _setSigners(newSigners, newThreshold);
        emit RecoveryFinalized(p.configHash);
    }

    // ------------------------------------------------------------------ views

    function signers() external view returns (bytes32[] memory) {
        return _signers;
    }

    /// @notice ERC-1271: valid iff the signers approved `hash` through `execute`.
    function isValidSignature(bytes32 hash, bytes calldata) external view returns (bytes4) {
        return approvedHashes[hash] ? ERC1271_MAGIC : bytes4(0xffffffff);
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 /* ERC-165 */ || id == 0x150b7a02 /* ERC721Receiver */ || id == 0x4e2312e0; /* ERC1155Receiver */
    }

    // Token receiver hooks so the vault can hold NFTs and multi-tokens.
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return this.onERC1155BatchReceived.selector;
    }

    // ------------------------------------------------------------------ internal

    function _checkConfig(bytes32[] memory signers_, uint8 threshold_) internal pure {
        if (signers_.length == 0 || signers_.length > MAX_SIGNERS || threshold_ == 0 || threshold_ > signers_.length) {
            revert BadConfig();
        }
        for (uint256 i = 0; i < signers_.length; ++i) {
            if (signers_[i] == bytes32(0)) revert BadConfig();
        }
    }

    function _setSigners(bytes32[] memory signers_, uint8 threshold_) internal {
        _checkConfig(signers_, threshold_);
        _signers = signers_;
        threshold = threshold_;
        emit SignersSet(signers_, threshold_);
    }

    function _setRecovery(bytes memory key, uint64 delay) internal {
        if (key.length != 0 && (key.length != 32 || delay < 1 hours || delay > 30 days)) revert BadConfig();
        recoveryKey = key;
        recoveryDelay = key.length == 0 ? 0 : delay;
        emit RecoveryKeySet(key, recoveryDelay);
    }
}
