import fs from "node:fs";
import path from "node:path";
import { keccak256, toBytes, toHex, type Hex } from "viem";
import { parseQasm } from "../../../shared/qsim.ts";
import { transpile, samplesToCounts, type Edge } from "../../../shared/transpile.ts";
import { idealStats, logicalEdges, randomCircuit, xebAudit } from "../../../shared/xeb.ts";
import { toeplitzOutputBits, toeplitzRawBitsNeeded } from "../../../shared/toeplitz.ts";
import { encodeEvidence, packSamples, valuesFromSamples, type XebEvidenceHeader } from "../../../shared/evidence.ts";
import { Source, type EntropySource } from "./types.ts";
import type { IbmClient } from "../ibm/client.ts";

// "ibm-xeb": certified-style entropy from random-circuit sampling on a real IBM QPU.
//  1. Circuit seed = latest block hash (public, fixed before the job). The random circuit (√X/√Y/√W + CZ
//     brickwork) is laid out on the device's best connected low-readout-error region, so no SWAPs are needed.
//  2. Run it on hardware for many shots.
//  3. AUDIT: compute the linear XEB score of the hardware samples against a classical statevector simulation
//     of the same circuit. The simulation is used only for this score; it never produces output bits.
//  4. Extract: the raw sample bits go through a Toeplitz-hash extractor seeded with a block hash taken AFTER
//     the job finished (so the device cannot depend on it). Output length is set by the leftover hash lemma
//     from an estimated min-entropy: minEntropyFactor × (−log2 max p_ideal) / n per raw bit.
//     That estimate assumes the device output is no more peaked than the ideal distribution, discounted by the
//     safety factor; it is an assumption, not a proof.

export type IbmXebConfig = {
  qubits: number; // 12–16 recommended
  depth: number; // CZ cycles
  timeoutMs: number;
  /** Latest block of the chain the batch is committed to. */
  latestBlock: () => Promise<{ hash: Hex; number: bigint }>;
  minEntropyFactor?: number; // default 0.5
  securityBits?: number; // default 64 -> output 2^-64 close to uniform under the min-entropy estimate
  minXeb?: number; // reject a run whose XEB is not above this (default 0.02)
  auditDir?: string; // where to keep samples + transcript for later re-verification
};

export type XebTranscript = {
  backend: string;
  jobId: string;
  seed: Hex; // circuit seed (block hash before the job)
  extractorSeed: Hex; // Toeplitz seed (block hash after the job)
  numQubits: number;
  depth: number;
  shots: number;
  xeb: number;
  idealXeb: number;
  extractor: "toeplitz";
  hMinPerBit: number;
  rawBits: number;
  outBits: number;
  physicalQubits: number[];
  samplesHash: Hex; // keccak256 of the sample list (JSON) kept in the audit file
};

/** Short evidence string for the on-chain proofURI: "ibm-xeb:" + compact JSON of the transcript. */
export function xebEvidence(t: XebTranscript): string {
  return `ibm-xeb:${JSON.stringify({ ...t, xeb: round(t.xeb), idealXeb: round(t.idealXeb), hMinPerBit: round(t.hMinPerBit) })}`;
}
const round = (x: number) => Math.round(x * 1e4) / 1e4;

export { toValues } from "../../../shared/evidence.ts";

/**
 * Plan the circuit for a device: probe the transpiler's layout (best connected low-error region),
 * restrict the coupling graph to it, and generate the seeded random circuit on those edges.
 */
export function planXebCircuit(seed: Hex, numQubits: number, depth: number, dev: { numQubits: number; edges: Edge[]; readoutError: (q: number) => number; usable: (q: number) => boolean }) {
  const opts = { qubitError: dev.readoutError, isUsable: dev.usable };
  const probe = transpile(parseQasm(`qubit[${numQubits}] q;`), dev.numQubits, dev.edges, opts);
  const edges = logicalEdges(probe.layout, dev.edges);
  const qasm = randomCircuit(seed, numQubits, depth, edges);
  const isa = transpile(parseQasm(qasm), dev.numQubits, dev.edges, opts);
  if (isa.swaps !== 0) throw new Error(`random circuit needed ${isa.swaps} SWAPs; layout probe mismatch`);
  return { qasm, isa, edges };
}

