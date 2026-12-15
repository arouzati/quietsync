# QuietSync 0.9: HBO Max, Hulu, Prime Video and Apple TV checklist

The automated tests use fake players. None of this has been seen working on the real sites. Each check needs two computers, each signed in to its own account on that service. For ad checks, at least one account must be on a plan with ads.

Before each service: both computers on 0.9.0, "Debug logging" ticked, same room, "Your partner is here", same episode open. Keep the console open on each tab (View > Developer > JavaScript Console).

After upgrading, Chrome may turn QuietSync off until you accept the new site access (tv.apple.com) on its card in `chrome://extensions`.

## For each of HBO Max, Hulu and Prime Video

Tick each box per service.

### Ad muting (on a plan with ads)

| Check | HBO Max | Hulu | Prime |
| --- | --- | --- | --- |
| During an ad, the toolbar badge shows **AD** and the sound is off | ☐ | ☐ | ☐ |
| When the show comes back, the sound comes back | ☐ | ☐ | ☐ |
| No **AD** badge when there is no ad (paused, menus, end credits) | ☐ | ☐ | ☐ |

If the badge stays blank during an ad, the console warns and lists nearby text. Copy those lines: they show what to match.

### Watch together

| Check | HBO Max | Hulu | Prime |
| --- | --- | --- | --- |
| Pause on one side pauses the other | ☐ | ☐ | ☐ |
| Play on one side plays the other | ☐ | ☐ | ☐ |
| After a pause, the one who paused second moves back to the same spot (`pilot: pause aligned`) | ☐ | ☐ | ☐ |
| After that move back, the player shows no error and stays paused | ☐ | ☐ | ☐ |
| One side skips ahead a minute: both see the drift notice, and **Jump to partner** works with no error | ☐ | ☐ | ☐ |
| Ad break: nobody pauses for the other's ad; the first one out waits, then both play on | ☐ | ☐ | ☐ |
| The drift notice doesn't appear after an ad break when you're really in step | ☐ | ☐ | ☐ |
| Copy session log works on the Watch together page | ☐ | ☐ | ☐ |

The move back after a pause and **Jump** set the video's position directly on these three services. Netflix errors out when that is done to its player. If one of these shows an error after a move, that's the same problem: note which service and what it said.

Ads sit inside the show's own video on these three, so QuietSync subtracts the ad time it saw. Positions can be off by one ad's length if someone seeks past an ad break.

### Not shared on these services (by design for now)

Skip intro, Skip recap and next episode are shared on Netflix only. On these three, each side presses its own.

## Apple TV (tv.apple.com)

Apple TV has no plan with ads, so there is nothing to mute. QuietSync only links watch together there. Live sports have commercial breaks, which QuietSync doesn't recognise.

- [ ] The pill in the top-left corner shows "QuietSync: on (… player)" while a show plays. If it doesn't appear, QuietSync can't find Apple's video. Right-click the player > Inspect, and note the element names around the `<video>` and whether it sits in a "#shadow-root (closed)".
- [ ] Pause on one side pauses the other, and play plays.
- [ ] After a pause, the one who paused second moves back to the same spot. No error, stays paused.
- [ ] One side skips ahead a minute: both see the drift notice, and **Jump to partner** works.
- [ ] Note the address bar while an episode plays. Is it the episode's own address, or the show's page with the player on top? If it's the show's page, two people on different episodes of the same show would count as the same title. Try it and note what happens.
- [ ] Note whether both accounts get the same address for the same episode (the `/us/` part is your country).
- [ ] Picture-in-picture: press Option+P while a show plays. Note whether a window opens or stays black.

## What to send back

Both session logs for each service you tried, and a note on any box you couldn't tick.
