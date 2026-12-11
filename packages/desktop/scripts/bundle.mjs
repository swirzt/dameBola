import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

// 1. Bundle Electron main & preload scripts with all JS dependencies (@damebola/shared, ws)
// so electron-builder never suffers from npm workspace symlinks on Win/Mac/Linux.
await build({
  entryPoints: {
    "main/index.bundle": path.join(rootDir, "src", "main", "index.ts"),
    "preload/mainPreload": path.join(rootDir, "src", "preload", "mainPreload.ts"),
    "preload/alertPreload": path.join(rootDir, "src", "preload", "alertPreload.ts"),
    "preload/buzzPreload": path.join(rootDir, "src", "preload", "buzzPreload.ts"),
  },
  outdir: path.join(rootDir, "dist"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: false,
  external: ["electron", "bufferutil", "utf-8-validate"],
});

// 2. Copy renderer assets
const srcRenderer = path.join(rootDir, "src", "renderer");
const distRenderer = path.join(rootDir, "dist", "renderer");

fs.mkdirSync(distRenderer, { recursive: true });
for (const entry of fs.readdirSync(srcRenderer)) {
  const from = path.join(srcRenderer, entry);
  const to = path.join(distRenderer, entry);
  if (fs.statSync(from).isFile()) {
    fs.copyFileSync(from, to);
  }
}
