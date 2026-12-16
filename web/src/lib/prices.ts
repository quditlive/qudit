// Price history for Robinhood stock tokens from Chainlink Data Feeds on Robinhood Chain (4663).
// Addresses from Chainlink's reference data directory (feeds-robinhood-mainnet.json) and checked
// on chain on 2026-12-16: description(), decimals() = 8, latestRoundData(), getRoundData().
//
// Equity feeds report a total-return value (price × the token's uiMultiplier) and update on a
// 0.5% deviation or a 24h heartbeat during US market hours, so rounds are unevenly spaced. We
// resample to one close per UTC day before computing returns.
import type { Address, PublicClient } from "viem";

export const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

export const FEEDS: { symbol: string; feed: Address }[] = [
  { symbol: "TSLA", feed: "0x4A1166a659A55625345e9515b32adECea5547C38" },
  { symbol: "NVDA", feed: "0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15" },
  { symbol: "AAPL", feed: "0x6B22A786bAa607d76728168703a39Ea9C99f2cD0" },
  { symbol: "MSFT", feed: "0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E" },
  { symbol: "AMZN", feed: "0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C" },
  { symbol: "GOOGL", feed: "0xF6f373a037c30F0e5010d854385cA89185AE638b" },
  { symbol: "META", feed: "0x7C38C00C30BEe9378381E7B6135d7283356D71b1" },
  { symbol: "SPY", feed: "0x319724394D3A0e3669269846abE664Cd621f9f6A" },
  { symbol: "QQQ", feed: "0x80901d846d5D7B030F26B480776EE3b29374C2ae" },
  { symbol: "ETH", feed: "0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9" },
];

const AGG_ABI = [
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
  {
    type: "function",
    name: "getRoundData",
    stateMutability: "view",
    inputs: [{ name: "roundId", type: "uint80" }],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
] as const;

export type Point = { t: number; price: number };

/** Rounds of one feed back to `sinceUnix` (at most `maxRounds`), oldest first. 8 decimals. */
export async function feedHistory(client: PublicClient, feed: Address, sinceUnix: number, maxRounds = 800): Promise<Point[]> {
  const latest = await client.readContract({ address: feed, abi: AGG_ABI, functionName: "latestRoundData" });
  const roundId = latest[0];
  const phase = roundId >> 64n;
  let agg = roundId & ((1n << 64n) - 1n);
  const out: Point[] = [{ t: Number(latest[3]), price: Number(latest[1]) / 1e8 }];
  while (agg > 1n && out.length < maxRounds && out[out.length - 1].t > sinceUnix) {
    const ids: bigint[] = [];
    for (let k = 0; k < 100 && agg > 1n; k++) ids.push((phase << 64n) | --agg);
    const res = await client.multicall({
      multicallAddress: MULTICALL3,
      allowFailure: true,
      contracts: ids.map((id) => ({ address: feed, abi: AGG_ABI, functionName: "getRoundData", args: [id] }) as const),
    });
    for (const r of res) if (r.status === "success" && r.result[3] > 0n) out.push({ t: Number(r.result[3]), price: Number(r.result[1]) / 1e8 });
  }
  return out.filter((p) => p.price > 0).sort((a, b) => a.t - b.t);
}

/** Last observed price at the end of each UTC day in [start, end], carrying forward. */
export function dailyCloses(points: Point[], startDay: number, endDay: number): number[] {
  const closes: number[] = [];
  let i = 0;
  let last = NaN;
  for (let d = startDay; d <= endDay; d++) {
    const cutoff = (d + 1) * 86400;
    while (i < points.length && points[i].t < cutoff) last = points[i++].price;
    closes.push(last);
  }
  return closes;
}

export type Stats = {
  symbols: string[];
  days: number;
  /** Mean daily log return per asset. */
  mean: number[];
  /** Covariance of daily log returns. */
  cov: number[][];
  last: number[];
  updatedAt: number[];
};

/**
 * Daily log-return statistics over the last `days` days for the chosen symbols. Days before an
 * asset's first observation are dropped for every asset so all series align.
 */
export async function returnStats(client: PublicClient, symbols: string[], days = 30): Promise<Stats> {
  const now = Math.floor(Date.now() / 1000);
  const since = now - days * 86400;
  const series = await Promise.all(
    symbols.map((s) => {
      const f = FEEDS.find((x) => x.symbol === s);
      if (!f) throw new Error(`no feed for ${s}`);
      return feedHistory(client, f.feed, since);
    }),
  );
  const endDay = Math.floor(now / 86400);
  const startDay = endDay - days;
  const closes = series.map((p) => dailyCloses(p, startDay, endDay));
  const first = Math.max(...closes.map((c) => c.findIndex((x) => Number.isFinite(x))));
  if (first < 0 || closes[0].length - first < 6) throw new Error("not enough price history in this window");
  const rets = closes.map((c) => {
    const r: number[] = [];
    for (let k = first + 1; k < c.length; k++) r.push(Math.log(c[k] / c[k - 1]));
    return r;
  });
  const m = rets[0].length;
  const mean = rets.map((r) => r.reduce((a, b) => a + b, 0) / m);
  const cov = rets.map((ri, i) => rets.map((rj, j) => ri.reduce((a, x, k) => a + (x - mean[i]) * (rj[k] - mean[j]), 0) / (m - 1)));
  return {
    symbols,
    days: m,
    mean,
    cov,
    last: series.map((p) => p[p.length - 1].price),
    updatedAt: series.map((p) => p[p.length - 1].t),
  };
}
