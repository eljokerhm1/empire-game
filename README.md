# Empire game

An idle tycoon game (Arabic / English, nine currencies) with a global leaderboard.
It runs on Cloudflare Pages; the leaderboard is a Pages Function backed by a D1 database.

```
public/index.html            the whole game
functions/api/[[path]].js    leaderboard + admin API
```

## Deploy on Cloudflare (one time)

1. **Create the database.** Cloudflare dashboard → Storage & Databases → D1 → Create → name it `empire`.
   The table is created automatically on the first request; no SQL to run.
2. **Create the site.** Workers & Pages → Create → Pages → Connect to Git → choose this repository.
   - Framework preset: None
   - Build command: *(leave empty)*
   - Build output directory: `public`
3. **Bind the database.** In the new project: Settings → Bindings → Add → D1 database.
   Variable name `DB`, database `empire`.
4. **Set the admin key.** Settings → Variables and Secrets → Add → type *Secret*,
   name `ADMIN_KEY`, value: a long password only you know (at least 12 characters).
5. **Redeploy** once (Deployments → latest → Retry deployment) so the binding and secret apply.

After that, every push to `main` goes live by itself.

## Admin

Open `https://<your-site>/#admin` and enter the `ADMIN_KEY`. The device remembers it.
The admin panel gives unlimited money, speed, time skip and unlocks, on a separate test save
that never reaches the leaderboard. On the leaderboard, admin sees a "Hide" button on each row.

## Leaderboard rules (server side)

- Each player gets a random id and secret token on first visit; only that token can update the entry.
- One save every 10 seconds per player; new players start below 1M.
- Best wealth can grow at most ×10 per minute since the last accepted save.
- Names are cleaned (24 characters max, no control or markup characters).

This blocks casual cheating. The game runs in the browser, so a determined player can still fake
progress slowly; hide such entries from the admin view.

## Run locally

```
npx wrangler pages dev public --d1 DB=empire
```
Put `ADMIN_KEY=...` in a `.dev.vars` file (not committed) to test the admin login.
