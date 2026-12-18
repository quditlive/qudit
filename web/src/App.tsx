import { useEffect, useRef, useState } from "react";
import { useWallet } from "./lib/wallet";
import { CHAINS, explorerAddress } from "./lib/chains";
import { formatEther } from "viem";
import { short } from "./lib/format";
import { Home } from "./pages/Home";
import { Compute } from "./pages/Compute";
import { Randomness } from "./pages/Randomness";
import { Vault } from "./pages/Vault";
import { Network } from "./pages/Network";
import { Docs } from "./pages/Docs";
import { Swap } from "./pages/Swap";
import { Streams } from "./pages/Streams";
import { Explorer } from "./pages/Explorer";
import { Faucet } from "./pages/Faucet";
import { TokenCA } from "./components/TokenCA";
import { LiveBadge } from "./components/Live";
import { usePath } from "./lib/router";
import { Dot, Picker } from "./components/Picker";

const NAV = [
  ["compute", "Compute"],
  ["random", "Randomness"],
  ["vault", "Vault"],
  ["swap", "Swap"],
  ["streams", "Streams"],
  ["network", "Network"],
  ["explorer", "Explorer"],
  ["faucet", "Faucet"],
  ["docs", "Docs"],
] as const;

function useRoute() {
  return usePath()[0] || "home";
}

export const REPO_URL = "https://github.com/quditlive/qudit";
export const X_URL = "https://x.com/quditlive";

function Logo() {
  return (
    <a href="/" className="flex items-center gap-2.5">
      <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden>
        <circle cx="10" cy="16" r="7.5" fill="none" stroke="var(--color-q)" strokeWidth="2" />
        <circle cx="16" cy="16" r="7.5" fill="none" stroke="#93c6f1" strokeWidth="2" />
        <circle cx="22" cy="16" r="7.5" fill="none" stroke="var(--color-v)" strokeWidth="2" />
      </svg>
      <span className="text-[15px] font-semibold tracking-tight">Qudit</span>
    </a>
  );
}

