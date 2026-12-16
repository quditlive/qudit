import { useEffect, useState } from "react";
import { getAbiItem, type Address } from "viem";
import { Badge, Button, Card, Code, Mono, NotDeployed, PageHead, Stat, TxNote, type TxState } from "../components/ui";
import { ABI } from "../lib/contracts";
import { explorerAddress } from "../lib/chains";
import { useWallet } from "../lib/wallet";
import { errMsg, eth } from "../lib/format";

type Params = {
  owner: Address;
  fee: bigint;
  timeout: bigint;
  minBond: bigint;
  arbiter: Address;
  bondBps: number;
  feeBps: number;
  window: bigint;
};

export function Network() {
  const { deployment, publicClient, chain, account, getWalletClient } = useWallet();
  const [p, setP] = useState<Params>();
  const [providers, setProviders] = useState<Address[]>([]);
  const [solvers, setSolvers] = useState<Record<string, number>>({});
  const [owed, setOwed] = useState<bigint>();
  const [tx, setTx] = useState<TxState>({ status: "idle" });

  useEffect(() => {
    if (!deployment) return;
    const o = { address: deployment.QuantumRandomOracle, abi: ABI.oracle } as const;
    const m = { address: deployment.QuantumComputeMarket, abi: ABI.market } as const;
    (async () => {
      const [owner, fee, timeout, minBond, arbiter, bondBps, feeBps, window] = (await Promise.all([
        publicClient.readContract({ ...o, functionName: "owner" }),
        publicClient.readContract({ ...o, functionName: "fee" }),
        publicClient.readContract({ ...o, functionName: "timeout" }),
        publicClient.readContract({ ...o, functionName: "minBondPerSlot" }),
        publicClient.readContract({ ...m, functionName: "arbiter" }),
        publicClient.readContract({ ...m, functionName: "bondBps" }),
        publicClient.readContract({ ...m, functionName: "protocolFeeBps" }),
        publicClient.readContract({ ...m, functionName: "challengeWindow" }),
      ])) as any[];
      setP({ owner, fee, timeout, minBond, arbiter, bondBps, feeBps, window });
      const fromBlock = BigInt(deployment.fromBlock);
      const provLogs = await publicClient.getLogs({ address: o.address, event: getAbiItem({ abi: ABI.oracle, name: "ProviderSet" }) as any, fromBlock });
      const state = new Map<string, boolean>();
      for (const l of provLogs as any[]) state.set(l.args.provider, l.args.allowed);
      setProviders([...state].filter(([, v]) => v).map(([k]) => k as Address));
      const claimLogs = await publicClient.getLogs({ address: m.address, event: getAbiItem({ abi: ABI.market, name: "JobClaimed" }) as any, fromBlock });
      const s: Record<string, number> = {};
      for (const l of claimLogs as any[]) s[l.args.solver] = (s[l.args.solver] ?? 0) + 1;
      setSolvers(s);
    })().catch(() => {});
  }, [deployment, publicClient]);

  useEffect(() => {
    if (!deployment || !account) return setOwed(undefined);
    publicClient
      .readContract({ address: deployment.QuantumRandomOracle, abi: ABI.oracle, functionName: "balances", args: [account] })
      .then((v) => setOwed(v as bigint))
      .catch(() => {});
  }, [deployment, account, publicClient, tx.status]);

  const withdraw = async () => {
    setTx({ status: "pending", message: "Withdraw" });
    try {
      const wc = await getWalletClient();
      const hash = await wc.writeContract({ address: deployment!.QuantumRandomOracle, abi: ABI.oracle, functionName: "withdraw", chain, account: wc.account });
      await publicClient.waitForTransactionReceipt({ hash });
      setTx({ status: "done", hash, message: "Withdrawn." });
    } catch (e) {
      setTx({ status: "error", message: errMsg(e) });
    }
  };

  return (
    <div>
      <PageHead kicker="Network" title="Providers, solvers and contracts">
        Qudit nodes do two jobs: commit quantum entropy for the randomness oracle, and run circuits posted to the compute market. Everything they
        do is visible here and on the explorer.
      </PageHead>
      {!deployment ? (
        <NotDeployed />
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Entropy providers" value={providers.length} />
            <Stat label="Solvers seen" value={Object.keys(solvers).length} />
            <Stat label="Solver bond" value={p ? `${p.bondBps / 100}%` : "—"} sub="of the job reward" />
            <Stat label="Challenge window" value={p ? `${Number(p.window) / 60} min` : "—"} />
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="Contracts">
              <div className="space-y-3 text-sm">
                {(
                  [
                    ["Randomness oracle", deployment.QuantumRandomOracle],
                    ["Compute market", deployment.QuantumComputeMarket],
                    ["Vault factory", deployment.QuantumVaultFactory],
                  ] as const
                ).map(([k, a]) => (
                  <div key={k}>
                    <div className="text-xs text-mute">{k}</div>
                    <a href={explorerAddress(chain, a)} target="_blank" rel="noreferrer" className="font-mono text-[13px] hover:text-q">
                      {a}
                    </a>
                  </div>
                ))}
                {p && (
                  <div className="border-t border-line pt-3 text-xs text-mute">
                    Admin <Mono>{p.owner}</Mono> · Arbiter <Mono>{p.arbiter}</Mono>
                    <div className="mt-1">
                      Randomness fee {eth(p.fee)} ETH · provider bond {eth(p.minBond)} ETH/slot · refund after {Number(p.timeout) / 60} min · protocol fee{" "}
                      {p.feeBps / 100}%
                    </div>
                  </div>
                )}
              </div>
            </Card>

            <Card title="Active nodes">
              <div className="space-y-2 text-sm">
                {providers.map((a) => (
                  <div key={a} className="flex items-center gap-2">
                    <Badge tone="q">entropy</Badge>
                    <Mono>{a}</Mono>
                  </div>
                ))}
                {Object.entries(solvers).map(([a, n]) => (
                  <div key={a} className="flex items-center gap-2">
                    <Badge tone="v">solver</Badge>
                    <Mono>{a}</Mono>
                    <span className="text-xs text-dim">{n} jobs</span>
                  </div>
                ))}
                {providers.length + Object.keys(solvers).length === 0 && <p className="text-dim">No nodes yet.</p>}
              </div>
              {owed !== undefined && owed > 0n && (
                <div className="mt-4 flex items-center justify-between rounded-xl border border-line bg-ink px-4 py-3">
                  <span className="text-sm text-mute">You can withdraw {eth(owed)} ETH from the oracle</span>
                  <Button onClick={withdraw}>Withdraw</Button>
                </div>
              )}
              <TxNote tx={tx} />
            </Card>
          </div>

          <Card title="Run a node">
            <p className="mb-3 text-sm text-mute">
              The node is a single Node.js process. As a solver it needs only a funded wallet. As an entropy provider it also needs to be allowlisted by
              the admin and a quantum source (IBM Quantum or a QRNG API key).
            </p>
            <Code>{`cd node
cp .env.example .env      # set NODE_PRIVATE_KEY, RPC, sources
npm install
npm start                 # solver + provider loops`}</Code>
          </Card>
        </div>
      )}
    </div>
  );
}
