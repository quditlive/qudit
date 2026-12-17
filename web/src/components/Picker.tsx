import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type PickerOption = {
  value: string;
  label: ReactNode;
  /** Second line or right-hand detail, e.g. a shortened address. */
  sub?: ReactNode;
  /** Small leading mark: a colour dot or an icon. */
  icon?: ReactNode;
  disabled?: boolean;
};

type Props = {
  value: string;
  onChange(v: string): void;
  options: PickerOption[];
  /** Shown above the list on phones and as the accessible name. */
  title?: string;
  placeholder?: ReactNode;
  size?: "sm" | "md";
  className?: string;
  disabled?: boolean;
};

const PHONE = 640;

/**
 * Replacement for the native <select>: a panel under the button on desktop, a bottom sheet on phones.
 * Rendered in a portal so cards, sticky headers and overflow containers never clip it.
 */
export function Picker({ value, onChange, options, title, placeholder = "Choose…", size = "md", className = "", disabled }: Props) {
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxH: number }>();
  const [phone, setPhone] = useState(false);
  const [active, setActive] = useState(-1);
  const id = useId();
  const cur = options.find((o) => o.value === value);

  const place = () => {
    const b = btn.current?.getBoundingClientRect();
    if (!b) return;
    const isPhone = window.innerWidth < PHONE;
    setPhone(isPhone);
    if (isPhone) return;
    const below = window.innerHeight - b.bottom - 12;
    const above = b.top - 12;
    const width = Math.max(b.width, 200);
    const left = Math.min(b.left, window.innerWidth - width - 8);
    if (below >= Math.min(280, above)) setPos({ left, top: b.bottom + 6, width, maxH: Math.min(320, below) });
    else setPos({ left, bottom: window.innerHeight - b.top + 6, width, maxH: Math.min(320, above) });
  };

  useLayoutEffect(() => {
    if (!open) return;
    place();
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !list.current?.contains(t)) setOpen(false);
    };
    const onScroll = (e: Event) => !list.current?.contains(e.target as Node) && !phone && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", place);
    // Phones: keep the page still behind the sheet.
    const prev = document.body.style.overflow;
    if (phone) document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", place);
      document.body.style.overflow = prev;
    };
  }, [open, phone]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the panel on screen once its real width is known.
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || phone || !el || !pos) return;
    const over = el.getBoundingClientRect().right - (window.innerWidth - 8);
    if (over > 0) setPos({ ...pos, left: Math.max(8, pos.left - over) });
  }, [pos, open, phone]);

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const choose = (o: PickerOption) => {
    if (o.disabled) return;
    onChange(o.value);
    setOpen(false);
    btn.current?.focus();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    const step = (d: number) => {
      let i = active;
      for (let n = 0; n < options.length; n++) {
        i = (i + d + options.length) % options.length;
        if (!options[i].disabled) break;
      }
      setActive(i);
    };
    if (e.key === "ArrowDown") (e.preventDefault(), step(1));
    else if (e.key === "ArrowUp") (e.preventDefault(), step(-1));
    else if (e.key === "Enter" || e.key === " ") (e.preventDefault(), options[active] && choose(options[active]));
    else if (e.key === "Escape" || e.key === "Tab") setOpen(false);
  };

  const pad = size === "sm" ? "px-2.5 py-1.5 text-xs" : "px-3 py-2 text-sm";
  const items = (big: boolean) =>
    options.map((o, i) => {
      const sel = o.value === value;
      return (
        <div
          key={o.value}
          data-i={i}
          role="option"
          aria-selected={sel}
          aria-disabled={o.disabled}
          onPointerEnter={() => setActive(i)}
          onClick={() => choose(o)}
          className={`flex cursor-pointer items-center gap-3 rounded-lg ${big ? "px-3 py-3.5 text-[15px]" : "px-2.5 py-2 text-sm"} ${
            o.disabled ? "cursor-not-allowed opacity-40" : i === active ? "bg-panel-2" : ""
          }`}
        >
          {o.icon && <span className="flex shrink-0 items-center">{o.icon}</span>}
          <span className="min-w-0 flex-1">
            <span className={`block truncate ${sel ? "text-fg" : "text-fg/90"}`}>{o.label}</span>
            {o.sub && <span className="mt-0.5 block truncate font-mono text-[11px] text-dim">{o.sub}</span>}
          </span>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className={`shrink-0 text-q ${sel ? "" : "invisible"}`}>
            <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      );
    });

  return (
    <>
      <button
        ref={btn}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        aria-label={title}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onKey}
        className={`flex min-w-0 items-center gap-2 rounded-lg border bg-ink text-left text-fg transition disabled:opacity-50 ${pad} ${
          open ? "border-q/60" : "border-line-2 hover:border-mute"
        } ${className}`}
      >
        {cur?.icon && <span className="flex shrink-0 items-center">{cur.icon}</span>}
        <span className={`min-w-0 flex-1 truncate ${cur ? "" : "text-dim"}`}>{cur ? cur.label : placeholder}</span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={`shrink-0 text-mute transition ${open ? "rotate-180" : ""}`}>
          <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open &&
        createPortal(
          phone ? (
            <div className="fixed inset-0 z-[100] flex items-end bg-black/60 backdrop-blur-[2px]" onKeyDown={onKey}>
              <div
                ref={list}
                id={id}
                role="listbox"
                aria-label={title}
                className="sheet-in max-h-[75vh] w-full overflow-y-auto rounded-t-2xl border-t border-line-2 bg-panel px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2"
              >
                <div className="mx-auto mb-2 mt-1 h-1 w-10 rounded-full bg-line-2" />
                {title && <div className="px-3 pb-2 pt-1 font-mono text-[10.5px] uppercase tracking-[0.16em] text-dim">{title}</div>}
                {items(true)}
              </div>
            </div>
          ) : (
            pos && (
              <div
                ref={list}
                id={id}
                role="listbox"
                aria-label={title}
                style={{ left: pos.left, top: pos.top, bottom: pos.bottom, minWidth: pos.width, maxHeight: pos.maxH }}
                className="pop-in no-scrollbar fixed z-[100] overflow-y-auto rounded-xl border border-line-2 bg-panel p-1.5 shadow-2xl shadow-black/60"
              >
                {items(false)}
              </div>
            )
          ),
          document.body,
        )}
    </>
  );
}

/** Colour dot for a network or asset option. */
export const Dot = ({ className }: { className: string }) => <span className={`h-2 w-2 rounded-full ${className}`} />;
