import { test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { Chain, artifact, expectRevert, ALICE, BOB, CAROL, OWNER } from "./evm.ts";
import { EntropyTree } from "../../shared/entropyTree.ts";

const Oracle = artifact("QuantumRandomOracle");
const FEE = 10n ** 14n;
const BOND_PER_SLOT = 10n ** 13n;
const TIMEOUT = 3600n;
const QPU = 0;

const entropy = (n: number, tag = "e"): Hex[] => Array.from({ length: n }, (_, i) => keccak256(toHex(`${tag}${i}`)));

async function setup() {
  const chain = await Chain.create();
  for (const a of [ALICE, BOB, CAROL, OWNER]) await chain.fund(a, 10n ** 21n);
  const oracle = await chain.deploy(Oracle, [OWNER, FEE, TIMEOUT, BOND_PER_SLOT], OWNER);
  await chain.send(oracle, Oracle.abi, "setProvider", [BOB, true], OWNER);
  return { chain, oracle };
}

async function commit(chain: Chain, oracle: Address, tree: EntropyTree, from: Address = BOB) {
  const size = tree.entropy.length;
  return chain.send(oracle, Oracle.abi, "commitBatch", [tree.root, size, QPU, "ibm:job-123"], from, BOND_PER_SLOT * BigInt(size));
}

test("merkle proofs verify for every slot, including odd-sized batches", async () => {
  const { chain, oracle } = await setup();
  for (const size of [1, 2, 3, 5, 8, 13]) {
    const tree = new EntropyTree(entropy(size, `s${size}-`));
    await commit(chain, oracle, tree);
    for (let slot = 0; slot < size; slot++) {
      const id = (await chain.send(oracle, Oracle.abi, "requestRandomness", [keccak256(toHex(slot)), 0], ALICE, FEE)).result;
      const req = await chain.read(oracle, Oracle.abi, "getRequest", [id]);
      await chain.send(oracle, Oracle.abi, "fulfill", [id, tree.entropy[req.slot], tree.proof(req.slot)], BOB);
      assert.notEqual(await chain.read(oracle, Oracle.abi, "randomnessOf", [id]), 0n);
    }
  }
});

test("request -> fulfill pays provider fee + released bond", async () => {
  const { chain, oracle } = await setup();
  const tree = new EntropyTree(entropy(4));
  await commit(chain, oracle, tree);
  assert.equal(await chain.read(oracle, Oracle.abi, "availableSlots"), 4n);
  const r = await chain.send(oracle, Oracle.abi, "requestRandomness", [keccak256(toHex("seed")), 0], ALICE, FEE);
  const id = r.result as bigint;
  const f = await chain.send(oracle, Oracle.abi, "fulfill", [id, tree.entropy[0], tree.proof(0)], BOB);
  console.log(`    fulfill execution gas: ${f.gasUsed}`);
  assert.equal(await chain.read(oracle, Oracle.abi, "balances", [BOB]), FEE + BOND_PER_SLOT);
  const before = await chain.balance(BOB);
  await chain.send(oracle, Oracle.abi, "withdraw", [], BOB);
  assert.equal((await chain.balance(BOB)) - before, FEE + BOND_PER_SLOT);
});

test("provider cannot reveal a different value than committed", async () => {
  const { chain, oracle } = await setup();
  const tree = new EntropyTree(entropy(4));
  await commit(chain, oracle, tree);
  const id = (await chain.send(oracle, Oracle.abi, "requestRandomness", [keccak256(toHex("s")), 0], ALICE, FEE)).result;
  // slot 0 is assigned; revealing slot 1's value (with slot 1's proof) must fail
  await expectRevert(chain.send(oracle, Oracle.abi, "fulfill", [id, tree.entropy[1], tree.proof(1)], BOB), "InvalidProof");
  await expectRevert(chain.send(oracle, Oracle.abi, "fulfill", [id, keccak256(toHex("forged")), tree.proof(0)], BOB), "InvalidProof");
});

test("only the batch provider can fulfill; double fulfill fails", async () => {
  const { chain, oracle } = await setup();
  const tree = new EntropyTree(entropy(2));
  await commit(chain, oracle, tree);
  const id = (await chain.send(oracle, Oracle.abi, "requestRandomness", [keccak256(toHex("s")), 0], ALICE, FEE)).result;
  await expectRevert(chain.send(oracle, Oracle.abi, "fulfill", [id, tree.entropy[0], tree.proof(0)], CAROL), "NotProvider");
  await chain.send(oracle, Oracle.abi, "fulfill", [id, tree.entropy[0], tree.proof(0)], BOB);
  await expectRevert(chain.send(oracle, Oracle.abi, "fulfill", [id, tree.entropy[0], tree.proof(0)], BOB), "AlreadySettled");
});

test("requests consume slots in order across batches, then run out", async () => {
  const { chain, oracle } = await setup();
  await commit(chain, oracle, new EntropyTree(entropy(1, "a")));
  await commit(chain, oracle, new EntropyTree(entropy(2, "b")));
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await chain.send(oracle, Oracle.abi, "requestRandomness", [toHex(i, { size: 32 }), 0], ALICE, FEE)).result);
  const reqs = await Promise.all(ids.map((id) => chain.read(oracle, Oracle.abi, "getRequest", [id])));
  assert.deepEqual(reqs.map((r: any) => [r.batchId, r.slot]), [[0, 0], [1, 0], [1, 1]]);
  await expectRevert(chain.send(oracle, Oracle.abi, "requestRandomness", [toHex(9, { size: 32 }), 0], ALICE, FEE), "NoEntropyAvailable");
});

