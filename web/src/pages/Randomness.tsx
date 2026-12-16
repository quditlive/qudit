import { useCallback, useEffect, useState } from "react";
import { decodeEventLog, decodeFunctionData, getAbiItem, toHex, type Address, type Hex } from "viem";
import { finalRandomness, leafOf, processProof } from "@shared/entropyTree";
import { Badge, Button, Card, Code, Field, Input, Mono, NotDeployed, PageHead, Stat, TxNote, type TxState } from "../components/ui";
import { ABI, SOURCE_LABEL, oracleFromBlock } from "../lib/contracts";
import { getLogsChunked } from "../lib/logs";
import { useWallet } from "../lib/wallet";
import { ago, errMsg, eth, fromDataUri, short } from "../lib/format";

type Req = {
  id: bigint;
  requester: Address;
  requestedAt: bigint;
  batchId: number;
  slot: number;
  fee: bigint;
  userSeed: Hex;
  randomness: bigint;
  settled: boolean;
};
type Batch = { id: number; provider: Address; root: Hex; size: number; used: number; source: number; bond: bigint; proofURI: string };
type Verify = { ok: boolean; lines: string[] };

const randomSeed = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

export function Randomness() {
  const { deployment, publicClient, getWalletClient, account, chain } = useWallet();
  const [fee, setFee] = useState<bigint>();
  const [timeout, setTimeoutS] = useState<bigint>(0n);
  const [available, setAvailable] = useState<bigint>();
  const [reqs, setReqs] = useState<Req[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [seed, setSeed] = useState<Hex>(randomSeed);
  const [tx, setTx] = useState<TxState>({ status: "idle" });
  const [mine, setMine] = useState<bigint>();
  const [verified, setVerified] = useState<Record<string, Verify>>({});

  const oracle = deployment?.QuantumRandomOracle;

  const load = useCallback(async () => {
    if (!oracle) return;
    const o = { address: oracle, abi: ABI.oracle } as const;
    const [f, t, a, rc, bc] = (await Promise.all([
      publicClient.readContract({ ...o, functionName: "fee" }),
      publicClient.readContract({ ...o, functionName: "timeout" }),
      publicClient.readContract({ ...o, functionName: "availableSlots" }),
      publicClient.readContract({ ...o, functionName: "requestCount" }),
      publicClient.readContract({ ...o, functionName: "batchCount" }),
    ])) as bigint[];
    setFee(f);
    setTimeoutS(t);
    setAvailable(a);
    const ids: bigint[] = [];
    for (let i = rc - 1n; i >= 0n && ids.length < 15; i--) ids.push(i);
    setReqs(await Promise.all(ids.map(async (id) => ({ id, ...((await publicClient.readContract({ ...o, functionName: "getRequest", args: [id] })) as any) }))));
    const bids: number[] = [];
    for (let i = Number(bc) - 1; i >= 0 && bids.length < 10; i--) bids.push(i);
    setBatches(await Promise.all(bids.map(async (id) => ({ id, ...((await publicClient.readContract({ ...o, functionName: "getBatch", args: [BigInt(id)] })) as any) }))));
  }, [oracle, publicClient]);

  useEffect(() => {
    load().catch(() => {});
    const t = setInterval(() => load().catch(() => {}), 8000);
    return () => clearInterval(t);
  }, [load]);

  const request = async () => {
    if (!oracle || fee === undefined) return;
    setTx({ status: "pending", message: "Requesting randomness" });
    try {
      const wc = await getWalletClient();
      const hash = await wc.writeContract({ address: oracle, abi: ABI.oracle, functionName: "requestRandomness", args: [seed, 0], value: fee, chain, account: wc.account });
      setTx({ status: "pending", hash, message: "Requesting randomness" });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      for (const log of r.logs) {
        try {
          const d = decodeEventLog({ abi: ABI.oracle, data: log.data, topics: log.topics });
          if (d.eventName === "RandomnessRequested") setMine((d.args as any).requestId);
        } catch {}
      }
      setTx({ status: "done", hash, message: "Request confirmed. A provider will reveal the value shortly." });
      setSeed(randomSeed());
      load();
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };

  const refund = async (id: bigint) => {
    setTx({ status: "pending", message: `Refund #${id}` });
    try {
      const wc = await getWalletClient();
      const hash = await wc.writeContract({ address: oracle!, abi: ABI.oracle, functionName: "refundExpired", args: [id], chain, account: wc.account });
      await publicClient.waitForTransactionReceipt({ hash });
      setTx({ status: "done", hash, message: `Refunded #${id}. Withdraw from the Network page.` });
      load();
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };

  /** Re-derive the randomness from public data: fulfil event, fulfil calldata (Merkle proof) and the batch root. */
  const verify = async (r: Req) => {
    const lines: string[] = [];
    try {
      const event = getAbiItem({ abi: ABI.oracle, name: "RandomnessFulfilled" }) as any;
      const logs = await getLogsChunked(publicClient, { address: oracle!, event, args: { requestId: r.id } }, oracleFromBlock(deployment!));
      if (!logs.length) throw new Error("fulfil event not found");
      const entropy = (logs[0] as any).args.entropy as Hex;
      lines.push(`entropy revealed: ${entropy}`);
      const tx = await publicClient.getTransaction({ hash: logs[0].transactionHash! });
      const call = decodeFunctionData({ abi: ABI.oracle, data: tx.input });
      const proof = (call.args as any)[2] as Hex[];
      const batch = batches.find((b) => b.id === r.batchId) ?? ({ ...((await publicClient.readContract({ address: oracle!, abi: ABI.oracle, functionName: "getBatch", args: [BigInt(r.batchId)] })) as any) } as Batch);
      const root = processProof(leafOf(r.slot, entropy), proof);
      const rootOk = root.toLowerCase() === batch.root.toLowerCase();
      lines.push(`${rootOk ? "✓" : "✗"} value is leaf #${r.slot} of batch #${r.batchId}, committed before the request`);
      const expect = finalRandomness(entropy, r.userSeed, r.id, BigInt(chain.id), oracle!);
      const valueOk = expect === r.randomness;
      lines.push(`${valueOk ? "✓" : "✗"} keccak(entropy, seed, id, chainId, oracle) matches the stored randomness`);
      lines.push(`source: ${SOURCE_LABEL[batch.source]} · evidence: ${batch.proofURI || "none published"}`);
      setVerified((v) => ({ ...v, [String(r.id)]: { ok: rootOk && valueOk, lines } }));
    } catch (e) {
      setVerified((v) => ({ ...v, [String(r.id)]: { ok: false, lines: [...lines, `error: ${errMsg(e)}`] } }));
    }
  };

  const mineReq = mine !== undefined ? reqs.find((r) => r.id === mine) : undefined;
  const now = BigInt(Math.floor(Date.now() / 1000));

  return (
    <div>
      <PageHead kicker="02 · Randomness" title="Quantum randomness, verifiable on chain">
        Providers measure qubits in batches and commit a Merkle root of the results before any request is assigned to them. Each request gets the
        next unused value, mixed with your seed. Providers can't choose outcomes; if they stall, you're refunded from their bond.
      </PageHead>

      {!deployment ? (
        <NotDeployed />
      ) : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Fee per request" value={fee !== undefined ? `${eth(fee)} ETH` : "—"} />
            <Stat label="Entropy slots ready" value={available?.toString() ?? "—"} />
            <Stat label="Requests" value={reqs[0] ? String(reqs[0].id + 1n) : "0"} />
            <Stat label="Refund after" value={timeout ? `${Number(timeout) / 60} min` : "—"} sub="if not fulfilled" />
          </div>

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
                <Button className="w-full" onClick={request} disabled={tx.status === "pending" || available === 0n}>
                  {available === 0n ? "No entropy available right now" : account ? `Request · ${eth(fee)} ETH` : "Connect wallet & request"}
                </Button>
                <TxNote tx={tx} />
                {mineReq && (
                  <div className="rounded-xl border border-line bg-ink p-4">
                    <div className="text-xs uppercase tracking-wider text-mute">Request #{String(mineReq.id)}</div>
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
                      <div className="mt-2 text-sm text-mute">Waiting for the provider to reveal…</div>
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
              <thead className="bg-panel-2 text-xs uppercase tracking-wider text-mute">
                <tr>
                  <th className="px-4 py-2.5 font-medium">#</th>
                  <th className="px-4 py-2.5 font-medium">Requester</th>
                  <th className="px-4 py-2.5 font-medium">Batch / slot</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Randomness</th>
                  <th className="px-4 py-2.5 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {reqs.map((r) => {
                  const expired = !r.settled && now >= r.requestedAt + timeout;
                  const v = verified[String(r.id)];
                  return (
                    <tr key={String(r.id)} className="align-top">
                      <td className="px-4 py-3 font-mono">{String(r.id)}</td>
                      <td className="px-4 py-3 font-mono text-xs text-mute">
                        {short(r.requester)}
                        <div className="text-dim">{ago(r.requestedAt)}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-mute">
                        {r.batchId} / {r.slot}
                      </td>
                      <td className="px-4 py-3">
                        {r.randomness ? <Badge tone="ok">fulfilled</Badge> : r.settled ? <Badge tone="mute">refunded</Badge> : expired ? <Badge tone="bad">expired</Badge> : <Badge tone="warn">pending</Badge>}
                      </td>
                      <td className="max-w-[280px] px-4 py-3">
                        {r.randomness ? <Mono className="text-fg/90">{toHex(r.randomness, { size: 32 })}</Mono> : <span className="text-dim">—</span>}
                        {v && (
                          <div className={`mt-2 space-y-0.5 text-xs ${v.ok ? "text-ok" : "text-bad"}`}>
                            {v.lines.map((l) => (
                              <div key={l} className="break-all">
                                {l}
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {r.randomness > 0n && (
                          <Button variant="ghost" onClick={() => verify(r)}>
                            Verify
                          </Button>
                        )}
                        {expired && account?.toLowerCase() === r.requester.toLowerCase() && (
                          <Button variant="danger" onClick={() => refund(r.id)}>
                            Refund
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {reqs.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-dim">
                      No requests yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <h2 className="mb-4 mt-10 text-lg font-semibold">Committed entropy batches</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {batches.map((b) => (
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
                  <div>
                    Root <Mono>{b.root}</Mono>
                  </div>
                  <XebTranscript uri={b.proofURI} />
                  <div className="break-all">
                    Evidence:{" "}
                    {b.proofURI.startsWith("http") ? (
                      <a href={b.proofURI} target="_blank" rel="noreferrer" className="text-q underline decoration-dotted">
                        {b.proofURI}
                      </a>
                    ) : (
                      <Mono>{b.proofURI || "—"}</Mono>
                    )}
                  </div>
                </div>
              </Card>
            ))}
            {batches.length === 0 && <p className="text-sm text-dim">No batches committed yet.</p>}
          </div>

          <QuantumArt available={available} />
        </>
      )}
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
                  {available === 0n ? "No entropy available right now" : account ? `Mint · ${eth(price)} ETH` : "Connect wallet & mint"}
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
            {err && <span className="ml-auto text-xs text-bad">{err}</span>}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {list.map((t) => (
              <a key={String(t.id)} href={`#/explorer/token:${t.id}`} className="group rounded-2xl border border-line bg-panel p-2 transition hover:border-line-2">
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
              {mineOnly ? (mineIds === undefined ? "Looking up your tokens…" : "You don't own any Qudit Interference tokens yet.") : supply === 0n ? "Nothing minted yet." : "Loading…"}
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

type Transcript = {
  backend: string;
  jobId: string;
  seed: string;
  extractorSeed?: string;
  numQubits: number;
  depth: number;
  shots: number;
  xeb: number;
  idealXeb?: number;
  extractor: string;
  hMinPerBit?: number;
  rawBits: number;
  outBits: number;
  physicalQubits?: number[];
};

/** Random-circuit-sampling transcript committed with ibm-xeb batches ("ibm-xeb:" + JSON). */
function XebTranscript({ uri }: { uri: string }) {
  if (!uri.startsWith("ibm-xeb:")) return null;
  let t: Transcript;
  try {
    t = JSON.parse(uri.slice("ibm-xeb:".length));
  } catch {
    return null;
  }
  const rows: [string, string][] = [
    ["Backend / IBM job", `${t.backend} · ${t.jobId}`],
    ["Circuit", `${t.numQubits} qubits × depth ${t.depth}, ${t.shots} shots, seed ${t.seed.slice(0, 18)}…`],
    ["Linear XEB", `${t.xeb.toFixed(4)}${t.idealXeb !== undefined ? ` (noiseless device: ${t.idealXeb.toFixed(3)})` : ""}`],
    ["Extractor", `${t.extractor}: ${t.rawBits} raw bits → ${t.outBits} output bits${t.hMinPerBit ? `, assumed min-entropy ${t.hMinPerBit.toFixed(3)}/bit` : ""}`],
  ];
  if (t.physicalQubits) rows.push(["Physical qubits", t.physicalQubits.join(", ")]);
  return (
    <div className="my-2 rounded-lg border border-q/25 bg-q/5 p-3">
      <div className="mb-1.5 font-mono text-[11px] uppercase tracking-wider text-q">Random-circuit sampling transcript</div>
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-dim">{k}</dt>
            <dd className="break-all font-mono text-fg/90">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-[11px] text-dim">
        XEB above 0 means the samples correlate with the circuit's ideal output, which a classical guesser without the circuit cannot fake cheaply. It
        is evidence published with the batch, not a proof checked on chain.
      </p>
    </div>
  );
}
