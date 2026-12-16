// QUBO toolkit + QAOA circuits.
//
//   minimise  E(x) = Σ_ij Q[i][j]·x_i·x_j + offset,   x ∈ {0,1}^n
//
// Bit i of a QUBO solution is qubit i. Count keys follow qsim/Qiskit (highest qubit first), so x_i = key[n-1-i].
// QAOA angles are pre-optimised CLASSICALLY (statevector expectation, deterministic). That is a classical
// pre-optimisation step only; the samples that count come from running the circuit on quantum hardware.
import type { Counts } from "./qsim.ts";

export type Qubo = { n: number; Q: number[][]; offset?: number; labels?: string[] };
export type Ising = { n: number; h: number[]; J: number[][]; offset: number }; // E = offset + Σ h_i z_i + Σ_{i<j} J_ij z_i z_j

export function validateQubo(q: Qubo): void {
  if (!q || !Number.isInteger(q.n) || q.n < 1 || q.n > 20) throw new Error("qubo.n must be an integer 1..20");
  if (!Array.isArray(q.Q) || q.Q.length !== q.n) throw new Error(`qubo.Q must be ${q.n}×${q.n}`);
  for (const row of q.Q) {
    if (!Array.isArray(row) || row.length !== q.n) throw new Error(`qubo.Q must be ${q.n}×${q.n}`);
    for (const v of row) if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("qubo.Q entries must be finite numbers");
  }
  if (q.offset !== undefined && !(typeof q.offset === "number" && Number.isFinite(q.offset))) throw new Error("qubo.offset must be a finite number");
  if (q.labels !== undefined && (!Array.isArray(q.labels) || q.labels.length !== q.n)) throw new Error(`qubo.labels must have ${q.n} entries`);
}

export function evaluate(qubo: Qubo, bits: ArrayLike<number>): number {
  let e = qubo.offset ?? 0;
  for (let i = 0; i < qubo.n; i++) {
    if (!bits[i]) continue;
    for (let j = 0; j < qubo.n; j++) if (bits[j]) e += qubo.Q[i][j];
  }
  return e;
}

/** Bits (x_0..x_{n-1}) of a count key, highest qubit first. */
export const bitsFromKey = (key: string): number[] => [...key].reverse().map((c) => (c === "1" ? 1 : 0));
export const keyFromBits = (bits: ArrayLike<number>): string => Array.from(bits).reverse().map((b) => (b ? "1" : "0")).join("");

/** Energy of every basis state, index i ↔ x_j = (i >> j) & 1. */
export function energies(qubo: Qubo): Float64Array {
  const { n, Q } = qubo;
  const out = new Float64Array(1 << n);
  // E(i) = E(i without its top bit) + contribution of the top bit: O(n·2^n)
  out[0] = qubo.offset ?? 0;
  for (let i = 1; i < out.length; i++) {
    const t = 31 - Math.clz32(i);
    const rest = i ^ (1 << t);
    let d = Q[t][t];
    for (let j = 0; j < t; j++) if ((rest >> j) & 1) d += Q[t][j] + Q[j][t];
    out[i] = out[rest] + d;
  }
  return out;
}

/** Exact minimum by enumeration (n ≤ 20). Ties: lowest index wins. */
export function bruteForce(qubo: Qubo): { bits: number[]; key: string; energy: number; degeneracy: number } {
  validateQubo(qubo);
  const E = energies(qubo);
  let best = 0;
  for (let i = 1; i < E.length; i++) if (E[i] < E[best] - 1e-12) best = i;
  const degeneracy = E.reduce((c, e) => c + (Math.abs(e - E[best]) <= 1e-9 ? 1 : 0), 0);
  const bits = Array.from({ length: qubo.n }, (_, j) => (best >> j) & 1);
  return { bits, key: keyFromBits(bits), energy: E[best], degeneracy };
}

