import { defineChain, type Address } from "viem";
import stockList from "@shared/tokens/4663.json";

/** Multicall3, deployed at the usual address on both Robinhood networks (checked with eth_getCode). */
const multicall3 = { address: "0xcA11bde05977b3631167028862bE2a173976CA11" as Address };

// Network facts from docs.robinhood.com/chain (checked 2026-12-16).
export const rhTestnet = defineChain({
  id: 46630,
  name: "Robinhood Chain Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Explorer", url: "https://explorer.testnet.chain.robinhood.com" } },
  contracts: { multicall3 },
  testnet: true,
});

export const rhMainnet = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
  contracts: { multicall3 },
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
export const CHAINS: readonly SupportedChain[] = import.meta.env.DEV ? [rhMainnet, rhTestnet, localDevnet] : [rhMainnet, rhTestnet];

export type KnownToken = { symbol: string; address: Address; decimals: number; name?: string; stock?: boolean; logo?: string; logoDark?: boolean };

/**
 * Known mainnet ERC-20s: USDG and WETH (docs.robinhood.com/chain/contracts), then every Robinhood
 * Stock Token from shared/tokens/4663.json (web/scripts/rh-tokens.mjs, each checked on chain).
 */
export const KNOWN_TOKENS: Record<number, KnownToken[]> = {
  4663: [
    { symbol: "USDG", name: "Global Dollar", address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", decimals: 6 },
    { symbol: "WETH", name: "Wrapped Ether", address: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", decimals: 18 },
    ...stockList.tokens.map((t) => ({ ...t, address: t.address as Address, stock: true })),
  ],
  46630: [],
};

export function explorerAddress(chain: SupportedChain, a: string) {
  return `${chain.blockExplorers.default.url}/address/${a}`;
}
export function explorerTx(chain: SupportedChain, h: string) {
  return `${chain.blockExplorers.default.url}/tx/${h}`;
}
