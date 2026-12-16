// Small statevector quantum simulator + OpenQASM (2/3 subset) parser.
// Used by the web app to preview circuits and by the node as the "simulator" backend.
// Practical limit: ~20 qubits (2^n complex amplitudes in Float64Arrays).

export type Gate = { name: string; qubits: number[]; params: number[] };
export type Circuit = { numQubits: number; gates: Gate[]; measured: number[] };
export type Counts = Record<string, number>;

const ONE_QUBIT = new Set(["h", "x", "y", "z", "s", "sdg", "t", "tdg", "sx", "rx", "ry", "rz", "p", "u", "id"]);
const TWO_QUBIT = new Set(["cx", "cnot", "cz", "swap", "cp", "crz"]);
const THREE_QUBIT = new Set(["ccx"]);

function evalParam(expr: string): number {
  const cleaned = expr.replace(/\s+/g, "").replace(/pi/g, `(${Math.PI})`);
  if (!/^[0-9+\-*/().e]+$/i.test(cleaned)) throw new Error(`unsupported parameter: ${expr}`);
  // Only arithmetic characters reach here, so Function is safe to use as a calculator.
  return Function(`"use strict"; return (${cleaned});`)() as number;
}

/** Parse a subset of OpenQASM 2.0 / 3.0: one quantum register, standard gates, measure. */
export function parseQasm(src: string): Circuit {
  const lines = src
    .replace(/\/\/.*$/gm, "")
    .split(";")
    .map((l) => l.trim())
    .filter(Boolean);
  let numQubits = 0;
  let reg = "q";
  const gates: Gate[] = [];
  const measured = new Set<number>();

  const qubitRef = (ref: string): number[] => {
    const m = ref.trim().match(/^([A-Za-z_]\w*)(?:\[(\d+)\])?$/);
    if (!m) throw new Error(`bad qubit reference: ${ref}`);
    if (m[1] !== reg) throw new Error(`unknown register ${m[1]}`);
    if (m[2] === undefined) return Array.from({ length: numQubits }, (_, i) => i);
    const i = Number(m[2]);
    if (i >= numQubits) throw new Error(`qubit ${i} out of range`);
    return [i];
  };

  for (const line of lines) {
    if (/^OPENQASM/i.test(line) || /^include/.test(line) || /^(bit|creg)\b/.test(line) || /^barrier\b/.test(line)) continue;
    let m = line.match(/^qubit\[(\d+)\]\s+([A-Za-z_]\w*)$/) ?? line.match(/^qreg\s+([A-Za-z_]\w*)\[(\d+)\]$/);
    if (m) {
      if (numQubits) throw new Error("only one quantum register is supported");
      if (line.startsWith("qubit")) [numQubits, reg] = [Number(m[1]), m[2]];
      else [reg, numQubits] = [m[1], Number(m[2])];
      if (numQubits < 1 || numQubits > 20) throw new Error("1 to 20 qubits supported");
      continue;
    }
    // measure: "measure q -> c", "measure q[0] -> c[0]", "c = measure q", "c[0] = measure q[0]"
    m = line.match(/^measure\s+(.+?)\s*->/) ?? line.match(/=\s*measure\s+(.+)$/);
    if (m) {
      for (const q of qubitRef(m[1])) measured.add(q);
      continue;
    }
    m = line.match(/^([a-z]+)\s*(?:\(([^)]*)\))?\s+(.+)$/i);
    if (!m) throw new Error(`cannot parse: ${line}`);
    const name = m[1].toLowerCase();
    const params = m[2] ? m[2].split(",").map(evalParam) : [];
    const refs = m[3].split(",").map((r) => r.trim());
    if (ONE_QUBIT.has(name)) {
      // single-qubit gates broadcast over whole registers ("h q")
      for (const ref of refs) for (const q of qubitRef(ref)) gates.push({ name, qubits: [q], params });
    } else if (TWO_QUBIT.has(name) || THREE_QUBIT.has(name)) {
      const qs = refs.map((r) => {
        const x = qubitRef(r);
        if (x.length !== 1) throw new Error(`${name} needs single qubits`);
        return x[0];
      });
      const want = THREE_QUBIT.has(name) ? 3 : 2;
      if (qs.length !== want || new Set(qs).size !== want) throw new Error(`${name} needs ${want} distinct qubits`);
      gates.push({ name: name === "cnot" ? "cx" : name, qubits: qs, params });
    } else {
      throw new Error(`unsupported gate: ${name}`);
    }
  }
  if (!numQubits) throw new Error("no qubit register declared");
  const meas = measured.size ? [...measured].sort((a, b) => a - b) : Array.from({ length: numQubits }, (_, i) => i);
  return { numQubits, gates, measured: meas };
}

type M2 = [number, number, number, number, number, number, number, number]; // [a,b;c,d] as re/im pairs

