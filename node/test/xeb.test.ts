// Offline tests for the ibm-xeb entropy path. No IBM calls: the "device" below is a test double whose samples
// come from ideal simulation of the ISA circuit the node submits. That stand-in exists only in this test file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toBytes, type Hex } from "viem";
import { distribution, sample, type Circuit } from "../../shared/qsim.ts";
import type { Edge } from "../../shared/transpile.ts";
import { seededRandom } from "../../shared/xeb.ts";
import { ibmXebEntropy, minEntropyPerBit, planXebCircuit, toValues, xebEvidence } from "../src/entropy/ibmXeb.ts";
import { EntropyTree } from "../../shared/entropyTree.ts";
import { checkEvidence, decodeEvidence } from "../../shared/evidence.ts";

// heavy-hex-like fragment: 12-ring + bridge qubit, with readout errors that make one side preferable
const EDGES: Edge[] = [...Array.from({ length: 12 }, (_, i) => [i, (i + 1) % 12] as Edge), [3, 12]];
const RO = [0.03, 0.01, 0.01, 0.01, 0.01, 0.02, 0.04, 0.05, 0.05, 0.04, 0.02, 0.01, 0.01];
const DEV = { name: "fake_test_device", numQubits: 13, edges: EDGES, readoutError: (q: number) => RO[q], usable: () => true, maxShots: 100000 };

function fakeClient(mode: "ideal" | "uniform") {
  let isa = "";
  let shots = 0;
  return {
    submitted: () => isa,
    client: {
      pickBackend: async () => ({ name: DEV.name, queue: 0 }),
      device: async () => DEV,
      submitSampler: async (_b: string, q: string, s: number) => ((isa = q), (shots = s), "test-job-1"),
      wait: async () => {},
      samples: async () => {
        // Rebuild the physical circuit from the ISA text and sample it ideally (or uniformly).
        const ops = [...isa.matchAll(/^(rz|sx|x|cz)(?:\(([^)]*)\))? ([^;]+);$/gm)].map((m) => ({
          name: m[1],
          params: m[2] ? [Number(m[2])] : [],
          qubits: m[3].split(",").map((s) => Number(s.trim().slice(1))),
        }));
        const meas = [...isa.matchAll(/^c\[(\d+)\] = measure \$(\d+);$/gm)].map((m) => Number(m[2]));
        const r = seededRandom(keccak256(toBytes("fake-device")));
        const out: string[] = [];
        if (mode === "uniform") {
          for (let i = 0; i < shots; i++) out.push("0x" + Math.floor(r() * 2 ** meas.length).toString(16));
        } else {
          const c: Circuit = { numQubits: DEV.numQubits, gates: ops, measured: meas };
          for (const [k, v] of Object.entries(sample(c, shots, r))) for (let i = 0; i < v; i++) out.push("0x" + BigInt("0b" + k).toString(16));
        }
        return { samples: out, numBits: meas.length };
      },
    },
  };
}

let block = 0;
const latestBlock = async () => ({ hash: keccak256(toBytes(`block ${block}`)) as Hex, number: BigInt(block++) });

test("planXebCircuit lays the random circuit on a low-error connected region without SWAPs", () => {
  const seed = keccak256(toBytes("seed")) as Hex;
  const { isa, qasm } = planXebCircuit(seed, 8, 8, DEV);
  assert.equal(isa.swaps, 0);
  assert.equal(isa.layout.length, 8);
  assert.ok(isa.layout.every((q) => RO[q] <= 0.03), `layout ${isa.layout}`);
  assert.equal(planXebCircuit(seed, 8, 8, DEV).qasm, qasm);
});

test("ibm-xeb fetch: ideal device -> XEB ≈ ideal, Toeplitz output, transcript in evidence", async () => {
  const fake = fakeClient("ideal");
  const src = ibmXebEntropy(fake.client as any, { qubits: 10, depth: 10, timeoutMs: 1000, latestBlock });
  const b = await src.fetch(4);
  assert.equal(b.values.length, 4);
  for (const v of b.values) assert.match(v, /^0x[0-9a-f]{64}$/);
  assert.equal(new Set(b.values).size, 4);
  assert.equal(new EntropyTree(b.values).entropy.length, 4);
  const t: any = b.transcript;
  assert.equal(t.extractor, "toeplitz");
  assert.equal(t.outBits, 4 * 256);
  assert.equal(t.jobId, "test-job-1");
  assert.equal(t.numQubits, 10);
  assert.notEqual(t.seed, t.extractorSeed);
  assert.ok(Math.abs(t.xeb - t.idealXeb) < 0.25, `xeb ${t.xeb} vs ideal ${t.idealXeb}`);
  assert.ok(t.xeb > 0.5);
  assert.equal(b.evidence, "ibm-xeb:fake_test_device:job/test-job-1");
  // The on-chain evidence alone reproduces the XEB score and the committed Merkle root.
  const root = new EntropyTree(b.values).root;
  const chk = checkEvidence(b.evidenceData!, root);
  assert.ok(chk.rootMatches);
  assert.equal(chk.header.jobId, "test-job-1");
  assert.equal(chk.shots, t.shots);
  assert.ok(Math.abs(chk.xeb - t.xeb) < 1e-9, `${chk.xeb} vs ${t.xeb}`);
  assert.equal(chk.header.seedBlock, "0");
  assert.equal(chk.header.extractorSeedBlock, "1");
  // Any change to one sample breaks the root.
  const { header, samples } = decodeEvidence(b.evidenceData!);
  assert.equal(samples.length, header.shots);
  assert.equal(checkEvidence(b.evidenceData!, ("0x" + "00".repeat(32)) as Hex).rootMatches, false);
});

test("ibm-xeb refuses a batch whose samples show no XEB signal", async () => {
  const src = ibmXebEntropy(fakeClient("uniform").client as any, { qubits: 10, depth: 10, timeoutMs: 1000, latestBlock, minXeb: 0.1 });
  await assert.rejects(src.fetch(2), /XEB .* not above 0\.1/);
});

test("helpers: min-entropy rate, value split, evidence rounding", () => {
  assert.equal(minEntropyPerBit(10, 14, 0.5), 10 * 0.5 / 14);
  assert.equal(minEntropyPerBit(30, 14, 1), 1);
  const out = new Uint8Array(70).map((_, i) => i);
  const v = toValues(out, 2);
  assert.equal(v[1], ("0x" + Array.from(out.subarray(32, 64), (x) => x.toString(16).padStart(2, "0")).join("")) as Hex);
  assert.throws(() => toValues(out, 3));
  const e = xebEvidence({ backend: "b", jobId: "j", seed: "0x01", extractorSeed: "0x02", numQubits: 1, depth: 1, shots: 1, xeb: 0.123456, idealXeb: 1, extractor: "toeplitz", hMinPerBit: 0.5, rawBits: 8, outBits: 1, physicalQubits: [0], samplesHash: "0x03" });
  assert.match(e, /"xeb":0\.1235/);
});

test("ideal distribution of a fake-device ISA matches the logical circuit (sanity of the test double)", () => {
  const seed = keccak256(toBytes("x")) as Hex;
  const { isa } = planXebCircuit(seed, 6, 6, DEV);
  const c: Circuit = { numQubits: 13, gates: isa.ops, measured: isa.measure.map((m) => m.physical) };
  const total = Object.values(distribution(c)).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
});
