// QuietSync: background service worker.
//
// - Toolbar click turns the extension on and off (saved in chrome.storage.local,
//   so it survives a browser restart).
// - Right-click the toolbar icon for "Debug logging", which makes the content
//   script log to the streaming tab's console when it might be missing an ad.
// - The content script reports its state for each tab; this sets the toolbar
//   badge from it: red "AD" during an ad (visible in fullscreen, unlike the
//   in-page pill), grey "OFF" when turned off, nothing otherwise.
// - Right-click menu: "Your ad-free stats…" opens stats.html. The counts come
//   from the content script's ad-break reports and stay in chrome.storage.local.

const DEFAULTS = { enabled: true, debug: false, autoPip: true };
const DEBUG_MENU_ID = "debug-logging";
const PIP_MENU_ID = "pip";
const AUTO_PIP_MENU_ID = "auto-pip";
const WATCH_MENU_ID = "watch-together";
const STATS_MENU_ID = "stats";

async function getSettings() {
  return chrome.storage.local.get(DEFAULTS);
}

async function setEnabled(enabled) {
  await chrome.storage.local.set({ enabled });
  await applyGlobalBadge(enabled);
}

async function toggleEnabled() {
  const { enabled } = await getSettings();
  await setEnabled(!enabled);
  return !enabled;
}

// The global badge covers tabs with no content script (pages of unsupported sites).
// Supported streaming tabs get their own per-tab badge from the content script's reports.
async function applyGlobalBadge(enabled) {
  await chrome.action.setBadgeText({ text: enabled ? "" : "OFF" });
  await chrome.action.setBadgeBackgroundColor({ color: "#5f6368" });
  await chrome.action.setTitle({
    title: enabled ? "QuietSync: on (click to turn off)" : "QuietSync: off (click to turn on)",
  });
}

const BADGES = {
  ad: { text: "AD", color: "#b3261e" },
  on: { text: "", color: "#5f6368" },
  idle: { text: "", color: "#5f6368" },
  off: { text: "OFF", color: "#5f6368" },
};

function titleFor(state, players) {
  const p = `${players} player${players === 1 ? "" : "s"}`;
  switch (state) {
    case "ad": return `QuietSync: ad playing, muted ${p} (click to turn off)`;
    case "on": return `QuietSync: on, watching ${p} (click to turn off)`;
    case "off": return "QuietSync: off (click to turn on)";
    default: return "QuietSync: on, no video yet (click to turn off)";
  }
}

async function applyTabBadge(tabId, state, players) {
  const badge = BADGES[state] || BADGES.idle;
  await chrome.action.setBadgeText({ tabId, text: badge.text });
  await chrome.action.setBadgeBackgroundColor({ tabId, color: badge.color });
  await chrome.action.setTitle({ tabId, title: titleFor(state, players) });
}

chrome.action.onClicked.addListener(() => {
  toggleEnabled();
});

chrome.runtime.onInstalled.addListener(async () => {
  const { enabled, debug, autoPip } = await getSettings();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: PIP_MENU_ID, title: "Picture-in-picture (Option+P)", contexts: ["action"] });
    chrome.contextMenus.create({
      id: AUTO_PIP_MENU_ID,
      title: "Picture-in-picture when I switch tabs",
      type: "checkbox",
      checked: autoPip,
      contexts: ["action"],
    });
    chrome.contextMenus.create({
      id: DEBUG_MENU_ID,
      title: "Debug logging (streaming tab console)",
      type: "checkbox",
      checked: debug,
      contexts: ["action"],
    });
    chrome.contextMenus.create({ id: WATCH_MENU_ID, title: "Watch together…", contexts: ["action"] });
    chrome.contextMenus.create({ id: STATS_MENU_ID, title: "Your ad-free stats…", contexts: ["action"] });
  });
  await applyGlobalBadge(enabled);
});

chrome.runtime.onStartup.addListener(async () => {
  const { enabled } = await getSettings();
  await applyGlobalBadge(enabled);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === DEBUG_MENU_ID) chrome.storage.local.set({ debug: info.checked });
  if (info.menuItemId === AUTO_PIP_MENU_ID) chrome.storage.local.set({ autoPip: info.checked });
  if (info.menuItemId === PIP_MENU_ID && tab) togglePip(tab.id);
  if (info.menuItemId === STATS_MENU_ID) chrome.tabs.create({ url: chrome.runtime.getURL("stats.html") });
});

