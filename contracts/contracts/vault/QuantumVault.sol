// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Lamport} from "./Lamport.sol";

/// @title QuantumVault
/// @notice A smart account whose only authority is a Lamport (hash-based, post-quantum) key.
///         No ECDSA key can move its funds. Anyone may relay a signed execution and pay the gas,
///         so a normal wallet is only used as a gas payer.
/// @dev Every successful signature check rotates the key to `nextPkHash` and bumps the nonce,
///      even when the requested calls revert. This guarantees a revealed key is never accepted
///      again. Clients must never sign a different message with a key whose signature has been
///      broadcast; re-broadcast the same signed message instead.
contract QuantumVault {
    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    /// @notice Commitment to the current Lamport public key.
    bytes32 public pkHash;
    /// @notice Number of signatures consumed so far. Also the index of the current key.
    uint256 public nonce;

    event Executed(uint256 indexed nonce, bytes32 indexed digest, bool success, bytes returnData);
    event KeyRotated(uint256 indexed nonce, bytes32 newPkHash);
    event Received(address indexed from, uint256 amount);

    error ZeroKey();
    error BadSignature();
    error OnlySelf();
    error CallFailed(uint256 index, bytes reason);

    constructor(bytes32 initialPkHash) {
        if (initialPkHash == bytes32(0)) revert ZeroKey();
        pkHash = initialPkHash;
        emit KeyRotated(0, initialPkHash);
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    /// @notice The digest that must be Lamport-signed to execute `calls` at `atNonce`.
    function digest(Call[] calldata calls, bytes32 nextPkHash, uint256 atNonce) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("QUDIT_QUANTUM_VAULT_V1"),
                block.chainid,
                address(this),
                atNonce,
                keccak256(abi.encode(calls)),
                nextPkHash
            )
        );
    }

    /// @notice Verify a Lamport signature, rotate the key, then run `calls` atomically.
    /// @param calls Batch to run. Either all succeed or all are rolled back.
    /// @param nextPkHash Commitment to the key that will authorize the next execution.
    /// @param sig Revealed secret halves, one per digest bit (MSB first).
    /// @param other Unrevealed public halves, one per digest bit.
    /// @return success Whether the batch ran without reverting.
    function execute(
        Call[] calldata calls,
        bytes32 nextPkHash,
        bytes32[256] calldata sig,
        bytes32[256] calldata other
    ) external returns (bool success) {
        if (nextPkHash == bytes32(0)) revert ZeroKey();
        uint256 n = nonce;
        bytes32 d = digest(calls, nextPkHash, n);
        if (Lamport.recoverPkHash(d, sig, other) != pkHash) revert BadSignature();

        // Effects first: the revealed key is burned regardless of what the calls do.
        pkHash = nextPkHash;
        nonce = n + 1;
        emit KeyRotated(n + 1, nextPkHash);

        bytes memory ret;
        try this.runCalls(calls) {
            success = true;
        } catch (bytes memory reason) {
            ret = reason;
        }
        emit Executed(n, d, success, ret);
    }

    /// @dev Only callable by the vault itself, from `execute`, so a batch is atomic.
    function runCalls(Call[] calldata calls) external {
        if (msg.sender != address(this)) revert OnlySelf();
        for (uint256 i = 0; i < calls.length; ++i) {
            (bool ok, bytes memory r) = calls[i].target.call{value: calls[i].value}(calls[i].data);
            if (!ok) revert CallFailed(i, r);
        }
    }

    // Token receiver hooks so the vault can hold NFTs.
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
}
