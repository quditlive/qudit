// Random-circuit sampling audit, in the style of Google's and Quantinuum's linear cross-entropy benchmark (XEB).
//
//   F_XEB = 2^n · mean_over_shots( p_ideal(x) ) − 1
//
// p_ideal comes from classical statevector simulation (qsim) of the same circuit. A perfect device scores
// ≈ 2^n·Σp² − 1 (≈ 1 for a Porter–Thomas distribution); uniform noise scores ≈ 0. The simulation here is used
// only to AUDIT samples measured on hardware; it never produces samples that go on chain.
// Practical limit: n ≤ 20 (qsim statevector).
import { concat, keccak256, toBytes, toHex, type Hex } from "viem";
import { distribution, parseQasm, type Counts } from "./qsim.ts";

export type Edge = [number, number];

/** Deterministic uniform floats in [0,1) from keccak256(seed ‖ uint32 counter), 4 values per hash. */
export function seededRandom(seed: Hex): () => number {
  let ctr = 0;
  let buf: Uint8Array = new Uint8Array(0);
  let pos = 0;
  return () => {
    if (pos + 7 > buf.length) {
      buf = toBytes(keccak256(concat([seed, toHex(ctr++, { size: 4 })])));
      pos = 0;
    }
    // 53 random bits -> double in [0,1)
    let hi = 0;
    for (let i = 0; i < 3; i++) hi = hi * 256 + buf[pos++];
    let lo = 0;
    for (let i = 0; i < 4; i++) lo = lo * 256 + buf[pos++];
    return ((hi >>> 3) * 2 ** 32 + lo) / 2 ** 53;
  };
}

/** Greedy edge colouring: split the coupling graph into matchings (sets of disjoint edges). */
export function matchings(edges: Edge[]): Edge[][] {
  const layers: { edges: Edge[]; used: Set<number> }[] = [];
  for (const [a, b] of edges) {
    if (a === b) throw new Error(`self-loop edge ${a}`);
    let layer = layers.find((l) => !l.used.has(a) && !l.used.has(b));
    if (!layer) layers.push((layer = { edges: [], used: new Set() }));
    layer.edges.push([a, b]);
    layer.used.add(a).add(b);
  }
  return layers.map((l) => l.edges);
}

/**
 * Coupling edges restricted to a chosen physical region, renamed to logical indices:
 * logical i sits on physical layout[i]. Use with transpile()'s layout so every CZ lands on a coupled pair (no SWAPs).
 */
export function logicalEdges(layout: number[], physicalEdges: Edge[]): Edge[] {
  const at = new Map(layout.map((p, l) => [p, l]));
  const out: Edge[] = [];
  for (const [a, b] of physicalEdges) {
    const la = at.get(a), lb = at.get(b);
    if (la !== undefined && lb !== undefined) out.push(la < lb ? [la, lb] : [lb, la]);
  }
  return out.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
}

// Google's single-qubit set: √X, √Y, √W (W = (X+Y)/√2), written with gates qsim and the transpiler accept.
const SQRT_GATES = [
  (q: number) => [`sx q[${q}];`],
  (q: number) => [`ry(pi/2) q[${q}];`],
  (q: number) => [`rz(-pi/4) q[${q}];`, `rx(pi/2) q[${q}];`, `rz(pi/4) q[${q}];`],
];

/**
 * Random circuit (OpenQASM 3) derived only from `seed`: `depth` cycles of
 * [random √X/√Y/√W on every qubit (never the same gate twice in a row)] + [CZ on one matching of `edges`],
 * then a final single-qubit layer and measurement of every qubit. Default edges: a line 0-1-…-(n-1).
 * Matchings cycle in order, so on a line this is the usual brickwork.
 */
export function randomCircuit(seed: Hex, numQubits: number, depth: number, edges?: Edge[]): string {
  if (!(Number.isInteger(numQubits) && numQubits >= 1 && numQubits <= 20)) throw new Error("numQubits must be 1..20");
  if (!(Number.isInteger(depth) && depth >= 0)) throw new Error("depth must be a non-negative integer");
  const E: Edge[] = edges ?? Array.from({ length: numQubits - 1 }, (_, i) => [i, i + 1] as Edge);
  for (const [a, b] of E) if (a < 0 || b < 0 || a >= numQubits || b >= numQubits) throw new Error(`edge ${a}-${b} out of range`);
  const layers = matchings(E);
  const rand = seededRandom(seed);
  const last = new Array<number>(numQubits).fill(-1);
  const lines = ["OPENQASM 3.0;", 'include "stdgates.inc";', `qubit[${numQubits}] q;`, `bit[${numQubits}] c;`];
  const oneQubitLayer = () => {
    for (let q = 0; q < numQubits; q++) {
      let g = Math.floor(rand() * SQRT_GATES.length);
      if (g === last[q]) g = (g + 1 + Math.floor(rand() * (SQRT_GATES.length - 1))) % SQRT_GATES.length;
      last[q] = g;
      lines.push(...SQRT_GATES[g](q));
    }
  };
  for (let d = 0; d < depth; d++) {
    oneQubitLayer();
    if (layers.length) for (const [a, b] of layers[d % layers.length]) lines.push(`cz q[${a}], q[${b}];`);
  }
  oneQubitLayer();
  lines.push("c = measure q;");
  return lines.join("\n") + "\n";
}

export type XebAudit = {
  numQubits: number;
  shots: number;
  /** Linear XEB of the given samples. */
  xeb: number;
  /** Score a noiseless device would get on average: 2^n·Σp² − 1. */
  idealXeb: number;
  /** Largest ideal outcome probability and the per-shot min-entropy −log2(pmax) of the ideal distribution. */
  maxProbability: number;
  idealMinEntropy: number;
};

/** Ideal-distribution statistics of `qasm` (no samples needed), e.g. to size an extractor before running. */
export function idealStats(qasm: string): Omit<XebAudit, "shots" | "xeb"> {
  const { shots: _s, xeb: _x, ...rest } = audit(qasm, {}, true);
  return rest;
}

/** Classical audit of measured counts against the ideal distribution of `qasm` (one statevector simulation). */
export function xebAudit(qasm: string, counts: Counts): XebAudit {
  return audit(qasm, counts, false);
}

function audit(qasm: string, counts: Counts, allowEmpty: boolean): XebAudit {
  const c = parseQasm(qasm);
  const n = c.measured.length;
  const dist = distribution(c);
  let sumP2 = 0;
  let pmax = 0;
  for (const p of Object.values(dist)) {
    sumP2 += p * p;
    if (p > pmax) pmax = p;
  }
  let shots = 0;
  let acc = 0;
  for (const [k, v] of Object.entries(counts)) {
    if (k.length !== n || !/^[01]+$/.test(k)) throw new Error(`count key ${k} is not a ${n}-bit string`);
    shots += v;
    acc += v * (dist[k] ?? 0);
  }
  if (!shots && !allowEmpty) throw new Error("no samples");
  const N = 2 ** n;
  return { numQubits: n, shots, xeb: shots ? (N * acc) / shots - 1 : NaN, idealXeb: N * sumP2 - 1, maxProbability: pmax, idealMinEntropy: -Math.log2(pmax) };
}

/** Linear XEB: 2^n · mean(p_ideal(x)) − 1 over the sampled bitstrings (keys: highest qubit first, as qsim). */
export function linearXeb(qasm: string, counts: Counts): number {
  return xebAudit(qasm, counts).xeb;
}
