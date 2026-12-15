// QuietSync adapter: Apple TV (tv.apple.com).
//
// Apple TV has no plan with ads, so there is nothing to mute: this adapter is
// for watch together only (linked play and pause, pause alignment, drift).
// Live sports on Apple TV do have commercial breaks, but QuietSync doesn't
// recognise them.
//
// Apple's web player can keep its <video> inside the shadow root of a custom
// element (amp-video-player, apple-tv-plus-player), so findVideos() looks
// there too. Those element names come from other open-source extensions and
// have not been checked on the real site yet.

const APPLE_PLAYER_HOSTS = "amp-video-player, apple-tv-plus-player";
const APPLE_PLAYER_FALLBACK = "dialog[open] *"; // the player opens in a dialog

globalThis.QuietSyncService = {
  id: "appletv",
  name: "Apple TV",
  badgeHint: "an ad marker (Apple TV has no plan with ads)",
  isAdPlaying() {
    return false;
  },
  findVideos() {
    const videos = new Set(document.querySelectorAll("video"));
    const addFrom = (selector) => {
      for (const host of document.querySelectorAll(selector)) {
        if (host.shadowRoot) for (const v of host.shadowRoot.querySelectorAll("video")) videos.add(v);
      }
    };
    addFrom(APPLE_PLAYER_HOSTS);
    if (videos.size === 0) addFrom(APPLE_PLAYER_FALLBACK);
    return videos;
  },
};
