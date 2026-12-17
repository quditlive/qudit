import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { PublicClient } from "viem";
import { useWallet } from "../lib/wallet";

export type Heartbeat = {
  /** Latest block number read from the RPC (kept from the last good read when a later one fails). */
  block?: bigint;
  /** When `block` was read (ms since epoch). */
  at?: number;
  /** Round-trip time of the last good read. */
  ms?: number;
  status: "connecting" | "ok" | "error";
  error?: string;
};

/**
 * One shared block-number poll per public client, however many components watch it.
 * Polls every `HEARTBEAT_MS` while the tab is visible.
 */
const HEARTBEAT_MS = 8000;

type Store = { state: Heartbeat; subs: Set<() => void>; timer?: ReturnType<typeof setTimeout>; busy?: boolean; poll(): void };
const stores = new WeakMap<PublicClient, Store>();

function storeFor(client: PublicClient): Store {
  let s = stores.get(client);
  if (s) return s;
  const store: Store = {
    state: { status: "connecting" },
    subs: new Set(),
    poll: async () => {
      if (store.busy) return;
      clearTimeout(store.timer);
      if (typeof document !== "undefined" && document.hidden) {
        store.timer = setTimeout(store.poll, HEARTBEAT_MS);
        return;
      }
      const t0 = performance.now();
      store.busy = true;
      try {
        const block = await client.getBlockNumber({ cacheTime: 0 });
        store.state = { block, at: Date.now(), ms: Math.round(performance.now() - t0), status: "ok" };
      } catch (e: any) {
        store.state = { ...store.state, status: "error", error: e?.shortMessage ?? e?.message ?? String(e) };
      } finally {
        store.busy = false;
      }
      store.subs.forEach((f) => f());
      if (store.subs.size) store.timer = setTimeout(store.poll, HEARTBEAT_MS);
    },
  };
  stores.set(client, store);
  return store;
}

export function useHeartbeat(): Heartbeat & { retry(): void } {
  const { publicClient } = useWallet();
  const store = storeFor(publicClient);
  const subscribe = useCallback(
    (cb: () => void) => {
      store.subs.add(cb);
      if (store.subs.size === 1) store.poll();
      return () => {
        store.subs.delete(cb);
        if (!store.subs.size) clearTimeout(store.timer);
      };
    },
    [store],
  );
  const state = useSyncExternalStore(subscribe, () => store.state);
  return { ...state, retry: store.poll };
}

/** Seconds since `at`, re-rendered every second. */
export function useAge(at?: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return at === undefined ? undefined : Math.max(0, Math.round((now - at) / 1000));
}

export function Dot({ tone }: { tone: "ok" | "error" | "connecting" }) {
  const color = tone === "ok" ? "bg-ok" : tone === "error" ? "bg-bad" : "bg-warn";
  return (
    <span className="relative inline-flex h-2 w-2 shrink-0">
      {tone === "ok" && <span className={`absolute inline-flex h-full w-full animate-ping rounded-full ${color} opacity-60 motion-reduce:hidden`} />}
      <span className={`relative inline-flex h-2 w-2 rounded-full ${color}`} />
    </span>
  );
}

/** Header badge: latest block of the selected chain and whether its RPC answers. Click to re-check now. */
export function LiveBadge() {
  const { chain } = useWallet();
  const hb = useHeartbeat();
  const age = useAge(hb.at);
  const title =
    hb.status === "ok"
      ? `${chain.name} RPC answered in ${hb.ms} ms. Latest block ${hb.block?.toLocaleString("en-US")}, read ${age}s ago. Polls every ${HEARTBEAT_MS / 1000}s.`
      : hb.status === "error"
        ? `${chain.name} RPC did not answer: ${hb.error}. Click to retry.`
        : `Connecting to ${chain.name} RPC…`;
  return (
    <button
      onClick={hb.retry}
      title={title}
      aria-label={title}
      className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 font-mono text-[11px] transition ${
        hb.status === "error" ? "border-bad/40 text-bad hover:bg-bad/10" : "border-line-2 text-mute hover:text-fg"
      }`}
    >
      <Dot tone={hb.status} />
      {/* Number hidden where the desktop nav needs the room (lg only); the dot and tooltip always show. */}
      <span className="hidden sm:inline lg:hidden xl:inline">
        {hb.status === "error" ? "RPC down" : hb.block !== undefined ? `#${hb.block.toLocaleString("en-US")}` : "…"}
      </span>
    </button>
  );
}

/** Inline error line with a retry button, for any block of on-chain numbers that failed to load. */
export function ReadError({ error, onRetry, stale, className = "" }: { error: string; onRetry(): void; stale?: boolean; className?: string }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-bad ${className}`}>
      <span className="min-w-0 break-words">
        {stale ? "Latest refresh failed, showing the last values read" : "Could not read the chain"}: {error}
      </span>
      <button onClick={onRetry} className="rounded-md border border-bad/40 px-2 py-0.5 text-bad hover:bg-bad/10">
        Retry
      </button>
    </div>
  );
}