test("fee, bond and provider checks", async () => {
  const { chain, oracle } = await setup();
  const tree = new EntropyTree(entropy(4));
  await expectRevert(commit(chain, oracle, tree, CAROL), "NotProvider");
  await expectRevert(chain.send(oracle, Oracle.abi, "commitBatch", [tree.root, 4, QPU, ""], BOB, BOND_PER_SLOT), "BadBond");
  await commit(chain, oracle, tree);
  await expectRevert(chain.send(oracle, Oracle.abi, "requestRandomness", [toHex(1, { size: 32 }), 0], ALICE, FEE - 1n), "InsufficientFee");
});

test("unfulfilled request is refunded with the slashed bond after timeout", async () => {
  const { chain, oracle } = await setup();
  await commit(chain, oracle, new EntropyTree(entropy(2)));
  const id = (await chain.send(oracle, Oracle.abi, "requestRandomness", [toHex(1, { size: 32 }), 0], ALICE, FEE)).result;
  await expectRevert(chain.send(oracle, Oracle.abi, "refundExpired", [id], CAROL), "NotExpired");
  chain.advance(TIMEOUT);
  await chain.send(oracle, Oracle.abi, "refundExpired", [id], CAROL);
  assert.equal(await chain.read(oracle, Oracle.abi, "balances", [ALICE]), FEE + BOND_PER_SLOT);
});

test("randomness differs per request even for equal seeds", async () => {
  const { chain, oracle } = await setup();
  const tree = new EntropyTree(entropy(2));
  await commit(chain, oracle, tree);
  const seed = toHex(42, { size: 32 });
  const a = (await chain.send(oracle, Oracle.abi, "requestRandomness", [seed, 0], ALICE, FEE)).result;
  const b = (await chain.send(oracle, Oracle.abi, "requestRandomness", [seed, 0], ALICE, FEE)).result;
  await chain.send(oracle, Oracle.abi, "fulfill", [a, tree.entropy[0], tree.proof(0)], BOB);
  await chain.send(oracle, Oracle.abi, "fulfill", [b, tree.entropy[1], tree.proof(1)], BOB);
  assert.notEqual(await chain.read(oracle, Oracle.abi, "randomnessOf", [a]), await chain.read(oracle, Oracle.abi, "randomnessOf", [b]));
});

test("contract consumers receive the callback; a reverting consumer does not block fulfilment", async () => {
  const { chain, oracle } = await setup();
  const Consumer = artifact("MockConsumer");
  const consumer = await chain.deploy(Consumer, [oracle], ALICE);
  const tree = new EntropyTree(entropy(2));
  await commit(chain, oracle, tree);

  const id = (await chain.send(consumer, Consumer.abi, "ask", [toHex(1, { size: 32 })], ALICE, FEE)).result;
  await chain.send(oracle, Oracle.abi, "fulfill", [id, tree.entropy[0], tree.proof(0)], BOB);
  assert.equal(await chain.read(consumer, Consumer.abi, "lastRandomness"), await chain.read(oracle, Oracle.abi, "randomnessOf", [id]));

  await chain.send(consumer, Consumer.abi, "setShouldRevert", [true], ALICE);
  const id2 = (await chain.send(consumer, Consumer.abi, "ask", [toHex(2, { size: 32 })], ALICE, FEE)).result;
  const f = await chain.send(oracle, Oracle.abi, "fulfill", [id2, tree.entropy[1], tree.proof(1)], BOB);
  assert.ok(f.logs.some((l) => l.eventName === "CallbackFailed"));
  assert.notEqual(await chain.read(oracle, Oracle.abi, "randomnessOf", [id2]), 0n);
});

test("off-chain verifier reproduces on-chain randomness and Merkle root", async () => {
  const { finalRandomness, processProof, leafOf } = await import("../../shared/entropyTree.ts");
  const { chain, oracle } = await setup();
  const tree = new EntropyTree(entropy(5));
  await commit(chain, oracle, tree);
  const seed = toHex(7, { size: 32 });
  const id = (await chain.send(oracle, Oracle.abi, "requestRandomness", [seed, 0], ALICE, FEE)).result;
  await chain.send(oracle, Oracle.abi, "fulfill", [id, tree.entropy[0], tree.proof(0)], BOB);
  const onchain = await chain.read(oracle, Oracle.abi, "randomnessOf", [id]);
  assert.equal(finalRandomness(tree.entropy[0], seed, id, chain.chainId, oracle), onchain);
  for (let i = 0; i < 5; i++) assert.equal(processProof(leafOf(i, tree.entropy[i]), tree.proof(i)), tree.root);
});
