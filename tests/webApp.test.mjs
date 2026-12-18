import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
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

function makeFakeElement(id, initialClasses = []) {
  const classes = new Set(initialClasses);
  const listeners = new Map();
  const children = [];
  const el = {
    id,
    value: "",
    checked: false,
    disabled: false,
    textContent: "",
    innerHTML: "",
    className: "",
    style: {},
    dataset: {},
    children,
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c) => classes.has(c),
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch: (type, event = {}) => {
      for (const fn of listeners.get(type) || []) {
        fn(event);
      }
    },
    appendChild: (child) => {
      children.push(child);
      return child;
    },
    setAttribute: () => {},
    querySelectorAll: () => [],
    closest: () => null,
    focus: () => {},
  };
  return el;
}

async function bootWebApp({ initialHistory = [], confirmResult = true } = {}) {
  const html = fs.readFileSync(path.resolve("packages/server/public/index.html"), "utf8");
  const appSource = fs.readFileSync(path.resolve("packages/server/public/app.js"), "utf8");

  const elements = new Map();
  for (const match of html.matchAll(/id="([^"]+)"/g)) {
    const id = match[1];
    elements.set(id, makeFakeElement(id));
  }

  const rangeTabs = ["today", "week", "all"].map((range) => {
    const tab = makeFakeElement(`tab-${range}`, range === "today" ? ["range-tab", "active"] : ["range-tab"]);
    tab.dataset.range = range;
    tab.closest = (sel) => (sel === "button[data-range]" ? tab : null);
    return tab;
  });
  elements.get("history-range-tabs").querySelectorAll = () => rangeTabs;

  const storage = new Map([
    ["damebola.web.config.v1", JSON.stringify({ id: "u1", name: "Nico", room: "oficina" })],
    ["damebola.web.history.v1", JSON.stringify(initialHistory)],
  ]);

  const confirmCalls = [];
  const docListeners = new Map();

  class FakeWebSocket {
    static OPEN = 1;
    constructor() {
      this.readyState = 0;
    }
    addEventListener() {}
    send() {}
    close() {}
  }

  const windowObj = {
    location: { search: "", protocol: "http:", host: "127.0.0.1:3000", href: "http://127.0.0.1:3000/" },
    isSecureContext: false,
    confirm: (msg) => {
      confirmCalls.push(msg);
      return typeof confirmResult === "function" ? confirmResult(msg) : confirmResult;
    },
    addEventListener: () => {},
  };

  const sandbox = {
    window: windowObj,
    document: {
      hidden: false,
      title: "DameBola",
      getElementById: (id) => {
        const el = elements.get(id);
        if (!el) throw new Error(`Missing element #${id}`);
        return el;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => makeFakeElement(`dyn-${tag}`),
      addEventListener: (type, fn) => {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
    },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    navigator: {},
    URL,
    URLSearchParams,
    WebSocket: FakeWebSocket,
    fetch: async () => ({ ok: true, json: async () => ({ authRequired: false }) }),
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    Date,
    Math,
  };

  vm.runInNewContext(appSource, sandbox);
  await new Promise((r) => setImmediate(r));

  const selectRange = (range) => {
    const tab = rangeTabs.find((t) => t.dataset.range === range);
    elements.get("history-range-tabs").dispatch("click", { target: tab });
  };

  const getStoredHistory = () => JSON.parse(storage.get("damebola.web.history.v1") || "[]");

  return { elements, confirmCalls, selectRange, getStoredHistory };
}

test("Clearing history deletes only items matching the active range category", async () => {
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);

  const todayItem = { id: "h-today", fromId: "p1", fromName: "Ana", message: "hola", timestamp: startOfToday.getTime() + 1000 };
  const threeDaysAgoItem = { id: "h-3d", fromId: "p2", fromName: "Luis", message: "hey", timestamp: startOfToday.getTime() - 2 * DAY };
  const oldItem = { id: "h-old", fromId: "p3", fromName: "Sofi", message: "viejo", timestamp: now - 15 * DAY };

  const app = await bootWebApp({ initialHistory: [todayItem, threeDaysAgoItem, oldItem] });
  const btnHistory = app.elements.get("btn-history");
  const btnClear = app.elements.get("btn-clear-history");

  // Open history view (defaults to "today")
  btnHistory.dispatch("click");
  assert.equal(btnClear.textContent, "Limpiar hoy");
  assert.equal(btnClear.disabled, false);

  // Clear "today": only todayItem should be deleted; 3-day-old and 15-day-old remain
  btnClear.dispatch("click");
  assert.equal(app.confirmCalls.length, 1);
  assert.match(app.confirmCalls[0], /hoy/i);
  assert.deepEqual(
    app.getStoredHistory().map((i) => i.id),
    ["h-3d", "h-old"]
  );
  assert.equal(btnClear.disabled, true);

  // Clicking again while "today" is empty should not prompt or delete older items
  btnClear.dispatch("click");
  assert.equal(app.confirmCalls.length, 1);
  assert.deepEqual(
    app.getStoredHistory().map((i) => i.id),
    ["h-3d", "h-old"]
  );

  // Switch to "week" (7 days): clears threeDaysAgoItem, preserves oldItem
  app.selectRange("week");
  assert.equal(btnClear.textContent, "Limpiar 7 dias");
  assert.equal(btnClear.disabled, false);
  btnClear.dispatch("click");
  assert.equal(app.confirmCalls.length, 2);
  assert.match(app.confirmCalls[1], /7 dias/i);
  assert.deepEqual(
    app.getStoredHistory().map((i) => i.id),
    ["h-old"]
  );
  assert.equal(btnClear.disabled, true);

  // Switch to "all": clears remaining oldItem
  app.selectRange("all");
  assert.equal(btnClear.textContent, "Limpiar todo");
  assert.equal(btnClear.disabled, false);
  btnClear.dispatch("click");
  assert.equal(app.confirmCalls.length, 3);
  assert.match(app.confirmCalls[2], /todo/i);
  assert.deepEqual(app.getStoredHistory(), []);
  assert.equal(btnClear.disabled, true);
});

test("Canceling clear history confirmation leaves items untouched", async () => {
  const now = Date.now();
  const todayItem = { id: "h-today", fromId: "p1", fromName: "Ana", message: null, timestamp: now };
  const app = await bootWebApp({ initialHistory: [todayItem], confirmResult: false });

  app.elements.get("btn-history").dispatch("click");
  app.elements.get("btn-clear-history").dispatch("click");

  assert.equal(app.confirmCalls.length, 1);
  assert.deepEqual(
    app.getStoredHistory().map((i) => i.id),
    ["h-today"]
  );
});
