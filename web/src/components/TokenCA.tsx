import { useState } from "react";

/** The official $QUDIT token on Robinhood Chain mainnet (launched on Pons). */
export const QUDIT_CA = "0x03F1Bd3238b63688b8177a148bF834DabcC1F25a";
export const QUDIT_EXPLORER = `https://robinhoodchain.blockscout.com/token/${QUDIT_CA}`;

/** A pill with the token's contract address: copy on click, explorer link beside it. */
export function TokenCA({ className = "", compact = false }: { className?: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard?.writeText(QUDIT_CA).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)));
  return (
    <div
      className={`inline-flex max-w-full items-stretch overflow-hidden rounded-lg border border-line-2 bg-ink/70 font-mono text-[11px] backdrop-blur sm:text-xs ${className}`}
    >
      <span className="flex items-center bg-q px-2.5 font-semibold tracking-wider text-ink">$QUDIT CA</span>
      <button
        type="button"
        onClick={copy}
        title="Copy contract address"
        className="flex min-w-0 items-center gap-2 px-3 py-2 text-fg transition hover:text-q"
      >
        <span className={compact ? "" : "sm:hidden"}>{QUDIT_CA.slice(0, 8)}…{QUDIT_CA.slice(-6)}</span>
        {!compact && <span className="hidden sm:inline">{QUDIT_CA}</span>}
        <span className="shrink-0 text-dim">{copied ? "copied" : "copy"}</span>
      </button>
      <a
        href={QUDIT_EXPLORER}
        target="_blank"
        rel="noreferrer"
        title="View on Blockscout"
        className="flex items-center border-l border-line-2 px-2.5 text-mute transition hover:text-q"
      >
        ↗
      </a>
    </div>
  );
}