// Picture-in-picture from the keyboard shortcut or the menu. Opening it needs a
// user action in the page; Chrome passes the shortcut or menu click on to a
// script run this way. The script runs beside the content scripts, so it
// reaches pip.js (QuietSyncPip). On a page without QuietSync it does nothing.
function togglePip(tabId) {
  if (tabId == null) return;
  chrome.scripting
    .executeScript({
      target: { tabId },
      func: () => globalThis.QuietSyncPip && globalThis.QuietSyncPip.toggle(),
    })
    .catch(() => {}); // not a page QuietSync runs on
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "toggle-pip") togglePip(tab && tab.id);
});

// ---------------------------------------------------------------------------
// Ad-free stats, kept only on this computer (chrome.storage.local "stats"):
//   { since: "YYYY-MM-DD", months: { "YYYY-MM": { breaks, seconds, services: { Netflix: breaks } } } }
const MAX_BREAK_SECONDS = 15 * 60; // anything longer is a stuck marker, not an ad break
let statsChain = Promise.resolve();

function monthKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function recordAdBreak(serviceName, seconds) {
  if (typeof serviceName !== "string" || !/^[A-Za-z0-9 ]{1,32}$/.test(serviceName)) return statsChain;
  if (!Number.isFinite(seconds) || seconds < 1) return statsChain;
  seconds = Math.min(Math.round(seconds), MAX_BREAK_SECONDS);
  statsChain = statsChain
    .then(async () => {
      const { stats } = await chrome.storage.local.get({ stats: null });
      const s = stats && stats.months ? stats : { since: new Date().toISOString().slice(0, 10), months: {} };
      const m = (s.months[monthKey()] ||= { breaks: 0, seconds: 0, services: {} });
      m.breaks += 1;
      m.seconds += seconds;
      m.services[serviceName] = (m.services[serviceName] || 0) + 1;
      await chrome.storage.local.set({ stats: s });
    })
    .catch(() => {});
  statsChain.then(maybeAutoSendStats).catch(() => {});
  return statsChain;
}

// Sending ad stats (stats page): only if the person clicks "Send my stats" or
// ticks "Send automatically once a week" (statsAutoSend, off by default).
// What's sent is qsStatsPayload in share.js; it goes to the relay's /stats.
const STATS_SEND_EVERY_MS = 7 * 24 * 3600 * 1000;

async function sendStats() {
  const s = await chrome.storage.local.get({ stats: null, statsInstallId: "" });
  let id = s.statsInstallId;
  if (!/^[a-f0-9]{32}$/.test(id)) {
    id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await chrome.storage.local.set({ statsInstallId: id });
  }
  const body = JSON.stringify(qsStatsPayload(s.stats, id, chrome.runtime.getManifest().version));
  try {
    const res = await fetch(QS_STATS_URL, { method: "POST", headers: { "Content-Type": "text/plain" }, body });
    if (!res.ok) return { ok: false, error: `The stats server answered ${res.status}.` };
  } catch {
    return { ok: false, error: "Couldn't reach the stats server. Check the internet connection." };
  }
  await chrome.storage.local.set({ statsLastSent: Date.now() });
  return { ok: true };
}

let autoSending = false;
async function maybeAutoSendStats() {
  const { statsAutoSend, statsLastSent } = await chrome.storage.local.get({ statsAutoSend: false, statsLastSent: 0 });
  if (!statsAutoSend || autoSending || Date.now() - statsLastSent < STATS_SEND_EVERY_MS) return;
  autoSending = true;
  try {
    await sendStats();
  } finally {
    autoSending = false;
  }
}

// ---------------------------------------------------------------------------
// Invite links (see share.js): the invite page's content script (invite.js)
// hands over the code, and the Watch together page asks before joining.
function openInvite(code) {
  code = qsNormalizeCode(code);
  if (!qsValidCode(code)) return;
  chrome.tabs.create({ url: chrome.runtime.getURL(`watch.html#join=${code}`) });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg) return;
  // From the stats page only (an extension page, not a content script).
  if (msg.type === "send-stats" && sender.url?.startsWith(chrome.runtime.getURL(""))) {
    sendStats().then(sendResponse);
    return true;
  }
  if (msg.type === "auto-send-stats" && sender.url?.startsWith(chrome.runtime.getURL(""))) {
    maybeAutoSendStats().catch(() => {});
    return;
  }
  if (msg.type === "state" && sender.tab && sender.tab.id != null) {
    const players = Number.isInteger(msg.players) && msg.players >= 0 ? Math.min(msg.players, 99) : 0;
    applyTabBadge(sender.tab.id, msg.state, players);
  } else if (msg.type === "ad-break" && sender.tab) {
    recordAdBreak(msg.service, msg.seconds);
  } else if (msg.type === "invite" && sender.tab && qsIsInvitePage(sender.url)) {
    openInvite(msg.code);
  }
});

importScripts("protocol.js", "share.js"); // qsDeriveRoom, qsSeal…; qsIsInvitePage…

