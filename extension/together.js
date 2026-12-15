// QuietSync watch together: keeps two people's players in step.
//
// Loaded after core.js in every player tab, and uses its isAdPlaying() and the
// service adapter. background.js carries messages to and from the relay.
//
// - Play and pause: when you play or pause, your partner's player does too.
// - Ads: your streaming accounts get different ads of different lengths, and
//   breaks usually sit at the same spots in a show. Nobody pauses for the
//   other's ad. Whoever comes out of their break first pauses ("held") until
//   the other is out of theirs and has caught up to the same spot, then both
//   play on. Fallback for breaks that don't line up: if your partner is in an
//   ad and you get AD_GRACE_SECONDS past where it began, you wait too.
// - Drift: if your show positions are more than DRIFT_SECONDS apart (one of you
//   skipped around), both of you get a notice. Whoever clicks "Jump" moves their
//   own player to the other's position.
// - Pause alignment: the partner pauses PAUSE_CONFIRM_MS plus network time after
//   whoever pressed pause. The pause carries the presser's show position, and
//   once both players are paused, whoever is ahead of it seeks back there. This
//   is the only automatic seek, and it never happens while a player is playing.
// - Shared skip buttons (adapter: sharedControl): Skip intro / Skip recap move
//   the partner to the same show position.
// - Next episode (adapter: titleId, openTitle): if your tab goes straight from
//   one title to another while you were both on the first (Netflix's
//   next-episode button or its autoplay), your partner opens the new one.
//   Going through any other page first (picking another show) isn't shared.
// - Pilot log (debug logging only): ad breaks, pauses and plays with their
//   delay, and drift readings, kept in the browser for "Copy session log".

const TOGETHER_TICK_MS = 500;
const STATE_EVERY_MS = 2000;
const DRIFT_SECONDS = 8; // show the notice past this
const BACK_IN_SYNC_SECONDS = 3; // hide it again under this
const AD_GRACE_SECONDS = 60; // fallback: wait if this far past the partner's break with no ad of ours
const CATCH_UP_SECONDS = 1.5; // after a wait, play on once the partner is this close behind
const PARTNER_STALE_MS = 10000;
const PAUSE_CONFIRM_MS = 1500; // a pause is passed on only if no ad starts within this
const PAUSED_PARTNER_MS = 4000; // stop waiting for a partner who has been paused this long
const PAUSE_ALIGN_SECONDS = 0.5; // once both are paused, whoever is ahead of the pause by more seeks back
const ACT_SETTLE_MS = 3000; // a play/pause we asked for that never happened stops being "ours" after this
const SKIP_SETTLE_MS = 1000; // after a skip's seek, wait this long for a fresh show position
const SKIP_WAIT_MS = 15000; // after a skip button is pressed, watch this long for its seek
const TITLE_KEY = "quietsync-title"; // sessionStorage: the last title, across a page reload
const TITLE_FRESH_MS = 30000; // a remembered title older than this is ignored
const PILOT_DRIFT_EVERY_MS = 10000; // pilot log: one drift reading this often

const together = {
  port: null,
  status: { state: "off", partners: 0 },
  partner: null, // last state from the partner, plus receivedAt
  held: false, // we paused the show to wait for the partner (see togetherTick)
  ours: new WeakMap(), // video -> "play"/"pause" we triggered, so its event isn't echoed
  lastSent: "",
  lastSentAt: 0,
  notice: null,
  dismissedAt: null, // drift value when the notice was closed
  driftTicks: 0,
  skipHold: false, // you pressed play during a wait: don't wait again until the next break
  partnerBreakAt: null, // show position where the partner's current ad break began
  wasInAd: false, // our own ad was on at the last check
  adSeconds: 0, // stitched-ad services: ad time played in the show's own player
  lastTime: null,
  pendingPause: null,
  partnerPausedOnPurpose: false, // they pressed pause while we were waiting
  partnerPausedSince: null, // while waiting: when the partner was first seen paused outside an ad
  pauseAt: null, // { time, page }: show position of the last linked pause, until both are paused there
  pressedAt: null, // pilot log: when you pressed pause, for its delay
  adStart: null, // pilot log: { show, at, clock } where and when our current ad break began
  lastDriftLog: 0,
  title: loadTitle(), // { id, linked }: the title this tab was on, and whether the partner was too
};

