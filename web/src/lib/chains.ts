import { defineChain, type Address } from "viem";

// Network facts from docs.robinhood.com/chain (checked 2026-12-16).
export const rhTestnet = defineChain({
  id: 46630,
  name: "Robinhood Chain Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Explorer", url: "https://explorer.testnet.chain.robinhood.com" } },
  testnet: true,
});

export const rhMainnet = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
});

export const localDevnet = defineChain({
  id: 31337,
  name: "Local devnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } },
  blockExplorers: { default: { name: "none", url: "http://127.0.0.1:8545" } },
  testnet: true,
});

export type SupportedChain = typeof rhTestnet | typeof rhMainnet | typeof localDevnet;
/** The local devnet is only offered by `npm run dev`. */
export const CHAINS: readonly SupportedChain[] = import.meta.env.DEV ? [rhTestnet, rhMainnet, localDevnet] : [rhTestnet, rhMainnet];

/** Known mainnet ERC-20s (addresses from docs.robinhood.com and on-chain checks, 2026-12-16). */
export const KNOWN_TOKENS: Record<number, { symbol: string; address: Address; decimals: number }[]> = {
  4663: [
    { symbol: "USDG", address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", decimals: 6 },
    { symbol: "WETH", address: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", decimals: 18 },
    { symbol: "NVDA", address: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC", decimals: 18 },
    { symbol: "TSLA", address: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d", decimals: 18 },
    { symbol: "SPY", address: "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C", decimals: 18 },
  ],
  46630: [],
};

export function explorerAddress(chain: SupportedChain, a: string) {
  return `${chain.blockExplorers.default.url}/address/${a}`;
}
export function explorerTx(chain: SupportedChain, h: string) {
  return `${chain.blockExplorers.default.url}/tx/${h}`;
}
