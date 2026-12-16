import { useCallback, useEffect, useMemo, useState } from "react";
import { keccak256, parseEther, toBytes, zeroAddress, type Address, type Hex } from "viem";
import { PRESETS, distribution, parseQasm, sample, toQasm3, type Counts } from "@shared/qsim";
import { Badge, Button, Card, Field, Input, Mono, NotDeployed, PageHead, TextArea, TxNote, type TxState } from "../components/ui";
import { Histogram } from "../components/Histogram";
import { ABI, JOB_STATUS } from "../lib/contracts";
import { useWallet } from "../lib/wallet";
import { ago, errMsg, eth, fromDataUri, short, toDataUri } from "../lib/format";

type JobSpec = { v: 1; qasm: string; shots: number; backend: "qpu" };
type JobResult = { counts: Counts; shots: number; backend: string; ibmJobId?: string; physicalQubits?: number[]; czCount?: number; swaps?: number; ranAt?: string };
type JobRow = {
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
};

const STATUS_TONE: Record<string, "q" | "v" | "ok" | "warn" | "bad" | "mute"> = {
  Open: "q",
  Claimed: "v",
  Submitted: "warn",
  Disputed: "bad",
  Completed: "ok",
  Cancelled: "mute",
};

export function Compute() {
  const { deployment, publicClient, getWalletClient, account } = useWallet();
  const [preset, setPreset] = useState("bell");
  const [src, setSrc] = useState(PRESETS.bell.qasm);
  const [shots, setShots] = useState(1024);
  const [sim, setSim] = useState<{ counts: Counts; exact: Record<string, number>; ms: number } | null>(null);
  const [reward, setReward] = useState("0.001");
  const [hours, setHours] = useState(24);
  const [tx, setTx] = useState<TxState>({ status: "idle" });
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [window_, setWindow] = useState<bigint>(0n);

  const parsed = useMemo(() => {
    try {
      return { circuit: parseQasm(src) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [src]);

  const runSim = () => {
    if (!parsed.circuit) return;
    const t0 = performance.now();
    const exact = distribution(parsed.circuit);
    const counts = sample(parsed.circuit, shots);
    setSim({ counts, exact, ms: performance.now() - t0 });
  };

  const loadJobs = useCallback(async () => {
    if (!deployment) return;
    const m = { address: deployment.QuantumComputeMarket, abi: ABI.market } as const;
    const n = (await publicClient.readContract({ ...m, functionName: "jobCount" })) as bigint;
    setWindow((await publicClient.readContract({ ...m, functionName: "challengeWindow" })) as bigint);
    const ids: bigint[] = [];
    for (let i = n - 1n; i >= 0n && ids.length < 20; i--) ids.push(i);
    const rows = await Promise.all(
      ids.map(async (id) => {
        const [j, specURI, resultURI, backendName] = await Promise.all([
          publicClient.readContract({ ...m, functionName: "getJob", args: [id] }) as Promise<any>,
          publicClient.readContract({ ...m, functionName: "specURI", args: [id] }) as Promise<string>,
          publicClient.readContract({ ...m, functionName: "resultURI", args: [id] }) as Promise<string>,
          publicClient.readContract({ ...m, functionName: "backendOf", args: [id] }) as Promise<string>,
        ]);
        return { id, ...j, spec: fromDataUri<JobSpec>(specURI), result: fromDataUri<JobResult>(resultURI), backend: backendName } as JobRow;
      }),
    );
    setJobs(rows);
  }, [deployment, publicClient]);

  useEffect(() => {
    loadJobs().catch(() => {});
    const t = setInterval(() => loadJobs().catch(() => {}), 15000);
    return () => clearInterval(t);
  }, [loadJobs]);

  const send = async (label: string, fn: (wc: any) => Promise<Hex>) => {
    setTx({ status: "pending", message: label });
    try {
      const wc = await getWalletClient();
      const hash = await fn(wc);
      setTx({ status: "pending", hash, message: label });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      setTx({ status: r.status === "success" ? "done" : "error", hash, message: r.status === "success" ? `${label}: confirmed.` : `${label}: reverted.` });
      loadJobs();
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };

  const postJob = () => {
    if (!parsed.circuit || !deployment) return;
    const spec: JobSpec = { v: 1, qasm: toQasm3(parsed.circuit), shots, backend: "qpu" };
    const json = JSON.stringify(spec);
    const specHash = keccak256(toBytes(json));
    const value = parseEther(reward || "0");
    const deadline = BigInt(Math.floor(Date.now() / 1000) + hours * 3600);
    return send("Post job", (wc) =>
      wc.writeContract({
        address: deployment.QuantumComputeMarket,
        abi: ABI.market,
        functionName: "postJob",
        args: [zeroAddress, value, specHash, toDataUri(spec), deadline],
        value,
      }),
    );
  };

  const act = (fn: string, id: bigint) =>
    send(`${fn} #${id}`, (wc) => wc.writeContract({ address: deployment!.QuantumComputeMarket, abi: ABI.market, functionName: fn, args: [id] }));

  return (
    <div>
      <PageHead kicker="01 · Compute" title="Quantum compute, settled on chain">
        Write an OpenQASM circuit and preview its ideal (noiseless) distribution in the browser. Then post it as a job: the reward sits in escrow
        until a bonded solver runs it on a real IBM quantum computer and returns the measured counts with the IBM job id.
      </PageHead>

      <div className="grid gap-5 lg:grid-cols-[1.15fr_1fr]">
        <Card
          title="Circuit"
          right={
            <div className="flex flex-wrap gap-1">
              {Object.entries(PRESETS).map(([k, p]) => (
                <button
                  key={k}
                  onClick={() => {
                    setPreset(k);
                    setSrc(p.qasm);
                    setSim(null);
                  }}
                  className={`rounded-md px-2 py-1 text-xs ${preset === k ? "bg-q/15 text-q" : "text-mute hover:text-fg"}`}
                >
                  {p.title.split(" (")[0]}
                </button>
              ))}
            </div>
          }
        >
          {PRESETS[preset] && <p className="mb-3 text-sm text-mute">{PRESETS[preset].desc}</p>}
          <TextArea rows={14} spellCheck={false} value={src} onChange={(e) => (setSrc(e.target.value), setPreset(""), setSim(null))} />
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div className="w-32">
              <Field label="Shots">
                <Input type="number" min={1} max={100000} value={shots} onChange={(e) => setShots(Math.max(1, Math.min(100000, Number(e.target.value))))} />
              </Field>
            </div>
            <Button onClick={runSim} disabled={!parsed.circuit}>
              Preview (ideal)
            </Button>
            <span className="pb-2 text-xs text-dim">
              {parsed.error ? <span className="text-bad">{parsed.error}</span> : `${parsed.circuit!.numQubits} qubits · ${parsed.circuit!.gates.length} gates`}
            </span>
          </div>
        </Card>

        <div className="space-y-5">
          <Card title="Ideal preview" right={sim && <span className="text-xs text-dim">{sim.ms.toFixed(1)} ms · noiseless, in your browser</span>}>
            {sim ? (
              <>
                <Histogram counts={sim.counts} exact={sim.exact} />
                <p className="mt-3 text-xs text-dim">Bars are sampled shots; the thin line marks the exact probability. Qubit 0 is the rightmost bit.</p>
              </>
            ) : (
              <p className="text-sm text-dim">Preview the noiseless distribution. Real hardware adds noise, so posted jobs come back with small extra outcomes.</p>
            )}
          </Card>

          <Card title="Post as a job">
            {!deployment ? (
              <NotDeployed />
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Reward (ETH)">
                    <Input value={reward} onChange={(e) => setReward(e.target.value)} />
                  </Field>
                  <Field label="Deadline (hours)">
                    <Input type="number" min={1} value={hours} onChange={(e) => setHours(Math.max(1, Number(e.target.value)))} />
                  </Field>
                </div>
                <p className="rounded-md border border-q/30 bg-q/5 px-3 py-2 text-xs text-mute">
                  Runs on IBM quantum hardware (Heron, 156 qubits). The solver transpiles your circuit to the device and publishes the IBM job id.
                </p>
                <Button onClick={postJob} disabled={!parsed.circuit || tx.status === "pending"} className="w-full">
                  {account ? "Post job" : "Connect wallet & post job"}
                </Button>
                <p className="text-xs text-dim">The circuit and settings are stored on chain with the job, so any solver can pick it up.</p>
                <TxNote tx={tx} />
              </div>
            )}
          </Card>
        </div>
      </div>

      {deployment && (
        <div className="mt-10">
          <h2 className="mb-4 text-lg font-semibold">Recent jobs</h2>
          {jobs.length === 0 && <p className="text-sm text-dim">No jobs yet.</p>}
          <div className="space-y-3">
            {jobs.map((j) => {
              const status = JOB_STATUS[j.status];
              const now = BigInt(Math.floor(Date.now() / 1000));
              const mine = account && j.requester.toLowerCase() === account.toLowerCase();
              const windowOver = j.submittedAt > 0n && now > j.submittedAt + window_;
              return (
                <Card key={String(j.id)}>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <span className="font-mono text-sm text-fg">#{String(j.id)}</span>
                    <Badge tone={STATUS_TONE[status]}>{status}</Badge>
                    <span className="text-sm text-mute">{j.token === zeroAddress ? `${eth(j.reward)} ETH` : `token ${short(j.token)}`}</span>
                    {j.spec && <span className="text-xs text-dim">{j.spec.shots} shots</span>}
                    <span className="text-xs text-dim">by {short(j.requester)}</span>
                    {j.solver !== zeroAddress && <span className="text-xs text-dim">solver {short(j.solver)}</span>}
                    <span className="text-xs text-dim">deadline {new Date(Number(j.deadline) * 1000).toLocaleString()}</span>
                    <div className="ml-auto flex gap-2">
                      {mine && (status === "Open" || (status === "Claimed" && now > j.deadline)) && (
                        <Button variant="ghost" onClick={() => act("cancel", j.id)}>
                          {status === "Open" ? "Cancel" : "Reclaim + slash"}
                        </Button>
                      )}
                      {mine && status === "Submitted" && !windowOver && (
                        <>
                          <Button onClick={() => act("accept", j.id)}>Accept</Button>
                          <Button variant="danger" onClick={() => act("dispute", j.id)}>
                            Dispute
                          </Button>
                        </>
                      )}
                      {status === "Submitted" && windowOver && (
                        <Button variant="ghost" onClick={() => act("finalize", j.id)}>
                          Finalize
                        </Button>
                      )}
                    </div>
                  </div>
                  {j.result && (
                    <div className="mt-4 grid gap-4 border-t border-line pt-4 md:grid-cols-[1fr_auto]">
                      <Histogram counts={j.result.counts} max={8} />
                      <div className="space-y-1 text-xs text-mute md:w-64">
                        <div>
                          Backend: <Mono className="text-fg">{j.backend || j.result.backend}</Mono>
                        </div>
                        {j.result.ibmJobId && (
                          <div>
                            IBM job id: <Mono className="text-fg break-all">{j.result.ibmJobId}</Mono>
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
                        {j.submittedAt > 0n && <div>Submitted {ago(j.submittedAt)}</div>}
                      </div>
                    </div>
                  )}
                  {j.spec && !j.result && (
                    <details className="mt-3">
                      <summary className="cursor-pointer text-xs text-dim">Circuit</summary>
                      <pre className="mt-2 overflow-x-auto font-mono text-xs text-mute">{j.spec.qasm}</pre>
                    </details>
                  )}
                </Card>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
