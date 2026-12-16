/** Bar chart of measurement outcomes. Shows the top `max` outcomes by count. */
export function Histogram({ counts, max = 16, exact }: { counts: Record<string, number>; max?: number; exact?: Record<string, number> }) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  const rows = Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max);
  const hidden = Object.keys(counts).length - rows.length;
  const top = rows[0]?.[1] ?? 1;
  return (
    <div className="space-y-1.5">
      {rows.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[auto_1fr_auto] items-center gap-3">
          <span className="font-mono text-xs text-fg">{k}</span>
          <div className="relative h-4 overflow-hidden rounded bg-panel-2">
            <div className="h-full rounded bg-gradient-to-r from-q/80 to-v/80" style={{ width: `${(v / top) * 100}%` }} />
            {exact?.[k] !== undefined && (
              <div className="absolute top-0 h-full w-px bg-fg/70" style={{ left: `${Math.min(100, ((exact[k] * total) / top) * 100)}%` }} title="exact probability" />
            )}
          </div>
          <span className="w-20 text-right font-mono text-xs text-mute">
            {v} · {((v / total) * 100).toFixed(1)}%
          </span>
        </div>
      ))}
      {hidden > 0 && <div className="pt-1 text-xs text-dim">+{hidden} more outcomes</div>}
    </div>
  );
}
