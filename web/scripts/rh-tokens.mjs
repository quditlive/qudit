// Regenerates shared/tokens/4663.json: every Robinhood Stock Token on Robinhood Chain mainnet.
// Source: the public asset list the Robinhood Chain docs point to (api.robinhood.com/rhj/assets).
// Each entry is kept only if its symbol() and decimals() read on chain match the list.
//   node scripts/rh-tokens.mjs
import { createPublicClient, erc20Abi, getAddress, http } from "viem";
import { writeFileSync } from "node:fs";

const API = "https://api.robinhood.com/rhj/assets";
const RPC = "https://rpc.mainnet.chain.robinhood.com";
const OUT = new URL("../../shared/tokens/4663.json", import.meta.url);

const { assets } = await (await fetch(API, { headers: { accept: "application/json" } })).json();
const rows = assets
  .filter((a) => a.status === "ASSET_STATUS_ACTIVE")
  .flatMap((a) => {
    const d = a.deployments.find((x) => x.chainId === 4663);
    return d ? [{ symbol: a.tokenSymbol, name: a.tokenName.replace(/\s*•\s*Robinhood Token\s*$/, ""), address: getAddress(d.contractAddress), decimals: a.tokenDecimals }] : [];
  });

const client = createPublicClient({
  transport: http(RPC),
  chain: { id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } }, contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } } },
});
const calls = rows.flatMap((r) => [
  { address: r.address, abi: erc20Abi, functionName: "symbol" },
  { address: r.address, abi: erc20Abi, functionName: "decimals" },
]);
const res = [];
for (let i = 0; i < calls.length; i += 100) res.push(...(await client.multicall({ contracts: calls.slice(i, i + 100), allowFailure: true })));

const ok = rows.filter((r, i) => res[2 * i].result === r.symbol && Number(res[2 * i + 1].result) === r.decimals);
for (const r of rows) if (!ok.includes(r)) console.warn(`skipped ${r.symbol} ${r.address}: on-chain symbol/decimals differ`);
ok.sort((a, b) => a.symbol.localeCompare(b.symbol));
writeFileSync(OUT, JSON.stringify({ source: API, checkedAt: new Date().toISOString().slice(0, 10), tokens: ok }, null, 1) + "\n");
console.log(`wrote ${ok.length} of ${rows.length} stock tokens to shared/tokens/4663.json`);
