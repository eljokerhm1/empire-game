import { aiRoute } from './ai.js';
import OWNER_HTML from './owner/ui.html';
import OWNER_JS from './owner/ui.txt';
import { wdNote, wdAdminFail, wdBlocked } from './watch.js';
import { shopSetup, shopRoute, payReady, vipLevel, openChest, CHESTS, log as gemLog } from './shop.js';
import { accountSetup, accountRoute, tokOk } from './account.js';
import { socialSetup, socialRoute } from './social.js';
import { extraSetup, extraRoute, weekOf } from './extra.js';
import { learnSetup, learnRoute } from './learn.js';
import { eventsSetup, eventsRoute } from './events.js';
import { civicSetup, civicRoute } from './civic.js';
import { citySetup, cityRoute } from './city.js';
import { calSetup, calRoute } from './cal.js';
import { journeyRoute } from './journey.js';
import { cbossSetup, cbossRoute } from './cboss.js';
import { albSetup, albRoute } from './albtr.js';
import { onlSetup, onlRoute } from './online.js';
import { migRoute, MIG_MAX } from './mig.js';
import { ttScore } from './tap.js';
import { pushRoute, pushEvent, ownerAlert } from './push.js';
import { featAdd, featReport } from './stats.js';
import { feedRoute, feedCheck } from './feed.js';
import { adminRoute, backGrant, liveGet } from './admin.js';
import { supportRoute } from './support.js';
import { rmRoute } from './ramadan.js';
import { errRoute } from './errs.js';
import { perfRoute, seenMark, seenFirst, botWhy, botMark } from './growth.js';

// Leaderboard API for the game (called from src/worker.js for /api/* requests).
// Needs a D1 database bound as DB, and an ADMIN_KEY secret for the admin panel.
//
//   GET  /api/top?region=all|gulf|egypt|west&me=<id>   top 100 + your rank
//   POST /api/score        {id, token, name, wealth, cur}   save your best wealth
//   POST /api/admin/check  {key}                            is this the admin key?
//   POST /api/admin/ban    {key, id, ban}                   hide / restore a player
//
// Player market (companies and luxury items traded between players):
//   GET  /api/market/list?kind=all|co|lux                   open listings
//   POST /api/market/sell    {id, token, kind, item, price} list an item (it leaves the seller's game)
//   POST /api/market/cancel  {id, token, listing}           take it back
//   POST /api/market/buy     {id, token, listing}           buy it (the seller is paid through the inbox)
//   POST /api/market/inbox   {id, token}                    collect money and returned items
//   POST /api/admin/market/remove {key, listing}            remove a listing, return the item

const CURS = { aed: 'gulf', sar: 'gulf', kwd: 'gulf', qar: 'gulf', bhd: 'gulf', omr: 'gulf', usd: 'west', eur: 'west', egp: 'egypt' };
const REGIONS = ['all', 'gulf', 'egypt', 'west'];
// country boards: a player shows on their home country's board and on the board of every country they invest in;
// the world board holds only players present in all 8 markets
export const MKS = ['ae', 'sa', 'eg', 'us', 'uk', 'cn', 'in', 'de'];
export const HOME = { aed: 'ae', sar: 'sa', kwd: 'sa', qar: 'sa', bhd: 'sa', omr: 'sa', egp: 'eg', usd: 'us', eur: 'de' };
export function nmkOf(cur, intl) {
  const set = new Set(Object.keys(intl || {}).filter(m => MKS.includes(m) && intl[m] > 0));
  if (HOME[cur]) set.add(HOME[cur]);
  return set.size;
}
// WHERE part + binds for a board: c = a market, 'global', or nothing (then the old region filter)
function boardWhere(url, n) {
  const c = url.searchParams.get('c');
  if (c === 'global') return { c, w: ' AND nmk >= 8', b: [] };
  if (MKS.includes(c)) return { c, w: ` AND (home = ?${n} OR CAST(json_extract(intl, '$.' || ?${n}) AS REAL) > 0)`, b: [c] };
  const region = REGIONS.includes(url.searchParams.get('region')) ? url.searchParams.get('region') : 'all';
  return region === 'all' ? { region, w: '', b: [] } : { region, w: ` AND region = ?${n}`, b: [region] };
}
const MAX_WEALTH = 1e24;       // above everything the game can reach honestly
const MIN_GAP_MS = 10_000;     // one save every 10 seconds per player
const GROWTH_PER_MIN = 10;     // best wealth may grow at most ×10 per minute
const GROWTH_FLOOR = 1e5;      // ...counted from at least this much
// Anti-cheat on top of that: past 1e9 the recorded wealth may grow by a "natural" amount per hour (by wealth level,
// a few times more than honest play) plus a burst budget (chests, offline earnings, big sales) that refills over a day.
// A bigger jump is not rejected: the record only rises to the allowed level, and the player is marked for the owner.
const AC_MAX = 2, AC_REFILL = 2 / 24;            // budget: up to ×100 at once, refilled in a day (log10 per hour)
// log10 per hour, about 3 times the fastest honest growth found in the economy model at each level
const acNatural = w => w < 1e9 ? 3 : w < 1e11 ? 1 : w < 1e13 ? 0.4 : w < 1e15 ? 0.1 : 0.05;
// the money pace (eco1) slows honest income for the rich; the natural allowance follows it halfway (stock gains are not slowed)
const ecoK = (e, w) => { e = e || { from: 1e8, min: 0.3, span: 4 }; if (!(w > e.from)) return 1; return Math.max(e.min, 1 - (1 - e.min) * Math.log10(w / e.from) / e.span); };
const AC_HOURS = 8;                               // away longer than this earns nothing more (offline earnings stop at 8 h)

