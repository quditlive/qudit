// Solver loop for QuantumComputeMarket: claim jobs, run them on IBM quantum hardware, submit counts, collect payment.
// Pipeline per job: parse OpenQASM -> transpile to the backend's ISA (rz/sx/x/cz, physical qubits, SWAP routing,
// layout on low-readout-error qubits) -> IBM Sampler job -> raw samples -> counts -> submitResult on chain.
// Nothing here is simulated. The IBM job id is published so anyone can check the run on IBM's side.
// Non-blocking: each tick only polls job status, so a long IBM queue never stalls the node.
import fs from "node:fs";
import path from "node:path";
import { keccak256, toBytes, zeroAddress } from "viem";
import { parseQasm, type Circuit } from "../../shared/qsim.ts";
import { transpile, samplesToCounts, type IsaResult } from "../../shared/transpile.ts";
import { bestFromCounts, optimizeAngles, qaoaCircuit, validateQubo, type Qubo } from "../../shared/qaoa.ts";
import type { Config } from "./config.ts";
import type { IbmClient } from "./ibm/client.ts";

const OPEN = 1, CLAIMED = 2, SUBMITTED = 3;
const MAX_ATTEMPTS = 2;

type Inflight = {
  ibmJob: string;
  backend: string;
  shots: number;
  numBits: number;
  layout: number[];
  swaps: number;
  czCount: number;
  isaHash: string;
  startedAt: number;
  attempts: number;
  kind?: "qasm" | "qubo";
  qaoa?: QaoaInfo;
};

/** Classical pre-optimisation record for a QUBO job (ideal values from statevector simulation, labelled as such). */
type QaoaInfo = { p: number; gammas: number[]; betas: number[]; idealExpectation: number; idealOptimumProbability: number; method: string };

export type JobPlan = { kind: "qasm" | "qubo"; circuit: Circuit; shots: number; qubo?: Qubo; qaoa?: QaoaInfo };
export type JobLimits = { maxQubits: number; maxShots: number; maxQuboVars: number };

/**
 * Turn a decoded job spec into the circuit to run. Two kinds:
 *  - OpenQASM:  {"v":1,"qasm":"OPENQASM 3.0; ...","shots":N,"backend":"qpu"}   (kind absent or "qasm")
 *  - QUBO:      {"kind":"qubo","qubo":{"n":k,"Q":[[...]],"offset"?:c,"labels"?:[...]},"p":1|2,"shots":N}
 *    QAOA angles are pre-optimised classically (deterministic, so a restart rebuilds the same circuit);
 *    the circuit itself runs on IBM hardware like any other job. Throws with a human-readable reason.
 */
export function buildJob(spec: any, limits: JobLimits): JobPlan {
  if (!spec || typeof spec !== "object") throw new Error("spec is not a JSON object");
  if (!(Number.isInteger(spec.shots) && spec.shots >= 1 && spec.shots <= limits.maxShots)) throw new Error("shots out of range");
  if (spec.kind === "qubo") {
    const qubo: Qubo = spec.qubo;
    try {
      validateQubo(qubo);
    } catch (e: any) {
      throw new Error(`bad QUBO: ${e.message}`);
    }
    if (qubo.n > limits.maxQuboVars || qubo.n > limits.maxQubits) throw new Error(`${qubo.n} QUBO variables > limit ${Math.min(limits.maxQuboVars, limits.maxQubits)}`);
    const p = spec.p ?? 1;
    if (p !== 1 && p !== 2) throw new Error("p must be 1 or 2");
    const a = optimizeAngles(qubo, p);
    const circuit = parseQasm(qaoaCircuit(qubo, a.gammas, a.betas));
    const qaoa: QaoaInfo = { p, gammas: a.gammas, betas: a.betas, idealExpectation: a.expectation, idealOptimumProbability: a.optimumProbability, method: a.method };
    return { kind: "qubo", circuit, shots: spec.shots, qubo, qaoa };
  }
  if (spec.kind !== undefined && spec.kind !== "qasm") throw new Error(`unknown spec kind ${spec.kind}`);
  if (typeof spec.qasm !== "string") throw new Error("spec has no qasm");
  let circuit: Circuit;
  try {
    circuit = parseQasm(spec.qasm);
  } catch (e: any) {
    throw new Error(`bad circuit: ${e.message}`);
  }
  if (circuit.numQubits > limits.maxQubits) throw new Error(`${circuit.numQubits} qubits > SOLVER_MAX_QUBITS`);
  return { kind: "qasm", circuit, shots: spec.shots };
}

