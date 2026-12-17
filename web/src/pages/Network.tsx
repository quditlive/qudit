import { useCallback, useEffect, useMemo, useState } from "react";
import { formatEther, getAbiItem, keccak256, parseEther, toHex, type Address } from "viem";
import { Badge, Button, Card, Code, Field, Input, Mono, NotDeployed, PageHead, Stat, TxNote, type TxState } from "../components/ui";
import { ABI, NODE_ROLES, oracleFromBlock, type Deployment } from "../lib/contracts";
import { explorerAddress } from "../lib/chains";
import { getLogsChunked } from "../lib/logs";
import { useWallet } from "../lib/wallet";
import { ago, errMsg, eth, short } from "../lib/format";

type Params = {
  owner: Address;
  fee: bigint;
  timeout: bigint;
  minBond: bigint;
  maxSources: number;
  beacon: Address;
  arbiter: Address;
  bondBps: number;
  feeBps: number;
  window: bigint;
};

/** A backend as listed in node metadata: a plain name, or the node's compact tuple [name, qubits, online, queue, ...calibration]. */
type Backend = { name: string; qubits?: number; online?: boolean; queue?: number };
type Meta = {
  name?: string;
  backends?: Backend[];
  contact?: string;
  version?: string;
  provider?: string;
  /** Unix seconds the node wrote this snapshot. */
  at?: number;
  json?: Record<string, unknown>;
  raw: string;
};
type NodeInfo = {
  operator: Address;
  roles: number;
  registeredAt: bigint;
  lastHeartbeat: bigint;
  unbondingAt: bigint;
  stake: bigint;
  meta: Meta;
};
type RegParams = { minStake: bigint; unbondingDelay: bigint; owner: Address; count: bigint };
type Score = { batches: number; slots: number; draws: number; reveals: number; slashes: number; slashed: bigint; claimed: number; completed: number };
/** An oracle entropy provider: anyone who has committed a batch. */
type Provider = { address: Address; active: boolean; batches: number; free?: bigint };

const HOUR = 3600n;
const nowS = () => BigInt(Math.floor(Date.now() / 1000));

function parseBackend(b: unknown): Backend | undefined {
  if (typeof b === "string") return { name: b };
  if (Array.isArray(b) && typeof b[0] === "string")
    return {
      name: b[0],
      qubits: typeof b[1] === "number" ? b[1] : undefined,
      online: b[2] === 1 ? true : b[2] === 0 ? false : undefined,
      queue: typeof b[3] === "number" ? b[3] : undefined,
    };
  if (b && typeof b === "object" && typeof (b as any).name === "string") return { name: (b as any).name };
  return undefined;
}

function parseMeta(raw: string): Meta {
  try {
    const j = JSON.parse(raw);
    if (j && typeof j === "object" && !Array.isArray(j)) {
      const list = Array.isArray(j.backends) ? j.backends : typeof j.backends === "string" ? [j.backends] : undefined;
      return {
        raw,
        json: j,
        name: typeof j.name === "string" ? j.name : undefined,
        backends: list?.map(parseBackend).filter((x: Backend | undefined): x is Backend => !!x),
        contact: typeof j.contact === "string" ? j.contact : undefined,
        version: typeof j.version === "string" ? j.version : undefined,
        provider: typeof j.provider === "string" ? j.provider : undefined,
        at: typeof j.at === "number" ? j.at : undefined,
      };
    }
  } catch {}
  return { raw };
}

const backendNames = (m: Meta) => m.backends?.map((b) => b.name).join(", ") ?? "";

function Backends({ list }: { list?: Backend[] }) {
  if (!list?.length) return <span className="text-dim">—</span>;
  return (
    <div className="space-y-0.5">
      {list.map((b) => (
        <div key={b.name} className="flex items-center gap-1.5 whitespace-nowrap">
          {b.online !== undefined && <span className={`h-1.5 w-1.5 rounded-full ${b.online ? "bg-ok" : "bg-bad"}`} title={b.online ? "online" : "offline"} />}
          <span className="text-fg/90">{b.name}</span>
          {b.qubits !== undefined && <span className="text-dim">{b.qubits}q</span>}
          {b.queue !== undefined && <span className="text-dim">· queue {b.queue}</span>}
        </div>
      ))}
    </div>
  );
}

function Roles({ roles }: { roles: number }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      {NODE_ROLES.filter(([bit]) => roles & bit).map(([bit, name]) => (
        <Badge key={bit} tone={bit === 1 ? "q" : bit === 2 ? "v" : "mute"}>
          {name.toLowerCase()}
        </Badge>
      ))}
    </span>
  );
}

