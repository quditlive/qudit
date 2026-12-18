// Job loading, posting and the job card, shared by every Compute tab.
import { useCallback, useEffect, useState } from "react";
import { keccak256, toBytes, zeroAddress, type Address, type Hex } from "viem";
import type { Counts } from "@shared/qsim";
import type { Qubo } from "@shared/qaoa";
import { Badge, Button, Card, Mono } from "../../components/ui";
import { Histogram } from "../../components/Histogram";
import { ABI, JOB_STATUS } from "../../lib/contracts";
import { useWallet } from "../../lib/wallet";
import { ago, errMsg, fromDataUri, short, toDataUri } from "../../lib/format";
import type { TxState } from "../../components/ui";
import { isQudit, rewardLabel } from "./reward";

export type QasmSpec = { v: 1; kind?: "qasm"; qasm: string; shots: number; backend: "qpu" };
export type QuboSpec = { v: 1; kind: "qubo"; qubo: Qubo; p: number; shots: number; backend: "qpu"; title?: string };
export type JobSpec = QasmSpec | QuboSpec;

export type JobResult = {
  counts: Counts;
  shots: number;
  backend: string;
  ibmJobId?: string;
  physicalQubits?: number[];
  czCount?: number;
  swaps?: number;
  ranAt?: string;
  kind?: "qubo";
  best?: { bitstring: string; bits: number[]; energy: number; count: number; labels?: string[] };
  energy?: { mean: number; min: number; max: number; std: number };
  bestFraction?: number;
  qaoa?: { p: number; gammas: number[]; betas: number[]; idealExpectation: number; idealOptimumProbability: number; method: string; note?: string };
};

export type JobRow = {
  id: bigint;
  requester: Address;
  token: Address;
  reward: bigint;
  bond: bigint;
  deadline: bigint;
  submittedAt: bigint;
  solver: Address;
  status: number;
  spec?: JobSpec;
  result?: JobResult;
  backend: string;
  programId: bigint;
};

const STATUS_TONE: Record<string, "q" | "v" | "ok" | "warn" | "bad" | "mute"> = {
  Open: "q",
  Claimed: "v",
  Submitted: "warn",
  Disputed: "bad",
  Completed: "ok",
  Cancelled: "mute",
};

/** The canonical (spec JSON, hash, data URI) triple: the solver checks keccak256(json) == specHash. */
export function encodeSpec(spec: JobSpec) {
  const json = JSON.stringify(spec);
  return { specHash: keccak256(toBytes(json)), uri: toDataUri(spec) };
}

/** Jobs newest first. `filter` runs on chain data before the URIs are fetched. */
export function useJobs(opts: { limit?: number; filter?: (j: JobRow) => boolean; refreshMs?: number } = {}) {
  const { deployment, publicClient } = useWallet();
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [window_, setWindow] = useState(0n);
  const [error, setError] = useState<string>();
  const { limit = 20, filter, refreshMs = 15000 } = opts;

  const load = useCallback(async () => {
    if (!deployment) return setJobs([]);
    const m = { address: deployment.QuantumComputeMarket, abi: ABI.market } as const;
    try {
      const n = (await publicClient.readContract({ ...m, functionName: "jobCount" })) as bigint;
      setWindow((await publicClient.readContract({ ...m, functionName: "challengeWindow" })) as bigint);
      const rows: JobRow[] = [];
      for (let id = n - 1n; id >= 0n && rows.length < limit; id--) {
        const j = (await publicClient.readContract({ ...m, functionName: "getJob", args: [id] })) as any;
        const row = { id, ...j, backend: "", programId: 0n } as JobRow;
        if (filter && !filter(row)) continue;
        const [specURI, resultURI, backend, programId] = await Promise.all([
          publicClient.readContract({ ...m, functionName: "specURI", args: [id] }) as Promise<string>,
          publicClient.readContract({ ...m, functionName: "resultURI", args: [id] }) as Promise<string>,
          publicClient.readContract({ ...m, functionName: "backendOf", args: [id] }) as Promise<string>,
          publicClient.readContract({ ...m, functionName: "programOf", args: [id] }).catch(() => 0n) as Promise<bigint>,
        ]);
        rows.push({ ...row, spec: fromDataUri<JobSpec>(specURI), result: fromDataUri<JobResult>(resultURI), backend, programId });
      }
      setJobs(rows);
      setError(undefined);
    } catch (e) {
      setError(errMsg(e));
    }
  }, [deployment, publicClient, limit, filter]);

  useEffect(() => {
    load();
    const t = setInterval(load, refreshMs);
    return () => clearInterval(t);
  }, [load, refreshMs]);

  return { jobs, window: window_, reload: load, error };
}

