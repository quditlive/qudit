// Entropy provider loop for QuantumRandomOracle v2.
//  1. Keep enough committed slots: fetch quantum entropy, save it to disk, then commit its Merkle root
//     (with the full XEB evidence for ibm-xeb batches).
//  2. Reveal our committed value for every draw assigned to one of our batches, passing the drand round
//     signature so the reveal can finalise the request in the same transaction.
//  3. Keeper duty: finalise any request past its timeout, so withholding providers get slashed.
import fs from "node:fs";
import path from "node:path";
import { decodeEventLog, type Hex } from "viem";
import { fetchRound, roundTime } from "../../shared/drand.ts";
import { EntropyTree } from "../../shared/entropyTree.ts";
import type { Config } from "./config.ts";

type SavedBatch = { root: Hex; entropy: Hex[]; source: number; evidence: string; evidenceData?: Hex; batchId?: number; createdAt: string };

export class Provider {
  private cfg: Config;
  private trees = new Map<number, EntropyTree>(); // batchId -> tree
  private cursor = 0n; // next request id to inspect
  private refilling = false;
  private retryAt = 0; // back off after a failed refill so we do not burn QPU time in a loop

  constructor(cfg: Config) {
    this.cfg = cfg;
  }

  private get oracle() {
    return { address: this.cfg.deployment.QuantumRandomOracle, abi: this.cfg.oracleAbi } as const;
  }

  private file(name: string) {
    return path.join(this.cfg.dataDir, "batches", name);
  }

  /** Reload batches we committed earlier so we can keep revealing after a restart. */
  async init() {
    // A new oracle deployment starts from scratch: archive batches committed to the previous one.
    const marker = path.join(this.cfg.dataDir, "provider-oracle.txt");
    const oracleAddr = this.cfg.deployment.QuantumRandomOracle.toLowerCase();
    const prev = fs.existsSync(marker) ? fs.readFileSync(marker, "utf8").trim() : undefined;
    const batchDir = path.join(this.cfg.dataDir, "batches");
    if (prev !== oracleAddr) {
      if (fs.existsSync(batchDir) && fs.readdirSync(batchDir).length > 0) fs.renameSync(batchDir, path.join(this.cfg.dataDir, `batches-${prev ?? "v1"}`));
      fs.rmSync(path.join(this.cfg.dataDir, "provider-cursor.txt"), { force: true });
      fs.writeFileSync(marker, oracleAddr);
      console.log(`[provider] oracle ${oracleAddr}: starting fresh${prev ? ` (previous batches archived)` : ""}`);
    }
    fs.mkdirSync(batchDir, { recursive: true });
    for (const f of fs.readdirSync(path.join(this.cfg.dataDir, "batches"))) {
      const b: SavedBatch = JSON.parse(fs.readFileSync(this.file(f), "utf8"));
      if (b.batchId === undefined) await this.resolvePendingCommit(b, f);
      if (b.batchId !== undefined) this.trees.set(b.batchId, new EntropyTree(b.entropy));
    }
    const cursorFile = path.join(this.cfg.dataDir, "provider-cursor.txt");
    this.cursor = fs.existsSync(cursorFile) ? BigInt(fs.readFileSync(cursorFile, "utf8")) : 0n;
    console.log(`[provider] ${this.trees.size} batches loaded, source=${this.cfg.source.name}, cursor=${this.cursor}`);
  }

  /** A batch saved but whose commit tx result we never recorded: find it on chain by root. */
  private async resolvePendingCommit(b: SavedBatch, fname: string) {
    const n = Number(await this.cfg.pub.readContract({ ...this.oracle, functionName: "batchCount" }));
    for (let i = n - 1; i >= 0 && i >= n - 200; i--) {
      const onchain: any = await this.cfg.pub.readContract({ ...this.oracle, functionName: "getBatch", args: [BigInt(i)] });
      if (onchain.root.toLowerCase() === b.root.toLowerCase()) {
        b.batchId = i;
        fs.writeFileSync(this.file(fname), JSON.stringify(b, null, 2));
        return;
      }
    }
  }

  async tick() {
    await this.fulfilPending();
    // A QPU job can sit in IBM's queue for minutes: refill in the background so reveals keep flowing.
    if (!this.refilling && Date.now() >= this.retryAt)
      this.refillIfLow().catch((e) => {
        this.retryAt = Date.now() + 5 * 60_000;
        console.error(`[provider] refill failed, retry in 5 min: ${e.shortMessage ?? e.message}`);
      });
  }

