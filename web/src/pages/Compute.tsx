import { useEffect, useMemo, useState } from "react";
import { parseEther, zeroAddress } from "viem";
import { PRESETS, distribution, parseQasm, sample, toQasm3, type Counts } from "@shared/qsim";
import { Button, Card, Field, Input, NotDeployed, PageHead, TextArea, TxNote } from "../components/ui";
import { Histogram } from "../components/Histogram";
import { ABI } from "../lib/contracts";
import { useWallet } from "../lib/wallet";
import { JobList, encodeSpec, useJobs, useSend, type QasmSpec } from "./compute/jobs";
import { Optimize } from "./compute/Optimize";
import { Programs } from "./compute/Programs";
import { Backends } from "./compute/Backends";
import { MyJobs } from "./compute/MyJobs";

const TABS = [
  ["playground", "Playground"],
  ["optimize", "Optimize"],
  ["programs", "Programs"],
  ["backends", "Backends"],
  ["mine", "My jobs"],
] as const;
type Tab = (typeof TABS)[number][0];

function useTab(): [Tab, (t: Tab) => void] {
  const get = () => (window.location.hash.split("/")[2] as Tab) || "playground";
  const [t, setT] = useState<Tab>(get);
  useEffect(() => {
    const on = () => setT(get());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [t, (x) => (window.location.hash = `#/compute/${x}`)];
}

export function Compute() {
  const [tab, setTab] = useTab();
  return (
    <div>
      <PageHead kicker="01 · Compute" title="Quantum cloud, settled on chain">
        Run circuits and optimisation problems on IBM quantum hardware and pay from your wallet. Rewards sit in escrow until a bonded solver
        returns measured results with the IBM job id. Developers publish reusable programs and earn a royalty on every run.
      </PageHead>
      <div className="mb-6 flex gap-1 overflow-x-auto border-b border-line">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-sm transition ${tab === k ? "border-q text-fg" : "border-transparent text-mute hover:text-fg"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "playground" && <Playground />}
      {tab === "optimize" && <Optimize />}
      {tab === "programs" && <Programs />}
      {tab === "backends" && <Backends />}
      {tab === "mine" && <MyJobs />}
    </div>
  );
}

function Playground() {
  const { deployment, account } = useWallet();
  const [preset, setPreset] = useState("bell");
  const [src, setSrc] = useState(PRESETS.bell.qasm);
  const [shots, setShots] = useState(1024);
  const [sim, setSim] = useState<{ counts: Counts; exact: Record<string, number>; ms: number } | null>(null);
  const [reward, setReward] = useState("0.001");
  const [hours, setHours] = useState(24);
  const { jobs, window: w, reload } = useJobs();
  const { tx, send } = useSend(reload);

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

  const postJob = () => {
    if (!parsed.circuit || !deployment) return;
    const spec: QasmSpec = { v: 1, qasm: toQasm3(parsed.circuit), shots, backend: "qpu" };
    const { specHash, uri } = encodeSpec(spec);
    const value = parseEther(reward || "0");
    const deadline = BigInt(Math.floor(Date.now() / 1000) + hours * 3600);
    send("Post job", (wc) =>
      wc.writeContract({ address: deployment.QuantumComputeMarket, abi: ABI.market, functionName: "postJob", args: [zeroAddress, value, specHash, uri, deadline], value }),
    );
  };

  const act = (fn: string, id: bigint) =>
    send(`${fn} #${id}`, (wc) => wc.writeContract({ address: deployment!.QuantumComputeMarket, abi: ABI.market, functionName: fn, args: [id] }));

  return (
    <>
      <div className="grid gap-5 lg:grid-cols-[1.15fr_1fr]">
        <Card
          title="Circuit"
          right={
            <select
              value={preset}
              onChange={(e) => {
                const k = e.target.value;
                setPreset(k);
                if (PRESETS[k]) setSrc(PRESETS[k].qasm);
                setSim(null);
              }}
              className="rounded-md border border-line-2 bg-ink px-2 py-1 text-xs text-fg"
              aria-label="Template"
            >
              <option value="">Custom</option>
              {Object.entries(PRESETS).map(([k, p]) => (
                <option key={k} value={k}>
                  {p.title}
                </option>
              ))}
            </select>
          }
        >
          {PRESETS[preset] && <p className="mb-3 text-sm text-mute">{PRESETS[preset].desc}</p>}
          <TextArea rows={15} spellCheck={false} value={src} onChange={(e) => (setSrc(e.target.value), setPreset(""), setSim(null))} />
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

          <Card title="Run on hardware">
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
                  Runs on IBM quantum hardware (Heron, 156 qubits). The solver transpiles your circuit to the device's native gates and publishes the IBM
                  job id. See the Backends tab for live queue and calibration.
                </p>
                <Button onClick={postJob} disabled={!parsed.circuit || tx.status === "pending"} className="w-full">
                  {account ? "Post job" : "Connect wallet & post job"}
                </Button>
                <TxNote tx={tx} />
              </div>
            )}
          </Card>
        </div>
      </div>

      {deployment && (
        <div className="mt-10">
          <h2 className="mb-4 text-lg font-semibold">Recent jobs</h2>
          <JobList jobs={jobs} window={w} onAct={act} />
        </div>
      )}
    </>
  );
}
