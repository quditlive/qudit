import { concat, keccak256, toHex, type Hex } from "viem";

/** Matches QuantumRandomOracle.Source */
export const Source = { QPU: 0, QRNG: 1 } as const;
export type SourceId = (typeof Source)[keyof typeof Source];

export type EntropyBatch = {
  values: Hex[]; // 32-byte values, one per slot
  source: SourceId;
  evidence: string; // published as the batch proofURI, e.g. "ibm:ibm_kingston:job/<id>"
  rawBits: number; // raw bits consumed
  transcript?: Record<string, unknown>; // source-specific audit record (e.g. ibm-xeb)
  evidenceData?: Hex; // full evidence published on chain with the commit (ibm-xeb: samples + seeds, see shared/evidence.ts)
};

export interface EntropySource {
  name: string;
  fetch(count: number): Promise<EntropyBatch>;
}

/**
 * Randomness extraction: hardware bits are slightly biased, so each 32-byte output value
 * is keccak256 of 64 raw bytes (2:1 compression). Labelled so the evidence can be rechecked.
 */
export function condition(raw: Uint8Array, count: number): Hex[] {
  if (raw.length < count * 64) throw new Error(`need ${count * 64} raw bytes, got ${raw.length}`);
  const out: Hex[] = [];
  for (let i = 0; i < count; i++) out.push(keccak256(concat([toHex(raw.subarray(i * 64, i * 64 + 64))])));
  return out;
}
