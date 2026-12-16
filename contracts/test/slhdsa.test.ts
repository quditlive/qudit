import { test } from "node:test";
import assert from "node:assert/strict";
import { bytesToHex, hexToBytes, keccak256, toHex, type Address, type Hex } from "viem";
import { Chain, artifact, ALICE } from "./evm.ts";
import { keygenFromSeed, sign, verify, SLH_SIG_BYTES } from "../../shared/slhdsa.ts";

const Verifier = artifact("SLHDSAVerifier");
const SEED = keccak256(toHex("slh-dsa test seed — never use"));
const KEYS = keygenFromSeed(SEED);

let ctx: Promise<{ chain: Chain; v: Address }> | undefined;
function setup() {
  ctx ??= (async () => {
    const chain = await Chain.create();
    const v = await chain.deploy(Verifier, [], ALICE);
    return { chain, v };
  })();
  return ctx;
}

async function onchain(pk: Hex, msg: Hex, sig: Hex): Promise<boolean> {
  const { chain, v } = await setup();
  return chain.read(v, Verifier.abi, "verify", [pk, msg, sig]);
}

function randomHex(n: number): Hex {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(n)));
}

function flipBit(h: Hex, bit: number): Hex {
  const b = hexToBytes(h);
  b[bit >> 3] ^= 1 << (bit & 7);
  return bytesToHex(b);
}

// One signature reused by several tests (signing 128s in JS takes a while).
const MSG = toHex("break-glass recovery: rotate vault key");
const SIG = sign(KEYS.secretKey, MSG);

test("slh-dsa: keygenFromSeed is deterministic and sizes are right", () => {
  const again = keygenFromSeed(SEED);
  assert.equal(again.publicKey, KEYS.publicKey);
  assert.equal(again.secretKey, KEYS.secretKey);
  assert.equal(hexToBytes(KEYS.publicKey).length, 32);
  assert.equal(hexToBytes(KEYS.secretKey).length, 64);
  assert.equal(hexToBytes(SIG).length, SLH_SIG_BYTES);
  assert.ok(verify(KEYS.publicKey, MSG, SIG));
  assert.notEqual(keygenFromSeed(keccak256(SEED)).publicKey, KEYS.publicKey);
});

test("slh-dsa: valid signatures verify on-chain (empty, short, 1000-byte, random messages; hedged + deterministic)", async () => {
  assert.equal(await onchain(KEYS.publicKey, MSG, SIG), true);
  const msgs: Hex[] = ["0x", "0x00", randomHex(1000), randomHex(32), randomHex(77)];
  for (const [i, m] of msgs.entries()) {
    const s = sign(KEYS.secretKey, m, { deterministic: i % 2 === 1 });
    assert.ok(verify(KEYS.publicKey, m, s), "off-chain");
    assert.equal(await onchain(KEYS.publicKey, m, s), true, `message #${i} (${hexToBytes(m).length} bytes)`);
  }
  // A second, independent key pair.
  const k2 = keygenFromSeed(randomHex(32));
  const m2 = randomHex(200);
  assert.equal(await onchain(k2.publicKey, m2, sign(k2.secretKey, m2)), true);
  // Cross-key must fail.
  assert.equal(await onchain(k2.publicKey, MSG, SIG), false);
});

test("slh-dsa: any flipped bit in signature fails", async () => {
  const bits = SLH_SIG_BYTES * 8;
  // Every region: R, first/last FORS bytes, every hypertree layer, last byte; plus random positions.
  const positions = [0, 127, 128, 135, 1000, 128 + 2912 * 8 - 1, 128 + 2912 * 8];
  for (let l = 0; l < 7; l++) positions.push((16 + 2912 + l * 704) * 8 + 3, (16 + 2912 + l * 704 + 600) * 8 + 5);
  positions.push(bits - 1, bits - 8);
  for (let i = 0; i < 20; i++) positions.push(Math.floor(Math.random() * bits));
  for (const p of positions) {
    assert.equal(await onchain(KEYS.publicKey, MSG, flipBit(SIG, p)), false, `sig bit ${p}`);
  }
});

test("slh-dsa: any flipped bit in message or public key fails", async () => {
  const msgBits = hexToBytes(MSG).length * 8;
  for (let p = 0; p < msgBits; p += 7) {
    assert.equal(await onchain(KEYS.publicKey, flipBit(MSG, p), SIG), false, `msg bit ${p}`);
  }
  // Each on-chain verify takes ~1 s in the JS EVM, so sample pk bits: both halves (PK.seed, PK.root),
  // their edges, plus random positions.
  const pkBits = [0, 7, 8, 63, 64, 120, 127, 128, 135, 191, 192, 248, 255];
  for (let i = 0; i < 12; i++) pkBits.push(Math.floor(Math.random() * 256));
  for (const p of pkBits) {
    assert.equal(await onchain(flipBit(KEYS.publicKey, p), MSG, SIG), false, `pk bit ${p}`);
  }
  // Appending or dropping a byte of the message also fails.
  assert.equal(await onchain(KEYS.publicKey, (MSG + "00") as Hex, SIG), false);
  assert.equal(await onchain(KEYS.publicKey, MSG.slice(0, -2) as Hex, SIG), false);
});

test("slh-dsa: wrong lengths return false", async () => {
  assert.equal(await onchain(KEYS.publicKey, MSG, SIG.slice(0, -2) as Hex), false);
  assert.equal(await onchain(KEYS.publicKey, MSG, (SIG + "00") as Hex), false);
  assert.equal(await onchain(KEYS.publicKey, MSG, "0x"), false);
  assert.equal(await onchain(KEYS.publicKey.slice(0, -2) as Hex, MSG, SIG), false);
  assert.equal(await onchain((KEYS.publicKey + "00") as Hex, MSG, SIG), false);
  assert.equal(await onchain("0x", MSG, SIG), false);
  assert.equal(verify(KEYS.publicKey, MSG, SIG.slice(0, -2) as Hex), false);
});

test("slh-dsa: gas for one verify", async () => {
  const { chain, v } = await setup();
  const r = await chain.send(v, Verifier.abi, "verify", [KEYS.publicKey, MSG, SIG], ALICE);
  assert.equal(r.result, true);
  const big = randomHex(1000);
  const r2 = await chain.send(v, Verifier.abi, "verify", [KEYS.publicKey, big, sign(KEYS.secretKey, big)], ALICE);
  assert.equal(r2.result, true);
  console.log(`    SLH-DSA-SHA2-128s verify execution gas: ${r.gasUsed} (${hexToBytes(MSG).length}-byte msg), ${r2.gasUsed} (1000-byte msg)`);
  assert.ok(r.gasUsed < 3_000_000n);
});
