// QuietSync adapter: HBO Max (www.hbomax.com, where the player moved by
// Dec 2026, plus the older play.hbomax.com and play.max.com).
//
// During an ad break the player shows an ad timer, marked
// data-testid="player-ux-ad-timer", reading e.g. "1 of 3" and ":25". It counts
// only while visible and not empty, in case the element is kept in the page
// between breaks.
//
// Second signal (seen on the live player Dec 2026, not yet during a break):
// the player keeps an empty, zero-size overlay data-testid="ad" in the page and
// fills it during an ad. Ads shown while paused live in data-testid="pause_ad"
// and never count.

function quietSyncVisibleWithText(el) {
  return el.getClientRects().length > 0 && el.textContent.trim() !== "";
}

function quietSyncMaxAdOverlay() {
  for (const el of document.querySelectorAll('[data-testid="ad"]')) {
    if (el.closest('[data-testid="pause_ad"]')) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && el.textContent.trim() !== "") return true;
  }
  return false;
}

globalThis.QuietSyncService = {
  id: "max",
  stitchedAds: true, // ads play inside the show's own stream
  name: "HBO Max",
  badgeHint: 'its ad timer (data-testid="player-ux-ad-timer") or ad overlay (data-testid="ad")',
  isAdPlaying() {
    return (
      [...document.querySelectorAll('[data-testid="player-ux-ad-timer"]')].some(quietSyncVisibleWithText) ||
      quietSyncMaxAdOverlay()
    );
  },
};
