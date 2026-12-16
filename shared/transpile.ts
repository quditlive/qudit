// Transpiler: arbitrary circuit (qsim.Circuit) -> ISA circuit for IBM Heron backends.
//   basis: rz, sx, x, cz   ·   qubits: physical ($n), only cz on coupled pairs
// Steps: decompose to {1q unitaries, cz} -> choose a connected layout -> route with SWAPs
// along shortest paths -> merge each run of 1q gates into one unitary -> emit rz/sx/x.
import type { Circuit, Gate } from "./qsim.ts";

export type Edge = [number, number];
type C = [number, number]; // complex re, im
type U2 = [C, C, C, C]; // [[a,b],[c,d]]
export type IsaOp = { name: "rz" | "sx" | "x" | "cz"; qubits: number[]; params: number[] };
export type IsaResult = {
  qasm: string;
  ops: IsaOp[]; // physical-qubit ops (without measurement)
  layout: number[]; // initial physical qubit of each logical qubit
  finalLayout: number[]; // physical qubit holding each logical qubit at the end
  measure: { clbit: number; physical: number }[];
  swaps: number;
  czCount: number;
};

// ---------------------------------------------------------------- complex 2x2 helpers
const mul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const add = (a: C, b: C): C => [a[0] + b[0], a[1] + b[1]];
const abs = (a: C) => Math.hypot(a[0], a[1]);
const arg = (a: C) => Math.atan2(a[1], a[0]);
const cis = (t: number): C => [Math.cos(t), Math.sin(t)];
function matmul(x: U2, y: U2): U2 {
  // x·y
  return [add(mul(x[0], y[0]), mul(x[1], y[2])), add(mul(x[0], y[1]), mul(x[1], y[3])), add(mul(x[2], y[0]), mul(x[3], y[2])), add(mul(x[2], y[1]), mul(x[3], y[3]))];
}
const I2: U2 = [[1, 0], [0, 0], [0, 0], [1, 0]];

function u1q(name: string, p: number[]): U2 {
  const [t = 0, ph = 0, l = 0] = p;
  const r = Math.SQRT1_2;
  switch (name) {
    case "id": return I2;
    case "h": return [[r, 0], [r, 0], [r, 0], [-r, 0]];
    case "x": return [[0, 0], [1, 0], [1, 0], [0, 0]];
    case "y": return [[0, 0], [0, -1], [0, 1], [0, 0]];
    case "z": return [[1, 0], [0, 0], [0, 0], [-1, 0]];
    case "s": return [[1, 0], [0, 0], [0, 0], [0, 1]];
    case "sdg": return [[1, 0], [0, 0], [0, 0], [0, -1]];
    case "t": return [[1, 0], [0, 0], [0, 0], cis(Math.PI / 4)];
    case "tdg": return [[1, 0], [0, 0], [0, 0], cis(-Math.PI / 4)];
    case "sx": return [[0.5, 0.5], [0.5, -0.5], [0.5, -0.5], [0.5, 0.5]];
    case "rx": return [[Math.cos(t / 2), 0], [0, -Math.sin(t / 2)], [0, -Math.sin(t / 2)], [Math.cos(t / 2), 0]];
    case "ry": return [[Math.cos(t / 2), 0], [-Math.sin(t / 2), 0], [Math.sin(t / 2), 0], [Math.cos(t / 2), 0]];
    case "rz": return [cis(-t / 2), [0, 0], [0, 0], cis(t / 2)];
    case "p": return [[1, 0], [0, 0], [0, 0], cis(t)];
    case "u": return [[Math.cos(t / 2), 0], mul([-Math.sin(t / 2), 0], cis(l)), mul([Math.sin(t / 2), 0], cis(ph)), mul([Math.cos(t / 2), 0], cis(ph + l))];
    default: throw new Error(`no 1q matrix for ${name}`);
  }
}

