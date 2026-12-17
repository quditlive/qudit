// QUBO optimisation on quantum hardware with QAOA. Flagship use: pick a basket of Robinhood stock
// tokens from real Chainlink price history (Markowitz mean–variance as a QUBO).
import { useMemo, useState } from "react";
import { parseEther, zeroAddress } from "viem";
import { bruteForce, optimizeAngles, portfolioQubo, qaoaProbabilities, keyFromBits, type Qubo } from "@shared/qaoa";
import { Badge, Button, Card, Field, Input, Mono, NotDeployed, TextArea, TxNote } from "../../components/ui";
import { Histogram } from "../../components/Histogram";
import { ABI } from "../../lib/contracts";
import { useWallet } from "../../lib/wallet";
import { errMsg } from "../../lib/format";
import { FEEDS, returnStats, type Stats } from "../../lib/prices";
import { KNOWN_TOKENS, rhMainnet } from "../../lib/chains";
import { TokenIcon } from "../../components/Picker";

const LOGO = new Map(KNOWN_TOKENS[4663].map((t) => [t.symbol, t]));
import { createPublicClient, http, type PublicClient } from "viem";
import { JobList, encodeSpec, useJobs, useSend, type QuboSpec } from "./jobs";

const mainnetClient = createPublicClient({ chain: rhMainnet, transport: http() }) as PublicClient;

/** Scale a QUBO so its largest coefficient is 1: same minimiser, better-conditioned angles. */
function normalise(q: Qubo): Qubo {
  const m = Math.max(...q.Q.flat().map(Math.abs), 1e-12);
  return { ...q, Q: q.Q.map((r) => r.map((v) => v / m)), offset: (q.offset ?? 0) / m };
}

const EXAMPLE: Qubo = {
  n: 4,
  Q: [
    [-1, 2, 0, 0],
    [0, -1, 2, 0],
    [0, 0, -1, 2],
    [2, 0, 0, -1],
  ],
  labels: ["a", "b", "c", "d"],
};

