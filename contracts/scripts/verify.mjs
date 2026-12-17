// Publishes the exact solc standard-JSON input used for deployment to a Blockscout explorer,
// so anyone can match the on-chain bytecode against this repository.
//   node scripts/verify.mjs testnet           Blockscout API (testnet explorer)
//   node scripts/verify.mjs mainnet sourcify  Sourcify (full match), which Blockscout reads from
import solc from "solc";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXPLORERS = {
  testnet: { chainId: 46630, url: "https://explorer.testnet.chain.robinhood.com" },
  mainnet: { chainId: 4663, url: "https://robinhoodchain.blockscout.com" },
};
const net = EXPLORERS[process.argv[2]];
if (!net) throw new Error("usage: verify.mjs testnet|mainnet");
const deployment = JSON.parse(fs.readFileSync(path.join(root, "..", "shared", "deployments", `${net.chainId}.json`), "utf8"));

// Same sources and settings as scripts/compile.mjs, with every import inlined.
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : p.endsWith(".sol") ? [p] : [];
  });
}
const sources = {};
for (const file of walk(path.join(root, "contracts"))) sources[path.relative(root, file).split(path.sep).join("/")] = { content: fs.readFileSync(file, "utf8") };
const read = (p) => [root, path.join(root, "node_modules")].map((b) => path.join(b, p)).find(fs.existsSync);
const settings = { evmVersion: "cancun", viaIR: true, optimizer: { enabled: true, runs: 200 } };
const out = JSON.parse(
  solc.compile(JSON.stringify({ language: "Solidity", sources, settings: { ...settings, outputSelection: { "*": { "": ["ast"] } } } }), {
    import: (p) => (read(p) ? { contents: fs.readFileSync(read(p), "utf8") } : { error: `not found: ${p}` }),
  }),
);
for (const key of Object.keys(out.sources)) sources[key] ??= { content: fs.readFileSync(read(key), "utf8") };
const standardInput = JSON.stringify({ language: "Solidity", sources, settings: { ...settings, outputSelection: { "*": { "*": ["abi", "evm.bytecode", "evm.deployedBytecode", "metadata"] } } } });
const compilerVersion = "v" + solc.version().replace(/\.Emscripten.*$/, "");

// NAMES=DrandBeacon,QuantumRandomOracle limits the run to those contracts.
const only = process.env.NAMES ? new Set(process.env.NAMES.split(",")) : null;
const targets = [
  ["DrandBeacon", "contracts/random/DrandBeacon.sol"],
  ["QuantumRandomOracle", "contracts/random/QuantumRandomOracle.sol"],
  ["SLHDSAVerifier", "contracts/pq/SLHDSAVerifier.sol"],
  ["QuantumVaultFactory", "contracts/vault/QuantumVaultFactory.sol"],
  ["QuantumComputeMarket", "contracts/compute/QuantumComputeMarket.sol"],
  ["QuantumSwap", "contracts/swap/QuantumSwap.sol"],
  ["QuantumStream", "contracts/stream/QuantumStream.sol"],
  ["NodeRegistry", "contracts/network/NodeRegistry.sol"],
  ["QuditInterference", "contracts/nft/QuditInterference.sol"],
  ["QuditFaucet", "contracts/network/QuditFaucet.sol"],
].filter(([n]) => deployment[n] && (!only || only.has(n)));

if (process.argv[3] === "sourcify") {
  const SRC = "https://sourcify.dev/server";
  const pending = [];
  for (const [name, file] of targets) {
    const address = deployment[name];
    const res = await fetch(`${SRC}/v2/verify/${net.chainId}/${address}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stdJsonInput: JSON.parse(standardInput), compilerVersion: compilerVersion.slice(1), contractIdentifier: `${file}:${name}` }),
    });
    const body = await res.json();
    console.log(`${name.padEnd(22)} ${address} sourcify: HTTP ${res.status} ${JSON.stringify(body).slice(0, 160)}`);
    if (body.verificationId) pending.push([name, address, body.verificationId]);
  }
  let ok = true;
  for (const [name, address, id] of pending) {
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 4000));
      const job = await fetch(`${SRC}/v2/verify/${id}`).then((r) => r.json());
      if (!job.isJobCompleted) continue;
      const match = job.contract?.match ?? job.contract?.runtimeMatch;
      console.log(`${name.padEnd(22)} ${address} ${match ? "verified (" + match + ")" : "FAILED " + JSON.stringify(job.error ?? job).slice(0, 300)}`);
      ok &&= Boolean(match);
      break;
    }
  }
  process.exit(ok && pending.length === targets.length ? 0 : 1);
}

for (const [name] of targets) {
  const address = deployment[name];
  const existing = await fetch(`${net.url}/api/v2/smart-contracts/${address}`).then((r) => r.json()).catch(() => ({}));
  if (existing.is_verified) {
    console.log(`${name.padEnd(22)} ${address} already verified`);
    continue;
  }
  const form = new FormData();
  form.append("compiler_version", compilerVersion);
  form.append("contract_name", name);
  form.append("license_type", "mit");
  form.append("autodetect_constructor_args", "true");
  form.append("files[0]", new Blob([standardInput], { type: "application/json" }), "input.json");
  const res = await fetch(`${net.url}/api/v2/smart-contracts/${address}/verification/via/standard-input`, { method: "POST", body: form });
  console.log(`${name.padEnd(22)} ${address} submitted: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}

// Verification runs asynchronously on the explorer; poll for the result.
for (let i = 0; i < 20; i++) {
  await new Promise((r) => setTimeout(r, 6000));
  const states = await Promise.all(targets.map(([n]) => fetch(`${net.url}/api/v2/smart-contracts/${deployment[n]}`).then((r) => r.json()).catch(() => ({}))));
  if (states.every((s) => s.is_verified)) {
    for (const [n] of targets) console.log(`verified ${n}: ${net.url}/address/${deployment[n]}?tab=contract`);
    process.exit(0);
  }
}
console.error("not all contracts verified yet — check the explorer");
process.exit(1);
