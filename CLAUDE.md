# Notes for Claude

- Every new player-facing feature or notable change gets an entry in `UPD_CODE` in `src/shop.js`
  (new unique key, `go` place, Arabic + English title and text, each text under 200 characters,
  saying what changed and where to find it). The deploy adds it to the in-game "What's new" list
  by itself, and the cron sends one notification for the new entries (daytime in Cairo, at most
  once every 20 hours). Valid `go` values: a tab name, or am, mega, ipo, pauc, fund, ern, ctl, coach, card, sup, rm, vipp (VIP plans).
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
  message + place; the panel's «er» section lists them. index.html has several `<script>` blocks now: syntax-check each of them.
- Forgotten passwords: the owner sets a temporary one from the panel (`admin/x/pwreset`, player drawer or support thread);
  `accounts.tmp_until` (48 h), login answers `tmp: true` and the game asks for a new one (`auth/passwd`). Never log the temp password.
- Offers report: panel section «of» (`admin/x/offers`) from the `feat` usage events (first_*, back_*, faq_*, sup_*, pw_*, rm_*)
  and `payments.bonus` (which offer a top-up got). New offers should log *_show/*_go/*_shop events the same way.
- New players and speed: `src/growth.js` (tables `seen` = days a player was active, `perf` = one device report a session from
  `POST /api/perf`; setting `growth_start` = when tracking began). The game logs first-session steps as `n_*` feat events
  (n_1m, n_5m, n_15m, n_30m, n_tap10, n_buy1, n_buy10, n_up1, n_tut). Panel section «nw» (`admin/x/newp`). "Weak" = phone with
  ≤4 cores or ≤3 GB memory. Speed: the city SVG is paused and stepped by our own timer (20 fps, 10 on weak devices); keep new
  animations on transform/opacity and pause anything off-screen.
- Sections under maintenance: live setting `off` (game tab names, plus 'pay' for top-ups), set in the panel's live section;
  `/api/live` also answers `pay: false` when no payment method is set up, and the game then shows top-ups as under maintenance
  (`secOff(k)` in index.html; the owner's device sees everything). shop/pay and shop/checkout refuse with 'maint' while 'pay' is off.
- Owner's own accounts: settings 'owner_ids' (filled when the admin key is checked from a device logged in to a game account);
  `owner/me` tells the game, and the profile menu then shows the admin and control-panel entries. Nobody else sees them.
- Link previews: `src/og.js` adds the Open Graph / Twitter tags to the game page (wrangler `assets.run_worker_first` for "/"),
  in the link's language (`?lang=en|ar`) or the visitor's, Arabic by default; images public/og-ar.jpg and og-en.jpg (1200x630).
  The game also takes `?lang=` as the language of a first visit. Use `&lang=en` in Western ad links.
- Notifications prompt: once, after 4 minutes of play (`empire-pn-ask`), with the reason; events pn_ask/pn_no/pn_later and
  n_push (shown in the «nw» funnel). New players (created < 48 h) get the 'day1' reminder instead of 'day' (src/push.js).
- Backups: panel «cf» → «نزّل نسخة احتياطية» (`admin/x/bk`, src/backup.js) downloads every table as gzipped JSON, without
  payment keys and sessions; the «cf» badge shows when the last copy is over 7 days old. D1 Time Travel covers restores
  (`wrangler d1 time-travel restore empire --timestamp=…`). The GitHub repo is public: never put backups or data in it.
- Start a player over: panel player drawer «🔄 ابدأه من الصفر» → act 'reset' (src/admin.js) clears saves, daily, claims,
  holdings and open listings, sets wealth/nw to 0 and `players.reset_at`; gems only when ticked. auth/me and /api/score
  return `reset`; a device whose save has an older `S.rs` replaces it with a fresh game (`rsDo`: keeps name, currency,
  language, settings, pass, titles, achievements; every tab stays open, no tutorial). Claims are not deleted.
- Look: the «professional look» block at the end of the main <style> (calm solid cards, plain titles, metal tap button,
  muted city sky) overrides the older rules; shop skins (`sk-*`) keep their own look. Keep new UI in that calm style.
- Daily alliance challenge (src/extra.js `clan/chal`, CH_* constants): alliances of 3+; a member counts for the day
  (`clan_members.ch_ok`) once that day's vault deposits reach 1% of their wealth; when 60% count, each counted member
  collects 3 💎 + 20% of their deposit once a day (claims key `clanch:<day>`). Member rows have «🤝 ادعم» → profile gift box.
- Gifts (src/social.js): a player receives at most max(1M, their best wealth) in gifts per 24 h (`gift_full`).
- Upgrade filters: `upF` / `UPFL` / `upIn` in index.html (all, can buy, taps, income, bought).
- Name: the game is «إمبراطورية الثروة» / «Wealth Empire» everywhere (gameName()); the old per-currency names clashed
  with another game called «إمبراطورية الجنيه». Don't bring them back.
- Friends (src/extra.js `fr/list|add|accept|del`, table `friends` a<b, st p/f): requests need an account (20/day, 100
  friends). Private chat = chat room 'd:<a>:<b>' via chat/list|send {room:'dm', to}, friends only; the panel's chat feed
  leaves private rooms out. Client: FRL/frLoad/frDraw/dmOpen at the end of index.html; «أصحابي» panel on top of «soc»;
  profile button #pfFr; unread = newest friend message id vs localStorage 'empire-dm-seen'. Push events frq / fra.
- «أبطال اليوم»: /api/top?kind=today (gd_d/gd_base rolled on the first score of the day, day = UTC+4); boards return
  `online` (players seen in the last 3 min).
- Invite tiers: REF_TIERS in src/extra.js (3 → +20 💎, 10 → +100 💎 for friends who reached 1M; claims reft3/reft10).
- Reload keeps the view: the section, inner tab (sub3) and scroll go to sessionStorage 'empire-view' on pagehide and are
  restored on load; a new visit (new session) still opens on Home.

## Tap power (tapp1)
- `#tpw` under the tap bars: «🚀 قوة الضغط» opens `#tpDlg`. Options: a rewarded ad (`adGrant('tap')` = addMod('tap',2,10), shown only when ads are on or a VIP skip is left; also a `data-ad="tap"` button on the home ad card), ×2 taps 30 min, auto-tapper 1 h / 1 day.
- Gems are taken by the server: `gem/buy {kind:'tap', key}`. Defaults in src/tap.js `TAP_ITEMS` ([gems, minutes]); the owner sets prices in the admin panel (Offers view, «🚀 قوة الضغط» card → `admin/x/tap/set`, settings 'tap_prices'). The game reads them from `/api/live` `tap` (`tpPrice(k)`); minutes stay fixed. `admin/x/tap` = prices + sales from gemlog + funnel from feat.
- Free try: key 'trial' (10 min, 0 gems, claims 'taptrial', once per player). Offered in the dialog while `!S.atrial`, and in a pop-up the first time tap energy runs out (`S.atrialAsk`).
- `players.atap_u` = auto-tapper end (set on buy). push.js `atapDone` in the cron sends `ev_atap` to players not online when it ends, then zeroes it. In the game a «جدّد» pop-up shows when it ends.
- Golden coin (`goldSpawn`): after 80+ taps since the last one, 1/120 chance per tap, max 6 a day (`S.gold`). 70% cash (with an optional rewarded-ad double), 18% taps ×3 3 min, 12% income ×2 5 min. Events gold_show/gold_hit/gold_ad. Claims key `tap:<key>:<ms>`; the half-price `off` uses `tapoff:<day>` so it works once a day.
- Auto-tapper: `S.atap` (end ms) / `S.atapT` (last credit). `atapTick` each second credits `clickVal()*2` per second; gaps over 5 s (closed/hidden) get half. No energy, no vault/missions/combo.
- Offer: after 150 taps in one session (then every 100 more), once a day (localStorage `empire-tapoff`), only when no ×2 tap boost is on and no window is open.
- VIP gift (tapcup1): `gem/buy {kind:'tap', key:'vip'}` = 30 free auto-tapper minutes a day while VIP is on (claims 'tapvip:<day>', 'no_vip' otherwise). In the dialog while `vipOn()` and `S.tvip` != today; a once-a-day pop-up on the home screen (`S.tvipAsk`).
- Weekly tap cup: points in `S.tpw={w,s}` (manual tap that went through = `tapBoostX()` 1–3 points, auto-tapper 1/s, half while away), sent as `tp` with every /api/score. src/tap.js `ttScore` lets points grow at most TT_RATE (12)/s since the last update (+30), rolls the week on the first update of a new week and pays TT_PRIZES (80/50/30 gems) to the top 3 with ≥ TT_MIN (300) points; the result comes back once as `tpr` (`ttWon`). `tt/top` = board. Columns tp_w, tp_s, tp_at, tp_pw, tp_ps, tp_res. UI: «🏆 بطولة الضغط» button next to «قوة الضغط» (`#ttDlg`; CSS classes tc*, `.ttl` was already taken).

## Owner nightly report
- push.js `ownerReport`: today (owner's time zone, `oalert.tz`) — money and top-ups, active, new, yesterday's new players who came back, gems spent (tap power share), rewarded ads watched (`ad_view` event), pending top-ups; ↑↓ against the last nightly report (`odaily_v`). Sent at 23:30 (`ownerDaily`, pref 'daily'). Panel (notifications view): «اعرض تقرير النهارده» / «ابعته لموبايلي دلوقتي» (`admin/x/oreport`, `send`).
- Cup leagues (tapcup2): `tp_lg` = league by wealth when the player's week starts (`ttLeague`: <1e9 🌱 0, <1e13 ⚡ 1, else 👑 2); board, ranks and prizes are per league (`TT_PRIZES[lg]`, 40/25/15 · 60/40/25 · 80/50/30). Old week's league is kept in `tp_plg` for the prize.
- Cup notes: `ttpass` when a player passes someone in their league (victim offline, ≥ 50 points, at most every 6 h via `tp_pn`); `ttWarn` in the push cron, once a week between 24 h and 2 h before the end: `tttop` to the top 3 (≥ TT_MIN), `ttnear` with the points needed to places 4–10.

## Tap guard (never announce it)
- `tapGuard(e)` in the coin handler: a scripted click (`isTrusted` false), 30 taps on the very same pixel (pointer clicks only, `e.detail > 0`), > ~22 taps/s over 30 taps, or a machine-even rhythm (CV < 4%) → taps earn 5% (`tgF()`) for 5 minutes, cup points too. Events `tap_bot_synth/spot/fast/even` show in the panel's «🚀 قوة الضغط» card.

## Gem sale (quick)
- Panel «🎁 جواهر زيادة على الشحن» card has one-click presets → `admin/x/sale {pct, hours, push}` = live `gb` + `pushAll` (each device in its language). The game's gem shop shows a countdown (`#saleBn`) and the extra gems on each pack when the sale is bigger than the player's own first/comeback offer (`salePct()`). The server already pays the biggest of these (`gemBonus`).

## Install button (inst2)
- `<head>` catches `beforeinstallprompt` early into `window.__bip`; `instEv` starts from it.
- `instGo()` (from `#instBtn` and `#abInst`): calls the browser prompt if there is one, else `instGuide()` (`#igDlg`) with steps per browser: in-app browsers (Facebook/Instagram/TikTok/... via `inAppName()`, with "open in Chrome" intent link on Android and "copy link"), iOS Safari, Samsung, Firefox, Android Chrome, desktop. Events inst_click/inst_yes/inst_no.

## VIP hub (viphub1)
- The card badge `#bkVip` is a button; it opens `vipHub()` (`#vhDlg`).
- Not VIP: perk list + button to the shop VIP tab (`vipShop()`).
- VIP: tier + time left, action rows (daily gift → `#vday`, free 30-min auto-tapper → `tpBuy('vip')`, ad-free rewards → home ad card, radar → mkt, VIP chat for gold/royal), then the always-on perks (`VHP` numbers) and renew/upgrade.
- The ad card `#adr` lives in `#t-home` (its refresh interval checks `#t-home`).

## VIP renewals, free trial, looks (vip2)
- src/shop.js: columns `vip_mo` (months in a row; a buy within VIP_GRACE days of the end keeps it, an upgrade does not add), `vip_last` (end of the last paid plan), `vip_tr` (end of the free trial; trial running = `vip_tr = vip_until`).
- Early renewal: buying while paid VIP has ≤ VIP_EARLY_WIN (7) days left adds VIP_EARLY_DAYS (3) free days (`early` in the answer, event vip_early).
- Free trial: `shop/viptrial` = gold for TRIAL_H (24) h, once, only for players seen on 2+ days (`seen`) who never had paid VIP. During it and TRIAL_OFF_DAYS (3) days after, the first plan is TRIAL_OFF (20) % off (gemlog reason 'vip gold trial20'). No upgrade refund for trial days. `shop/me` returns `trial {can,on,until,off,off_until}`, `vip_mo`, `early`.
- Game: trial offer pop-up once after 3 min on Home (`empire-vtr-ask`, vtr_show/vtr_go), trial-end pop-up once (`empire-vtr-end`, vtr_end/vtr_end_go); hub banners (trial discount / early renew), streak chip; shop VIP tab note + struck-out prices (`vShopNote`, `vOffPct`).
- Push (push.js VIP block): vip3 (3 days), vip1 (< 1 day), vipEnd, vipTr (trial over, with the discount); none while a trial runs; `vip_rem` = 'until:kind', a note never repeats or goes back to a lower one. VIP notes open `/?go=vipp` (VIP plans).
- Looks: name colour `vn-<tier>` (leaderboards, chat), avatar ring `vr-<tier>` (#meAv, profile), card `.bank.vk-<tier>`. Profile shows the months streak (`vip_mo` from /api/profile).
- Panel offers view: «👑 VIP» card (`admin/x/vip`): subscribers per plan, sales and trial-discount sales, gems in minus upgrade refunds, renewal %, longest streak, trial funnel, plans ending within 3 days (click → player).

## AI in the game (src/ai.js, Workers AI binding `AI`)
- Rules: the AI never decides money or gems; it classifies, writes news from facts we give it, or drafts text the owner reads. Player text is data.
  Model `AI_MODEL` (llama-3.3-70b fp8 fast, falls back to llama-3.1-8b). Daily call budgets `BUDGET` (settings 'ai_use'); switches in settings 'ai_cfg'
  {guard, mute, paper, sup}, set in the panel's «🤖 الذكاء الاصطناعي» section (`admin/x/ai/cfg|set`). Local tests: TR_FAKE=1 gives fake answers
  (guard: a message containing "[ok]" passes, anything else suspicious is held).
- Chat guard: chat/send calls `chatGuard` before inserting. `guardSuspect` = cheap rules (hard swear words and phone numbers are held at once;
  contact apps, trading/hacks and rude words go to the model). Held messages go to `chat_hold` (not shown to anyone), the sender gets
  `{held: kind, muted}` and the game shows why (`heldT`). 3 held in 24 h → muted 1 h + owner alert 'mod'. Panel: card on top of «ch»
  (`admin/x/mod/list`, `mod/do {id, act: pub|del|mute}`).
- Daily paper: `paperCron` (from the scheduled worker) after 18:00 Cairo, once a day; `paperFacts` gathers real facts (richest, today's climbers,
  takeovers won, new listings, thefts, biggest alliance, tap cup leaders, new/active players), the model writes ar+en items (JSON), or
  `paperPlain` writes them from templates. Table `paper` (day = Cairo day). `GET /api/paper`; game: `#paperC` card on Home + `#ppDlg`
  (event paper_open, unread dot via 'empire-paper-seen'). Panel: «ai» section shows the last 7, «اكتب جريدة النهارده دلوقتي», hide/show.
- Support drafts: panel support thread «🤖 اكتبلي رد» → `admin/x/ai/sup {t}` (`supDraft`: ticket, player, last payments, FAQ notes) fills the
  reply box; never sent by itself.

## Watchdog (src/watch.js) — never announce it to players
- `wdNote(db, k, key, info)` signals: 'srv' (500s, api.js catch), 'toofast' (score refused), 'locked' (account locked, account.js), 'admfail'
  (`wdAdminFail` on a wrong admin key; 30 in an hour from one hashed address → `wd_block` for 6 h, alert at once; admin POSTs from a blocked
  address get 429 'blocked').
- `wdCron` hourly (settings 'wd_at') → `wdCheck`: device errors on 3+ devices, server errors, card payments (fix: `cardSweep` in shop.js asks
  the provider and credits paid ones), manual top-ups waiting > 1 day, push queue stuck, missing paper (fix: writes it), admin-key and password
  guessing, scores refused ≥ 20/h and ≥ 1500 gems/day from non-purchase sources (fix: `ac_f+1` = the anti-cheat list, the owner bans or trusts),
  tap bots, chat holds. A finding repeats at most every 12 h (settings 'wd_seen'). Report (`wd_rep`) written by the model in three parts
  (اللي حصل / اللي عملته / محتاج منك) or `wdPlain`; owner alert kind 'watch' for hi/mid. Panel «🩺 المراقب» (`wd/list|run|seen|undo`), undo for
  blocks and flags.

## Paper mentions (paper2)
- `paperFacts(db, now, ids)` also fills `ids` (player id → name) for every player a fact is about; it is never sent to the model.
  After the paper is stored, `paperNamed` sends `ev_paper` («your name is in the paper», opens `/?go=paper` → `paperOpen`) to each
  one whose whole name appears in the final text (max 20), once per day's paper (settings 'paper_pn' = day; a remake sends nothing).

## Launch checklist (panel «go»)
- `admin/x/ready`: payments (manual / Ziina / PayPal, test mode, top-ups off), AdSense client + test flag, Google login, AI binding,
  cron alive (watchdog's 'wd_at' < 3 h), VAPID, owner phones, owner game account, backup age, admin key length, maintenance, errors,
  unread watchdog reports, pending top-ups, new tickets. The page itself checks the domain (workers.dev = not yet), /privacy.html,
  /terms.html and /ads.txt. Each line links to the section that fixes it.

## First load
- AdSense: the panel «cf» publisher id (settings 'ads_client') also goes into `/ads.txt` (src/worker.js) and a
  `<meta name="google-adsense-account">` on the game page (src/og.js; part of the ETag) for Google's site check.
- The game page has a weak ETag (file version + language, src/og.js) and answers 304, so a repeat visit downloads ~300 bytes.
- sw.js: the game page is network-first, but when the network takes over 4 s it opens the saved copy (the new one is saved for next time).
- `/api/auth/config` is fetched once (`cfgGet()`).

## Alliance war (cwar1, src/cwar.js)
- `cwarCron` (every minute, one settings read; works when settings 'cwar_w' != this week): settles last week, then pairs alliances
  with CW_MIN (3)+ members by power (1v2, 3v4…) into `clan_war`. Score = average weekly growth % of members who joined before the
  week started (no play = 0, one member capped at CW_CAP ×). Winner's members get CW_GEMS (15) 💎 (claims 'cwar:<w>', gemlog
  'clan war <w>'), `clans.cw_won` +1. Push ev_cwgo / ev_cwwin / ev_cwlose open `/?go=clan`. `clan/mine` returns `war` (`cwarState`);
  card `cwDraw` in «my alliance».

## Invite contest (refcon1, src/refcon.js)
- Month = UTC+4. A friend counts for the inviter when the `refs` row was made this month, the friend is not banned, has ≥ 1M wealth
  and was seen on 2+ days (`seen`). `ref/contest` = top 10, my count/place, last month's top 3 (settings 'rc_last').
  `rcCron` (settings 'rc_m') pays last month's top 10 with ≥ RC_MIN (2) friends: RC_PRIZES 300/200/100/30… 💎 (claims 'rcon:<month>',
  gemlog 'invite contest <month>', push ev_rcwin → share). Card `#rcBox` (`rcDraw`) under «invite friends».

## Money advisor (adv1, src/ai.js advRoute)
- `adv/state` / `adv/ask {s, q, lang}`: tips from the summary the game sends (`advSum()`: cash, income, wealth, loan, tap, best buys with
  payback, coach ideas). Asks a day `ADV_LIM` by VIP tier ('' 2, silver 5, gold 10, royal 30) in table `ai_adv` (Cairo day);
  model budget BUDGET.adv; switch 'adv' in the panel's AI section; `advPlain` when the model is off. Game: `#advC` on Home, row in the
  VIP hub, dialog `#advDlg` (events adv_open/adv_ask/adv_vip).

## Own domain (mig1, src/mig.js)
- The game's address = settings 'main_host', saved when the owner opens the control panel on a real domain (every panel call sends
  `host`; workers.dev / localhost are ignored). `/api/live` returns `host`. The second `<script>` in index.html's <head>: on a
  workers.dev address with `host` set, it posts this device's `egp-*`/`empire*` localStorage to `mig/put` (one-time code, 15 min) and
  opens `https://<host>/?…&mig=<code>`; on the new address it reads `mig/get` once (sync XHR, before the game starts) and fills
  localStorage only when it has no save yet. Other URL params (ref, lang, go, pn) are kept.
- Domain: wealth-empires.com and www.wealth-empires.com are Worker custom domains of `empire-game`; www answers 301 to the bare
  domain (src/worker.js), og.js adds `<link rel="canonical">` off workers.dev, public/robots.txt + sitemap.xml point to it.
  Ads, store links and printed material use https://wealth-empires.com (`?lang=en` for Western ads).

## Marketing (panel «mk2» = 📣 التسويق والإعلانات)
- Ad links: `?src=<platform>[_<campaign>]` (`&lang=en` for the West); the game keeps the first visit's source in `empire-src` and the
  server in `players.src`. `admin/x/mkt {days}` = per source: players, day-1 / day-7 return, payers, $; plus the influencer codes.
- Ad visitors (`adVisit()`: src of an ad platform, `c-*`, fbclid/ttclid/gclid or ?code) skip the story intro; event `n_ad`.
  First-visit currency comes from the phone's time zone (Cairo → egp, Riyadh → sar …).
- Influencer codes (promo1, src/promo.js): tables `promo` / `promo_use` (one code per player ever). Link `/c/CODE` → `/?code=CODE&src=c-code`.
  `GET promo/who?c=`, `promo/use {code}` (needs an account; only players younger than `days`; `cap` uses; gemlog 'promo CODE').
  Game: `empire-code` in localStorage, line in the sign-up box (`#auGift`), gift right after `joined()`, welcome card, «🎁 عندك كود هدية؟» box
  in «تحدَّ أصدقاءك». Panel: `admin/x/promo/set {code,name,gems,cap,days,on}`.
- Short invite links (rlink1, src/slug.js): `players.rslug` (unique, Latin, made from the name), `/r/<slug>` → `/?ref=<code>&src=invite`;
  `ref/state` returns `slug`, `ref/slug {slug}` changes it. `refLink()` uses it.
- Country cup (ccup1, src/ccup.js): country = currency. Points = this week's wealth growth % (cap CC_CAP 100), country score = its best
  CC_TOP (50) players. `ccupCron` (settings 'cc_w') pays the top 3 countries' players with ≥ CC_MIN points CC_GEMS 10/6/3 (claims 'ccup:<w>',
  gemlog 'country cup <w>', push ev_ccwin → `/?go=cc`), last week in settings 'cc_last'. Game: card `#ccCard` on top of the leaderboard, `#ccDlg`.
- Empire video (vid1): `vdMake()` records 10 s of canvas (counter → the story wealth card → call to action with the short link) with
  MediaRecorder (mp4 where supported, else webm); share with files or download. Button `#vdBtn` under the wealth card.
- Moved players: the head script sets `empire-moved` after a migration; `mvTick()` asks them (max 3 times, 20 h apart, 30 days) to install
  the game from the new address (`instGo()`).
- Note: `fill()` in index.html only replaces one-letter placeholders ({n}, {g} …).
- Email: support@wealth-empires.com is a Cloudflare Email Routing rule that forwards to the owner's inbox (set in Cloudflare, not in
  the repo); it is the contact line at the end of privacy.html and terms.html.

## A/B tests (ab1, src/ab.js)
- Tests in `AB_DEF`; settings 'ab' = {k: {on, pct, win}} set from the panel's «mk2» card «🧪 تجارب A/B» (`admin/x/ab`, `ab/set`). `auth/config`
  returns `ab`. The game's `abV(k)` picks a side only on a first run (hash of device id, `pct` % get B, max 95), keeps it in `empire-ab-<k>`,
  and `abSync` posts `ab/join` once the player row exists (table `ab_join`). `win` = everyone gets that side.
- 'acct': A = the account box on the first visit (as before), B = `abLater()` shows it after 3 minutes of play (`empire-pt` ≥ 180,
  no window open; event ab_auth_late). Not announced to players.

## Weekly email (wkmail1, src/wkmail.js)
- wrangler `send_email` binding `MAIL` (no fixed address in the repo). Settings 'wk_mail' {to, on, last}; the address is set in the panel's
  «nt» section (`admin/x/wk`, `wk/set`, `wk/send`) and must be a verified Cloudflare Email Routing destination. `wkCron` sends it on Sunday
  from 09:00 Cairo, once a week, from report@wealth-empires.com. `wrangler dev` writes the mail to an .eml file instead of sending.

## Guide and creators pages
- public/guide/*.html (Arabic) and public/guide/en/*.html are made by a generator kept outside the repo; edit them directly or keep both
  languages in step. Asset URLs drop ".html" (Cloudflare 307s /x.html → /x), so canonical/sitemap links use the short form.
  Facts in the guide must match the game; update them when a rule there changes (alliance challenge, cups, VIP trial…).
- public/creators.html: creator kit (promo videos in public/creators/, logo, covers, captions with copy buttons, how to ask for a code
  by email, posting rules: no "real money" claims, no ad-click requests).

## Card payments test mode
- Ziina / PayPal keys: panel «pay» → «⚡ الدفع الأوتوماتيك» (src/autopay.js). While test mode (`pay_test`) is on, shop/checkout answers
  'maint' to everyone but the owner's game accounts (`owner_ids`), and `payReady` is false unless a manual method exists (test cards cost nothing).

## Country prices (ppp1) and starter pack (starter1) — src/price.js
- Pack prices in USD get a % off by the visitor's IP country (`request.cf.country`, passed to shopRoute as `country`; local tests:
  `PPP_TEST=EG` in .dev.vars), never by the chosen currency. Settings 'ppp' {on, c: {EG: 50, …}} (max 70), panel «of» card «🏷️ أسعار حسب البلد».
  `priceOf` rounds to friendly prices and never goes under $0.99 (payment fees). shop/config returns priced packs (`full` = list price), `ppp`;
  shop/pay and shop/checkout use the same price (`packFind`).
- Starter pack `STARTER` (400 💎 + 3 days VIP silver, or 3 days more on the current plan; $0.99): once per player (`starterCan`: no approved/
  pending/open starter payment). No top-up bonus on it, and it does not use up the first top-up offer (gemBonus `onlyStarter`, shop/me `paid_x`).
  Game: `stShopCard` on top of the gem packs, pop-up `stAsk` after 1 h of play (max 2, 20 h apart; st_show/st_go).

## New Year event (ny1, src/newyear.js)
- Settings 'ny' over NY_DEF (season 2027, countdown from `pre`, challenge until `end`), panel «rm» (now «المواسم») card «🎆 رأس السنة».
  Phases by the player's time zone (from currency): pre = countdown card `#nyBox`; party (1 Jan → end) = gift `ny/gift` once (gemlog
  'new year <season>'), fireworks (`fwShow`, skipped for reduced motion), challenge (table `ny`: base = wealth when first opened, growth % capped
  NY_CAP); done = results. `nyBonus` = top-up bonus `gb` % for `gbDays` from 1 Jan (in gemBonus, 'newyear bonus'). `nyCron` (from adminCron):
  31 Dec evening push, midnight push per currency, and after the end the top `top` with base ≥ `min` get `prize` 💎 + frame 'ny' (🎆 after the
  name, claims 'ny:<season>'), results in settings 'ny_res'. `/api/live` returns `ny`; updGo 'ny' opens Home at the card.

## Owner tools bundle (no admin code in the game page)
- The in-game owner tools (old admin tab) live in src/owner/ui.html + src/owner/ui.txt (imported as text by src/api.js).
  `POST /api/admin/ui {key}` returns {html, js} only with a valid admin key; the page's `ownLoad()` (device with `egp-empire-v1-akey`)
  fills `#t-tools` and runs the bundle (`ownRun`). Players' page has no admin strings, endpoints or labels. Log in from /admin.html
  (the old `#admin` hash login is gone). Player features must never go into ui.txt (the 👑 `ctlBadge` slipped in once).

## Accounts and names (name1 / nmcard1 / acct2, src/names.js)
- Play needs an account (`AUTH_MUST`; the A/B 'acct' late-auth side is no longer used). Sign-up asks: game name, username, password,
  email or phone (`contactClean`, unique by `contactTaken`, columns accounts.email / accounts.phone). Login takes username, email or phone.
  After sign-up/login the game calls `credSave` (Credential Management API) so the phone offers to keep the password.
- Name: chosen at sign-up, one free change (`nm_free`), then a card for NAME_CARD_GEMS (100) 💎 (`nm/card`, shop «frame» tab). `nm/state|set|card`,
  history in `name_log`; /api/score keeps the name once `nm_set`. NAME_BAD blocks admin/support/official-looking names.
- Leaderboards (`top`, growth/today) list registered players with wealth > 0 only (`ACC_ONLY` in src/api.js).
- Google sign-in shows only when the panel has a Google OAuth client id (settings 'google_client_id').

## Player report
- Panel player drawer «📄 تقرير اللاعب» → `admin/x/preport` (account, contact, play days, payments, gems by reason, social, safety, names, features); printable.

## Candles (cndl1)
- `cndl(f,t,span,N,W,H,pad,samp)` in index.html draws OHLC candles from `priceAt`; used by the stock rows, the index chart `#ixG` and the
  stock window `#adG`, with the legend `cndLeg`. The radar «اشتري» opens that market and the first stock's window.

## Money pace (eco1)
- `ecoK()` in index.html multiplies `allMult()` (so every income: projects, companies, mega, offline, taps): 1 until the player's best
  wealth `S.best` reaches `eco.from`, then down log-linearly to `eco.min` at `from × 10^span`. Live setting `eco` (default
  {from 1e8, min 0.3, span 4}), returned by `/api/live`, set in the panel's live section card «⚖️ سرعة الفلوس» (min 1 = full income).
  Sim (bot with the real formulas, active player): 1 h 180M, 1 day ~1.2T, 7 days ~400T (was 160,000T before the taper).

## Official papers and visits (lic1)
- `LGD` in index.html: papers the player needs (trade register always, municipality 3+ projects, tax from 1M best, insurance 5+ projects or
  staff, civil defence 6+ projects), each valid `h` hours, renewal = `rMoney(c)`. `S.lic` = {key: until}; old saves get 24 h of grace.
  Card `#lgC` at the top of «المشاريع» (`lgDraw`, renew one / renew all). Toast when one runs out (`S.lexp`).
- `insTick` (wrapped) now fires every ~40–65 min (×1.25 clean record, ×0.6 bad), half of them a paper visit (`lgVisit`): valid → record +5 and
  income +3% 20 min; expired → pay fine (4 h income, ×1.5 when record < 45) + renew / appeal (lawyer) / 30-min grace (`S.lgGr`, doubled fine
  if not renewed; record ≥ 45 only); closing = refused (×1.5). Record < 25 + expired → economic court (lawyer or settle; absent = 10 h fine,
  income ×0.6 for 1 h). The record is the same `S.cmp` as the older inspections.

## Quick trade row (qk2)
- `qkT()` labels; rows `.qk.q5` switch with what is held (`qkHold`, qk3): nothing held = buy 25% / 50% / all; held = sell 25% / 50% / all + buy all; in stocks (`data-pb`, `data-sh`, `data-sa`),
  real estate (`data-lf`, `data-lsh`, `data-lsa`) and IPOs (`data-ipf`, `data-ish`, `data-ips`). The stock window `#adQk` clicks the
  matching row buttons (`adQkSrc`). Note: the 'eco1' news entry was removed on purpose (owner's choice); don't add one for the money pace.

## Anti-cheat and the money pace
- score() in src/api.js scales the natural growth allowance (`acNatural`) by `0.5 + 0.5 × ecoK(live eco, recorded wealth)`, so it follows
  the money pace halfway (stock gains are not slowed). The burst budget (AC_MAX) is unchanged.

## Sign-up funnel
- `nOnce(k)` (index.html) logs a first-session step once per device: n_auth (sign-up box shown), n_autyp (started typing), n_acct
  (sign-up done; flushed at once). `auth_err` counts failed tries. The panel's «nw» funnel shows the three steps.

## Limit orders (lim1)
- Stock window `#adLo`: «🎯 أمر عند سعر» → buy or sell, target price (±% chips), amount (25/50/100% of cash or of the shares). `S.lo` =
  [{i, s:'b'|'s', p, f, d: 1 when waiting for a rise / -1 for a fall, t: placed, k: checked up to}], max LO_MAX (6), LO_DAYS (7) days.
  Not for live/fant markets. `loCheck` (every 5 s, on return) scans `priceAt` minute by minute from `k` and fills at the target price
  (`loFill`; fails with a toast if cash/shares are gone). `ntNext` is wrapped: `loNext` = the next crossing within 3 days → push/when
  kind 'lim' (src/push.js text 'lim', opens `/?go=mkt`). Events lim_set / lim_fill.

## Papers: VIP auto-renew + reminder (lgvip1)
- `lgAutoRun` (every 5 s and on load): while `vipOn()` and `S.lgAuto !== 0`, papers with < 30 min left are renewed (`lgRenew` silent);
  no cash → one toast per paper per expiry (`S.lgAF`). Button `.lgau` at the end of `#lgC` (VIP: on/off; not VIP: opens `vipHub()`).
  VIP hub perk line. `ntNext` wrapped: 30 min before the first needed paper runs out → push/when kind 'lic' (opens `/?go=biz`), not when auto-renew is on.

## Forgot password by email code (pwmail1, src/pwmail.js)
- Player mail goes through Resend (send_email only reaches verified addresses). Settings 'mail_api' {key, from} (secret: left out of
  backups, never returned), panel «nt» card «🔑 نسيت كلمة السر» (`admin/x/pwm`, `pwm/set {apiKey, from, clear}`, `pwm/test {to}`).
  The sender domain must be verified in Resend. `auth/config` returns `pwmail`; the game's «نسيت كلمة السر؟» opens `pwmDlg` when on,
  else Support as before. `auth/forgot {login, lang}` (always ok, never says whether the account exists; 3 codes/h per account, MAIL_DAY
  300/day total), `auth/reset {login, code, password}` (table pw_codes, hashed, 15 min, 5 tries; signs out every device, returns a session).
  Local tests: TR_FAKE without a key = fake send, the answer carries `dev_code`. Live since 2026-12-17 (UPD 'pwm1'); Resend domain
  wealth-empires.com verified (DNS: resend._domainkey, rsend/send CNAMEs, _dmarc p=none). Keep Resend «receiving» off (Email Routing owns the MX).

## Wealth spread (panel «pl»)
- Card «📊 الثروة متوزعة إزاي» (`admin/x/wdist {act}`, src/growth.js `wdistAdmin`): registered players by powers of ten of best wealth,
  median, richest, share held by the top 1% / 10%.

## Investment deals (dv1)
- Card `#dvC` in «المشاريع» after the papers card (shown from 10K best wealth). Tiers `DVR` (s safe / a bold / b daring: odds range,
  expected value `ev`, stake = `rMoney(h)`, minutes). 3 offers per tier per 30-min window (`dvOffers`, cached per window so prices do
  not move), each usable once (`S.dvU`). Tools: study (+12% odds, 25% of stake), insurance (half the stake back on a loss, 30%),
  partner (+10% odds, takes 40% of the profit). Running deals `S.dv` (max DV_MAX 3; roll `r` fixed at start). `dvTick` updates only
  timers each second (no full redraw: buttons must stay clickable). Push kind 'dl' via `ntNext` (opens `/?go=biz`). Events dv_*.

## Gift card (gfb1)
- A gift in the inbox (`socInbox`) also shows `#gfB` on top of Home (`gfShow`): sender, message, «رد الجميل» → their profile
  (src/social.js now sends `fid` with the gift). Events gift_card / gift_back.

## More uses for gems (gems1)
- Skips: `gem/skip {what, min}` (src/extra.js) charges `skipCost`: ch (chest) 1 💎 per 12 min left, con (contract) per 10 min, dv (deal)
  per 8 min (max 24 h counted), fixed en (tap energy refill) 5, dvr (new deal offers) 3; gemlog 'skip:<what>', 402 'no_gems'.
  Client `gemSkip` / `gsAsk` (#gsDlg, «هات جواهر» → shop when short), costs `gskCost` (same table: GSK/GSF).
- Gems-only perks `PERKS` (gem/buy kind 'perk', kept in skins, claims 'perk:<k>'): perk_ch4 150 (4th chest slot, `chMaxN()`),
  perk_dv4 120 (4th deal, `dvMax()`), perk_chf 200 (chests 25% faster), perk_lo12 60 (12 limit orders, `loMax()`). `perkOn(k)` in the game.
  Card `#gpkC` (`gpkDraw`) after the gem packs in the shop; tap dialog has «⚡ املأ طاقة الضغط».
- Chest, contract and deal cards are redrawn often: their buttons use pointerdown delegation on #chests, #cmg, #dvC.

## Shields, golden manager, city decor (gems2)
- Streak shield: column `daily.shield` (max SHIELD_MAX 2, SHIELD_GEMS 20 each, `daily/shield`, gemlog 'streak shield'). On claim,
  `shieldNeed` covers 1..shield missed days by itself (streak goes on, shields used = days missed); the gem rescue is offered only
  when no shield covers it. dailyState returns shield/shieldMax/shieldCost/shieldUse, claim returns `shielded`. Client `shDraw` (`.shd`).
- Golden manager = perk `perk_mgr` (250 💎): `mgrBiz` is replaced at the end of index.html; with the perk it works without the cash
  hire, spends up to 50% of cash, 16 buys a tick, and buys the UPS upgrades first. Button `#mgGold` in the manager card.
- City decor `DECOR` (src/extra.js and index.html, gem/buy kind 'decor', kept in skins, claims 'decor:<k>'): drawn by `decSvg` on top of
  `drawCity` (own city, own profile; others' from `ex/city` → `dec`). Dialog `#dcDlg` from the «🎨 زيّن» button `#dcBtn` on the city,
  also listed in the shop's gem-only card. `gsAsk` re-appends its modal so it opens above other dialogs.

## Deal of the week, away hours, gems lawyer (gems3)
- `weekDeal(now)` (src/extra.js): one key of PERKS + DECOR, DEAL_PCT (30) % off, changes Monday 00:00 UTC (cycles through all 12);
  gem/buy charges `dealCost`; ex/me returns `deal {k, pct, ends}`. Client `gPrice/gBtn/gDealHtml`: card `.gdl` on top of the gem-only
  card (and of the decor window when the deal is a decoration). Events deal_show / deal_go. New prices must go through `gPrice`.
- Perk `perk_off` (180 💎): `mgrOffH` +6 h of away earnings.
- Economic court (`lgVisit` court case): `#decC` = «💎 محامي النجوم» → `gem/skip {what:'law'}` (15 💎, SKIP_FIX.law): case dropped,
  record +3. Closing the gems window brings the court back.

## Alliance flag (clan1) and decoration gifts (decg1)
- `FLAGS` (src/extra.js, gems each flag needs): columns clans.flag (shown), clans.flags (open, JSON), clans.fpool (JSON gems per flag so far),
  clan_members.fgems. `clan/flag/give {k, n}` (any member, 1..FLAG_GIVE_MAX, capped at what is left; optimistic update on fpool/flags, 'busy'
  + refund on a clash; gemlog 'clan flag <k>'; the first flag opened is raised by itself), `clan/flag/set {k}` (leader; '' = take down).
  clan/mine returns `fl`, members `fgems`; clan/list and ex/city return `flag`. Client: card `#cfC` (`cfDraw`) in «تحالفي», CSS `.cfl .cfl-<k>`
  on the alliance name (my alliance header, board rows, profile tag). `CLM` = last clan/mine answer (xApi wrapper).
- `gem/gift {to, key}`: a decoration for a friend (friends st 'f'), price with the weekly deal, not if they have it; adds it to their skins
  (claims 'decor:<k>'), inbox kind 'decorg' (client `exInbox` wrapper: toast + redraw) and push 'decg'. Button `#pfDecG` on a friend's
  profile → `#dgDlg`.

## adsense2 (guide rewrite for AdSense "low value content")
- public/guide/*.html and public/guide/en/*.html are GENERATED by a scratchpad script (gen.py + ar.py + en.py, kept outside the repo). Edit them in place, or regenerate them and keep the same look.
- Pages: index, start, invest, markets, alliances, contests, gems-vip, learn (money lessons, "not financial advice"), faq (FAQPage JSON-LD), about, contact.
- The game page has a visible crawlable footer #siteF (game description + guide/about/contact/privacy/terms links; sfLang() turns it into English and points it at /guide/en/), and links #auLk under the sign-up form.
- src/og.js also sets <title> and html lang for the link's language. robots.txt disallows /admin.html.
- Keep guide facts matching the game. Never mention anti-cheat or the watchdog.

## Daily quiz (qz1), mentors (mnt1), landmarks album (alb1)
- src/learn.js (`learnSetup`, `learnRoute`, POST quiz/* and mnt/*, before extraRoute in api.js). Quiz: QZ bank [ar q, ar opts, en q, en opts,
  right, why ar, why en, guide page]; question of the day = QZ[(day*17) % n] (day = UTC+4); table quiz (player, d, pick, streak, best, ok_n);
  right = QZ_GEMS 3 💎, every QZ_STREAK 7th right day in a row +QZ_BONUS 10 (gemlog 'quiz <day>'). The right index is only sent after answering.
  Keep QZ length coprime with 17. Facts in questions must match the game and the guide.
- Mentors: players.mnt_on; table mentees (mentee PK, mentor). Mentor = MNT_MIN_W 1e9 wealth + MNT_MIN_AGE 7 days, max MNT_MAX 5 picks per 30 days.
  New player can pick in the first MENTEE_AGE 3 days while under 1M. Pick = friends at once + push ev_mnt. MNT_STEPS [wealth, mentee 💎,
  mentor 💎, play days (`seen`)]; each side claims its own (claims 'mnt:<mentee>:<step>:<m|s>', gemlog 'mentor'). acct/delete clears both tables.
- Client (end of index.html, LRN() texts): Home cards #qzC/#mnC/#alC after #advC; dialogs #qzDlg/#mnDlg/#alDlg; updGo 'qz'/'mnt'/'alb'.
- Album is client-side `S.alb` {c:{'set.i':1}, dup, daily counters} (kept by influence reset and admin reset). ALB = 4 fictional sets × 6
  (0-2 common, 3-4 rare, 5 legendary, weights AL_W). Drops: applyReward wrapper (50%, max 6/day), each deal won (S.st.dvW), right quiz answer,
  every 15 min of visible play (max 8/day). Spares swap for a missing card (AL_SWAP 3/5/8). Full set = +AL_SET 3% income, all = +AL_ALL 8%:
  applied by wrapping `ecoK` (so it reaches all income).

## Predictions (prd1), rush hour (rush1), weekend event (glb1)
- src/events.js (`eventsSetup`, `eventsRoute` for POST prd/* and glb/*, after learnRoute in api.js; `glbCron` in worker.js). Day = UTC+4.
- Predictions: the same 3 stocks for everyone each day (`prStocks(day)` in index.html, from the gulf/egypt/west/world markets). `prd/set {picks:[[id, 1|-1, price]]}`
  once a day (table prd); the game judges the result itself from `priceAt` 24 h after the pick (prices are made on the device), `prd/claim {d, n}`
  after 23 h+ on the server: n right = n 💎, all 3 = +2 (gemlog 'predict <day>'). Max 5 💎 a day, so a faked n is cheap. Card #prC, dialog #prDlg.
- Rush hour: client only. `S.rush {d, n, best}`, RU_N 2 plays a day, RU_S 30 s; pays `rMoney(min(served,60)/60)` (up to 1 h of income), album card at 20+.
  Card #ruC, dialog #ruDlg. No gems (nothing the server can check).
- Weekend event: Friday 00:00 → Sunday 24:00 UTC+4 (`glbWeek`). Table glb (fri, goal = max(GLB_FLOOR 300, active players × GLB_PER 6 / 10 ×10),
  theme from GLB_THEMES), glb_p (bricks, per-day count). `glb/give {n 1..5}` (GLB_DAY 20 a day; the game takes 15 min of income per brick),
  stages GLB_STAGES [25%→3 💎, 50→5, 75→7, 100→10] paid to players with GLB_MIN 5+ bricks (claims 'glb:<fri>:<i>', gemlog 'weekend <fri>'),
  collectable until GLB_CLAIM_DAYS 2 days after. `glbCron`: one pushAll on Friday from 09:00 (settings 'glb_pn'). Card #glC (shown while on or
  prizes are waiting), dialog #glDlg with the top 10. acct/delete clears prd and glb_p. updGo 'prd' / 'rush' / 'glb'.
- CSS: don't use the class names `up`/`dn`/`ok` on their own in new UI (taken); these use prU/prD.

## City weather (wx1) and story of the week (sty1)
- Weather is client-side (end of index.html): `wxOf(day)` = one weather a day per region (C().r; seeded, weights WX_W), `WX[k].fx` = {slot index: %}
  (slot index is the same kind of project in every region; slot 12, Mars, never changes). Applied by wrapping `incF` for k < 13, so it reaches
  project income only. Chip `#wxB` on the city (top corner opposite «🎨 زيّن»), overlay `#wxL` (rain/dust/wind streaks, none with reduced motion),
  Home card #wxC and dialog (today + tomorrow). updGo 'wx'.
- Story of the week: `STY` (4 fictional stories × 5 chapters [ar, en, task, n]), story = week % 4, week starts Monday (UTC+4), chapter i opens
  on weekday i (Mon..Fri), late players catch up. `S.sty {w, n, b}`: b = task snapshot (own = projects bought, earn = S.life gain of rMoney(n h),
  stk = stocksCost() goes up, rush = a rush-hour play). Chapters pay rMoney(.5) (last rMoney(1)); last chapter calls `sty/claim {w}` (src/events.js,
  from Friday, claims 'sty:<w>', STY_GEMS 10 💎, gemlog 'story <w>') + album card. Card #syC, dialog #syDlg; texts `SYT()` (STT was taken). updGo 'sty'.

## Charity (chr1) and brand (brd1) — src/civic.js
- `civicSetup` (table charity (player, k, n); columns players.chr_b/chr_d/chr_dn, brd_n/brd_l/brd_c/brd_x), `civicRoute` (POST chr/*, brd/*, after
  eventsRoute in api.js), `civicPublic(db, id)` = {chr: built kinds, brand} added to /api/profile and ex/city.
- Charity: CHR_KINDS school/hosp/well/park/lib; `chr/give {k}` counts one gift (CHR_DAY 3 a day across causes; the game takes rMoney(1) cash);
  CHR_STEP 5 gifts = built. Built kinds are kept in `S.chrB` and give +1% income each through an `ecoK` wrapper; titles by count (chrTitle).
  Card #chC, dialog #chDlg (rows `.chrw`/`.chbx`: `.chr` and `.chb` were already taken).
- Brand: `brd/set {n, l, c}`: name 2–20 letters/digits (`brandProblem`: NAME_BAD from names.js, no links, no 5+ digit runs), unique (case-
  insensitive), logo from BRD_LOGOS, colour from BRD_COLORS. First one free; a new name later costs BRD_GEMS 50 (gemlog 'brand name'); logo/colour
  changes are free. Kept in `S.brand`. Card #bdC, dialog #bdDlg.
- City: `cvSvg(chr, brand)` added by a drawCity wrapper (own city from S, a profile's city from PX): charity emojis on the ground, brand sign at
  the top centre. Profile line `#pfCv` (brand chip + charity title) after #pfTier. updGo 'chr' / 'brd'. acct/delete clears charity.

## Export lines (exp1)
- Client only (end of index.html): card `#exC` in «المشاريع» after the deals card (opens at EX_MIN 50K best wealth), dialog `#exDlg`.
  Destinations EXD (6 real countries, distance 1–3), modes EXM (sea 90 min × distance, ×1.45, 14% risk; air 25 min, ×1.2, 5%), sizes EXZ
  (rMoney 0.5/2/6 h; large from EX_BIG 1M). Demand `exDem(k, day)` ×0.85–1.2 a day, one hot market ×1.35 (seeded with wxRnd).
  `exShip` fixes the outcome when shipped (ok / hot +20% / storm −35%, sea only / customs late +50% time, −5%), `S.ex` = running
  (max exMax(): 2, +1 VIP), `exGet` pays on arrival (+ album card 25%, S.st.exN). Push kind 'ex' through `ntNext` (src/push.js EV, opens /?go=exp).

## Today board (tdb1), mayor election (myr1), brand branches (frn1)
- Today board: `#tdB` after #advC on Home; the daily cards (`TD_IDS`: wx, sy, my, qz, pr, ru, gl, ch, fn, mn, al, bd) are moved into `#tdL`.
  Closed (default; open state in localStorage 'empire-td'): a strip of the visible cards' icons, red dot = the card's `.ppd` dot shows (to do),
  ✓ = it has a dot that is hidden (done); tapping an icon clicks the card. A MutationObserver on #tdL redraws it. New daily cards: add their id
  to TD_IDS and give them a `.ppd` dot. updGo 'td'.
- Mayor (src/city.js `citySetup`/`cityRoute`, after civicRoute): country = currency, week = Monday-based UTC+4 (`weekOf`). Candidates = MYR_CANDS (5)
  richest registered players of the currency, fixed by the week's first request (table myr_c). `myr/vote {c}` once a week (myr_v, not self,
  +MYR_VOTE_GEMS 2 💎, gemlog 'mayor vote'). Winner of week w-1 (needs ≥ 1 vote) = mayor of week w (`mayorOf`, table myr_m, push ev_myr);
  `myr/perk {k}` once (MYR_PERKS, +MYR_GEMS 10 💎). Perks are applied on the device from `S.myrP` (incF wrapper: MYK slots; 'exp' = +15% of export profit
  via an exPlan wrapper). Card #myC, dialog #myDlg; profile chip `.pfmy` (`mayor` in civicPublic). updGo 'myr'.
- Branches: table frn (owner, host, st p/a). `frn/ask {to}` (needs a brand and a friend; FRN_MAX 3 each way; push ev_frnq), `frn/ok|no {from}`
  (push ev_frna), `frn/del {with}` (either side; not `id`: that is the player's own id). Income: `S.frn {o, h}` → ecoK +2% per branch each way.
  Hosted branch signs drawn on the city (`fnSvg`; others' from `frn` in civicPublic). Card #fnC, dialog #fnDlg, profile button #pfFrn.
  acct/delete clears myr_v and frn.

## Supplier haggle (hg1), press interview (iv1), business league (fb1), brand on boards (brd2)
- All three daily cards live in the Today board (TD_IDS after prC: fbC, ivC, hgC).
- Haggle (client): `S.hg` {d, st new|talk|deal|walk|gone, sup, p0, p, pt patience, r round, u = deal end}. Price ≈ 70% of the saving
  (`hgSave` = running costs × HG_CUT 20% × HG_H 12 h). Counter −10/25/40%: accepted with chance pt − a×1.5, else patience drops and he
  counters (or leaves under 0.15). A deal wraps `slotCost` (project running costs ×0.8). Shown from 20K best wealth when there are running costs.
- Interview (client): `S.iv` {d, q (3 of IVQ), o (shuffled answers), a (points 2/1/0), res}. 6 pts → addMod('inc',1.10,360), 4–5 → 1.06, 2–3 → 1.03,
  0–1 → nothing. From 100K best wealth. Fictional reporters IVR.
- League (src/city.js `spn/*`, table spn (w, player, t, d)): 8 fictional teams (names/colours only on the client, `FBT`), round robin
  (`spnPair`, circle method) one round a day Mon..Sun at 20:00 UTC+4 (`spnKick`), goals seeded by week (`spnRounds`, Poisson-like), table `spnTable`.
  `spn/set {t}` once a week; d = first round that counts (today's if before kick-off). `spn/claim` = SPN_GEMS 8 💎 if last week's sponsored team
  is champion and d ≤ SPN_LATE 2 (claims 'spn:<w>', gemlog 'league'). Cash on the device: sponsor rMoney(1), win rMoney(.5), draw rMoney(.15),
  `S.fb {w, got: rounds paid}`. acct/delete clears spn.
- Brand on boards: /api/top (both queries) returns `bl`/`bc`, ipo/list returns `bn`/`bl`/`bc`; `exLbDecor` wrapper adds `.lbbr`, `ipoRender` wrapper
  puts the logo on the company card.

## Today board reminder (tdpn1)
- `ntNext` wrapper (end of index.html): when the game goes to the background and daily cards in `TD_DAILY` still show their red dot (`tdLeft()`),
  the next event becomes 20:30 phone time today (if ≥ 30 min away and earlier than any other event), kind `td<n>` (n = 1..9 tasks left).
  src/push.js accepts `/^td[1-9]$/` in push/when and sends text `td` with {n}, opening `/?go=td` (Home, board open). Opening the game clears it.

## Economy cap (eco2), duels (du1), year in review (yr1)
- Permanent income extras (album `alBonus`, charity `S.chrB`, branches `fnPct`) multiply to at most +EX_CAP 25% together: the last `ecoK`
  wrapper divides out `exRaw()` and multiplies `exCapped()` (max was ×1.41). Temporary ones (weather ±, mayor perk, interview mod, haggle) are not capped.
  New permanent income bonuses must be added to `exRaw()`, not as their own ecoK wrapper.
- Duels (src/city.js `duel/*`, table duel): `duel/ask {to}` (account, friends only, DU_MAX 3 open, one open per pair, push ev_duq), `duel/ok {d}` (only b,
  within 24 h; a0/b0 = players.wealth at accept, ends +DU_MS 24 h, push ev_dua), `duel/no {d}` (either side while pending). `duelSettle` (on every duel call
  of either player) freezes a1/b1, winner = bigger a1/a0 vs b1/b0; DU_GEMS 5 💎 once a day per winner (claims 'duelday:<day>', gemlog 'duel <id>'),
  push ev_duw / ev_dul / ev_dud. `duelWins` (7 days) → `duw` in civicPublic → profile chip. Client: card #duC in the Today board (not daily),
  dialog #duDlg, profile button #pfDu, `S.duSeen` = finished duels already seen. updGo 'duel'. acct/delete clears duel.
- Year in review: `yr/state` (days in `seen` this year, wealth rank / % of registered, mayor votes, league weeks, duels won, friends). Card #yrC above
  the Today board from 20 Dec to 15 Jan (phone date); `yrDraw` makes a 1080×1920 story image (stats from S + yr/state, short invite link), share
  with files or download. Seen = localStorage 'empire-yr'. updGo 'yr'.
- `yrCron` (worker cron, src/city.js): one pushAll on 28 Dec from 18:00 UTC+4 (until the 31st if missed), settings 'yr_pn' = year, opens /?go=yr.
  `pushAll(db, ar, en, go)` now takes an optional go (stored as `g`, sent as url /?go=<g>).

## Feature health (fuse1)
- Panel «st» card «🧩 المميزات شغالة ولا لا؟» (`admin/x/fuse`, src/stats.js `fuseAdmin`): for each entry of `FUSE` [key, name, open keys, use keys]
  (keys ending in `_` are prefixes of evLog keys), players who opened / used it in the last 7 days (feat, UTC days), uses, players the 7 days before,
  and the share of its users seen on 3+ of the last 7 days (`seen`) against every active player. New features: add a FUSE row and log
  `<k>_open` plus a real "used it" event. The quiz now logs `qz_ans`.

## Loading screen (boot1)
- `#boot` right after `<body>` (CSS at the top of the main <style>): logo, name and rotating tips in the link's / saved language (small inline script;
  `S.lang` read from the save with a regex), a CSS progress bar. The main script's very last statement fades it out; a 30 s timer removes it if
  the script never gets there. pointer-events: none. Keep it light: animations there cost load time on weak phones (only the bar moves).
- Measured (local, Chrome throttling): page = 390 KB gzip; slow 3G + 6× CPU ≈ 9.4 s download + ~1.5 s script. Minifying would save only ~5%.
  Moving the late feature blocks to a lazy file was not done: offline earnings at start need their income bonuses (album, charity, weather…).

## Events calendar (cal1)
- Client (end of index.html): `calList(now)` builds the coming times from the game clock (UTC+4 days, shown in the phone's time):
  fb league kick-off 20:00 (remind −15 min), glb weekend start Fri 00:00 (remind Fri 10:00), glbx weekend end Mon 00:00 (remind Sun 20:00),
  myr mayor result Mon 00:00 (remind Sun 20:30, last chance to vote), cup tap cup / country cup / alliance war end Mon 00:00 UTC (remind Sun 21:00 UAE),
  rc invite contest month end (when < 8 days; remind 20:00 the last day). Card `#calC` after the Today board, dialog `#calDlg`, updGo 'cal'.
  New timed events: add a row to calList, a key to CAL_K (src/cal.js) and texts ev_cal_<k> + go in src/push.js.
- «فكّرني» needs an account and notification permission (asks for it), then `cal/set {k, at, on}` (at = reminder time; table cal_rem, max 20).
  `calCron` (from pushCron every minute) turns due reminders into push events `cal_<k>` (held at night like every event; > 2 h late = dropped).
  acct/delete clears cal_rem. Feature health row 'cal' (cal_open / cal_on).

## First 7 days journey (nj1, src/journey.js)
- `nj/state` / `nj/claim {n}`: open for NJ_AGE (30) days after the player row was made, steps in order, one step a UAE day, step n needs n play
  days (`seen`), account needed. Gems NJ_GEMS 3/4/5/6/8/10/15 (claims 'nj:<n>', gemlog 'journey <n>'); step 7 also adds the decoration
  'dec_park' (skins + claims 'decor:dec_park'). Answer field `bal` = gem balance (`gems` is the prize list).
- Client (end of index.html): card `#njC` above the Today board, dialog `#njDlg`, updGo 'nj'. Tasks are checked on the device from today's
  counters (`S.daily` biz/ups/stock/sec via dq) and events of the day (`S.njE`, filled by an evLog wrapper: qz_ans, prd_set, fb_pick, glb_give,
  dv_start_*, exp_ship_*); alliance = clanC / S.st.clan. `NJ_GO` = where «وريني» goes. Events nj_open, nj_1..nj_7 (panel feature health
  row + the per-day line in the «🧩» card). No UPD_CODE entry on purpose: only new players can use it.

## Habit-hour reminders (hab1, src/push.js)
- push_subs.hb = 24 counts of the UTC hours the device was open (push/when adds one per hour, `hb_k` = last hour counted, halved past 120).
  `hbHour` = busiest hour (with its neighbours) when it has ≥ HB_MIN 4. The away series' daily and come-back steps (index ≥ 3: day/day1/
  back/back2) wait for that hour, at most HB_WAIT 20 h past their normal time; quiet hours still apply. Sent ones carry `h: 1`, counted as
  ps_remh / po_remh (sent / opened) and shown against plain ps_rem / po_rem in the panel's «🧩» card.

## Weekly alliance boss (cboss1, src/cboss.js)
- Alliances of CB_MIN (2)+ members. Week = Monday 00:00 UTC (`weekOf` from extra.js); boss b = w % 6 (names/emoji only on the client, `CBN`).
  Table cboss (clan, w, st 0..3, hp, max, act, at): stage HP = active members (seen in 3 days, 2..30) × CB_STAGE [4, 6, 8] × 10, set when the stage starts.
  cboss_h (clan, w, player, hits, dmg, d UAE day, dh hits that day): CB_HITS_DAY 3 a day, damage 8–12 rolled on the server, 12% critical ×2.5.
- `boss/state`, `boss/hit` (the hit is taken first with a guarded UPDATE, given back with 'busy' if the stage just fell). A stage that falls pays
  CB_GEMS [5, 8, 12] to members with CB_PAY_MIN 3+ hits this week who joined over a day before (claims 'cboss:<w>:<stage>', gemlog 'alliance boss <w>'),
  push ev_cbk to the others (opens /?go=clan). The hitter gets `paid`/`bal` in the answer; the hit's own damage is `hit` (`dmg` = the week's total).
- Client: panel `#cbP` in «تحالفي» after the war card (`cbDraw` from the clan view), Today board card `#cbC` (dot while hits are left), updGo 'boss'.
  Each hit costs `rMoney(.2)` cash on the device. Events cb_open / cb_hit (feature health row 'cb'). Calendar 'cup' line mentions it. acct/delete clears cboss_h.

## Album swaps with friends (albtr1, src/albtr.js)
- The album stays on the device; `alb/sync {have, dup}` keeps a snapshot in table alb_s (sent 4.5 s after load and 5 s after any new card, via an
  alGive wrapper). A swap = one card each way, same rarity tier, friends only: the asker gives a card they own that the friend lacks and gets one the
  friend owns that they lack; each side pays one spare (`S.alb.dup`). No gems move.
- Table alb_tr (id, a asker, b, give, want, st p/a/x, got). `alb/ask {to, give, want}` (checks both snapshots; AT_OPEN 3 open, one open per pair,
  AT_DAY 5 a day; takes the asker's spare on the device = escrow; push ev_albq), `alb/ok {t}` (receiver; the device takes its spare and adds `give`;
  push ev_alba), `alb/no {t}` (decline or cancel), pending > AT_TTL 48 h = declined. `alb/got {t}`: the asker's device applies the result once
  (card on 'a', spare back on 'x'; `applied` only the first time). The offer number goes in `t`: `id` is the player's own id.
- Client (end of index.html, texts `ATT()`): section `.atb` in the album window (incoming/outgoing offers, «بدّل مع صاحب» → `#atDlg` friend pick →
  card picker), profile button `#pfAlb` on a friend's page, red dot `#alDot` on the album card for incoming offers. The #alC click listener calls
  the original alOpen, so `atAfter` is also bound to it. Events albt_open/albt_ask/albt_ok/albt_cancel (feature health row 'at'). acct/delete clears both tables.

## Logo (logo1, logo2)
- The emblem = the owner's crown-of-rising-bars logo (5 pointed bars, centre tallest, base bar with a diamond and two dots) raised on a thick
  3D gold coin (edge, bevel rim, recessed field, gloss, sparkles). Full lockup: emblem + «WEALTH EMPIRE» in Cinzel 900 + gold line with a
  diamond + «إمبراطورية الثروة» in Reem Kufi 700, gold gradient letters with a dark-gold extrude (brand-square.jpg 1080², brand-wide.jpg 1600×600).
  Sources and the render script are kept outside the repo.
- Files: public/logo.svg (transparent, ids prefixed `wl`, ratio ~0.97), icon-192/512.png (navy background), icon-maskable.png (art at 80%),
  apple-touch-icon.png (180), favicon-32.png (zoomed on the coin), badge-96.png (white crown silhouette for Android notifications),
  og-ar/en.jpg (link covers, `?v=3` in src/og.js so social sites fetch them again).
- manifest icons carry `?v=3` (a new URL makes installed Android apps pick up the new icon); sw.js cache 'empire-v3'. iPhone keeps the old
  icon until the player removes the app from the Home Screen and adds it again. Next change: bump both `v=` and the sw cache name.
- In the game: loading screen (`.bt-l`), sign-up box, header `.brand` (hidden in the compact layout), a faint watermark on the wealth card
  (`.bkwm`, z-index −1 inside `.bank{isolation:isolate}`), story intro (#lg / #lg2), guide page headers. The promo videos (story*.mp4,
  public/creators/*.mp4) were recorded again with the new logo on 2026-12-23 (scratchpad scripts render2*.js, prender.js, ad/endrec.js + build.py).

## Google sign-in (gg1)
- Client ID in settings 'google_client_id' (panel «الإعدادات» → «🔐 دخول جوجل», or the GOOGLE_CLIENT_ID env); it is public (sent to browsers),
  the client secret is not used. Live since 2026-12-23. `auth/google` (src/account.js): known Google id → log in; else a Google-verified e-mail that
  an account without Google already uses → log in to that account and link Google (only when the device has no account of its own); else link to
  the device's player or make a new account (the game then asks for the game name, `nmSet` false).
- The button `#gBtn` sits under the sign-up/login tabs with the «أو» line after it (hidden together when there is no client id).
- Local tests: `.dev.vars` GOOGLE_CLIENT_ID=test….apps.googleusercontent.com + GOOGLE_CERTS=<local JWKS url>, tokens signed with a local RSA key.

## Online now box (onl1, src/online.js)
- Table onl (player PK, cc, at, since, hide). `onl/ping {hide}` every 60 s (cc = `request.cf.country`, `since` resets after 3 min away), `onl/list` =
  count, top countries, up to 40 others (name, flag, active VIP, friend state, `new` = joined < 5 min). Banned and hidden players are left out of the list
  (hidden still count). Client: strip `#onB` on Home (count + flags), dialog `#onDlg` (same-country count, «👋 صاحبه» → fr/add, hide box
  'empire-onhide'). No pop-ups. Plain "X joined" feed bars were dropped for it (fdText 'hi' without a rank). FUSE row 'onl'.

## Portfolio managers and accountants (fm1)
- Client only (end of index.html). Managers `FMR` (odds p, leverage, fee % of net gain, hire cost in hours of income, unlock best wealth, VIP tier, markets).
  `fmRun` trades each FM_W (20 min) window (up to FM_MAX_BACK 72 while away) from `priceAt` moves (×lev×FM_K, ±15% cap, rare bad calls); seeded with
  `fmRnd`, so a window always gives the same result. Not always winning (sim: 7–22 losing days of 60). Stop-loss at −20% of the deposit. `S.fm.h`.
  Places `fmSlots()` and fee cut `fmFeeCut()` and deposit cap `fmCapMax()` grow with the VIP rank (`VRK`). Card `#fmC` in markets, dialogs #fmDlg/#fmADlg.
- Accountants `ACR` (cost cut, tax cut, salary % of income, mistake chance a day): `costSh`/`idleTax`/`opPct` wrapped; salary taken every second;
  `acDaily` = mistake fine or the firm's weekly refund. Card `#acC` at the top of taxes, dialog #acDlg. `S.ac`. FUSE rows 'fm', 'ac'.
- fm2: the first `fmRun` after load (≥ 3 trades while away) shows the result as `#offFm` in the away-earnings window, or one toast (`fmAway`).
- Guide pages markets (Portfolio managers) and gems-vip (5 tiers) describe these; keep them in step.

## VIP levels (vip3)
- Five tiers: bronze, silver, gold, royal, diamond (`VIP` in src/shop.js, `VIP_RANK`; admin.js VIPS; ai.js ADV_LIM; social.js VIP_GUARD). Diamond adds
  comfort (managers, fees, guard, chests), not much more income. The shop shows each tier with its ≈ $ price; a lower tier than the current one can't be bought.
  Tier lists/regexes in index.html must name all five.

## Google Play payments (gplay1, src/play.js)
- For the Android app (a TWA of wealth-empires.com on Google Play). Settings play_pkg, play_sha (assetlinks fingerprints), play_sa (service account JSON,
  secret: left out of backups, never returned). Panel «pay» card «▶️ الدفع بجوجل بلاي» (`admin/x`… shop.js admin routes `play/get|set|test`).
  `/.well-known/assetlinks.json` from the settings (src/worker.js). Play product ids = pack ids (p100 … p7000, starter).
- Game: `inPlay()` (Digital Goods API present, or opened from an android-app referrer); a pack tap goes to `playBuy` (getDetails → PaymentRequest
  'https://play.google.com/billing' → `shop/play {sku, pt}`; `pt` because `token` is the session token). Server checks the token with the Android
  Publisher API, credits once (payments id 'gp_'+hash, provider 'gplay', `credit()`), then consumes. On start, unconsumed purchases are sent again.
  Local tests: PLAY_BASE / PLAY_TOKEN_URL in .dev.vars point to a fake Google.

## Calm play (calm1)
- Windows the game opens by itself (a `.modal`/role=dialog shown more than CALM_USER 6 s after the player's last button press) wait in `calmQ`:
  none in the first 45 s, none while another window is open or within 2.5 s of a tap, CALM_GAP 150 s between two; dropped after 10 min.
  Exempt: CALM_EX ids (auth, setup, intro, name, call, court/decisions, tutorial…) and the crisis game. Toasts queue (max 3 waiting, repeats dropped).
  The welcome toast shows once a day. The currency/language screen is skipped on a first visit when the phone's time zone gave the currency.

## Debts and bankruptcy (bk1)
- Client only (end of index.html). `bill(v)` replaces the old `S.cash=Math.max(0,S.cash-v)` for fines, court, paper grace, regulator,
  decisions and accountant salary: what cash can't cover goes to `dbtAdd` → `S.dbt {v, t0, due (+DBT_H 24 h), why bill|loan, at, gr, ext, deal}`.
  A loan seizure that can't recover everything also becomes debt (was forgiven before). Not for idle tax or voluntary buys.
- `dbtTick` (1 s): interest DBT_I 1%/h, every coin of cash pays the debt. At `due`: one 2 h grace when it fell due while away, then
  `bkLiquidate` (lux, stocks, real estate, companies, like `seize`), and anything left = `bkDo`: projects × BK_KEEP 0.5, debt/loan wiped,
  credit ≤ −2, `S.bk {n, at, ban}` (no loans for BK_BAN 72 h), income ×1.5 for 2 h. Never touches gems, VIP, album, influence, achievements.
- UI: red card `#dbC` on top of Home, dialog `#bkdDlg` (sell assets, settle 70% once, +12 h once for +10%, ask a friend, declare now),
  result `#bkDlg` (both exempt from calm mode). netWorth is wrapped (− debt). Push kind 'dbt' 1 h before due. Events bk_* (FUSE row 'bk').

## League by country (fbl1)
- spn rows have `lg` (league). Server (src/city.js): local league = SPN_CC[IP country] or SPN_CUR[currency] or '' (the original made-up
  league, old rows); SPN_ELITE eu (1e11 wealth) and wd (1e14). Seeds of league '' are unchanged; other leagues add the id to the seed.
  spn/state|set take `lg`; one sponsored team a week in any league; answer adds lg, lgs, local, mineLg, mineT; prize uses last week's league.
- Client: teams = real city names + made-up mascots (FBC cities, FBM mascots, `fbTeam(lg, t)`), never real club names, nicknames or
  badges (trademarks). League names FBLN, tabs `.fblg` in #fbDlg (locked tabs show the wealth needed). New country: add it to SPN_CC,
  FBC and FBLN. Events fb_lg_<k>.

## Callers are original (call2)
- Phone callers (`CALLC` in index.html) must stay original: no real person's name, look-alike name, biography details (company story,
  age, catchphrases, famous quotes) or likeness, even with a letter changed. The g:1 group used to echo real billionaires; they now have
  their own businesses (robots, shipping, mobile games, hotels, charity, spices). New archetype callers: noga (ar) and skye (en) vloggers.
  Real influencers only through an official partnership with their written consent (creator codes), never as made-up callers.

## Cash with gems (gx1)
- Anything priced in cash can be paid with gems: `gem/cash {h, v}` (src/extra.js) sells h hours of income for gems from `gxPrices`
  (src/tap.js, default GX_DEF {1: 6, 4: 20, 12: 50, 24: 90}, settings 'gx_prices', panel «of» card «💵 كاش بالجواهر» = `admin/x/gx|gx/set`;
  `gem/cashq` also returns them), max GX_DAY 5 a day (gemlog 'cash:<h>', UAE day). The device sends v = rMoney(h); the server caps it at
  max(GX_FLOOR 2e6, wealth, nw) / 6 per hour (`gem/cashq` returns that `unit` and the buys left), counts it as a grant (anti-cheat) and raises
  gw_base / gd_base, open duels' a0/b0 and ny.base by v, so gem cash never moves anyone up a growth contest (cups, country cup, alliance war,
  today/week boards, duels, New Year). Don't add growth contests without the same adjustment.
- Client (end of index.html): pill `#gxBtn` under the cash on the wealth card, dialog `#gxDlg` (`gxOpen`, `gxBuy`, `GXT`). A "not enough
  cash" toast right after a button press (calmBtn < 2 s) opens it (max once per 45 s). Events gx_open / gx_buy_<h>, FUSE row 'gx'.

## Easy sign-up (su2)
- Data from the first week: 25 players saw the sign-up box, 1 typed in it. The account stays required (owner's choice), but the box asks only
  username + password (6+ characters everywhere now); email/phone is optional (only for a lost password); the game-name box is hidden: auth/register
  uses the username (or username + digits when taken, else «لاعب NNNN»), and the free rename stays for later. The Google button sits on top,
  above the sign-up/login tabs. A name error from an old saved name retries with no name. No UPD_CODE row (only new players see it).

## Small fixes from the device-error list
- `ac.resume()` / `ac.suspend()` always carry `.catch` (iPhone 'Failed to start the audio device'); the VIP shop skips tiers the page
  has no texts for (an old cached page met the new 5-tier config).

## Music without hum (mus2)
- Players heard a constant buzz: the calm style held a low sine (`hum`) under detuned sustained pads, and Eastern had a sawtooth `drone`.
  Now `hum` and `drone` are empty, and `pad()` is a rolled `piano()` chord (sine partials that fade by themselves, nothing held or detuned).
  Never add a held oscillator to the music again; every voice must decay.
- The calm style is a playlist (`beatPlay`, `PLAY`): «Golden Hour» (`beatLofi`, 78 BPM, lo-fi piano + soft drums, 7 phrases) then the
  lounge song (`beatCalm`, 66 BPM), and round again. Hats go to musBus directly (musIn has a 2.6 kHz lowpass). Music bus level is .55.
- To listen without the game: render the music block in an OfflineAudioContext (scratch test mus.t.js pattern) to WAV.

## Recorded calm song (mus3)
- public/music/calm.mp3 (vidIQ Lyria, royalty-free, 143 s, 128 kbps, ends on a fade so the loop restarts cleanly) is the calm style.
  `mfGet/mfPlay/mfStop` (index.html, before `beat`) play it through a MediaElementSource into musBus (gain MF_V .36), so mute/volume
  work. beat() calls mfStop when musPlay leaves 'calm' (market moods, other styles) and resumes it where it paused on return.
  The first tap (`auFirst`) plays the element inside the gesture (iPhone). If it errors or play() is refused, `mfBad` and the synth
  playlist `beatPlay` takes over. sw.js does not cache .mp3 (range requests). Localhost `__mu.get()` shows mf / mfT / mfBad.

## One recorded song only (mus4) — supersedes mus2/mus3 above
- Owner's choice: /music/calm.mp3 is the game's only music, everywhere (markets included). The style picker (#auSty) is hidden, the
  market-mood music and all synthesized songs/voices (pad, piano, keys, bass, beatLofi/Calm/Arabic/Up/Down) are deleted; `beat()` just
  keeps the file playing. If the file can't play (mfBad) there is no music. Sound effects (sfx) are unchanged.
- To change the music: replace public/music/calm.mp3 (keep it ~2–3 min, 128 kbps, ending on a fade so the loop restarts cleanly).
- UPD 'mus2' was removed from UPD_CODE and from D1 (its text described styles that no longer exist); 'mus3' text was rewritten in both.

## Fast start (fs1)
- The 85 s story (introShow, /story.html) no longer opens on the first visit: in the week to 23 Dec, 88 of 116 new visitors never
  reached the sign-up box behind it. A first visit now goes straight to the sign-up box. The story is still linked on the share page
  (#stLink) and used in ads; introShow() is kept but not called. New event n_land (first visit, after 1.5 s) heads the funnel in the
  panel's new-players page: n_land → n_auth → n_autyp → n_acct.
- fs2: the currency/language screen (#setup) no longer opens on the first visit for anyone (it did outside Egypt/Gulf time zones):
  S.cur and S.lang are already guessed from the phone's time zone and language; the player changes them from settings (#openSetup).

## Operating efficiency (eff1)
- 🌱 button in the running-costs card (.cidx, cxDraw) opens #effDlg: four permanent lines, 5 levels each, kept in S.eff {s,a,m,h}.
  ☀️ solar −10%/lvl energy · 🤖 automation −8%/lvl wages · 🤝 supplier contracts −8%/lvl materials · 🏢 own HQ −10%/lvl rent & insurance.
- effCut(j) is applied inside costParts(), so projects, companies and world companies all pay less (cap 60% per part).
- Price = saving per second (opCostRate with/without the next level) × EFF_PB hours [4,6,9,13,18], min 5,000: always pays back.
- Events: eff_open, eff_buy_<k>. UPD row eff1.
- Cost shocks (strike/minw → automation, fuel → solar, short → supplier contracts) show effShock(k) under the event line in the costs card:
  how much the player's line already softens it, or which line would.
- The golden manager (perk_mgr) also buys the cheapest efficiency level: when it costs up to 15 minutes of income it pauses
  project buys and saves until cash is 1.25× the price (event eff_mgr). Note: the main script is one block, so window.fn
  overrides in Playwright tests do not reach game code; grant perks through the server instead (gem/buy).
- Achievements effA (first level, 2 💎), effM (a line at 5, 5 💎), effX (all four at 5, 12 💎); gems in ACH of src/extra.js.
- The away summary (#offTip) starts with what efficiency saved during the absence: effTotal() × away seconds (EFT().away).

## Haptics (hap1)
- `hap(k)` runs at the top of `sfx(k)`: navigator.vibrate on tap/click (6 ms, max one per 70 ms), buy, cash, level, err.
  Switch #auHap in the sound settings (AU.hap, default on), hidden where the phone has no vibrate (iPhone). UPD row hap1.

## Same game on every device (sync1)
- Bug fixed 2026-12-23: a device already logged in never read the cloud save; on load it pushed its own older copy over the one
  another device had saved (the owner lost laptop progress on the phone).
- Now: `save/put` takes `base` (the cloud `updated` this device last synced, localStorage 'empire-cloud-at') and answers 409 'newer'
  when another device saved since; `save/at` returns `updated` only. `cloudSync()` runs on load (authInit), when the tab comes back
  (max every 30 s; cheap save/at first) and after a 409: it keeps the game with more progress (`svProg` = max(S.life, S.best), both
  only grow) — loads the cloud one (reload + toast «☁️ اتحمّلت آخر نسخة…», event sync_pull) or pushes this one over it (sync_keep).
- Logout clears 'empire-cloud-at'; login (`adopt`) sets it. Tests: editing localStorage must happen off the game page
  (e.g. on /robots.txt), because the game's pagehide save() overwrites it.
- sync2: account box line #acSync (`sySh`, texts `SYNT()`; SYT was taken) = time since `cloudAt` + «احفظ دلوقتي» (#acSyB → save + cloudPush(true), event sync_btn). UPD row sync1.

## Quick start (qk1)
- Data 16–23 Dec: 31 visitors saw the sign-up box, none typed in it. «▶️ ابدأ اللعب على طول» (#auQuick, under the Google button, `pri` when
  there is no Google client id) registers a real account with no typing: username `we`+8 digits, random 10-letter password, name «لاعب NNNN».
  The login is kept in localStorage 'empire-quick' and shown in the account box (#acQk: copy, change password, «link Google» hint) until the
  password is changed (pwDlg pre-fills the old one). Events su_quick_try / su_quick / su_quick_copy; funnel row in the panel. Owner wants
  Google sign-in kept as the first, safest option. No UPD row (only new players see it).

## Bots out of the numbers (bot1)
- 7 days to 23 Dec: 121 "new players", 113 of them from US/EU time zones on desktop, many reporting 16–32 GB memory and ~7 fps (browsers
  report at most 8 GB): crawlers (Google, ad review, link previews). Table `bots` (player, why ua|net|mem, at): every API POST with a player id
  checks `botWhy(request)` (user agent, or cf.asOrganization of a cloud network; Cloudflare WARP is not counted) and perf marks mem > 8.
  New-player counts leave them out: growth cohort (+ `bots` count shown in the «nw» page), admin.js stats + mkt sources, api.js stats, push.js
  owner report. The table was created in production by hand before the deploy (queries reference it).
- qk2: after 20 min of play (empire-pt) a quick-start player who hasn't linked Google gets #qk2Dlg «🔐 أمّن إمبراطوريتك» (Google button #qkG, or copy login when there is no client id), max 3 times 20 h apart (empire-qk2). Events qk2_show/qk2_later/qk2_linked. Tests: empire-pt is kept in memory and rewritten every 10 s, set it before load.

## Weekly report (wkr1)
- `wkCheck()` (9 s after load, then every 10 min): S.wkr {w (Monday-based week, UTC+4, `wkNo`), life, best, own} = snapshot at the first open of a week; at the next week's first open #wkDlg shows money earned (life diff), wealth growth (best diff, ×N above 900%), projects bought, ▲▼ against the week before (`rep`), best week (`top`). Not after 2+ weeks away or with nothing earned. Kept through influence resets. Events wkr_show/wkr_go/wkr_share, FUSE row 'wkr', UPD row wkr1.

## Text size (zm1)
- Settings row #zmBox (buttons data-zm 0.9/1/1.12/1.25): CSS zoom on <html>, saved per device in localStorage 'empire-zoom', applied by a tiny <head> script before the page draws. Events zoom_09/zoom_1/zoom_112/zoom_125. Full button test passes at 1.25 (btnz.t.js = btn.t.own.js with empire-zoom 1.25). .bkNo shrinks with an ellipsis so the card number never runs into the chip.

## Boot crash fix (Dec 23)
- Owner's phone (holds a controlling stake in a listed company): 'Cannot access IPO_CTLX before initialization'. ipoDivRaw → wRate → rate → update ran from the first applyLang() before `const IPO_CTLX` (much further down) existed, which stopped the whole start script. ipoDivRaw now writes 1.5 out. The first renderBiz()/applyLang() is wrapped in a boot guard (error rethrown async so it is still reported, the game keeps starting). Test: ipo0.t.js (save with ipoH ctl). Rule: nothing reached from rate()/update() may use a const/let declared later in the script.

## Light mode by measured speed (slw1)
- Perf 23 Dec (bots out): 'weak' phones in light mode 52–58 fps, but 8-core 4 GB phones counted as strong 18–40 fps. The game now counts frames for 3 s (10 s and 16 s after load, then every 3 min, max 6 runs); two runs under 40 fps in a row → localStorage 'empire-slow', html.slow (no backdrop blur anywhere, coin glow paused) and the city clock at 10 fps (window.__citySlow). The <head> zoom script also applies html.slow before first paint. perf reports slow → perf.weak = 2. Event slow_on_<fps>. Test: slw.t.js 8 (CPU ×8 → slow) and slw.t.js 1 (stays off). No UPD row: it is automatic.
- Late-game test (Dec 23): the full button test also runs on an advanced late-game save (2 own listed companies, controlling stakes, 11 world companies, mega projects, fund managers), kept outside the repo; 196–202 clicks, no errors. Found: haptics vibrated before the first tap (Chrome logs an error) → hap() waits for navigator.userActivation.hasBeenActive.

## No internet (net1)
- #netPill (fixed, top) while navigator.onLine is false: «📴 مفيش نت: لعبتك شغالة وبتتحفظ على موبايلك». aErr() answers «no internet» instead of a generic error. On 'online': save(), then if ACCT is empty (opened offline: auth/me failed, so the session never knew the account — found by off.t.js) authInit() again (it syncs), else cloudPush(true); toast «✅ النت رجع، ولعبتك اتحفظت». NETT is a function declaration (aErr can run early). Events net_off/net_back. Test off.t.js (setOffline after the service worker took over).

## Start over for influence: confirm window (pr1)
- #prestige used to need only a second tap (presSure). Now the first tap opens #prDlg (presAsk): points gained, income bonus before → after (<bdi> so RTL keeps '+N%'), what goes (money, projects, companies with how many are listed, companies abroad, mega/Arab projects, stocks, luxury) and what stays; «👑 أيوه» needs two taps, then sets `sure` and clicks #prestige. Events pres_ask/pres_no/pres_do.
- Bug fixed: #repBonus showed rep×2%; income (rate) uses rep×1.5% (presTxt was right). fmtPct formats big percentages.
- Owner chose (23 Dec) to cut late start-over gains: repFor = sqrt(life/1e10) up to life 1e16 (1000 points, unchanged for everyone below), then 1000·(life/1e16)^(1/6) (life 1e20 → 4,641; 6.5e20 → 6,340 ≈ ×96 income; 1e24 → 21,544). No save had rep > 0 when it changed.

## Managers with gems + two new managers (mgr2)
- Every business manager level can be paid with cash (as before) or gems: purple button `#mgG<k>` (`.mgg`) under the cash button → `gsAsk` →
  `gem/buy {kind:'mgr', key:'<k>:<level>'}` (src/extra.js `MGR_GEMS`, mirrored in index.html: off 25/60/120, biz 30/70/140, trd 40/90/180,
  ups and lux 25/60/120). Claim 'mgr:<k>:<level>' (gemlog the same key): a level paid once is never charged again; a repeat returns
  `{ok, already}` so a lost or older save gets the level back free. Events mgr_gem_<k><level>. S.mgr is kept on start over (pr keep list).
- New managers in `MGR`: `ups` (upgrades manager, `mgrUps` every 7 ticks: cheapest upgrades not owned, within 15/30/50% of cash, 3 a tick)
  and `lux` (luxury manager, `mgrLux` every 11 ticks: cheapest luxury items not owned, within 5/10/20% of cash, 2 a tick, socSync).
  Cash price = `mgrCost` like the others. On/off is `S.mgr[k+'On']` (old saves get ups/lux 0 and On true in X0).
- The card text shows the level-1 numbers before hiring. UPD row mgr2 with go 'mgr' (updGo sets sub3.bank='mgr' and opens the bank tab).

## Company staff: general manager, branch managers, accountability (hr1)
- 4th tab «🏢 الإدارة» in the company window #cmg (mgTab 3, `hrHtml`). `co.H` = {gm, bm (locations with a manager, main office first),
  pol 0 lenient / 1 fair / 2 strict, mo morale 30..100, sl last slot, f, r last review, lg last 6, nv}. Created lazily by `hrOf`.
- `hrRun` (8 s after load, then every 30 s) steps every company through each missed 30-min slot (max 48) with `hrReview`: per location
  (main office + co.B branches, workers co.E split evenly) attendance, shortfall, net and a chance of a loss; deductions go down the chain
  by policy (workers, branch manager, general manager). Seeded by company name + slot (`hsh`), so a review is the same on every device.
- Income: `coMgM` × `coHRf(co)` (= co.H.f, clamped 0.85..1.2). Tuned so ignoring it ≈ ×1.01 (fair policy keeps morale at 70); all managers
  + fair ≈ +9%; strict ≈ +3% over a day (morale falls to 40); lenient raises morale but shortfalls grow. Simulate with the hrReview code
  before changing numbers. Costs: general manager SEC[s][2]×30, each branch manager SEC[s][2]×6×1.35^bm (cash).
- A red dot on the company's «⚙️ إدارة» button when a new review has a loss (nv cleared when the tab opens). Events hr_pol<k>, hr_gm, hr_bm. UPD row hr1 (go 'co').

## 47 more luxury items (lux2)
- `LUX` now has 70 rows; the new ones are appended only (saves, the player market and the feed use the item number). Row [4] is an emoji
  drawn by `luxArt` in a tinted circle when `A_LUXART` has no drawing. New categories 5 jewellery, 6 art, 7 horses & sport, 8 space & tech
  (`cats` in both languages). src/api.js `LUX_PRICE` must list the same prices in the same order (checked by a script before commit).
- Perks: items 0..22 keep their rank-in-category perk; items 23+ get a rank 1..4 by price (`luxPerkOf`) so adding items stays sane;
  new category perks: jewellery tap .04·r, art inc .012·r·LUX_K, horses def .012·r, space tax .015·r. All 70 owned: tap +336%, extra income
  +34%, items bonus +150% (def/tax caps unchanged). UPD row lux2.

## Company rename card (con1)
- Shop gems-only card (`gpkDraw` wrapper) row «✏️ تغيير اسم شركة» → `cnOpen` (#cnDlg: pick a company that is not listed (`!co.ipo`;
  listed names are on the server for shareholders), type 2..28 characters) → `gsAsk` → `gem/buy {kind:'coname'}` (CONAME_GEMS 40 in
  src/extra.js and index.html, claim/gemlog 'coname:<time>', repeatable). Before the first rename `co.hk` keeps the old `hrSeed`, so the
  staff names and reviews (hr1) don't change. Events coname_open / coname_buy. UPD row con1 (go 'vip').
- Testing note: a window opened from code without a pointerdown is held back by the popup budget (`calmSeen`); real taps are fine.

## Campaigns grow (cmp1)
- Every run of the same campaign in a company adds 10% of its base boost: `cmpX(n)` = 1 + min(10, n)·0.1, n = `co.Cn[k]` (runs so far),
  so ×2 after 10 runs. The card shows the boost of the next run and `cmpTxt` (runs so far, the run after). Events cmp_<k>_<n>. UPD row cmp1.

## Investment deals manager (dvm1)
- 6th business manager `dvm` (MGR, MGR_GEMS dvm 35/80/160 on both sides). `mgrDvm` every 13 ticks: settles finished deals with
  `dvSettle(i, '🤖 ')` (the same function the «📦» button uses now), then fills free deal slots with the best expected-value offer it
  may take (L1 safe, L2 + bold and a feasibility study when .12·x > .25, L3 + daring with insurance), stake within 10/20/30% of cash.
  Offers, slots (`dvMax`) and used keys (`S.dvU`) are shared with the player. Deals it starts carry `bot:1`. Events dv_bot_<tier>. UPD row dvm1.

## Exports to the whole world + export lines manager (exw1)
- `EXD` rows are now [key, flag, ar, en, distance, region] with 29 real countries (append only: `S.ex` keeps the key); `EXRG` region
  names; the ship dialog shows region tabs (`exRg`, `data-rg`; a tab with a hot market has an orange border). `exDem` has 3 hot markets a day.
- 7th business manager `exm` (MGR_GEMS exm 35/80/160 on both sides). `mgrExm` every 17 ticks: collects arrived cargo (`exGet`), then fills
  free lines with the best (pay·(1−risk·0.3) − cost) per minute among markets not already used: L1 small by air, L2 sea or air and
  small/medium, L3 every size (large from EX_BIG) and +1 line in `exMax`. Cost within 10/20/30% of cash. Events exp_bot_<mode>. UPD row exw1.

## Hiring, firing, spies and thieves (hr2)
- Extends hr1. `H.p[j]` = branch manager of location j or null ({n name seed, x experience 1..10 (+0.1 a review), pf performance, rv reviews});
  old saves migrate from `H.bm` (now a cached count, `hrBmN`). Experience cuts absence and shortfall by 4% a point. `H.g` = general manager.
- Hiring: «اختار مدير للفرع» shows 3 candidates (`hrCand`, seeded per 30-min slot: experience, cost hrBmCost·(0.5+0.12x), hidden traitor
  chance 14%−1.2%·x). Firing (`hrFire`) leaves the branch empty and costs 2 morale.
- Traitors `H.tr[j]` {k 1 thief: +4..8% shortfall, stolen sum st; k 2 spy: −4% company factor each; w 1 = the manager himself}. New ones
  slip in at 0.5% per branch per review (×1.5 lenient, ×1.5 morale < 50). Caught per review with 8% + branch manager (4%+2%·x) + general
  manager (10%+2%·x) + strict 6%; `🔎` investigation (SEC×3, once a review) catches each with 70%. A caught one: fire (a thief gives back
  half of what he stole) or, for a spy, double agent (`H.dbl`, +3% for 6 h). Toast «🚨 …» once (H.cg).
- General manager auto (`H.ga`, on by default, checkbox): fires caught traitors, managers with pf < 35 after 3 reviews, and hires the most
  experienced candidate for one empty branch a review when cash > 5× its cost. Decisions in `H.ev` (🤖 = automatic). Events hr_*. UPD row hr2.

## Managers' daily report (mgr3)
- `mgRec(k, n, spent, back)` records today's work per manager in `S.mgRep` {d day (UTC+4), k:{key:[n, spent, back]}, y yesterday}:
  biz/ups/lux (spent), trd (buys, sells), dvm (stake c.all as `ca` on bot deals; back on settle), exm (cost; pay on collect, bot cargo `bot:1`).
- Card `#mgRep` on top of the managers tab (`mgRepHtml`, redrawn in `uMgr` only when it changes): actions, spent, back, still running
  (open bot deals/cargo/trades, so running money is not shown as a loss), profit or loss, and a total. UPD row mgr3.

## Managers share the cash + status line (mgr4)
- Bug fixed: the projects manager spent 35% of cash every 5 s, so the deals and export managers never reached a stake. Now `mgNeedK('dvm'|'exm')`
  = the cheapest stake/cargo they wait for; `mgFree()` = cash minus that reserve (÷ their share), used by projects (both `mgrBiz` copies:
  the later golden-manager override is the one that runs), upgrades and luxury, when the reserve is reachable within 2 h of income.
  Deals/export managers may now use 40/60/80% of cash. Luxury buys up to 4 a round. `bizOn`/`trdOn` count as on unless === false.
- `mgSt(k, ar, en)` → `MGST[k]`, shown as `#mgS<k>` (.mgst) on each manager card: what it is doing or waiting for (⏸ when paused).

## Holding company (hold1)
- Card `#hdC` on top of «الشركات» (from HD_MIN 1M best wealth; fee max(500K, rMoney(0.5)); name 2..28 → `S.hd` {n, t}). Card status text
  is in `#hdSt` only (the button must not be re-rendered every 2 s, or taps miss it).
- Board `#hdDlg` (`hdOpen`): `hdUnits()` = companies (coPS, co.inv), world companies (wCoInc), projects per slot (bizRateG·(1−slotCost),
  bpGet), real estate per district (reRent/reVal), mega projects (megaInc), stocks (unrealised P/L). Rating by daily return vs the median:
  🟢 ≥1.3×, 🔴 <0.6× or HR trouble (factor < 0.97 or a caught traitor); stocks by P/L ±3%. Payback `hdPb` (min/h/days).
  Sectors `HD_SEC` (+ deals and exports from S.st and today's mgRep) with share of income, their manager line (`hdMgr`) and a «روح» button (updGo).
- General manager: fixed read (strongest / weakest unit, `hdProbs`: traitors, morale, HR loss, stocks −10%) + AI report `hold/ask`
  (src/ai.js `holdRoute`, HOLD_SYS, limit HOLD_LIM by VIP 3..30 a day, table ai_hold, budget kind 'hold', plain fallback `holdPlain`,
  uses the ai_cfg `adv` switch; `hold` added to the `known` prefixes in src/extra.js). Events hd_*. UPD row hold1.

## Companies, real estate, world and mega managers (mgr5)
- MGR now has 11 managers; new `com`, `rem`, `wcm`, `mgm` (MGR_GEMS 35/80/160, rem 30/70/140, same table in src/extra.js). `mgGo(k, cands, l)`:
  up to l·2 buys a round, best income gain per money first, within 10/20/30% of `mgFree()`, recorded with mgRec.
  `mgrCom` (every 19 ticks): L1 expand (coCost), L2 + hire 5 (coHireCost), L3 + branches (coBrCost); gain from coIncG on a copy.
  `mgrRem` (23): build (buildCost, reRent gain), L2 + land where you already own (or the first plot), L3 any district.
  `mgrWcm` (29): wUpCost upgrades by wCoInc gain. `mgrMgm` (31): megaCost upgrades below MEGA_MAX by megaInc gain.
- The holding board's sector lines use them (co → com + general managers, re → rem, wco → wcm, mega → mgm). UPD row mgr5.

## Holding history (hold2)
- `hdSnap()` (every 60 s check, writes at most every 30 min; also on founding) stores `S.hd.h` = up to 48 points {t, v:{co,wco,prj,re,mega,stk(value),all}}.
- `hdTr(k, cur)` draws a small SVG line + ▲/▼ % vs the oldest stored point («من امبارح» after 20 h) on each sector and on the total. UPD row hold2.

## 31 countries, expansion manager, AI decisions (wld2, mgr6, hold3, trd2)
- `WM` rows gain index 13 = region (WRG: ar, eu, as, af, am, oc); 31 countries. Only the first `WRANK`=8 are ranked markets (server MKS/MARKETS):
  leaderboards, `lbMine` and the «top» button use WM.slice(0, WRANK). Region tabs `wRg` / [data-wrg] on the country cards. Title 15 (`t15`). WLAB has every country.
- `mgrWcm` = international expansion manager: L1 upgrades, L2 + opens companies (wBestNew: best income per cost sector), L3 + buys new country
  licenses with a first company (gain includes the +5% spread). New countries toast.
- Holding decisions: `hdOpts()` lists allowed actions (inv:co|re|wco|mega with daily return, sell:<stock> down >10%, fire:<co>_<slot> caught
  traitor, keep). Server `hold/decide` (src/ai.js HOLD_DEC_SYS, JSON pick of ids, fallback decPlain by score; counts in the same ai_hold quota).
  `hdDo` runs each id after checking it again (invest = run that sector's manager at L3 once). Log `S.hd.log`, auto every 6 h (`S.hd.auto`).
- `TRDMX` / `trdMax()`: trading manager stock slots by VIP ('' 3, bronze 3, silver 4, gold 5, royal 7, diamond 10); listed in the VIP hub perks.

## Weather projects manager, on/off for all (wx2)
- `mgWx(sell)` (called inside the golden mgrBiz override): buy value × weather factor (today fx, half of tomorrow's). From L3/golden, once a day,
  sells one whole project kind slowed today and tomorrow when its half-price refund beats 7 days of its net income (never a kind the next slot needs).
  The status line shows weather, temperature and the focused kind.
- The offline manager has a toggle too (`offOn` false → mgrOffH 0). Company general manager can be hired with gems (`HRGM_GEMS` 25, gem/buy kind 'hrgm').

## Wealth counter and manager waste (nw2, mgr7)
- `netWorth()` adds `heldOut()`: stakes of running deals (d.a) and cargo at sea (x.c). Without it wealth dropped by the whole amount while managers had money out.
- `exGet` gives the cargo cost back as cash and only the profit through `earn` (before, the whole payout counted as earnings and inflated S.total/S.life → influence).
- The big home number is cash: label «💵 الكاش اللي معاك»; `#nw` line «🏦 ثروتك كلها» is the total wealth.
- Projects manager: `mgBizGain(i)` = real extra income of one unit (milestones included, after running costs); units that pay back slower than
  `MG_PB` (2 days) are skipped (late game it burned ~20% of wealth for +1.6% income). Status says so (pbSkip).
- Soak test (scratchpad soak2.t.js): all 11 managers on a late save → income ×2.3 in 2 min, wealth steady, no NaN, no errors.

## Wealth breakdown (nw3)
- Tap `#nw` («🏦 ثروتك كلها ›», role=button) → `nwOpen()` (lrnDlg 'nwDlg', class nwd).
- `nwParts()` rows [key, icon, ar, en, value, go]: cash, biz, stocks+ipo, companies, lux, re, world+mega, heldOut, other (am, pwin, fundV), −loan.
  They sum to netWorth(). go 're' → sub3.bank='re' + navGo('bank') + exRender('bank'); others → navGo.
- `nwSnap()` keeps S.nwH ([t, value], 48 points, one per 30 min; every 60 s check). `nwSpark()` draws the SVG line, with the change since the first point.
- Tip when idle cash is more than 40% of wealth.

## Idle cash investing (mgr8)
- `mgIdle()`: when cash / netWorth is over 35%, it returns ×1…×4 (×4 at about 46%). Off with `S.mgr.idleOn===false` (toggle `[data-mgidle]` in the card).
- `mgBud(f)` = min(free×f×boost, free×60% when boosted). Used by mgGo (com, rem, wcm, mgm), mgrLux, mgrUps and mgrBiz.
  - With a boost, mgGo does 3× the rounds, and spend over the normal budget only takes moves with cost/gain ≤ `MG_IPB` (7 days).
  - Lux: up to 12 buys a tick. Biz keeps its own 2-day payback guard.
  - Stocks, deals and exports are never boosted.
- Card `mgIdleHtml()` sits at the top of the managers report (mgRepHtml): share, boost, missing investing managers (`mgIdleMiss`, MG_INV).
  - `[data-mgia]` → `mgAllDo()`: the player taps it; it hires or upgrades the investing managers, level 1 for all first, then 2, then 3, up to half the cash (`mgAllPlan`). Never automatic.
- nwOpen's tip links to the managers (data-nwg="mgr" → updGo('mgr')).
- Test (owner save copy): one tap did 13 steps for 51Qi; income 210→424T/s in 2 min, idle 45%→30%.

## Holding GM hires managers (hold4)
- hdOpts adds `hire` when idle cash is over 35% and mgAllPlan has steps (sc = 2 + share×4). hdDo('hire') → mgAllDo() (at most half the cash).
- The server needs no change: decOpts accepts the id `hire`.

## Managers catch up after an absence (mgr9)
- `offCollect` → 2.5 s later `mgCatch(g)` (g = counted offline seconds): the investing managers (MG_INV, hired and on) run one round per 900 s, at most 10.
  Each uses its own level and budget (the idle boost included). Toasts are muted while it runs (toast swapped to a no-op, then restored).
- One summary toast «🤖 وانت غايب، المديرين عملوا N حاجة واستثمروا X» (from the mgRep difference). Nothing happens if no investing manager is hired.
- Toasts are queued by the interruption budget (~line 9750): tests must wait about 20 s to see it.

## Beginner mode and an easier start (nb1)
- Real-player walkthrough found three problems:
  1. 10 taps didn't pay for the first kiosk, but the tutorial still moved the player to projects.
  2. When the player went back home to tap, the tutorial went silent.
  3. The first screen had ~15 extra boxes, side buttons, a news bar, VIP and license cards.
- `clickVal` wraps `clickVal0`: while !S.unlAll and S.life < 500, a tap is worth at least cost(0,1)/8.
- Tutorial:
  - Step 0 ends at 10 taps AND cash ≥ the kiosk (or 30 taps). The 5-kiosk step is now 3.
  - In steps 1-2, if the player is on the home screen the bubble points at the coin («فاضلك X») until the kiosk is affordable, then at the projects tab.
- `nbOn()`: !S.unlAll and (tutorial not done AND fewer than 3 projects owned, or best < NB_AT=1e3 and play time `empire-pt` < 300 s). body.nb hides via CSS:
  feedBar, dcBtn, wxB, bkBack, fin, isrc, nw, fside, tpwB, ttB, chests, hmis, onB, yrC, tdB, calC, hgo, news, lgC, dvC, exC, appBar, home .paperc, gxBtn.
  When it ends there's one toast «✨ اتفتحلك حاجات جديدة». New boxes for new players go in that list.
- The daily reward ready toast waits until the tutorial is done.
- Walkthrough (scratchpad nb.t.js): tutorial done in 18 s, beginner mode off at about 2.5 min of play.
- Daily missions (src/account.js `missionsOf`): a player made today (UAE day) gets no 'stock' / 'lux' missions (LATE_KINDS), because
  those sections open later. No UPD row (only new players see it).

## Start boost and fewer pop-ups (nb2)
- A 9-minute play test: income was 8.6/s at minute 9, and nothing opened between minute 5 and ~15. There were also 5–12 toasts a minute
  («✅ اشتريت 1 كشك» on every buy, «🔥 جنون النقر» every ~30 s).
- Start boost: an `ecoK` wrapper (after nbSync) gives ×(2 − log10(best/1000)) while S.best < 1e4 (×2 up to 1K, ×1 at 10K; not with unlAll).
  Same test after: markets, shop and community opened at minute 6, income 63/s at minute 9, 1–2 toasts a minute. No too_fast refusals.
- Buying a project you already own shows a small «+n» pop over the button instead of a toast (the first unit and milestone doubles still toast).
  The tap-frenzy toast and confetti show once a session (`window.__fz1`); the boost itself is unchanged.
- Declining a call no longer says «مكالمة فائتة» (only an unanswered ring does).
- Test note: a MutationObserver on the toast element re-reads its old text, so the same toast can look repeated across a test.
- nb3: the live feed bar (`fdShow`) waits while any `.modal` is open (it covered the away-earnings title; one retry timer, `fdShow.w`).
  The random cheer toast after a stage-up (`fdMotive`, FD().push) is gone: the stage-up toast already says it.
- nb4: bug fixed: a player who never tapped «يلا بينا» stayed in beginner mode after a reload (TUT step resets), so home showed almost nothing.
  nbOn now counts the tutorial as done once 3 projects are owned. The chests box with no chest is one line (`.chests.emp`: «الجاية بعد N د لعب»,
  from S.chP; 900 = 15 min) instead of three empty slots.

## First screen (au3)
- The sign-up box (`#auth`) leads with the pitch (`authS`) and three points (`#auPts`, texts `AUX`), then Google and «ابدأ اللعب على طول».
  The username/password form (`#auMan`: «أو» line, tabs, form) is folded behind two links `#auMr` [data-amx login|signup] (`auxOpen`,
  event au_more_<mode>). Nothing gets focus on arrival (the phone keyboard used to open over the box). showAuth opens the form when
  authMode is 'login'. No UPD row (only visitors see it).
- au4: on a first visit (no 'egp-empire-v1' save) the loading screen `#boot` shows the pitch and three points (`.bt-p`) instead of player tips,
  because the 1.29 MB page (468 KB gzip) takes ~4 s on slow 4G and ~12 s on 3G before the sign-up box (the loading screen paints at 0.4 / 1.2 s).
- au5: errors from «ابدأ اللعب على طول» and Google sign-in show in `#auQE` (under the quick button). `#auErr` sits inside the folded `#auMan`,
  so a failed quick start used to show nothing.
- au6: `nOnce` (funnel steps n_*) flushes the event queue 1.5 s later, instead of waiting for the 60 s batch. 7 of 8 new visitors
  had no events at all because they left within the first minute.

## Money articles (ads1, AdSense re-application)
- AdSense did not approve the first application (generic "meet program policies", 25 Dec). The guide freeze is over: guide pages may change.
- 6 new articles per language in public/guide/ and public/guide/en/: compound, budget, diversify, real-estate, inflation, profit-margin.
  Built from the learn.html template (same head, nav, footer). Each ends with "for education only, not investment advice"; game money is virtual.
- Guide index has an "articles" section (#articles), every guide nav has a «📖 مقالات / Articles» link, learn.html links to all six,
  the game footer (.sfl, data-sf="ar") links to /guide/#articles, and the sitemap lists all 12.
- ads2: every static content page (guide ar/en, privacy, terms, creators) carries the AdSense account meta and the adsbygoogle.js
  loader for ca-pub-9958394606132437 (public id, also in /ads.txt). The game page keeps its own meta (og.js) and loads the script itself.
  story.html / story_en.html (video-only pages) are noindex so they are not judged as thin content.