function matrixOf(g: Gate): M2 {
  const [t = 0, p2 = 0, l = 0] = g.params;
  const r = Math.SQRT1_2;
  const c = (a: number) => Math.cos(a);
  const s = (a: number) => Math.sin(a);
  switch (g.name) {
    case "id": return [1, 0, 0, 0, 0, 0, 1, 0];
    case "h": return [r, 0, r, 0, r, 0, -r, 0];
    case "x": return [0, 0, 1, 0, 1, 0, 0, 0];
    case "y": return [0, 0, 0, -1, 0, 1, 0, 0];
    case "z": return [1, 0, 0, 0, 0, 0, -1, 0];
    case "s": return [1, 0, 0, 0, 0, 0, 0, 1];
    case "sdg": return [1, 0, 0, 0, 0, 0, 0, -1];
    case "t": return [1, 0, 0, 0, 0, 0, r, r];
    case "tdg": return [1, 0, 0, 0, 0, 0, r, -r];
    case "sx": return [0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5];
    case "rx": return [c(t / 2), 0, 0, -s(t / 2), 0, -s(t / 2), c(t / 2), 0];
    case "ry": return [c(t / 2), 0, -s(t / 2), 0, s(t / 2), 0, c(t / 2), 0];
    case "rz": return [c(t / 2), -s(t / 2), 0, 0, 0, 0, c(t / 2), s(t / 2)];
    case "p": return [1, 0, 0, 0, 0, 0, c(t), s(t)];
    case "u":
      return [c(t / 2), 0, -c(l) * s(t / 2), -s(l) * s(t / 2), c(p2) * s(t / 2), s(p2) * s(t / 2), c(p2 + l) * c(t / 2), s(p2 + l) * c(t / 2)];
    default:
      throw new Error(`no matrix for ${g.name}`);
  }
}

export class StateVector {
  readonly n: number;
  re: Float64Array;
  im: Float64Array;

  constructor(n: number) {
    this.n = n;
    this.re = new Float64Array(1 << n);
    this.im = new Float64Array(1 << n);
    this.re[0] = 1;
  }

  private apply1(q: number, m: M2, control = -1) {
    const [ar, ai, br, bi, cr, ci, dr, di] = m;
    const bit = 1 << q;
    const cbit = control >= 0 ? 1 << control : 0;
    for (let i = 0; i < this.re.length; i++) {
      if (i & bit || (cbit && !(i & cbit))) continue;
      const j = i | bit;
      const xr = this.re[i], xi = this.im[i], yr = this.re[j], yi = this.im[j];
      this.re[i] = ar * xr - ai * xi + br * yr - bi * yi;
      this.im[i] = ar * xi + ai * xr + br * yi + bi * yr;
      this.re[j] = cr * xr - ci * xi + dr * yr - di * yi;
      this.im[j] = cr * xi + ci * xr + dr * yi + di * yr;
    }
  }

  apply(g: Gate) {
    const [a, b, c] = g.qubits;
    switch (g.name) {
      case "cx": return this.apply1(b, matrixOf({ name: "x", qubits: [], params: [] }), a);
      case "cz": return this.apply1(b, matrixOf({ name: "z", qubits: [], params: [] }), a);
      case "cp": return this.apply1(b, matrixOf({ name: "p", qubits: [], params: g.params }), a);
      case "crz": return this.apply1(b, matrixOf({ name: "rz", qubits: [], params: g.params }), a);
      case "swap": {
        const ba = 1 << a, bb = 1 << b;
        for (let i = 0; i < this.re.length; i++) {
          if (i & ba && !(i & bb)) {
            const j = (i & ~ba) | bb;
            [this.re[i], this.re[j]] = [this.re[j], this.re[i]];
            [this.im[i], this.im[j]] = [this.im[j], this.im[i]];
          }
        }
        return;
      }
      case "ccx": {
        const ba = 1 << a, bb = 1 << b, bc = 1 << c;
        for (let i = 0; i < this.re.length; i++) {
          if (i & ba && i & bb && !(i & bc)) {
            const j = i | bc;
            [this.re[i], this.re[j]] = [this.re[j], this.re[i]];
            [this.im[i], this.im[j]] = [this.im[j], this.im[i]];
          }
        }
        return;
      }
      default:
        return this.apply1(a, matrixOf(g));
    }
  }

  probabilities(): Float64Array {
    const p = new Float64Array(this.re.length);
    for (let i = 0; i < p.length; i++) p[i] = this.re[i] ** 2 + this.im[i] ** 2;
    return p;
  }
}

/** Bitstring for basis state `i` over measured qubits, highest qubit first (Qiskit convention). */
function bitstring(i: number, measured: number[]): string {
  let s = "";
  for (let k = measured.length - 1; k >= 0; k--) s += (i >> measured[k]) & 1 ? "1" : "0";
  return s;
}

/** Exact outcome distribution over the measured qubits. */
export function distribution(c: Circuit): Record<string, number> {
  const sv = new StateVector(c.numQubits);
  for (const g of c.gates) sv.apply(g);
  const p = sv.probabilities();
  const out: Record<string, number> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i] < 1e-12) continue;
    const k = bitstring(i, c.measured);
    out[k] = (out[k] ?? 0) + p[i];
  }
  return out;
}

