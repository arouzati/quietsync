// QuietSync: background service worker.
//
// - Toolbar click turns the extension on and off (saved in chrome.storage.local,
//   so it survives a browser restart).
// - Right-click the toolbar icon for "Debug logging", which makes the content
//   script log to the streaming tab's console when it might be missing an ad.
// - The content script reports its state for each tab; this sets the toolbar
//   badge from it: red "AD" during an ad (visible in fullscreen, unlike the
//   in-page pill), grey "OFF" when turned off, nothing otherwise.

const DEFAULTS = { enabled: true, debug: false };
const DEBUG_MENU_ID = "debug-logging";
const WATCH_MENU_ID = "watch-together";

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
  const { enabled, debug } = await getSettings();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: DEBUG_MENU_ID,
      title: "Debug logging (streaming tab console)",
      type: "checkbox",
      checked: debug,
      contexts: ["action"],
    });
    chrome.contextMenus.create({ id: WATCH_MENU_ID, title: "Watch together…", contexts: ["action"] });
  });
  await applyGlobalBadge(enabled);
});

chrome.runtime.onStartup.addListener(async () => {
  const { enabled } = await getSettings();
  await applyGlobalBadge(enabled);
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === DEBUG_MENU_ID) chrome.storage.local.set({ debug: info.checked });
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg && msg.type === "state" && sender.tab && sender.tab.id != null) {
    applyTabBadge(sender.tab.id, msg.state, msg.players || 0);
  }
});

// Exposed for the automated tests, which cannot click the toolbar.
self.quietSync = { toggleEnabled, setEnabled, getSettings };

// ---------------------------------------------------------------------------
// Watch together: one WebSocket to the relay (relay/worker.js) while a room is
// set, shared by every player tab. Player tabs connect a "watch" port; what they
// send goes to the relay, and what the relay sends goes to every player tab.
// Settings (chrome.storage.local): room, and relayUrl, an optional override of
// DEFAULT_RELAY_URL (empty means use the default). Status for the Watch
// together page and the pill: watchStatus = { state, partners, error }.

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

async function syncSocket() {
  const stored = await chrome.storage.local.get({ relayUrl: "", room: "" });
  const room = stored.room;
  const relayUrl = (stored.relayUrl || "").trim() || DEFAULT_RELAY_URL;
  const key = room ? `${relayUrl.replace(/\/+$/, "")}/room/${room}` : "";
  if (key === socketKey && socket) return;
  closeSocket();
  if (!key) return setWatchStatus({ state: "off" });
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
    ws.send(JSON.stringify({ type: "hello" }));
    pingTimer = setInterval(() => {
      // A connection can die without closing (sleep, Wi-Fi change): if the
      // relay has gone quiet, drop it and reconnect.
      if (Date.now() - lastHeard > DEAD_AFTER_MS) return scheduleRetry(RECONNECTING_TEXT);
      if (ws.readyState === 1) ws.send("ping");
    }, PING_EVERY_MS);
  };
  ws.onmessage = (event) => {
    lastHeard = Date.now();
    if (event.data === "pong") return;
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.type === "hello") {
      partners = Math.max(partners, 1);
      ws.send(JSON.stringify({ type: "here" }));
      setWatchStatus({ state: "connected" });
    } else if (msg.type === "here" || msg.type === "peer-joined") {
      partners = Math.max(partners, 1);
      setWatchStatus({ state: "connected" });
    } else if (msg.type === "peer-left") {
      partners = 0;
      setWatchStatus({ state: "connected" });
    }
    for (const port of watchPorts) port.postMessage({ type: "partner", msg });
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    scheduleRetry(navigator.onLine === false ? OFFLINE_TEXT : RECONNECTING_TEXT);
  };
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

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "watch") return;
  watchPorts.add(port);
  port.onDisconnect.addListener(() => watchPorts.delete(port));
  port.onMessage.addListener((msg) => {
    if (socket && socket.readyState === 1) socket.send(JSON.stringify(msg));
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
