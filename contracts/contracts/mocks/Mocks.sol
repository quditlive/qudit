// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";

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

/// @dev Test-only NFT.
contract MockNFT is ERC721 {
    constructor() ERC721("Mock NFT", "mNFT") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

/// @dev Test-only multi-token.
contract MockMulti is ERC1155 {
    constructor() ERC1155("") {}

    function mint(address to, uint256 id, uint256 amount) external {
        _mint(to, id, amount, "");
    }
}
