import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, keccak256, toHex, type Address, type Hex } from "viem";
import { Chain, artifact, expectRevert, ALICE, BOB } from "./evm.ts";
import { pkHash, sign, signVaultExecution, verify, vaultDigest, type VaultCall } from "../../shared/lamport.ts";

const Vault = artifact("QuantumVault");
const Factory = artifact("QuantumVaultFactory");
const SEED = keccak256(toHex("test seed — never use"));

async function setup() {
  const chain = await Chain.create();
  await chain.fund(ALICE, 10n ** 21n);
  const factory = await chain.deploy(Factory, [], ALICE);
  chain.registerAbi(Vault.abi);
  const salt = keccak256(toHex("salt"));
  const pk0 = pkHash(SEED, 0n);
  const predicted = (await chain.read(factory, Factory.abi, "predict", [pk0, salt])) as Address;
  await chain.send(factory, Factory.abi, "createVault", [pk0, salt], ALICE);
  return { chain, factory, vault: predicted, salt, pk0 };
}

async function exec(chain: Chain, vault: Address, calls: VaultCall[], from: Address = BOB) {
  const nonce = (await chain.read(vault, Vault.abi, "nonce")) as bigint;
  const s = signVaultExecution(SEED, chain.chainId, vault, nonce, calls);
  return chain.send(vault, Vault.abi, "execute", [s.calls, s.nextPkHash, s.sig, s.other], from);
}

test("lamport: off-chain sign/verify round trip, and tampering fails", () => {
  const d = keccak256(toHex("hello"));
  const s = sign(SEED, 7n, d);
  assert.ok(verify(pkHash(SEED, 7n), d, s));
  assert.ok(!verify(pkHash(SEED, 7n), keccak256(toHex("hellp")), s));
  assert.ok(!verify(pkHash(SEED, 8n), d, s));
});

test("factory deploys at the predicted address with the initial key", async () => {
  const { chain, vault, pk0 } = await setup();
  assert.equal(await chain.read(vault, Vault.abi, "pkHash"), pk0);
  assert.equal(await chain.read(vault, Vault.abi, "nonce"), 0n);
});

test("on-chain digest matches the TypeScript digest", async () => {
  const { chain, vault } = await setup();
  const calls: VaultCall[] = [{ target: BOB, value: 5n, data: "0x1234" }];
  const next = pkHash(SEED, 1n);
  const onchain = await chain.read(vault, Vault.abi, "digest", [calls, next, 0n]);
  assert.equal(onchain, vaultDigest(chain.chainId, vault, 0n, calls, next));
});

test("execute: sends ETH, rotates key, any relayer can submit", async () => {
  const { chain, vault } = await setup();
  await chain.fund(vault, 10n ** 18n);
  const before = await chain.balance(BOB);
  const r = await exec(chain, vault, [{ target: BOB, value: 10n ** 17n, data: "0x" }], ALICE);
  assert.equal(r.result, true);
  assert.equal((await chain.balance(BOB)) - before, 10n ** 17n);
  assert.equal(await chain.read(vault, Vault.abi, "nonce"), 1n);
  assert.equal(await chain.read(vault, Vault.abi, "pkHash"), pkHash(SEED, 1n));
  console.log(`    execute (1 ETH transfer) execution gas: ${r.gasUsed}`);

  // second execution uses key #1
  const r2 = await exec(chain, vault, [{ target: BOB, value: 1n, data: "0x" }]);
  assert.equal(r2.result, true);
  assert.equal(await chain.read(vault, Vault.abi, "nonce"), 2n);
});

test("replaying a used signature fails", async () => {
  const { chain, vault } = await setup();
  await chain.fund(vault, 10n ** 18n);
  const calls: VaultCall[] = [{ target: BOB, value: 1n, data: "0x" }];
  const s = signVaultExecution(SEED, chain.chainId, vault, 0n, calls);
  await chain.send(vault, Vault.abi, "execute", [s.calls, s.nextPkHash, s.sig, s.other], BOB);
  await expectRevert(chain.send(vault, Vault.abi, "execute", [s.calls, s.nextPkHash, s.sig, s.other], BOB), "BadSignature");
});

test("a relayer cannot change the calls or the next key", async () => {
  const { chain, vault } = await setup();
  await chain.fund(vault, 10n ** 18n);
  const s = signVaultExecution(SEED, chain.chainId, vault, 0n, [{ target: BOB, value: 1n, data: "0x" }]);
  await expectRevert(
    chain.send(vault, Vault.abi, "execute", [[{ target: ALICE, value: 10n ** 18n, data: "0x" }], s.nextPkHash, s.sig, s.other], BOB),
    "BadSignature",
  );
  const evilKey = pkHash(keccak256(toHex("attacker")), 0n);
  await expectRevert(chain.send(vault, Vault.abi, "execute", [s.calls, evilKey, s.sig, s.other], BOB), "BadSignature");
});

test("failed calls roll back atomically but the key still rotates", async () => {
  const { chain, vault } = await setup();
  await chain.fund(vault, 100n);
  // first call succeeds, second asks for more ETH than the vault holds -> whole batch reverts
  const r = await exec(chain, vault, [
    { target: BOB, value: 50n, data: "0x" },
    { target: BOB, value: 10n ** 18n, data: "0x" },
  ]);
  assert.equal(r.result, false);
  assert.equal(await chain.balance(vault), 100n); // first transfer rolled back
  assert.equal(await chain.read(vault, Vault.abi, "nonce"), 1n);
  assert.equal(await chain.read(vault, Vault.abi, "pkHash"), pkHash(SEED, 1n));
  assert.ok(r.logs.some((l) => l.eventName === "Executed" && l.args.success === false));
});

test("runCalls cannot be called from outside", async () => {
  const { chain, vault } = await setup();
  await expectRevert(chain.send(vault, Vault.abi, "runCalls", [[]], BOB), "OnlySelf");
});

test("zero next key is rejected", async () => {
  const { chain, vault } = await setup();
  const s = signVaultExecution(SEED, chain.chainId, vault, 0n, []);
  await expectRevert(
    chain.send(vault, Vault.abi, "execute", [[], "0x" + "00".repeat(32) as Hex, s.sig, s.other], BOB),
    "ZeroKey",
  );
});

test("createVault is idempotent", async () => {
  const { chain, factory, vault, salt, pk0 } = await setup();
  const r = await chain.send(factory, Factory.abi, "createVault", [pk0, salt], BOB);
  assert.equal(r.result, vault);
});

test("vault can call contracts (calldata passthrough)", async () => {
  const { chain, vault } = await setup();
  // vault calls its own factory-less view through another vault deployment: use Factory.predict as a target
  const chain2 = chain;
  const factory2 = await chain2.deploy(Factory, [], ALICE);
  const data = encodeFunctionData({ abi: Factory.abi, functionName: "predict", args: [pkHash(SEED, 9n), keccak256(toHex("x"))] });
  const r = await exec(chain, vault, [{ target: factory2, value: 0n, data }]);
  assert.equal(r.result, true);
});
