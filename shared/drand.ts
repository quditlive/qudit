// drand "evmnet" beacon (League of Entropy): round schedule and signature fetch.
// The signature is checked on chain by DrandBeacon; the randomness of a round is sha256(signature).
import { sha256, type Hex } from "viem";

export const EVMNET = {
  chainHash: "04f1e9062b8a81f848fded9c12306733282b2727ecced50032187751166ec8c3",
  publicKey:
    "0x07e1d1d335df83fa98462005690372c643340060d205306a9aa8106b6bd0b3820557ec32c2ad488e4d4f6008f89a346f18492092ccc0d594610de2732c8b808f0095685ae3a85ba243747b1b2f426049010f6b73a0cf1d389351d5aaaa1047f6297d3a4f9749b33eb2d904c9d9ebf17224150ddd7abd7567a9bec6c74480ee0b" as Hex,
  genesisTime: 1727521075,
  period: 3,
  relays: ["https://api.drand.sh", "https://api2.drand.sh", "https://api3.drand.sh"],
} as const;

/** Unix time (seconds) when `round` is published. */
export const roundTime = (round: bigint | number) => EVMNET.genesisTime + (Number(round) - 1) * EVMNET.period;

/** Fetch the signature of a published round from the first relay that answers. */
export async function fetchRound(round: bigint | number, fetchImpl: typeof fetch = fetch): Promise<{ round: number; signature: Hex; value: Hex }> {
  let last: unknown;
  for (const relay of EVMNET.relays) {
    try {
      const res = await fetchImpl(`${relay}/v2/beacons/evmnet/rounds/${round}`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`${relay}: HTTP ${res.status}`);
      const j = (await res.json()) as { round: number; signature: string };
      if (j.round !== Number(round) || !/^[0-9a-f]{128}$/.test(j.signature)) throw new Error(`${relay}: bad round response`);
      const signature = `0x${j.signature}` as Hex;
      return { round: j.round, signature, value: sha256(signature) };
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`drand round ${round} unavailable: ${(last as Error)?.message ?? last}`);
}
