// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {IRandomBeacon} from "./IRandomBeacon.sol";

interface IQuantumRandomConsumer {
    function onQuantumRandom(uint256 requestId, uint256 randomness) external;
}

/// @title QuantumRandomOracle (v2, multi-source)
/// @notice Randomness that no single party can predict or steer: each request combines committed
///         entropy from up to `maxSources` independent quantum providers with a public randomness
///         beacon round (drand) that is verified on chain and did not exist when the request was made.
///
/// How it holds up:
///   1. Providers measure entropy off chain and commit a Merkle root of a batch BEFORE any request
///      can use it, with a bond per slot. For "ibm-xeb" batches the full sample transcript is
///      published as `evidence` in the same transaction, so anyone can recompute the XEB score and
///      the committed values (see shared/evidence.ts).
///   2. A request takes the next committed slot from up to `maxSources` different providers and
///      fixes a beacon round in the future.
///   3. randomness = keccak256(beacon, entropies, userSeed, requestId, chainid, this).
///      The result is unpredictable if the beacon is honest OR any one provider is honest.
///   4. A provider can only withhold. After `timeout` the request is finalised with the providers
///      that revealed; each missing provider's slot bond is slashed to the requester. If nobody
///      revealed, or the beacon round never arrived, the requester is refunded.
///
/// Not proven on chain: that a provider's values came from quantum hardware rather than a
/// classical source. The evidence shows how the values were derived; it cannot show where the
/// samples were measured. The beacon and the multi-provider mix remove the need to trust that.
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

    struct Draw {
        uint32 batchId;
        uint32 slot;
        bool revealed;
        bytes32 entropy;
    }

    struct Request {
        address requester;
        uint64 requestedAt;
        uint64 beaconRound;
        uint32 callbackGasLimit;
        uint8 sources;
        uint8 revealed;
        uint96 fee;
        bytes32 userSeed;
        uint256 randomness; // 0 until fulfilled
        bool settled; // fulfilled or refunded
    }

    IRandomBeacon public immutable beacon;

    uint96 public fee;
    uint64 public timeout;
    uint96 public minBondPerSlot;
    uint8 public maxSources;
    uint32 public constant MAX_CALLBACK_GAS = 2_000_000;
    uint8 public constant MAX_SOURCES_LIMIT = 8;

    Batch[] internal _batches;
    Request[] internal _requests;
    mapping(uint256 => Draw[]) internal _draws;
    mapping(address => uint256[]) internal _providerBatches;
    mapping(address => uint256) internal _providerCursor; // index into _providerBatches of the oldest open batch
    address[] internal _active; // providers with free slots
    mapping(address => uint256) internal _activeIndex; // 1-based position in _active, 0 = not active
    uint256 internal _rr; // round-robin start when more providers are active than maxSources
    mapping(address => uint256) public balances; // pull payments

    event ParamsSet(uint96 fee, uint64 timeout, uint96 minBondPerSlot, uint8 maxSources);
    event BatchCommitted(uint256 indexed batchId, address indexed provider, bytes32 root, uint32 size, Source source, string proofURI);
    event BatchEvidence(uint256 indexed batchId, bytes evidence);
    event RandomnessRequested(uint256 indexed requestId, address indexed requester, uint64 beaconRound, uint8 sources, bytes32 userSeed);
    event DrawAssigned(uint256 indexed requestId, uint8 index, uint256 indexed batchId, uint32 slot, address indexed provider);
    event EntropyRevealed(uint256 indexed requestId, uint8 index, bytes32 entropy);
    event RandomnessFulfilled(uint256 indexed requestId, uint256 randomness, bytes32 beaconValue, uint8 revealed, uint8 sources);
    event ProviderSlashed(uint256 indexed requestId, address indexed provider, uint256 amount);
    event CallbackFailed(uint256 indexed requestId, bytes reason);
    event RequestRefunded(uint256 indexed requestId, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);

    error NoEntropyAvailable();
    error InsufficientFee();
    error BadBatch();
    error BadBond();
    error BadParams();
    error UnknownRequest();
    error AlreadySettled();
    error AlreadyRevealed();
    error InvalidProof();
    error NotReady();
    error GasLimitTooHigh();
    error TransferFailed();

    constructor(
        address initialOwner,
        IRandomBeacon beacon_,
        uint96 initialFee,
        uint64 initialTimeout,
        uint96 initialMinBondPerSlot,
        uint8 initialMaxSources
    ) Ownable(initialOwner) {
        beacon = beacon_;
        _setParams(initialFee, initialTimeout, initialMinBondPerSlot, initialMaxSources);
    }

    // ---------------------------------------------------------------- admin

    function setParams(uint96 newFee, uint64 newTimeout, uint96 newMinBondPerSlot, uint8 newMaxSources) external onlyOwner {
        _setParams(newFee, newTimeout, newMinBondPerSlot, newMaxSources);
    }

    function _setParams(uint96 newFee, uint64 newTimeout, uint96 newMinBondPerSlot, uint8 newMaxSources) internal {
        if (newMaxSources == 0 || newMaxSources > MAX_SOURCES_LIMIT || newTimeout < 60) revert BadParams();
        fee = newFee;
        timeout = newTimeout;
        minBondPerSlot = newMinBondPerSlot;
        maxSources = newMaxSources;
        emit ParamsSet(newFee, newTimeout, newMinBondPerSlot, newMaxSources);
    }

    // ---------------------------------------------------------------- providers

    /// @notice Commit a Merkle root of `size` entropy values. Anyone can be a provider.
    ///         Leaves are keccak256(bytes.concat(keccak256(abi.encode(slot, entropy)))).
    ///         msg.value is the bond, at least minBondPerSlot * size.
    /// @param evidence Optional audit data published in the event log (not stored), e.g. the
    ///        encoded XEB transcript with every sample.
    function commitBatch(bytes32 root, uint32 size, Source source, string calldata proofURI, bytes calldata evidence)
        external
        payable
        returns (uint256 batchId)
    {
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
        _providerBatches[msg.sender].push(batchId);
        if (_activeIndex[msg.sender] == 0) {
            _active.push(msg.sender);
            _activeIndex[msg.sender] = _active.length;
        }
        emit BatchCommitted(batchId, msg.sender, root, size, source, proofURI);
        if (evidence.length > 0) emit BatchEvidence(batchId, evidence);
    }

    /// @notice Reveal the committed entropy of draw `index` of a request. Anyone holding the value
    ///         and its proof may call. Finalises the request once every draw is revealed and the
    ///         beacon round is on chain.
    /// @param beaconSignature If non-empty and the request's beacon round is not stored yet, it is
    ///        submitted to the beacon first (saves a separate transaction).
    function fulfill(uint256 requestId, uint8 index, bytes32 entropy, bytes32[] calldata proof, bytes calldata beaconSignature)
        external
        nonReentrant
    {
        Request storage r = _request(requestId);
        if (r.settled) revert AlreadySettled();
        Draw storage d = _draws[requestId][index];
        if (d.revealed) revert AlreadyRevealed();
        Batch storage b = _batches[d.batchId];

        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(uint256(d.slot), entropy))));
        if (!MerkleProof.verifyCalldata(proof, b.root, leaf)) revert InvalidProof();
        d.revealed = true;
        d.entropy = entropy;
        r.revealed += 1;

        // The slot's bond goes back to the provider as soon as it reveals.
        uint96 release = b.bondPerSlot <= b.bond ? b.bondPerSlot : b.bond;
        b.bond -= release;
        balances[b.provider] += release;
        emit EntropyRevealed(requestId, index, entropy);

        if (beaconSignature.length > 0 && beacon.valueOf(r.beaconRound) == bytes32(0)) {
            beacon.submit(r.beaconRound, beaconSignature);
        }
        if (r.revealed == r.sources && beacon.valueOf(r.beaconRound) != bytes32(0)) _finalize(requestId, r);
    }

    /// @notice Finalise a request: immediately once every draw is revealed and the beacon round is
    ///         stored, or after `timeout` with whatever was revealed (missing providers are slashed).
    function finalize(uint256 requestId) external nonReentrant {
        Request storage r = _request(requestId);
        if (r.settled) revert AlreadySettled();
        bool expired = block.timestamp >= uint256(r.requestedAt) + timeout;
        bool beaconReady = beacon.valueOf(r.beaconRound) != bytes32(0);
        if (beaconReady && r.revealed == r.sources) return _finalize(requestId, r);
        if (!expired) revert NotReady();
        if (!beaconReady || r.revealed == 0) return _refund(requestId, r);
        _finalize(requestId, r);
    }

    // ---------------------------------------------------------------- consumers

    /// @notice Request one 256-bit random value. Contracts receive it via onQuantumRandom;
    ///         anyone can also read it with `randomnessOf` once fulfilled.
    /// @param userSeed Extra entropy from the requester, mixed into the final value.
    /// @param callbackGasLimit Gas for the callback; 0 disables it.
    function requestRandomness(bytes32 userSeed, uint32 callbackGasLimit) external payable returns (uint256 requestId) {
        if (msg.value < fee) revert InsufficientFee();
        if (callbackGasLimit > MAX_CALLBACK_GAS) revert GasLimitTooHigh();
        uint256 n = _active.length;
        if (n == 0) revert NoEntropyAvailable();

        requestId = _requests.length;
        uint8 k = n < maxSources ? uint8(n) : maxSources;
        // Choose providers before taking slots: taking the last slot of a provider removes it from _active.
        address[] memory chosen = new address[](k);
        uint256 start = n > k ? _rr % n : 0;
        for (uint256 i = 0; i < k; ++i) chosen[i] = _active[(start + i) % n];
        if (n > k) _rr = start + k;

        Draw[] storage draws = _draws[requestId];
        for (uint8 i = 0; i < k; ++i) {
            (uint256 batchId, uint32 slot) = _takeSlot(chosen[i]);
            draws.push(Draw({batchId: uint32(batchId), slot: slot, revealed: false, entropy: bytes32(0)}));
            emit DrawAssigned(requestId, i, batchId, slot, chosen[i]);
        }

        uint64 round = beacon.roundAt(block.timestamp) + 1; // the next round: not published yet
        _requests.push(
            Request({
                requester: msg.sender,
                requestedAt: uint64(block.timestamp),
                beaconRound: round,
                callbackGasLimit: callbackGasLimit,
                sources: k,
                revealed: 0,
                fee: uint96(msg.value),
                userSeed: userSeed,
                randomness: 0,
                settled: false
            })
        );
        emit RandomnessRequested(requestId, msg.sender, round, k, userSeed);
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

    function getDraws(uint256 requestId) external view returns (Draw[] memory) {
        return _draws[requestId];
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

    function activeProviders() external view returns (address[] memory) {
        return _active;
    }

    function providerBatches(address provider) external view returns (uint256[] memory) {
        return _providerBatches[provider];
    }

    /// @notice Free slots of one provider.
    function availableSlotsOf(address provider) public view returns (uint256 n) {
        uint256[] storage ids = _providerBatches[provider];
        for (uint256 i = _providerCursor[provider]; i < ids.length; ++i) {
            Batch storage b = _batches[ids[i]];
            n += b.size - b.used;
        }
    }

    /// @notice Free slots across all providers.
    function availableSlots() external view returns (uint256 n) {
        for (uint256 i = 0; i < _active.length; ++i) n += availableSlotsOf(_active[i]);
    }

    /// @notice The value a request will get, computed from its inputs (for off-chain checks).
    function computeRandomness(bytes32 beaconValue, bytes32[] memory entropies, bytes32 userSeed, uint256 requestId)
        public
        view
        returns (uint256 randomness)
    {
        randomness = uint256(keccak256(abi.encode(beaconValue, entropies, userSeed, requestId, block.chainid, address(this))));
        if (randomness == 0) randomness = 1; // 0 is reserved for "pending"
    }

    // ---------------------------------------------------------------- internal

    function _request(uint256 requestId) internal view returns (Request storage) {
        if (requestId >= _requests.length) revert UnknownRequest();
        return _requests[requestId];
    }

    function _takeSlot(address provider) internal returns (uint256 batchId, uint32 slot) {
        uint256[] storage ids = _providerBatches[provider];
        uint256 c = _providerCursor[provider];
        while (c < ids.length && _batches[ids[c]].used >= _batches[ids[c]].size) ++c;
        if (c >= ids.length) revert NoEntropyAvailable(); // unreachable: inactive providers are not chosen
        batchId = ids[c];
        Batch storage b = _batches[batchId];
        slot = b.used;
        b.used = slot + 1;
        if (b.used == b.size) {
            ++c;
            if (c == ids.length) _deactivate(provider);
        }
        _providerCursor[provider] = c;
    }

    function _deactivate(address provider) internal {
        uint256 pos = _activeIndex[provider];
        uint256 last = _active.length;
        if (pos != last) {
            address moved = _active[last - 1];
            _active[pos - 1] = moved;
            _activeIndex[moved] = pos;
        }
        _active.pop();
        _activeIndex[provider] = 0;
    }

    function _finalize(uint256 requestId, Request storage r) internal {
        r.settled = true;
        Draw[] storage draws = _draws[requestId];
        bytes32[] memory entropies = new bytes32[](r.revealed);
        uint256 j;
        uint256 slashed;
        address[] memory payees = new address[](r.revealed);
        for (uint256 i = 0; i < draws.length; ++i) {
            Batch storage b = _batches[draws[i].batchId];
            if (draws[i].revealed) {
                entropies[j] = draws[i].entropy;
                payees[j++] = b.provider;
            } else {
                uint96 s = b.bondPerSlot <= b.bond ? b.bondPerSlot : b.bond;
                b.bond -= s;
                slashed += s;
                emit ProviderSlashed(requestId, b.provider, s);
            }
        }
        // The fee is shared by the providers that revealed; slashed bonds go to the requester.
        uint256 share = uint256(r.fee) / j;
        for (uint256 i = 0; i < j; ++i) balances[payees[i]] += share;
        balances[payees[0]] += uint256(r.fee) - share * j;
        if (slashed > 0) balances[r.requester] += slashed;

        bytes32 beaconValue = beacon.valueOf(r.beaconRound);
        uint256 randomness = computeRandomness(beaconValue, entropies, r.userSeed, requestId);
        r.randomness = randomness;
        emit RandomnessFulfilled(requestId, randomness, beaconValue, r.revealed, r.sources);

        if (r.requester.code.length > 0 && r.callbackGasLimit > 0) {
            try IQuantumRandomConsumer(r.requester).onQuantumRandom{gas: r.callbackGasLimit}(requestId, randomness) {}
            catch (bytes memory reason) {
                emit CallbackFailed(requestId, reason);
            }
        }
    }

    function _refund(uint256 requestId, Request storage r) internal {
        r.settled = true;
        uint256 amount = r.fee;
        Draw[] storage draws = _draws[requestId];
        for (uint256 i = 0; i < draws.length; ++i) {
            if (draws[i].revealed) continue;
            Batch storage b = _batches[draws[i].batchId];
            uint96 s = b.bondPerSlot <= b.bond ? b.bondPerSlot : b.bond;
            b.bond -= s;
            amount += s;
            emit ProviderSlashed(requestId, b.provider, s);
        }
        balances[r.requester] += amount;
        emit RequestRefunded(requestId, amount);
    }
}
