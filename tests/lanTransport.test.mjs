import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { LanTransport } = require("../packages/desktop/dist/main/lanTransport.js");

function waitForEvent(emitter, event, predicate = () => true, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(event, handler);
      reject(new Error(`Timeout waiting for event "${event}"`));
    }, timeoutMs);

    function handler(...args) {
      if (predicate(...args)) {
        clearTimeout(timer);
        emitter.off(event, handler);
        resolve(args);
      }
    }

    emitter.on(event, handler);
  });
}

test("LanTransport discovers peers over UDP, sends buzz/reply, and removes peer on bye", async () => {
  // Bind two peers on loopback with explicit targets so tests never depend on LAN firewall
  const peerA = new LanTransport({
    profile: { id: "peer-a", name: "Nico", room: "oficina" },
    port: 0,
    bindAddress: "127.0.0.1",
    heartbeatIntervalMs: 150,
    peerTimeoutMs: 1500,
    broadcastTargets: [],
  });

  await peerA.start();
  const portA = peerA.getBoundPort();

  const peerB = new LanTransport({
    profile: { id: "peer-b", name: "Sofi", room: "oficina" },
    port: 0,
    bindAddress: "127.0.0.1",
    heartbeatIntervalMs: 150,
    peerTimeoutMs: 1500,
    broadcastTargets: [{ address: "127.0.0.1", port: portA }],
  });

  const peerOtherRoom = new LanTransport({
    profile: { id: "peer-c", name: "Lucas", room: "marketing" },
    port: 0,
    bindAddress: "127.0.0.1",
    heartbeatIntervalMs: 150,
    peerTimeoutMs: 1500,
    broadcastTargets: [{ address: "127.0.0.1", port: portA }],
  });

  try {
    const aSeesB = waitForEvent(peerA, "peers", (peers) =>
      peers.some((p) => p.id === "peer-b" && p.name === "Sofi")
    );

    await Promise.all([peerB.start(), peerOtherRoom.start()]);
    await aSeesB;

    // Peer in different room must not appear
    assert.deepEqual(
      peerA.getPeers().map((p) => p.id),
      ["peer-b"]
    );

    // Peer A sends buzz to Peer B using discovered unicast address:port
    const bReceivesBuzz = waitForEvent(peerB, "buzz");
    const alertId = await peerA.sendBuzz("peer-b");
    const [alert] = await bReceivesBuzz;

    assert.equal(alert.id, alertId);
    assert.equal(alert.fromId, "peer-a");
    assert.equal(alert.fromName, "Nico");

    // Peer B replies to Peer A
    const aReceivesReply = waitForEvent(peerA, "reply");
    await peerB.sendReply("peer-a", alertId, "Ahi te doy bola!");
    const [reply] = await aReceivesReply;

    assert.equal(reply.fromId, "peer-b");
    assert.equal(reply.fromName, "Sofi");
    assert.equal(reply.text, "Ahi te doy bola!");

    // Peer B stops and sends bye -> removed from Peer A
    const bRemoved = waitForEvent(peerA, "peers", (peers) => peers.length === 0);
    await peerB.stop();
    await bRemoved;
    assert.deepEqual(peerA.getPeers(), []);
  } finally {
    await Promise.all([peerA.stop(), peerB.stop(), peerOtherRoom.stop()]);
  }
});
