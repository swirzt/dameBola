import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseCliArgs } = require("../packages/desktop/dist/main/cli.js");
const { loadConfig, saveConfig } = require("../packages/desktop/dist/main/config.js");
const { AlertStore } = require("../packages/desktop/dist/main/alertStore.js");
const { generateIconPng } = require("../packages/desktop/dist/main/trayIcon.js");

test("CLI args take precedence over env vars and persisted config", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "damebola-cfg-"));
  const cfgFile = path.join(tmpDir, "config.json");

  saveConfig(cfgFile, {
    id: "fixed-id",
    name: "Saved Name",
    room: "saved-room",
    mode: "server",
    serverUrl: "wss://saved.example.com/",
    serverToken: "saved-token",
    lanPort: 45678,
    alertDurationMs: 5000,
    alertPosition: "top-right",
    shortcut: "CommandOrControl+Shift+B",
    startMinimized: false,
  });

  const env = {
    DAMEBOLA_NAME: "Env Name",
    DAMEBOLA_SERVER: "https://env.example.com",
    DAMEBOLA_ROOM: "env-room",
  };

  // Env overrides saved config
  const fromEnv = loadConfig(cfgFile, parseCliArgs([], env));
  assert.equal(fromEnv.id, "fixed-id");
  assert.equal(fromEnv.name, "Env Name");
  assert.equal(fromEnv.room, "env-room");
  assert.equal(fromEnv.mode, "server");
  assert.equal(fromEnv.serverUrl, "wss://env.example.com/");

  // CLI overrides env and can force --lan, --shape, and --buzz
  const fromCli = loadConfig(
    cfgFile,
    parseCliArgs(
      ["--name", "Cli User", "--lan", "--room=devs", "--alert-duration=7000", "--shape=star", "--buzz"],
      env
    )
  );
  assert.equal(fromCli.name, "Cli User");
  assert.equal(fromCli.room, "devs");
  assert.equal(fromCli.mode, "lan");
  assert.equal(fromCli.alertDurationMs, 7000);
  assert.equal(fromCli.alertShape, "star");
  assert.equal(fromCli.buzzEnabled, true);

  // Persisted peer badges survive load/save and drop invalid entries
  saveConfig(cfgFile, {
    ...fromCli,
    peerBadges: {
      "peer-1": { shape: "circle", color: "#3B82F6", label: "👑 Lead" },
      "peer-empty": {},
    },
  });
  const reloaded = loadConfig(cfgFile, {});
  assert.deepEqual(reloaded.peerBadges, {
    "peer-1": { shape: "circle", color: "#3b82f6", label: "👑 Lead" },
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("AlertStore tracks unread alerts, deduplicates, and handles replies", () => {
  const store = new AlertStore();
  assert.equal(store.getUnreadCount(), 0);

  store.addAlert({
    id: "alert-1",
    fromId: "u2",
    fromName: "Sofi",
    toId: "u1",
    room: "oficina",
    timestamp: 1000,
    read: false,
  });

  // Duplicate id ignored
  store.addAlert({
    id: "alert-1",
    fromId: "u2",
    fromName: "Sofi",
    toId: "u1",
    room: "oficina",
    timestamp: 1001,
    read: false,
  });

  assert.equal(store.getSnapshot().alerts.length, 1);
  assert.equal(store.getUnreadCount(), 1);

  const replied = store.markReplied("alert-1");
  assert.equal(replied?.replied, true);
  assert.equal(store.getUnreadCount(), 0);

  store.dismissAlert("alert-1");
  assert.equal(store.getSnapshot().alerts.length, 0);
});

test("generateIconPng creates valid PNG buffers for normal and alert icons", () => {
  const normal = generateIconPng(32, false);
  const alert = generateIconPng(32, true);

  // PNG magic header: 89 50 4E 47 0D 0A 1A 0A
  assert.deepEqual([...normal.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual([...alert.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(normal.readUInt32BE(16), 32);
  assert.equal(normal.readUInt32BE(20), 32);
  assert.notEqual(normal.equals(alert), true);
});
