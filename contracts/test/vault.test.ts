import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, keccak256, toHex, type Address, type Hex } from "viem";
import { Chain, artifact, expectRevert, ALICE, BOB, CAROL } from "./evm.ts";
import {
  pkHash,
  recoverPkHash,
  sign,
  signApproval,
  signerDigest,
  vaultDigest,
  verify,
  findKeyIndex,
  type VaultCall,
  type VaultSignature,
} from "../../shared/wots.ts";
import { keygenFromSeed, sign as slhSign } from "../../shared/slhdsa.ts";
import { recoveryMessage, recoveryConfigHash } from "../../shared/wots.ts";

const Vault = artifact("QuantumVault");
const Factory = artifact("QuantumVaultFactory");
const Verifier = artifact("SLHDSAVerifier");
const Token = artifact("MockUSD");

const seedOf = (s: string) => keccak256(toHex(`test seed ${s} — never use`));
const S0 = seedOf("0");
const S1 = seedOf("1");
const S2 = seedOf("2");
const NO_RECOVERY = "0x" as Hex;

async function setup(masters: Hex[] = [S0], threshold = 1, recoveryKey: Hex = NO_RECOVERY, delay = 0n) {
  const chain = await Chain.create();
  await chain.fund(ALICE, 10n ** 21n);
  const verifier = await chain.deploy(Verifier, [], ALICE);
  const factory = await chain.deploy(Factory, [verifier], ALICE);
  chain.registerAbi(Vault.abi);
  const salt = keccak256(toHex("salt"));
  const signers = masters.map((m) => pkHash(m, 0n));
  const args = [signers, threshold, recoveryKey, delay, salt] as const;
  const predicted = (await chain.read(factory, Factory.abi, "predict", [...args])) as Address;
  await chain.send(factory, Factory.abi, "createVault", [...args], ALICE);
  return { chain, factory, verifier, vault: predicted, signers };
}

/** Sign at the vault's current nonce with the given (slot, master, keyIndex) signers. */
async function approve(chain: Chain, vault: Address, calls: VaultCall[], who: [number, Hex, bigint][]) {
  const nonce = (await chain.read(vault, Vault.abi, "nonce")) as bigint;
  const d = vaultDigest(chain.chainId, vault, nonce, calls);
  return who.map(([slot, master, k]) => signApproval(master, k, slot, d));
}

const exec = (chain: Chain, vault: Address, calls: VaultCall[], sigs: VaultSignature[]) =>
  chain.send(vault, Vault.abi, "execute", [calls, sigs], BOB);

test("wots: off-chain round trip; tampering, other keys and other digests fail", () => {
  const d = keccak256(toHex("hello"));
  const s = sign(S0, 3n, d);
  assert.equal(s.chains.length, 67);
  assert.ok(verify(pkHash(S0, 3n), d, s));
  assert.ok(!verify(pkHash(S0, 3n), keccak256(toHex("hellp")), s));
  assert.ok(!verify(pkHash(S0, 4n), d, s));
  const bad = { ...s, chains: [...s.chains] };
  bad.chains[66] = keccak256(bad.chains[66]);
  assert.ok(!verify(pkHash(S0, 3n), d, bad));
  assert.equal(findKeyIndex(S0, pkHash(S0, 5n)), 5n);
});

test("wots: extreme digests (all-zero and all-ones digits) verify", () => {
  for (const d of [("0x" + "00".repeat(32)) as Hex, ("0x" + "ff".repeat(32)) as Hex]) {
    const s = sign(S1, 0n, d);
    assert.equal(recoverPkHash(d, s), pkHash(S1, 0n));
  }
});

test("factory deploys at the predicted address with the signer set", async () => {
  const { chain, vault, signers } = await setup([S0, S1, S2], 2);
  assert.deepEqual(await chain.read(vault, Vault.abi, "signers"), signers);
  assert.equal(await chain.read(vault, Vault.abi, "threshold"), 2);
  assert.equal(await chain.read(vault, Vault.abi, "nonce"), 0n);
});

