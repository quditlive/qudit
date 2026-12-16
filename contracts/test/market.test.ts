import { test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toHex, zeroAddress, type Address } from "viem";
import { Chain, artifact, expectRevert, ALICE, BOB, CAROL, OWNER } from "./evm.ts";

const Market = artifact("QuantumComputeMarket");
const USD = artifact("MockUSD");
const ETH = 10n ** 18n;
const WINDOW = 3600n;
const BOND_BPS = 2000; // 20%
const FEE_BPS = 100; // 1%
const SPEC = keccak256(toHex("OPENQASM 3; qubit[2] q; h q[0]; cx q[0], q[1];"));

async function setup() {
  const chain = await Chain.create();
  for (const a of [ALICE, BOB, CAROL, OWNER]) await chain.fund(a, 10n ** 21n);
  const market = await chain.deploy(Market, [OWNER, CAROL, BOND_BPS, FEE_BPS, WINDOW], OWNER);
  return { chain, market };
}

async function post(chain: Chain, market: Address, reward = ETH) {
  const deadline = chain.timestamp + 7200n;
  const r = await chain.send(market, Market.abi, "postJob", [zeroAddress, reward, SPEC, "ipfs://spec", deadline], ALICE, reward);
  return r.result as bigint;
}

test("happy path in ETH: post -> claim -> submit -> finalize after window", async () => {
  const { chain, market } = await setup();
  const id = await post(chain, market);
  await chain.send(market, Market.abi, "claim", [id], BOB, ETH / 5n);
  await chain.send(market, Market.abi, "submitResult", [id, keccak256(toHex("counts")), "ipfs://result", "ibm_brisbane"], BOB);
  await expectRevert(chain.send(market, Market.abi, "finalize", [id], CAROL), "TooEarly");
  chain.advance(WINDOW + 1n);
  const before = await chain.balance(BOB);
  await chain.send(market, Market.abi, "finalize", [id], CAROL);
  const fee = ETH / 100n;
  assert.equal((await chain.balance(BOB)) - before, ETH - fee + ETH / 5n);
  assert.equal((await chain.read(market, Market.abi, "getJob", [id])).status, 5); // Completed
  assert.equal(await chain.read(market, Market.abi, "backendOf", [id]), "ibm_brisbane");
});

test("requester can accept early", async () => {
  const { chain, market } = await setup();
  const id = await post(chain, market);
  await chain.send(market, Market.abi, "claim", [id], BOB, ETH / 5n);
  await chain.send(market, Market.abi, "submitResult", [id, keccak256(toHex("r")), "u", "sim"], BOB);
  await expectRevert(chain.send(market, Market.abi, "accept", [id], BOB), "NotRequester");
  await chain.send(market, Market.abi, "accept", [id], ALICE);
});

test("dispute -> arbiter rules for requester: reward + bond refunded", async () => {
  const { chain, market } = await setup();
  const id = await post(chain, market);
  await chain.send(market, Market.abi, "claim", [id], BOB, ETH / 5n);
  await chain.send(market, Market.abi, "submitResult", [id, keccak256(toHex("bad")), "u", "sim"], BOB);
  await chain.send(market, Market.abi, "dispute", [id], ALICE);
  await expectRevert(chain.send(market, Market.abi, "finalize", [id], CAROL), "BadStatus");
  await expectRevert(chain.send(market, Market.abi, "resolve", [id, false], ALICE), "NotArbiter");
  const before = await chain.balance(ALICE);
  await chain.send(market, Market.abi, "resolve", [id, false], CAROL);
  assert.equal((await chain.balance(ALICE)) - before, ETH + ETH / 5n);
});

test("dispute after the window is rejected", async () => {
  const { chain, market } = await setup();
  const id = await post(chain, market);
  await chain.send(market, Market.abi, "claim", [id], BOB, ETH / 5n);
  await chain.send(market, Market.abi, "submitResult", [id, keccak256(toHex("r")), "u", "sim"], BOB);
  chain.advance(WINDOW + 1n);
  await expectRevert(chain.send(market, Market.abi, "dispute", [id], ALICE), "DeadlinePassed");
});

test("solver that misses the deadline is slashed", async () => {
  const { chain, market } = await setup();
  const id = await post(chain, market);
  await chain.send(market, Market.abi, "claim", [id], BOB, ETH / 5n);
  await expectRevert(chain.send(market, Market.abi, "cancel", [id], ALICE), "BadStatus");
  chain.advance(7201n);
  await expectRevert(chain.send(market, Market.abi, "submitResult", [id, keccak256(toHex("late")), "u", "sim"], BOB), "DeadlinePassed");
  const before = await chain.balance(ALICE);
  await chain.send(market, Market.abi, "cancel", [id], ALICE);
  assert.equal((await chain.balance(ALICE)) - before, ETH + ETH / 5n);
});

test("open job can be cancelled; wrong bond / value rejected", async () => {
  const { chain, market } = await setup();
  const id = await post(chain, market);
  await expectRevert(chain.send(market, Market.abi, "claim", [id], BOB, 1n), "BadValue");
  await chain.send(market, Market.abi, "cancel", [id], ALICE);
  await expectRevert(chain.send(market, Market.abi, "claim", [id], BOB, ETH / 5n), "BadStatus");
});

test("ERC-20 (USDG-like) rewards", async () => {
  const { chain, market } = await setup();
  const usd = await chain.deploy(USD, [], OWNER);
  const reward = 50_000_000n; // 50 USD, 6 decimals
  await chain.send(usd, USD.abi, "mint", [ALICE, reward], OWNER);
  await chain.send(usd, USD.abi, "mint", [BOB, reward], OWNER);
  await chain.send(usd, USD.abi, "approve", [market, reward], ALICE);
  await chain.send(usd, USD.abi, "approve", [market, reward], BOB);
  const id = (await chain.send(market, Market.abi, "postJob", [usd, reward, SPEC, "u", chain.timestamp + 100n], ALICE)).result;
  await expectRevert(chain.send(market, Market.abi, "claim", [id], BOB, 1n), "BadValue");
  await chain.send(market, Market.abi, "claim", [id], BOB);
  await chain.send(market, Market.abi, "submitResult", [id, keccak256(toHex("r")), "u", "sim"], BOB);
  await chain.send(market, Market.abi, "accept", [id], ALICE);
  const bond = (reward * 2000n) / 10000n;
  const fee = (reward * 100n) / 10000n;
  assert.equal(await chain.read(usd, USD.abi, "balanceOf", [BOB]), reward - bond + reward - fee + bond);
  assert.equal(await chain.read(usd, USD.abi, "balanceOf", [OWNER]), fee);
});
