# Notes for Claude

- Every new player-facing feature or notable change gets an entry in `UPD_CODE` in `src/shop.js`
  (new unique key, `go` place, Arabic + English title and text, each text under 200 characters,
  saying what changed and where to find it). The deploy adds it to the in-game "What's new" list
  by itself, and the cron sends one notification for the new entries (daytime in Cairo, at most
  once every 20 hours). Valid `go` values: a tab name, or am, mega, ipo, pauc, fund, ern, ctl, coach, card, sup, rm.
- Use fictional brands and people only; real city and country names are fine.
- Never put secrets (admin key, payment keys) in the code or the repo; they live in the admin panel
  (D1) or Cloudflare secrets.
- Chat translation uses the Workers AI binding `AI` (wrangler.jsonc). `wrangler dev` cannot start with it
  without a Cloudflare login, so for local tests copy the config without the `"ai"` line and set
  `TR_FAKE=1` in `.dev.vars` (fake translations like "[en] text"); delete both before committing.
- The owner's control panel is `public/admin.html` (server: `src/admin.js`, routes `admin/x/*`, all need the admin key
  and every change is written to `admin_log`). New admin tools go there, not in the in-game admin tab.
  Live settings (income event, top-up gem bonus, notice bar, maintenance, chat off) are read by the game from `GET /api/live`;
  scheduled events (table `sched`) start them from the cron (`adminCron`). Owner phone alerts: `ownerAlert(db, kind, text, url)`
  in src/push.js (own tables `owner_subs`/`owner_q`, kinds in `OWNER_KINDS`).
- Support tickets: `src/support.js` (player routes `sup/*`, owner side `admin/x/sup/*`, section «sp» in the panel).
  Ramadan/Eid event: `src/ramadan.js` (dates and gifts in settings 'ramadan', set from the panel's «rm» section; `rmCron` sends
  the start, Eid and iftar notices). First top-up offer: live setting `first` {on, pct}; all top-up bonuses go through `gemBonus` in src/admin.js
  (the highest of: timed bonus, Eid bonus, first top-up).
- Comeback offer: live setting `back` {on, pct, days, hours}; `backGrant` (src/admin.js) runs from score() for a payer back after `days`
  (columns players.cb_until/cb_pct/cb_at, once a month), and `gemBonus` uses it once. Not announced in UPD_CODE on purpose
  (telling everyone "leave and come back for a bonus" would reward leaving).
- Device errors: the first `<script>` in public/index.html reports uncaught errors to `POST /api/err` (src/errs.js), grouped by
  message + place; the panel's «er» section lists them. index.html has two `<script>` blocks now: syntax-check each of them.
- Forgotten passwords: the owner sets a temporary one from the panel (`admin/x/pwreset`, player drawer or support thread);
  `accounts.tmp_until` (48 h), login answers `tmp: true` and the game asks for a new one (`auth/passwd`). Never log the temp password.
- Offers report: panel section «of» (`admin/x/offers`) from the `feat` usage events (first_*, back_*, faq_*, sup_*, pw_*, rm_*)
  and `payments.bonus` (which offer a top-up got). New offers should log *_show/*_go/*_shop events the same way.
