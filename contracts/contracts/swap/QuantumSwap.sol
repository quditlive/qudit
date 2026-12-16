// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";

/// @title QuantumSwap
/// @notice Peer-to-peer settlement with no bridge, no oracle and no ECDSA-only trust assumption.
///
///   1. Hash-time-locked contracts (HTLC) for cross-chain atomic swaps. The lock is
///      sha256(secret), the hash Bitcoin script and most EVM HTLCs use, so one secret can unlock
///      both legs. The party that knows the secret claims the counter-leg first, revealing it on
///      chain; the other party reuses it before the earlier leg's timelock. Security of the lock
///      itself rests on SHA-256 preimage resistance, which quantum computers do not break.
///   2. An on-chain offer book for same-chain swaps: a maker escrows what they give and states
///      what they want; a taker fills atomically. Fungible-for-fungible offers fill partially.
///
///   Assets: native ETH, ERC-20 (e.g. Robinhood stock tokens, USDG), ERC-721 and ERC-1155.
///   Swaps can be driven from a QuantumVault, so both legs stay under post-quantum keys.
contract QuantumSwap is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Kind {
        ETH,
        ERC20,
        ERC721,
        ERC1155
    }

    struct Asset {
        Kind kind;
        address token; // zero for ETH
        uint256 id; // token id for ERC-721 / ERC-1155
        uint256 amount; // 1 for ERC-721
    }

    struct Lock {
        address sender;
        address recipient;
        bytes32 hashlock; // sha256(secret)
        uint64 timelock; // sender may refund from this time on
        bool claimed;
        bool refunded;
        Asset asset;
    }

    struct Offer {
        address maker;
        address taker; // zero = anyone
        uint64 expiry;
        bool open;
        Asset give; // remaining amount escrowed
        Asset want; // remaining amount wanted
    }

    Lock[] internal _locks;
    Offer[] internal _offers;
    mapping(uint256 => bytes32) public secretOf; // revealed secrets, for the other chain's leg

    event Locked(uint256 indexed lockId, address indexed sender, address indexed recipient, bytes32 hashlock, uint64 timelock, Asset asset);
    event Claimed(uint256 indexed lockId, bytes32 secret);
    event Refunded(uint256 indexed lockId);
    event OfferMade(uint256 indexed offerId, address indexed maker, address taker, uint64 expiry, Asset give, Asset want);
    event OfferFilled(uint256 indexed offerId, address indexed taker, uint256 gaveAmount, uint256 gotAmount);
    event OfferCancelled(uint256 indexed offerId);

    error BadAsset();
    error BadParams();
    error BadValue();
    error NotFound();
    error Expired();
    error TooEarly();
    error WrongSecret();
    error NotAllowed();
    error SameAsset();

    // ------------------------------------------------------------------ HTLC

    function lock(Asset calldata asset, address recipient, bytes32 hashlock, uint64 timelock)
        external
        payable
        nonReentrant
        returns (uint256 lockId)
    {
        if (recipient == address(0) || hashlock == bytes32(0) || timelock <= block.timestamp) revert BadParams();
        _checkAsset(asset);
        _pullIn(asset, msg.value);
        lockId = _locks.length;
        _locks.push(Lock(msg.sender, recipient, hashlock, timelock, false, false, asset));
        emit Locked(lockId, msg.sender, recipient, hashlock, timelock, asset);
    }

    /// @notice Anyone holding the secret can claim; funds always go to the recipient.
    function claim(uint256 lockId, bytes32 secret) external nonReentrant {
        if (lockId >= _locks.length) revert NotFound();
        Lock storage l = _locks[lockId];
        if (l.claimed || l.refunded) revert NotFound();
        if (block.timestamp >= l.timelock) revert Expired();
        if (sha256(abi.encodePacked(secret)) != l.hashlock) revert WrongSecret();
        l.claimed = true;
        secretOf[lockId] = secret;
        _pushOut(l.asset, l.recipient, l.asset.amount);
        emit Claimed(lockId, secret);
    }

    function refund(uint256 lockId) external nonReentrant {
        if (lockId >= _locks.length) revert NotFound();
        Lock storage l = _locks[lockId];
        if (l.claimed || l.refunded) revert NotFound();
        if (block.timestamp < l.timelock) revert TooEarly();
        l.refunded = true;
        _pushOut(l.asset, l.sender, l.asset.amount);
        emit Refunded(lockId);
    }

    // ------------------------------------------------------------------ offer book

    function makeOffer(Asset calldata give, Asset calldata want, address taker, uint64 expiry)
        external
        payable
        nonReentrant
        returns (uint256 offerId)
    {
        if (expiry <= block.timestamp) revert BadParams();
        _checkAsset(give);
        _checkAsset(want);
        if (give.kind == want.kind && give.token == want.token && give.id == want.id) revert SameAsset();
        _pullIn(give, msg.value);
        offerId = _offers.length;
        _offers.push(Offer(msg.sender, taker, expiry, true, give, want));
        emit OfferMade(offerId, msg.sender, taker, expiry, give, want);
    }

    /// @notice Fill an offer. `wantAmount` is how much of the maker's wanted asset the taker
    ///         delivers; it must equal the remainder unless both sides are fungible (ETH/ERC-20),
    ///         in which case the taker receives a pro-rata share of `give`, rounded down.
    function fill(uint256 offerId, uint256 wantAmount) external payable nonReentrant {
        if (offerId >= _offers.length) revert NotFound();
        Offer storage o = _offers[offerId];
        if (!o.open) revert NotFound();
        if (block.timestamp >= o.expiry) revert Expired();
        if (o.taker != address(0) && o.taker != msg.sender) revert NotAllowed();
        if (wantAmount == 0 || wantAmount > o.want.amount) revert BadParams();

        bool partialOk = _fungible(o.give.kind) && _fungible(o.want.kind);
        if (!partialOk && wantAmount != o.want.amount) revert BadParams();
        uint256 giveAmount = wantAmount == o.want.amount ? o.give.amount : (o.give.amount * wantAmount) / o.want.amount;
        if (giveAmount == 0) revert BadParams();

        o.want.amount -= wantAmount;
        o.give.amount -= giveAmount;
        if (o.want.amount == 0) o.open = false;

        Asset memory w = o.want;
        w.amount = wantAmount;
        _transferFrom(w, msg.sender, o.maker, msg.value);
        Asset memory g = o.give;
        _pushOut(g, msg.sender, giveAmount);
        emit OfferFilled(offerId, msg.sender, wantAmount, giveAmount);

        // Return dust of the escrowed asset to the maker once the offer is fully filled.
        if (!o.open && o.give.amount > 0) {
            uint256 dust = o.give.amount;
            o.give.amount = 0;
            _pushOut(g, o.maker, dust);
        }
    }

    function cancelOffer(uint256 offerId) external nonReentrant {
        if (offerId >= _offers.length) revert NotFound();
        Offer storage o = _offers[offerId];
        if (!o.open) revert NotFound();
        if (msg.sender != o.maker && block.timestamp < o.expiry) revert NotAllowed();
        o.open = false;
        uint256 amount = o.give.amount;
        o.give.amount = 0;
        _pushOut(o.give, o.maker, amount);
        emit OfferCancelled(offerId);
    }

    // ------------------------------------------------------------------ views

    function getLock(uint256 lockId) external view returns (Lock memory) {
        return _locks[lockId];
    }

    function getOffer(uint256 offerId) external view returns (Offer memory) {
        return _offers[offerId];
    }

    function lockCount() external view returns (uint256) {
        return _locks.length;
    }

    function offerCount() external view returns (uint256) {
        return _offers.length;
    }

    // ------------------------------------------------------------------ token plumbing

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function _fungible(Kind k) internal pure returns (bool) {
        return k == Kind.ETH || k == Kind.ERC20;
    }

    function _checkAsset(Asset calldata a) internal pure {
        if (a.amount == 0) revert BadAsset();
        if (a.kind == Kind.ETH) {
            if (a.token != address(0) || a.id != 0) revert BadAsset();
        } else {
            if (a.token == address(0)) revert BadAsset();
            if (a.kind == Kind.ERC20 && a.id != 0) revert BadAsset();
            if (a.kind == Kind.ERC721 && a.amount != 1) revert BadAsset();
        }
    }

    function _pullIn(Asset calldata a, uint256 value) internal {
        if (a.kind == Kind.ETH) {
            if (value != a.amount) revert BadValue();
            return;
        }
        if (value != 0) revert BadValue();
        if (a.kind == Kind.ERC20) {
            // Measure what actually arrived so fee-on-transfer tokens cannot drain the escrow.
            uint256 before = IERC20(a.token).balanceOf(address(this));
            IERC20(a.token).safeTransferFrom(msg.sender, address(this), a.amount);
            if (IERC20(a.token).balanceOf(address(this)) - before != a.amount) revert BadAsset();
        } else if (a.kind == Kind.ERC721) {
            IERC721(a.token).transferFrom(msg.sender, address(this), a.id);
        } else {
            IERC1155(a.token).safeTransferFrom(msg.sender, address(this), a.id, a.amount, "");
        }
    }

    /// @dev Taker pays maker directly, without passing through the escrow.
    function _transferFrom(Asset memory a, address from, address to, uint256 value) internal {
        if (a.kind == Kind.ETH) {
            if (value != a.amount) revert BadValue();
            (bool ok,) = to.call{value: a.amount}("");
            if (!ok) revert BadValue();
            return;
        }
        if (value != 0) revert BadValue();
        if (a.kind == Kind.ERC20) IERC20(a.token).safeTransferFrom(from, to, a.amount);
        else if (a.kind == Kind.ERC721) IERC721(a.token).safeTransferFrom(from, to, a.id);
        else IERC1155(a.token).safeTransferFrom(from, to, a.id, a.amount, "");
    }

    function _pushOut(Asset memory a, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (a.kind == Kind.ETH) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert BadValue();
        } else if (a.kind == Kind.ERC20) {
            IERC20(a.token).safeTransfer(to, amount);
        } else if (a.kind == Kind.ERC721) {
            IERC721(a.token).safeTransferFrom(address(this), to, a.id);
        } else {
            IERC1155(a.token).safeTransferFrom(address(this), to, a.id, amount, "");
        }
    }
}
