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

function netflixPlayer() {
  const videoPlayer = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
  const ids = videoPlayer.getAllPlayerSessionIds();
  return videoPlayer.getVideoPlayerBySessionId(ids[ids.length - 1]);
}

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
