import { useEffect, useRef } from "react";

/** Two-source interference pattern, drawn as animated contour lines. */
export function Waves({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext("2d")!;
    let raf = 0;
    let t = 0;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = () => {
      const w = (cv.width = cv.clientWidth * devicePixelRatio);
      const h = (cv.height = cv.clientHeight * devicePixelRatio);
      ctx.clearRect(0, 0, w, h);
      const sources = [
        [w * 0.35, h * 0.55],
        [w * 0.65, h * 0.55],
      ];
      const step = 6 * devicePixelRatio;
      for (let y = 0; y < h; y += step) {
        for (let x = 0; x < w; x += step) {
          let amp = 0;
          for (const [sx, sy] of sources) {
            const d = Math.hypot(x - sx, y - sy) / (18 * devicePixelRatio);
            amp += Math.cos(d - t);
          }
          const v = Math.abs(amp) / 2; // 0..1, constructive = 1
          if (v < 0.75) continue;
          const a = (v - 0.75) * 4 * 0.55;
          ctx.fillStyle = x / w < 0.5 ? `rgba(124,240,226,${a})` : `rgba(169,155,255,${a})`;
          ctx.fillRect(x, y, 1.6 * devicePixelRatio, 1.6 * devicePixelRatio);
        }
      }
      t += 0.035;
      if (!reduce) raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} className={className} aria-hidden />;
}
