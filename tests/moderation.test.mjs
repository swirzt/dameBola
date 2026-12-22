import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const WebSocket = require("ws");
const { DameBolaServer } = require("../packages/server/dist/server.js");
const { ProfanityDetector, ModerationManager } = require("../packages/server/dist/moderation.js");

function connectRawWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];

    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8"));
      for (let i = 0; i < waiters.length; i += 1) {
        if (waiters[i].predicate(msg)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
      messages.push(msg);
    });

    ws.once("open", () => {
      resolve({
        ws,
        send: (obj) => ws.send(JSON.stringify(obj)),
        waitFor: (predicate, timeoutMs = 3000) => {
          const existingIdx = messages.findIndex(predicate);
          if (existingIdx >= 0) {
            return Promise.resolve(messages.splice(existingIdx, 1)[0]);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((w) => w.resolve === res);
              if (idx >= 0) waiters.splice(idx, 1);
              rej(new Error("Timeout waiting for WS message"));
            }, timeoutMs);
            waiters.push({ predicate, resolve: res, timer });
          });
        },
        close: () =>
          new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.once("close", () => res());
            ws.close();
          }),
      });
    });
    ws.once("error", reject);
  });
}

test("ProfanityDetector catches insults (including accents, leet, stretched) without false positives", () => {
  const detector = new ProfanityDetector(["zapallo"]);

  assert.equal(detector.hasProfanity("Conectate a Teams por favor"), false);
  assert.equal(detector.hasProfanity("Mira Slack, te deje un PR"), false);
  assert.equal(detector.hasProfanity("Sale cafe?"), false);
  assert.equal(detector.hasProfanity("che boludo atende"), false);
  assert.equal(detector.hasProfanity("che boluda atende"), false);
  assert.equal(detector.hasProfanity("dale boludito"), false);
  assert.equal(detector.hasProfanity("boludoooo"), false);

  assert.equal(detector.hasProfanity("che forro atende"), true);
  assert.equal(detector.hasProfanity("P3L0TUD0000"), true);
  assert.equal(detector.hasProfanity("sos un imbécil"), true);
  assert.equal(detector.hasProfanity("dale zapallo"), true);
});

test("ModerationManager anti-spam triggers temporary ban on rapid spamming", () => {
  const mod = new ModerationManager({
    minBuzzIntervalMs: 2500,
    spamWindowMs: 15_000,
    maxBuzzesInWindow: 3,
    spamBanDurationsMs: [60_000, 180_000],
  });

  const t0 = 1_000_000;
  assert.equal(mod.checkBuzz("u1", "oficina", "Spammer", { isBroadcast: false, now: t0 }).allowed, true);
  // Rapid clicks within cooldown
  const c1 = mod.checkBuzz("u1", "oficina", "Spammer", { isBroadcast: false, now: t0 + 300 });
  assert.equal(c1.allowed, false);
  assert.equal(c1.code, "COOLDOWN");

  const c2 = mod.checkBuzz("u1", "oficina", "Spammer", { isBroadcast: false, now: t0 + 600 });
  assert.equal(c2.allowed, false);

  // 4th attempt inside window -> spam ban
  const banned = mod.checkBuzz("u1", "oficina", "Spammer", { isBroadcast: false, now: t0 + 900 });
  assert.equal(banned.allowed, false);
  assert.equal(banned.code, "SPAM_BAN");
  assert.equal(banned.newlyMuted, true);
  assert.ok(banned.mutedUntil > t0 + 900);

  // Subsequent attempt while banned -> MUTED
  const muted = mod.checkBuzz("u1", "oficina", "Spammer", { isBroadcast: false, now: t0 + 5000 });
  assert.equal(muted.allowed, false);
  assert.equal(muted.code, "MUTED");
});

