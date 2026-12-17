// Merkle tree over committed entropy values, compatible with OpenZeppelin MerkleProof
// (sorted-pair keccak256) and with QuantumRandomOracle's leaf format:
//   leaf = keccak256(bytes.concat(keccak256(abi.encode(uint256 slot, bytes32 entropy))))
import { concat, encodeAbiParameters, keccak256, type Hex } from "viem";

export function leafOf(slot: number, entropy: Hex): Hex {
  return keccak256(keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "bytes32" }], [BigInt(slot), entropy])));
}

function hashPair(a: Hex, b: Hex): Hex {
  return BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a]));
}

export class EntropyTree {
  readonly layers: Hex[][];
  readonly entropy: Hex[];

  constructor(entropy: Hex[]) {
    this.entropy = entropy;
    if (entropy.length === 0) throw new Error("empty batch");
    let layer = entropy.map((e, i) => leafOf(i, e));
    this.layers = [layer];
    while (layer.length > 1) {
      const next: Hex[] = [];
      for (let i = 0; i < layer.length; i += 2) next.push(i + 1 < layer.length ? hashPair(layer[i], layer[i + 1]) : layer[i]);
      this.layers.push(next);
      layer = next;
    }
  }

  get root(): Hex {
    return this.layers[this.layers.length - 1][0];
  }

  proof(slot: number): Hex[] {
    const proof: Hex[] = [];
    let idx = slot;
    for (let l = 0; l < this.layers.length - 1; l++) {
      const layer = this.layers[l];
      const sib = idx ^ 1;
      if (sib < layer.length) proof.push(layer[sib]);
      idx >>= 1;
    }
    return proof;
  }

  /** Serialisable form a provider keeps until every slot is revealed. */
  toJSON() {
    return { root: this.root, entropy: this.entropy };
  }
}

/** Same as OpenZeppelin MerkleProof.processProof (sorted pairs). */
export function processProof(leaf: Hex, proof: readonly Hex[]): Hex {
  let h = leaf;
  for (const p of proof) h = hashPair(h, p);
  return h;
}

/**
 * Final randomness exactly as QuantumRandomOracle (v2) computes it:
 * keccak256(abi.encode(beaconValue, entropies[], userSeed, requestId, chainId, oracle)), 0 mapped to 1.
 * `entropies` are the revealed values in draw order; `beaconValue` is sha256 of the drand signature.
 */
export function finalRandomness(beaconValue: Hex, entropies: Hex[], userSeed: Hex, requestId: bigint, chainId: bigint, oracle: `0x${string}`): bigint {
  const r = BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32[]" }, { type: "bytes32" }, { type: "uint256" }, { type: "uint256" }, { type: "address" }],
        [beaconValue, entropies, userSeed, requestId, chainId, oracle],
      ),
    ),
  );
  return r === 0n ? 1n : r;
}
