// The relay's forwarding and abuse rules (relay/worker.js), checked without
// Cloudflare: the Room class is driven with stand-in sockets.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const protocol = require("../extension/protocol.js");

const load = () => import(pathToFileURL(path.resolve(__dirname, "..", "relay", "worker.js")));

function fakeSocket() {
  return { sent: [], closed: null, send(m) { this.sent.push(m); }, close(code) { this.closed = code; } };
}

function roomWith(sockets) {
  return { getWebSockets: () => sockets };
}

async function envelope(msg = { type: "control", action: "pause" }) {
  const { key } = await protocol.qsDeriveRoom("ABCDEFGH23");
  return protocol.qsSeal(key, msg);
}

test("encrypted envelopes go to everyone else in the room, not back to the sender", async () => {
  const { Room } = await load();
  const [a, b, c] = [fakeSocket(), fakeSocket(), fakeSocket()];
  const room = new Room(roomWith([a, b, c]));
  const e = await envelope();
  room.webSocketMessage(a, e);
  assert.deepEqual(a.sent, []);
  assert.deepEqual(b.sent, [e]);
  assert.deepEqual(c.sent, [e]);
});

test("anything that isn't an envelope is dropped, so a peer can't fake the relay's own notices", async () => {
  const { Room } = await load();
  const [a, b] = [fakeSocket(), fakeSocket()];
  const room = new Room(roomWith([a, b]));
  for (const m of [
    '{"type":"control","action":"pause"}',
    '{"type":"peer-left"}',
    '{"t":"e","iv":"short","ct":"AAAAAAAAAAAAAAAAAAAAAAAAAAAA"}',
    '{"t":"e","iv":"AAAAAAAAAAAAAAAA","ct":"<script>alert(1)</script>AAAAAAAAAAAA"}',
    "not json",
    "x".repeat(5000),
  ]) room.webSocketMessage(a, m);
  assert.deepEqual(b.sent, []);
});

test("extra fields on an envelope are stripped before forwarding", async () => {
  const { Room } = await load();
  const [a, b] = [fakeSocket(), fakeSocket()];
  const e = JSON.parse(await envelope());
  new Room(roomWith([a, b])).webSocketMessage(a, JSON.stringify({ ...e, type: "peer-left" }));
  assert.deepEqual(b.sent.map(JSON.parse), [e]);
});

test("ping is answered, not forwarded", async () => {
  const { Room } = await load();
  const [a, b] = [fakeSocket(), fakeSocket()];
  new Room(roomWith([a, b])).webSocketMessage(a, "ping");
  assert.deepEqual(a.sent, ["pong"]);
  assert.deepEqual(b.sent, []);
});

test("a flooding sender is throttled, then disconnected", async () => {
  const { Room } = await load();
  const [a, b] = [fakeSocket(), fakeSocket()];
  const room = new Room(roomWith([a, b]));
  const e = await envelope();
  for (let i = 0; i < 500; i++) room.webSocketMessage(a, e);
  assert.ok(b.sent.length <= 45, `forwarded ${b.sent.length}`);
  assert.equal(a.closed, 1008);
});

test("leaving tells the others", async () => {
  const { Room } = await load();
  const [a, b] = [fakeSocket(), fakeSocket()];
  new Room(roomWith([a, b])).webSocketClose(a);
  assert.deepEqual(b.sent, ['{"type":"peer-left"}']);
});

test("only extension WebSocket requests to /v2/room/<32 hex> reach a room", async () => {
  const worker = (await load()).default;
  const env = { ROOMS: { idFromName: (n) => n, get: () => ({ fetch: () => new Response("room") }) } };
  const id = "0123456789abcdef0123456789abcdef";
  const ext = { headers: { Upgrade: "websocket", Origin: "chrome-extension://abcdefghijklmnop" } };
  const status = async (url, init, e = env) => (await worker.fetch(new Request(url, init), e)).status;
  assert.equal(await status("https://r.example/", ext), 404);
  assert.equal(await status("https://r.example/room/ABCDEFGH", ext), 404); // old, unencrypted protocol
  assert.equal(await status(`https://r.example/v2/room/${id.toUpperCase()}`, ext), 404);
  assert.equal(await status(`https://r.example/v2/room/${id}`), 426);
  assert.equal(await status(`https://r.example/v2/room/${id}`, { headers: { Upgrade: "websocket" } }), 403);
  assert.equal(
    await status(`https://r.example/v2/room/${id}`, { headers: { Upgrade: "websocket", Origin: "https://evil.example" } }),
    403
  );
  assert.equal(await (await worker.fetch(new Request(`https://r.example/v2/room/${id}`, ext), env)).text(), "room");
  // ALLOWED_ORIGINS narrows it to the published extension.
  const pinned = { ...env, ALLOWED_ORIGINS: "chrome-extension://quietsyncid" };
  assert.equal(await status(`https://r.example/v2/room/${id}`, ext, pinned), 403);
  const ours = { headers: { Upgrade: "websocket", Origin: "chrome-extension://quietsyncid" } };
  assert.equal(await status(`https://r.example/v2/room/${id}`, ours, pinned), 200);
});

