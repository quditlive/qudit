// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

interface IQuantumRandomOracle {
    function fee() external view returns (uint96);
    function requestRandomness(bytes32 userSeed, uint32 callbackGasLimit) external payable returns (uint256);
}

/// @title QuditInterference
/// @notice Reference consumer of the QuantumRandomOracle: an open-edition NFT whose artwork is an
///         interference pattern drawn fully on chain from one quantum random word. Minting pays
///         the oracle fee; the token is "unobserved" until the oracle delivers, then its pattern
///         is fixed forever. Nobody, including the minter and the oracle operator, can choose it.
contract QuditInterference is ERC721 {
    using Strings for uint256;

    IQuantumRandomOracle public immutable oracle;
    uint32 public constant CALLBACK_GAS = 120_000;

    uint256 public totalSupply;
    mapping(uint256 => uint256) public randomnessOf; // tokenId => randomness (0 = unobserved)
    mapping(uint256 => uint256) public requestOf; // tokenId => oracle request id
    mapping(uint256 => uint256) internal _tokenOfRequest; // requestId + 1 => tokenId + 1

    event Observed(uint256 indexed tokenId, uint256 randomness);

    error BadValue();
    error OnlyOracle();

    constructor(IQuantumRandomOracle oracle_) ERC721("Qudit Interference", "QINT") {
        oracle = oracle_;
    }

    function mintPrice() public view returns (uint256) {
        return oracle.fee();
    }

    function mint() external payable returns (uint256 tokenId) {
        uint256 price = mintPrice();
        if (msg.value != price) revert BadValue();
        tokenId = totalSupply++;
        _safeMint(msg.sender, tokenId);
        uint256 req = oracle.requestRandomness{value: price}(keccak256(abi.encode(msg.sender, tokenId)), CALLBACK_GAS);
        requestOf[tokenId] = req;
        _tokenOfRequest[req + 1] = tokenId + 1;
    }

    function onQuantumRandom(uint256 requestId, uint256 randomness) external {
        if (msg.sender != address(oracle)) revert OnlyOracle();
        uint256 t = _tokenOfRequest[requestId + 1];
        if (t == 0) return;
        randomnessOf[t - 1] = randomness;
        emit Observed(t - 1, randomness);
    }

    // ------------------------------------------------------------------ artwork

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        uint256 r = randomnessOf[tokenId];
        string memory svg = r == 0 ? _unobserved() : _pattern(r);
        string memory state = r == 0 ? "unobserved" : "observed";
        bytes memory json = abi.encodePacked(
            '{"name":"Qudit Interference #', tokenId.toString(),
            '","description":"An interference pattern drawn on chain from quantum randomness delivered by the Qudit QuantumRandomOracle on Robinhood Chain.",',
            '"attributes":[{"trait_type":"state","value":"', state, '"},{"trait_type":"sources","value":', (r == 0 ? 0 : _sources(r)).toString(),
            '}],"image":"data:image/svg+xml;base64,', Base64.encode(bytes(svg)), '"}'
        );
        return string(abi.encodePacked("data:application/json;base64,", Base64.encode(json)));
    }

    function _sources(uint256 r) internal pure returns (uint256) {
        return 2 + (r % 3); // 2..4 wave sources
    }

    function _unobserved() internal pure returns (string memory) {
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#07090d"/><circle cx="200" cy="200" r="90" fill="none" stroke="#8892a6" stroke-dasharray="4 6"/><text x="200" y="205" fill="#8892a6" font-family="monospace" font-size="14" text-anchor="middle">unobserved</text></svg>';
    }

    /// @dev Concentric rings around 2-4 sources; overlapping translucent rings form the fringes.
    function _pattern(uint256 r) internal pure returns (string memory) {
        uint256 n = _sources(r);
        uint256 hue = (r >> 8) % 360;
        bytes memory out = abi.encodePacked(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#07090d"/><g fill="none" stroke-width="1.6">'
        );
        for (uint256 s = 0; s < n; ++s) {
            uint256 w = uint256(keccak256(abi.encode(r, s)));
            uint256 cx = 60 + (w % 280);
            uint256 cy = 60 + ((w >> 16) % 280);
            uint256 step = 9 + ((w >> 32) % 14);
            uint256 h = (hue + s * (40 + (w >> 48) % 100)) % 360;
            for (uint256 k = 1; k * step < 300; ++k) {
                out = abi.encodePacked(
                    out,
                    '<circle cx="', cx.toString(), '" cy="', cy.toString(), '" r="', (k * step).toString(),
                    '" stroke="hsl(', h.toString(), ',80%,65%)" stroke-opacity="0.', (k % 2 == 0 ? "55" : "25"), '"/>'
                );
            }
        }
        return string(abi.encodePacked(out, "</g></svg>"));
    }
}