let ready = false;
async function setup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY, tok TEXT NOT NULL, name TEXT NOT NULL, wealth REAL NOT NULL DEFAULT 0,
      cur TEXT NOT NULL, region TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      banned INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS players_wealth ON players (banned, wealth DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS players_region ON players (banned, region, wealth DESC)'),
    db.prepare('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS listings (
      id TEXT PRIMARY KEY, seller TEXT NOT NULL, seller_name TEXT NOT NULL, kind TEXT NOT NULL, item TEXT NOT NULL,
      value REAL NOT NULL, price REAL NOT NULL, status TEXT NOT NULL, buyer TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS listings_open ON listings (status, created DESC)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS inbox (
      id TEXT PRIMARY KEY, player TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL,
      created INTEGER NOT NULL, claimed INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS inbox_player ON inbox (player, claimed)'),
  ]);
  // Money received from sales may raise a player's wealth faster than the growth check allows.
  try { await db.prepare('ALTER TABLE players ADD COLUMN grants REAL NOT NULL DEFAULT 0').run(); } catch { /* already there */ }
  // where a player first came from (?src= on the first visit), for the admin dashboard
  try { await db.prepare('ALTER TABLE players ADD COLUMN src TEXT').run(); } catch { /* already there */ }
  // weekly growth board: the week a player was last seen in, and their wealth when that week started
  for (const col of ['gd_d INTEGER NOT NULL DEFAULT 0', 'gd_base REAL NOT NULL DEFAULT 0', 'gw_w INTEGER NOT NULL DEFAULT 0', 'gw_base REAL NOT NULL DEFAULT 0', 'gw_pw INTEGER NOT NULL DEFAULT 0', 'gw_pg REAL NOT NULL DEFAULT 0', "gw_res TEXT NOT NULL DEFAULT ''"])
    try { await db.prepare('ALTER TABLE players ADD COLUMN ' + col).run(); } catch { /* already there */ }
  // country boards: home market and how many markets the player is in (home + foreign investments)
  // current net worth (wealth above is the best record and never goes down); investment funds follow this one
  try { await db.prepare('ALTER TABLE players ADD COLUMN nw REAL NOT NULL DEFAULT 0').run(); } catch { /* already there */ }
  // when the admin last started this player over from zero (the game wipes an older save it still holds)
  try { await db.prepare('ALTER TABLE players ADD COLUMN reset_at INTEGER NOT NULL DEFAULT 0').run(); } catch { /* already there */ }
  // anti-cheat: burst budget (log10 units), suspicious jumps, owner's "trusted" mark
  for (const col of ['ac_b REAL NOT NULL DEFAULT 2', 'ac_f INTEGER NOT NULL DEFAULT 0', 'ac_x REAL NOT NULL DEFAULT 0', 'ac_t INTEGER NOT NULL DEFAULT 0', 'trust INTEGER NOT NULL DEFAULT 0'])
    try { await db.prepare('ALTER TABLE players ADD COLUMN ' + col).run(); } catch { /* already there */ }
  for (const col of ["home TEXT NOT NULL DEFAULT ''", 'nmk INTEGER NOT NULL DEFAULT 1', "intl TEXT NOT NULL DEFAULT '{}'"])
    try { await db.prepare('ALTER TABLE players ADD COLUMN ' + col).run(); } catch { /* already there */ }
  const hc = await db.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES ('home1', ?1)").bind(String(Date.now())).run();
  if (hc.meta && hc.meta.changes === 1)
    await db.batch(Object.entries(HOME).map(([k, v]) => db.prepare("UPDATE players SET home = ?2 WHERE cur = ?1 AND home = ''").bind(k, v)));
  // one-time leaderboard levy: every stored wealth drops to 10%
  // (claiming the settings row first means two servers starting together can never apply it twice)
  const claim = await db.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES ('lb_levy1', ?1)").bind(String(Date.now())).run();
  if (claim.meta && claim.meta.changes === 1) await db.prepare('UPDATE players SET wealth = wealth * 0.1').run();
  ready = true;
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// Constant-time comparison, so the admin key can't be guessed from response timing.
function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// The admin key comes from the ADMIN_KEY secret, or else from the D1 table `settings`
// (row name = 'admin_key'), which the owner can fill in from the D1 console.
async function adminKey(env) {
  if (typeof env.ADMIN_KEY === 'string' && env.ADMIN_KEY.trim()) return env.ADMIN_KEY.trim();
  const v = await env.DB.prepare("SELECT value FROM settings WHERE name = 'admin_key'").first('value');
  return typeof v === 'string' ? v.trim() : '';
}
async function isAdmin(env, key) {
  const k = await adminKey(env);
  return k.length >= 12 && same(typeof key === 'string' ? key.trim() : '', k);
}
// Why the admin login failed, without revealing anything about the key itself.
async function adminProblem(env) {
  const k = await adminKey(env);
  return !k ? 'no_key' : k.length < 12 ? 'key_too_short' : 'wrong_key';
}

export function cleanSrc(raw) {
  const v = typeof raw === 'string' ? raw.toLowerCase().trim() : '';
  return /^[a-z0-9_-]{1,24}$/.test(v) ? v : null;
}

function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩<>]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 24);
}