// The title from before a page reload (Netflix may reload on next episode).
function loadTitle() {
  try {
    const t = JSON.parse(sessionStorage.getItem(TITLE_KEY));
    if (t && typeof t.id === "string" && Date.now() - t.at < TITLE_FRESH_MS) return { id: t.id, linked: !!t.linked };
  } catch {}
  return { id: null, linked: false };
}

// Pilot log, only with debug logging on: to the console, and to the
// background, which keeps the session's entries for "Copy session log".
function pilotLog(event, data = {}) {
  if (!debug) return;
  log(`pilot: ${event}`, data);
  if (!together.port) return;
  try {
    together.port.postMessage({ type: "pilot-log", entry: { at: Date.now(), service: service.id, event, ...data } });
  } catch {}
}

const round = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);

// The show's player: the longest video on the page (ads and previews are short).
function mainVideo() {
  let best = null;
  for (const v of qsVideos()) {
    const d = Number.isFinite(v.duration) ? v.duration : 0;
    if (!best || d > (Number.isFinite(best.duration) ? best.duration : 0)) best = v;
  }
  return best;
}

// Where in the show we are, as a key that matches only the same title.
function pageKey() {
  const v = new URLSearchParams(location.search).get("v"); // YouTube puts the video in ?v=
  return location.hostname + location.pathname + (v ? `?v=${v}` : "");
}

// Where you are in the show itself. Hulu, HBO Max, Prime Video and Netflix's
// ad plans stitch ads into the show's own stream, so their player position
// includes every ad played so far, and two accounts get different ads. For
// those (adapter: stitchedAds) the clock's advance while an ad is on screen is
// counted and taken off. If a clock doesn't advance during ads, nothing is
// taken off, so this is safe either way. It is approximate: it does not know
// about ads you skipped past by seeking.
function rawTime(video) {
  if (service.contentTime) {
    const t = service.contentTime(video);
    if (Number.isFinite(t)) return t;
  }
  return video.currentTime;
}

function contentTime(video) {
  return rawTime(video) - (service.stitchedAds ? together.adSeconds : 0);
}

function countAdTime(video, myAd) {
  const t = rawTime(video);
  if (myAd && together.lastTime !== null) {
    const step = t - together.lastTime;
    if (step > 0 && step < 5) together.adSeconds += step;
  }
  together.lastTime = t;
}

function seekTo(video, seconds) {
  if (service.seekTo) return service.seekTo(video, seconds);
  video.currentTime = seconds;
}

function send(msg) {
  if (!together.port) return;
  try {
    together.port.postMessage(msg);
  } catch {
    together.port = null;
  }
}

function partnerHere() {
  const p = together.partner;
  return together.status.partners > 0 && p && Date.now() - p.receivedAt < PARTNER_STALE_MS;
}

function samePage() {
  return partnerHere() && together.partner.page === pageKey();
}

// Run a play() or pause() ourselves, without it being sent back as the user's.
// The adapter may do it through the service's own player (Netflix).
function act(video, action) {
  if (action === "pause" ? video.paused : !video.paused) return;
  together.ours.set(video, action);
  // If it never happens, stop treating the next such event as ours.
  setTimeout(() => together.ours.get(video) === action && together.ours.delete(video), ACT_SETTLE_MS);
  if (service.playPause) return service.playPause(video, action);
  const r = video[action]();
  if (r && r.catch) r.catch(() => together.ours.delete(video));
}

