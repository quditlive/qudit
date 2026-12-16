// Local keystore for QuantumVault v2 and the JSON formats signers exchange.
//
// - Slot seeds (WOTS+ masters) are stored only encrypted (PBKDF2-SHA256 -> AES-GCM). A record
//   is one vault as seen from this browser: which slots it holds, and their key-index hints.
// - A recovery seed (SLH-DSA) is never stored here; it lives only in the user's paper backup.
// - Approvals this browser has signed are kept until their key is consumed on chain, so one
//   WOTS+ key never signs two different digests.
import { bytesToHex, hexToBytes, isAddress, isHex, size, type Address, type Hex } from "viem";
import { recoverPkHash, signerDigest, vaultDigest, type VaultCall, type VaultSignature } from "@shared/wots";

export type EncBlob = { iv: Hex; ciphertext: Hex };
/** One signer slot held by this browser. `slot` is -1 until the seed is linked to a vault. */
export type SlotRecord = { slot: number; keyIndex: number; commitment0: Hex; seed: EncBlob };
/** Constructor arguments, kept until the vault is deployed (any wallet can deploy it later). */
export type DeployInfo = { factory: Address; salt: Hex; signers: Hex[]; threshold: number; recoveryKey: Hex; recoveryDelay: string };
/** New signer set this browser proposed with the recovery key; promoted to `slots` on finalize. */
export type RecoveryPlan = { signers: Hex[]; threshold: number; slots: SlotRecord[]; startedAt: string };

export type VaultRecord = {
  kind: "qudit-quantum-vault";
  version: 2;
  id: string;
  chainId: number;
  label: string;
  createdAt: string;
  vault?: Address;
  deploy?: DeployInfo;
  kdf: { name: "PBKDF2-SHA256"; iterations: number; salt: Hex; check: EncBlob };
  slots: SlotRecord[];
  recovery?: RecoveryPlan;
};

/** An unlocked record: the AES key stays in memory only, seeds are decrypted per slot. */
export type Session = { record: VaultRecord; key: CryptoKey; seeds: Map<number, Hex>; recoverySeeds: Map<number, Hex> };

const ITERATIONS = 310_000;
const CHECK = new TextEncoder().encode("qudit-vault-v2");
const bytes = (h: Hex) => new Uint8Array(hexToBytes(h));

async function deriveKey(password: string, salt: Hex) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: bytes(salt), iterations: ITERATIONS }, base, { name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
}

async function encrypt(key: CryptoKey, data: Uint8Array): Promise<EncBlob> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new Uint8Array(data)));
  return { iv: bytesToHex(iv), ciphertext: bytesToHex(ct) };
}

async function decrypt(key: CryptoKey, b: EncBlob): Promise<Uint8Array> {
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(b.iv) }, key, bytes(b.ciphertext)));
  } catch {
    throw new Error("Wrong password");
  }
}

