// QuietSync relay: passes watch-together messages between the browsers in a room.
//
// Runs as a Cloudflare Worker with one Durable Object per room. A browser
// connects to wss://<your-worker>/v2/room/<ROOM ID>, where the room id is 32
// hex characters the extension derives from the room code (the code itself
// never reaches the relay). Messages between browsers are end-to-end encrypted
// envelopes, {"t":"e","iv":"…","ct":"…"}; the relay checks their shape and
// passes them on unread. The only messages the relay writes itself are
// {"type":"peer-joined"} and {"type":"peer-left"}. It keeps nothing: no
// accounts, no logs, no history.
//
// Abuse and cost limits:
// - Only browser extensions may connect (Origin chrome-extension://…), and
//   ALLOWED_ORIGINS (a comma-separated list in wrangler.toml [vars]) narrows
//   that to QuietSync's own extension id once it is published.
// - CONNECT_LIMITER (wrangler.toml [[ratelimits]]) caps new connections per IP.
// - At most MAX_PEERS browsers per room, and a per-connection message budget:
//   a sender over budget has messages dropped, then is disconnected.
// - "ping" is answered by Cloudflare without waking the room, so idle rooms
//   cost nothing.
//
// It also serves the invite page at GET /join (see INVITE_PAGE below). Invite
// links carry the room code after "#", which browsers never send to a server,
// so the relay doesn't learn it from them either.
//
// It also takes ad-stats counts that people choose to send from QuietSync's
// stats page (POST /stats) and shows their totals publicly (GET /stats). See
// the Stats class below: only monthly counts per random install id, nothing
// about what anyone watched.
//
// Deploy: see relay/README.md.

const MAX_PEERS = 4; // two people, plus room for a reconnect before the old socket times out
const MAX_MESSAGE_BYTES = 2048;
const ROOM_PATTERN = /^\/v2\/room\/([a-f0-9]{32})$/;
const ENVELOPE_IV = /^[A-Za-z0-9+/]{16}$/; // 12 bytes, base64
const ENVELOPE_CT = /^[A-Za-z0-9+/]{24,1800}={0,2}$/;
// Token bucket per connection: BURST messages at once, refilled at RATE per second.
const BURST = 40;
const RATE = 5;
const MAX_DROPPED = 100; // then the connection is closed

function allowedOrigin(origin, env) {
  if (!origin) return false;
  const list = String((env && env.ALLOWED_ORIGINS) || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length) return list.includes(origin);
  return origin.startsWith("chrome-extension://");
}

// Where people without QuietSync get it: the install page below (GET /get).
// Keep in step with QS_INSTALL_URL in extension/share.js.
const INSTALL_URL = "/get";
// The download: the zip attached to the latest GitHub Release (just the
// extension folder). GitHub counts each download of it. Change both to the Chrome
// Web Store listing once it's published.
const DOWNLOAD_URL = "https://github.com/arouzati/quietsync/releases/latest/download/quietsync.zip";
const SOURCE_URL = "https://github.com/arouzati/quietsync";

const PAGE_STYLE = `
  body { font: 16px/1.5 -apple-system, system-ui, sans-serif; max-width: 560px; margin: 48px auto; padding: 0 20px; color: #222; }
  h1 { font-size: 24px; }
  .hint { color: #5f6368; font-size: 14px; }
  a.button { display: inline-block; background: #0f3460; color: #fff; padding: 10px 16px; border-radius: 8px; text-decoration: none; }
  code { background: #f1f3f4; padding: 1px 5px; border-radius: 4px; }
  ol li { margin-bottom: 10px; }
`;

