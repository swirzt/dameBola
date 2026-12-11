import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { DameBolaServer } = require("../packages/server/dist/server.js");

test("Web app HTML contains every DOM element ID referenced by public/app.js", () => {
  const html = fs.readFileSync(path.resolve("packages/server/public/index.html"), "utf8");
  const js = fs.readFileSync(path.resolve("packages/server/public/app.js"), "utf8");
  const mainIds = [...js.matchAll(/document\.getElementById\("([^"]+)"\)/g)].map((m) => m[1]);
  const missingMain = mainIds.filter((id) => !html.includes(`id="${id}"`));
  assert.deepEqual(missingMain, []);

  const pipIds = [...js.matchAll(/doc\.getElementById\("([^"]+)"\)/g)].map((m) => m[1]);
  const missingPip = pipIds.filter((id) => !js.includes(`id="${id}"`));
  assert.deepEqual(missingPip, []);
});

test("DameBolaServer serves Web UI, PWA assets, /api/config, and blocks path traversal", async () => {
  const server = new DameBolaServer({
    port: 0,
    host: "127.0.0.1",
    token: "top-secret",
    logger: () => {},
  });

  const { port } = await server.start();
  const base = `http://127.0.0.1:${port}`;

  try {
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get("content-type") || "", /text\/html/);
    const html = await htmlRes.text();
    assert.match(html, /DameBola/);

    const jsRes = await fetch(`${base}/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get("content-type") || "", /javascript/);

    const manifestRes = await fetch(`${base}/manifest.json`);
    assert.equal(manifestRes.status, 200);
    const manifest = await manifestRes.json();
    assert.equal(manifest.name, "DameBola");

    const configRes = await fetch(`${base}/api/config`);
    assert.equal(configRes.status, 200);
    const cfg = await configRes.json();
    assert.equal(cfg.authRequired, true);
    assert.equal(cfg.defaultRoom, "oficina");

    const traversalRes = await fetch(`${base}/..%2Fpackage.json`);
    assert.ok(traversalRes.status === 403 || traversalRes.status === 404);
  } finally {
    await server.stop();
  }
});
