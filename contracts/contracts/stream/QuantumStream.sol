// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title QuantumStream
/// @notice Pay-per-second streams of ETH or any ERC-20 (USDG, stock tokens). The sender escrows
///         the total up front; the recipient withdraws what has accrued at any time; the sender
///         can cancel, which pays out the accrued part and refunds the rest. An optional cliff
///         holds back everything until a given time. Designed to be driven from a QuantumVault,
///         e.g. paying a solver or a salary from post-quantum custody.
contract QuantumStream is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Stream {
        address sender;
        address recipient;
        address token; // zero = ETH
        uint128 deposit;
        uint128 withdrawn;
        uint64 start;
        uint64 cliff;
        uint64 end;
        bool cancelled;
    }

    Stream[] internal _streams;

    event StreamCreated(uint256 indexed streamId, address indexed sender, address indexed recipient, address token, uint256 deposit, uint64 start, uint64 cliff, uint64 end);
    event Withdrawn(uint256 indexed streamId, address indexed to, uint256 amount);
    event Cancelled(uint256 indexed streamId, uint256 toRecipient, uint256 toSender);

    error BadParams();
    error BadValue();
    error NotAllowed();

    function create(address recipient, address token, uint128 deposit, uint64 start, uint64 cliff, uint64 end)
        external
        payable
        nonReentrant
        returns (uint256 streamId)
    {
        if (recipient == address(0) || deposit == 0 || end <= start || cliff < start || cliff > end || end <= block.timestamp) {
            revert BadParams();
        }
        if (token == address(0)) {
            if (msg.value != deposit) revert BadValue();
        } else {
            if (msg.value != 0) revert BadValue();
            uint256 before = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransferFrom(msg.sender, address(this), deposit);
            if (IERC20(token).balanceOf(address(this)) - before != deposit) revert BadValue();
        }
        streamId = _streams.length;
        _streams.push(Stream(msg.sender, recipient, token, deposit, 0, start, cliff, end, false));
        emit StreamCreated(streamId, msg.sender, recipient, token, deposit, start, cliff, end);
    }

    /// @notice Amount streamed so far (withdrawn or not).
    function streamed(uint256 streamId) public view returns (uint256) {
        Stream storage s = _streams[streamId];
        if (s.cancelled) return s.withdrawn;
        uint256 t = block.timestamp;
        if (t < s.cliff) return 0;
        if (t >= s.end) return s.deposit;
        return (uint256(s.deposit) * (t - s.start)) / (s.end - s.start);
    }

    function withdrawable(uint256 streamId) public view returns (uint256) {
        return streamed(streamId) - _streams[streamId].withdrawn;
    }

    function withdraw(uint256 streamId) external nonReentrant {
        Stream storage s = _streams[streamId];
        if (msg.sender != s.recipient) revert NotAllowed();
        uint256 amount = withdrawable(streamId);
        if (amount == 0) revert BadParams();
        s.withdrawn += uint128(amount);
        _push(s.token, s.recipient, amount);
        emit Withdrawn(streamId, s.recipient, amount);
    }

    function cancel(uint256 streamId) external nonReentrant {
        Stream storage s = _streams[streamId];
        if (msg.sender != s.sender && msg.sender != s.recipient) revert NotAllowed();
        if (s.cancelled) revert BadParams();
        uint256 owed = streamed(streamId) - s.withdrawn;
        uint256 refund = s.deposit - streamed(streamId);
        s.withdrawn += uint128(owed);
        s.cancelled = true;
        _push(s.token, s.recipient, owed);
        _push(s.token, s.sender, refund);
        emit Cancelled(streamId, owed, refund);
    }

    function getStream(uint256 streamId) external view returns (Stream memory) {
        return _streams[streamId];
    }

    function streamCount() external view returns (uint256) {
        return _streams.length;
    }

    function _push(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (token == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert BadValue();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
