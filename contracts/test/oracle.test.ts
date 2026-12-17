// QuantumRandomOracle v2: multi-provider commit-reveal mixed with a drand round verified on chain.
// Beacon rounds are real drand evmnet signatures (see beacon.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { getAddress, keccak256, toHex, type Address, type Hex } from "viem";
import { Chain, artifact, expectRevert, ALICE, BOB, CAROL, OWNER } from "./evm.ts";
import { EntropyTree, finalRandomness, leafOf, processProof } from "../../shared/entropyTree.ts";
import { deployBeacon, EVMNET, ROUNDS, Beacon } from "./drand.ts";

const Oracle = artifact("QuantumRandomOracle");
const FEE = 9n * 10n ** 13n;
const BOND_PER_SLOT = 10n ** 13n;
const TIMEOUT = 3600n;
const QPU = 0;
const DAVE = getAddress("0xda7e000000000000000000000000000000000000");
const ROUND = 9337227n;
const SIG = ROUNDS["9337227"].sig;
const BEACON_VALUE = ROUNDS["9337227"].randomness!;
const NOSIG = "0x" as Hex;

const entropy = (n: number, tag = "e"): Hex[] => Array.from({ length: n }, (_, i) => keccak256(toHex(`${tag}${i}`)));

async function setup(maxSources = 3) {
  const chain = await Chain.create();
  for (const a of [ALICE, BOB, CAROL, DAVE, OWNER]) await chain.fund(a, 10n ** 21n);
  // Requests made now get the next drand round: ROUND, whose real signature we have.
  chain.timestamp = EVMNET.genesisTime + (ROUND - 2n) * EVMNET.period;
  const beacon = await deployBeacon(chain);
  const oracle = await chain.deploy(Oracle, [OWNER, beacon, FEE, TIMEOUT, BOND_PER_SLOT, maxSources], OWNER);
  return { chain, oracle, beacon };
}

async function commit(chain: Chain, oracle: Address, tree: EntropyTree, from: Address = BOB, evidence: Hex = "0x") {
  const size = tree.entropy.length;
  return chain.send(oracle, Oracle.abi, "commitBatch", [tree.root, size, QPU, "ibm-xeb:test:job/1", evidence], from, BOND_PER_SLOT * BigInt(size));
}

async function request(chain: Chain, oracle: Address, seed = "s"): Promise<bigint> {
  return (await chain.send(oracle, Oracle.abi, "requestRandomness", [keccak256(toHex(seed)), 0], ALICE, FEE)).result;
}

/** Provider batches in commit order, so batch ids line up with the oracle's. */
function book() {
  const byId = new Map<number, EntropyTree>();
  return {
    byId,
    async add(chain: Chain, oracle: Address, provider: Address, size: number, tag: string) {
      const t = new EntropyTree(entropy(size, tag));
      const r = await commit(chain, oracle, t, provider);
      byId.set(Number(r.result), t);
      return t;
    },
  };
}

/** Reveal every draw of a request; the last reveal carries the drand signature. */
async function revealAll(chain: Chain, oracle: Address, id: bigint, byId: Map<number, EntropyTree>, sig: Hex = SIG) {
  const draws = await chain.read(oracle, Oracle.abi, "getDraws", [id]);
  const out = [];
  for (let i = 0; i < draws.length; i++) {
    const b = await chain.read(oracle, Oracle.abi, "getBatch", [BigInt(draws[i].batchId)]);
    const tree = byId.get(Number(draws[i].batchId))!;
    out.push(await chain.send(oracle, Oracle.abi, "fulfill", [id, i, tree.entropy[draws[i].slot], tree.proof(draws[i].slot), i === draws.length - 1 ? sig : NOSIG], b.provider));
  }
  return out;
}

test("single provider: one transaction reveals, submits the drand round and finalises", async () => {
  const { chain, oracle } = await setup();
  const bk = book();
  const tree = await bk.add(chain, oracle, BOB, 4, "a");
  assert.equal(await chain.read(oracle, Oracle.abi, "availableSlots"), 4n);
  const seed = keccak256(toHex("seed"));
  const id = (await chain.send(oracle, Oracle.abi, "requestRandomness", [seed, 0], ALICE, FEE)).result as bigint;
  const req = await chain.read(oracle, Oracle.abi, "getRequest", [id]);
  assert.equal(req.beaconRound, ROUND);
  assert.equal(req.sources, 1);
  const f = await chain.send(oracle, Oracle.abi, "fulfill", [id, 0, tree.entropy[0], tree.proof(0), SIG], BOB);
  console.log(`    fulfil incl. drand verification: ${f.gasUsed} gas`);
  assert.equal(await chain.read(oracle, Oracle.abi, "randomnessOf", [id]), finalRandomness(BEACON_VALUE, [tree.entropy[0]], seed, id, chain.chainId, oracle));
  assert.equal(await chain.read(oracle, Oracle.abi, "balances", [BOB]), FEE + BOND_PER_SLOT);
  const before = await chain.balance(BOB);
  await chain.send(oracle, Oracle.abi, "withdraw", [], BOB);
  assert.equal((await chain.balance(BOB)) - before, FEE + BOND_PER_SLOT);
});