test("factory rejects bad configs", async () => {
  const chain = await Chain.create();
  await chain.fund(ALICE, 10n ** 21n);
  const factory = await chain.deploy(Factory, [ALICE], ALICE);
  chain.registerAbi(Vault.abi);
  const salt = keccak256(toHex("s"));
  await expectRevert(chain.send(factory, Factory.abi, "createVault", [[pkHash(S0, 0n)], 2, NO_RECOVERY, 0n, salt], ALICE), "BadConfig");
  await expectRevert(chain.send(factory, Factory.abi, "createVault", [[], 0, NO_RECOVERY, 0n, salt], ALICE), "BadConfig");
  await expectRevert(chain.send(factory, Factory.abi, "createVault", [[pkHash(S0, 0n)], 1, keccak256("0x01"), 60n, salt], ALICE), "BadConfig");
});

test("on-chain digests match the TypeScript digests", async () => {
  const { chain, vault } = await setup();
  const calls: VaultCall[] = [{ target: BOB, value: 5n, data: "0x1234" }];
  const d = await chain.read(vault, Vault.abi, "digest", [calls, 7n]);
  assert.equal(d, vaultDigest(chain.chainId, vault, 7n, calls));
  const next = pkHash(S0, 1n);
  assert.equal(await chain.read(vault, Vault.abi, "signerDigest", [d, 0, next]), signerDigest(d as Hex, 0, next));
});

test("1-of-1: sends ETH, rotates the key, and costs far less than Lamport", async () => {
  const { chain, vault } = await setup();
  await chain.fund(vault, 10n ** 18n);
  const calls: VaultCall[] = [{ target: CAROL, value: 12345n, data: "0x" }];
  const r = await exec(chain, vault, calls, await approve(chain, vault, calls, [[0, S0, 0n]]));
  assert.equal(await chain.balance(CAROL), 12345n);
  assert.equal(await chain.read(vault, Vault.abi, "nonce"), 1n);
  assert.deepEqual(await chain.read(vault, Vault.abi, "signers"), [pkHash(S0, 1n)]);
  console.log(`    execute (1-of-1 WOTS+) gas: ${r.gasUsed}`);
  assert.ok(r.gasUsed < 300_000n, `gas ${r.gasUsed}`);

  // Second execution with the next key.
  const calls2: VaultCall[] = [{ target: CAROL, value: 1n, data: "0x" }];
  await exec(chain, vault, calls2, await approve(chain, vault, calls2, [[0, S0, 1n]]));
  assert.equal(await chain.balance(CAROL), 12346n);
});

test("a used key, a replayed signature and a wrong-batch signature are all rejected", async () => {
  const { chain, vault } = await setup();
  await chain.fund(vault, 10n ** 18n);
  const calls: VaultCall[] = [{ target: CAROL, value: 1n, data: "0x" }];
  const sigs = await approve(chain, vault, calls, [[0, S0, 0n]]);
  await exec(chain, vault, calls, sigs);
  await expectRevert(exec(chain, vault, calls, sigs), "BadSignature"); // replay
  const other: VaultCall[] = [{ target: BOB, value: 1n, data: "0x" }];
  const reused = await approve(chain, vault, other, [[0, S0, 0n]]); // burned key
  await expectRevert(exec(chain, vault, other, reused), "BadSignature");
  const good = await approve(chain, vault, other, [[0, S0, 1n]]);
  await expectRevert(exec(chain, vault, calls, good), "BadSignature"); // signed `other`, submitted `calls`
});

