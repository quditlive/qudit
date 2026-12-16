// IBM Quantum Platform client (Qiskit Runtime REST API), shared by the entropy source and the solver.
// Verified against the live API on 2026-12-16: IAM token, /backends, /configuration, /status,
// /properties, POST /jobs (sampler, ISA OpenQASM 3), GET /jobs/{id}, GET /jobs/{id}/results.
import type { Edge } from "../../../shared/transpile.ts";

const IAM = "https://iam.cloud.ibm.com/identity/token";
const API = "https://quantum.cloud.ibm.com/api/v1";
const API_VERSION = "2026-04-15";

export type IbmCreds = { apiKey: string; instanceCrn: string; backends?: string[] };

export type Device = {
  name: string;
  numQubits: number;
  edges: Edge[];
  readoutError: (q: number) => number;
  usable: (q: number) => boolean;
  maxShots: number;
};

export type BackendReport = {
  name: string;
  qubits: number;
  processor: string | null;
  online: boolean;
  status: string;
  queue: number;
  basisGates: string[];
  maxShots: number;
  couplers: number;
  operationalQubits: number | null;
  medianReadoutError: number | null;
  medianT1us: number | null;
  medianT2us: number | null;
  medianSxError: number | null;
  medianCzError: number | null;
  calibratedAt: string | null;
};

export type JobStatus = "Queued" | "Running" | "Completed" | "Failed" | "Cancelled" | string;

export class IbmClient {
  private creds: IbmCreds;
  private bearer?: { token: string; exp: number };
  private devices = new Map<string, { at: number; d: Device }>();

  constructor(creds: IbmCreds) {
    this.creds = creds;
  }