test("too many new connections from one address are refused", async () => {
  const worker = (await load()).default;
  let n = 0;
  const env = {
    ROOMS: { idFromName: (x) => x, get: () => ({ fetch: () => new Response("room") }) },
    CONNECT_LIMITER: { limit: async () => ({ success: ++n <= 2 }) },
  };
  const req = () =>
    new Request("https://r.example/v2/room/0123456789abcdef0123456789abcdef", {
      headers: { Upgrade: "websocket", Origin: "chrome-extension://x" },
    });
  assert.equal((await worker.fetch(req(), env)).status, 200);
  assert.equal((await worker.fetch(req(), env)).status, 200);
  assert.equal((await worker.fetch(req(), env)).status, 429);
});

test("protocol: whitelist rebuilds partner messages and rejects the rest", () => {
  const { qsCleanMessage: clean } = protocol;
  assert.deepEqual(clean({ type: "control", action: "pause", extra: "<img>" }), { type: "control", action: "pause" });
  assert.equal(clean({ type: "control", action: "seek" }), null);
  assert.equal(clean({ type: "peer-left" }), null);
  assert.equal(clean({ type: "state", service: "Net flix", page: "x" }), null);
  assert.deepEqual(
    clean({ type: "state", service: "netflix", page: "www.netflix.com/watch/1", ad: "yes", playing: true, time: Infinity }),
    { type: "state", service: "netflix", page: "www.netflix.com/watch/1", ad: false, playing: true, waiting: false, time: null }
  );
  assert.equal(clean({ type: "state", service: "netflix", page: "x".repeat(600) }), null);
});

test("protocol: codes, relay addresses and encryption", async () => {
  const p = protocol;
  const code = p.qsNewCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{10}$/);
  assert.equal(p.qsValidCode("ABC123"), false); // too short to resist guessing
  assert.equal(p.qsValidCode(p.qsNormalizeCode("abcd-efgh")), true);
  assert.equal(p.qsRelayUrlAllowed("wss://relay.example"), true);
  assert.equal(p.qsRelayUrlAllowed("ws://relay.example"), false); // no plain text over the internet
  assert.equal(p.qsRelayUrlAllowed("ws://127.0.0.1:8787"), true);
  assert.equal(p.qsRelayUrlAllowed("https://relay.example"), false);
  assert.equal(p.qsRelayUrlAllowed("wss://user:pw@relay.example"), false);
  const one = await p.qsDeriveRoom("ABCDEFGH23");
  const two = await p.qsDeriveRoom("ABCDEFGH24");
  assert.match(one.roomId, /^[a-f0-9]{32}$/);
  assert.notEqual(one.roomId, two.roomId);
  const sealed = JSON.parse(await p.qsSeal(one.key, { type: "hello" }));
  assert.deepEqual(await p.qsOpen(one.key, sealed), { type: "hello" });
  assert.equal(await p.qsOpen(two.key, sealed), null);
  const tampered = { ...sealed, ct: sealed.ct.slice(0, -4) + (sealed.ct.endsWith("AAAA") ? "BBBB" : "AAAA") };
  assert.equal(await p.qsOpen(one.key, tampered), null);
});

test("GET /join serves the invite page, locked down, with nothing about the room in it", async () => {
  const mod = await load();
  const res = await mod.default.fetch(new Request("https://r.example/join"), {});
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type"), /^text\/html/);
  assert.match(res.headers.get("Content-Security-Policy"), /default-src 'none'/);
  assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
  const html = await res.text();
  assert.equal(html, mod.INVITE_PAGE);
  assert.match(html, /id="install"/);
  assert.match(html, /id="installed" hidden/);
  assert.doesNotMatch(html, /<script/i);
  // The install link goes to the relay's own install page, as the extension's does.
  assert.ok(html.includes('href="/get"'));
  assert.ok(require("../extension/share.js").QS_INSTALL_URL.endsWith("/get"));
  const post = await mod.default.fetch(new Request("https://r.example/join", { method: "POST" }), {});
  assert.equal(post.status, 404);
});

test("GET /get serves the install page for newcomers: download link and Load unpacked steps, no scripts", async () => {
  const mod = await load();
  const res = await mod.default.fetch(new Request("https://r.example/get"), {});
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Security-Policy"), /default-src 'none'/);
  const html = await res.text();
  assert.equal(html, mod.GET_PAGE);
  assert.doesNotMatch(html, /<script/i);
  assert.ok(html.includes('href="https://github.com/arouzati/quietsync/releases/latest/download/quietsync.zip"'));
  assert.match(html, /chrome:\/\/extensions/);
  assert.match(html, /Developer mode/);
  assert.match(html, /Load unpacked/);
  const head = await mod.default.fetch(new Request("https://r.example/get", { method: "HEAD" }), {});
  assert.equal(head.status, 200);
  const post = await mod.default.fetch(new Request("https://r.example/get", { method: "POST" }), {});
  assert.equal(post.status, 404);
});

