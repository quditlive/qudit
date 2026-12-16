// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {SLHDSA} from "./SLHDSA.sol";

/// @title Stateless SLH-DSA-SHA2-128s verifier contract (pure mode, empty context).
contract SLHDSAVerifier {
    function verify(bytes calldata pk, bytes calldata message, bytes calldata sig) external view returns (bool) {
        return SLHDSA.verify(pk, message, sig);
    }
}
