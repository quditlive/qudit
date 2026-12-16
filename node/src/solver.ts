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
};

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
    if (!spec?.qasm) return reject("spec is not a Qudit data URI");
    if (keccak256(toBytes(Buffer.from(uri.split(",")[1], "base64").toString("utf8"))) !== j.specHash) return reject("spec hash mismatch");
    if (spec.backend === "simulator") return reject("requester asked for a simulator; this node only runs on quantum hardware");
    let circuit: Circuit;
    try {
      circuit = parseQasm(spec.qasm);
    } catch (e: any) {
      return reject(`bad circuit: ${e.message}`);
    }
    if (circuit.numQubits > this.cfg.solverMaxQubits) return reject(`${circuit.numQubits} qubits > SOLVER_MAX_QUBITS`);
    if (!(Number.isInteger(spec.shots) && spec.shots >= 1 && spec.shots <= this.cfg.solverMaxShots)) return reject("shots out of range");
    // Transpile before bonding, so we never claim a job we cannot run.
    let planned;
    try {
      planned = await this.plan(circuit, spec.shots);
    } catch (e: any) {
      return reject(`cannot map to IBM hardware: ${e.message}`);
    }
    if (planned.isa.czCount > this.cfg.solverMaxCz) return reject(`${planned.isa.czCount} CZ gates after routing > SOLVER_MAX_CZ (output would be noise)`);

    const bps = BigInt((await this.cfg.pub.readContract({ ...this.market, functionName: "bondBps" })) as number);
    const bond = (j.reward * bps) / 10_000n;
    const h = await this.write("claim", [id], bond);
    console.log(`[solver] claimed job #${id} (bond ${bond} wei) ${h}`);
    await this.start(id, spec, planned);
  }

  private async start(id: bigint, spec?: any, planned?: { backend: string; isa: IsaResult }, attempts = 0) {
    spec ??= await this.loadSpec(id);
    planned ??= await this.plan(parseQasm(spec.qasm), spec.shots);
    const { backend, isa } = planned;
    const ibmJob = await this.ibm.submitSampler(backend, isa.qasm, spec.shots);
    this.inflight[String(id)] = {
      ibmJob,
      backend,
      shots: spec.shots,
      numBits: isa.measure.length,
      layout: isa.layout,
      swaps: isa.swaps,
      czCount: isa.czCount,
      isaHash: keccak256(toBytes(isa.qasm)),
      startedAt: Date.now(),
      attempts: attempts + 1,
    };
    this.save();
    console.log(`[solver] job #${id} -> IBM ${backend} job ${ibmJob} (qubits ${isa.layout.join(",")}, ${isa.czCount} CZ, ${isa.swaps} swaps, ${spec.shots} shots)`);
  }

  private async poll(id: bigint, f: Inflight) {
    const key = String(id);
    const st = await this.ibm.status(f.ibmJob);
    if (st.status === "Completed") {
      const { samples } = await this.ibm.samples(f.ibmJob);
      const counts = samplesToCounts(samples, f.numBits);
      const result = {
        counts,
        shots: samples.length,
        backend: f.backend,
        ibmJobId: f.ibmJob,
        physicalQubits: f.layout,
        czCount: f.czCount,
        swaps: f.swaps,
        isaHash: f.isaHash,
        ranAt: new Date().toISOString(),
        ms: Date.now() - f.startedAt,
      };
      const json = JSON.stringify(result);
      const h = await this.write("submitResult", [id, keccak256(toBytes(json)), toDataUri(result), `${f.backend}:job/${f.ibmJob}`]);
      delete this.inflight[key];
      this.save();
      console.log(`[solver] submitted job #${id} from IBM ${f.ibmJob} (${Object.keys(counts).length} outcomes, ${Math.round(result.ms / 1000)} s) ${h}`);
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
