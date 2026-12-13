// QuietSync, Netflix only: runs in the page itself (not the extension's
// isolated world) so it can reach Netflix's own player controls.
//
// Netflix's player stops with an error if anything sets <video>.currentTime
// directly, so "Jump to partner" asks Netflix's player to seek instead.
// together.js sends: window.postMessage({ quietsync: "seek", seconds }).

window.addEventListener("message", (event) => {
  if (event.source !== window || !event.data || event.data.quietsync !== "seek") return;
  const seconds = Number(event.data.seconds);
  if (!Number.isFinite(seconds) || seconds < 0) return;
  try {
    const videoPlayer = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
    const ids = videoPlayer.getAllPlayerSessionIds();
    const player = videoPlayer.getVideoPlayerBySessionId(ids[ids.length - 1]);
    player.seek(Math.round(seconds * 1000));
  } catch (e) {
    console.warn("[QuietSync] Could not move Netflix's player; seek by hand.", e);
  }
});
