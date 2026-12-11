import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const shared = require("../packages/shared/dist/index.js");

test("sanitizeName normalizes whitespace and trims length", () => {
  assert.equal(shared.sanitizeName("  Juan   Perez  "), "Juan Perez");
  assert.equal(shared.sanitizeName("   "), "");
  assert.equal(shared.sanitizeName("a".repeat(60)).length, shared.MAX_NAME_LENGTH);
});

test("sanitizeRoom normalizes room names and falls back to default", () => {
  assert.equal(shared.sanitizeRoom("  Equipo Backend! "), "equipo-backend");
  assert.equal(shared.sanitizeRoom("   "), shared.DEFAULT_ROOM);
  assert.equal(shared.sanitizeRoom("QA_01"), "qa_01");
});

test("normalizeServerUrl converts http/https and bare hosts to ws/wss", () => {
  assert.equal(shared.normalizeServerUrl("https://damebola.example.com"), "wss://damebola.example.com/");
  assert.equal(shared.normalizeServerUrl("http://192.168.1.10:4567"), "ws://192.168.1.10:4567/");
  assert.equal(shared.normalizeServerUrl("192.168.1.10:4567"), "ws://192.168.1.10:4567/");
  assert.equal(shared.normalizeServerUrl("wss://my.server/ws"), "wss://my.server/ws");
  assert.equal(shared.normalizeServerUrl(""), "");
});

test("isLanPacket validates protocol packets strictly", () => {
  assert.equal(
    shared.isLanPacket({
      app: "damebola",
      v: shared.PROTOCOL_VERSION,
      type: "hello",
      id: "u1",
      name: "Ana",
      room: "oficina",
      timestamp: Date.now(),
    }),
    true
  );

  assert.equal(
    shared.isLanPacket({
      app: "otro",
      v: shared.PROTOCOL_VERSION,
      type: "hello",
      id: "u1",
      name: "Ana",
      room: "oficina",
    }),
    false
  );

  assert.equal(
    shared.isLanPacket({
      app: "damebola",
      v: shared.PROTOCOL_VERSION,
      type: "buzz",
      alertId: "a1",
      fromId: "u1",
      fromName: "Ana",
      toId: "u2",
      room: "oficina",
    }),
    true
  );
});

test("alert shape, hex color, and badge label validators work correctly", () => {
  assert.equal(shared.isValidAlertShape("square"), true);
  assert.equal(shared.isValidAlertShape("circle"), true);
  assert.equal(shared.isValidAlertShape("star"), true);
  assert.equal(shared.isValidAlertShape("hexagon"), false);

  assert.equal(shared.sanitizeHexColor("#FF1E1E"), "#ff1e1e");
  assert.equal(shared.sanitizeHexColor("red"), undefined);
  assert.equal(shared.sanitizeHexColor("#123"), undefined);

  assert.equal(shared.sanitizeBadgeLabel("  👑  Jefe  "), "👑 Jefe");
  assert.equal(shared.sanitizeBadgeLabel("   "), undefined);
});
