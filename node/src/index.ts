import { formatEther } from "viem";
import { loadConfig } from "./config.ts";
import { Provider } from "./provider.ts";
import { Solver } from "./solver.ts";
import { Registrar } from "./registry.ts";

const cfg = loadConfig();
const bal = await cfg.pub.getBalance({ address: cfg.account.address });
console.log(`Qudit node ${cfg.account.address} on ${cfg.net.name} — ${formatEther(bal)} ETH — roles: ${[...cfg.roles].join(", ")}`);

const loops: { name: string; tick: () => Promise<void> }[] = [];
if (cfg.roles.has("provider")) {
  const p = new Provider(cfg);
  await p.init();
  loops.push({ name: "provider", tick: () => p.tick() });
}
if (cfg.roles.has("solver")) {
  const s = new Solver(cfg);
  loops.push({ name: "solver", tick: () => s.tick() });
}

const registrar = new Registrar(cfg);
if (registrar.enabled && process.env.REGISTRY !== "off") loops.push({ name: "registry", tick: () => registrar.tick() });

let stopping = false;
process.on("SIGINT", () => {
  console.log("stopping after this round…");
  stopping = true;
});

while (!stopping) {
  for (const l of loops) {
    try {
      await l.tick();
    } catch (e: any) {
      console.error(`[${l.name}] ${e.shortMessage ?? e.message}`);
    }
  }
  await new Promise((r) => setTimeout(r, cfg.pollMs));
}
