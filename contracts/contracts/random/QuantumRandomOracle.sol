// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

interface IQuantumRandomConsumer {
    function onQuantumRandom(uint256 requestId, uint256 randomness) external;
}

/// @title QuantumRandomOracle
/// @notice Randomness sourced from quantum measurements, delivered on chain.
///
/// Why providers cannot pick favourable numbers:
///   1. A provider measures a batch of entropy values off chain (QPU shots or a QRNG) and
///      commits a Merkle root of them BEFORE any request is assigned to that batch.
///   2. Each request is assigned the next unused slot of the oldest open batch at request time.
///   3. Fulfilment reveals the committed value plus a Merkle proof. The final randomness also
///      mixes in the requester's seed and the request id.
///   A provider can only withhold. A request left unfulfilled past `timeout` is refunded and the
///   provider's batch bond is slashed to the requester.
///
/// What is NOT proven on chain: that the committed values really came from quantum hardware.
/// Each batch carries a `source` tag and a `proofURI` (e.g. a QPU job id with raw counts) that
/// anyone can audit off chain.
contract QuantumRandomOracle is Ownable, ReentrancyGuard {
    enum Source {
        QPU, // measured on real quantum hardware
        QRNG // hardware quantum random number generator
    }

    struct Batch {
        address provider;
        bytes32 root;
        uint32 size;
        uint32 used;
        Source source;
        uint96 bond; // remaining slashable bond
        uint96 bondPerSlot;
        string proofURI;
    }

    struct Request {
        address requester;
        uint64 requestedAt;
        uint32 batchId;
        uint32 slot;
        uint32 callbackGasLimit;
        uint96 fee;
        bytes32 userSeed;
        uint256 randomness; // 0 until fulfilled
        bool settled; // fulfilled or refunded
    }

    uint96 public fee;
    uint64 public timeout;
    uint96 public minBondPerSlot;
    uint32 public constant MAX_CALLBACK_GAS = 2_000_000;

    mapping(address => bool) public isProvider;
    Batch[] internal _batches;
    uint256 public nextOpenBatch; // index of the oldest batch that may still have free slots
    Request[] internal _requests;
    mapping(address => uint256) public balances; // pull payments

    event ProviderSet(address indexed provider, bool allowed);
    event ParamsSet(uint96 fee, uint64 timeout, uint96 minBondPerSlot);
    event BatchCommitted(uint256 indexed batchId, address indexed provider, bytes32 root, uint32 size, Source source, string proofURI);
    event RandomnessRequested(uint256 indexed requestId, address indexed requester, uint256 indexed batchId, uint32 slot, bytes32 userSeed);
    event RandomnessFulfilled(uint256 indexed requestId, uint256 randomness, bytes32 entropy, Source source);
    event CallbackFailed(uint256 indexed requestId, bytes reason);
    event RequestRefunded(uint256 indexed requestId, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);

    error NotProvider();
    error NoEntropyAvailable();
    error InsufficientFee();
    error BadBatch();
    error BadBond();
    error UnknownRequest();
    error AlreadySettled();
    error InvalidProof();
    error NotExpired();
    error GasLimitTooHigh();
    error TransferFailed();

    constructor(address initialOwner, uint96 initialFee, uint64 initialTimeout, uint96 initialMinBondPerSlot)
        Ownable(initialOwner)
    {
        fee = initialFee;
        timeout = initialTimeout;
        minBondPerSlot = initialMinBondPerSlot;
        emit ParamsSet(initialFee, initialTimeout, initialMinBondPerSlot);
    }

    // ---------------------------------------------------------------- admin

    function setProvider(address provider, bool allowed) external onlyOwner {
        isProvider[provider] = allowed;
        emit ProviderSet(provider, allowed);
    }

    function setParams(uint96 newFee, uint64 newTimeout, uint96 newMinBondPerSlot) external onlyOwner {
        fee = newFee;
        timeout = newTimeout;
        minBondPerSlot = newMinBondPerSlot;
        emit ParamsSet(newFee, newTimeout, newMinBondPerSlot);
    }

    // ---------------------------------------------------------------- providers

    /// @notice Commit a Merkle root of `size` entropy values. Leaves are
    ///         keccak256(bytes.concat(keccak256(abi.encode(slot, entropy)))).
    ///         msg.value is the bond, at least minBondPerSlot * size.
    function commitBatch(bytes32 root, uint32 size, Source source, string calldata proofURI)
        external
        payable
        returns (uint256 batchId)
    {
        if (!isProvider[msg.sender]) revert NotProvider();
        if (root == bytes32(0) || size == 0) revert BadBatch();
        uint256 perSlot = msg.value / size;
        if (perSlot < minBondPerSlot || msg.value > type(uint96).max) revert BadBond();

        batchId = _batches.length;
        _batches.push(
            Batch({
                provider: msg.sender,
                root: root,
                size: size,
                used: 0,
                source: source,
                bond: uint96(msg.value),
                bondPerSlot: uint96(perSlot),
                proofURI: proofURI
            })
        );
        emit BatchCommitted(batchId, msg.sender, root, size, source, proofURI);
    }

    /// @notice Reveal the committed entropy for a request.
    function fulfill(uint256 requestId, bytes32 entropy, bytes32[] calldata proof) external nonReentrant {
        if (requestId >= _requests.length) revert UnknownRequest();
        Request storage r = _requests[requestId];
        if (r.settled) revert AlreadySettled();
        Batch storage b = _batches[r.batchId];
        if (msg.sender != b.provider) revert NotProvider();

        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(uint256(r.slot), entropy))));
        if (!MerkleProof.verifyCalldata(proof, b.root, leaf)) revert InvalidProof();

        uint256 randomness = uint256(keccak256(abi.encode(entropy, r.userSeed, requestId, block.chainid, address(this))));
        if (randomness == 0) randomness = 1; // 0 is reserved for "pending"
        r.randomness = randomness;
        r.settled = true;

        // Release this slot's share of the bond back to the provider, plus the fee.
        uint96 release = b.bondPerSlot <= b.bond ? b.bondPerSlot : b.bond;
        b.bond -= release;
        balances[b.provider] += uint256(r.fee) + release;

        emit RandomnessFulfilled(requestId, randomness, entropy, b.source);

        if (r.requester.code.length > 0 && r.callbackGasLimit > 0) {
            try IQuantumRandomConsumer(r.requester).onQuantumRandom{gas: r.callbackGasLimit}(requestId, randomness) {}
            catch (bytes memory reason) {
                emit CallbackFailed(requestId, reason);
            }
        }
    }

    // ---------------------------------------------------------------- consumers

    /// @notice Request one 256-bit random value. Contracts receive it via onQuantumRandom;
    ///         anyone can also read it with `randomnessOf` once fulfilled.
    /// @param userSeed Extra entropy from the requester, mixed into the final value.
    /// @param callbackGasLimit Gas for the callback; 0 disables it.
    function requestRandomness(bytes32 userSeed, uint32 callbackGasLimit) external payable returns (uint256 requestId) {
        if (msg.value < fee) revert InsufficientFee();
        if (callbackGasLimit > MAX_CALLBACK_GAS) revert GasLimitTooHigh();

        (uint256 batchId, uint32 slot) = _takeSlot();
        requestId = _requests.length;
        _requests.push(
            Request({
                requester: msg.sender,
                requestedAt: uint64(block.timestamp),
                batchId: uint32(batchId),
                slot: slot,
                callbackGasLimit: callbackGasLimit,
                fee: uint96(msg.value),
                userSeed: userSeed,
                randomness: 0,
                settled: false
            })
        );
        emit RandomnessRequested(requestId, msg.sender, batchId, slot, userSeed);
    }

    /// @notice If a request is not fulfilled within `timeout`, the requester gets the fee back
    ///         plus the slot's share of the provider's bond.
    function refundExpired(uint256 requestId) external nonReentrant {
        if (requestId >= _requests.length) revert UnknownRequest();
        Request storage r = _requests[requestId];
        if (r.settled) revert AlreadySettled();
        if (block.timestamp < uint256(r.requestedAt) + timeout) revert NotExpired();
        r.settled = true;

        Batch storage b = _batches[r.batchId];
        uint96 slash = b.bondPerSlot <= b.bond ? b.bondPerSlot : b.bond;
        b.bond -= slash;
        uint256 amount = uint256(r.fee) + slash;
        balances[r.requester] += amount;
        emit RequestRefunded(requestId, amount);
    }

    function withdraw() external nonReentrant {
        uint256 amount = balances[msg.sender];
        balances[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(msg.sender, amount);
    }

    // ---------------------------------------------------------------- views

    function randomnessOf(uint256 requestId) external view returns (uint256) {
        return _requests[requestId].randomness;
    }

    function getRequest(uint256 requestId) external view returns (Request memory) {
        return _requests[requestId];
    }

    function getBatch(uint256 batchId) external view returns (Batch memory) {
        return _batches[batchId];
    }

    function requestCount() external view returns (uint256) {
        return _requests.length;
    }

    function batchCount() external view returns (uint256) {
        return _batches.length;
    }

    /// @notice Free slots across all open batches.
    function availableSlots() external view returns (uint256 n) {
        for (uint256 i = nextOpenBatch; i < _batches.length; ++i) {
            n += _batches[i].size - _batches[i].used;
        }
    }

    // ---------------------------------------------------------------- internal

    function _takeSlot() internal returns (uint256 batchId, uint32 slot) {
        uint256 i = nextOpenBatch;
        uint256 len = _batches.length;
        while (i < len && _batches[i].used >= _batches[i].size) ++i;
        if (i >= len) revert NoEntropyAvailable();
        nextOpenBatch = i;
        Batch storage b = _batches[i];
        slot = b.used;
        b.used = slot + 1;
        batchId = i;
    }
}
