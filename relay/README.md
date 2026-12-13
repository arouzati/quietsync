# QuietSync relay

Watch together needs both browsers to reach a small relay that passes messages between them. This folder is that relay, as a Cloudflare Worker. Cloudflare's free plan covers it.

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

3. Wrangler prints an address like `https://quietsync-relay.<your-name>.workers.dev`. Change `https://` to `wss://` and paste it into QuietSync's Watch together page, under "Relay address". Both of you use the same address.

Only people with your relay address and a room code can join a room, and a room holds at most four browsers.
