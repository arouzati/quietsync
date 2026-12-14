# Security

## What QuietSync can reach

- **Permissions:** `storage` (settings) and `contextMenus` (right-click menu). No `tabs`, no `host_permissions`, no `<all_urls>`, no remote code.
- **Sites:** content scripts run only on the streaming sites listed in the manifest, plus the invite page (`/join` on the relay's address), where `invite.js` only reads the room code after `#` and hands it to the extension. They read what's on screen to spot ads and control the page's own `<video>` elements. They never read or send account details, cookies or form data.
- **Network:** only watch together connects anywhere, and only to the relay (built in, or one you set under Advanced, which must be `wss://`). The extension's Content Security Policy allows no other kind of connection, no inline or remote scripts, and no plugins.

## Watch together

- **Room code = secret.** Codes from **Start a room** are 10 random characters (50 bits). Typed codes must be 8 to 16 characters.
- **The relay never sees the code.** The extension derives two things from it with PBKDF2-SHA256 (200,000 rounds): a 128-bit room id, which is the only thing sent to the relay, and an AES-256-GCM key.
- **End-to-end encryption.** Every message between partners is encrypted and authenticated with that key. The relay (or anyone running a custom relay) sees only ciphertext, and can't read what you watch or inject play/pause. Messages that don't decrypt are dropped.
- **Whitelist.** Decrypted messages are rebuilt from known fields with checked types and ranges (`extension/protocol.js`, `qsCleanMessage`) before they reach a player tab. Partner text is only ever shown with `textContent`.
- **Relay-only notices.** The relay forwards only encrypted envelopes, so a peer can't fake its join/leave notices.
- **Invite links.** The code rides after `#` in `https://quietsync-relay.qs-watch.workers.dev/join#CODE`. Browsers never send that part to a server, and the page sets `Referrer-Policy: no-referrer`. Opening a link never joins by itself: the Watch together page shows the code and asks first, because joining lets whoever is in the room play and pause your show. An invite link is as secret as the code it holds.

## Relay abuse limits

See `relay/README.md`: extension-only Origin (pin to the Web Store id with `ALLOWED_ORIGINS`), per-IP connection rate limit, per-connection message budget with disconnect, 4 browsers per room, 2 KB messages, pings answered without waking the room.

## Known limits

- Anyone who has the room code is a full member of the room. Share it only with the person you're watching with, and start a new room if it leaks.
- The relay operator can see connection metadata Cloudflare provides (IP addresses, timing, message sizes), though the relay code stores none of it.
- An Origin header can be forged by a non-browser client; the rate limits are what bound abuse from scripts.

## Reporting a problem

Please report security issues privately through GitHub's "Report a vulnerability" (Security tab) rather than in a public issue.
