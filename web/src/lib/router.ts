import { useSyncExternalStore } from "react";

// Path routing (qudit.live/swap) on a static host. GitHub Pages serves every page from the
// <route>.html copies of index.html that scripts/spa.mjs writes, plus 404.html for deep links.

const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Old links used hash routes (/#/swap). Rewrite them to the path form once, before the first render. */
if (typeof window !== "undefined" && window.location.hash.startsWith("#/")) {
  const p = window.location.hash.slice(1);
  history.replaceState(null, "", p + window.location.search);
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", emit);
  // Same-origin links that point at an app path navigate in place, without a reload.
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.("a");
    if (!a || a.target || a.hasAttribute("download")) return;
    const href = a.getAttribute("href");
    if (!href || !href.startsWith("/") || href.startsWith("//")) return;
    e.preventDefault();
    navigate(href);
  });
}

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  const [path, hash] = to.split("#");
  if (path !== window.location.pathname + window.location.search) {
    if (opts.replace) history.replaceState(null, "", to);
    else history.pushState(null, "", to);
    if (!hash) window.scrollTo(0, 0);
    emit();
  }
  if (hash) requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView({ behavior: "smooth" }));
}

function subscribe(f: () => void) {
  subs.add(f);
  return () => subs.delete(f);
}

/** Current path segments, e.g. "/explorer/token:3" -> ["explorer", "token:3"]. */
export function usePath(): string[] {
  const path = useSyncExternalStore(subscribe, () => window.location.pathname);
  return path
    .split("/")
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));
}

/** Top-level routes. scripts/spa.mjs writes one index.html copy for each. */
export const ROUTES = ["compute", "random", "vault", "swap", "streams", "network", "explorer", "faucet", "docs"] as const;
