// NodeRegistry, QuantumStream, QuditInterference, QuditFaucet and the market's program registry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toHex, zeroAddress, type Address } from "viem";
import { Chain, artifact, expectRevert, ALICE, BOB, CAROL, OWNER } from "./evm.ts";
import { EntropyTree } from "../../shared/entropyTree.ts";
import { deployBeacon, EVMNET, ROUNDS } from "./drand.ts";

const ETH = 10n ** 18n;
const Registry = artifact("NodeRegistry");
const Stream = artifact("QuantumStream");
const Oracle = artifact("QuantumRandomOracle");
const Art = artifact("QuditInterference");
const Faucet = artifact("QuditFaucet");
const Market = artifact("QuantumComputeMarket");
const USD = artifact("MockUSD");

async function fresh() {
  const chain = await Chain.create();
  for (const a of [ALICE, BOB, CAROL, OWNER]) await chain.fund(a, 10n ** 21n);
  return chain;
}

// ---------------------------------------------------------------- NodeRegistry

test("registry: register with stake, heartbeat, unbond, withdraw; slash by owner", async () => {
  const chain = await fresh();
  const reg = await chain.deploy(Registry, [OWNER, ETH / 10n, 86400n], OWNER);
  const meta = JSON.stringify({ name: "kingston-node", backends: ["ibm_kingston", "ibm_fez"] });
  await expectRevert(chain.send(reg, Registry.abi, "register", [3, meta], BOB, ETH / 20n), "BadParams");
  await chain.send(reg, Registry.abi, "register", [3, meta], BOB, ETH / 10n);
  await expectRevert(chain.send(reg, Registry.abi, "register", [3, meta], BOB, ETH / 10n), "AlreadyRegistered");
  chain.advance(100n);
  await chain.send(reg, Registry.abi, "heartbeat", [keccak256(toHex("ok"))], BOB);
  let n = await chain.read(reg, Registry.abi, "getNode", [BOB]);
  assert.equal(n.lastHeartbeat, chain.timestamp);
  assert.equal(n.metadata, meta);
  assert.deepEqual(await chain.read(reg, Registry.abi, "operators", [0n, 10n]), [BOB]);

  await expectRevert(chain.send(reg, Registry.abi, "slash", [BOB, ETH / 40n, CAROL, "bad"], ALICE), "OwnableUnauthorizedAccount");
  await chain.send(reg, Registry.abi, "slash", [BOB, ETH / 40n, CAROL, "withheld entropy"], OWNER);
  await chain.send(reg, Registry.abi, "startUnbonding", [], BOB);
  await expectRevert(chain.send(reg, Registry.abi, "withdraw", [], BOB), "TooEarly");
  chain.advance(86400n);
  const before = await chain.balance(BOB);
  await chain.send(reg, Registry.abi, "withdraw", [], BOB);
  assert.equal((await chain.balance(BOB)) - before, ETH / 10n - ETH / 40n);
  n = await chain.read(reg, Registry.abi, "getNode", [BOB]);
  assert.equal(n.stake, 0n);
});

// ---------------------------------------------------------------- QuantumStream

test("stream: linear accrual with cliff, withdraw, cancel splits", async () => {
  const chain = await fresh();
  const s = await chain.deploy(Stream, [], ALICE);
  const t0 = chain.timestamp;
  const id = (await chain.send(s, Stream.abi, "create", [BOB, zeroAddress, 1000n, t0, t0 + 100n, t0 + 1000n], ALICE, 1000n)).result;
  chain.advance(50n);
  assert.equal(await chain.read(s, Stream.abi, "withdrawable", [id]), 0n); // before cliff
  chain.advance(250n); // t = 300
  assert.equal(await chain.read(s, Stream.abi, "withdrawable", [id]), 300n);
  const before = await chain.balance(BOB);
  await chain.send(s, Stream.abi, "withdraw", [id], BOB);
  assert.equal((await chain.balance(BOB)) - before, 300n);
  await expectRevert(chain.send(s, Stream.abi, "withdraw", [id], CAROL), "NotAllowed");
  chain.advance(200n); // t = 500
  const a0 = await chain.balance(ALICE);
  const b0 = await chain.balance(BOB);
  await expectRevert(chain.send(s, Stream.abi, "cancel", [id], CAROL), "NotAllowed");
  await chain.send(s, Stream.abi, "cancel", [id], ALICE);
  assert.equal((await chain.balance(BOB)) - b0, 200n);
  assert.equal((await chain.balance(ALICE)) - a0, 500n);
  assert.equal(await chain.read(s, Stream.abi, "withdrawable", [id]), 0n);
});