// Shown to anyone without QuietSync: what it is and how to install it. It
// isn't in the Chrome Web Store yet, so it's loaded by hand. No scripts.
export const GET_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Get QuietSync for Chrome</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<h1>Get QuietSync for Chrome</h1>
<p>QuietSync turns the sound off during ads on Netflix, Hulu, HBO Max, Prime Video and YouTube in Chrome, and lets two people on different computers watch the same show in step. It's free. It sends only a weekly count of ads muted, which you can turn off.</p>
<p>It isn't in the Chrome Web Store yet, so it takes a minute to add by hand, on a computer:</p>
<ol>
  <li><a class="button" href="${DOWNLOAD_URL}">Download QuietSync</a><br>Open the downloaded file to unzip it, if your computer doesn't do that by itself. You get a folder called <code>quietsync</code>.</li>
  <li>In Chrome, type <code>chrome://extensions</code> in the address bar and press Return.</li>
  <li>Turn on <strong>Developer mode</strong> (top right).</li>
  <li>Click <strong>Load unpacked</strong> and choose that <code>quietsync</code> folder.</li>
  <li>Pin it: click the puzzle-piece icon in Chrome's toolbar, then the pin beside QuietSync.</li>
</ol>
<p>Got an invite link from someone? Open it again now: QuietSync picks up the room from it.</p>
<p class="hint">Keep the <code>quietsync</code> folder where it is: Chrome runs QuietSync from it. The code is open at <a href="${SOURCE_URL}">github.com/arouzati/quietsync</a>.</p>
</body>
</html>
`;

// Shown to whoever opens an invite link. With QuietSync installed, its
// invite.js content script hides #install, shows #installed, and opens the
// Watch together page. No scripts of its own, nothing loaded from elsewhere.
export const INVITE_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Watch together with QuietSync</title>
<style>${PAGE_STYLE}
  #installed { padding: 12px 14px; border-radius: 8px; background: #e6f4ea; }
</style>
</head>
<body>
<h1>You're invited to watch together</h1>
<p>Your partner wants to watch a show with you using QuietSync, a Chrome extension that keeps two people's players in step and mutes the ads. You each use your own streaming account.</p>
<p id="installed" hidden></p>
<div id="install">
  <p><strong>1.</strong> Get QuietSync for Chrome on a computer.</p>
  <p><a class="button" href="${INSTALL_URL}">Get QuietSync</a></p>
  <p><strong>2.</strong> Open this invite link again, from the message your partner sent. QuietSync picks up the room from it.</p>
</div>
<p class="hint">The room code is only in your link, after the #. This page's server never receives it, and what the two of you send each other is end-to-end encrypted.</p>
</body>
</html>
`;

const INVITE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "public, max-age=300",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/stats") return handleStats(request, env);
    const page = url.pathname === "/join" ? INVITE_PAGE : url.pathname === "/get" ? GET_PAGE : null;
    if (page && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(request.method === "HEAD" ? null : page, { headers: INVITE_HEADERS });
    }
    const match = ROOM_PATTERN.exec(url.pathname);
    if (!match) return new Response("QuietSync relay.", { status: 404 });
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    if (!allowedOrigin(request.headers.get("Origin"), env)) {
      return new Response("Forbidden", { status: 403 });
    }
    if (env.CONNECT_LIMITER) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.CONNECT_LIMITER.limit({ key: ip });
      if (!success) return new Response("Too many connections, try again in a minute", { status: 429 });
    }
    const room = env.ROOMS.get(env.ROOMS.idFromName(match[1]));
    return room.fetch(request);
  },
};

// The relay checks an envelope's shape and passes on a normalized copy, so
// nothing but {t, iv, ct} ever reaches the other browsers.
export function checkEnvelope(message) {
  if (typeof message !== "string" || message.length > MAX_MESSAGE_BYTES) return null;
  let env;
  try {
    env = JSON.parse(message);
  } catch {
    return null;
  }
  if (!env || env.t !== "e" || !ENVELOPE_IV.test(env.iv) || !ENVELOPE_CT.test(env.ct)) return null;
  return JSON.stringify({ t: "e", iv: env.iv, ct: env.ct });
}

