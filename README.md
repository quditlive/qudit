# Qudit Protocol

Quantum infrastructure for Robinhood Chain — [qudit.live](https://qudit.live). Three on-chain modules and the off-chain node that serves them:

- **Quantum randomness oracle.** 256-bit random values whose entropy is measured on an IBM quantum processor, committed on chain in Merkle batches before any request exists, and revealed with a proof. Robinhood Chain has no VRF service; this fills that gap.
- **Quantum compute market.** Post an OpenQASM circuit with an escrowed reward. A bonded solver runs it on IBM quantum hardware and publishes the measured counts together with the IBM job id. Payment is released after a challenge window.
- **Quantum vault.** A smart account authorised only by Lamport one-time signatures over keccak256, a scheme that stays secure against quantum attacks on ECDSA. The key rotates on every execution.

No part of the system uses simulated or mocked data. Entropy comes from an IBM QPU, with the Cisco Outshift QRNG as an optional backup on testnet. Compute jobs run on IBM Heron devices through the transpiler in this repository. The web app's circuit preview is labelled as an ideal, noiseless preview and never appears on chain.

Experimental and unaudited. Independent project, not affiliated with Robinhood Markets, Inc., IBM or Cisco.

## Deployments

Both networks use the same addresses: the same deployer and nonces produced identical CREATE addresses.

| Contract | Address |
|---|---|
| `QuantumRandomOracle` | `0x477d0eb15c93c700a0f7e0cab402e591e79f9565` |
| `QuantumComputeMarket` | `0x7be04bc1ad99637fad56d9a3540560d5bf43c608` |
| `QuantumVaultFactory` | `0xd3f7a2a41074281907bbc2837d153a0d62cc4d57` |

| Network | Chain id | Explorer | Source verification |
|---|---|---|---|
| Robinhood Chain | 4663 | [robinhoodchain.blockscout.com](https://robinhoodchain.blockscout.com/address/0x477d0eb15c93c700a0f7e0cab402e591e79f9565) | Sourcify exact match (bytecode and metadata hash) |
| Robinhood Chain Testnet | 46630 | [explorer.testnet.chain.robinhood.com](https://explorer.testnet.chain.robinhood.com/address/0x477d0eb15c93c700a0f7e0cab402e591e79f9565?tab=contract) | Blockscout verified |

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
| Entropy batch #0 | testnet | IBM job `dch5dcqsm80s73dt6880` on `ibm_fez` |
| Bell-state job #0: 1000 shots, counts `00:497 11:482 10:12 01:9` | testnet | IBM job `dch5e3asm80s73dt6a40` on `ibm_fez`, physical qubits 22 and 23, 1 CZ; result tx `0x70c25cb4e5828c1076289913c0e0b4d6516edace2ea8c31d5139e0839d7460e9` |
| Two vault executions with Lamport keys #0 and #1 | testnet | `0xa659896d8bdcd44b60dd6e1f977bad330af610f01f52afd7e836e3f3c268883c`, `0xc5cc689bd6f0d1e12d8d8c7df8d792a7edbbafcf37f0576f2e73022d7493a55a` |

The 2.1% of `01`/`10` outcomes in the Bell job is real device noise: gate error, readout error and crosstalk. An ideal simulator would return exactly zero.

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

### Quantum vault

- **Key commitment.** The vault stores only `pkHash`, which is keccak256 over the 512 public-key hashes of a Lamport key.

- **What gets signed:**

  ```
  digest = keccak256(abi.encode(
      keccak256("QUDIT_QUANTUM_VAULT_V1"), chainid, vault, nonce,
      keccak256(abi.encode(calls)), nextPkHash))
  ```

- **Signature.** For each of the 256 digest bits (MSB first), the signature reveals one secret preimage and supplies the hash of the other half. The contract rebuilds the public key, checks it against `pkHash`, then commits to `nextPkHash`.
- **Key rotation.** The key rotates before the calls run, and it rotates even when a call reverts. A signed key is never usable twice, which is the property one-time signatures depend on.
- **Atomic calls.** The batch runs through `this.runCalls` inside `try/catch`, so the whole batch either succeeds or fails together.
- **Deployment.** Vaults are deployed with CREATE2 (`predict(pkHash, salt)`), so they can be funded before they exist.
- **Key handling in the web app.** All key material is derived in the browser from a 32-byte seed: `QUDIT_LAMPORT_SK_V1` domain, key index → 512 secrets. The seed is stored encrypted with PBKDF2 (310k iterations) and AES-GCM. A signed but unconfirmed transaction is kept locally and can only be re-broadcast, never re-signed with the same key.
- **Cost.** About 680k gas per execution on Robinhood Chain, including L1 data for the roughly 16 KB signature.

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
shared/      Lamport keys, entropy Merkle tree, OpenQASM 2/3 parser, IBM transpiler, ABIs, deployment files
node/        provider + solver: IBM Quantum REST client, entropy sources, Merkle batches, hardware job runner
web/         Vite + React 19 + Tailwind 4: Compute, Randomness, Vault, Network, Docs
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
cd shared    && npm ci && npm test        # parser and transpiler tests
cd node      && npm ci && npm test        # entropy pipeline tests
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
- **Lamport keys are one-time.** Signing two different digests with the same key leaks enough preimages to forge signatures. The contract makes that impossible on chain by rotating first. Off-chain tooling must never re-sign at a used index; the web app enforces this.

## License

MIT