  private async token() {
    if (this.bearer && Date.now() < this.bearer.exp - 5 * 60_000) return this.bearer.token;
    const res = await fetch(IAM, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "urn:ibm:params:oauth:grant-type:apikey", apikey: this.creds.apiKey }),
    });
    if (!res.ok) throw new Error(`IBM IAM HTTP ${res.status}`);
    const b: any = await res.json();
    this.bearer = { token: b.access_token, exp: Number(b.expiration) * 1000 || Date.now() + 50 * 60_000 };
    return this.bearer.token;
  }

  private async call(pathname: string, init: RequestInit = {}): Promise<any> {
    const res = await fetch(`${API}${pathname}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        "Service-CRN": this.creds.instanceCrn,
        "IBM-API-Version": API_VERSION,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`IBM ${init.method ?? "GET"} ${pathname} HTTP ${res.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : {};
  }

  async listBackends(): Promise<string[]> {
    const b = await this.call("/backends");
    const list: any[] = b.devices ?? b.backends ?? b;
    return list.map((x) => (typeof x === "string" ? x : x.name)).filter(Boolean);
  }

  /** Operational backend with the shortest queue that has at least `minQubits`. */
  async pickBackend(minQubits = 1): Promise<{ name: string; queue: number }> {
    const names = this.creds.backends?.length ? this.creds.backends : await this.listBackends();
    let best: { name: string; queue: number } | undefined;
    for (const name of names) {
      try {
        const st = await this.call(`/backends/${name}/status`);
        if (st.state === false || st.status === "offline" || st.status === "maintenance") continue;
        const dev = await this.device(name);
        if (dev.numQubits < minQubits) continue;
        const queue = Number(st.length_queue ?? 0);
        if (!best || queue < best.queue) best = { name, queue };
      } catch (e: any) {
        console.error(`[ibm] skip ${name}: ${e.message}`);
      }
    }
    if (!best) throw new Error("no IBM backend available");
    return best;
  }

  /** Coupling map + calibration, cached for 30 minutes. */
  async device(name: string): Promise<Device> {
    const hit = this.devices.get(name);
    if (hit && Date.now() - hit.at < 30 * 60_000) return hit.d;
    const conf = await this.call(`/backends/${name}/configuration`);
    let props: any = {};
    try {
      props = await this.call(`/backends/${name}/properties`);
    } catch (e: any) {
      console.error(`[ibm] no properties for ${name}: ${e.message}`);
    }
    const n = Number(conf.n_qubits);
    const ro: number[] = Array(n).fill(0.05);
    const ok: boolean[] = Array(n).fill(true);
    (props.qubits ?? []).forEach((list: any[], q: number) => {
      for (const p of list ?? []) {
        if (p.name === "readout_error" && Number.isFinite(p.value)) ro[q] = p.value;
        if (p.name === "operational" && p.value === 0) ok[q] = false;
      }
    });
    const badPair = new Set<string>();
    for (const g of props.gates ?? []) {
      if (g.qubits?.length !== 2) continue;
      const err = (g.parameters ?? []).find((p: any) => p.name === "gate_error")?.value;
      if (err !== undefined && err >= 0.5) badPair.add(`${g.qubits[0]},${g.qubits[1]}`);
    }
    const seen = new Set<string>();
    const edges: Edge[] = [];
    for (const [a, b] of conf.coupling_map as [number, number][]) {
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      if (seen.has(k) || badPair.has(`${a},${b}`) || badPair.has(`${b},${a}`)) continue;
      seen.add(k);
      edges.push([a, b]);
    }
    const d: Device = { name, numQubits: n, edges, readoutError: (q) => ro[q], usable: (q) => ok[q] && ro[q] < 0.2, maxShots: Number(conf.max_shots ?? 100000) };
    this.devices.set(name, { at: Date.now(), d });
    return d;
  }

  /** Public catalog entry: live status plus median calibration numbers from /properties. */
  async report(name: string): Promise<BackendReport> {
    const [conf, st] = await Promise.all([this.call(`/backends/${name}/configuration`), this.call(`/backends/${name}/status`)]);
    let props: any = {};
    try {
      props = await this.call(`/backends/${name}/properties`);
    } catch {}
    const med = (xs: number[]) => {
      const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length / 2)] : null;
    };
    const perQubit = (key: string) => (props.qubits ?? []).map((l: any[]) => (l ?? []).find((p) => p.name === key)?.value as number);
    const gateErr = (gate: string) =>
      (props.gates ?? []).filter((g: any) => g.gate === gate).map((g: any) => (g.parameters ?? []).find((p: any) => p.name === "gate_error")?.value as number).filter((e: number) => e < 0.5);
    const operational = perQubit("operational").filter((v: number) => v !== 0).length;
    return {
      name,
      qubits: Number(conf.n_qubits),
      processor: conf.processor_type ? `${conf.processor_type.family ?? ""} ${conf.processor_type.revision ?? ""}`.trim() : null,
      online: !(st.state === false || st.status === "offline" || st.status === "maintenance"),
      status: String(st.status ?? (st.state ? "online" : "offline")),
      queue: Number(st.length_queue ?? 0),
      basisGates: conf.basis_gates ?? [],
      maxShots: Number(conf.max_shots ?? 0),
      couplers: Array.isArray(conf.coupling_map) ? new Set(conf.coupling_map.map(([a, b]: number[]) => (a < b ? `${a},${b}` : `${b},${a}`))).size : 0,
      operationalQubits: (props.qubits ?? []).length ? operational : null,
      medianReadoutError: med(perQubit("readout_error")),
      medianT1us: med(perQubit("T1")),
      medianT2us: med(perQubit("T2")),
      medianSxError: med(gateErr("sx")),
      medianCzError: med([...gateErr("cz"), ...gateErr("ecr")]),
      calibratedAt: props.last_update_date ?? null,
    };
  }

  async submitSampler(backend: string, isaQasm: string, shots: number): Promise<string> {
    const b = await this.call("/jobs", {
      method: "POST",
      body: JSON.stringify({ program_id: "sampler", backend, params: { pubs: [[isaQasm]], shots, version: 2 } }),
    });
    if (!b.id) throw new Error(`IBM create job returned no id`);
    return b.id;
  }

  async status(jobId: string): Promise<{ status: JobStatus; reason?: string }> {
    const b = await this.call(`/jobs/${jobId}`);
    return { status: String(b.status ?? b.state?.status ?? ""), reason: b.state?.reason ?? b.reason };
  }

  /** Samples (hex per shot, bit i = c[i]) of the first pub's register `c`. */
  async samples(jobId: string): Promise<{ samples: string[]; numBits: number }> {
    const b = await this.call(`/jobs/${jobId}/results`);
    const c = b?.results?.[0]?.data?.c;
    if (!Array.isArray(c?.samples)) throw new Error(`IBM job ${jobId}: result has no samples for register c`);
    return { samples: c.samples, numBits: Number(c.num_bits) };
  }

  /** Poll until done. Throws on failure or timeout (the job keeps its id; callers may resume). */
  async wait(jobId: string, timeoutMs: number, everyMs = 10_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const s = await this.status(jobId);
      if (s.status === "Completed") return;
      if (/fail|cancel|error/i.test(s.status)) throw new Error(`IBM job ${jobId} ${s.status}${s.reason ? `: ${s.reason}` : ""}`);
      if (Date.now() > end) throw new Error(`IBM job ${jobId} still ${s.status} after ${Math.round(timeoutMs / 1000)}s`);
      await new Promise((r) => setTimeout(r, everyMs));
    }
  }

  static isTerminalFailure(status: string) {
    return /fail|cancel|error/i.test(status);
  }
}
