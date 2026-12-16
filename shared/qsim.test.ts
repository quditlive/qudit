import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQasm, distribution, sample, toQasm3, PRESETS } from "./qsim.ts";

const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

test("bell pair gives 00/11 at 50% each", () => {
  const d = distribution(parseQasm(PRESETS.bell.qasm));
  assert.deepEqual(Object.keys(d).sort(), ["00", "11"]);
  assert.ok(close(d["00"], 0.5) && close(d["11"], 0.5));
});

test("ghz gives all-zeros / all-ones", () => {
  const d = distribution(parseQasm(PRESETS.ghz.qasm));
  assert.deepEqual(Object.keys(d).sort(), ["00000", "11111"]);
});

test("qrng preset is uniform over 256 outcomes", () => {
  const d = distribution(parseQasm(PRESETS.qrng.qasm));
  assert.equal(Object.keys(d).length, 256);
  for (const p of Object.values(d)) assert.ok(close(p, 1 / 256));
});

test("grover amplifies 101 above 90%", () => {
  const d = distribution(parseQasm(PRESETS.grover.qasm));
  assert.ok(d["101"] > 0.9, `got ${d["101"]}`);
});

test("bit order matches Qiskit (qubit 0 is rightmost)", () => {
  const d = distribution(parseQasm("OPENQASM 2.0;\nqreg q[3];\ncreg c[3];\nx q[0];\nmeasure q -> c;"));
  assert.deepEqual(d, { "001": 1 });
});

test("rotations: rx(pi) == x, ry(pi/2) gives 50/50, u gate parses", () => {
  assert.ok(close(distribution(parseQasm("qubit[1] q; rx(pi) q[0];"))["1"], 1));
  const d = distribution(parseQasm("qubit[1] q; ry(pi/2) q[0];"));
  assert.ok(close(d["0"], 0.5));
  assert.ok(close(distribution(parseQasm("qubit[1] q; u(pi, 0, pi) q[0];"))["1"], 1));
});

test("sampling sums to shots; canonical qasm round-trips", () => {
  const c = parseQasm(PRESETS.bell.qasm);
  const counts = sample(c, 1000);
  assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 1000);
  assert.deepEqual(distribution(parseQasm(toQasm3(c))), distribution(c));
});

test("rejects bad input", () => {
  assert.throws(() => parseQasm("qubit[2] q; foo q[0];"), /unsupported gate/);
  assert.throws(() => parseQasm("qubit[2] q; h q[5];"), /out of range/);
  assert.throws(() => parseQasm("qubit[1] q; rx(alert(1)) q[0];"));
  assert.throws(() => parseQasm("qubit[1] q; rx(window) q[0];"), /unsupported parameter/);
  assert.throws(() => parseQasm("qubit[30] q;"), /1 to 20/);
});
