import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { isAddress, toHex, zeroAddress, type Address, type Hex } from "viem";
import { Badge, Button, Card, Input, Mono, NotDeployed, PageHead } from "../components/ui";
import { ABI, JOB_STATUS, oracleFromBlock, SOURCE_LABEL, SWAP_KIND, type Deployment } from "../lib/contracts";
import { explorerAddress, explorerTx } from "../lib/chains";
import { byNewest, decodeQuditLogs, earliestBlock, feedEvents, getLogsChunked, quditSources, type Module, type QLog, type Source } from "../lib/logs";
import { useWallet } from "../lib/wallet";
import { ago, errMsg, eth, fromDataUri, short } from "../lib/format";

const WINDOW = 200_000n;
const PAGE = 50;

const ID_PREFIX: Record<string, string> = {
  jobId: "job",
  requestId: "request",
  batchId: "batch",
  offerId: "offer",
  lockId: "lock",
  streamId: "stream",
  programId: "program",
  tokenId: "token",
  round: "round",
  beaconRound: "round",
};
const STRUCT_KINDS = ["job", "request", "batch", "offer", "lock", "stream", "program", "token", "round"] as const;
type StructKind = (typeof STRUCT_KINDS)[number];
const KIND_KEY: Record<StructKind, string> = {
  job: "jobId",
  request: "requestId",
  batch: "batchId",
  offer: "offerId",
  lock: "lockId",
  stream: "streamId",
  program: "programId",
  token: "tokenId",
  round: "round",
};

const TIME_KEYS = new Set(["deadline", "timelock", "expiry", "start", "cliff", "end", "requestedAt", "submittedAt", "registeredAt", "lastHeartbeat", "unbondingAt", "at", "withdrawableAt", "beaconTime"]);
const ETH_KEYS = new Set(["fee", "amount", "stake", "total", "bond", "minStake", "reward", "deposit", "refunded", "toRecipient", "toSender", "bondPerSlot", "minBondPerSlot", "withdrawn", "dripAmount"]);
/** Modules whose amounts are always native ETH. */
const ETH_MODULES = new Set<Module>(["Oracle", "Registry", "Faucet", "Art"]);
const HEX_KEYS = new Set(["randomness"]);

const MODULE_TONE: Record<Module, "q" | "v" | "ok" | "warn" | "mute"> = {
  Oracle: "q",
  Beacon: "v",
  Compute: "v",
  Vaults: "ok",
  Swap: "warn",
  Streams: "warn",
  Registry: "mute",
  Art: "q",
  Faucet: "mute",
};

type Ctx = { module?: Module; eth: boolean; search(q: string): void };

type Query =
  | { kind: "none" }
  | { kind: "address"; address: Address }
  | { kind: "tx"; hash: Hex }
  | { kind: "struct"; struct: StructKind; id: bigint }
  | { kind: "invalid"; text: string };

