// Watch together: two separate browsers (two "computers"), each with the real
// extension, joined through a stand-in relay on 127.0.0.1 that behaves like
// relay/worker.js. Player pages are answered locally as in extension.test.js,
// so nothing goes to a streaming service or to Cloudflare.

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const os = require("node:os");
const { chromium } = require("playwright");
const { WebSocketServer } = require("ws");

const EXT = path.resolve(__dirname, "..", "extension");
const FIXTURE = fs.readFileSync(path.join(__dirname, "fixture.html"), "utf8");
const NETFLIX = "https://www.netflix.com/watch/12345";
const YOUTUBE = "https://www.youtube.com/watch?v=abc123";
const SHOW_SECONDS = 300;

const protocol = require("../extension/protocol.js");

// Same protocol as relay/worker.js: /v2/room/<ROOM ID>, forward only encrypted
// envelopes (its own checkEnvelope) to the others in the room, announce joins
// and leaves, answer "ping" with "pong". relayLog records everything browsers
// send, to check the relay never sees anything readable.
const relayLog = [];
async function startRelay() {
  const { checkEnvelope } = await import(pathToFileURL(path.resolve(__dirname, "..", "relay", "worker.js")));
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const rooms = new Map();
  wss.on("connection", (ws, req) => {
    const m = /^\/v2\/room\/([a-f0-9]{32})$/.exec(req.url);
    if (!m) return ws.close();
    const room = rooms.get(m[1]) || new Set();
    rooms.set(m[1], room);
    const others = (msg) => room.forEach((p) => p !== ws && p.readyState === 1 && p.send(msg));
    room.add(ws);
    others(JSON.stringify({ type: "peer-joined" }));
    ws.on("message", (data) => {
      const msg = data.toString();
      if (msg === "ping") return ws.send("pong");
      relayLog.push(msg);
      const envelope = checkEnvelope(msg);
      if (envelope) others(envelope);
    });
    ws.on("close", () => {
      room.delete(ws);
      others(JSON.stringify({ type: "peer-left" }));
    });
  });
  return new Promise((r) => wss.on("listening", () => r(wss)));
}

