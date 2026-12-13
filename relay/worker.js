// QuietSync relay: passes watch-together messages between the browsers in a room.
//
// Runs as a Cloudflare Worker with one Durable Object per room. A browser
// connects to wss://<your-worker>/room/<CODE>; every message it sends is passed
// unchanged to the other browsers in the same room. The relay keeps nothing:
// no accounts, no logs, no history. Messages are small JSON objects such as
// {"type":"state","playing":true,"ad":false,"time":1234.5}.
//
// Deploy: see relay/README.md.

const MAX_PEERS = 4;
const MAX_MESSAGE_BYTES = 2048;
const ROOM_PATTERN = /^\/room\/([A-Z0-9]{4,16})$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = ROOM_PATTERN.exec(url.pathname);
    if (!match) return new Response("QuietSync relay. Connect to /room/<CODE>.", { status: 404 });
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const room = env.ROOMS.get(env.ROOMS.idFromName(match[1]));
    return room.fetch(request);
  },
};

export class Room {
  constructor(state) {
    this.state = state;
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

  webSocketMessage(ws, message) {
    if (typeof message !== "string" || message.length > MAX_MESSAGE_BYTES) return;
    if (message === "ping") return ws.send("pong");
    this.broadcast(ws, message);
  }

  webSocketClose(ws) {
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
