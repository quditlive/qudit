import { test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toBytes, type Hex } from "viem";
import { parseQasm, sample } from "./qsim.ts";
import { transpile, type Edge } from "./transpile.ts";
import { linearXeb, logicalEdges, matchings, randomCircuit, seededRandom, xebAudit } from "./xeb.ts";

const SEED = keccak256(toBytes("block 123")) as Hex;

test("randomCircuit is deterministic in the seed and parseable by qsim", () => {
  const a = randomCircuit(SEED, 6, 8);
  assert.equal(a, randomCircuit(SEED, 6, 8));
  assert.notEqual(a, randomCircuit(keccak256(SEED), 6, 8));
  const c = parseQasm(a);
  assert.equal(c.numQubits, 6);
  assert.equal(c.measured.length, 6);
  assert.equal(c.gates.filter((g) => g.name === "cz").length, 4 * 3 + 4 * 2); // brickwork on a line of 6: 3 and 2 CZ alternately
});

test("CZ layers are matchings of the given edges", () => {
  const edges: Edge[] = [[0, 1], [1, 2], [2, 3], [3, 0], [1, 4]];
  const ms = matchings(edges);
  for (const m of ms) assert.equal(new Set(m.flat()).size, m.length * 2);
  assert.equal(ms.flat().length, edges.length);
  const c = parseQasm(randomCircuit(SEED, 5, 6, edges));
  const allowed = new Set(edges.map(([a, b]) => `${a},${b}`));
  for (const g of c.gates) if (g.name === "cz") assert.ok(allowed.has(g.qubits.join(",")));
});

test("seededRandom is uniform-ish in [0,1)", () => {
  const r = seededRandom(SEED);
  let s = 0;
  for (let i = 0; i < 4000; i++) {
    const x = r();
    assert.ok(x >= 0 && x < 1);
    s += x;
  }
  assert.ok(Math.abs(s / 4000 - 0.5) < 0.03);
});

test("ideal samples score XEB ≈ 1 (n = 8, depth 12)", () => {
  const qasm = randomCircuit(SEED, 8, 12);
  const r = seededRandom(keccak256(toBytes("sampler")));
  const counts = sample(parseQasm(qasm), 20_000, r);
  const a = xebAudit(qasm, counts);
  assert.ok(Math.abs(a.idealXeb - 1) < 0.35, `ideal XEB ${a.idealXeb}`);
  assert.ok(Math.abs(a.xeb - a.idealXeb) < 0.1, `sampled ${a.xeb} vs expected ${a.idealXeb}`);
  assert.equal(a.shots, 20_000);
  assert.ok(a.idealMinEntropy > 4 && a.idealMinEntropy < 8);
});

test("uniform random samples score XEB ≈ 0", () => {
  const qasm = randomCircuit(SEED, 8, 12);
  const r = seededRandom(keccak256(toBytes("uniform")));
  const counts: Record<string, number> = {};
  for (let i = 0; i < 20_000; i++) {
    const k = Math.floor(r() * 256).toString(2).padStart(8, "0");
    counts[k] = (counts[k] ?? 0) + 1;
  }
  const x = linearXeb(qasm, counts);
  assert.ok(Math.abs(x) < 0.08, `uniform XEB ${x}`);
});

test("random circuit on a coupled region transpiles with zero SWAPs", () => {
  // heavy-hex-like fragment: 12-ring plus a bridge qubit; take an 8-qubit low-error region of it
  const hh: Edge[] = [...Array.from({ length: 12 }, (_, i) => [i, (i + 1) % 12] as Edge), [3, 12]];
  const err = (q: number) => [0.05, 0.01, 0.01, 0.01, 0.01, 0.05, 0.05, 0.05, 0.05, 0.05, 0.01, 0.01, 0.01][q];
  const n = 8;
  const probe = transpile(parseQasm(`qubit[${n}] q;`), 13, hh, { qubitError: err });
  const le = logicalEdges(probe.layout, hh);
  assert.ok(le.length >= n - 1, "region is connected");
  const c = parseQasm(randomCircuit(SEED, n, 10, le));
  const isa = transpile(c, 13, hh, { qubitError: err });
  assert.deepEqual(isa.layout, probe.layout);
  assert.equal(isa.swaps, 0);
  assert.equal(isa.czCount, c.gates.filter((g) => g.name === "cz").length);
  assert.ok(isa.ops.every((o) => ["rz", "sx", "x", "cz"].includes(o.name)));
});