async function launch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quietsync-together-"));
  const context = await chromium.launchPersistentContext(dir, {
    channel: "chromium",
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      "--autoplay-policy=no-user-gesture-required",
      "--no-proxy-server",
      // Off the real network, except the stand-in relay on this machine.
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  for (const host of ["www.netflix.com", "www.youtube.com", "www.hulu.com", "www.hbomax.com", "www.primevideo.com", "tv.apple.com"]) {
    await context.route(`https://${host}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: FIXTURE })
    );
  }
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  return { context, worker, dir };
}

let relay, relayUrl, a, b;

before(async () => {
  relay = await startRelay();
  relayUrl = `ws://127.0.0.1:${relay.address().port}`;
  a = await launch();
  b = await launch();
});

after(async () => {
  for (const x of [a, b]) {
    await x?.context.close();
    if (x) fs.rmSync(x.dir, { recursive: true, force: true });
  }
  relay?.close();
});

let roomCounter = 0;
beforeEach(async () => {
  const room = `TESTROOM${++roomCounter}`; // a fresh room per test
  for (const x of [a, b]) {
    for (const p of x.context.pages()) await p.close();
    await x.worker.evaluate((s) => chrome.storage.local.set(s), { relayUrl, room, enabled: true, debug: false });
    await x.worker.evaluate(() => chrome.storage.session.set({ pilotLog: [] }));
  }
});

async function eventually(fn, expected, timeout = 6000) {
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

const status = (x) => () => x.worker.evaluate(async () => {
  const { watchStatus } = await chrome.storage.local.get("watchStatus");
  return watchStatus && `${watchStatus.state}:${watchStatus.partners}`;
});

// Open the same show on both computers and start it playing.
async function openBoth(url = NETFLIX) {
  await eventually(status(a), "connected:1");
  await eventually(status(b), "connected:1");
  const pages = [];
  for (const x of [a, b]) {
    const page = await x.context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector("[data-quietsync-pill]"));
    await page.evaluate((s) => fake.fakePlaying("show", s), SHOW_SECONDS);
    pages.push(page);
  }
  // Let each side hear the other's state.
  await new Promise((r) => setTimeout(r, 2500));
  return pages;
}

const paused = (page) => () => page.evaluate(() => fake.el("show").paused);
const notice = (page) => () => page.evaluate(() => fake.noticeText());
const time = (page) => page.evaluate(() => fake.el("show").currentTime);

test("both browsers join the room and see each other", async () => {
  await eventually(status(a), "connected:1");
  await eventually(status(b), "connected:1");
});

test("pause and play on one computer follow on the other", async () => {
  const [pa, pb] = await openBoth();
  assert.equal(await paused(pb)(), false);

  await pa.evaluate(() => document.getElementById("show").pause());
  await eventually(paused(pb), true);

  await pa.evaluate(() => document.getElementById("show").play());
  await eventually(paused(pb), false);

  await pb.evaluate(() => document.getElementById("show").pause());
  await eventually(paused(pa), true);
});

// Past AD_GRACE_SECONDS (together.js) beyond where the partner's break began.
const skipPastGrace = (page) => page.evaluate(() => (document.getElementById("show").currentTime += 61));

test("nobody pauses for the other's ad; past the fallback limit you wait, then play on once they catch up", async () => {
  const [pa, pb] = await openBoth();
  await pa.evaluate(() => fake.showAd());
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(await paused(pb)(), false, "B should keep playing, expecting its own break");
  assert.equal(await notice(pb)(), null);
  await skipPastGrace(pb); // no break of B's own came
  await eventually(paused(pb), true);
  await eventually(notice(pb), "Waiting for your partner's ad to finish…");

  await pa.evaluate(() => fake.endAd());
  await eventually(notice(pb), "Waiting for your partner to catch up…");
  assert.equal(await paused(pb)(), true);
  await pa.evaluate(() => (document.getElementById("show").currentTime += 61)); // A catches up
  await eventually(paused(pb), false);
  await eventually(notice(pb), null);
});

test("when both are in ads at once, neither waits until both ads are over", async () => {
  const [pa, pb] = await openBoth();
  // Netflix shows either "Ad 1 of 3" or a countdown such as "Ad 30".
  await pa.evaluate(() => fake.showAd());
  await pb.evaluate(() => fake.setOverlay("Ad 30"));
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(await notice(pa)(), null);
  assert.equal(await notice(pb)(), null);
  assert.equal(await paused(pa)(), false);
  assert.equal(await paused(pb)(), false);

  // A's ad ends first: A waits for B's.
  await pa.evaluate(() => fake.endAd());
  await eventually(paused(pa), true);
  await eventually(notice(pa), "Waiting for your partner's ad to finish…");
  assert.equal(await paused(pb)(), false);

  await pb.evaluate(() => fake.endAd());
  await eventually(paused(pa), false);
  await eventually(notice(pa), null);
});

test("when the partner's break starts first, you keep playing into your own, and only the difference is waited", async () => {
  const [pa, pb] = await openBoth();
  await pa.evaluate(() => fake.showAd()); // A's break starts
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await paused(pb)(), false);
  await pb.evaluate(() => fake.setOverlay("Ad 30")); // B reaches its own break
  await new Promise((r) => setTimeout(r, 1500));
  // B's (shorter) ad ends while A's is still on: B waits for A.
  await pb.evaluate(() => fake.endAd());
  await eventually(paused(pb), true);
  await eventually(notice(pb), "Waiting for your partner's ad to finish…");
  await pa.evaluate(() => fake.endAd());
  await eventually(paused(pb), false);
  await eventually(notice(pb), null);
});

test("coming out of your break ahead of your partner, you wait for them to reach your spot", async () => {
  const [pa, pb] = await openBoth();
  // B's break comes first and ends while A, a bit behind, hasn't reached it.
  await pb.evaluate(() => (document.getElementById("show").currentTime += 5));
  await pb.evaluate(() => fake.setOverlay("Ad 30"));
  await new Promise((r) => setTimeout(r, 1000));
  await pb.evaluate(() => fake.endAd());
  await eventually(paused(pb), true);
  await eventually(notice(pb), "Waiting for your partner to catch up…");
  await eventually(paused(pb), false, 9000); // A plays up to B's spot
  const gap = Math.abs((await time(pa)) - (await time(pb)));
  assert.ok(gap < 3, `${gap}s apart after catching up`);
});

test("the pause as your break starts isn't passed on, so your partner plays into their own break (no deadlock)", async () => {
  const [pa, pb] = await openBoth();
  // Netflix pauses the show a moment before the ad's marker appears.
  await pb.evaluate(async () => {
    document.getElementById("show").pause();
    await new Promise((r) => setTimeout(r, 400));
    fake.setOverlay("Ad 30");
  });
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(await paused(pa)(), false, "A was paused by B's ad starting");
  // B's ad ends (its show plays again); A, still heading into its own break,
  // keeps playing, reaches it, and both carry on.
  await pb.evaluate(() => { fake.endAd(); document.getElementById("show").play(); });
  await pa.evaluate(() => fake.setOverlay("Ad 1 of 2"));
  await new Promise((r) => setTimeout(r, 1500));
  await pa.evaluate(() => fake.endAd());
  await eventually(paused(pa), false);
  await eventually(paused(pb), false);
});

test("a waiting player doesn't wait forever for a partner who is stuck paused", async () => {
  const [pa, pb] = await openBoth();
  await pb.evaluate(() => (document.getElementById("show").currentTime += 10));
  await pb.evaluate(() => fake.setOverlay("Ad 30"));
  await new Promise((r) => setTimeout(r, 1000));
  await pb.evaluate(() => fake.endAd());
  await eventually(notice(pb), "Waiting for your partner to catch up…");
  // A ends up paused without that being passed on as a pause (here: an ad
  // marker flashes up as it pauses, then goes away with A still paused).
  await pa.evaluate(async () => {
    document.getElementById("show").pause();
    fake.setOverlay("Ad 1 of 1");
    await new Promise((r) => setTimeout(r, 2000));
    fake.endAd();
  });
  await eventually(paused(pb), false, 10000);
  assert.notEqual(await notice(pb)(), "Waiting for your partner to catch up…");
});

test("on Netflix, ad time that advances the player's clock isn't counted as being ahead", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pb.evaluate(() => document.getElementById("show").pause());
  await new Promise((r) => setTimeout(r, 2000)); // B's pause reaches A (A follows)
  await pa.evaluate(() => document.getElementById("show").play());
  // A's ad plays inside the show's own player, so its clock runs on.
  await pa.evaluate(() => fake.setOverlay("Ad 30"));
  await new Promise((r) => setTimeout(r, 4000));
  await pa.evaluate(() => fake.endAd());
  await pb.evaluate(() => document.getElementById("show").play());
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await notice(pa)(), null, "A thinks it is ahead because of its ad");
    assert.equal(await notice(pb)(), null);
  }
});

