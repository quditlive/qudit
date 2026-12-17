import { useEffect, useRef } from "react";

/**
 * Hero backdrop: a field of isometric qudit cells. Two wave sources drift across the field; where their
 * amplitudes add up a cell is "measured" and lights in the brand colours (cyan for in-phase, violet for
 * out-of-phase) and lifts slightly. The centre is kept quiet so the headline stays readable.
 */
export function QuditField({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext("2d")!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let running = true;
    let t = 0;
    const io = new IntersectionObserver(([e]) => {
      running = e.isIntersecting;
      cancelAnimationFrame(raf);
      if (running && !reduce) raf = requestAnimationFrame(frame);
    });
    io.observe(cv);

    function cell(x: number, y: number, w: number, h: number, depth: number, top: string, left: string, right: string, stroke: string) {
      // top face
      ctx.beginPath();
      ctx.moveTo(x, y - h / 2);
      ctx.lineTo(x + w / 2, y);
      ctx.lineTo(x, y + h / 2);
      ctx.lineTo(x - w / 2, y);
      ctx.closePath();
      ctx.fillStyle = top;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.stroke();
      if (depth <= 0) return;
      // left side
      ctx.beginPath();
      ctx.moveTo(x - w / 2, y);
      ctx.lineTo(x, y + h / 2);
      ctx.lineTo(x, y + h / 2 + depth);
      ctx.lineTo(x - w / 2, y + depth);
      ctx.closePath();
      ctx.fillStyle = left;
      ctx.fill();
      ctx.stroke();
      // right side
      ctx.beginPath();
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x, y + h / 2);
      ctx.lineTo(x, y + h / 2 + depth);
      ctx.lineTo(x + w / 2, y + depth);
      ctx.closePath();
      ctx.fillStyle = right;
      ctx.fill();
      ctx.stroke();
    }

    function frame() {
      const dpr = Math.min(2, devicePixelRatio);
      const W = (cv.width = cv.clientWidth * dpr);
      const H = (cv.height = cv.clientHeight * dpr);
      ctx.clearRect(0, 0, W, H);
      ctx.lineWidth = dpr;
      const size = Math.max(54, Math.min(84, cv.clientWidth / 18)) * dpr; // cell width
      const gap = 1.32;
      const cw = size;
      const ch = size / 2;
      const cols = Math.ceil(W / (cw * gap)) + 4;
      const rows = Math.ceil(H / (ch * gap)) + 4;
      // two drifting sources in screen space
      const s1 = [W * (0.3 + 0.12 * Math.sin(t * 0.21)), H * (0.62 + 0.1 * Math.cos(t * 0.17))];
      const s2 = [W * (0.72 + 0.1 * Math.cos(t * 0.19)), H * (0.48 + 0.12 * Math.sin(t * 0.23))];
      const lambda = 46 * dpr;
      for (let r = -2; r < rows; r++) {
        for (let c = -2; c < cols; c++) {
          const x = (c + (r % 2 ? 0.5 : 0)) * cw * gap;
          const y = r * ch * gap * 0.5 * 1.15 + ch;
          // keep the headline area calm
          const nx = (x - W / 2) / (W * 0.36);
          const ny = (y - H * 0.42) / (H * 0.34);
          const calm = Math.min(1, Math.max(0, Math.hypot(nx, ny) - 0.75) * 1.6);
          if (calm <= 0.02) continue;
          const a = (Math.cos(Math.hypot(x - s1[0], y - s1[1]) / lambda - t) + Math.cos(Math.hypot(x - s2[0], y - s2[1]) / lambda - t)) / 2;
          const lit = Math.abs(a) > 0.72;
          const k = lit ? Math.min(1, (Math.abs(a) - 0.72) / 0.2) : 0;
          const lift = k * 7 * dpr;
          const depth = 5 * dpr;
          const yy = y - lift;
          if (lit) {
            const [R, G, B] = a > 0 ? [124, 240, 226] : [169, 155, 255];
            const al = calm * (0.35 + 0.6 * k);
            cell(
              x,
              yy,
              cw,
              ch,
              depth,
              `rgba(${R},${G},${B},${al})`,
              `rgba(${R * 0.45},${G * 0.45},${B * 0.45},${al})`,
              `rgba(${R * 0.3},${G * 0.3},${B * 0.3},${al})`,
              `rgba(${R},${G},${B},${al * 0.9})`,
            );
          } else {
            const al = calm * 0.16;
            cell(x, yy, cw, ch, depth, "rgba(18,21,28,0.55)", "rgba(10,12,16,0.6)", "rgba(8,9,12,0.6)", `rgba(140,147,163,${al})`);
          }
        }
      }
      t += 0.018;
      if (running && !reduce) raf = requestAnimationFrame(frame);
    }
    frame();
    const onResize = () => reduce && frame();
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);
  return <canvas ref={ref} className={className} aria-hidden />;
}
