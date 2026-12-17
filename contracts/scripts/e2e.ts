// End-to-end check against a deployment with a running Qudit node (real IBM QPU / Cisco QRNG entropy, IBM solver).
// Steps can be selected: e2e.ts testnet vault,swap,stream,faucet,registry,art,random,bell,qubo (default: all).
//   local:   npm run devnet · npm run deploy:local · start node with NETWORK=local · node --experimental-strip-types scripts/e2e.ts local
//   testnet: npm run deploy:testnet · start node with NETWORK=testnet
//            node --env-file=.env --experimental-strip-types scripts/e2e.ts testnet   (uses DEPLOYER_PRIVATE_KEY as the user)
// Bell results come from real hardware, so a few 01/10 outcomes are expected; the check is that 00+11 dominate.
import fs from "node:fs";
import path from "node:path";
import { parseAbiItem } from "viem";
import { createPublicClient, createWalletClient, decodeEventLog, defineChain, formatEther, http, keccak256, parseEther, toBytes, toHex, zeroAddress, type Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sha256 } from "viem";
import { pkHash, signApproval, vaultDigest, recoveryMessage } from "../../shared/wots.ts";
import { keygenFromSeed, sign as slhSign } from "../../shared/slhdsa.ts";
import { finalRandomness } from "../../shared/entropyTree.ts";
import { checkEvidence } from "../../shared/evidence.ts";
import { fetchRound } from "../../shared/drand.ts";
import { PRESETS, parseQasm, toQasm3 } from "../../shared/qsim.ts";