test("pressing play during the wait is respected", async () => {
  const [pa, pb] = await openBoth();
  await pa.evaluate(() => fake.showAd());
  await new Promise((r) => setTimeout(r, 1000));
  await skipPastGrace(pb);
  await eventually(paused(pb), true);
  await pb.evaluate(() => document.getElementById("show").play());
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await paused(pb)(), false, "held again after the user pressed play");
});

test("after a seek both see the notice, and Jump moves only whoever clicks it", async () => {
  const [pa, pb] = await openBoth(YOUTUBE);
  await pb.evaluate(() => (document.getElementById("show").currentTime += 60));

  await eventually(async () => /ahead of your partner/.test((await notice(pb)()) || ""), true);
  await eventually(async () => /behind your partner/.test((await notice(pa)()) || ""), true);
  const aBefore = await time(pa);

  await pb.click("[data-quietsync-notice] [data-jump]");
  const diff = Math.abs((await time(pb)) - (await time(pa)));
  assert.ok(diff < 3, `still ${diff}s apart after Jump`);
  assert.ok((await time(pa)) - aBefore < 5, "the other player must not move");
  await eventually(notice(pa), null);
  await eventually(notice(pb), null);
});

test("on Netflix, Jump seeks through Netflix's own player", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pa.evaluate(() => (document.getElementById("show").currentTime += 60));
  await eventually(async () => /behind your partner/.test((await notice(pb)()) || ""), true);
  await pb.click("[data-quietsync-notice] [data-jump]");
  await eventually(async () => (await pb.evaluate(() => fake.seeks.length)) === 1, true);
  const target = await pb.evaluate(() => fake.seeks[0] / 1000);
  assert.ok(Math.abs(target - (await time(pa))) < 3, `sought to ${target}`);
});

