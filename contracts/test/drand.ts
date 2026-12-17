// Real drand "evmnet" rounds (League of Entropy), fetched from api.drand.sh, and a helper to deploy DrandBeacon.
import type { Hex } from "viem";
import { Chain, artifact, OWNER } from "./evm.ts";

export const Beacon = artifact("DrandBeacon");

export const EVMNET = {
  publicKey:
    "0x07e1d1d335df83fa98462005690372c643340060d205306a9aa8106b6bd0b3820557ec32c2ad488e4d4f6008f89a346f18492092ccc0d594610de2732c8b808f0095685ae3a85ba243747b1b2f426049010f6b73a0cf1d389351d5aaaa1047f6297d3a4f9749b33eb2d904c9d9ebf17224150ddd7abd7567a9bec6c74480ee0b" as Hex,
  genesisTime: 1727521075n,
  period: 3n,
};

export const ROUNDS: Record<string, { sig: Hex; randomness?: Hex; hx?: Hex; hy?: Hex }> = {
  "1": { sig: "0x11f812d738a36b2210dc88c2d635ad8039588205f42445d6de09e6530165c3462a23aca348c84badcf8df5321ac24577b7963d5b0d780bc4626baedb45cde373" },
  "1000000": {
    sig: "0x139a803860ff6d842b822b8b37eaeccc4e278dd44440535a976530a1a503e85e11d84b824f18e608a85e627e6b1b08322060cbcf7eca1ea78489252907e8473a",
    hx: "0x29af84618ff2f541e278a529d0170c9607d6e8e51c26fd4dcc35941d0ebf993f",
    hy: "0x163ce8330a7add48b6248f09e445405766fdb69e7f20006c109acb95e02230a2",
  },
  "9337227": {
    sig: "0x01d65d6128f4b2df3d08de85543d8efe06b0281d0770246ae3672e8ddd3efda0269373123458f0b5c0073eeed1c816a06809e127421513e34ee07df6987910b3",
    randomness: "0xa1e645cd6193837f626716851f5c42ad4bf63ad75193b2cae40f88c08c8f3bd8",
    hx: "0x1626082c3dd0751bdaaf8c3e709b5dd7cdedf45d4e81a5aa3e270f1e78924b32",
    hy: "0x2bf29ab3af54dfe3c053ad4efa93db05d3586368463e9d7334c7ba61f6f4e955",
  },
};

export async function deployBeacon(chain: Chain) {
  return chain.deploy(Beacon, [EVMNET.publicKey, EVMNET.genesisTime, EVMNET.period], OWNER);
}