function onUserPlayPause(event) {
  const video = event.target;
  if (!(video instanceof HTMLVideoElement) || video !== mainVideo()) return;
  const action = event.type === "play" ? "play" : "pause";
  if (together.ours.get(video) === action) {
    together.ours.delete(video);
    return;
  }
  if (isAdPlaying()) return; // pausing an ad is yours alone
  if (action === "play" && together.held) {
    together.held = false; // you chose to play on
    together.skipHold = true;
  }
  clearTimeout(together.pendingPause);
  if (action === "pause") {
    const pressedAt = Date.now();
    // When an ad break starts, the show's player pauses a moment before the
    // ad's marker appears. Wait, and pass the pause on only if it wasn't one.
    together.pendingPause = setTimeout(() => {
      if (video.paused && !isAdPlaying() && samePage()) {
        const time = contentTime(video);
        send({ type: "control", action, time: Number.isFinite(time) ? time : null, sentAt: Date.now() });
        if (Number.isFinite(time)) together.pauseAt = { time, page: pageKey() };
        pilotLog("pause sent", { show: round(time), pressToSendMs: Date.now() - pressedAt });
      }
      sendState(true);
    }, PAUSE_CONFIRM_MS);
    return;
  }
  together.pauseAt = null;
  if (samePage()) {
    send({ type: "control", action, sentAt: Date.now() });
    pilotLog("play sent", { show: round(contentTime(video)) });
  }
  sendState(true);
}

function partnerNow() {
  const p = together.partner;
  return p.time + (p.playing ? (Date.now() - p.receivedAt) / 1000 : 0);
}

function sendState(force) {
  const video = mainVideo();
  const state = {
    type: "state",
    service: service.id,
    page: pageKey(),
    ad: isAdPlaying(),
    playing: !!video && !video.paused && !together.held,
    waiting: together.held, // paused on purpose until the partner catches up
    time: video ? contentTime(video) : null,
  };
  const key = `${state.page}|${state.ad}|${state.playing}|${state.waiting}`;
  const now = Date.now();
  if (!force && key === together.lastSent && now - together.lastSentAt < STATE_EVERY_MS) return;
  together.lastSent = key;
  together.lastSentAt = now;
  send(state);
}

function onPartnerMessage(msg) {
  if (msg.type === "state") {
    const prev = together.partner;
    if (msg.ad && !(prev && prev.ad)) {
      // Their break just began: remember where, by their last show position.
      together.partnerBreakAt = prev && !prev.ad && prev.time != null ? partnerNow() : msg.time;
      together.skipHold = false;
    } else if (!msg.ad) {
      together.partnerBreakAt = null;
    }
    together.partner = { ...msg, receivedAt: Date.now() };
  } else if (msg.type === "control" && samePage()) {
    const video = mainVideo();
    if (!video || isAdPlaying()) return;
    pilotLog(`${msg.action} received`, {
      show: round(contentTime(video)),
      partnerShow: round(msg.time),
      // Includes any difference between the two computers' clocks.
      delayMs: msg.sentAt ? Date.now() - msg.sentAt : null,
    });
    if (msg.action === "pause") {
      if (together.held) together.partnerPausedOnPurpose = true;
      together.pauseAt = msg.time != null ? { time: msg.time, page: pageKey() } : null;
      act(video, "pause");
    } else {
      together.pauseAt = null;
      together.partnerPausedOnPurpose = false;
      if (!together.partner.ad) act(video, "play");
    }
  } else if (msg.type === "skip" && samePage()) {
    const video = mainVideo();
    if (!video || isAdPlaying()) return;
    const target = msg.time + (rawTime(video) - contentTime(video)); // onto this player's own clock
    pilotLog(`skip ${msg.kind} received`, { show: round(contentTime(video)), to: round(msg.time) });
    seekTo(video, target);
  } else if (msg.type === "next" && partnerHere()) {
    // By now the partner is on the new title, so match on where they came from.
    if (!service.titleId || !service.openTitle || service.titleId() !== msg.from) return;
    pilotLog("next episode received", { from: msg.from, to: msg.to });
    service.openTitle(msg.to);
  } else if (msg.type === "peer-joined" || msg.type === "hello" || msg.type === "here") {
    sendState(true);
  } else if (msg.type === "peer-left") {
    together.partner = null;
  }
}

