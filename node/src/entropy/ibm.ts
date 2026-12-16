import { condition, Source, type EntropySource } from "./types.ts";
import type { IbmClient } from "../ibm/client.ts";

// IBM Quantum (Sampler primitive on a real QPU).
// Puts the lowest-readout-error physical qubits in |+> with native gates (H = RZ(π/2)·SX·RZ(π/2)),
// measures them for many shots, and conditions the raw bits with keccak256 (64 raw bytes -> 32).
// Evidence published on chain: "ibm:<backend>:job/<id>", which anyone with an IBM account can look up.

export type IbmEntropyConfig = { qubits: number; timeoutMs: number };

/** ISA circuit: |+> on each listed physical qubit, c[i] = measure of physicals[i]. */
export function hadamardCircuit(physicals: number[]): string {
  const lines = ["OPENQASM 3.0;", 'include "stdgates.inc";', `bit[${physicals.length}] c;`];
  for (const q of physicals) lines.push(`rz(pi/2) $${q};`, `sx $${q};`, `rz(pi/2) $${q};`);
  physicals.forEach((q, i) => lines.push(`c[${i}] = measure $${q};`));
  return lines.join("\n");
}

/** Pack per-shot samples (hex strings of n bits, bit i = c[i]) into a byte stream. */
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

export function ibmEntropy(client: IbmClient, cfg: IbmEntropyConfig): EntropySource {
  return {
    name: "ibm-qpu",
    async fetch(count) {
      const { name: backend, queue } = await client.pickBackend(cfg.qubits);
      const dev = await client.device(backend);
      const physicals = Array.from({ length: dev.numQubits }, (_, q) => q)
        .filter(dev.usable)
        .sort((a, b) => dev.readoutError(a) - dev.readoutError(b))
        .slice(0, cfg.qubits)
        .sort((a, b) => a - b);
      const n = physicals.length;
      const shots = Math.ceil((count * 512) / n);
      if (shots > dev.maxShots) throw new Error(`batch needs ${shots} shots > ${dev.maxShots}; lower BATCH_SIZE`);
      const jobId = await client.submitSampler(backend, hadamardCircuit(physicals), shots);
      console.log(`[ibm] entropy job ${jobId} on ${backend} (queue ${queue}): ${n} qubits × ${shots} shots`);
      await client.wait(jobId, cfg.timeoutMs);
      const { samples } = await client.samples(jobId);
      const raw = packSamples(samples, n);
      return { values: condition(raw, count), source: Source.QPU, evidence: `ibm:${backend}:job/${jobId}`, rawBits: samples.length * n };
    },
  };
}
