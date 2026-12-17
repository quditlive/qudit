import { Children, isValidElement, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  hashMessage,
  isAddress,
  isHex,
  parseEther,
  parseEventLogs,
  size,
  zeroHash,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { findKeyIndex, pkHash, randomSeed, recoveryConfigHash, recoveryMessage, signApproval, vaultDigest, type VaultCall } from "@shared/wots";
import { keygenFromSeed, sign as slhSign, verify as slhVerify } from "@shared/slhdsa";
import { Badge, Button, Card, Field, Input, Mono, PageHead, Stat, TextArea, TxNote, type TxState } from "../components/ui";
import { Picker, TokenIcon } from "../components/Picker";
import { ABI } from "../lib/contracts";
import { KNOWN_TOKENS, explorerAddress } from "../lib/chains";
import { useWallet } from "../lib/wallet";
import { errMsg, eth, short } from "../lib/format";
import { fmtAmount, fmtDate, isAddr, parseAmount, tokenMeta } from "../lib/tokens";
import {
  approvalValid,
  callsOf,
  clearCollect,
  downloadJson,
  downloadText,
  extractSeed,
  isVaultRecord,
  loadApprovals,
  loadCollect,
  loadCustomTokens,
  loadLegacyV1,
  loadRecords,
  makeApprovalFile,
  makeRequest,
  newKdf,
  orderSignatures,
  parseApprovals,
  parseRequest,
  pruneApprovals,
  randomHex32,
  recoveryBackupText,
  removeRecord,
  saveApproval,
  saveCollect,
  saveCustomTokens,
  saveRecord,
  sealSlot,
  serialCalls,
  serialSig,
  setApprovals,
  unlock,
  type ApprovalFile,
  type CollectState,
  type SerialSignature,
  type Session,
  type SigningRequest,
  type StoredApproval,
  type VaultRecord,
} from "../lib/keystore";

// ---------------------------------------------------------------- small helpers

/** Let React paint (spinner text) before a CPU-heavy synchronous step. */
const nextPaint = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 20)));

const DELAYS: [number, string][] = [
  [3600, "1 hour"],
  [6 * 3600, "6 hours"],
  [86400, "1 day"],
  [2 * 86400, "2 days"],
  [7 * 86400, "7 days"],
  [14 * 86400, "14 days"],
  [30 * 86400, "30 days"],
];

function fmtDuration(sec: number) {
  if (sec <= 0) return "0s";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m ${s}s`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

function useNow() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

async function copy(text: string) {
  await navigator.clipboard.writeText(text);
}

function CopyButton({ text, label = "Copy", onCopied }: { text: string; label?: string; onCopied?: () => void }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="ghost"
      onClick={async () => {
        await copy(text);
        setDone(true);
        onCopied?.();
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied" : label}
    </Button>
  );
}

/** Native-select API (<option> children, onChange(e)) drawn with the Picker. */
function Select({ value, onChange, children, className = "" }: { value: string | number; onChange(e: { target: { value: string } }): void; children: ReactNode; className?: string }) {
  const options = Children.toArray(children)
    .filter(isValidElement)
    .map((o: any) => ({ value: String(o.props.value), label: o.props.children }));
  return <Picker value={String(value)} onChange={(v) => onChange({ target: { value: v } })} options={options} className={/\bw-/.test(className) ? className : `w-full ${className}`} />;
}

const Warn = ({ children, tone = "warn" }: { children: ReactNode; tone?: "warn" | "bad" | "ok" }) => {
  const c = { warn: "border-warn/40 bg-warn/5 text-warn", bad: "border-bad/40 bg-bad/5 text-bad", ok: "border-ok/40 bg-ok/5 text-ok" }[tone];
  return <div className={`rounded-xl border px-4 py-3 text-sm ${c}`}>{children}</div>;
};

/** Signer-set editor rows: either a key generated in this browser or a pasted slot-0 commitment. */
type Row = { local: boolean; commitment: string };

function buildSignerSet(rows: Row[], threshold: number) {
  if (rows.length < 1 || rows.length > 16) throw new Error("Use 1 to 16 signers.");
  if (threshold < 1 || threshold > rows.length) throw new Error("Threshold must be between 1 and the number of signers.");
  if (!rows.some((r) => r.local)) throw new Error("At least one signer key must be generated in this browser.");
  const seeds = new Map<number, Hex>();
  const signers: Hex[] = rows.map((r, i) => {
    if (r.local) {
      const s = randomSeed();
      seeds.set(i, s);
      return pkHash(s, 0n);
    }
    const c = r.commitment.trim().toLowerCase();
    if (!isHex(c) || size(c as Hex) !== 32 || c === zeroHash) throw new Error(`Signer ${i}: paste the co-signer's 32-byte commitment (0x + 64 hex).`);
    return c as Hex;
  });
  if (new Set(signers.map((s) => s.toLowerCase())).size !== signers.length) throw new Error("Two signers have the same commitment.");
  return { signers, seeds };
}

function SignerSetEditor({ rows, setRows, threshold, setThreshold }: { rows: Row[]; setRows: (r: Row[]) => void; threshold: number; setThreshold: (t: number) => void }) {
  const n = rows.length;
  const setN = (k: number) => {
    const next = rows.slice(0, k);
    while (next.length < k) next.push({ local: false, commitment: "" });
    setRows(next);
    if (threshold > k) setThreshold(k);
  };
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Signers (N)">
          <Select value={n} onChange={(e) => setN(Number(e.target.value))}>
            {Array.from({ length: 16 }, (_, i) => i + 1).map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Required (M)">
          <Select value={threshold} onChange={(e) => setThreshold(Number(e.target.value))}>
            {Array.from({ length: n }, (_, i) => i + 1).map((k) => (
              <option key={k} value={k}>
                {k} of {n}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="w-14 shrink-0 font-mono text-xs text-mute">slot {i}</span>
            <Select
              className="w-40 shrink-0"
              value={r.local ? "local" : "remote"}
              onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, local: e.target.value === "local" } : x)))}
            >
              <option value="local">This browser</option>
              <option value="remote">Co-signer</option>
            </Select>
            {!r.local && (
              <Input
                placeholder="co-signer commitment 0x…"
                value={r.commitment}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, commitment: e.target.value.trim() } : x)))}
              />
            )}
          </div>
        ))}
      </div>
      <p className="text-xs text-dim">Co-signers open "Join as co-signer" in their own browser and send you their slot-0 commitment. It is public; their seed never leaves their device.</p>
    </div>
  );
}

function PasswordFields({ pw, setPw, pw2, setPw2 }: { pw: string; setPw: (s: string) => void; pw2: string; setPw2: (s: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Password" hint="Encrypts the signer seed(s) here and in the backup file.">
        <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} />
      </Field>
      <Field label="Repeat password">
        <Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
      </Field>
    </div>
  );
}
const checkPw = (pw: string, pw2: string) => {
  if (pw.length < 10) throw new Error("Use a password of at least 10 characters.");
  if (pw !== pw2) throw new Error("Passwords don't match.");
};

const backupName = (r: VaultRecord) => `qudit-vault-v2-${(r.vault ?? r.id).slice(0, 10)}.json`;

// ---------------------------------------------------------------- page

export function Vault() {
  const { deployment, chain } = useWallet();
  const [records, setRecords] = useState<VaultRecord[]>(loadRecords);
  const [session, setSession] = useState<Session>();
  useEffect(() => setSession(undefined), [chain.id]);

  const commit = useCallback((s: Session) => {
    saveRecord(s.record);
    setRecords(loadRecords());
    setSession(s);
  }, []);
  const refresh = () => setRecords(loadRecords());
  const v2 = !!deployment?.SLHDSAVerifier;
  const mine = records.filter((r) => r.chainId === chain.id);

  return (
    <div>
      <PageHead kicker="03 · Vault" title="A vault no quantum computer can open">
        Funds in a Qudit vault move only with hash-based signatures: WOTS+ one-time keys for everyday use, and an optional SLH-DSA (FIPS 205) recovery key
        behind a timelock. Keys are generated and encrypted in this browser. Any wallet can relay a signed transaction and pay the gas, but no wallet key can
        move the funds. Experimental and unaudited.
      </PageHead>
      {session ? (
        <Dashboard key={session.record.id} session={session} commit={commit} onLock={() => setSession(undefined)} />
      ) : (
        <div className="space-y-5">
          {!v2 && (
            <Warn>
              QuantumVault v2 is not deployed on {chain.name} yet. You can still join as a co-signer (key generation runs locally) and manage saved backups;
              creating and using vaults needs the v2 factory.
            </Warn>
          )}
          <LegacyNotice />
          {mine.length > 0 && <SavedVaults records={mine} onUnlock={setSession} onChange={refresh} />}
          <div className="grid gap-5 lg:grid-cols-2">
            {v2 && <CreateVault onReady={commit} />}
            <JoinCosigner onSaved={refresh} />
            <RestoreBackup onSaved={refresh} />
            {v2 && <AddExisting onSaved={refresh} />}
          </div>
          <Explainer />
        </div>
      )}
    </div>
  );
}

function LegacyNotice() {
  const { chain } = useWallet();
  const raw = loadLegacyV1(chain.id);
  if (!raw) return null;
  return (
    <Warn>
      This browser holds a backup of a version-1 (Lamport) vault. This page now manages v2 vaults only. The v1 backup is still in this browser —{" "}
      <button className="underline decoration-dotted" onClick={() => downloadJson(`qudit-vault-v1-${chain.id}.json`, JSON.parse(raw))}>
        download it
      </button>{" "}
      and keep it with its password.
    </Warn>
  );
}

