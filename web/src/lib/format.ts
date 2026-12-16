import { formatEther, formatUnits } from "viem";

export const short = (a?: string, n = 4) => (a ? `${a.slice(0, 2 + n)}…${a.slice(-n)}` : "");

export function eth(wei: bigint | undefined, digits = 6) {
  if (wei === undefined) return "—";
  const s = formatEther(wei);
  const [i, f = ""] = s.split(".");
  return f ? `${i}.${f.slice(0, digits).replace(/0+$/, "") || "0"}` : i;
}

export function units(v: bigint, decimals: number, digits = 4) {
  const s = formatUnits(v, decimals);
  const [i, f = ""] = s.split(".");
  return f ? `${i}.${f.slice(0, digits).replace(/0+$/, "") || "0"}` : i;
}

export function ago(unixSeconds: bigint | number) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - Number(unixSeconds));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function errMsg(e: unknown): string {
  const any = e as any;
  return any?.shortMessage ?? any?.details ?? any?.message ?? String(e);
}

/** data: URIs keep small specs/results fully on chain, no IPFS needed. */
export function toDataUri(obj: unknown) {
  const json = JSON.stringify(obj);
  return `data:application/json;base64,${btoa(unescape(encodeURIComponent(json)))}`;
}

export function fromDataUri<T = any>(uri: string): T | undefined {
  const m = uri.match(/^data:application\/json;base64,(.*)$/);
  if (!m) return undefined;
  try {
    return JSON.parse(decodeURIComponent(escape(atob(m[1]))));
  } catch {
    return undefined;
  }
}