test("on Netflix, ad time in the video clock doesn't count as drift, and Jump lands on the show position", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  // B's <video> clock is 55 s further along only because of ads it played.
  await pb.evaluate(() => {
    fake.netflixAdOffset = 55;
    document.getElementById("show").currentTime += 55;
  });
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(await notice(pa)(), null);
  assert.equal(await notice(pb)(), null);
  // Now A really skips 60 s ahead in the show.
  await pa.evaluate(() => (document.getElementById("show").currentTime += 60));
  await eventually(async () => /behind your partner/.test((await notice(pb)()) || ""), true);
  assert.match(await notice(pb)(), /(5\d|6\d)s behind/);
  await pb.click("[data-quietsync-notice] [data-jump]");
  await eventually(async () => (await pb.evaluate(() => fake.seeks.length)) === 1, true);
  const target = await pb.evaluate(() => fake.seeks[0] / 1000);
  assert.ok(Math.abs(target - (await time(pa))) < 3, `sought to ${target}`);
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(await notice(pb)(), null);
});

test("the whitelist passes the pause position, skips and next episode, and nothing else", () => {
  const clean = protocol.qsCleanMessage;
  assert.deepEqual(clean({ type: "control", action: "pause", time: 61.5, sentAt: 1765000000000, x: 1 }),
    { type: "control", action: "pause", time: 61.5, sentAt: 1765000000000 });
  assert.deepEqual(clean({ type: "control", action: "pause", time: "61", sentAt: -1 }), { type: "control", action: "pause" });
  assert.deepEqual(clean({ type: "skip", kind: "intro", time: 90 }), { type: "skip", kind: "intro", time: 90 });
  assert.equal(clean({ type: "skip", kind: "credits", time: 90 }), null);
  assert.equal(clean({ type: "skip", kind: "recap" }), null);
  assert.deepEqual(clean({ type: "next", from: "123", to: "456" }), { type: "next", from: "123", to: "456" });
  assert.equal(clean({ type: "next", from: "123", to: "../evil" }), null);
  assert.equal(clean({ type: "next", from: "123", to: "123" }), null);
  assert.equal(clean({ type: "pilot-log", entry: {} }), null);
});

// 0.9: after a linked pause the partner stops PAUSE_CONFIRM_MS plus network
// time later, so it is ahead. Once both are paused it seeks back, only then.
test("on Netflix, after a linked pause the one ahead seeks back to the pauser's spot, never while playing", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pa.evaluate(() => document.getElementById("show").pause());
  await eventually(paused(pb), true);
  await eventually(async () => (await pb.evaluate(() => fake.seeks.length)) === 1, true);
  await new Promise((r) => setTimeout(r, 1000)); // let both report their spot
  const [ta, tb] = [await time(pa), await time(pb)];
  assert.ok(Math.abs(ta - tb) < 0.3, `A at ${ta}, B at ${tb}`);
  assert.equal(await pa.evaluate(() => fake.seeks.length), 0, "the pauser doesn't move");
  for (const p of [pa, pb]) assert.equal(await p.evaluate(() => fake.seeksWhilePlaying), 0);
  assert.equal(await paused(pa)(), true);
  assert.equal(await paused(pb)(), true);

  // Playing again links as before, and nothing seeks.
  await pa.evaluate(() => document.getElementById("show").play());
  await eventually(paused(pb), false);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await pb.evaluate(() => fake.seeks.length), 1);
});

test("on Netflix, a linked pause never seeks a partner who keeps playing (here, through its own ad)", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  // B is in its own ad, so it ignores A's pause and keeps playing.
  await pb.evaluate(() => fake.setOverlay("Ad 30"));
  await new Promise((r) => setTimeout(r, 1000));
  await pa.evaluate(() => document.getElementById("show").pause());
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(await paused(pb)(), false);
  for (const p of [pa, pb]) {
    assert.equal(await p.evaluate(() => fake.seeks.length), 0);
    assert.equal(await p.evaluate(() => fake.seeksWhilePlaying), 0);
  }
});

