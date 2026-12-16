// Local Ethereum JSON-RPC devnet on @ethereumjs/vm (pure JS).
// Exists because Anvil/Hardhat's native binaries are blocked on this machine.
// One transaction per block, instant mining, chain id 31337, Cancun rules.
//
//   node scripts/devnet.mjs            -> http://127.0.0.1:8545
//
// Extra methods: evm_increaseTime [seconds], evm_mine.
// Pre-funded accounts use the well-known public dev keys (never use them anywhere real).
import http from "node:http";
import { createVM, runTx } from "@ethereumjs/vm";
import { createBlock } from "@ethereumjs/block";
import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common";
import { createTxFromRLP } from "@ethereumjs/tx";
import { createAccount, createAddressFromString, bytesToHex, hexToBytes } from "@ethereumjs/util";
import { privateKeyToAccount } from "viem/accounts";

const PORT = Number(process.env.PORT ?? 8545);
const CHAIN_ID = 31337n;
const BASE_FEE = 1_000_000n; // 0.001 gwei
const DEV_KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
];

const common = createCustomCommon({ chainId: Number(CHAIN_ID) }, Mainnet, { hardfork: Hardfork.Cancun });
const vm = await createVM({ common });
for (const k of DEV_KEYS) {
  const a = privateKeyToAccount(k).address;
  await vm.stateManager.putAccount(createAddressFromString(a), createAccount({ balance: 10_000n * 10n ** 18n, nonce: 0n }));
}

let number = 0n;
let timeOffset = 0n;
const now = () => BigInt(Math.floor(Date.now() / 1000)) + timeOffset;
let lastTs = now();
const blocks = [{ number: 0n, timestamp: lastTs, hash: "0x" + "00".repeat(31) + "01", txs: [] }];
const receipts = new Map();
const txs = new Map();
const logs = [];

const hex = (n) => "0x" + BigInt(n).toString(16);
const header = (n, ts) => createBlock({ header: { number: n, timestamp: ts, gasLimit: 60_000_000n, baseFeePerGas: BASE_FEE, coinbase: "0x" + "00".repeat(20) } }, { common });
const blockHash = (n) => "0x" + n.toString(16).padStart(64, "0");

function nextBlock() {
  number += 1n;
  lastTs = now() > lastTs ? now() : lastTs + 1n;
  const b = { number, timestamp: lastTs, hash: blockHash(number), txs: [] };
  blocks.push(b);
  return b;
}

function rpcBlock(b, full) {
  return {
    number: hex(b.number),
    hash: b.hash,
    parentHash: b.number ? blockHash(b.number - 1n) : "0x" + "00".repeat(32),
    timestamp: hex(b.timestamp),
    gasLimit: hex(60_000_000n),
    gasUsed: "0x0",
    baseFeePerGas: hex(BASE_FEE),
    miner: "0x" + "00".repeat(20),
    difficulty: "0x0",
    totalDifficulty: "0x0",
    extraData: "0x",
    nonce: "0x0000000000000000",
    mixHash: "0x" + "00".repeat(32),
    sha3Uncles: "0x" + "00".repeat(32),
    logsBloom: "0x" + "00".repeat(256),
    transactionsRoot: "0x" + "00".repeat(32),
    stateRoot: "0x" + "00".repeat(32),
    receiptsRoot: "0x" + "00".repeat(32),
    size: "0x0",
    uncles: [],
    transactions: full ? b.txs.map((h) => txs.get(h)) : b.txs,
  };
}

function blockByTag(tag) {
  if (tag === undefined || tag === "latest" || tag === "pending" || tag === "safe" || tag === "finalized") return blocks[blocks.length - 1];
  if (tag === "earliest") return blocks[0];
  return blocks[Number(BigInt(tag))];
}

async function simulate(call) {
  await vm.stateManager.checkpoint();
  try {
    const res = await vm.evm.runCall({
      caller: createAddressFromString(call.from ?? "0x" + "00".repeat(20)),
      to: call.to ? createAddressFromString(call.to) : undefined,
      data: hexToBytes(call.data ?? call.input ?? "0x"),
      value: BigInt(call.value ?? 0),
      gasLimit: BigInt(call.gas ?? 50_000_000),
      block: header(number + 1n, lastTs + 1n),
      skipBalance: true,
    });
    return res;
  } finally {
    await vm.stateManager.revert();
  }
}

function revertError(execResult) {
  const data = bytesToHex(execResult.returnValue);
  const e = new Error(`execution reverted`);
  e.code = 3;
  e.data = data;
  return e;
}

