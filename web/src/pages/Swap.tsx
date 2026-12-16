import { useCallback, useEffect, useMemo, useState } from "react";
import { erc20Abi, getAbiItem, parseAbi, sha256, toHex, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { Badge, Button, Card, Field, Input, Mono, NotDeployed, PageHead, TxNote, type TxState } from "../components/ui";
import { ABI, SWAP_KIND } from "../lib/contracts";
import { KNOWN_TOKENS } from "../lib/chains";
import { useWallet } from "../lib/wallet";
import { errMsg, short } from "../lib/format";
import { fmtAmount, fmtDate, isAddr, parseAmount, relTime, tokenMeta, type TokenMeta } from "../lib/tokens";

// ---------------------------------------------------------------- types & helpers

type Asset = { kind: number; token: Address; id: bigint; amount: bigint };
type Offer = { id: bigint; maker: Address; taker: Address; expiry: bigint; open: boolean; give: Asset; want: Asset };
type Lock = {
  id: bigint;
  sender: Address;
  recipient: Address;
  hashlock: Hex;
  timelock: bigint;
  claimed: boolean;
  refunded: boolean;
  asset: Asset;
  secret?: Hex;
};
type Metas = Record<string, TokenMeta>;
type WC = Awaited<ReturnType<ReturnType<typeof useWallet>["getWalletClient"]>>;

const ZERO32 = `0x${"0".repeat(64)}` as Hex;
const fungible = (k: number) => k === 0 || k === 1;
const now = () => Math.floor(Date.now() / 1000);
const eqAddr = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

const APPROVAL_ABI = parseAbi([
  "function isApprovedForAll(address owner, address operator) view returns (bool)",
  "function setApprovalForAll(address operator, bool approved)",
  "function getApproved(uint256 tokenId) view returns (address)",
]);

const SECRETS_KEY = "qudit.htlc.secrets";
function loadSecrets(): Record<string, Hex> {
  try {
    return JSON.parse(localStorage.getItem(SECRETS_KEY) || "{}");
  } catch {
    return {};
  }
}
function saveSecret(hashlock: Hex, secret: Hex) {
  const all = loadSecrets();
  all[hashlock.toLowerCase()] = secret;
  localStorage.setItem(SECRETS_KEY, JSON.stringify(all));
}

/** getLogs over the whole range, falling back to fixed chunks when the RPC refuses a wide range. */
async function scanLogs(pc: PublicClient, params: Record<string, unknown>, fromBlock: bigint): Promise<any[]> {
  try {
    return await pc.getLogs({ ...(params as any), fromBlock, toBlock: "latest" });
  } catch {
    const latest = await pc.getBlockNumber();
    const STEP = 50_000n;
    if ((latest - fromBlock) / STEP > 400n) throw new Error("Log range too large for this RPC.");
    const out: any[] = [];
    for (let b = fromBlock; b <= latest; b += STEP) {
      const to = b + STEP - 1n > latest ? latest : b + STEP - 1n;
      out.push(...(await pc.getLogs({ ...(params as any), fromBlock: b, toBlock: to })));
    }
    return out;
  }
}

/** Approve the swap contract for whatever `asset` the connected wallet is about to hand over. */
async function ensureApproval(pc: PublicClient, wc: WC, asset: Asset, spender: Address, note: (m: string) => void) {
  const owner = wc.account.address;
  const send = async (label: string, req: any) => {
    note(`${label} (approval)…`);
    const hash = await wc.writeContract({ ...req, chain: wc.chain, account: wc.account });
    const r = await pc.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${label} reverted.`);
  };
  if (asset.kind === 1) {
    const allowance = await pc.readContract({ address: asset.token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
    if (allowance < asset.amount)
      await send("Approve token", { address: asset.token, abi: erc20Abi, functionName: "approve", args: [spender, asset.amount] });
  } else if (asset.kind === 2 || asset.kind === 3) {
    const all = await pc.readContract({ address: asset.token, abi: APPROVAL_ABI, functionName: "isApprovedForAll", args: [owner, spender] });
    if (all) return;
    if (asset.kind === 2) {
      const single = await pc.readContract({ address: asset.token, abi: APPROVAL_ABI, functionName: "getApproved", args: [asset.id] }).catch(() => zeroAddress);
      if (eqAddr(single, spender)) return;
    }
    await send("Set approval for all", { address: asset.token, abi: APPROVAL_ABI, functionName: "setApprovalForAll", args: [spender, true] });
  }
}

function useTx(onDone?: () => void) {
  const { publicClient, getWalletClient } = useWallet();
  const [tx, setTx] = useState<TxState>({ status: "idle" });
  const run = async (label: string, fn: (wc: WC, note: (m: string) => void) => Promise<Hex>) => {
    setTx({ status: "pending", message: label });
    try {
      const wc = await getWalletClient();
      const hash = await fn(wc, (m) => setTx({ status: "pending", message: m }));
      setTx({ status: "pending", hash, message: label });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      setTx({ status: r.status === "success" ? "done" : "error", hash, message: r.status === "success" ? `${label}: confirmed.` : `${label}: reverted.` });
      onDone?.();
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };
  return { tx, run, busy: tx.status === "pending" };
}

function useMeta(token?: Address) {
  const { publicClient, chain } = useWallet();
  const [m, setM] = useState<TokenMeta>();
  useEffect(() => {
    setM(undefined);
    if (!token) return;
    let stop = false;
    tokenMeta(publicClient, chain.id, token)
      .then((x) => !stop && setM(x))
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, [token, publicClient, chain.id]);
  return m;
}

async function loadMetas(pc: PublicClient, chainId: number, tokens: Address[]): Promise<Metas> {
  const uniq = [...new Set(tokens.filter((t) => t !== zeroAddress).map((t) => t.toLowerCase()))] as Address[];
  const out: Metas = {};
  await Promise.all(
    uniq.map(async (t) => {
      try {
        out[t] = await tokenMeta(pc, chainId, t);
      } catch {}
    }),
  );
  return out;
}

function assetText(a: Asset, metas: Metas, amount = a.amount) {
  const m = metas[a.token.toLowerCase()];
  const sym = m?.symbol && m.symbol !== "?" ? m.symbol : short(a.token);
  if (a.kind === 0) return `${fmtAmount(amount, 18)} ETH`;
  if (a.kind === 1) return m?.hasDecimals ? `${fmtAmount(amount, m.decimals)} ${sym}` : `${amount} raw ${sym}`;
  if (a.kind === 2) return `${sym} #${a.id}`;
  return `${amount} × ${sym} #${a.id}`;
}

function decimalsOf(a: Asset, metas: Metas): number | undefined {
  if (a.kind === 0) return 18;
  if (a.kind === 1) {
    const m = metas[a.token.toLowerCase()];
    return m?.hasDecimals ? m.decimals : undefined;
  }
  return 0;
}

// ---------------------------------------------------------------- asset picker

type AssetForm = { kind: number; preset: string; custom: string; amount: string; id: string };
const emptyForm = (kind = 0): AssetForm => ({ kind, preset: "", custom: "", amount: "", id: "" });

function formToken(f: AssetForm): Address | undefined {
  if (f.kind === 0) return zeroAddress;
  const a = f.kind === 1 && f.preset && f.preset !== "custom" ? f.preset : f.custom.trim();
  return isAddr(a) ? (a as Address) : undefined;
}

function buildAsset(f: AssetForm, meta?: TokenMeta): { asset?: Asset; error?: string } {
  const token = formToken(f);
  if (!token) return { error: "Enter a token address." };
  if (f.kind === 0) {
    const amount = parseAmount(f.amount, 18);
    return amount ? { asset: { kind: 0, token, id: 0n, amount } } : { error: "Enter an ETH amount." };
  }
  if (f.kind === 1) {
    if (!meta) return { error: "Reading token…" };
    if (!meta.hasDecimals) return { error: "decimals() could not be read; not an ERC-20?" };
    const amount = parseAmount(f.amount, meta.decimals);
    return amount ? { asset: { kind: 1, token, id: 0n, amount } } : { error: "Enter an amount." };
  }
  let id: bigint;
  try {
    id = BigInt(f.id.trim());
    if (id < 0n || f.id.trim() === "") throw 0;
  } catch {
    return { error: "Enter a token id." };
  }
  if (f.kind === 2) return { asset: { kind: 2, token, id, amount: 1n } };
  const amount = parseAmount(f.amount, 0);
  return amount ? { asset: { kind: 3, token, id, amount } } : { error: "Enter a whole-number amount." };
}

function AssetPicker({ label, f, set, meta }: { label: string; f: AssetForm; set: (f: AssetForm) => void; meta?: TokenMeta }) {
  const { chain } = useWallet();
  const known = KNOWN_TOKENS[chain.id] ?? [];
  const token = formToken(f);
  return (
    <div className="space-y-3 rounded-xl border border-line bg-ink/40 p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium uppercase tracking-wider text-mute">{label}</span>
        <div className="flex gap-1">
          {SWAP_KIND.map((k, i) => (
            <button
              key={k}
              type="button"
              onClick={() => set({ ...emptyForm(i), amount: i === 2 ? "1" : "" })}
              className={`rounded-md px-2 py-1 text-xs ${f.kind === i ? "bg-q/15 text-q" : "text-mute hover:text-fg"}`}
            >
              {k}
            </button>
          ))}
        </div>
      </div>
      {f.kind === 1 && (
        <Field label="Token">
          <select
            value={f.preset || (known.length ? "" : "custom")}
            onChange={(e) => set({ ...f, preset: e.target.value })}
            className="w-full rounded-lg border border-line-2 bg-ink px-3 py-2 text-sm text-fg"
          >
            <option value="">Choose…</option>
            {known.map((t) => (
              <option key={t.address} value={t.address}>
                {t.symbol} · {short(t.address)}
              </option>
            ))}
            <option value="custom">Custom address</option>
          </select>
        </Field>
      )}
      {f.kind !== 0 && (f.kind !== 1 || f.preset === "custom" || !known.length) && (
        <Field label={f.kind === 1 ? "Token address" : "Collection address"} hint={token && meta ? `${meta.symbol}${meta.hasDecimals && f.kind === 1 ? ` · ${meta.decimals} decimals` : ""}` : undefined}>
          <Input placeholder="0x…" value={f.custom} onChange={(e) => set({ ...f, custom: e.target.value })} />
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        {(f.kind === 2 || f.kind === 3) && (
          <Field label="Token id">
            <Input value={f.id} onChange={(e) => set({ ...f, id: e.target.value })} placeholder="0" />
          </Field>
        )}
        {f.kind !== 2 && (
          <Field label={`Amount${f.kind === 0 ? " (ETH)" : f.kind === 1 && meta ? ` (${meta.symbol})` : ""}`}>
            <Input value={f.amount} onChange={(e) => set({ ...f, amount: e.target.value })} placeholder={f.kind === 3 ? "1" : "0.0"} />
          </Field>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- page

export function Swap() {
  const { deployment } = useWallet();
  const address = deployment?.QuantumSwap;
  return (
    <div>
      <PageHead kicker="04 · Swap" title="Peer-to-peer swaps, no bridge">
        Two settlement paths in one contract. An on-chain offer book for same-chain trades of ETH, ERC-20 (Robinhood stock tokens, USDG), ERC-721 and
        ERC-1155, and hash-time-locked contracts for cross-chain atomic swaps locked by sha256(secret).
      </PageHead>
      {!address ? (
        <div className="space-y-5">
          <NotDeployed />
          <HtlcExplainer />
        </div>
      ) : (
        <div className="space-y-5">
          <OfferBook swap={address} />
          <Htlc swap={address} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- offer book

function OfferBook({ swap }: { swap: Address }) {
  const { publicClient, chain, account } = useWallet();
  const [offers, setOffers] = useState<Offer[]>([]);
  const [metas, setMetas] = useState<Metas>({});
  const [total, setTotal] = useState<bigint>();
  const [loadErr, setLoadErr] = useState("");
  const [mineOnly, setMineOnly] = useState(false);

  const load = useCallback(async () => {
    try {
      const c = { address: swap, abi: ABI.swap } as const;
      const n = (await publicClient.readContract({ ...c, functionName: "offerCount" })) as bigint;
      setTotal(n);
      const ids: bigint[] = [];
      for (let i = n - 1n; i >= 0n && ids.length < 100; i--) ids.push(i);
      const rows = await Promise.all(
        ids.map(async (id) => ({ id, ...((await publicClient.readContract({ ...c, functionName: "getOffer", args: [id] })) as any) }) as Offer),
      );
      const open = rows.filter((o) => o.open);
      setOffers(open);
      setMetas(await loadMetas(publicClient, chain.id, open.flatMap((o) => [o.give.token, o.want.token])));
      setLoadErr("");
    } catch (e) {
      setLoadErr(errMsg(e));
    }
  }, [swap, publicClient, chain.id]);

  useEffect(() => {
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);

  const { tx, run, busy } = useTx(load);

  const fill = (o: Offer, wantAmount: bigint) =>
    run(`Fill offer #${o.id}`, async (wc, note) => {
      const w = { ...o.want, amount: wantAmount };
      await ensureApproval(publicClient, wc, w, swap, note);
      note(`Fill offer #${o.id}…`);
      return wc.writeContract({
        address: swap,
        abi: ABI.swap,
        functionName: "fill",
        args: [o.id, wantAmount],
        value: w.kind === 0 ? wantAmount : 0n,
        chain: wc.chain,
        account: wc.account,
      });
    });

  const cancel = (o: Offer) =>
    run(`Cancel offer #${o.id}`, (wc) =>
      wc.writeContract({ address: swap, abi: ABI.swap, functionName: "cancelOffer", args: [o.id], chain: wc.chain, account: wc.account }),
    );

  const shown = mineOnly && account ? offers.filter((o) => eqAddr(o.maker, account) || eqAddr(o.taker, account)) : offers;

  return (
    <div className="grid gap-5 lg:grid-cols-[1.35fr_1fr]">
      <Card
        title="Offer book"
        right={
          <div className="flex items-center gap-3 text-xs text-dim">
            {account && (
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} /> mine
              </label>
            )}
            <span>{total === undefined ? "…" : `${offers.length} open · ${total} total`}</span>
          </div>
        }
      >
        {loadErr && <p className="mb-3 text-xs text-bad">{loadErr}</p>}
        {shown.length === 0 ? (
          <p className="text-sm text-dim">No open offers{mineOnly ? " for this account" : ""} among the latest 100.</p>
        ) : (
          <div className="divide-y divide-line">
            {shown.map((o) => (
              <OfferRow key={String(o.id)} o={o} metas={metas} busy={busy} onFill={fill} onCancel={cancel} />
            ))}
          </div>
        )}
        <TxNote tx={tx} />
      </Card>
      <MakeOffer swap={swap} onDone={load} />
    </div>
  );
}

function OfferRow({
  o,
  metas,
  busy,
  onFill,
  onCancel,
}: {
  o: Offer;
  metas: Metas;
  busy: boolean;
  onFill: (o: Offer, amt: bigint) => void;
  onCancel: (o: Offer) => void;
}) {
  const { account } = useWallet();
  const [amt, setAmt] = useState("");
  const expired = now() >= Number(o.expiry);
  const isPrivate = o.taker !== zeroAddress;
  const mayTake = !isPrivate || eqAddr(o.taker, account);
  const isMaker = eqAddr(o.maker, account);
  const partial = fungible(o.give.kind) && fungible(o.want.kind);
  const wantDec = decimalsOf(o.want, metas);
  const giveDec = decimalsOf(o.give, metas);

  const wantAmount = partial && amt.trim() && wantDec !== undefined ? parseAmount(amt, wantDec) : o.want.amount;
  const valid = wantAmount !== undefined && wantAmount > 0n && wantAmount <= o.want.amount;
  const receive = valid ? (wantAmount === o.want.amount ? o.give.amount : (o.give.amount * wantAmount!) / o.want.amount) : undefined;
  const price =
    partial && wantDec !== undefined && giveDec !== undefined && o.give.amount > 0n
      ? Number(fmtAmount(o.want.amount, wantDec, 12)) / Number(fmtAmount(o.give.amount, giveDec, 12))
      : undefined;

  return (
    <div className="py-3.5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-dim">#{String(o.id)}</span>
        <span className="font-mono text-sm text-fg">{assetText(o.give, metas)}</span>
        <span className="text-xs text-dim">for</span>
        <span className="font-mono text-sm text-fg">{assetText(o.want, metas)}</span>
        {isPrivate && <Badge tone="v">private · {short(o.taker)}</Badge>}
        {expired ? <Badge tone="bad">expired</Badge> : <Badge tone="mute">expires {relTime(o.expiry)}</Badge>}
        {isMaker && <Badge tone="q">yours</Badge>}
      </div>
      <div className="mt-1 text-xs text-dim">
        maker <Mono className="text-[11px]">{short(o.maker)}</Mono>
        {price !== undefined && Number.isFinite(price) && (
          <>
            {" · "}
            {price.toPrecision(6)} {assetSym(o.want, metas)} per {assetSym(o.give, metas)}
          </>
        )}
        {" · "}
        {fmtDate(o.expiry)}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {!expired && mayTake && !isMaker && (
          <>
            {partial && (
              <div className="w-44">
                <Input
                  value={amt}
                  onChange={(e) => setAmt(e.target.value)}
                  placeholder={`max ${wantDec !== undefined ? fmtAmount(o.want.amount, wantDec) : String(o.want.amount)}`}
                  aria-label="Amount to pay"
                />
              </div>
            )}
            <Button onClick={() => valid && onFill(o, wantAmount!)} disabled={busy || !valid} className="py-1.5">
              {partial && amt.trim() ? "Fill partially" : "Fill"}
            </Button>
            {receive !== undefined && partial && amt.trim() && (
              <span className="text-xs text-mute">you get {assetText(o.give, metas, receive)}</span>
            )}
          </>
        )}
        {(isMaker || expired) && (
          <Button variant="ghost" onClick={() => onCancel(o)} disabled={busy} className="py-1.5">
            {isMaker ? "Cancel" : "Return to maker"}
          </Button>
        )}
      </div>
    </div>
  );
}

function assetSym(a: Asset, metas: Metas) {
  if (a.kind === 0) return "ETH";
  const m = metas[a.token.toLowerCase()];
  return m?.symbol && m.symbol !== "?" ? m.symbol : short(a.token);
}

const EXPIRY_PRESETS = [
  ["1h", 1],
  ["24h", 24],
  ["7d", 168],
  ["30d", 720],
] as const;

function MakeOffer({ swap, onDone }: { swap: Address; onDone: () => void }) {
  const { publicClient, account } = useWallet();
  const [give, setGive] = useState<AssetForm>(emptyForm(1));
  const [want, setWant] = useState<AssetForm>(emptyForm(0));
  const [taker, setTaker] = useState("");
  const [hours, setHours] = useState(24);
  const giveMeta = useMeta(give.kind === 0 ? undefined : formToken(give));
  const wantMeta = useMeta(want.kind === 0 ? undefined : formToken(want));
  const g = buildAsset(give, giveMeta);
  const w = buildAsset(want, wantMeta);
  const takerOk = taker.trim() === "" || isAddr(taker);
  const same = g.asset && w.asset && g.asset.kind === w.asset.kind && eqAddr(g.asset.token, w.asset.token) && g.asset.id === w.asset.id;
  const error = g.error ?? w.error ?? (!takerOk ? "Taker must be an address or empty." : same ? "Give and want are the same asset." : undefined);
  const { tx, run, busy } = useTx(onDone);

  const submit = () => {
    if (error || !g.asset || !w.asset) return;
    const give = g.asset;
    const want = w.asset;
    const expiry = BigInt(now() + hours * 3600);
    run("Make offer", async (wc, note) => {
      await ensureApproval(publicClient, wc, give, swap, note);
      note("Make offer…");
      return wc.writeContract({
        address: swap,
        abi: ABI.swap,
        functionName: "makeOffer",
        args: [give, want, taker.trim() ? (taker.trim() as Address) : zeroAddress, expiry],
        value: give.kind === 0 ? give.amount : 0n,
        chain: wc.chain,
        account: wc.account,
      });
    });
  };

  return (
    <Card title="Make an offer">
      <div className="space-y-4">
        <AssetPicker label="You give (escrowed)" f={give} set={setGive} meta={giveMeta} />
        <AssetPicker label="You want" f={want} set={setWant} meta={wantMeta} />
        <Field label="Private taker (optional)" hint="Only this address can fill. Leave empty for anyone.">
          <Input value={taker} onChange={(e) => setTaker(e.target.value)} placeholder="0x…" />
        </Field>
        <Field label="Expires in (hours)">
          <div className="flex gap-2">
            <Input type="number" min={1} value={hours} onChange={(e) => setHours(Math.max(1, Number(e.target.value) || 1))} className="w-28" />
            {EXPIRY_PRESETS.map(([l, h]) => (
              <button key={l} type="button" onClick={() => setHours(h)} className={`rounded-md px-2 text-xs ${hours === h ? "bg-q/15 text-q" : "text-mute hover:text-fg"}`}>
                {l}
              </button>
            ))}
          </div>
        </Field>
        <p className="text-xs text-dim">
          ERC-20/NFT offers first send an approval transaction. ETH and ERC-20 on both sides can be filled partially; the taker gets a pro-rata share,
          rounded down. After expiry anyone can return the escrow to you.
        </p>
        <Button onClick={submit} disabled={!!error || busy} className="w-full">
          {account ? "Make offer" : "Connect wallet & make offer"}
        </Button>
        {error && (give.amount || want.amount || give.custom || want.custom) && <p className="text-xs text-warn">{error}</p>}
        <TxNote tx={tx} />
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- HTLC

function HtlcExplainer() {
  return (
    <Card title="How a cross-chain atomic swap works">
      <ol className="list-decimal space-y-2 pl-5 text-sm text-mute">
        <li>
          <span className="text-fg">Alice</span> generates a 32-byte secret and shares only its hashlock, sha256(secret), with Bob.
        </li>
        <li>
          Alice locks first, on chain A, for Bob, with the <span className="text-fg">longer</span> timelock (e.g. 48h).
        </li>
        <li>
          Bob checks Alice's lock, then locks on chain B for Alice with the same hashlock and a <span className="text-fg">shorter</span> timelock (e.g.
          24h).
        </li>
        <li>Alice claims Bob's lock on chain B with the secret. Claiming publishes the secret on chain B.</li>
        <li>Bob reads the revealed secret and claims Alice's lock on chain A before its timelock.</li>
        <li>If either side stops, each party refunds their own lock once its timelock has passed.</li>
      </ol>
      <p className="mt-3 text-xs text-dim">
        The first lock must have the longer timelock, so Bob always has time to use the secret after Alice reveals it. The other leg needs an HTLC
        with the same sha256 hashlock: this contract on another EVM chain, or a Bitcoin script using OP_SHA256. Claims can be sent by anyone; funds
        always go to the recipient.
      </p>
    </Card>
  );
}

function Htlc({ swap }: { swap: Address }) {
  const { publicClient, deployment, account, chain } = useWallet();
  const [locks, setLocks] = useState<Lock[]>([]);
  const [metas, setMetas] = useState<Metas>({});
  const [extra, setExtra] = useState<bigint[]>([]);
  const [lookup, setLookup] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!deployment) return;
    setLoading(true);
    try {
      const c = { address: swap, abi: ABI.swap } as const;
      const ids = new Set<bigint>(extra);
      if (account) {
        const event = getAbiItem({ abi: ABI.swap, name: "Locked" }) as any;
        const from = BigInt(deployment.fromBlock);
        const [a, b] = await Promise.all([
          scanLogs(publicClient, { address: swap, event, args: { sender: account } }, from),
          scanLogs(publicClient, { address: swap, event, args: { recipient: account } }, from),
        ]);
        for (const l of [...a, ...b]) ids.add(l.args.lockId as bigint);
      }
      const sorted = [...ids].sort((x, y) => (x > y ? -1 : 1));
      const rows = await Promise.all(
        sorted.map(async (id) => {
          const l = (await publicClient.readContract({ ...c, functionName: "getLock", args: [id] })) as any;
          const secret = l.claimed ? ((await publicClient.readContract({ ...c, functionName: "secretOf", args: [id] })) as Hex) : undefined;
          return { id, ...l, secret } as Lock;
        }),
      );
      setLocks(rows);
      setMetas(await loadMetas(publicClient, chain.id, rows.map((r) => r.asset.token)));
      setLoadErr("");
    } catch (e) {
      setLoadErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [swap, deployment, account, publicClient, chain.id, extra]);

  useEffect(() => {
    load();
  }, [load]);

  const { tx, run, busy } = useTx(load);

  const claim = (l: Lock, secret: Hex) =>
    run(`Claim lock #${l.id}`, (wc) =>
      wc.writeContract({ address: swap, abi: ABI.swap, functionName: "claim", args: [l.id, secret], chain: wc.chain, account: wc.account }),
    );
  const refund = (l: Lock) =>
    run(`Refund lock #${l.id}`, (wc) =>
      wc.writeContract({ address: swap, abi: ABI.swap, functionName: "refund", args: [l.id], chain: wc.chain, account: wc.account }),
    );

  const addLookup = () => {
    try {
      const id = BigInt(lookup.trim());
      if (id >= 0n && !extra.includes(id)) setExtra([...extra, id]);
      setLookup("");
    } catch {}
  };

  return (
    <>
      <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
        <CreateLock swap={swap} onDone={load} />
        <HtlcExplainer />
      </div>
      <Card
        title="Locks"
        right={
          <div className="flex items-center gap-2">
            <Input value={lookup} onChange={(e) => setLookup(e.target.value)} placeholder="lock id" className="w-24 py-1 text-xs" />
            <Button variant="ghost" onClick={addLookup} className="px-2.5 py-1 text-xs">
              Look up
            </Button>
          </div>
        }
      >
        {loadErr && <p className="mb-3 text-xs text-bad">{loadErr}</p>}
        {!account && extra.length === 0 ? (
          <p className="text-sm text-dim">Connect a wallet to list locks you sent or receive, or look one up by id to relay a claim.</p>
        ) : locks.length === 0 ? (
          <p className="text-sm text-dim">{loading ? "Loading…" : "No locks found for this account."}</p>
        ) : (
          <div className="divide-y divide-line">
            {locks.map((l) => (
              <LockRow key={String(l.id)} l={l} metas={metas} busy={busy} onClaim={claim} onRefund={refund} />
            ))}
          </div>
        )}
        <TxNote tx={tx} />
      </Card>
    </>
  );
}

function LockRow({
  l,
  metas,
  busy,
  onClaim,
  onRefund,
}: {
  l: Lock;
  metas: Metas;
  busy: boolean;
  onClaim: (l: Lock, s: Hex) => void;
  onRefund: (l: Lock) => void;
}) {
  const { account } = useWallet();
  const stored = useMemo(() => loadSecrets()[l.hashlock.toLowerCase()], [l.hashlock]);
  const [secret, setSecret] = useState<string>(stored ?? "");
  const [copied, setCopied] = useState(false);
  const expired = now() >= Number(l.timelock);
  const settled = l.claimed || l.refunded;
  const secretOk = /^0x[0-9a-fA-F]{64}$/.test(secret.trim()) && sha256(secret.trim() as Hex).toLowerCase() === l.hashlock.toLowerCase();
  const role = eqAddr(l.sender, account) ? "you sent" : eqAddr(l.recipient, account) ? "for you" : undefined;

  return (
    <div className="py-3.5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-dim">#{String(l.id)}</span>
        <span className="font-mono text-sm text-fg">{assetText(l.asset, metas)}</span>
        {role && <Badge tone="q">{role}</Badge>}
        {l.claimed ? (
          <Badge tone="ok">claimed</Badge>
        ) : l.refunded ? (
          <Badge tone="mute">refunded</Badge>
        ) : expired ? (
          <Badge tone="warn">timelock passed</Badge>
        ) : (
          <Badge tone="v">locked · refund {relTime(l.timelock)}</Badge>
        )}
      </div>
      <div className="mt-1 space-y-0.5 text-xs text-dim">
        <div>
          {short(l.sender)} → {short(l.recipient)} · timelock {fmtDate(l.timelock)}
        </div>
        <div>
          hashlock <Mono className="text-[11px] text-mute">{l.hashlock}</Mono>
        </div>
        {l.secret && l.secret !== ZERO32 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ok">revealed secret</span> <Mono className="text-[11px] text-fg">{l.secret}</Mono>
            <button
              className="text-mute underline decoration-dotted hover:text-fg"
              onClick={() => navigator.clipboard?.writeText(l.secret!).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
            >
              {copied ? "copied" : "copy"}
            </button>
          </div>
        )}
      </div>
      {!settled && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {!expired && (
            <>
              <div className="min-w-0 flex-1">
                <Input value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="secret (0x + 64 hex)" aria-label="Secret" />
              </div>
              <Button onClick={() => onClaim(l, secret.trim() as Hex)} disabled={busy || !secretOk} className="py-1.5">
                Claim
              </Button>
            </>
          )}
          {expired && (
            <Button variant="ghost" onClick={() => onRefund(l)} disabled={busy} className="py-1.5">
              Refund to sender
            </Button>
          )}
          {!expired && secret.trim() && !secretOk && <span className="w-full text-xs text-warn">sha256(secret) does not match the hashlock.</span>}
        </div>
      )}
    </div>
  );
}

function CreateLock({ swap, onDone }: { swap: Address; onDone: () => void }) {
  const { publicClient, account } = useWallet();
  const [asset, setAsset] = useState<AssetForm>(emptyForm(0));
  const [recipient, setRecipient] = useState("");
  const [mode, setMode] = useState<"first" | "second">("first");
  const [secret, setSecret] = useState<Hex>();
  const [pasted, setPasted] = useState("");
  const [hours, setHours] = useState(48);
  const meta = useMeta(asset.kind === 0 ? undefined : formToken(asset));
  const a = buildAsset(asset, meta);
  const { tx, run, busy } = useTx(onDone);

  const generate = () => {
    const b = new Uint8Array(32);
    crypto.getRandomValues(b);
    const s = toHex(b);
    saveSecret(sha256(s), s);
    setSecret(s);
  };
  const hashlock: Hex | undefined = mode === "first" ? (secret ? sha256(secret) : undefined) : /^0x[0-9a-fA-F]{64}$/.test(pasted.trim()) ? (pasted.trim() as Hex) : undefined;
  const error =
    a.error ??
    (!isAddr(recipient) ? "Enter the recipient address." : !hashlock ? (mode === "first" ? "Generate a secret first." : "Paste the 32-byte hashlock.") : undefined);

  const submit = () => {
    if (error || !a.asset || !hashlock) return;
    const as = a.asset;
    const timelock = BigInt(now() + hours * 3600);
    run("Create lock", async (wc, note) => {
      await ensureApproval(publicClient, wc, as, swap, note);
      note("Create lock…");
      return wc.writeContract({
        address: swap,
        abi: ABI.swap,
        functionName: "lock",
        args: [as, recipient.trim() as Address, hashlock, timelock],
        value: as.kind === 0 ? as.amount : 0n,
        chain: wc.chain,
        account: wc.account,
      });
    });
  };

  return (
    <Card title="Create a hash-time lock">
      <div className="space-y-4">
        <div className="flex gap-1">
          {(
            [
              ["first", "I lock first (new secret)"],
              ["second", "I lock second (have hashlock)"],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              onClick={() => (setMode(k), setHours(k === "first" ? 48 : 24))}
              className={`rounded-md px-2.5 py-1 text-xs ${mode === k ? "bg-q/15 text-q" : "text-mute hover:text-fg"}`}
            >
              {l}
            </button>
          ))}
        </div>
        {mode === "first" ? (
          <div className="space-y-2">
            <Button variant="ghost" onClick={generate} className="py-1.5">
              {secret ? "Generate a new secret" : "Generate secret"}
            </Button>
            {secret && (
              <div className="space-y-1.5 rounded-lg border border-warn/30 bg-warn/5 p-3 text-xs">
                <div className="text-warn">Secret — keep private until you claim the other leg. Saved in this browser's local storage only.</div>
                <Mono className="text-[11px] text-fg">{secret}</Mono>
                <div className="pt-1 text-mute">Hashlock — share this with the counter-party:</div>
                <Mono className="text-[11px] text-fg">{hashlock}</Mono>
              </div>
            )}
          </div>
        ) : (
          <Field label="Hashlock from the first lock" hint="Use the same hashlock as the counter-party's lock and a shorter timelock than theirs.">
            <Input value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="0x… (32 bytes)" />
          </Field>
        )}
        <AssetPicker label="Asset to lock" f={asset} set={setAsset} meta={meta} />
        <Field label="Recipient" hint="Receives the asset when the secret is revealed here.">
          <Input value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="0x…" />
        </Field>
        <Field label="Timelock (hours)" hint={mode === "first" ? "First lock: use the longer timelock, e.g. 48h." : "Second lock: shorter than the first, e.g. 24h."}>
          <Input type="number" min={1} value={hours} onChange={(e) => setHours(Math.max(1, Number(e.target.value) || 1))} className="w-28" />
        </Field>
        <Button onClick={submit} disabled={!!error || busy} className="w-full">
          {account ? "Create lock" : "Connect wallet & create lock"}
        </Button>
        {error && (recipient || asset.amount || pasted) && <p className="text-xs text-warn">{error}</p>}
        <TxNote tx={tx} />
      </div>
    </Card>
  );
}
