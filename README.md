# QuietSync

QuietSync is a small Chrome extension that mutes streaming services in the browser while an ad is playing and unmutes when the show comes back.

It does not block, skip or hide ads. It only turns the sound off for their duration. Not affiliated with any of the services below.

## Supported services

| Service | Sites | How it spots an ad | Checked against the real site |
| --- | --- | --- | --- |
| Netflix | www.netflix.com | the "Ad 1 of 5" or "Ad 30" countdown badge text, or the ad info block (`data-uia="ads-info-container"`); ads shown while paused are ignored | yes (Dec 2026, versions 0.2 and 0.9: ad muting and picture-in-picture) |
| YouTube | www.youtube.com | the `ad-showing` class YouTube puts on its player | picture-in-picture yes (Dec 2026, version 0.9); ad muting not yet |
| Hulu | www.hulu.com | the ad countdown bar (`AdUnitView__adBar`) | yes (Dec 2026, version 0.9: ad muting and picture-in-picture, one computer) |
| HBO Max | www.hbomax.com (also the older play.hbomax.com, play.max.com) | the ad timer (`data-testid="player-ux-ad-timer"`) | yes (Dec 2026, version 0.9: ad muting and picture-in-picture, one computer) |
| Prime Video | www.primevideo.com, www.amazon.com/gp/video | the ad timer (`atvwebplayersdk-ad-timer`) | yes (Dec 2026, version 0.9: ad muting and picture-in-picture, one computer) |
| Apple TV | tv.apple.com | nothing: Apple TV has no plan with ads, so QuietSync only does watch together there | not yet |

For HBO Max, Hulu, Prime Video and Apple TV, [docs/other-services-checklist.md](docs/other-services-checklist.md) lists what to try on the real sites.

"Not yet" means the marker comes from how other open-source tools describe each player, and the automated tests pass against a copy of it, but nobody has watched QuietSync mute a real ad break there. If one of these stays loud during an ad, turn on debug logging (below) and the console shows what to fix.

## How it works

Each service draws something on screen during an ad break: a badge, a countdown or a class on the player. Twice a second the extension checks for that service's marker:

- while it is there, every video player on the page is muted;
- when it goes away, the players the extension muted are unmuted. If you muted the player yourself, it stays muted.

## Using it

- **Toolbar icon.** Shows a red **AD** badge while it is muting an ad, including in fullscreen. Hover over it for details.
- **On/off.** Click the toolbar icon to turn muting off (the badge shows **OFF**) and click again to turn it back on. The setting is kept across browser restarts.
- **Status pill.** A small pill in the top-left corner of the player page shows the same state outside fullscreen. Click it to hide it until the next page load.
- **Debug logging.** Right-click the toolbar icon and tick "Debug logging". The streaming tab's console (View > Developer > JavaScript Console) then logs each state change and warns when a short video plays with no ad detected, listing nearby text that looks like an ad marker. That is what it looks like when a service changes its player, and the logged text shows what that service's file in `extension/services/` needs to match.

