import { Waves } from "../components/Waves";
import { Code } from "../components/ui";
import { useStats } from "../lib/useStats";
import { useWallet } from "../lib/wallet";
import { eth } from "../lib/format";

const MODULES = [
  {
    href: "#/compute",
    kicker: "01 · Compute",
    title: "A quantum cloud, paid on chain",
    body: "Circuits and QUBO optimisation run on IBM quantum hardware through our own transpiler. Rewards sit in escrow, bonded solvers return measured counts with the IBM job id, and developers earn royalties on published programs.",
    points: ["Playground, templates, live backend catalog", "QAOA portfolio picks from Chainlink stock prices", "Program registry with on-chain royalties"],
  },
  {
    href: "#/random",
    kicker: "02 · Randomness",
    title: "Quantum randomness for any contract",
    body: "Robinhood Chain has no VRF. Providers sample random circuits on a QPU, score them with cross-entropy benchmarking, extract with a Toeplitz hash, and commit a Merkle root before any request exists.",
    points: ["One call: requestRandomness()", "XEB-audited batches, Merkle reveal, slashing", "On-chain art minted from quantum randomness"],
  },
  {
    href: "#/vault",
    kicker: "03 · Vault",
    title: "Custody a quantum computer can't open",
    body: "A smart account controlled only by hash-based signatures generated in your browser: WOTS+ for daily use, M-of-N for teams, and an SLH-DSA (FIPS 205) break-glass key behind a timelock.",
    points: ["~150k gas per execution", "Post-quantum multisig and recovery", "Holds stock tokens, USDG, ETH, NFTs"],
  },
  {
    href: "#/swap",
    kicker: "04 · Swap",
    title: "Settlement without a bridge",
    body: "Hash-time-locked swaps across chains with a sha256 lock, and an on-chain offer book for stock tokens, USDG, ETH and NFTs. Drive either side from a quantum vault.",
    points: ["Cross-chain atomic swaps", "Partial fills for fungible pairs", "ERC-20, ERC-721, ERC-1155"],
  },
  {
    href: "#/streams",
    kicker: "05 · Streams",
    title: "Pay by the second",
    body: "Stream ETH or any ERC-20 with an optional cliff. Recipients withdraw what has accrued; either side can cancel and the split is exact.",
    points: ["Salaries, grants, solver retainers", "Escrowed up front", "Works from a quantum vault"],
  },
  {
    href: "#/network",
    kicker: "06 · Network",
    title: "Staked nodes, public activity",
    body: "Operators stake into a registry and publish which quantum backends they reach, with live queue and calibration in every heartbeat. A Qudit explorer and a testnet faucet sit alongside.",
    points: ["Node registry and leaderboard", "Protocol explorer", "Testnet faucet"],
  },
];

