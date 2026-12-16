// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title QuditFaucet
/// @notice Drip of testnet ETH so new users can try Qudit on Robinhood Chain Testnet. One drip
///         per address per cooldown, and a global daily cap. Deployed on the testnet only.
contract QuditFaucet is Ownable {
    uint256 public dripAmount;
    uint64 public cooldown;
    uint256 public dailyCap; // total drips allowed per UTC day, caps scripted draining
    mapping(address => uint64) public lastDrip;
    mapping(uint256 => uint256) public dripsOnDay;

    event Dripped(address indexed to, uint256 amount);
    event ParamsSet(uint256 dripAmount, uint64 cooldown, uint256 dailyCap);

    error TooSoon(uint64 nextAt);
    error Empty();
    error DailyCapReached();

    constructor(address initialOwner, uint256 dripAmount_, uint64 cooldown_, uint256 dailyCap_) Ownable(initialOwner) {
        dripAmount = dripAmount_;
        cooldown = cooldown_;
        dailyCap = dailyCap_;
    }

    receive() external payable {}

    function setParams(uint256 dripAmount_, uint64 cooldown_, uint256 dailyCap_) external onlyOwner {
        dripAmount = dripAmount_;
        cooldown = cooldown_;
        dailyCap = dailyCap_;
        emit ParamsSet(dripAmount_, cooldown_, dailyCap_);
    }

    /// @notice Anyone may pay the gas to drip to `to` (useful for brand-new empty wallets).
    function drip(address to) external {
        uint64 next = lastDrip[to] + cooldown;
        if (lastDrip[to] != 0 && block.timestamp < next) revert TooSoon(next);
        uint256 day = block.timestamp / 1 days;
        if (dripsOnDay[day] >= dailyCap) revert DailyCapReached();
        dripsOnDay[day] += 1;
        uint256 amount = dripAmount;
        if (address(this).balance < amount) revert Empty();
        lastDrip[to] = uint64(block.timestamp);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert Empty();
        emit Dripped(to, amount);
    }

    function withdraw(uint256 amount) external onlyOwner {
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert Empty();
    }
}
