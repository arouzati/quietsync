// QuietSync watch together: the wire protocol, shared by background.js (via
// importScripts) and the tests.
//
// Security model
// - The room code is the shared secret. It never leaves the browser: from it we
//   derive (PBKDF2-SHA256) a room id, which is all the relay sees, and an
//   AES-GCM key. Every message between partners is encrypted with that key, so
//   the relay, or anyone on a custom relay, sees only ciphertext and cannot
//   learn what you watch or inject play/pause into a room.
// - Only "peer-joined" and "peer-left" come from the relay itself, in plain
//   text. The relay forwards nothing else that isn't an encrypted envelope, so
//   a partner cannot fake them.
// - Every decrypted message is rebuilt from a whitelist (cleanMessage) before
//   it reaches a player tab, so nothing unexpected gets through even from
//   someone who has the code.

const QS_PROTOCOL = 2;
const QS_ROOM_PATH = "/v2/room/";
const QS_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I mix-ups
const QS_CODE_LENGTH = 10; // 32^10 = 2^50 possible codes from "Start a room"
const QS_CODE_PATTERN = /^[A-Z0-9]{8,16}$/;
const QS_PBKDF2_ITERATIONS = 200000;
const QS_SALT = "quietsync-room-v2";
const QS_MAX_TIME = 7 * 24 * 3600; // seconds; longer than any show

function qsNewCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(QS_CODE_LENGTH));
  // 256 is a multiple of 32, so this has no modulo bias.
  return [...bytes].map((b) => QS_CODE_CHARS[b % QS_CODE_CHARS.length]).join("");
}

function qsNormalizeCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function qsValidCode(code) {
  return QS_CODE_PATTERN.test(code);
}

// Custom relays must use TLS (wss://). Plain ws:// is allowed only to this
// machine, for running a relay locally and for the tests.
function qsRelayUrlAllowed(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password || u.search || u.hash) return false;
  if (u.protocol === "wss:") return true;
  return u.protocol === "ws:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
}

function qsToBase64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function qsFromBase64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// { roomId: 32 hex chars for the relay URL, key: AES-GCM CryptoKey }
async function qsDeriveRoom(code) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(QS_SALT), iterations: QS_PBKDF2_ITERATIONS },
      base,
      384
    )
  );
  const key = await crypto.subtle.importKey("raw", bits.slice(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
  const roomId = [...bits.slice(32, 48)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { roomId, key };
}

async function qsSeal(key, msg) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(msg));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  return JSON.stringify({ t: "e", iv: qsToBase64(iv), ct: qsToBase64(ct) });
}

// The decrypted message, or null if it isn't one of ours.
async function qsOpen(key, env) {
  try {
    if (!env || env.t !== "e" || typeof env.iv !== "string" || typeof env.ct !== "string") return null;
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: qsFromBase64(env.iv) },
      key,
      qsFromBase64(env.ct)
    );
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return null;
  }
}

function qsShortString(v, max, pattern) {
  return typeof v === "string" && v.length <= max && (!pattern || pattern.test(v)) ? v : null;
}

// A show position in seconds, or null.
function qsShowTime(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= -60 && v <= QS_MAX_TIME ? v : null;
}

// A wall-clock time in ms (Date.now()), or null.
function qsSentAt(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1e14 ? v : null;
}

// Rebuild a partner message from known fields only; null if it isn't valid.
function qsCleanMessage(msg) {
  if (!msg || typeof msg !== "object") return null;
  switch (msg.type) {
    case "hello":
    case "here":
      return { type: msg.type };
    case "control": {
      if (msg.action !== "play" && msg.action !== "pause") return null;
      const clean = { type: "control", action: msg.action };
      const time = qsShowTime(msg.time);
      if (time !== null) clean.time = time; // pause: where the pauser stopped
      const sentAt = qsSentAt(msg.sentAt);
      if (sentAt !== null) clean.sentAt = sentAt; // sender's clock, for the pilot log
      return clean;
    }
    case "skip": {
      // Netflix's Skip intro / Skip recap: where the presser landed.
      if (msg.kind !== "intro" && msg.kind !== "recap") return null;
      const time = qsShowTime(msg.time);
      return time === null ? null : { type: "skip", kind: msg.kind, time };
    }
    case "next": {
      // Netflix's next-episode button: from one title id to the next.
      const from = qsShortString(msg.from, 20, /^\d+$/);
      const to = qsShortString(msg.to, 20, /^\d+$/);
      return from === null || to === null || from === to ? null : { type: "next", from, to };
    }
    case "state": {
      const service = qsShortString(msg.service, 32, /^[a-z0-9-]+$/);
      const page = qsShortString(msg.page, 512);
      if (service === null || page === null) return null;
      const time = qsShowTime(msg.time);
      return {
        type: "state",
        service,
        page,
        ad: msg.ad === true,
        playing: msg.playing === true,
        waiting: msg.waiting === true,
        time,
      };
    }
    default:
      return null;
  }
}

// Messages only the relay itself sends.
function qsRelayNotice(msg) {
  return msg && (msg.type === "peer-joined" || msg.type === "peer-left") ? { type: msg.type } : null;
}

if (typeof module !== "undefined") {
  module.exports = {
    QS_PROTOCOL, QS_ROOM_PATH, QS_CODE_LENGTH, qsNewCode, qsNormalizeCode, qsValidCode, qsRelayUrlAllowed,
    qsDeriveRoom, qsSeal, qsOpen, qsCleanMessage, qsRelayNotice,
  };
}
