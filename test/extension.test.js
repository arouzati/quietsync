// End-to-end tests: loads the real extension into Chromium and serves a fake
// player page at each supported service's address. Every request is answered
// locally, so nothing goes to Netflix, YouTube, Hulu, HBO Max or Amazon.
//
// Run: npm test   (first time: npm install && npx playwright install chromium)
//
// These check the extension's own logic. They cannot tell you whether a service
// still draws the ad marker its adapter looks for; turn on debug logging for that.

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { chromium } = require("playwright");

const EXT = path.resolve(__dirname, "..", "extension");
const FIXTURE = fs.readFileSync(path.join(__dirname, "fixture.html"), "utf8");
const URL = "https://www.netflix.com/watch/12345";
// One player address per adapter in extension/services/.
const SERVICE_URLS = {
  youtube: "https://www.youtube.com/watch?v=abc123",
  hulu: "https://www.hulu.com/watch/12345",
  max: "https://www.hbomax.com/video/watch/12345",
  "max on play.hbomax.com": "https://play.hbomax.com/video/watch/12345",
  primevideo: "https://www.primevideo.com/detail/12345",
  "primevideo on amazon.com": "https://www.amazon.com/gp/video/detail/12345",
};
const FAKE_HOSTS = ["www.netflix.com", "www.youtube.com", "www.hulu.com", "play.hbomax.com", "www.hbomax.com", "www.primevideo.com", "www.amazon.com"];

let context, worker, userDataDir;

