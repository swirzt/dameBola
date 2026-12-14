import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { DameBolaServer } = require("../packages/server/dist/server.js");
const { ServerTransport } = require("../packages/desktop/dist/main/serverTransport.js");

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

test("DameBolaServer + ServerTransport end-to-end presence, buzz, reply, room isolation", async () => {
  const server = new DameBolaServer({
    port: 0,
    host: "127.0.0.1",
    token: "secret-123",
    logger: () => {},
  });

  const { port } = await server.start();
  const serverUrl = `ws://127.0.0.1:${port}`;

  const alice = new ServerTransport({
    profile: { id: "alice", name: "Alice", room: "oficina" },
    serverUrl,
    token: "secret-123",
  });

  const bob = new ServerTransport({
    profile: { id: "bob", name: "Bob", room: "oficina" },
    serverUrl,
    token: "secret-123",
  });

  const charlieOtherRoom = new ServerTransport({
    profile: { id: "charlie", name: "Charlie", room: "otro-equipo" },
    serverUrl,
    token: "secret-123",
  });

  try {
    await alice.start();
    const aliceSeesBob = waitForEvent(alice, "peers", (peers) =>
      peers.some((p) => p.id === "bob")
    );
    const bobSeesAlice = waitForEvent(bob, "peers", (peers) =>
      peers.some((p) => p.id === "alice")
    );

    await Promise.all([bob.start(), charlieOtherRoom.start()]);
    await Promise.all([aliceSeesBob, bobSeesAlice]);

    // Room isolation check
    assert.deepEqual(
      alice.getPeers().map((p) => p.id),
      ["bob"]
    );
    assert.deepEqual(charlieOtherRoom.getPeers(), []);

    // Health endpoint check
    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.clients, 3);
    assert.equal(healthJson.rooms, 2);

    // Alice sends buzz WITH message to Bob
    const bobReceivesBuzz = waitForEvent(bob, "buzz");
    const alertId = await alice.sendBuzz("bob", "Conectate a Teams");
    const [receivedAlert] = await bobReceivesBuzz;

    assert.equal(receivedAlert.id, alertId);
    assert.equal(receivedAlert.fromId, "alice");
    assert.equal(receivedAlert.fromName, "Alice");
    assert.equal(receivedAlert.message, "Conectate a Teams");

    // Bob replies "Ya voy!"
    const aliceReceivesReply = waitForEvent(alice, "reply");
    await bob.sendReply("alice", alertId, "Ya voy!");
    const [reply] = await aliceReceivesReply;

    assert.equal(reply.fromId, "bob");
    assert.equal(reply.fromName, "Bob");
    assert.equal(reply.text, "Ya voy!");

    // Unauthorized client rejected
    const intruder = new ServerTransport({
      profile: { id: "intruder", name: "Intruder", room: "oficina" },
      serverUrl,
      token: "wrong-token",
    });
    const intruderErr = waitForEvent(intruder, "error");
    await intruder.start();
    const [errMsg] = await intruderErr;
    assert.match(errMsg, /Token/i);
    await intruder.stop();

    // Disconnect removes Bob from Alice's peer list
    const bobGone = waitForEvent(alice, "peers", (peers) => peers.length === 0);
    await bob.stop();
    await bobGone;
    assert.deepEqual(alice.getPeers(), []);
  } finally {
    await Promise.all([alice.stop(), bob.stop(), charlieOtherRoom.stop()]);
    await server.stop();
  }
});

test("DameBolaServer broadcast buzz (toId: '*') notifies all peers in the same room only", async () => {
  const server = new DameBolaServer({
    port: 0,
    host: "127.0.0.1",
    logger: () => {},
  });

  const { port } = await server.start();
  const serverUrl = `ws://127.0.0.1:${port}`;

  const alice = new ServerTransport({
    profile: { id: "alice", name: "Alice", room: "oficina" },
    serverUrl,
  });
  const bob = new ServerTransport({
    profile: { id: "bob", name: "Bob", room: "oficina" },
    serverUrl,
  });
  const carol = new ServerTransport({
    profile: { id: "carol", name: "Carol", room: "oficina" },
    serverUrl,
  });
  const daveOtherRoom = new ServerTransport({
    profile: { id: "dave", name: "Dave", room: "otra" },
    serverUrl,
  });

  try {
    const aliceReady = waitForEvent(alice, "peers", (peers) => peers.length === 2);
    await Promise.all([alice.start(), bob.start(), carol.start(), daveOtherRoom.start()]);
    await aliceReady;

    let aliceGotSelf = false;
    let daveGotOtherRoom = false;
    alice.on("buzz", () => {
      aliceGotSelf = true;
    });
    daveOtherRoom.on("buzz", () => {
      daveGotOtherRoom = true;
    });

    const bobBuzz = waitForEvent(bob, "buzz");
    const carolBuzz = waitForEvent(carol, "buzz");

    await alice.sendBuzz("*", "Arranca la daily!");

    const [[bobAlert], [carolAlert]] = await Promise.all([bobBuzz, carolBuzz]);
    assert.equal(bobAlert.fromName, "Alice");
    assert.equal(bobAlert.message, "Arranca la daily!");
    assert.equal(carolAlert.fromName, "Alice");
    assert.equal(carolAlert.message, "Arranca la daily!");

    // Small settle window to confirm neither sender nor other room received it
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(aliceGotSelf, false);
    assert.equal(daveGotOtherRoom, false);
  } finally {
    await Promise.all([alice.stop(), bob.stop(), carol.stop(), daveOtherRoom.stop()]);
    await server.stop();
  }
});