test("three providers: every value is needed, fee is shared, randomness reproduces off chain", async () => {
  const { chain, oracle } = await setup(3);
  const bk = book();
  for (const [p, tag] of [[BOB, "b"], [CAROL, "c"], [DAVE, "d"]] as const) await bk.add(chain, oracle, p, 2, tag);
  const id = await request(chain, oracle);
  const draws = await chain.read(oracle, Oracle.abi, "getDraws", [id]);
  assert.equal(draws.length, 3);
  const providers = new Set<string>();
  for (const d of draws) providers.add((await chain.read(oracle, Oracle.abi, "getBatch", [BigInt(d.batchId)])).provider);
  assert.equal(providers.size, 3);

  const rs = await revealAll(chain, oracle, id, bk.byId);
  assert.ok(!rs[0].logs.some((l) => l.eventName === "RandomnessFulfilled"));
  assert.ok(!rs[1].logs.some((l) => l.eventName === "RandomnessFulfilled"));
  assert.ok(rs[2].logs.some((l) => l.eventName === "RandomnessFulfilled"));
  const revealed = (await chain.read(oracle, Oracle.abi, "getDraws", [id])).map((d: any) => d.entropy);
  const req = await chain.read(oracle, Oracle.abi, "getRequest", [id]);
  assert.equal(await chain.read(oracle, Oracle.abi, "randomnessOf", [id]), finalRandomness(BEACON_VALUE, revealed, req.userSeed, id, chain.chainId, oracle));
  for (const p of [BOB, CAROL, DAVE]) assert.equal(await chain.read(oracle, Oracle.abi, "balances", [p]), FEE / 3n + BOND_PER_SLOT);
});

test("more providers than maxSources: round-robin spreads requests", async () => {
  const { chain, oracle } = await setup(2);
  const bk = book();
  for (const [p, tag] of [[BOB, "b"], [CAROL, "c"], [DAVE, "d"]] as const) await bk.add(chain, oracle, p, 4, tag);
  const used = new Map<string, number>();
  for (let i = 0; i < 3; i++) {
    const id = await request(chain, oracle, `r${i}`);
    const draws = await chain.read(oracle, Oracle.abi, "getDraws", [id]);
    assert.equal(draws.length, 2);
    for (const d of draws) {
      const p = (await chain.read(oracle, Oracle.abi, "getBatch", [BigInt(d.batchId)])).provider;
      used.set(p, (used.get(p) ?? 0) + 1);
    }
  }
  assert.deepEqual([...used.values()].sort(), [2, 2, 2]);
});

test("a provider cannot reveal a different value or reveal twice", async () => {
  const { chain, oracle } = await setup();
  const bk = book();
  const tree = await bk.add(chain, oracle, BOB, 4, "a");
  const id = await request(chain, oracle);
  await expectRevert(chain.send(oracle, Oracle.abi, "fulfill", [id, 0, tree.entropy[1], tree.proof(1), SIG], BOB), "InvalidProof");
  await expectRevert(chain.send(oracle, Oracle.abi, "fulfill", [id, 0, keccak256("0x01"), tree.proof(0), SIG], BOB), "InvalidProof");
  await chain.send(oracle, Oracle.abi, "fulfill", [id, 0, tree.entropy[0], tree.proof(0), NOSIG], BOB);
  await expectRevert(chain.send(oracle, Oracle.abi, "fulfill", [id, 0, tree.entropy[0], tree.proof(0), SIG], BOB), "AlreadyRevealed");
});

test("a forged beacon signature is rejected", async () => {
  const { chain, oracle } = await setup();
  const bk = book();
  const tree = await bk.add(chain, oracle, BOB, 1, "a");
  const id = await request(chain, oracle);
  await expectRevert(chain.send(oracle, Oracle.abi, "fulfill", [id, 0, tree.entropy[0], tree.proof(0), ROUNDS["1000000"].sig], BOB), "InvalidSignature");
});