// ---------------------------------------------------------------------------
// Ad stats people choose to send. One Durable Object ("all") keeps, per
// install and month, the latest counts sent ({breaks, seconds, services}),
// and running totals per month. Sending again replaces that install's month,
// so nothing is counted twice. GET /stats shows only the totals.

export const STATS_SERVICES = ["Netflix", "YouTube", "Hulu", "HBO Max", "Prime Video"];
const STATS_MAX_BYTES = 2048;
const STATS_MAX_BREAKS = 3000; // in one month: about 100 a day
const STATS_MAX_BREAK_SECONDS = 15 * 60; // the extension caps a break at this
const STATS_MIN_INTERVAL_MS = 60 * 1000; // per install
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

const STATS_HEADERS = { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

// The counts in a POST /stats body, cleaned, or null if anything is off.
// now: the current time, so months from the future or long ago are refused.
export function cleanStats(body, now = new Date()) {
  if (typeof body !== "string" || body.length > STATS_MAX_BYTES) return null;
  let msg;
  try {
    msg = JSON.parse(body);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object" || !/^[a-f0-9]{32}$/.test(msg.id)) return null;
  if (typeof msg.v !== "string" || !/^\d{1,3}(\.\d{1,3}){0,3}$/.test(msg.v)) return null;
  if (!msg.months || typeof msg.months !== "object") return null;
  const thisMonth = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const months = {};
  const entries = Object.entries(msg.months);
  if (entries.length === 0 || entries.length > 2) return null;
  for (const [key, m] of entries) {
    const k = MONTH.exec(key);
    if (!k || !m || typeof m !== "object") return null;
    const age = thisMonth - (Number(k[1]) * 12 + Number(k[2]) - 1);
    if (age < -1 || age > 1) return null; // this month or last (a day's leeway for time zones)
    const breaks = m.breaks;
    const seconds = m.seconds;
    if (!Number.isInteger(breaks) || breaks < 0 || breaks > STATS_MAX_BREAKS) return null;
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > breaks * STATS_MAX_BREAK_SECONDS) return null;
    const services = {};
    let sum = 0;
    for (const [name, n] of Object.entries(m.services || {})) {
      if (!STATS_SERVICES.includes(name) || !Number.isInteger(n) || n < 0) return null;
      services[name] = n;
      sum += n;
    }
    if (sum !== breaks) return null;
    months[key] = { breaks, seconds, services };
  }
  return { id: msg.id, v: msg.v, months };
}

async function handleStats(request, env) {
  if (request.method === "GET" || request.method === "HEAD") {
    const res = await env.STATS.get(env.STATS.idFromName("all")).fetch(new Request("https://stats/summary"));
    return new Response(request.method === "HEAD" ? null : await res.text(), {
      headers: { ...STATS_HEADERS, "Access-Control-Allow-Origin": "*" },
    });
  }
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  const origin = request.headers.get("Origin") || "";
  if (!allowedOrigin(origin, env)) return new Response("Forbidden", { status: 403 });
  const cors = { ...STATS_HEADERS, "Access-Control-Allow-Origin": origin };
  if (env.CONNECT_LIMITER) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.CONNECT_LIMITER.limit({ key: `stats:${ip}` });
    if (!success) return new Response('{"ok":false,"error":"busy"}', { status: 429, headers: cors });
  }
  const stats = cleanStats(await request.text());
  if (!stats) return new Response('{"ok":false,"error":"invalid"}', { status: 400, headers: cors });
  const res = await env.STATS.get(env.STATS.idFromName("all")).fetch(
    new Request("https://stats/record", { method: "POST", body: JSON.stringify(stats) })
  );
  return new Response(await res.text(), { status: res.status, headers: cors });
}

const add = (total, m, sign) => {
  total.breaks += sign * m.breaks;
  total.seconds += sign * m.seconds;
  for (const [name, n] of Object.entries(m.services)) {
    total.services[name] = (total.services[name] || 0) + sign * n;
    if (!total.services[name]) delete total.services[name];
  }
};

