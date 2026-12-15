# QuietSync

QuietSync is a Chrome extension (plain JavaScript, Manifest V3, no build step) that mutes streaming players while an ad is on screen. Its "watch together" feature links two people on different computers, each on their own account: play and pause are shared, ad breaks are waited out, and drift is shown. A small Cloudflare Worker in `relay/` passes end-to-end encrypted messages between the two browsers.

- `extension/`: the extension. `core.js` mutes, `together.js` is watch together, `protocol.js` is the wire protocol and the whitelist every partner message must pass, `background.js` talks to the relay.
- `extension/services/`: one adapter per service. `netflix.js` runs in the extension's isolated world; `netflix-page.js` runs in the page so it can reach Netflix's own player.
- `relay/`: the Cloudflare Worker. Deploying it happens on Amir's Mac, not here. It also serves the install page (`/get`), which downloads `releases/latest/download/quietsync.zip`.
- Ad stats: counted locally; sent to the relay's `/stats` weekly (on by default, Amir's choice; off switch on the stats page) or on "Send my stats now". Payload is `qsStatsPayload` in `share.js`; the relay's `Stats` Durable Object keeps per-install monthly counts and serves public totals at GET `/stats`. Never send more than that without Amir's say and a PRIVACY.md update.
- `scripts/release-zip.sh`: builds `quietsync.zip` to attach to each GitHub Release, under exactly that name (GitHub counts its downloads). Creating a release or tag is publishing: ask Amir first.
- `test/`: Node test runner plus Playwright. Tests load the real extension into Chromium against a fake player page (`test/fixture.html`) served at each service's address. Nothing reaches a real streaming service or Cloudflare.
- `docs/netflix-pilot-checklist.md` and `docs/other-services-checklist.md`: what can only be checked on the real sites.
- Apple TV (`services/appletv.js`) has no ads; it is watch together only. Its video can sit in a shadow root, so adapters may supply `findVideos()`, and `together.js` listens on such videos directly.

## Running the tests

```bash
npm install
npm test
```

In a cloud session, use the preinstalled Chromium:

```bash
CHROMIUM_PATH=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome npm test
```

The full run takes about 4 minutes. To run one file or one test: `node --test --test-name-pattern="<part of the name>" test/together.test.js`. Every change to watch together needs a test in `test/together.test.js`.

## Netflix rules

- Seeking and play/pause go through Netflix's own player (`netflix-page.js`). Never set `<video>.currentTime` directly: Netflix stops with an error. Play and pause may fall back to the `<video>` element only when Netflix's player doesn't offer them.
- Netflix's player session is the one whose id starts with `watch-`; fall back to the last id.
- Show positions come from Netflix's player, not the `<video>` clock, which also counts ad time.
- Next episode (button or autoplay) is spotted as a direct jump from one `/watch/` id to another while both were on the first; the partner opens the same id.
- Muting is per person. Never mute or unmute the partner.
- Nobody pauses for the other person's ad. Whoever comes out of their break first waits for the other.
- The only automatic seek is after a linked pause, once both players are paused. Never seek while a player is playing.
- Anything that can only be confirmed on the real Netflix site goes on the pilot checklist, not in a claim.

## Working rules

- Work on a new branch (0.9 was `quietsync-0.9`). Don't push or open a pull request until Amir says yes.
- Don't invent results. If something can only be checked on the real Netflix site, say so and add it to the checklist.
- Plain, short sentences. One question at a time.
- Out of scope unless Amir asks: other services, chat, more than two people, Chrome Web Store changes, and relay changes beyond what a task needs.