test("2-of-3 multisig: needs two distinct ordered slots; only signing slots rotate", async () => {
  const { chain, vault, signers } = await setup([S0, S1, S2], 2);
  await chain.fund(vault, 10n ** 18n);
  const calls: VaultCall[] = [{ target: CAROL, value: 7n, data: "0x" }];

  await expectRevert(exec(chain, vault, calls, await approve(chain, vault, calls, [[1, S1, 0n]])), "NotEnoughSignatures");
  const dup = await approve(chain, vault, calls, [[1, S1, 0n]]);
  await expectRevert(exec(chain, vault, calls, [dup[0], dup[0]]), "BadSignature");
  const unordered = await approve(chain, vault, calls, [[2, S2, 0n], [0, S0, 0n]]);
  await expectRevert(exec(chain, vault, calls, unordered), "BadSignature");
  const wrongSlot = await approve(chain, vault, calls, [[0, S1, 0n], [2, S2, 0n]]);
  await expectRevert(exec(chain, vault, calls, wrongSlot), "BadSignature");

  const r = await exec(chain, vault, calls, await approve(chain, vault, calls, [[0, S0, 0n], [2, S2, 0n]]));
  console.log(`    execute (2-of-3 WOTS+) gas: ${r.gasUsed}`);
  assert.equal(await chain.balance(CAROL), 7n);
  assert.deepEqual(await chain.read(vault, Vault.abi, "signers"), [pkHash(S0, 1n), signers[1], pkHash(S2, 1n)]);

  // Slot 1 never signed, so it still uses key #0; slot 0 now uses key #1.
  const calls2: VaultCall[] = [{ target: CAROL, value: 1n, data: "0x" }];
  await exec(chain, vault, calls2, await approve(chain, vault, calls2, [[0, S0, 1n], [1, S1, 0n]]));
  assert.equal(await chain.balance(CAROL), 8n);
});

test("failed calls roll back the batch but still burn the key", async () => {
  const { chain, vault } = await setup();
  await chain.fund(vault, 100n);
  const calls: VaultCall[] = [
    { target: CAROL, value: 50n, data: "0x" },
    { target: CAROL, value: 500n, data: "0x" }, // insufficient balance
  ];
  const r = await exec(chain, vault, calls, await approve(chain, vault, calls, [[0, S0, 0n]]));
  const ev = r.logs.find((l) => l.eventName === "Executed");
  assert.equal(ev?.args.success, false);
  assert.equal(await chain.balance(CAROL), 0n);
  assert.equal(await chain.read(vault, Vault.abi, "nonce"), 1n);
  assert.deepEqual(await chain.read(vault, Vault.abi, "signers"), [pkHash(S0, 1n)]);
});

test("ERC-20 transfer, signer-set change and ERC-1271 approvals go through execute", async () => {
  const { chain, vault } = await setup();
  const token = await chain.deploy(Token, [], ALICE);
  await chain.send(token, Token.abi, "mint", [vault, 1000n], ALICE);
  const transfer = encodeFunctionData({ abi: Token.abi, functionName: "transfer", args: [CAROL, 250n] });
  const msgHash = keccak256(toHex("off-chain order #1"));
  const calls: VaultCall[] = [
    { target: token, value: 0n, data: transfer },
    { target: vault, value: 0n, data: encodeFunctionData({ abi: Vault.abi, functionName: "approveHash", args: [msgHash, true] }) },
  ];
  assert.equal(await chain.read(vault, Vault.abi, "isValidSignature", [msgHash, "0x"]), "0xffffffff");
  await exec(chain, vault, calls, await approve(chain, vault, calls, [[0, S0, 0n]]));
  assert.equal(await chain.read(token, Token.abi, "balanceOf", [CAROL]), 250n);
  assert.equal(await chain.read(vault, Vault.abi, "isValidSignature", [msgHash, "0x"]), "0x1626ba7e");

  // Upgrade 1-of-1 to 2-of-2 (S1 key #0 + S2 key #0).
  const newSet = [pkHash(S1, 0n), pkHash(S2, 0n)];
  const set: VaultCall[] = [{ target: vault, value: 0n, data: encodeFunctionData({ abi: Vault.abi, functionName: "setSigners", args: [newSet, 2] }) }];
  await exec(chain, vault, set, await approve(chain, vault, set, [[0, S0, 1n]]));
  assert.deepEqual(await chain.read(vault, Vault.abi, "signers"), newSet);
  assert.equal(await chain.read(vault, Vault.abi, "threshold"), 2);
});