/** U ≅ RZ(φ+π)·SX·RZ(θ+π)·SX·RZ(λ) (up to global phase). Returns gates in circuit order. */
function zsx(U: U2, q: number): IsaOp[] {
  const EPS = 1e-9;
  const norm = (a: number) => {
    let x = a % (2 * Math.PI);
    if (x > Math.PI) x -= 2 * Math.PI;
    if (x <= -Math.PI) x += 2 * Math.PI;
    return Math.abs(x) < EPS ? 0 : x;
  };
  const theta = 2 * Math.atan2(abs(U[2]), abs(U[0]));
  let phi: number, lam: number;
  if (abs(U[0]) < EPS) {
    // theta = π: only φ-λ is defined
    lam = 0;
    phi = arg(U[2]) - arg([-U[1][0], -U[1][1]]);
  } else if (abs(U[2]) < EPS) {
    // theta = 0: diagonal, only φ+λ is defined
    phi = 0;
    lam = arg(U[3]) - arg(U[0]);
  } else {
    phi = arg(U[2]) - arg(U[0]);
    lam = arg([-U[1][0], -U[1][1]]) - arg(U[0]);
  }
  const rz = (a: number): IsaOp[] => (norm(a) === 0 ? [] : [{ name: "rz", qubits: [q], params: [norm(a)] }]);
  if (Math.abs(theta) < EPS) return rz(phi + lam);
  return [...rz(lam), { name: "sx", qubits: [q], params: [] }, ...rz(theta + Math.PI), { name: "sx", qubits: [q], params: [] }, ...rz(phi + Math.PI)];
}

// ---------------------------------------------------------------- decomposition to {1q, cx, cz}
type LGate = { kind: "1q"; q: number; U: U2 } | { kind: "cx" | "cz"; a: number; b: number };

function decompose(gates: Gate[]): LGate[] {
  const out: LGate[] = [];
  const one = (name: string, q: number, p: number[] = []) => out.push({ kind: "1q", q, U: u1q(name, p) });
  const cx = (a: number, b: number) => out.push({ kind: "cx", a, b });
  for (const g of gates) {
    const [a, b, c] = g.qubits;
    switch (g.name) {
      case "cx": cx(a, b); break;
      case "cz": out.push({ kind: "cz", a, b }); break;
      case "swap": cx(a, b); cx(b, a); cx(a, b); break;
      case "cp": {
        const l = g.params[0];
        one("p", a, [l / 2]); cx(a, b); one("p", b, [-l / 2]); cx(a, b); one("p", b, [l / 2]);
        break;
      }
      case "crz": {
        const t = g.params[0];
        one("rz", b, [t / 2]); cx(a, b); one("rz", b, [-t / 2]); cx(a, b);
        break;
      }
      case "ccx":
        one("h", c); cx(b, c); one("tdg", c); cx(a, c); one("t", c); cx(b, c); one("tdg", c); cx(a, c);
        one("t", b); one("t", c); one("h", c); cx(a, b); one("t", a); one("tdg", b); cx(a, b);
        break;
      default:
        one(g.name, a, g.params);
    }
  }
  return out;
}

// ---------------------------------------------------------------- layout + routing
function adjacency(n: number, edges: Edge[]) {
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (const [x, y] of edges) {
    if (!adj[x].includes(y)) adj[x].push(y);
    if (!adj[y].includes(x)) adj[y].push(x);
  }
  return adj;
}

function bfsPath(adj: number[][], from: number, to: number): number[] {
  const prev = new Map<number, number>([[from, -1]]);
  const queue = [from];
  while (queue.length) {
    const x = queue.shift()!;
    if (x === to) break;
    for (const y of adj[x]) if (!prev.has(y)) (prev.set(y, x), queue.push(y));
  }
  if (!prev.has(to)) throw new Error(`qubits ${from} and ${to} are not connected`);
  const path = [to];
  while (path[0] !== from) path.unshift(prev.get(path[0])!);
  return path;
}

