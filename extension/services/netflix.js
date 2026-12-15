// QuietSync adapter: Netflix (www.netflix.com).
//
// Netflix's web player shows a badge such as "Ad 1 of 5" during an ad break.
// The adapter looks for that text anywhere on the page, which is layout-
// independent on purpose, since Netflix's class names change often.
//
// Adapter contract (read by core.js, which is loaded after this file):
//   id            short stable name, used in logs and settings
//   name          display name, used in the pill and tooltips
//   isAdPlaying() true while an ad is on screen
//   badgeHint     optional: what the ad marker looks like, for debug warnings
//   stitchedAds   optional: ads play inside the show's own <video> stream
//   seekTo(v, s)  optional: how to move the player to s seconds (watch together)
//   contentTime(v) optional: position in the show itself, in seconds
//   playPause(v, a) optional: how to play ("play") or pause ("pause") the player
//   sharedControl(el) optional: "intro", "recap" or "next" if el is one of the
//                 service's skip buttons that watch together shares
//   titleId()     optional: the id of the title being watched
//   openTitle(id) optional: open that title (the partner pressed next episode)

// Matches "Ad 1 of 5", "Ads 2 of 3", "Ad1 of 5", "Ad · 1 of 5", "Ad 1/5".
// Position in the show from Netflix's own player, posted by netflix-page.js.
let netflixTime = { seconds: null, at: 0 };
window.addEventListener("message", (event) => {
  if (event.source !== window || !event.data || event.data.quietsync !== "time") return;
  const seconds = event.data.seconds;
  netflixTime = { seconds: Number.isFinite(seconds) ? seconds : null, at: Date.now() };
});

// Which way netflix-page.js ran a play or pause: Netflix's player or the
// <video> element. Logged only with debug logging on.
window.addEventListener("message", (event) => {
  if (event.source !== window || !event.data || event.data.quietsync !== "played") return;
  const { action, path } = event.data;
  if ((action === "play" || action === "pause") && (path === "netflix" || path === "video" || path === "failed")) {
    if (typeof pilotLog === "function") pilotLog(`${action} ran`, { path });
  }
});

// Netflix's skip buttons. The data-uia names and class names come from other
// open-source tools; they have not been checked on the real site yet.
const NETFLIX_SKIP = {
  intro: '[data-uia="player-skip-intro"]',
  recap: '[data-uia="player-skip-recap"]',
  // A generic skip button; "intro" or "recap" is read from its data-uia.
  either: ".watch-video--skip-content-button",
  next: '[data-uia="next-episode-seamless-button"], [data-uia="next-episode-seamless-button-draining"]',
};

const NETFLIX_AD_PATTERN = /(?:^|[^a-z])Ads?\s*[·:|\-]?\s*\d+\s*(?:of|\/)\s*\d+/i;
// Some breaks show a countdown instead, "Ad 30" or "Ad 0:25", on a line of its
// own. Requiring the whole line keeps text like "Ad 30 days free" out.
const NETFLIX_AD_COUNTDOWN = /(?:^|\n)[ \t]*Ads?[ \t]*[·:|\-]?\s*(?:\d{1,2}:)?\d{1,3}[ \t]*(?:\n|$)/i;

// Second signal, independent of the badge's wording: the ad info block that
// Netflix's player draws during a break. Ads shown while you're paused
// ("pause ads", data-uia containing "pause-ad") are never an ad break.
const NETFLIX_AD_INFO = '[data-uia="ads-info-container"], [data-uia="ads-info-time"]';
const NETFLIX_PAUSE_AD = '[data-uia*="pause-ad"]';

function netflixAdInfoShown() {
  for (const el of document.querySelectorAll(NETFLIX_AD_INFO)) {
    if (!el.closest(NETFLIX_PAUSE_AD) && el.getClientRects().length > 0) return true;
  }
  return false;
}

// Page text without any pause ad's text.
function netflixPageText() {
  let text = document.body.innerText;
  for (const el of document.querySelectorAll(NETFLIX_PAUSE_AD)) {
    const t = el.innerText;
    if (t) text = text.split(t).join("\n");
  }
  return text;
}

globalThis.QuietSyncService = {
  id: "netflix",
  name: "Netflix",
  // On plans with ads, ads play in the show's own player and may advance its
  // clock; together.js takes off any advance seen during an ad.
  stitchedAds: true,
  badgeHint: 'the "Ad 1 of 5" or "Ad 30" badge',
  isAdPlaying() {
    if (netflixAdInfoShown()) return true;
    const text = netflixPageText();
    return NETFLIX_AD_PATTERN.test(text) || NETFLIX_AD_COUNTDOWN.test(text);
  },
  // Watch together: Netflix breaks if currentTime is set directly, so seeking
  // goes through its own player in netflix-page.js.
  // The <video> clock includes ad time on plans with ads, so use the player's
  // own show position (fresh within 2 s; it is posted every 0.5 s), moved on
  // by the time since it was read if the show is playing.
  // While paused the position doesn't move, so an older reading still holds
  // (timers run slowly in a background tab, such as during picture-in-picture).
  contentTime(video) {
    if (netflixTime.seconds === null || (!video.paused && Date.now() - netflixTime.at > 2000)) return NaN;
    return netflixTime.seconds + (video.paused ? 0 : (Date.now() - netflixTime.at) / 1000);
  },
  seekTo(video, seconds) {
    window.postMessage({ quietsync: "seek", seconds }, location.origin);
  },
  // Netflix's own player plays and pauses if it offers to; netflix-page.js
  // falls back to the <video> element and reports which ran.
  playPause(video, action) {
    window.postMessage({ quietsync: action }, location.origin);
  },
  sharedControl(el) {
    if (!(el instanceof Element)) return null;
    if (el.closest(NETFLIX_SKIP.intro)) return "intro";
    if (el.closest(NETFLIX_SKIP.recap)) return "recap";
    if (el.closest(NETFLIX_SKIP.next)) return "next";
    const skip = el.closest(NETFLIX_SKIP.either);
    if (skip) {
      const uia = (skip.getAttribute("data-uia") || "") + " " + (skip.textContent || "");
      return /recap/i.test(uia) ? "recap" : "intro";
    }
    return null;
  },
  titleId() {
    const m = /^\/watch\/(\d+)/.exec(location.pathname);
    return m ? m[1] : null;
  },
  openTitle(id) {
    if (!/^\d{1,20}$/.test(id)) return;
    location.assign(`https://www.netflix.com/watch/${id}`);
  },
};
