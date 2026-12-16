import { useCallback, useEffect, useState } from "react";
import { encodeFunctionData, erc20Abi, isAddress, parseEther, parseUnits, type Address, type Hex } from "viem";
import { pkHash, signVaultExecution, type VaultCall } from "@shared/lamport";
import { Badge, Button, Card, Field, Input, Mono, NotDeployed, PageHead, Stat, TxNote, type TxState } from "../components/ui";
import { ABI } from "../lib/contracts";
import { KNOWN_TOKENS, explorerAddress } from "../lib/chains";
import { useWallet } from "../lib/wallet";
import { errMsg, eth, short, units } from "../lib/format";
import {
  callsOf,
  clearPending,
  decryptSeed,
  downloadJson,
  encryptSeed,
  forgetKeystore,
  loadKeystore,
  loadPending,
  newSeed,
  saveKeystore,
  savePending,
  toPending,
  type Keystore,
  type Pending,
} from "../lib/keystore";

export function Vault() {
  const { deployment, chain } = useWallet();
  const [ks, setKs] = useState<Keystore | undefined>(() => loadKeystore(chain.id));
  const [seed, setSeed] = useState<Hex>();
  useEffect(() => {
    setKs(loadKeystore(chain.id));
    setSeed(undefined);
  }, [chain.id]);

  return (
    <div>
      <PageHead kicker="03 · Vault" title="A vault no quantum computer can open">
        Funds in a Qudit vault move only with a Lamport signature — a hash-based scheme that stays secure against quantum attacks. Your key is
        generated and encrypted in this browser, and it rotates after every transaction. Any wallet can relay a signed transaction and pay the gas,
        but no wallet key can move the funds.
      </PageHead>
      {!deployment ? (
        <NotDeployed />
      ) : !ks ? (
        <CreateOrImport onReady={(k, s) => (setKs(k), setSeed(s))} />
      ) : !seed ? (
        <Unlock ks={ks} onUnlock={setSeed} onForget={() => (forgetKeystore(chain.id), setKs(undefined))} />
      ) : (
        <Dashboard ks={ks} seed={seed} onLock={() => setSeed(undefined)} />
      )}
    </div>
  );
}

function CreateOrImport({ onReady }: { onReady: (ks: Keystore, seed: Hex) => void }) {
  const { deployment, publicClient, chain } = useWallet();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [importPw, setImportPw] = useState("");
  const [file, setFile] = useState<Keystore>();

  const create = async () => {
    setErr("");
    if (pw.length < 10) return setErr("Use a password of at least 10 characters.");
    if (pw !== pw2) return setErr("Passwords don't match.");
    setBusy(true);
    try {
      const s = newSeed();
      const salt = newSeed();
      const pk0 = pkHash(s, 0n);
      const vault = (await publicClient.readContract({
        address: deployment!.QuantumVaultFactory,
        abi: ABI.factory,
        functionName: "predict",
        args: [pk0, salt],
      })) as Address;
      const k = await encryptSeed(s, pw, { chainId: chain.id, factory: deployment!.QuantumVaultFactory, vault, salt });
      saveKeystore(k);
      downloadJson(`qudit-vault-${vault.slice(0, 10)}.json`, k);
      onReady(k, s);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const doImport = async () => {
    setErr("");
    if (!file) return;
    try {
      if (file.kind !== "qudit-quantum-vault") throw new Error("Not a Qudit vault backup.");
      if (file.chainId !== chain.id) throw new Error(`This backup is for chain ${file.chainId}. Switch network first.`);
      const s = await decryptSeed(file, importPw);
      saveKeystore(file);
      onReady(file, s);
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Create a new vault">
        <div className="space-y-4">
          <Field label="Password" hint="Encrypts your key in this browser and in the backup file. It cannot be recovered.">
            <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </Field>
          <Field label="Repeat password">
            <Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </Field>
          <Button className="w-full" onClick={create} disabled={busy}>
            {busy ? "Generating key…" : "Generate key & download backup"}
          </Button>
          <ul className="space-y-1 text-xs text-dim">
            <li>· Your vault address is known immediately — you can receive funds before deploying it.</li>
            <li>· Keep the backup file and the password. Without both, funds are lost for good.</li>
          </ul>
        </div>
      </Card>
      <Card title="Restore from backup">
        <div className="space-y-4">
          <Field label="Backup file">
            <input
              type="file"
              accept="application/json"
              className="block w-full text-sm text-mute file:mr-3 file:rounded-md file:border-0 file:bg-panel-2 file:px-3 file:py-1.5 file:text-fg"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setFile(JSON.parse(await f.text()));
              }}
            />
          </Field>
          <Field label="Password">
            <Input type="password" value={importPw} onChange={(e) => setImportPw(e.target.value)} />
          </Field>
          <Button variant="ghost" className="w-full" onClick={doImport} disabled={!file}>
            Restore
          </Button>
        </div>
      </Card>
      {err && <div className="text-sm text-bad lg:col-span-2">{err}</div>}
    </div>
  );
}

function Unlock({ ks, onUnlock, onForget }: { ks: Keystore; onUnlock: (s: Hex) => void; onForget: () => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  return (
    <Card title="Unlock vault" className="max-w-lg">
      <div className="mb-4 text-sm text-mute">
        Vault <Mono className="text-fg">{ks.vault}</Mono>
      </div>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            onUnlock(await decryptSeed(ks, pw));
          } catch (x) {
            setErr(errMsg(x));
          }
        }}
      >
        <Input type="password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
        <Button type="submit">Unlock</Button>
      </form>
      {err && <div className="mt-2 text-sm text-bad">{err}</div>}
      <div className="mt-5 flex gap-4 text-xs">
        <button className="text-mute underline decoration-dotted" onClick={() => downloadJson(`qudit-vault-${ks.vault.slice(0, 10)}.json`, ks)}>
          Download backup again
        </button>
        <button
          className="text-bad underline decoration-dotted"
          onClick={() => confirm("Remove this vault from this browser? Make sure you have the backup file.") && onForget()}
        >
          Remove from this browser
        </button>
      </div>
    </Card>
  );
}

