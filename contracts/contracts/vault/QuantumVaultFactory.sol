// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {QuantumVault, ISLHDSAVerifier} from "./QuantumVault.sol";

/// @title QuantumVaultFactory
/// @notice Deploys QuantumVaults at deterministic (CREATE2) addresses, so a user can receive
///         funds at their vault address before it exists. All vaults share one SLH-DSA verifier.
contract QuantumVaultFactory {
    ISLHDSAVerifier public immutable slhdsa;

    event VaultCreated(address indexed vault, bytes32 salt, uint8 threshold, uint256 signerCount, bool hasRecovery);

    constructor(ISLHDSAVerifier verifier) {
        slhdsa = verifier;
    }

    function createVault(
        bytes32[] calldata signers,
        uint8 threshold,
        bytes calldata recoveryKey,
        uint64 recoveryDelay,
        bytes32 salt
    ) external returns (address vault) {
        vault = predict(signers, threshold, recoveryKey, recoveryDelay, salt);
        if (vault.code.length > 0) return vault; // same config already deployed: idempotent
        vault = address(new QuantumVault{salt: salt}(slhdsa, signers, threshold, recoveryKey, recoveryDelay));
        emit VaultCreated(vault, salt, threshold, signers.length, recoveryKey.length != 0);
    }

    function predict(
        bytes32[] calldata signers,
        uint8 threshold,
        bytes calldata recoveryKey,
        uint64 recoveryDelay,
        bytes32 salt
    ) public view returns (address) {
        bytes32 initCodeHash = keccak256(
            abi.encodePacked(
                type(QuantumVault).creationCode, abi.encode(slhdsa, signers, threshold, recoveryKey, recoveryDelay)
            )
        );
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initCodeHash)))));
    }
}
