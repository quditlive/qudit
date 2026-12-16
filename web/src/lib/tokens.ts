import { erc20Abi, formatUnits, parseUnits, zeroAddress, type Address, type PublicClient } from "viem";
import { KNOWN_TOKENS } from "./chains";

/** `hasDecimals` is false when decimals() could not be read (an NFT, or not a token at all). */
export type TokenMeta = { address: Address; symbol: string; decimals: number; known: boolean; hasDecimals: boolean };

export const ETH_META: TokenMeta = { address: zeroAddress, symbol: "ETH", decimals: 18, known: true, hasDecimals: true };

const cache = new Map<string, Promise<TokenMeta>>();

/** Symbol and decimals of a token, from KNOWN_TOKENS or two individual reads, cached per chain. */
export function tokenMeta(client: PublicClient, chainId: number, token: Address): Promise<TokenMeta> {
  if (token === zeroAddress) return Promise.resolve(ETH_META);
  const known = (KNOWN_TOKENS[chainId] ?? []).find((t) => t.address.toLowerCase() === token.toLowerCase());
  if (known) return Promise.resolve({ ...known, known: true, hasDecimals: true });
  const key = `${chainId}:${token.toLowerCase()}`;
  let p = cache.get(key);
  if (!p) {
    p = (async () => {
      const [symbol, decimals] = await Promise.all([
        client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }).catch(() => "?"),
        client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).catch(() => undefined),
      ]);
      return {
        address: token,
        symbol: String(symbol),
        decimals: decimals === undefined ? 0 : Number(decimals),
        known: false,
        hasDecimals: decimals !== undefined,
      };
    })();
    cache.set(key, p);
    // Do not keep failed lookups forever.
    p.catch(() => cache.delete(key));
  }
  return p;
}

/** Parse a user-entered decimal amount; undefined on bad input or zero. */
export function parseAmount(s: string, decimals: number): bigint | undefined {
  try {
    const v = parseUnits(s.trim(), decimals);
    return v > 0n ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Format with up to `digits` fraction digits, trimming zeros. */
export function fmtAmount(v: bigint, decimals: number, digits = 6) {
  const s = formatUnits(v, decimals);
  const [i, f = ""] = s.split(".");
  const ff = f.slice(0, digits).replace(/0+$/, "");
  return ff ? `${i}.${ff}` : i;
}

export const isAddr = (s: string): s is Address => /^0x[0-9a-fA-F]{40}$/.test(s.trim());

/** "in 3h" / "2d ago" relative to now. */
export function relTime(unix: bigint | number, nowSec = Math.floor(Date.now() / 1000)) {
  const d = Number(unix) - nowSec;
  const a = Math.abs(d);
  const s = a < 60 ? `${a}s` : a < 3600 ? `${Math.floor(a / 60)}m` : a < 86400 ? `${Math.floor(a / 3600)}h` : `${Math.floor(a / 86400)}d`;
  return d >= 0 ? `in ${s}` : `${s} ago`;
}

export const fmtDate = (unix: bigint | number) => new Date(Number(unix) * 1000).toLocaleString();