test("admin functions are self-only", async () => {
  const { chain, vault } = await setup();
  await expectRevert(chain.send(vault, Vault.abi, "setSigners", [[pkHash(S1, 0n)], 1], ALICE), "OnlySelf");
  await expectRevert(chain.send(vault, Vault.abi, "approveHash", [keccak256("0x01"), true], ALICE), "OnlySelf");
  await expectRevert(chain.send(vault, Vault.abi, "runCalls", [[]], ALICE), "OnlySelf");
  await expectRevert(chain.send(vault, Vault.abi, "startRecovery", [[pkHash(S1, 0n)], 1, "0x"], ALICE), "NoRecovery");
});

// ---------------------------------------------------------------- break-glass recovery (SLH-DSA)


const RECOVERY = keygenFromSeed(keccak256(toHex("recovery seed — never use")));
const DAY = 86400n;

test("recovery: SLH-DSA key starts a timelocked signer replacement; anyone finalizes after the delay", async () => {
  const { chain, vault } = await setup([S0], 1, RECOVERY.publicKey, 2n * DAY);
  assert.equal(await chain.read(vault, Vault.abi, "recoveryKey"), RECOVERY.publicKey);
  const newSet = [pkHash(S1, 0n), pkHash(S2, 0n)];
  const msg = recoveryMessage(chain.chainId, vault, 0n, newSet, 2);
  assert.equal(await chain.read(vault, Vault.abi, "recoveryMessage", [newSet, 2, 0n]), msg);

  const sig = slhSign(RECOVERY.secretKey, msg);
  await expectRevert(chain.send(vault, Vault.abi, "startRecovery", [newSet, 1, sig], CAROL), "BadSignature");
  const r = await chain.send(vault, Vault.abi, "startRecovery", [newSet, 2, sig], CAROL);
  console.log(`    startRecovery (SLH-DSA verify) gas: ${r.gasUsed}`);
  const p = await chain.read(vault, Vault.abi, "pendingRecovery");
  assert.equal(p[0], recoveryConfigHash(newSet, 2));
  await expectRevert(chain.send(vault, Vault.abi, "startRecovery", [newSet, 2, sig], CAROL), "RecoveryPending");
  await expectRevert(chain.send(vault, Vault.abi, "finalizeRecovery", [newSet, 2], CAROL), "TooEarly");
  chain.advance(2n * DAY);
  await expectRevert(chain.send(vault, Vault.abi, "finalizeRecovery", [newSet, 1], CAROL), "BadConfig");
  await chain.send(vault, Vault.abi, "finalizeRecovery", [newSet, 2], CAROL);
  assert.deepEqual(await chain.read(vault, Vault.abi, "signers"), newSet);
  assert.equal(await chain.read(vault, Vault.abi, "threshold"), 2);
  // The same signature cannot be replayed: the recovery nonce moved on.
  await expectRevert(chain.send(vault, Vault.abi, "startRecovery", [newSet, 2, sig], CAROL), "BadSignature");
});

test("recovery: current signers can cancel a pending recovery during the delay", async () => {
  const { chain, vault } = await setup([S0], 1, RECOVERY.publicKey, DAY);
  const thief = [pkHash(S2, 0n)];
  const sig = slhSign(RECOVERY.secretKey, recoveryMessage(chain.chainId, vault, 0n, thief, 1));
  await chain.send(vault, Vault.abi, "startRecovery", [thief, 1, sig], CAROL);
  const cancel: VaultCall[] = [{ target: vault, value: 0n, data: encodeFunctionData({ abi: Vault.abi, functionName: "cancelRecovery" }) }];
  const r = await exec(chain, vault, cancel, await approve(chain, vault, cancel, [[0, S0, 0n]]));
  assert.equal(r.logs.find((l) => l.eventName === "Executed")?.args.success, true);
  chain.advance(DAY);
  await expectRevert(chain.send(vault, Vault.abi, "finalizeRecovery", [thief, 1], CAROL), "NoRecovery");
  assert.deepEqual(await chain.read(vault, Vault.abi, "signers"), [pkHash(S0, 1n)]);
});
