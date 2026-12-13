# Empire game

An idle tycoon game (Arabic / English, nine currencies) with a global leaderboard, a stock market
(local + global, fictional companies, prices shared by all players), player-founded companies
in ten sectors, a luxury shop (watches, cars, yachts, planes, property), and a player market where players
list companies and items for each other (the server holds listings and pays sellers through an inbox).
It runs as a Cloudflare Worker: `src/worker.js` serves the game from `public/` and sends `/api/*`
to the leaderboard API, which keeps scores in a D1 database.

```
public/index.html     the whole game
src/worker.js         entry point
src/api.js            leaderboard + admin API
wrangler.jsonc        Worker name, D1 database id
```

## Deploy on Cloudflare (one time)

1. **Create the database:** Storage & Databases → D1 → Create → name `empire`. Copy its **Database ID**
   into `wrangler.jsonc`. The table is created on the first request; no SQL to run.
2. **Create the Worker from Git:** Workers & Pages → Create → Import a repository → this repository.
   The Worker's name must equal `"name"` in `wrangler.jsonc`. Leave the build settings at their defaults
   (deploy command `npx wrangler deploy`).
3. **Admin key:** in the Worker, Settings → Variables and Secrets → Add → type *Secret*,
   name `ADMIN_KEY`, value: a long password only you know (at least 12 characters).
   Secrets survive deploys; bindings come from `wrangler.jsonc`.
   *Or*, without touching Worker settings: Storage & Databases → D1 → `empire` → Console, and run
   `CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);`
   `INSERT OR REPLACE INTO settings (name, value) VALUES ('admin_key', 'YOUR-LONG-KEY');`
   (the `ADMIN_KEY` secret wins if both are set).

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
npx wrangler dev
```
Put `ADMIN_KEY=...` in a `.dev.vars` file (not committed) to test the admin login.

## Automatic payments (Ziina and PayPal)

Players can buy gem packs by card. Ziina charges in AED, PayPal in USD. The gems arrive as soon as the payment provider confirms the payment.

1. **Ziina:** open the Ziina app or business dashboard and create an API key.
2. **PayPal:** go to developer.paypal.com → Apps & Credentials → create an app. Copy the **Client ID** and **Secret**; use the Live ones for real money.
3. In the game, open `#admin` → Admin tab → **Automatic payments**. Paste the keys and tick **Test mode** while you try it out. Untick it when you go live.

The keys are stored in the D1 `settings` table and are never sent to players. To use Cloudflare secrets instead, set any of these:

- `ZIINA_KEY`
- `PAYPAL_CLIENT_ID`
- `PAYPAL_SECRET`
- `PAY_TEST` (`1` turns on test mode)

Secrets take priority over the keys saved in the admin panel. The flow is in `src/autopay.js`.

## Accounts, Gmail sign-in and daily rewards

Every player has to create an account before they can play: either a username and password, or "Continue with Google". Progress is saved on the server, so players can log in on any device.

Daily features (they reset at midnight UAE time):
- **Login reward:** grows over 7 days in a row.
- **Daily missions:** 3 missions with gems, plus a bonus for finishing all of them.
- **Lucky wheel:** one free spin a day; extra spins cost 25 gems.

To turn on Gmail sign-in:
1. Open console.cloud.google.com and create a project.
2. Go to **APIs & Services → OAuth consent screen**. Pick External and fill in the app name and your email.
3. Go to **Credentials → Create credentials → OAuth client ID**. Pick **Web application**.
4. Under **Authorized JavaScript origins**, add `https://empire-game.uniteduae.workers.dev`.
5. Copy the **Client ID**, which ends in `.apps.googleusercontent.com`.
6. Paste it in the game at `#admin` → Admin tab → **Google Client ID**. You can set the `GOOGLE_CLIENT_ID` variable instead.

The code is in `src/account.js`.
