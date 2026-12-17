import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import { ABI } from "./contracts";
import { useWallet } from "./wallet";

export type ProtocolStats = {
  requests?: bigint;
  batches?: bigint;
  available?: bigint;
  fee?: bigint;
  jobs?: bigint;
  /** Most independent entropy providers one request can draw from. */
  maxSources?: number;
  /** Providers with at least one committed batch that still has unused slots. */
  activeProviders?: number;
  /** When these values were read (ms since epoch). */
  updatedAt?: number;
};

export type StatsState = ProtocolStats & {
  /** True until the first read on this chain finishes (success or failure). */
  loading: boolean;
  /** Message of the last failed read; values above are then from the last good read, or undefined if there never was one. */
  error?: string;
  retry(): void;
};

/** Live counters from the deployed contracts on the selected chain. Never fills in zeros: a failed read leaves fields undefined. */
export function useStats(refreshMs = 15000): StatsState {
  const { publicClient, deployment } = useWallet();
  const [data, setData] = useState<ProtocolStats>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [nonce, setNonce] = useState(0);
  const retry = useCallback(() => setNonce((n) => n + 1), []);

  // A different chain means different numbers: drop the old ones instead of showing them under the new chain's name.
  useEffect(() => {
    setData({});
    setError(undefined);
    setLoading(true);
  }, [publicClient, deployment]);

  useEffect(() => {
    if (!deployment) {
      setLoading(false);
      return;
    }
    let stop = false;
    const load = async () => {
      try {
        const o = { address: deployment.QuantumRandomOracle, abi: ABI.oracle } as const;
        const [requests, batches, available, fee, maxSources, providers, jobs] = (await Promise.all([
          publicClient.readContract({ ...o, functionName: "requestCount" }),
          publicClient.readContract({ ...o, functionName: "batchCount" }),
          publicClient.readContract({ ...o, functionName: "availableSlots" }),
          publicClient.readContract({ ...o, functionName: "fee" }),
          publicClient.readContract({ ...o, functionName: "maxSources" }),
          publicClient.readContract({ ...o, functionName: "activeProviders" }),
          publicClient.readContract({ address: deployment.QuantumComputeMarket, abi: ABI.market, functionName: "jobCount" }),
        ])) as [bigint, bigint, bigint, bigint, number, Address[], bigint];
        if (stop) return;
        setData({ requests, batches, available, fee, jobs, maxSources: Number(maxSources), activeProviders: providers.length, updatedAt: Date.now() });
        setError(undefined);
      } catch (e: any) {
        if (!stop) setError(e?.shortMessage ?? e?.message ?? String(e));
      } finally {
        if (!stop) setLoading(false);
      }
    };
    setLoading(true);
    load();
    const id = setInterval(load, refreshMs);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [publicClient, deployment, refreshMs, nonce]);

  return { ...data, loading, error, retry };
}