/** Send a transaction and track it in a TxState. */
export function useSend(onDone?: () => void) {
  const { getWalletClient, publicClient, chain } = useWallet();
  const [tx, setTx] = useState<TxState>({ status: "idle" });
  const send = async (label: string, fn: (wc: any) => Promise<Hex>) => {
    setTx({ status: "pending", message: label });
    try {
      const wc = await getWalletClient();
      const hash = await fn(Object.assign(Object.create(wc), { writeContract: (a: any) => wc.writeContract({ chain, account: wc.account, ...a }) }));
      setTx({ status: "pending", hash, message: label });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      setTx({ status: r.status === "success" ? "done" : "error", hash, message: r.status === "success" ? `${label}: confirmed.` : `${label}: reverted.` });
      onDone?.();
      return r;
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };
  return { tx, send, setTx };
}

export function JobCard({ j, window: window_, onAct }: { j: JobRow; window: bigint; onAct: (fn: string, id: bigint) => void }) {
  const { account, deployment } = useWallet();
  const status = JOB_STATUS[j.status];
  const now = BigInt(Math.floor(Date.now() / 1000));
  const mine = account && j.requester.toLowerCase() === account.toLowerCase();
  const windowOver = j.submittedAt > 0n && now > j.submittedAt + window_;
  const qubo = j.spec?.kind === "qubo" ? (j.spec as QuboSpec) : undefined;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="font-mono text-sm text-fg">#{String(j.id)}</span>
        <Badge tone={STATUS_TONE[status]}>{status}</Badge>
        <Badge tone={qubo ? "v" : "mute"}>{qubo ? `QUBO · QAOA p=${qubo.p}` : "circuit"}</Badge>
        {j.programId > 0n && <Badge tone="q">program {String(j.programId)}</Badge>}
        <span className={`text-sm ${isQudit(deployment, j.token) ? "text-q" : "text-mute"}`}>{rewardLabel(deployment, j.token, j.reward)}</span>
        {j.spec && <span className="text-xs text-dim">{j.spec.shots} shots</span>}
        <span className="text-xs text-dim">by {short(j.requester)}</span>
        {j.solver !== zeroAddress && <span className="text-xs text-dim">solver {short(j.solver)}</span>}
        <span className="text-xs text-dim">deadline {new Date(Number(j.deadline) * 1000).toLocaleString()}</span>
        <div className="ml-auto flex gap-2">
          {mine && (status === "Open" || (status === "Claimed" && now > j.deadline)) && (
            <Button variant="ghost" onClick={() => onAct("cancel", j.id)}>
              {status === "Open" ? "Cancel" : "Reclaim + slash"}
            </Button>
          )}
          {mine && status === "Submitted" && !windowOver && (
            <>
              <Button onClick={() => onAct("accept", j.id)}>Accept</Button>
              <Button variant="danger" onClick={() => onAct("dispute", j.id)}>
                Dispute
              </Button>
            </>
          )}
          {status === "Submitted" && windowOver && (
            <Button variant="ghost" onClick={() => onAct("finalize", j.id)}>
              Finalize
            </Button>
          )}
        </div>
      </div>
      {j.result && (
        <div className="mt-4 grid gap-4 border-t border-line pt-4 md:grid-cols-[1fr_auto]">
          <div>
            {j.result.best && (
              <div className="mb-3 rounded-lg border border-ok/30 bg-ok/5 px-3 py-2 text-sm">
                Best sampled: <Mono className="text-fg">{j.result.best.bitstring}</Mono> · energy{" "}
                <Mono className="text-fg">{j.result.best.energy.toFixed(4)}</Mono>
                {j.result.best.labels && j.result.best.labels.length > 0 && <> · selects {j.result.best.labels.join(", ")}</>}
                {j.result.bestFraction !== undefined && <span className="text-xs text-dim"> · {(j.result.bestFraction * 100).toFixed(1)}% of shots</span>}
              </div>
            )}
            <Histogram counts={j.result.counts} max={8} />
          </div>
          <div className="space-y-1 text-xs text-mute md:w-64">
            <div>
              Backend: <Mono className="text-fg">{j.backend || j.result.backend}</Mono>
            </div>
            {j.result.ibmJobId && (
              <div>
                IBM job id: <Mono className="break-all text-fg">{j.result.ibmJobId}</Mono>
              </div>
            )}
            {j.result.physicalQubits && (
              <div>
                Physical qubits: <Mono className="text-fg">{j.result.physicalQubits.join(", ")}</Mono>
              </div>
            )}
            {j.result.czCount !== undefined && (
              <div>
                {j.result.czCount} CZ gates · {j.result.swaps ?? 0} swaps after routing
              </div>
            )}
            {j.result.qaoa && (
              <div>
                Angles γ={j.result.qaoa.gammas.map((x) => x.toFixed(3)).join(",")} β={j.result.qaoa.betas.map((x) => x.toFixed(3)).join(",")} (pre-optimised
                classically)
              </div>
            )}
            {j.submittedAt > 0n && <div>Submitted {ago(j.submittedAt)}</div>}
          </div>
        </div>
      )}
      {j.spec && !j.result && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs text-dim">{qubo ? "QUBO" : "Circuit"}</summary>
          <pre className="mt-2 overflow-x-auto font-mono text-xs text-mute">{qubo ? JSON.stringify(qubo.qubo) : (j.spec as QasmSpec).qasm}</pre>
        </details>
      )}
    </Card>
  );
}

export function JobList({ jobs, window: w, onAct, empty = "No jobs yet." }: { jobs: JobRow[]; window: bigint; onAct: (fn: string, id: bigint) => void; empty?: string }) {
  if (jobs.length === 0) return <p className="text-sm text-dim">{empty}</p>;
  return (
    <div className="space-y-3">
      {jobs.map((j) => (
        <JobCard key={String(j.id)} j={j} window={w} onAct={onAct} />
      ))}
    </div>
  );
}