// Ad stats people choose to send (POST /stats) and their public totals (GET /stats).
function memoryStorage() {
  const m = new Map();
  return {
    async get(k) { return structuredClone(m.get(k)); },
    async put(k, v) { m.set(k, structuredClone(v)); },
    async list({ prefix }) { return new Map([...m].filter(([k]) => k.startsWith(prefix)).sort()); },
  };
}

const ID_A = "a".repeat(32);
const ID_B = "b".repeat(32);
const NOW = new Date(Date.UTC(2026, 11, 15));
const body = (over = {}) => JSON.stringify({
  id: ID_A, v: "0.9.0",
  months: { "2026-12": { breaks: 3, seconds: 120, services: { Netflix: 2, Hulu: 1 } } },
  ...over,
});

test("stats: only well-formed counts for this month or last are accepted", async () => {
  const { cleanStats } = await load();
  assert.deepEqual(cleanStats(body(), NOW), {
    id: ID_A, v: "0.9.0", months: { "2026-12": { breaks: 3, seconds: 120, services: { Netflix: 2, Hulu: 1 } } },
  });
  const bad = [
    "not json",
    body({ id: "short" }),
    body({ v: "<b>" }),
    body({ months: {} }),
    body({ months: { "2025-01": { breaks: 1, seconds: 1, services: { Netflix: 1 } } } }), // long ago
    body({ months: { "2027-06": { breaks: 1, seconds: 1, services: { Netflix: 1 } } } }), // future
    body({ months: { "2026-12": { breaks: 1, seconds: 1, services: { Bogus: 1 } } } }),
    body({ months: { "2026-12": { breaks: 2, seconds: 1, services: { Netflix: 1 } } } }), // don't add up
    body({ months: { "2026-12": { breaks: 1, seconds: 99999, services: { Netflix: 1 } } } }), // too long
    body({ months: { "2026-12": { breaks: 1e6, seconds: 0, services: { Netflix: 1e6 } } } }),
    body({ months: { "2026-12": { breaks: 1.5, seconds: 0, services: { Netflix: 1.5 } } } }),
    "x".repeat(3000),
  ];
  for (const b of bad) assert.equal(cleanStats(b, NOW), null, b.slice(0, 120));
});

test("stats: sending again replaces that install's month, so nothing is counted twice", async () => {
  const { Stats, cleanStats } = await load();
  const stats = new Stats({ storage: memoryStorage() });
  const t0 = Date.now();
  await stats.record(cleanStats(body(), NOW), t0);
  await stats.record(cleanStats(body({ months: { "2026-12": { breaks: 5, seconds: 300, services: { Netflix: 5 } } } }), NOW), t0 + 120000);
  await stats.record(cleanStats(body({ id: ID_B }), NOW), t0);
  const s = await stats.summary();
  assert.deepEqual(s.months["2026-12"], { people: 2, breaks: 8, seconds: 420, services: { Netflix: 7, Hulu: 1 } });
  assert.equal(s.allTime.people, 2);
  assert.equal(s.allTime.breaks, 8);
  assert.doesNotMatch(JSON.stringify(s), new RegExp(ID_A)); // no install ids in the public totals

  // Within a minute of the last send, an install's counts aren't changed.
  const r = await stats.record(cleanStats(body({ months: { "2026-12": { breaks: 99, seconds: 0, services: { Netflix: 99 } } } }), NOW), t0 + 130000);
  assert.ok(r.ok);
  assert.equal((await stats.summary()).months["2026-12"].breaks, 8);
});

test("stats: POST needs an extension origin; GET shows the totals to anyone", async () => {
  const mod = await load();
  const stats = new mod.Stats({ storage: memoryStorage() });
  const env = { STATS: { idFromName: () => "all", get: () => stats } };
  const post = (origin, b = body()) => mod.default.fetch(new Request("https://r.example/stats", {
    method: "POST", body: b, headers: origin ? { Origin: origin } : {},
  }), env);
  assert.equal((await post("https://evil.example")).status, 403);
  assert.equal((await post(null)).status, 403);
  assert.equal((await post("chrome-extension://abc", "nope")).status, 400);
  const ok = await post("chrome-extension://abc", body({ months: { [new Date().toISOString().slice(0, 7)]: { breaks: 1, seconds: 30, services: { Netflix: 1 } } } }));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("Access-Control-Allow-Origin"), "chrome-extension://abc");
  const get = await mod.default.fetch(new Request("https://r.example/stats"), env);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("Access-Control-Allow-Origin"), "*");
  const totals = await get.json();
  assert.equal(totals.allTime.people, 1);
  assert.equal(totals.allTime.breaks, 1);
  assert.equal((await mod.default.fetch(new Request("https://r.example/stats", { method: "DELETE" }), env)).status, 404);
});
