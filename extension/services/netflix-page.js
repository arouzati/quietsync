// QuietSync, Netflix only: runs in the page itself (not the extension's
// isolated world) so it can reach Netflix's own player controls.
//
// - Seeking: Netflix's player stops with an error if anything sets
//   <video>.currentTime directly, so "Jump to partner" asks Netflix's player
//   to seek instead. together.js sends: window.postMessage({ quietsync: "seek", seconds }).
// - Position: on plans with ads, the <video> element's own clock also counts
//   ad time, so two accounts that got different ads read differently at the
//   same spot in the show. Netflix's player reports the position in the show
//   itself, and that's the clock its seek uses too. It is posted every half
//   second as { quietsync: "time", seconds }.
// - Play and pause: watch together sends { quietsync: "play" } or "pause".
//   Netflix's player does it if it offers play()/pause(); otherwise the
//   <video> element does. Which one ran is posted back as
//   { quietsync: "played", action, path: "netflix" | "video" | "failed" }.

// Netflix can hold more than one player session (previews, for example).
// The one playing the show has an id starting with "watch-", which is how
// Firefox's picture-in-picture Netflix wrapper picks it. If none does, use
// the last one.
function netflixPlayer() {
  const videoPlayer = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
  const ids = videoPlayer.getAllPlayerSessionIds();
  const id = ids.find((s) => typeof s === "string" && s.startsWith("watch-")) || ids[ids.length - 1];
  return videoPlayer.getVideoPlayerBySessionId(id);
}

// The show's <video>: the longest one on the page (ads and previews are short).
function showVideo() {
  let best = null;
  for (const v of document.querySelectorAll("video")) {
    const d = Number.isFinite(v.duration) ? v.duration : 0;
    if (!best || d > (Number.isFinite(best.duration) ? best.duration : 0)) best = v;
  }
  return best;
}

window.addEventListener("message", (event) => {
  if (event.source !== window || !event.data) return;
  const action = event.data.quietsync;
  if (action !== "play" && action !== "pause") return;
  let path = "failed";
  try {
    const player = netflixPlayer();
    if (player && typeof player[action] === "function") {
      player[action]();
      path = "netflix";
    }
  } catch {}
  if (path === "failed") {
    const video = showVideo();
    if (video) {
      path = "video";
      const r = video[action]();
      if (r && r.catch) r.catch(() => {});
    }
  }
  window.postMessage({ quietsync: "played", action, path }, location.origin);
});

window.addEventListener("message", (event) => {
  if (event.source !== window || !event.data || event.data.quietsync !== "seek") return;
  const seconds = Number(event.data.seconds);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 7 * 24 * 3600) return;
  try {
    netflixPlayer().seek(Math.round(seconds * 1000));
  } catch (e) {
    console.warn("[QuietSync] Could not move Netflix's player; seek by hand.", e);
  }
});

function postTime() {
  let seconds = null;
  try {
    const ms = netflixPlayer().getCurrentTime();
    if (Number.isFinite(ms)) seconds = ms / 1000;
  } catch {}
  window.postMessage({ quietsync: "time", seconds }, location.origin);
}
setInterval(postTime, 500);
// Timers slow down in a background tab (picture-in-picture); video events don't.
let lastPosted = 0;
document.addEventListener(
  "timeupdate",
  () => {
    if (Date.now() - lastPosted < 250) return;
    lastPosted = Date.now();
    postTime();
  },
  true
);
