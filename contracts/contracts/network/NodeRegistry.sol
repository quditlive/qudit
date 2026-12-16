// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title NodeRegistry
/// @notice Public directory of Qudit node operators: entropy providers, compute solvers and
///         relayers. Operators stake ETH, publish what hardware they reach (e.g. which IBM
///         backends) and send heartbeats, so requesters can see who is live before they pay.
///
///   Stake is withdrawable after an unbonding delay. The owner (later a DAO) can slash a node
///   that provably misbehaved; the slashed amount goes to whoever was harmed.
///   Registration is permissionless. Whether the randomness oracle accepts a node as an entropy
///   provider is a separate allowlist on the oracle itself.
contract NodeRegistry is Ownable, ReentrancyGuard {
    uint8 public constant ROLE_ENTROPY = 1;
    uint8 public constant ROLE_SOLVER = 2;
    uint8 public constant ROLE_RELAYER = 4;

    struct Node {
        uint8 roles;
        uint64 registeredAt;
        uint64 lastHeartbeat;
        uint64 unbondingAt; // 0 = not unbonding
        uint256 stake;
        string metadata; // JSON: { name, backends: [...], contact, version }
    }

    uint256 public minStake;
    uint64 public unbondingDelay;
    address[] internal _operators;
    mapping(address => Node) internal _nodes;

    event Registered(address indexed operator, uint8 roles, uint256 stake, string metadata);
    event Updated(address indexed operator, uint8 roles, string metadata);
    event Staked(address indexed operator, uint256 amount, uint256 total);
    event Heartbeat(address indexed operator, uint64 at, bytes32 status);
    event UnbondingStarted(address indexed operator, uint64 withdrawableAt);
    event Withdrawn(address indexed operator, uint256 amount);
    event Slashed(address indexed operator, uint256 amount, address indexed to, string reason);
    event ParamsSet(uint256 minStake, uint64 unbondingDelay);

    error BadParams();
    error NotRegistered();
    error AlreadyRegistered();
    error Unbonding();
    error TooEarly();

    constructor(address initialOwner, uint256 minStake_, uint64 unbondingDelay_) Ownable(initialOwner) {
        _setParams(minStake_, unbondingDelay_);
    }

    function setParams(uint256 minStake_, uint64 unbondingDelay_) external onlyOwner {
        _setParams(minStake_, unbondingDelay_);
    }

    function register(uint8 roles, string calldata metadata) external payable {
        Node storage n = _nodes[msg.sender];
        if (n.registeredAt != 0) revert AlreadyRegistered();
        if (roles == 0 || roles > 7 || msg.value < minStake) revert BadParams();
        n.roles = roles;
        n.registeredAt = uint64(block.timestamp);
        n.lastHeartbeat = uint64(block.timestamp);
        n.stake = msg.value;
        n.metadata = metadata;
        _operators.push(msg.sender);
        emit Registered(msg.sender, roles, msg.value, metadata);
    }

    /// @notice Replace roles and metadata; also counts as a heartbeat. Nodes use this to publish
    ///         live backend status (queue, calibration) on chain.
    function update(uint8 roles, string calldata metadata) external {
        Node storage n = _registered(msg.sender);
        if (roles == 0 || roles > 7) revert BadParams();
        n.roles = roles;
        n.metadata = metadata;
        n.lastHeartbeat = uint64(block.timestamp);
        emit Updated(msg.sender, roles, metadata);
        emit Heartbeat(msg.sender, uint64(block.timestamp), keccak256(bytes(metadata)));
    }

    function addStake() external payable {
        Node storage n = _registered(msg.sender);
        if (n.unbondingAt != 0) revert Unbonding();
        n.stake += msg.value;
        emit Staked(msg.sender, msg.value, n.stake);
    }

    /// @param status Free-form status word, e.g. keccak256 of the node's status JSON.
    function heartbeat(bytes32 status) external {
        Node storage n = _registered(msg.sender);
        n.lastHeartbeat = uint64(block.timestamp);
        emit Heartbeat(msg.sender, uint64(block.timestamp), status);
    }

    function startUnbonding() external {
        Node storage n = _registered(msg.sender);
        if (n.unbondingAt != 0) revert Unbonding();
        n.unbondingAt = uint64(block.timestamp) + unbondingDelay;
        emit UnbondingStarted(msg.sender, n.unbondingAt);
    }

    /// @notice Withdraw the full stake after unbonding. The node stays listed with zero stake.
    function withdraw() external nonReentrant {
        Node storage n = _registered(msg.sender);
        if (n.unbondingAt == 0 || block.timestamp < n.unbondingAt) revert TooEarly();
        uint256 amount = n.stake;
        n.stake = 0;
        n.unbondingAt = 0;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert BadParams();
        emit Withdrawn(msg.sender, amount);
    }

    function slash(address operator, uint256 amount, address to, string calldata reason) external onlyOwner nonReentrant {
        Node storage n = _registered(operator);
        if (amount > n.stake || to == address(0)) revert BadParams();
        n.stake -= amount;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert BadParams();
        emit Slashed(operator, amount, to, reason);
    }

    // ------------------------------------------------------------------ views

    function getNode(address operator) external view returns (Node memory) {
        return _nodes[operator];
    }

    function operatorCount() external view returns (uint256) {
        return _operators.length;
    }

    function operators(uint256 offset, uint256 limit) external view returns (address[] memory out) {
        uint256 len = _operators.length;
        if (offset >= len) return out;
        uint256 end = offset + limit > len ? len : offset + limit;
        out = new address[](end - offset);
        for (uint256 i = offset; i < end; ++i) out[i - offset] = _operators[i];
    }

    function _registered(address operator) internal view returns (Node storage n) {
        n = _nodes[operator];
        if (n.registeredAt == 0) revert NotRegistered();
    }

    function _setParams(uint256 minStake_, uint64 unbondingDelay_) internal {
        if (unbondingDelay_ > 60 days) revert BadParams();
        minStake = minStake_;
        unbondingDelay = unbondingDelay_;
        emit ParamsSet(minStake_, unbondingDelay_);
    }
}
