// Program registry: developers publish reusable circuits or QUBO models and earn a royalty on every
// job that runs them. Requesters run a program with one click.
import { useCallback, useEffect, useState } from "react";
import { keccak256, parseEther, toBytes, zeroAddress, type Address } from "viem";
import { PRESETS, parseQasm, toQasm3 } from "@shared/qsim";
import { Badge, Button, Card, Field, Input, Mono, NotDeployed, TextArea, TxNote } from "../../components/ui";
import { ABI } from "../../lib/contracts";
import { useWallet } from "../../lib/wallet";
import { errMsg, fromDataUri, short, toDataUri } from "../../lib/format";
import { encodeSpec, useSend, type JobSpec } from "./jobs";

type Program = { id: bigint; developer: Address; royaltyBps: number; active: boolean; codeHash: `0x${string}`; name: string; uri: string; runs: number };
type Source = { kind: "qasm"; qasm: string } | { kind: "qubo"; qubo: any; p: number };

export function Programs() {
  const { deployment, publicClient, account } = useWallet();
  const [list, setList] = useState<Program[]>([]);
  const [err, setErr] = useState("");
  const [name, setName] = useState("Bernstein–Vazirani 1011");
  const [src, setSrc] = useState(PRESETS.bv.qasm);
  const [royalty, setRoyalty] = useState(5);
  const [runShots, setRunShots] = useState(1000);
  const [runReward, setRunReward] = useState("0.001");

  const load = useCallback(async () => {
    if (!deployment) return;
    const m = { address: deployment.QuantumComputeMarket, abi: ABI.market } as const;
    try {
      const n = (await publicClient.readContract({ ...m, functionName: "programCount" })) as bigint;
      const runs: Record<string, number> = {};
      const logs = (await publicClient
        .getLogs({ address: m.address, event: (ABI.market as any[]).find((x) => x.name === "ProgramJobPosted"), fromBlock: BigInt(deployment.fromBlock) })
        .catch(() => [])) as any[];
      for (const l of logs) runs[String(l.args.programId)] = (runs[String(l.args.programId)] ?? 0) + 1;
      const out: Program[] = [];
      for (let id = n; id >= 1n && out.length < 50; id--) {
        const p = (await publicClient.readContract({ ...m, functionName: "getProgram", args: [id] })) as any;
        out.push({ id, ...p, runs: runs[String(id)] ?? 0 });
      }
      setList(out);
    } catch (e) {
      setErr(errMsg(e));
    }
  }, [deployment, publicClient]);

  useEffect(() => {
    load();
  }, [load]);
  const { tx, send } = useSend(load);

  const register = () => {
    if (!deployment) return;
    let source: Source;
    try {
      source = { kind: "qasm", qasm: toQasm3(parseQasm(src)) };
    } catch (e) {
      return setErr((e as Error).message);
    }
    const uri = toDataUri(source);
    send("Register program", (wc) =>
      wc.writeContract({
        address: deployment.QuantumComputeMarket,
        abi: ABI.market,
        functionName: "registerProgram",
        args: [name, keccak256(toBytes(JSON.stringify(source))), uri, Math.round(royalty * 100)],
      }),
    );
  };

  const run = (p: Program) => {
    const source = fromDataUri<Source>(p.uri);
    if (!source || !deployment) return setErr("program source is not a readable data: URI");
    const spec: JobSpec =
      source.kind === "qubo"
        ? { v: 1, kind: "qubo", qubo: source.qubo, p: source.p ?? 1, shots: runShots, backend: "qpu", title: p.name }
        : { v: 1, qasm: source.qasm, shots: runShots, backend: "qpu" };
    const { specHash, uri } = encodeSpec(spec);
    const value = parseEther(runReward || "0");
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 24 * 3600);
    send(`Run program ${p.id}`, (wc) =>
      wc.writeContract({
        address: deployment.QuantumComputeMarket,
        abi: ABI.market,
        functionName: "postProgramJob",
        args: [p.id, zeroAddress, value, specHash, uri, deadline],
        value,
      }),
    );
  };

  const toggle = (p: Program) =>
    send(`${p.active ? "Pause" : "Resume"} program ${p.id}`, (wc) =>
      wc.writeContract({ address: deployment!.QuantumComputeMarket, abi: ABI.market, functionName: "updateProgram", args: [p.id, !p.active, p.royaltyBps] }),
    );

  if (!deployment) return <NotDeployed />;
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_1.2fr]">
      <Card title="Publish a program">
        <div className="space-y-4">
          <p className="text-sm text-mute">
            A program is a circuit stored on chain with its hash. Anyone can run it through the market; when the run completes, you receive your royalty
            share of the reward automatically.
          </p>
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="OpenQASM 3" hint="Start from a template, then edit.">
            <select
              onChange={(e) => PRESETS[e.target.value] && (setSrc(PRESETS[e.target.value].qasm), setName(PRESETS[e.target.value].title))}
              className="mb-2 w-full rounded-md border border-line-2 bg-ink px-2 py-1.5 text-xs text-fg"
              defaultValue="bv"
            >
              {Object.entries(PRESETS).map(([k, p]) => (
                <option key={k} value={k}>
                  {p.title}
                </option>
              ))}
            </select>
            <TextArea rows={9} spellCheck={false} value={src} onChange={(e) => setSrc(e.target.value)} />
          </Field>
          <Field label="Royalty (% of each run's reward, max 20)">
            <Input type="number" min={0} max={20} step={0.5} value={royalty} onChange={(e) => setRoyalty(Math.max(0, Math.min(20, Number(e.target.value))))} />
          </Field>
          <Button onClick={register} disabled={!name || tx.status === "pending"} className="w-full">
            {account ? "Publish" : "Connect wallet & publish"}
          </Button>
          <TxNote tx={tx} />
          {err && <p className="text-xs text-bad">{err}</p>}
        </div>
      </Card>
      <Card title={`Registry · ${list.length} programs`} right={<div className="flex items-center gap-2 text-xs text-dim">
        shots <input className="w-16 rounded border border-line-2 bg-ink px-1 font-mono" type="number" value={runShots} onChange={(e) => setRunShots(Number(e.target.value))} />
        reward <input className="w-16 rounded border border-line-2 bg-ink px-1 font-mono" value={runReward} onChange={(e) => setRunReward(e.target.value)} /> ETH
      </div>}>
        {list.length === 0 && <p className="text-sm text-dim">No programs published yet.</p>}
        <div className="divide-y divide-line">
          {list.map((p) => {
            const mine = account && p.developer.toLowerCase() === account.toLowerCase();
            return (
              <div key={String(p.id)} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                <span className="font-mono text-xs text-dim">#{String(p.id)}</span>
                <span className="text-sm text-fg">{p.name}</span>
                <Badge tone={p.active ? "ok" : "mute"}>{p.active ? "active" : "paused"}</Badge>
                <span className="text-xs text-mute">{p.royaltyBps / 100}% royalty</span>
                <span className="text-xs text-dim">{p.runs} runs</span>
                <span className="text-xs text-dim">by {short(p.developer)}</span>
                <Mono className="text-[11px] text-dim">{short(p.codeHash, 6)}</Mono>
                <div className="ml-auto flex gap-2">
                  {mine && (
                    <Button variant="ghost" onClick={() => toggle(p)}>
                      {p.active ? "Pause" : "Resume"}
                    </Button>
                  )}
                  <Button onClick={() => run(p)} disabled={!p.active}>
                    Run
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
