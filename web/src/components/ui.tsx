import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { useWallet } from "../lib/wallet";
import { explorerTx } from "../lib/chains";

export function Card({ children, className = "", title, right }: { children: ReactNode; className?: string; title?: ReactNode; right?: ReactNode }) {
  return (
    <section className={`min-w-0 rounded-2xl border border-line bg-panel ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-4 border-b border-line px-5 py-3.5">
          <h3 className="text-sm font-medium text-fg">{title}</h3>
          {right}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Button({ variant = "primary", className = "", ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger" }) {
  const styles = {
    primary: "bg-q text-ink hover:brightness-110 disabled:bg-line-2 disabled:text-dim",
    ghost: "border border-line-2 text-fg hover:border-mute disabled:text-dim disabled:hover:border-line-2",
    danger: "border border-bad/40 text-bad hover:bg-bad/10 disabled:opacity-40",
  }[variant];
  return (
    <button
      {...p}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition disabled:cursor-not-allowed ${styles} ${className}`}
    />
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-mute">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs text-dim">{hint}</span>}
    </label>
  );
}

export function Input(p: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...p} className={`w-full rounded-lg border border-line-2 bg-ink px-3 py-2 font-mono text-sm text-fg placeholder:text-dim focus:border-q/60 ${p.className ?? ""}`} />;
}

export function TextArea(p: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...p} className={`w-full rounded-lg border border-line-2 bg-ink px-3 py-2.5 font-mono text-[13px] leading-relaxed text-fg focus:border-q/60 ${p.className ?? ""}`} />;
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-panel px-4 py-3.5">
      <div className="text-xs uppercase tracking-wider text-mute">{label}</div>
      <div className="mt-1 font-mono text-xl text-fg">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-dim">{sub}</div>}
    </div>
  );
}

const BADGE = {
  q: "border-q/30 bg-q/10 text-q",
  v: "border-v/30 bg-v/10 text-v",
  ok: "border-ok/30 bg-ok/10 text-ok",
  warn: "border-warn/30 bg-warn/10 text-warn",
  bad: "border-bad/30 bg-bad/10 text-bad",
  mute: "border-line-2 bg-panel-2 text-mute",
};
export function Badge({ tone = "mute", children }: { tone?: keyof typeof BADGE; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[11px] ${BADGE[tone]}`}>{children}</span>;
}

export function NotDeployed() {
  const { chain } = useWallet();
  return (
    <div className="rounded-xl border border-warn/30 bg-warn/5 px-4 py-3 text-sm text-warn">
      Contracts are not deployed on {chain.name} yet. Everything that runs in the browser (circuit preview, key generation) still works.
    </div>
  );
}

export type TxState = { status: "idle" | "pending" | "done" | "error"; hash?: string; message?: string };

export function TxNote({ tx }: { tx: TxState }) {
  const { chain } = useWallet();
  if (tx.status === "idle") return null;
  const tone = { pending: "text-mute", done: "text-ok", error: "text-bad", idle: "" }[tx.status];
  return (
    <div className={`mt-3 break-words text-xs ${tone}`}>
      {tx.status === "pending" && "Waiting for confirmation… "}
      {tx.message}
      {tx.hash && (
        <>
          {" "}
          <a className="underline decoration-dotted" href={explorerTx(chain, tx.hash)} target="_blank" rel="noreferrer">
            view tx
          </a>
        </>
      )}
    </div>
  );
}

export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`break-all font-mono text-[12.5px] ${className}`}>{children}</span>;
}

export function Code({ children }: { children: string }) {
  return <pre className="overflow-x-auto rounded-xl border border-line bg-ink p-4 font-mono text-[12.5px] leading-relaxed text-fg/90">{children}</pre>;
}

export function PageHead({ kicker, title, children }: { kicker: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-8">
      <div className="mb-2 font-mono text-xs uppercase tracking-[0.2em] text-q">{kicker}</div>
      <h1 className="text-3xl font-semibold tracking-tight text-fg md:text-4xl">{title}</h1>
      {children && <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-mute">{children}</p>}
    </div>
  );
}