export function randomHex32(): Hex {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** New password-derived key plus the KDF block to store with a record. */
export async function newKdf(password: string): Promise<{ key: CryptoKey; kdf: VaultRecord["kdf"] }> {
  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const key = await deriveKey(password, salt);
  return { key, kdf: { name: "PBKDF2-SHA256", iterations: ITERATIONS, salt, check: await encrypt(key, CHECK) } };
}

export async function sealSlot(key: CryptoKey, slot: number, seed: Hex, commitment0: Hex, keyIndex = 0): Promise<SlotRecord> {
  return { slot, keyIndex, commitment0, seed: await encrypt(key, bytes(seed)) };
}

export async function unlock(record: VaultRecord, password: string): Promise<Session> {
  const key = await deriveKey(password, record.kdf.salt);
  await decrypt(key, record.kdf.check); // throws "Wrong password"
  const seeds = new Map<number, Hex>();
  for (const s of record.slots) seeds.set(s.slot, bytesToHex(await decrypt(key, s.seed)));
  const recoverySeeds = new Map<number, Hex>();
  for (const s of record.recovery?.slots ?? []) recoverySeeds.set(s.slot, bytesToHex(await decrypt(key, s.seed)));
  return { record, key, seeds, recoverySeeds };
}

// ---------------------------------------------------------------- records

const RECORDS_KEY = "qudit.vault.v2.records";

export function loadRecords(): VaultRecord[] {
  try {
    const r = JSON.parse(localStorage.getItem(RECORDS_KEY) ?? "[]");
    return Array.isArray(r) ? r : [];
  } catch {
    return [];
  }
}

export function saveRecord(rec: VaultRecord) {
  const all = loadRecords().filter((r) => r.id !== rec.id);
  all.push(rec);
  localStorage.setItem(RECORDS_KEY, JSON.stringify(all));
}

export function removeRecord(id: string) {
  localStorage.setItem(RECORDS_KEY, JSON.stringify(loadRecords().filter((r) => r.id !== id)));
}

export function isVaultRecord(x: any): x is VaultRecord {
  return x?.kind === "qudit-quantum-vault" && x?.version === 2 && typeof x?.id === "string" && Array.isArray(x?.slots) && !!x?.kdf?.check;
}

/** Version-1 (Lamport) keystore left by the previous app; no longer usable from this page. */
export function loadLegacyV1(chainId: number): string | undefined {
  return localStorage.getItem(`sp.vault.${chainId}`) ?? undefined;
}

// ---------------------------------------------------------------- one-time key safety

/** An approval this browser signed. While its key is still the slot's current key, it is the only thing that key may ever sign. */
export type StoredApproval = {
  slot: number;
  keyIndex: number;
  /** Commitment of the key that signed (signers()[slot] at signing time). Rotated away = consumed. */
  keyPkHash: Hex;
  nonce: string;
  digest: Hex;
  calls: SerialCall[];
  label: string;
  signature: SerialSignature;
  createdAt: string;
  txHash?: Hex;
};

const approvalsKey = (chainId: number, vault: Address) => `qudit.vault.v2.approvals.${chainId}.${vault.toLowerCase()}`;

export function loadApprovals(chainId: number, vault: Address): StoredApproval[] {
  try {
    return JSON.parse(localStorage.getItem(approvalsKey(chainId, vault)) ?? "[]");
  } catch {
    return [];
  }
}

export function saveApproval(chainId: number, vault: Address, a: StoredApproval) {
  const all = loadApprovals(chainId, vault).filter((x) => !(x.slot === a.slot && x.keyIndex === a.keyIndex));
  all.push(a);
  localStorage.setItem(approvalsKey(chainId, vault), JSON.stringify(all));
}

export function setApprovals(chainId: number, vault: Address, list: StoredApproval[]) {
  localStorage.setItem(approvalsKey(chainId, vault), JSON.stringify(list));
}

/** Drop approvals whose key the vault no longer expects (consumed, or replaced by a recovery). */
export function pruneApprovals(chainId: number, vault: Address, onchainSigners: Hex[]): StoredApproval[] {
  const keep = loadApprovals(chainId, vault).filter((a) => onchainSigners[a.slot]?.toLowerCase() === a.keyPkHash.toLowerCase());
  setApprovals(chainId, vault, keep);
  return keep;
}

// ---------------------------------------------------------------- coordinator state

export type CollectState = { request: SigningRequest; approvals: ApprovalFile[] };
const collectKey = (chainId: number, vault: Address) => `qudit.vault.v2.collect.${chainId}.${vault.toLowerCase()}`;

export function loadCollect(chainId: number, vault: Address): CollectState | undefined {
  try {
    const raw = localStorage.getItem(collectKey(chainId, vault));
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}
export function saveCollect(chainId: number, vault: Address, s: CollectState) {
  localStorage.setItem(collectKey(chainId, vault), JSON.stringify(s));
}
export function clearCollect(chainId: number, vault: Address) {
  localStorage.removeItem(collectKey(chainId, vault));
}

const tokensKey = (chainId: number, vault: Address) => `qudit.vault.v2.tokens.${chainId}.${vault.toLowerCase()}`;
export function loadCustomTokens(chainId: number, vault: Address): Address[] {
  try {
    return JSON.parse(localStorage.getItem(tokensKey(chainId, vault)) ?? "[]");
  } catch {
    return [];
  }
}
export function saveCustomTokens(chainId: number, vault: Address, list: Address[]) {
  localStorage.setItem(tokensKey(chainId, vault), JSON.stringify(list));
}

// ---------------------------------------------------------------- exchange formats

export type SerialCall = { target: Address; value: string; data: Hex };
export type SerialSignature = { slot: number; seed: Hex; nextPkHash: Hex; chains: Hex[] };

export type SigningRequest = {
  kind: "qudit-vault-request";
  version: 2;
  chainId: number;
  vault: Address;
  nonce: string;
  calls: SerialCall[];
  digest: Hex;
  label: string;
};

export type ApprovalFile = {
  kind: "qudit-vault-approval";
  version: 2;
  chainId: number;
  vault: Address;
  nonce: string;
  digest: Hex;
  signature: SerialSignature;
};

export const serialCalls = (calls: VaultCall[]): SerialCall[] => calls.map((c) => ({ target: c.target, value: c.value.toString(), data: c.data }));
export const callsOf = (calls: SerialCall[]): VaultCall[] => calls.map((c) => ({ target: c.target, value: BigInt(c.value), data: c.data }));
export const serialSig = (s: VaultSignature): SerialSignature => ({ slot: s.slot, seed: s.seed, nextPkHash: s.nextPkHash, chains: [...s.chains] });

const is32 = (h: unknown): h is Hex => typeof h === "string" && isHex(h) && size(h) === 32;

export function makeRequest(chainId: number, vault: Address, nonce: bigint, calls: VaultCall[], label: string): SigningRequest {
  return {
    kind: "qudit-vault-request",
    version: 2,
    chainId,
    vault,
    nonce: nonce.toString(),
    calls: serialCalls(calls),
    digest: vaultDigest(BigInt(chainId), vault, nonce, calls),
    label,
  };
}

/** Parse a request and recompute its digest locally; a digest that does not match is rejected. */
export function parseRequest(text: string): SigningRequest {
  let r: any;
  try {
    r = JSON.parse(text);
  } catch {
    throw new Error("Not valid JSON.");
  }
  if (r?.kind !== "qudit-vault-request" || r?.version !== 2) throw new Error("Not a Qudit vault v2 signing request.");
  if (!isAddress(r.vault) || !Number.isInteger(r.chainId) || !/^\d+$/.test(String(r.nonce)) || !Array.isArray(r.calls) || r.calls.length === 0)
    throw new Error("Malformed signing request.");
  for (const c of r.calls)
    if (!isAddress(c?.target) || !/^\d+$/.test(String(c?.value)) || typeof c?.data !== "string" || !isHex(c.data)) throw new Error("Malformed call in request.");
  const calls: SerialCall[] = r.calls.map((c: any) => ({ target: c.target, value: String(c.value), data: c.data }));
  const digest = vaultDigest(BigInt(r.chainId), r.vault, BigInt(r.nonce), callsOf(calls));
  if (r.digest && String(r.digest).toLowerCase() !== digest.toLowerCase()) throw new Error("The request's digest does not match its calls. Do not sign it.");
  return { kind: r.kind, version: 2, chainId: r.chainId, vault: r.vault, nonce: String(r.nonce), calls, digest, label: String(r.label ?? "") };
}

export function makeApprovalFile(req: SigningRequest, sig: SerialSignature): ApprovalFile {
  return { kind: "qudit-vault-approval", version: 2, chainId: req.chainId, vault: req.vault, nonce: req.nonce, digest: req.digest, signature: sig };
}

/** Parse one approval or a JSON array of approvals. */
export function parseApprovals(text: string): ApprovalFile[] {
  let x: any;
  try {
    x = JSON.parse(text);
  } catch {
    throw new Error("Not valid JSON.");
  }
  const list = Array.isArray(x) ? x : [x];
  return list.map((a) => {
    const s = a?.signature;
    if (a?.kind !== "qudit-vault-approval" || a?.version !== 2) throw new Error("Not a Qudit vault v2 approval.");
    if (!is32(a.digest) || !Number.isInteger(s?.slot) || !is32(s?.seed) || !is32(s?.nextPkHash) || !Array.isArray(s?.chains) || s.chains.length !== 67 || !s.chains.every(is32))
      throw new Error("Malformed approval.");
    return a as ApprovalFile;
  });
}

/** Offline check of one approval against the slot's current on-chain commitment. */
export function approvalValid(digest: Hex, sig: SerialSignature, slotCommitment: Hex | undefined): boolean {
  if (!slotCommitment) return false;
  try {
    const sd = signerDigest(digest, sig.slot, sig.nextPkHash);
    return recoverPkHash(sd, { seed: sig.seed, chains: sig.chains }).toLowerCase() === slotCommitment.toLowerCase();
  } catch {
    return false;
  }
}

/** Signatures in the order `execute` wants: one per slot, strictly increasing slot. */
export function orderSignatures(sigs: SerialSignature[]): VaultSignature[] {
  const bySlot = new Map<number, SerialSignature>();
  for (const s of sigs) if (!bySlot.has(s.slot)) bySlot.set(s.slot, s);
  return [...bySlot.values()].sort((a, b) => a.slot - b.slot).map((s) => ({ slot: s.slot, seed: s.seed, nextPkHash: s.nextPkHash, chains: s.chains }));
}

// ---------------------------------------------------------------- files

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function downloadJson(name: string, obj: unknown) {
  download(name, new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }));
}
export function downloadText(name: string, text: string) {
  download(name, new Blob([text], { type: "text/plain" }));
}