function AccountMenu() {
  const { account, label, embedded, disconnect, chain, publicClient } = useWallet();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // Close on a tap or click anywhere outside the menu.
  useEffect(() => {
    if (!open) return;
    const on = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", on);
    return () => document.removeEventListener("pointerdown", on);
  }, [open]);
  const [copied, setCopied] = useState(false);
  const [balance, setBalance] = useState<bigint>();
  useEffect(() => {
    if (!open || !account) return;
    publicClient.getBalance({ address: account }).then(setBalance).catch(() => setBalance(undefined));
  }, [open, account, publicClient]);
  if (!account) return null;
  const testnet = chain.id !== 4663;
  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-2 rounded-lg border bg-panel py-1.5 pl-1.5 pr-2.5 font-mono text-xs text-fg transition ${open ? "border-q/60" : "border-line-2 hover:border-mute"}`}
      >
        <Avatar address={account} size={18} />
        {short(account)}
      </button>
      {open && (
        <div className="pop-in card fixed inset-x-3 top-[3.75rem] z-50 overflow-hidden rounded-2xl border border-line-2 bg-gradient-to-b from-panel-2 to-panel shadow-2xl shadow-black/60 sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-[22rem]">
          <div className="flex items-center gap-3 px-5 pt-5">
            <Avatar address={account} size={40} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-medium tracking-tight text-fg">{label || short(account)}</div>
              <div className="mt-0.5 font-mono text-[11px] text-dim">{embedded ? "Embedded wallet · Privy" : "Browser wallet"}</div>
            </div>
            <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-line-2 px-2 py-0.5 font-mono text-[10.5px] text-mute">
              <span className={`h-1.5 w-1.5 rounded-full ${testnet ? "bg-v" : "bg-q"}`} />
              {testnet ? "Testnet" : "Mainnet"}
            </span>
          </div>

          <div className="px-5 pt-5">
            <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-mute">Balance</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-4xl font-light tabular-nums tracking-tight text-fg">
                {balance === undefined ? <span className="inline-block h-8 w-20 animate-pulse rounded bg-line-2 align-middle" /> : Number(formatEther(balance)).toLocaleString("en-US", { maximumFractionDigits: 6 })}
              </span>
              <span className="text-sm text-mute">ETH</span>
            </div>
            <div className="mt-0.5 text-xs text-dim">on {chain.name}</div>
          </div>

          <div className="px-5 pt-4">
            <button
              onClick={() => navigator.clipboard.writeText(account).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
              className="group flex w-full items-center gap-3 rounded-xl border border-line bg-ink/70 px-3 py-2.5 text-left transition hover:border-q/40"
              title="Copy address"
            >
              <span className="min-w-0 flex-1 break-all font-mono text-[11.5px] leading-relaxed text-fg/90">{account}</span>
              <span className={`shrink-0 font-mono text-[10.5px] ${copied ? "text-ok" : "text-dim group-hover:text-q"}`}>{copied ? "copied" : "copy"}</span>
            </button>
            {embedded && (
              <p className="mt-2.5 text-xs leading-relaxed text-dim">
                {testnet ? (
                  <>
                    Need gas?{" "}
                    <a href="/faucet" onClick={() => setOpen(false)} className="text-q hover:underline">
                      Get free test ETH
                    </a>
                    .
                  </>
                ) : (
                  <>To fund it, send ETH on Robinhood Chain to this address.</>
                )}
              </p>
            )}
          </div>

          {embedded && (
            <div className="mx-5 mt-4 flex gap-2.5 rounded-xl border border-v/25 bg-v/5 px-3 py-2.5">
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden className="mt-0.5 shrink-0 text-v">
                <path d="M8 1.5l5 2v4c0 3.2-2.1 5.9-5 7-2.9-1.1-5-3.8-5-7v-4l5-2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
              </svg>
              <p className="text-xs leading-relaxed text-mute">
                This wallet is created and secured by{" "}
                <a href="https://privy.io" target="_blank" rel="noreferrer" className="text-fg underline decoration-dotted underline-offset-2 hover:text-v">
                  Privy (privy.io)
                </a>
                , not by Qudit. Qudit never sees or stores your private key.
              </p>
            </div>
          )}

          <div className="mt-4 grid grid-cols-2 gap-px border-t border-line bg-line">
            <a
              href={explorerAddress(chain, account)}
              target="_blank"
              rel="noreferrer"
              className="bg-panel px-4 py-3 text-center text-[13px] text-mute transition hover:bg-panel-2 hover:text-fg"
            >
              View on explorer ↗
            </a>
            {disconnect ? (
              <button
                onClick={() => {
                  setOpen(false);
                  disconnect();
                }}
                className="bg-panel px-4 py-3 text-[13px] text-mute transition hover:bg-panel-2 hover:text-bad"
              >
                Sign out
              </button>
            ) : (
              <span className="bg-panel px-4 py-3 text-center text-[13px] text-dim">Disconnect in your wallet</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Deterministic brand-coloured avatar from an address: a conic gradient between the logo colours. */
function Avatar({ address, size }: { address: string; size: number }) {
  const h = parseInt(address.slice(2, 8), 16);
  const turn = h % 360;
  const mid = ["#7cf0e2", "#93c6f1", "#a99bff"][h % 3];
  return (
    <span
      aria-hidden
      className="shrink-0 rounded-full ring-1 ring-white/10"
      style={{ width: size, height: size, background: `conic-gradient(from ${turn}deg, #7cf0e2, ${mid}, #a99bff, #7cf0e2)` }}
    />
  );
}