function showNotice(text, withJump) {
  if (!together.notice || !together.notice.isConnected) {
    const n = document.createElement("div");
    n.dataset.quietsyncNotice = "";
    n.style.cssText =
      "position:fixed;top:40px;left:8px;z-index:2147483647;padding:8px 10px;border-radius:8px;" +
      "font:13px/1.4 -apple-system,system-ui,sans-serif;color:#fff;background:#1a73e8;" +
      "box-shadow:0 2px 8px rgba(0,0,0,.4);max-width:320px";
    n.style.display = "flex";
    n.style.alignItems = "center";
    n.style.gap = "10px";
    n.style.maxWidth = "420px";
    const button =
      "font:inherit;cursor:pointer;border-radius:6px;padding:5px 12px;white-space:nowrap;";
    n.innerHTML =
      '<span data-text></span>' +
      `<button data-jump style="${button}border:0;background:#fff;color:#1558b0;font-weight:600">Jump to partner</button>` +
      `<button data-close title="Close" aria-label="Close" style="${button}padding:2px 8px;border:1px solid rgba(255,255,255,.7);background:transparent;color:#fff;font-size:15px">×</button>`;
    n.querySelector("[data-jump]").addEventListener("click", jumpToPartner);
    n.querySelector("[data-close]").addEventListener("click", () => {
      together.dismissedAt = drift();
      hideNotice();
    });
    // On <html>, like the pill, so its text never feeds an adapter reading the page.
    document.documentElement.appendChild(n);
    together.notice = n;
  }
  together.notice.querySelector("[data-text]").textContent = text;
  together.notice.querySelector("[data-jump]").hidden = !withJump;
}

function hideNotice() {
  if (together.notice) together.notice.remove();
  together.notice = null;
}

// Seconds you are ahead of (positive) or behind (negative) your partner.
function drift() {
  const video = mainVideo();
  if (!video || !samePage() || together.partner.time == null) return null;
  return contentTime(video) - partnerNow();
}

function jumpToPartner() {
  const video = mainVideo();
  if (!video || !samePage()) return;
  const target = partnerNow() + (rawTime(video) - contentTime(video)); // back onto this player's own clock
  log("watch together: jump", { show: contentTime(video), video: video.currentTime, partner: partnerNow() });
  seekTo(video, target);
  together.dismissedAt = null;
  hideNotice();
  if (together.partner.playing) act(video, "play");
  sendState(true);
}

function describeDrift(d) {
  const s = Math.round(Math.abs(d));
  const amount = s >= 120 ? `${Math.round(s / 60)} min` : `${s}s`;
  return `You're ${amount} ${d > 0 ? "ahead of" : "behind"} your partner.`;
}

// While waiting for the partner to catch up: they're paused outside an ad, so
// they won't catch up on their own. Stop waiting rather than both sit still.
function partnerStuck() {
  const p = together.partner;
  if (!p || p.playing || p.ad) {
    together.partnerPausedSince = null;
    return false;
  }
  if (together.partnerPausedSince === null) together.partnerPausedSince = Date.now();
  return Date.now() - together.partnerPausedSince > PAUSED_PARTNER_MS;
}

