// End-to-end check against a deployment with a running Qudit node (real IBM QPU / Cisco QRNG entropy, IBM solver).
//   local:   npm run devnet · npm run deploy:local · start node with NETWORK=local · node --experimental-strip-types scripts/e2e.ts local
//   testnet: npm run deploy:testnet · start node with NETWORK=testnet
//            node --env-file=.env --experimental-strip-types scripts/e2e.ts testnet   (uses DEPLOYER_PRIVATE_KEY as the user)
// Bell results come from real hardware, so a few 01/10 outcomes are expected; the check is that 00+11 dominate.
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, decodeEventLog, defineChain, formatEther, http, keccak256, parseEther, toBytes, toHex, zeroAddress, type Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { pkHash, signVaultExecution } from "../../shared/lamport.ts";
import { finalRandomness } from "../../shared/entropyTree.ts";
import { PRESETS, parseQasm, toQasm3 } from "../../shared/qsim.ts";

const NETS = {
  local: { id: 31337, rpc: "http://127.0.0.1:8545", key: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a", reward: "0.01", vaultFund: "1", vaultSend: "0.1" },
  testnet: { id: 46630, rpc: "https://rpc.testnet.chain.robinhood.com", key: process.env.DEPLOYER_PRIVATE_KEY, reward: "0.0001", vaultFund: "0.0002", vaultSend: "0.00005" },
} as const;
const netName = (process.argv[2] ?? "local") as keyof typeof NETS;
const net = NETS[netName];
if (!net?.key) throw new Error("usage: e2e.ts local|testnet (testnet needs DEPLOYER_PRIVATE_KEY)");

const shared = path.resolve(import.meta.dirname, "..", "..", "shared");
const dep = JSON.parse(fs.readFileSync(path.join(shared, "deployments", `${net.id}.json`), "utf8"));
const abi = (n: string) => JSON.parse(fs.readFileSync(path.join(shared, "abi", `${n}.json`), "utf8")) as Abi;
const chain = defineChain({ id: net.id, name: netName, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [net.rpc] } } });
const user = privateKeyToAccount(net.key as Hex);
const pub = createPublicClient({ chain, transport: http() });
const wal = createWalletClient({ chain, account: user, transport: http() });
const O = { address: dep.QuantumRandomOracle as Address, abi: abi("QuantumRandomOracle") };
const M = { address: dep.QuantumComputeMarket as Address, abi: abi("QuantumComputeMarket") };
const F = { address: dep.QuantumVaultFactory as Address, abi: abi("QuantumVaultFactory") };
const V = abi("QuantumVault");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function send(p: Promise<Hex>) {
  const r = await pub.waitForTransactionReceipt({ hash: await p });
  if (r.status !== "success") throw new Error(`reverted ${r.transactionHash}`);
  return r;
}
async function waitFor<T>(label: string, fn: () => Promise<T | undefined>, secs: number): Promise<T> {
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) {
    const v = await fn();
    if (v !== undefined) return v;
    await sleep(3000);
  }
  throw new Error(`timeout waiting for ${label}`);
}
const event = (logs: readonly any[], a: Abi, name: string) =>
  logs.map((l) => { try { return decodeEventLog({ abi: a, data: l.data, topics: l.topics }) as any; } catch { return undefined; } }).find((d) => d?.eventName === name);
const ok = (m: string) => console.log(`✔ ${m}`);
const fromBlock = BigInt(dep.fromBlock ?? 0);

console.log(`E2E on ${netName} as ${user.address} (${formatEther(await pub.getBalance({ address: user.address }))} ETH)`);