// Exposed for the automated tests, which cannot click the toolbar.
self.quietSync = { toggleEnabled, setEnabled, getSettings, togglePip, recordAdBreak, sendStats, maybeAutoSendStats };
maybeAutoSendStats().catch(() => {});

// ---------------------------------------------------------------------------
// Watch together: one WebSocket to the relay (relay/worker.js) while a room is
// set, shared by every player tab. Player tabs connect a "watch" port; what they
// send goes to the relay, and what the relay sends goes to every player tab.
// Settings (chrome.storage.local): room, and relayUrl, an optional override of
// DEFAULT_RELAY_URL (empty means use the default). Status for the Watch
// together page and the pill: watchStatus = { state, partners, error }.
//
// Everything sent to the relay is end-to-end encrypted with a key derived from
// the room code, and the relay only ever sees a room id derived from it too
// (see protocol.js). The relay can't read or forge what partners send.

const DEFAULT_RELAY_URL = "wss://quietsync-relay.qs-watch.workers.dev";

const PING_EVERY_MS = 20000; // also keeps this service worker alive while in a room
const watchPorts = new Set();
let socket = null;
let socketKey = "";
let pingTimer = null;
let retryTimer = null;
let retryDelay = 1000;
let lastHeard = 0; // when the relay last sent anything (a pong counts)
const DEAD_AFTER_MS = 2.5 * PING_EVERY_MS; // no word from the relay this long: the connection is dead
const MAX_RETRY_MS = 15000;
const OFFLINE_TEXT = "No internet connection. Will reconnect when it's back…";
const RECONNECTING_TEXT = "Connection lost. Reconnecting…";

// Try again later, keeping the room. Waits grow 1, 2, 4… up to MAX_RETRY_MS;
// coming back online retries at once (see the "online" listener).
function scheduleRetry(error) {
  clearInterval(pingTimer);
  clearTimeout(retryTimer);
  pingTimer = null;
  if (socket) {
    socket.onclose = socket.onerror = socket.onmessage = socket.onopen = null;
    try {
      socket.close();
    } catch {}
  }
  socket = null;
  socketKey = "";
  partners = 0;
  setWatchStatus({ state: "connecting", error });
  retryTimer = setTimeout(syncSocket, retryDelay);
  retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
}
let partners = 0;

function setWatchStatus(status) {
  chrome.storage.local.set({ watchStatus: { partners, ...status } });
  for (const port of watchPorts) port.postMessage({ type: "status", partners, ...status });
}

function closeSocket() {
  clearInterval(pingTimer);
  clearTimeout(retryTimer);
  pingTimer = retryTimer = null;
  if (socket) {
    socket.onclose = null;
    socket.close();
  }
  socket = null;
  socketKey = "";
  partners = 0;
}

let roomKey = null; // AES-GCM key for the current room
let syncGeneration = 0; // drops a syncSocket() that a later call has overtaken
let sendChain = Promise.resolve(); // keeps encrypted sends and receives in order
let receiveChain = Promise.resolve();
const derivedRooms = new Map(); // room code -> qsDeriveRoom() promise (PBKDF2 is slow on purpose)

function deriveRoom(code) {
  if (!derivedRooms.has(code)) {
    derivedRooms.clear();
    derivedRooms.set(code, qsDeriveRoom(code));
  }
  return derivedRooms.get(code);
}

function sendToRelay(ws, msg) {
  const clean = qsCleanMessage(msg);
  if (!clean || !roomKey) return;
  const key = roomKey;
  sendChain = sendChain
    .then(() => qsSeal(key, clean))
    .then((sealed) => socket === ws && ws.readyState === 1 && ws.send(sealed))
    .catch(() => {});
}

