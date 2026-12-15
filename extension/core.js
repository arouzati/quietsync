// QuietSync core: mutes the page's video players while an ad is playing.
//
// This file is service-independent. How to tell that an ad is on is decided by
// the service adapter loaded before it (extension/services/<service>.js), which
// sets globalThis.QuietSyncService. See services/netflix.js for the contract.
//
// Feedback:
// - The toolbar icon shows a red "AD" badge during an ad (works in fullscreen)
//   and "OFF" when the extension is turned off. background.js draws it from the
//   state this script reports.
// - A small status pill in the top-left corner of the page shows the same thing
//   outside fullscreen. Click the pill to hide it until the next page load.
//
// Settings (chrome.storage.local, changed from the toolbar icon):
// - enabled: click the icon to turn muting off and on.
// - debug: right-click the icon > "Debug logging". Logs state changes to this
//   tab's console, and flags short videos that play with no ad marker found,
//   which is what it looks like when a service changes its player.
//
// Ad-free stats: each muted ad break is reported to background.js (count and
// seconds), which keeps the totals in chrome.storage.local. Nothing leaves the
// computer unless you share the stats card yourself.

const service = globalThis.QuietSyncService;
const CHECK_EVERY_MS = 500;
// Debug only: a playing video this short, with no badge found, may be a missed ad.
const SUSPECT_AD_MAX_SECONDS = 120;

const mutedByUs = new Set(); // video elements WE muted (never ones you muted yourself)
const flaggedVideos = new WeakSet(); // debug: videos already reported as suspect
let pill = null;
let pipButton = null; // "PiP" button beside the pill (pip.js)
let pillHidden = false;
let enabled = true;
let debug = false;
let lastReported = "";
let timer = null;
// Ad-free stats for the break in progress.
let breakMs = 0;
let breakLastTick = 0;
let inBreak = false;
const MIN_BREAK_MS = 1000; // shorter than this is a flicker, not a break
const MAX_TICK_MS = 2000; // a longer gap (sleep, throttled tab) isn't counted as ad time

function log(...args) {
  if (debug) console.log("[QuietSync]", ...args);
}

function isAdPlaying() {
  try {
    return !!service.isAdPlaying();
  } catch (e) {
    log("adapter error", e);
    return false;
  }
}

function showStatus(text, isAd) {
  if (pillHidden) return;
  if (!pill || !pill.isConnected) {
    pill = document.createElement("div");
    pill.style.cssText =
      "position:fixed;top:8px;left:8px;z-index:2147483647;padding:4px 8px;border-radius:6px;" +
      "font:12px/1.3 -apple-system,system-ui,sans-serif;color:#fff;cursor:pointer;opacity:.85";
    pill.title = "QuietSync (click to hide)";
    pill.dataset.quietsyncPill = "";
    pill.addEventListener("click", () => {
      pillHidden = true;
      hideStatus();
    });
    // Attach to <html>, not <body>, so the pill's own text never feeds isAdPlaying().
    document.documentElement.appendChild(pill);
  }
  pill.textContent = text;
  pill.style.background = isAd ? "#b3261e" : "#333";
  showPipButton();
}

// Opens or closes picture-in-picture (pip.js). A click on the page is what
// lets the page open picture-in-picture, so this button sits on the page.
function showPipButton() {
  const pip = globalThis.QuietSyncPip;
  if (!pip || !pip.supported()) return;
  if (!pipButton || !pipButton.isConnected) {
    pipButton = document.createElement("button");
    pipButton.type = "button";
    pipButton.dataset.quietsyncPip = "";
    pipButton.style.cssText =
      "position:fixed;top:8px;z-index:2147483647;padding:4px 8px;border-radius:6px;border:0;" +
      "font:12px/1.3 -apple-system,system-ui,sans-serif;color:#fff;background:#333;cursor:pointer;opacity:.85";
    pipButton.addEventListener("click", (e) => {
      e.stopPropagation();
      pip.toggle();
    });
    document.documentElement.appendChild(pipButton);
  }
  const on = pip.isOn();
  pipButton.textContent = on ? "Exit PiP" : "PiP";
  pipButton.title = on
    ? "Close picture-in-picture"
    : "Play in a floating window (picture-in-picture). Shortcut: Option+P / Alt+P";
  pipButton.style.left = `${pill.offsetLeft + pill.offsetWidth + 6}px`;
}

function hideStatus() {
  if (pill) pill.remove();
  if (pipButton) pipButton.remove();
}

// Tell background.js our state so it can set the toolbar badge. Sent only on change.
function report(state, players) {
  const key = `${state}:${players}`;
  if (key === lastReported) return;
  lastReported = key;
  log(service.name, "state", state, `(${players} player${players === 1 ? "" : "s"})`);
  try {
    chrome.runtime.sendMessage({ type: "state", state, players }).catch(() => {});
  } catch (e) {
    // The extension was reloaded or removed; this copy of the script is orphaned.
    stop();
  }
}

