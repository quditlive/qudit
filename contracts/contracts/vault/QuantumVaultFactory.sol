// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {QuantumVault} from "./QuantumVault.sol";

/// @title QuantumVaultFactory
/// @notice Deploys QuantumVaults at deterministic addresses, so a user can receive funds
///         at their vault address before it exists.
contract QuantumVaultFactory {
    event VaultCreated(address indexed vault, bytes32 indexed initialPkHash, bytes32 salt);

    function createVault(bytes32 initialPkHash, bytes32 salt) external returns (address vault) {
        vault = predict(initialPkHash, salt);
        if (vault.code.length > 0) return vault; // already deployed, same key: idempotent
        vault = address(new QuantumVault{salt: salt}(initialPkHash));
        emit VaultCreated(vault, initialPkHash, salt);
    }

    function predict(bytes32 initialPkHash, bytes32 salt) public view returns (address) {
        bytes32 initCodeHash = keccak256(abi.encodePacked(type(QuantumVault).creationCode, abi.encode(initialPkHash)));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initCodeHash)))));
    }
}