- **Ad-free stats.** Right-click the toolbar icon and choose "Your ad-free stats…" to see how many ad breaks QuietSync muted and how much quiet that was, this month, last month or all time. **Copy image** or **Save image** gives you a card to share; **Copy text** gives a one-liner. Once a week QuietSync sends these monthly counts, with a random install number and nothing else, to its relay; the public totals from everyone are at [quietsync-relay.qs-watch.workers.dev/stats](https://quietsync-relay.qs-watch.workers.dev/stats). Untick **Send automatically once a week** on that page to stop. See [PRIVACY.md](PRIVACY.md).
- **Watch together.** Right-click the toolbar icon and choose "Watch together…". See the next section.
- **Picture-in-picture.** Keeps the show playing in a small floating window over other apps and desktops, so you can text or browse while you watch. Three ways in:
  - Switch to another tab while the show is playing: Chrome (134 or later) opens it by itself and closes it when you come back. The first time, Chrome asks whether the site may do this; choose "Allow on every visit". Turn it off by unticking "Picture-in-picture when I switch tabs" in the toolbar icon's right-click menu.
  - Click **PiP** beside the status pill.
  - Press Option+P on a Mac (Alt+P elsewhere), or choose "Picture-in-picture" from the toolbar icon's right-click menu. Change the shortcut at chrome://extensions/shortcuts.

  Ad muting and watch together keep working in the floating window. Switching to another app or desktop doesn't open it automatically (Chrome only does that on a tab switch), so press Option+P first.

Tip: pin the extension (puzzle-piece icon in the toolbar > pin) so the badge is always visible.

## Watch together

Two people on different computers, each signed in to their own account on the same service, can link their players.

- **Play and pause are linked.** When one of you pauses or plays, the other's player does too. On Netflix this goes through Netflix's own player when it allows it, and through the video otherwise.
- **A pause stops you both at the same spot.** A pause reaches your partner about 1.5 seconds later (QuietSync first checks it isn't an ad starting), so their show runs on a little. Once both players are paused, whoever is ahead moves back to where the pause was pressed. This is the only time QuietSync moves a player by itself, and it never does it while a player is playing.
- **Skip intro, Skip recap and next episode are shared (Netflix).** When one of you presses Skip intro or Skip recap, the other's player moves to the same spot in the show. When the next episode starts on one side, whether someone pressed the button or Netflix moved on by itself, the other's tab opens it too. Whoever gets to the end first takes the other along, so someone a few seconds behind can miss the last of the end credits. Picking a different show isn't shared, as long as you go through the browse page to do it.
- **Ads cost as little waiting as possible.** Your two accounts get different ads of different lengths, but ad breaks usually come at the same spots in a show. So nobody pauses for the other's ad: you keep watching and soon reach your own break. Whoever comes out of their break first pauses ("Waiting for your partner's ad to finish…", then "…to catch up…") until the other is through theirs and has reached the same spot, and then plays on automatically. If your accounts' breaks don't line up and you get a minute past where your partner's ad began without one of your own, you wait then too. If you press play while waiting, it lets you go on.
- **Other drift is flagged, not fixed behind your back.** If you end up more than 8 seconds apart, for example because one of you skipped ahead, you both see "You're 1 min ahead of your partner" with a **Jump to partner** button. Whoever clicks it moves their own player to the other's spot. The other player doesn't move. Click × to hide the notice until the gap changes.
- **Connection drops heal themselves.** If either computer loses the internet or the relay, the Watch together page says "Reconnecting…" (or "No internet connection…") and QuietSync keeps trying, right away once the internet is back. You stay in the same room, nobody has to re-enter the code, and the two players catch up with each other once reconnected.
- **Only the same show is linked.** If you're on different titles or services, nothing happens.

- **Session log, for testing.** With "Debug logging" ticked, QuietSync notes each ad break (where it began in the show and how long it lasted), each pause and play with how long it took to reach your partner, and how far apart you are every 10 seconds. **Copy session log** on the Watch together page copies it. It stays in your browser, is cleared when you quit Chrome, and is never sent anywhere. The delays include any difference between your two computers' clocks.

To set it up:

1. Both of you load QuietSync (see Install below) and open "Watch together…" from the toolbar icon's right-click menu.
2. One of you clicks **Start a room**, then **Copy invite link**, and sends the link (iMessage is fine). The other opens it: with QuietSync installed, their Watch together page opens with the room and a **Join this room** button; without it, the link explains how to get QuietSync. Sending just the code also works: the other types it into "Join with a code" and clicks **Join**. The page says "Your partner is here" once you're linked.
3. Open the same episode on both computers.

**Inviting someone who has never used QuietSync:** on the Watch together page, **Copy invite to get QuietSync** copies a short message with a link to an install page (`/get` on the relay) that walks them through adding it to Chrome. No room needed. Room invite links and the shared stats line link to that page too.

QuietSync comes with a relay already set up (`wss://quietsync-relay.qs-watch.workers.dev`), so there's no address to enter. The relay is a small Cloudflare Worker in `relay/` that passes messages between your two browsers. It stores nothing and never sees your accounts. What your two browsers send each other (play, pause, ad on/off, show position and which title page you're on) is end-to-end encrypted with a key made from the room code, so the relay only passes on scrambled messages it can't read. The room code itself never leaves your browser. See [SECURITY.md](SECURITY.md) and [PRIVACY.md](PRIVACY.md). If you'd rather run your own, `relay/README.md` has the steps; then both of you enter its address under **Advanced** on the Watch together page.

## Install

The extension is not in the Chrome Web Store, so it is loaded from this folder.

1. Download this repository (Code > Download ZIP, then unzip) or clone it.
2. In Chrome, open `chrome://extensions`.
3. Turn on "Developer mode" (top right).
4. Click "Load unpacked" and choose the **`extension`** folder inside this repository (the one containing `manifest.json`).
5. Open or refresh the streaming site.

After changing any file, click the reload arrow on the extension's card in `chrome://extensions` and refresh the streaming tab.

Upgrading from 0.3: 0.4 and later add new sites, so Chrome may turn the extension off until you accept the new site access on its card in `chrome://extensions`.

Upgrading from 0.2: the files moved into `extension/`, so remove the old card in `chrome://extensions` and load the `extension` folder again.

## Tests

The tests load the real extension into Chromium and drive a fake player page served at each supported service's address. Every request is answered locally, so nothing is sent to any streaming service and no account is needed. They cover muting and unmuting, leaving your own mutes alone, each service's ad marker and look-alikes that must not count, the on/off toggle and toolbar badge, the pill, and debug logging. Watch together is tested with two separate browsers joined through a stand-in relay on this machine, and the relay's own forwarding rules are tested without Cloudflare.

```bash
npm install
```

```bash
npx playwright install chromium
```

```bash
npm test
```

To use a Chromium that is already installed instead of Playwright's own, set `CHROMIUM_PATH` to its executable.

The tests check the extension's own logic. They cannot tell you whether a service still draws the marker its adapter looks for; debug logging is for that.

## Files

- `extension/manifest.json`: extension manifest (Manifest V3). Permissions: `storage` for the on/off and debug settings, `contextMenus` for the right-click menu, `scripting` and `activeTab` so the picture-in-picture shortcut and menu item can reach the tab you're on (only when you use them). It runs only on the sites in the table above. The only thing it sends on its own is the weekly ad-count summary, which can be turned off on the stats page. Watch together talks only to the built-in relay, or to the relay address you enter under Advanced.
- `extension/core.js`: muting, the pill and state reports, the same for every service.
- `extension/pip.js`: picture-in-picture (the PiP button, the shortcut, and Chrome's automatic picture-in-picture on tab switch).
- `extension/together.js`: watch together in the player tab (linked play and pause, waiting out ads, the drift notice).
- `extension/watch.html`, `extension/watch-page.js`: the Watch together page, where you start or join a room (and, under Advanced, can set your own relay).
- `extension/services/`: one small file per service saying how to spot its ads (and, for Apple TV, where its video is). `netflix-page.js` runs seeking, play and pause through Netflix's own player, since Netflix errors out if an extension moves its video directly.
- `relay/`: the relay server for watch together, a Cloudflare Worker. Adding a service means a new file here, a `content_scripts` entry in the manifest, and its marker in `test/fixture.html`.
- `extension/background.js`: toolbar click, right-click menu and badge.
- `extension/stats.html`, `extension/stats-page.js`: the ad-free stats page and its shareable card.
- `extension/share.js`: invite links, the install link and the wording for sharing.
- `extension/invite.js`: runs on the invite page and hands the room code to the extension.
- `extension/protocol.js`: the watch-together wire protocol: room codes, end-to-end encryption, and the whitelist every partner message must pass.
- `extension/icons/`: toolbar and extension icons. `icon.svg` is the source; the PNGs are rendered from it.
- `test/`: the automated tests and the fake player page.

Upgrading to 0.9: 0.9 starts sending a weekly count of ad breaks muted (see Ad-free stats above; untick it to stop). The install page for newcomers and the stats totals are served by the relay, so redeploy it (`npx wrangler deploy` in `relay/`). 0.9 also adds tv.apple.com to the sites QuietSync runs on, so Chrome may turn the extension off until you accept on its card in `chrome://extensions`. Both of you need 0.9 for the pause alignment and the shared skip buttons. With one side on 0.8, play and pause still link, and the rest is ignored. See [docs/netflix-pilot-checklist.md](docs/netflix-pilot-checklist.md) for what to try on the real Netflix site.

Upgrading to 0.8: invite links add the invite page's address to the sites QuietSync runs on, so Chrome may turn the extension off until you accept on its card in `chrome://extensions`. Invite links also need the relay redeployed (`npx wrangler deploy` in `relay/`) so it serves the invite page.

Upgrading to 0.6: watch together now encrypts everything and uses longer room codes, so both of you need 0.6 or later, and you'll need to start a new room. Rooms from 0.5 won't connect.

## Limits

- **Ad muting on YouTube, and Apple TV, aren't confirmed on the real sites yet.** See the table above. Watch together with two computers isn't confirmed on any real site yet.
- **Apple TV is watch together only.** It has no plan with ads. Live sports there have commercial breaks, which QuietSync doesn't recognise. Apple's player can hide its video inside its own page element; QuietSync looks there using element names other extensions use, which haven't been checked on the real site.
- **Skip intro, Skip recap and next episode are shared on Netflix only.**
- **Moving the player on HBO Max, Hulu, Prime Video and Apple TV sets the video's position directly** (after a pause, and for **Jump**). Netflix errors out when that is done to its player; whether these four mind hasn't been checked.
- **It depends on each service's player.** If a service renames or removes its ad marker, detection stops for that service. The badge on the toolbar icon staying blank during an ad is the sign; turn on debug logging to see what to match.
- **Hulu is moving into Disney+.** Disney is folding Hulu into the Disney+ app. If Hulu shows play on disneyplus.com instead of hulu.com, they will need a Disney+ adapter.
- **Prime Video on amazon.com** is covered only under `/gp/video/`. A video started from another amazon.com page is not.
- **English only on Netflix.** Its badge is matched as English text, so other display languages need a different pattern. The other services' markers do not depend on language.
- **Watch together is new and untested on the real sites.** 0.9 is the pilot: the first version meant to be tried on the real sites, Netflix first. The tests run two browsers through a local relay against fake players. Seeking, play and pause on Netflix use an internal Netflix player interface that Netflix could change; play and pause fall back to the video if it does, but seeking has no fallback, because Netflix errors out if the video is moved directly.
- **Shared skip buttons depend on Netflix's button names.** QuietSync recognises Skip intro, Skip recap and next episode by names other open-source tools use (`player-skip-intro`, `player-skip-recap`, `next-episode-seamless-button`). They haven't been checked on the real site yet. If Netflix renames them, pressing one only affects your own player.
- **Next episode is spotted from the address.** A jump straight from one `/watch/` page to another counts as the next episode. If you pick a new show from Netflix's end-of-episode screen, that is a direct jump too, and your partner goes with you.
- **Watch together positions are approximate on Hulu, HBO Max and Prime Video.** Those services put ads inside the show's own video, so QuietSync subtracts the ad time it saw in your tab. If you skip past an ad break by seeking, the drift notice can be off by that ad's length.
- **Picture-in-picture works on Netflix, Hulu, HBO Max, Prime Video and YouTube** (checked Dec 2026, version 0.9). Netflix marks its player as not allowing picture-in-picture; QuietSync clears that flag, which other extensions do too. If a service ever shows a black window, that's its copy protection, and there is no way around it. When the next episode starts, the floating window closes, because the service swaps in a new player.
- **Browser playback only.** It does nothing for the apps on a TV, phone or streaming stick.

## Related

[roku-ad-mute](https://github.com/arouzati/roku-ad-mute) does the same job for HBO Max and Hulu on a Roku TV.