test("Server blocks insults, bans sender into read-only mode (can still receive), and enforces majority (half+1) vote ban", async () => {
  const server = new DameBolaServer({
    port: 0,
    host: "127.0.0.1",
    logger: () => {},
    moderation: {
      minBuzzIntervalMs: 100,
      reportBanDurationMs: 5 * 60_000,
      profanityBanDurationsMs: [3 * 60_000],
    },
  });

  const { port } = await server.start();
  const url = `ws://127.0.0.1:${port}`;

  const troll = await connectRawWs(url);
  const v1 = await connectRawWs(url);
  const v2 = await connectRawWs(url);
  const v3 = await connectRawWs(url);

  try {
    troll.send({ v: 1, type: "join", id: "troll", name: "Troll", room: "oficina" });
    v1.send({ v: 1, type: "join", id: "v1", name: "Ana", room: "oficina" });
    v2.send({ v: 1, type: "join", id: "v2", name: "Beto", room: "oficina" });
    v3.send({ v: 1, type: "join", id: "v3", name: "Cami", room: "oficina" });

    await Promise.all([
      troll.waitFor((m) => m.type === "peers" && m.peers.length === 4),
      v1.waitFor((m) => m.type === "peers" && m.peers.length === 4),
      v2.waitFor((m) => m.type === "peers" && m.peers.length === 4),
      v3.waitFor((m) => m.type === "peers" && m.peers.length === 4),
    ]);

    // --- 1. Majority vote ban: room of 4 -> half + 1 = 3 votes needed ---
    v1.send({ v: 1, type: "report_mute", targetId: "troll" });
    const notice1 = await v1.waitFor((m) => m.type === "room_notice" && m.votes === 1);
    assert.equal(notice1.required, 3);

    v2.send({ v: 1, type: "report_mute", targetId: "troll" });
    const notice2 = await v2.waitFor((m) => m.type === "room_notice" && m.votes === 2);
    assert.equal(notice2.required, 3);

    // 3rd vote hits majority (3/3) -> Troll gets banned 5 min
    v3.send({ v: 1, type: "report_mute", targetId: "troll" });
    const muteMsg = await troll.waitFor((m) => m.type === "mute_status" && m.mutedUntil > Date.now());
    assert.ok(muteMsg.mutedUntil >= Date.now() + 4 * 60_000);

    // Troll tries to send a buzz while banned -> rejected with MUTED
    troll.send({ v: 1, type: "buzz", alertId: "a-blocked", toId: "v1", timestamp: Date.now() });
    const errMsg = await troll.waitFor((m) => m.type === "error" && m.code === "MUTED");
    assert.equal(errMsg.code, "MUTED");

    // Others CAN still send buzz TO Troll (read-only mode!)
    v1.send({
      v: 1,
      type: "buzz",
      alertId: "a-to-troll",
      toId: "troll",
      message: "Portate bien",
      timestamp: Date.now(),
    });
    const receivedByTroll = await troll.waitFor((m) => m.type === "buzz" && m.alertId === "a-to-troll");
    assert.equal(receivedByTroll.fromName, "Ana");
    assert.equal(receivedByTroll.message, "Portate bien");

    // Reconnecting (F5) keeps the ban active!
    await troll.close();
    const trollReloaded = await connectRawWs(url);
    try {
      trollReloaded.send({ v: 1, type: "join", id: "troll", name: "Troll", room: "oficina" });
      const stillMuted = await trollReloaded.waitFor(
        (m) => m.type === "mute_status" && m.mutedUntil > Date.now()
      );
      assert.ok(stillMuted.mutedUntil > Date.now());
    } finally {
      await trollReloaded.close();
    }

    // --- 2. Profanity filter auto-ban on another user ---
    v2.send({
      v: 1,
      type: "buzz",
      alertId: "a-insult",
      toId: "v1",
      message: "che pelotudo atende",
      timestamp: Date.now(),
    });
    const profanityErr = await v2.waitFor((m) => m.type === "error" && m.code === "PROFANITY_BAN");
    assert.equal(profanityErr.code, "PROFANITY_BAN");
    const v2Mute = await v2.waitFor((m) => m.type === "mute_status" && m.mutedUntil > Date.now());
    assert.ok(v2Mute.mutedUntil > Date.now());
  } finally {
    await Promise.all([troll.close(), v1.close(), v2.close(), v3.close()]);
    await server.stop();
  }
});

