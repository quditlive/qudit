// On-chain evidence for an "ibm-xeb" entropy batch, and the check anyone can run against it.
//
// A provider publishes, in the same transaction that commits a batch's Merkle root:
//   - the public circuit seed (a block hash taken before the job) and the device edges the circuit used,
//   - every measured sample from the IBM job,
//   - the Toeplitz extractor seed (a block hash taken after the job) and the output size.
// From that alone a verifier regenerates the circuit, recomputes the linear XEB score against a classical
// simulation, re-runs the extractor, rebuilds the Merkle tree and compares it with the committed root.
//
// What this proves: the committed values are exactly the extractor output of the published samples, and those
// samples score as a quantum device would on a circuit fixed by a block hash the provider could not choose.
// What it does not prove: that the samples came from IBM rather than a classical simulator. At 12–16 qubits
// a laptop can simulate the circuit, so the XEB score is evidence of correct sampling, not of quantum origin.
import { bytesToHex, decodeAbiParameters, encodeAbiParameters, hexToBytes, type Hex } from "viem";
import { randomCircuit, xebAudit, type Edge } from "./xeb.ts";
import { extract } from "./toeplitz.ts";
import { EntropyTree } from "./entropyTree.ts";

export type XebEvidenceHeader = {
  v: 1;
  kind: "ibm-xeb";
  backend: string;
  jobId: string;
  seed: Hex;
  seedBlock: string; // decimal block number whose hash is `seed`
  extractorSeed: Hex;
  extractorSeedBlock: string;
  numQubits: number;
  depth: number;
  edges: Edge[]; // logical coupling edges the random circuit was drawn on
  physicalQubits: number[];
  hMinPerBit: number;
  outBits: number;
  count: number; // entropy values in the batch
  shots: number;
};

const ABI = [{ type: "string" }, { type: "bytes" }] as const;

/** abi.encode(string headerJson, bytes samples) with each sample as ceil(n/8) big-endian bytes. */
export function encodeEvidence(header: XebEvidenceHeader, samples: string[]): Hex {
  if (samples.length !== header.shots) throw new Error("shots does not match the sample count");
  const w = Math.ceil(header.numQubits / 8);
  const out = new Uint8Array(samples.length * w);
  samples.forEach((s, i) => {
    let v = BigInt(s);
    if (v >> BigInt(header.numQubits)) throw new Error(`sample ${s} wider than ${header.numQubits} bits`);
    for (let k = w - 1; k >= 0; k--) {
      out[i * w + k] = Number(v & 0xffn);
      v >>= 8n;
    }
  });
  return encodeAbiParameters(ABI, [JSON.stringify(header), bytesToHex(out)]);
}

export function decodeEvidence(data: Hex): { header: XebEvidenceHeader; samples: string[] } {
  const [json, packed] = decodeAbiParameters(ABI, data);
  const header = JSON.parse(json) as XebEvidenceHeader;
  if (header.v !== 1 || header.kind !== "ibm-xeb") throw new Error(`unknown evidence ${header.kind} v${header.v}`);
  const bytes = hexToBytes(packed);
  const w = Math.ceil(header.numQubits / 8);
  if (bytes.length !== header.shots * w) throw new Error("sample bytes do not match shots");
  const samples: string[] = [];
  for (let i = 0; i < header.shots; i++) {
    let v = 0n;
    for (let k = 0; k < w; k++) v = (v << 8n) | BigInt(bytes[i * w + k]);
    samples.push("0x" + v.toString(16));
  }
  return { header, samples };
}

/** Raw bits for the extractor: each sample's n bits, qubit 0 first, packed MSB-first; a partial last byte is dropped. */
export function packSamples(samples: string[], n: number): Uint8Array {
  const bits: number[] = [];
  for (const s of samples) {
    const v = BigInt(s);
    for (let i = 0; i < n; i++) bits.push(Number((v >> BigInt(i)) & 1n));
  }
  const out = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < out.length; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k];
    out[i] = b;
  }
  return out;
}

export function samplesToCounts(samples: string[], n: number): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const s of samples) {
    const k = BigInt(s).toString(2).padStart(n, "0");
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

/** Split extractor output into 32-byte values. */
export function toValues(out: Uint8Array, count: number): Hex[] {
  if (out.length < count * 32) throw new Error(`need ${count * 32} extracted bytes, got ${out.length}`);
  return Array.from({ length: count }, (_, i) => bytesToHex(out.subarray(i * 32, i * 32 + 32)));
}

/** Values committed for a batch: Toeplitz extraction of the packed samples. */
export function valuesFromSamples(header: XebEvidenceHeader, samples: string[]): Hex[] {
  return toValues(extract(packSamples(samples, header.numQubits), header.outBits, header.extractorSeed), header.count);
}

export type EvidenceCheck = {
  rootMatches: boolean;
  xeb: number;
  idealXeb: number;
  shots: number;
  root: Hex;
  values: Hex[];
  qasm: string;
};

/** Recompute everything from the evidence and compare with the committed Merkle root. */
export function checkEvidence(data: Hex, committedRoot: Hex): EvidenceCheck & { header: XebEvidenceHeader } {
  const { header, samples } = decodeEvidence(data);
  const qasm = randomCircuit(header.seed, header.numQubits, header.depth, header.edges);
  const audit = xebAudit(qasm, samplesToCounts(samples, header.numQubits));
  const values = valuesFromSamples(header, samples);
  const root = new EntropyTree(values).root;
  return {
    header,
    rootMatches: root.toLowerCase() === committedRoot.toLowerCase(),
    xeb: audit.xeb,
    idealXeb: audit.idealXeb,
    shots: audit.shots,
    root,
    values,
    qasm,
  };
}