/** On-chain result for a finished IBM job. QUBO jobs add the best sampled solution and the angles used. */
export function buildResult(f: Inflight, samples: string[], qubo?: Qubo) {
  const counts = samplesToCounts(samples, f.numBits);
  const base = {
    counts,
    shots: samples.length,
    backend: f.backend,
    ibmJobId: f.ibmJob,
    physicalQubits: f.layout,
    czCount: f.czCount,
    swaps: f.swaps,
    isaHash: f.isaHash,
  };
  if (f.kind !== "qubo") return base;
  if (!qubo || !f.qaoa) throw new Error("QUBO job without its QUBO / angles");
  const s = bestFromCounts(qubo, counts);
  return {
    kind: "qubo" as const,
    ...base,
    best: { bitstring: s.best.key, bits: s.best.bits, energy: s.best.energy, count: s.best.count, ...(s.best.labels ? { labels: s.best.labels } : {}) },
    energy: s.energy,
    bestFraction: s.bestFraction,
    qaoa: { ...f.qaoa, note: "angles pre-optimised by classical statevector simulation; counts are from IBM hardware" },
  };
}

function fromDataUri(uri: string): any {
  const m = uri.match(/^data:application\/json;base64,(.*)$/);
  return m ? JSON.parse(Buffer.from(m[1], "base64").toString("utf8")) : undefined;
}
const toDataUri = (o: unknown) => `data:application/json;base64,${Buffer.from(JSON.stringify(o)).toString("base64")}`;

export class Solver {
  private cfg: Config;
  private ibm: IbmClient;
  private skip = new Set<string>();
  private cursorFile: string;
  private stateFile: string;
  private cursor = 0n;
  private inflight: Record<string, Inflight>;

