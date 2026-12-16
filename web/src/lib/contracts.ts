import type { Abi, Address } from "viem";
import vaultAbi from "@shared/abi/QuantumVault.json";
import factoryAbi from "@shared/abi/QuantumVaultFactory.json";
import oracleAbi from "@shared/abi/QuantumRandomOracle.json";
import marketAbi from "@shared/abi/QuantumComputeMarket.json";

export const ABI = {
  vault: vaultAbi as Abi,
  factory: factoryAbi as Abi,
  oracle: oracleAbi as Abi,
  market: marketAbi as Abi,
};

export type Deployment = {
  chainId: number;
  deployedAt: string;
  deployer: Address;
  fromBlock: string;
  QuantumVaultFactory: Address;
  QuantumRandomOracle: Address;
  QuantumComputeMarket: Address;
};

// Written by contracts/scripts/deploy.mjs, one file per chain id.
const files = import.meta.glob("../../../shared/deployments/*.json", { eager: true, import: "default" });

export const DEPLOYMENTS: Record<number, Deployment> = {};
for (const d of Object.values(files) as Deployment[]) DEPLOYMENTS[d.chainId] = d;

export function deploymentFor(chainId: number): Deployment | undefined {
  return DEPLOYMENTS[chainId];
}

export const SOURCE_LABEL = ["QPU", "QRNG"] as const;
export const JOB_STATUS = ["None", "Open", "Claimed", "Submitted", "Disputed", "Completed", "Cancelled"] as const;
