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
