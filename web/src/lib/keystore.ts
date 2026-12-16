// Encrypted storage for the vault's Lamport master seed.
// The seed never leaves the browser unencrypted. Backups are the same encrypted JSON.
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";
import type { VaultCall } from "@shared/lamport";

export type Keystore = {
  kind: "qudit-quantum-vault";
  version: 1;
  chainId: number;
  factory: Address;
  vault: Address;
  salt: Hex;
  createdAt: string;
  kdf: { name: "PBKDF2-SHA256"; iterations: number; salt: Hex };
  cipher: { name: "AES-GCM"; iv: Hex; ciphertext: Hex };
};

/** A signed-but-unconfirmed execution. Its key is already revealed if broadcast, so it is the only thing we may send at this nonce. */
export type Pending = {
  nonce: string;
  calls: { target: Address; value: string; data: Hex }[];
  nextPkHash: Hex;
  sig: Hex[];
  other: Hex[];
  txHash?: Hex;
  label: string;
};

const ITERATIONS = 310_000;
/** WebCrypto wants ArrayBuffer-backed views. */
const bytes = (h: Hex) => new Uint8Array(hexToBytes(h));
const enc = new TextEncoder();

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS }, base, { name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export function newSeed(): Hex {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function encryptSeed(seed: Hex, password: string, meta: Omit<Keystore, "kind" | "version" | "kdf" | "cipher" | "createdAt">): Promise<Keystore> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes(seed)));
  return {
    kind: "qudit-quantum-vault",
    version: 1,
    ...meta,
    createdAt: new Date().toISOString(),
    kdf: { name: "PBKDF2-SHA256", iterations: ITERATIONS, salt: bytesToHex(salt) },
    cipher: { name: "AES-GCM", iv: bytesToHex(iv), ciphertext: bytesToHex(ct) },
  };
}

export async function decryptSeed(ks: Keystore, password: string): Promise<Hex> {
  const key = await deriveKey(password, bytes(ks.kdf.salt));
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(ks.cipher.iv) }, key, bytes(ks.cipher.ciphertext));
    return bytesToHex(new Uint8Array(pt));
  } catch {
    throw new Error("Wrong password");
  }
}

const KS_KEY = (chainId: number) => `sp.vault.${chainId}`;
const PENDING_KEY = (vault: string) => `sp.pending.${vault.toLowerCase()}`;

export function loadKeystore(chainId: number): Keystore | undefined {
  const raw = localStorage.getItem(KS_KEY(chainId));
  return raw ? JSON.parse(raw) : undefined;
}
export function saveKeystore(ks: Keystore) {
  localStorage.setItem(KS_KEY(ks.chainId), JSON.stringify(ks));
}
export function forgetKeystore(chainId: number) {
  localStorage.removeItem(KS_KEY(chainId));
}

export function loadPending(vault: Address): Pending | undefined {
  const raw = localStorage.getItem(PENDING_KEY(vault));
  return raw ? JSON.parse(raw) : undefined;
}
export function savePending(vault: Address, p: Pending) {
  localStorage.setItem(PENDING_KEY(vault), JSON.stringify(p));
}
export function clearPending(vault: Address) {
  localStorage.removeItem(PENDING_KEY(vault));
}

export function toPending(nonce: bigint, calls: VaultCall[], nextPkHash: Hex, sig: Hex[], other: Hex[], label: string): Pending {
  return { nonce: nonce.toString(), calls: calls.map((c) => ({ ...c, value: c.value.toString() })), nextPkHash, sig, other, label };
}
export function callsOf(p: Pending): VaultCall[] {
  return p.calls.map((c) => ({ ...c, value: BigInt(c.value) }));
}

export function downloadJson(name: string, obj: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