test("on Netflix, the player session whose id starts with watch- is used, else the last one", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pb.evaluate(() => (fake.sessionIds = ["preview-1", "watch-abc", "trailer-2"]));
  await pa.evaluate(() => document.getElementById("show").pause());
  await eventually(paused(pb), true);
  await eventually(async () => (await pb.evaluate(() => fake.seeks.length)) === 1, true);
  const calls = await pb.evaluate(() => fake.playerCalls);
  assert.ok(calls.length >= 2, calls.join(", "));
  assert.ok(calls.every((c) => c.startsWith("watch-abc ")), calls.join(", "));

  await pb.evaluate(() => { fake.sessionIds = ["preview-1", "trailer-2"]; fake.playerCalls = []; });
  await pa.evaluate(() => document.getElementById("show").play());
  await eventually(paused(pb), false);
  assert.deepEqual(await pb.evaluate(() => fake.playerCalls), ["trailer-2 play"]);
});

test("on Netflix, play and pause go through Netflix's player, else the video, and debug logging says which", async () => {
  await b.worker.evaluate(() => chrome.storage.local.set({ debug: true }));
  const [pa, pb] = await openBoth(NETFLIX);
  const lines = [];
  pb.on("console", (m) => lines.push(m.text()));

  await pa.evaluate(() => document.getElementById("show").pause());
  await eventually(paused(pb), true);
  assert.ok((await pb.evaluate(() => fake.playerCalls)).includes("session1 pause"));
  await eventually(() => lines.some((l) => /pause ran/.test(l) && /netflix/.test(l)), true);

  // A player without play()/pause(): the <video> element is used instead.
  await pb.evaluate(() => { fake.playerHasPlayPause = false; fake.playerCalls = []; });
  await pa.evaluate(() => document.getElementById("show").play());
  await eventually(paused(pb), false);
  assert.deepEqual(await pb.evaluate(() => fake.playerCalls), []);
  await eventually(() => lines.some((l) => /play ran/.test(l) && /"video"|video/.test(l)), true);
});

test("on Netflix, Skip intro on one side moves the other to the same spot", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pa.evaluate(() => fake.addSkip("intro", 120));
  await pa.click('[data-uia="player-skip-intro"]');
  await eventually(async () => (await pb.evaluate(() => fake.seeks.length)) === 1, true);
  const target = await pb.evaluate(() => fake.seeks[0] / 1000);
  assert.ok(Math.abs(target - 121) < 2, `B sought to ${target}`); // 120 plus the time it takes to report
  assert.ok(Math.abs((await time(pa)) - (await time(pb))) < 3);
  assert.equal(await pa.evaluate(() => fake.seeks.length), 0);
});

test("on Netflix, Skip recap on one side moves the other to the same spot", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pb.evaluate(() => fake.addSkip("recap", 75));
  await pb.click('[data-uia="player-skip-recap"] span');
  await eventually(async () => (await pa.evaluate(() => fake.seeks.length)) === 1, true);
  assert.ok(Math.abs((await pa.evaluate(() => fake.seeks[0] / 1000)) - 76) < 2);
});

test("on Netflix, next episode on one side opens the same title on the other", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pa.evaluate(() => fake.addNext("67890"));
  await pa.click('[data-uia="next-episode-seamless-button"]');
  assert.match(pa.url(), /\/watch\/67890$/);
  await eventually(() => /\/watch\/67890$/.test(pb.url()), true);
});

test("on Netflix, autoplay's next episode in place opens the same title on the other side", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pa.evaluate(() => fake.autoplayNext("67890", false));
  await eventually(() => /\/watch\/67890$/.test(pb.url()), true);
});

test("on Netflix, autoplay's next episode with a page reload opens the same title on the other side", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pa.evaluate(() => fake.autoplayNext("67890", true));
  await pa.waitForURL(/\/watch\/67890$/);
  await eventually(() => /\/watch\/67890$/.test(pb.url()), true, 10000);
});

test("picking another show by way of the browse page isn't shared", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pa.evaluate(() => history.pushState(null, "", "/browse"));
  await new Promise((r) => setTimeout(r, 1500));
  await pa.evaluate(() => history.pushState(null, "", "/watch/55555"));
  await new Promise((r) => setTimeout(r, 2500));
  assert.match(pb.url(), /\/watch\/12345$/);
});

