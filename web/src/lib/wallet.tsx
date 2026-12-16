import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  numberToHex,
  type Address,
  type PublicClient,
  type WalletClient,
} from "viem";
import { CHAINS, rhMainnet, type SupportedChain } from "./chains";
import { deploymentFor, type Deployment } from "./contracts";

type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<any>; on?: Function; removeListener?: Function };
declare global {
  interface Window {
    ethereum?: Eip1193;
  }
}

type WalletState = {
  chain: SupportedChain;
  setChain(c: SupportedChain): void;
  publicClient: PublicClient;
  deployment?: Deployment;
  account?: Address;
  walletChainId?: number;
  hasWallet: boolean;
  connect(): Promise<void>;
  /** Wallet client on the selected chain; switches/adds the network if needed. */
  getWalletClient(): Promise<WalletClient & { account: { address: Address } }>;
};

const Ctx = createContext<WalletState | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [chain, setChainState] = useState<SupportedChain>(() => {
    const saved = Number(localStorage.getItem("qudit.chain"));
    return CHAINS.find((c) => c.id === saved) ?? rhMainnet;
  });
  const [account, setAccount] = useState<Address>();
  const [walletChainId, setWalletChainId] = useState<number>();
  const hasWallet = typeof window !== "undefined" && !!window.ethereum;

  const publicClient = useMemo(() => createPublicClient({ chain, transport: http() }) as PublicClient, [chain]);

  const setChain = (c: SupportedChain) => {
    localStorage.setItem("qudit.chain", String(c.id));
    setChainState(c);
  };

  useEffect(() => {
    const eth = window.ethereum;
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
    if (!window.ethereum) throw new Error("No browser wallet found. Install MetaMask, Rabby or similar.");
    const a: string[] = await window.ethereum.request({ method: "eth_requestAccounts" });
    setAccount(a[0] as Address);
  }, []);

  const getWalletClient = useCallback(async () => {
    const eth = window.ethereum;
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

  const value: WalletState = {
    chain,
    setChain,
    publicClient,
    deployment: deploymentFor(chain.id),
    account,
    walletChainId,
    hasWallet,
    connect,
    getWalletClient,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