async function syncSocket() {
  const generation = ++syncGeneration;
  const stored = await chrome.storage.local.get({ relayUrl: "", room: "" });
  const room = qsNormalizeCode(stored.room);
  const relayUrl = ((stored.relayUrl || "").trim() || DEFAULT_RELAY_URL).replace(/\/+$/, "");
  if (room && !qsValidCode(room)) {
    closeSocket();
    return setWatchStatus({ state: "error", error: "That room code isn't valid. Leave the room and start or join a new one." });
  }
  if (room && !qsRelayUrlAllowed(relayUrl)) {
    closeSocket();
    return setWatchStatus({ state: "error", error: "A custom relay address must start with wss://." });
  }
  const derived = room ? await deriveRoom(room) : null;
  if (generation !== syncGeneration) return;
  const key = derived ? `${relayUrl}${QS_ROOM_PATH}${derived.roomId}` : "";
  if (key === socketKey && socket) return;
  closeSocket();
  if (!key) return setWatchStatus({ state: "off" });
  roomKey = derived.key;
  if (navigator.onLine === false) return scheduleRetry(OFFLINE_TEXT); // don't even try
  socketKey = key;
  setWatchStatus({ state: "connecting" });
  let ws;
  try {
    ws = new WebSocket(key);
  } catch (e) {
    socketKey = "";
    return setWatchStatus({ state: "error", error: `Bad relay address: ${e.message}` });
  }
  socket = ws;
  ws.onopen = () => {
    retryDelay = 1000;
    lastHeard = Date.now();
    setWatchStatus({ state: "connected" });
    // Ask whoever is already in the room to say so.
    sendToRelay(ws, { type: "hello" });
    pingTimer = setInterval(() => {
      // A connection can die without closing (sleep, Wi-Fi change): if the
      // relay has gone quiet, drop it and reconnect.
      if (Date.now() - lastHeard > DEAD_AFTER_MS) return scheduleRetry(RECONNECTING_TEXT);
      if (ws.readyState === 1) ws.send("ping");
    }, PING_EVERY_MS);
  };
  ws.onmessage = (event) => {
    lastHeard = Date.now();
    if (event.data === "pong" || typeof event.data !== "string") return;
    const key = roomKey;
    receiveChain = receiveChain.then(() => receiveFromRelay(ws, key, event.data)).catch(() => {});
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    scheduleRetry(navigator.onLine === false ? OFFLINE_TEXT : RECONNECTING_TEXT);
  };
}

async function receiveFromRelay(ws, key, data) {
  let raw;
  try {
    raw = JSON.parse(data);
  } catch {
    return;
  }
  // Plain text only from the relay itself (join/leave); everything else must
  // decrypt with this room's key and pass the whitelist.
  const msg = qsRelayNotice(raw) || qsCleanMessage(await qsOpen(key, raw));
  if (!msg || socket !== ws) return;
  if (msg.type === "hello") {
    partners = Math.max(partners, 1);
    sendToRelay(ws, { type: "here" });
    setWatchStatus({ state: "connected" });
  } else if (msg.type === "here" || msg.type === "peer-joined") {
    partners = Math.max(partners, 1);
    setWatchStatus({ state: "connected" });
  } else if (msg.type === "peer-left") {
    // Someone left, but maybe not our partner (an old connection of theirs
    // timing out, say): ask whoever is still here to say so.
    partners = 0;
    setWatchStatus({ state: "connected" });
    sendToRelay(ws, { type: "hello" });
  }
  for (const port of watchPorts) port.postMessage({ type: "partner", msg });
}

// Back online: reconnect now instead of waiting out the retry timer.
self.addEventListener("online", () => {
  if (socket) return;
  clearTimeout(retryTimer);
  retryDelay = 1000;
  syncSocket();
});
self.addEventListener("offline", () => {
  if (socket) scheduleRetry(OFFLINE_TEXT);
});

// Pilot log (watch together, debug logging only): the player tabs' entries for
// this browser session, kept in chrome.storage.session (memory only, cleared
// when the browser closes, never sent anywhere). The Watch together page's
// "Copy session log" button reads it.
const PILOT_LOG_MAX = 500;
let pilotChain = Promise.resolve();
function addPilotLog(entry) {
  if (!entry || typeof entry !== "object" || typeof entry.event !== "string") return;
  let text;
  try {
    text = JSON.stringify(entry);
  } catch {
    return;
  }
  if (text.length > 2000) return;
  pilotChain = pilotChain
    .then(() => chrome.storage.session.get({ pilotLog: [] }))
    .then(({ pilotLog }) => chrome.storage.session.set({ pilotLog: [...pilotLog, JSON.parse(text)].slice(-PILOT_LOG_MAX) }))
    .catch(() => {});
}

chrome.runtime.onConnect.addListener((port) => {
  // Only this extension's own player tabs (content scripts) take part.
  if (port.name !== "watch" || !port.sender || port.sender.id !== chrome.runtime.id || !port.sender.tab) return;
  watchPorts.add(port);
  port.onDisconnect.addListener(() => watchPorts.delete(port));
  port.onMessage.addListener((msg) => {
    if (msg && msg.type === "pilot-log") return addPilotLog(msg.entry);
    if (socket && socket.readyState === 1) sendToRelay(socket, msg);
  });
  chrome.storage.local.get({ watchStatus: { state: "off", partners: 0 } }).then(({ watchStatus }) =>
    port.postMessage({ type: "status", ...watchStatus, partners })
  );
  syncSocket();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.relayUrl || changes.room)) syncSocket();
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === WATCH_MENU_ID) chrome.runtime.openOptionsPage();
});

syncSocket();
self.quietSync.syncSocket = syncSocket;
