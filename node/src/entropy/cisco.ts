import { condition, Source, type EntropySource } from "./types.ts";

// Cisco Outshift QRNG. Free evaluation tier: 100,000 bits/day, up to 1,000 numbers per call.
// Checked against the live API on 2026-12-16 (response: {"random_numbers":[{"decimal":"..."}]}).
const URL = "https://api.qrng.outshift.com/api/v1/random_numbers";

export function cisco(apiKey: string): EntropySource {
  return {
    name: "cisco-outshift-qrng",
    async fetch(count) {
      const needBits = count * 512;
      if (needBits > 100_000) throw new Error(`Cisco free tier is 100k bits/day; batch of ${count} needs ${needBits}. Lower BATCH_SIZE.`);
      const blocks = Math.ceil(needBits / 32);
      const raw = new Uint8Array(blocks * 4);
      let filled = 0;
      for (let done = 0; done < blocks; ) {
        const n = Math.min(1000, blocks - done);
        const res = await fetch(URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-id-api-key": apiKey },
          body: JSON.stringify({ encoding: "raw", format: "decimal", bits_per_block: 32, number_of_blocks: n }),
        });
        if (!res.ok) throw new Error(`Cisco QRNG HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const body: any = await res.json();
        const nums: number[] = (body.random_numbers ?? []).map((x: any) => Number(x.decimal ?? x));
        if (nums.length !== n) throw new Error(`Cisco QRNG returned ${nums.length} numbers, expected ${n}`);
        for (const v of nums) {
          raw[filled++] = (v >>> 24) & 255;
          raw[filled++] = (v >>> 16) & 255;
          raw[filled++] = (v >>> 8) & 255;
          raw[filled++] = v & 255;
        }
        done += n;
      }
      return { values: condition(raw, count), source: Source.QRNG, evidence: `cisco-outshift-qrng:${new Date().toISOString()}`, rawBits: needBits };
    },
  };
}
