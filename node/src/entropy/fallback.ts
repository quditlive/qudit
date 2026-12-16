import type { EntropySource } from "./types.ts";

/** Try each source in order; the first that delivers wins. Every source here is quantum hardware. */
export function firstOf(sources: EntropySource[]): EntropySource {
  if (sources.length === 0) throw new Error("no entropy source configured");
  if (sources.length === 1) return sources[0];
  return {
    name: sources.map((s) => s.name).join(" > "),
    async fetch(count) {
      const errors: string[] = [];
      for (const s of sources) {
        try {
          return await s.fetch(count);
        } catch (e: any) {
          errors.push(`${s.name}: ${e.message}`);
          console.error(`[entropy] ${s.name} failed, trying next: ${e.message}`);
        }
      }
      throw new Error(`all entropy sources failed — ${errors.join(" | ")}`);
    },
  };
}
