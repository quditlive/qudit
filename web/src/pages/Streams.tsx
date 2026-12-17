import { useCallback, useEffect, useState } from "react";
import { erc20Abi, getAbiItem, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { Badge, Button, Card, Field, Input, Mono, NotDeployed, PageHead, TxNote, type TxState } from "../components/ui";
import { Picker } from "../components/Picker";
import { ABI } from "../lib/contracts";
import { KNOWN_TOKENS } from "../lib/chains";
import { useWallet } from "../lib/wallet";
import { errMsg, short } from "../lib/format";
import { ETH_META, fmtAmount, fmtDate, isAddr, parseAmount, relTime, tokenMeta, type TokenMeta } from "../lib/tokens";

type Stream = {
  id: bigint;
  sender: Address;
  recipient: Address;
  token: Address;
  deposit: bigint;
  withdrawn: bigint;
  start: bigint;
  cliff: bigint;
  end: bigint;
  cancelled: boolean;
};
type WC = Awaited<ReturnType<ReturnType<typeof useWallet>["getWalletClient"]>>;

const MAX_U128 = (1n << 128n) - 1n;
const eqAddr = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Same formula as QuantumStream.streamed(), evaluated at `t` (seconds). */
function streamedAt(s: Stream, t: number): bigint {
  if (s.cancelled) return s.withdrawn;
  const tt = BigInt(t);
  if (tt < s.cliff) return 0n;
  if (tt >= s.end) return s.deposit;
  return (s.deposit * (tt - s.start)) / (s.end - s.start);
}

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

function useNow() {
  const [t, setT] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setT(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return t;
}

function fmtDuration(sec: number) {
  if (sec <= 0) return "0s";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return m ? `${m}m` : `${sec}s`;
}

const DURATIONS = [
  ["1h", 3600],
  ["1d", 86400],
  ["7d", 7 * 86400],
  ["30d", 30 * 86400],
  ["90d", 90 * 86400],
  ["365d", 365 * 86400],
] as const;

const CLIFFS = [
  ["none", 0],
  ["1d", 86400],
  ["7d", 7 * 86400],
  ["30d", 30 * 86400],
] as const;

// ---------------------------------------------------------------- page

export function Streams() {
  const { deployment } = useWallet();
  const address = deployment?.QuantumStream;
  return (
    <div>
      <PageHead kicker="05 · Streams" title="Pay by the second">
        Stream ETH or any ERC-20 (USDG, stock tokens) to an address. The total is escrowed up front, the recipient withdraws what has accrued at any
        time, and either side can cancel: the accrued part goes to the recipient, the rest back to the sender.
      </PageHead>
      {!address ? (
        <div className="space-y-5">
          <NotDeployed />
          <Explainer />
        </div>
      ) : (
        <StreamsLive stream={address} />
      )}
    </div>
  );
}

function Explainer() {
  return (
    <Card title="How streams work">
      <ul className="list-disc space-y-1.5 pl-5 text-sm text-mute">
        <li>Accrual is linear from start to end: deposit × (now − start) / (end − start).</li>
        <li>An optional cliff holds back everything until the cliff time; after it, the amount accrued since start unlocks at once.</li>
        <li>Only the recipient can withdraw. Sender or recipient can cancel, which settles both sides in one transaction.</li>
        <li>Fee-on-transfer tokens are rejected: the contract checks that the full deposit arrived.</li>
      </ul>
    </Card>
  );
}

function StreamsLive({ stream }: { stream: Address }) {
  const { publicClient, deployment, account, chain } = useWallet();
  const [rows, setRows] = useState<Stream[]>([]);
  const [metas, setMetas] = useState<Record<string, TokenMeta>>({});
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!deployment || !account) return setRows([]);
    setLoading(true);
    try {
      const event = getAbiItem({ abi: ABI.stream, name: "StreamCreated" }) as any;
      const from = BigInt(deployment.fromBlock);
      const [a, b] = await Promise.all([
        scanLogs(publicClient, { address: stream, event, args: { sender: account } }, from),
        scanLogs(publicClient, { address: stream, event, args: { recipient: account } }, from),
      ]);
      const ids = [...new Set([...a, ...b].map((l) => l.args.streamId as bigint))].sort((x, y) => (x > y ? -1 : 1));
      const list = await Promise.all(
        ids.map(async (id) => ({ id, ...((await publicClient.readContract({ address: stream, abi: ABI.stream, functionName: "getStream", args: [id] })) as any) }) as Stream),
      );
      const m: Record<string, TokenMeta> = {};
      await Promise.all(
        [...new Set(list.map((s) => s.token.toLowerCase()))].map(async (t) => {
          try {
            m[t] = await tokenMeta(publicClient, chain.id, t as Address);
          } catch {}
        }),
      );
      setMetas(m);
      setRows(list);
      setLoadErr("");
    } catch (e) {
      setLoadErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [stream, deployment, account, publicClient, chain.id]);

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  const { tx, run, busy } = useTx(load);
  const act = (fn: "withdraw" | "cancel", s: Stream) =>
    run(`${fn === "withdraw" ? "Withdraw from" : "Cancel"} stream #${s.id}`, (wc) =>
      wc.writeContract({ address: stream, abi: ABI.stream, functionName: fn, args: [s.id], chain: wc.chain, account: wc.account }),
    );

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_1.25fr]">
      <div className="space-y-5">
        <CreateStream stream={stream} onDone={load} />
        <Explainer />
      </div>
      <Card title="Your streams" right={<span className="text-xs text-dim">{account ? `${rows.length} as sender or recipient` : ""}</span>}>
        {loadErr && <p className="mb-3 text-xs text-bad">{loadErr}</p>}
        {!account ? (
          <p className="text-sm text-dim">Connect a wallet to list streams you send or receive.</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-dim">{loading ? "Loading…" : "No streams for this account yet."}</p>
        ) : (
          <div className="divide-y divide-line">
            {rows.map((s) => (
              <StreamRow key={String(s.id)} s={s} meta={metas[s.token.toLowerCase()]} busy={busy} onAct={act} />
            ))}
          </div>
        )}
        <TxNote tx={tx} />
      </Card>
    </div>
  );
}