const NETS = {
  local: { id: 31337, rpc: "http://127.0.0.1:8545", key: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a", reward: "0.01", vaultFund: "1", vaultSend: "0.1" },
  testnet: { id: 46630, rpc: "https://rpc.testnet.chain.robinhood.com", key: process.env.DEPLOYER_PRIVATE_KEY, reward: "0.0001", vaultFund: "0.0002", vaultSend: "0.00005" },
  mainnet: { id: 4663, rpc: "https://rpc.mainnet.chain.robinhood.com", key: process.env.DEPLOYER_PRIVATE_KEY, reward: "0.00002", vaultFund: "0.00002", vaultSend: "0.000005" },
} as const;
const netName = (process.argv[2] ?? "local") as keyof typeof NETS;
const net = NETS[netName];
if (!net?.key) throw new Error("usage: e2e.ts local|testnet|mainnet (testnet/mainnet need DEPLOYER_PRIVATE_KEY)");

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
const SW = { address: dep.QuantumSwap as Address, abi: abi("QuantumSwap") };
const ST = { address: dep.QuantumStream as Address, abi: abi("QuantumStream") };
const NR = { address: dep.NodeRegistry as Address, abi: abi("NodeRegistry") };
const ART = { address: dep.QuditInterference as Address, abi: abi("QuditInterference") };
const FC = { address: dep.QuditFaucet as Address, abi: abi("QuditFaucet") };
const steps = new Set((process.argv[3] ?? "vault,swap,stream,faucet,registry,art,random,bell,qubo").split(","));
const step = (k: string) => steps.has(k);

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
const fromBlock = BigInt(dep.oracleFromBlock ?? dep.fromBlock ?? 0);

console.log(`E2E on ${netName} as ${user.address} (${formatEther(await pub.getBalance({ address: user.address }))} ETH)`);

// 1. randomness (entropy from IBM QPU or Cisco QRNG, committed by the node)
if (step("random")) {
await waitFor("committed entropy", async () => ((await pub.readContract({ ...O, functionName: "availableSlots" })) as bigint) > 0n || undefined, 1800);
const nb = Number(await pub.readContract({ ...O, functionName: "batchCount" }));
const lastBatch: any = await pub.readContract({ ...O, functionName: "getBatch", args: [BigInt(nb - 1)] });
ok(`batch #${nb - 1} committed: ${lastBatch.size} slots, source ${["QPU", "QRNG"][lastBatch.source]}, ${lastBatch.proofURI}`);
const evLogs = await pub.getLogs({ address: O.address, event: parseAbiItem("event BatchEvidence(uint256 indexed batchId, bytes evidence)"), args: { batchId: BigInt(nb - 1) }, fromBlock });
if (evLogs.length) {
  const chk = checkEvidence((evLogs[0] as any).args.evidence, lastBatch.root);
  if (!chk.rootMatches) throw new Error("evidence does not rebuild the committed root");
  ok(`batch #${nb - 1} evidence: ${chk.shots} samples on chain, XEB ${chk.xeb.toFixed(4)}, Merkle root rebuilt from samples`);
}
const fee = (await pub.readContract({ ...O, functionName: "fee" })) as bigint;
const seed = toHex(crypto.getRandomValues(new Uint8Array(32)));
const rr = await send(wal.writeContract({ ...O, functionName: "requestRandomness", args: [seed, 0], value: fee }));
const reqId = event(rr.logs, O.abi, "RandomnessRequested").args.requestId as bigint;
const rnd = await waitFor("fulfil", async () => {
  const v = (await pub.readContract({ ...O, functionName: "randomnessOf", args: [reqId] })) as bigint;
  return v ? v : undefined;
}, 300);
const req: any = await pub.readContract({ ...O, functionName: "getRequest", args: [reqId] });
const draws: any[] = (await pub.readContract({ ...O, functionName: "getDraws", args: [reqId] })) as any[];
const beaconValue = (await pub.readContract({ address: dep.DrandBeacon as Address, abi: abi("DrandBeacon"), functionName: "valueOf", args: [req.beaconRound] })) as Hex;
const { value: drandValue } = await fetchRound(req.beaconRound);
if (beaconValue !== drandValue) throw new Error("beacon value on chain differs from drand");
const entropies = draws.filter((d) => d.revealed).map((d) => d.entropy as Hex);
if (finalRandomness(beaconValue, entropies, seed, reqId, BigInt(net.id), O.address) !== rnd) throw new Error("randomness mismatch");
ok(`request #${reqId}: ${entropies.length}/${draws.length} quantum source(s) + drand round ${req.beaconRound} verified on chain`);
ok(`randomness #${reqId} fulfilled and verified off-chain: ${toHex(rnd).slice(0, 18)}…`);
}

// 2. compute job on IBM hardware
if (step("bell")) {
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
}

// 3. QUBO optimisation job (QAOA on IBM hardware)
if (step("qubo")) {
  // Pick exactly 2 of 4 with pairwise penalties: optimum 0101 or 1010 (energy -2).
  const qubo = { n: 4, Q: [[-1, 2, 0, 2], [0, -1, 2, 0], [0, 0, -1, 2], [0, 0, 0, -1]], labels: ["a", "b", "c", "d"] };
  const qspec = { v: 1, kind: "qubo", qubo, p: 1, shots: 2000, backend: "qpu", title: "e2e ring" };
  const qjson = JSON.stringify(qspec);
  const quri = `data:application/json;base64,${Buffer.from(qjson).toString("base64")}`;
  const qreward = parseEther(net.reward);
  const qr = await send(wal.writeContract({ ...M, functionName: "postJob", args: [zeroAddress, qreward, keccak256(toBytes(qjson)), quri, BigInt(Math.floor(Date.now() / 1000) + 3 * 3600)], value: qreward }));
  const qid = event(qr.logs, M.abi, "JobPosted").args.jobId as bigint;
  ok(`posted QUBO job #${qid}`);
  await waitFor("QUBO result", async () => {
    const j: any = await pub.readContract({ ...M, functionName: "getJob", args: [qid] });
    return j.status === 3 ? j : undefined;
  }, 2400);
  const qres = JSON.parse(Buffer.from(((await pub.readContract({ ...M, functionName: "resultURI", args: [qid] })) as string).split(",")[1], "base64").toString());
  if (!qres.best || qres.best.energy > -2 + 1e-9) throw new Error(`QAOA did not sample the optimum: ${JSON.stringify(qres.best)}`);
  ok(`QUBO job #${qid} on ${await pub.readContract({ ...M, functionName: "backendOf", args: [qid] })}: best ${qres.best.bitstring} energy ${qres.best.energy}, ${(qres.bestFraction * 100).toFixed(1)}% of shots`);
  await send(wal.writeContract({ ...M, functionName: "accept", args: [qid] }));
}

// 4. quantum vault v2: 2-of-2 WOTS+ multisig + SLH-DSA recovery, real transactions
if (step("vault")) {
  const s0 = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const s1 = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const rec = keygenFromSeed(toHex(crypto.getRandomValues(new Uint8Array(32))));
  const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const signers = [pkHash(s0, 0n), pkHash(s1, 0n)];
  const args = [signers, 2, rec.publicKey, 3600n, salt] as const;
  const vault = (await pub.readContract({ ...F, functionName: "predict", args })) as Address;
  await send(wal.sendTransaction({ to: vault, value: parseEther(net.vaultFund) })); // counterfactual funding
  await send(wal.writeContract({ ...F, functionName: "createVault", args }));
  const dest = "0x000000000000000000000000000000000000bEEF" as Address;
  const before = await pub.getBalance({ address: dest });
  for (let k = 0n; k < 2n; k++) {
    const calls = [{ target: dest, value: parseEther(net.vaultSend), data: "0x" as Hex }];
    const d = vaultDigest(BigInt(net.id), vault, k, calls);
    const sigs = [signApproval(s0, k, 0, d), signApproval(s1, k, 1, d)];
    const r = await send(wal.writeContract({ address: vault, abi: V, functionName: "execute", args: [calls, sigs] }));
    ok(`vault 2-of-2 execute #${k} (WOTS+): gas ${r.gasUsed} tx ${r.transactionHash}`);
  }
  const sent = (await pub.getBalance({ address: dest })) - before;
  if (sent !== 2n * parseEther(net.vaultSend)) throw new Error(`dest received ${sent}`);
  const newSet = [pkHash(toHex(crypto.getRandomValues(new Uint8Array(32))), 0n)];
  const msg = recoveryMessage(BigInt(net.id), vault, 0n, newSet, 1);
  const rr2 = await send(wal.writeContract({ address: vault, abi: V, functionName: "startRecovery", args: [newSet, 1, slhSign(rec.secretKey, msg)] }));
  ok(`vault ${vault}: SLH-DSA recovery started on chain, gas ${rr2.gasUsed} tx ${rr2.transactionHash}`);
}

// 5. swap: HTLC claim + offer book fill (same wallet plays both sides; the contract allows it)
if (step("swap")) {
  const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const amt = parseEther("0.00001");
  const asset = { kind: 0, token: zeroAddress, id: 0n, amount: amt };
  const lr = await send(wal.writeContract({ ...SW, functionName: "lock", args: [asset, user.address, sha256(secret), BigInt(Math.floor(Date.now() / 1000) + 3600)], value: amt }));
  const lockId = event(lr.logs, SW.abi, "Locked").args.lockId as bigint;
  await send(wal.writeContract({ ...SW, functionName: "claim", args: [lockId, secret] }));
  if ((await pub.readContract({ ...SW, functionName: "secretOf", args: [lockId] })) !== secret) throw new Error("secret not published");
  ok(`HTLC lock #${lockId} claimed with its sha256 preimage; secret published on chain`);
  // Offer book: escrow ETH for an ERC-20 ask, then cancel and get the escrow back.
  const want = { kind: 1, token: SW.address, id: 0n, amount: 1n };
  const or = await send(wal.writeContract({ ...SW, functionName: "makeOffer", args: [asset, want, zeroAddress, BigInt(Math.floor(Date.now() / 1000) + 3600)], value: amt }));
  const offerId = event(or.logs, SW.abi, "OfferMade").args.offerId as bigint;
  await send(wal.writeContract({ ...SW, functionName: "cancelOffer", args: [offerId] }));
  const o: any = await pub.readContract({ ...SW, functionName: "getOffer", args: [offerId] });
  if (o.open || o.give.amount !== 0n) throw new Error("offer not closed");
  ok(`offer #${offerId} escrowed and cancelled, escrow returned`);
}

// 6. stream: create, accrue, withdraw
if (step("stream")) {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const dep_ = parseEther("0.00001");
  const sr = await send(wal.writeContract({ ...ST, functionName: "create", args: [user.address, zeroAddress, dep_, now - 5n, now - 5n, now + 60n], value: dep_ }));
  const sid = event(sr.logs, ST.abi, "StreamCreated").args.streamId as bigint;
  await sleep(8000);
  const w = await send(wal.writeContract({ ...ST, functionName: "withdraw", args: [sid] }));
  const got = event(w.logs, ST.abi, "Withdrawn").args.amount as bigint;
  if (got <= 0n || got >= dep_) throw new Error(`unexpected stream withdrawal ${got}`);
  ok(`stream #${sid}: withdrew ${formatEther(got)} of ${formatEther(dep_)} ETH mid-stream`);
}

// 7. faucet (testnet only)
if (step("faucet") && dep.QuditFaucet) {
  const fresh = privateKeyToAccount(toHex(crypto.getRandomValues(new Uint8Array(32)))).address;
  await send(wal.writeContract({ ...FC, functionName: "drip", args: [fresh] }));
  ok(`faucet dripped ${formatEther(await pub.getBalance({ address: fresh }))} ETH to a fresh address ${fresh}`);
}

// 8. node registry: the running node registers itself and publishes backend snapshots
if (step("registry")) {
  const node: any = await waitFor("node registration", async () => {
    const n: any = await pub.readContract({ ...NR, functionName: "getNode", args: [user.address] });
    return n.registeredAt > 0n ? n : undefined;
  }, 600);
  const meta = JSON.parse(node.metadata);
  ok(`node ${meta.name} registered (stake ${formatEther(node.stake)} ETH), publishes ${meta.backends.length} backends: ${meta.backends.map((b: any) => `${b[0]}:${b[2] ? "online" : "down"} q=${b[3]}`).join(", ")}`);
}

// 9. quantum art: mint, oracle callback fixes the pattern
if (step("art")) {
  const price = (await pub.readContract({ ...ART, functionName: "mintPrice" })) as bigint;
  const mr = await send(wal.writeContract({ ...ART, functionName: "mint", value: price }));
  const tokenId = (event(mr.logs, ART.abi, "Transfer") as any).args.tokenId as bigint;
  const r = await waitFor("art observed", async () => {
    const v = (await pub.readContract({ ...ART, functionName: "randomnessOf", args: [tokenId] })) as bigint;
    return v ? v : undefined;
  }, 900);
  const uri = (await pub.readContract({ ...ART, functionName: "tokenURI", args: [tokenId] })) as string;
  const meta = JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
  ok(`Qudit Interference #${tokenId} observed with quantum randomness ${toHex(r).slice(0, 18)}…, ${meta.attributes[1].value} sources`);
}

console.log(`\nE2E CHECKS PASSED: ${[...steps].join(", ")} (${formatEther(await pub.getBalance({ address: user.address }))} ETH left)`);
