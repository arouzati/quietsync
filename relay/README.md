# QuietSync relay

Watch together needs both browsers to reach a small relay that passes messages between them. This folder is that relay, as a Cloudflare Worker. Cloudflare's free plan covers it.

The extension already uses a deployed copy at `wss://quietsync-relay.qs-watch.workers.dev`, so you only need this folder to redeploy that relay (`npx wrangler deploy` here) or to run your own. If you run your own, both people enter its address under **Advanced** on the Watch together page.

It also serves the page that invite links open (`/join`). The room code is after `#` in those links, which browsers never send to a server.

It stores nothing and can't read what it carries. Browsers send it end-to-end encrypted messages (keyed by the room code, which the relay never sees) and it forwards them to the other browsers in the same room, plus a notice when someone joins or leaves. Your streaming accounts never touch it.

## Deploy (once, about five minutes)

1. Make a free account at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up).
2. In this folder, run:

   ```bash
   npx wrangler login
   ```

   ```bash
   npx wrangler deploy
   ```

3. Wrangler prints an address like `https://quietsync-relay.<your-name>.workers.dev`. Change `https://` to `wss://` and paste it into QuietSync's Watch together page, under **Advanced** > "Relay address". Both of you use the same address. (To change the built-in default instead, edit `DEFAULT_RELAY_URL` in `extension/background.js`.)

## Security and cost limits

- Rooms are addressed by a 128-bit id derived from the room code; codes from **Start a room** are 10 random characters (about 10^15 possibilities). Someone without the code can't find a room, and even with its id can't read or send anything, because they lack the key.
- Only browser extensions can connect (the `Origin` must be `chrome-extension://…`). Once QuietSync is in the Chrome Web Store, set `ALLOWED_ORIGINS` in `wrangler.toml` to `chrome-extension://<its id>` and redeploy, so nothing else can use your relay.
- Each IP address may open 20 connections a minute (`CONNECT_LIMITER`). Each connection may send about 5 messages a second (bursts of 40); past that its messages are dropped, and a sender that keeps flooding is disconnected. A room holds at most four browsers, and only well-formed encrypted messages of up to 2 KB are forwarded.
- Keep-alive pings are answered by Cloudflare without waking the room, so idle rooms cost nothing.
- In the Cloudflare dashboard, set up a usage notification (Notifications > Workers usage) so a spike can't surprise you on the bill.

Deploy order for 0.6: the relay only speaks the new protocol, so update the extension on both computers first, then run `npx wrangler deploy` here.