function StreamRow({ s, meta, busy, onAct }: { s: Stream; meta?: TokenMeta; busy: boolean; onAct: (fn: "withdraw" | "cancel", s: Stream) => void }) {
  const { account } = useWallet();
  const t = useNow();
  const m = s.token === zeroAddress ? ETH_META : meta;
  const dec = m?.hasDecimals ? m.decimals : 0;
  const sym = m?.symbol && m.symbol !== "?" ? m.symbol : short(s.token);
  const fmt = (v: bigint) => `${fmtAmount(v, dec, 6)} ${sym}`;

  const streamed = streamedAt(s, t);
  const available = streamed - s.withdrawn;
  const pct = (v: bigint) => (s.deposit > 0n ? Number((v * 10000n) / s.deposit) / 100 : 0);
  const isRecipient = eqAddr(s.recipient, account);
  const isSender = eqAddr(s.sender, account);
  const ended = BigInt(t) >= s.end;
  const span = Number(s.end - s.start);
  const perDay = span > 0 ? (s.deposit * 86400n) / BigInt(span) : 0n;
  const cliffPct = span > 0 ? Math.min(100, Math.max(0, (Number(s.cliff - s.start) / span) * 100)) : 0;

  return (
    <div className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-dim">#{String(s.id)}</span>
        <span className="font-mono text-sm text-fg">{fmt(s.deposit)}</span>
        {isSender && <Badge tone="v">sending</Badge>}
        {isRecipient && <Badge tone="q">receiving</Badge>}
        {s.cancelled ? (
          <Badge tone="mute">cancelled</Badge>
        ) : ended ? (
          <Badge tone="ok">fully streamed</Badge>
        ) : BigInt(t) < s.cliff ? (
          <Badge tone="warn">cliff {relTime(s.cliff, t)}</Badge>
        ) : BigInt(t) < s.start ? (
          <Badge tone="warn">starts {relTime(s.start, t)}</Badge>
        ) : (
          <Badge tone="ok">streaming · ends {relTime(s.end, t)}</Badge>
        )}
      </div>
      <div className="mt-1 text-xs text-dim">
        <Mono className="text-[11px]">{short(s.sender)}</Mono> → <Mono className="text-[11px]">{short(s.recipient)}</Mono> · {fmtDuration(span)} · ≈ {fmt(perDay)}/day
      </div>

      <div className="relative mt-3 h-2.5 overflow-hidden rounded-full bg-ink" title={`${pct(streamed).toFixed(2)}% streamed`}>
        <div className="absolute inset-y-0 left-0 bg-q/35" style={{ width: `${pct(streamed)}%` }} />
        <div className="absolute inset-y-0 left-0 bg-q" style={{ width: `${pct(s.withdrawn)}%` }} />
        {cliffPct > 0 && cliffPct < 100 && <div className="absolute inset-y-0 w-px bg-warn" style={{ left: `${cliffPct}%` }} />}
      </div>
      <div className="mt-1.5 grid grid-cols-3 gap-2 font-mono text-[11.5px]">
        <div>
          <div className="text-dim">streamed</div>
          <div className="text-fg">{fmt(streamed)}</div>
        </div>
        <div>
          <div className="text-dim">withdrawn</div>
          <div className="text-fg">{fmt(s.withdrawn)}</div>
        </div>
        <div>
          <div className="text-dim">available</div>
          <div className="text-ok">{fmt(available)}</div>
        </div>
      </div>
      <div className="mt-1 text-[11px] text-dim">
        {fmtDate(s.start)} → {fmtDate(s.end)}
        {s.cliff > s.start && <> · cliff {fmtDate(s.cliff)}</>}
      </div>

      {!s.cancelled && (isRecipient || isSender) && (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {isRecipient && (
            <Button onClick={() => onAct("withdraw", s)} disabled={busy || available <= 0n} className="py-1.5">
              Withdraw
            </Button>
          )}
          {!ended && (
            <Button variant="danger" onClick={() => onAct("cancel", s)} disabled={busy} className="py-1.5">
              Cancel
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function CreateStream({ stream, onDone }: { stream: Address; onDone: () => void }) {
  const { publicClient, chain, account } = useWallet();
  const known = KNOWN_TOKENS[chain.id] ?? [];
  const [recipient, setRecipient] = useState("");
  const [tokenSel, setTokenSel] = useState<string>("eth");
  const [custom, setCustom] = useState("");
  const [amount, setAmount] = useState("");
  const [startMode, setStartMode] = useState<"now" | "at">("now");
  const [startAt, setStartAt] = useState("");
  const [cliff, setCliff] = useState(0);
  const [duration, setDuration] = useState(30 * 86400);
  const [meta, setMeta] = useState<TokenMeta>();

  const token: Address | undefined = tokenSel === "eth" ? zeroAddress : tokenSel === "custom" ? (isAddr(custom) ? (custom.trim() as Address) : undefined) : (tokenSel as Address);

  useEffect(() => {
    setMeta(undefined);
    if (!token) return;
    let stop = false;
    tokenMeta(publicClient, chain.id, token)
      .then((m) => !stop && setMeta(m))
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, [token, publicClient, chain.id]);

  const deposit = meta?.hasDecimals ? parseAmount(amount, meta.decimals) : undefined;
  const startTs = startMode === "now" ? undefined : startAt ? Math.floor(new Date(startAt).getTime() / 1000) : NaN;
  const error = !isAddr(recipient)
    ? "Enter the recipient address."
    : !token
      ? "Enter a token address."
      : !meta
        ? "Reading token…"
        : !meta.hasDecimals
          ? "decimals() could not be read; not an ERC-20?"
          : !deposit
            ? "Enter an amount."
            : deposit > MAX_U128
              ? "Amount too large."
              : startTs !== undefined && !Number.isFinite(startTs)
                ? "Pick a start time."
                : cliff > duration
                  ? "Cliff is longer than the duration."
                  : undefined;

  const { tx, run, busy } = useTx(onDone);

  const submit = () => {
    if (error || !token || !deposit) return;
    // "now" is taken at submit time; a start a few seconds before inclusion is fine (accrual starts at once).
    const start = startTs ?? Math.floor(Date.now() / 1000);
    const args = [recipient.trim() as Address, token, deposit, BigInt(start), BigInt(start + cliff), BigInt(start + duration)] as const;
    run("Create stream", async (wc, note) => {
      if (token !== zeroAddress) {
        const allowance = await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [wc.account.address, stream] });
        if (allowance < deposit) {
          note(`Approve ${meta?.symbol ?? "token"} (approval)…`);
          const h = await wc.writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [stream, deposit], chain: wc.chain, account: wc.account });
          const r = await publicClient.waitForTransactionReceipt({ hash: h });
          if (r.status !== "success") throw new Error("Approval reverted.");
        }
      }
      note("Create stream…");
      return wc.writeContract({
        address: stream,
        abi: ABI.stream,
        functionName: "create",
        args: [...args],
        value: token === zeroAddress ? deposit : 0n,
        chain: wc.chain,
        account: wc.account,
      });
    });
  };

  const rate = deposit && duration > 0 ? (deposit * 86400n) / BigInt(duration) : undefined;

  return (
    <Card title="Create a stream">
      <div className="space-y-4">
        <Field label="Recipient">
          <Input value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="0x…" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Asset">
            <Picker
              title="Asset"
              value={tokenSel}
              onChange={setTokenSel}
              className="w-full"
              options={[
                { value: "eth", label: "ETH", sub: "native" },
                ...known.map((t) => ({ value: t.address, label: t.symbol, sub: t.address })),
                { value: "custom", label: "Custom ERC-20", sub: "paste an address" },
              ]}
            />
          </Field>
          <Field label={`Amount${meta ? ` (${meta.symbol})` : ""}`}>
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" />
          </Field>
        </div>
        {tokenSel === "custom" && (
          <Field label="Token address" hint={meta ? `${meta.symbol}${meta.hasDecimals ? ` · ${meta.decimals} decimals` : ""}` : undefined}>
            <Input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="0x…" />
          </Field>
        )}
        <Field label="Start">
          <div className="flex items-center gap-2">
            {(["now", "at"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setStartMode(k)}
                className={`rounded-md px-2 py-1 text-xs ${startMode === k ? "bg-q/15 text-q" : "text-mute hover:text-fg"}`}
              >
                {k === "now" ? "Now" : "At time"}
              </button>
            ))}
            {startMode === "at" && (
              <input
                type="datetime-local"
                value={startAt}
                onChange={(e) => setStartAt(e.target.value)}
                className="rounded-lg border border-line-2 bg-ink px-2 py-1.5 font-mono text-xs text-fg"
              />
            )}
          </div>
        </Field>
        <Field label="Duration">
          <div className="flex flex-wrap gap-1">
            {DURATIONS.map(([l, s]) => (
              <button key={l} type="button" onClick={() => setDuration(s)} className={`rounded-md px-2 py-1 text-xs ${duration === s ? "bg-q/15 text-q" : "text-mute hover:text-fg"}`}>
                {l}
              </button>
            ))}
            <Input
              type="number"
              min={1}
              value={Math.round((duration / 86400) * 1000) / 1000}
              onChange={(e) => setDuration(Math.max(60, Math.round(Number(e.target.value) * 86400) || 60))}
              className="ml-1 w-24 py-1 text-xs"
              aria-label="Duration in days"
            />
            <span className="self-center text-xs text-dim">days</span>
          </div>
        </Field>
        <Field label="Cliff" hint="Nothing can be withdrawn before the cliff.">
          <div className="flex flex-wrap gap-1">
            {CLIFFS.map(([l, s]) => (
              <button key={l} type="button" onClick={() => setCliff(s)} className={`rounded-md px-2 py-1 text-xs ${cliff === s ? "bg-q/15 text-q" : "text-mute hover:text-fg"}`}>
                {l}
              </button>
            ))}
          </div>
        </Field>
        {rate !== undefined && meta?.hasDecimals && (
          <p className="text-xs text-mute">
            ≈ {fmtAmount(rate, meta.decimals, 6)} {meta.symbol}/day over {fmtDuration(duration)}
            {cliff ? `, cliff after ${fmtDuration(cliff)}` : ""}.
          </p>
        )}
        <Button onClick={submit} disabled={!!error || busy} className="w-full">
          {account ? "Create stream" : "Connect wallet & create stream"}
        </Button>
        {error && (recipient || amount || custom) && <p className="text-xs text-warn">{error}</p>}
        <TxNote tx={tx} />
      </div>
    </Card>
  );
}