function Header({ route }: { route: string }) {
  const { chain, setChain, account, connect, disconnect, hasWallet } = useWallet();
  const [err, setErr] = useState("");
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-ink/80 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:px-5 lg:gap-6">
        <Logo />
        <nav className="hidden items-center gap-1 lg:flex">
          {NAV.map(([k, label]) => (
            <a
              key={k}
              href={`/${k}`}
              className={`rounded-md px-2 py-1.5 text-sm transition ${route === k ? "bg-panel-2 text-fg" : "text-mute hover:text-fg"}`}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <LiveBadge />
          <a
            href={X_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="Qudit on X"
            className="hidden rounded-lg border border-line-2 p-1.5 text-mute transition hover:text-fg sm:block"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
            </svg>
          </a>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="Source code on GitHub"
            className="hidden rounded-lg border border-line-2 p-1.5 text-mute transition hover:text-fg sm:block"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
            </svg>
          </a>
          <Picker
            size="sm"
            title="Network"
            value={String(chain.id)}
            onChange={(v) => setChain(CHAINS.find((c) => c.id === Number(v))!)}
            options={CHAINS.map((c) => ({
              value: String(c.id),
              label: c.id === 4663 ? "Mainnet" : c.id === 46630 ? "Testnet" : "Devnet",
              sub: `${c.name} · ${c.id}`,
              icon: <Dot className={c.id === 4663 ? "bg-q" : c.id === 46630 ? "bg-v" : "bg-warn"} />,
            }))}
          />
          {account ? (
            <AccountMenu />
          ) : (
            <button
              onClick={() => connect().catch((e) => setErr(e.message))}
              title={err || (hasWallet ? "" : "No browser wallet detected")}
              className="rounded-lg bg-fg px-3 py-1.5 text-xs font-medium text-ink hover:bg-q"
            >
              {disconnect ? "Sign in" : "Connect wallet"}
            </button>
          )}
        </div>
      </div>
      <MobileNav route={route} />
    </header>
  );
}

/** Below lg the nav is a second header row: one swipeable line, no scrollbar, edges fade, the current page scrolled into view. */
function MobileNav({ route }: { route: string }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = ref.current;
    const el = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    // Scroll only the nav strip (scrollIntoView could also move the page).
    if (nav && el) nav.scrollLeft = el.offsetLeft - (nav.clientWidth - el.offsetWidth) / 2;
  }, [route]);
  return (
    <nav ref={ref} aria-label="Sections" className="no-scrollbar fade-x flex gap-1 overflow-x-auto border-t border-line px-3 py-1.5 lg:hidden">
      {NAV.map(([k, label]) => (
        <a
          key={k}
          href={`/${k}`}
          aria-current={route === k ? "page" : undefined}
          className={`shrink-0 rounded-md px-2.5 py-1 text-sm ${route === k ? "bg-panel-2 text-fg" : "text-mute"}`}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}

const FOOTER: [string, [string, string][]][] = [
  ["Protocol", [["/compute", "Compute"], ["/random", "Randomness"], ["/vault", "Vault"], ["/swap", "Swap"], ["/streams", "Streams"]]],
  ["Network", [["/network", "Nodes"], ["/explorer", "Explorer"], ["/faucet", "Testnet faucet"], ["/docs", "Docs"]]],
  ["Project", [[X_URL, "X (Twitter)"], [REPO_URL, "GitHub"], [`${REPO_URL}#deployments`, "Contract addresses"], [`${REPO_URL}/blob/main/LICENSE`, "MIT license"]]],
];

function Footer({ home }: { home: boolean }) {
  return (
    <footer className={`border-t border-line ${home ? "" : "mt-24"}`}>
      <div className="mx-auto grid max-w-6xl gap-10 px-5 py-14 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <Logo />
          <p className="mt-4 max-w-xs text-xs leading-relaxed text-dim">
            Open-source quantum infrastructure for Robinhood Chain. Experimental, unaudited software. Independent project, not affiliated with Robinhood
            Markets, Inc., IBM or any hardware provider.
          </p>
          <TokenCA className="mt-5" compact />
        </div>
        {FOOTER.map(([title, links], i) => (
          <div key={title}>
            <div className="inline-block rounded border border-line-2 px-1.5 font-mono text-[10px] text-dim">0{i + 1}</div>
            <div className="mt-3 font-mono text-[11px] uppercase tracking-[0.16em] text-mute">{title}</div>
            <ul className="mt-3 space-y-2 text-sm">
              {links.map(([href, label]) => (
                <li key={label}>
                  <a
                    href={href}
                    {...(href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}
                    className="text-mute transition hover:text-q"
                  >
                    {label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mx-auto flex max-w-6xl justify-between border-t border-line px-5 py-5 font-mono text-[11px] text-dim">
        <span>© {new Date().getFullYear()} Qudit Protocol · the quantum layer</span>
        <span>qudit.live</span>
      </div>
    </footer>
  );
}

export function App() {
  const route = useRoute();
  const Page =
    {
      home: Home,
      compute: Compute,
      random: Randomness,
      vault: Vault,
      swap: Swap,
      streams: Streams,
      network: Network,
      explorer: Explorer,
      faucet: Faucet,
      docs: Docs,
    }[route] ?? Home;
  return (
    <div className="min-h-screen">
      <Header route={route} />
      <main className={route === "home" ? "" : "mx-auto max-w-6xl px-5 pt-12 md:pt-16"}>
        <Page />
      </main>
      <Footer home={route === "home"} />
    </div>
  );
}
