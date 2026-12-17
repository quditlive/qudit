import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { PrivyProvider, usePrivy, useWallets } from "@privy-io/react-auth";
import {
  BaseError,
  HttpRequestError,
  TimeoutError,
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  http,
  numberToHex,
  shouldThrow,
  type Address,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { CHAINS, rhMainnet, type SupportedChain } from "./chains";
import { deploymentFor, type Deployment } from "./contracts";

type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<any>; on?: Function; removeListener?: Function };
/** The injected browser wallet, if any (Privy types window.ethereum as any). */
const injected = (): Eip1193 | undefined => (typeof window === "undefined" ? undefined : (window as any).ethereum);

type WalletState = {
  chain: SupportedChain;
  setChain(c: SupportedChain): void;
  publicClient: PublicClient;
  deployment?: Deployment;
  account?: Address;
  walletChainId?: number;
  hasWallet: boolean;
  /** Who is signed in: an email, a social handle or the wallet's name. Privy only. */
  label?: string;
  /** True when the signed-in wallet is a Privy embedded wallet rather than a browser extension. */
  embedded?: boolean;
  connect(): Promise<void>;
  disconnect?(): Promise<void>;
  /** Wallet client on the selected chain; switches/adds the network if needed. */
  getWalletClient(): Promise<WalletClient & { account: { address: Address } }>;
};

const Ctx = createContext<WalletState | null>(null);

/** Public Privy app id (safe to ship to the browser). Without it the site falls back to browser-extension wallets. */
const PRIVY_APP_ID = import.meta.env.VITE_PRIVY_APP_ID as string | undefined;

/**
 * Extra public RPCs, tried only when the chain's own RPC cannot be reached (network error, timeout, HTTP error).
 * Each was checked on 2026-12-17 with eth_chainId, eth_blockNumber and eth_call against the oracle, and answers
 * `access-control-allow-origin: *`. Neither serves wide eth_getLogs ranges on its free tier (publicnode wants a
 * token for archive logs, drpc caps ranges at 100 blocks), so log queries stay on the chain's own RPC.
 * drpc's free tier rejects JSON-RPC batches, so it runs unbatched.
 */
const FALLBACK_RPCS: Record<number, { url: string; batch: boolean }[]> = {
  4663: [
    { url: "https://robinhood-rpc.publicnode.com", batch: true },
    { url: "https://robinhood.drpc.org", batch: false },
  ],
  46630: [{ url: "https://robinhood-testnet.drpc.org", batch: false }],
};

const RPC_RETRY = { retryCount: 3, retryDelay: 400 } as const;
const RPC_TIMEOUT = 15_000;

/** Move on to the next RPC only when this one could not be reached; JSON-RPC answers (reverts, bad params, range limits) are final. */
function unreachable(err: Error) {
  if (shouldThrow(err)) return false;
  return err instanceof BaseError && !!err.walk((e) => e instanceof HttpRequestError || e instanceof TimeoutError);
}

const clients = new Map<number, PublicClient>();
/** A shared read-only client for a chain other than the selected one (the landing page reads both networks). */
export function clientFor(chain: SupportedChain): PublicClient {
  let c = clients.get(chain.id);
  if (!c) clients.set(chain.id, (c = createPublicClient({ chain, transport: publicTransport(chain) }) as PublicClient));
  return c;
}

function publicTransport(chain: SupportedChain): Transport {
  const url = chain.rpcUrls.default.http[0];
  const extra = FALLBACK_RPCS[chain.id] ?? [];
  if (!extra.length) return http(url, { ...RPC_RETRY, batch: true, timeout: RPC_TIMEOUT });
  return fallback(
    [
      http(url, { batch: true, timeout: RPC_TIMEOUT }),
      ...extra.map((r) => http(r.url, { batch: r.batch, timeout: RPC_TIMEOUT, methods: { exclude: ["eth_getLogs"] } })),
    ],
    { ...RPC_RETRY, shouldThrow: (e) => !unreachable(e) },
  );
}

function useChainState() {
  const [chain, setChainState] = useState<SupportedChain>(() => {
    const saved = Number(localStorage.getItem("qudit.chain"));
    return CHAINS.find((c) => c.id === saved) ?? rhMainnet;
  });
  const publicClient = useMemo(() => createPublicClient({ chain, transport: publicTransport(chain) }) as PublicClient, [chain]);
  const setChain = useCallback((c: SupportedChain) => {
    localStorage.setItem("qudit.chain", String(c.id));
    setChainState(c);
  }, []);
  return { chain, setChain, publicClient, deployment: deploymentFor(chain.id) };
}

