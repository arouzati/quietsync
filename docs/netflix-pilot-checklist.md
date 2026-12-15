# QuietSync 0.9: real Netflix pilot checklist

The automated tests use a fake Netflix player. Everything below can only be checked on the real Netflix site, with two computers, each signed in to its own Netflix account.

## Before you start

- [ ] Both computers run 0.9.0 (check the card in `chrome://extensions`).
- [ ] Both have "Debug logging" ticked (right-click the toolbar icon).
- [ ] Both are in the same room, the Watch together page says "Your partner is here", and both have the same episode open.
- [ ] Open the console on each Netflix tab (View > Developer > JavaScript Console) to watch `[QuietSync] pilot:` lines.

## 1. Pause drift

- [ ] One person pauses. The other pauses about 1.5 to 2 seconds later.
- [ ] Within a second or two after both are paused, the one who paused second moves back. The console shows `pilot: pause aligned`.
- [ ] Both are now at the same frame, or very close. Check the time on Netflix's progress bar on both.
- [ ] After the move back, Netflix stays paused. If it starts playing by itself, note it: Netflix's seek may resume playback.
- [ ] No error screen from Netflix after the move back.
- [ ] Press play. Both play, and nothing jumps.

## 2. Player session

- [ ] Run this in the Netflix tab's console and note the ids:
      `netflix.appContext.state.playerApp.getAPI().videoPlayer.getAllPlayerSessionIds()`
- [ ] At least one id starts with `watch-`. If none does, QuietSync uses the last id; note what the ids look like.
- [ ] Try it again with a preview playing on the browse page behind the show, if you can get one, to see whether more than one session shows up.

## 3. Play and pause through Netflix's player

- [ ] When the partner pauses, the console on your side shows `pilot: pause ran` with `"path":"netflix"`. If it says `"video"`, Netflix's player didn't offer `pause()`.
- [ ] Same for play: `pilot: play ran` with `"path":"netflix"`.
- [ ] Netflix's own controls (play button, progress bar) match the real state after a linked play or pause.
- [ ] A linked pause doesn't bounce back: the side that pressed pause doesn't get paused or played again by its partner.

## 4. Skip intro, Skip recap, next episode

Use a show with an intro and a "previously on" recap (episode 2 or later of a series).

- [ ] Skip recap: one person presses it. The other moves to the same spot. Console: `pilot: skip recap sent` on one side, `skip recap received` on the other.
- [ ] Skip intro: same check, with `skip intro`.
- [ ] If nothing shows in the console when you press either button, Netflix's button name has changed. Right-click the button > Inspect, and note its `data-uia` value and class names.
- [ ] Next episode: near the end, one person presses the "Next Episode" button. The other's tab opens the same episode. Console: `pilot: next episode sent` and `next episode received`.
- [ ] After next episode, the reloaded tab starts playing on its own (or note that you had to press play).
- [ ] After next episode, both are still linked (pause on one pauses the other).
- [ ] Let one side's episode run to the end with no button pressed. When Netflix moves on by itself, the other side opens the same episode. Console: `pilot: next episode sent` and `next episode received`.
- [ ] Note whether Netflix's autoplay changes the address in place or reloads the page (watch whether the console clears). Both should work.
- [ ] From the end-of-episode screen, pick a different show instead. Note whether your partner was moved. If so, that's the known limit in the README.
- [ ] Go back to the browse page, pick a different show. Your partner is not moved.

## 5. Session log

- [ ] On each computer, open Watch together and click **Copy session log**. Paste it somewhere you can share.
- [ ] It has `ad break` lines with `show` (where in the show the break began) and `seconds` (how long it lasted).
- [ ] It has `pause sent` / `pause received` and `play sent` / `play received` lines. `delayMs` on the received lines includes any clock difference between the two computers, so compare it with what you felt, not as an exact number.
- [ ] It has `drift` lines about every 10 seconds while watching.
- [ ] Turn debug logging off and watch a minute: no new lines appear.

## 6. Ad breaks (unchanged since 0.5, still unconfirmed on the real site)

- [ ] When both accounts hit an ad break at the same show position, nobody pauses for the other's ad, and the first one out waits for the other.
- [ ] Compare the two `ad break` lines' `show` values: do the two accounts' breaks start at the same spot?

## What to send back

Both session logs, and a note on any box you couldn't tick.
