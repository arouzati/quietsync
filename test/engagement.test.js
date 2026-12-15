// Ad-free stats and invite links, end to end with the real
// extension in Chromium. As in extension.test.js, every page is answered
// locally: nothing goes to a streaming service or to the real invite page.

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");
const share = require("../extension/share.js");

const EXT = path.resolve(__dirname, "..", "extension");
const FIXTURE = fs.readFileSync(path.join(__dirname, "fixture.html"), "utf8");
const NETFLIX = "https://www.netflix.com/watch/12345";

let context, worker, userDataDir, extOrigin, invitePage;

before(async () => {
  invitePage = (await import(pathToFileURL(path.resolve(__dirname, "..", "relay", "worker.js")))).INVITE_PAGE;
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "quietsync-engage-"));
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      "--autoplay-policy=no-user-gesture-required",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
  });
  for (const host of ["www.netflix.com"]) {
    await context.route(`https://${host}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: FIXTURE })
    );
  }
  await context.route(`${share.QS_INVITE_ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: invitePage })
  );
  worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  extOrigin = `chrome-extension://${new URL(worker.url()).host}`;
});

after(async () => {
  await context?.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const p of context.pages()) await p.close();
  await worker.evaluate(() => chrome.storage.local.set({ enabled: true, debug: false, stats: null, room: "", relayUrl: "" }));
});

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

async function openPlayer(url = NETFLIX) {
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector("[data-quietsync-pill]"));
  return page;
}

const stats = () => worker.evaluate(async () => (await chrome.storage.local.get("stats")).stats);
const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

// --- Ad-free stats -----------------------------------------------------------

test("each muted ad break is counted with its length and service, on this computer", async () => {
  const page = await openPlayer();
  await page.evaluate(() => fake.showAd());
  await eventually(() => page.evaluate(() => fake.muted()), [true, true]);
  await new Promise((r) => setTimeout(r, 2200));
  await page.evaluate(() => fake.endAd());
  await eventually(async () => {
    const s = await stats();
    return s && s.months[thisMonth()].breaks;
  }, 1);
  const m = (await stats()).months[thisMonth()];
  assert.ok(m.seconds >= 2 && m.seconds <= 4, `seconds: ${m.seconds}`);
  assert.deepEqual(m.services, { Netflix: 1 });
});

test("a marker that flickers for under a second isn't counted, and nothing is counted while off", async () => {
  const page = await openPlayer();
  await page.evaluate(() => fake.showAd());
  await new Promise((r) => setTimeout(r, 300));
  await page.evaluate(() => fake.endAd());
  await worker.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await page.evaluate(() => fake.showAd());
  await new Promise((r) => setTimeout(r, 2000));
  await page.evaluate(() => fake.endAd());
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(await stats(), null);
});

test("the stats page shows the month's totals as a card and share text", async () => {
  await worker.evaluate(async () => {
    await self.quietSync.recordAdBreak("Netflix", 95);
    await self.quietSync.recordAdBreak("YouTube", 30);
    await self.quietSync.recordAdBreak("Netflix", 3600 * 5); // stuck marker: capped
    await self.quietSync.recordAdBreak("<script>", 30); // not a service name: ignored
  });
  const page = await context.newPage();
  await page.goto(`${extOrigin}/stats.html`);
  await page.waitForFunction(() => document.getElementById("text").textContent.length > 0);
  const text = await page.textContent("#text");
  assert.match(text, /^QuietSync muted 3 ad breaks for me in \w+: 17 min 5 s of quiet\. https:\/\/quietsync-relay\.qs-watch\.workers\.dev\/get$/);
  assert.equal(await page.isVisible("#empty"), false);
  assert.equal(await page.isDisabled("#copy-text"), false);
  // The card is drawn (not left blank).
  const drawn = await page.evaluate(() => {
    const d = document.getElementById("card").getContext("2d").getImageData(540, 400, 1, 1).data;
    return d[3] === 255;
  });
  assert.ok(drawn);
});