/** x_i = (1 − z_i)/2 with z = +1 ↔ bit 0 (qubit |0⟩), matching Z eigenvalues. */
export function quboToIsing(qubo: Qubo): Ising {
  const { n, Q } = qubo;
  const h = new Array<number>(n).fill(0);
  const J = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  let offset = qubo.offset ?? 0;
  for (let i = 0; i < n; i++) {
    offset += Q[i][i] / 2;
    h[i] -= Q[i][i] / 2;
    for (let j = i + 1; j < n; j++) {
      const s = Q[i][j] + Q[j][i];
      offset += s / 4;
      h[i] -= s / 4;
      h[j] -= s / 4;
      J[i][j] = s / 4;
    }
  }
  return { n, h, J, offset };
}

const fmt = (x: number) => (Math.abs(x) < 1e-15 ? "0" : x.toPrecision(15));

/**
 * QAOA circuit, OpenQASM 3: H on every qubit, then for each layer k
 * exp(−iγ_k·C) = Π rz(2γ h_i) · Π [cx i,j; rz(2γ J_ij) j; cx i,j], and exp(−iβ_k·ΣX) = Π rx(2β_k). Measures all qubits.
 * Gates used (h, rz, cx, rx) are supported by qsim and by transpile().
 */
export function qaoaCircuit(qubo: Qubo, gammas: number[], betas: number[]): string {
  if (gammas.length !== betas.length || gammas.length < 1) throw new Error("need the same number (≥1) of gammas and betas");
  const { n, h, J } = quboToIsing(qubo);
  const L = ["OPENQASM 3.0;", 'include "stdgates.inc";', `qubit[${n}] q;`, `bit[${n}] c;`];
  for (let i = 0; i < n; i++) L.push(`h q[${i}];`);
  gammas.forEach((g, k) => {
    for (let i = 0; i < n; i++) if (Math.abs(h[i]) > 1e-15) L.push(`rz(${fmt(2 * g * h[i])}) q[${i}];`);
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        if (Math.abs(J[i][j]) <= 1e-15) continue;
        L.push(`cx q[${i}], q[${j}];`, `rz(${fmt(2 * g * J[i][j])}) q[${j}];`, `cx q[${i}], q[${j}];`);
      }
    for (let i = 0; i < n; i++) L.push(`rx(${fmt(2 * betas[k])}) q[${i}];`);
  });
  L.push("c = measure q;");
  return L.join("\n") + "\n";
}

/** Ideal QAOA output probabilities (index i ↔ x_j = (i>>j)&1), by direct statevector evolution. */
export function qaoaProbabilities(qubo: Qubo, gammas: number[], betas: number[], E: Float64Array = energies(qubo)): Float64Array {
  const n = qubo.n, N = 1 << n;
  const re = new Float64Array(N).fill(1 / Math.sqrt(N));
  const im = new Float64Array(N);
  for (let k = 0; k < gammas.length; k++) {
    const g = gammas[k];
    for (let i = 0; i < N; i++) {
      // multiply by e^{-iγE(i)}
      const c = Math.cos(g * E[i]), s = -Math.sin(g * E[i]);
      const r = re[i], m = im[i];
      re[i] = r * c - m * s;
      im[i] = r * s + m * c;
    }
    const cb = Math.cos(betas[k]), sb = Math.sin(betas[k]);
    for (let q = 0; q < n; q++) {
      const bit = 1 << q;
      for (let i = 0; i < N; i++) {
        if (i & bit) continue;
        const j = i | bit;
        // rx(2β) = [[cos β, −i sin β], [−i sin β, cos β]]
        const ar = re[i], ai = im[i], br = re[j], bi = im[j];
        re[i] = cb * ar + sb * bi;
        im[i] = cb * ai - sb * br;
        re[j] = cb * br + sb * ai;
        im[j] = cb * bi - sb * ar;
      }
    }
  }
  const p = new Float64Array(N);
  for (let i = 0; i < N; i++) p[i] = re[i] * re[i] + im[i] * im[i];
  return p;
}

export type OptimizeOptions = {
  /** Grid points for γ and β at p = 1 (default 24 × 12). */
  gridGamma?: number;
  gridBeta?: number;
  /** Nelder–Mead iterations per refinement (default 200·p). */
  maxIter?: number;
};

export type OptimizedAngles = {
  p: number;
  gammas: number[];
  betas: number[];
  /** Ideal (noiseless) expected energy at these angles, from classical simulation. */
  expectation: number;
  /** Ideal probability of measuring an optimal bitstring. */
  optimumProbability: number;
  evaluations: number;
  method: string;
};