/** Sample `shots` measurements. `rand` must return uniform floats in [0,1). */
export function sample(c: Circuit, shots: number, rand: () => number = Math.random): Counts {
  const dist = Object.entries(distribution(c));
  const cdf: number[] = [];
  let acc = 0;
  for (const [, p] of dist) cdf.push((acc += p));
  const counts: Counts = {};
  for (let s = 0; s < shots; s++) {
    const r = rand() * acc;
    let lo = 0, hi = cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    const k = dist[lo][0];
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

/** Canonical OpenQASM 3 text for a circuit (used for spec hashing and to send to hardware). */
export function toQasm3(c: Circuit): string {
  const lines = ["OPENQASM 3.0;", 'include "stdgates.inc";', `qubit[${c.numQubits}] q;`, `bit[${c.measured.length}] c;`];
  for (const g of c.gates) {
    const params = g.params.length ? `(${g.params.join(", ")})` : "";
    lines.push(`${g.name}${params} ${g.qubits.map((q) => `q[${q}]`).join(", ")};`);
  }
  c.measured.forEach((q, i) => lines.push(`c[${i}] = measure q[${q}];`));
  return lines.join("\n") + "\n";
}

export const PRESETS: Record<string, { title: string; desc: string; qasm: string }> = {
  bell: {
    title: "Bell pair",
    desc: "Two entangled qubits: only 00 and 11 ever appear.",
    qasm: `OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;\n`,
  },
  ghz: {
    title: "GHZ (5 qubits)",
    desc: "Five-way entanglement: all zeros or all ones.",
    qasm: `OPENQASM 3.0;\nqubit[5] q;\nbit[5] c;\nh q[0];\ncx q[0], q[1];\ncx q[1], q[2];\ncx q[2], q[3];\ncx q[3], q[4];\nc = measure q;\n`,
  },
  qrng: {
    title: "Quantum random bits (8 qubits)",
    desc: "Hadamard on every qubit: each shot is 8 unbiased random bits. This is what the randomness oracle runs on hardware.",
    qasm: `OPENQASM 3.0;\nqubit[8] q;\nbit[8] c;\nh q;\nc = measure q;\n`,
  },
  grover: {
    title: "Grover search (3 qubits, target 101)",
    desc: "Amplitude amplification finds the marked item with high probability after 2 iterations.",
    qasm: `OPENQASM 3.0;\nqubit[3] q;\nbit[3] c;\nh q;\n// oracle marks |101>\nx q[1];\nh q[2];\nccx q[0], q[1], q[2];\nh q[2];\nx q[1];\n// diffuser\nh q;\nx q;\nh q[2];\nccx q[0], q[1], q[2];\nh q[2];\nx q;\nh q;\n// second iteration\nx q[1];\nh q[2];\nccx q[0], q[1], q[2];\nh q[2];\nx q[1];\nh q;\nx q;\nh q[2];\nccx q[0], q[1], q[2];\nh q[2];\nx q;\nh q;\nc = measure q;\n`,
  },
  bv: {
    title: "Bernstein–Vazirani (secret 1011)",
    desc: "Recovers a hidden 4-bit string with one query to the oracle; a classical algorithm needs four. Qubits 0–3 read 1011, qubit 4 is the ancilla.",
    qasm: `OPENQASM 3.0;\nqubit[5] q;\nbit[5] c;\n// ancilla in |->\nx q[4];\nh q;\n// oracle f(x) = s·x with s = 1011 (bits 0, 1, 3)\ncx q[0], q[4];\ncx q[1], q[4];\ncx q[3], q[4];\nh q[0];\nh q[1];\nh q[2];\nh q[3];\nh q[4];\nc = measure q;\n`,
  },
  dj: {
    title: "Deutsch–Jozsa (balanced oracle)",
    desc: "Decides constant vs balanced in one query. A balanced oracle never returns 000 on the input register; here it always reads 111.",
    qasm: `OPENQASM 3.0;\nqubit[4] q;\nbit[4] c;\nx q[3];\nh q;\n// balanced oracle: f(x) = x0 xor x1 xor x2\ncx q[0], q[3];\ncx q[1], q[3];\ncx q[2], q[3];\nh q[0];\nh q[1];\nh q[2];\nh q[3];\nc = measure q;\n`,
  },
  qpe: {
    title: "Phase estimation (T gate, 3 bits)",
    desc: "Estimates the eigenphase 1/8 of the T gate with three counting qubits and an inverse QFT. Counting qubits read 001; qubit 3 is the eigenstate |1>.",
    qasm: `OPENQASM 3.0;\nqubit[4] q;\nbit[4] c;\nx q[3];\nh q[0];\nh q[1];\nh q[2];\n// controlled-U^(2^k), U = T = phase(pi/4)\ncp(pi/4) q[0], q[3];\ncp(pi/2) q[1], q[3];\ncp(pi) q[2], q[3];\n// inverse QFT on q[0..2]\nswap q[0], q[2];\nh q[0];\ncp(-pi/2) q[0], q[1];\nh q[1];\ncp(-pi/4) q[0], q[2];\ncp(-pi/2) q[1], q[2];\nh q[2];\nc = measure q;\n`,
  },
};