test("next episode isn't followed by a partner on a different title", async () => {
  const [pa, pb] = await openBoth(NETFLIX);
  await pb.evaluate(() => history.pushState(null, "", "/browse"));
  await new Promise((r) => setTimeout(r, 1500));
  await pb.evaluate(() => history.pushState(null, "", "/watch/55555"));
  await new Promise((r) => setTimeout(r, 2500));
  await pa.evaluate(() => fake.addNext("67890"));
  await pa.click('[data-uia="next-episode-seamless-button"]');
  await new Promise((r) => setTimeout(r, 2500));
  assert.match(pb.url(), /\/watch\/55555$/);
  assert.match(pa.url(), /\/watch\/67890$/);
});

// 0.9: the other services. They seek the <video> itself (no Netflix player).
const OTHER_SERVICES = {
  Hulu: "https://www.hulu.com/watch/12345",
  "HBO Max": "https://www.hbomax.com/video/watch/12345",
  "Prime Video": "https://www.primevideo.com/detail/12345",
  "Apple TV (video in a shadow root)": "https://tv.apple.com/us/episode/some-show/umc.cmc.12345",
};
for (const [name, url] of Object.entries(OTHER_SERVICES)) {
  test(`on ${name}, play and pause link, and after a pause both stop at the same spot`, async () => {
    const [pa, pb] = await openBoth(url);
    await pa.evaluate(() => fake.el("show").pause());
    await eventually(paused(pb), true);
    await new Promise((r) => setTimeout(r, 2000));
    const [ta, tb] = [await time(pa), await time(pb)];
    assert.ok(Math.abs(ta - tb) < 0.3, `A at ${ta}, B at ${tb}`);
    assert.equal(await paused(pa)(), true);
    assert.equal(await paused(pb)(), true);
    await pb.evaluate(() => fake.el("show").play());
    await eventually(paused(pa), false);
  });
}

test("on Apple TV, nothing is muted (it has no ads) and the pill finds the player in its shadow root", async () => {
  const page = await a.context.newPage();
  await page.goto(OTHER_SERVICES["Apple TV (video in a shadow root)"]);
  await page.waitForFunction(() => document.querySelector("[data-quietsync-pill]"));
  await page.evaluate((s) => fake.fakePlaying("show", s), SHOW_SECONDS);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await page.evaluate(() => fake.el("show").muted), false);
  // Two players: #ad in the page and #show inside the shadow root.
  assert.match(await page.evaluate(() => fake.pillText()), /on \(2 players\)/);
});

const sessionLog = async (x) => {
  const page = await x.context.newPage();
  await page.goto(`chrome-extension://${new URL(x.worker.url()).host}/watch.html`);
  await x.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.click("#copy-log");
  await page.waitForFunction(() => document.getElementById("copy-log").textContent === "Copied");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  await page.close();
  return text;
};

