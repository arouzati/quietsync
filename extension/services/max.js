// QuietSync adapter: HBO Max (play.hbomax.com, and the older play.max.com).
//
// During an ad break the player shows an ad timer, marked
// data-testid="player-ux-ad-timer", reading e.g. "1 of 3" and ":25". It counts
// only while visible and not empty, in case the element is kept in the page
// between breaks.

function quietSyncVisibleWithText(el) {
  return el.getClientRects().length > 0 && el.textContent.trim() !== "";
}

globalThis.QuietSyncService = {
  id: "max",
  stitchedAds: true, // ads play inside the show's own stream
  name: "HBO Max",
  badgeHint: 'its ad timer (data-testid="player-ux-ad-timer")',
  isAdPlaying() {
    return [...document.querySelectorAll('[data-testid="player-ux-ad-timer"]')].some(
      quietSyncVisibleWithText
    );
  },
};
