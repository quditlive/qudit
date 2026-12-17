import { formatEther, toHex, type AbiEvent, type Address, type PublicClient } from "viem";
import { ABI, JOB_STATUS, SWAP_KIND, type Deployment } from "./contracts";
import { fromDataUri, errMsg } from "./format";
import { getLogsChunked } from "./logs";
import type { SupportedChain } from "./chains";

/**
 * Scripts for the landing page terminals. Every command is a real `cast` (Foundry) call against the
 * public RPC, and every output line comes from that same read done here in the browser. Where cast
 * would print a raw tuple we print it decoded and say so in a comment.
 */
export type Line = { k: "cmd" | "out" | "note" | "err" | "ok"; t: string };
export type Feature = "random" | "compute" | "vault" | "swap" | "streams" | "network";

type Ctx = { client: PublicClient; d: Deployment; chain: SupportedChain };

const cmd = (t: string): Line => ({ k: "cmd", t });
const out = (t: string): Line => ({ k: "out", t });
const note = (t: string): Line => ({ k: "note", t: `# ${t}` });
const ok = (t: string): Line => ({ k: "ok", t });
const kv = (k: string, v: string) => out(`  ${k.padEnd(13)} ${v}`);
const num = (n: bigint | number) => Number(n).toLocaleString("en-US");
const shortHex = (h: string, n = 10) => (h.length > 2 + 2 * n ? `${h.slice(0, 2 + n)}…${h.slice(-n)}` : h);
const ethStr = (w: bigint) => `${formatEther(w)} ETH`;
const ago = (s: bigint | number) => {
  const d = Math.max(0, Math.floor(Date.now() / 1000 - Number(s)));
  if (d < 90) return `${d}s ago`;
  if (d < 5400) return `${Math.round(d / 60)} min ago`;
  if (d < 172800) return `${Math.round(d / 3600)} h ago`;
  return `${Math.round(d / 86400)} days ago`;
};
const net = (c: SupportedChain) => (c.id === 4663 ? "mainnet" : c.id === 46630 ? "testnet" : "devnet");

function header(c: Ctx, vars: [string, string][]): Line[] {
  return [cmd(`export RH=${c.chain.rpcUrls.default.http[0]}`), ...vars.map(([k, v]) => cmd(`export ${k}=${v}`))];
}

function read<T>(c: Ctx, address: Address, abi: any, functionName: string, args: unknown[] = []) {
  return c.client.readContract({ address, abi, functionName, args }) as Promise<T>;
}

async function random(c: Ctx): Promise<Line[]> {
  const o = c.d.QuantumRandomOracle;
  const L = header(c, [["ORACLE", o], ...(c.d.DrandBeacon ? ([["BEACON", c.d.DrandBeacon]] as [string, string][]) : [])]);
  const n = await read<bigint>(c, o, ABI.oracle, "requestCount");
  L.push(cmd(`cast call $ORACLE "requestCount()(uint256)" -r $RH`), out(n.toString()));
  if (n === 0n) return [...L, note("no randomness has been requested on this chain yet")];
  let id = -1n;
  let r: any;
  for (let i = n - 1n; i >= 0n && i >= n - 8n; i--) {
    const x = await read<any>(c, o, ABI.oracle, "getRequest", [i]);
    if (x.settled && x.randomness !== 0n) {
      id = i;
      r = x;
      break;
    }
  }
  if (id < 0n) return [...L, note(`none of the newest ${n < 8n ? n : 8n} requests is fulfilled yet`)];
  L.push(
    cmd(`cast call $ORACLE "getRequest(uint256)" ${id} -r $RH`),
    note("decoded with the oracle ABI"),
    kv("requested", ago(r.requestedAt)),
    kv("drand round", `${num(r.beaconRound)} (BLS signature checked on chain)`),
    kv("sources", `${r.revealed} of ${r.sources} quantum providers revealed`),
    kv("randomness", shortHex(toHex(r.randomness, { size: 32 }), 12)),
  );
  if (c.d.DrandBeacon) {
    const v = await read<string>(c, c.d.DrandBeacon, ABI.beacon, "valueOf", [r.beaconRound]);
    L.push(cmd(`cast call $BEACON "valueOf(uint64)(bytes32)" ${r.beaconRound} -r $RH`), out(shortHex(v, 16)));
  }
  L.push(ok(`✓ request #${id} settled from quantum entropy + drand`), note(`replay every check: node scripts/verify.ts ${net(c.chain)} request ${id}`));
  return L;
}

