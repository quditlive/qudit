// Job reward: pay in ETH or in $QUDIT. The market escrows either; solver nodes say on chain (NodeRegistry
// metadata, `accepts`) which tokens they claim and their minimum, so the form can warn before posting.
import { useEffect, useState } from "react";
import { erc20Abi, parseEther, parseUnits, zeroAddress, type Address, type Hex } from "viem";
import { Field, Input } from "../../components/ui";
import { ABI, type Deployment } from "../../lib/contracts";
import { useWallet } from "../../lib/wallet";
import { units } from "../../lib/format";
import { useQuery } from "../../lib/router";

export type PayToken = "ETH" | "QUDIT";
type Accept = { token: string; symbol?: string; decimals?: number; min: string };

export const isQudit = (d: Deployment | undefined, token: Address) => !!d?.QUDIT && token.toLowerCase() === d.QUDIT.toLowerCase();

/** "0.001 ETH", "1,000 $QUDIT", or a short address for any other token. */
export function rewardLabel(d: Deployment | undefined, token: Address, amount: bigint) {
  if (token === zeroAddress) return `${units(amount, 18, 6)} ETH`;
  if (isQudit(d, token)) return `${Number(units(amount, 18, 2)).toLocaleString("en-US")} $QUDIT`;
  return `${units(amount, 18)} of ${token.slice(0, 6)}…${token.slice(-4)}`;
}

/** Lowest minimum any registered solver node publishes for each token (lowercase address or "eth"). */
function useNodeMinimums() {
  const { deployment, publicClient } = useWallet();
  const [mins, setMins] = useState<Record<string, bigint>>({});
  useEffect(() => {
    setMins({});
    if (!deployment?.NodeRegistry) return;
    const reg = { address: deployment.NodeRegistry, abi: ABI.registry } as const;
    (async () => {
      const n = (await publicClient.readContract({ ...reg, functionName: "operatorCount" })) as bigint;
      const ops = (await publicClient.readContract({ ...reg, functionName: "operators", args: [0n, n] })) as Address[];
      const out: Record<string, bigint> = {};
      for (const op of ops) {
        const node = (await publicClient.readContract({ ...reg, functionName: "getNode", args: [op] })) as { metadata: string; stake: bigint };
        if (node.stake === 0n) continue;
        try {
          for (const a of (JSON.parse(node.metadata).accepts ?? []) as Accept[]) {
            const k = a.token === "ETH" ? "eth" : a.token.toLowerCase();
            const m = BigInt(a.min);
            if (out[k] === undefined || m < out[k]) out[k] = m;
          }
        } catch {}
      }
      setMins(out);
    })().catch(() => {});
  }, [deployment, publicClient]);
  return mins;
}

export function useReward(defaults: { eth: string; qudit: string }) {
  const { deployment, publicClient, account } = useWallet();
  const preset = useQuery("pay");
  const [pay, setPay] = useState<PayToken>(preset.toLowerCase() === "qudit" ? "QUDIT" : "ETH");
  const [eth, setEth] = useState(defaults.eth);
  const [qudit, setQudit] = useState(defaults.qudit);
  const [balance, setBalance] = useState<bigint>();
  const mins = useNodeMinimums();
  const canQudit = !!deployment?.QUDIT;

  useEffect(() => {
    if (!canQudit) setPay("ETH");
  }, [canQudit]);
  useEffect(() => {
    setBalance(undefined);
    if (!deployment?.QUDIT || !account || pay !== "QUDIT") return;
    publicClient.readContract({ address: deployment.QUDIT, abi: erc20Abi, functionName: "balanceOf", args: [account] }).then(setBalance, () => {});
  }, [deployment, account, pay, publicClient]);

  const token: Address = pay === "QUDIT" && deployment?.QUDIT ? deployment.QUDIT : zeroAddress;
  let amount = 0n;
  try {
    amount = pay === "QUDIT" ? parseUnits(qudit || "0", 18) : parseEther(eth || "0");
  } catch {}
  const min = pay === "QUDIT" ? mins[deployment?.QUDIT?.toLowerCase() ?? ""] : mins.eth;
  const problem =
    amount <= 0n
      ? "Enter a reward."
      : pay === "QUDIT" && min === undefined && Object.keys(mins).length > 0
        ? "No registered node accepts $QUDIT yet."
        : min !== undefined && amount < min
          ? `Below the node minimum of ${rewardLabel(deployment, token, min)}.`
          : balance !== undefined && amount > balance
            ? "Not enough $QUDIT in this wallet."
            : undefined;

  return { pay, setPay, canQudit, token, amount, eth, setEth, qudit, setQudit, balance, min, problem };
}

export type Reward = ReturnType<typeof useReward>;

export function RewardField({ r }: { r: Reward }) {
  const { deployment } = useWallet();
  return (
    <Field
      label="Reward"
      hint={
        r.pay === "QUDIT" ? (
          <span>
            {r.balance !== undefined && <>Balance {rewardLabel(deployment, r.token, r.balance)}. </>}
            {r.min !== undefined && <>Node minimum {rewardLabel(deployment, r.token, r.min)}.</>}
          </span>
        ) : undefined
      }
    >
      <div className="flex gap-2">
        {r.canQudit && (
          <div className="flex shrink-0 rounded-md border border-line p-0.5 font-mono text-xs">
            {(["ETH", "QUDIT"] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => r.setPay(p)}
                className={`rounded px-2.5 py-1.5 transition ${r.pay === p ? (p === "QUDIT" ? "bg-q text-ink" : "bg-fg/90 text-ink") : "text-mute hover:text-fg"}`}
              >
                {p === "QUDIT" ? "$QUDIT" : "ETH"}
              </button>
            ))}
          </div>
        )}
        {r.pay === "QUDIT" ? (
          <Input inputMode="decimal" value={r.qudit} onChange={(e) => r.setQudit(e.target.value)} />
        ) : (
          <Input inputMode="decimal" value={r.eth} onChange={(e) => r.setEth(e.target.value)} />
        )}
      </div>
    </Field>
  );
}

/**
 * Post a job with the chosen reward. A $QUDIT reward is pulled by the market with transferFrom, so the
 * wallet first approves exactly that amount when the current allowance is short (two transactions).
 */
export async function postWithReward(
  send: (label: string, fn: (wc: any) => Promise<Hex>) => Promise<any>,
  ctx: { deployment: Deployment; publicClient: any; account?: Address },
  r: Reward,
  args: { specHash: Hex; uri: string; deadline: bigint },
) {
  const market = ctx.deployment.QuantumComputeMarket;
  if (r.token !== zeroAddress) {
    const allowance = ctx.account
      ? ((await ctx.publicClient.readContract({ address: r.token, abi: erc20Abi, functionName: "allowance", args: [ctx.account, market] })) as bigint)
      : 0n;
    if (allowance < r.amount) {
      const ok = await send("Approve $QUDIT", (wc) => wc.writeContract({ address: r.token, abi: erc20Abi, functionName: "approve", args: [market, r.amount] }));
      if (!ok || ok.status !== "success") return;
    }
  }
  return send("Post job", (wc) =>
    wc.writeContract({
      address: market,
      abi: ABI.market,
      functionName: "postJob",
      args: [r.token, r.amount, args.specHash, args.uri, args.deadline],
      value: r.token === zeroAddress ? r.amount : 0n,
    }),
  );
}