// 1. randomness (entropy from IBM QPU or Cisco QRNG, committed by the node)
await waitFor("committed entropy", async () => ((await pub.readContract({ ...O, functionName: "availableSlots" })) as bigint) > 0n || undefined, 1800);
const nb = Number(await pub.readContract({ ...O, functionName: "batchCount" }));
const lastBatch: any = await pub.readContract({ ...O, functionName: "getBatch", args: [BigInt(nb - 1)] });
ok(`batch #${nb - 1} committed: ${lastBatch.size} slots, source ${["QPU", "QRNG"][lastBatch.source]}, evidence ${lastBatch.proofURI}`);
const fee = (await pub.readContract({ ...O, functionName: "fee" })) as bigint;
const seed = toHex(crypto.getRandomValues(new Uint8Array(32)));
const rr = await send(wal.writeContract({ ...O, functionName: "requestRandomness", args: [seed, 0], value: fee }));
const reqId = event(rr.logs, O.abi, "RandomnessRequested").args.requestId as bigint;
const rnd = await waitFor("fulfil", async () => {
  const v = (await pub.readContract({ ...O, functionName: "randomnessOf", args: [reqId] })) as bigint;
  return v ? v : undefined;
}, 300);
const logs = await pub.getContractEvents({ ...O, eventName: "RandomnessFulfilled", args: { requestId: reqId }, fromBlock });
const entropy = (logs[0] as any).args.entropy as Hex;
if (finalRandomness(entropy, seed, reqId, BigInt(net.id), O.address) !== rnd) throw new Error("randomness mismatch");
ok(`randomness #${reqId} fulfilled and verified off-chain: ${toHex(rnd).slice(0, 18)}…`);

// 2. compute job on IBM hardware
const spec = { v: 1, qasm: toQasm3(parseQasm(PRESETS.bell.qasm)), shots: 1000, backend: "qpu" };
const json = JSON.stringify(spec);
const uri = `data:application/json;base64,${Buffer.from(json).toString("base64")}`;
const reward = parseEther(net.reward);
const deadline = BigInt(Math.floor(Date.now() / 1000) + 3 * 3600);
const pr = await send(wal.writeContract({ ...M, functionName: "postJob", args: [zeroAddress, reward, keccak256(toBytes(json)), uri, deadline], value: reward }));
const jobId = event(pr.logs, M.abi, "JobPosted").args.jobId as bigint;
ok(`posted Bell job #${jobId} (${net.reward} ETH reward)`);
await waitFor("solver result", async () => {
  const j: any = await pub.readContract({ ...M, functionName: "getJob", args: [jobId] });
  return j.status === 3 ? j : undefined;
}, 2400);
const resultUri = (await pub.readContract({ ...M, functionName: "resultURI", args: [jobId] })) as string;
const backend = (await pub.readContract({ ...M, functionName: "backendOf", args: [jobId] })) as string;
const result = JSON.parse(Buffer.from(resultUri.split(",")[1], "base64").toString());
const total = Object.values(result.counts as Record<string, number>).reduce((a, b) => a + b, 0);
const good = (result.counts["00"] ?? 0) + (result.counts["11"] ?? 0);
if (total !== spec.shots || good / total < 0.8) throw new Error(`Bell result does not look entangled: ${JSON.stringify(result.counts)}`);
ok(`job #${jobId} ran on ${backend}: ${JSON.stringify(result.counts)} (00+11 = ${((100 * good) / total).toFixed(1)}%, qubits ${result.physicalQubits})`);
await send(wal.writeContract({ ...M, functionName: "accept", args: [jobId] }));
ok(`job #${jobId} accepted, solver paid`);

// 3. quantum vault via real transactions
const vseed = toHex(crypto.getRandomValues(new Uint8Array(32)));
const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
const pk0 = pkHash(vseed, 0n);
const vault = (await pub.readContract({ ...F, functionName: "predict", args: [pk0, salt] })) as Address;
await send(wal.sendTransaction({ to: vault, value: parseEther(net.vaultFund) })); // fund before deploy (counterfactual)
await send(wal.writeContract({ ...F, functionName: "createVault", args: [pk0, salt] }));
const dest = "0x000000000000000000000000000000000000bEEF" as Address;
const before = await pub.getBalance({ address: dest });
for (let n = 0n; n < 2n; n++) {
  const s = signVaultExecution(vseed, BigInt(net.id), vault, n, [{ target: dest, value: parseEther(net.vaultSend), data: "0x" }]);
  const r = await send(wal.writeContract({ address: vault, abi: V, functionName: "execute", args: [s.calls, s.nextPkHash, s.sig, s.other] }));
  ok(`vault execute #${n} with Lamport key #${n}: gas ${r.gasUsed} tx ${r.transactionHash}`);
}
const sent = (await pub.getBalance({ address: dest })) - before;
if (sent !== 2n * parseEther(net.vaultSend)) throw new Error(`dest received ${sent}`);
ok(`vault ${vault} sent ${formatEther(sent)} ETH; nonce now ${await pub.readContract({ address: vault, abi: V, functionName: "nonce" })}`);
console.log(`\nALL E2E CHECKS PASSED (${formatEther(await pub.getBalance({ address: user.address }))} ETH left)`);