async function compute(c: Ctx): Promise<Line[]> {
  const m = c.d.QuantumComputeMarket;
  const L = header(c, [["MARKET", m]]);
  const n = await read<bigint>(c, m, ABI.market, "jobCount");
  L.push(cmd(`cast call $MARKET "jobCount()(uint256)" -r $RH`), out(n.toString()));
  for (let i = n - 1n; i >= 0n && i >= n - 8n; i--) {
    const j = await read<any>(c, m, ABI.market, "getJob", [i]);
    if (JOB_STATUS[j.status] !== "Completed" && JOB_STATUS[j.status] !== "Submitted") continue;
    const [backend, uri] = await Promise.all([read<string>(c, m, ABI.market, "backendOf", [i]), read<string>(c, m, ABI.market, "resultURI", [i])]);
    const [hw, ref] = backend.split(":job/");
    const res = fromDataUri<{ counts?: Record<string, number>; shots?: number; ibmJobId?: string; physicalQubits?: number[] }>(uri);
    L.push(
      cmd(`cast call $MARKET "getJob(uint256)" ${i} -r $RH`),
      note("decoded with the market ABI"),
      kv("status", JOB_STATUS[j.status]),
      kv("reward", ethStr(j.reward)),
      kv("solver", shortHex(j.solver, 6)),
      cmd(`cast call $MARKET "backendOf(uint256)(string)" ${i} -r $RH`),
      out(`"${backend}"`),
      cmd(`cast call $MARKET "resultURI(uint256)(string)" ${i} -r $RH`),
      note("data: URI, decoded"),
    );
    const jobId = res?.ibmJobId ?? ref;
    if (jobId) L.push(kv("ibm job", jobId));
    if (res?.physicalQubits?.length) L.push(kv("qubits", res.physicalQubits.join(", ")));
    if (res?.counts) {
      const top = Object.entries(res.counts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([k, v]) => `${k}:${v}`)
        .join("  ");
      L.push(kv("counts", `${top}${res.shots ? `  (${res.shots} shots)` : ""}`));
    }
    L.push(ok(`✓ job #${i} measured on ${hw}, ${JOB_STATUS[j.status] === "Completed" ? "solver paid from escrow" : "result in its challenge window"}`));
    return L;
  }
  return [...L, note("no completed job among the newest ones yet")];
}

const VAULT_CREATED = ABI.factory.find((e) => e.type === "event" && e.name === "VaultCreated") as AbiEvent;

async function vault(c: Ctx): Promise<Line[]> {
  const f = c.d.QuantumVaultFactory;
  const L = header(c, [["FACTORY", f]]);
  const logs = await getLogsChunked(c.client, { address: f, event: VAULT_CREATED }, BigInt(c.d.fromBlock));
  L.push(cmd(`cast logs --address $FACTORY "VaultCreated(address indexed,bytes32,uint8,uint256,bool)" --from-block ${c.d.fromBlock} -r $RH --json | jq length`), out(String(logs.length)));
  if (!logs.length) return [...L, note("no vault has been created by this factory yet")];
  const v = logs[logs.length - 1].args.vault as Address;
  const [threshold, signers, nonce, recovery] = await Promise.all([
    read<number>(c, v, ABI.vault, "threshold"),
    read<string[]>(c, v, ABI.vault, "signers"),
    read<bigint>(c, v, ABI.vault, "nonce"),
    read<string>(c, v, ABI.vault, "recoveryKey"),
  ]);
  L.push(
    cmd(`export VAULT=${v}`),
    cmd(`cast call $VAULT "signers()(bytes32[])" -r $RH`),
    note("each slot commits to a one-time WOTS+ key that rotates on every use; no ECDSA address"),
    ...signers.slice(0, 3).map((s) => out(`  ${shortHex(s, 14)}`)),
    cmd(`cast call $VAULT "threshold()(uint8)" -r $RH`),
    out(String(threshold)),
    cmd(`cast call $VAULT "nonce()(uint256)" -r $RH`),
    out(nonce.toString()),
    kv("recovery key", recovery.length > 2 ? `SLH-DSA (FIPS 205), ${(recovery.length - 2) / 2} bytes` : "none"),
    ok(`✓ ${threshold}-of-${signers.length} vault, ${nonce} execution${nonce === 1n ? "" : "s"}, no ECDSA key can move it`),
  );
  return L;
}

