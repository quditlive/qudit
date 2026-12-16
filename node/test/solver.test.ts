// Offline tests for job-spec decoding and result building (no chain, no IBM).
import { test } from "node:test";
import assert from "node:assert/strict";
import { keyFromBits, portfolioQubo } from "../../shared/qaoa.ts";
import { buildJob, buildResult } from "../src/solver.ts";

const LIMITS = { maxQubits: 20, maxShots: 20000, maxQuboVars: 16 };
const QUBO = portfolioQubo({
  expectedReturns: [0.1, 0.2, 0.15],
  covariance: [
    [0.1, 0.02, 0.01],
    [0.02, 0.2, -0.01],
    [0.01, -0.01, 0.05],
  ],
  budget: 2,
  labels: ["A", "B", "C"],
});

test("OpenQASM specs keep working (kind absent)", () => {
  const j = buildJob({ v: 1, qasm: "OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;\n", shots: 100, backend: "qpu" }, LIMITS);
  assert.equal(j.kind, "qasm");
  assert.equal(j.circuit.numQubits, 2);
  assert.equal(j.shots, 100);
  assert.throws(() => buildJob({ qasm: "qubit[2] q; foo q[0];", shots: 10 }, LIMITS), /bad circuit/);
  assert.throws(() => buildJob({ qasm: "qubit[2] q;", shots: 0 }, LIMITS), /shots/);
  assert.throws(() => buildJob({ kind: "nope", shots: 10 }, LIMITS), /unknown spec kind/);
});

test("QUBO spec -> deterministic QAOA circuit with classical pre-optimised angles", () => {
  const spec = { kind: "qubo", qubo: QUBO, p: 2, shots: 1000 };
  const j = buildJob(spec, LIMITS);
  assert.equal(j.kind, "qubo");
  assert.equal(j.circuit.numQubits, 3);
  assert.equal(j.qaoa!.p, 2);
  assert.equal(j.qaoa!.gammas.length, 2);
  assert.deepEqual(buildJob(JSON.parse(JSON.stringify(spec)), LIMITS).qaoa, j.qaoa, "same angles after a restart");
  assert.ok(j.circuit.gates.some((g) => g.name === "cx"));
  assert.equal(buildJob({ kind: "qubo", qubo: QUBO, shots: 10 }, LIMITS).qaoa!.p, 1);
});

test("QUBO spec validation", () => {
  assert.throws(() => buildJob({ kind: "qubo", qubo: { n: 2, Q: [[1]] }, shots: 10 }, LIMITS), /bad QUBO/);
  assert.throws(() => buildJob({ kind: "qubo", qubo: QUBO, p: 3, shots: 10 }, LIMITS), /p must be 1 or 2/);
  const big = { n: 17, Q: Array.from({ length: 17 }, () => new Array(17).fill(0)) };
  assert.throws(() => buildJob({ kind: "qubo", qubo: big, shots: 10 }, LIMITS), /QUBO variables > limit 16/);
});

test("QUBO result carries counts, best bitstring, energy, angles and the IBM job id", () => {
  const j = buildJob({ kind: "qubo", qubo: QUBO, p: 1, shots: 6 }, LIMITS);
  // samples: bit i = clbit i = qubit i. 0b110 = x=[0,1,1] (optimum), 0b101 = x=[1,0,1]
  const samples = ["0x6", "0x6", "0x6", "0x5", "0x5", "0x3"];
  const f = { ibmJob: "d0job", backend: "ibm_test", shots: 6, numBits: 3, layout: [5, 6, 7], swaps: 1, czCount: 12, isaHash: "0xabc", startedAt: 0, attempts: 1, kind: "qubo" as const, qaoa: j.qaoa };
  const r: any = buildResult(f, samples, QUBO);
  assert.equal(r.kind, "qubo");
  assert.equal(r.ibmJobId, "d0job");
  assert.deepEqual(r.counts, { "110": 3, "101": 2, "011": 1 });
  assert.equal(r.best.bitstring, keyFromBits([0, 1, 1]));
  assert.deepEqual(r.best.labels, ["B", "C"]);
  assert.ok(Math.abs(r.best.energy + 0.12) < 1e-9);
  assert.deepEqual(r.qaoa.gammas, j.qaoa!.gammas);
  assert.match(r.qaoa.note, /classical/);
  assert.ok(Math.abs(r.bestFraction - 0.5) < 1e-12);
  // plain circuits are unchanged
  const plain: any = buildResult({ ...f, kind: undefined, qaoa: undefined }, samples);
  assert.equal(plain.kind, undefined);
  assert.equal(plain.best, undefined);
});