test("stream: ERC-20 stream fully withdrawable after end", async () => {
  const chain = await fresh();
  const s = await chain.deploy(Stream, [], ALICE);
  const usd = await chain.deploy(USD, [], ALICE);
  await chain.send(usd, USD.abi, "mint", [ALICE, 600n], ALICE);
  await chain.send(usd, USD.abi, "approve", [s, 600n], ALICE);
  const t0 = chain.timestamp;
  const id = (await chain.send(s, Stream.abi, "create", [BOB, usd, 600n, t0, t0, t0 + 60n], ALICE)).result;
  chain.advance(1000n);
  await chain.send(s, Stream.abi, "withdraw", [id], BOB);
  assert.equal(await chain.read(usd, USD.abi, "balanceOf", [BOB]), 600n);
});

// ---------------------------------------------------------------- QuditInterference

test("interference NFT: mint pays the oracle fee; art is fixed by the quantum callback", async () => {
  const chain = await fresh();
  const FEE = 10n ** 14n;
  chain.timestamp = EVMNET.genesisTime + (9337227n - 2n) * EVMNET.period; // next drand round: 9337227
  const beacon = await deployBeacon(chain);
  const oracle = await chain.deploy(Oracle, [OWNER, beacon, FEE, 3600n, 10n ** 13n, 3], OWNER);
  const tree = new EntropyTree([keccak256(toHex("q0")), keccak256(toHex("q1"))]);
  await chain.send(oracle, Oracle.abi, "commitBatch", [tree.root, 2, 0, "ibm:test", "0x"], BOB, 2n * 10n ** 13n);

  const art = await chain.deploy(Art, [oracle], ALICE);
  await expectRevert(chain.send(art, Art.abi, "mint", [], CAROL, FEE - 1n), "BadValue");
  const tokenId = (await chain.send(art, Art.abi, "mint", [], CAROL, FEE)).result as bigint;
  assert.equal(await chain.read(art, Art.abi, "ownerOf", [tokenId]), CAROL);
  const decode = (uri: string) => JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
  assert.equal(decode(await chain.read(art, Art.abi, "tokenURI", [tokenId])).attributes[0].value, "unobserved");

  const req = await chain.read(art, Art.abi, "requestOf", [tokenId]);
  const f = await chain.send(oracle, Oracle.abi, "fulfill", [req, 0, tree.entropy[0], tree.proof(0), ROUNDS["9337227"].sig], BOB);
  assert.ok(!f.logs.some((l) => l.eventName === "CallbackFailed"), "callback must fit the gas limit");
  const r = await chain.read(art, Art.abi, "randomnessOf", [tokenId]);
  assert.equal(r, await chain.read(oracle, Oracle.abi, "randomnessOf", [req]));
  const meta = decode(await chain.read(art, Art.abi, "tokenURI", [tokenId]));
  assert.equal(meta.attributes[0].value, "observed");
  const svg = Buffer.from(meta.image.split(",")[1], "base64").toString();
  assert.match(svg, /^<svg[\s\S]*<circle[\s\S]*<\/svg>$/);
  const tu = await chain.send(art, Art.abi, "tokenURI", [tokenId], ALICE);
  console.log(`    tokenURI render gas: ${tu.gasUsed}, svg ${svg.length} bytes`);
});

