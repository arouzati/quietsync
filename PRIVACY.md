# QuietSync privacy policy

_Last updated: December 2026_

QuietSync does not collect, sell or share personal data. It has no accounts, analytics, ads or tracking.

**Ad muting** runs entirely in your browser. It looks at the streaming page to tell when an ad is on screen and mutes the player. Nothing about this leaves your computer.

**Settings** (on/off, debug logging, your current room code and an optional relay address) are kept in your browser's local extension storage and are never sent anywhere.

**Ad-free stats** (how many ad breaks QuietSync muted, how long they were, and on which service, totalled by month) are kept in the same local storage and never sent anywhere. The stats page can make a picture or a line of text from them; it leaves your computer only if you copy or save it and share it yourself.

**Watch together** (optional) sends, while you're in a room, your player's state to the person you paired with: playing or paused, whether an ad is on, your position in the show, and which title page you're on. These messages pass through QuietSync's relay, a Cloudflare Worker, but are end-to-end encrypted with a key made from your room code, so the relay can't read them. The room code itself never leaves your browser. The relay keeps no logs or history.

Watch together also sends: the show position where a pause was pressed, the time it was sent (so a test log can show how long it took to arrive), where Skip intro or Skip recap landed, and which Netflix title the next-episode button opened. These are encrypted the same way.

**Session log** (only with debug logging on) notes ad breaks, pauses, plays and how far apart you and your partner are. It is kept in your browser's memory, cleared when you quit it, and never sent anywhere. It leaves your computer only if you copy it and share it yourself.

**Invite links** open a page on the relay's address. The room code is in the part of the link after `#`, which your browser never sends to the server, so the server doesn't learn it. Cloudflare, which hosts it, processes connection data such as IP addresses to run its network, under [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).

**Your streaming accounts** are never accessed. QuietSync does not read your passwords, cookies, payment details, viewing history or anything you type.

**Contact:** open an issue at https://github.com/arouzati/quietsync/issues.
