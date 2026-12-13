// QuietSync adapter: YouTube (www.youtube.com).
//
// YouTube adds the class "ad-showing" to its player element (#movie_player)
// for exactly the length of an ad, and removes it when the video resumes.
// Permanent containers such as .video-ads are deliberately not used: they stay
// in the page during normal playback.

globalThis.QuietSyncService = {
  id: "youtube",
  name: "YouTube",
  badgeHint: 'the "ad-showing" class on its player',
  isAdPlaying() {
    return !!document.querySelector("#movie_player.ad-showing, .html5-video-player.ad-showing");
  },
};
