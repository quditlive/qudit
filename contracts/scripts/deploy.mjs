// Deploy Qudit to Robinhood Chain with viem (no Hardhat needed).
//
//   node --env-file=.env scripts/deploy.mjs testnet
//   node --env-file=.env scripts/deploy.mjs mainnet
//
// .env (never commit it):
//   DEPLOYER_PRIVATE_KEY=0x...
//   RPC_URL_TESTNET=https://rpc.testnet.chain.robinhood.com   (optional override)
//   RPC_URL_MAINNET=https://rpc.mainnet.chain.robinhood.com   (optional override)
//   ARBITER=0x...            (optional, defaults to deployer)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, defineChain, formatEther, http, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const which = process.argv[2] ?? "testnet";

const NETWORKS = {
  local: { id: 31337, name: "Local devnet", rpc: process.env.RPC_URL_LOCAL || "http://127.0.0.1:8545" },
  testnet: { id: 46630, name: "Robinhood Chain Testnet", rpc: process.env.RPC_URL_TESTNET || "https://rpc.testnet.chain.robinhood.com" },
  mainnet: { id: 4663, name: "Robinhood Chain", rpc: process.env.RPC_URL_MAINNET || "https://rpc.mainnet.chain.robinhood.com" },
};

// Protocol parameters per network.
const PARAMS = {
  local: { fee: parseEther("0.00001"), timeout: 600n, minBondPerSlot: parseEther("0.000001"), bondBps: 1000, feeBps: 100, window: 120n },
  testnet: { fee: parseEther("0.00001"), timeout: 3600n, minBondPerSlot: parseEther("0.000001"), bondBps: 1000, feeBps: 0, window: 3600n },
  mainnet: { fee: parseEther("0.00002"), timeout: 3600n, minBondPerSlot: parseEther("0.000002"), bondBps: 1000, feeBps: 0, window: 6n * 3600n },
};

const net = NETWORKS[which];
if (!net) throw new Error(`unknown network ${which}`);
const pk = process.env.DEPLOYER_PRIVATE_KEY;
if (!pk) throw new Error("DEPLOYER_PRIVATE_KEY missing (put it in contracts/.env)");

const chain = defineChain({ id: net.id, name: net.name, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [net.rpc] } } });
const account = privateKeyToAccount(pk);
const pub = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ chain, account, transport: http() });

const art = (n) => JSON.parse(fs.readFileSync(path.join(root, "artifacts", `${n}.json`), "utf8"));
const p = PARAMS[which];
const arbiter = process.env.ARBITER || account.address;

const remoteId = await pub.getChainId();
if (remoteId !== net.id) throw new Error(`RPC reports chain ${remoteId}, expected ${net.id}`);
const balance = await pub.getBalance({ address: account.address });
console.log(`Deployer ${account.address} on ${net.name} (${net.id}), balance ${formatEther(balance)} ETH`);
if (balance === 0n) throw new Error("Deployer has no ETH for gas.");

const startBlock = await pub.getBlockNumber();

async function deploy(name, args) {
  const a = art(name);
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${name} deploy reverted (${hash})`);
  console.log(`  ${name.padEnd(22)} ${r.contractAddress}  gas ${r.gasUsed}`);
  return r.contractAddress;
}

async function send(address, name, fn, args) {
  const hash = await wallet.writeContract({ address, abi: art(name).abi, functionName: fn, args });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${name}.${fn} reverted (${hash})`);
}

console.log("Deploying...");
const factory = await deploy("QuantumVaultFactory", []);
const oracle = await deploy("QuantumRandomOracle", [account.address, p.fee, p.timeout, p.minBondPerSlot]);
const market = await deploy("QuantumComputeMarket", [account.address, arbiter, p.bondBps, p.feeBps, p.window]);

// The deployer runs the first entropy provider node.
await send(oracle, "QuantumRandomOracle", "setProvider", [account.address, true]);
console.log(`  setProvider(${account.address}) ok`);

const out = {
  chainId: net.id,
  deployedAt: new Date().toISOString(),
  deployer: account.address,
  fromBlock: startBlock.toString(),
  QuantumVaultFactory: factory,
  QuantumRandomOracle: oracle,
  QuantumComputeMarket: market,
};
const dir = path.join(root, "..", "shared", "deployments");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, `${net.id}.json`), JSON.stringify(out, null, 2) + "\n");
console.log(`Saved shared/deployments/${net.id}.json`);