test("pilot log: nothing without debug logging; with it, ad breaks, pauses with delays and drift, copied from the Watch together page", async () => {
  let [pa, pb] = await openBoth(NETFLIX);
  await pa.evaluate(() => document.getElementById("show").pause());
  await eventually(paused(pb), true);
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(await a.worker.evaluate(() => chrome.storage.session.get({ pilotLog: [] })), { pilotLog: [] });
  assert.match(await sessionLog(a), /0 entries/);

  for (const x of [a, b]) await x.worker.evaluate(() => chrome.storage.local.set({ debug: true }));
  [pa, pb] = await openBoth(NETFLIX);
  await pa.evaluate(() => fake.setOverlay("Ad 30"));
  await new Promise((r) => setTimeout(r, 2000));
  await pa.evaluate(() => fake.endAd());
  await new Promise((r) => setTimeout(r, 1000));
  await pa.evaluate(() => document.getElementById("show").play()); // in case A waits for B
  await pa.evaluate(() => document.getElementById("show").pause());
  await eventually(paused(pb), true);
  await new Promise((r) => setTimeout(r, 1500));

  const logA = await sessionLog(a);
  const logB = await sessionLog(b);
  // Each line: "<ISO time> <event> <JSON fields>".
  const entries = (log, event) =>
    log.split("\n").filter((l) => l.split(" ").slice(1, -1).join(" ") === event).map((l) => JSON.parse(l.slice(l.indexOf("{"))));
  const [adBreak] = entries(logA, "ad break");
  assert.ok(adBreak && adBreak.seconds > 1 && Number.isFinite(adBreak.show), logA);
  const [pauseSent] = entries(logA, "pause sent");
  assert.ok(pauseSent && pauseSent.pressToSendMs >= 1500 && Number.isFinite(pauseSent.show), logA);
  const [pauseReceived] = entries(logB, "pause received");
  assert.ok(pauseReceived && Number.isFinite(pauseReceived.delayMs) && pauseReceived.partnerShow === pauseSent.show, logB);
  assert.ok(entries(logB, "pause ran").some((e) => e.path === "netflix"), logB);
  assert.ok(entries(logB, "drift").some((e) => Number.isFinite(e.seconds)), logB);
  assert.match(logB, /include any difference between the two computers' clocks/);
});

test("closing the notice hides it until the gap changes", async () => {
  const [pa, pb] = await openBoth(YOUTUBE);
  await pb.evaluate(() => (document.getElementById("show").currentTime += 60));
  await eventually(async () => (await notice(pb)()) !== null, true);
  await pb.click("[data-quietsync-notice] [data-close]");
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(await notice(pb)(), null);
  await pb.evaluate(() => (document.getElementById("show").currentTime += 60));
  await eventually(async () => (await notice(pb)()) !== null, true);
});

test("different shows are never linked", async () => {
  await eventually(status(a), "connected:1");
  const pa = await a.context.newPage();
  await pa.goto(YOUTUBE);
  const pb = await b.context.newPage();
  await pb.goto("https://www.youtube.com/watch?v=other");
  for (const p of [pa, pb]) {
    await p.waitForFunction(() => document.querySelector("[data-quietsync-pill]"));
    await p.evaluate((s) => fake.fakePlaying("show", s), SHOW_SECONDS);
  }
  await new Promise((r) => setTimeout(r, 2500));
  await pa.evaluate(() => document.getElementById("show").pause());
  await pa.evaluate(() => fake.showAd());
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(await paused(pb)(), false);
  assert.equal(await notice(pb)(), null);
});

test("leaving the room unlinks the players", async () => {
  const [pa, pb] = await openBoth();
  await b.worker.evaluate(() => chrome.storage.local.set({ room: "" }));
  await eventually(status(a), "connected:0");
  await pa.evaluate(() => document.getElementById("show").pause());
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await paused(pb)(), false);
});

// The service worker's sockets can't be routed by Playwright, so swap in a
// WebSocket that records the address it was given and connects to the stand-in
// relay on this machine instead of the real one.
async function redirectSockets(x) {
  await x.worker.evaluate((local) => {
    if (!globalThis.RealWebSocket) globalThis.RealWebSocket = WebSocket;
    globalThis.socketUrls = [];
    globalThis.WebSocket = function (url) {
      socketUrls.push(url);
      return new RealWebSocket(url.replace(/^wss:\/\/[^/]+/, local));
    };
  }, relayUrl);
}

async function restoreSockets(x) {
  await x.worker.evaluate(() => globalThis.RealWebSocket && (globalThis.WebSocket = RealWebSocket));
}

const statusText = (x) => () => x.worker.evaluate(async () => (await chrome.storage.local.get("watchStatus")).watchStatus.error || "");

test("after the connection drops, both reconnect on their own and stay linked", async () => {
  const [pa, pb] = await openBoth();
  for (const c of relay.clients) c.terminate(); // the connection dies under both
  await eventually(async () => /Reconnecting/.test(await statusText(a)()), true);
  await eventually(status(a), "connected:1", 10000);
  await eventually(status(b), "connected:1", 10000);
  await new Promise((r) => setTimeout(r, 1500));
  await pa.evaluate(() => document.getElementById("show").pause());
  await eventually(paused(pb), true);
});

test("offline: says so, and reconnects as soon as the internet is back", async () => {
  await eventually(status(a), "connected:1");
  await a.context.setOffline(true);
  for (const c of relay.clients) c.terminate();
  await eventually(async () => /No internet/.test(await statusText(a)()), true);
  await a.context.setOffline(false);
  await eventually(status(a), "connected:1", 4000);
});

