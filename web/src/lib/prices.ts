// Price history for Robinhood stock tokens from Chainlink Data Feeds on Robinhood Chain (4663).
// Addresses from Chainlink's reference data directory (feeds-robinhood-mainnet.json).
//
// Equity feeds report a total-return value (price × the token's uiMultiplier) and update on a
// 0.5% deviation or a 24h heartbeat during US market hours, so rounds are unevenly spaced. We
// resample to one close per UTC day before computing returns.
import type { Address, PublicClient } from "viem";

export const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

/** Every standard (market-hours) equity and ETF feed on Robinhood Chain, plus ETH. Each checked on chain on 2026-12-17:
 * description(), decimals() = 8 and a recent latestRoundData(). The 24/7 variants are left out. */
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
  { symbol: "AMD", feed: "0x943A29E7ae51A4798823ca9eEd2ed533B2A22C72" },
  { symbol: "ASML", feed: "0xB4106147E8cce40b7d46124090d373A71b70f87D" },
  { symbol: "BABA", feed: "0x62Cc8F9b5f56a33c9C8A60c8B92779f523c4E984" },
  { symbol: "CLSK", feed: "0x810c12D3a554Bc47fd39597Fe3b3AAC4941F50eF" },
  { symbol: "COIN", feed: "0xA3a468A452940B7D6b69991207B508c609a98Ef2" },
  { symbol: "CRCL", feed: "0x6652eDf64bA3731C4F2D3ce821A0Fb1f1f6b482a" },
  { symbol: "CRWV", feed: "0xe1b3aABCAFAd1c94708dc1367dcfF8Aa4407487C" },
  { symbol: "DELL", feed: "0x1C6c8cADBe02E19129c39dDB92281cE4c0bf206b" },
  { symbol: "EWY", feed: "0xEFdf54610B62A7753Ec30bDc380847c12D32e1D1" },
  { symbol: "GLD", feed: "0x470A51258068043bd43dC0a56245625C9fE86eB0" },
  { symbol: "GME", feed: "0x27C71df6A64fB476468EdF256CF72c038baB5B67" },
  { symbol: "INTC", feed: "0x3f390C5C24628Ac7C489515402235FeAD71D1913" },
  { symbol: "IONQ", feed: "0x22EfeC4919baf55F360E0EDee4AbEB26DE4971eb" },
  { symbol: "MSTR", feed: "0x396118bdFB181e6240E74D243F266B061c0edc3D" },
  { symbol: "MU", feed: "0x425EEFdCf05ed6526C3cE61Af99429A228a6d596" },
  { symbol: "NBIS", feed: "0xE1D87B116Ba0fe898998f1D140339D1fA1E09705" },
  { symbol: "ORCL", feed: "0x0e6a64a2B58A6693a531E6c555f3A5d042eEA844" },
  { symbol: "PLTR", feed: "0x820ABedFF239034956B7A9d2F0a331f9F075eB4c" },
  { symbol: "RGTI", feed: "0x2A045cF1C49c61c166C036d2f06FA2D2d984f765" },
  { symbol: "RKLB", feed: "0x045477BF65Aef6f4F2386ad0164579e48381CC74" },
  { symbol: "SGOV", feed: "0xa0DF4ee0fFf975306345875E3548Fcc519577A11" },
  { symbol: "SLV", feed: "0x209b73908e92Ae021826eD79609845451Ecba2ce" },
  { symbol: "SNDK", feed: "0xfb133Fa4B7b385802B693a293606682Df47109A3" },
  { symbol: "SPCX", feed: "0xB265810950ba6c5C0Ff821c9963014a56fD8Bffb" },
  { symbol: "TSM", feed: "0x874cF94aa8eC88Fd9560094dD065f2fB3E41Fc2F" },
  { symbol: "USAR", feed: "0xA994d3684e8400A6c8078226925779FdeE682DD9" },
  { symbol: "USO", feed: "0x75a9c76Ef439e2C7c2E5a34Ab105EcFe3766431c" },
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
