import { useCallback, useEffect, useState } from "react";
import { isAddress, type Address } from "viem";
import { Button, Card, Field, Input, PageHead, Stat, TxNote, type TxState } from "../components/ui";
import { ABI, deploymentFor } from "../lib/contracts";
import { explorerAddress, rhTestnet } from "../lib/chains";
import { useWallet } from "../lib/wallet";
import { ReadError } from "../components/Live";
import { errMsg, eth } from "../lib/format";

const LINK_BASE = "inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition";
const LINK_PRIMARY = `${LINK_BASE} bg-q text-ink hover:brightness-110`;
const LINK_GHOST = `${LINK_BASE} border border-line-2 text-fg hover:border-mute`;
const OFFICIAL_FAUCET = "https://faucet.testnet.chain.robinhood.com";

type State = {
  amount: bigint;
  cooldown: bigint;
  cap: bigint;
  today: bigint;
  balance: bigint;
  now: bigint;
};

function fmtDuration(s: number) {
  if (s >= 86400) return `${+(s / 86400).toFixed(2)} days`;
  if (s >= 3600) return `${+(s / 3600).toFixed(2)} h`;
  if (s >= 60) return `${Math.ceil(s / 60)} min`;
  return `${s}s`;
}

export function Faucet() {
  const { chain, setChain, publicClient, deployment, account, getWalletClient, connect, hasWallet } = useWallet();
  const [st, setSt] = useState<State>();
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [lastErr, setLastErr] = useState("");
  const [to, setTo] = useState("");
  const [last, setLast] = useState<bigint>();
  const [tx, setTx] = useState<TxState>({ status: "idle" });

  const onTestnet = chain.id === rhTestnet.id;
  const faucet = onTestnet ? deployment?.QuditFaucet : undefined;
  const testnetFaucet = deploymentFor(rhTestnet.id)?.QuditFaucet;

  useEffect(() => {
    if (account && !to) setTo(account);
  }, [account]);

  // Numbers from one network must not show under another.
  useEffect(() => {
    setSt(undefined);
    setErr("");
    setLoading(true);
  }, [faucet, publicClient]);

  const load = useCallback(async () => {
    if (!faucet) {
      setSt(undefined);
      setLoading(false);
      return;
    }
    const f = { address: faucet, abi: ABI.faucet } as const;
    const block = await publicClient.getBlock();
    const day = block.timestamp / 86400n;
    const [amount, cooldown, cap, today, balance] = (await Promise.all([
      publicClient.readContract({ ...f, functionName: "dripAmount" }),
      publicClient.readContract({ ...f, functionName: "cooldown" }),
      publicClient.readContract({ ...f, functionName: "dailyCap" }),
      publicClient.readContract({ ...f, functionName: "dripsOnDay", args: [day] }),
      publicClient.getBalance({ address: faucet }),
    ])) as bigint[];
    setSt({ amount, cooldown, cap, today, balance, now: block.timestamp });
    setErr("");
  }, [faucet, publicClient]);

  const refresh = useCallback(() => {
    setLoading(true);
    return load()
      .catch((e) => setErr(errMsg(e)))
      .finally(() => setLoading(false));
  }, [load]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 20000);
    return () => clearInterval(t);
  }, [refresh, tx.status]);

  const valid = isAddress(to.trim(), { strict: false });
  useEffect(() => {
    setLast(undefined);
    setLastErr("");
    if (!faucet || !valid) return;
    publicClient
      .readContract({ address: faucet, abi: ABI.faucet, functionName: "lastDrip", args: [to.trim() as Address] })
      .then((v) => setLast(v as bigint))
      .catch((e) => setLastErr(errMsg(e)));
  }, [faucet, to, valid, publicClient, tx.status]);

  // While loading show a placeholder; after a failed read show a dash, never a made-up 0.
  const blank = loading && !err ? <span className="inline-block h-5 w-16 animate-pulse rounded bg-line-2 align-middle" /> : "—";
  const nextAt = st && last ? last + st.cooldown : 0n;
  const waiting = !!st && !!last && st.now < nextAt;
  const capped = !!st && st.today >= st.cap;
  const empty = !!st && st.balance < st.amount;

  const drip = async () => {
    if (!faucet || !valid) return;
    setTx({ status: "pending", message: "Drip" });
    try {
      const wc = await getWalletClient();
      const hash = await wc.writeContract({ address: faucet, abi: ABI.faucet, functionName: "drip", args: [to.trim() as Address], chain, account: wc.account });
      setTx({ status: "pending", hash, message: "Drip" });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error("Transaction reverted");
      setTx({ status: "done", hash, message: `Sent ${st ? eth(st.amount) : ""} ETH to ${to.trim()}.` });
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };

  return (
    <div>
      <PageHead kicker="Faucet" title="Testnet ETH for trying Qudit">
        A small drip of Robinhood Chain Testnet ETH so you can request randomness, post jobs and create vaults without buying anything. One drip per
        address per cooldown, with a global daily cap. Testnet only; testnet ETH has no value.
      </PageHead>

      {!onTestnet ? (
        <Card title="This faucet runs on the testnet">
          <p className="text-sm text-mute">
            You are on {chain.name}. The Qudit faucet only exists on Robinhood Chain Testnet (chain id {rhTestnet.id}); there is no faucet for mainnet ETH.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => setChain(rhTestnet)}>Switch to {rhTestnet.name}</Button>
            <a href={OFFICIAL_FAUCET} target="_blank" rel="noreferrer" className={LINK_GHOST}>Official Robinhood Chain faucet</a>
          </div>
          {!testnetFaucet && <p className="mt-3 text-xs text-dim">The Qudit faucet contract is not deployed on the testnet yet; the official faucet works meanwhile.</p>}
        </Card>
      ) : !faucet ? (
        <Card title="Faucet not deployed yet">
          <p className="text-sm text-mute">The Qudit faucet contract is not deployed on {chain.name} yet. Use the official Robinhood Chain testnet faucet meanwhile.</p>
          <div className="mt-4"><a href={OFFICIAL_FAUCET} target="_blank" rel="noreferrer" className={LINK_PRIMARY}>Open official faucet</a></div>
        </Card>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Per drip" value={st ? `${eth(st.amount)} ETH` : blank} />
            <Stat label="Cooldown" value={st ? fmtDuration(Number(st.cooldown)) : blank} sub="per address" />
            <Stat label="Drips today" value={st ? `${st.today} / ${st.cap}` : blank} sub="UTC day, all addresses" />
            <Stat label="Faucet balance" value={st ? `${eth(st.balance, 4)} ETH` : blank} sub={st && st.amount > 0n ? `${st.balance / st.amount} drips left` : undefined} />
          </div>
          {err && <ReadError error={err} onRetry={refresh} stale={!!st} />}

          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="Request a drip">
              <div className="space-y-4">
                <Field label="Recipient" hint="Defaults to your connected wallet. Any address works.">
                  <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" />
                </Field>
                {to && !valid && <p className="text-xs text-bad">Not a valid address.</p>}
                {waiting && st && (
                  <p className="text-xs text-warn">
                    This address got a drip recently. Next drip possible in {fmtDuration(Number(nextAt - st.now))} ({new Date(Number(nextAt) * 1000).toLocaleString()}).
                  </p>
                )}
                {lastErr && valid && <p className="text-xs text-bad">Could not check this address's cooldown: {lastErr}</p>}
                {capped && <p className="text-xs text-warn">Today's cap is reached. It resets at 00:00 UTC.</p>}
                {empty && <p className="text-xs text-warn">The faucet is empty right now. Try the official faucet below.</p>}
                <Button className="w-full" onClick={drip} disabled={!valid || waiting || capped || empty || !st || tx.status === "pending"}>
                  {account ? `Drip ${st ? eth(st.amount) : ""} ETH` : hasWallet ? "Connect wallet & drip" : "Drip"}
                </Button>
                {!hasWallet && <p className="text-xs text-dim">No browser wallet detected.</p>}
                {!account && hasWallet && (
                  <button className="text-xs text-q underline decoration-dotted" onClick={() => connect().catch(() => {})}>
                    Connect wallet
                  </button>
                )}
                <TxNote tx={tx} />
              </div>
            </Card>

            <Card title="No gas yet?">
              <div className="space-y-3 text-sm text-mute">
                <p>
                  Calling <span className="font-mono text-fg">drip</span> is a transaction, so the wallet that sends it needs a little gas. The
                  recipient does not: anyone who already has testnet ETH can relay a drip to a brand-new address by entering it above.
                </p>
                <p>For your very first ETH, use the official Robinhood Chain testnet faucet, then come back here for top-ups.</p>
                <a href={OFFICIAL_FAUCET} target="_blank" rel="noreferrer" className={LINK_GHOST}>Official testnet faucet</a>
                <p className="text-xs text-dim">
                  Faucet contract{" "}
                  <a href={explorerAddress(chain, faucet)} target="_blank" rel="noreferrer" className="font-mono hover:text-q">
                    {faucet}
                  </a>
                </p>
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
