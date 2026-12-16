import { test } from "node:test";
import assert from "node:assert/strict";
import { distribution, parseQasm, type Circuit } from "./qsim.ts";
import { transpile, type Edge } from "./transpile.ts";
import {
  bestFromCounts,
  bitsFromKey,
  bruteForce,
  energies,
  evaluate,
  keyFromBits,
  optimizeAngles,
  portfolioQubo,
  qaoaCircuit,
  qaoaProbabilities,
  quboToIsing,
  type Qubo,
} from "./qaoa.ts";

const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps;
const allBits = (n: number) => Array.from({ length: 1 << n }, (_, i) => Array.from({ length: n }, (_, j) => (i >> j) & 1));

// 3 assets, pick 2. Hand-checked objective q·xᵀΣx − μᵀx (q = 1):
//   {0,1}: 0.10+0.20+2·0.02 − 0.30 =  0.04
//   {0,2}: 0.10+0.05+2·0.01 − 0.25 = −0.08
//   {1,2}: 0.20+0.05−2·0.01 − 0.35 = −0.12   <- optimum
const HAND = {
  expectedReturns: [0.1, 0.2, 0.15],
  covariance: [
    [0.1, 0.02, 0.01],
    [0.02, 0.2, -0.01],
    [0.01, -0.01, 0.05],
  ],
  budget: 2,
  labels: ["A", "B", "C"],
};

test("portfolio QUBO: brute-force minimum matches the hand-checked example", () => {
  const q = portfolioQubo(HAND);
  const best = bruteForce(q);
  assert.deepEqual(best.bits, [0, 1, 1]);
  assert.equal(best.key, "110");
  assert.ok(close(best.energy, -0.12), `energy ${best.energy}`);
  assert.equal(best.degeneracy, 1);
  assert.ok(close(evaluate(q, [1, 1, 0]), 0.04));
  assert.ok(close(evaluate(q, [1, 0, 1]), -0.08));
  // Infeasible selections cost more than any feasible one.
  for (const b of allBits(3)) if (b.reduce((s, x) => s + x, 0) !== 2) assert.ok(evaluate(q, b) > 0.04);
});

test("energies() and quboToIsing agree with evaluate() on every bitstring", () => {
  const q: Qubo = { n: 4, Q: [[1, -2, 0.5, 0], [0.3, -1, 0, 2], [0, 1, 0.5, -1.5], [-0.7, 0, 0.2, 0.1]], offset: 0.25 };
  const E = energies(q);
  const is = quboToIsing(q);
  for (const b of allBits(4)) {
    const i = b.reduce((s, x, j) => s | (x << j), 0);
    const e = evaluate(q, b);
    assert.ok(close(E[i], e));
    const z = b.map((x) => 1 - 2 * x);
    let ei = is.offset;
    for (let a = 0; a < 4; a++) {
      ei += is.h[a] * z[a];
      for (let c = a + 1; c < 4; c++) ei += is.J[a][c] * z[a] * z[c];
    }
    assert.ok(close(ei, e), `ising ${ei} vs ${e}`);
  }
  assert.deepEqual(bitsFromKey("0011"), [1, 1, 0, 0]);
  assert.equal(keyFromBits([1, 1, 0, 0]), "0011");
});

test("qaoaCircuit in qsim equals the fast QAOA statevector", () => {
  const q = portfolioQubo({ ...HAND, penalty: 0.5 });
  const g = [0.7, 1.3], b = [0.4, 0.2];
  const d = distribution(parseQasm(qaoaCircuit(q, g, b)));
  const p = qaoaProbabilities(q, g, b);
  for (let i = 0; i < p.length; i++) {
    const key = keyFromBits(Array.from({ length: 3 }, (_, j) => (i >> j) & 1));
    assert.ok(close(d[key] ?? 0, p[i], 1e-9), `${key}: ${d[key]} vs ${p[i]}`);
  }
});