  constructor(cfg: Config) {
    if (!cfg.ibm) throw new Error("solver role needs IBM_API_KEY and IBM_INSTANCE_CRN (jobs run on IBM quantum hardware)");
    this.cfg = cfg;
    this.ibm = cfg.ibm;
    this.cursorFile = path.join(cfg.dataDir, "solver-cursor.txt");
    this.stateFile = path.join(cfg.dataDir, "solver-inflight.json");
    this.cursor = fs.existsSync(this.cursorFile) ? BigInt(fs.readFileSync(this.cursorFile, "utf8")) : 0n;
    this.inflight = fs.existsSync(this.stateFile) ? JSON.parse(fs.readFileSync(this.stateFile, "utf8")) : {};
    const n = Object.keys(this.inflight).length;
    if (n) console.log(`[solver] resuming ${n} IBM job(s): ${Object.entries(this.inflight).map(([k, v]) => `#${k}=${v.ibmJob}`).join(", ")}`);
  }

  private save() {
    fs.writeFileSync(this.stateFile, JSON.stringify(this.inflight, null, 2));
  }

  private get market() {
    return { address: this.cfg.deployment.QuantumComputeMarket, abi: this.cfg.marketAbi } as const;
  }

  private async write(functionName: string, args: unknown[], value = 0n) {
    const hash = await this.cfg.wallet.writeContract({ ...this.market, functionName, args, value, chain: this.cfg.chain, account: this.cfg.account });
    const r = await this.cfg.pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${functionName} reverted ${hash}`);
    return hash;
  }

  async tick() {
    const n = (await this.cfg.pub.readContract({ ...this.market, functionName: "jobCount" })) as bigint;
    const window = (await this.cfg.pub.readContract({ ...this.market, functionName: "challengeWindow" })) as bigint;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const me = this.cfg.account.address.toLowerCase();
    let lowestActive: bigint | undefined;

    for (let id = this.cursor; id < n; id++) {
      const j: any = await this.cfg.pub.readContract({ ...this.market, functionName: "getJob", args: [id] });
      const mine = j.solver.toLowerCase() === me;
      if (j.status === OPEN || (mine && (j.status === CLAIMED || j.status === SUBMITTED))) lowestActive ??= id;
      const key = String(id);

      try {
        if (j.status === OPEN && !this.skip.has(key) && j.deadline > now) await this.tryClaim(id, j);
        else if (mine && j.status === CLAIMED) {
          if (j.deadline <= now) {
            if (this.inflight[key]) {
              console.error(`[solver] job #${id} passed its deadline before IBM finished (${this.inflight[key].ibmJob})`);
              delete this.inflight[key];
              this.save();
            }
          } else if (this.inflight[key]) await this.poll(id, this.inflight[key]);
          else if (!this.skip.has(key)) await this.start(id); // claimed before a crash, never submitted to IBM
        } else if (mine && j.status === SUBMITTED && now > j.submittedAt + window) {
          const h = await this.write("finalize", [id]);
          console.log(`[solver] finalized job #${id} ${h}`);
        }
      } catch (e: any) {
        console.error(`[solver] job #${id}: ${e.shortMessage ?? e.message}`);
      }
    }
    this.cursor = lowestActive ?? n;
    fs.writeFileSync(this.cursorFile, this.cursor.toString());
  }

  private async loadSpec(id: bigint) {
    return fromDataUri((await this.cfg.pub.readContract({ ...this.market, functionName: "specURI", args: [id] })) as string);
  }

  /** Transpile for the backend with the shortest queue, using its live coupling map and calibration. */
  private limits(): JobLimits {
    return { maxQubits: this.cfg.solverMaxQubits, maxShots: this.cfg.solverMaxShots, maxQuboVars: this.cfg.solverMaxQuboVars };
  }

  private async plan(circuit: Circuit, shots: number): Promise<{ backend: string; isa: IsaResult }> {
    const { name } = await this.ibm.pickBackend(circuit.numQubits);
    const dev = await this.ibm.device(name);
    if (shots > dev.maxShots) throw new Error(`${shots} shots > ${name} max ${dev.maxShots}`);
    const isa = transpile(circuit, dev.numQubits, dev.edges, { qubitError: dev.readoutError, isUsable: dev.usable });
    return { backend: name, isa };
  }

  private async tryClaim(id: bigint, j: any) {
    const reject = (why: string) => {
      this.skip.add(String(id));
      console.log(`[solver] skip job #${id}: ${why}`);
    };
    if (j.token !== zeroAddress) return reject("ERC-20 rewards not enabled in this node yet");
    if (j.reward < this.cfg.solverMinReward) return reject("reward below SOLVER_MIN_REWARD");
    const uri = (await this.cfg.pub.readContract({ ...this.market, functionName: "specURI", args: [id] })) as string;
    const spec = fromDataUri(uri);
    if (!spec) return reject("spec is not a Qudit data URI");
    if (keccak256(toBytes(Buffer.from(uri.split(",")[1], "base64").toString("utf8"))) !== j.specHash) return reject("spec hash mismatch");
    if (spec.backend === "simulator") return reject("requester asked for a simulator; this node only runs on quantum hardware");
    let job: JobPlan;
    try {
      job = buildJob(spec, this.limits());
    } catch (e: any) {
      return reject(e.message);
    }
    // Transpile before bonding, so we never claim a job we cannot run.
    let planned;
    try {
      planned = await this.plan(job.circuit, job.shots);
    } catch (e: any) {
      return reject(`cannot map to IBM hardware: ${e.message}`);
    }
    if (planned.isa.czCount > this.cfg.solverMaxCz) return reject(`${planned.isa.czCount} CZ gates after routing > SOLVER_MAX_CZ (output would be noise)`);

    const bps = BigInt((await this.cfg.pub.readContract({ ...this.market, functionName: "bondBps" })) as number);
    const bond = (j.reward * bps) / 10_000n;
    const h = await this.write("claim", [id], bond);
    console.log(`[solver] claimed job #${id} (bond ${bond} wei) ${h}`);
    await this.start(id, job, planned);
  }

  private async start(id: bigint, job?: JobPlan, planned?: { backend: string; isa: IsaResult }, attempts = 0) {
    job ??= buildJob(await this.loadSpec(id), this.limits());
    planned ??= await this.plan(job.circuit, job.shots);
    const { backend, isa } = planned;
    const ibmJob = await this.ibm.submitSampler(backend, isa.qasm, job.shots);
    this.inflight[String(id)] = {
      ibmJob,
      backend,
      shots: job.shots,
      numBits: isa.measure.length,
      layout: isa.layout,
      swaps: isa.swaps,
      czCount: isa.czCount,
      isaHash: keccak256(toBytes(isa.qasm)),
      startedAt: Date.now(),
      attempts: attempts + 1,
      kind: job.kind,
      ...(job.qaoa ? { qaoa: job.qaoa } : {}),
    };
    this.save();
    console.log(`[solver] job #${id} -> IBM ${backend} job ${ibmJob} (qubits ${isa.layout.join(",")}, ${isa.czCount} CZ, ${isa.swaps} swaps, ${job.shots} shots${job.qaoa ? `, QAOA p=${job.qaoa.p}` : ""})`);
  }

  private async poll(id: bigint, f: Inflight) {
    const key = String(id);
    const st = await this.ibm.status(f.ibmJob);
    if (st.status === "Completed") {
      const { samples } = await this.ibm.samples(f.ibmJob);
      const qubo = f.kind === "qubo" ? ((await this.loadSpec(id))?.qubo as Qubo) : undefined;
      const result = {
        ...buildResult(f, samples, qubo),
        ranAt: new Date().toISOString(),
        ms: Date.now() - f.startedAt,
      };
      const json = JSON.stringify(result);
      const h = await this.write("submitResult", [id, keccak256(toBytes(json)), toDataUri(result), `${f.backend}:job/${f.ibmJob}`]);
      delete this.inflight[key];
      this.save();
      console.log(`[solver] submitted job #${id} from IBM ${f.ibmJob} (${Object.keys(result.counts).length} outcomes${"best" in result ? `, best ${result.best.bitstring} E=${result.best.energy}` : ""}, ${Math.round(result.ms / 1000)} s) ${h}`);
      return;
    }
    const failed = /fail|cancel|error/i.test(st.status);
    const timedOut = Date.now() - f.startedAt > this.cfg.solverTimeoutMs;
    if (!failed && !timedOut) return;
    console.error(`[solver] IBM job ${f.ibmJob} for #${id} ${failed ? st.status : "timed out"}${st.reason ? `: ${st.reason}` : ""}`);
    delete this.inflight[key];
    this.save();
    if (f.attempts < MAX_ATTEMPTS) await this.start(id, undefined, undefined, f.attempts);
    else this.skip.add(key);
  }
}
