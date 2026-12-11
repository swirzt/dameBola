import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const { generateIconPng } = require(path.join(rootDir, "dist", "main", "trayIcon.js"));

const assetsDir = path.join(rootDir, "assets");
fs.mkdirSync(assetsDir, { recursive: true });

fs.writeFileSync(path.join(assetsDir, "icon.png"), generateIconPng(512, false));
fs.writeFileSync(path.join(assetsDir, "tray-normal.png"), generateIconPng(32, false));
fs.writeFileSync(path.join(assetsDir, "tray-alert.png"), generateIconPng(32, true));

console.log("Generated PNG icons in", assetsDir);