/** Connected set of `n` physical qubits, grown greedily from the best seed by `badness` (lower is better). */
function chooseLayout(n: number, adj: number[][], badness: (q: number) => number, usable: (q: number) => boolean): number[] {
  let best: { set: number[]; score: number } | undefined;
  for (let seed = 0; seed < adj.length; seed++) {
    if (!usable(seed)) continue;
    const set = [seed];
    const inSet = new Set(set);
    while (set.length < n) {
      let pick = -1;
      let pickScore = Infinity;
      for (const x of set) for (const y of adj[x]) if (!inSet.has(y) && usable(y) && badness(y) < pickScore) (pick = y), (pickScore = badness(y));
      if (pick < 0) break;
      set.push(pick);
      inSet.add(pick);
    }
    if (set.length < n) continue;
    const score = set.reduce((s, q) => s + badness(q), 0);
    if (!best || score < best.score) best = { set, score };
  }
  if (!best) throw new Error(`no connected set of ${n} usable qubits`);
  return best.set;
}

export type TranspileOptions = {
  /** Per-qubit error estimate used to pick the layout (e.g. readout error). */
  qubitError?: (q: number) => number;
  /** Qubits to avoid (e.g. non-operational). */
  isUsable?: (q: number) => boolean;
};

export function transpile(c: Circuit, numPhysical: number, edges: Edge[], opts: TranspileOptions = {}): IsaResult {
  const adj = adjacency(numPhysical, edges);
  const layout = chooseLayout(c.numQubits, adj, opts.qubitError ?? (() => 0), opts.isUsable ?? (() => true));
  const l2p = [...layout];
  const p2l = new Map<number, number>(layout.map((p, l) => [p, l]));

  // pending 1q unitary per physical qubit, flushed before any 2q gate touching it
  const pending = new Map<number, U2>();
  const ops: IsaOp[] = [];
  let swaps = 0;
  const flush = (p: number) => {
    const U = pending.get(p);
    if (U) ops.push(...zsx(U, p));
    pending.delete(p);
  };
  const apply1 = (p: number, U: U2) => pending.set(p, matmul(U, pending.get(p) ?? I2));
  const H = u1q("h", []);
  const cz = (p: number, q: number) => {
    flush(p);
    flush(q);
    ops.push({ name: "cz", qubits: [p, q], params: [] });
  };
  const cxPhys = (p: number, q: number) => {
    apply1(q, H);
    cz(p, q);
    apply1(q, H);
  };
  const swapPhys = (p: number, q: number) => {
    cxPhys(p, q);
    cxPhys(q, p);
    cxPhys(p, q);
    swaps++;
    const lp = p2l.get(p), lq = p2l.get(q);
    p2l.delete(p);
    p2l.delete(q);
    if (lp !== undefined) (l2p[lp] = q), p2l.set(q, lp);
    if (lq !== undefined) (l2p[lq] = p), p2l.set(p, lq);
  };

  for (const g of decompose(c.gates)) {
    if (g.kind === "1q") {
      apply1(l2p[g.q], g.U);
      continue;
    }
    // bring the two logical qubits next to each other
    const path = bfsPath(adj, l2p[g.a], l2p[g.b]);
    for (let i = 0; i < path.length - 2; i++) swapPhys(path[i], path[i + 1]);
    const pa = l2p[g.a], pb = l2p[g.b];
    if (g.kind === "cz") cz(pa, pb);
    else cxPhys(pa, pb);
  }
  for (const p of [...pending.keys()]) flush(p);

  const measure = c.measured.map((lq, clbit) => ({ clbit, physical: l2p[lq] }));
  const lines = ["OPENQASM 3.0;", 'include "stdgates.inc";', `bit[${measure.length}] c;`];
  for (const op of ops) {
    const params = op.params.length ? `(${op.params.map((x) => x.toPrecision(15)).join(", ")})` : "";
    lines.push(`${op.name}${params} ${op.qubits.map((q) => `$${q}`).join(", ")};`);
  }
  for (const m of measure) lines.push(`c[${m.clbit}] = measure $${m.physical};`);

  return {
    qasm: lines.join("\n") + "\n",
    ops,
    layout,
    finalLayout: [...l2p],
    measure,
    swaps,
    czCount: ops.filter((o) => o.name === "cz").length,
  };
}

/** Turn Sampler hex samples (bit i = clbit i) into counts keyed like qsim (highest clbit first). */
export function samplesToCounts(samples: string[], numBits: number): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const s of samples) {
    const k = BigInt(s).toString(2).padStart(numBits, "0");
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}
