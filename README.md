# Qudit Protocol

Quantum infrastructure for Robinhood Chain — [qudit.live](https://qudit.live). One protocol that brings a quantum cloud, quantum randomness and post-quantum custody to Robinhood Chain:

- **Compute.** Post an OpenQASM circuit or a QUBO problem with an escrowed reward. A bonded solver runs it on IBM quantum hardware through the transpiler in this repository (QUBOs via QAOA with classically pre-optimised angles) and publishes the measured counts with the IBM job id. Developers register reusable programs and earn a royalty on every run. A portfolio tool turns Chainlink price history of Robinhood stock tokens into a QUBO.
- **Randomness.** 256-bit values whose entropy comes from an IBM QPU — either Hadamard measurements or random-circuit sampling scored by linear cross-entropy benchmarking and passed through a Toeplitz extractor — committed in Merkle batches before any request exists. Robinhood Chain has no VRF; this fills the gap. `QuditInterference` is a reference consumer: an NFT drawn on chain from the delivered randomness.
- **Vault.** A smart account controlled only by hash-based signatures: WOTS+ one-time keys in M-of-N signer slots for daily use (~150k gas per execution), and an SLH-DSA-SHA2-128s (FIPS 205) recovery key, verified on chain, behind a timelock the signers can cancel. ERC-1271 through approved hashes.
- **Swap and Streams.** sha256 hash-time-locked contracts for cross-chain atomic swaps, an on-chain offer book for ETH, ERC-20 (stock tokens, USDG), ERC-721 and ERC-1155, and per-second payment streams.
- **Network.** A staked node registry where operators publish, with each heartbeat, the live status and calibration of the quantum backends they reach; a protocol explorer; a testnet faucet.

No part of the system uses simulated or mocked data. Entropy and job results come from IBM quantum hardware, with the Cisco Outshift QRNG as an optional backup on testnet. Classical simulation is used only where it is labelled: the browser's ideal preview, XEB auditing, and QAOA angle pre-optimisation.

Experimental and unaudited. Independent project, not affiliated with Robinhood Markets, Inc., IBM, Cisco or Chainlink.

## Deployments

### Robinhood Chain Testnet (46630) — full protocol

All sources verified on [Blockscout](https://explorer.testnet.chain.robinhood.com). End-to-end run on 2026-12-17: 2-of-2 WOTS+ vault executions (~300k gas each including calldata), an SLH-DSA recovery started on chain (1.26M gas), HTLC claim, offer escrow and cancel, a mid-stream withdrawal, a faucet drip, node registration with backend snapshot, randomness fulfilment, and an Interference NFT observed by the oracle callback.

| Contract | Address | |
|---|---|---|
| `QuantumRandomOracle` | `0x477d0eb15c93c700a0f7e0cab402e591e79f9565` | kept from the first deployment |
| `SLHDSAVerifier` | `0x74816e8f666fb65acf5ee4390e1bca7b862a4a63` | FIPS 205 verifier |
| `QuantumVaultFactory` | `0x9f859cd464e63e1efbea0c812ad69ffeca1ebe73` | vault v2 |
| `QuantumComputeMarket` | `0xf7127c5decc47e8d61b8668826c7811ce7387893` | with program registry |
| `QuantumSwap` | `0xf84bd54b158ea3a24da461e34edc0e76a6e33b80` |  |
| `QuantumStream` | `0x2080619dbeed197d13e73f0f3ba57e1522d163ae` |  |
| `NodeRegistry` | `0x408d814dc6fc9901ff4b58acb6fbb47840bb3fc3` |  |
| `QuditInterference` | `0x963dfd8d2c1d2ea33415552e39db7c784e5870b4` |  |
| `QuditFaucet` | `0x94bb04520cd8e00db4073fcb6dfc83cb4d4f5363` |  |

### Robinhood Chain mainnet (4663)

The full v2 set was deployed on 2026-12-17, and every source is verified on Sourcify (exact match). The faucet is testnet only. The v1 market and the Lamport vault factory stay on chain, but v2 supersedes them.

| Contract | Address | |
|---|---|---|
| `QuantumRandomOracle` | `0x477d0eb15c93c700a0f7e0cab402e591e79f9565` | kept from the first deployment |
| `SLHDSAVerifier` | `0x37c7a49a5cdf94a056fe0ffb8eac898ff2981848` | FIPS 205 verifier |
| `QuantumVaultFactory` | `0x4581b2a9b4ce0edb0175c04c6afcabbdb7508b3a` | vault v2 |
| `QuantumComputeMarket` | `0xe2016e0fa5a4ddf598c1897e21e9bc3cc2536446` | with program registry |
| `QuantumSwap` | `0xbbc34d03d966c13591a3b871812472dc2db03f08` |  |
| `QuantumStream` | `0x0f015b4bd5d065d4bfccdcb7e4cf3e11fccea11b` |  |
| `NodeRegistry` | `0x27c163ba95727ebe48d39735a9fefd04165092b0` | min stake 0.0001 ETH, 7-day unbonding |
| `QuditInterference` | `0x6c379d37a0bc4c0eb5b3204e2571af7160b3a0f4` |  |
| `QuantumComputeMarket` (v1, superseded) | `0x7be04bc1ad99637fad56d9a3540560d5bf43c608` |  |
| `QuantumVaultFactory` (v1 Lamport, superseded) | `0xd3f7a2a41074281907bbc2837d153a0d62cc4d57` |  |

Mainnet parameters:

| Parameter | Value |
|---|---|
| Randomness fee | 0.00002 ETH |
| Provider bond | 0.000002 ETH per slot |
| Reveal timeout | 1 hour |
| Solver bond | 10% of the reward |
| Protocol fee | 0 |
| Challenge window | 6 hours |

## On-chain record

Every transaction below can be checked on the explorers. IBM job ids are recorded on chain; IBM shows a job only to the account that ran it, so the job details sit with the node operator.

| What | Network | Evidence |
|---|---|---|
| Entropy batch #0: 64 slots, 100 qubits × 328 shots | mainnet | IBM job `dchaajoo52fc738587l0` on `ibm_kingston`; commit tx `0x92c6e6b87c9ebd849712b86d89ba64defd5bcb45e004486a77c9fe5c1535ebb3` |
| Randomness request #0, fulfilled and recomputed off chain | mainnet | request `0x1f14a2d66d6c793dc812df2c8888209b6ed0159fa8b8bac311044a4dc5e94c6d`, fulfil `0x2ef0b78cf266a18120152a3f3d131294826c8fcd5f6ed0d835dba0f530e9227d` |
| Bell-state job #0 on the v2 market: 1000 shots, counts `00:491 11:493 10:6 01:10` | mainnet | IBM job `dchrhpsf4m3s73cccma0` on `ibm_kingston`, physical qubits 88 and 89 |
| QAOA job #1: 4-variable ring QUBO, best `1010` at energy -2 (the optimum), 31.1% of shots | mainnet | IBM job `dchri163bgfs73dmjvrg` on `ibm_kingston` |
| 2-of-2 WOTS+ vault executions (v2) | mainnet | `0x848e86e10badcba8b78c0d463b8870fdda43c74aa1dfc4f7d9e434013d05a72a`, `0x5d4ef018fb6a7d80d54640a1e7ede3398ca3ce3585f2f31010052a532c73d963` |
| SLH-DSA recovery verified on chain (1,150,689 gas) | mainnet | `0x335d60152c2192a23bab5d003516c78f3a9b35e4c910c00edc93e731819a56ea` |
| HTLC claim, offer escrow and cancel, mid-stream withdrawal, Interference NFT #0 observed | mainnet | swap lock #0, offer #0, stream #0, token #0 |
| Entropy batch #0 | testnet | IBM job `dch5dcqsm80s73dt6880` on `ibm_fez` |
| Bell-state job #0: 1000 shots, counts `00:497 11:482 10:12 01:9` | testnet | IBM job `dch5e3asm80s73dt6a40` on `ibm_fez`, physical qubits 22 and 23, 1 CZ; result tx `0x70c25cb4e5828c1076289913c0e0b4d6516edace2ea8c31d5139e0839d7460e9` |
| Two vault executions with Lamport keys #0 and #1 | testnet | `0xa659896d8bdcd44b60dd6e1f977bad330af610f01f52afd7e836e3f3c268883c`, `0xc5cc689bd6f0d1e12d8d8c7df8d792a7edbbafcf37f0576f2e73022d7493a55a` |
| 2-of-2 WOTS+ vault executions (v2) | testnet | `0xf53ce1c79b5dd23980aa17a81f764d1655f735b0c1315b3a32f33923cfee26aa`, `0x0f73405c90b37c356bcdfec53b7aa8ae72b626d80dc5024bd7e6e97e25f3e3da` |
| SLH-DSA recovery verified on chain (1,257,807 gas) | testnet | `0x976f38cbca4fc0c13ad41d11473c6476d06d14b4003a22bf24d158e5ed154503` |
| Bell-state job #0 on the v2 market: 1000 shots, counts `00:484 11:440 10:70 01:6` | testnet | IBM job `dchi7bks3rfc73b85f20` on `ibm_kingston`, physical qubits 147 and 148 |
| QAOA job #1: 4-variable ring QUBO, best `1010` at energy -2 (the optimum), 30.3% of shots | testnet | IBM job `dchi7ipkg2os73ei5j70` on `ibm_kingston` |

The `01`/`10` outcomes in the Bell jobs (1.6% to 7.6% across runs on `ibm_fez` and `ibm_kingston`) are real device noise: gate error, readout error and crosstalk. An ideal simulator would return exactly zero.

## How it works

### Randomness oracle

```
provider                              chain                                consumer
--------                              -----                                --------
measure N values on a QPU
build Merkle tree over (slot, value)
commitBatch(root, N, source, evidence) ──▶ batch stored, bond locked
                                                          ◀── requestRandomness(userSeed, cbGas) + fee
                                      request gets the next unused slot
fulfill(id, value, proof) ───────────▶ verify proof against the root
                                      r = keccak256(value, userSeed, id, chainid, oracle)
                                      fee + slot bond → provider     ──▶ onQuantumRandom(id, r)
```

- **Commit before request.** The value for each slot is fixed before anyone can request it, so the provider cannot choose a value after seeing the request.
- **Leaf format.** Each leaf is `keccak256(bytes.concat(keccak256(abi.encode(slot, value))))`, verified with OpenZeppelin `MerkleProof` using sorted pairs. The double hash prevents second-preimage attacks on inner nodes.
- **Mixing.** The final value mixes in the requester's seed, the request id, the chain id and the oracle address, so one entropy value can never produce the same output in two contexts.
- **Liveness.** If a request is not fulfilled within the timeout, `refundExpired` returns the fee and pays the slot's share of the provider bond to the requester. Withholding an unfavourable value therefore always costs the provider its bond.
- **Payments.** Settlement is pull-based through `withdraw()`. Callbacks are capped at 2M gas and run in `try/catch`, so a failing consumer cannot block fulfilment.
- **Evidence.** Each batch stores a `source` tag (`QPU` or `QRNG`) and an evidence URI such as `ibm:ibm_kingston:job/<id>`. IBM shows the job (circuit, backend, raw samples) only to the account that submitted it, so this is an audit trail for the operator and IBM, not a public proof.

How the node produces a batch:

- **Choose qubits.** The node selects the 100 physical qubits with the lowest calibrated readout error on the least-busy IBM backend.
- **Prepare.** It puts each qubit in |+⟩ using native gates (`rz(π/2) · sx · rz(π/2)`).
- **Measure.** It measures `⌈64·512/100⌉ = 328` shots.
- **Condition.** It compresses every 64 raw bytes into one 32-byte value with keccak256. This extractor step removes the small bias real hardware has.
- **Persist, then commit.** The batch is saved to disk before `commitBatch`, so a crash cannot lose values that are already committed.

### Compute market

```
Open ──claim (bond)──▶ Claimed ──submitResult──▶ Submitted ──accept / window passes──▶ Completed
  │                       │                          │
  └─cancel─▶ Cancelled ◀──┘ deadline missed          └─dispute──▶ Disputed ──arbiter──▶ Completed
             (solver bond slashed to requester)                               (either side)
```

A job spec is stored on chain as a data URI, so no off-chain storage is needed:

```json
{ "v": 1, "qasm": "OPENQASM 3.0; ...", "shots": 1000, "backend": "qpu" }
```

`specHash = keccak256(specJson)` binds the job to its exact text. The result carries the counts, the IBM job id, the physical qubits used, the CZ count after routing and a hash of the ISA circuit that was executed.

Rewards can be ETH or any ERC-20, for example USDG on mainnet. The node currently solves ETH-reward jobs only.

### Transpiler (`shared/transpile.ts`)

IBM only accepts circuits written in a backend's native instruction set (`rz`, `sx`, `x`, `cz`) on physical qubits that are coupled. The repository has its own transpiler, written in TypeScript without Qiskit, so the whole pipeline runs in Node.

1. **Decompose** every gate into single-qubit unitaries plus `cx`/`cz`:
   - `swap` becomes 3 `cx`.
   - `ccx` uses the standard 6-`cx` decomposition.
   - `cp` and `crz` are built from phase rotations around `cx`.
2. **Layout.** Pick a connected set of physical qubits with a greedy search from every seed qubit, minimising the sum of calibrated readout errors. Non-operational qubits and couplers with gate error ≥ 0.5 are excluded.
3. **Routing.** When two logical qubits are not adjacent, insert SWAPs along the BFS shortest path and update the layout as qubits move.
4. **Lowering:**
   - `cx = (I⊗H)·CZ·(I⊗H)`.
   - Each run of single-qubit gates is multiplied into one 2×2 unitary and emitted as `rz(λ)·sx·rz(θ+π)·sx·rz(φ+π)`, or a single `rz` when θ≈0.
5. **Emit** OpenQASM 3 on `$n` physical qubits, with measurements remapped to the final layout.

Correctness is checked by simulating the ISA output on the physical register and comparing it with the ideal distribution of the source circuit:

- every preset;
- 120 random circuits (1q, 2q, controlled-phase and Toffoli gates) on line, ring and heavy-hex couplings.

Outcomes must agree to within 1e-6.

### Quantum vault (v2)

- **WOTS+ signer slots.** Each slot stores the commitment of a one-time WOTS+ key over keccak256 (n = 32 bytes, w = 16, 64 message digits + 3 checksum digits = 67 chains). Every chain step is tweaked: `F(seed, i, j, x) = keccak256(seed ‖ uint256(i << 8 | j) ‖ x)`, and `pkHash = keccak256(seed ‖ end_0 ‖ … ‖ end_66)` (`contracts/pq/WOTS.sol`, `shared/wots.ts`).
- **What gets signed.** The batch digest `keccak256(abi.encode(EXECUTE_V2, chainid, vault, nonce, keccak256(abi.encode(calls))))`, bound per signer to its slot and next key: `signerDigest = keccak256(abi.encode(SIGNER_V2, batchDigest, slot, nextPkHash))`.
- **M-of-N.** `execute(calls, sigs)` needs `threshold` signatures from strictly increasing slots. Each accepted slot rotates to its next key before the calls run, and rotates even if a call reverts, so a revealed key is never accepted twice. Slots that did not sign keep their key.
- **Recovery.** An optional SLH-DSA-SHA2-128s public key (FIPS 205, pure mode, empty context) signs `recoveryMessage(newSigners, threshold, recoveryNonce)`; `startRecovery` verifies it on chain through `SLHDSAVerifier` (SHA-256 precompile, `contracts/pq/SLHDSA.sol`, byte-compatible with `@noble/post-quantum`) and starts a timelock of 1 hour to 30 days. The current signers can `cancelRecovery` through `execute`; anyone can `finalizeRecovery` after the delay.
- **ERC-1271.** Signers approve a message hash through `execute(approveHash)`; `isValidSignature` answers for approved hashes. One-time keys are never handed to third-party verifiers.
- **Deployment.** CREATE2 through the factory, so a vault can be funded before it exists.
- **Web app.** Slot seeds are generated and kept in the browser, encrypted with PBKDF2 and AES-GCM. A signed approval is stored before it leaves the page, and the app refuses to sign a different digest with the same key index. Co-signers exchange signing requests and approvals as JSON.
- **Cost (measured).** 1-of-1 execute ≈ 153k gas, 2-of-3 ≈ 226k (in-EVM execution); on testnet a 2-of-2 execute cost ≈ 300k including calldata. SLH-DSA recovery ≈ 1.0M in-EVM, 1.26M on testnet. The previous Lamport vault needed ≈ 680k per execution.

### Swap, streams, registry

- **QuantumSwap.** `lock(asset, recipient, sha256(secret), timelock)` / `claim(id, secret)` (anyone may relay; funds go to the recipient; the secret is stored for the other chain's leg) / `refund` after the timelock. Offer book: `makeOffer(give, want, taker, expiry)` escrows `give`; `fill(id, wantAmount)` pays the maker directly and pro-rates fungible pairs, returning rounding dust to the maker at the end.
- **QuantumStream.** Linear accrual from `start` to `end` with an optional cliff; `withdraw` by the recipient, `cancel` by either side.
- **NodeRegistry.** `register(roles, metadata)` with stake ≥ `minStake`; `update` doubles as a heartbeat. The reference node publishes `[name, qubits, online, queue, readoutErr, 2qErr, 1qErr, T1µs, T2µs]` per IBM backend, read live from IBM's configuration/status/properties endpoints.

## Verify a random value yourself

```ts
import { createPublicClient, http, keccak256, encodeAbiParameters } from "viem";

const oracle = "0x477d0eb15c93c700a0f7e0cab402e591e79f9565";
const client = createPublicClient({ transport: http("https://rpc.mainnet.chain.robinhood.com") });
const abi = [/* shared/abi/QuantumRandomOracle.json */];

const id = 0n;
const req = await client.readContract({ address: oracle, abi, functionName: "getRequest", args: [id] });
const [ev] = await client.getContractEvents({ address: oracle, abi, eventName: "RandomnessFulfilled", args: { requestId: id }, fromBlock: 139576522n });

const r = BigInt(keccak256(encodeAbiParameters(
  [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "uint256" }, { type: "address" }],
  [ev.args.entropy, req.userSeed, id, 4663n, oracle],
)));
console.log(r === req.randomness);
```

`EntropyTree` in `shared/entropyTree.ts` rebuilds the Merkle proof. The web app's Randomness page runs the same check: it decodes the proof from the fulfil transaction's calldata and recomputes the root.

## Repository

```
contracts/   Solidity 0.8.28 (viaIR, cancun), solc-js compiler, EVM test harness, devnet, deploy + verify scripts
shared/      WOTS+ and SLH-DSA helpers, entropy Merkle tree, OpenQASM parser + statevector, IBM transpiler,
             QAOA/QUBO toolkit, XEB audit, Toeplitz extractor, ABIs, deployment files
node/        provider + solver: IBM Quantum REST client, Hadamard and random-circuit entropy, Merkle batches,
             circuit and QUBO job runner, node-registry heartbeats with backend snapshots
web/         Vite + React 19 + Tailwind 4: Compute (playground, optimise, programs, backends, my jobs),
             Randomness, Vault, Swap, Streams, Network, Explorer, Faucet, Docs
```

The toolchain is deliberately pure JavaScript:

- solc-js;
- `@ethereumjs/vm` for tests and the local devnet;
- Node's built-in test runner with type stripping.

It builds on machines where native compiler binaries are blocked (Windows Smart App Control), and CI needs nothing beyond `npm ci`.

## Development

Requires Node 24.

```bash
cd contracts && npm ci && npm test        # compile + contract tests on an in-memory EVM
cd shared    && npm ci && npm test        # parser, transpiler, QAOA, XEB, Toeplitz tests
cd node      && npm ci && npm test        # entropy pipeline, XEB and solver tests
cd web       && npm ci && npm run dev     # http://localhost:5173
```

Local chain end to end:

```bash
cd contracts
npm run devnet                                         # JSON-RPC on :8545, chain 31337
DEPLOYER_PRIVATE_KEY=0x... npm run deploy:local
cd ../node && NETWORK=local npm start                  # needs IBM credentials in node/.env
cd ../contracts && node --experimental-strip-types scripts/e2e.ts local
```

### Running a node

```bash
cd node
cp .env.example .env    # NODE_PRIVATE_KEY, IBM_API_KEY, IBM_INSTANCE_CRN, optional CISCO_QRNG_API_KEY
npm start
```

- **Allowlist.** The node's address must be an allowlisted provider on the oracle (`setProvider`).
- **IBM backend.** The node picks the IBM backend with the shortest queue and reads its live coupling map and calibration.
- **Restarts.** Hardware jobs survive restarts: in-flight IBM job ids are persisted under `node/data/<chainId>`.
- **QPU budget.** IBM's free Open Plan includes about 10 QPU minutes per 28 days. A 64-value entropy batch or a small circuit takes a few seconds of QPU time.

## Security notes

- **Not audited.** Do not hold meaningful value in these contracts.
- **The chain cannot prove quantum origin.** Batches and results carry a source tag and an IBM job id that can be checked off chain. The chain itself only enforces commitment, ordering and payment.
- **The provider knows each committed value before it is revealed.** A provider that leaks values to a requester lets that requester choose `userSeed` to steer the outcome. Applications with adversarial requesters should:
  - commit to `userSeed` before the batch exists; or
  - combine the result with a value that is unknown at request time.
- **The provider can always withhold.** Doing so forfeits that slot's bond to the requester.
- **Disputed jobs are decided by the arbiter address.** That address is currently the deployer.
- **WOTS+ keys are one-time.** Two signatures from the same key over different digests let an attacker forge. The contract rotates before running calls; off-chain tooling must never re-sign at a used index (the web app stores each approval before releasing it and refuses a second digest). In multisig, an approval that lost a race to another batch at the same nonce taints that key.
- **SLH-DSA verifier is checked against `@noble/post-quantum`, not yet against NIST KAT vectors.**
- **XEB is evidence, not proof.** A positive score shows the samples correlate with the circuit's ideal output; the Toeplitz output length rests on an assumed min-entropy.
- **The faucet's daily cap bounds scripted draining;** anyone can drip to any address.

## License

MIT
