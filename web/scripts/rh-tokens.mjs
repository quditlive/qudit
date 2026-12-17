// Regenerates shared/tokens/4663.json: every Robinhood Stock Token on Robinhood Chain mainnet.
// Source: the public asset list the Robinhood Chain docs point to (api.robinhood.com/rhj/assets).
// Each entry is kept only if its symbol() and decimals() read on chain match the list.
//   node scripts/rh-tokens.mjs
import { createPublicClient, erc20Abi, getAddress, http } from "viem";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { PNG } from "pngjs";

const API = "https://api.robinhood.com/rhj/assets";
const RPC = "https://rpc.mainnet.chain.robinhood.com";
const OUT = new URL("../../shared/tokens/4663.json", import.meta.url);
const LOGOS = new URL("../public/tokens/", import.meta.url);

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
// Logos: Robinhood's own logoUrl is one generic Robinhood mark for every token, so company logos
// come from Financial Modeling Prep's free ticker image endpoint and are served from our own site.
// Every logo was checked by eye against the token name (2026-12-17); SKIP lists the ones that did not fit.
// Logos drawn in white on transparency get logoDark so the app puts them on a dark tile.
const LOGO_API = (s) => `https://financialmodelingprep.com/image-stock/${s}.png`;
const SKIP = new Set(["TSEM"]); // a photo of a building, not a logo
rmSync(LOGOS, { recursive: true, force: true });
mkdirSync(LOGOS, { recursive: true });
let logos = 0;
for (let i = 0; i < ok.length; i += 12)
  await Promise.all(ok.slice(i, i + 12).map(async (r) => {
    if (SKIP.has(r.symbol)) return;
    try {
      const res = await fetch(LOGO_API(r.symbol));
      if (!res.ok) return;
      const buf = Buffer.from(await res.arrayBuffer());
      const png = PNG.sync.read(buf);
      let n = 0, lum = 0, clear = 0;
      for (let j = 0; j < png.data.length; j += 4) {
        if (png.data[j + 3] < 40) { clear++; continue; }
        n++;
        lum += (0.2126 * png.data[j] + 0.7152 * png.data[j + 1] + 0.0722 * png.data[j + 2]) / 255;
      }
      const file = r.symbol.toLowerCase() + ".png";
      writeFileSync(new URL(file, LOGOS), buf);
      r.logo = "/tokens/" + file;
      if (n && lum / n > 0.85 && clear / (png.width * png.height) > 0.1) r.logoDark = true;
      logos++;
    } catch {}
  }));
ok.sort((a, b) => a.symbol.localeCompare(b.symbol));
writeFileSync(OUT, JSON.stringify({ source: API, checkedAt: new Date().toISOString().slice(0, 10), tokens: ok }, null, 1) + "\n");
console.log(`wrote ${ok.length} of ${rows.length} stock tokens to shared/tokens/4663.json, ${logos} logos to public/tokens/`);
