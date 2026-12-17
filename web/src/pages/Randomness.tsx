import { useCallback, useEffect, useState } from "react";
import { decodeEventLog, decodeFunctionData, getAbiItem, toHex, type Abi, type Address, type Hex } from "viem";
import { finalRandomness, leafOf, processProof } from "@shared/entropyTree";
import { checkEvidence } from "@shared/evidence";
import { fetchRound, roundTime } from "@shared/drand";
import beaconAbi from "@shared/abi/DrandBeacon.json";
import { Badge, Button, Card, Code, Field, Input, Mono, NotDeployed, PageHead, Stat, TxNote, type TxState } from "../components/ui";
import { ABI, SOURCE_LABEL, oracleFromBlock } from "../lib/contracts";
import { getLogsChunked } from "../lib/logs";
import { useWallet } from "../lib/wallet";
import { ago, errMsg, eth, fromDataUri, short } from "../lib/format";

const BEACON_ABI = beaconAbi as Abi;

type Req = {
  id: bigint;
  requester: Address;
  requestedAt: bigint;
  beaconRound: bigint;
  sources: number;
  revealed: number;
  fee: bigint;
  userSeed: Hex;
  randomness: bigint;
  settled: boolean;
};
type Batch = { id: number; provider: Address; root: Hex; size: number; used: number; source: number; bond: bigint; proofURI: string };
type Check = { ok: boolean; lines: { ok?: boolean; text: string }[] };
type Overview = { fee: bigint; timeout: bigint; available: bigint; maxSources: number; providers: number; requests: bigint; batches: bigint };

const randomSeed = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