before(async () => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "quietsync-test-"));
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium", // full Chromium: the headless shell cannot load extensions
    // Optional: point at an already-installed Chromium instead of Playwright's own.
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      "--autoplay-policy=no-user-gesture-required", // let the fake player play() unmuted
      // Every page request is answered locally by context.route() below, but Chromium
      // still opens connections to the host on its own (preconnect). Keep the test
      // browser off the real network so it never contacts a streaming service.
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
  });
  for (const host of FAKE_HOSTS) {
    await context.route(`https://${host}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: FIXTURE })
    );
  }
  worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
});

after(async () => {
  await context?.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const p of context.pages()) await p.close();
  await worker.evaluate(() => chrome.storage.local.set({ enabled: true, debug: false }));
  await worker.evaluate(() => self.quietSync.setEnabled(true));
});

async function openPlayer(url = URL) {
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector("[data-quietsync-pill]"));
  return page;
}

// Poll until fn() deep-equals expected, or fail with the last value seen.
async function eventually(fn, expected, timeout = 4000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    try {
      assert.deepEqual(last, expected);
      return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.deepEqual(last, expected);
}

const muted = (page) => () => page.evaluate(() => fake.muted());
const pill = (page) => () => page.evaluate(() => fake.pillText());
const badge = () =>
  worker.evaluate(async () => {
    // Tests keep exactly one tab open. (Filtering by URL would need the "tabs" permission.)
    const tabs = await chrome.tabs.query({});
    return chrome.action.getBadgeText({ tabId: tabs[tabs.length - 1].id });
  });

test("mutes every player during an ad and unmutes after", async () => {
  const page = await openPlayer();
  await eventually(muted(page), [false, false]);
  await eventually(pill(page), "QuietSync: on (2 players)");

  await page.evaluate(() => fake.showAd(1, 3));
  await eventually(muted(page), [true, true]);
  await eventually(pill(page), "QuietSync: AD, muted (2 players)");
  await eventually(badge, "AD");

  await page.evaluate(() => fake.endAd());
  await eventually(muted(page), [false, false]);
  await eventually(badge, "");
});

test("a player you muted yourself stays muted after the ad", async () => {
  const page = await openPlayer();
  await page.evaluate(() => (document.getElementById("show").muted = true));
  await page.evaluate(() => fake.showAd());
  await eventually(muted(page), [true, true]);
  await page.evaluate(() => fake.endAd());
  await eventually(muted(page), [true, false]);
});

test("re-mutes if the page unmutes during the ad", async () => {
  const page = await openPlayer();
  await page.evaluate(() => fake.showAd());
  await eventually(muted(page), [true, true]);
  await page.evaluate(() => (document.getElementById("ad").muted = false));
  await eventually(muted(page), [true, true]);
});

test("badge text variants that count as an ad", async () => {
  const page = await openPlayer();
  for (const text of ["Ad 1 of 5", "Ads 2 of 3", "Ad1 of 5", "Ad · 1 of 5", "Ad 1/5", "AD 3 OF 4", "Ad 30", "Ad 0:25", "Ad\n22"]) {
    await page.evaluate((t) => fake.setOverlay(t), text);
    await eventually(muted(page), [true, true]).catch(() => assert.fail(`not detected: "${text}"`));
    await page.evaluate(() => fake.endAd());
    await eventually(muted(page), [false, false]);
  }
});

test("text that must not count as an ad", async () => {
  const page = await openPlayer();
  for (const text of ["Bad 1 of 5", "Episode 1 of 5", "Read 2 of 3", "Ad-free plan", "Ad 30 days free", "Bad 30", "Chapter 30"]) {
    await page.evaluate((t) => fake.setOverlay(t), text);
    await new Promise((r) => setTimeout(r, 1200)); // a couple of checks
    assert.deepEqual(await muted(page)(), [false, false], `false positive: "${text}"`);
  }
});

test("Netflix: the ad info block counts as an ad even without badge text", async () => {
  const page = await openPlayer();
  for (const uia of ["ads-info-container", "ads-info-time"]) {
    await page.evaluate((u) => fake.setHTML(`<div data-uia="${u}">&nbsp;</div>`), uia);
    await eventually(muted(page), [true, true]).catch(() => assert.fail(`not detected: ${uia}`));
    await page.evaluate(() => fake.setHTML(""));
    await eventually(muted(page), [false, false]);
  }
});

test("Netflix: an ad shown while paused never counts as an ad break", async () => {
  const page = await openPlayer();
  await page.evaluate(() =>
    fake.setHTML(
      '<div data-uia="pause-ad-container"><span>Ad 1 of 1</span>' +
        '<div data-uia="ads-info-container"><span data-uia="ads-info-time">Ad 30</span></div></div>'
    )
  );
  await new Promise((r) => setTimeout(r, 1200));
  assert.deepEqual(await muted(page)(), [false, false]);
});

test("turning it off unmutes and shows OFF; turning it on mutes again", async () => {
  const page = await openPlayer();
  await page.evaluate(() => fake.showAd());
  await eventually(muted(page), [true, true]);

  const now = await worker.evaluate(() => self.quietSync.toggleEnabled());
  assert.equal(now, false);
  await eventually(muted(page), [false, false]);
  await eventually(badge, "OFF");
  await eventually(pill(page), null);

  await worker.evaluate(() => self.quietSync.toggleEnabled());
  await eventually(muted(page), [true, true]);
  await eventually(badge, "AD");
});

test("when off before the page loads, it never mutes", async () => {
  await worker.evaluate(() => self.quietSync.setEnabled(false));
  const page = await context.newPage();
  await page.goto(URL);
  await page.evaluate(() => fake.showAd());
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(await muted(page)(), [false, false]);
  await eventually(badge, "OFF");
});

test("clicking the pill hides it", async () => {
  const page = await openPlayer();
  await page.click("[data-quietsync-pill]");
  await page.evaluate(() => fake.showAd());
  await eventually(muted(page), [true, true]); // still mutes
  assert.equal(await pill(page)(), null);
});

test("debug logging flags a short video playing with no badge", async () => {
  await worker.evaluate(() => chrome.storage.local.set({ debug: true }));
  const page = await openPlayer();
  const warnings = [];
  page.on("console", (m) => m.type() === "warning" && warnings.push(m.text()));
  await page.evaluate(() => fake.setOverlay("Anzeige 1 von 3")); // e.g. a reworded badge
  await page.evaluate(() => fake.fakePlaying("ad", 30));
  await eventually(() => warnings.some((w) => w.includes("30s video is playing")), true);
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(warnings.length, 1, "each video is reported once");
});

test("debug logging off: no warnings", async () => {
  const page = await openPlayer();
  const warnings = [];
  page.on("console", (m) => m.type() === "warning" && warnings.push(m.text()));
  await page.evaluate(() => fake.fakePlaying("ad", 30));
  await new Promise((r) => setTimeout(r, 1200));
  assert.deepEqual(warnings, []);
});

// Each adapter: its own ad marker mutes, and the page without it does not.
for (const [service, url] of Object.entries(SERVICE_URLS)) {
  test(`${service}: mutes during an ad and unmutes after`, async () => {
    const page = await openPlayer(url);
    await eventually(muted(page), [false, false]);
    await page.evaluate(() => fake.showAd(2, 4));
    await eventually(muted(page), [true, true]);
    await eventually(badge, "AD");
    await page.evaluate(() => fake.endAd());
    await eventually(muted(page), [false, false]);
    await eventually(badge, "");
  });
}

test("max: a filled ad overlay counts as an ad", async () => {
  const page = await openPlayer(SERVICE_URLS.max);
  await page.evaluate(() => fake.setHTML('<div data-testid="ad" style="width:200px;height:50px">Ad 1 of 2 · 0:30</div>'));
  await eventually(muted(page), [true, true]);
  await page.evaluate(() => fake.setHTML('<div data-testid="ad"></div>'));
  await eventually(muted(page), [false, false]);
});

test("adapters ignore the Netflix badge text on other services", async () => {
  // Only Netflix's adapter reads page text, so "Ad 1 of 3" elsewhere is not an ad.
  const page = await openPlayer(SERVICE_URLS.youtube);
  await page.evaluate(() => fake.setOverlay("Ad 1 of 3"));
  await new Promise((r) => setTimeout(r, 1200));
  assert.deepEqual(await muted(page)(), [false, false]);
});

test("markers that must not count as an ad", async () => {
  const cases = [
    // An empty or hidden ad timer left in the page between breaks.
    [SERVICE_URLS.max, '<div data-testid="player-ux-ad-timer"></div>'],
    [SERVICE_URLS.max, '<div data-testid="player-ux-ad-timer" style="display:none">1 of 3</div>'],
    // HBO Max keeps an empty, zero-size ad overlay in the page; pause ads aren't breaks.
    [SERVICE_URLS.max, '<div data-testid="ad"></div>'],
    [SERVICE_URLS.max, '<div data-testid="pause_ad"><div data-testid="ad" style="width:200px;height:50px">Sponsored</div></div>'],
    [SERVICE_URLS.primevideo, '<div class="atvwebplayersdk-ad-timer" style="display:none">Ad 0:20</div>'],
    // Prime's "Go ad free" upsell is not an ad break.
    [SERVICE_URLS.primevideo, '<button class="atvwebplayersdk-go-ad-free-button">Go ad free</button>'],
  ];
  for (const [url, html] of cases) {
    const page = await openPlayer(url);
    await page.evaluate((h) => fake.setHTML(h), html);
    await new Promise((r) => setTimeout(r, 1200));
    assert.deepEqual(await muted(page)(), [false, false], `false positive on ${url}: ${html}`);
    await page.close();
  }
});

// Picture-in-picture (pip.js). The button beside the pill opens it; Netflix's
// disablePictureInPicture flag must not stop it; ad muting keeps working in it.
test("PiP button opens picture-in-picture on the show, even when the page disabled it", async () => {
  const page = await openPlayer();
  await page.evaluate(async () => {
    // Picture-in-picture needs a video track, so play a canvas stream.
    const show = document.getElementById("show");
    show.setAttribute("disablepictureinpicture", "");
    const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 36 });
    canvas.getContext("2d").fillRect(0, 0, 64, 36);
    show.srcObject = canvas.captureStream(5);
    await show.play();
  });
  await page.waitForFunction(() => document.querySelector("[data-quietsync-pip]"));
  assert.equal(await page.evaluate(() => document.querySelector("[data-quietsync-pip]").textContent), "PiP");

  await page.click("[data-quietsync-pip]");
  await eventually(() => page.evaluate(() => document.pictureInPictureElement?.id ?? null), "show");
  await eventually(() => page.evaluate(() => document.querySelector("[data-quietsync-pip]").textContent), "Exit PiP");

  // Ads are still muted while the show is in picture-in-picture.
  await page.evaluate(() => fake.showAd());
  await eventually(muted(page), [true, true]);
  await page.evaluate(() => fake.endAd());
  await eventually(muted(page), [false, false]);

  await page.click("[data-quietsync-pip]");
  await eventually(() => page.evaluate(() => document.pictureInPictureElement?.id ?? null), null);
});

test("the PiP button hides with the pill", async () => {
  const page = await openPlayer();
  await page.waitForFunction(() => document.querySelector("[data-quietsync-pip]"));
  await page.click("[data-quietsync-pill]");
  await eventually(() => page.evaluate(() => !!document.querySelector("[data-quietsync-pip], [data-quietsync-pill]")), false);
});
