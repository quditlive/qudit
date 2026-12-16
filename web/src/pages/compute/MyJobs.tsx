// Usage dashboard for the connected account: jobs requested and solved, spend and earnings.
import { useCallback, useMemo } from "react";
import { zeroAddress } from "viem";
import { Card, NotDeployed, Stat, TxNote } from "../../components/ui";
import { ABI, JOB_STATUS } from "../../lib/contracts";
import { useWallet } from "../../lib/wallet";
import { eth } from "../../lib/format";
import { JobList, useJobs, useSend, type JobRow } from "./jobs";

export function MyJobs() {
  const { deployment, account, connect } = useWallet();
  const me = account?.toLowerCase();
  const filter = useCallback((j: JobRow) => !!me && (j.requester.toLowerCase() === me || j.solver.toLowerCase() === me), [me]);
  const { jobs, window: w, reload } = useJobs({ limit: 100, filter });
  const { tx, send } = useSend(reload);

  const s = useMemo(() => {
    let spent = 0n, earned = 0n, requested = 0, solved = 0, open = 0;
    for (const j of jobs) {
      const st = JOB_STATUS[j.status];
      if (j.token !== zeroAddress) continue;
      if (j.requester.toLowerCase() === me) {
        requested++;
        if (st === "Completed") spent += j.reward;
        if (st === "Open" || st === "Claimed" || st === "Submitted" || st === "Disputed") open++;
      }
      if (j.solver.toLowerCase() === me) {
        solved++;
        if (st === "Completed") earned += j.reward;
      }
    }
    return { spent, earned, requested, solved, open };
  }, [jobs, me]);

  if (!deployment) return <NotDeployed />;
  if (!account)
    return (
      <Card>
        <p className="text-sm text-mute">
          Connect a wallet to see the jobs you posted or solved.{" "}
          <button className="text-q underline" onClick={() => connect()}>
            Connect
          </button>
        </p>
      </Card>
    );

  const act = (fn: string, id: bigint) =>
    send(`${fn} #${id}`, (wc) => wc.writeContract({ address: deployment.QuantumComputeMarket, abi: ABI.market, functionName: fn, args: [id] }));

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Jobs posted" value={s.requested} />
        <Stat label="In flight" value={s.open} />
        <Stat label="Spent (ETH)" value={eth(s.spent)} sub="completed jobs, gross" />
        <Stat label="Jobs solved" value={s.solved} />
        <Stat label="Earned (ETH)" value={eth(s.earned)} sub="reward before fees" />
      </div>
      <TxNote tx={tx} />
      <JobList jobs={jobs} window={w} onAct={act} empty="No jobs for this account in the latest 100." />
    </div>
  );
}