export class Stats {
  constructor(state) {
    this.storage = state.storage;
    this.chain = Promise.resolve(); // one update at a time
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/summary") return Response.json(await this.summary());
    if (url.pathname === "/record" && request.method === "POST") {
      const stats = JSON.parse(await request.text());
      const result = (this.chain = this.chain.then(() => this.record(stats), () => this.record(stats)));
      return Response.json(await result);
    }
    return new Response("Not found", { status: 404 });
  }

  // Replace this install's counts for each month it sent, and move the totals by the difference.
  async record({ id, v, months }, now = Date.now()) {
    const last = await this.storage.get(`last:${id}`);
    if (last && now - last < STATS_MIN_INTERVAL_MS) return { ok: true, note: "too soon; kept the last counts" };
    for (const [month, m] of Object.entries(months)) {
      const key = `r:${month}:${id}`;
      const before = await this.storage.get(key);
      const total = (await this.storage.get(`t:${month}`)) || { people: 0, breaks: 0, seconds: 0, services: {} };
      if (before) add(total, before, -1);
      else total.people += 1;
      add(total, m, 1);
      await this.storage.put(key, { ...m, v });
      await this.storage.put(`t:${month}`, total);
    }
    await this.storage.put(`last:${id}`, now);
    return { ok: true };
  }

  async summary() {
    const months = {};
    for (const [key, total] of await this.storage.list({ prefix: "t:" })) months[key.slice(2)] = total;
    const all = { people: 0, breaks: 0, seconds: 0, services: {} };
    const everyone = new Set();
    for (const [key] of await this.storage.list({ prefix: "r:" })) everyone.add(key.split(":")[2]);
    for (const t of Object.values(months)) add(all, t, 1);
    all.people = everyone.size;
    return {
      note: "Counts QuietSync sends once a week (people can turn it off on its stats page) or when someone clicks Send my stats now. Self-reported.",
      allTime: all,
      months,
    };
  }
}

export class Room {
  constructor(state) {
    this.state = state;
    this.budgets = new Map(); // socket -> { tokens, at, dropped }; resets if the room hibernates
    // Answer "ping" with "pong" at Cloudflare's edge without waking this object.
    if (typeof WebSocketRequestResponsePair !== "undefined" && state.setWebSocketAutoResponse) {
      state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }
  }

  async fetch() {
    if (this.state.getWebSockets().length >= MAX_PEERS) {
      return new Response("Room is full", { status: 409 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    // Hibernation API: the room sleeps between messages, so an idle room costs nothing.
    this.state.acceptWebSocket(server);
    this.broadcast(server, JSON.stringify({ type: "peer-joined" }));
    return new Response(null, { status: 101, webSocket: client });
  }

  // false if this socket is over its message budget.
  spend(ws) {
    const now = Date.now();
    let b = this.budgets.get(ws);
    if (!b) this.budgets.set(ws, (b = { tokens: BURST, at: now, dropped: 0 }));
    b.tokens = Math.min(BURST, b.tokens + ((now - b.at) / 1000) * RATE);
    b.at = now;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return true;
    }
    if (++b.dropped > MAX_DROPPED) {
      try {
        ws.close(1008, "Too many messages");
      } catch {}
    }
    return false;
  }

  webSocketMessage(ws, message) {
    if (message === "ping") return ws.send("pong"); // when auto-response isn't available
    if (!this.spend(ws)) return;
    const envelope = checkEnvelope(message);
    if (envelope) this.broadcast(ws, envelope);
  }

  webSocketClose(ws) {
    this.budgets.delete(ws);
    this.broadcast(ws, JSON.stringify({ type: "peer-left" }));
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }

  broadcast(from, message) {
    for (const peer of this.state.getWebSockets()) {
      if (peer === from) continue;
      try {
        peer.send(message);
      } catch {}
    }
  }
}