function nelderMead(f: (x: number[]) => number, x0: number[], step: number[], maxIter: number) {
  const d = x0.length;
  let simplex = [x0, ...x0.map((_, i) => x0.map((v, j) => (i === j ? v + step[i] : v)))].map((x) => ({ x, f: f(x) }));
  for (let it = 0; it < maxIter; it++) {
    simplex.sort((a, b) => a.f - b.f);
    if (Math.abs(simplex[d].f - simplex[0].f) < 1e-10) break;
    const c = new Array(d).fill(0);
    for (let k = 0; k < d; k++) for (let j = 0; j < d; j++) c[j] += simplex[k].x[j] / d;
    const worst = simplex[d];
    const at = (t: number) => c.map((v, j) => v + t * (worst.x[j] - v));
    const xr = at(-1), fr = f(xr);
    if (fr < simplex[0].f) {
      const xe = at(-2), fe = f(xe);
      simplex[d] = fe < fr ? { x: xe, f: fe } : { x: xr, f: fr };
    } else if (fr < simplex[d - 1].f) simplex[d] = { x: xr, f: fr };
    else {
      const xc = fr < worst.f ? at(-0.5) : at(0.5), fc = f(xc);
      if (fc < Math.min(fr, worst.f)) simplex[d] = { x: xc, f: fc };
      else simplex = simplex.map((v, k) => (k === 0 ? v : { x: v.x.map((y, j) => simplex[0].x[j] + 0.5 * (y - simplex[0].x[j])), f: NaN })).map((v) => (Number.isNaN(v.f) ? { x: v.x, f: f(v.x) } : v));
    }
  }
  simplex.sort((a, b) => a.f - b.f);
  return simplex[0];
}

/**
 * Classical pre-optimisation of QAOA angles (deterministic): grid search at p = 1, Nelder–Mead refinement, then
 * layer-by-layer growth to p using linear interpolation of the previous schedule (INTERP) + Nelder–Mead.
 * Minimises the ideal expected energy ⟨C⟩.
 */
export function optimizeAngles(qubo: Qubo, p: number, opts: OptimizeOptions = {}): OptimizedAngles {
  validateQubo(qubo);
  if (!(Number.isInteger(p) && p >= 1 && p <= 5)) throw new Error("p must be 1..5");
  const E = energies(qubo);
  let emin = Infinity;
  for (const e of E) emin = Math.min(emin, e);
  const isOpt = (i: number) => Math.abs(E[i] - emin) <= 1e-9;
  let evaluations = 0;
  const expect = (g: number[], b: number[]) => {
    evaluations++;
    const pr = qaoaProbabilities(qubo, g, b, E);
    let s = 0;
    for (let i = 0; i < pr.length; i++) s += pr[i] * E[i];
    return s;
  };
  // γ scale: the Ising coefficients set how fast the cost phase winds.
  const { h, J } = quboToIsing(qubo);
  let scale = 0;
  for (const v of h) scale = Math.max(scale, Math.abs(v));
  for (const row of J) for (const v of row) scale = Math.max(scale, Math.abs(v));
  if (scale === 0) scale = 1;
  const gMax = Math.PI / scale;
  const nG = opts.gridGamma ?? 24, nB = opts.gridBeta ?? 12;
  let best = { g: [0], b: [0], f: Infinity };
  for (let a = 1; a <= nG; a++)
    for (let c = 1; c <= nB; c++) {
      const g = [(a / (nG + 1)) * gMax], b = [(c / (nB + 1)) * (Math.PI / 2)];
      const f = expect(g, b);
      if (f < best.f - 1e-12) best = { g, b, f };
    }
  const refine = (g: number[], b: number[]) => {
    const k = g.length;
    const r = nelderMead((x) => expect(x.slice(0, k), x.slice(k)), [...g, ...b], [...g.map(() => gMax / (2 * (nG + 1))), ...b.map(() => Math.PI / (4 * (nB + 1)))], opts.maxIter ?? 200 * k);
    return { g: r.x.slice(0, k), b: r.x.slice(k), f: r.f };
  };
  best = refine(best.g, best.b);
  for (let k = 2; k <= p; k++) {
    // INTERP (Zhou et al. 2020): stretch the depth-(k−1) schedule onto k points.
    const interp = (v: number[]) =>
      Array.from({ length: k }, (_, i) => {
        const t = (i * (v.length - 1)) / (k - 1);
        const lo = Math.floor(t), hi = Math.min(v.length - 1, lo + 1);
        return v.length === 1 ? v[0] : v[lo] + (t - lo) * (v[hi] - v[lo]);
      });
    best = refine(interp(best.g), interp(best.b));
  }
  const pr = qaoaProbabilities(qubo, best.g, best.b, E);
  let optP = 0;
  for (let i = 0; i < pr.length; i++) if (isOpt(i)) optP += pr[i];
  return { p, gammas: best.g, betas: best.b, expectation: best.f, optimumProbability: optP, evaluations, method: "grid+nelder-mead+interp (classical statevector)" };
}