// Ad-free stats: time an ad break while we keep it muted, report it when it ends.
function countBreak(adOn) {
  const now = Date.now();
  if (adOn) {
    if (inBreak) breakMs += Math.min(now - breakLastTick, MAX_TICK_MS);
    inBreak = true;
    breakLastTick = now;
    return;
  }
  if (!inBreak) return;
  inBreak = false;
  if (breakMs >= MIN_BREAK_MS) {
    try {
      chrome.runtime.sendMessage({ type: "ad-break", service: service.name, seconds: Math.round(breakMs / 1000) }).catch(() => {});
    } catch {}
  }
  breakMs = 0;
}

// A tab closed in the middle of a break still counts the part it muted.
addEventListener("pagehide", () => countBreak(false));

function releaseOurMutes() {
  for (const v of mutedByUs) v.muted = false;
  mutedByUs.clear();
}

// Debug: describe a short playing video when no ad was detected.
function flagSuspectVideos(videos) {
  for (const v of videos) {
    if (flaggedVideos.has(v)) continue;
    const d = v.duration;
    if (v.paused || !Number.isFinite(d) || d <= 0 || d > SUSPECT_AD_MAX_SECONDS) continue;
    flaggedVideos.add(v);
    const candidates = document.body.innerText
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s && s.length < 80 && (/\bads?\b/i.test(s) || /\d+\s*(of|\/)\s*\d+/i.test(s)))
      .slice(0, 10);
    console.warn(
      `[QuietSync] A ${Math.round(d)}s video is playing on ${service.name} but no ad was detected. ` +
        `If this is an ad, ${service.name} may have changed ${service.badgeHint || "its ad marker"}. Lines that look close:`,
      candidates.length ? candidates : "(none)"
    );
  }
}

// Every video on the page. Some players (Apple TV) keep theirs inside a
// shadow root, so the adapter can say where to look (findVideos).
function qsVideos() {
  if (service.findVideos) {
    try {
      return [...service.findVideos()];
    } catch (e) {
      log("adapter error", e);
    }
  }
  return [...document.querySelectorAll("video")];
}

function check() {
  if (!chrome.runtime || !chrome.runtime.id) return stop(); // orphaned after extension reload

  const videos = qsVideos();

  if (!enabled) {
    countBreak(false);
    releaseOurMutes();
    hideStatus();
    report("off", videos.length);
    return;
  }

  if (videos.length === 0) {
    countBreak(false);
    mutedByUs.clear();
    hideStatus();
    report("idle", 0);
    return;
  }

  const players = `${videos.length} player${videos.length === 1 ? "" : "s"}`;
  if (isAdPlaying()) {
    // Some players (Netflix) play the ad in a second <video> beside the paused show, so mute
    // every player on the page, and re-apply each tick in case the page unmutes.
    for (const v of videos) {
      if (!v.muted) {
        v.muted = true;
        mutedByUs.add(v);
      }
    }
    countBreak(true);
    showStatus(`QuietSync: AD, muted (${players})`, true);
    report("ad", videos.length);
  } else {
    // Only undo our own mutes. If you muted the player yourself, it stays muted.
    countBreak(false);
    releaseOurMutes();
    showStatus(`QuietSync: on (${players})`, false);
    report("on", videos.length);
    if (debug) flagSuspectVideos(videos);
  }
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

// In a background tab (picture-in-picture, another app or desktop) Chrome can
// slow timers down to once a minute while the page is silent, which it is
// while we mute an ad. Video events aren't slowed, so check on those too, or an
// ad could stay muted up to a minute after it ends.
let lastEventCheck = 0;
function checkOnVideoEvent() {
  const now = Date.now();
  if (!timer || now - lastEventCheck < 250) return;
  lastEventCheck = now;
  check();
}
for (const type of ["timeupdate", "play", "pause", "enterpictureinpicture", "leavepictureinpicture"]) {
  document.addEventListener(type, checkOnVideoEvent, true);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.enabled) enabled = changes.enabled.newValue !== false;
  if (changes.debug) {
    debug = !!changes.debug.newValue;
    console.log(`[QuietSync] debug logging ${debug ? "on" : "off"}`);
  }
  check();
});

// Load settings before the first check, so a turned-off extension never mutes.
chrome.storage.local.get({ enabled: true, debug: false }).then((s) => {
  enabled = s.enabled;
  debug = s.debug;
  log("loaded", s);
  check();
  timer = setInterval(check, CHECK_EVERY_MS);
});
