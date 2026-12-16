// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev Test-only token (6 decimals, like USDG).
contract MockUSD is ERC20 {
    constructor() ERC20("Mock USD", "mUSD") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

interface IOracleLike {
    function requestRandomness(bytes32 userSeed, uint32 callbackGasLimit) external payable returns (uint256);
}

/// @dev Test-only consumer: stores what the oracle delivers.
contract MockConsumer {
    address public immutable oracle;
    uint256 public lastId;
    uint256 public lastRandomness;
    bool public shouldRevert;

    constructor(address oracle_) {
        oracle = oracle_;
    }

    function setShouldRevert(bool v) external {
        shouldRevert = v;
    }

    function ask(bytes32 seed) external payable returns (uint256) {
        return IOracleLike(oracle).requestRandomness{value: msg.value}(seed, 200_000);
    }

    function onQuantumRandom(uint256 requestId, uint256 randomness) external {
        require(msg.sender == oracle, "only oracle");
        require(!shouldRevert, "boom");
        lastId = requestId;
        lastRandomness = randomness;
    }
}