export type PortfolioInput = {
  expectedReturns: number[];
  covariance: number[][];
  budget: number;
  riskAversion?: number;
  penalty?: number;
  labels?: string[];
};

/**
 * Markowitz selection of exactly `budget` of n assets as a QUBO:
 *   minimise q·xᵀΣx − μᵀx + P·(Σx − B)²
 * Default P = 1 + Σ|μ_i| + q·Σ|Σ_ij|, which makes any budget violation cost more than the whole objective range.
 */
export function portfolioQubo(input: PortfolioInput): Qubo {
  const { expectedReturns: mu, covariance: S, budget: B } = input;
  const n = mu.length;
  if (S.length !== n || S.some((r) => r.length !== n)) throw new Error("covariance must be n×n");
  if (!(Number.isInteger(B) && B >= 0 && B <= n)) throw new Error("budget must be an integer 0..n");
  const q = input.riskAversion ?? 1;
  let absSum = 0;
  for (const m of mu) absSum += Math.abs(m);
  for (const r of S) for (const v of r) absSum += q * Math.abs(v);
  const P = input.penalty ?? 1 + absSum;
  const Q = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? q * S[i][i] - mu[i] + P * (1 - 2 * B) : q * S[i][j] + P)));
  return { n, Q, offset: P * B * B, labels: input.labels };
}

export type CountsSummary = {
  best: { key: string; bits: number[]; energy: number; count: number; labels?: string[] };
  shots: number;
  distinct: number;
  energy: { mean: number; min: number; max: number; std: number };
  /** Fraction of shots that hit the best sampled energy. */
  bestFraction: number;
};

/** Lowest-energy sampled bitstring and a summary of the sampled energy distribution. */
export function bestFromCounts(qubo: Qubo, counts: Counts): CountsSummary {
  let shots = 0, sum = 0, sum2 = 0, min = Infinity, max = -Infinity;
  let best: CountsSummary["best"] | undefined;
  const byEnergy: [number, number][] = [];
  for (const [key, c] of Object.entries(counts)) {
    if (key.length !== qubo.n || !/^[01]+$/.test(key)) throw new Error(`count key ${key} is not a ${qubo.n}-bit string`);
    const bits = bitsFromKey(key);
    const e = evaluate(qubo, bits);
    byEnergy.push([e, c]);
    shots += c;
    sum += c * e;
    sum2 += c * e * e;
    if (e < min) min = e;
    if (e > max) max = e;
    if (!best || e < best.energy - 1e-12 || (Math.abs(e - best.energy) <= 1e-12 && c > best.count)) best = { key, bits, energy: e, count: c };
  }
  if (!best || !shots) throw new Error("no samples");
  if (qubo.labels) best.labels = qubo.labels.filter((_, i) => best!.bits[i]);
  const mean = sum / shots;
  const hit = byEnergy.reduce((s, [e, c]) => s + (Math.abs(e - best!.energy) <= 1e-9 ? c : 0), 0);
  return { best, shots, distinct: byEnergy.length, energy: { mean, min, max, std: Math.sqrt(Math.max(0, sum2 / shots - mean * mean)) }, bestFraction: hit / shots };
}
