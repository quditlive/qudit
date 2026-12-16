// Live catalog of the quantum backends Qudit nodes can reach. Each registered node publishes a
// compact snapshot (status, queue, median calibration from IBM's /properties) in its NodeRegistry
// metadata with every heartbeat, so this table needs no server: it is read straight from chain.
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { Badge, Card, Mono } from "../../components/ui";
import { ABI } from "../../lib/contracts";
import { useWallet } from "../../lib/wallet";
import { ago, errMsg, short } from "../../lib/format";

type Compact = [string, number, 0 | 1, number, number | null, number | null, number | null, number | null, number | null];
type Row = { operator: Address; node: string; at: number; heartbeat: bigint; b: Compact };

const pct = (x: number | null, d = 2) => (x === null ? "—" : `${(x * 100).toFixed(d)}%`);
const us = (x: number | null) => (x === null ? "—" : `${Math.round(x)} µs`);

export function Backends() {
  const { deployment, publicClient } = useWallet();
  const [rows, setRows] = useState<Row[]>();
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!deployment?.NodeRegistry) return;
    const reg = { address: deployment.NodeRegistry, abi: ABI.registry } as const;
    (async () => {
      const n = (await publicClient.readContract({ ...reg, functionName: "operatorCount" })) as bigint;
      const ops = (await publicClient.readContract({ ...reg, functionName: "operators", args: [0n, n] })) as Address[];
      const out: Row[] = [];
      for (const op of ops) {
        const node = (await publicClient.readContract({ ...reg, functionName: "getNode", args: [op] })) as any;
        try {
          const meta = JSON.parse(node.metadata);
          for (const b of meta.backends ?? []) out.push({ operator: op, node: meta.name ?? short(op), at: meta.at ?? 0, heartbeat: node.lastHeartbeat, b });
        } catch {}
      }
      setRows(out);
    })().catch((e) => setErr(errMsg(e)));
  }, [deployment, publicClient]);

  return (
    <div className="space-y-5">
      <Card title="Quantum backends" right={<span className="text-xs text-dim">published on chain by staked nodes</span>}>
        {!deployment?.NodeRegistry ? (
          <p className="text-sm text-dim">The node registry is not deployed on this network yet.</p>
        ) : !rows ? (
          <p className="text-sm text-dim">{err || "Reading node registry…"}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-dim">No node has published a backend snapshot yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="text-xs text-dim">
                <tr className="text-left">
                  <th className="pb-2 font-normal">Backend</th>
                  <th className="pb-2 font-normal">Qubits</th>
                  <th className="pb-2 font-normal">Status</th>
                  <th className="pb-2 text-right font-normal">Queue</th>
                  <th className="pb-2 text-right font-normal">Readout err</th>
                  <th className="pb-2 text-right font-normal">2q err</th>
                  <th className="pb-2 text-right font-normal">1q err</th>
                  <th className="pb-2 text-right font-normal">T1 / T2</th>
                  <th className="pb-2 text-right font-normal">Reported</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.operator}-${r.b[0]}`} className="border-t border-line">
                    <td className="py-2">
                      <Mono className="text-fg">{r.b[0]}</Mono>
                      <div className="text-[11px] text-dim">via {r.node}</div>
                    </td>
                    <td className="font-mono">{r.b[1]}</td>
                    <td>
                      <Badge tone={r.b[2] ? "ok" : "warn"}>{r.b[2] ? "online" : "unavailable"}</Badge>
                    </td>
                    <td className="text-right font-mono">{r.b[3]}</td>
                    <td className="text-right font-mono">{pct(r.b[4])}</td>
                    <td className="text-right font-mono">{pct(r.b[5])}</td>
                    <td className="text-right font-mono">{pct(r.b[6], 3)}</td>
                    <td className="text-right font-mono">
                      {us(r.b[7])} / {us(r.b[8])}
                    </td>
                    <td className="text-right text-xs text-dim">{r.at ? ago(r.at) : ago(r.heartbeat)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title="Pricing">
        <div className="grid gap-4 text-sm text-mute md:grid-cols-3">
          <div>
            <div className="mb-1 text-fg">Circuits and QUBO jobs</div>
            You set the reward in ETH or any ERC-20 (e.g. USDG). Solvers choose which jobs to take; a higher reward is picked up first. A solver bonds 10%
            of the reward and loses it if it misses the deadline.
          </div>
          <div>
            <div className="mb-1 text-fg">Programs</div>
            Developers set a royalty of 0–20% per run, paid from the reward when the job completes. Protocol fee is shown on the Network page.
          </div>
          <div>
            <div className="mb-1 text-fg">Randomness</div>
            A flat oracle fee per request, set on chain (see Randomness). Hardware time comes from IBM Quantum's free Open Plan, so capacity is limited:
            check the queue above.
          </div>
        </div>
      </Card>
    </div>
  );
}