test("Muted users can still vote to ban others so half+1 remains reachable, without spamming duplicate room notices", async () => {
  const server = new DameBolaServer({
    port: 0,
    host: "127.0.0.1",
    logger: () => {},
    moderation: {
      minBuzzIntervalMs: 100,
      reportBanDurationMs: 5 * 60_000,
    },
  });

  const { port } = await server.start();
  const url = `ws://127.0.0.1:${port}`;

  const u1 = await connectRawWs(url);
  const u2 = await connectRawWs(url);
  const u3 = await connectRawWs(url);
  const u4 = await connectRawWs(url);

  try {
    u1.send({ v: 1, type: "join", id: "u1", name: "Ana", room: "oficina" });
    u2.send({ v: 1, type: "join", id: "u2", name: "Beto", room: "oficina" });
    u3.send({ v: 1, type: "join", id: "u3", name: "Cami", room: "oficina" });
    u4.send({ v: 1, type: "join", id: "u4", name: "Dario", room: "oficina" });

    await Promise.all([
      u1.waitFor((m) => m.type === "peers" && m.peers.length === 4),
      u2.waitFor((m) => m.type === "peers" && m.peers.length === 4),
      u3.waitFor((m) => m.type === "peers" && m.peers.length === 4),
      u4.waitFor((m) => m.type === "peers" && m.peers.length === 4),
    ]);

    // First ban u4 (3/3 majority in room of 4)
    u1.send({ v: 1, type: "report_mute", targetId: "u4" });
    await u1.waitFor((m) => m.type === "room_notice" && m.targetId === "u4" && m.votes === 1);
    u2.send({ v: 1, type: "report_mute", targetId: "u4" });
    await u2.waitFor((m) => m.type === "room_notice" && m.targetId === "u4" && m.votes === 2);
    u3.send({ v: 1, type: "report_mute", targetId: "u4" });
    const u4Mute = await u4.waitFor((m) => m.type === "mute_status" && m.mutedUntil > Date.now());
    assert.ok(u4Mute.mutedUntil > Date.now());

    // Now u4 (while banned) votes to ban u3 -> counts as 1/3
    u4.send({ v: 1, type: "report_mute", targetId: "u3" });
    const firstVoteNotice = await u1.waitFor(
      (m) => m.type === "room_notice" && m.targetId === "u3" && m.votes === 1
    );
    assert.equal(firstVoteNotice.required, 3);

    // Repeating the same vote notifies only the voter (no room-wide broadcast)
    u4.send({ v: 1, type: "report_mute", targetId: "u3" });
    const dupNotice = await u4.waitFor(
      (m) => m.type === "room_notice" && m.targetId === "u3" && /Ya votaste/i.test(m.message)
    );
    assert.equal(dupNotice.votes, 1);
    assert.equal(dupNotice.required, 3);

    // u1 and u2 also vote to ban u3 -> reaches 3/3 (half+1) and bans u3!
    u1.send({ v: 1, type: "report_mute", targetId: "u3" });
    await u1.waitFor((m) => m.type === "room_notice" && m.targetId === "u3" && m.votes === 2);
    u2.send({ v: 1, type: "report_mute", targetId: "u3" });
    const u3Mute = await u3.waitFor((m) => m.type === "mute_status" && m.mutedUntil > Date.now());
    assert.ok(u3Mute.mutedUntil > Date.now());
  } finally {
    await Promise.all([u1.close(), u2.close(), u3.close(), u4.close()]);
    await server.stop();
  }
});