test("stats: weekly sending is on by default, the box turns it off, and Send sends now", async () => {
  const posts = [];
  await context.route(share.QS_STATS_URL, async (route) => {
    posts.push({ body: JSON.parse(route.request().postData()), origin: route.request().headers().origin });
    await route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": extOrigin }, body: '{"ok":true}' });
  });
  try {
    // Default (never set): on. A recorded break sends, since nothing was sent yet.
    await worker.evaluate(async () => {
      await chrome.storage.local.remove(["statsAutoSend", "statsLastSent", "statsInstallId"]);
      await self.quietSync.recordAdBreak("Netflix", 95);
    });
    await eventually(() => posts.length, 1);
    // Not again within the week.
    await worker.evaluate(async () => self.quietSync.recordAdBreak("Netflix", 40));
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(posts.length, 1);

    const page = await context.newPage();
    await page.goto(`${extOrigin}/stats.html`);
    assert.equal(await page.isChecked("#auto-send"), true);
    assert.match(await page.textContent("#sent"), /^Last sent /);
    // Unticked: nothing is sent on its own, even after a week.
    await page.uncheck("#auto-send");
    await worker.evaluate(async () => {
      await chrome.storage.local.set({ statsLastSent: Date.now() - 8 * 24 * 3600 * 1000 });
      await self.quietSync.recordAdBreak("Netflix", 30);
      await self.quietSync.maybeAutoSendStats();
    });
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(posts.length, 1);
    posts.length = 0;
    await page.click("#send-stats");
    await page.waitForFunction(() => document.getElementById("sent").textContent.startsWith("Sent."));
    assert.equal(posts.length, 1);
    const sent = posts[0].body;
    assert.match(sent.id, /^[a-f0-9]{32}$/);
    assert.equal(sent.v, "0.9.0");
    assert.deepEqual(Object.keys(sent).sort(), ["id", "months", "v"]);
    const month = Object.values(sent.months)[0];
    assert.ok(month.breaks >= 1 && month.services.Netflix >= 1, JSON.stringify(sent));
    assert.equal(posts[0].origin, extOrigin);

    // Ticked again: sends now if it's been a week, and not again within the week.
    await worker.evaluate(() => chrome.storage.local.set({ statsLastSent: Date.now() - 8 * 24 * 3600 * 1000 }));
    await page.reload();
    await page.check("#auto-send");
    await eventually(() => posts.length, 2);
    assert.equal(posts[1].body.id, sent.id, "same install, same id");
    await worker.evaluate(async () => self.quietSync.recordAdBreak("Hulu", 30));
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(posts.length, 2);
  } finally {
    await context.unroute(share.QS_STATS_URL);
    await worker.evaluate(() => chrome.storage.local.set({ statsAutoSend: false }));
  }
});

test("share: the stats payload holds only counts for this month and last, known services only", () => {
  const now = new Date(2026, 11, 15);
  const stats = { months: {
    "2026-10": { breaks: 9, seconds: 900, services: { Netflix: 9 } },
    "2026-11": { breaks: 3, seconds: 100, services: { Netflix: 2, Bogus: 1 } },
  } };
  assert.deepEqual(share.qsStatsPayload(stats, "a".repeat(32), "0.9.0", now), {
    id: "a".repeat(32),
    v: "0.9.0",
    months: {
      "2026-12": { breaks: 0, seconds: 0, services: {} },
      "2026-11": { breaks: 2, seconds: 100, services: { Netflix: 2 } },
    },
  });
});

test("the stats page with nothing counted says so and offers nothing to share", async () => {
  const page = await context.newPage();
  await page.goto(`${extOrigin}/stats.html`);
  await page.waitForSelector("#empty:not([hidden])");
  assert.equal(await page.isDisabled("#copy-image"), true);
  assert.equal(await page.isDisabled("#copy-text"), true);
});

// --- Invite links ------------------------------------------------------------

