// Minimal in-memory EVM harness on @ethereumjs/vm (pure JS, no native binaries).
// Calls go through evm.runCall, so state persists between calls; there is no tx signing.
import { createVM, type VM } from "@ethereumjs/vm";
import { createBlock } from "@ethereumjs/block";
import { createAccount, createAddressFromString, bytesToHex, hexToBytes } from "@ethereumjs/util";
import {
  decodeErrorResult,
  decodeEventLog,
  decodeFunctionResult,
  encodeDeployData,
  encodeFunctionData,
  getAddress,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import fs from "node:fs";
import path from "node:path";

export type Artifact = { contractName: string; abi: Abi; bytecode: Hex };

export function artifact(name: string): Artifact {
  return JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "artifacts", `${name}.json`), "utf8"));
}

export class RevertError extends Error {
  errorName: string;
  args: readonly unknown[] | undefined;
  raw: Hex;
  constructor(errorName: string, args: readonly unknown[] | undefined, raw: Hex) {
    super(`reverted: ${errorName}${args ? JSON.stringify(args, (_, v) => (typeof v === "bigint" ? v.toString() : v)) : ""}`);
    this.errorName = errorName;
    this.args = args;
    this.raw = raw;
  }
}

export type Log = { address: Address; eventName: string; args: any };
export type TxResult = { result: any; logs: Log[]; gasUsed: bigint };

export class Chain {
  vm!: VM;
  timestamp = 1_800_000_000n;
  number = 1n;
  abis: Abi[] = [];

  static async create() {
    const c = new Chain();
    c.vm = await createVM();
    return c;
  }

  get chainId(): bigint {
    return this.vm.common.chainId();
  }

  private block() {
    return createBlock({ header: { timestamp: this.timestamp, number: this.number, gasLimit: 1_000_000_000n } }, { common: this.vm.common });
  }

  advance(seconds: bigint) {
    this.timestamp += seconds;
    this.number += 1n;
  }

  async fund(addr: Address, wei: bigint) {
    // Keep code/storage/nonce if the account exists; only set the balance.
    const a = createAddressFromString(addr);
    const acc = (await this.vm.stateManager.getAccount(a)) ?? createAccount({ balance: 0n, nonce: 0n });
    acc.balance = wei;
    await this.vm.stateManager.putAccount(a, acc);
  }

  async balance(addr: Address): Promise<bigint> {
    const acc = await this.vm.stateManager.getAccount(createAddressFromString(addr));
    return acc?.balance ?? 0n;
  }

  private decodeRevert(raw: Hex): RevertError {
    for (const abi of this.abis) {
      try {
        const d = decodeErrorResult({ abi, data: raw });
        return new RevertError(d.errorName, d.args as readonly unknown[], raw);
      } catch {}
    }
    try {
      const d = decodeErrorResult({ abi: [], data: raw });
      return new RevertError(d.errorName, d.args as readonly unknown[], raw);
    } catch {}
    return new RevertError("Unknown", [raw], raw);
  }

  private decodeLogs(raw: any[] | undefined): Log[] {
    const out: Log[] = [];
    for (const [addr, topics, data] of raw ?? []) {
      for (const abi of this.abis) {
        try {
          const d = decodeEventLog({ abi, topics: topics.map((t: Uint8Array) => bytesToHex(t)) as any, data: bytesToHex(data) });
          out.push({ address: getAddress(bytesToHex(addr)), eventName: d.eventName as string, args: d.args });
          break;
        } catch {}
      }
    }
    return out;
  }

  async deploy(a: Artifact, args: readonly unknown[], from: Address, value = 0n): Promise<Address> {
    if (!this.abis.includes(a.abi)) this.abis.push(a.abi);
    const res = await this.vm.evm.runCall({
      caller: createAddressFromString(from),
      data: hexToBytes(encodeDeployData({ abi: a.abi, bytecode: a.bytecode, args } as any)),
      value,
      gasLimit: 500_000_000n,
      block: this.block(),
    });
    if (res.execResult.exceptionError) throw this.decodeRevert(bytesToHex(res.execResult.returnValue));
    return getAddress(res.createdAddress!.toString());
  }

  registerAbi(abi: Abi) {
    if (!this.abis.includes(abi)) this.abis.push(abi);
  }

  async send(to: Address, abi: Abi, functionName: string, args: readonly unknown[], from: Address, value = 0n): Promise<TxResult> {
    this.registerAbi(abi);
    const data = encodeFunctionData({ abi, functionName, args } as any);
    const res = await this.vm.evm.runCall({
      caller: createAddressFromString(from),
      to: createAddressFromString(to),
      data: hexToBytes(data),
      value,
      gasLimit: 500_000_000n,
      block: this.block(),
    });
    const ret = bytesToHex(res.execResult.returnValue);
    if (res.execResult.exceptionError) throw this.decodeRevert(ret);
    let result: any;
    try {
      result = decodeFunctionResult({ abi, functionName, data: ret } as any);
    } catch {}
    return { result, logs: this.decodeLogs(res.execResult.logs as any), gasUsed: res.execResult.executionGasUsed };
  }

  async read(to: Address, abi: Abi, functionName: string, args: readonly unknown[] = []): Promise<any> {
    return (await this.send(to, abi, functionName, args, "0x000000000000000000000000000000000000dEaD")).result;
  }

  async raw(to: Address, data: Hex, from: Address, value = 0n) {
    const res = await this.vm.evm.runCall({
      caller: createAddressFromString(from),
      to: createAddressFromString(to),
      data: hexToBytes(data),
      value,
      gasLimit: 500_000_000n,
      block: this.block(),
    });
    return res;
  }
}

export async function expectRevert(p: Promise<unknown>, errorName: string) {
  try {
    await p;
  } catch (e) {
    if (e instanceof RevertError && e.errorName === errorName) return;
    throw new Error(`expected revert ${errorName}, got ${(e as Error).message}`);
  }
  throw new Error(`expected revert ${errorName}, but call succeeded`);
}

const addr = (prefix: string) => getAddress("0x" + prefix.padEnd(40, "0"));
export const ALICE = addr("a11ce1");
export const BOB = addr("b0b2");
export const CAROL = addr("ca7013");
export const OWNER = addr("0e0e4");
