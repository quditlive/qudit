import type { Abi, Address } from "viem";
import vaultAbi from "@shared/abi/QuantumVault.json";
import factoryAbi from "@shared/abi/QuantumVaultFactory.json";
import oracleAbi from "@shared/abi/QuantumRandomOracle.json";
import marketAbi from "@shared/abi/QuantumComputeMarket.json";
import swapAbi from "@shared/abi/QuantumSwap.json";
import streamAbi from "@shared/abi/QuantumStream.json";
import registryAbi from "@shared/abi/NodeRegistry.json";
import interferenceAbi from "@shared/abi/QuditInterference.json";
import faucetAbi from "@shared/abi/QuditFaucet.json";
import beaconAbi from "@shared/abi/DrandBeacon.json";

export const ABI = {
  vault: vaultAbi as Abi,
  factory: factoryAbi as Abi,
  oracle: oracleAbi as Abi,
  market: marketAbi as Abi,
  swap: swapAbi as Abi,
  stream: streamAbi as Abi,
  registry: registryAbi as Abi,
  interference: interferenceAbi as Abi,
  faucet: faucetAbi as Abi,
  beacon: beaconAbi as Abi,
};

export type Deployment = {
  chainId: number;
  deployedAt: string;
  deployer: Address;
  /** Block the current contract set was deployed at. */
  fromBlock: string;
  /** Block the (possibly older, kept) oracle was deployed at. */
  oracleFromBlock?: string;
  QuantumRandomOracle: Address;
  /** drand evmnet beacon (BLS verified on chain) that the v2 oracle mixes into every request. */
  DrandBeacon?: Address;
  QuantumVaultFactory: Address;
  QuantumComputeMarket: Address;
  SLHDSAVerifier?: Address;
  QuantumSwap?: Address;
  QuantumStream?: Address;
  NodeRegistry?: Address;
  QuditInterference?: Address;
  QuditFaucet?: Address;
  /** $QUDIT token. Listed where solver nodes accept it as a compute job reward (mainnet). */
  QUDIT?: Address;
};

/** First block to scan for oracle events. */
export const oracleFromBlock = (d: Deployment) => BigInt(d.oracleFromBlock ?? d.fromBlock);

// Written by contracts/scripts/deploy.mjs, one file per chain id.
const files = import.meta.glob("../../../shared/deployments/*.json", { eager: true, import: "default" });

export const DEPLOYMENTS: Record<number, Deployment> = {};
for (const d of Object.values(files) as Deployment[]) DEPLOYMENTS[d.chainId] = d;

export function deploymentFor(chainId: number): Deployment | undefined {
  return DEPLOYMENTS[chainId];
}

export const SOURCE_LABEL = ["QPU", "QRNG"] as const;
export const JOB_STATUS = ["None", "Open", "Claimed", "Submitted", "Disputed", "Completed", "Cancelled"] as const;

export const SWAP_KIND = ["ETH", "ERC-20", "ERC-721", "ERC-1155"] as const;
export const NODE_ROLES = [
  [1, "Entropy"],
  [2, "Solver"],
  [4, "Relayer"],
] as const;