test("an invite link opens Watch together, which asks before joining", async () => {
  const code = "K7Q2M9XP4D";
  const page = await context.newPage();
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(`${extOrigin}/watch.html`));
  await page.goto(share.qsInviteLink(code));
  const watch = await opened;
  await eventually(() => page.evaluate(() => document.getElementById("install").hidden), true);
  await watch.waitForSelector("#invited:not([hidden])");
  assert.equal(await watch.textContent("#invited-code"), code);
  // Not joined until you click.
  assert.equal((await worker.evaluate(() => chrome.storage.local.get("room"))).room, "");
  await watch.click("#accept");
  await watch.waitForSelector("#in:not([hidden])");
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get(["room", "relayUrl"])), { room: code, relayUrl: "" });
  assert.equal(await watch.textContent("#room"), code);
  assert.ok(!watch.url().includes(code)); // the code is cleared from the address
});

test("an invite link without a valid code opens nothing and says so", async () => {
  const page = await context.newPage();
  await page.goto(`${share.QS_INVITE_ORIGIN}${share.QS_INVITE_PATH}#nope`);
  await page.waitForSelector("#installed:not([hidden])");
  assert.match(await page.textContent("#installed"), /missing its room code/);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(context.pages().filter((p) => p.url().startsWith(`${extOrigin}/watch.html`)).length, 0);
});

test("Watch together offers the invite link only with the built-in relay", async () => {
  await worker.evaluate(() => chrome.storage.local.set({ room: "ABCDEFGH23" }));
  const page = await context.newPage();
  await page.goto(`${extOrigin}/watch.html`);
  await page.waitForSelector("#in:not([hidden])");
  assert.equal(await page.isVisible("#copy-link"), true);
  await worker.evaluate(() => chrome.storage.local.set({ relayUrl: "wss://my-relay.example" }));
  await eventually(() => page.isVisible("#copy-link"), false);
});

// --- share.js ----------------------------------------------------------------

test("share: invite links carry the code only after #, and only our invite page counts", () => {
  const link = share.qsInviteLink("ABCDE23456");
  assert.equal(link, "https://quietsync-relay.qs-watch.workers.dev/join#ABCDE23456");
  assert.equal(share.qsCodeFromInvite(link), "ABCDE23456");
  assert.equal(share.qsCodeFromInvite(link.replace("#ABCDE23456", "#abcde-23456")), "ABCDE23456");
  assert.equal(share.qsCodeFromInvite("https://evil.example/join#ABCDE23456"), "");
  assert.equal(share.qsCodeFromInvite(`${share.QS_INVITE_ORIGIN}/other#ABCDE23456`), "");
  assert.equal(share.qsCodeFromInvite(`${share.QS_INVITE_ORIGIN}/join#SHORT`), "");
  assert.equal(share.qsCodeFromInvite("not a url"), "");
});

test("share: durations and totals", () => {
  assert.equal(share.qsFormatDuration(6420), "1 h 47 min");
  assert.equal(share.qsFormatDuration(7200), "2 h");
  assert.equal(share.qsFormatDuration(95), "1 min 35 s");
  assert.equal(share.qsFormatDuration(40), "40 s");
  const stats = {
    months: {
      "2026-11": { breaks: 2, seconds: 60, services: { Netflix: 2 } },
      "2026-12": { breaks: 1, seconds: 30, services: { Hulu: 1 } },
    },
  };
  assert.deepEqual(share.qsStatsTotals(stats, "2026-12"), { breaks: 1, seconds: 30, services: { Hulu: 1 } });
  assert.deepEqual(share.qsStatsTotals(stats, "all"), { breaks: 3, seconds: 90, services: { Netflix: 2, Hulu: 1 } });
  assert.deepEqual(share.qsStatsTotals(null, "all"), { breaks: 0, seconds: 0, services: {} });
  assert.equal(share.qsShareText({ breaks: 1, seconds: 30 }, "in December"),
    "QuietSync muted 1 ad break for me in December: 30 s of quiet. https://quietsync-relay.qs-watch.workers.dev/get");
});
