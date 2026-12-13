# QuietSync relay

Watch together needs both browsers to reach a small relay that passes messages between them. This folder is that relay, as a Cloudflare Worker. Cloudflare's free plan covers it.

The extension already uses a deployed copy at `wss://quietsync-relay.qs-watch.workers.dev`, so you only need this folder to redeploy that relay (`npx wrangler deploy` here) or to run your own. If you run your own, both people enter its address under **Advanced** on the Watch together page.

It stores nothing. It only forwards each browser's play, pause, ad and position messages to the other browsers in the same room, and tells them when someone joins or leaves. Your streaming accounts never touch it.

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

Only people with the room code can join a room (codes made by **Start a room** are random, one of about a billion), and a room holds at most four browsers.
