import { decodeEventLog, toEventSelector, type Abi, type AbiEvent, type Address, type Hex, type PublicClient } from "viem";
import { ABI, oracleFromBlock, type Deployment } from "./contracts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Errors worth retrying unchanged: rate limits, and a load-balanced RPC node that is a block or two behind the head we just read. */
function isTransient(e: unknown) {
  const any = e as any;
  const text = `${any?.status ?? ""} ${any?.code ?? ""} ${any?.shortMessage ?? ""} ${any?.details ?? ""} ${any?.message ?? ""}`;
  return any?.status === 429 || any?.code === 429 || /429|too many requests|rate limit|beyond current head|header not found|unknown block/i.test(text);
}

export type ChunkOptions = {
  /** Blocks per request to start with. Address-filtered queries on the Robinhood Chain RPC handle large ranges, so start big. */
  chunk?: bigint;
  /** Smallest range we split down to before giving up. */
  minChunk?: bigint;
  /** Called after every successful range with the number of blocks covered so far. */
  onProgress?(scanned: bigint, total: bigint): void;
  signal?: AbortSignal;
};

/**
 * eth_getLogs over an arbitrary block range. Splits the range into chunks, halves the chunk on
 * RPC errors (range limits, timeouts) and backs off on rate limiting (HTTP 429).
 * `params` is anything viem's getLogs accepts except the block range (address, event(s), args).
 */
export async function getLogsChunked(
  publicClient: PublicClient,
  params: Record<string, unknown>,
  fromBlock: bigint,
  toBlock?: bigint,
  opts: ChunkOptions = {},
): Promise<any[]> {
  const to = toBlock ?? (await publicClient.getBlockNumber());
  if (fromBlock > to) return [];
  const max = opts.chunk ?? 500_000n;
  const min = opts.minChunk ?? 2_000n;
  const total = to - fromBlock + 1n;
  let size = max;
  let start = fromBlock;
  const out: any[] = [];
  let tries = 0;
  while (start <= to) {
    if (opts.signal?.aborted) throw new Error("aborted");
    const end = start + size - 1n > to ? to : start + size - 1n;
    try {
      const logs = await publicClient.getLogs({ ...(params as any), fromBlock: start, toBlock: end });
      out.push(...(logs as any[]));
      start = end + 1n;
      tries = 0;
      opts.onProgress?.(start - fromBlock, total);
      // Grow back after a shrink so one slow range does not slow the whole scan.
      if (size < max) size = size * 2n > max ? max : size * 2n;
    } catch (e) {
      if (isTransient(e) && tries < 6) {
        await sleep(400 * 2 ** tries++);
        continue;
      }
      const span = end - start + 1n;
      if (span > min) {
        size = span / 2n;
        continue;
      }
      throw e;
    }
  }
  return out;
}

// ------------------------------------------------------------------ Qudit event sources

export const MODULES = ["Oracle", "Beacon", "Compute", "Vaults", "Swap", "Streams", "Registry", "Art", "Faucet"] as const;
export type Module = (typeof MODULES)[number];

export type Source = { module: Module; label: string; address: Address; abi: Abi };

/** Every Qudit contract in a deployment that emits events, skipping the ones not deployed yet. */
export function quditSources(d: Deployment): Source[] {
  const list: [Module, string, Address | undefined, Abi][] = [
    ["Oracle", "Randomness oracle", d.QuantumRandomOracle, ABI.oracle],
    // drand rounds verified on chain; the oracle reads them to finalise requests.
    ["Beacon", "drand beacon", d.DrandBeacon, ABI.beacon],
    ["Compute", "Compute market", d.QuantumComputeMarket, ABI.market],
    ["Vaults", "Vault factory", d.QuantumVaultFactory, ABI.factory],
    ["Swap", "Quantum swap", d.QuantumSwap, ABI.swap],
    ["Streams", "Quantum stream", d.QuantumStream, ABI.stream],
    ["Registry", "Node registry", d.NodeRegistry, ABI.registry],
    ["Art", "Qudit Interference", d.QuditInterference, ABI.interference],
    ["Faucet", "Testnet faucet", d.QuditFaucet, ABI.faucet],
  ];
  return list.filter(([, , a]) => !!a).map(([module, label, address, abi]) => ({ module, label, address: address!, abi }));
}

/** Earliest block any Qudit contract in this deployment could have emitted at. */
export function earliestBlock(d: Deployment) {
  const a = BigInt(d.fromBlock);
  const b = oracleFromBlock(d);
  return a < b ? a : b;
}

export type QLog = {
  key: string;
  module: Module;
  address: Address;
  event: string;
  args: Record<string, unknown>;
  block: bigint;
  tx: Hex;
  logIndex: number;
};

/**
 * Decode raw logs with the ABI of the Qudit contract that emitted them. Logs the current ABI cannot
 * decode (e.g. a contract deployed from an older version of the source) are kept as "Unknown event"
 * with their raw topics, so nothing silently disappears from the feed.
 */
export function decodeQuditLogs(sources: Source[], logs: { address: string; data: Hex; topics: Hex[]; blockNumber: bigint | null; transactionHash: Hex | null; logIndex: number | null }[]): QLog[] {
  const by = new Map(sources.map((s) => [s.address.toLowerCase(), s]));
  const out: QLog[] = [];
  for (const l of logs) {
    const s = by.get(l.address.toLowerCase());
    if (!s || !l.topics.length) continue;
    const base = {
      key: `${l.transactionHash}-${l.logIndex}`,
      module: s.module,
      address: s.address,
      block: l.blockNumber ?? 0n,
      tx: l.transactionHash as Hex,
      logIndex: l.logIndex ?? 0,
    };
    try {
      const d: any = decodeEventLog({ abi: s.abi, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
      out.push({ ...base, event: String(d.eventName), args: (d.args ?? {}) as Record<string, unknown> });
    } catch {
      out.push({ ...base, event: "Unknown event", args: { topic0: l.topics[0], topics: l.topics.slice(1), data: l.data } });
    }
  }
  return out;
}

/** Newest first. */
export const byNewest = (a: QLog, b: QLog) => (a.block === b.block ? b.logIndex - a.logIndex : a.block > b.block ? -1 : 1);

/**
 * Events that carry large payloads (BatchEvidence holds the full IBM XEB sample transcript, often
 * several KB). Bulk feeds leave them out; pages that need one fetch it for a single id.
 */
export const HEAVY_EVENTS = new Set(["BatchEvidence"]);

/**
 * Every event declared by the given sources' ABIs except `exclude`, deduplicated by selector.
 * Pass as `events` to getLogs so the RPC filters on topic0 and never sends the excluded payloads.
 * Note: logs whose selector is not in any current ABI are filtered out by the RPC too.
 */
export function feedEvents(sources: Source[], exclude: Set<string> = HEAVY_EVENTS): AbiEvent[] {
  const seen = new Set<string>();
  const out: AbiEvent[] = [];
  for (const s of sources)
    for (const item of s.abi) {
      if (item.type !== "event" || exclude.has(item.name)) continue;
      const sel = toEventSelector(item);
      if (seen.has(sel)) continue;
      seen.add(sel);
      out.push(item);
    }
  return out;
}
