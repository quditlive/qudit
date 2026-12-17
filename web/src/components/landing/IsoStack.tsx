/**
 * Isometric stack for "Why Robinhood Chain": Qudit on top of Robinhood Chain on top of Ethereum.
 * Cells on the Qudit slab blink like measured qubits; packets fall through the layers to settlement.
 */
const CX = 170;
const A = 150; // half width of a slab
const B = 75; // half depth
const T = 14; // thickness
const LAYERS = [
  { y: 92, label: "Qudit", sub: "quantum layer · contracts", kind: "qudit" },
  { y: 222, label: "Robinhood Chain", sub: "Arbitrum L2 · ETH gas", kind: "rh" },
  { y: 352, label: "Ethereum", sub: "settlement · blob data", kind: "eth" },
] as const;

const pts = (p: [number, number][]) => p.map(([x, y]) => `${x},${y}`).join(" ");

function Slab({ y, kind }: { y: number; kind: (typeof LAYERS)[number]["kind"] }) {
  const top = pts([
    [CX, y - B],
    [CX + A, y],
    [CX, y + B],
    [CX - A, y],
  ]);
  const left = pts([
    [CX - A, y],
    [CX, y + B],
    [CX, y + B + T],
    [CX - A, y + T],
  ]);
  const right = pts([
    [CX + A, y],
    [CX, y + B],
    [CX, y + B + T],
    [CX + A, y + T],
  ]);
  const fill =
    kind === "qudit"
      ? { top: "var(--color-v-deep)", left: "#3f2fc0", right: "#33269e", stroke: "#2a1f86" }
      : kind === "rh"
        ? { top: "#ffffff", left: "var(--color-paper-2)", right: "#d4d8e2", stroke: "var(--color-paper-line)" }
        : { top: "transparent", left: "transparent", right: "transparent", stroke: "#b5bbc9" };
  const dash = kind === "eth" ? "4 4" : undefined;
  return (
    <g strokeLinejoin="round">
      <polygon points={left} fill={fill.left} stroke={fill.stroke} strokeDasharray={dash} />
      <polygon points={right} fill={fill.right} stroke={fill.stroke} strokeDasharray={dash} />
      <polygon points={top} fill={fill.top} stroke={fill.stroke} strokeDasharray={dash} />
      {kind === "qudit" &&
        Array.from({ length: 16 }, (_, k) => {
          const i = k % 4;
          const j = Math.floor(k / 4);
          // walk from the top corner along both top edges
          const u = (i + 0.5) / 4;
          const v = (j + 0.5) / 4;
          const x = CX + u * A - v * A;
          const yy = y - B + u * B + v * B;
          const s = 0.32;
          return (
            <polygon
              key={k}
              className="iso-cell"
              style={{ animationDelay: `${((k * 7) % 16) * 0.23}s` }}
              points={pts([
                [x, yy - (B / 4) * s * 2],
                [x + (A / 4) * s * 2, yy],
                [x, yy + (B / 4) * s * 2],
                [x - (A / 4) * s * 2, yy],
              ])}
              fill={k % 3 ? "var(--color-q)" : "#ffffff"}
            />
          );
        })}
    </g>
  );
}

export function IsoStack() {
  return (
    <div className="relative">
      <style>{`
        @keyframes iso-blink { 0%, 100% { opacity: .15 } 45%, 60% { opacity: .95 } }
        .iso-cell { animation: iso-blink 3.6s ease-in-out infinite; }
        @keyframes iso-fall { 0% { transform: translateY(0); opacity: 0 } 12% { opacity: 1 } 88% { opacity: 1 } 100% { transform: translateY(185px); opacity: 0 } }
        .iso-packet { animation: iso-fall 4.2s cubic-bezier(.5,0,.5,1) infinite; }
        @media (prefers-reduced-motion: reduce) { .iso-cell, .iso-packet { animation: none; opacity: .7 } }
      `}</style>
      <svg viewBox="0 0 560 460" className="w-full" role="img" aria-label="Qudit runs as contracts on Robinhood Chain, which settles on Ethereum">
        {/* vertical guide through the stack */}
        <line x1={CX} y1={92 + B + T} x2={CX} y2={352 - B} stroke="var(--color-paper-line)" strokeDasharray="2 5" />
        {[...LAYERS].reverse().map((l) => (
          <Slab key={l.kind} y={l.y} kind={l.kind} />
        ))}
        {[0, 1.4, 2.8].map((d) => (
          <rect key={d} className="iso-packet" style={{ animationDelay: `${d}s` }} x={CX - 4} y={92 + B} width="8" height="8" rx="1.5" fill="var(--color-v-deep)" />
        ))}
        {LAYERS.map((l) => (
          <g key={l.label} fontFamily="var(--font-mono)">
            <line x1={CX + A + 12} y1={l.y} x2={CX + A + 40} y2={l.y} stroke="var(--color-paper-line)" />
            <text x={CX + A + 48} y={l.y - 2} fontSize="12" letterSpacing="1.5" fill="var(--color-graphite)">
              {l.label.toUpperCase()}
            </text>
            <text x={CX + A + 48} y={l.y + 15} fontSize="11" fill="var(--color-slate)">
              {l.sub}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