/** Paper-style backup of a recovery seed. The seed itself is the only secret in it. */
export function recoveryBackupText(o: { chainName: string; chainId: number; vault?: Address; seed: Hex; publicKey: Hex; delaySec: number }) {
  return [
    "QUDIT QUANTUMVAULT RECOVERY KEY",
    "SLH-DSA-SHA2-128s (FIPS 205) - break-glass key",
    "",
    `Network:       ${o.chainName} (chain id ${o.chainId})`,
    `Vault:         ${o.vault ?? "(not known yet)"}`,
    `Public key:    ${o.publicKey}`,
    `Timelock:      ${o.delaySec} seconds`,
    `Created:       ${new Date().toISOString()}`,
    "",
    "RECOVERY SEED (secret, 32 bytes):",
    o.seed,
    "",
    "Whoever holds this seed can START replacing the vault's signers. The change only",
    "takes effect after the timelock, and the current signers can cancel it meanwhile.",
    "Store it offline (paper, metal, password manager). It is not saved in the browser.",
    "",
  ].join("\n");
}

/** Pull the first 32-byte hex value out of pasted text (a raw seed or the whole backup). */
export function extractSeed(text: string): Hex | undefined {
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex((l) => /RECOVERY SEED/i.test(l));
  const scope = i >= 0 ? lines.slice(i).join("\n") : text;
  const m = scope.match(/0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/);
  return m ? (m[0].toLowerCase() as Hex) : undefined;
}