export function Optimize() {
  const { deployment, account } = useWallet();
  const [mode, setMode] = useState<"portfolio" | "custom">("portfolio");
  const [picked, setPicked] = useState<string[]>(["TSLA", "NVDA", "AAPL", "MSFT", "SPY", "QQQ"]);
  const [budget, setBudget] = useState(3);
  const [risk, setRisk] = useState(1);
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<Stats>();
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [custom, setCustom] = useState(JSON.stringify(EXAMPLE, null, 1));
  const [p, setP] = useState(1);
  const [shots, setShots] = useState(2000);
  const [reward, setReward] = useState("0.002");
  const [plan, setPlan] = useState<{ qubo: Qubo; opt: ReturnType<typeof bruteForce>; angles: ReturnType<typeof optimizeAngles>; ideal: Record<string, number>; ms: number }>();
  const { jobs, window: w, reload } = useJobs({ limit: 30 });
  const { tx, send } = useSend(reload);
  const quboJobs = jobs.filter((j) => j.spec?.kind === "qubo");

  const qubo: Qubo | undefined = useMemo(() => {
    try {
      if (mode === "custom") return JSON.parse(custom) as Qubo;
      if (!stats) return undefined;
      // Per-day mean and covariance; risk aversion weighs variance against return.
      return normalise(portfolioQubo({ expectedReturns: stats.mean, covariance: stats.cov, budget, riskAversion: risk, labels: stats.symbols }));
    } catch {
      return undefined;
    }
  }, [mode, custom, stats, budget, risk]);

  const loadPrices = async () => {
    setLoading(true);
    setErr("");
    setPlan(undefined);
    try {
      setStats(await returnStats(mainnetClient, picked, days));
    } catch (e) {
      setErr(errMsg(e));
    }
    setLoading(false);
  };

  const prepare = () => {
    if (!qubo) return;
    setErr("");
    setTimeout(() => {
      try {
        const t0 = performance.now();
        const opt = bruteForce(qubo);
        const angles = optimizeAngles(qubo, p);
        const pr = qaoaProbabilities(qubo, angles.gammas, angles.betas);
        const ideal: Record<string, number> = {};
        pr.forEach((v, i) => {
          if (v > 1e-4) ideal[keyFromBits(Array.from({ length: qubo.n }, (_, b) => (i >> b) & 1))] = Math.round(v * 10000);
        });
        setPlan({ qubo, opt, angles, ideal, ms: performance.now() - t0 });
      } catch (e) {
        setErr(errMsg(e));
      }
    }, 20);
  };

  const post = () => {
    if (!plan || !deployment) return;
    const spec: QuboSpec = { v: 1, kind: "qubo", qubo: plan.qubo, p, shots, backend: "qpu", title: mode === "portfolio" ? `Portfolio ${budget} of ${picked.join(",")}` : "Custom QUBO" };
    const { specHash, uri } = encodeSpec(spec);
    const value = parseEther(reward || "0");
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 24 * 3600);
    send("Post QUBO job", (wc) =>
      wc.writeContract({ address: deployment.QuantumComputeMarket, abi: ABI.market, functionName: "postJob", args: [zeroAddress, value, specHash, uri, deadline], value }),
    );
  };

  const act = (fn: string, id: bigint) =>
    send(`${fn} #${id}`, (wc) => wc.writeContract({ address: deployment!.QuantumComputeMarket, abi: ABI.market, functionName: fn, args: [id] }));

  return (
    <>
      <div className="grid gap-5 lg:grid-cols-[1.1fr_1fr]">
        <Card
          title="Problem"
          right={
            <div className="flex gap-1">
              {(["portfolio", "custom"] as const).map((m) => (
                <button key={m} onClick={() => (setMode(m), setPlan(undefined))} className={`rounded-md px-2 py-1 text-xs ${mode === m ? "bg-q/15 text-q" : "text-mute hover:text-fg"}`}>
                  {m === "portfolio" ? "Stock portfolio" : "Custom QUBO"}
                </button>
              ))}
            </div>
          }
        >
          {mode === "portfolio" ? (
            <div className="space-y-4">
              <p className="text-sm text-mute">
                Choose exactly <b className="text-fg">B</b> of the selected Robinhood stock tokens, minimising risk·variance − expected return. Returns and
                covariance come from Chainlink price feeds on Robinhood Chain (daily closes, read live from chain).
              </p>
              <div className="flex flex-wrap gap-1.5">
                {FEEDS.map((f) => {
                  const on = picked.includes(f.symbol);
                  return (
                    <button
                      key={f.symbol}
                      onClick={() => (setPicked(on ? picked.filter((s) => s !== f.symbol) : [...picked, f.symbol].slice(0, 10)), setStats(undefined), setPlan(undefined))}
                      className={`inline-flex items-center gap-1.5 rounded-md border py-1 pl-1 pr-2 font-mono text-xs ${on ? "border-q/50 bg-q/10 text-q" : "border-line-2 text-mute hover:text-fg"}`}
                    >
                      <TokenIcon symbol={f.symbol} logo={LOGO.get(f.symbol)?.logo} logoDark={LOGO.get(f.symbol)?.logoDark} stock={f.symbol !== "ETH"} size={16} />
                      {f.symbol}
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-3 gap-3">
                <Field label="Pick B">
                  <Input type="number" min={1} max={Math.max(1, picked.length - 1)} value={budget} onChange={(e) => (setBudget(Number(e.target.value)), setPlan(undefined))} />
                </Field>
                <Field label="Risk aversion">
                  <Input type="number" step={0.5} min={0} value={risk} onChange={(e) => (setRisk(Number(e.target.value)), setPlan(undefined))} />
                </Field>
                <Field label="Window (days)">
                  <Input type="number" min={7} max={120} value={days} onChange={(e) => (setDays(Number(e.target.value)), setStats(undefined))} />
                </Field>
              </div>
              <Button variant="ghost" onClick={loadPrices} disabled={loading || picked.length < 2}>
                {loading ? "Reading Chainlink rounds…" : stats ? "Reload prices" : "Load prices from chain"}
              </Button>
              {stats && (
                <table className="w-full text-xs">
                  <thead className="text-dim">
                    <tr>
                      <th className="text-left font-normal">Asset</th>
                      <th className="text-right font-normal">Last</th>
                      <th className="text-right font-normal">Mean / day</th>
                      <th className="text-right font-normal">Vol / day</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono">
                    {stats.symbols.map((s, i) => (
                      <tr key={s} className="border-t border-line">
                        <td className="py-1">{s}</td>
                        <td className="text-right">{stats.last[i].toFixed(2)}</td>
                        <td className={`text-right ${stats.mean[i] >= 0 ? "text-ok" : "text-bad"}`}>{(stats.mean[i] * 100).toFixed(3)}%</td>
                        <td className="text-right">{(Math.sqrt(stats.cov[i][i]) * 100).toFixed(2)}%</td>
                      </tr>
                    ))}
                  </tbody>
                  <caption className="caption-bottom pt-2 text-left text-dim">
                    {stats.days} daily log returns. Chainlink equity feeds report total-return value and pause outside US market hours.
                  </caption>
                </table>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-mute">
                Minimise xᵀQx + offset over binary x. Paste <Mono>{"{ n, Q, offset?, labels? }"}</Mono>, up to 16 variables.
              </p>
              <TextArea rows={12} spellCheck={false} value={custom} onChange={(e) => (setCustom(e.target.value), setPlan(undefined))} />
              {!qubo && <p className="text-xs text-bad">Not valid JSON.</p>}
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4">
            <div className="w-24">
              <Field label="QAOA p">
                <Input type="number" min={1} max={2} value={p} onChange={(e) => (setP(Math.max(1, Math.min(2, Number(e.target.value)))), setPlan(undefined))} />
              </Field>
            </div>
            <Button onClick={prepare} disabled={!qubo}>
              Optimise angles (classical)
            </Button>
            {err && <span className="text-xs text-bad">{err}</span>}
          </div>
        </Card>

        <div className="space-y-5">
          <Card title="QAOA plan" right={plan && <span className="text-xs text-dim">{plan.ms.toFixed(0)} ms in your browser</span>}>
            {plan ? (
              <div className="space-y-3 text-sm">
                <div>
                  Exact optimum (brute force): <Mono className="text-fg">{plan.opt.key}</Mono> energy <Mono className="text-fg">{plan.opt.energy.toFixed(4)}</Mono>
                  {plan.qubo.labels && (
                    <>
                      {" "}
                      → {plan.qubo.labels.filter((_, i) => plan.opt.bits[i]).map((l) => <Badge key={l} tone="ok">{l}</Badge>)}
                    </>
                  )}
                </div>
                <div className="text-xs text-mute">
                  Angles γ = [{plan.angles.gammas.map((x) => x.toFixed(3)).join(", ")}], β = [{plan.angles.betas.map((x) => x.toFixed(3)).join(", ")}] · ideal
                  probability of the optimum {(plan.angles.optimumProbability * 100).toFixed(1)}% vs {(100 / 2 ** plan.qubo.n).toFixed(1)}% uniform
                </div>
                <Histogram counts={plan.ideal} max={8} />
                <p className="text-xs text-dim">
                  Ideal (noiseless) QAOA distribution at these angles. The hardware run samples the same circuit with noise; the result keeps the
                  lowest-energy sampled bitstring. For small problems a classical computer finds the optimum too — the point here is a verifiable,
                  on-chain-settled run on real quantum hardware.
                </p>
              </div>
            ) : (
              <p className="text-sm text-dim">Optimise the angles to see the circuit's ideal output and the exact optimum for comparison.</p>
            )}
          </Card>
          <Card title="Run on hardware">
            {!deployment ? (
              <NotDeployed />
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Shots">
                    <Input type="number" min={100} max={20000} value={shots} onChange={(e) => setShots(Number(e.target.value))} />
                  </Field>
                  <Field label="Reward (ETH)">
                    <Input value={reward} onChange={(e) => setReward(e.target.value)} />
                  </Field>
                </div>
                <Button onClick={post} disabled={!plan || tx.status === "pending"} className="w-full">
                  {account ? "Post QUBO job" : "Connect wallet & post"}
                </Button>
                <TxNote tx={tx} />
              </div>
            )}
          </Card>
        </div>
      </div>
      {deployment && (
        <div className="mt-10">
          <h2 className="mb-4 text-lg font-semibold">Recent optimisation jobs</h2>
          <JobList jobs={quboJobs} window={w} onAct={act} empty="No QUBO jobs among the latest jobs yet." />
        </div>
      )}
    </>
  );
}
