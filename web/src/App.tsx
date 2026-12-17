import { useEffect, useRef, useState } from "react";
import { useWallet } from "./lib/wallet";
import { CHAINS } from "./lib/chains";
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
  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="rounded-lg border border-line-2 bg-panel px-2.5 py-1.5 font-mono text-xs text-fg hover:border-q"
      >
        {short(account)}
      </button>
      {open && (
        <div className="fixed inset-x-3 top-[3.75rem] z-50 rounded-xl border border-line-2 bg-panel p-4 text-xs shadow-2xl shadow-black/60 sm:absolute sm:inset-x-auto sm:right-0 sm:top-10 sm:w-80">
          {label && <div className="truncate text-mute">{label}</div>}
          <div className="mt-1 break-all font-mono text-fg">{account}</div>
          <div className="mt-2 text-mute">
            Balance on {chain.name}: <span className="text-fg">{balance === undefined ? "…" : `${formatEther(balance)} ETH`}</span>
          </div>
          {embedded && (
            <p className="mt-2 text-dim">
              Embedded wallet secured by Privy. To fund it, send ETH on {chain.name} to the address above.
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <button
              onClick={() => navigator.clipboard.writeText(account).then(() => setCopied(true))}
              className="rounded-md border border-line-2 px-2.5 py-1 hover:text-q"
            >
              {copied ? "Copied" : "Copy address"}
            </button>
            {disconnect && (
              <button
                onClick={() => {
                  setOpen(false);
                  disconnect();
                }}
                className="rounded-md border border-line-2 px-2.5 py-1 hover:text-bad"
              >
                Sign out
              </button>
            )}
          </div>
        </div>
      )}
    </div>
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
  ["Project", [[REPO_URL, "GitHub"], [`${REPO_URL}#deployments`, "Contract addresses"], [`${REPO_URL}/blob/main/LICENSE`, "MIT license"]]],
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