const CONTRACT_KEYS: [keyof Deployment, string][] = [
  ["QuantumRandomOracle", "Randomness oracle"],
  ["DrandBeacon", "drand beacon (BLS verified)"],
  ["QuantumComputeMarket", "Compute market"],
  ["QuantumVaultFactory", "Vault factory"],
  ["SLHDSAVerifier", "SLH-DSA verifier"],
  ["QuantumSwap", "Quantum swap"],
  ["QuantumStream", "Quantum stream"],
  ["NodeRegistry", "Node registry"],
  ["QuditInterference", "Qudit Interference (NFT)"],
  ["QuditFaucet", "Testnet faucet"],
  ["deployer", "Deployer"],
];

export function Network() {
  const { deployment, publicClient, chain, account, getWalletClient } = useWallet();
  const [p, setP] = useState<Params>();
  const [pErr, setPErr] = useState("");
  const [pTick, setPTick] = useState(0);
  const [providers, setProviders] = useState<Provider[]>();
  const [scoreTick, setScoreTick] = useState(0);
  const [owed, setOwed] = useState<bigint>();
  const [tx, setTx] = useState<TxState>({ status: "idle" });
  const [reg, setReg] = useState<RegParams>();
  const [nodes, setNodes] = useState<NodeInfo[]>([]);
  const [regErr, setRegErr] = useState("");
  const [scores, setScores] = useState<Record<string, Score>>();
  const [scoreErr, setScoreErr] = useState("");
  const [tick, setTick] = useState(0);

  const registry = deployment?.NodeRegistry;

  // Protocol parameters.
  useEffect(() => {
    if (!deployment) return;
    setP(undefined);
    setPErr("");
    let stop = false;
    const o = { address: deployment.QuantumRandomOracle, abi: ABI.oracle } as const;
    const m = { address: deployment.QuantumComputeMarket, abi: ABI.market } as const;
    Promise.all([
      publicClient.readContract({ ...o, functionName: "owner" }),
      publicClient.readContract({ ...o, functionName: "fee" }),
      publicClient.readContract({ ...o, functionName: "timeout" }),
      publicClient.readContract({ ...o, functionName: "minBondPerSlot" }),
      publicClient.readContract({ ...o, functionName: "maxSources" }),
      publicClient.readContract({ ...o, functionName: "beacon" }),
      publicClient.readContract({ ...m, functionName: "arbiter" }),
      publicClient.readContract({ ...m, functionName: "bondBps" }),
      publicClient.readContract({ ...m, functionName: "protocolFeeBps" }),
      publicClient.readContract({ ...m, functionName: "challengeWindow" }),
    ])
      .then((r: any[]) => {
        if (stop) return;
        const [owner, fee, timeout, minBond, maxSources, beacon, arbiter, bondBps, feeBps, window] = r;
        setP({ owner, fee, timeout, minBond, maxSources: Number(maxSources), beacon, arbiter, bondBps, feeBps, window });
      })
      .catch((e) => !stop && setPErr(errMsg(e)));
    return () => {
      stop = true;
    };
  }, [deployment, publicClient, pTick]);

  // Node registry.
  const loadRegistry = useCallback(async () => {
    if (!registry) return;
    const r = { address: registry, abi: ABI.registry } as const;
    const [minStake, unbondingDelay, owner, count] = (await Promise.all([
      publicClient.readContract({ ...r, functionName: "minStake" }),
      publicClient.readContract({ ...r, functionName: "unbondingDelay" }),
      publicClient.readContract({ ...r, functionName: "owner" }),
      publicClient.readContract({ ...r, functionName: "operatorCount" }),
    ])) as [bigint, bigint, Address, bigint];
    setReg({ minStake, unbondingDelay, owner, count });
    const ops = (await publicClient.readContract({ ...r, functionName: "operators", args: [0n, 500n] })) as Address[];
    const list = await Promise.all(
      ops.map(async (operator) => {
        const n = (await publicClient.readContract({ ...r, functionName: "getNode", args: [operator] })) as any;
        return {
          operator,
          roles: Number(n.roles),
          registeredAt: n.registeredAt,
          lastHeartbeat: n.lastHeartbeat,
          unbondingAt: n.unbondingAt,
          stake: n.stake,
          meta: parseMeta(n.metadata),
        } as NodeInfo;
      }),
    );
    list.sort((a, b) => (a.lastHeartbeat === b.lastHeartbeat ? 0 : a.lastHeartbeat > b.lastHeartbeat ? -1 : 1));
    setNodes(list);
    setRegErr("");
  }, [registry, publicClient]);

  useEffect(() => {
    setNodes([]);
    setReg(undefined);
  }, [registry]);
  useEffect(() => {
    loadRegistry().catch((e) => setRegErr(errMsg(e)));
  }, [loadRegistry, tick]);

  // Leaderboard and oracle providers from events.
  useEffect(() => {
    if (!deployment) return;
    let stop = false;
    setScores(undefined);
    setProviders(undefined);
    setScoreErr("");
    (async () => {
      // BatchEvidence is left out on purpose: it carries the full XEB transcript.
      const oracleEvents = ["BatchCommitted", "DrawAssigned", "EntropyRevealed", "ProviderSlashed"].map((name) => getAbiItem({ abi: ABI.oracle, name }));
      const marketEvents = ["JobClaimed", "JobCompleted"].map((name) => getAbiItem({ abi: ABI.market, name }));
      const oracle = deployment.QuantumRandomOracle;
      const head = await publicClient.getBlockNumber();
      const [oLogs, mLogs, active] = await Promise.all([
        getLogsChunked(publicClient, { address: oracle, events: oracleEvents }, oracleFromBlock(deployment), head),
        getLogsChunked(publicClient, { address: deployment.QuantumComputeMarket, events: marketEvents }, BigInt(deployment.fromBlock), head),
        publicClient.readContract({ address: oracle, abi: ABI.oracle, functionName: "activeProviders" }) as Promise<Address[]>,
      ]);
      if (stop) return;
      const s: Record<string, Score> = {};
      const at = (a: string) => (s[a.toLowerCase()] ??= { batches: 0, slots: 0, draws: 0, reveals: 0, slashes: 0, slashed: 0n, claimed: 0, completed: 0 });
      const committed = new Map<string, Address>(); // lowercase -> checksummed, in first-commit order
      // EntropyRevealed has no provider topic; the DrawAssigned of the same (requestId, index) names it.
      const drawProvider = new Map<string, string>();
      const revealed: string[] = [];
      for (const l of oLogs) {
        const a = l.args;
        if (l.eventName === "BatchCommitted") {
          if (!committed.has(a.provider.toLowerCase())) committed.set(a.provider.toLowerCase(), a.provider);
          const x = at(a.provider);
          x.batches++;
          x.slots += Number(a.size);
        } else if (l.eventName === "DrawAssigned") {
          drawProvider.set(`${a.requestId}:${a.index}`, a.provider);
          at(a.provider).draws++;
        } else if (l.eventName === "EntropyRevealed") revealed.push(`${a.requestId}:${a.index}`);
        else if (l.eventName === "ProviderSlashed") {
          const x = at(a.provider);
          x.slashes++;
          x.slashed += a.amount as bigint;
        }
      }
      for (const k of revealed) {
        const prov = drawProvider.get(k);
        if (prov) at(prov).reveals++;
      }
      for (const l of mLogs) {
        if (l.eventName === "JobClaimed") at(l.args.solver).claimed++;
        else if (l.eventName === "JobCompleted") at(l.args.paidTo).completed++;
      }
      const activeSet = new Set(active.map((a) => a.toLowerCase()));
      for (const a of active) if (!committed.has(a.toLowerCase())) committed.set(a.toLowerCase(), a);
      const list: Provider[] = [...committed.values()].map((address) => ({ address, active: activeSet.has(address.toLowerCase()), batches: s[address.toLowerCase()]?.batches ?? 0 }));
      // Free slots per active provider (a view call each; inactive ones have none by definition).
      const free = await Promise.all(
        list.map((x) =>
          x.active
            ? (publicClient.readContract({ address: oracle, abi: ABI.oracle, functionName: "availableSlotsOf", args: [x.address] }) as Promise<bigint>).catch(() => undefined)
            : Promise.resolve(0n),
        ),
      );
      if (stop) return;
      list.forEach((x, i) => (x.free = free[i]));
      list.sort((a, b) => Number(b.active) - Number(a.active) || b.batches - a.batches);
      setProviders(list);
      setScores(s);
    })().catch((e) => !stop && setScoreErr(errMsg(e)));
    return () => {
      stop = true;
    };
  }, [deployment, publicClient, scoreTick]);

  useEffect(() => {
    if (!deployment || !account) return setOwed(undefined);
    publicClient
      .readContract({ address: deployment.QuantumRandomOracle, abi: ABI.oracle, functionName: "balances", args: [account] })
      .then((v) => setOwed(v as bigint))
      .catch(() => {});
  }, [deployment, account, publicClient, tx.status]);

  const send = async (label: string, address: Address, abi: any, functionName: string, args: unknown[] = [], value?: bigint) => {
    setTx({ status: "pending", message: label });
    try {
      const wc = await getWalletClient();
      const hash = await wc.writeContract({ address, abi, functionName, args, value, chain, account: wc.account } as any);
      setTx({ status: "pending", hash, message: label });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error("Transaction reverted");
      setTx({ status: "done", hash, message: `${label}: confirmed.` });
      setTick((t) => t + 1);
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };

  const nameOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of nodes) if (n.meta.name) m.set(n.operator.toLowerCase(), n.meta.name);
    return m;
  }, [nodes]);

  const board = useMemo(
    () =>
      Object.entries(scores ?? {})
        .map(([addr, s]) => ({ addr, ...s }))
        .sort((a, b) => b.reveals + b.completed - (a.reveals + a.completed) || b.batches - a.batches || b.claimed - a.claimed),
    [scores],
  );

  const me = account ? nodes.find((n) => n.operator.toLowerCase() === account.toLowerCase()) : undefined;
  const live = nodes.filter((n) => nowS() - n.lastHeartbeat < HOUR).length;

  return (
    <div>
      <PageHead kicker="Network" title="Nodes, providers and contracts">
        Qudit nodes commit quantum entropy for the randomness oracle, run circuits posted to the compute market and relay transactions. Anyone can
        be an entropy provider by committing a bonded batch; registering a node with a stake, hardware list and heartbeats is optional. Everything
        on this page is read from the chain.
      </PageHead>
      {!deployment ? (
        <NotDeployed />
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Registered nodes" value={registry ? (reg ? String(reg.count) : "—") : "n/a"} sub={registry ? `${live} with heartbeat < 1h` : "registry not deployed here"} />
            <Stat
              label="Entropy providers"
              value={providers ? providers.length : "—"}
              sub={providers ? `permissionless · ${providers.filter((x) => x.active).length} with free slots` : scoreErr ? "could not read events" : "scanning events…"}
            />
            <Stat label="Sources per request" value={p ? `up to ${p.maxSources}` : "—"} sub="providers + a drand round" />
            <Stat label="Provider bond" value={p ? `${eth(p.minBond)} ETH` : "—"} sub={pErr ? "could not read parameters" : "per committed slot"} />
          </div>

          <NodeRegistryCard registry={registry} reg={reg} nodes={nodes} err={regErr} onRetry={() => setTick((t) => t + 1)} />

          {registry && reg && (
            <OperatorCard
              me={me}
              reg={reg}
              account={account}
              busy={tx.status === "pending"}
              onRegister={(roles, meta, stake) => send("Register node", registry, ABI.registry, "register", [roles, meta], stake)}
              onUpdate={(roles, meta) => send("Update node", registry, ABI.registry, "update", [roles, meta])}
              onHeartbeat={() => send("Heartbeat", registry, ABI.registry, "heartbeat", [keccak256(toHex(JSON.stringify({ via: "web", at: Number(nowS()) })))])}
              onAddStake={(v) => send("Add stake", registry, ABI.registry, "addStake", [], v)}
              onUnbond={() => send("Start unbonding", registry, ABI.registry, "startUnbonding")}
              onWithdraw={() => send("Withdraw stake", registry, ABI.registry, "withdraw")}
              tx={tx}
            />
          )}

          <Card title="Leaderboard" right={<span className="text-xs text-dim">from oracle and market events since deployment</span>}>
            {scoreErr ? (
              <ReadError msg={scoreErr} onRetry={() => setScoreTick((t) => t + 1)} />
            ) : !scores ? (
              <p className="text-sm text-dim">Scanning events…</p>
            ) : board.length === 0 ? (
              <p className="text-sm text-dim">No batches committed or jobs claimed yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">
                    <tr>
                      <th className="py-2 pr-4 font-medium">Operator</th>
                      <th className="py-2 pr-4 text-right font-medium">Batches</th>
                      <th className="py-2 pr-4 text-right font-medium">Slots committed</th>
                      <th className="py-2 pr-4 text-right font-medium" title="Draws assigned to this provider by requests">Draws</th>
                      <th className="py-2 pr-4 text-right font-medium" title="Draws whose committed entropy was revealed">Reveals</th>
                      <th className="py-2 pr-4 text-right font-medium" title="Draws not revealed before the timeout; slot bond slashed">Slashes</th>
                      <th className="py-2 pr-4 text-right font-medium">Jobs claimed</th>
                      <th className="py-2 text-right font-medium">Jobs completed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line font-mono">
                    {board.map((r) => (
                      <tr key={r.addr}>
                        <td className="py-2 pr-4">
                          <a href={`/explorer?q=${r.addr}`} className="hover:text-q" title={r.addr}>
                            {nameOf.get(r.addr) ? <span className="font-sans">{nameOf.get(r.addr)}</span> : null} <span className="text-xs text-mute">{short(r.addr)}</span>
                          </a>
                        </td>
                        <td className="py-2 pr-4 text-right">{r.batches}</td>
                        <td className="py-2 pr-4 text-right">{r.slots}</td>
                        <td className="py-2 pr-4 text-right">{r.draws}</td>
                        <td className="py-2 pr-4 text-right">{r.reveals}</td>
                        <td className={`py-2 pr-4 text-right ${r.slashes ? "text-bad" : ""}`} title={r.slashes ? `${eth(r.slashed)} ETH slashed` : undefined}>
                          {r.slashes}
                        </td>
                        <td className="py-2 pr-4 text-right">{r.claimed}</td>
                        <td className="py-2 text-right">{r.completed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="Protocol parameters">
              {p ? (
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                  <dt className="text-mute">Randomness fee</dt>
                  <dd className="font-mono">{eth(p.fee)} ETH</dd>
                  <dt className="text-mute">Provider bond</dt>
                  <dd className="font-mono">{eth(p.minBond)} ETH / slot</dd>
                  <dt className="text-mute">Max sources</dt>
                  <dd className="font-mono">{p.maxSources} providers per request</dd>
                  <dt className="text-mute">Randomness beacon</dt>
                  <dd>
                    <a href={explorerAddress(chain, p.beacon)} target="_blank" rel="noreferrer" className="hover:text-q">
                      <Mono>{p.beacon}</Mono>
                    </a>
                    <div className="text-xs text-dim">drand evmnet, BLS signature checked on chain</div>
                  </dd>
                  <dt className="text-mute">Request timeout</dt>
                  <dd className="font-mono">{Number(p.timeout) / 60} min</dd>
                  <dt className="text-mute">Solver bond</dt>
                  <dd className="font-mono">{p.bondBps / 100}% of reward</dd>
                  <dt className="text-mute">Protocol fee</dt>
                  <dd className="font-mono">{p.feeBps / 100}%</dd>
                  <dt className="text-mute">Challenge window</dt>
                  <dd className="font-mono">{Number(p.window) / 60} min</dd>
                  {reg && (
                    <>
                      <dt className="text-mute">Node min stake</dt>
                      <dd className="font-mono">{eth(reg.minStake)} ETH</dd>
                      <dt className="text-mute">Unbonding delay</dt>
                      <dd className="font-mono">{fmtDuration(reg.unbondingDelay)}</dd>
                    </>
                  )}
                  <dt className="text-mute">Oracle admin</dt>
                  <dd>
                    <Mono>{p.owner}</Mono>
                  </dd>
                  <dt className="text-mute">Market arbiter</dt>
                  <dd>
                    <Mono>{p.arbiter}</Mono>
                  </dd>
                </dl>
              ) : pErr ? (
                <ReadError msg={pErr} onRetry={() => setPTick((t) => t + 1)} />
              ) : (
                <p className="text-sm text-dim">Loading…</p>
              )}
            </Card>

            <Card title="Oracle entropy providers" right={<span className="text-xs text-dim">anyone who committed a batch</span>}>
              <div className="space-y-2 text-sm">
                {providers?.map((x) => (
                  <div key={x.address} className="flex flex-wrap items-center gap-2">
                    <Badge tone={x.active ? "q" : "mute"}>{x.active ? "active" : "no free slots"}</Badge>
                    <a href={`/explorer?q=${x.address}`} className="hover:text-q" title="Activity in the explorer">
                      <Mono>{x.address}</Mono>
                    </a>
                    {nameOf.get(x.address.toLowerCase()) && <span className="text-xs text-mute">{nameOf.get(x.address.toLowerCase())}</span>}
                    <span className="text-xs text-dim">
                      {x.batches} {x.batches === 1 ? "batch" : "batches"}
                      {x.active && ` · ${x.free === undefined ? "free slots unreadable" : `${x.free} free slots`}`}
                    </span>
                  </div>
                ))}
                {providers && providers.length === 0 && <p className="text-dim">No batches committed yet, so no providers.</p>}
                {scoreErr && <ReadError msg={scoreErr} onRetry={() => setScoreTick((t) => t + 1)} />}
                {!providers && !scoreErr && <p className="text-dim">Scanning events…</p>}
              </div>
              {owed !== undefined && owed > 0n && (
                <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-line bg-ink px-4 py-3">
                  <span className="text-sm text-mute">You can withdraw {eth(owed)} ETH of oracle earnings and refunds</span>
                  <Button onClick={() => send("Withdraw", deployment.QuantumRandomOracle, ABI.oracle, "withdraw")} disabled={tx.status === "pending"}>
                    Withdraw
                  </Button>
                </div>
              )}
              {!(registry && reg && account) && <TxNote tx={tx} />}
            </Card>
          </div>

          <Card title="Contracts" right={<span className="text-xs text-dim">{chain.name}</span>}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-sm">
                <tbody className="divide-y divide-line">
                  {CONTRACT_KEYS.map(([k, label]) => {
                    const a = deployment[k] as string | undefined;
                    return (
                      <tr key={k}>
                        <td className="py-2 pr-4 text-mute">{label}</td>
                        <td className="py-2">
                          {a ? (
                            <a href={explorerAddress(chain, a)} target="_blank" rel="noreferrer" className="font-mono text-[13px] hover:text-q">
                              {a}
                            </a>
                          ) : (
                            <span className="text-xs text-dim">not deployed on this network</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  <tr>
                    <td className="py-2 pr-4 text-mute">Deployed</td>
                    <td className="py-2 font-mono text-xs text-mute">
                      block {deployment.fromBlock}
                      {deployment.oracleFromBlock && deployment.oracleFromBlock !== deployment.fromBlock && ` · oracle from block ${deployment.oracleFromBlock}`} · {deployment.deployedAt}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="Run a node">
            <p className="mb-3 text-sm text-mute">
              The node (<span className="font-mono text-fg">node/</span> in the repo) is a single Node.js process. As a solver it needs only a funded
              wallet. As an entropy provider it needs a quantum source (IBM Quantum or a QRNG API key) and ETH for the bond: no allowlist, anyone can
              commit a batch with a bond of {p ? <span className="font-mono text-fg">{eth(p.minBond)} ETH</span> : "minBondPerSlot"} per slot. Each
              request mixes entropy from up to {p ? <span className="font-mono text-fg">{p.maxSources}</span> : "maxSources"} providers with a drand
              round verified on chain, so no single provider can predict or steer the result. A revealed slot returns its bond; a slot left unrevealed
              past the timeout is slashed to the requester. Registering in the node registry is optional and permissionless; it is how requesters see
              who is live.
              {chain.testnet && (
                <>
                  {" "}
                  Need testnet ETH?{" "}
                  <a href="/faucet" className="text-q underline decoration-dotted">
                    Faucet
                  </a>
                  .
                </>
              )}
            </p>
            <Code>{`cd node
cp .env.example .env      # set NODE_PRIVATE_KEY, RPC, sources
npm install
npm start                 # solver + provider loops`}</Code>
          </Card>
        </div>
      )}
    </div>
  );
}

/** A failed chain read: say so plainly (never look like an empty protocol) and offer a retry. */
function ReadError({ msg, onRetry }: { msg: string; onRetry(): void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/5 px-4 py-3 text-sm text-bad">
      <span className="min-w-0 break-words">Could not read from chain: {msg}</span>
      <Button variant="ghost" className="shrink-0 px-2.5 py-1 text-xs" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

function fmtDuration(s: bigint) {
  const n = Number(s);
  if (n >= 86400) return `${+(n / 86400).toFixed(2)} days`;
  if (n >= 3600) return `${+(n / 3600).toFixed(2)} h`;
  return `${+(n / 60).toFixed(2)} min`;
}

function NodeRegistryCard({ registry, reg, nodes, err, onRetry }: { registry?: Address; reg?: RegParams; nodes: NodeInfo[]; err: string; onRetry(): void }) {
  const { chain } = useWallet();
  if (!registry)
    return (
      <Card title="Node registry">
        <p className="text-sm text-dim">The node registry is not deployed on {chain.name} yet.</p>
      </Card>
    );
  const now = nowS();
  return (
    <Card title="Node registry" right={reg && <span className="text-xs text-dim">{String(reg.count)} operators</span>}>
      {err ? (
        <ReadError msg={err} onRetry={onRetry} />
      ) : !reg ? (
        <p className="text-sm text-dim">Loading…</p>
      ) : nodes.length === 0 ? (
        <p className="text-sm text-dim">No operators registered yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">
              <tr>
                <th className="py-2 pr-4 font-medium">Operator</th>
                <th className="py-2 pr-4 font-medium">Roles</th>
                <th className="py-2 pr-4 font-medium">Backends</th>
                <th className="py-2 pr-4 text-right font-medium">Stake</th>
                <th className="py-2 font-medium">Last heartbeat</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {nodes.map((n) => {
                const fresh = now - n.lastHeartbeat < HOUR;
                return (
                  <tr key={n.operator} className="align-top">
                    <td className="py-2.5 pr-4">
                      <div className="text-fg">{n.meta.name || <span className="text-dim">unnamed</span>}</div>
                      <a href={explorerAddress(chain, n.operator)} target="_blank" rel="noreferrer" className="font-mono text-xs text-mute hover:text-q">
                        {short(n.operator, 6)}
                      </a>
                      {(n.meta.version || n.meta.contact || n.meta.provider) && (
                        <div className="text-xs text-dim">{[n.meta.version && `v${n.meta.version}`, n.meta.provider, n.meta.contact].filter(Boolean).join(" · ")}</div>
                      )}
                      {!n.meta.name && !n.meta.backends && n.meta.raw && <div className="max-w-[260px] truncate font-mono text-xs text-dim" title={n.meta.raw}>{n.meta.raw}</div>}
                    </td>
                    <td className="py-2.5 pr-4">
                      <Roles roles={n.roles} />
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-mute">
                      <Backends list={n.meta.backends} />
                      {n.meta.at !== undefined && n.meta.backends?.length ? <div className="mt-0.5 text-dim">snapshot {ago(n.meta.at)}</div> : null}
                    </td>
                    <td className="py-2.5 pr-4 text-right font-mono">
                      {eth(n.stake)} ETH
                      {n.unbondingAt > 0n && <div className="text-xs text-warn">unbonding</div>}
                    </td>
                    <td className="py-2.5">
                      <span className="inline-flex items-center gap-2 text-xs">
                        <span className={`h-2 w-2 rounded-full ${fresh ? "bg-ok" : "bg-line-2"}`} />
                        <span className={fresh ? "text-ok" : "text-mute"}>{ago(n.lastHeartbeat)}</span>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function OperatorCard(props: {
  me?: NodeInfo;
  reg: RegParams;
  account?: Address;
  busy: boolean;
  tx: TxState;
  onRegister(roles: number, meta: string, stake: bigint): void;
  onUpdate(roles: number, meta: string): void;
  onHeartbeat(): void;
  onAddStake(v: bigint): void;
  onUnbond(): void;
  onWithdraw(): void;
}) {
  const { me, reg, account, busy, tx } = props;
  const { connect } = useWallet();
  const [roles, setRoles] = useState(2);
  const [name, setName] = useState("");
  const [backends, setBackends] = useState("");
  const [contact, setContact] = useState("");
  const [version, setVersion] = useState("");
  const [stake, setStake] = useState("");
  const [extra, setExtra] = useState("");
  const [formErr, setFormErr] = useState("");

  // Prefill from the operator's current entry.
  useEffect(() => {
    if (me) {
      setRoles(me.roles);
      setName(me.meta.name ?? "");
      setBackends(backendNames(me.meta));
      setContact(me.meta.contact ?? "");
      setVersion(me.meta.version ?? "");
    }
  }, [me?.operator, me?.meta.raw, me?.roles]);
  useEffect(() => {
    if (!stake) setStake(formatEther(reg.minStake));
  }, [reg.minStake]);

  const metadata = () => {
    // Keep fields we do not edit here (e.g. the node's backend snapshot) when updating.
    const o: Record<string, unknown> = { ...(me?.meta.json ?? {}), name: name.trim() };
    const b = backends
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!me || backends !== backendNames(me.meta)) {
      if (b.length) o.backends = b;
      else delete o.backends;
    }
    if (contact.trim()) o.contact = contact.trim();
    else delete o.contact;
    if (version.trim()) o.version = version.trim();
    else delete o.version;
    return JSON.stringify(o);
  };

  const parse = (v: string) => {
    try {
      return parseEther(v.trim() || "0");
    } catch {
      return undefined;
    }
  };

  const register = () => {
    setFormErr("");
    const v = parse(stake);
    if (!roles) return setFormErr("Pick at least one role.");
    if (!name.trim()) return setFormErr("Give the node a name.");
    if (v === undefined || v < reg.minStake) return setFormErr(`Stake must be at least ${eth(reg.minStake)} ETH.`);
    props.onRegister(roles, metadata(), v);
  };

  const now = nowS();
  const canWithdraw = !!me && me.unbondingAt > 0n && now >= me.unbondingAt && me.stake > 0n;

  return (
    <Card title={me ? "Your node" : "Register a node"} right={me && <Roles roles={me.roles} />}>
      {!account ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-mute">Connect the operator wallet to register or manage a node.</p>
          <Button onClick={() => connect().catch(() => {})}>Connect wallet</Button>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4">
            <div>
              <span className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-mute">Roles</span>
              <div className="flex flex-wrap gap-4 text-sm">
                {NODE_ROLES.map(([bit, label]) => (
                  <label key={bit} className="inline-flex items-center gap-2">
                    <input type="checkbox" checked={(roles & bit) !== 0} onChange={(e) => setRoles((r) => (e.target.checked ? r | bit : r & ~bit))} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-qudit-node" />
            </Field>
            <Field label="Backends" hint="Comma separated, e.g. the IBM backends or QRNG sources the node reaches.">
              <Input value={backends} onChange={(e) => setBackends(e.target.value)} placeholder="ibm_brisbane, anu-qrng" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Contact (optional)">
                <Input value={contact} onChange={(e) => setContact(e.target.value)} />
              </Field>
              <Field label="Version (optional)">
                <Input value={version} onChange={(e) => setVersion(e.target.value)} />
              </Field>
            </div>
            {!me ? (
              <>
                <Field label="Stake (ETH)" hint={`Minimum ${eth(reg.minStake)} ETH. Withdrawable after an unbonding delay of ${fmtDuration(reg.unbondingDelay)}.`}>
                  <Input value={stake} onChange={(e) => setStake(e.target.value)} />
                </Field>
                <Button className="w-full" onClick={register} disabled={busy}>
                  Register node
                </Button>
              </>
            ) : (
              <Button variant="ghost" className="w-full" onClick={() => (roles ? props.onUpdate(roles, metadata()) : setFormErr("Pick at least one role."))} disabled={busy}>
                Update roles and metadata
              </Button>
            )}
            {formErr && <p className="text-xs text-bad">{formErr}</p>}
          </div>

          <div className="space-y-4">
            {me ? (
              <>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                  <dt className="text-mute">Stake</dt>
                  <dd className="font-mono">{eth(me.stake)} ETH</dd>
                  <dt className="text-mute">Registered</dt>
                  <dd className="font-mono">{ago(me.registeredAt)}</dd>
                  <dt className="text-mute">Last heartbeat</dt>
                  <dd className={`font-mono ${now - me.lastHeartbeat < HOUR ? "text-ok" : "text-mute"}`}>{ago(me.lastHeartbeat)}</dd>
                  <dt className="text-mute">Unbonding</dt>
                  <dd className="font-mono">
                    {me.unbondingAt === 0n ? "no" : now >= me.unbondingAt ? "done, stake withdrawable" : `withdrawable ${new Date(Number(me.unbondingAt) * 1000).toLocaleString()}`}
                  </dd>
                </dl>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={props.onHeartbeat} disabled={busy}>
                    Send heartbeat
                  </Button>
                  {me.unbondingAt === 0n && (
                    <Button variant="danger" onClick={props.onUnbond} disabled={busy}>
                      Start unbonding
                    </Button>
                  )}
                  {me.unbondingAt > 0n && (
                    <Button onClick={props.onWithdraw} disabled={busy || !canWithdraw}>
                      Withdraw stake
                    </Button>
                  )}
                </div>
                {me.unbondingAt === 0n && (
                  <div className="flex gap-2">
                    <Input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="Add stake, ETH" />
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        const v = parse(extra);
                        if (!v) return setFormErr("Enter an ETH amount to add.");
                        setFormErr("");
                        props.onAddStake(v);
                      }}
                    >
                      Add
                    </Button>
                  </div>
                )}
                <p className="text-xs text-dim">
                  The node software sends heartbeats on its own; this button is for checking your setup. A heartbeat is a normal transaction and costs gas.
                </p>
              </>
            ) : (
              <p className="text-sm text-mute">
                Registration is permissionless and stores your roles, a JSON metadata record and your stake on chain. Providing entropy to the
                oracle does not need it: the node commits bonded batches to the oracle directly, with no allowlist.
              </p>
            )}
            <TxNote tx={tx} />
          </div>
        </div>
      )}
    </Card>
  );
}
