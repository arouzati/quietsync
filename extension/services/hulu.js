// QuietSync adapter: Hulu (www.hulu.com).
//
// During an ad break Hulu's player shows an ad bar with a countdown
// (.AdUnitView__adBar, with .AdUnitView__adBar__timer inside it), and the
// timeline playhead switches to .Timeline__playhead--ad. Either one counts.

globalThis.QuietSyncService = {
  id: "hulu",
  stitchedAds: true, // ads play inside the show's own stream
  name: "Hulu",
  badgeHint: "its ad countdown bar (AdUnitView__adBar)",
  isAdPlaying() {
    return !!document.querySelector(".AdUnitView__adBar, .Timeline__playhead--ad");
  },
};
