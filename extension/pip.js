// QuietSync picture-in-picture: keeps the show playing in a small floating
// window while you're in another tab, another app, or another desktop.
//
// Loaded after together.js in every player tab (it uses together.js's
// mainVideo() to pick the show's player).
//
// Three ways in:
// - Automatic: when you switch to another tab while the show is playing with
//   sound, Chrome opens picture-in-picture by itself and closes it when you
//   come back. This uses Chrome's automatic picture-in-picture (Chrome 134+),
//   which Chrome only allows for a page that registers a media session
//   "enterpictureinpicture" handler, so this file registers one. The first
//   time, Chrome asks whether Netflix may do this; choose "Allow on every visit".
//   Turn it off from the toolbar icon's right-click menu.
// - The PiP button next to the QuietSync pill on the page.
// - A keyboard shortcut (Option+P on a Mac, Alt+P elsewhere; change it at
//   chrome://extensions/shortcuts), or "Picture-in-picture" in the toolbar
//   icon's right-click menu. background.js runs toggle() below for both.
//
// Some services (Netflix) mark their player disablePictureInPicture, which only
// hides Chrome's own menu item; the video still plays in picture-in-picture
// once the flag is cleared. Muting ads and watch together keep working while
// in picture-in-picture: they act on the same <video> element.

const PIP_SETTINGS = { autoPip: true };

const QuietSyncPip = (() => {
  let autoPip = true;
  let handlerSet = false;

  function video() {
    return typeof mainVideo === "function" ? mainVideo() : document.querySelector("video");
  }

  function supported() {
    return !!document.pictureInPictureEnabled && "requestPictureInPicture" in HTMLVideoElement.prototype;
  }

  async function enter(v = video()) {
    if (!v || !supported()) return false;
    if (document.pictureInPictureElement === v) return true;
    // Netflix sets this; clear it right before asking, in case it was set again.
    v.disablePictureInPicture = false;
    v.removeAttribute("disablepictureinpicture");
    try {
      await v.requestPictureInPicture();
      log("picture-in-picture on");
      return true;
    } catch (e) {
      console.warn("[QuietSync] Could not open picture-in-picture:", e && e.message ? e.message : e);
      return false;
    }
  }

  async function exit() {
    if (!document.pictureInPictureElement) return;
    try {
      await document.exitPictureInPicture();
    } catch {}
  }

  function toggle() {
    return document.pictureInPictureElement ? exit().then(() => false) : enter();
  }

  // Chrome's automatic picture-in-picture: Chrome calls this handler (with no
  // click needed) when you leave the tab while the show is playing.
  function syncHandler() {
    if (!("mediaSession" in navigator)) return;
    const want = autoPip && supported();
    if (want === handlerSet) return;
    try {
      navigator.mediaSession.setActionHandler("enterpictureinpicture", want ? () => enter() : null);
      handlerSet = want;
      log(`automatic picture-in-picture ${want ? "on" : "off"}`);
    } catch (e) {
      // This Chrome is too old for the "enterpictureinpicture" action.
      handlerSet = false;
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.autoPip) {
      autoPip = changes.autoPip.newValue !== false;
      syncHandler();
    }
  });
  chrome.storage.local.get(PIP_SETTINGS).then((s) => {
    autoPip = s.autoPip !== false;
    syncHandler();
  });
  // Players can replace the media session's handlers when a new video loads;
  // set ours again whenever a video starts playing.
  document.addEventListener(
    "play",
    () => {
      handlerSet = false;
      syncHandler();
    },
    true
  );

  return { enter, exit, toggle, supported, isOn: () => !!document.pictureInPictureElement };
})();

globalThis.QuietSyncPip = QuietSyncPip;