function togetherTick() {
  if (!chrome.runtime || !chrome.runtime.id) return clearInterval(togetherTimer);
  const inRoom = together.status.state === "connected";
  if (inRoom) watchTitle();
  const video = mainVideo();
  if (!inRoom || !video) {
    hideNotice();
    together.held = false;
    return;
  }
  const myAd = isAdPlaying();
  if (service.stitchedAds) countAdTime(video, myAd);
  pilotAdBreak(video, myAd);
  sendState(false);
  const same = samePage();
  const partnerAd = same && together.partner.ad;
  const justLeftAd = together.wasInAd && !myAd;
  together.wasInAd = myAd;
  if (myAd) together.skipHold = false;

  // Nobody ever pauses for the other's ad. The only automatic pause:
  //  - you just came out of your own ad and your partner is still in theirs or
  //    behind you in the show, or
  //  - (fallback, for breaks that don't line up) your partner is in an ad and
  //    you've gone AD_GRACE_SECONDS past where it began without one of yours.
  // Either way you then wait until they're out of their ad and have caught up
  // to your spot, and play on from there.
  const myTime = contentTime(video);
  const behind = () => together.partner.time == null || partnerNow() < myTime - CATCH_UP_SECONDS;
  const breakAt = together.partnerBreakAt;
  const pastGrace = partnerAd && breakAt != null && myTime - breakAt > AD_GRACE_SECONDS;
  if (!together.held && !together.skipHold && !myAd && same && !video.paused &&
      ((justLeftAd && (partnerAd || behind())) || pastGrace)) {
    together.held = true;
    act(video, "pause");
    sendState(true);
  } else if (together.held && (myAd || !same || (!partnerAd && (!behind() || partnerStuck())))) {
    together.held = false;
    together.partnerPausedSince = null;
    hideNotice();
    // Play on, unless the partner pressed pause while we waited.
    if (!myAd && (!same || together.partner.playing || !together.partnerPausedOnPurpose)) act(video, "play");
    together.partnerPausedOnPurpose = false;
    sendState(true);
  }

  alignPause(video, myAd, partnerAd);

  if (together.held) {
    together.driftTicks = 0;
    return showNotice(
      partnerAd ? "Waiting for your partner's ad to finish…" : "Waiting for your partner to catch up…",
      false
    );
  }

  // No drift notice while either side is in an ad, or the partner is waiting
  // for us on purpose: that gap closes by itself.
  const d = myAd || partnerAd || (same && together.partner.waiting) ? null : drift();
  if (d !== null && Date.now() - together.lastDriftLog > PILOT_DRIFT_EVERY_MS) {
    together.lastDriftLog = Date.now();
    pilotLog("drift", { seconds: round(d), show: round(contentTime(video)), playing: !video.paused });
  }
  if (d === null || Math.abs(d) < BACK_IN_SYNC_SECONDS) {
    together.driftTicks = 0;
    together.dismissedAt = null;
    return hideNotice();
  }
  if (Math.abs(d) < DRIFT_SECONDS) return; // in between: leave the notice as it is
  // Require two checks in a row, so a moment of network lag doesn't flash it.
  if (++together.driftTicks < 2) return;
  if (together.dismissedAt !== null && Math.abs(d - together.dismissedAt) < DRIFT_SECONDS) return;
  together.dismissedAt = null;
  log("watch together: drift", { drift: d, show: contentTime(video), video: video.currentTime, partner: partnerNow() });
  pilotLog("drift notice", { seconds: round(d) });
  showNotice(describeDrift(d), true);
}

// After a linked pause, both players stop: the presser where they pressed, the
// partner PAUSE_CONFIRM_MS plus network time later. Once both are paused,
// whoever is ahead of the presser's spot seeks back to it. Never while playing.
function alignPause(video, myAd, partnerAd) {
  const at = together.pauseAt;
  if (!at) return;
  if (at.page !== pageKey() || !samePage() || myAd || partnerAd) {
    together.pauseAt = null;
    return;
  }
  if (!video.paused || together.partner.playing) return; // not both paused yet
  together.pauseAt = null;
  const ahead = contentTime(video) - at.time;
  if (!(ahead > PAUSE_ALIGN_SECONDS)) return;
  if (!video.paused) return; // checked again right before moving
  pilotLog("pause aligned", { from: round(contentTime(video)), to: round(at.time), ahead: round(ahead) });
  seekTo(video, at.time + (rawTime(video) - contentTime(video)));
  sendState(true);
}

// Pilot log: where each of our ad breaks began and how long it ran.
function pilotAdBreak(video, myAd) {
  if (myAd && !together.adStart) {
    together.adStart = { show: contentTime(video), at: Date.now(), clock: rawTime(video) };
  } else if (!myAd && together.adStart) {
    const a = together.adStart;
    together.adStart = null;
    pilotLog("ad break", {
      show: round(a.show),
      seconds: round((Date.now() - a.at) / 1000),
      // How far the player's own clock moved during the break.
      clockAdvance: round(rawTime(video) - a.clock),
    });
  }
}

