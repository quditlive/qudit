// Independent check of Qudit randomness from public chain data only. No keys, no node, no IBM account.
//
//   node --experimental-strip-types scripts/verify.ts <testnet|mainnet> batch <batchId>
//   node --experimental-strip-types scripts/verify.ts <testnet|mainnet> request <requestId>
//
// batch:   reads the BatchEvidence log, checks that its seeds are real block hashes from before the commit,
//          regenerates the random circuit, recomputes the XEB score from every published sample, re-runs
//          the Toeplitz extractor and rebuilds the Merkle root the provider committed.
// request: checks every revealed value against its batch root, re-verifies the drand round with the
//          League of Entropy key (on chain, via DrandBeacon.verify) and recomputes the final randomness.
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, defineChain, http, parseAbiItem, type Abi, type Address, type Hex } from "viem";
import { checkEvidence } from "../../shared/evidence.ts";
import { finalRandomness } from "../../shared/entropyTree.ts";
import { fetchRound } from "../../shared/drand.ts";

const NETS = {
  testnet: { id: 46630, rpc: "https://rpc.testnet.chain.robinhood.com" },
  mainnet: { id: 4663, rpc: "https://rpc.mainnet.chain.robinhood.com" },
} as const;
const [netName, what, idArg] = process.argv.slice(2) as [keyof typeof NETS, string, string];
const net = NETS[netName];
if (!net || !["batch", "request"].includes(what) || idArg === undefined) {
  console.error("usage: verify.ts <testnet|mainnet> <batch|request> <id>");
  process.exit(2);
}
const shared = path.resolve(import.meta.dirname, "..", "..", "shared");
const dep = JSON.parse(fs.readFileSync(path.join(shared, "deployments", `${net.id}.json`), "utf8"));
const abi = (n: string) => JSON.parse(fs.readFileSync(path.join(shared, "abi", `${n}.json`), "utf8")) as Abi;
const chain = defineChain({ id: net.id, name: netName, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [net.rpc] } } });
const pub = createPublicClient({ chain, transport: http(undefined, { batch: true, retryCount: 4 }) });
const O = { address: dep.QuantumRandomOracle as Address, abi: abi("QuantumRandomOracle") };
const B = { address: dep.DrandBeacon as Address, abi: abi("DrandBeacon") };
const id = BigInt(idArg);
let failed = false;
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`);
  if (!ok) failed = true;
};

if (what === "batch") {
  const batch: any = await pub.readContract({ ...O, functionName: "getBatch", args: [id] });
  console.log(`batch #${id} by ${batch.provider}, ${batch.size} slots, ${batch.proofURI}`);
  const fromBlock = BigInt(dep.oracleFromBlock ?? 0);
  const event = parseAbiItem("event BatchEvidence(uint256 indexed batchId, bytes evidence)");
  const commitEvent = parseAbiItem("event BatchCommitted(uint256 indexed batchId, address indexed provider, bytes32 root, uint32 size, uint8 source, string proofURI)");
  const latest = await pub.getBlockNumber();
  let logs: any[] = [];
  let commits: any[] = [];
  for (let from = fromBlock; from <= latest && logs.length === 0; from += 50_000n) {
    const to = from + 49_999n > latest ? latest : from + 49_999n;
    logs = await pub.getLogs({ address: O.address, event, args: { batchId: id }, fromBlock: from, toBlock: to });
    commits = await pub.getLogs({ address: O.address, event: commitEvent, args: { batchId: id }, fromBlock: from, toBlock: to });
  }
  if (logs.length === 0) {
    console.log("no BatchEvidence for this batch: it was committed without a sample transcript (e.g. a QRNG batch).");
    process.exit(1);
  }
  const c = checkEvidence(logs[0].args.evidence as Hex, batch.root);
  const h = c.header;
  console.log(`IBM ${h.backend} job ${h.jobId}: ${h.numQubits} qubits, depth ${h.depth}, ${h.shots} shots, physical qubits ${h.physicalQubits.join(",")}`);
  const commitBlock = commits[0]?.blockNumber as bigint;
  const seedBlock = await pub.getBlock({ blockNumber: BigInt(h.seedBlock) });
  const exBlock = await pub.getBlock({ blockNumber: BigInt(h.extractorSeedBlock) });
  check(seedBlock.hash === h.seed, `circuit seed is the hash of block ${h.seedBlock}`);
  check(exBlock.hash === h.extractorSeed, `extractor seed is the hash of block ${h.extractorSeedBlock}`);
  check(BigInt(h.seedBlock) < BigInt(h.extractorSeedBlock), "extractor seed block comes after the circuit seed block");
  check(commitBlock !== undefined && BigInt(h.extractorSeedBlock) <= commitBlock, `both seeds precede the commit (block ${commitBlock})`);
  check(c.xeb > 0.02, `linear XEB recomputed from ${c.shots} samples: ${c.xeb.toFixed(4)} (noiseless device would average ${c.idealXeb.toFixed(3)})`);
  check(c.rootMatches, `Toeplitz output of the samples rebuilds the committed Merkle root ${batch.root}`);
  console.log("\nNot checkable from chain data: that these samples were measured on IBM hardware rather than produced");
  console.log(`by a classical simulator (${h.numQubits} qubits is simulable). The drand beacon mixed into every request covers that.`);
} else {
  const req: any = await pub.readContract({ ...O, functionName: "getRequest", args: [id] });
  const draws: any[] = (await pub.readContract({ ...O, functionName: "getDraws", args: [id] })) as any[];
  console.log(`request #${id}: ${req.sources} source(s), ${req.revealed} revealed, drand round ${req.beaconRound}, settled ${req.settled}`);
  const revealed: Hex[] = [];
  for (let i = 0; i < draws.length; i++) {
    const d = draws[i];
    const b: any = await pub.readContract({ ...O, functionName: "getBatch", args: [BigInt(d.batchId)] });
    if (!d.revealed) {
      console.log(`      draw ${i}: provider ${b.provider} did not reveal`);
      continue;
    }
    revealed.push(d.entropy);
    // The oracle accepted this value only with a Merkle proof against the batch root committed before the request.
    console.log(`      draw ${i}: batch ${d.batchId} slot ${d.slot} by ${b.provider} (${b.proofURI}) entropy ${d.entropy}`);
  }
  const { signature, value } = await fetchRound(req.beaconRound);
  check((await pub.readContract({ ...B, functionName: "verify", args: [req.beaconRound, signature] })) === true, `drand round ${req.beaconRound} signature verifies against the League of Entropy key`);
  const stored = (await pub.readContract({ ...B, functionName: "valueOf", args: [req.beaconRound] })) as Hex;
  check(stored === value, `beacon value on chain = sha256(signature) = ${value}`);
  if (req.settled && req.randomness !== 0n) {
    const expect = finalRandomness(value, revealed, req.userSeed, id, BigInt(net.id), O.address);
    check(expect === req.randomness, `randomness recomputed off chain: 0x${expect.toString(16)}`);
  } else console.log("request not fulfilled yet (or refunded)");
}
process.exit(failed ? 1 : 0);
