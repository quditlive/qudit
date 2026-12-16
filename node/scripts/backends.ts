// Writes a public snapshot of IBM Quantum backends (status, queue, median calibration) as JSON.
// Run by .github/workflows/backends.yml every 30 minutes; the web app's backend catalog reads it.
//
//   node --env-file=.env --experimental-strip-types scripts/backends.ts out/backends.json
import fs from "node:fs";
import path from "node:path";
import { IbmClient, type BackendReport } from "../src/ibm/client.ts";

const out = process.argv[2] ?? "backends.json";
const apiKey = process.env.IBM_API_KEY;
const instanceCrn = process.env.IBM_INSTANCE_CRN;
if (!apiKey || !instanceCrn) throw new Error("IBM_API_KEY and IBM_INSTANCE_CRN are required");

const ibm = new IbmClient({ apiKey, instanceCrn });
const names = await ibm.listBackends();
const backends: BackendReport[] = [];
for (const name of names) {
  try {
    backends.push(await ibm.report(name));
  } catch (e: any) {
    console.error(`skip ${name}: ${e.message.slice(0, 120)}`);
  }
}
backends.sort((a, b) => Number(b.online) - Number(a.online) || a.queue - b.queue);
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ source: "IBM Quantum Platform (Qiskit Runtime REST API)", plan: "open", updatedAt: new Date().toISOString(), backends }, null, 2) + "\n");
console.log(`wrote ${backends.length} backends to ${out}`);
for (const b of backends) console.log(`  ${b.name.padEnd(14)} ${b.qubits}q ${b.status} queue=${b.queue} ro=${b.medianReadoutError} cz=${b.medianCzError}`);
