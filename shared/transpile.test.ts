import { test } from "node:test";
import assert from "node:assert/strict";
import { distribution, parseQasm, PRESETS, type Circuit, type Gate } from "./qsim.ts";
import { transpile, samplesToCounts, type Edge } from "./transpile.ts";

// Deterministic PRNG so failures are reproducible.
function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const ONE = ["h", "x", "y", "z", "s", "sdg", "t", "tdg", "sx", "rx", "ry", "rz", "p", "u", "id"];
const TWO = ["cx", "cz", "swap", "cp", "crz"];

function randomCircuit(n: number, len: number, r: () => number): Circuit {
  const gates: Gate[] = [];
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const qs = (k: number) => {
    const all = Array.from({ length: n }, (_, i) => i).sort(() => r() - 0.5);
    return all.slice(0, k);
  };
  for (let i = 0; i < len; i++) {
    const roll = r();
    if (roll < 0.55) {
      const name = pick(ONE);
      const params = name === "u" ? [r() * 6, r() * 6, r() * 6] : ["rx", "ry", "rz", "p"].includes(name) ? [r() * 6 - 3] : [];
      gates.push({ name, qubits: qs(1), params });
    } else if (roll < 0.92 || n < 3) {
      const name = pick(TWO);
      gates.push({ name, qubits: qs(2), params: ["cp", "crz"].includes(name) ? [r() * 6 - 3] : [] });
    } else {
      gates.push({ name: "ccx", qubits: qs(3), params: [] });
    }
  }
  return { numQubits: n, gates, measured: Array.from({ length: n }, (_, i) => i) };
}

/** Simulate the ISA output on the physical device and read the classical bits. */
function isaDistribution(isa: ReturnType<typeof transpile>, numPhysical: number) {
  const c: Circuit = { numQubits: numPhysical, gates: isa.ops.map((o) => ({ name: o.name, qubits: o.qubits, params: o.params })), measured: isa.measure.map((m) => m.physical) };
  return distribution(c);
}

function assertSameDist(a: Record<string, number>, b: Record<string, number>, label: string) {
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    assert.ok(Math.abs((a[k] ?? 0) - (b[k] ?? 0)) < 1e-6, `${label}: outcome ${k} differs ${a[k] ?? 0} vs ${b[k] ?? 0}`);
  }
}

const line = (n: number): Edge[] => Array.from({ length: n - 1 }, (_, i) => [i, i + 1] as Edge);
const ring = (n: number): Edge[] => [...line(n), [n - 1, 0]];
// A fragment of IBM heavy-hex: two hexagons sharing an edge, with bridge qubits.
const heavyHex: [number, Edge[]] = [10, [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [4, 6], [5, 7], [6, 9], [7, 8], [8, 9]]];

test("ISA output only uses rz/sx/x/cz on coupled pairs", () => {
  const c = parseQasm(PRESETS.grover.qasm);
  const edges = line(5);
  const isa = transpile(c, 5, edges);
  const coupled = new Set(edges.flatMap(([a, b]) => [`${a},${b}`, `${b},${a}`]));
  for (const op of isa.ops) {
    assert.ok(["rz", "sx", "x", "cz"].includes(op.name), op.name);
    if (op.name === "cz") assert.ok(coupled.has(op.qubits.join(",")), `cz on uncoupled ${op.qubits}`);
  }
  assert.match(isa.qasm, /^OPENQASM 3\.0;/);
  assert.ok(!/\bq\[/.test(isa.qasm), "uses physical $n qubits only");
});

test("presets keep their exact distribution after transpiling (line of 8)", () => {
  for (const [k, p] of Object.entries(PRESETS)) {
    const c = parseQasm(p.qasm);
    const isa = transpile(c, 8, line(8));
    assertSameDist(isaDistribution(isa, 8), distribution(c), k);
  }
});

test("random circuits match the simulator on line, ring and heavy-hex couplings", () => {
  const r = rng(42);
  const maps: [string, number, Edge[]][] = [
    ["line5", 5, line(5)],
    ["ring6", 6, ring(6)],
    ["heavyhex10", heavyHex[0], heavyHex[1]],
  ];
  let total = 0;
  for (const [name, np, edges] of maps) {
    for (let i = 0; i < 40; i++) {
      const n = 2 + Math.floor(r() * Math.min(4, np - 1));
      const c = randomCircuit(n, 6 + Math.floor(r() * 18), r);
      const isa = transpile(c, np, edges);
      assertSameDist(isaDistribution(isa, np), distribution(c), `${name} #${i}`);
      total++;
    }
  }
  assert.equal(total, 120);
});

test("layout prefers low-error qubits", () => {
  const c = parseQasm(PRESETS.bell.qasm);
  const err = [0.5, 0.5, 0.01, 0.01, 0.5];
  const isa = transpile(c, 5, line(5), { qubitError: (q) => err[q] });
  assert.deepEqual([...isa.layout].sort(), [2, 3]);
});

test("samplesToCounts uses clbit 0 as the rightmost bit", () => {
  assert.deepEqual(samplesToCounts(["0x1", "0x1", "0x2"], 2), { "01": 2, "10": 1 });
});
