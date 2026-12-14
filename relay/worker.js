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

// Where people without QuietSync get it. Keep in step with QS_INSTALL_URL in
// extension/share.js.
const INSTALL_URL = "https://github.com/arouzati/quietsync";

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
<style>
  body { font: 16px/1.5 -apple-system, system-ui, sans-serif; max-width: 520px; margin: 48px auto; padding: 0 20px; color: #222; }
  h1 { font-size: 24px; }
  .hint { color: #5f6368; font-size: 14px; }
  a.button { display: inline-block; background: #0f3460; color: #fff; padding: 10px 16px; border-radius: 8px; text-decoration: none; }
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
    if (url.pathname === "/join" && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(request.method === "HEAD" ? null : INVITE_PAGE, { headers: INVITE_HEADERS });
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