test("revealed but beacon not on chain yet: waits, then anyone finalises after submitting the round", async () => {
  const { chain, oracle, beacon } = await setup();
  const bk = book();
  const tree = await bk.add(chain, oracle, BOB, 2, "a");
  const id = await request(chain, oracle);
  await chain.send(oracle, Oracle.abi, "fulfill", [id, 0, tree.entropy[0], tree.proof(0), NOSIG], BOB);
  assert.equal(await chain.read(oracle, Oracle.abi, "randomnessOf", [id]), 0n);
  await expectRevert(chain.send(oracle, Oracle.abi, "finalize", [id], CAROL), "NotReady");
  await chain.send(beacon, Beacon.abi, "submit", [ROUND, SIG], CAROL);
  await chain.send(oracle, Oracle.abi, "finalize", [id], CAROL);
  assert.notEqual(await chain.read(oracle, Oracle.abi, "randomnessOf", [id]), 0n);
});

test("timeout: a withholding provider is slashed and the request completes with the others", async () => {
  const { chain, oracle } = await setup(2);
  const bk = book();
  const tb = await bk.add(chain, oracle, BOB, 2, "b");
  await bk.add(chain, oracle, CAROL, 2, "c");
  const id = await request(chain, oracle);
  const draws = await chain.read(oracle, Oracle.abi, "getDraws", [id]);
  const bobIndex = draws.findIndex((d: any) => Number(d.batchId) === 0);
  await chain.send(oracle, Oracle.abi, "fulfill", [id, bobIndex, tb.entropy[draws[bobIndex].slot], tb.proof(draws[bobIndex].slot), SIG], BOB);
  await expectRevert(chain.send(oracle, Oracle.abi, "finalize", [id], ALICE), "NotReady");
  chain.advance(TIMEOUT);
  const f = await chain.send(oracle, Oracle.abi, "finalize", [id], ALICE);
  assert.ok(f.logs.some((l) => l.eventName === "ProviderSlashed" && l.args.provider === CAROL));
  const req = await chain.read(oracle, Oracle.abi, "getRequest", [id]);
  assert.equal(req.revealed, 1);
  assert.equal(await chain.read(oracle, Oracle.abi, "randomnessOf", [id]), finalRandomness(BEACON_VALUE, [tb.entropy[draws[bobIndex].slot]], req.userSeed, id, chain.chainId, oracle));
  assert.equal(await chain.read(oracle, Oracle.abi, "balances", [ALICE]), BOND_PER_SLOT);
  assert.equal(await chain.read(oracle, Oracle.abi, "balances", [BOB]), FEE + BOND_PER_SLOT);
});

test("timeout with nothing revealed, or with no beacon round, refunds the requester", async () => {
  const { chain, oracle } = await setup();
  const bk = book();
  const tree = await bk.add(chain, oracle, BOB, 2, "a");
  const id1 = await request(chain, oracle, "x");
  const id2 = await request(chain, oracle, "y");
  await chain.send(oracle, Oracle.abi, "fulfill", [id2, 0, tree.entropy[1], tree.proof(1), NOSIG], BOB);
  chain.advance(TIMEOUT);
  const a = await chain.send(oracle, Oracle.abi, "finalize", [id1], CAROL);
  const b = await chain.send(oracle, Oracle.abi, "finalize", [id2], CAROL);
  assert.ok(a.logs.some((l) => l.eventName === "RequestRefunded"));
  assert.ok(b.logs.some((l) => l.eventName === "RequestRefunded"));
  // id1: fee + Bob's slashed slot; id2: fee only (Bob revealed and got that slot's bond back).
  assert.equal(await chain.read(oracle, Oracle.abi, "balances", [ALICE]), FEE + BOND_PER_SLOT + FEE);
  assert.equal(await chain.read(oracle, Oracle.abi, "balances", [BOB]), BOND_PER_SLOT);
  await expectRevert(chain.send(oracle, Oracle.abi, "finalize", [id1], CAROL), "AlreadySettled");
});

