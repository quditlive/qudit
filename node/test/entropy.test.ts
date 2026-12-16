import { test } from "node:test";
import assert from "node:assert/strict";
import { hadamardCircuit, packSamples } from "../src/entropy/ibm.ts";
import { condition } from "../src/entropy/types.ts";
import { firstOf } from "../src/entropy/fallback.ts";
import { EntropyTree } from "../../shared/entropyTree.ts";
import { parseQasm, distribution } from "../../shared/qsim.ts";

test("IBM ISA circuit is |+> on every listed qubit (checked in qsim, $n -> q[n])", () => {
  const isa = hadamardCircuit([0, 1, 2, 3]);
  const asLogical = "qubit[4] q;\n" + isa.replace(/^OPENQASM.*$|^include.*$|^bit.*$/gm, "").replace(/\$(\d+)/g, "q[$1]").replace(/c\[(\d+)\] = measure (q\[\d+\]);/g, "c[$1] = measure $2;");
  const d = distribution(parseQasm(asLogical));
  assert.equal(Object.keys(d).length, 16);
  for (const p of Object.values(d)) assert.ok(Math.abs(p - 1 / 16) < 1e-9);
});

test("packSamples keeps every bit", () => {
  const bytes = packSamples(["0xff", "0x00", "0x0f", "0xf0"], 8);
  assert.deepEqual([...bytes], [0xff, 0x00, 0xf0, 0x0f]); // bit order: LSB first per shot, packed MSB-first
});

test("condition: 64 raw bytes -> one 32-byte value, deterministic", () => {
  const raw = new Uint8Array(128).map((_, i) => i);
  const a = condition(raw, 2);
  assert.equal(a.length, 2);
  assert.match(a[0], /^0x[0-9a-f]{64}$/);
  assert.deepEqual(a, condition(raw, 2));
  assert.throws(() => condition(raw, 3));
});

test("hadamardCircuit measures the chosen physical qubits into c[0..n)", () => {
  const isa = hadamardCircuit([7, 3, 150]);
  assert.match(isa, /bit\[3\] c;/);
  assert.match(isa, /c\[0\] = measure \$7;/);
  assert.match(isa, /c\[2\] = measure \$150;/);
});

test("firstOf falls back to the next hardware source, and reports every failure", async () => {
  const bad = { name: "a", fetch: async () => { throw new Error("queue too long"); } };
  const good = { name: "b", fetch: async (n: number) => ({ values: condition(new Uint8Array(n * 64), n), source: 1 as const, evidence: "b", rawBits: n * 512 }) };
  const b = await firstOf([bad, good]).fetch(3);
  assert.equal(b.evidence, "b");
  assert.equal(new EntropyTree(b.values).entropy.length, 3);
  await assert.rejects(firstOf([bad, bad]).fetch(1), /all entropy sources failed.*queue too long/);
});