/** Per-raw-bit min-entropy estimate used to size the extractor. */
export function minEntropyPerBit(idealMinEntropy: number, numQubits: number, factor: number) {
  return Math.min(1, (factor * idealMinEntropy) / numQubits);
}

export function ibmXebEntropy(client: IbmClient, cfg: IbmXebConfig): EntropySource {
  const factor = cfg.minEntropyFactor ?? 0.5;
  const sec = cfg.securityBits ?? 64;
  const minXeb = cfg.minXeb ?? 0.02;
  return {
    name: "ibm-qpu-xeb",
    async fetch(count) {
      const n = cfg.qubits;
      const seedBlock = await cfg.latestBlock();
      const seed = seedBlock.hash;
      const { name: backend, queue } = await client.pickBackend(n);
      const dev = await client.device(backend);
      const { qasm, isa, edges } = planXebCircuit(seed, n, cfg.depth, dev);
      const stats = idealStats(qasm);
      const h = minEntropyPerBit(stats.idealMinEntropy, n, factor);
      const outBits = count * 256;
      const shots = Math.ceil(toeplitzRawBitsNeeded(outBits, h, sec) / n) + 1; // +1: packSamples drops a partial byte
      if (shots > dev.maxShots) throw new Error(`batch needs ${shots} shots > ${dev.maxShots}; lower BATCH_SIZE`);

      const jobId = await client.submitSampler(backend, isa.qasm, shots);
      console.log(`[ibm-xeb] job ${jobId} on ${backend} (queue ${queue}): ${n} qubits, depth ${cfg.depth}, ${isa.czCount} CZ, ${shots} shots, seed ${seed}`);
      await client.wait(jobId, cfg.timeoutMs);
      const { samples } = await client.samples(jobId);

      const counts = samplesToCounts(samples, n);
      const audit = xebAudit(qasm, counts);
      const raw = packSamples(samples, n);
      const rawBits = raw.length * 8;
      if (toeplitzOutputBits(rawBits, h, sec) < outBits) throw new Error(`only ${rawBits} raw bits from ${samples.length} shots; not enough for ${outBits} output bits`);
      const extractorBlock = await cfg.latestBlock();
      const extractorSeed = extractorBlock.hash;
      const header: XebEvidenceHeader = {
        v: 1,
        kind: "ibm-xeb",
        backend,
        jobId,
        seed,
        seedBlock: seedBlock.number.toString(),
        extractorSeed,
        extractorSeedBlock: extractorBlock.number.toString(),
        numQubits: n,
        depth: cfg.depth,
        edges,
        physicalQubits: isa.layout,
        hMinPerBit: h,
        outBits,
        count,
        shots: samples.length,
      };
      const values = valuesFromSamples(header, samples);

      const transcript: XebTranscript = {
        backend,
        jobId,
        seed,
        extractorSeed,
        numQubits: n,
        depth: cfg.depth,
        shots: samples.length,
        xeb: audit.xeb,
        idealXeb: audit.idealXeb,
        extractor: "toeplitz",
        hMinPerBit: h,
        rawBits,
        outBits,
        physicalQubits: isa.layout,
        samplesHash: keccak256(toBytes(JSON.stringify(samples))),
      };
      if (cfg.auditDir) {
        fs.mkdirSync(cfg.auditDir, { recursive: true });
        fs.writeFileSync(path.join(cfg.auditDir, `${jobId}.json`), JSON.stringify({ transcript, qasm, isaQasm: isa.qasm, samples }, null, 1));
      }
      console.log(`[ibm-xeb] job ${jobId}: XEB ${audit.xeb.toFixed(4)} (ideal device ${audit.idealXeb.toFixed(3)}), ${rawBits} raw bits -> ${outBits} via Toeplitz`);
      if (!(audit.xeb > minXeb)) throw new Error(`IBM job ${jobId}: XEB ${audit.xeb.toFixed(4)} not above ${minXeb}; refusing the batch`);
      // Short pointer in proofURI; the full samples go on chain as evidence bytes in the commit transaction.
      return { values, source: Source.QPU, evidence: `ibm-xeb:${backend}:job/${jobId}`, evidenceData: encodeEvidence(header, samples), rawBits, transcript };
    },
  };
}
