import { test } from "node:test";
import assert from "node:assert/strict";
import { sha256, keccak256, toHex, zeroAddress, type Address, type Hex } from "viem";
import { Chain, artifact, expectRevert, ALICE, BOB, CAROL } from "./evm.ts";

const Swap = artifact("QuantumSwap");
const USD = artifact("MockUSD");
const NFT = artifact("MockNFT");
const Multi = artifact("MockMulti");
const ETH = 10n ** 18n;
const K = { ETH: 0, ERC20: 1, ERC721: 2, ERC1155: 3 };

const asset = (kind: number, token: Address, id: bigint, amount: bigint) => ({ kind, token, id, amount });
const eth = (amount: bigint) => asset(K.ETH, zeroAddress, 0n, amount);

async function setup() {
  const chain = await Chain.create();
  for (const a of [ALICE, BOB, CAROL]) await chain.fund(a, 10n ** 21n);
  const swap = await chain.deploy(Swap, [], ALICE);
  const usd = await chain.deploy(USD, [], ALICE);
  const nft = await chain.deploy(NFT, [], ALICE);
  const multi = await chain.deploy(Multi, [], ALICE);
  return { chain, swap, usd, nft, multi };
}

const SECRET = keccak256(toHex("swap secret")) as Hex;
const HASHLOCK = sha256(SECRET);

test("HTLC: recipient claims with the sha256 preimage, secret is published", async () => {
  const { chain, swap } = await setup();
  const tl = chain.timestamp + 3600n;
  const id = (await chain.send(swap, Swap.abi, "lock", [eth(ETH), BOB, HASHLOCK, tl], ALICE, ETH)).result;
  await expectRevert(chain.send(swap, Swap.abi, "claim", [id, keccak256(toHex("nope"))], CAROL), "WrongSecret");
  await expectRevert(chain.send(swap, Swap.abi, "refund", [id], ALICE), "TooEarly");
  const before = await chain.balance(BOB);
  await chain.send(swap, Swap.abi, "claim", [id, SECRET], CAROL); // anyone can relay
  assert.equal((await chain.balance(BOB)) - before, ETH);
  assert.equal(await chain.read(swap, Swap.abi, "secretOf", [id]), SECRET);
  await expectRevert(chain.send(swap, Swap.abi, "claim", [id, SECRET], CAROL), "NotFound");
});

test("HTLC: sender refunds after the timelock; claim is then impossible", async () => {
  const { chain, swap, usd } = await setup();
  await chain.send(usd, USD.abi, "mint", [ALICE, 500n], ALICE);
  await chain.send(usd, USD.abi, "approve", [swap, 500n], ALICE);
  const id = (await chain.send(swap, Swap.abi, "lock", [asset(K.ERC20, usd, 0n, 500n), BOB, HASHLOCK, chain.timestamp + 60n], ALICE)).result;
  chain.advance(61n);
  await expectRevert(chain.send(swap, Swap.abi, "claim", [id, SECRET], BOB), "Expired");
  await chain.send(swap, Swap.abi, "refund", [id], CAROL);
  assert.equal(await chain.read(usd, USD.abi, "balanceOf", [ALICE]), 500n);
});

test("offer book: NFT for ETH, full fill only", async () => {
  const { chain, swap, nft } = await setup();
  await chain.send(nft, NFT.abi, "mint", [ALICE, 7n], ALICE);
  await chain.send(nft, NFT.abi, "approve", [swap, 7n], ALICE);
  const id = (await chain.send(swap, Swap.abi, "makeOffer", [asset(K.ERC721, nft, 7n, 1n), eth(ETH), zeroAddress, chain.timestamp + 3600n], ALICE)).result;
  assert.equal(await chain.read(nft, NFT.abi, "ownerOf", [7n]), swap);
  await expectRevert(chain.send(swap, Swap.abi, "fill", [id, ETH / 2n], BOB, ETH / 2n), "BadParams");
  const before = await chain.balance(ALICE);
  await chain.send(swap, Swap.abi, "fill", [id, ETH], BOB, ETH);
  assert.equal(await chain.read(nft, NFT.abi, "ownerOf", [7n]), BOB);
  assert.equal((await chain.balance(ALICE)) - before, ETH);
  assert.equal((await chain.read(swap, Swap.abi, "getOffer", [id])).open, false);
});