function SavedVaults({ records, onUnlock, onChange }: { records: VaultRecord[]; onUnlock: (s: Session) => void; onChange: () => void }) {
  const [pw, setPw] = useState<Record<string, string>>({});
  const [err, setErr] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string>();
  return (
    <Card title="Vaults in this browser">
      <div className="divide-y divide-line">
        {records.map((r) => (
          <div key={r.id} className="py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-fg">{r.label || "Vault"}</span>
              {r.vault ? <Mono className="text-mute">{r.vault}</Mono> : <Badge tone="warn">co-signer key, not linked yet</Badge>}
              <Badge tone="q">{r.slots.length ? `slots ${r.slots.map((s) => (s.slot < 0 ? "?" : s.slot)).join(", ")}` : "watch / recover"}</Badge>
              {r.recovery && <Badge tone="warn">recovery plan</Badge>}
            </div>
            <form
              className="mt-2 flex gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(r.id);
                setErr({ ...err, [r.id]: "" });
                try {
                  onUnlock(await unlock(r, pw[r.id] ?? ""));
                } catch (x) {
                  setErr({ ...err, [r.id]: errMsg(x) });
                } finally {
                  setBusy(undefined);
                }
              }}
            >
              <Input type="password" placeholder="Password" value={pw[r.id] ?? ""} onChange={(e) => setPw({ ...pw, [r.id]: e.target.value })} />
              <Button type="submit" disabled={busy === r.id}>
                {busy === r.id ? "Unlocking…" : "Unlock"}
              </Button>
            </form>
            {err[r.id] && <div className="mt-1 text-xs text-bad">{err[r.id]}</div>}
            <div className="mt-2 flex gap-4 text-xs">
              <button className="text-mute underline decoration-dotted" onClick={() => downloadJson(backupName(r), r)}>
                Download backup
              </button>
              <button
                className="text-bad underline decoration-dotted"
                onClick={() => {
                  if (confirm("Remove this vault from this browser? Make sure you have the backup file and password.")) {
                    removeRecord(r.id);
                    onChange();
                  }
                }}
              >
                Remove from this browser
              </button>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- create

type Draft = {
  signers: Hex[];
  threshold: number;
  seeds: Map<number, Hex>;
  salt: Hex;
  vault: Address;
  recoverySeed?: Hex;
  recoveryKey: Hex;
  delay: number;
};

function CreateVault({ onReady }: { onReady: (s: Session) => void }) {
  const { deployment, publicClient, chain } = useWallet();
  const [multi, setMulti] = useState(false);
  const [rows, setRows] = useState<Row[]>([
    { local: true, commitment: "" },
    { local: false, commitment: "" },
    { local: false, commitment: "" },
  ]);
  const [threshold, setThreshold] = useState(2);
  const [withRecovery, setWithRecovery] = useState(true);
  const [delay, setDelay] = useState(2 * 86400);
  const [label, setLabel] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [backedUp, setBackedUp] = useState(false);
  const [ack, setAck] = useState(false);

  const generate = async () => {
    setErr("");
    try {
      checkPw(pw, pw2);
      setBusy("Generating keys…");
      await nextPaint();
      const set = multi ? buildSignerSet(rows, threshold) : buildSignerSet([{ local: true, commitment: "" }], 1);
      const t = multi ? threshold : 1;
      let recoverySeed: Hex | undefined;
      let recoveryKey: Hex = "0x";
      if (withRecovery) {
        setBusy("Deriving SLH-DSA recovery key…");
        await nextPaint();
        recoverySeed = randomHex32();
        recoveryKey = keygenFromSeed(recoverySeed).publicKey;
      }
      const salt = randomHex32();
      const d = withRecovery ? delay : 0;
      const vault = (await publicClient.readContract({
        address: deployment!.QuantumVaultFactory,
        abi: ABI.factory,
        functionName: "predict",
        args: [set.signers, t, recoveryKey, BigInt(d), salt],
      })) as Address;
      setDraft({ signers: set.signers, threshold: t, seeds: set.seeds, salt, vault, recoverySeed, recoveryKey, delay: d });
      setBackedUp(false);
      setAck(false);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy("");
    }
  };

  const save = async () => {
    if (!draft) return;
    setErr("");
    try {
      setBusy("Encrypting…");
      const { key, kdf } = await newKdf(pw);
      const slots = await Promise.all([...draft.seeds].map(([slot, seed]) => sealSlot(key, slot, seed, draft.signers[slot])));
      const record: VaultRecord = {
        kind: "qudit-quantum-vault",
        version: 2,
        id: randomHex32().slice(0, 18),
        chainId: chain.id,
        label: label.trim() || (draft.threshold === 1 && draft.signers.length === 1 ? "Vault" : `${draft.threshold}-of-${draft.signers.length} vault`),
        createdAt: new Date().toISOString(),
        vault: draft.vault,
        deploy: {
          factory: deployment!.QuantumVaultFactory,
          salt: draft.salt,
          signers: draft.signers,
          threshold: draft.threshold,
          recoveryKey: draft.recoveryKey,
          recoveryDelay: String(draft.delay),
        },
        kdf,
        slots,
      };
      saveRecord(record);
      downloadJson(backupName(record), record);
      const seeds = new Map(draft.seeds);
      setDraft(undefined); // drops the recovery seed from memory
      onReady({ record, key, seeds, recoverySeeds: new Map() });
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy("");
    }
  };

  if (draft) {
    const text = draft.recoverySeed
      ? recoveryBackupText({ chainName: chain.name, chainId: chain.id, vault: draft.vault, seed: draft.recoverySeed, publicKey: draft.recoveryKey, delaySec: draft.delay })
      : "";
    const canSave = !draft.recoverySeed || (backedUp && ack);
    return (
      <Card title="Review new vault" className="lg:col-span-2">
        <div className="space-y-4 text-sm">
          <div>
            <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">Vault address (counterfactual — it can receive funds before deployment)</div>
            <Mono className="text-fg">{draft.vault}</Mono>
          </div>
          <div>
            <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">
              Signers · {draft.threshold} of {draft.signers.length}
            </div>
            {draft.signers.map((s, i) => (
              <div key={i} className="flex gap-2">
                <span className="w-14 font-mono text-xs text-mute">slot {i}</span>
                <Mono>{s}</Mono>
                {draft.seeds.has(i) && <Badge tone="q">this browser</Badge>}
              </div>
            ))}
          </div>
          {draft.recoverySeed ? (
            <div className="space-y-3 rounded-xl border border-warn/40 bg-warn/5 p-4">
              <div className="font-medium text-warn">Back up the recovery seed now. It is shown once and never stored in this browser.</div>
              <div className="text-xs text-mute">
                SLH-DSA public key <Mono className="text-fg">{draft.recoveryKey}</Mono> · timelock {fmtDuration(draft.delay)}
              </div>
              <pre className="overflow-x-auto rounded-lg border border-line bg-ink p-3 font-mono text-[12px] text-fg">{text}</pre>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="ghost"
                  onClick={() => {
                    downloadText(`qudit-recovery-${draft.vault.slice(0, 10)}.txt`, text);
                    setBackedUp(true);
                  }}
                >
                  Download recovery backup (.txt)
                </Button>
                <CopyButton text={text} label="Copy to clipboard" onCopied={() => setBackedUp(true)} />
              </div>
              <label className="flex items-center gap-2 text-xs text-fg">
                <input type="checkbox" checked={ack} disabled={!backedUp} onChange={(e) => setAck(e.target.checked)} />I stored the recovery seed offline. Without
                it, a lost signer key cannot be replaced.
              </label>
            </div>
          ) : (
            <Warn>No recovery key: if a signer seed is lost and the remaining signers are below the threshold, the funds are lost for good.</Warn>
          )}
          <div className="flex gap-2">
            <Button onClick={save} disabled={!canSave || !!busy}>
              {busy || "Save vault & download encrypted key backup"}
            </Button>
            <Button variant="ghost" onClick={() => setDraft(undefined)} disabled={!!busy}>
              Start over
            </Button>
          </div>
          {err && <div className="text-bad">{err}</div>}
        </div>
      </Card>
    );
  }

  return (
    <Card title="Create a vault">
      <div className="space-y-4">
        <div className="flex gap-2">
          <Button variant={multi ? "ghost" : "primary"} onClick={() => setMulti(false)}>
            1-of-1
          </Button>
          <Button variant={multi ? "primary" : "ghost"} onClick={() => setMulti(true)}>
            M-of-N multisig
          </Button>
        </div>
        {multi && <SignerSetEditor rows={rows} setRows={setRows} threshold={threshold} setThreshold={setThreshold} />}
        <div className="space-y-2 rounded-xl border border-line p-3">
          <label className="flex items-center gap-2 text-sm text-fg">
            <input type="checkbox" checked={withRecovery} onChange={(e) => setWithRecovery(e.target.checked)} />
            SLH-DSA recovery key (break-glass, timelocked)
          </label>
          {withRecovery && (
            <Field label="Recovery timelock" hint="Signers can cancel a recovery during this window.">
              <Select value={delay} onChange={(e) => setDelay(Number(e.target.value))}>
                {DELAYS.map(([s, l]) => (
                  <option key={s} value={s}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        <Field label="Label (local only)">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Savings" />
        </Field>
        <PasswordFields pw={pw} setPw={setPw} pw2={pw2} setPw2={setPw2} />
        <Button className="w-full" onClick={generate} disabled={!!busy}>
          {busy || "Generate keys & predict address"}
        </Button>
        {err && <div className="text-sm text-bad">{err}</div>}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- join / restore / add

function JoinCosigner({ onSaved }: { onSaved: () => void }) {
  const { chain } = useWallet();
  const [label, setLabel] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [commitment, setCommitment] = useState<Hex>();

  const go = async () => {
    setErr("");
    try {
      checkPw(pw, pw2);
      setBusy(true);
      await nextPaint();
      const seed = randomSeed();
      const c = pkHash(seed, 0n);
      const { key, kdf } = await newKdf(pw);
      const record: VaultRecord = {
        kind: "qudit-quantum-vault",
        version: 2,
        id: randomHex32().slice(0, 18),
        chainId: chain.id,
        label: label.trim() || "Co-signer key",
        createdAt: new Date().toISOString(),
        kdf,
        slots: [await sealSlot(key, -1, seed, c)],
      };
      saveRecord(record);
      downloadJson(backupName(record), record);
      setCommitment(c);
      onSaved();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Join as co-signer">
      {commitment ? (
        <div className="space-y-3 text-sm">
          <p className="text-mute">Send this commitment to the vault creator. It is public — your seed stays encrypted in this browser and in the backup you just downloaded.</p>
          <div className="rounded-lg border border-line bg-ink p-3">
            <Mono className="text-q">{commitment}</Mono>
          </div>
          <div className="flex gap-2">
            <CopyButton text={commitment} label="Copy commitment" />
            <Button variant="ghost" onClick={() => setCommitment(undefined)}>
              Done
            </Button>
          </div>
          <p className="text-xs text-dim">After the vault is deployed, unlock this key under "Vaults in this browser" and link it to the vault address.</p>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-mute">Generate a signer seed here and give its slot-0 commitment to whoever creates the multisig.</p>
          <Field label="Label (local only)">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Team treasury" />
          </Field>
          <PasswordFields pw={pw} setPw={setPw} pw2={pw2} setPw2={setPw2} />
          <Button className="w-full" variant="ghost" onClick={go} disabled={busy}>
            {busy ? "Generating…" : "Generate signer key"}
          </Button>
          {err && <div className="text-sm text-bad">{err}</div>}
        </div>
      )}
    </Card>
  );
}

function RestoreBackup({ onSaved }: { onSaved: () => void }) {
  const { chain } = useWallet();
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  return (
    <Card title="Restore from backup">
      <div className="space-y-3">
        <Field label="Encrypted backup file (.json)" hint="Restoring needs the password when you unlock it.">
          <input
            type="file"
            accept="application/json"
            className="block w-full text-sm text-mute file:mr-3 file:rounded-md file:border-0 file:bg-panel-2 file:px-3 file:py-1.5 file:text-fg"
            onChange={async (e) => {
              setErr("");
              setOk("");
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                const r = JSON.parse(await f.text());
                if (r?.kind === "qudit-quantum-vault" && r?.version === 1) throw new Error("This is a v1 (Lamport) backup; this page manages v2 vaults only.");
                if (!isVaultRecord(r)) throw new Error("Not a Qudit vault v2 backup.");
                if (r.chainId !== chain.id) throw new Error(`This backup is for chain ${r.chainId}. Switch network first.`);
                if (loadRecords().some((x) => x.id === r.id) && !confirm("This vault is already in this browser. Replace it with the file's copy?")) return;
                saveRecord(r);
                setOk("Restored. Unlock it above. Key indexes are re-synced from the chain on unlock.");
                onSaved();
              } catch (x) {
                setErr(errMsg(x));
              }
            }}
          />
        </Field>
        {ok && <div className="text-sm text-ok">{ok}</div>}
        {err && <div className="text-sm text-bad">{err}</div>}
      </div>
    </Card>
  );
}

function AddExisting({ onSaved }: { onSaved: () => void }) {
  const { chain } = useWallet();
  const [addr, setAddr] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Card title="Watch or recover an existing vault">
      <div className="space-y-4">
        <p className="text-sm text-mute">
          Lost your signer keys but kept the recovery seed? Add the vault here, unlock it, and use "Recovery" to install new keys. The password protects the new
          keys this browser will generate.
        </p>
        <Field label="Vault address">
          <Input value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="0x…" />
        </Field>
        <PasswordFields pw={pw} setPw={setPw} pw2={pw2} setPw2={setPw2} />
        <Button
          variant="ghost"
          className="w-full"
          disabled={busy}
          onClick={async () => {
            setErr("");
            try {
              if (!isAddress(addr)) throw new Error("Not a valid address.");
              checkPw(pw, pw2);
              setBusy(true);
              const { kdf } = await newKdf(pw);
              saveRecord({
                kind: "qudit-quantum-vault",
                version: 2,
                id: randomHex32().slice(0, 18),
                chainId: chain.id,
                label: "Watched vault",
                createdAt: new Date().toISOString(),
                vault: addr,
                kdf,
                slots: [],
              });
              setAddr("");
              setPw("");
              setPw2("");
              onSaved();
            } catch (e) {
              setErr(errMsg(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          Add vault
        </Button>
        {err && <div className="text-sm text-bad">{err}</div>}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- dashboard

type OnChain = {
  deployed: boolean;
  nonce: bigint;
  signers: Hex[];
  threshold: number;
  recoveryKey: Hex;
  recoveryDelay: bigint;
  recoveryNonce: bigint;
  pendingHash: Hex;
  eta: bigint;
};

type Asset = { symbol: string; address?: Address; decimals: number; balance: bigint; custom?: boolean; stock?: boolean; logo?: string; logoDark?: boolean };

function Dashboard({ session, commit, onLock }: { session: Session; commit: (s: Session) => void; onLock: () => void }) {
  const { record } = session;
  if (!record.vault) return <LinkPanel session={session} commit={commit} onLock={onLock} />;
  return <VaultView vault={record.vault} session={session} commit={commit} onLock={onLock} />;
}

function LinkPanel({ session, commit, onLock }: { session: Session; commit: (s: Session) => void; onLock: () => void }) {
  const { publicClient } = useWallet();
  const [addr, setAddr] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const seed = session.seeds.get(-1);
  const commitment = session.record.slots.find((s) => s.slot === -1)?.commitment0;

  const link = async () => {
    setErr("");
    try {
      if (!isAddress(addr)) throw new Error("Not a valid address.");
      if (!seed) throw new Error("No unlinked key in this record.");
      setBusy(true);
      const code = await publicClient.getCode({ address: addr });
      if (!code || code === "0x") throw new Error("No vault deployed at this address yet. Ask the creator to deploy it, then link.");
      const signers = (await publicClient.readContract({ address: addr, abi: ABI.vault, functionName: "signers" })) as Hex[];
      await nextPaint();
      // Our key may already have been used (rare before linking); look a few keys ahead.
      for (let k = 0n; k < 32n; k++) {
        const pk = pkHash(seed, k).toLowerCase();
        const slot = signers.findIndex((s) => s.toLowerCase() === pk);
        if (slot >= 0) {
          const record: VaultRecord = { ...session.record, vault: addr, slots: session.record.slots.map((s) => (s.slot === -1 ? { ...s, slot, keyIndex: Number(k) } : s)) };
          const seeds = new Map(session.seeds);
          seeds.delete(-1);
          seeds.set(slot, seed);
          commit({ ...session, record, seeds });
          return;
        }
      }
      throw new Error("Your commitment is not among this vault's signers.");
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Link co-signer key to a vault" className="max-w-2xl" right={<Button variant="ghost" onClick={onLock}>Lock</Button>}>
      <div className="space-y-4 text-sm">
        <div>
          <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">Your slot-0 commitment</div>
          <Mono className="text-q">{commitment}</Mono>
        </div>
        <Field label="Vault address">
          <Input value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="0x…" />
        </Field>
        <Button onClick={link} disabled={busy}>
          {busy ? "Searching…" : "Find my slot & link"}
        </Button>
        {err && <div className="text-bad">{err}</div>}
      </div>
    </Card>
  );
}

function describeCall(c: VaultCall, vault: Address, chainId: number): string {
  if (c.data === "0x") return `Send ${eth(c.value, 8)} ETH to ${c.target}`;
  const val = c.value > 0n ? ` (+${eth(c.value, 8)} ETH)` : "";
  if (c.target.toLowerCase() === vault.toLowerCase()) {
    try {
      const d = decodeFunctionData({ abi: ABI.vault, data: c.data }) as { functionName: string; args?: readonly unknown[] };
      if (d.functionName === "approveHash") return `${d.args?.[1] ? "Approve" : "Revoke"} message hash ${d.args?.[0]} (ERC-1271)`;
      if (d.functionName === "cancelRecovery") return "Cancel the pending recovery";
      if (d.functionName === "setSigners") return `Replace signers: ${(d.args?.[0] as Hex[]).length} signers, threshold ${d.args?.[1]}`;
      if (d.functionName === "setRecovery") return `Set recovery key ${(d.args?.[0] as Hex) === "0x" ? "(disable)" : short(d.args?.[0] as string, 6)}, delay ${d.args?.[1]}s`;
      return `Vault admin: ${d.functionName}`;
    } catch {
      /* fall through */
    }
  }
  try {
    const d = decodeFunctionData({ abi: erc20Abi, data: c.data });
    if (d.functionName === "transfer") {
      const t = (KNOWN_TOKENS[chainId] ?? []).find((x) => x.address.toLowerCase() === c.target.toLowerCase());
      const [to, amt] = d.args as [Address, bigint];
      return `Transfer ${t ? `${fmtAmount(amt, t.decimals)} ${t.symbol}` : `${amt} base units of token ${c.target}`} to ${to}${val}`;
    }
  } catch {
    /* fall through */
  }
  return `Call ${c.target} · selector ${c.data.slice(0, 10)} · ${(c.data.length - 2) / 2} bytes${val}`;
}

function VaultView({ vault, session, commit, onLock }: { vault: Address; session: Session; commit: (s: Session) => void; onLock: () => void }) {
  const { publicClient, getWalletClient, chain, account } = useWallet();
  const { record } = session;
  const [oc, setOc] = useState<OnChain>();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [approvals, setApprovalsState] = useState<StoredApproval[]>(() => loadApprovals(chain.id, vault));
  const [collect, setCollect] = useState<CollectState | undefined>(() => loadCollect(chain.id, vault));
  const [keyIdx, setKeyIdx] = useState<Map<number, bigint | null>>(new Map());
  const [tx, setTx] = useState<TxState>({ status: "idle" });
  const [deposit, setDeposit] = useState("0.01");
  const [customTokens, setCustomTokens] = useState<Address[]>(() => loadCustomTokens(chain.id, vault));

  const readOnchain = useCallback(async (): Promise<OnChain> => {
    const code = await publicClient.getCode({ address: vault });
    if (!code || code === "0x") {
      const d = record.deploy;
      return {
        deployed: false,
        nonce: 0n,
        signers: d?.signers ?? [],
        threshold: d?.threshold ?? 0,
        recoveryKey: d?.recoveryKey ?? "0x",
        recoveryDelay: BigInt(d?.recoveryDelay ?? 0),
        recoveryNonce: 0n,
        pendingHash: zeroHash,
        eta: 0n,
      };
    }
    const r = (functionName: string) => publicClient.readContract({ address: vault, abi: ABI.vault, functionName }) as Promise<any>;
    const [nonce, signers, threshold, recoveryKey, recoveryDelay, recoveryNonce, pr] = await Promise.all([
      r("nonce"),
      r("signers"),
      r("threshold"),
      r("recoveryKey"),
      r("recoveryDelay"),
      r("recoveryNonce"),
      r("pendingRecovery"),
    ]);
    return {
      deployed: true,
      nonce,
      signers,
      threshold: Number(threshold),
      recoveryKey,
      recoveryDelay: BigInt(recoveryDelay),
      recoveryNonce,
      pendingHash: pr[0],
      eta: BigInt(pr[1]),
    };
  }, [publicClient, vault, record.deploy]);

  const load = useCallback(async () => {
    const s = await readOnchain();
    setOc(s);
    if (s.deployed) setApprovalsState(pruneApprovals(chain.id, vault, s.signers));
    const known = KNOWN_TOKENS[chain.id] ?? [];
    const metas = await Promise.all(customTokens.map((t) => tokenMeta(publicClient, chain.id, t).catch(() => ({ address: t, symbol: "?", decimals: 18 }))));
    const list = [...known.map((t) => ({ ...t, custom: false })), ...metas.map((m) => ({ address: m.address, symbol: m.symbol, decimals: m.decimals, custom: true, stock: false, logo: undefined, logoDark: undefined }))];
    // One multicall for every token balance (there are 200+ known stock tokens on mainnet).
    const [ethBal, res] = await Promise.all([
      publicClient.getBalance({ address: vault }),
      publicClient.multicall({ allowFailure: true, contracts: list.map((t) => ({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [vault] }) as const) }),
    ]);
    const withBal = list.map((t, i) => ({ ...t, balance: res[i].status === "success" ? (res[i].result as bigint) : 0n }));
    // Stock tokens only appear once the vault holds some; USDG, WETH and custom tokens always show.
    setAssets([{ symbol: "ETH", decimals: 18, balance: ethBal }, ...withBal.filter((t) => t.custom || !t.stock || t.balance > 0n)]);
    return s;
  }, [readOnchain, publicClient, chain.id, vault, customTokens]);

  useEffect(() => {
    load().catch(() => {});
    const t = setInterval(() => load().catch(() => {}), 12000);
    return () => clearInterval(t);
  }, [load]);

  // Which key index of each local slot the vault currently expects.
  const signersKey = oc?.signers.join(",") ?? "";
  useEffect(() => {
    if (!oc) return;
    let stop = false;
    (async () => {
      await nextPaint();
      const m = new Map<number, bigint | null>();
      let changed = false;
      const slots = record.slots.map((s) => {
        const seed = session.seeds.get(s.slot);
        const cur = oc.signers[s.slot];
        if (!seed || !cur) return s;
        const hint = BigInt(s.keyIndex);
        let k = findKeyIndex(seed, cur, hint, 64n);
        if (k === null && hint > 0n) k = findKeyIndex(seed, cur, 0n, hint);
        m.set(s.slot, k);
        if (k !== null && Number(k) !== s.keyIndex) {
          changed = true;
          return { ...s, keyIndex: Number(k) };
        }
        return s;
      });
      if (stop) return;
      setKeyIdx(m);
      if (changed) commit({ ...session, record: { ...record, slots } });
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signersKey, session.seeds]);

  // A recovery this browser proposed went through (finalized here or by anyone): adopt the new keys.
  useEffect(() => {
    const plan = record.recovery;
    if (!oc?.deployed || !plan || oc.eta !== 0n) return;
    const same = oc.threshold === plan.threshold && oc.signers.length === plan.signers.length && oc.signers.every((s, i) => s.toLowerCase() === plan.signers[i].toLowerCase());
    if (same) promoteRecovery();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oc]);

  const promoteRecovery = () => {
    const plan = record.recovery;
    if (!plan) return;
    commit({ ...session, record: { ...record, slots: plan.slots, recovery: undefined }, seeds: new Map(session.recoverySeeds), recoverySeeds: new Map() });
  };

  const run = async (label: string, fn: () => Promise<Hex>, after?: (r: TransactionReceipt) => string | void) => {
    setTx({ status: "pending", message: label });
    try {
      const hash = await fn();
      setTx({ status: "pending", hash, message: label });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      let msg = `${label}: ${r.status === "success" ? "confirmed" : "reverted"}.`;
      let ok = r.status === "success";
      if (ok && after) {
        const extra = after(r);
        if (extra) {
          msg = extra;
          ok = !extra.startsWith("!");
          if (!ok) msg = extra.slice(1);
        }
      }
      setTx({ status: ok ? "done" : "error", hash, message: msg });
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
    load().catch(() => {});
  };

  const localSlots = record.slots.filter((s) => s.slot >= 0).map((s) => s.slot);
  const inSync = localSlots.filter((s) => keyIdx.get(s) !== undefined && keyIdx.get(s) !== null);
  const outOfSync = localSlots.filter((s) => keyIdx.get(s) === null);

  /** Sign `digest` with a local slot, enforcing one digest per one-time key. */
  const signLocal = (slot: number, digest: Hex, nonce: bigint, calls: VaultCall[], label: string, signers: Hex[]): SerialSignature => {
    const seed = session.seeds.get(slot);
    const current = signers[slot];
    if (!seed || !current) throw new Error(`Slot ${slot} is not held by this browser.`);
    const rec = record.slots.find((s) => s.slot === slot)!;
    const hint = BigInt(rec.keyIndex);
    let k = findKeyIndex(seed, current, hint, 64n);
    if (k === null && hint > 0n) k = findKeyIndex(seed, current, 0n, hint);
    if (k === null) throw new Error(`Slot ${slot}: the vault's current key is not one of this browser's keys. Don't sign with it.`);
    const prior = loadApprovals(chain.id, vault).find((a) => a.slot === slot && a.keyIndex === Number(k));
    if (prior) {
      if (prior.digest.toLowerCase() === digest.toLowerCase()) return prior.signature;
      throw new Error(
        `Key #${k} of slot ${slot} already signed a different batch ("${prior.label}", nonce ${prior.nonce}). A one-time key must never sign two digests — re-broadcast or re-share that approval instead.`,
      );
    }
    const sig = serialSig(signApproval(seed, k, slot, digest));
    if (!approvalValid(digest, sig, current)) throw new Error("Signature self-check failed; nothing was stored or sent.");
    // Persist before the signature leaves this function.
    saveApproval(chain.id, vault, {
      slot,
      keyIndex: Number(k),
      keyPkHash: current,
      nonce: nonce.toString(),
      digest,
      calls: serialCalls(calls),
      label,
      signature: sig,
      createdAt: new Date().toISOString(),
    });
    setApprovalsState(loadApprovals(chain.id, vault));
    return sig;
  };

  const executeSigs = (calls: VaultCall[], sigs: SerialSignature[], label: string, digest: Hex) =>
    run(
      label,
      async () => {
        const wc = await getWalletClient();
        const hash = await wc.writeContract({
          address: vault,
          abi: ABI.vault,
          functionName: "execute",
          args: [calls, orderSignatures(sigs)],
          chain,
          account: wc.account,
        });
        setApprovals(
          chain.id,
          vault,
          loadApprovals(chain.id, vault).map((a) => (a.digest.toLowerCase() === digest.toLowerCase() ? { ...a, txHash: hash } : a)),
        );
        setApprovalsState(loadApprovals(chain.id, vault));
        return hash;
      },
      (r) => {
        const ev = parseEventLogs({ abi: ABI.vault, logs: r.logs, eventName: "Executed" }) as unknown as { args: { success: boolean } }[];
        if (collect?.request.digest.toLowerCase() === digest.toLowerCase()) {
          clearCollect(chain.id, vault);
          setCollect(undefined);
        }
        if (ev[0] && !ev[0].args.success) return `!${label}: signatures accepted and keys rotated, but the batch reverted inside the vault (nothing moved).`;
        return `${label}: executed.`;
      },
    );

  /** Sign with local slots and execute, or create a signing request for co-signers. */
  const submit = async (calls: VaultCall[], label: string): Promise<boolean> => {
    setTx({ status: "pending", message: "Preparing…" });
    try {
      const s = await load();
      if (!s.deployed) throw new Error("Deploy the vault first.");
      const n = s.nonce;
      const d = vaultDigest(BigInt(chain.id), vault, n, calls);
      const onchain = (await publicClient.readContract({ address: vault, abi: ABI.vault, functionName: "digest", args: [calls, n] })) as Hex;
      if (onchain.toLowerCase() !== d.toLowerCase()) throw new Error("Local and on-chain digests differ. Not signing.");
      const blocked = new Set(loadApprovals(chain.id, vault).filter((a) => a.digest.toLowerCase() !== d.toLowerCase()).map((a) => a.slot));
      const usable = inSync.filter((slot) => !blocked.has(slot));
      if (usable.length >= s.threshold) {
        setTx({ status: "pending", message: "Signing with WOTS+…" });
        await nextPaint();
        const sigs = usable.slice(0, s.threshold).map((slot) => signLocal(slot, d, n, calls, label, s.signers));
        await executeSigs(calls, sigs, label, d);
        return true;
      } else if (s.threshold > 1) {
        const req = makeRequest(chain.id, vault, n, calls, label);
        const st = { request: req, approvals: [] };
        saveCollect(chain.id, vault, st);
        setCollect(st);
        setTx({ status: "done", message: "Signing request created. Approve with your slot(s) below, share the request, and collect approvals." });
        return true;
      } else {
        throw new Error(
          blocked.size
            ? "Your key already has a signed, unconfirmed approval for a different batch. Re-broadcast it first."
            : "No local signer key matches the vault's current key.",
        );
      }
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
    return false;
  };

  const deploy = () =>
    run("Deploy vault", async () => {
      const d = record.deploy!;
      const wc = await getWalletClient();
      return wc.writeContract({
        address: d.factory,
        abi: ABI.factory,
        functionName: "createVault",
        args: [d.signers, d.threshold, d.recoveryKey, BigInt(d.recoveryDelay), d.salt],
        chain,
        account: wc.account,
      });
    });

  const doDeposit = () =>
    run("Deposit", async () => {
      const wc = await getWalletClient();
      return wc.sendTransaction({ to: vault, value: parseEther(deposit), chain, account: wc.account });
    });

  const nonce = oc?.nonce;
  const current = approvals.filter((a) => nonce !== undefined && BigInt(a.nonce) === nonce);
  const stale = approvals.filter((a) => nonce !== undefined && BigInt(a.nonce) < nonce);
  const busy = tx.status === "pending";
  const threshold = oc?.threshold ?? 0;
  // Re-broadcast is possible when this browser alone holds enough approvals of one digest at the current nonce.
  const rebroadcast = useMemo(() => {
    const by = new Map<string, StoredApproval[]>();
    for (const a of current) by.set(a.digest.toLowerCase(), [...(by.get(a.digest.toLowerCase()) ?? []), a]);
    return [...by.values()].find((g) => g.length >= threshold && threshold > 0);
  }, [current, threshold]);

  return (
    <div className="space-y-5">
      <div className="card relative flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-gradient-to-b from-panel-2/70 to-panel px-5 py-4">
        <div>
          <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">{record.label}</div>
          <a href={explorerAddress(chain, vault)} target="_blank" rel="noreferrer" className="font-mono text-sm text-fg hover:text-q">
            {vault}
          </a>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {oc?.deployed === false && <Badge tone="warn">not deployed yet</Badge>}
          {oc?.deployed && <Badge tone="ok">deployed</Badge>}
          <Badge tone="q">WOTS+ · keccak256</Badge>
          {oc && oc.recoveryKey !== "0x" && <Badge tone="v">SLH-DSA recovery</Badge>}
          <Button variant="ghost" onClick={() => downloadJson(backupName(record), record)}>
            Backup
          </Button>
          <Button variant="ghost" onClick={onLock}>
            Lock
          </Button>
        </div>
      </div>

      {outOfSync.length > 0 && (
        <Warn tone="bad">
          Slot {outOfSync.join(", ")}: the vault's current key is not one of this browser's keys (the slot was rotated elsewhere, or a recovery replaced the
          signers). This browser will not sign with {outOfSync.length > 1 ? "them" : "it"}.
        </Warn>
      )}
      {stale.length > 0 && <StaleApprovals stale={stale} onDiscard={(list) => (setApprovals(chain.id, vault, list), setApprovalsState(list))} all={approvals} />}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Threshold" value={oc ? `${oc.threshold} of ${oc.signers.length}` : "—"} sub={`${localSlots.length} slot(s) in this browser`} />
        <Stat label="Nonce" value={nonce?.toString() ?? "—"} sub="executed batches" />
        <Stat label="ETH" value={eth(assets[0]?.balance, 5)} />
        <Stat label="Recovery" value={!oc ? "—" : oc.recoveryKey === "0x" ? "off" : oc.eta > 0n ? "pending" : "armed"} sub={oc && oc.recoveryKey !== "0x" ? `timelock ${fmtDuration(Number(oc.recoveryDelay))}` : undefined} />
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Card title="Assets">
          <div className="divide-y divide-line">
            {assets.map((a) => (
              <div key={a.address ?? a.symbol} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span className="flex min-w-0 items-center gap-2 text-mute">
                  <TokenIcon symbol={a.symbol} logo={a.logo} logoDark={a.logoDark} stock={a.stock} size={20} />
                  {a.symbol}
                  {a.custom && (
                    <button
                      className="ml-2 text-xs text-dim underline decoration-dotted"
                      onClick={() => {
                        const next = customTokens.filter((t) => t.toLowerCase() !== a.address!.toLowerCase());
                        saveCustomTokens(chain.id, vault, next);
                        setCustomTokens(next);
                      }}
                    >
                      remove
                    </button>
                  )}
                </span>
                <span className="font-mono">{fmtAmount(a.balance, a.decimals, 6)}</span>
              </div>
            ))}
          </div>
          <AddToken
            onAdd={(t) => {
              if (customTokens.some((x) => x.toLowerCase() === t.toLowerCase())) return;
              const next = [...customTokens, t];
              saveCustomTokens(chain.id, vault, next);
              setCustomTokens(next);
            }}
          />
          {chain.id !== 4663 && <p className="mt-3 text-xs text-dim">Stock-token balances are listed on Robinhood Chain mainnet.</p>}
        </Card>

        <Card title="Deposit">
          <div className="space-y-3">
            {oc?.deployed === false && (
              <>
                <p className="text-sm text-mute">Deploy the vault contract once. Any wallet can pay the gas; it gets no control over the vault.</p>
                <Button className="w-full" onClick={deploy} disabled={busy || !record.deploy}>
                  Deploy vault
                </Button>
                {!record.deploy && <p className="text-xs text-dim">This browser doesn't have the deployment parameters; the vault creator must deploy it.</p>}
                <div className="border-t border-line pt-3 text-xs text-dim">You can deposit before deploying — the address is fixed.</div>
              </>
            )}
            <Field label="Amount (ETH)">
              <Input value={deposit} onChange={(e) => setDeposit(e.target.value)} />
            </Field>
            <Button variant="ghost" className="w-full" onClick={doDeposit} disabled={busy}>
              {account ? "Deposit from wallet" : "Connect wallet & deposit"}
            </Button>
            <p className="text-xs text-dim">For tokens, send them to the vault address from any wallet.</p>
          </div>
        </Card>

        <Signers oc={oc} keyIdx={keyIdx} />
      </div>

      {oc?.deployed && (
        <div className="grid gap-5 lg:grid-cols-2">
          {rebroadcast ? (
            <Card title="Signed, not confirmed">
              <div className="space-y-3 text-sm">
                <p className="text-warn">Pending: {rebroadcast[0].label}</p>
                <p className="text-xs text-dim">
                  These one-time keys have signed this exact batch. They may only ever be used for it, so if it hasn't confirmed, send it again.
                </p>
                <Button
                  className="w-full"
                  disabled={busy}
                  onClick={() => executeSigs(callsOf(rebroadcast[0].calls), rebroadcast.map((a) => a.signature), rebroadcast[0].label, rebroadcast[0].digest)}
                >
                  Re-broadcast
                </Button>
              </div>
            </Card>
          ) : collect ? (
            <Collector
              vault={vault}
              oc={oc}
              collect={collect}
              setCollect={(c) => {
                if (c) saveCollect(chain.id, vault, c);
                else clearCollect(chain.id, vault);
                setCollect(c);
              }}
              localSlots={inSync}
              signLocal={signLocal}
              execute={executeSigs}
              busy={busy}
              setTx={setTx}
            />
          ) : (
            <BatchBuilder vault={vault} assets={assets} threshold={threshold} localUsable={inSync.length} onSubmit={submit} busy={busy} />
          )}
          <div className="space-y-5">
            <CoSign vault={vault} oc={oc} localSlots={inSync} signLocal={signLocal} setTx={setTx} onCoordinate={(req) => (saveCollect(chain.id, vault, { request: req, approvals: [] }), setCollect({ request: req, approvals: [] }))} />
            {current.length > 0 && !rebroadcast && <MyApprovals list={current} vault={vault} />}
          </div>
        </div>
      )}

      <TxNote tx={tx} />

      <Recovery vault={vault} oc={oc} session={session} commit={commit} run={run} submit={submit} busy={busy} localUsable={inSync.length} promote={promoteRecovery} />
    </div>
  );
}

function AddToken({ onAdd }: { onAdd: (a: Address) => void }) {
  const [v, setV] = useState("");
  return (
    <div className="mt-3 flex gap-2">
      <Input placeholder="ERC-20 address 0x…" value={v} onChange={(e) => setV(e.target.value.trim())} />
      <Button
        variant="ghost"
        disabled={!isAddr(v)}
        onClick={() => {
          onAdd(v as Address);
          setV("");
        }}
      >
        Add
      </Button>
    </div>
  );
}

function Signers({ oc, keyIdx }: { oc?: OnChain; keyIdx: Map<number, bigint | null> }) {
  return (
    <Card title="Signer slots">
      <div className="space-y-2">
        {oc?.signers.map((s, i) => {
          const k = keyIdx.get(i);
          return (
            <div key={i} className="text-sm">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-mute">slot {i}</span>
                {k !== undefined && (k === null ? <Badge tone="bad">local key out of sync</Badge> : <Badge tone="q">this browser · key #{k.toString()}</Badge>)}
              </div>
              <Mono className="text-dim">{s}</Mono>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-dim">Each slot holds a commitment to its next one-time key. It changes after every signature the slot gives.</p>
    </Card>
  );
}

function StaleApprovals({ stale, all, onDiscard }: { stale: StoredApproval[]; all: StoredApproval[]; onDiscard: (keep: StoredApproval[]) => void }) {
  return (
    <Warn tone="bad">
      <div className="space-y-2">
        {stale.map((a) => (
          <div key={`${a.slot}:${a.keyIndex}`}>
            Slot {a.slot}, key #{a.keyIndex} signed "{a.label}" at nonce {a.nonce}, but the vault executed a different batch at that nonce. That key is still the
            slot's current key, and its signature may be public. Signing anything else with it reveals a second signature from a one-time key, which can let an
            attacker forge one. Safer: have the other signers replace this slot with a fresh commitment (setSigners) via an arbitrary call.
          </div>
        ))}
        <button
          className="text-xs underline decoration-dotted"
          onClick={() => {
            if (confirm("Discard these approvals and allow the key to sign again? This weakens the key's security if the old approval was shared.")) onDiscard(all.filter((a) => !stale.includes(a)));
          }}
        >
          Discard anyway (unsafe)
        </button>
      </div>
    </Warn>
  );
}

function MyApprovals({ list, vault }: { list: StoredApproval[]; vault: Address }) {
  const { chain } = useWallet();
  return (
    <Card title="Your signed approvals (current nonce)">
      <div className="space-y-3 text-sm">
        {list.map((a) => {
          const file: ApprovalFile = { kind: "qudit-vault-approval", version: 2, chainId: chain.id, vault, nonce: a.nonce, digest: a.digest, signature: a.signature };
          return (
            <div key={`${a.slot}:${a.keyIndex}`}>
              <div className="text-fg">
                Slot {a.slot} · key #{a.keyIndex} · {a.label || "batch"}
              </div>
              <Mono className="text-dim">digest {a.digest}</Mono>
              <div className="mt-1">
                <CopyButton text={JSON.stringify(file)} label="Copy approval JSON" />
              </div>
            </div>
          );
        })}
        <p className="text-xs text-dim">Each key above can only ever sign that one batch. Re-share the same approval if the coordinator lost it.</p>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- batch builder

type Action = { label: string; call: VaultCall };

function BatchBuilder({
  vault,
  assets,
  threshold,
  localUsable,
  onSubmit,
  busy,
}: {
  vault: Address;
  assets: Asset[];
  threshold: number;
  localUsable: number;
  onSubmit: (calls: VaultCall[], label: string) => Promise<boolean>;
  busy: boolean;
}) {
  const { chain } = useWallet();
  const [kind, setKind] = useState<"eth" | "erc20" | "call" | "hash">("eth");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [token, setToken] = useState(1);
  const [data, setData] = useState("0x");
  const [hashIn, setHashIn] = useState("");
  const [asText, setAsText] = useState(false);
  const [approveFlag, setApproveFlag] = useState(true);
  const [actions, setActions] = useState<Action[]>([]);
  const [err, setErr] = useState("");
  const tokens = assets.slice(1);

  const add = () => {
    setErr("");
    try {
      let a: Action;
      if (kind === "eth") {
        if (!isAddress(to)) throw new Error("Recipient is not a valid address.");
        const v = parseAmount(amount, 18);
        if (!v) throw new Error("Invalid amount.");
        a = { label: `Send ${amount} ETH to ${short(to)}`, call: { target: to, value: v, data: "0x" } };
      } else if (kind === "erc20") {
        const t = tokens[token - 1];
        if (!t?.address) throw new Error("Pick a token (add a custom ERC-20 under Assets).");
        if (!isAddress(to)) throw new Error("Recipient is not a valid address.");
        const v = parseAmount(amount, t.decimals);
        if (!v) throw new Error("Invalid amount.");
        a = {
          label: `Send ${amount} ${t.symbol} to ${short(to)}`,
          call: { target: t.address, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, v] }) },
        };
      } else if (kind === "call") {
        if (!isAddress(to)) throw new Error("Target is not a valid address.");
        const d = data.trim() || "0x";
        if (!isHex(d) || d.length % 2 !== 0) throw new Error("Calldata must be 0x-prefixed hex with whole bytes.");
        const v = amount.trim() ? parseAmount(amount, 18) : 0n;
        if (v === undefined) throw new Error("Invalid ETH value.");
        a = { label: `Call ${short(to)} ${d.slice(0, 10)}`, call: { target: to, value: v, data: d as Hex } };
      } else {
        const h = asText ? hashMessage(hashIn) : (hashIn.trim() as Hex);
        if (!isHex(h) || size(h) !== 32) throw new Error("Enter a 32-byte hash (0x + 64 hex), or switch to text.");
        a = {
          label: `${approveFlag ? "Approve" : "Revoke"} hash ${short(h, 6)} (ERC-1271)`,
          call: { target: vault, value: 0n, data: encodeFunctionData({ abi: ABI.vault, functionName: "approveHash", args: [h, approveFlag] }) },
        };
      }
      setActions([...actions, a]);
      setTo("");
      setAmount("");
      setData("0x");
      setHashIn("");
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  const direct = localUsable >= threshold && threshold > 0;
  const label = actions.length === 1 ? actions[0].label : `Batch of ${actions.length} actions`;

  return (
    <Card title="Send / batch">
      <div className="space-y-3">
        <div className="grid grid-cols-4 gap-1">
          {(
            [
              ["eth", "ETH"],
              ["erc20", "ERC-20"],
              ["call", "Call"],
              ["hash", "ERC-1271"],
            ] as const
          ).map(([k, l]) => (
            <Button key={k} variant={kind === k ? "primary" : "ghost"} onClick={() => setKind(k)}>
              {l}
            </Button>
          ))}
        </div>
        {kind === "erc20" && (
          <Field label="Token">
            <Select value={token} onChange={(e) => setToken(Number(e.target.value))}>
              {tokens.length === 0 && <option value={0}>No tokens — add one under Assets</option>}
              {tokens.map((t, i) => (
                <option key={t.address} value={i + 1}>
                  {t.symbol} · {fmtAmount(t.balance, t.decimals)}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {kind !== "hash" && (
          <Field label={kind === "call" ? "Target" : "To"}>
            <Input placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value.trim())} />
          </Field>
        )}
        {kind !== "hash" && (
          <Field label={kind === "call" ? "ETH value (optional)" : "Amount"}>
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" />
          </Field>
        )}
        {kind === "call" && (
          <Field label="Calldata (hex)">
            <TextArea rows={3} value={data} onChange={(e) => setData(e.target.value)} />
          </Field>
        )}
        {kind === "hash" && (
          <>
            <Field
              label={asText ? "Message text (hashed with EIP-191)" : "Message hash (bytes32)"}
              hint="After execution, isValidSignature(hash, …) on the vault returns the ERC-1271 magic value."
            >
              <Input value={hashIn} onChange={(e) => setHashIn(e.target.value)} placeholder={asText ? "Order #1" : "0x…"} />
            </Field>
            <div className="flex gap-4 text-xs text-mute">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={asText} onChange={(e) => setAsText(e.target.checked)} /> hash a text message
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={!approveFlag} onChange={(e) => setApproveFlag(!e.target.checked)} /> revoke instead
              </label>
            </div>
          </>
        )}
        <Button variant="ghost" className="w-full" onClick={add}>
          Add to batch
        </Button>
        {err && <div className="text-sm text-bad">{err}</div>}
        {actions.length > 0 && (
          <div className="space-y-1 rounded-lg border border-line p-3 text-sm">
            {actions.map((a, i) => (
              <div key={i} className="flex justify-between gap-2">
                <span>
                  {i + 1}. {describeCall(a.call, vault, chain.id)}
                </span>
                <button className="text-xs text-bad" onClick={() => setActions(actions.filter((_, j) => j !== i))}>
                  remove
                </button>
              </div>
            ))}
          </div>
        )}
        <Button
          className="w-full"
          disabled={busy || actions.length === 0}
          onClick={async () => {
            if (await onSubmit(actions.map((a) => a.call), label)) setActions([]);
          }}
        >
          {direct ? "Sign & execute" : "Create signing request"}
        </Button>
        <p className="text-xs text-dim">
          {direct
            ? "Signing runs in this browser (~150k gas to execute). Your connected wallet only relays the transaction and pays the gas."
            : `This vault needs ${threshold} signatures and this browser holds ${localUsable}. You'll get a request to share with co-signers.`}
        </p>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- multisig coordination

function CallList({ calls, vault }: { calls: VaultCall[]; vault: Address }) {
  const { chain } = useWallet();
  return (
    <ol className="list-decimal space-y-1 pl-5 text-sm text-fg">
      {calls.map((c, i) => (
        <li key={i} className="break-all">
          {describeCall(c, vault, chain.id)}
        </li>
      ))}
    </ol>
  );
}

function Collector({
  vault,
  oc,
  collect,
  setCollect,
  localSlots,
  signLocal,
  execute,
  busy,
  setTx,
}: {
  vault: Address;
  oc: OnChain;
  collect: CollectState;
  setCollect: (c: CollectState | undefined) => void;
  localSlots: number[];
  signLocal: (slot: number, d: Hex, n: bigint, calls: VaultCall[], label: string, signers: Hex[]) => SerialSignature;
  execute: (calls: VaultCall[], sigs: SerialSignature[], label: string, digest: Hex) => Promise<void>;
  busy: boolean;
  setTx: (t: TxState) => void;
}) {
  const [paste, setPaste] = useState("");
  const [err, setErr] = useState("");
  const req = collect.request;
  const calls = callsOf(req.calls);
  const stale = BigInt(req.nonce) !== oc.nonce;
  const valid = collect.approvals.filter((a) => a.digest.toLowerCase() === req.digest.toLowerCase() && approvalValid(req.digest, a.signature, oc.signers[a.signature.slot]));
  const slotsDone = new Set(valid.map((a) => a.signature.slot));
  const reqJson = JSON.stringify(req, null, 2);

  const addApprovals = (list: ApprovalFile[]) => {
    const bad: string[] = [];
    const next = [...collect.approvals];
    for (const a of list) {
      if (a.chainId !== req.chainId || a.vault.toLowerCase() !== req.vault.toLowerCase() || a.digest.toLowerCase() !== req.digest.toLowerCase()) {
        bad.push(`slot ${a.signature.slot}: for a different request`);
        continue;
      }
      if (!approvalValid(req.digest, a.signature, oc.signers[a.signature.slot])) {
        bad.push(`slot ${a.signature.slot}: signature doesn't match the slot's current key`);
        continue;
      }
      const i = next.findIndex((x) => x.signature.slot === a.signature.slot);
      if (i >= 0) next[i] = a;
      else next.push(a);
    }
    setCollect({ ...collect, approvals: next });
    setErr(bad.join("; "));
  };

  return (
    <Card title={`Signing request · nonce ${req.nonce}`} right={<Badge tone={valid.length >= oc.threshold ? "ok" : "warn"}>{`${slotsDone.size} / ${oc.threshold}`}</Badge>}>
      <div className="space-y-4">
        {stale && <Warn tone="bad">The vault's nonce moved to {oc.nonce.toString()}; this request can no longer execute. Discard it and create a new one.</Warn>}
        <CallList calls={calls} vault={vault} />
        <Mono className="text-dim">digest {req.digest}</Mono>
        <div className="flex flex-wrap gap-2">
          <CopyButton text={reqJson} label="Copy request" />
          <Button variant="ghost" onClick={() => downloadJson(`qudit-request-${req.nonce}.json`, req)}>
            Download request
          </Button>
        </div>
        {localSlots.filter((s) => !slotsDone.has(s)).length > 0 && !stale && (
          <div className="flex flex-wrap gap-2">
            {localSlots
              .filter((s) => !slotsDone.has(s))
              .map((s) => (
                <Button
                  key={s}
                  onClick={async () => {
                    setErr("");
                    try {
                      await nextPaint();
                      const sig = signLocal(s, req.digest, BigInt(req.nonce), calls, req.label, oc.signers);
                      addApprovals([makeApprovalFile(req, sig)]);
                    } catch (e) {
                      setErr(errMsg(e));
                    }
                  }}
                >
                  Approve with slot {s}
                </Button>
              ))}
          </div>
        )}
        <Field label="Paste co-signer approvals (JSON, one or an array)">
          <TextArea rows={3} value={paste} onChange={(e) => setPaste(e.target.value)} />
        </Field>
        <Button
          variant="ghost"
          onClick={() => {
            try {
              addApprovals(parseApprovals(paste));
              setPaste("");
            } catch (e) {
              setErr(errMsg(e));
            }
          }}
          disabled={!paste.trim()}
        >
          Add approvals
        </Button>
        {valid.length > 0 && (
          <div className="text-xs text-mute">
            Valid approvals from slot{valid.length > 1 ? "s" : ""} {[...slotsDone].sort((a, b) => a - b).join(", ")}
          </div>
        )}
        {err && <div className="text-sm text-bad">{err}</div>}
        <div className="flex gap-2">
          <Button
            className="flex-1"
            disabled={busy || stale || slotsDone.size < oc.threshold}
            onClick={() => {
              setTx({ status: "pending", message: "Executing…" });
              return execute(calls, valid.map((a) => a.signature), req.label || "Execute batch", req.digest);
            }}
          >
            Execute ({slotsDone.size}/{oc.threshold})
          </Button>
          <Button variant="danger" onClick={() => confirm("Discard this signing request? Approvals already given stay bound to it.") && setCollect(undefined)}>
            Discard
          </Button>
        </div>
      </div>
    </Card>
  );
}

function CoSign({
  vault,
  oc,
  localSlots,
  signLocal,
  setTx,
  onCoordinate,
}: {
  vault: Address;
  oc: OnChain;
  localSlots: number[];
  signLocal: (slot: number, d: Hex, n: bigint, calls: VaultCall[], label: string, signers: Hex[]) => SerialSignature;
  setTx: (t: TxState) => void;
  onCoordinate: (r: SigningRequest) => void;
}) {
  const { chain, publicClient } = useWallet();
  const [text, setText] = useState("");
  const [req, setReq] = useState<SigningRequest>();
  const [onchainOk, setOnchainOk] = useState<boolean>();
  const [out, setOut] = useState<ApprovalFile[]>([]);
  const [err, setErr] = useState("");

  const load = async (t: string) => {
    setErr("");
    setReq(undefined);
    setOut([]);
    setOnchainOk(undefined);
    try {
      const r = parseRequest(t);
      if (r.chainId !== chain.id) throw new Error(`Request is for chain ${r.chainId}; you are on ${chain.id}.`);
      if (r.vault.toLowerCase() !== vault.toLowerCase()) throw new Error(`Request is for vault ${r.vault}, not this one.`);
      setReq(r);
      const d = (await publicClient.readContract({ address: vault, abi: ABI.vault, functionName: "digest", args: [callsOf(r.calls), BigInt(r.nonce)] })) as Hex;
      setOnchainOk(d.toLowerCase() === r.digest.toLowerCase());
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  const nonceOk = req && BigInt(req.nonce) === oc.nonce;

  return (
    <Card title="Co-sign a request">
      <div className="space-y-3">
        <Field label="Signing request (paste JSON or choose a file)">
          <TextArea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={() => load(text)} disabled={!text.trim()}>
            Verify request
          </Button>
          <input
            type="file"
            accept="application/json"
            className="block w-full text-xs text-mute file:mr-3 file:rounded-md file:border-0 file:bg-panel-2 file:px-3 file:py-1.5 file:text-fg"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) {
                const t = await f.text();
                setText(t);
                load(t);
              }
            }}
          />
        </div>
        {req && (
          <div className="space-y-3 rounded-lg border border-line p-3">
            <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">You are approving{req.label ? ` · ${req.label}` : ""}</div>
            <CallList calls={callsOf(req.calls)} vault={vault} />
            <Mono className="text-dim">digest {req.digest}</Mono>
            <div className="flex flex-wrap gap-2">
              <Badge tone="ok">digest recomputed locally</Badge>
              {onchainOk === true && <Badge tone="ok">matches vault.digest()</Badge>}
              {onchainOk === false && <Badge tone="bad">differs from vault.digest()</Badge>}
              {nonceOk ? <Badge tone="ok">nonce {req.nonce} is current</Badge> : <Badge tone="bad">nonce {req.nonce} ≠ current {oc.nonce.toString()}</Badge>}
            </div>
            {nonceOk && onchainOk && (
              <div className="flex flex-wrap gap-2">
                {localSlots.length === 0 && <span className="text-xs text-dim">This browser holds no in-sync signer slot for this vault.</span>}
                {localSlots.map((s) => (
                  <Button
                    key={s}
                    onClick={async () => {
                      setErr("");
                      try {
                        await nextPaint();
                        const sig = signLocal(s, req.digest, BigInt(req.nonce), callsOf(req.calls), req.label, oc.signers);
                        setOut([...out.filter((a) => a.signature.slot !== s), makeApprovalFile(req, sig)]);
                        setTx({ status: "done", message: `Slot ${s} approved. Send the approval JSON to the coordinator.` });
                      } catch (e) {
                        setErr(errMsg(e));
                      }
                    }}
                  >
                    Approve with slot {s}
                  </Button>
                ))}
                <Button variant="ghost" onClick={() => onCoordinate(req)}>
                  Collect approvals here
                </Button>
              </div>
            )}
          </div>
        )}
        {out.length > 0 && (
          <div className="space-y-2">
            <TextArea rows={4} readOnly value={JSON.stringify(out.length === 1 ? out[0] : out)} />
            <div className="flex gap-2">
              <CopyButton text={JSON.stringify(out.length === 1 ? out[0] : out)} label="Copy approval" />
              <Button variant="ghost" onClick={() => downloadJson(`qudit-approval-${req?.nonce}-slot${out.map((a) => a.signature.slot).join("-")}.json`, out.length === 1 ? out[0] : out)}>
                Download
              </Button>
            </div>
          </div>
        )}
        {err && <div className="text-sm text-bad">{err}</div>}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- recovery

function Recovery({
  vault,
  oc,
  session,
  commit,
  run,
  submit,
  busy,
  localUsable,
  promote,
}: {
  vault: Address;
  oc?: OnChain;
  session: Session;
  commit: (s: Session) => void;
  run: (label: string, fn: () => Promise<Hex>, after?: (r: TransactionReceipt) => string | void) => Promise<void>;
  submit: (calls: VaultCall[], label: string) => Promise<boolean>;
  busy: boolean;
  localUsable: number;
  promote: () => void;
}) {
  const { chain, publicClient, getWalletClient } = useWallet();
  const now = useNow();
  const [seedText, setSeedText] = useState("");
  const [rows, setRows] = useState<Row[]>([{ local: true, commitment: "" }]);
  const [threshold, setThreshold] = useState(1);
  const [work, setWork] = useState("");
  const [err, setErr] = useState("");
  const plan = session.record.recovery;
  if (!oc) return null;

  const hasKey = oc.recoveryKey !== "0x";
  const pending = oc.eta > 0n;
  const left = Number(oc.eta) - now;
  const planHash = plan ? recoveryConfigHash(plan.signers, plan.threshold) : undefined;
  const ours = pending && planHash?.toLowerCase() === oc.pendingHash.toLowerCase();

  const start = async () => {
    setErr("");
    try {
      const seed = extractSeed(seedText);
      if (!seed) throw new Error("Paste the 32-byte recovery seed (0x + 64 hex) or the whole backup text.");
      setWork("Deriving the SLH-DSA key from your seed…");
      await nextPaint();
      const kp = keygenFromSeed(seed);
      if (kp.publicKey.toLowerCase() !== oc.recoveryKey.toLowerCase()) throw new Error("This seed does not match the vault's recovery key.");
      setWork("Generating new signer keys…");
      await nextPaint();
      const set = buildSignerSet(rows, threshold);
      const rn = (await publicClient.readContract({ address: vault, abi: ABI.vault, functionName: "recoveryNonce" })) as bigint;
      const msg = recoveryMessage(BigInt(chain.id), vault, rn, set.signers, threshold);
      const onchain = (await publicClient.readContract({ address: vault, abi: ABI.vault, functionName: "recoveryMessage", args: [set.signers, threshold, rn] })) as Hex;
      if (onchain.toLowerCase() !== msg.toLowerCase()) throw new Error("Local and on-chain recovery messages differ. Not signing.");
      setWork("Signing with SLH-DSA (7,856-byte signature, takes a few seconds)…");
      await nextPaint();
      const sig = slhSign(kp.secretKey, msg);
      setWork("Verifying the signature locally…");
      await nextPaint();
      if (!slhVerify(kp.publicKey, msg, sig)) throw new Error("Local SLH-DSA verification failed. Not sending.");
      // Store the new keys (encrypted) before broadcasting, so they can't be lost if the tab closes.
      const slots = await Promise.all([...set.seeds].map(([slot, s]) => sealSlot(session.key, slot, s, set.signers[slot])));
      const record: VaultRecord = { ...session.record, recovery: { signers: set.signers, threshold, slots, startedAt: new Date().toISOString() } };
      commit({ ...session, record, recoverySeeds: new Map(set.seeds) });
      setSeedText("");
      setWork("");
      await run("Start recovery", async () => {
        const wc = await getWalletClient();
        return wc.writeContract({ address: vault, abi: ABI.vault, functionName: "startRecovery", args: [set.signers, threshold, sig], chain, account: wc.account });
      });
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setWork("");
    }
  };

  const finalize = () =>
    run(
      "Finalize recovery",
      async () => {
        const wc = await getWalletClient();
        return wc.writeContract({ address: vault, abi: ABI.vault, functionName: "finalizeRecovery", args: [plan!.signers, plan!.threshold], chain, account: wc.account });
      },
      () => {
        promote();
        return "Recovery finalized. The new signer keys in this browser are active — download a fresh backup.";
      },
    );

  const cancel = () => submit([{ target: vault, value: 0n, data: encodeFunctionData({ abi: ABI.vault, functionName: "cancelRecovery" }) }], "Cancel pending recovery");

  return (
    <Card title="Recovery (break-glass)">
      {!hasKey ? (
        <p className="text-sm text-mute">
          No recovery key is set on this vault. Signers can add one with an arbitrary call to the vault's own <Mono>setRecovery(bytes key, uint64 delay)</Mono>.
        </p>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-3 text-sm">
            <div>
              <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">SLH-DSA-SHA2-128s public key</div>
              <Mono>{oc.recoveryKey}</Mono>
            </div>
            <div className="text-mute">
              Timelock {fmtDuration(Number(oc.recoveryDelay))} · recoveries so far {oc.recoveryNonce.toString()}
            </div>
            {pending ? (
              <div className={`space-y-2 rounded-xl border p-3 ${ours ? "border-warn/40" : "border-bad/40 bg-bad/5"}`}>
                <div className={ours ? "text-warn" : "text-bad"}>
                  {ours ? "Your recovery is pending." : "A recovery is pending that this browser did not start."}
                </div>
                <div className="text-xs text-mute">
                  New config <Mono>{oc.pendingHash}</Mono>
                </div>
                <div className="font-mono text-fg">
                  {left > 0 ? `Finalizable in ${fmtDuration(left)}` : "Timelock passed"} · ETA {fmtDate(oc.eta)}
                </div>
                {ours && (
                  <Button onClick={finalize} disabled={busy || left > 0}>
                    Finalize recovery
                  </Button>
                )}
                {!ours && plan === undefined && <p className="text-xs text-dim">Only someone with the new signer list can finalize it. If you don't recognize it, cancel it now.</p>}
                {localUsable > 0 && (
                  <div>
                    <Button variant="danger" onClick={cancel} disabled={busy}>
                      Cancel pending recovery (signers)
                    </Button>
                    <p className="mt-1 text-xs text-dim">Runs execute(cancelRecovery) with the current signer keys; multisigs get a signing request.</p>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-ok">No recovery pending.</div>
            )}
            {plan && !pending && (
              <Warn>
                This browser saved a recovery plan ({plan.threshold} of {plan.signers.length}) that isn't pending on chain — the start transaction may have failed or
                been cancelled.{" "}
                <button
                  className="underline decoration-dotted"
                  onClick={() => confirm("Discard the saved recovery plan and its new keys?") && commit({ ...session, record: { ...session.record, recovery: undefined }, recoverySeeds: new Map() })}
                >
                  Discard plan
                </button>
              </Warn>
            )}
            {plan && (
              <Button variant="ghost" onClick={() => downloadJson(backupName(session.record), session.record)}>
                Download backup (includes the new keys)
              </Button>
            )}
          </div>
          {!pending && (
            <div className="space-y-3">
              <p className="text-sm text-mute">
                Lost signer keys? Paste the recovery seed, choose a new signer set (keys generated here), and sign with SLH-DSA in this browser. After the
                timelock anyone can finalize. Starting costs about 1.0M gas (on-chain SLH-DSA verification).
              </p>
              <Field label="Recovery seed or backup text" hint="Used in memory only, then cleared.">
                <TextArea rows={3} value={seedText} onChange={(e) => setSeedText(e.target.value)} autoComplete="off" spellCheck={false} />
              </Field>
              <SignerSetEditor rows={rows} setRows={setRows} threshold={threshold} setThreshold={setThreshold} />
              <Button className="w-full" onClick={start} disabled={busy || !!work || !seedText.trim()}>
                {work ? (
                  <span className="flex items-center gap-2">
                    <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-ink/30 border-t-ink" />
                    {work}
                  </span>
                ) : (
                  "Sign with SLH-DSA & start recovery"
                )}
              </Button>
              {err && <div className="text-sm text-bad">{err}</div>}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- explainer

function Explainer() {
  return (
    <Card title="How it works">
      <div className="grid gap-5 text-sm leading-relaxed text-mute md:grid-cols-2">
        <div>
          <div className="mb-1 font-medium text-fg">WOTS+ one-time keys</div>
          Everyday signatures are WOTS+ over keccak256: 67 hash chains, 2,144-byte signatures, about 150k gas per execute (the old Lamport vault needed about
          680k). Security rests only on the hash function, which a quantum computer weakens (Grover) but does not break.
        </div>
        <div>
          <div className="mb-1 font-medium text-fg">Why keys rotate</div>
          A WOTS+ key may sign exactly one message. Each slot stores a commitment to its current key; every signature names the next key, and the vault switches to
          it on acceptance. This browser keeps every approval it signed until the key is consumed, and refuses to sign a different batch with the same key.
        </div>
        <div>
          <div className="mb-1 font-medium text-fg">SLH-DSA recovery with timelock</div>
          An optional SLH-DSA-SHA2-128s (FIPS 205) key, stateless and reusable, can replace the signer set after a delay of 1 hour to 30 days. The current signers
          can cancel during the delay, so a stolen recovery seed alone cannot take the vault. The seed is shown once and never stored in the browser.
        </div>
        <div>
          <div className="mb-1 font-medium text-fg">ERC-1271 and M-of-N</div>
          Signers can approve a message hash through execute; the vault then answers isValidSignature for it, without exposing one-time keys to other contracts.
          Up to 16 signer slots with any threshold; co-signers exchange JSON requests and approvals out of band.
        </div>
      </div>
      <p className="mt-4 text-xs text-warn">Experimental and unaudited. Don't store more than you can afford to lose.</p>
    </Card>
  );
}
