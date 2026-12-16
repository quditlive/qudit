// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title QuantumComputeMarket
/// @notice Escrowed marketplace for quantum jobs (circuits or optimisation problems).
///
/// Flow:
///   requester posts a job with a reward (ETH or any ERC-20, e.g. USDG)
///   -> a solver claims it, posting a bond in the same asset
///   -> the solver submits a result hash + URI (raw counts, backend name, QPU job id)
///   -> after the challenge window the solver is paid reward + bond back,
///      or the requester accepts early, or disputes and the arbiter decides.
///   A solver that misses the deadline loses its bond to the requester.
///
/// The chain cannot verify that a result came from a quantum computer; disputes are settled
/// by the arbiter after inspecting the published evidence.
contract QuantumComputeMarket is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Open,
        Claimed,
        Submitted,
        Disputed,
        Completed,
        Cancelled
    }

    struct Job {
        address requester;
        address token; // address(0) = ETH
        uint256 reward;
        uint256 bond;
        bytes32 specHash; // keccak256 of the job spec (e.g. OpenQASM source)
        uint64 deadline; // solver must submit before this
        uint64 submittedAt;
        address solver;
        Status status;
        bytes32 resultHash;
    }

    address public arbiter;
    uint16 public bondBps; // solver bond as a share of the reward, in basis points
    uint16 public protocolFeeBps;
    uint64 public challengeWindow;
    address public feeRecipient;

    Job[] internal _jobs;
    mapping(uint256 => string) public specURI;
    mapping(uint256 => string) public resultURI;
    mapping(uint256 => string) public backendOf; // e.g. "ibm_kingston:job/<id>"

    /// @notice A reusable quantum program (circuit template or QUBO model) published by a
    ///         developer, who earns a royalty from every job that runs it.
    struct Program {
        address developer;
        uint16 royaltyBps;
        bool active;
        bytes32 codeHash; // keccak256 of the program source
        string name;
        string uri; // program source, e.g. data: URI or ipfs://
    }

    uint16 public constant MAX_ROYALTY_BPS = 2_000;
    Program[] internal _programs; // id 0 is reserved for "no program"
    mapping(uint256 => uint256) public programOf; // jobId => programId
    mapping(uint256 => uint16) public royaltyOf; // jobId => royalty snapshot

    event ParamsSet(address arbiter, uint16 bondBps, uint16 protocolFeeBps, uint64 challengeWindow, address feeRecipient);
    event JobPosted(uint256 indexed jobId, address indexed requester, address token, uint256 reward, bytes32 specHash, string specURI, uint64 deadline);
    event JobClaimed(uint256 indexed jobId, address indexed solver, uint256 bond);
    event ResultSubmitted(uint256 indexed jobId, address indexed solver, bytes32 resultHash, string resultURI, string backend);
    event JobDisputed(uint256 indexed jobId);
    event JobCompleted(uint256 indexed jobId, address indexed paidTo, uint256 amount);
    event JobCancelled(uint256 indexed jobId, uint256 refunded);
    event ProgramRegistered(uint256 indexed programId, address indexed developer, string name, bytes32 codeHash, string uri, uint16 royaltyBps);
    event ProgramUpdated(uint256 indexed programId, bool active, uint16 royaltyBps);
    event ProgramJobPosted(uint256 indexed jobId, uint256 indexed programId, uint16 royaltyBps);
    event RoyaltyPaid(uint256 indexed jobId, uint256 indexed programId, address indexed developer, uint256 amount);

    error BadParams();
    error BadStatus();
    error NotRequester();
    error NotSolver();
    error NotArbiter();
    error DeadlinePassed();
    error TooEarly();
    error BadValue();
    error NotDeveloper();

    constructor(address initialOwner, address initialArbiter, uint16 initialBondBps, uint16 initialFeeBps, uint64 initialWindow)
        Ownable(initialOwner)
    {
        _setParams(initialArbiter, initialBondBps, initialFeeBps, initialWindow, initialOwner);
        _programs.push(); // reserve id 0
    }

    function setParams(address newArbiter, uint16 newBondBps, uint16 newFeeBps, uint64 newWindow, address newFeeRecipient)
        external
        onlyOwner
    {
        _setParams(newArbiter, newBondBps, newFeeBps, newWindow, newFeeRecipient);
    }

    // ---------------------------------------------------------------- programs

    function registerProgram(string calldata name, bytes32 codeHash, string calldata uri, uint16 royaltyBps)
        external
        returns (uint256 programId)
    {
        if (bytes(name).length == 0 || codeHash == bytes32(0) || royaltyBps > MAX_ROYALTY_BPS) revert BadParams();
        programId = _programs.length;
        _programs.push(Program(msg.sender, royaltyBps, true, codeHash, name, uri));
        emit ProgramRegistered(programId, msg.sender, name, codeHash, uri, royaltyBps);
    }

    /// @notice Developers can pause a program or change its royalty for future jobs.
    function updateProgram(uint256 programId, bool active, uint16 royaltyBps) external {
        Program storage p = _program(programId);
        if (msg.sender != p.developer) revert NotDeveloper();
        if (royaltyBps > MAX_ROYALTY_BPS) revert BadParams();
        p.active = active;
        p.royaltyBps = royaltyBps;
        emit ProgramUpdated(programId, active, royaltyBps);
    }

    /// @notice Post a job that runs a registered program. `specHash`/`uri` describe the concrete
    ///         run (program inputs and shots); the royalty is fixed at posting time.
    function postProgramJob(
        uint256 programId,
        address token,
        uint256 reward,
        bytes32 specHash,
        string calldata uri,
        uint64 deadline
    ) external payable returns (uint256 jobId) {
        Program storage p = _program(programId);
        if (!p.active) revert BadParams();
        jobId = _post(token, reward, specHash, uri, deadline);
        programOf[jobId] = programId;
        royaltyOf[jobId] = p.royaltyBps;
        emit ProgramJobPosted(jobId, programId, p.royaltyBps);
    }

    function getProgram(uint256 programId) external view returns (Program memory) {
        return _program(programId);
    }

    function programCount() external view returns (uint256) {
        return _programs.length - 1;
    }

    function _program(uint256 programId) internal view returns (Program storage) {
        if (programId == 0 || programId >= _programs.length) revert BadParams();
        return _programs[programId];
    }

    // ---------------------------------------------------------------- requester

    function postJob(address token, uint256 reward, bytes32 specHash, string calldata uri, uint64 deadline)
        external
        payable
        returns (uint256 jobId)
    {
        return _post(token, reward, specHash, uri, deadline);
    }

    function _post(address token, uint256 reward, bytes32 specHash, string calldata uri, uint64 deadline)
        internal
        nonReentrant
        returns (uint256 jobId)
    {
        if (reward == 0 || deadline <= block.timestamp || specHash == bytes32(0)) revert BadParams();
        _pull(token, reward);

        jobId = _jobs.length;
        _jobs.push(
            Job({
                requester: msg.sender,
                token: token,
                reward: reward,
                bond: 0,
                specHash: specHash,
                deadline: deadline,
                submittedAt: 0,
                solver: address(0),
                status: Status.Open,
                resultHash: bytes32(0)
            })
        );
        specURI[jobId] = uri;
        emit JobPosted(jobId, msg.sender, token, reward, specHash, uri, deadline);
    }

    /// @notice Cancel an unclaimed job, or reclaim reward + bond from a solver that missed the deadline.
    function cancel(uint256 jobId) external nonReentrant {
        Job storage j = _jobs[jobId];
        if (msg.sender != j.requester) revert NotRequester();
        uint256 amount;
        if (j.status == Status.Open) {
            amount = j.reward;
        } else if (j.status == Status.Claimed && block.timestamp > j.deadline) {
            amount = j.reward + j.bond; // solver slashed
        } else {
            revert BadStatus();
        }
        j.status = Status.Cancelled;
        _push(j.token, j.requester, amount);
        emit JobCancelled(jobId, amount);
    }

    /// @notice Accept a submitted result before the window ends.
    function accept(uint256 jobId) external nonReentrant {
        Job storage j = _jobs[jobId];
        if (msg.sender != j.requester) revert NotRequester();
        if (j.status != Status.Submitted) revert BadStatus();
        _paySolver(jobId, j);
    }

    function dispute(uint256 jobId) external {
        Job storage j = _jobs[jobId];
        if (msg.sender != j.requester) revert NotRequester();
        if (j.status != Status.Submitted) revert BadStatus();
        if (block.timestamp > uint256(j.submittedAt) + challengeWindow) revert DeadlinePassed();
        j.status = Status.Disputed;
        emit JobDisputed(jobId);
    }

    // ---------------------------------------------------------------- solver

    function claim(uint256 jobId) external payable nonReentrant {
        Job storage j = _jobs[jobId];
        if (j.status != Status.Open) revert BadStatus();
        if (block.timestamp >= j.deadline) revert DeadlinePassed();
        uint256 bond = (j.reward * bondBps) / 10_000;
        _pull(j.token, bond);
        j.bond = bond;
        j.solver = msg.sender;
        j.status = Status.Claimed;
        emit JobClaimed(jobId, msg.sender, bond);
    }

    function submitResult(uint256 jobId, bytes32 resultHash, string calldata uri, string calldata backend) external {
        Job storage j = _jobs[jobId];
        if (msg.sender != j.solver) revert NotSolver();
        if (j.status != Status.Claimed) revert BadStatus();
        if (block.timestamp > j.deadline) revert DeadlinePassed();
        if (resultHash == bytes32(0)) revert BadParams();
        j.resultHash = resultHash;
        j.submittedAt = uint64(block.timestamp);
        j.status = Status.Submitted;
        resultURI[jobId] = uri;
        backendOf[jobId] = backend;
        emit ResultSubmitted(jobId, msg.sender, resultHash, uri, backend);
    }

    /// @notice Anyone can finalize once the challenge window has passed undisputed.
    function finalize(uint256 jobId) external nonReentrant {
        Job storage j = _jobs[jobId];
        if (j.status != Status.Submitted) revert BadStatus();
        if (block.timestamp <= uint256(j.submittedAt) + challengeWindow) revert TooEarly();
        _paySolver(jobId, j);
    }

    // ---------------------------------------------------------------- arbiter

    function resolve(uint256 jobId, bool solverWins) external nonReentrant {
        if (msg.sender != arbiter) revert NotArbiter();
        Job storage j = _jobs[jobId];
        if (j.status != Status.Disputed) revert BadStatus();
        if (solverWins) {
            _paySolver(jobId, j);
        } else {
            uint256 amount = j.reward + j.bond;
            j.status = Status.Cancelled;
            _push(j.token, j.requester, amount);
            emit JobCancelled(jobId, amount);
        }
    }

    // ---------------------------------------------------------------- views

    function getJob(uint256 jobId) external view returns (Job memory) {
        return _jobs[jobId];
    }

    function jobCount() external view returns (uint256) {
        return _jobs.length;
    }

    // ---------------------------------------------------------------- internal

    function _paySolver(uint256 jobId, Job storage j) internal {
        j.status = Status.Completed;
        uint256 fee = (j.reward * protocolFeeBps) / 10_000;
        uint256 royalty = (j.reward * royaltyOf[jobId]) / 10_000;
        uint256 amount = j.reward - fee - royalty + j.bond;
        if (fee > 0) _push(j.token, feeRecipient, fee);
        if (royalty > 0) {
            uint256 pid = programOf[jobId];
            address dev = _programs[pid].developer;
            _push(j.token, dev, royalty);
            emit RoyaltyPaid(jobId, pid, dev, royalty);
        }
        _push(j.token, j.solver, amount);
        emit JobCompleted(jobId, j.solver, amount);
    }

    function _pull(address token, uint256 amount) internal {
        if (token == address(0)) {
            if (msg.value != amount) revert BadValue();
        } else {
            if (msg.value != 0) revert BadValue();
            if (amount > 0) IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        }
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

    function _setParams(address newArbiter, uint16 newBondBps, uint16 newFeeBps, uint64 newWindow, address newFeeRecipient)
        internal
    {
        if (newArbiter == address(0) || newFeeRecipient == address(0) || newBondBps > 10_000 || newFeeBps > 1_000) {
            revert BadParams();
        }
        arbiter = newArbiter;
        bondBps = newBondBps;
        protocolFeeBps = newFeeBps;
        challengeWindow = newWindow;
        feeRecipient = newFeeRecipient;
        emit ParamsSet(newArbiter, newBondBps, newFeeBps, newWindow, newFeeRecipient);
    }
}