test("slots run out per provider; empty providers leave the active set", async () => {
  const { chain, oracle } = await setup(3);
  const bk = book();
  await bk.add(chain, oracle, BOB, 1, "b");
  await bk.add(chain, oracle, CAROL, 2, "c");
  assert.equal((await chain.read(oracle, Oracle.abi, "activeProviders")).length, 2);
  assert.equal((await chain.read(oracle, Oracle.abi, "getDraws", [await request(chain, oracle, "1")])).length, 2);
  assert.deepEqual(await chain.read(oracle, Oracle.abi, "activeProviders"), [CAROL]);
  assert.equal((await chain.read(oracle, Oracle.abi, "getDraws", [await request(chain, oracle, "2")])).length, 1);
  assert.deepEqual(await chain.read(oracle, Oracle.abi, "activeProviders"), []);
  await expectRevert(chain.send(oracle, Oracle.abi, "requestRandomness", [keccak256("0x03"), 0], ALICE, FEE), "NoEntropyAvailable");
  await bk.add(chain, oracle, BOB, 1, "b2");
  assert.deepEqual(await chain.read(oracle, Oracle.abi, "activeProviders"), [BOB]);
  assert.equal(await chain.read(oracle, Oracle.abi, "availableSlotsOf", [BOB]), 1n);
});

test("fee, bond and parameter checks; evidence is logged with the commit", async () => {
  const { chain, oracle } = await setup();
  const tree = new EntropyTree(entropy(2));
  await expectRevert(chain.send(oracle, Oracle.abi, "commitBatch", [tree.root, 2, QPU, "", "0x"], BOB, BOND_PER_SLOT), "BadBond");
  await expectRevert(chain.send(oracle, Oracle.abi, "requestRandomness", [keccak256("0x01"), 0], ALICE, FEE), "NoEntropyAvailable");
  const c = await commit(chain, oracle, tree, BOB, "0xdeadbeef");
  const ev = c.logs.find((l) => l.eventName === "BatchEvidence");
  assert.equal(ev?.args.evidence, "0xdeadbeef");
  await expectRevert(chain.send(oracle, Oracle.abi, "requestRandomness", [keccak256("0x01"), 0], ALICE, FEE - 1n), "InsufficientFee");
  await expectRevert(chain.send(oracle, Oracle.abi, "setParams", [FEE, TIMEOUT, BOND_PER_SLOT, 0], OWNER), "BadParams");
  await expectRevert(chain.send(oracle, Oracle.abi, "setParams", [FEE, TIMEOUT, BOND_PER_SLOT, 9], OWNER), "BadParams");
  await expectRevert(chain.send(oracle, Oracle.abi, "setParams", [FEE, TIMEOUT, BOND_PER_SLOT, 2], ALICE), "OwnableUnauthorizedAccount");
});

test("merkle proofs verify for every slot, including odd-sized batches", async () => {
  const { chain, oracle } = await setup(1);
  for (const size of [1, 2, 3, 5]) {
    const tree = new EntropyTree(entropy(size, `s${size}-`));
    await commit(chain, oracle, tree);
    for (let slot = 0; slot < size; slot++) {
      const id = await request(chain, oracle, `${size}-${slot}`);
      const [d] = await chain.read(oracle, Oracle.abi, "getDraws", [id]);
      assert.equal(processProof(leafOf(d.slot, tree.entropy[d.slot]), tree.proof(d.slot)), tree.root);
      await chain.send(oracle, Oracle.abi, "fulfill", [id, 0, tree.entropy[d.slot], tree.proof(d.slot), SIG], BOB);
      assert.notEqual(await chain.read(oracle, Oracle.abi, "randomnessOf", [id]), 0n);
    }
  }
});

test("contract consumers receive the callback; a reverting consumer does not block fulfilment", async () => {
  const { chain, oracle } = await setup();
  const Consumer = artifact("MockConsumer");
  const consumer = await chain.deploy(Consumer, [oracle], ALICE);
  const tree = new EntropyTree(entropy(2));
  await commit(chain, oracle, tree);

  const id = (await chain.send(consumer, Consumer.abi, "ask", [toHex(1, { size: 32 })], ALICE, FEE)).result;
  await chain.send(oracle, Oracle.abi, "fulfill", [id, 0, tree.entropy[0], tree.proof(0), SIG], BOB);
  assert.equal(await chain.read(consumer, Consumer.abi, "lastRandomness"), await chain.read(oracle, Oracle.abi, "randomnessOf", [id]));

  await chain.send(consumer, Consumer.abi, "setShouldRevert", [true], ALICE);
  const id2 = (await chain.send(consumer, Consumer.abi, "ask", [toHex(2, { size: 32 })], ALICE, FEE)).result;
  const f = await chain.send(oracle, Oracle.abi, "fulfill", [id2, 0, tree.entropy[1], tree.proof(1), NOSIG], BOB);
  assert.ok(f.logs.some((l) => l.eventName === "CallbackFailed"));
  assert.notEqual(await chain.read(oracle, Oracle.abi, "randomnessOf", [id2]), 0n);
});
