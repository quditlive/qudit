import { useCallback, useEffect, useState } from "react";
import { toHex } from "viem";
import { ABI } from "../lib/contracts";
import { useWallet } from "../lib/wallet";
import { ago, errMsg } from "../lib/format";
import { Dot, ReadError, useAge, useHeartbeat } from "./Live";

type Latest = {
  id: bigint;
  randomness: bigint;
  requestedAt: bigint;
  beaconRound: bigint;
  sources: number;
  revealed: number;
};

/** How many of the newest requests to look through for the latest fulfilled one. */
const LOOKBACK = 6;

/**
 * Hero side panel with real chain data: the head block of the selected chain and the newest fulfilled
 * randomness request, drawn as its 256 bits. Nothing here is made up: if a read fails it says so.
 */
export function HeroLive() {
  const { publicClient, deployment, chain } = useWallet();
  const hb = useHeartbeat();
  const age = useAge(hb.at);
  const [latest, setLatest] = useState<Latest | null>();
  const [count, setCount] = useState<bigint>();
  const [err, setErr] = useState("");
  const [nonce, setNonce] = useState(0);
  const retry = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    setLatest(undefined);
    setCount(undefined);
    setErr("");
  }, [publicClient, deployment]);

  useEffect(() => {
    if (!deployment) return;
    let stop = false;
    const o = { address: deployment.QuantumRandomOracle, abi: ABI.oracle } as const;
    const load = async () => {
      try {
        const n = (await publicClient.readContract({ ...o, functionName: "requestCount" })) as bigint;
        const ids: bigint[] = [];
        for (let i = n - 1n; i >= 0n && ids.length < LOOKBACK; i--) ids.push(i);
        const reqs = (await Promise.all(ids.map((id) => publicClient.readContract({ ...o, functionName: "getRequest", args: [id] })))) as any[];
        let found: Latest | null = null;
        for (let k = 0; k < reqs.length; k++) {
          const r = reqs[k];
          if (r.settled && r.randomness !== 0n) {
            found = { id: ids[k], randomness: r.randomness, requestedAt: r.requestedAt, beaconRound: r.beaconRound, sources: Number(r.sources), revealed: Number(r.revealed) };
            break;
          }
        }
        if (stop) return;
        setCount(n);
        setLatest(found);
        setErr("");
      } catch (e) {
        if (!stop) setErr(errMsg(e));
      }
    };
    load();
    const t = setInterval(load, 20000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [publicClient, deployment, nonce]);

  const hex = latest ? toHex(latest.randomness, { size: 32 }) : undefined;
  const bits = latest ? latest.randomness.toString(2).padStart(256, "0") : undefined;

  return (
    <div className="rounded-2xl border border-line-2 bg-ink/75 p-5 shadow-2xl backdrop-blur">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="flex items-center gap-2 font-mono uppercase tracking-wider text-mute">
          <Dot tone={hb.status} /> Live · {chain.name}
        </span>
        <span className="font-mono text-dim">
          {hb.status === "error" ? <span className="text-bad">RPC unreachable</span> : hb.block !== undefined ? `block #${hb.block.toLocaleString("en-US")}` : "connecting…"}
        </span>
      </div>
      {hb.status === "ok" && age !== undefined && (
        <div className="mt-1 text-right font-mono text-[11px] text-dim">
          read {age}s ago · {hb.ms} ms
        </div>
      )}

      <div className="mt-4 border-t border-line pt-4">
        <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-dim">Latest quantum randomness</div>
        {!deployment ? (
          <p className="mt-2 text-sm text-mute">The oracle is not deployed on {chain.name} yet.</p>
        ) : err ? (
          <ReadError className="mt-2" error={err} onRetry={retry} stale={latest !== undefined} />
        ) : latest === undefined ? (
          <div className="mt-3 grid grid-cols-16 gap-[3px] opacity-40" aria-hidden>
            {Array.from({ length: 256 }, (_, i) => (
              <span key={i} className="aspect-square animate-pulse rounded-[2px] bg-line-2" />
            ))}
          </div>
        ) : latest === null ? (
          <p className="mt-2 text-sm text-mute">
            {count === 0n ? "No randomness has been requested on this chain yet." : `None of the newest ${LOOKBACK} requests is fulfilled yet.`}{" "}
            <a href="/random" className="text-q hover:underline">
              Request one
            </a>
          </p>
        ) : null}

        {latest && bits && hex && (
          <>
            <div className="mt-3 grid grid-cols-16 gap-[3px]" title="The 256 bits of this value, most significant first">
              {Array.from(bits, (b, i) => (
                <span key={i} className={`aspect-square rounded-[2px] ${b === "1" ? (i % 16 < 8 ? "bg-q/90" : "bg-v/90") : "bg-line"}`} />
              ))}
            </div>
            <div className="mt-3 break-all font-mono text-[11px] leading-relaxed text-fg/80">{hex}</div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-mute">
              <span>request #{latest.id.toString()}</span>
              <span>
                {latest.revealed}/{latest.sources} quantum source{latest.sources === 1 ? "" : "s"}
              </span>
              <span>drand round {latest.beaconRound.toString()}</span>
              <span>{ago(latest.requestedAt)}</span>
            </div>
            <a href="/random" className="mt-3 inline-block text-xs text-q hover:underline">
              Verify it on the Randomness page →
            </a>
          </>
        )}
      </div>
    </div>
  );
}