test("with no relay address set, the built-in relay is used", async () => {
  await redirectSockets(a);
  try {
    await a.worker.evaluate(() => chrome.storage.local.set({ relayUrl: "", room: "DEFAULT1" }));
    const { roomId } = await protocol.qsDeriveRoom("DEFAULT1");
    await eventually(
      () => a.worker.evaluate(() => socketUrls.at(-1)),
      `wss://quietsync-relay.qs-watch.workers.dev/v2/room/${roomId}`
    );
    await eventually(status(a), "connected:0");
  } finally {
    await restoreSockets(a);
  }
});

test("the Watch together page joins with just a code", async () => {
  await redirectSockets(a);
  await redirectSockets(b);
  try {
    for (const x of [a, b]) await x.worker.evaluate(() => chrome.storage.local.set({ relayUrl: "", room: "" }));
    const pages = [];
    for (const x of [a, b]) {
      const page = await x.context.newPage();
      await page.goto(`chrome-extension://${new URL(x.worker.url()).host}/watch.html`);
      assert.equal(await page.isVisible("#relay"), false); // tucked under Advanced
      pages.push(page);
    }
    await pages[0].click("#start");
    await pages[0].waitForSelector("#in:not([hidden])");
    const code = await pages[0].textContent("#room");
    await pages[1].fill("#code", code.toLowerCase());
    await pages[1].click("#join");
    await pages[1].waitForSelector("#in:not([hidden])");
    assert.equal(await pages[1].textContent("#room"), code);
    assert.deepEqual(await b.worker.evaluate(() => chrome.storage.local.get(["relayUrl", "room"])), { relayUrl: "", room: code });
    await eventually(status(a), "connected:1");
    await eventually(status(b), "connected:1");
    await pages[1].waitForFunction(() => document.getElementById("status").textContent.includes("Your partner is here"));
  } finally {
    await restoreSockets(a);
    await restoreSockets(b);
  }
});

test("the Watch together page copies an invite for someone new, linking to the install page", async () => {
  const page = await a.context.newPage();
  await page.goto(`chrome-extension://${new URL(a.worker.url()).host}/watch.html`);
  await a.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.click("#copy-get");
  await page.waitForFunction(() => document.getElementById("copy-get").textContent === "Copied");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(text, /QuietSync/);
  assert.ok(text.endsWith("https://quietsync-relay.qs-watch.workers.dev/get"), text);
  assert.doesNotMatch(text, /#|TESTROOM/); // no room in it
});

test("the relay sees only ciphertext: no room code, title or play/pause", async () => {
  relayLog.length = 0;
  const [pa, pb] = await openBoth();
  await pa.evaluate(() => document.getElementById("show").pause());
  await eventually(paused(pb), true);
  assert.ok(relayLog.length > 3);
  for (const m of relayLog) {
    assert.match(m, /^\{"t":"e","iv":"[^"]+","ct":"[^"]+"\}$/);
    assert.doesNotMatch(m, /netflix|control|pause|TESTROOM/i);
  }
});

test("someone without the code can't control the room, even knowing its id", async () => {
  const [pa, pb] = await openBoth();
  const room = await a.worker.evaluate(async () => (await chrome.storage.local.get("room")).room);
  const { roomId } = await protocol.qsDeriveRoom(room);
  const { key: wrongKey } = await protocol.qsDeriveRoom("WRONGCODE1");
  const intruder = new WebSocket(`${relayUrl}/v2/room/${roomId}`);
  await new Promise((r, j) => ((intruder.onopen = r), (intruder.onerror = j)));
  intruder.send(JSON.stringify({ type: "control", action: "pause" })); // plain text: the relay drops it
  intruder.send(JSON.stringify({ type: "peer-left" }));
  intruder.send(await protocol.qsSeal(wrongKey, { type: "control", action: "pause" })); // wrong key
  await new Promise((r) => setTimeout(r, 1500));
  intruder.close();
  assert.equal(await paused(pa)(), false);
  assert.equal(await paused(pb)(), false);
  await eventually(status(a), "connected:1");
});
