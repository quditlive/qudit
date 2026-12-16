import { useEffect, useState } from "react";
import { ABI } from "./contracts";
import { useWallet } from "./wallet";

export type ProtocolStats = {
  requests?: bigint;
  batches?: bigint;
  available?: bigint;
  fee?: bigint;
  jobs?: bigint;
  error?: string;
};

/** Live counters from the deployed contracts on the selected chain. */
export function useStats(refreshMs = 15000) {
  const { publicClient, deployment } = useWallet();
  const [s, setS] = useState<ProtocolStats>({});
  useEffect(() => {
    if (!deployment) return setS({});
    let stop = false;
    const load = async () => {
      try {
        const o = { address: deployment.QuantumRandomOracle, abi: ABI.oracle } as const;
        const [requests, batches, available, fee, jobs] = await Promise.all([
          publicClient.readContract({ ...o, functionName: "requestCount" }),
          publicClient.readContract({ ...o, functionName: "batchCount" }),
          publicClient.readContract({ ...o, functionName: "availableSlots" }),
          publicClient.readContract({ ...o, functionName: "fee" }),
          publicClient.readContract({ address: deployment.QuantumComputeMarket, abi: ABI.market, functionName: "jobCount" }),
        ]);
        if (!stop) setS({ requests, batches, available, fee, jobs } as ProtocolStats);
      } catch (e: any) {
        if (!stop) setS({ error: e?.shortMessage ?? String(e) });
      }
    };
    load();
    const id = setInterval(load, refreshMs);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [publicClient, deployment, refreshMs]);
  return s;
}