// Shared skip buttons: Skip intro / Skip recap and next episode (adapter:
// sharedControl(element) gives "intro", "recap", "next" or null).
function onSharedControl(event) {
  if (!service.sharedControl || !event.isTrusted) return;
  const kind = service.sharedControl(event.target);
  if ((kind !== "intro" && kind !== "recap") || !samePage()) return;
  // Skip intro / recap: send where the player landed, once its position is fresh.
  const video = mainVideo();
  if (!video) return;
  const before = contentTime(video);
  const report = () => {
    clearTimeout(fallback);
    setTimeout(() => {
      const time = contentTime(video);
      if (!Number.isFinite(time) || !samePage()) return;
      send({ type: "skip", kind, time });
      pilotLog(`skip ${kind} sent`, { from: round(before), to: round(time) });
    }, SKIP_SETTLE_MS);
  };
  video.addEventListener("seeked", report, { once: true });
  const fallback = setTimeout(() => video.removeEventListener("seeked", report), SKIP_WAIT_MS);
}

// Next episode, by button or autoplay: a direct jump from one title to
// another while the partner was on the first. A stop on any other page in
// between (the browse page, say) resets it, so picking another show stays yours.
function watchTitle() {
  if (!service.titleId) return;
  const id = service.titleId();
  const prev = together.title;
  if (id !== prev.id) {
    if (prev.id && id && prev.linked) {
      send({ type: "next", from: prev.id, to: id });
      pilotLog("next episode sent", { from: prev.id, to: id });
    }
    together.title = { id, linked: false };
  } else if (id) {
    together.title.linked = samePage();
  }
  try {
    sessionStorage.setItem(TITLE_KEY, JSON.stringify({ ...together.title, at: Date.now() }));
  } catch {}
}

function connectTogether() {
  const port = chrome.runtime.connect({ name: "watch" });
  together.port = port;
  port.onMessage.addListener((m) => {
    if (m.type === "status") {
      together.status = m;
      if (m.partners === 0) together.partner = null;
    } else if (m.type === "partner") {
      onPartnerMessage(m.msg);
      if (m.msg && m.msg.type === "state") tickOnEvent();
    }
  });
  // The service worker can restart; reconnect so the tab stays in the room.
  port.onDisconnect.addListener(() => {
    together.port = null;
    if (chrome.runtime && chrome.runtime.id) setTimeout(connectTogether, 1000);
  });
}

document.addEventListener("play", onUserPlayPause, true);
document.addEventListener("click", onSharedControl, true);
// A video inside a shadow root (Apple TV) doesn't pass its play, pause,
// seeked and timeupdate events up to the document, so listen on it directly.
const listenedVideos = new WeakSet();
function listenInShadow() {
  for (const v of qsVideos()) {
    if (listenedVideos.has(v) || v.getRootNode() === document) continue;
    listenedVideos.add(v);
    v.addEventListener("play", onUserPlayPause);
    v.addEventListener("pause", onUserPlayPause);
    v.addEventListener("seeked", () => v === mainVideo() && sendState(true));
    v.addEventListener("timeupdate", () => tickOnEvent());
  }
}
listenInShadow();
setInterval(listenInShadow, 1000);
document.addEventListener("pause", onUserPlayPause, true);
// Tell the partner right away when you move around in the show.
document.addEventListener("seeked", (e) => e.target === mainVideo() && sendState(true), true);
connectTogether();
const togetherTimer = setInterval(togetherTick, TOGETHER_TICK_MS);
// In a background tab (picture-in-picture, another app or desktop) Chrome can
// slow timers to once a minute while the page is silent: during a muted ad, or
// while paused waiting for the partner. Video events and the partner's
// messages aren't slowed, so tick on those as well.
let lastEventTick = 0;
function tickOnEvent() {
  const now = Date.now();
  if (now - lastEventTick < 250) return;
  lastEventTick = now;
  togetherTick();
}
document.addEventListener("timeupdate", tickOnEvent, true);
