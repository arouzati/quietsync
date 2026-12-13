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

// Matches "Ad 1 of 5", "Ads 2 of 3", "Ad1 of 5", "Ad · 1 of 5", "Ad 1/5".
const NETFLIX_AD_PATTERN = /(?:^|[^a-z])Ads?\s*[·:|\-]?\s*\d+\s*(?:of|\/)\s*\d+/i;

globalThis.QuietSyncService = {
  id: "netflix",
  name: "Netflix",
  badgeHint: 'the "Ad 1 of 5" badge',
  isAdPlaying() {
    return NETFLIX_AD_PATTERN.test(document.body.innerText);
  },
};
