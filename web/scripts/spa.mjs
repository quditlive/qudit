// GitHub Pages has no rewrite rules. To serve path routes (qudit.live/swap) with status 200,
// copy the built index.html to <route>/index.html for every top-level route, and to 404.html
// for deeper links (/explorer/<query>, /compute/<tab>), which Pages serves with the same app.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const src = readFileSync(new URL("../src/lib/router.ts", import.meta.url), "utf8");
const routes = JSON.parse(src.match(/ROUTES = (\[[^\]]*\])/)[1]);
const index = join(dist, "index.html");
for (const r of routes) {
  mkdirSync(join(dist, r), { recursive: true });
  copyFileSync(index, join(dist, r, "index.html"));
}
copyFileSync(index, join(dist, "404.html"));
console.log(`spa: index.html copied for ${routes.length} routes and 404.html`);
