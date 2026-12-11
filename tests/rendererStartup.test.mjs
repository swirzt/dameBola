import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

function makeFakeElement(id, initialClasses = []) {
  const classes = new Set(initialClasses);
  return {
    id,
    value: "",
    checked: false,
    textContent: "",
    innerHTML: "",
    className: "",
    style: {},
    dataset: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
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
    addEventListener: () => {},
    appendChild: () => {},
    setAttribute: () => {},
  };
}

async function runRendererWithState(initialState) {
  const html = fs.readFileSync(
    path.resolve("packages/desktop/src/renderer/index.html"),
    "utf8"
  );
  const appSource = fs.readFileSync(
    path.resolve("packages/desktop/src/renderer/app.js"),
    "utf8"
  );

  const elements = new Map();
  for (const match of html.matchAll(/id="([^"]+)"/g)) {
    const id = match[1];
    const isHiddenView =
      id === "onboarding-view" || id === "main-view" || id === "settings-view";
    elements.set(id, makeFakeElement(id, isHiddenView ? ["view", "hidden"] : []));
  }

  const radios = {
    "ob-mode": makeFakeElement("r-ob-mode"),
    "cfg-mode": makeFakeElement("r-cfg-mode"),
    "cfg-shape": makeFakeElement("r-cfg-shape"),
  };
  radios["ob-mode"].value = "lan";
  radios["cfg-mode"].value = "lan";
  radios["cfg-shape"].value = "square";

  const sandbox = {
    window: {
      dameBola: {
        getState: async () => initialState,
        onStateChange: () => () => {},
        onToast: () => () => {},
      },
    },
    document: {
      getElementById: (id) => {
        const el = elements.get(id);
        if (!el) throw new Error(`Missing element #${id} in index.html`);
        return el;
      },
      querySelector: (selector) => {
        const m = selector.match(/input\[name="([^"]+)"\]/);
        return m ? radios[m[1]] || null : null;
      },
      querySelectorAll: () => [],
      createElement: (tag) => makeFakeElement(`dyn-${tag}`),
    },
    navigator: { platform: "Linux" },
    setInterval: () => 0,
    setTimeout: () => 0,
    clearTimeout: () => {},
  };

  vm.runInNewContext(appSource, sandbox);
  // Allow getState() promise microtask to settle
  await new Promise((r) => setImmediate(r));
  return elements;
}

test("renderer shows main-view when reopening with a saved user name", async () => {
  const elements = await runRendererWithState({
    config: {
      id: "u1",
      name: "Nico",
      room: "oficina",
      mode: "lan",
      serverUrl: "",
      serverToken: "",
      lanPort: 45678,
      alertDurationMs: 5000,
      alertPosition: "top-right",
      alertShape: "square",
      alertColor: "#ff1e1e",
      buzzEnabled: false,
      buzzSoundEnabled: true,
      peerBadges: {},
      shortcut: "CommandOrControl+Shift+B",
      startMinimized: false,
    },
    peers: [],
    alerts: [],
    unreadCount: 0,
    status: "connected",
    statusDetail: "LAN activa",
    lastReply: null,
  });

  assert.equal(elements.get("main-view").classList.contains("hidden"), false);
  assert.equal(elements.get("onboarding-view").classList.contains("hidden"), true);
  assert.equal(elements.get("settings-view").classList.contains("hidden"), true);
  assert.equal(elements.get("header-name").textContent, "Nico");
});

test("renderer shows onboarding-view on first launch without a name", async () => {
  const elements = await runRendererWithState({
    config: {
      id: "u1",
      name: "",
      room: "oficina",
      mode: "lan",
      serverUrl: "",
      serverToken: "",
      lanPort: 45678,
      alertDurationMs: 5000,
      alertPosition: "top-right",
      alertShape: "square",
      alertColor: "#ff1e1e",
      buzzEnabled: false,
      buzzSoundEnabled: true,
      peerBadges: {},
      shortcut: "CommandOrControl+Shift+B",
      startMinimized: false,
    },
    peers: [],
    alerts: [],
    unreadCount: 0,
    status: "disconnected",
    statusDetail: "",
    lastReply: null,
  });

  assert.equal(elements.get("onboarding-view").classList.contains("hidden"), false);
  assert.equal(elements.get("main-view").classList.contains("hidden"), true);
});
