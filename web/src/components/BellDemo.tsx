import { useCallback, useEffect, useState } from "react";
import { PRESETS, distribution, parseQasm, sample, type Counts } from "@shared/qsim";
import { Histogram } from "./Histogram";

const DEMOS = ["bell", "ghz", "bv", "qpe"] as const;
const SHOTS = 1024;

/** Uniform floats in [0,1) from the browser's CSPRNG (53 random bits each). */
function cryptoRand(): () => number {
  const buf = new Uint32Array(2);
  return () => {
    crypto.getRandomValues(buf);
    return (buf[0] * 2 ** 21 + (buf[1] >>> 11)) / 2 ** 53;
  };
}

type Run = { key: string; counts: Counts; exact: Record<string, number>; ms: number; qubits: number; gates: number };

/** Wallet-free demo: simulate a small circuit in the browser and show the measured histogram. */
export function BellDemo() {
  const [key, setKey] = useState<(typeof DEMOS)[number]>("bell");
  const [run, setRun] = useState<Run>();
  const [err, setErr] = useState("");

  const go = useCallback((k: (typeof DEMOS)[number]) => {
    try {
      const c = parseQasm(PRESETS[k].qasm);
      const t0 = performance.now();
      const exact = distribution(c);
      const counts = sample(c, SHOTS, cryptoRand());
      setRun({ key: k, counts, exact, ms: performance.now() - t0, qubits: c.numQubits, gates: c.gates.length });
      setErr("");
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    }
  }, []);

  useEffect(() => go(key), [key, go]);

  const p = PRESETS[key];
  return (
    <div className="rounded-2xl border border-line bg-panel">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3.5">
        <span className="mr-auto text-sm font-medium text-fg">Try it now, no wallet</span>
        {DEMOS.map((k) => (
          <button
            key={k}
            onClick={() => setKey(k)}
            className={`rounded-md border px-2.5 py-1 text-xs transition ${key === k ? "border-q/50 bg-q/10 text-q" : "border-line-2 text-mute hover:text-fg"}`}
          >
            {PRESETS[k].title.replace(/ \(.*\)$/, "")}
          </button>
        ))}
      </div>
      <div className="grid gap-6 p-5 md:grid-cols-[1fr_1.3fr]">
        <div>
          <h3 className="text-lg font-semibold tracking-tight">{p.title}</h3>
          <p className="mt-2 text-sm leading-relaxed text-mute">{p.desc}</p>
          <pre className="mt-4 max-h-40 overflow-auto rounded-lg border border-line bg-ink p-3 font-mono text-[11.5px] leading-relaxed text-fg/80">
            {p.qasm.trim()}
          </pre>
        </div>
        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <button onClick={() => go(key)} className="rounded-lg bg-q px-3.5 py-1.5 text-sm font-medium text-ink hover:brightness-110">
              Run again
            </button>
            {run && run.key === key && (
              <span className="font-mono text-xs text-dim">
                {SHOTS} shots · {run.qubits} qubits · {run.gates} gates · {run.ms.toFixed(1)} ms
              </span>
            )}
          </div>
          {err ? <p className="text-sm text-bad">{err}</p> : run && run.key === key ? <Histogram counts={run.counts} exact={run.exact} max={8} /> : null}
          <p className="mt-4 text-xs leading-relaxed text-dim">
            Noiseless state-vector simulation in your browser, sampled with <span className="font-mono">crypto.getRandomValues</span>. The white tick is
            the exact probability. Real hardware adds noise: send the same circuit to an IBM QPU from{" "}
            <a href="#/compute" className="text-q hover:underline">
              Compute
            </a>
            .
          </p>
        </div>
      </div>
    </div>
  );
}
