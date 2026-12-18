import { Card, Code, PageHead } from "../components/ui";

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24">
      <h2 className="mb-3 text-xl font-semibold tracking-tight">{title}</h2>
      <div className="space-y-4 text-[15px] leading-relaxed text-mute">{children}</div>
    </section>
  );
}

const TOC = [
  ["overview", "Overview"],
  ["randomness", "Randomness oracle"],
  ["compute", "Compute market"],
  ["qubo", "QUBO and QAOA"],
  ["programs", "Programs"],
  ["vault", "Quantum vault"],
  ["swap", "Swap"],
  ["streams", "Streams"],
  ["network", "Nodes and registry"],
  ["sdk", "Using it from code"],
  ["limits", "Limits and risks"],
];

export function Docs() {
  return (
    <div className="grid gap-10 lg:grid-cols-[200px_1fr]">
      <aside className="hidden lg:block">
        <nav className="sticky top-24 space-y-2 text-sm text-mute">
          {TOC.map(([id, t]) => (
            <a key={id} href="/docs" onClick={(e) => (e.preventDefault(), document.getElementById(id)?.scrollIntoView())} className="block hover:text-fg">
              {t}
            </a>
          ))}
        </nav>
      </aside>
      <div className="min-w-0 space-y-14">
        <PageHead kicker="Docs" title="How Qudit works" />

        <Section id="overview" title="Overview">
          <p>
            Qudit is a set of contracts on Robinhood Chain and a node that talks to quantum hardware. The contracts hold money and enforce rules; the node
            runs jobs on IBM Quantum and commits entropy. The web app is static, specs and results are stored on chain as data URIs, anyone can run a
            solver, and backend status is published on chain by staked nodes.
          </p>
          <Card>
            <ul className="space-y-2 text-sm">
              <li><span className="text-fg">QuantumRandomOracle</span> — committed quantum entropy from up to several providers per request, mixed with a drand round; refunds and slashing on timeout.</li>
              <li><span className="text-fg">DrandBeacon</span> — verifies League of Entropy drand rounds on chain (BN254 BLS signature, RFC 9380 hash-to-curve).</li>
              <li><span className="text-fg">QuantumComputeMarket</span> — escrowed circuit and QUBO jobs, bonded solvers, challenge window, program registry with royalties.</li>
              <li><span className="text-fg">QuantumVault / Factory</span> — smart accounts controlled by WOTS+ (M-of-N) with an SLH-DSA recovery key behind a timelock.</li>
              <li><span className="text-fg">SLHDSAVerifier</span> — FIPS 205 SLH-DSA-SHA2-128s verification on chain, using the SHA-256 precompile.</li>
              <li><span className="text-fg">QuantumSwap</span> — sha256 hash-time-locked swaps and an on-chain offer book for ETH, ERC-20, ERC-721, ERC-1155.</li>
              <li><span className="text-fg">QuantumStream</span> — per-second payment streams with cliff and cancel.</li>
              <li><span className="text-fg">NodeRegistry</span> — staked operators, heartbeats, backend snapshots, slashing.</li>
              <li><span className="text-fg">QuditInterference</span> — reference oracle consumer: an NFT drawn on chain from quantum randomness.</li>
              <li><span className="text-fg">QuditFaucet</span> — testnet ETH drip with per-address cooldown and a daily cap.</li>
            </ul>
          </Card>
        </Section>

        <Section id="randomness" title="Randomness oracle">
          <p>
            Anyone can be a provider. A provider samples quantum hardware, builds a Merkle tree over N entropy values and calls{" "}
            <code className="text-fg">commitBatch(root, N, source, proofURI, evidence)</code> with a bond per slot. A request takes the next committed
            slot from up to <code className="text-fg">maxSources</code> different providers (round-robin when more are active) and fixes the next drand
            round, which has not been published yet. Each provider reveals its value with a Merkle proof; the reveal that completes the set also submits
            the drand signature, which <code className="text-fg">DrandBeacon</code> checks on chain against the League of Entropy public key.
          </p>
          <Code>{`randomness = keccak256(abi.encode(drandValue, entropies[], userSeed, requestId, chainid, oracle))
drandValue = sha256(signature of round)   // round = the first one after the request block`}</Code>
          <p>
            Two hardware modes. <span className="text-fg">Hadamard</span>: qubits prepared in |+⟩ and measured. <span className="text-fg">Random-circuit
            sampling (ibm-xeb)</span>: a 14-qubit, depth-10 random circuit derived from a recent block hash runs on the QPU; the node simulates it
            classically, computes the linear cross-entropy benchmark (XEB) of the samples and rejects batches below a threshold. The raw sample bits go
            through a Toeplitz-hash extractor seeded by a later block hash. Every measured sample, both seeds and the device edges are published in the
            commit transaction as <code className="text-fg">BatchEvidence</code>, so anyone can regenerate the circuit, recompute the XEB score, re-run the
            extractor and rebuild the committed root. The Randomness page does this in your browser; <code className="text-fg">node/scripts/verify.ts</code>{" "}
            does it from the command line.
          </p>
          <p>
            Trust model. A provider cannot change a committed value, and cannot predict the drand round when it commits, so it cannot steer a result.
            It can only withhold: after the timeout the request settles with the values that were revealed, and each missing provider's slot bond goes
            to the requester (with nothing revealed, the fee is refunded). The result is unpredictable as long as the drand network or any one provider
            is honest. What the chain cannot check is that a provider's samples came from a quantum computer rather than a classical simulator; at
            14 qubits a laptop can simulate the circuit. The XEB score shows the samples match the circuit, not where they were measured.
          </p>
        </Section>

        <Section id="compute" title="Compute market">
          <p>
            A job is an OpenQASM 3 circuit (or a QUBO, below) plus shots, stored on chain as a data URI with its keccak hash. The requester escrows a reward
            in ETH or any ERC-20; on mainnet the Qudit node claims ETH and $QUDIT jobs and lists its minimums in its NodeRegistry entry. A solver claims a job
            with a 10% bond in the reward token, transpiles the circuit to the device (decomposition, low-readout-error layout, SWAP
            routing, rz/sx/x/cz basis), runs it with the Qiskit Runtime Sampler, and submits counts plus the IBM job id, physical qubits, CZ count and ISA
            hash. After the challenge window anyone can finalize; the requester can accept early or dispute to the arbiter. A solver that misses the
            deadline loses its bond to the requester.
          </p>
        </Section>

        <Section id="qubo" title="QUBO and QAOA">
          <p>
            A QUBO job minimises xᵀQx over binary x (up to 16 variables). The solver pre-optimises QAOA angles classically on a statevector (grid search,
            Nelder–Mead, layer interpolation for p = 2), builds the QAOA circuit, runs it on hardware and returns the counts, the lowest-energy sampled
            bitstring, the energy distribution and the angles. The portfolio tool turns Markowitz selection — choose exactly B assets, minimise
            risk·variance − return — into a QUBO, using daily closes from Chainlink equity feeds on Robinhood Chain.
          </p>
          <p>
            For problems this small a classical computer finds the optimum too. The value is a verifiable, on-chain-settled run on real hardware through
            an interface that scales as devices do.
          </p>
        </Section>

        <Section id="programs" title="Programs">
          <p>
            Developers register a circuit with <code className="text-fg">registerProgram(name, codeHash, uri, royaltyBps)</code>. Anyone runs it with{" "}
            <code className="text-fg">postProgramJob</code>; when the job completes, the market pays the developer the royalty (at most 20%) out of the
            reward, then the solver. Developers can pause a program or change the royalty for future runs.
          </p>
        </Section>

        <Section id="vault" title="Quantum vault">
          <p>
            Each signer slot stores a commitment to a WOTS+ one-time key (keccak256, w = 16, 67 chains, 2,144-byte signatures). A signer approves a batch
            by signing <code className="text-fg">signerDigest(batchDigest, slot, nextKey)</code>; the vault checks M distinct slots, rotates each to its
            next key and runs the calls atomically. Execution costs about 150k gas for 1-of-1 and 225k for 2-of-3 (Lamport needed about 680k).
          </p>
          <p>
            The optional recovery key is SLH-DSA-SHA2-128s (FIPS 205), a stateless hash-based signature that can sign many times. Its signature starts a
            replacement of the signer set that completes only after the delay chosen at creation (1 hour to 30 days); during the delay the current
            signers can cancel. Verification costs about 1.0M gas. Contract signatures (ERC-1271) work by approving a message hash through the vault.
          </p>
          <p>Keys never leave the browser. Never sign two different batches with the same one-time key; the app enforces this per key index.</p>
        </Section>

        <Section id="swap" title="Swap">
          <p>
            Cross-chain: party A locks with <code className="text-fg">sha256(secret)</code> and a long timelock; party B locks the counter-asset on the
            other chain with the same hash and a shorter timelock; A claims B's leg, revealing the secret on chain; B reuses it to claim A's leg. Same
            chain: a maker escrows what they give and names what they want; a taker fills atomically, partially when both sides are ETH or ERC-20.
          </p>
        </Section>

        <Section id="streams" title="Streams">
          <p>
            A sender escrows a deposit that accrues linearly from start to end, with an optional cliff. The recipient withdraws what has accrued at any
            time; either side can cancel, which pays the accrued part and refunds the rest.
          </p>
        </Section>

        <Section id="network" title="Nodes and registry">
          <p>
            Operators register with a stake and roles (entropy, solver, relayer). Each heartbeat refreshes their metadata with a compact snapshot of the
            IBM backends they reach: status, queue, median readout, 1q and 2q error, T1 and T2. The Backends tab reads it from chain. Stake unbonds after a
            delay; the owner can slash with a reason, paying the harmed party. Running a node:
          </p>
          <Code>{`git clone https://github.com/quditlive/qudit && cd qudit/node
cp .env.example .env   # IBM Quantum API key + instance CRN, node key, NETWORK
npm ci && npm start    # commits entropy, solves jobs, registers and heartbeats`}</Code>
        </Section>

        <Section id="sdk" title="Using it from code">
          <Code>{`interface IQuantumRandomOracle {
  function fee() external view returns (uint96);
  function requestRandomness(bytes32 seed, uint32 callbackGas) external payable returns (uint256);
}
// Implement onQuantumRandom(uint256 requestId, uint256 randomness); the oracle calls it.`}</Code>
          <Code>{`// A job spec is canonical JSON; the solver checks keccak256(json) == specHash.
const spec = { v: 1, kind: "qubo", qubo: { n, Q }, p: 1, shots: 2000, backend: "qpu" };
const json = JSON.stringify(spec);
await wallet.writeContract({ address: market, abi, functionName: "postJob",
  args: [zeroAddress, reward, keccak256(toBytes(json)), "data:application/json;base64," + btoa(json), deadline],
  value: reward });
// poll getJob(id) until status == Submitted (3), then read resultURI(id)`}</Code>
        </Section>

        <Section id="limits" title="Limits and risks">
          <ul className="list-disc space-y-2 pl-5">
            <li>Unaudited, experimental software. Use small amounts.</li>
            <li>Hardware time comes from IBM Quantum's free Open Plan (limited minutes per month); jobs wait while backends are in maintenance or queued.</li>
            <li>The chain cannot verify that a result came from a quantum computer. Evidence is published; disputes go to the arbiter (currently the deployer).</li>
            <li>Entropy providers are permissionless and bonded. Today one operator runs the only node, so the drand round is what keeps results unpredictable to that operator.</li>
            <li>The drand verifier follows RFC 9380 and was tested against real evmnet rounds, but it has not been audited.</li>
            <li>WOTS+ keys are one-time: losing track of which key index was used can lock a slot. Back up seeds and set a recovery key.</li>
            <li>Chainlink equity feeds pause outside US market hours and report total-return value; the portfolio tool is an illustration, not advice.</li>
          </ul>
        </Section>
      </div>
    </div>
  );
}
