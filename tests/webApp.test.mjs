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
    _innerHTML: "",
    get innerHTML() {
      return this._innerHTML;
    },
    set innerHTML(val) {
      this._innerHTML = String(val);
      if (val === "") {
        children.length = 0;
      }
    },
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

async function bootWebApp({ initialHistory = [], initialConfig = {}, confirmResult = true, hidden = false } = {}) {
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
    [
      "damebola.web.config.v1",
      JSON.stringify({ id: "u1", name: "Nico", room: "oficina", ...initialConfig }),
    ],
    ["damebola.web.history.v1", JSON.stringify(initialHistory)],
  ]);

  const confirmCalls = [];
  const sentMessages = [];
  const notifications = [];
  const intervalCallbacks = [];
  const docListeners = new Map();
  let lastSocket = null;

  class FakeWebSocket {
    static OPEN = 1;
    constructor() {
      this.readyState = 1;
      lastSocket = this;
    }
    addEventListener() {}
    send(payload) {
      sentMessages.push(JSON.parse(payload));
    }
    close() {}
  }

  class FakeNotification {
    static permission = "granted";
    constructor(title, options = {}) {
      this.title = title;
      this.options = options;
      this.closed = false;
      notifications.push(this);
    }
    close() {
      this.closed = true;
    }
  }

  const windowObj = {
    location: { search: "", protocol: "https:", host: "127.0.0.1:3000", href: "https://127.0.0.1:3000/" },
    isSecureContext: true,
    Notification: FakeNotification,
    confirm: (msg) => {
      confirmCalls.push(msg);
      return typeof confirmResult === "function" ? confirmResult(msg) : confirmResult;
    },
    addEventListener: () => {},
    focus: () => {},
  };

  const docObj = {
    hidden,
    title: "DameBola",
    documentElement: {
      style: { setProperty: () => {} },
    },
    getElementById: (id) => {
      const el = elements.get(id);
      if (!el) throw new Error(`Missing element #${id}`);
      return el;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => {
      const el = makeFakeElement(`dyn-${tag}`);
      if (tag === "canvas") {
        el.getContext = () => null;
      }
      return el;
    },
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };

  const sandbox = {
    window: windowObj,
    document: docObj,
    Notification: FakeNotification,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    navigator: {},
    URL,
    URLSearchParams,
    WebSocket: FakeWebSocket,
    fetch: async () => ({ ok: true, json: async () => ({ authRequired: false }) }),
    setInterval: (fn) => {
      intervalCallbacks.push(fn);
      return intervalCallbacks.length;
    },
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

  const receiveWsMessage = (payload) => {
    assert.ok(lastSocket && typeof lastSocket.onmessage === "function", "WebSocket should be connected");
    lastSocket.onmessage({ data: JSON.stringify(payload) });
  };

  const getStoredHistory = () => JSON.parse(storage.get("damebola.web.history.v1") || "[]");

  return {
    elements,
    document: docObj,
    confirmCalls,
    sentMessages,
    notifications,
    intervalCallbacks,
    selectRange,
    receiveWsMessage,
    getStoredHistory,
  };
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

test("Receiving a 'Ya voy' reply triggers full alert overlay, buzz, OS notification, and tab blink without polluting history", async () => {
  const app = await bootWebApp({
    initialConfig: { buzzEnabled: true, buzzSoundEnabled: false },
    hidden: true,
  });

  app.receiveWsMessage({
    type: "reply",
    alertId: "a-42",
    fromId: "peer-2",
    fromName: "Sofi",
    text: "Ya voy!",
    timestamp: Date.now(),
  });

  // Visual overlay triggered like a Dame Bola alert, without a reply button
  assert.equal(app.elements.get("alert-overlay").classList.contains("hidden"), false);
  assert.equal(app.elements.get("overlay-sender-name").textContent, "👋 Sofi");
  assert.equal(app.elements.get("overlay-message").textContent, "Ya voy!");
  assert.equal(app.elements.get("overlay-message").classList.contains("hidden"), false);
  assert.equal(app.elements.get("btn-overlay-reply").classList.contains("hidden"), true);

  // Buzz visuals triggered when enabled
  assert.equal(app.elements.get("alert-overlay-card").classList.contains("buzzing"), true);
  assert.equal(app.elements.get("buzz-border").classList.contains("active"), true);

  // OS notification fired with reply info
  assert.equal(app.notifications.length, 1);
  assert.equal(app.notifications[0].title, "👋 Sofi respondio");
  assert.equal(app.notifications[0].options.body, "Ya voy!");
  assert.equal(app.notifications[0].options.tag, "damebola-reply-a-42");

  // Title blink started while tab is hidden
  const blinkTick = app.intervalCallbacks[app.intervalCallbacks.length - 1];
  blinkTick();
  assert.equal(app.document.title, "👋 Sofi: Ya voy!");

  // Reply does not get added to incoming buzz history
  assert.deepEqual(app.getStoredHistory(), []);
});

test("Muted user in web UI can still vote to ban non-muted peers while buzz actions stay disabled", async () => {
  const app = await bootWebApp();
  const futureMute = Date.now() + 5 * 60_000;

  app.receiveWsMessage({
    type: "peers",
    room: "oficina",
    peers: [
      { id: "u1", name: "Nico", room: "oficina", mutedUntil: futureMute },
      { id: "p1", name: "Ana", room: "oficina" },
      { id: "p2", name: "Beto", room: "oficina", mutedUntil: futureMute },
    ],
  });
  app.receiveWsMessage({
    type: "mute_status",
    mutedUntil: futureMute,
    reason: "Ban temporal por reporte de la sala",
  });

  // Broadcast buttons remain disabled while muted
  assert.equal(app.elements.get("btn-buzz-all").disabled, true);
  assert.equal(app.elements.get("btn-buzz-all-msg").disabled, true);

  const peerRows = app.elements.get("peers-list").children;
  assert.equal(peerRows.length, 2);

  // Ana (not muted): vote-ban button enabled, buzz buttons disabled
  const anaActions = peerRows[0].children[1].children;
  const anaVoteBtn = anaActions[1];
  const anaMsgBtn = anaActions[2];
  const anaBuzzBtn = anaActions[3];
  assert.equal(anaVoteBtn.textContent, "🔨");
  assert.equal(anaVoteBtn.disabled, false);
  assert.equal(anaMsgBtn.disabled, true);
  assert.equal(anaBuzzBtn.disabled, true);

  // Beto (already muted): vote-ban button stays disabled
  const betoActions = peerRows[1].children[1].children;
  const betoVoteBtn = betoActions[1];
  assert.equal(betoVoteBtn.textContent, "🔨");
  assert.equal(betoVoteBtn.disabled, true);

  // Clicking Ana's vote-ban button sends report_mute
  anaVoteBtn.dispatch("click");
  assert.equal(app.confirmCalls.length, 1);
  assert.ok(
    app.sentMessages.some((m) => m.type === "report_mute" && m.targetId === "p1"),
    "Expected report_mute message to be sent for non-muted peer"
  );
});