// ---------------------------------------------------------------- QuditFaucet

test("faucet: drips once per cooldown per address and respects the daily cap", async () => {
  const chain = await fresh();
  const faucet = await chain.deploy(Faucet, [OWNER, 1000n, 3600n, 2n], OWNER);
  await chain.fund(faucet, 10n ** 6n);
  const D1 = "0x00000000000000000000000000000000000000d1" as Address;
  const D2 = "0x00000000000000000000000000000000000000d2" as Address;
  const D3 = "0x00000000000000000000000000000000000000d3" as Address;
  await chain.send(faucet, Faucet.abi, "drip", [D1], ALICE);
  assert.equal(await chain.balance(D1), 1000n);
  await expectRevert(chain.send(faucet, Faucet.abi, "drip", [D1], ALICE), "TooSoon");
  await chain.send(faucet, Faucet.abi, "drip", [D2], ALICE);
  await expectRevert(chain.send(faucet, Faucet.abi, "drip", [D3], ALICE), "DailyCapReached");
  chain.advance(86400n);
  await chain.send(faucet, Faucet.abi, "drip", [D3], ALICE);
  await chain.send(faucet, Faucet.abi, "drip", [D1], ALICE);
  assert.equal(await chain.balance(D1), 2000n);
});

// ---------------------------------------------------------------- market programs

test("market programs: developer earns a royalty from every completed run", async () => {
  const chain = await fresh();
  const market = await chain.deploy(Market, [OWNER, CAROL, 2000, 100, 3600n], OWNER);
  const code = "OPENQASM 3; qubit[2] q; bit[2] c; h q[0]; cx q[0], q[1]; c = measure q;";
  await expectRevert(chain.send(market, Market.abi, "registerProgram", ["Bell", keccak256(toHex(code)), "data:,x", 2001], CAROL), "BadParams");
  const pid = (await chain.send(market, Market.abi, "registerProgram", ["Bell", keccak256(toHex(code)), "data:,x", 500], CAROL)).result;
  assert.equal(pid, 1n);
  assert.equal(await chain.read(market, Market.abi, "programCount"), 1n);

  const spec = keccak256(toHex("run bell 1000 shots"));
  const jobId = (await chain.send(market, Market.abi, "postProgramJob", [pid, zeroAddress, ETH, spec, "data:,run", chain.timestamp + 7200n], ALICE, ETH)).result;
  assert.equal(await chain.read(market, Market.abi, "programOf", [jobId]), pid);
  await chain.send(market, Market.abi, "claim", [jobId], BOB, ETH / 5n);
  await chain.send(market, Market.abi, "submitResult", [jobId, keccak256(toHex("r")), "data:,r", "ibm_fez:job/x"], BOB);
  const c0 = await chain.balance(CAROL);
  const b0 = await chain.balance(BOB);
  await chain.send(market, Market.abi, "accept", [jobId], ALICE);
  assert.equal((await chain.balance(CAROL)) - c0, ETH / 20n); // 5% royalty
  assert.equal((await chain.balance(BOB)) - b0, ETH - ETH / 100n - ETH / 20n + ETH / 5n);

  await expectRevert(chain.send(market, Market.abi, "updateProgram", [pid, false, 0], ALICE), "NotDeveloper");
  await chain.send(market, Market.abi, "updateProgram", [pid, false, 0], CAROL);
  await expectRevert(
    chain.send(market, Market.abi, "postProgramJob", [pid, zeroAddress, ETH, spec, "", chain.timestamp + 7200n], ALICE, ETH),
    "BadParams",
  );
  await expectRevert(
    chain.send(market, Market.abi, "postProgramJob", [9n, zeroAddress, ETH, spec, "", chain.timestamp + 7200n], ALICE, ETH),
    "BadParams",
  );
});