function parseQuery(raw: string): Query {
  const q = raw.trim();
  if (!q) return { kind: "none" };
  if (isAddress(q, { strict: false })) return { kind: "address", address: q as Address };
  if (/^0x[0-9a-fA-F]{64}$/.test(q)) return { kind: "tx", hash: q as Hex };
  const m = q.toLowerCase().match(/^([a-z]+)\s*[:#]\s*(\d+)$/);
  if (m && (STRUCT_KINDS as readonly string[]).includes(m[1])) return { kind: "struct", struct: m[1] as StructKind, id: BigInt(m[2]) };
  return { kind: "invalid", text: q };
}

const hashQuery = () => {
  const h = window.location.hash.replace(/^#\/?/, "");
  const rest = h.split("/").slice(1).join("/");
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
};

function fmtTime(v: bigint) {
  if (v === 0n) return "—";
  return new Date(Number(v) * 1000).toLocaleString();
}

function Val({ k, v, ctx }: { k: string; v: unknown; ctx: Ctx }): ReactNode {
  const { chain } = useWallet();
  if (typeof v === "bigint") {
    if (ID_PREFIX[k])
      return (
        <button className="font-mono text-q hover:underline" onClick={() => ctx.search(`${ID_PREFIX[k]}:${v}`)}>
          #{String(v)}
        </button>
      );
    if (TIME_KEYS.has(k)) return <span className="font-mono">{fmtTime(v)}</span>;
    if (HEX_KEYS.has(k)) return <Mono>{v === 0n ? "0 (pending)" : toHex(v, { size: 32 })}</Mono>;
    if (ETH_KEYS.has(k) && ctx.eth) return <span className="font-mono">{eth(v)} ETH</span>;
    if (ETH_KEYS.has(k)) return <span className="font-mono" title="base units of the token">{String(v)} units</span>;
    return <span className="font-mono">{String(v)}</span>;
  }
  if (typeof v === "number") {
    if (k === "source") return <span className="font-mono">{SOURCE_LABEL[v] ?? v}</span>;
    if (k === "status" && ctx.module === "Compute") return <span className="font-mono">{JOB_STATUS[v] ?? v}</span>;
    if (k === "kind") return <span className="font-mono">{SWAP_KIND[v] ?? v}</span>;
    if (k === "roles") return <span className="font-mono">{v}</span>;
    if (ID_PREFIX[k])
      return (
        <button className="font-mono text-q hover:underline" onClick={() => ctx.search(`${ID_PREFIX[k]}:${v}`)}>
          #{v}
        </button>
      );
    if (TIME_KEYS.has(k)) return <span className="font-mono">{fmtTime(BigInt(v))}</span>;
    return <span className="font-mono">{v}</span>;
  }
  if (typeof v === "boolean") return <span className="font-mono">{v ? "true" : "false"}</span>;
  if (typeof v === "string") {
    // BatchEvidence carries the whole XEB transcript: show its size, verify it on the Randomness page.
    if (k === "evidence" && /^0x[0-9a-fA-F]*$/.test(v))
      return (
        <span className="font-mono">
          {(v.length - 2) / 2} bytes{" "}
          <a href="#/randomness" className="font-sans text-q underline decoration-dotted">
            verify
          </a>
        </span>
      );
    if (/^0x[0-9a-fA-F]{40}$/.test(v)) {
      if (v === zeroAddress) return <span className="font-mono text-dim">{k === "token" ? "ETH (0x0)" : "0x0"}</span>;
      return (
        <span className="inline-flex items-center gap-1">
          <button className="font-mono hover:text-q" title={v} onClick={() => ctx.search(v)}>
            {short(v)}
          </button>
          <a href={explorerAddress(chain, v)} target="_blank" rel="noreferrer" className="text-xs text-dim hover:text-q" title="Open on chain explorer">
            ↗
          </a>
        </span>
      );
    }
    if (/^0x[0-9a-fA-F]*$/.test(v)) return <Mono className="text-mute">{v.length > 26 ? <span title={v}>{`${v.slice(0, 14)}…${v.slice(-8)}`}</span> : v}</Mono>;
    if (v.startsWith("data:")) return <span className="font-mono text-xs text-dim">data URI, {v.length} chars</span>;
    if (/^https?:\/\//.test(v))
      return (
        <a href={v} target="_blank" rel="noreferrer" className="break-all text-q underline decoration-dotted">
          {v.length > 60 ? `${v.slice(0, 60)}…` : v}
        </a>
      );
    return <span className="break-all">{v.length > 120 ? `${v.slice(0, 120)}…` : v || "—"}</span>;
  }
  if (Array.isArray(v))
    return (
      <span className="inline-flex flex-wrap gap-1">
        [
        {v.map((x, i) => (
          <span key={i}>
            <Val k={k} v={x} ctx={ctx} />
            {i < v.length - 1 && ","}
          </span>
        ))}
        ]
      </span>
    );
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    // Swap asset tuple.
    if ("kind" in o && "token" in o && "amount" in o) {
      const isEth = Number(o.kind) === 0;
      return (
        <span className="font-mono">
          {SWAP_KIND[Number(o.kind)] ?? String(o.kind)} {!isEth && <Val k="token" v={o.token} ctx={ctx} />}
          {Number(o.kind) >= 2 && ` #${String(o.id)}`} × {isEth ? `${eth(o.amount as bigint)} ETH` : String(o.amount)}
        </span>
      );
    }
    return (
      <span>
        {"{ "}
        {Object.entries(o).map(([kk, vv]) => (
          <span key={kk} className="mr-2">
            <span className="text-dim">{kk}:</span> <Val k={kk} v={vv} ctx={ctx} />
          </span>
        ))}
        {"}"}
      </span>
    );
  }
  return <span className="text-dim">—</span>;
}

function ctxFor(module: Module | undefined, args: Record<string, unknown>, search: (q: string) => void): Ctx {
  const token = args.token;
  return { module, eth: (!!module && ETH_MODULES.has(module)) || token === zeroAddress, search };
}

/** Deep search for an address inside decoded args. */
function mentions(args: unknown, a: string): boolean {
  if (typeof args === "string") return args.toLowerCase() === a;
  if (Array.isArray(args)) return args.some((x) => mentions(x, a));
  if (args && typeof args === "object") return Object.values(args).some((x) => mentions(x, a));
  return false;
}

function LogRow({ l, ts, search }: { l: QLog; ts?: bigint; search(q: string): void }) {
  const { chain } = useWallet();
  const ctx = ctxFor(l.module, l.args, search);
  return (
    <tr className="align-top">
      <td className="whitespace-nowrap py-2.5 pr-4">
        <Badge tone={MODULE_TONE[l.module]}>{l.module}</Badge>
      </td>
      <td className="py-2.5 pr-4 font-medium text-fg">{l.event}</td>
      <td className="py-2.5 pr-4 text-xs text-mute">
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {Object.entries(l.args).map(([k, v]) => (
            <span key={k}>
              <span className="text-dim">{k}</span> <Val k={k} v={v} ctx={ctx} />
            </span>
          ))}
        </div>
      </td>
      <td className="whitespace-nowrap py-2.5 text-right font-mono text-xs text-mute">
        <a href={explorerTx(chain, l.tx)} target="_blank" rel="noreferrer" className="hover:text-q" title={l.tx}>
          {short(l.tx, 5)} ↗
        </a>
        <div className="text-dim">
          <button className="hover:text-q" onClick={() => search(l.tx)} title="Decode this transaction">
            #{String(l.block)}
          </button>
          {ts !== undefined && ` · ${ago(ts)}`}
        </div>
      </td>
    </tr>
  );
}

function LogTable({ rows, times, search, empty }: { rows: QLog[]; times: Map<string, bigint>; search(q: string): void; empty: ReactNode }) {
  const [n, setN] = useState(PAGE);
  useEffect(() => setN(PAGE), [rows]);
  if (!rows.length) return <p className="text-sm text-dim">{empty}</p>;
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="text-xs uppercase tracking-wider text-mute">
            <tr>
              <th className="py-2 pr-4 font-medium">Module</th>
              <th className="py-2 pr-4 font-medium">Event</th>
              <th className="py-2 pr-4 font-medium">Details</th>
              <th className="py-2 text-right font-medium">Tx / block</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.slice(0, n).map((l) => (
              <LogRow key={l.key} l={l} ts={times.get(String(l.block))} search={search} />
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > n && (
        <div className="mt-3 text-center">
          <Button variant="ghost" onClick={() => setN((x) => x + PAGE)}>
            Show more ({rows.length - n} hidden)
          </Button>
        </div>
      )}
    </>
  );
}

type DrawRow = { index: number; provider: Address; batchId: number; slot: number; revealed: boolean; entropy: Hex };
/** Existence and size of a batch's BatchEvidence log (the transcript itself is fetched on the Randomness page). */
type Evidence = { found: true; bytes: number; tx: Hex } | { found: false } | { error: string };
type StructView = {
  title: string;
  module: Module;
  fields: [string, unknown][];
  image?: string;
  ethCtx: boolean;
  error?: string;
  draws?: DrawRow[];
  evidence?: Evidence;
};

const ZERO32 = `0x${"0".repeat(64)}`;

async function loadStruct(kind: StructKind, id: bigint, d: Deployment, pc: any): Promise<StructView> {
  const read = (address: Address | undefined, abi: any, functionName: string, args: unknown[] = []) => {
    if (!address) throw new Error("This contract is not deployed on the selected network.");
    return pc.readContract({ address, abi, functionName, args });
  };
  const entries = (o: any) => Object.entries(o) as [string, unknown][];
  switch (kind) {
    case "job": {
      const m = d.QuantumComputeMarket;
      const [j, spec, result, backend, program, royalty] = await Promise.all([
        read(m, ABI.market, "getJob", [id]),
        read(m, ABI.market, "specURI", [id]),
        read(m, ABI.market, "resultURI", [id]),
        read(m, ABI.market, "backendOf", [id]),
        read(m, ABI.market, "programOf", [id]),
        read(m, ABI.market, "royaltyOf", [id]),
      ]);
      if (j.requester === zeroAddress) throw new Error(`Job #${id} does not exist.`);
      const fields: [string, unknown][] = [...entries(j), ["specURI", spec], ["resultURI", result], ["backend", backend]];
      // programOf is 0 for plain jobs too, so only show it when the job evidently runs a program.
      if (program > 0n || royalty > 0) fields.push(["programId", program], ["royaltyBps", royalty]);
      return { title: `Job #${id}`, module: "Compute", ethCtx: j.token === zeroAddress, fields };
    }
    case "request": {
      const o = d.QuantumRandomOracle;
      const [r, draws, beacon] = await Promise.all([read(o, ABI.oracle, "getRequest", [id]), read(o, ABI.oracle, "getDraws", [id]), read(o, ABI.oracle, "beacon")]);
      if (r.requester === zeroAddress) throw new Error(`Request #${id} does not exist.`);
      const ids = [...new Set((draws as any[]).map((x) => Number(x.batchId)))];
      const [batches, beaconValue, beaconTime] = await Promise.all([
        Promise.all(ids.map((b) => read(o, ABI.oracle, "getBatch", [BigInt(b)]))),
        read(beacon, ABI.beacon, "valueOf", [r.beaconRound]) as Promise<Hex>,
        read(beacon, ABI.beacon, "timeOf", [r.beaconRound]) as Promise<bigint>,
      ]);
      const providerOf = new Map(ids.map((b, i) => [b, (batches[i] as any).provider as Address]));
      const stored = beaconValue !== ZERO32;
      const status = r.settled ? (r.randomness !== 0n ? "fulfilled" : "refunded") : "pending";
      return {
        title: `Randomness request #${id}`,
        module: "Oracle",
        ethCtx: true,
        fields: [
          ["status", status],
          ["requester", r.requester],
          ["requestedAt", r.requestedAt],
          ["fee", r.fee],
          ["sources", r.sources],
          ["revealed", `${r.revealed} of ${r.sources}`],
          ["userSeed", r.userSeed],
          ["callbackGasLimit", r.callbackGasLimit],
          ["randomness", r.randomness],
          ["beacon", beacon],
          ["beaconRound", r.beaconRound],
          ["beaconTime", beaconTime],
          ["beaconStored", stored ? "yes, verified on chain" : "not yet"],
          ...(stored ? ([["beaconValue", beaconValue]] as [string, unknown][]) : []),
        ],
        draws: (draws as any[]).map((x, i) => ({
          index: i,
          provider: providerOf.get(Number(x.batchId)) ?? zeroAddress,
          batchId: Number(x.batchId),
          slot: Number(x.slot),
          revealed: x.revealed,
          entropy: x.entropy,
        })),
      };
    }
    case "batch": {
      const o = d.QuantumRandomOracle;
      const b = await read(o, ABI.oracle, "getBatch", [id]);
      if (b.provider === zeroAddress) throw new Error(`Batch #${id} does not exist.`);
      // One BatchEvidence log at most per batch; only this one is fetched, never in bulk.
      const evidence: Evidence = await (async () => {
        const event = ABI.oracle.find((x) => x.type === "event" && x.name === "BatchEvidence");
        const logs = await getLogsChunked(pc, { address: o, event, args: { batchId: id } }, oracleFromBlock(d));
        if (!logs.length) return { found: false } as const;
        const ev = String(logs[0].args?.evidence ?? "0x");
        return { found: true, bytes: (ev.length - 2) / 2, tx: logs[0].transactionHash as Hex } as const;
      })().catch((e) => ({ error: errMsg(e) }));
      return {
        title: `Entropy batch #${id}`,
        module: "Oracle",
        ethCtx: true,
        fields: [
          ["provider", b.provider],
          ["source", b.source],
          ["size", b.size],
          ["used", b.used],
          ["free", b.size - b.used],
          ["bond", b.bond],
          ["bondPerSlot", b.bondPerSlot],
          ["root", b.root],
          ["proofURI", b.proofURI],
        ],
        evidence,
      };
    }
    case "round": {
      const beacon = (await read(d.QuantumRandomOracle, ABI.oracle, "beacon")) as Address;
      const [value, time] = (await Promise.all([read(beacon, ABI.beacon, "valueOf", [id]), read(beacon, ABI.beacon, "timeOf", [id])])) as [Hex, bigint];
      const stored = value !== ZERO32;
      return {
        title: `drand round #${id}`,
        module: "Beacon",
        ethCtx: false,
        fields: [
          ["beacon", beacon],
          ["beaconTime", time],
          ["stored", stored ? "yes, BLS signature verified on chain" : "not stored on chain yet"],
          ...(stored ? ([["value", value]] as [string, unknown][]) : []),
        ],
      };
    }
    case "program": {
      const p = await read(d.QuantumComputeMarket, ABI.market, "getProgram", [id]);
      if (p.developer === zeroAddress) throw new Error(`Program #${id} does not exist.`);
      return { title: `Program #${id}`, module: "Compute", ethCtx: false, fields: entries(p) };
    }
    case "offer": {
      const o = await read(d.QuantumSwap, ABI.swap, "getOffer", [id]);
      if (o.maker === zeroAddress) throw new Error(`Offer #${id} does not exist.`);
      return { title: `Swap offer #${id}`, module: "Swap", ethCtx: false, fields: entries(o) };
    }
    case "lock": {
      const [l, secret] = await Promise.all([read(d.QuantumSwap, ABI.swap, "getLock", [id]), read(d.QuantumSwap, ABI.swap, "secretOf", [id])]);
      if (l.sender === zeroAddress) throw new Error(`Lock #${id} does not exist.`);
      return { title: `Hash-time lock #${id}`, module: "Swap", ethCtx: false, fields: [...entries(l), ["secret", secret]] };
    }
    case "stream": {
      const [s, w] = await Promise.all([read(d.QuantumStream, ABI.stream, "getStream", [id]), read(d.QuantumStream, ABI.stream, "withdrawable", [id])]);
      if (s.sender === zeroAddress) throw new Error(`Stream #${id} does not exist.`);
      return { title: `Stream #${id}`, module: "Streams", ethCtx: s.token === zeroAddress, fields: [...entries(s), ["withdrawable", w]] };
    }
    case "token": {
      const a = d.QuditInterference;
      const supply = (await read(a, ABI.interference, "totalSupply")) as bigint;
      if (id >= supply) throw new Error(`Token #${id} does not exist.`);
      const [owner, randomness, requestId, uri] = await Promise.all([
        read(a, ABI.interference, "ownerOf", [id]),
        read(a, ABI.interference, "randomnessOf", [id]),
        read(a, ABI.interference, "requestOf", [id]),
        read(a, ABI.interference, "tokenURI", [id]),
      ]);
      const meta = fromDataUri<{ image?: string }>(uri);
      return {
        title: `Qudit Interference #${id}`,
        module: "Art",
        ethCtx: true,
        image: meta?.image,
        fields: [
          ["owner", owner],
          ["state", randomness === 0n ? "unobserved" : "observed"],
          ["randomness", randomness],
          ["requestId", requestId],
        ],
      };
    }
  }
}

export function Explorer() {
  const { deployment, publicClient, chain } = useWallet();
  const sources = useMemo(() => (deployment ? quditSources(deployment) : []), [deployment]);
  const base = deployment ? earliestBlock(deployment) : 0n;

  const [rows, setRows] = useState<QLog[]>([]);
  const [head, setHead] = useState<bigint>();
  const [lowest, setLowest] = useState<bigint>();
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  // Which scan failed, so Retry repeats it. "initial" means nothing was read yet.
  const [failed, setFailed] = useState<"initial" | "older" | "refresh">();
  const [reloadKey, setReloadKey] = useState(0);
  // Block range of the scan in flight, shown while it runs.
  const [pending, setPending] = useState("");
  const [mod, setMod] = useState<Module | "All">("All");
  const [input, setInput] = useState(hashQuery);
  const [qText, setQText] = useState(hashQuery);
  const [times, setTimes] = useState<Map<string, bigint>>(new Map());
  const gen = useRef(0);

  // Follow the URL (#/explorer/<query>) so rows elsewhere can link here.
  useEffect(() => {
    const on = () => {
      if (!window.location.hash.replace(/^#\/?/, "").startsWith("explorer")) return;
      const q = hashQuery();
      setQText(q);
      setInput(q);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const search = useCallback((q: string) => {
    window.location.hash = q.trim() ? `#/explorer/${encodeURIComponent(q.trim())}` : "#/explorer";
  }, []);

  const scan = useCallback(
    async (from: bigint, to: bigint, g: number) => {
      const addrs = sources.map((s) => s.address);
      // Topic filter: every current event except heavy ones (BatchEvidence transcripts).
      const raw = await getLogsChunked(publicClient, { address: addrs, events: feedEvents(sources) }, from, to, {
        onProgress: (done, total) => g === gen.current && setProgress(`${((Number(done) / Number(total)) * 100).toFixed(0)}%`),
      });
      return decodeQuditLogs(sources, raw);
    },
    [publicClient, sources],
  );

  // Initial window: the latest WINDOW blocks.
  useEffect(() => {
    const g = ++gen.current;
    setRows([]);
    setHead(undefined);
    setLowest(undefined);
    setTimes(new Map());
    setError("");
    setFailed(undefined);
    setPending("");
    if (!deployment || !sources.length) return;
    setLoading(true);
    (async () => {
      const h = await publicClient.getBlockNumber();
      const from = h - WINDOW + 1n > base ? h - WINDOW + 1n : base;
      if (g === gen.current) setPending(`blocks ${from} – ${h}`);
      const logs = await scan(from, h, g);
      if (g !== gen.current) return;
      setHead(h);
      setLowest(from);
      setRows(logs.sort(byNewest));
    })()
      .catch((e) => g === gen.current && (setError(errMsg(e)), setFailed("initial")))
      .finally(() => g === gen.current && (setLoading(false), setProgress(""), setPending("")));
  }, [deployment, sources, publicClient, base, scan, reloadKey]);

  /** Runs one incremental scan with shared loading / error bookkeeping. */
  const step = async (kind: "older" | "refresh", fn: (g: number) => Promise<void>) => {
    const g = gen.current;
    setLoading(true);
    setError("");
    setFailed(undefined);
    try {
      await fn(g);
    } catch (e) {
      if (g === gen.current) {
        setError(errMsg(e));
        setFailed(kind);
      }
    } finally {
      if (g === gen.current) {
        setLoading(false);
        setProgress("");
        setPending("");
      }
    }
  };

  const loadOlder = () => {
    if (lowest === undefined || lowest <= base) return;
    return step("older", async (g) => {
      const to = lowest - 1n;
      const from = to - WINDOW + 1n > base ? to - WINDOW + 1n : base;
      setPending(`blocks ${from} – ${to}`);
      const logs = await scan(from, to, g);
      if (g !== gen.current) return;
      setLowest(from);
      setRows((r) => [...r, ...logs].sort(byNewest));
    });
  };

  const refresh = () => {
    if (head === undefined) return;
    return step("refresh", async (g) => {
      const h = await publicClient.getBlockNumber();
      if (h <= head) return;
      setPending(`blocks ${head + 1n} – ${h}`);
      const logs = await scan(head + 1n, h, g);
      if (g !== gen.current) return;
      setHead(h);
      setRows((r) => {
        const seen = new Set(r.map((x) => x.key));
        return [...logs.filter((x) => !seen.has(x.key)), ...r].sort(byNewest);
      });
    });
  };

  const retry = () => {
    if (failed === "older") loadOlder();
    else if (failed === "refresh") refresh();
    else setReloadKey((k) => k + 1);
  };

  const query = useMemo(() => parseQuery(qText), [qText]);

  // Rows for the feed: module filter + address search.
  const feed = useMemo(() => {
    let r = mod === "All" ? rows : rows.filter((x) => x.module === mod);
    if (query.kind === "address") {
      const a = query.address.toLowerCase();
      r = r.filter((x) => x.address.toLowerCase() === a || mentions(x.args, a));
    } else if (query.kind === "struct") {
      const key = KIND_KEY[query.struct];
      const wantModule: Module = { job: "Compute", program: "Compute", request: "Oracle", batch: "Oracle", offer: "Swap", lock: "Swap", stream: "Streams", token: "Art", round: "Beacon" }[query.struct] as Module;
      r = rows.filter((x) => x.module === wantModule && x.args[key] !== undefined && BigInt(x.args[key] as bigint | number) === query.id);
    }
    return r;
  }, [rows, mod, query]);

  // Block timestamps for the rows on screen (cached, a few at a time).
  useEffect(() => {
    const need = [...new Set(feed.slice(0, PAGE * 2).map((r) => String(r.block)))].filter((b) => !times.has(b)).slice(0, 40);
    if (!need.length) return;
    let stop = false;
    (async () => {
      const got = new Map<string, bigint>();
      for (let i = 0; i < need.length && !stop; i += 5) {
        const part = need.slice(i, i + 5);
        const blocks = await Promise.all(part.map((b) => publicClient.getBlock({ blockNumber: BigInt(b) }).catch(() => undefined)));
        blocks.forEach((b, j) => b && got.set(part[j], b.timestamp));
      }
      if (!stop && got.size) setTimes((t) => new Map([...t, ...got]));
    })();
    return () => {
      stop = true;
    };
  }, [feed, times, publicClient]);

  const counts = useMemo(() => {
    const c: Partial<Record<Module, number>> = {};
    for (const r of rows) c[r.module] = (c[r.module] ?? 0) + 1;
    return c;
  }, [rows]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    search(input);
  };

  const range = head !== undefined && lowest !== undefined ? `blocks ${lowest} – ${head}` : "";
  const exhausted = lowest !== undefined && lowest <= base;

  return (
    <div>
      <PageHead kicker="Explorer" title="Everything that happened on Qudit">
        A live feed of events from every Qudit contract on {chain.name}, decoded with the contract ABIs. Search an address, a transaction hash, or an
        object such as <span className="font-mono text-fg">job:3</span>, <span className="font-mono text-fg">request:12</span>,{" "}
        <span className="font-mono text-fg">batch:0</span>, <span className="font-mono text-fg">offer:1</span>, <span className="font-mono text-fg">lock:2</span>,{" "}
        <span className="font-mono text-fg">stream:0</span>, <span className="font-mono text-fg">program:0</span>, <span className="font-mono text-fg">token:5</span> or <span className="font-mono text-fg">round:1000</span> (a drand round).
      </PageHead>
      {!deployment ? (
        <NotDeployed />
      ) : (
        <div className="space-y-5">
          <form onSubmit={submit} className="flex gap-2">
            <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder="0x address, 0x tx hash, job:1, request:4, batch:0, offer:2, lock:0, stream:1, token:3, round:1000" />
            <Button type="submit">Search</Button>
            {qText && (
              <Button type="button" variant="ghost" onClick={() => search("")}>
                Clear
              </Button>
            )}
          </form>

          {query.kind === "invalid" && <p className="text-sm text-bad">Not a valid address, transaction hash or object reference: {query.text}</p>}
          {query.kind === "tx" && <TxView hash={query.hash} sources={sources} search={search} />}
          {query.kind === "struct" && <StructCard kind={query.struct} id={query.id} search={search} />}
          {query.kind === "address" && <AddressCard address={query.address} sources={sources} />}

          <Card
            title={query.kind === "address" ? "Activity of this address" : query.kind === "struct" ? "Related events" : "Activity"}
            right={
              <span className="flex items-center gap-3 text-xs text-dim">
                {loading ? `Scanning ${pending}${progress ? ` · ${progress}` : ""}` : range}
                <Button variant="ghost" className="px-2.5 py-1 text-xs" onClick={refresh} disabled={loading || head === undefined}>
                  Refresh
                </Button>
              </span>
            }
          >
            {query.kind !== "struct" && (
              <div className="mb-4 flex flex-wrap gap-1.5">
                {(["All", ...sources.map((s) => s.module)] as (Module | "All")[]).map((m) => (
                  <button
                    key={m}
                    onClick={() => setMod(m)}
                    className={`rounded-md border px-2.5 py-1 text-xs transition ${mod === m ? "border-q/50 bg-q/10 text-q" : "border-line-2 text-mute hover:text-fg"}`}
                  >
                    {m}
                    {/* Counts are only meaningful once a scan succeeded. */}
                    <span className="ml-1.5 font-mono text-dim">{head === undefined ? "—" : m === "All" ? rows.length : (counts[m] ?? 0)}</span>
                  </button>
                ))}
              </div>
            )}
            {error && (
              <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/5 px-4 py-3 text-sm text-bad">
                <span className="min-w-0 break-words">
                  {failed === "initial" ? "Could not read events from the RPC, so nothing below reflects the chain yet" : "Could not read events"}: {error}
                </span>
                <Button variant="ghost" className="shrink-0 px-2.5 py-1 text-xs" onClick={retry} disabled={loading}>
                  Retry
                </Button>
              </div>
            )}
            {head === undefined ? (
              // No successful read yet: never claim the protocol is empty.
              !error && <p className="text-sm text-dim">Scanning {pending || "the latest blocks"}…</p>
            ) : (
              <LogTable rows={feed} times={times} search={search} empty={`No matching events in ${range}.`} />
            )}
            <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3 text-xs text-dim">
              <span>
                {head === undefined
                  ? loading
                    ? `Reading ${pending || "the latest block number"}…`
                    : "No blocks scanned yet."
                  : exhausted
                    ? `Showing ${range}, back to the deployment block.`
                    : `Showing ${range}. Older activity needs another scan.`}
                {query.kind === "address" && " Matches events where the address is the emitting contract or appears in the event arguments."}
              </span>
              {!exhausted && (
                <Button variant="ghost" className="shrink-0" onClick={loadOlder} disabled={loading || lowest === undefined}>
                  Load older
                </Button>
              )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

function AddressCard({ address, sources }: { address: Address; sources: Source[] }) {
  const { chain, publicClient } = useWallet();
  const [bal, setBal] = useState<bigint>();
  const [isContract, setIsContract] = useState<boolean>();
  useEffect(() => {
    setBal(undefined);
    setIsContract(undefined);
    publicClient.getBalance({ address }).then(setBal).catch(() => {});
    publicClient
      .getCode({ address })
      .then((c) => setIsContract(!!c && c !== "0x"))
      .catch(() => {});
  }, [address, publicClient]);
  const src = sources.find((s) => s.address.toLowerCase() === address.toLowerCase());
  return (
    <Card title="Address">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Mono className="text-fg">{address}</Mono>
        {src && <Badge tone={MODULE_TONE[src.module]}>{src.label}</Badge>}
        {isContract !== undefined && <Badge>{isContract ? "contract" : "account"}</Badge>}
        <span className="font-mono text-mute">{bal !== undefined ? `${eth(bal)} ETH` : ""}</span>
        <a href={explorerAddress(chain, address)} target="_blank" rel="noreferrer" className="ml-auto text-xs text-q underline decoration-dotted">
          Open on {chain.blockExplorers.default.name}
        </a>
      </div>
    </Card>
  );
}

function TxView({ hash, sources, search }: { hash: Hex; sources: Source[]; search(q: string): void }) {
  const { publicClient, chain } = useWallet();
  const [st, setSt] = useState<{ logs: QLog[]; other: number; from: Address; to?: Address | null; status: string; block: bigint; ts?: bigint }>();
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    setSt(undefined);
    setErr("");
    let stop = false;
    (async () => {
      const r = await publicClient.getTransactionReceipt({ hash });
      const b = await publicClient.getBlock({ blockNumber: r.blockNumber }).catch(() => undefined);
      const logs = decodeQuditLogs(sources, r.logs as any).sort(byNewest);
      if (!stop) setSt({ logs, other: r.logs.length - logs.length, from: r.from, to: r.to, status: r.status, block: r.blockNumber, ts: b?.timestamp });
    })().catch((e) => !stop && setErr(errMsg(e)));
    return () => {
      stop = true;
    };
  }, [hash, sources, publicClient, tick]);
  const times = useMemo(() => new Map(st?.ts !== undefined ? [[String(st.block), st.ts]] : []), [st]);
  return (
    <Card
      title="Transaction"
      right={
        <a href={explorerTx(chain, hash)} target="_blank" rel="noreferrer" className="text-xs text-q underline decoration-dotted">
          Open on {chain.blockExplorers.default.name}
        </a>
      }
    >
      <Mono className="text-fg">{hash}</Mono>
      {err ? (
        <div className="mt-3 flex items-center justify-between gap-3 text-sm text-bad">
          <span className="min-w-0 break-words">{/could not be found|not found/i.test(err) ? `No receipt for this hash on ${chain.name}.` : `Could not read the receipt: ${err}`}</span>
          <Button variant="ghost" className="shrink-0 px-2.5 py-1 text-xs" onClick={() => setTick((t) => t + 1)}>
            Retry
          </Button>
        </div>
      ) : !st ? (
        <p className="mt-3 text-sm text-dim">Loading receipt…</p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-mute">
            <span>
              status <span className={st.status === "success" ? "text-ok" : "text-bad"}>{st.status}</span>
            </span>
            <span>
              block <span className="font-mono text-fg">{String(st.block)}</span>
              {st.ts !== undefined && ` · ${fmtTime(st.ts)}`}
            </span>
            <span>
              from <Val k="from" v={st.from} ctx={{ eth: false, search }} />
            </span>
            {st.to && (
              <span>
                to <Val k="to" v={st.to} ctx={{ eth: false, search }} />
              </span>
            )}
            <span>{st.other} non-Qudit logs</span>
          </div>
          <div className="mt-4">
            <LogTable rows={st.logs} times={times} search={search} empty="This transaction emitted no Qudit events." />
          </div>
        </>
      )}
    </Card>
  );
}

function StructCard({ kind, id, search }: { kind: StructKind; id: bigint; search(q: string): void }) {
  const { deployment, publicClient, chain } = useWallet();
  const [v, setV] = useState<StructView>();
  const [err, setErr] = useState("");
  const [missing, setMissing] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!deployment) return;
    setV(undefined);
    setErr("");
    setMissing(false);
    let stop = false;
    loadStruct(kind, id, deployment, publicClient)
      .then((x) => !stop && setV(x))
      .catch((e) => {
        if (stop) return;
        const m = errMsg(e);
        // Getters on arrays revert with an out-of-bounds panic for ids that were never created.
        const gone = /out.of.bounds|nonexistent|does not exist/i.test(`${m} ${(e as any)?.details ?? ""}`);
        setMissing(gone);
        setErr(gone && !/does not exist/.test(m) ? `${kind} #${id} does not exist.` : m);
      });
    return () => {
      stop = true;
    };
  }, [kind, id, deployment, publicClient, tick]);
  const ctx: Ctx = { module: v?.module, eth: !!v?.ethCtx, search };
  return (
    <Card title={v?.title ?? `${kind} #${id}`} right={v && <Badge tone={MODULE_TONE[v.module]}>{v.module}</Badge>}>
      {err ? (
        <div className="flex items-center justify-between gap-3 text-sm text-bad">
          <span className="min-w-0 break-words">{missing ? err : `Could not read from chain: ${err}`}</span>
          {!missing && (
            <Button variant="ghost" className="shrink-0 px-2.5 py-1 text-xs" onClick={() => setTick((t) => t + 1)}>
              Retry
            </Button>
          )}
        </div>
      ) : !v ? (
        <p className="text-sm text-dim">Reading from chain…</p>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-col gap-5 md:flex-row">
            {v.image && <img src={v.image} alt={v.title} className="h-48 w-48 shrink-0 rounded-xl border border-line" />}
            <dl className="grid flex-1 grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              {v.fields.map(([k, val]) => (
                <div key={k} className="contents">
                  <dt className="text-mute">{k}</dt>
                  <dd className="min-w-0 break-words">
                    <Val k={k} v={val} ctx={ctx} />
                  </dd>
                </div>
              ))}
              {v.evidence && (
                <>
                  <dt className="text-mute">evidence</dt>
                  <dd className="min-w-0 break-words">
                    {"error" in v.evidence ? (
                      <span className="text-bad">could not scan for BatchEvidence: {v.evidence.error}</span>
                    ) : v.evidence.found ? (
                      <span>
                        <span className="font-mono">BatchEvidence log, {v.evidence.bytes} bytes</span>{" "}
                        <a href={explorerTx(chain, v.evidence.tx)} target="_blank" rel="noreferrer" className="text-xs text-dim hover:text-q">
                          tx ↗
                        </a>{" "}
                        · <a href="#/randomness" className="text-q underline decoration-dotted">verify the transcript on the Randomness page</a>
                      </span>
                    ) : (
                      <span className="text-dim">no BatchEvidence log for this batch</span>
                    )}
                  </dd>
                </>
              )}
            </dl>
          </div>
          {v.draws && (
            <div>
              <div className="mb-2 text-xs font-medium uppercase tracking-wider text-mute">Draws ({v.draws.length})</div>
              {v.draws.length === 0 ? (
                <p className="text-sm text-dim">This request has no draws.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <thead className="text-xs uppercase tracking-wider text-mute">
                      <tr>
                        <th className="py-2 pr-4 font-medium">#</th>
                        <th className="py-2 pr-4 font-medium">Provider</th>
                        <th className="py-2 pr-4 font-medium">Batch</th>
                        <th className="py-2 pr-4 font-medium">Slot</th>
                        <th className="py-2 pr-4 font-medium">Revealed</th>
                        <th className="py-2 font-medium">Entropy</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {v.draws.map((dr) => (
                        <tr key={dr.index}>
                          <td className="py-2 pr-4 font-mono text-mute">{dr.index}</td>
                          <td className="py-2 pr-4">
                            <Val k="provider" v={dr.provider} ctx={ctx} />
                          </td>
                          <td className="py-2 pr-4">
                            <Val k="batchId" v={dr.batchId} ctx={ctx} />
                          </td>
                          <td className="py-2 pr-4 font-mono">{dr.slot}</td>
                          <td className="py-2 pr-4">{dr.revealed ? <Badge tone="ok">yes</Badge> : <Badge tone="warn">not yet</Badge>}</td>
                          <td className="py-2">{dr.revealed ? <Mono className="text-mute">{dr.entropy}</Mono> : <span className="text-dim">—</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
