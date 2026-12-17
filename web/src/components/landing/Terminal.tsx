import { useEffect, useRef, useState } from "react";
import type { Line } from "../../lib/landing";

const TYPE_MS = 14;
const LINE_MS = 70;
const HOLD_MS = 9000;

/**
 * Plays a script like a shell session: commands are typed, output lines follow. Replays while visible.
 * `lines` undefined = still reading the chain. A new script (fresh read) starts on the next replay.
 */
export function Terminal({ title, lines, onReplay }: { title: string; lines?: Line[]; onReplay?(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [shown, setShown] = useState(0); // fully shown lines
  const [chars, setChars] = useState(0); // typed chars of the line being typed
  const script = useRef<Line[] | undefined>(lines);
  const reduce = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // A different script (other tab or fresh data) restarts the session.
  useEffect(() => {
    script.current = lines;
    setShown(reduce && lines ? lines.length : 0);
    setChars(0);
  }, [lines, reduce]);

  useEffect(() => {
    const L = script.current;
    if (!L || !visible || reduce) return;
    if (shown >= L.length) {
      const t = setTimeout(() => (onReplay ? onReplay() : (setShown(0), setChars(0))), HOLD_MS);
      return () => clearTimeout(t);
    }
    const line = L[shown];
    if (line.k === "cmd" && chars < line.t.length) {
      const t = setTimeout(() => setChars((c) => Math.min(line.t.length, c + 2)), TYPE_MS);
      return () => clearTimeout(t);
    }
    const t = setTimeout(
      () => {
        setShown((s) => s + 1);
        setChars(0);
      },
      line.k === "cmd" ? 260 : LINE_MS,
    );
    return () => clearTimeout(t);
  }, [shown, chars, visible, reduce, onReplay, lines]);

  // Keep the newest line in view inside the terminal only.
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const b = body.current;
    if (b) b.scrollTop = b.scrollHeight;
  }, [shown, chars]);

  const L = lines ?? [];
  const typing = L[shown];
  return (
    <div ref={box} className="overflow-hidden rounded-xl border border-line-2 bg-[#05060a] shadow-2xl shadow-black/40">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        {/* the three rings of the Qudit logo */}
        <span className="h-2.5 w-2.5 rounded-full bg-q" />
        <span className="h-2.5 w-2.5 rounded-full bg-[#93c6f1]" />
        <span className="h-2.5 w-2.5 rounded-full bg-v" />
        <span className="ml-3 truncate font-mono text-[11px] text-dim">{title}</span>
      </div>
      <div ref={body} className="no-scrollbar h-[22rem] overflow-y-auto px-4 py-3 font-mono text-[12px] leading-[1.7] sm:text-[12.5px]">
        {!lines ? (
          <div className="text-dim">
            <span className="text-q">$</span> reading the chain<span className="caret">▍</span>
          </div>
        ) : (
          <>
            {L.slice(0, shown).map((l, i) => (
              <Row key={i} l={l} />
            ))}
            {typing && typing.k === "cmd" && (
              <div className="whitespace-pre-wrap break-all text-fg">
                <span className="select-none text-q">$ </span>
                {typing.t.slice(0, chars)}
                <span className="caret text-q">▍</span>
              </div>
            )}
            {!typing && (
              <div>
                <span className="select-none text-q">$ </span>
                <span className="caret text-q">▍</span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Row({ l }: { l: Line }) {
  if (l.k === "cmd")
    return (
      <div className="whitespace-pre-wrap break-all text-fg">
        <span className="select-none text-q">$ </span>
        {l.t}
      </div>
    );
  const tone = l.k === "note" ? "text-dim" : l.k === "err" ? "text-bad" : l.k === "ok" ? "text-q" : "text-mute";
  return <div className={`whitespace-pre-wrap break-all ${tone}`}>{l.t}</div>;
}