export function Home() {
  const s = useStats();
  const { deployment, chain } = useWallet();
  return (
    <div>
      <section className="relative overflow-hidden border-b border-line">
        <div className="grid-bg absolute inset-0" />
        <Waves className="absolute inset-0 h-full w-full opacity-70" />
        <div className="relative mx-auto max-w-6xl px-5 pb-24 pt-24 md:pt-32">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-line-2 bg-ink/70 px-3 py-1 font-mono text-xs text-mute">
            <span className="h-1.5 w-1.5 rounded-full bg-q" /> Built on Robinhood Chain
          </div>
          <h1 className="max-w-3xl text-5xl font-semibold leading-[1.05] tracking-tight md:text-7xl">
            The <span className="grad-text">quantum layer</span> for Robinhood Chain.
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-mute">
            Run circuits and optimisation on quantum hardware, pull audited quantum randomness into any contract, and hold, swap and stream your
            stock tokens under post-quantum keys. One protocol, settled on chain.
          </p>
          <div className="mt-9 flex flex-wrap gap-3">
            <a href="#/compute" className="rounded-lg bg-q px-5 py-2.5 text-sm font-medium text-ink hover:brightness-110">
              Run a circuit
            </a>
            <a href="#/vault" className="rounded-lg border border-line-2 bg-ink/60 px-5 py-2.5 text-sm font-medium text-fg hover:border-mute">
              Open a quantum vault
            </a>
          </div>
        </div>
      </section>

      <section className="border-b border-line bg-panel/40">
        <div className="mx-auto grid max-w-6xl grid-cols-2 divide-line px-5 md:grid-cols-4 md:divide-x">
          {[
            ["Randomness requests", s.requests?.toString()],
            ["Entropy slots ready", s.available?.toString()],
            ["Quantum jobs", s.jobs?.toString()],
            ["Randomness fee", s.fee !== undefined ? `${eth(s.fee)} ETH` : undefined],
          ].map(([k, v]) => (
            <div key={k} className="px-4 py-5 md:px-6">
              <div className="text-xs uppercase tracking-wider text-dim">{k}</div>
              <div className="mt-1 font-mono text-2xl text-fg">{v ?? "—"}</div>
            </div>
          ))}
        </div>
        <div className="mx-auto max-w-6xl px-5 pb-3 text-xs text-dim">
          {deployment ? `Live from ${chain.name}.` : `Not deployed on ${chain.name} yet — counters show once contracts are live.`}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 pt-20">
        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {MODULES.map((m) => (
            <a key={m.href} href={m.href} className="group flex flex-col rounded-2xl border border-line bg-panel p-6 transition hover:border-q/40">
              <div className="font-mono text-xs text-q">{m.kicker}</div>
              <h2 className="mt-3 text-xl font-semibold tracking-tight">{m.title}</h2>
              <p className="mt-3 text-sm leading-relaxed text-mute">{m.body}</p>
              <ul className="mt-5 space-y-1.5 text-sm text-fg/90">
                {m.points.map((p) => (
                  <li key={p} className="flex gap-2">
                    <span className="text-v">›</span>
                    {p}
                  </li>
                ))}
              </ul>
              <span className="mt-auto pt-6 text-sm text-q opacity-80 group-hover:opacity-100">Open →</span>
            </a>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 pt-24">
        <div className="grid gap-10 md:grid-cols-[1fr_1.1fr]">
          <div>
            <div className="font-mono text-xs uppercase tracking-[0.2em] text-q">Why Robinhood Chain</div>
            <h2 className="mt-3 text-3xl font-semibold tracking-tight">Real assets on chain need security that lasts.</h2>
            <div className="mt-6 space-y-5 text-[15px] leading-relaxed text-mute">
              <p>
                <span className="text-fg">Stock tokens are long-term holdings.</span> Every ECDSA wallet holding them is a future target for a large
                quantum computer. Hash-based keys don't have that weakness.
              </p>
              <p>
                <span className="text-fg">There is no VRF here.</span> Games, raffles and fair launches on Robinhood Chain have no verifiable
                randomness source today. Qudit provides one, and its entropy comes from quantum measurement.
              </p>
              <p>
                <span className="text-fg">L2 gas makes it practical.</span> A post-quantum signature is kilobytes, not 65 bytes. On an L2 that
                costs cents, which is why this is built here and not on L1.
              </p>
            </div>
          </div>
          <div>
            <div className="mb-3 text-sm text-mute">Add quantum randomness to your contract:</div>
            <Code>{`interface IQuantumRandomOracle {
  function fee() external view returns (uint96);
  function requestRandomness(bytes32 seed, uint32 callbackGas)
    external payable returns (uint256 requestId);
}

contract Raffle {
  IQuantumRandomOracle oracle;

  function draw() external payable {
    oracle.requestRandomness{value: msg.value}(
      keccak256(abi.encode(block.number, msg.sender)), 150_000);
  }

  function onQuantumRandom(uint256 id, uint256 rnd) external {
    require(msg.sender == address(oracle));
    winner = players[rnd % players.length];
  }
}`}</Code>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 pt-24">
        <div className="font-mono text-xs uppercase tracking-[0.2em] text-q">Trust model, stated plainly</div>
        <h2 className="mt-3 text-3xl font-semibold tracking-tight">What the chain proves, and what it can't.</h2>
        <div className="mt-8 overflow-hidden rounded-2xl border border-line">
          <table className="w-full text-left text-sm">
            <thead className="bg-panel-2 text-xs uppercase tracking-wider text-mute">
              <tr>
                <th className="px-5 py-3 font-medium">Module</th>
                <th className="px-5 py-3 font-medium">Enforced on chain</th>
                <th className="px-5 py-3 font-medium">Checked off chain</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              <tr>
                <td className="px-5 py-4 text-fg">Vault</td>
                <td className="px-5 py-4 text-mute">Every WOTS+ and SLH-DSA signature, M-of-N threshold, key rotation, recovery timelock</td>
                <td className="px-5 py-4 text-mute">Nothing — but you must back up your seed</td>
              </tr>
              <tr>
                <td className="px-5 py-4 text-fg">Randomness</td>
                <td className="px-5 py-4 text-mute">Values committed before requests, Merkle reveal, slashing on timeout</td>
                <td className="px-5 py-4 text-mute">That a batch came from a QPU: the transcript publishes the IBM job id, circuit seed and XEB score; IBM job details are visible to the operator</td>
              </tr>
              <tr>
                <td className="px-5 py-4 text-fg">Compute</td>
                <td className="px-5 py-4 text-mute">Escrow, solver bonds, deadlines, challenge window</td>
                <td className="px-5 py-4 text-mute">That results came from the named backend (disputes go to an arbiter)</td>
              </tr>
              <tr>
                <td className="px-5 py-4 text-fg">Swap · Streams</td>
                <td className="px-5 py-4 text-mute">Everything: escrow, hash locks, timelocks, pro-rata fills, accrual</td>
                <td className="px-5 py-4 text-mute">The other chain's leg of a cross-chain swap</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
