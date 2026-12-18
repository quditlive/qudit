import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, defineChain, http, parseEther, parseUnits, type Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { cisco } from "./entropy/cisco.ts";
import { ibmEntropy } from "./entropy/ibm.ts";
import { ibmXebEntropy } from "./entropy/ibmXeb.ts";
import { firstOf } from "./entropy/fallback.ts";
import { IbmClient } from "./ibm/client.ts";
import type { EntropySource } from "./entropy/types.ts";

const root = path.resolve(import.meta.dirname, "..");
const sharedDir = path.join(root, "..", "shared");

const NETS = {
  local: { id: 31337, name: "Local devnet", rpc: "http://127.0.0.1:8545" },
  testnet: { id: 46630, name: "Robinhood Chain Testnet", rpc: "https://rpc.testnet.chain.robinhood.com" },
  mainnet: { id: 4663, name: "Robinhood Chain", rpc: "https://rpc.mainnet.chain.robinhood.com" },
} as const;

const env = (k: string, d?: string) => {
  const v = process.env[k];
  return v === undefined || v === "" ? d : v;
};

export function loadConfig() {
  const netName = (env("NETWORK", "testnet") as keyof typeof NETS) ?? "testnet";
  const net = NETS[netName];
  if (!net) throw new Error(`NETWORK must be local, testnet or mainnet`);
  const pk = env("NODE_PRIVATE_KEY") as Hex | undefined;
  if (!pk) throw new Error("NODE_PRIVATE_KEY is missing in node/.env");

  const depFile = path.join(sharedDir, "deployments", `${net.id}.json`);
  if (!fs.existsSync(depFile)) throw new Error(`No deployment for chain ${net.id}. Run contracts/scripts/deploy.mjs first.`);
  const deployment = JSON.parse(fs.readFileSync(depFile, "utf8")) as {
    fromBlock: string;
    QuantumRandomOracle: Address;
    QuantumComputeMarket: Address;
    QUDIT?: Address;
  };
  const abi = (n: string) => JSON.parse(fs.readFileSync(path.join(sharedDir, "abi", `${n}.json`), "utf8")) as Abi;

  const chain = defineChain({
    id: net.id,
    name: net.name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [env("RPC_URL", net.rpc)!] } },
  });
  const account = privateKeyToAccount(pk);
  const pub = createPublicClient({ chain, transport: http() });
  const wallet = createWalletClient({ chain, account, transport: http() });

  // One IBM client for entropy and solving. Only real quantum hardware: no simulated fallback exists.
  const ibmKey = env("IBM_API_KEY"), ibmCrn = env("IBM_INSTANCE_CRN");
  const ibm = ibmKey && ibmCrn
    ? new IbmClient({ apiKey: ibmKey, instanceCrn: ibmCrn, backends: env("IBM_BACKENDS", "")!.split(",").map((x) => x.trim()).filter(Boolean) })
    : undefined;
  const sources: EntropySource[] = [];
  for (const name of env("ENTROPY_SOURCE", "ibm,cisco")!.split(",").map((x) => x.trim()).filter(Boolean)) {
    if (name === "ibm") {
      if (!ibm) die("IBM_API_KEY and IBM_INSTANCE_CRN");
      sources.push(ibmEntropy(ibm, { qubits: Number(env("IBM_QUBITS", "100")), timeoutMs: Number(env("IBM_TIMEOUT_SECONDS", "900")) * 1000 }));
    } else if (name === "ibm-xeb") {
      if (!ibm) die("IBM_API_KEY and IBM_INSTANCE_CRN");
      sources.push(
        ibmXebEntropy(ibm, {
          qubits: Number(env("IBM_XEB_QUBITS", "14")),
          depth: Number(env("IBM_XEB_DEPTH", "10")),
          timeoutMs: Number(env("IBM_TIMEOUT_SECONDS", "900")) * 1000,
          minEntropyFactor: Number(env("IBM_XEB_MIN_ENTROPY_FACTOR", "0.5")),
          minXeb: Number(env("IBM_XEB_MIN_SCORE", "0.02")),
          latestBlock: async () => { const b = await pub.getBlock({ blockTag: "latest" }); return { hash: b.hash, number: b.number }; },
          auditDir: path.join(root, "data", String(net.id), "xeb"),
        }),
      );
    } else if (name === "cisco") sources.push(cisco(env("CISCO_QRNG_API_KEY") ?? die("CISCO_QRNG_API_KEY")));
    else throw new Error(`unknown ENTROPY_SOURCE ${name} (allowed: ibm, ibm-xeb, cisco)`);
  }
  const source = firstOf(sources);

  // ERC-20 rewards this solver accepts, keyed by lowercase address. $QUDIT is accepted on chains whose
  // deployment file lists it, unless SOLVER_ACCEPT_QUDIT=false. The bond is posted in the same token.
  const solverTokens: Record<string, SolverToken> = {};
  if (deployment.QUDIT && env("SOLVER_ACCEPT_QUDIT", "true") !== "false") {
    solverTokens[deployment.QUDIT.toLowerCase()] = {
      address: deployment.QUDIT,
      symbol: "QUDIT",
      decimals: 18,
      minReward: parseUnits(env("SOLVER_MIN_REWARD_QUDIT", "1000")!, 18),
    };
  }

  const roles = new Set(env("ROLES", "provider,solver")!.split(",").map((s) => s.trim()));
  const dataDir = path.join(root, "data", String(net.id));
  fs.mkdirSync(path.join(dataDir, "batches"), { recursive: true });

  return {
    net,
    chain,
    account,
    pub,
    wallet,
    deployment,
    oracleAbi: abi("QuantumRandomOracle"),
    marketAbi: abi("QuantumComputeMarket"),
    roles,
    source,
    ibm,
    batchSize: Number(env("BATCH_SIZE", "64")),
    lowWater: Number(env("LOW_WATER", "8")),
    solverMinReward: parseEther(env("SOLVER_MIN_REWARD", "0")!),
    solverTokens,
    solverMaxQubits: Number(env("SOLVER_MAX_QUBITS", "20")),
    solverMaxShots: Number(env("SOLVER_MAX_SHOTS", "20000")),
    solverMaxCz: Number(env("SOLVER_MAX_CZ", "1500")),
    solverMaxQuboVars: Number(env("SOLVER_MAX_QUBO_VARS", "16")),
    solverTimeoutMs: Number(env("SOLVER_IBM_TIMEOUT_SECONDS", "1800")) * 1000,
    pollMs: Number(env("POLL_SECONDS", "10")) * 1000,
    dataDir,
  };
}

function die(k: string): never {
  throw new Error(`${k} is required (see node/.env.example)`);
}

export type Config = ReturnType<typeof loadConfig>;
export type SolverToken = { address: Address; symbol: string; decimals: number; minReward: bigint };