  private async refillIfLow() {
    if (this.refilling) return;
    this.refilling = true;
    try {
      const free = (await this.cfg.pub.readContract({ ...this.oracle, functionName: "availableSlotsOf", args: [this.cfg.account.address] })) as bigint;
      if (free >= BigInt(this.cfg.lowWater)) return;
      const size = this.cfg.batchSize;
      console.log(`[provider] ${free} free slots, fetching ${size} values from ${this.cfg.source.name}...`);
      const batch = await this.cfg.source.fetch(size);
      const tree = new EntropyTree(batch.values);
      const saved: SavedBatch = { root: tree.root, entropy: batch.values, source: batch.source, evidence: batch.evidence, evidenceData: batch.evidenceData, createdAt: new Date().toISOString() };
      // Persist BEFORE committing: losing the leaves after commit would mean slashing.
      const fname = `${tree.root}.json`;
      fs.writeFileSync(this.file(fname), JSON.stringify(saved, null, 2));

      const minBond = (await this.cfg.pub.readContract({ ...this.oracle, functionName: "minBondPerSlot" })) as bigint;
      const hash = await this.cfg.wallet.writeContract({
        ...this.oracle,
        functionName: "commitBatch",
        args: [tree.root, size, batch.source, batch.evidence, batch.evidenceData ?? "0x"],
        value: minBond * BigInt(size),
        chain: this.cfg.chain,
        account: this.cfg.account,
      });
      const r = await this.cfg.pub.waitForTransactionReceipt({ hash });
      for (const log of r.logs) {
        try {
          const d: any = decodeEventLog({ abi: this.cfg.oracleAbi, data: log.data, topics: log.topics });
          if (d.eventName === "BatchCommitted") saved.batchId = Number(d.args.batchId);
        } catch {}
      }
      if (saved.batchId === undefined) throw new Error(`commit ${hash} has no BatchCommitted event`);
      fs.writeFileSync(this.file(fname), JSON.stringify(saved, null, 2));
      this.trees.set(saved.batchId, tree);
      console.log(`[provider] committed batch #${saved.batchId} (${size} slots, ${batch.evidence}) tx ${hash}`);
    } finally {
      this.refilling = false;
    }
  }

  private async fulfilPending() {
    const count = (await this.cfg.pub.readContract({ ...this.oracle, functionName: "requestCount" })) as bigint;
    const timeout = (await this.cfg.pub.readContract({ ...this.oracle, functionName: "timeout" })) as bigint;
    const now = Math.floor(Date.now() / 1000);
    let firstOpen: bigint | undefined;
    for (let id = this.cursor; id < count; id++) {
      const req: any = await this.cfg.pub.readContract({ ...this.oracle, functionName: "getRequest", args: [id] });
      if (req.settled) continue;
      if (firstOpen === undefined) firstOpen = id;
      const draws: any[] = (await this.cfg.pub.readContract({ ...this.oracle, functionName: "getDraws", args: [id] })) as any[];
      const mine = draws.map((d, i) => ({ d, i })).filter(({ d }) => !d.revealed && this.trees.has(Number(d.batchId)));
      try {
        if (mine.length > 0) {
          if (now < roundTime(req.beaconRound)) continue; // drand round not published yet; next tick
          const { signature } = await fetchRound(req.beaconRound);
          for (const { d, i } of mine) {
            const tree = this.trees.get(Number(d.batchId))!;
            const hash = await this.cfg.wallet.writeContract({
              ...this.oracle,
              functionName: "fulfill",
              args: [id, i, tree.entropy[d.slot], tree.proof(d.slot), signature],
              chain: this.cfg.chain,
              account: this.cfg.account,
            });
            const r = await this.cfg.pub.waitForTransactionReceipt({ hash });
            console.log(`[provider] revealed request #${id} draw ${i} (batch ${d.batchId} slot ${d.slot}, drand round ${req.beaconRound}) ${r.status} ${hash}`);
          }
        } else if (BigInt(now) >= BigInt(req.requestedAt) + timeout) {
          const hash = await this.cfg.wallet.writeContract({ ...this.oracle, functionName: "finalize", args: [id], chain: this.cfg.chain, account: this.cfg.account });
          const r = await this.cfg.pub.waitForTransactionReceipt({ hash });
          console.log(`[provider] finalised expired request #${id} ${r.status} ${hash}`);
        }
      } catch (e: any) {
        console.error(`[provider] request #${id} failed: ${e.shortMessage ?? e.message}`);
      }
    }
    this.cursor = firstOpen ?? count;
    fs.writeFileSync(path.join(this.cfg.dataDir, "provider-cursor.txt"), this.cursor.toString());
  }
}
