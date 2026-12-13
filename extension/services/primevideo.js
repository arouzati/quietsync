// QuietSync adapter: Prime Video (www.primevideo.com and www.amazon.com/gp/video).
//
// Prime Video's web player shows an ad timer during a break, built from
// elements whose class starts with "atvwebplayersdk-ad-timer" (e.g. "Ad 0:20").
// It counts only while visible and not empty. The "Go ad free" upsell button
// also has "ad" in its class but is a different name, so it never matches.

const PRIME_AD_SELECTOR = '[class*="atvwebplayersdk-ad-timer"]';

function quietSyncVisibleWithText(el) {
  return el.getClientRects().length > 0 && el.textContent.trim() !== "";
}

globalThis.QuietSyncService = {
  id: "primevideo",
  stitchedAds: true, // ads play inside the show's own stream
  name: "Prime Video",
  badgeHint: "its ad timer (atvwebplayersdk-ad-timer)",
  isAdPlaying() {
    return [...document.querySelectorAll(PRIME_AD_SELECTOR)].some(quietSyncVisibleWithText);
  },
};