type Asset = { symbol: string; address?: Address; decimals: number; balance: bigint };

function Dashboard({ ks, seed, onLock }: { ks: Keystore; seed: Hex; onLock: () => void }) {
  const { publicClient, getWalletClient, chain, account } = useWallet();
  const vault = ks.vault;
  const [deployed, setDeployed] = useState<boolean>();
  const [nonce, setNonce] = useState<bigint>();
  const [onchainPk, setOnchainPk] = useState<Hex>();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [pending, setPending] = useState<Pending | undefined>(() => loadPending(vault));
  const [tx, setTx] = useState<TxState>({ status: "idle" });
  const [deposit, setDeposit] = useState("0.01");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [assetIdx, setAssetIdx] = useState(0);

  const load = useCallback(async () => {
    const code = await publicClient.getCode({ address: vault });
    const isDeployed = !!code && code !== "0x";
    setDeployed(isDeployed);
    let n = 0n;
    if (isDeployed) {
      const [nn, pk] = (await Promise.all([
        publicClient.readContract({ address: vault, abi: ABI.vault, functionName: "nonce" }),
        publicClient.readContract({ address: vault, abi: ABI.vault, functionName: "pkHash" }),
      ])) as [bigint, Hex];
      n = nn;
      setOnchainPk(pk);
      const p = loadPending(vault);
      if (p && BigInt(p.nonce) < n) {
        clearPending(vault); // confirmed: key consumed, safe to forget
        setPending(undefined);
      }
    }
    setNonce(n);
    const tokens = KNOWN_TOKENS[chain.id] ?? [];
    const [ethBal, ...tokenBals] = await Promise.all([
      publicClient.getBalance({ address: vault }),
      ...tokens.map((t) => publicClient.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [vault] }).catch(() => 0n)),
    ]);
    setAssets([{ symbol: "ETH", decimals: 18, balance: ethBal }, ...tokens.map((t, i) => ({ ...t, balance: tokenBals[i] as bigint }))]);
  }, [publicClient, vault, chain.id]);

  useEffect(() => {
    load().catch(() => {});
    const t = setInterval(() => load().catch(() => {}), 10000);
    return () => clearInterval(t);
  }, [load]);

  const expectedPk = nonce !== undefined ? pkHash(seed, nonce) : undefined;
  const keyInSync = !deployed || !onchainPk || !expectedPk || onchainPk.toLowerCase() === expectedPk.toLowerCase();

  const run = async (label: string, fn: () => Promise<Hex>) => {
    setTx({ status: "pending", message: label });
    try {
      const hash = await fn();
      setTx({ status: "pending", hash, message: label });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      setTx({ status: r.status === "success" ? "done" : "error", hash, message: `${label}: ${r.status === "success" ? "confirmed" : "reverted"}.` });
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
    load();
  };

  const deploy = () =>
    run("Deploy vault", async () => {
      const wc = await getWalletClient();
      return wc.writeContract({ address: ks.factory, abi: ABI.factory, functionName: "createVault", args: [pkHash(seed, 0n), ks.salt], chain, account: wc.account });
    });

  const doDeposit = () =>
    run("Deposit", async () => {
      const wc = await getWalletClient();
      return wc.sendTransaction({ to: vault, value: parseEther(deposit), chain, account: wc.account });
    });

  const broadcast = (p: Pending) =>
    run(p.label, async () => {
      const wc = await getWalletClient();
      const hash = await wc.writeContract({
        address: vault,
        abi: ABI.vault,
        functionName: "execute",
        args: [callsOf(p), p.nextPkHash, p.sig, p.other],
        chain,
        account: wc.account,
      });
      const withHash = { ...p, txHash: hash };
      savePending(vault, withHash);
      setPending(withHash);
      return hash;
    });

  const send = async () => {
    if (nonce === undefined || !deployed) return;
    if (pending && BigInt(pending.nonce) === nonce) return setTx({ status: "error", message: "A signed transaction is pending. Re-broadcast it first." });
    const a = assets[assetIdx];
    if (!isAddress(to)) return setTx({ status: "error", message: "Recipient is not a valid address." });
    let call: VaultCall;
    try {
      call = a.address
        ? { target: a.address, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, parseUnits(amount, a.decimals)] }) }
        : { target: to, value: parseEther(amount), data: "0x" };
    } catch {
      return setTx({ status: "error", message: "Invalid amount." });
    }
    const s = signVaultExecution(seed, BigInt(chain.id), vault, nonce, [call]);
    const p = toPending(nonce, s.calls, s.nextPkHash, s.sig, s.other, `Send ${amount} ${a.symbol} to ${short(to)}`);
    // Persist BEFORE broadcasting: once the signature is public, key #nonce must never sign anything else.
    savePending(vault, p);
    setPending(p);
    await broadcast(p);
  };

  const pendingHere = pending && nonce !== undefined && BigInt(pending.nonce) === nonce;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-panel px-5 py-4">
        <div>
          <div className="text-xs uppercase tracking-wider text-mute">Your quantum vault</div>
          <a href={explorerAddress(chain, vault)} target="_blank" rel="noreferrer" className="font-mono text-sm text-fg hover:text-q">
            {vault}
          </a>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {deployed === false && <Badge tone="warn">not deployed yet</Badge>}
          {deployed && <Badge tone="ok">deployed</Badge>}
          <Badge tone="q">Lamport · keccak256</Badge>
          <Button variant="ghost" onClick={onLock}>
            Lock
          </Button>
        </div>
      </div>

      {!keyInSync && (
        <div className="rounded-xl border border-bad/40 bg-bad/5 px-4 py-3 text-sm text-bad">
          The on-chain key does not match key #{String(nonce)} from your seed. This backup may belong to a different vault, or the vault was used from
          elsewhere. Don't sign anything until this is resolved.
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Signatures used" value={nonce?.toString() ?? "—"} sub="each key signs once" />
        <Stat label="Current key" value={`#${nonce?.toString() ?? "—"}`} sub={onchainPk ? short(onchainPk, 6) : "—"} />
        <Stat label="ETH" value={eth(assets[0]?.balance, 5)} />
        <Stat label="Security" value="post-quantum" sub="hash-based, 128-bit vs Grover" />
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Card title="Assets">
          <div className="divide-y divide-line">
            {assets.map((a) => (
              <div key={a.symbol} className="flex justify-between py-2 text-sm">
                <span className="text-mute">{a.symbol}</span>
                <span className="font-mono">{units(a.balance, a.decimals, 6)}</span>
              </div>
            ))}
          </div>
          {chain.id !== 4663 && <p className="mt-3 text-xs text-dim">Stock-token balances are shown on Robinhood Chain mainnet.</p>}
        </Card>

        <Card title="Deposit">
          <div className="space-y-3">
            {deployed === false && (
              <>
                <p className="text-sm text-mute">Deploy the vault contract once. Any wallet can pay the gas; it gets no control over the vault.</p>
                <Button className="w-full" onClick={deploy} disabled={tx.status === "pending"}>
                  Deploy vault
                </Button>
                <div className="border-t border-line pt-3 text-xs text-dim">You can deposit before deploying — the address is fixed.</div>
              </>
            )}
            <Field label="Amount (ETH)">
              <Input value={deposit} onChange={(e) => setDeposit(e.target.value)} />
            </Field>
            <Button variant="ghost" className="w-full" onClick={doDeposit} disabled={tx.status === "pending"}>
              {account ? "Deposit from wallet" : "Connect wallet & deposit"}
            </Button>
            <p className="text-xs text-dim">For tokens, send them to the vault address from any wallet.</p>
          </div>
        </Card>

        <Card title="Send with a quantum-safe signature">
          {pendingHere ? (
            <div className="space-y-3 text-sm">
              <p className="text-warn">Pending: {pending!.label}</p>
              <p className="text-xs text-dim">
                Key #{pending!.nonce} has signed this exact transaction. For safety it can only ever be used for this one, so if it hasn't confirmed,
                send it again.
              </p>
              <Button className="w-full" onClick={() => broadcast(pending!)} disabled={tx.status === "pending"}>
                Re-broadcast
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <Field label="Asset">
                <select value={assetIdx} onChange={(e) => setAssetIdx(Number(e.target.value))} className="w-full rounded-lg border border-line-2 bg-ink px-3 py-2 text-sm">
                  {assets.map((a, i) => (
                    <option key={a.symbol} value={i}>
                      {a.symbol}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="To">
                <Input placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value.trim())} />
              </Field>
              <Field label="Amount">
                <Input value={amount} onChange={(e) => setAmount(e.target.value)} />
              </Field>
              <Button className="w-full" onClick={send} disabled={!deployed || !keyInSync || tx.status === "pending"}>
                Sign with key #{nonce?.toString() ?? "—"} & send
              </Button>
              <p className="text-xs text-dim">Signing happens in your browser. Your connected wallet only relays the transaction and pays gas.</p>
            </div>
          )}
        </Card>
      </div>
      <TxNote tx={tx} />
    </div>
  );
}
