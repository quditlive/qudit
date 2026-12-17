import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { useWallet } from "../lib/wallet";
import { explorerTx } from "../lib/chains";

export function Card({ children, className = "", title, right }: { children: ReactNode; className?: string; title?: ReactNode; right?: ReactNode }) {
  return (
    <section className={`card relative min-w-0 rounded-2xl border border-line bg-gradient-to-b from-panel-2/70 to-panel ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-4 border-b border-line/80 px-5 py-4">
          <h3 className="flex items-center gap-2.5 text-[15px] font-medium tracking-tight text-fg">
            <span className="h-1.5 w-1.5 shrink-0 bg-q" />
            {title}
          </h3>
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
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium tracking-tight transition disabled:cursor-not-allowed ${styles} ${className}`}
    />
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-2 block font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs text-dim">{hint}</span>}
    </label>
  );
}

export function Input(p: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...p} className={`w-full rounded-lg border border-line-2 bg-ink/80 px-3 py-2.5 font-mono text-sm text-fg transition placeholder:text-dim hover:border-mute/60 focus:border-q/60 focus:ring-2 focus:ring-q/15 ${p.className ?? ""}`} />;
}

export function TextArea(p: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...p} className={`w-full rounded-lg border border-line-2 bg-ink/80 px-3 py-2.5 font-mono text-[13px] leading-relaxed text-fg transition focus:border-q/60 focus:ring-2 focus:ring-q/15 ${p.className ?? ""}`} />;
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="card relative min-w-0 rounded-2xl border border-line bg-gradient-to-b from-panel-2/70 to-panel px-4 py-4">
      <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">{label}</div>
      <div className="mt-2 break-words text-2xl font-light tabular-nums tracking-tight text-fg md:text-3xl">{value}</div>
      {sub && <div className="mt-1 text-xs text-mute">{sub}</div>}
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
    <div className="mb-10 md:mb-12">
      <div className="mb-4 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-q">
        <span className="h-2 w-2 bg-q" />
        {kicker}
      </div>
      <h1 className="max-w-4xl text-4xl font-medium leading-[1.04] tracking-[-0.03em] text-fg md:text-6xl">{title}</h1>
      {children && <p className="mt-5 max-w-2xl text-[17px] leading-relaxed text-mute">{children}</p>}
    </div>
  );
}
