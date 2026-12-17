// Compiles every .sol file under contracts/ with solc-js (no native binaries needed)
// and writes artifacts/<ContractName>.json with { abi, bytecode, deployedBytecode }.
import solc from "solc";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "contracts");
const outDir = path.join(root, "artifacts");

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : p.endsWith(".sol") ? [p] : [];
  });
}

const sources = {};
for (const file of walk(srcDir)) {
  const key = path.relative(root, file).split(path.sep).join("/");
  sources[key] = { content: fs.readFileSync(file, "utf8") };
}

function findImports(importPath) {
  for (const base of [root, path.join(root, "node_modules")]) {
    const p = path.join(base, importPath);
    if (fs.existsSync(p)) return { contents: fs.readFileSync(p, "utf8") };
  }
  return { error: `File not found: ${importPath}` };
}

const input = {
  language: "Solidity",
  sources,
  settings: {
    evmVersion: "cancun",
    viaIR: true,
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
  },
};

console.log(`solc ${solc.version()} — compiling ${Object.keys(sources).length} files...`);
const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));

let failed = false;
for (const e of output.errors ?? []) {
  if (e.severity === "error") failed = true;
  console[e.severity === "error" ? "error" : "warn"](e.formattedMessage);
}
if (failed) process.exit(1);

fs.mkdirSync(outDir, { recursive: true });
let count = 0;
for (const [file, contracts] of Object.entries(output.contracts)) {
  if (!file.startsWith("contracts/")) continue;
  for (const [name, c] of Object.entries(contracts)) {
    const artifact = {
      contractName: name,
      sourceName: file,
      abi: c.abi,
      bytecode: "0x" + c.evm.bytecode.object,
      deployedBytecode: "0x" + c.evm.deployedBytecode.object,
    };
    fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(artifact, null, 2));
    count++;
    if (c.evm.deployedBytecode.object.length / 2 > 24576) console.warn(`WARNING: ${name} exceeds 24KB`);
  }
}
console.log(`wrote ${count} artifacts to artifacts/`);

// ABIs for the web app and the node (committed, small).
const abiDir = path.join(root, "..", "shared", "abi");
fs.mkdirSync(abiDir, { recursive: true });
for (const name of ["QuantumVault", "QuantumVaultFactory", "QuantumRandomOracle", "QuantumComputeMarket", "QuantumSwap", "QuantumStream", "NodeRegistry", "QuditInterference", "QuditFaucet", "SLHDSAVerifier", "DrandBeacon"]) {
  const a = JSON.parse(fs.readFileSync(path.join(outDir, `${name}.json`), "utf8"));
  fs.writeFileSync(path.join(abiDir, `${name}.json`), JSON.stringify(a.abi, null, 2));
}
console.log("wrote ABIs to shared/abi/");
