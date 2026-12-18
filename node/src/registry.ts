// Publishes this node in the on-chain NodeRegistry and keeps its listing live: every
// HEARTBEAT_MINUTES it refreshes its metadata with a compact snapshot of the IBM backends it can
// reach (status, queue, median calibration). The web app's backend catalog reads it from there,
// so the catalog needs no server and shows only what a staked operator signed on chain.
import fs from "node:fs";
import path from "node:path";
import { parseEther, type Abi, type Address } from "viem";
import type { Config } from "./config.ts";
import type { BackendReport } from "./ibm/client.ts";

const sharedDir = path.resolve(import.meta.dirname, "..", "..", "shared");
const VERSION = "0.3.0";

/** Compact form keeps calldata small: [name, qubits, online, queue, ro, cz, sx, t1us, t2us]. */
export type CompactBackend = [string, number, 0 | 1, number, number | null, number | null, number | null, number | null, number | null];

export function compact(b: BackendReport): CompactBackend {
  const r = (x: number | null, d: number) => (x === null ? null : Number(x.toPrecision(d)));
  return [b.name, b.qubits, b.online ? 1 : 0, b.queue, r(b.medianReadoutError, 3), r(b.medianCzError, 3), r(b.medianSxError, 3), r(b.medianT1us, 3), r(b.medianT2us, 3)];
}

export class Registrar {
  private cfg: Config;
  private address?: Address;
  private abi?: Abi;
  private nextAt = 0;
  private everyMs: number;
  private roles: number;

  constructor(cfg: Config) {
    this.cfg = cfg;
    this.everyMs = Number(process.env.HEARTBEAT_MINUTES || "120") * 60_000;
    this.roles = (cfg.roles.has("provider") ? 1 : 0) | (cfg.roles.has("solver") ? 2 : 0);
    const dep = JSON.parse(fs.readFileSync(path.join(sharedDir, "deployments", `${cfg.net.id}.json`), "utf8"));
    if (dep.NodeRegistry) {
      this.address = dep.NodeRegistry;
      this.abi = JSON.parse(fs.readFileSync(path.join(sharedDir, "abi", "NodeRegistry.json"), "utf8"));
    }
  }

  get enabled() {
    return !!this.address && this.roles > 0;
  }

  private async metadata(): Promise<string> {
    const backends: CompactBackend[] = [];
    if (this.cfg.ibm) {
      for (const name of await this.cfg.ibm.listBackends()) {
        try {
          backends.push(compact(await this.cfg.ibm.report(name)));
        } catch (e: any) {
          console.error(`[registry] skip ${name}: ${e.message.slice(0, 100)}`);
        }
      }
    }
    return JSON.stringify({
      name: process.env.NODE_NAME || `qudit-node-${this.cfg.account.address.slice(2, 8).toLowerCase()}`,
      version: VERSION,
      provider: "ibm-quantum-open-plan",
      backends,
      // Job rewards this solver claims: ETH plus any ERC-20 it is configured for, with the minimum (base units).
      ...(this.roles & 2
        ? {
            accepts: [
              { token: "ETH", min: this.cfg.solverMinReward.toString() },
              ...Object.values(this.cfg.solverTokens).map((t) => ({ token: t.address, symbol: t.symbol, decimals: t.decimals, min: t.minReward.toString() })),
            ],
          }
        : {}),
      at: Math.floor(Date.now() / 1000),
    });
  }

  async tick() {
    if (!this.enabled || Date.now() < this.nextAt) return;
    this.nextAt = Date.now() + this.everyMs;
    const { pub, wallet, account } = this.cfg;
    const reg = { address: this.address!, abi: this.abi! } as const;
    const node = (await pub.readContract({ ...reg, functionName: "getNode", args: [account.address] })) as { registeredAt: bigint };
    const meta = await this.metadata();
    let hash;
    if (node.registeredAt === 0n) {
      const minStake = (await pub.readContract({ ...reg, functionName: "minStake" })) as bigint;
      const want = process.env.NODE_STAKE_ETH ? parseEther(process.env.NODE_STAKE_ETH) : minStake;
      const stake = want > minStake ? want : minStake;
      hash = await wallet.writeContract({ ...reg, functionName: "register", args: [this.roles, meta], value: stake, account, chain: wallet.chain });
      console.log(`[registry] registering with stake ${stake} wei: ${hash}`);
    } else {
      hash = await wallet.writeContract({ ...reg, functionName: "update", args: [this.roles, meta], account, chain: wallet.chain });
      console.log(`[registry] heartbeat + backend snapshot (${meta.length} bytes): ${hash}`);
    }
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`registry tx reverted ${hash}`);
  }
}