export function WalletProvider({ children }: { children: ReactNode }) {
  if (!PRIVY_APP_ID) return <InjectedWallet>{children}</InjectedWallet>;
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        loginMethods: ["email", "google", "wallet"],
        appearance: {
          theme: "dark",
          accentColor: "#7cf0e2",
          landingHeader: "Sign in to Qudit",
          walletChainType: "ethereum-only",
        },
        embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" } },
        defaultChain: rhMainnet,
        supportedChains: [...CHAINS],
      }}
    >
      <PrivyWallet>{children}</PrivyWallet>
    </PrivyProvider>
  );
}

function PrivyWallet({ children }: { children: ReactNode }) {
  const base = useChainState();
  const { chain } = base;
  const { ready, authenticated, user, login, logout } = usePrivy();
  const { wallets } = useWallets();

  // Prefer the wallet the user signed in with; otherwise the most recently connected one.
  const wallet = useMemo(() => {
    if (!authenticated) return undefined;
    const primary = user?.wallet?.address?.toLowerCase();
    return wallets.find((w) => w.address.toLowerCase() === primary) ?? wallets[0];
  }, [authenticated, user, wallets]);

  const label =
    user?.email?.address ?? user?.google?.email ?? (wallet ? (wallet.walletClientType === "privy" ? "Embedded wallet" : wallet.meta?.name) : undefined);

  const connect = useCallback(async () => {
    if (!ready) throw new Error("Sign-in is still loading, try again in a moment.");
    login();
  }, [ready, login]);

  const getWalletClient = useCallback(async () => {
    if (!wallet) {
      if (ready && !authenticated) login();
      throw new Error("Sign in first, then send again.");
    }
    if (wallet.chainId !== `eip155:${chain.id}`) await wallet.switchChain(chain.id);
    const provider = await wallet.getEthereumProvider();
    return createWalletClient({ account: wallet.address as Address, chain, transport: custom(provider) }) as any;
  }, [wallet, chain, ready, authenticated, login]);

  const value: WalletState = {
    ...base,
    account: wallet?.address as Address | undefined,
    walletChainId: wallet ? Number(wallet.chainId.split(":")[1]) : undefined,
    hasWallet: true,
    label,
    embedded: wallet?.walletClientType === "privy",
    connect,
    disconnect: logout,
    getWalletClient,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function InjectedWallet({ children }: { children: ReactNode }) {
  const base = useChainState();
  const { chain } = base;
  const [account, setAccount] = useState<Address>();
  const [walletChainId, setWalletChainId] = useState<number>();
  const hasWallet = !!injected();

  useEffect(() => {
    const eth = injected();
    if (!eth) return;
    eth.request({ method: "eth_accounts" }).then((a: string[]) => setAccount(a[0] as Address | undefined)).catch(() => {});
    eth.request({ method: "eth_chainId" }).then((id: string) => setWalletChainId(Number(id))).catch(() => {});
    const onAccounts = (a: string[]) => setAccount(a[0] as Address | undefined);
    const onChain = (id: string) => setWalletChainId(Number(id));
    eth.on?.("accountsChanged", onAccounts);
    eth.on?.("chainChanged", onChain);
    return () => {
      eth.removeListener?.("accountsChanged", onAccounts);
      eth.removeListener?.("chainChanged", onChain);
    };
  }, []);

  const connect = useCallback(async () => {
    const eth = injected();
    if (!eth) throw new Error("No browser wallet found. Install MetaMask, Rabby or similar.");
    const a: string[] = await eth.request({ method: "eth_requestAccounts" });
    setAccount(a[0] as Address);
  }, []);

  const getWalletClient = useCallback(async () => {
    const eth = injected();
    if (!eth) throw new Error("No browser wallet found.");
    let addr = account;
    if (!addr) {
      const a: string[] = await eth.request({ method: "eth_requestAccounts" });
      addr = a[0] as Address;
      setAccount(addr);
    }
    const current = Number(await eth.request({ method: "eth_chainId" }));
    if (current !== chain.id) {
      try {
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: numberToHex(chain.id) }] });
      } catch (e: any) {
        if (e?.code !== 4902) throw e;
        await eth.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: numberToHex(chain.id),
              chainName: chain.name,
              nativeCurrency: chain.nativeCurrency,
              rpcUrls: chain.rpcUrls.default.http,
              blockExplorerUrls: [chain.blockExplorers.default.url],
            },
          ],
        });
      }
    }
    return createWalletClient({ account: addr, chain, transport: custom(eth) }) as any;
  }, [account, chain]);

  const value: WalletState = { ...base, account, walletChainId, hasWallet, connect, getWalletClient };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
