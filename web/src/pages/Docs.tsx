import { Card, Code, PageHead } from "../components/ui";

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24">
      <h2 className="mb-3 text-xl font-semibold tracking-tight">{title}</h2>
      <div className="space-y-4 text-[15px] leading-relaxed text-mute">{children}</div>
    </section>
  );
}

export function Docs() {
  return (
    <div className="grid gap-10 lg:grid-cols-[200px_1fr]">
      <aside className="hidden lg:block">
        <nav className="sticky top-24 space-y-2 text-sm text-mute">
          {[
            ["overview", "Overview"],
            ["randomness", "Randomness oracle"],
            ["compute", "Compute market"],
            ["vault", "Quantum vault"],
            ["limits", "Limits & risks"],
          ].map(([id, t]) => (
            <a key={id} href={`#/docs`} onClick={(e) => (e.preventDefault(), document.getElementById(id)?.scrollIntoView())} className="block hover:text-fg">
              {t}
            </a>
          ))}
        </nav>
      </aside>
      <div className="space-y-14">
        <PageHead kicker="Docs" title="How Qudit works" />

        <Section id="overview" title="Overview">
          <p>
            Qudit is three contracts and one node. The contracts hold money and enforce rules; the node talks to quantum hardware. Nothing about the
            protocol depends on our servers: the web app is static, specs and results are stored on chain as data URIs, anyone can run a solver, and entropy providers are allowlisted by the oracle owner.
          </p>
          <Card>
            <ul className="space-y-2 text-sm">
              <li>
                <span className="text-fg">QuantumRandomOracle</span> — committed quantum entropy, one value per request, refunds and slashing on timeout.
              </li>
              <li>
                <span className="text-fg">QuantumComputeMarket</span> — escrowed jobs, bonded solvers, challenge window, arbiter for disputes.
              </li>
              <li>
                <span className="text-fg">QuantumVault / Factory</span> — smart accounts authorised only by Lamport one-time signatures.
              </li>
            </ul>
          </Card>
        </Section>

        <Section id="randomness" title="Randomness oracle">
          <p>
            A provider measures N random values (100 Hadamard-prepared qubits × many shots on an IBM QPU, or the Cisco Outshift QRNG as backup), builds a Merkle tree over
            them and calls <code className="text-fg">commitBatch(root, N, source, evidenceURI)</code> with a bond. Requests are assigned the next free
            slot at request time, so the value a request will get is fixed before anyone asks. On fulfilment the provider reveals the value and a Merkle
            proof; the final number is:
          </p>
          <Code>{`randomness = keccak256(abi.encode(entropy, userSeed, requestId, chainid, oracle))`}</Code>
          <p>
            Anyone can recheck this from public data — the Randomness page does it in your browser with the Verify button. If a provider doesn't reveal
            within the timeout, the requester calls <code className="text-fg">refundExpired</code> and receives the fee plus that slot's share of the
            provider's bond.
          </p>
          <p>
            Known limitation: because the next slot is fixed, a provider who also plays in your application could try to consume or skip slots by
            sending their own requests. Mix an unpredictable value into <code className="text-fg">userSeed</code> (for example, one committed by your
            users) for high-value draws.
          </p>
        </Section>

        <Section id="compute" title="Compute market">
          <p>A job is a JSON spec stored on chain as a data URI:</p>
          <Code>{`{ "v": 1, "qasm": "OPENQASM 3.0; ...", "shots": 1024, "backend": "qpu" }`}</Code>
          <p>
            Solvers claim a job by posting a bond (a share of the reward), run it, and submit a result with the measurement counts and the backend name
            plus hardware job id. After the challenge window anyone can finalise and the solver is paid. The requester can accept early or dispute; an
            arbiter then decides. A solver that misses the deadline loses its bond to the requester.
          </p>
        </Section>

        <Section id="vault" title="Quantum vault">
          <p>
            A Lamport key is 256 pairs of secret values; the public key is their hashes. To sign a 256-bit digest you reveal one secret per bit. Security
            reduces to keccak256 preimage resistance, which quantum computers only weaken to about 2^128 work (Grover). The cost is size: a signature
            plus the unrevealed public halves is 16 KB of calldata, which is affordable on an L2.
          </p>
          <p>
            Each key may sign exactly once. The vault stores only a hash of the current public key; every execution names the next key's hash and the
            contract rotates to it — even if the requested calls revert, so a revealed key is never accepted again. Keys are derived from a 32-byte seed
            that is generated and encrypted in your browser.
          </p>
          <Code>{`digest = keccak256(abi.encode(
  keccak256("QUDIT_QUANTUM_VAULT_V1"), chainid, vault, nonce,
  keccak256(abi.encode(calls)), nextPkHash))

vault.execute(calls, nextPkHash, sig[256], otherHalves[256])`}</Code>
        </Section>

        <Section id="limits" title="Limits & risks">
          <ul className="list-disc space-y-2 pl-5">
            <li>The contracts are unaudited. Use small amounts.</li>
            <li>The chain cannot prove that entropy or results came from quantum hardware. Batches and results carry a source tag and job evidence.</li>
            <li>Admin keys exist: the oracle owner allowlists providers and sets fees; the market has an arbiter who decides disputes between requester and solver. Neither can send escrowed funds to themselves.</li>
            <li>Losing the vault backup or its password means losing the funds. There is no recovery.</li>
            <li>Stock tokens are issued by a third party whose contracts can pause transfers and may block addresses.</li>
          </ul>
        </Section>
      </div>
    </div>
  );
}
