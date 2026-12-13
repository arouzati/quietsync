// QuietSync watch together: keeps two people's players in step.
//
// Loaded after core.js in every player tab, and uses its isAdPlaying() and the
// service adapter. background.js carries messages to and from the relay.
//
// - Play and pause: when you play or pause, your partner's player does too.
// - Ads: while your partner is in an ad and you are not, your show is paused
//   ("held") so you don't run ahead; it resumes when their ad ends. Your
//   streaming accounts get different ads, so this is what keeps you together.
// - Drift: if your show positions are more than DRIFT_SECONDS apart (one of you
//   skipped around), both of you get a notice. Whoever clicks "Jump" moves their
//   own player to the other's position. Nothing is ever seeked automatically.

const TOGETHER_TICK_MS = 500;
const STATE_EVERY_MS = 2000;
const DRIFT_SECONDS = 8; // show the notice past this
const BACK_IN_SYNC_SECONDS = 3; // hide it again under this
const PARTNER_STALE_MS = 10000; // no state from the partner this long: treat as gone

const together = {
  port: null,
  status: { state: "off", partners: 0 },
  partner: null, // last state from the partner, plus receivedAt
  held: false, // we paused the show because the partner is in an ad
  ours: new WeakMap(), // video -> "play"/"pause" we triggered, so its event isn't echoed
  lastSent: "",
  lastSentAt: 0,
  notice: null,
  dismissedAt: null, // drift value when the notice was closed
  driftTicks: 0,
  skipHold: false, // you pressed play during a hold: don't hold again for this ad
  adSeconds: 0, // stitched-ad services: ad time played in the show's own player
  lastTime: null,
};

// The show's player: the longest video on the page (ads and previews are short).
function mainVideo() {
  let best = null;
  for (const v of document.querySelectorAll("video")) {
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

// Where you are in the show itself. Hulu, HBO Max and Prime Video stitch ads into
// the show's own stream, so their player position includes every ad played so
// far, and two accounts get different ads. For those (adapter: stitchedAds) the
// ad time watched in this tab is taken off. It is approximate: it does not know
// about ads you skipped past by seeking.
function contentTime(video) {
  if (service.contentTime) {
    const t = service.contentTime(video);
    if (Number.isFinite(t)) return t;
  }
  return video.currentTime - (service.stitchedAds ? together.adSeconds : 0);
}

function countAdTime(video, myAd) {
  const t = video.currentTime;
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
function act(video, action) {
  if (action === "pause" ? video.paused : !video.paused) return;
  together.ours.set(video, action);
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
  if (samePage()) send({ type: "control", action });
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
    time: video ? contentTime(video) : null,
  };
  const key = `${state.page}|${state.ad}|${state.playing}`;
  const now = Date.now();
  if (!force && key === together.lastSent && now - together.lastSentAt < STATE_EVERY_MS) return;
  together.lastSent = key;
  together.lastSentAt = now;
  send(state);
}

function onPartnerMessage(msg) {
  if (msg.type === "state") {
    together.partner = { ...msg, receivedAt: Date.now() };
  } else if (msg.type === "control" && samePage()) {
    const video = mainVideo();
    if (!video || isAdPlaying()) return;
    if (msg.action === "pause") act(video, "pause");
    else if (!together.partner.ad) act(video, "play");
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
  log("watch together: jump", { show: contentTime(video), video: video.currentTime, partner: partnerNow() });
  seekTo(video, partnerNow());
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

function togetherTick() {
  if (!chrome.runtime || !chrome.runtime.id) return clearInterval(togetherTimer);
  const inRoom = together.status.state === "connected";
  const video = mainVideo();
  if (!inRoom || !video) {
    hideNotice();
    together.held = false;
    return;
  }
  const myAd = isAdPlaying();
  if (service.stitchedAds) countAdTime(video, myAd);
  sendState(false);
  const partnerAd = samePage() && together.partner.ad;
  if (!partnerAd) together.skipHold = false;

  // Hold while the partner is in an ad and we are not; release when it ends.
  if (partnerAd && !myAd) {
    if (!together.held && !together.skipHold && !video.paused) {
      together.held = true;
      act(video, "pause");
      sendState(true);
    }
  } else if (together.held) {
    together.held = false;
    // Resume, unless the partner paused right after their ad.
    if (!myAd && (!samePage() || together.partner.playing)) act(video, "play");
    sendState(true);
  }

  if (together.held) {
    together.driftTicks = 0;
    return showNotice("Waiting for your partner's ad to finish…", false);
  }

  const d = myAd || partnerAd ? null : drift();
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
  showNotice(describeDrift(d), true);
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
    }
  });
  // The service worker can restart; reconnect so the tab stays in the room.
  port.onDisconnect.addListener(() => {
    together.port = null;
    if (chrome.runtime && chrome.runtime.id) setTimeout(connectTogether, 1000);
  });
}

document.addEventListener("play", onUserPlayPause, true);
document.addEventListener("pause", onUserPlayPause, true);
connectTogether();
const togetherTimer = setInterval(togetherTick, TOGETHER_TICK_MS);
