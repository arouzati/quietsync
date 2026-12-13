// The relay's forwarding rules (relay/worker.js), checked without Cloudflare:
// the Room class is driven with stand-in sockets.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.resolve(__dirname, "..", "relay", "worker.js")));

function fakeSocket() {
  return { sent: [], send(m) { this.sent.push(m); } };
}

function roomWith(sockets) {
  return { getWebSockets: () => sockets };
}

test("messages go to everyone else in the room, not back to the sender", async () => {
  const { Room } = await load();
  const [a, b, c] = [fakeSocket(), fakeSocket(), fakeSocket()];
  const room = new Room(roomWith([a, b, c]));
  room.webSocketMessage(a, '{"type":"control","action":"pause"}');
  assert.deepEqual(a.sent, []);
  assert.deepEqual(b.sent, ['{"type":"control","action":"pause"}']);
  assert.deepEqual(c.sent, ['{"type":"control","action":"pause"}']);
});

test("ping is answered, not forwarded; oversized messages are dropped", async () => {
  const { Room } = await load();
  const [a, b] = [fakeSocket(), fakeSocket()];
  const room = new Room(roomWith([a, b]));
  room.webSocketMessage(a, "ping");
  room.webSocketMessage(a, "x".repeat(5000));
  assert.deepEqual(a.sent, ["pong"]);
  assert.deepEqual(b.sent, []);
});

test("leaving tells the others", async () => {
  const { Room } = await load();
  const [a, b] = [fakeSocket(), fakeSocket()];
  new Room(roomWith([a, b])).webSocketClose(a);
  assert.deepEqual(b.sent, ['{"type":"peer-left"}']);
});

test("only /room/<CODE> WebSocket requests reach a room", async () => {
  const worker = (await load()).default;
  const env = { ROOMS: { idFromName: (n) => n, get: () => ({ fetch: () => new Response("room") }) } };
  const ws = { headers: { Upgrade: "websocket" } };
  assert.equal((await worker.fetch(new Request("https://r.example/", ws), env)).status, 404);
  assert.equal((await worker.fetch(new Request("https://r.example/room/ab", ws), env)).status, 404);
  assert.equal((await worker.fetch(new Request("https://r.example/room/ABCD"), env)).status, 426);
  assert.equal(await (await worker.fetch(new Request("https://r.example/room/ABCD", ws), env)).text(), "room");
});