const assetStr = (a: any) => {
  const kind = SWAP_KIND[a.kind] ?? "?";
  if (kind === "ETH") return ethStr(a.amount);
  if (kind === "ERC-721") return `ERC-721 ${shortHex(a.token, 4)} #${a.id}`;
  return `${kind} ${shortHex(a.token, 4)} × ${a.amount}`;
};

async function swap(c: Ctx): Promise<Line[]> {
  const s = c.d.QuantumSwap;
  if (!s) return [note(`QuantumSwap is not deployed on ${c.chain.name}`)];
  const L = header(c, [["SWAP", s]]);
  const [offers, locks] = await Promise.all([read<bigint>(c, s, ABI.swap, "offerCount"), read<bigint>(c, s, ABI.swap, "lockCount")]);
  L.push(cmd(`cast call $SWAP "offerCount()(uint256)" -r $RH`), out(offers.toString()), cmd(`cast call $SWAP "lockCount()(uint256)" -r $RH`), out(locks.toString()));
  if (offers > 0n) {
    const o = await read<any>(c, s, ABI.swap, "getOffer", [offers - 1n]);
    L.push(
      cmd(`cast call $SWAP "getOffer(uint256)" ${offers - 1n} -r $RH`),
      note("decoded"),
      kv("maker", shortHex(o.maker, 6)),
      kv(o.open ? "gives" : "gives (left)", assetStr(o.give)),
      kv(o.open ? "wants" : "wants (left)", assetStr(o.want)),
      kv("state", o.open ? `open, expires ${new Date(Number(o.expiry) * 1000).toISOString().slice(0, 10)}` : "closed (filled or cancelled)"),
    );
  }
  if (locks > 0n) {
    const k = await read<any>(c, s, ABI.swap, "getLock", [locks - 1n]);
    L.push(
      cmd(`cast call $SWAP "getLock(uint256)" ${locks - 1n} -r $RH`),
      note("decoded: hash-time lock, sha256 so the other chain can use the same secret"),
      kv("hashlock", shortHex(k.hashlock, 12)),
      kv("asset", assetStr(k.asset)),
      kv("state", k.claimed ? "claimed with the secret" : k.refunded ? "refunded after timelock" : `locked until ${new Date(Number(k.timelock) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`),
    );
  }
  if (offers === 0n && locks === 0n) L.push(note("no offers or locks yet"));
  else L.push(ok("✓ settled by the contract, no bridge and no custodian"));
  return L;
}

