import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { erc20Abi, formatEther, formatUnits, type Address, type Hex } from "viem";
import { QuditField } from "../components/landing/QuditField";
import { Terminal } from "../components/landing/Terminal";
import { IsoStack } from "../components/landing/IsoStack";
import { HeroLive } from "../components/HeroLive";
import { Code } from "../components/ui";
import { ABI, deploymentFor } from "../lib/contracts";
import { rhMainnet, rhTestnet, type SupportedChain } from "../lib/chains";
import { buildScript, type Feature, type Line } from "../lib/landing";
import { clientFor, useWallet } from "../lib/wallet";
import { errMsg } from "../lib/format";
import { REPO_URL, X_URL } from "../App";
import { TokenCA } from "../components/TokenCA";

// ------------------------------------------------------------------ helpers

function Reveal({ children, className = "", delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          el.classList.add("in");
          io.disconnect();
        }
      },
      { threshold: 0.12 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={`reveal ${className}`} style={{ transitionDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

function Kicker({ children, light }: { children: ReactNode; light?: boolean }) {
  return (
    <div className={`flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] ${light ? "text-v-deep" : "text-q"}`}>
      <span className={`h-2 w-2 ${light ? "bg-v-deep" : "bg-q"}`} />
      {children}
    </div>
  );
}

const fmt = (n?: bigint) => (n === undefined ? undefined : Number(n).toLocaleString("en-US"));

/** Live counters for one network, read from its own RPC whatever network the header selects. */
function useNetCounters(chain: SupportedChain) {
  const [v, setV] = useState<{ requests?: bigint; jobs?: bigint; slots?: bigint; err?: string }>({});
  useEffect(() => {
    const d = deploymentFor(chain.id);
    if (!d) return;
    const c = clientFor(chain);
    let stop = false;
    const load = () =>
      Promise.all([
        c.readContract({ address: d.QuantumRandomOracle, abi: ABI.oracle, functionName: "requestCount" }),
        c.readContract({ address: d.QuantumComputeMarket, abi: ABI.market, functionName: "jobCount" }),
        c.readContract({ address: d.QuantumRandomOracle, abi: ABI.oracle, functionName: "availableSlots" }),
      ]).then(
        ([requests, jobs, slots]) => !stop && setV({ requests: requests as bigint, jobs: jobs as bigint, slots: slots as bigint }),
        (e) => !stop && setV((o) => ({ ...o, err: errMsg(e) })),
      );
    load();
    const t = setInterval(load, 30000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [chain]);
  return v;
}

function Num({ v, err, className = "" }: { v?: string; err?: string; className?: string }) {
  if (v !== undefined) return <span className={className}>{v}</span>;
  if (err)
    return (
      <span className={`${className} opacity-50`} title={`Could not read the chain: ${err}`}>
        —
      </span>
    );
  return <span className={`inline-block h-[0.8em] w-[1.6em] animate-pulse rounded bg-current align-baseline opacity-20 ${className}`} />;
}

// ------------------------------------------------------------------ hero

function Hero() {
  return (
    <section className="relative overflow-hidden bg-ink">
      <QuditField className="absolute inset-0 h-full w-full" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-ink to-transparent" />
      <div className="relative mx-auto flex min-h-[min(80vh,820px)] max-w-5xl flex-col items-center justify-center px-5 pb-28 pt-24 text-center">
        <a
          href="/random"
          className="mb-8 inline-flex items-center gap-2 rounded-full border border-line-2 bg-ink/70 px-3.5 py-1.5 font-mono text-[11px] text-mute backdrop-blur hover:text-fg"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-q" /> Live on Robinhood Chain mainnet <span className="text-q">→</span>
        </a>
        <h1 className="text-[13vw] font-medium leading-[0.98] tracking-[-0.035em] sm:text-7xl md:text-8xl">
          The quantum layer
          <br />
          <span className="text-mute">for Robinhood Chain.</span>
        </h1>
        <p className="mt-8 max-w-xl text-lg leading-relaxed text-mute">
          Quantum hardware, quantum randomness and quantum-safe custody,
          <br className="hidden sm:block" /> settled by contracts anyone can read.
        </p>
        <div className="mt-10 flex flex-wrap justify-center gap-3">
          <a href="/compute" className="rounded-lg bg-q px-5 py-2.5 text-sm font-medium text-ink hover:brightness-110">
            Open the app
          </a>
          <a href="/#live" className="rounded-lg border border-line-2 bg-ink/60 px-5 py-2.5 text-sm font-medium text-fg backdrop-blur hover:border-mute">
            Watch it run
          </a>
        </div>
        <TokenCA className="mt-8" />
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ two networks, split cards

function NetCards() {
  const main = useNetCounters(rhMainnet);
  const test = useNetCounters(rhTestnet);
  const { setChain } = useWallet();
  return (
    <section className="grid md:grid-cols-2">
      <div className="bg-v-deep px-6 py-12 text-white sm:px-10 lg:px-16">
        <div className="mx-auto flex max-w-xl flex-wrap items-start justify-between gap-8">
          <div className="max-w-56">
            <div className="text-3xl font-medium tracking-tight">Mainnet</div>
            <p className="mt-2 text-[15px] leading-snug text-white/80">Real ETH, real stock tokens. For apps and holdings that matter.</p>
            <a href="/random" onClick={() => setChain(rhMainnet)} className="mt-8 inline-flex items-center gap-2 text-[15px] font-medium transition-all hover:gap-3">
              Use mainnet <span>→</span>
            </a>
          </div>
          <div>
            <div className="text-7xl font-light tracking-tight lg:text-8xl">
              <Num v={fmt(main.requests)} err={main.err} />
            </div>
            <p className="mt-1 max-w-48 text-[13px] leading-snug text-white/75">
              randomness requests served and {fmt(main.jobs) ?? "…"} quantum jobs posted, read live from mainnet
            </p>
          </div>
        </div>
      </div>
      <div className="bg-paper px-6 py-12 text-graphite sm:px-10 lg:px-16">
        <div className="mx-auto flex max-w-xl flex-wrap items-start justify-between gap-8">
          <div className="max-w-56">
            <div className="text-3xl font-medium tracking-tight">Testnet</div>
            <p className="mt-2 text-[15px] leading-snug text-slate">Free test ETH, same contracts, same quantum hardware. Try everything first.</p>
            <a href="/faucet" onClick={() => setChain(rhTestnet)} className="mt-8 inline-flex items-center gap-2 text-[15px] font-medium transition-all hover:gap-3">
              Get test ETH <span>→</span>
            </a>
          </div>
          <div>
            <div className="text-7xl font-light tracking-tight lg:text-8xl">
              <Num v={fmt(test.slots)} err={test.err} />
            </div>
            <p className="mt-1 max-w-48 text-[13px] leading-snug text-slate">
              quantum random values committed and waiting, {fmt(test.jobs) ?? "…"} jobs posted on testnet
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

const TICKER = [
  "IBM Heron QPUs",
  "drand evmnet · BLS checked on chain",
  "XEB samples on chain",
  "WOTS+ one-time keys",
  "SLH-DSA · FIPS 205",
  "QAOA on Chainlink stock prices",
  "sha256 hash-time locks",
  "ERC-20 · ERC-721 · ERC-1155",
  "per-second streams",
  "bonded, slashable providers",
  "verified on Sourcify",
  "MIT licensed",
];

function Ticker() {
  const row = [...TICKER, ...TICKER];
  return (
    <div className="overflow-hidden border-y border-line bg-ink py-4">
      <div className="marquee flex w-max gap-10 whitespace-nowrap font-mono text-xs uppercase tracking-[0.16em] text-mute">
        {row.map((t, i) => (
          <span key={i} className="flex items-center gap-10" aria-hidden={i >= TICKER.length}>
            {t} <span className="text-v">◆</span>
          </span>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ the gap (light)

function Problem() {
  return (
    <section className="bg-paper text-graphite">
      <div className="mx-auto grid max-w-6xl items-center gap-14 px-5 py-24 md:py-32 lg:grid-cols-[1fr_1.1fr]">
        <Reveal className="order-2 rounded-2xl bg-ink lg:order-1">
          <HeroLive />
        </Reveal>
        <Reveal className="order-1 lg:order-2">
          <Kicker light>The gap</Kicker>
          <h2 className="mt-5 text-5xl font-medium leading-[1.02] tracking-[-0.03em] md:text-6xl">Robinhood Chain has no randomness of its own.</h2>
          <p className="mt-6 max-w-lg text-lg leading-relaxed text-slate">
            On Robinhood Chain <code className="rounded bg-paper-2 px-1.5 py-0.5 font-mono text-[0.85em]">block.prevrandao</code> returns a constant, and
            its docs tell builders to use a dedicated oracle. <span className="text-graphite">Qudit is that oracle</span>, and its entropy is measured on
            quantum hardware.
          </p>
          <div className="mt-10 flex items-end gap-4">
            <span className="text-8xl font-light leading-none tracking-tight">256</span>
            <span className="pb-2 font-mono text-[11px] uppercase tracking-[0.16em] text-slate">
              bits per request, mixed from
              <br />
              quantum providers and drand
            </span>
          </div>
          <p className="mt-6 text-[15px] text-slate">
            <span className="lg:hidden">Below</span>
            <span className="hidden lg:inline">Left</span>: the latest value on the network you have selected, straight from the oracle contract.{" "}
            <a href="/random" className="text-v-deep underline decoration-dotted underline-offset-4">
              Verify it yourself
            </a>
            .
          </p>
        </Reveal>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ live terminals

const FEATURES: { k: Feature; name: string; line: string; href: string }[] = [
  { k: "random", name: "Randomness", line: "Quantum entropy plus a drand round, checked on chain", href: "/random" },
  { k: "compute", name: "Compute", line: "Circuits on IBM quantum hardware, paid from escrow", href: "/compute" },
  { k: "vault", name: "Vault", line: "Smart accounts under hash-based, post-quantum keys", href: "/vault" },
  { k: "swap", name: "Swap", line: "Offer book and cross-chain hash-time locks", href: "/swap" },
  { k: "streams", name: "Streams", line: "ETH or tokens paid by the second", href: "/streams" },
  { k: "network", name: "Network", line: "Staked nodes, heartbeats, entropy providers", href: "/network" },
];

function LiveModules() {
  const { publicClient, deployment, chain } = useWallet();
  const [f, setF] = useState<Feature>("random");
  const [lines, setLines] = useState<Line[]>();
  const [nonce, setNonce] = useState(0);
  const auto = useRef(true);

  useEffect(() => {
    let stop = false;
    setLines(undefined);
    buildScript(f, publicClient, deployment, chain).then(
      (l) => !stop && setLines(l),
      (e) => !stop && setLines([{ k: "err", t: `error: ${errMsg(e)}` }]),
    );
    return () => {
      stop = true;
    };
  }, [f, publicClient, deployment, chain, nonce]);

  // When a session ends, move on to the next module (until the visitor picks one); otherwise replay with a fresh read.
  const onReplay = useCallback(() => {
    if (auto.current) setF((x) => FEATURES[(FEATURES.findIndex((y) => y.k === x) + 1) % FEATURES.length].k);
    else setNonce((n) => n + 1);
  }, []);

  const cur = FEATURES.find((x) => x.k === f)!;
  return (
    <section id="live" className="scroll-mt-28 bg-ink">
      <div className="mx-auto max-w-6xl px-5 py-24 md:py-32">
        <Reveal>
          <Kicker>Running now</Kicker>
          <h2 className="mt-5 max-w-3xl text-5xl font-medium leading-[1.02] tracking-[-0.03em] md:text-6xl">
            Every module, live. <span className="text-mute">Nothing staged.</span>
          </h2>
          <p className="mt-6 max-w-2xl text-lg leading-relaxed text-mute">
            Each session below is read from {chain.name} the moment it plays. The commands are real Foundry <code className="font-mono text-fg">cast</code>{" "}
            calls against the public RPC: paste one into your terminal and you get the same answer.
          </p>
        </Reveal>
        <div className="mt-12 grid gap-6 lg:grid-cols-[0.8fr_1.4fr]">
          <div className="no-scrollbar fade-x flex gap-2 overflow-x-auto lg:flex-col lg:gap-0 lg:overflow-visible lg:[mask-image:none]">
            {FEATURES.map((x, i) => (
              <button
                key={x.k}
                onClick={() => {
                  auto.current = false;
                  setF(x.k);
                }}
                className={`group shrink-0 rounded-lg px-3 py-2 text-left transition lg:rounded-none lg:border-t lg:border-line lg:px-0 lg:py-4 ${
                  f === x.k ? "bg-panel-2 lg:bg-transparent" : ""
                }`}
              >
                <div className="flex items-baseline gap-3">
                  <span className={`font-mono text-[11px] ${f === x.k ? "text-q" : "text-dim"}`}>0{i + 1}</span>
                  <span className={`text-lg font-medium tracking-tight lg:text-xl ${f === x.k ? "text-fg" : "text-mute group-hover:text-fg"}`}>{x.name}</span>
                </div>
                <div className={`mt-1 hidden pl-7 text-sm lg:block ${f === x.k ? "text-mute" : "text-dim"}`}>{x.line}</div>
              </button>
            ))}
          </div>
          <div className="min-w-0">
            <Terminal title={`qudit · ${cur.name.toLowerCase()} · ${chain.name}`} lines={lines} onReplay={onReplay} />
            <div className="mt-3 flex flex-wrap justify-between gap-2 font-mono text-[11px] text-dim">
              <span>Switch network at the top right to replay on the other chain.</span>
              <a href={cur.href} className="text-q hover:underline">
                Open {cur.name} →
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ why robinhood chain (light)

/** The mainnet SLH-DSA recovery from the end-to-end run (README, on-chain record). Read live: gas used and fee paid. */
const PQ_TX: Hex = "0x335d60152c2192a23bab5d003516c78f3a9b35e4c910c00edc93e731819a56ea";
/** Chainlink ETH/USD on Robinhood Chain mainnet (same feed list as lib/prices.ts). */
const ETH_USD: Address = "0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9";
const LATEST_ROUND = [
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
] as const;

function usePqCost() {
  const [v, setV] = useState<{ gas?: bigint; fee?: bigint; usd?: number; err?: string }>({});
  useEffect(() => {
    const c = clientFor(rhMainnet);
    Promise.all([c.getTransactionReceipt({ hash: PQ_TX }), c.readContract({ address: ETH_USD, abi: LATEST_ROUND, functionName: "latestRoundData" })]).then(
      ([r, p]) => {
        const fee = r.gasUsed * r.effectiveGasPrice;
        setV({ gas: r.gasUsed, fee, usd: (Number(formatEther(fee)) * Number(p[1])) / 1e8 });
      },
      (e) => setV({ err: errMsg(e) }),
    );
  }, []);
  return v;
}

const WHY: [string, string, string][] = [
  [
    "Mechanism",
    "An Arbitrum L2 that settles on Ethereum.",
    "Robinhood Chain's sequencer gives transactions a fast soft confirmation, then posts them to Ethereum in blobs for hard finality. Qudit's contracts run there as ordinary Solidity. Quantum work happens off chain and comes back as data the contracts check.",
  ],
  [
    "Function",
    "Three things the chain lacks.",
    "Randomness contracts can rely on, a wallet-paid path to quantum hardware, and custody under hash-based keys that quantum computers are not known to break.",
  ],
  [
    "Goal",
    "Assets you can hold for decades.",
    "Stock tokens are long-term holdings. ECDSA keys are expected to fall to a large enough quantum computer; WOTS+ and SLH-DSA rest only on hash functions. Qudit lets that value move under keys built for that future.",
  ],
  [
    "How",
    "Commit first, reveal later, check everything.",
    "Providers commit quantum values before any request exists. Each request takes up to 3 of them plus a future drand round. The contract checks every reveal against its commitment and the drand BLS signature, and slashes whoever stays silent.",
  ],
  [
    "For whom",
    "Holders, builders, operators.",
    "Holders of stock tokens and USDG who want post-quantum custody. Builders of games, raffles and fair launches who need randomness. Developers who want IBM hardware from a wallet. Operators who earn by providing entropy or solving jobs.",
  ],
  [
    "Why here",
    "Real-world assets, gas cheap enough.",
    "Robinhood Chain is built for tokenized equities and ETFs, so quantum-safe custody protects real value here. Post-quantum signatures are kilobytes and over a million gas to verify; on this L2 that is affordable (live number above). Chainlink stock feeds on chain feed the QAOA optimizer.",
  ],
];

function WhyRobinhood() {
  const pq = usePqCost();
  return (
    <section className="bg-paper text-graphite">
      <div className="mx-auto max-w-6xl px-5 py-24 md:py-32">
        <div className="grid items-center gap-14 lg:grid-cols-[0.9fr_1.1fr]">
          <Reveal>
            <IsoStack />
          </Reveal>
          <Reveal>
            <Kicker light>Why Robinhood Chain</Kicker>
            <h2 className="mt-5 text-5xl font-medium leading-[1.02] tracking-[-0.03em] md:text-6xl">
              Real stocks on chain.
              <br />
              <span className="text-slate">Keys that outlast them.</span>
            </h2>
            <p className="mt-6 max-w-lg text-lg leading-relaxed text-slate">
              Robinhood Chain is a permissionless Ethereum L2 built for tokenized real-world assets. Anyone can deploy to it, which is how Qudit lives
              there: independent, open source, and not affiliated with Robinhood.
            </p>
            <div className="mt-10 flex flex-wrap items-end gap-x-5 gap-y-2">
              <span className="text-7xl font-light leading-none tracking-tight md:text-8xl">
                {pq.usd !== undefined ? `$${pq.usd < 0.01 ? pq.usd.toFixed(4) : pq.usd.toFixed(2)}` : <Num err={pq.err} />}
              </span>
              <span className="pb-1 font-mono text-[11px] uppercase leading-relaxed tracking-[0.16em] text-slate">
                to verify one SLH-DSA signature on mainnet
                <br />
                {pq.gas !== undefined && pq.fee !== undefined
                  ? `${Number(pq.gas).toLocaleString("en-US")} gas · ${formatEther(pq.fee)} ETH paid`
                  : pq.err
                    ? "could not read the receipt"
                    : "reading the receipt…"}
              </span>
            </div>
            <p className="mt-3 text-[13px] text-slate">
              Fee from the receipt of{" "}
              <a href={`https://robinhoodchain.blockscout.com/tx/${PQ_TX}`} target="_blank" rel="noreferrer" className="underline decoration-dotted underline-offset-4">
                our recovery transaction
              </a>
              , priced with the Chainlink ETH/USD feed on Robinhood Chain right now.
            </p>
          </Reveal>
        </div>

        <div className="mt-24 grid gap-x-12 sm:grid-cols-2 lg:grid-cols-3">
          {WHY.map(([label, title, body], i) => (
            <Reveal key={label} delay={i * 60} className="border-t border-paper-line py-8">
              <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-v-deep">{label}</div>
              <h3 className="mt-3 text-2xl font-medium leading-tight tracking-tight">{title}</h3>
              <p className="mt-3 text-[15px] leading-relaxed text-slate">{body}</p>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ testnet vs mainnet (dark)

const COMPARE: [string, string, string][] = [
  ["Gas", "Free test ETH from the faucet", "Real ETH, bridged or bought"],
  ["Assets", "Test tokens with no value", "Stock tokens (NVDA, TSLA, SPY…) and USDG"],
  ["Quantum hardware", "Real IBM QPUs", "Real IBM QPUs"],
  ["Randomness bonds", "Test ETH at stake", "Real ETH at stake, slashed to the requester"],
  ["Contracts", "Same code; new versions land here first", "Same code, after a full testnet run"],
  ["Use it for", "Learning, integrating, breaking things", "Production apps and real holdings"],
];

function TwoNetworks() {
  return (
    <section className="bg-ink">
      <div className="mx-auto max-w-6xl px-5 py-24 md:py-32">
        <Reveal>
          <Kicker>Testnet and mainnet</Kicker>
          <h2 className="mt-5 max-w-4xl text-5xl font-medium leading-[1.02] tracking-[-0.03em] md:text-6xl">
            Try it for free. <span className="text-mute">Use it for real.</span>
          </h2>
        </Reveal>
        <div className="mt-12 grid gap-12 lg:grid-cols-[1fr_1.15fr]">
          <Reveal className="space-y-6 text-[17px] leading-relaxed text-mute">
            <p>
              <span className="text-fg">Why not mainnet only?</span> Every action on mainnet costs real ETH: the fee for a random number, the reward for a
              quantum job, the gas to open a vault. To try one feature you would first have to buy ETH, bridge it to Robinhood Chain, and then pay for
              every mistake while you learn.
            </p>
            <p>
              <span className="text-fg">Testnet removes that step.</span> Take free test ETH from the faucet and run a Bell circuit, open a vault, stream
              a payment. The contracts are the same and the quantum jobs still run on real IBM hardware, so what you see is what mainnet does.
            </p>
            <p>
              <span className="text-fg">Builders need it too.</span> Wire your contract's <code className="font-mono text-[0.85em] text-fg">onQuantumRandom</code>{" "}
              callback against testnet, watch it settle, then point it at mainnet. We follow the same rule: every new contract version is deployed and run
              end to end on testnet before mainnet.
            </p>
            <p>Switch with the network selector at the top right. With the same wallet, your address is the same on both.</p>
          </Reveal>
          <Reveal delay={100} className="min-w-0">
            <div className="overflow-hidden rounded-2xl border border-line">
              <div className="hidden grid-cols-[0.9fr_1fr_1fr] bg-panel-2 font-mono text-[11px] uppercase tracking-[0.14em] sm:grid">
                <div className="px-4 py-3 text-dim" />
                <div className="px-4 py-3 text-mute">Testnet · 46630</div>
                <div className="px-4 py-3 text-q">Mainnet · 4663</div>
              </div>
              {COMPARE.map(([k, t, m], i) => (
                <div key={k} className={`grid grid-cols-2 text-sm sm:grid-cols-[0.9fr_1fr_1fr] ${i ? "border-t border-line" : "sm:border-t sm:border-line"}`}>
                  <div className="col-span-2 px-4 pt-3.5 font-mono text-[11px] uppercase tracking-[0.14em] text-dim sm:col-span-1 sm:py-3.5 sm:font-sans sm:text-sm sm:normal-case sm:tracking-normal">{k}</div>
                  <div className="px-4 py-3.5 pt-1.5 text-mute sm:pt-3.5">
                    <span className="block font-mono text-[10px] text-dim sm:hidden">Testnet</span>
                    {t}
                  </div>
                  <div className="px-4 py-3.5 pt-1.5 text-fg sm:pt-3.5">
                    <span className="block font-mono text-[10px] text-q sm:hidden">Mainnet</span>
                    {m}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-5 flex flex-wrap gap-3">
              <a href="/faucet" className="rounded-lg border border-line-2 px-4 py-2 text-sm text-fg hover:border-mute">
                Get test ETH →
              </a>
              <a href="/docs" className="rounded-lg px-4 py-2 text-sm text-mute hover:text-fg">
                Read the docs
              </a>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ how a random number is made

const STEPS: [string, string][] = [
  ["Commit", "Providers run random circuits on IBM QPUs and commit a Merkle root of the values, with every raw sample, before any request exists."],
  ["Request", "A contract calls requestRandomness() and pays the fee. The oracle assigns up to 3 providers and a drand round still in the future."],
  ["Reveal", "Providers reveal their values with Merkle proofs. The drand signature is checked by a BLS pairing inside the EVM."],
  ["Settle", "The contract mixes every reveal with the drand value and calls you back. A provider that stays silent loses its bond to you."],
  ["Verify", "Anyone can recompute each batch's XEB score from the on-chain samples and replay any request, step by step."],
];

function HowItWorks() {
  return (
    <section className="border-t border-line bg-ink">
      <div className="mx-auto max-w-6xl px-5 py-24 md:py-32">
        <Reveal>
          <Kicker>How it works</Kicker>
          <h2 className="mt-5 text-5xl font-medium leading-[1.02] tracking-[-0.03em] md:text-6xl">
            One random number, <span className="text-mute">start to finish.</span>
          </h2>
        </Reveal>
        <ol className="mt-14">
          {STEPS.map(([t, b], i) => (
            <li key={t}>
              <Reveal delay={i * 50} className="grid gap-2 border-t border-line py-7 md:grid-cols-[6rem_14rem_1fr] md:items-baseline">
                <span className="font-mono text-xs text-q">0{i + 1}</span>
                <span className="text-2xl font-medium tracking-tight">{t}</span>
                <span className="max-w-2xl text-[15px] leading-relaxed text-mute">{b}</span>
              </Reveal>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ builders + trust (light)

const TRUST: [string, string, string][] = [
  ["Vault", "Every WOTS+ and SLH-DSA signature, M-of-N threshold, key rotation, recovery timelock.", "Nothing, but you must back up your seed."],
  [
    "Randomness",
    "Commitments before requests, Merkle reveals, the drand BLS signature, slashing on timeout.",
    "That a batch came from a QPU. Its samples, circuit seed and IBM job id are on chain so anyone can recompute the XEB score; the IBM job itself is visible only to its operator.",
  ],
  ["Compute", "Escrow, solver bonds, deadlines, challenge window.", "That results came from the named backend. Disputes go to an arbiter."],
  ["Swap · Streams", "Everything: escrow, hash locks, timelocks, pro-rata fills, accrual.", "The other chain's leg of a cross-chain swap."],
];

function Builders() {
  return (
    <section className="bg-paper text-graphite">
      <div className="mx-auto max-w-6xl px-5 py-24 md:py-32">
        <div className="grid gap-12 lg:grid-cols-[1fr_1.1fr]">
          <Reveal>
            <Kicker light>For builders</Kicker>
            <h2 className="mt-5 text-5xl font-medium leading-[1.02] tracking-[-0.03em] md:text-6xl">
              One call. <span className="text-slate">A callback with 256 bits.</span>
            </h2>
            <p className="mt-6 max-w-md text-lg leading-relaxed text-slate">
              No subscription and no API key. Pay the fee in ETH, get the value delivered to your contract, and keep the full transcript on chain for
              anyone to audit.
            </p>
          </Reveal>
          <Reveal delay={100} className="min-w-0">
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
          </Reveal>
        </div>

        <Reveal className="mt-24">
          <Kicker light>Trust model, stated plainly</Kicker>
          <h3 className="mt-5 text-3xl font-medium tracking-tight md:text-4xl">What the chain proves, and what it can't.</h3>
        </Reveal>
        <div className="mt-8 grid gap-x-12 md:grid-cols-2">
          {TRUST.map(([m, on, off]) => (
            <Reveal key={m} className="border-t border-paper-line py-7">
              <div className="text-xl font-medium tracking-tight">{m}</div>
              <div className="mt-3 grid gap-3 text-[14px] leading-relaxed sm:grid-cols-2">
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-q-deep">Enforced on chain</div>
                  <p className="mt-1 text-slate">{on}</p>
                </div>
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-v-deep">Checked off chain</div>
                  <p className="mt-1 text-slate">{off}</p>
                </div>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ $QUDIT pays for compute

/** Mainnet figures for $QUDIT compute, read live: jobs paid in $QUDIT, escrow held, node minimum, bond. */
function useQuditCompute() {
  const [v, setV] = useState<{ jobs?: number; settled?: number; escrow?: bigint; min?: bigint; bondBps?: number; err?: string }>({});
  useEffect(() => {
    const d = deploymentFor(rhMainnet.id);
    if (!d?.QUDIT) return;
    const c = clientFor(rhMainnet);
    const m = { address: d.QuantumComputeMarket, abi: ABI.market } as const;
    let stop = false;
    (async () => {
      const [n, bps, escrow] = await Promise.all([
        c.readContract({ ...m, functionName: "jobCount" }) as Promise<bigint>,
        c.readContract({ ...m, functionName: "bondBps" }) as Promise<number>,
        c.readContract({ address: d.QUDIT!, abi: erc20Abi, functionName: "balanceOf", args: [d.QuantumComputeMarket] }),
      ]);
      let jobs = 0, settled = 0;
      for (let id = n - 1n; id >= 0n && id >= n - 200n; id--) {
        const j = (await c.readContract({ ...m, functionName: "getJob", args: [id] })) as { token: Address; status: number };
        if (j.token.toLowerCase() !== d.QUDIT!.toLowerCase()) continue;
        jobs++;
        if (j.status === 5) settled++;
      }
      let min: bigint | undefined;
      if (d.NodeRegistry) {
        const reg = { address: d.NodeRegistry, abi: ABI.registry } as const;
        const count = (await c.readContract({ ...reg, functionName: "operatorCount" })) as bigint;
        const ops = (await c.readContract({ ...reg, functionName: "operators", args: [0n, count] })) as Address[];
        for (const op of ops) {
          const node = (await c.readContract({ ...reg, functionName: "getNode", args: [op] })) as { metadata: string; stake: bigint };
          if (node.stake === 0n) continue;
          try {
            for (const a of JSON.parse(node.metadata).accepts ?? [])
              if (typeof a.token === "string" && a.token.toLowerCase() === d.QUDIT!.toLowerCase()) {
                const x = BigInt(a.min);
                if (min === undefined || x < min) min = x;
              }
          } catch {}
        }
      }
      if (!stop) setV({ jobs, settled, escrow, min, bondBps: Number(bps) });
    })().catch((e) => !stop && setV({ err: errMsg(e) }));
    return () => {
      stop = true;
    };
  }, []);
  return v;
}

const qd = (x?: bigint) => (x === undefined ? undefined : Number(formatUnits(x, 18)).toLocaleString("en-US", { maximumFractionDigits: 2 }));

const QUDIT_STEPS: [string, string][] = [
  ["Approve", "Your wallet lets the market pull the exact reward. Nothing else."],
  ["Post", "The reward sits in escrow with your circuit or QUBO. A solver bonds a share of it in $QUDIT to claim the job."],
  ["Settle", "The job runs on IBM quantum hardware. The solver is paid when the result settles; if it misses the deadline, you take back the reward and its bond."],
];

function QuditCompute() {
  const v = useQuditCompute();
  const facts: [string, string | undefined, string][] = [
    ["Jobs paid in $QUDIT", v.jobs === undefined ? undefined : String(v.jobs), v.settled === undefined ? "" : `${v.settled} settled`],
    ["$QUDIT in escrow", qd(v.escrow), "held by the market contract now"],
    ["Node minimum", v.min === undefined ? (v.jobs === undefined ? undefined : "—") : qd(v.min), v.min === undefined ? "no node has published one yet" : "$QUDIT per job, from NodeRegistry"],
    ["Solver bond", v.bondBps === undefined ? undefined : `${v.bondBps / 100}%`, "of the reward, posted in $QUDIT"],
  ];
  return (
    <section className="border-t border-line bg-ink">
      <div className="mx-auto max-w-6xl px-5 py-24 md:py-32">
        <div className="grid gap-12 lg:grid-cols-[1fr_1fr] lg:items-start">
          <Reveal>
            <Kicker>$QUDIT utility</Kicker>
            <h2 className="mt-5 text-5xl font-medium leading-[1.02] tracking-[-0.03em] md:text-6xl">
              Quantum compute, <span className="text-mute">paid in $QUDIT.</span>
            </h2>
            <p className="mt-6 max-w-md text-lg leading-relaxed text-mute">
              Post a circuit or an optimization problem with the reward in $QUDIT. The same escrow contract that settles ETH jobs holds it until the
              result is in.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href="/compute?pay=qudit" className="rounded-lg bg-q px-5 py-2.5 text-sm font-medium text-ink hover:brightness-110">
                Run a circuit in $QUDIT
              </a>
              <a href="/compute?tab=optimize&pay=qudit" className="rounded-lg border border-line-2 px-5 py-2.5 text-sm font-medium text-fg hover:border-mute">
                Solve a QUBO in $QUDIT
              </a>
            </div>
            <TokenCA className="mt-6" compact />
          </Reveal>
          <Reveal delay={100} className="min-w-0">
            <div className="overflow-hidden rounded-2xl border border-line bg-panel">
              <div className="flex items-center justify-between border-b border-line px-5 py-3 font-mono text-[11px] text-dim">
                <span>Robinhood Chain · live</span>
                <span className="text-q">QuantumComputeMarket</span>
              </div>
              <div className="grid grid-cols-2">
                {facts.map(([k, val, sub], i) => (
                  <div key={k} className={`px-5 py-5 ${i % 2 === 0 ? "border-r border-line" : ""} ${i < 2 ? "border-b border-line" : ""}`}>
                    <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-dim">{k}</div>
                    <div className="mt-2">
                      <Num v={val} err={v.err} className="text-3xl" />
                    </div>
                    <div className="mt-1 text-xs text-dim">{sub}</div>
                  </div>
                ))}
              </div>
            </div>
            <ol className="mt-6">
              {QUDIT_STEPS.map(([t, b], i) => (
                <li key={t} className="grid grid-cols-[2.5rem_5.5rem_1fr] items-baseline gap-2 border-t border-line py-4">
                  <span className="font-mono text-xs text-q">0{i + 1}</span>
                  <span className="font-medium">{t}</span>
                  <span className="text-[14px] leading-relaxed text-mute">{b}</span>
                </li>
              ))}
            </ol>
          </Reveal>
        </div>
      </div>
    </section>
  );
}

function Closing() {
  return (
    <section className="bg-ink">
      <div className="mx-auto max-w-6xl px-5 py-28 md:py-40">
        <Reveal>
          <h2 className="text-5xl font-medium leading-[1.02] tracking-[-0.035em] md:text-7xl">
            Quantum-safe by default.
            <br />
            <span className="text-mute">Verifiable by anyone.</span>
          </h2>
          <div className="mt-10 flex flex-wrap gap-3">
            <a href="/compute" className="rounded-lg bg-q px-5 py-2.5 text-sm font-medium text-ink hover:brightness-110">
              Open the app
            </a>
            <a href={REPO_URL} target="_blank" rel="noreferrer" className="rounded-lg border border-line-2 px-5 py-2.5 text-sm font-medium text-fg hover:border-mute">
              Read the code
            </a>
            <a href={X_URL} target="_blank" rel="noreferrer" className="rounded-lg border border-line-2 px-5 py-2.5 text-sm font-medium text-fg hover:border-mute">
              Follow on X
            </a>
          </div>
          <TokenCA className="mt-6" />
        </Reveal>
      </div>
    </section>
  );
}

export function Home() {
  return (
    <div>
      <Hero />
      <NetCards />
      <Ticker />
      <Problem />
      <LiveModules />
      <WhyRobinhood />
      <TwoNetworks />
      <HowItWorks />
      <QuditCompute />
      <Builders />
      <Closing />
    </div>
  );
}