const methods = {
  eth_chainId: () => hex(CHAIN_ID),
  net_version: () => CHAIN_ID.toString(),
  eth_blockNumber: () => hex(number),
  eth_gasPrice: () => hex(BASE_FEE * 2n),
  eth_maxPriorityFeePerGas: () => hex(1n),
  eth_feeHistory: () => ({ oldestBlock: hex(number), baseFeePerGas: [hex(BASE_FEE), hex(BASE_FEE)], gasUsedRatio: [0], reward: [["0x1"]] }),
  eth_accounts: () => DEV_KEYS.map((k) => privateKeyToAccount(k).address),
  eth_getBalance: async ([a]) => hex((await vm.stateManager.getAccount(createAddressFromString(a)))?.balance ?? 0n),
  eth_getTransactionCount: async ([a]) => hex((await vm.stateManager.getAccount(createAddressFromString(a)))?.nonce ?? 0n),
  eth_getCode: async ([a]) => bytesToHex(await vm.stateManager.getCode(createAddressFromString(a))),
  eth_getBlockByNumber: ([tag, full]) => {
    const b = blockByTag(tag);
    return b ? rpcBlock(b, full) : null;
  },
  eth_getBlockByHash: ([h, full]) => {
    const b = blocks.find((x) => x.hash === h);
    return b ? rpcBlock(b, full) : null;
  },
  eth_call: async ([call]) => {
    const r = await simulate(call);
    if (r.execResult.exceptionError) throw revertError(r.execResult);
    return bytesToHex(r.execResult.returnValue);
  },
  eth_estimateGas: async ([call]) => {
    const r = await simulate(call);
    if (r.execResult.exceptionError) throw revertError(r.execResult);
    const data = hexToBytes(call.data ?? call.input ?? "0x");
    let intrinsic = 21000n + (call.to ? 0n : 32000n + 2n * BigInt(Math.ceil(data.length / 32)));
    for (const b of data) intrinsic += b === 0 ? 4n : 16n;
    return hex(((r.execResult.executionGasUsed + intrinsic) * 14n) / 10n + 10_000n);
  },
  eth_sendRawTransaction: async ([raw]) => {
    const tx = createTxFromRLP(hexToBytes(raw), { common });
    const b = nextBlock();
    const res = await runTx(vm, { tx, block: header(b.number, b.timestamp), skipBlockGasLimitValidation: true });
    const hash = bytesToHex(tx.hash());
    const from = tx.getSenderAddress().toString();
    const failed = !!res.execResult.exceptionError;
    const txLogs = (res.receipt.logs ?? []).map(([addr, topics, data], i) => ({
      address: bytesToHex(addr),
      topics: topics.map(bytesToHex),
      data: bytesToHex(data),
      blockNumber: hex(b.number),
      blockHash: b.hash,
      transactionHash: hash,
      transactionIndex: "0x0",
      logIndex: hex(i),
      removed: false,
    }));
    logs.push(...txLogs);
    b.txs.push(hash);
    const j = tx.toJSON();
    txs.set(hash, { ...j, hash, from, blockNumber: hex(b.number), blockHash: b.hash, transactionIndex: "0x0", input: j.data, type: hex(tx.type) });
    receipts.set(hash, {
      transactionHash: hash,
      transactionIndex: "0x0",
      blockHash: b.hash,
      blockNumber: hex(b.number),
      from,
      to: tx.to ? tx.to.toString() : null,
      cumulativeGasUsed: hex(res.totalGasSpent),
      gasUsed: hex(res.totalGasSpent),
      effectiveGasPrice: hex(BASE_FEE + 1n),
      contractAddress: res.createdAddress ? res.createdAddress.toString() : null,
      logs: txLogs,
      logsBloom: "0x" + "00".repeat(256),
      status: failed ? "0x0" : "0x1",
      type: hex(tx.type),
    });
    console.log(`block ${b.number}  ${failed ? "REVERT" : "ok    "}  gas ${res.totalGasSpent}  ${hash}`);
    return hash;
  },
  eth_getTransactionReceipt: ([h]) => receipts.get(h) ?? null,
  eth_getTransactionByHash: ([h]) => txs.get(h) ?? null,
  eth_getLogs: ([f]) => {
    const from = f.fromBlock && f.fromBlock !== "earliest" ? BigInt(blockByTag(f.fromBlock)?.number ?? 0n) : 0n;
    const to = f.toBlock ? BigInt(blockByTag(f.toBlock)?.number ?? number) : number;
    const addrs = f.address ? [f.address].flat().map((a) => a.toLowerCase()) : null;
    return logs.filter((l) => {
      const bn = BigInt(l.blockNumber);
      if (bn < from || bn > to) return false;
      if (addrs && !addrs.includes(l.address.toLowerCase())) return false;
      return (f.topics ?? []).every((t, i) => t === null || (Array.isArray(t) ? t.includes(l.topics[i]) : l.topics[i] === t));
    });
  },
  evm_increaseTime: ([s]) => {
    timeOffset += BigInt(s);
    return hex(timeOffset);
  },
  evm_mine: () => {
    nextBlock();
    return "0x0";
  },
};

let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

http
  .createServer((req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST" });
      return res.end();
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      const handle = async (m) => {
        try {
          const fn = methods[m.method];
          if (!fn) throw Object.assign(new Error(`method ${m.method} not supported`), { code: -32601 });
          return { jsonrpc: "2.0", id: m.id, result: await fn(m.params ?? []) };
        } catch (e) {
          if (e.code !== 3) console.error(`${m.method} failed: ${e.message}`, process.env.DEVNET_DEBUG ? e.stack : "");
          return { jsonrpc: "2.0", id: m.id, error: { code: e.code ?? -32000, message: e.message, data: e.data } };
        }
      };
      let msg;
      try {
        msg = JSON.parse(body);
      } catch {
        res.writeHead(400);
        return res.end();
      }
      const out = await serial(async () => {
        if (!Array.isArray(msg)) return handle(msg);
        const r = [];
        for (const m of msg) r.push(await handle(m));
        return r;
      });
      res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
      res.end(JSON.stringify(out, (_, v) => (typeof v === "bigint" ? hex(v) : v)));
    });
  })
  .listen(PORT, "127.0.0.1", () => {
    console.log(`devnet on http://127.0.0.1:${PORT} (chain ${CHAIN_ID})`);
    DEV_KEYS.forEach((k, i) => console.log(`  account ${i}: ${privateKeyToAccount(k).address}  (public dev key ${k.slice(0, 10)}…)`));
  });