function randomPortfolio(n: number, budget: number, seed: number) {
  let s = seed;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const mu = Array.from({ length: n }, () => 0.05 + 0.2 * r());
  const F = Array.from({ length: n }, () => Array.from({ length: n }, () => r() - 0.5));
  const cov = F.map((a) => F.map((b) => (0.2 * a.reduce((t, x, k) => t + x * b[k], 0)) / n));
  return portfolioQubo({ expectedReturns: mu, covariance: cov, budget, riskAversion: 1, penalty: 0.3 });
}

test("optimized QAOA (p=1,2) concentrates ideal probability on the optimum, n = 4..6", () => {
  for (const [n, B, seed] of [[4, 2, 1], [5, 2, 2], [6, 3, 3]] as const) {
    const q = randomPortfolio(n, B, seed);
    const opt = bruteForce(q);
    const uniform = opt.degeneracy / 2 ** n;
    const a1 = optimizeAngles(q, 1);
    const a2 = optimizeAngles(q, 2);
    assert.deepEqual(a1, optimizeAngles(q, 1), "deterministic");
    let mean = 0;
    for (const e of energies(q)) mean += e / 2 ** n;
    assert.ok(a1.expectation < mean, `n=${n}: p=1 ⟨C⟩ ${a1.expectation} vs uniform ${mean}`);
    assert.ok(a2.expectation <= a1.expectation + 1e-9, `n=${n}: p=2 ${a2.expectation} > p=1 ${a1.expectation}`);
    assert.ok(a1.optimumProbability > 1.5 * uniform, `n=${n}: p=1 P(opt) ${a1.optimumProbability} vs uniform ${uniform}`);
    assert.ok(a2.optimumProbability > 2 * uniform, `n=${n}: p=2 P(opt) ${a2.optimumProbability} vs uniform ${uniform}`);
    assert.equal(a2.gammas.length, 2);
  }
});

test("bestFromCounts picks the lowest-energy sample and summarises energies", () => {
  const q = portfolioQubo(HAND);
  const s = bestFromCounts(q, { "110": 30, "101": 50, "011": 15, "111": 5 });
  assert.equal(s.best.key, "110");
  assert.deepEqual(s.best.labels, ["B", "C"]);
  assert.ok(close(s.best.energy, -0.12));
  assert.equal(s.shots, 100);
  assert.equal(s.distinct, 4);
  assert.ok(close(s.bestFraction, 0.3));
  assert.ok(close(s.energy.min, -0.12));
  assert.throws(() => bestFromCounts(q, { "10": 1 }));
});

// IBM Falcon-style heavy-hex fragment (13 qubits: a 12-ring with one bridge qubit).
const HEAVY_HEX: Edge[] = [...Array.from({ length: 12 }, (_, i) => [i, (i + 1) % 12] as Edge), [3, 12]];

test("QAOA circuits transpile onto a heavy-hex fragment and keep their distribution", () => {
  const q = randomPortfolio(5, 2, 7);
  const a = optimizeAngles(q, 1);
  const c = parseQasm(qaoaCircuit(q, a.gammas, a.betas));
  const isa = transpile(c, 13, HEAVY_HEX);
  const coupled = new Set(HEAVY_HEX.flatMap(([x, y]) => [`${x},${y}`, `${y},${x}`]));
  for (const op of isa.ops) {
    assert.ok(["rz", "sx", "x", "cz"].includes(op.name));
    if (op.name === "cz") assert.ok(coupled.has(op.qubits.join(",")));
  }
  const phys: Circuit = { numQubits: 13, gates: isa.ops.map((o) => ({ name: o.name, qubits: o.qubits, params: o.params })), measured: isa.measure.map((m) => m.physical) };
  const got = distribution(phys), want = distribution(c);
  for (const k of new Set([...Object.keys(got), ...Object.keys(want)])) assert.ok(close(got[k] ?? 0, want[k] ?? 0, 1e-6), k);
});