test("offer book: ERC-20 for ETH fills partially pro rata, then completes", async () => {
  const { chain, swap, usd } = await setup();
  await chain.send(usd, USD.abi, "mint", [ALICE, 1000n], ALICE);
  await chain.send(usd, USD.abi, "approve", [swap, 1000n], ALICE);
  const id = (await chain.send(swap, Swap.abi, "makeOffer", [asset(K.ERC20, usd, 0n, 1000n), eth(4n * ETH), zeroAddress, chain.timestamp + 3600n], ALICE)).result;
  await chain.send(swap, Swap.abi, "fill", [id, ETH], BOB, ETH);
  assert.equal(await chain.read(usd, USD.abi, "balanceOf", [BOB]), 250n);
  await chain.send(swap, Swap.abi, "fill", [id, 3n * ETH], CAROL, 3n * ETH);
  assert.equal(await chain.read(usd, USD.abi, "balanceOf", [CAROL]), 750n);
  assert.equal(await chain.read(usd, USD.abi, "balanceOf", [swap]), 0n);
});

test("offer book: private taker, ERC-1155 for ERC-20, expiry and cancel", async () => {
  const { chain, swap, usd, multi } = await setup();
  await chain.send(multi, Multi.abi, "mint", [ALICE, 1n, 10n], ALICE);
  await chain.send(multi, Multi.abi, "setApprovalForAll", [swap, true], ALICE);
  await chain.send(usd, USD.abi, "mint", [BOB, 100n], ALICE);
  await chain.send(usd, USD.abi, "approve", [swap, 100n], BOB);

  const give = asset(K.ERC1155, multi, 1n, 10n);
  const id = (await chain.send(swap, Swap.abi, "makeOffer", [give, asset(K.ERC20, usd, 0n, 100n), BOB, chain.timestamp + 3600n], ALICE)).result;
  await expectRevert(chain.send(swap, Swap.abi, "fill", [id, 100n], CAROL), "NotAllowed");
  await chain.send(swap, Swap.abi, "fill", [id, 100n], BOB);
  assert.equal(await chain.read(multi, Multi.abi, "balanceOf", [BOB, 1n]), 10n);
  assert.equal(await chain.read(usd, USD.abi, "balanceOf", [ALICE]), 100n);

  const id2 = (await chain.send(swap, Swap.abi, "makeOffer", [eth(ETH), asset(K.ERC20, usd, 0n, 1n), zeroAddress, chain.timestamp + 60n], ALICE, ETH)).result;
  await expectRevert(chain.send(swap, Swap.abi, "cancelOffer", [id2], CAROL), "NotAllowed");
  chain.advance(61n);
  await expectRevert(chain.send(swap, Swap.abi, "fill", [id2, 1n], BOB), "Expired");
  const before = await chain.balance(ALICE);
  await chain.send(swap, Swap.abi, "cancelOffer", [id2], CAROL); // anyone may clean up after expiry
  assert.equal((await chain.balance(ALICE)) - before, ETH);
});

test("asset validation", async () => {
  const { chain, swap, usd } = await setup();
  const tl = chain.timestamp + 60n;
  await expectRevert(chain.send(swap, Swap.abi, "lock", [eth(ETH), BOB, HASHLOCK, tl], ALICE, ETH - 1n), "BadValue");
  await expectRevert(chain.send(swap, Swap.abi, "lock", [asset(K.ETH, usd, 0n, 1n), BOB, HASHLOCK, tl], ALICE, 1n), "BadAsset");
  await expectRevert(chain.send(swap, Swap.abi, "lock", [asset(K.ERC721, usd, 1n, 2n), BOB, HASHLOCK, tl], ALICE), "BadAsset");
  await expectRevert(chain.send(swap, Swap.abi, "makeOffer", [eth(1n), eth(2n), zeroAddress, tl], ALICE, 1n), "SameAsset");
});