// Weekly growth: wealth now ÷ wealth when the week started. The base is at least GW_MIN, so going from
// nothing to a little isn't "10,000%", and players who joined this week join the board next week.
const GW_MIN = 1e6, DAY_MS = 86400000, WEEK_MS = 7 * DAY_MS;
const weekStart = w => w * WEEK_MS + 4 * DAY_MS;
// prizes for the top 3 of each week's growth board (the world board); chests only when GW_CHEST_N players took part
const GW_PRIZES = [{ gems: 100, chest: 'gold' }, { gems: 60, chest: 'silver' }, { gems: 40, chest: 'bronze' }], GW_CHEST_N = 5;
// a player's growth in week W: still in W (wealth / base), or already moved on (kept in gw_pg)
const gwOf = `CASE WHEN gw_w = ?1 AND gw_base > 0 THEN wealth / gw_base WHEN gw_pw = ?1 THEN gw_pg ELSE 0 END`;
// The first score of a new week closes the player's last week: keep its growth, start the new base, and
// pay a top-3 prize. Only the request that moves the week can pay (the UPDATE is guarded by gw_w).
async function gwRoll(db, id, cw) {
  const r = await db.prepare(`UPDATE players SET gw_pw = gw_w, gw_pg = CASE WHEN gw_base > 0 THEN wealth / gw_base ELSE 0 END,
    gw_base = MAX(wealth, ?3), gw_w = ?2 WHERE id = ?1 AND gw_w != ?2`).bind(id, cw, GW_MIN).run();
  if (!r.meta.changes) return;
  const p = await db.prepare('SELECT gw_pw, gw_pg, created, banned FROM players WHERE id = ?1').bind(id).first();
  const W = p.gw_pw;
  if (!W || W !== cw - 1 || p.banned || p.gw_pg <= 1 || p.created >= weekStart(W)) return;
  const elig = `banned = 0 AND created < ${weekStart(W)} AND (${gwOf}) > 1`;
  const above = await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE ${elig} AND (${gwOf}) > ?2`).bind(W, p.gw_pg).first('n');
  if (above >= GW_PRIZES.length) return;
  const n = await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE ${elig}`).bind(W).first('n');
  const rank = above + 1, pz = GW_PRIZES[above], res = { w: W, rank, n, g: p.gw_pg - 1, gems: pz.gems };
  await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(id, pz.gems), gemLog(db, id, pz.gems, 'growth week ' + W + ' #' + rank)]);
  if (n >= GW_CHEST_N && CHESTS[pz.chest]) { res.chest = pz.chest; res.reward = await openChest(db, id, CHESTS[pz.chest]); }
  await db.prepare('UPDATE players SET gw_res = ?2 WHERE id = ?1').bind(id, JSON.stringify(res)).run();
}
// «today's champions»: the same board for the current day (gd_base = wealth when the player's first score of the day came in)
const dayNow = t => Math.floor((t + 4 * 3600000) / DAY_MS);
const ONLINE_MS = 3 * 60000;
// boards show registered players only (guests with no account are left out)
const ACC_ONLY = ' AND wealth > 0 AND id IN (SELECT player FROM accounts)';
const onlineNow = db => db.prepare('SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND updated > ?1').bind(Date.now() - ONLINE_MS).first('n').catch(() => 0);
async function growthTop(db, url, today) {
  const cw = weekOf(Date.now()), ws = weekStart(cw), cd = dayNow(Date.now());
  const bw = boardWhere(url, 1), bind = bw.b;
  const where = ACC_ONLY.slice(5) + ' AND ' + (today ? `banned = 0 AND gd_d = ${cd} AND gd_base > 0 AND wealth > gd_base` + bw.w
    : `banned = 0 AND gw_w = ${cw} AND gw_base > 0 AND created < ${ws} AND wealth > gw_base` + bw.w);
  const base = today ? 'gd_base' : 'gw_base';
  const { results } = await db.prepare(
    `SELECT id, name, wealth, cur, frame, title, brd_l AS bl, brd_c AS bc, wealth / ${base} - 1 AS g, (SELECT c.tag FROM clan_members m JOIN clans c ON c.id = m.clan WHERE m.player = players.id) AS clan,
     CASE WHEN vip_until > ${Date.now()} THEN vip ELSE '' END AS vip, paid_gems
     FROM players WHERE ${where} ORDER BY wealth / ${base} DESC, updated ASC LIMIT 100`).bind(...bind).all();
  for (const r of results) { r.lvl = vipLevel(r.paid_gems || 0); delete r.paid_gems; }
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE ${where}`).bind(...bind).first('n');
  let me = null;
  const id = url.searchParams.get('me');
  if (id && /^[0-9a-f-]{36}$/.test(id)) {
    const row = await db.prepare('SELECT wealth, gw_w, gw_base, gd_d, gd_base, created, banned FROM players WHERE id = ?1').bind(id).first();
    if (row && today) { row.gw_w = row.gd_d === cd ? cw : -1; row.gw_base = row.gd_base; row.created = 0; }
    if (row && !row.banned) {
      if (row.created >= ws) me = { fresh: 1 };
      else if (row.gw_w === cw && row.gw_base > 0 && row.wealth > row.gw_base
        && !(await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE id = ?${bind.length + 1} AND ${where}`).bind(...bind, id).first('n'))) me = { out: 1 };
      else if (row.gw_w === cw && row.gw_base > 0 && row.wealth > row.gw_base) {
        const above = await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE ${where} AND wealth / ${base} > ?${bind.length + 1}`)
          .bind(...bind, row.wealth / row.gw_base).first('n');
        me = { rank: above + 1, g: row.wealth / row.gw_base - 1 };
      } else me = { g: 0 };
    }
  }
  const online = await onlineNow(db);
  if (today) return json({ region: bw.region, c: bw.c, kind: 'today', total, players: results, me, online, ends: (cd + 1) * DAY_MS - 4 * 3600000 });
  return json({ region: bw.region, c: bw.c, kind: 'growth', total, players: results, me, online, ends: weekStart(cw + 1), prizes: GW_PRIZES, chestN: GW_CHEST_N });
}

async function top(db, url) {
  if (url.searchParams.get('kind') === 'growth') return growthTop(db, url);
  if (url.searchParams.get('kind') === 'today') return growthTop(db, url, true);
  const bw = boardWhere(url, 1), bind = bw.b;
  const where = 'banned = 0' + ACC_ONLY + bw.w;
  const { results } = await db.prepare(
    `SELECT id, name, wealth, cur, frame, title, brd_l AS bl, brd_c AS bc, (SELECT c.tag FROM clan_members m JOIN clans c ON c.id = m.clan WHERE m.player = players.id) AS clan, CASE WHEN vip_until > ${Date.now()} THEN vip ELSE '' END AS vip, paid_gems
     FROM players WHERE ${where} ORDER BY wealth DESC, updated ASC LIMIT 100`
  ).bind(...bind).all();
  for (const r of results) { r.lvl = vipLevel(r.paid_gems || 0); delete r.paid_gems; }
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE ${where}`).bind(...bind).first('n');

  let me = null;
  const id = url.searchParams.get('me');
  if (id && /^[0-9a-f-]{36}$/.test(id)) {
    const row = await db.prepare('SELECT wealth, banned, nmk, home, intl FROM players WHERE id = ?1').bind(id).first();
    if (row && !row.banned) {
      let mk = [];
      try { const o = JSON.parse(row.intl || '{}'); mk = MKS.filter(m => m === row.home || o[m] > 0); } catch { /* none */ }
      const inB = (await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE id = ?${bind.length + 1} AND ${where}`).bind(...bind, id).first('n')) > 0;
      if (!inB) me = { out: 1, wealth: row.wealth, mk, home: row.home };
      else {
      const above = await db.prepare(
        `SELECT COUNT(*) AS n FROM players WHERE ${where} AND wealth > ?${bind.length + 1}`
      ).bind(...bind, row.wealth).first('n');
      me = { rank: above + 1, wealth: row.wealth, mk, home: row.home };
      }
    }
  }
  return json({ region: bw.region, c: bw.c, total, players: results, me, online: await onlineNow(db) });
}

async function score(db, body) {
  const { id, token } = body;
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return json({ error: 'bad_id' }, 400);
  if (typeof token !== 'string' || !/^[0-9a-f]{32,64}$/.test(token)) return json({ error: 'bad_token' }, 400);
  const name = cleanName(body.name);
  if (!name) return json({ error: 'bad_name' }, 400);
  const cur = CURS[body.cur] ? body.cur : 'usd';
  const wealth = Number(body.wealth);
  if (!Number.isFinite(wealth) || wealth < 0 || wealth > MAX_WEALTH) return json({ error: 'bad_wealth' }, 400);

  const now = Date.now();
  const tok = await sha256(token);
  const row = await db.prepare('SELECT tok, wealth, updated, banned, grants, gw_w, gw_res, intl, ac_b, ac_f, trust, reset_at, gd_d FROM players WHERE id = ?1').bind(id).first();

  if (!row) {
    // New players start from (almost) nothing. A device that first reaches the server later (it was offline,
    // or its first call failed) is still registered, with the recorded wealth capped; it then grows within the usual limits.
    await db.prepare(`INSERT INTO players (id, tok, name, wealth, cur, region, created, updated, src)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8)`).bind(id, tok, name, Math.min(wealth, 1e6), cur, CURS[cur], now, cleanSrc(body.src)).run();
    await db.prepare('UPDATE players SET home = ?2 WHERE id = ?1').bind(id, HOME[cur] || '').run();
    try { await seenFirst(db, id, now); } catch { /* counted later */ }
    return json({ ok: true });
  }
  if (!(await tokOk(db, id, tok, row.tok))) return json({ error: 'not_yours' }, 403);
  if (row.banned) return json({ ok: true });            // quietly ignored
  // started over by the admin: the device still holds the old game, so nothing it sends counts until it starts a new one
  if (row.reset_at > (Number(body.rs) || 0)) return json({ ok: true, reset: row.reset_at });
  let cb = null;                                        // comeback offer for a payer back after a long break
  try { await seenMark(db, id, row.updated, now); } catch { /* days played, for the new-players page */ }
  if (now - row.updated > 3 * 86400000) { try { cb = await backGrant(db, id, row.updated, now); } catch { /* not now */ } }
  if (now - row.updated < MIN_GAP_MS) return json({ error: 'slow_down' }, 429);

  const minutes = Math.min((now - row.updated) / 60000, 600);
  const allowed = Math.max(row.wealth, GROWTH_FLOOR) * Math.pow(GROWTH_PER_MIN, minutes) + (row.grants || 0) * 1.5;
  if (wealth > allowed) { await wdNote(db, 'toofast', id, String(Math.round(wealth))); return json({ error: 'too_fast' }, 422); }
  // pages from before the leaderboard levy still send the old record: they may not raise the stored wealth
  let w2 = body.lv === 2 ? wealth : Math.min(wealth, row.wealth);
  // anti-cheat (see AC_MAX): only a rise in the record is checked; grants (gifts, sales, prizes) are always allowed
  const base = Math.max(row.wealth, GROWTH_FLOOR) + (row.grants || 0) * 1.5, hours = (now - row.updated) / 3600000;
  let acB = Math.min(AC_MAX, (row.ac_b ?? AC_MAX) + AC_REFILL * hours), acSql = 'ac_b = ?9';
  const acArgs = [];
  if (w2 > base && w2 >= 1e9 && !row.trust) {
    let eco = null;
    try { eco = (await liveGet(db)).eco; } catch { /* default pace */ }
    const nat = acNatural(row.wealth) * (0.5 + 0.5 * ecoK(eco, row.wealth)) * Math.min(hours, AC_HOURS), up = Math.log10(w2 / base), over = up - nat;
    if (over > acB) {
      w2 = Math.max(row.wealth, base * Math.pow(10, nat + acB));           // the record only rises this far
      acSql = 'ac_b = ?9, ac_f = ac_f + 1, ac_x = ?10, ac_t = ?6';
      acArgs.push(over - acB);
      acB = 0;
    } else if (over > 0) acB -= over;
  }

  // Best wealth never goes down; name and currency follow the player's latest choice.
  // the first update of a week closes the last one (prize) and fixes the week's starting wealth (before this update)
  const cw = weekOf(now);
  if (row.gw_w !== cw) { try { await gwRoll(db, id, cw); } catch { /* the board is extra */ } }
  const cd = dayNow(now);
  if (row.gd_d !== cd) { try { await db.prepare('UPDATE players SET gd_base = MAX(wealth, ?3), gd_d = ?2 WHERE id = ?1').bind(id, cd, GW_MIN).run(); } catch { /* the board is extra */ } }
  let io = {};
  try { io = JSON.parse(row.intl || '{}'); } catch { /* none */ }
  await db.prepare(`UPDATE players SET name = CASE WHEN nm_set = 1 THEN name ELSE ?2 END, wealth = MAX(wealth, ?3), cur = ?4, region = ?5, updated = ?6, grants = 0, home = ?7, nmk = ?8, ${acSql}
    WHERE id = ?1`).bind(id, name, w2, cur, CURS[cur], now, HOME[cur] || '', nmkOf(cur, io), acB, ...acArgs).run();
  // the owner hears about a player's first suspicious jump (later ones only show in the panel)
  if (acArgs.length && !row.ac_f) await ownerAlert(db, 'sus', `🛡️ علامة غش جديدة: ${name} (ثروته قفزت ×${Math.round(Math.pow(10, acArgs[0] + 0)).toLocaleString('en-US')} فوق الطبيعي)`, '/admin.html#ac');
  const nw = Number(body.nw);
  if (Number.isFinite(nw) && nw >= 0) await db.prepare('UPDATE players SET nw = ?2 WHERE id = ?1').bind(id, Math.min(nw, Math.max(w2, row.wealth) * 1.5)).run();
  // a prize waiting from last week's growth board goes back once with this answer
  let gwr = null;
  const pend = row.gw_res || (row.gw_w !== cw ? await db.prepare('SELECT gw_res FROM players WHERE id = ?1').bind(id).first('gw_res') : '');
  if (pend && (await db.prepare("UPDATE players SET gw_res = '' WHERE id = ?1 AND gw_res = ?2").bind(id, pend).run()).meta.changes) {
    try { gwr = JSON.parse(pend); } catch { /* none */ }
  }
  // weekly tap tournament: points so far this week, and last week's prize once
  let tpr = null;
  try { tpr = await ttScore(db, id, body.tp, now, gemLog, pushEvent, name); } catch { /* the tournament is extra */ }
  // invited friend reached a reward step (a million, a billion): tell the inviter their gems are waiting
  for (const [at, e] of [[1e6, 'refr'], [1e9, 'refr2']]) {
    if (row.wealth < at && w2 >= at) {
      try {
        const inv = await db.prepare('SELECT inviter FROM refs WHERE invitee = ?1').bind(id).first('inviter');
        if (inv) { await pushEvent(db, inv, e, { n: name }); await featAdd(db, inv, { [e === 'refr' ? 'ref_r1' : 'ref_r2']: 1 }); }
      } catch { /* invites are extra */ }
    }
  }
  // a new stage or a place in the top 3 shows up in everyone's live feed (never fails the score update)
  try { await feedCheck(db, id); } catch { /* the feed is extra */ }
  return json({ ok: true, ...(gwr ? { gwr } : {}), ...(cb ? { cb } : {}), ...(tpr ? { tpr } : {}) });
}

export async function handleApi(request, env, path) {
  if (!env.DB) return json({ error: 'no_database' }, 503);
  const db = env.DB;
  await setup(db);
  await shopSetup(db);
  await accountSetup(db);
  await socialSetup(db);
  await extraSetup(db);
  await learnSetup(db);
  await eventsSetup(db);
  await civicSetup(db);
  await citySetup(db);
  await calSetup(db);
  await cbossSetup(db);
  await albSetup(db);
  await onlSetup(db);
  const url = new URL(request.url);

  try {
    if (request.method === 'GET') {
      const ad = await adminRoute({ db, env, path, method: 'GET', body: {}, url, json, isAdmin: () => false, payOn: () => payReady(env, db) });
      if (ad) return ad;
      const mg = await migRoute({ db, path, method: 'GET', url, json });
      if (mg) return mg;
      const ai = await aiRoute({ db, path, method: 'GET', json });
      if (ai) return ai;
      const pu = await pushRoute({ db, path, method: 'GET', url, json });
      if (pu) return pu;
      const fe = await feedRoute({ db, path, method: 'GET', url, json });
      if (fe) return fe;
      const a = await accountRoute({ db, env, path, method: 'GET', json });
      if (a) return a;
      const so = await socialRoute({ db, path, method: 'GET', url, json });
      if (so) return so;
      const ex = await extraRoute({ db, path, method: 'GET', url, json });
      if (ex) return ex;
      const r = await shopRoute({ db, env, path, method: 'GET', url, json, country: env.PPP_TEST || request.cf?.country || '' });
      if (r) return r;
    }
    if (request.method === 'GET' && path === 'top') return await top(db, url);
    if (request.method === 'GET' && path === 'market/list') return await marketList(db, url);
    if (request.method !== 'POST') return json({ error: 'not_found' }, 404);

    const len = Number(request.headers.get('content-length') || 0);
    if (len > (path === 'save/put' ? 220_000 : path === 'mig/put' ? MIG_MAX : path === 'social/avatar' ? 90_000 : path === 'ex/sync' ? 16_000 : 4096)) return json({ error: 'too_big' }, 413);
    let body;
    try { body = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
    if (!body || typeof body !== 'object') return json({ error: 'bad_json' }, 400);
    { const bw = typeof body.id === 'string' && /^[0-9a-f-]{36}$/.test(body.id) ? botWhy(request) : ''; if (bw) await botMark(db, body.id, bw); }

    {
      const mg = await migRoute({ db, path, method: 'POST', url, body, json });
      if (mg) return mg;
      const pu = await pushRoute({ db, path, method: 'POST', url, body, json });
      if (pu) return pu;
      const fe = await feedRoute({ db, path, method: 'POST', url, body, json, player: b => player(db, b) });
      if (fe) return fe;
      const a = await accountRoute({ db, env, path, method: 'POST', body, json, isAdmin: key => isAdmin(env, key) });
      if (a) return a;
      const so = await socialRoute({ db, path, method: 'POST', url, body, json, player: b => player(db, b) });
      if (so) return so;
      const le = await learnRoute({ db, path, body, json, player: b => player(db, b) });
      if (le) return le;
      const evr = await eventsRoute({ db, path, body, json, player: b => player(db, b) });
      if (evr) return evr;
      const cvr = await civicRoute({ db, path, body, json, player: b => player(db, b) });
      if (cvr) return cvr;
      const ctr = await cityRoute({ db, path, body, json, player: b => player(db, b), cc: env.PPP_TEST || request.cf?.country || '' });
      if (ctr) return ctr;
      const cal = await calRoute({ db, path, body, json, player: b => player(db, b) });
      if (cal) return cal;
      const nj = await journeyRoute({ db, path, body, json, player: b => player(db, b) });
      if (nj) return nj;
      const cb = await cbossRoute({ db, path, body, json, player: b => player(db, b) });
      if (cb) return cb;
      const al = await albRoute({ db, path, body, json, player: b => player(db, b) });
      if (al) return al;
      const on = await onlRoute({ db, path, body, json, player: b => player(db, b), cc: env.PPP_TEST || request.cf?.country || '' });
      if (on) return on;
      const ex = await extraRoute({ db, path, method: 'POST', url, body, json, player: b => player(db, b), env });
      if (ex) return ex;
      const r = await shopRoute({ db, env, path, method: 'POST', url, body, json, country: env.PPP_TEST || request.cf?.country || '',
        player: b => player(db, b), isAdmin: key => isAdmin(env, key) });
      if (r) return r;
    }
    if (path.startsWith('admin/') && await wdBlocked(db, request)) return json({ error: 'blocked' }, 429);
    const ad = await adminRoute({ db, env, path, method: 'POST', body, url, json, payOn: () => payReady(env, db),
      isAdmin: async key => { const ok = await isAdmin(env, key); if (!ok) await wdAdminFail(db, request, path); return ok; } });
    if (ad) return ad;
    const su = await supportRoute({ db, path, body, json, player: b => player(db, b) });
    if (su) return su;
    const rm = await rmRoute({ db, path, body, json, player: b => player(db, b) });
    if (rm) return rm;
    const er = await errRoute({ db, path, body, json, request });
    if (er) return er;
    const pf = await perfRoute({ db, path, body, json, request });
    if (pf) return pf;
    if (path === 'score') return await score(db, body);
    if (path === 'market/sell') return await marketSell(db, body);
    if (path === 'market/cancel') return await marketCancel(db, body);
    if (path === 'market/buy') return await marketBuy(db, body);
    if (path === 'market/inbox') return await marketInbox(db, body);
    if (path === 'admin/market/remove') {
      if (!(await isAdmin(env, body.key))) return json({ error: 'forbidden' }, 403);
      return await marketRemove(db, body);
    }
    // the in-game owner tools: never part of the game page, sent only with the right key
    if (path === 'admin/ui') {
      if (!(await isAdmin(env, body.key))) return json({ error: 'forbidden' }, 403);
      const p = body.token ? await player(db, body) : null;
      if (p) await ownerIds(db, p.id);
      return new Response(JSON.stringify({ html: OWNER_HTML, js: OWNER_JS }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }
    if (path === 'admin/check') {
      if (!(await isAdmin(env, body.key))) return json({ ok: false, error: await adminProblem(env) }, 403);
      // the game account on the device the owner logs in from becomes an owner account: its profile menu shows the admin entry
      const p = body.token ? await player(db, body) : null;
      if (p) await ownerIds(db, p.id);
      return json({ ok: true });
    }
    if (path === 'owner/me') {
      const p = await player(db, body);
      return json({ own: !!p && (await ownerIds(db)).includes(p.id) });
    }
    if (path === 'admin/chat/del') {
      if (!(await isAdmin(env, body.key))) return json({ error: 'forbidden' }, 403);
      await db.prepare('DELETE FROM chat WHERE id = ?1').bind(Math.floor(Number(body.msg) || 0)).run();
      return json({ ok: true });
    }
    if (path === 'admin/stats') {
      if (!(await isAdmin(env, body.key))) return json({ error: 'forbidden' }, 403);
      const now = Date.now(), D = 86400000;
      const one = async (sql, ...a) => { try { return await db.prepare(sql).bind(...a).first('n') || 0; } catch { return 0; } };
      const st = {
        players: await one('SELECT COUNT(*) AS n FROM players'),
        new1: await one('SELECT COUNT(*) AS n FROM players WHERE created > ?1 AND id NOT IN (SELECT player FROM bots)', now - D),
        new7: await one('SELECT COUNT(*) AS n FROM players WHERE created > ?1 AND id NOT IN (SELECT player FROM bots)', now - 7 * D),
        act1: await one('SELECT COUNT(*) AS n FROM players WHERE updated > ?1', now - D),
        act7: await one('SELECT COUNT(*) AS n FROM players WHERE updated > ?1', now - 7 * D),
        // players who joined 2-9 days ago and came back at least a day after joining
        retB: await one('SELECT COUNT(*) AS n FROM players WHERE created BETWEEN ?1 AND ?2 AND id NOT IN (SELECT player FROM bots)', now - 9 * D, now - 2 * D),
        retK: await one('SELECT COUNT(*) AS n FROM players WHERE created BETWEEN ?1 AND ?2 AND updated > created + ?3 AND id NOT IN (SELECT player FROM bots)', now - 9 * D, now - 2 * D, D),
        accounts: await one('SELECT COUNT(*) AS n FROM accounts'),
        chat1: await one('SELECT COUNT(*) AS n FROM chat WHERE created > ?1', now - D),
        refs: await one('SELECT COUNT(*) AS n FROM refs'),
        paid: await one("SELECT ROUND(COALESCE(SUM(usd), 0), 2) AS n FROM payments WHERE status IN ('approved', 'paid')"),
        paidN: await one("SELECT COUNT(*) AS n FROM payments WHERE status IN ('approved', 'paid')"),
        pend: await one("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending'"),
        online: await one('SELECT COUNT(*) AS n FROM players WHERE updated > ?1', now - 5 * 60000),
        newY: await one('SELECT COUNT(*) AS n FROM players WHERE created BETWEEN ?1 AND ?2 AND id NOT IN (SELECT player FROM bots)', now - 2 * D, now - D),
        paid1: await one("SELECT ROUND(COALESCE(SUM(usd), 0), 2) AS n FROM payments WHERE status IN ('approved', 'paid') AND created > ?1", now - D),
      };
      const all = async (sql, ...a) => { try { return (await db.prepare(sql).bind(...a).all()).results || []; } catch { return []; } };
      // per calendar day in the owner's time zone, last 14 days
      const tz = Math.max(-14, Math.min(14, Number(body.tz) || 0)) * 3600000, from = now - 14 * D;
      const days = await all('SELECT CAST((created + ?1) / 86400000 AS INTEGER) AS d, COUNT(*) AS n FROM players WHERE created > ?2 AND id NOT IN (SELECT player FROM bots) GROUP BY d', tz, from);
      const rev = await all("SELECT CAST((created + ?1) / 86400000 AS INTEGER) AS d, ROUND(SUM(usd), 2) AS n FROM payments WHERE status IN ('approved', 'paid') AND created > ?2 GROUP BY d", tz, from);
      const regions = await all('SELECT region, COUNT(*) AS n FROM players GROUP BY region ORDER BY n DESC');
      const top = await all('SELECT name, wealth, cur FROM players WHERE banned = 0 ORDER BY wealth DESC LIMIT 5');
      // per source: players, new in 7 days, active in 7 days, came back the next day, paying players and revenue
      const srcs = await all(`SELECT COALESCE(p.src, 'direct') AS s, COUNT(*) AS n,
          SUM(p.created > ?1) AS n7, SUM(p.updated > ?1) AS a7,
          SUM(p.created BETWEEN ?2 AND ?3) AS rb, SUM(p.created BETWEEN ?2 AND ?3 AND p.updated > p.created + ?4) AS rk,
          SUM(COALESCE(m.usd, 0)) AS usd, SUM(m.usd IS NOT NULL) AS payers
        FROM players p LEFT JOIN (SELECT player, SUM(usd) AS usd FROM payments WHERE status IN ('approved', 'paid') GROUP BY player) m ON m.player = p.id
        GROUP BY s ORDER BY n DESC LIMIT 20`, now - 7 * D, now - 9 * D, now - 2 * D, D);
      const recent = await all('SELECT name, cur, created FROM players ORDER BY created DESC LIMIT 6');
      let feat = null;
      try { feat = await featReport(db, now); } catch { /* none yet */ }
      // gems over the last 7 days by source (in) and use (out), from the gem log; plus what active players hold
      let gem = null;
      try {
        const rows = await all(`SELECT reason, SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS gi, SUM(CASE WHEN delta < 0 THEN -delta ELSE 0 END) AS go,
            COUNT(DISTINCT player) AS p FROM gemlog WHERE created > ?1 GROUP BY reason`, now - 7 * D);
        const kindOf = r => /^(card )?payment/.test(r) ? 'bought' : r === 'vip day' ? 'vipday' : r === 'chest prize' ? 'chestprize' : r === 'streak rescue' ? 'rescue'
          : r === 'wheel spin' ? 'spin' : /^pass:.*:buy$/.test(r) ? 'passbuy' : r.split(/[ :]/)[0];
        const by = {};
        for (const r of rows) { const k = kindOf(String(r.reason || '')); const b = by[k] || (by[k] = { k, gi: 0, go: 0, p: 0 }); b.gi += r.gi || 0; b.go += r.go || 0; b.p = Math.max(b.p, r.p || 0); }
        const held = await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(gems), 0) AS g, COALESCE(SUM(paid_gems), 0) AS pg FROM players WHERE banned = 0 AND updated > ?1').bind(now - 7 * D).first();
        gem = { list: Object.values(by), act: held.n || 0, held: held.g || 0 };
      } catch { /* no gem log yet */ }
      return json({ ok: true, st, regions, days, rev, top, recent, srcs, feat, gem, today: Math.floor((now + tz) / D) });
    }
    // players the anti-cheat marked: the owner bans them or marks them as trusted (no more checks)
    if (path === 'admin/sus/list') {
      if (!(await isAdmin(env, body.key))) return json({ error: 'forbidden' }, 403);
      const { results } = await db.prepare(`SELECT id, name, wealth, cur, ac_f, ac_x, ac_t, banned FROM players
        WHERE ac_f > 0 AND trust = 0 ORDER BY banned, ac_t DESC LIMIT 60`).all();
      return json({ ok: true, list: results });
    }
    if (path === 'admin/sus/trust') {
      if (!(await isAdmin(env, body.key))) return json({ error: 'forbidden' }, 403);
      if (typeof body.id !== 'string') return json({ error: 'bad_id' }, 400);
      await db.prepare('UPDATE players SET trust = 1, ac_f = 0, ac_b = ?2 WHERE id = ?1').bind(body.id, AC_MAX).run();
      return json({ ok: true });
    }
    if (path === 'admin/ban') {
      if (!(await isAdmin(env, body.key))) return json({ error: 'forbidden' }, 403);
      if (typeof body.id !== 'string') return json({ error: 'bad_id' }, 400);
      await db.prepare('UPDATE players SET banned = ?2 WHERE id = ?1').bind(body.id, body.ban === false ? 0 : 1).run();
      return json({ ok: true });
    }
    return json({ error: 'not_found' }, 404);
  } catch (e) {
    await wdNote(db, 'srv', path, String((e && e.message) || e));
    return json({ error: 'server_error' }, 500);
  }
}

/* ------------------------------------------------------------------ */
/* Player market                                                       */
/* ------------------------------------------------------------------ */
// Must match the game (public/index.html): sector opening costs and luxury item prices.
const SECTOR_COST = [5e3, 8e4, 1.5e6, 3e7, 6e8, 1.2e10, 2.5e11, 5e12, 1e14, 2e15];
const LUX_PRICE = [2e3, 5e4, 2e6, 5e7, 3e4, 3e5, 2e6, 3e7, 4e8, 5e5, 5e8, 2e10, 8e11, 2e8, 1e9, 8e9, 6e10, 5e14, 5e5, 5e6, 2e8, 5e11, 1e17,
  3e09, 2e12, 8e15, 5e09, 3e12, 2e16, 3e13, 5e16, 4e19, 4e12, 3e15, 9e17, 6e13, 4e17, 5e20, 5000, 80000, 1.5e06, 4e07, 9e08, 3e10, 2e13, 5e17, 10000, 200000, 5e06, 1e08, 3e09, 8e10, 6e12, 4e16, 300000, 8e06, 2e08, 5e09, 1.5e11, 4e12, 9e14, 3e18, 20000, 1e07, 6e09, 2e11, 7e13, 2e16, 6e18, 1e21];
const MARKET_FEE = 0.05;           // the seller receives 95%
const MAX_OPEN = 10;               // open listings per seller
const LISTING_DAYS = 7;            // unsold items come back after this
const PRICE_MIN = 0.25, PRICE_MAX = 4;   // price must stay within this multiple of the item's value
const uid = () => crypto.randomUUID();

// Money spent on a company of this sector and level (same formula as the game).
// level upgrades, plus employees and branches when given
const coInvested = (s, L, E = 0, B = 0) => SECTOR_COST[s] * ((Math.pow(1.35, L) - 1) / 0.35 + 0.3 * (Math.pow(1.08, E) - 1) / 0.08 + 8 * (Math.pow(2.5, B) - 1) / 1.5);

function readItem(kind, raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (kind === 'co') {
    const s = Number(raw.s), L = Number(raw.L), n = cleanName(String(raw.n || '')).slice(0, 28);
    if (!Number.isInteger(s) || s < 0 || s >= SECTOR_COST.length) return null;
    const E = Number(raw.E || 0), B = Number(raw.B || 0);
    if (!Number.isInteger(L) || L < 1 || L > 400 || !n) return null;
    if (!Number.isInteger(B) || B < 0 || B > 30 || !Number.isInteger(E) || E < 0 || E > 25 * (B + 1)) return null;
    return { item: { n, s, L, E, B }, value: coInvested(s, L, E, B) };
  }
  if (kind === 'lux') {
    const i = Number(raw.i);
    if (!Number.isInteger(i) || i < 0 || i >= LUX_PRICE.length) return null;
    return { item: { i }, value: LUX_PRICE[i] };
  }
  return null;
}

// player ids of the owner's own game accounts (settings 'owner_ids', the last 5); add = a new one
async function ownerIds(db, add) {
  let ids = [];
  try { ids = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'owner_ids'").first('value')) || '[]'); } catch { ids = []; }
  if (!Array.isArray(ids)) ids = [];
  if (add && !ids.includes(add)) {
    ids = [...ids, add].slice(-5);
    await db.prepare("INSERT INTO settings (name, value) VALUES ('owner_ids', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(ids)).run();
  }
  return ids;
}

async function player(db, body) {
  const { id, token } = body;
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return null;
  if (typeof token !== 'string' || !/^[0-9a-f]{32,64}$/.test(token)) return null;
  const row = await db.prepare('SELECT id, tok, name, wealth, banned FROM players WHERE id = ?1').bind(id).first();
  if (!row || !(await tokOk(db, id, await sha256(token), row.tok))) return null;
  return row;
}

// Unsold listings older than LISTING_DAYS go back to their sellers.
async function expireOld(db) {
  const cutoff = Date.now() - LISTING_DAYS * 86400000;
  const { results } = await db.prepare("SELECT id, seller, kind, item FROM listings WHERE status = 'open' AND created < ?1 LIMIT 50").bind(cutoff).all();
  if (!results.length) return;
  const now = Date.now(), stmts = [];
  for (const l of results) {
    stmts.push(db.prepare("UPDATE listings SET status = 'expired', updated = ?2 WHERE id = ?1 AND status = 'open'").bind(l.id, now));
    stmts.push(db.prepare('INSERT INTO inbox (id, player, kind, data, created) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(uid(), l.seller, l.kind, JSON.stringify({ item: JSON.parse(l.item), why: 'expired' }), now));
  }
  await db.batch(stmts);
}

async function marketList(db, url) {
  await expireOld(db);
  const kind = ['co', 'lux'].includes(url.searchParams.get('kind')) ? url.searchParams.get('kind') : 'all';
  const where = kind === 'all' ? "l.status = 'open'" : "l.status = 'open' AND l.kind = ?1";
  const { results } = await db.prepare(
    `SELECT l.id, l.seller, l.seller_name, l.kind, l.item, l.value, l.price, l.created FROM listings l
     JOIN players p ON p.id = l.seller AND p.banned = 0
     WHERE ${where} ORDER BY l.created DESC LIMIT 150`
  ).bind(...(kind === 'all' ? [] : [kind])).all();
  return json({ listings: results.map(l => ({ ...l, item: JSON.parse(l.item) })) });
}

async function marketSell(db, body) {
  const p = await player(db, body);
  if (!p) return json({ error: 'not_yours' }, 403);
  if (p.banned) return json({ error: 'banned' }, 403);
  const got = readItem(body.kind, body.item);
  if (!got) return json({ error: 'bad_item' }, 400);
  const price = Number(body.price);
  if (!Number.isFinite(price) || price < got.value * PRICE_MIN || price > got.value * PRICE_MAX) return json({ error: 'bad_price' }, 400);
  // Nobody can list something worth more than twice the wealth the server has seen them reach.
  if (got.value > Math.max(p.wealth, 1e4) * 2) return json({ error: 'too_valuable' }, 422);
  const open = await db.prepare("SELECT COUNT(*) AS n FROM listings WHERE seller = ?1 AND status = 'open'").bind(p.id).first('n');
  if (open >= MAX_OPEN) return json({ error: 'too_many' }, 429);
  const id = uid(), now = Date.now();
  await db.prepare(`INSERT INTO listings (id, seller, seller_name, kind, item, value, price, status, created, updated)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'open', ?8, ?8)`).bind(id, p.id, p.name, body.kind, JSON.stringify(got.item), got.value, price, now).run();
  return json({ ok: true, listing: id });
}

async function marketCancel(db, body) {
  const p = await player(db, body);
  if (!p) return json({ error: 'not_yours' }, 403);
  const l = await db.prepare('SELECT id, kind, item FROM listings WHERE id = ?1 AND seller = ?2').bind(String(body.listing || ''), p.id).first();
  if (!l) return json({ error: 'not_found' }, 404);
  const r = await db.prepare("UPDATE listings SET status = 'cancelled', updated = ?2 WHERE id = ?1 AND status = 'open'").bind(l.id, Date.now()).run();
  if (!r.meta.changes) return json({ error: 'gone' }, 409);
  return json({ ok: true, kind: l.kind, item: JSON.parse(l.item) });
}

async function marketBuy(db, body) {
  const p = await player(db, body);
  if (!p) return json({ error: 'not_yours' }, 403);
  if (p.banned) return json({ error: 'banned' }, 403);
  const l = await db.prepare("SELECT * FROM listings WHERE id = ?1 AND status = 'open'").bind(String(body.listing || '')).first();
  if (!l) return json({ error: 'gone' }, 409);
  if (l.seller === p.id) return json({ error: 'own_listing' }, 400);
  // The buyer must have reached at least this much wealth on the leaderboard.
  if (l.price > p.wealth) return json({ error: 'too_poor' }, 422);
  const now = Date.now(), pay = l.price * (1 - MARKET_FEE);
  const [upd] = await db.batch([
    db.prepare("UPDATE listings SET status = 'sold', buyer = ?2, updated = ?3 WHERE id = ?1 AND status = 'open'").bind(l.id, p.id, now),
    db.prepare(`INSERT INTO inbox (id, player, kind, data, created)
      SELECT ?1, seller, 'cash', ?2, ?3 FROM listings WHERE id = ?4 AND status = 'sold' AND buyer = ?5 AND updated = ?3`)
      .bind(uid(), JSON.stringify({ amount: pay, what: l.kind, item: JSON.parse(l.item), buyer: p.name }), now, l.id, p.id),
  ]);
  if (!upd.meta.changes) return json({ error: 'gone' }, 409);
  return json({ ok: true, kind: l.kind, item: JSON.parse(l.item), price: l.price });
}

async function marketInbox(db, body) {
  const p = await player(db, body);
  if (!p) return json({ error: 'not_yours' }, 403);
  // Claim first with a one-off mark, then read what this call claimed: two calls at once never get the same item.
  const mark = Date.now() * 1000 + Math.floor(Math.random() * 1000) + 1;
  await db.prepare('UPDATE inbox SET claimed = ?2 WHERE player = ?1 AND claimed = 0').bind(p.id, mark).run();
  const { results } = await db.prepare('SELECT kind, data FROM inbox WHERE player = ?1 AND claimed = ?2').bind(p.id, mark).all();
  if (!results.length) return json({ items: [] });
  const items = results.map(r => ({ kind: r.kind, ...JSON.parse(r.data) }));
  // Credit the value received, so the leaderboard's growth check lets it through.
  const credit = items.reduce((a, it) => a + (it.kind === 'cash' ? it.amount
    : it.kind === 'co' ? coInvested(it.item.s, it.item.L, it.item.E, it.item.B) : it.kind === 'lux' ? LUX_PRICE[it.item.i] : 0), 0);
  await db.prepare('UPDATE players SET grants = grants + ?2 WHERE id = ?1').bind(p.id, credit).run();
  return json({ items });
}

async function marketRemove(db, body) {
  const l = await db.prepare("SELECT id, seller, kind, item FROM listings WHERE id = ?1 AND status = 'open'").bind(String(body.listing || '')).first();
  if (!l) return json({ error: 'gone' }, 409);
  const now = Date.now();
  await db.batch([
    db.prepare("UPDATE listings SET status = 'removed', updated = ?2 WHERE id = ?1 AND status = 'open'").bind(l.id, now),
    db.prepare('INSERT INTO inbox (id, player, kind, data, created) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(uid(), l.seller, l.kind, JSON.stringify({ item: JSON.parse(l.item), why: 'removed' }), now),
  ]);
  return json({ ok: true });
}
