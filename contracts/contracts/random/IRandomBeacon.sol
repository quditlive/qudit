// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice A public randomness beacon whose rounds are verified on chain before they are stored.
interface IRandomBeacon {
    /// @notice The round that is current at `timestamp` (published at or before it).
    function roundAt(uint256 timestamp) external view returns (uint64);

    /// @notice Verified randomness of `round`, or zero if it has not been submitted yet.
    function valueOf(uint64 round) external view returns (bytes32);

    /// @notice Verify `signature` for `round` and store its randomness. Reverts on a bad signature.
    function submit(uint64 round, bytes calldata signature) external returns (bytes32 value);
}