export function Randomness() {
  const { deployment, publicClient, getWalletClient, account, chain } = useWallet();
  const [ov, setOv] = useState<Overview>();
  const [loadErr, setLoadErr] = useState("");
  const [reqs, setReqs] = useState<Req[]>();
  const [batches, setBatches] = useState<Batch[]>();
  const [seed, setSeed] = useState<Hex>(randomSeed);
  const [tx, setTx] = useState<TxState>({ status: "idle" });
  const [mine, setMine] = useState<bigint>();
  const [checks, setChecks] = useState<Record<string, Check | "running">>({});

  const oracle = deployment?.QuantumRandomOracle;
  const beacon = (deployment as { DrandBeacon?: Address } | undefined)?.DrandBeacon;

  const load = useCallback(async () => {
    if (!oracle) return;
    const o = { address: oracle, abi: ABI.oracle } as const;
    try {
      const [fee, timeout, available, maxSources, providers, requests, batchCount] = (await Promise.all([
        publicClient.readContract({ ...o, functionName: "fee" }),
        publicClient.readContract({ ...o, functionName: "timeout" }),
        publicClient.readContract({ ...o, functionName: "availableSlots" }),
        publicClient.readContract({ ...o, functionName: "maxSources" }),
        publicClient.readContract({ ...o, functionName: "activeProviders" }),
        publicClient.readContract({ ...o, functionName: "requestCount" }),
        publicClient.readContract({ ...o, functionName: "batchCount" }),
      ])) as [bigint, bigint, bigint, number, Address[], bigint, bigint];
      setOv({ fee, timeout, available, maxSources: Number(maxSources), providers: providers.length, requests, batches: batchCount });
      const ids: bigint[] = [];
      for (let i = requests - 1n; i >= 0n && ids.length < 15; i--) ids.push(i);
      setReqs(await Promise.all(ids.map(async (id) => ({ id, ...((await publicClient.readContract({ ...o, functionName: "getRequest", args: [id] })) as any) }))));
      const bids: number[] = [];
      for (let i = Number(batchCount) - 1; i >= 0 && bids.length < 10; i--) bids.push(i);
      setBatches(await Promise.all(bids.map(async (id) => ({ id, ...((await publicClient.readContract({ ...o, functionName: "getBatch", args: [BigInt(id)] })) as any) }))));
      setLoadErr("");
    } catch (e) {
      setLoadErr(errMsg(e));
    }
  }, [oracle, publicClient]);

  useEffect(() => {
    setOv(undefined);
    setReqs(undefined);
    setBatches(undefined);
    load();
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [load]);

  const request = async () => {
    if (!oracle || !ov) return;
    setTx({ status: "pending", message: "Requesting randomness" });
    try {
      const wc = await getWalletClient();
      const hash = await wc.writeContract({ address: oracle, abi: ABI.oracle, functionName: "requestRandomness", args: [seed, 0], value: ov.fee, chain, account: wc.account });
      setTx({ status: "pending", hash, message: "Requesting randomness" });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      for (const log of r.logs) {
        try {
          const d = decodeEventLog({ abi: ABI.oracle, data: log.data, topics: log.topics });
          if (d.eventName === "RandomnessRequested") setMine((d.args as any).requestId);
        } catch {}
      }
      setTx({ status: "done", hash, message: "Request confirmed. Providers reveal once the drand round is out, usually within seconds." });
      setSeed(randomSeed());
      load();
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };

  const finalize = async (id: bigint) => {
    setTx({ status: "pending", message: `Finalise #${id}` });
    try {
      const wc = await getWalletClient();
      const hash = await wc.writeContract({ address: oracle!, abi: ABI.oracle, functionName: "finalize", args: [id], chain, account: wc.account });
      await publicClient.waitForTransactionReceipt({ hash });
      setTx({ status: "done", hash, message: `Request #${id} settled. Any refund or slashed bond can be withdrawn on the Network page.` });
      load();
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };

  /** Re-derive a request's randomness from public data: reveal calldata (Merkle proofs), batch roots and the drand round. */
  const verifyRequest = async (r: Req) => {
    const key = `r${r.id}`;
    setChecks((c) => ({ ...c, [key]: "running" }));
    const lines: Check["lines"] = [];
    let ok = true;
    const add = (pass: boolean | undefined, text: string) => {
      lines.push({ ok: pass, text });
      if (pass === false) ok = false;
    };
    try {
      const o = { address: oracle!, abi: ABI.oracle } as const;
      const draws = (await publicClient.readContract({ ...o, functionName: "getDraws", args: [r.id] })) as any[];
      const event = getAbiItem({ abi: ABI.oracle, name: "EntropyRevealed" }) as any;
      const logs = await getLogsChunked(publicClient, { address: oracle!, event, args: { requestId: r.id } }, oracleFromBlock(deployment!));
      const entropies: Hex[] = [];
      for (let i = 0; i < draws.length; i++) {
        const d = draws[i];
        if (!d.revealed) {
          add(undefined, `source ${i + 1}: not revealed (its bond was slashed to you)`);
          continue;
        }
        entropies.push(d.entropy);
        const log = logs.find((l: any) => Number(l.args.index) === i);
        const b = (await publicClient.readContract({ ...o, functionName: "getBatch", args: [BigInt(d.batchId)] })) as any;
        if (!log) {
          add(false, `source ${i + 1}: reveal event not found`);
          continue;
        }
        const t = await publicClient.getTransaction({ hash: log.transactionHash! });
        const call = decodeFunctionData({ abi: ABI.oracle, data: t.input });
        const proof = (call.args as any)[3] as Hex[];
        const rootOk = processProof(leafOf(Number(d.slot), d.entropy), proof).toLowerCase() === b.root.toLowerCase();
        add(rootOk, `source ${i + 1}: value is leaf #${d.slot} of batch #${d.batchId} by ${short(b.provider)}, committed before the request`);
      }
      const round = await fetchRound(r.beaconRound);
      const sigOk = (await publicClient.readContract({ address: beacon!, abi: BEACON_ABI, functionName: "verify", args: [r.beaconRound, round.signature] })) as boolean;
      add(sigOk, `drand round ${r.beaconRound}: BLS signature checks against the League of Entropy key`);
      const stored = (await publicClient.readContract({ address: beacon!, abi: BEACON_ABI, functionName: "valueOf", args: [r.beaconRound] })) as Hex;
      add(stored.toLowerCase() === round.value.toLowerCase(), `beacon value on chain = sha256(signature)`);
      const expect = finalRandomness(round.value, entropies, r.userSeed, r.id, BigInt(chain.id), oracle!);
      add(expect === r.randomness, `keccak(beacon, ${entropies.length} quantum value${entropies.length === 1 ? "" : "s"}, your seed, id) = stored randomness`);
    } catch (e) {
      add(false, `error: ${errMsg(e)}`);
    }
    setChecks((c) => ({ ...c, [key]: { ok, lines } }));
  };

  /** Recompute a batch from its on-chain samples: seeds, XEB score, Toeplitz output and Merkle root. */
  const verifyBatch = async (b: Batch) => {
    const key = `b${b.id}`;
    setChecks((c) => ({ ...c, [key]: "running" }));
    const lines: Check["lines"] = [];
    let ok = true;
    const add = (pass: boolean | undefined, text: string) => {
      lines.push({ ok: pass, text });
      if (pass === false) ok = false;
    };
    try {
      const event = getAbiItem({ abi: ABI.oracle, name: "BatchEvidence" }) as any;
      const logs = await getLogsChunked(publicClient, { address: oracle!, event, args: { batchId: BigInt(b.id) } }, oracleFromBlock(deployment!));
      if (!logs.length) {
        add(undefined, "no sample transcript was published with this batch");
      } else {
        const log: any = logs[0];
        const c = checkEvidence(log.args.evidence as Hex, b.root);
        const h = c.header;
        add(undefined, `IBM ${h.backend} · job ${h.jobId} · ${h.numQubits} qubits × depth ${h.depth} · ${c.shots} samples published on chain`);
        const [sb, xb] = await Promise.all([publicClient.getBlock({ blockNumber: BigInt(h.seedBlock) }), publicClient.getBlock({ blockNumber: BigInt(h.extractorSeedBlock) })]);
        add(sb.hash === h.seed && xb.hash === h.extractorSeed, `circuit and extractor seeds are the hashes of blocks ${h.seedBlock} and ${h.extractorSeedBlock}`);
        add(BigInt(h.extractorSeedBlock) <= log.blockNumber, `both seeds were fixed before the commit (block ${log.blockNumber})`);
        add(c.xeb > 0.02, `linear XEB recomputed in your browser: ${c.xeb.toFixed(4)} (noiseless device ≈ ${c.idealXeb.toFixed(3)}, random guessing ≈ 0)`);
        add(c.rootMatches, `Toeplitz extraction of the samples rebuilds the committed Merkle root`);
      }
    } catch (e) {
      add(false, `error: ${errMsg(e)}`);
    }
    setChecks((c) => ({ ...c, [key]: { ok, lines } }));
  };

  const mineReq = mine !== undefined ? reqs?.find((r) => r.id === mine) : undefined;
  const now = BigInt(Math.floor(Date.now() / 1000));

  return (
    <div>
      <PageHead kicker="02 · Randomness" title="Quantum randomness that no single party controls">
        Every request mixes committed entropy from up to {ov?.maxSources ?? "several"} independent quantum providers with a public drand round from the
        League of Entropy, checked on chain with a BLS signature verification. Providers commit before any request exists, the drand round is published
        after it, and every IBM batch puts its raw samples on chain so you can recompute it yourself.
      </PageHead>

      {!deployment ? (
        <NotDeployed />
      ) : (
        <>
          {loadErr && (
            <div className="mb-5 flex items-center gap-3 rounded-xl border border-bad/40 bg-bad/5 px-4 py-3 text-sm">
              <span className="text-bad">Could not read the oracle on {chain.name}: {loadErr}</span>
              <Button variant="ghost" className="ml-auto" onClick={load}>
                Retry
              </Button>
            </div>
          )}
          <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Fee per request" value={ov ? `${eth(ov.fee)} ETH` : "—"} />
            <Stat label="Entropy slots ready" value={ov?.available.toString() ?? "—"} />
            <Stat label="Active providers" value={ov ? String(ov.providers) : "—"} sub={ov ? `up to ${ov.maxSources} per request` : undefined} />
            <Stat label="Requests" value={ov?.requests.toString() ?? "—"} />
            <Stat label="Timeout" value={ov ? `${Number(ov.timeout) / 60} min` : "—"} sub="then settle or refund" />
          </div>

          <TrustModel />

          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="Request a random number">
              <div className="space-y-4">
                <Field label="Your seed" hint="Mixed into the final value. Generated in your browser; edit it if you like.">
                  <div className="flex gap-2">
                    <Input value={seed} onChange={(e) => setSeed(e.target.value as Hex)} />
                    <Button variant="ghost" onClick={() => setSeed(randomSeed())}>
                      New
                    </Button>
                  </div>
                </Field>
                <Button className="w-full" onClick={request} disabled={tx.status === "pending" || !ov || ov.available === 0n}>
                  {ov?.available === 0n ? "No entropy available right now" : account ? `Request · ${eth(ov?.fee)} ETH` : "Sign in & request"}
                </Button>
                <TxNote tx={tx} />
                {mineReq && (
                  <div className="rounded-xl border border-line bg-ink p-4">
                    <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">
                      Request #{String(mineReq.id)} · {mineReq.sources} quantum source{mineReq.sources === 1 ? "" : "s"} + drand round {String(mineReq.beaconRound)}
                    </div>
                    {mineReq.randomness ? (
                      <>
                        <Mono className="mt-2 block text-q">{toHex(mineReq.randomness, { size: 32 })}</Mono>
                        <div className="mt-3 flex gap-4 text-sm text-mute">
                          <span>
                            d6: <span className="font-mono text-fg">{String((mineReq.randomness % 6n) + 1n)}</span>
                          </span>
                          <span>
                            coin: <span className="font-mono text-fg">{mineReq.randomness % 2n ? "heads" : "tails"}</span>
                          </span>
                          <span>
                            1–100: <span className="font-mono text-fg">{String((mineReq.randomness % 100n) + 1n)}</span>
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="mt-2 text-sm text-mute">
                        {Date.now() / 1000 < roundTime(mineReq.beaconRound)
                          ? "Waiting for the drand round to be published…"
                          : `Waiting for providers to reveal (${mineReq.revealed}/${mineReq.sources})…`}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Card>

            <Card title="Use it from a contract">
              <Code>{`// Oracle: ${deployment.QuantumRandomOracle}
uint256 id = oracle.requestRandomness{value: oracle.fee()}(
    mySeed,      // bytes32, mixed into the result
    150_000      // callback gas, 0 = no callback
);

// Delivered to your contract:
function onQuantumRandom(uint256 id, uint256 randomness) external {
    require(msg.sender == address(oracle));
    ...
}

// Or read it later:
oracle.randomnessOf(id); // 0 while pending`}</Code>
            </Card>
          </div>

          <h2 className="mb-4 mt-10 text-lg font-semibold">Recent requests</h2>
          <div className="overflow-x-auto rounded-2xl border border-line">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-panel-2 font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">
                <tr>
                  <th className="px-4 py-2.5 font-medium">#</th>
                  <th className="px-4 py-2.5 font-medium">Requester</th>
                  <th className="px-4 py-2.5 font-medium">Sources</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Randomness</th>
                  <th className="px-4 py-2.5 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {(reqs ?? []).map((r) => {
                  const expired = !r.settled && ov !== undefined && now >= r.requestedAt + ov.timeout;
                  const c = checks[`r${r.id}`];
                  return (
                    <tr key={String(r.id)} className="align-top">
                      <td className="px-4 py-3 font-mono">{String(r.id)}</td>
                      <td className="px-4 py-3 font-mono text-xs text-mute">
                        {short(r.requester)}
                        <div className="text-dim">{ago(r.requestedAt)}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-mute">
                        {r.revealed}/{r.sources} quantum
                        <div className="text-dim">drand #{String(r.beaconRound)}</div>
                      </td>
                      <td className="px-4 py-3">
                        {r.randomness ? <Badge tone="ok">fulfilled</Badge> : r.settled ? <Badge tone="mute">refunded</Badge> : expired ? <Badge tone="bad">expired</Badge> : <Badge tone="warn">pending</Badge>}
                      </td>
                      <td className="max-w-[320px] px-4 py-3">
                        {r.randomness ? <Mono className="text-fg/90">{toHex(r.randomness, { size: 32 })}</Mono> : <span className="text-dim">—</span>}
                        <CheckLines c={c} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        {r.randomness > 0n && (
                          <Button variant="ghost" onClick={() => verifyRequest(r)} disabled={c === "running"}>
                            {c === "running" ? "Checking…" : "Verify"}
                          </Button>
                        )}
                        {expired && (
                          <Button variant="danger" onClick={() => finalize(r.id)}>
                            Settle
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {reqs?.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-dim">
                      No requests on this oracle yet.
                    </td>
                  </tr>
                )}
                {reqs === undefined && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-dim">
                      {loadErr ? "Could not load requests." : "Loading…"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <h2 className="mb-4 mt-10 text-lg font-semibold">Committed entropy batches</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {(batches ?? []).map((b) => {
              const c = checks[`b${b.id}`];
              return (
                <Card key={b.id}>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-sm">Batch #{b.id}</span>
                    <Badge tone="q">{SOURCE_LABEL[b.source] ?? "unknown"}</Badge>
                    <span className="ml-auto text-xs text-mute">
                      {b.used}/{b.size} used
                    </span>
                  </div>
                  <div className="mt-3 space-y-1 text-xs text-mute">
                    <div>
                      Provider <Mono className="text-fg">{short(b.provider, 6)}</Mono> · bond left {eth(b.bond)} ETH
                    </div>
                    <div className="break-all">
                      Root <Mono>{b.root}</Mono>
                    </div>
                    <div className="break-all">
                      Source: <Mono>{b.proofURI || "—"}</Mono>
                    </div>
                  </div>
                  {b.proofURI.startsWith("ibm-xeb:") && (
                    <div className="mt-3">
                      <Button variant="ghost" onClick={() => verifyBatch(b)} disabled={c === "running"}>
                        {c === "running" ? "Recomputing…" : "Recompute from on-chain samples"}
                      </Button>
                      <CheckLines c={c} />
                    </div>
                  )}
                </Card>
              );
            })}
            {batches?.length === 0 && <p className="text-sm text-dim">No batches committed to this oracle yet.</p>}
            {batches === undefined && <p className="text-sm text-dim">{loadErr ? "Could not load batches." : "Loading…"}</p>}
          </div>

          <QuantumArt available={ov?.available} />
        </>
      )}
    </div>
  );
}

function CheckLines({ c }: { c?: Check | "running" }) {
  if (!c || c === "running") return null;
  return (
    <div className="mt-2 space-y-0.5 text-xs">
      {c.lines.map((l, i) => (
        <div key={i} className={`break-all ${l.ok === true ? "text-ok" : l.ok === false ? "text-bad" : "text-mute"}`}>
          {l.ok === true ? "✓ " : l.ok === false ? "✗ " : "· "}
          {l.text}
        </div>
      ))}
    </div>
  );
}

function TrustModel() {
  return (
    <div className="mb-6 grid gap-3 md:grid-cols-3">
      {[
        ["Committed first", "Providers measure quantum hardware and commit a Merkle root of the values, with a bond, before any request can use them. They cannot change a value later."],
        ["Mixed with drand", "Each request is tied to a drand round that did not exist yet. The oracle checks the round's BLS signature on chain, so no provider can predict the result."],
        ["Re-checkable", "IBM batches publish every measured sample on chain. Anyone can recompute the XEB score and the committed values; withholding providers lose their bond."],
      ].map(([t, d], i) => (
        <div key={t} className="card relative rounded-2xl border border-line bg-gradient-to-b from-panel-2/70 to-panel p-5">
          <div className="font-mono text-[11px] text-q">0{i + 1}</div>
          <div className="mt-2 text-xl font-medium tracking-tight text-fg">{t}</div>
          <p className="mt-2 text-sm leading-relaxed text-mute">{d}</p>
        </div>
      ))}
      <p className="text-xs text-dim md:col-span-3">
        What cannot be proven on chain: that a provider's samples came from a quantum computer rather than a classical simulator. That is why the
        result also depends on drand and on every other provider: it stays unpredictable as long as the drand network or any one provider is honest.
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ Quantum art (QuditInterference)

type Token = { id: bigint; owner: Address; observed: boolean; image?: string; name?: string; sources?: number };

const ART_PAGE = 12;

function QuantumArt({ available }: { available?: bigint }) {
  const { deployment, publicClient, getWalletClient, account, chain } = useWallet();
  const nft = deployment?.QuditInterference;
  const [price, setPrice] = useState<bigint>();
  const [supply, setSupply] = useState<bigint>();
  const [tokens, setTokens] = useState<Token[]>([]);
  const [shown, setShown] = useState(ART_PAGE);
  const [mineOnly, setMineOnly] = useState(false);
  const [mineIds, setMineIds] = useState<bigint[]>();
  const [mineTokens, setMineTokens] = useState<Token[]>([]);
  const [err, setErr] = useState("");
  const [tx, setTx] = useState<TxState>({ status: "idle" });

  const readToken = useCallback(
    async (id: bigint): Promise<Token> => {
      const a = { address: nft!, abi: ABI.interference } as const;
      const [owner, uri] = (await Promise.all([
        publicClient.readContract({ ...a, functionName: "ownerOf", args: [id] }),
        publicClient.readContract({ ...a, functionName: "tokenURI", args: [id] }),
      ])) as [Address, string];
      const meta = fromDataUri<{ name?: string; image?: string; attributes?: { trait_type: string; value: unknown }[] }>(uri);
      const state = meta?.attributes?.find((t) => t.trait_type === "state")?.value;
      const sources = meta?.attributes?.find((t) => t.trait_type === "sources")?.value;
      return { id, owner, observed: state === "observed", image: meta?.image, name: meta?.name, sources: typeof sources === "number" ? sources : undefined };
    },
    [nft, publicClient],
  );

  const load = useCallback(async () => {
    if (!nft) return;
    const a = { address: nft, abi: ABI.interference } as const;
    const [p, s] = (await Promise.all([
      publicClient.readContract({ ...a, functionName: "mintPrice" }),
      publicClient.readContract({ ...a, functionName: "totalSupply" }),
    ])) as bigint[];
    setPrice(p);
    setSupply(s);
    const ids: bigint[] = [];
    for (let i = s - 1n; i >= 0n && ids.length < shown; i--) ids.push(i);
    setTokens(await Promise.all(ids.map(readToken)));
    setErr("");
  }, [nft, publicClient, shown, readToken]);

  useEffect(() => {
    load().catch((e) => setErr(errMsg(e)));
    const t = setInterval(() => load().catch(() => {}), 15000);
    return () => clearInterval(t);
  }, [load]);

  // "My tokens": every token ever transferred to the account, kept if the account still owns it.
  useEffect(() => {
    setMineIds(undefined);
    setMineTokens([]);
    if (!nft || !account || !mineOnly || !deployment) return;
    let stop = false;
    (async () => {
      const event = getAbiItem({ abi: ABI.interference, name: "Transfer" }) as any;
      const logs = await getLogsChunked(publicClient, { address: nft, event, args: { to: account } }, BigInt(deployment.fromBlock));
      const ids = [...new Set(logs.map((l: any) => l.args.tokenId as bigint))].sort((x, y) => (x > y ? -1 : 1));
      const owned = (await Promise.all(ids.map(readToken))).filter((t) => t.owner.toLowerCase() === account.toLowerCase());
      if (!stop) {
        setMineIds(owned.map((t) => t.id));
        setMineTokens(owned);
      }
    })().catch((e) => !stop && setErr(errMsg(e)));
    return () => {
      stop = true;
    };
  }, [nft, account, mineOnly, deployment, publicClient, readToken, tx.status]);

  // Refresh unobserved "my" tokens while waiting for the oracle callback.
  useEffect(() => {
    if (!mineOnly || !mineTokens.some((t) => !t.observed)) return;
    const t = setInterval(async () => {
      try {
        setMineTokens(await Promise.all(mineTokens.map((x) => (x.observed ? x : readToken(x.id)))));
      } catch {}
    }, 10000);
    return () => clearInterval(t);
  }, [mineOnly, mineTokens, readToken]);

  const mint = async () => {
    if (!nft || price === undefined) return;
    setTx({ status: "pending", message: "Minting" });
    try {
      const fresh = (await publicClient.readContract({ address: nft, abi: ABI.interference, functionName: "mintPrice" })) as bigint;
      const wc = await getWalletClient();
      const hash = await wc.writeContract({ address: nft, abi: ABI.interference, functionName: "mint", value: fresh, chain, account: wc.account });
      setTx({ status: "pending", hash, message: "Minting" });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error("Transaction reverted");
      let minted: bigint | undefined;
      for (const log of r.logs) {
        if (log.address.toLowerCase() !== nft.toLowerCase()) continue;
        try {
          const d = decodeEventLog({ abi: ABI.interference, data: log.data, topics: log.topics });
          if (d.eventName === "Transfer") minted = (d.args as any).tokenId;
        } catch {}
      }
      setTx({
        status: "done",
        hash,
        message: `Minted${minted !== undefined ? ` #${minted}` : ""}. It stays unobserved until the oracle delivers its random word, usually within a few blocks.`,
      });
      load().catch(() => {});
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };

  const list = mineOnly ? mineTokens : tokens;

  return (
    <>
      <h2 className="mb-4 mt-10 text-lg font-semibold">Quantum art</h2>
      {!nft ? (
        <Card>
          <p className="text-sm text-dim">
            Qudit Interference, an on-chain NFT drawn from one quantum random word, is not deployed on {chain.name} yet.
          </p>
        </Card>
      ) : (
        <div className="space-y-5">
          <Card
            title="Qudit Interference"
            right={<span className="text-xs text-dim">{supply !== undefined ? `${supply} minted` : ""}</span>}
          >
            <div className="grid gap-5 md:grid-cols-[1fr_auto] md:items-center">
              <p className="text-sm text-mute">
                Each mint pays the oracle fee and requests one random word. Until the provider delivers it the token is{" "}
                <span className="text-fg">unobserved</span>; after the callback its interference pattern is drawn fully on chain from that word and
                fixed forever. Nobody, including the minter and the provider, can pick the pattern. Open edition, no cap.
              </p>
              <div className="flex flex-col items-stretch gap-2 md:w-56">
                <Button onClick={mint} disabled={tx.status === "pending" || price === undefined || available === 0n}>
                  {available === 0n ? "No entropy available right now" : account ? `Mint · ${eth(price)} ETH` : "Sign in & mint"}
                </Button>
                <span className="text-center text-xs text-dim">price = oracle fee, paid to the oracle</span>
              </div>
            </div>
            <TxNote tx={tx} />
          </Card>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setMineOnly(false)}
              className={`rounded-md border px-2.5 py-1 text-xs ${!mineOnly ? "border-q/50 bg-q/10 text-q" : "border-line-2 text-mute hover:text-fg"}`}
            >
              Recent
            </button>
            <button
              onClick={() => setMineOnly(true)}
              disabled={!account}
              title={account ? "" : "Connect a wallet to see your tokens"}
              className={`rounded-md border px-2.5 py-1 text-xs disabled:opacity-40 ${mineOnly ? "border-q/50 bg-q/10 text-q" : "border-line-2 text-mute hover:text-fg"}`}
            >
              My tokens
            </button>
            {err && (
              <span className="ml-auto flex items-center gap-2 text-xs text-bad">
                {err}
                <button className="underline" onClick={() => load().then(() => setErr("")).catch((e) => setErr(errMsg(e)))}>
                  Retry
                </button>
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {list.map((t) => (
              <a key={String(t.id)} href={`/explorer?q=token:${t.id}`} className="group rounded-2xl border border-line bg-gradient-to-b from-panel-2/70 to-panel p-2 transition hover:border-q/40">
                {t.image ? (
                  <img src={t.image} alt={t.name ?? `#${t.id}`} className="aspect-square w-full rounded-xl" loading="lazy" />
                ) : (
                  <div className="flex aspect-square w-full items-center justify-center rounded-xl bg-ink text-xs text-dim">no image</div>
                )}
                <div className="flex items-center gap-2 px-1 pb-1 pt-2">
                  <span className="font-mono text-sm">#{String(t.id)}</span>
                  {t.observed ? <Badge tone="ok">observed{t.sources ? ` · ${t.sources} src` : ""}</Badge> : <Badge tone="warn">unobserved</Badge>}
                  <span className="ml-auto font-mono text-xs text-dim" title={t.owner}>
                    {account && t.owner.toLowerCase() === account.toLowerCase() ? "you" : short(t.owner)}
                  </span>
                </div>
              </a>
            ))}
          </div>
          {list.length === 0 && (
            <p className="text-sm text-dim">
              {mineOnly ? (mineIds === undefined ? "Looking up your tokens…" : "You don't own any Qudit Interference tokens yet.") : supply === 0n ? "Nothing minted yet." : err ? "Could not load tokens." : "Loading…"}
            </p>
          )}
          {!mineOnly && supply !== undefined && BigInt(tokens.length) < supply && tokens.length >= shown && (
            <div className="text-center">
              <Button variant="ghost" onClick={() => setShown((n) => n + ART_PAGE)}>
                Show older
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