async function streams(c: Ctx): Promise<Line[]> {
  const s = c.d.QuantumStream;
  if (!s) return [note(`QuantumStream is not deployed on ${c.chain.name}`)];
  const L = header(c, [["STREAM", s]]);
  const n = await read<bigint>(c, s, ABI.stream, "streamCount");
  L.push(cmd(`cast call $STREAM "streamCount()(uint256)" -r $RH`), out(n.toString()));
  if (n === 0n) return [...L, note("no streams yet")];
  const id = n - 1n;
  const [st, streamed] = await Promise.all([read<any>(c, s, ABI.stream, "getStream", [id]), read<bigint>(c, s, ABI.stream, "streamed", [id])]);
  const unit = st.token === "0x0000000000000000000000000000000000000000" ? "ETH" : `of ${shortHex(st.token, 4)}`;
  const fmt = (w: bigint) => (unit === "ETH" ? ethStr(w) : `${w} ${unit}`);
  const pct = st.deposit > 0n ? Number((streamed * 10000n) / st.deposit) / 100 : 0;
  L.push(
    cmd(`cast call $STREAM "getStream(uint256)" ${id} -r $RH`),
    note("decoded"),
    kv("from → to", `${shortHex(st.sender, 4)} → ${shortHex(st.recipient, 4)}`),
    kv("deposit", fmt(st.deposit)),
    kv("runs", `${new Date(Number(st.start) * 1000).toISOString().slice(0, 16).replace("T", " ")} → ${new Date(Number(st.end) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`),
    cmd(`cast call $STREAM "streamed(uint256)(uint256)" ${id} -r $RH`),
    out(streamed.toString()),
    ok(`✓ ${pct}% accrued${st.cancelled ? ", cancelled and split exactly" : ""}, withdrawn ${fmt(st.withdrawn)}`),
  );
  return L;
}

function backendsOf(meta: string): string {
  try {
    const j = JSON.parse(meta);
    const list = Array.isArray(j?.backends) ? j.backends : [];
    return list.map((b: any) => (Array.isArray(b) ? b[0] : typeof b === "string" ? b : b?.name)).filter(Boolean).join(", ");
  } catch {
    return "";
  }
}

async function network(c: Ctx): Promise<Line[]> {
  const r = c.d.NodeRegistry;
  if (!r) return [note(`NodeRegistry is not deployed on ${c.chain.name}`)];
  const L = header(c, [["REGISTRY", r], ["ORACLE", c.d.QuantumRandomOracle]]);
  const n = await read<bigint>(c, r, ABI.registry, "operatorCount");
  L.push(cmd(`cast call $REGISTRY "operatorCount()(uint256)" -r $RH`), out(n.toString()));
  const ops = n > 0n ? await read<Address[]>(c, r, ABI.registry, "operators", [0n, n > 5n ? 5n : n]) : [];
  for (const a of ops) {
    const node = await read<any>(c, r, ABI.registry, "getNode", [a]);
    const roles = [node.roles & 1 ? "entropy" : "", node.roles & 2 ? "solver" : "", node.roles & 4 ? "relayer" : ""].filter(Boolean).join("+");
    L.push(
      cmd(`cast call $REGISTRY "getNode(address)" ${a} -r $RH`),
      note("decoded"),
      kv("roles", roles || "none"),
      kv("stake", ethStr(node.stake)),
      kv("heartbeat", ago(node.lastHeartbeat)),
    );
    const b = backendsOf(node.metadata);
    if (b) L.push(kv("backends", b));
  }
  const [providers, slots] = await Promise.all([read<Address[]>(c, c.d.QuantumRandomOracle, ABI.oracle, "activeProviders"), read<bigint>(c, c.d.QuantumRandomOracle, ABI.oracle, "availableSlots")]);
  L.push(cmd(`cast call $ORACLE "availableSlots()(uint256)" -r $RH`), out(slots.toString()), ok(`✓ ${providers.length} bonded entropy provider${providers.length === 1 ? "" : "s"} with committed quantum values ready`));
  return L;
}

const BUILDERS: Record<Feature, (c: Ctx) => Promise<Line[]>> = { random, compute, vault, swap, streams, network };

export async function buildScript(f: Feature, client: PublicClient, d: Deployment | undefined, chain: SupportedChain): Promise<Line[]> {
  if (!d) return [note(`Qudit is not deployed on ${chain.name}`)];
  const block = await client.getBlockNumber();
  try {
    const lines = await BUILDERS[f]({ client, d, chain });
    return [note(`${chain.name} · block ${num(block)} · read just now from the public RPC`), ...lines];
  } catch (e) {
    return [note(`${chain.name} · block ${num(block)}`), { k: "err", t: `error: ${errMsg(e)}` }];
  }
}

