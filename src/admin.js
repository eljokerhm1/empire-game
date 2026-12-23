// Owner's control panel (public/admin.html). Every call needs the admin key; every change is written to admin_log.
//
//   GET  /api/live                         live game settings every game reads (event, gem bonus, maintenance, chat)
//   POST /api/admin/x/feed     {key}       overview: live settings, latest players, payments, flags, admin actions
//   POST /api/admin/x/players  {key, q, sort, f, off}   search and list players
//   POST /api/admin/x/player   {key, pid}  everything about one player
//   POST /api/admin/x/act      {key, pid, op, ...}      change one player (gems, cash gift, message, VIP, ban, ...)
//   POST /api/admin/x/live     {key, live}              change live game settings
//   POST /api/admin/x/chat     {key, q}                 latest chat in every room
//   POST /api/admin/x/market   {key}                    open listings in the player market
//   POST /api/admin/x/mass     {key, op, ...}           gems to every active player
//   POST /api/admin/x/audit    {key}                    admin action log

import { nameWrite } from './names.js';
import { supAdmin } from './support.js';
import { aiAdmin } from './ai.js';
import { wdAdmin } from './watch.js';
import { resetPass } from './account.js';
import { errAdmin, errCron, errCount } from './errs.js';
import { growthAdmin, wdistAdmin, growthCron } from './growth.js';
import { fuseAdmin } from './stats.js';
import { bkAdmin, bkAge } from './backup.js';
import { tapPrices, tapPricesSet, gxPrices, gxPricesSet } from './tap.js';
import { autoKeys, autoOn } from './autopay.js';
import { mainHost, mainHostSeen } from './mig.js';
import { promoList, promoSet } from './promo.js';
import { wkAdmin } from './wkmail.js';
import { pwmAdmin } from './pwmail.js';
import { pppAdmin, STARTER } from './price.js';
import { nyAdmin, nyBonus, nyCron, nyLive } from './newyear.js';
import { abAdmin } from './ab.js';
import { rmAdmin, rmCron, rmEidBonus, rmLive } from './ramadan.js';
import { pushEvent, pushBroadcast, pushSegment, ownerAlert, ownerPrefs, ownerSub, ownerDevices, ownerFlush, ownerReport, pushAll } from './push.js';

const D = 86400000;
const VIPS = ['bronze', 'silver', 'gold', 'royal', 'diamond'];
const LIVE0 = { ev: null, gb: null, maint: null, off: [], chatOff: false, notice: null, first: { on: true, pct: 100 }, back: { on: true, pct: 50, days: 10, hours: 24 },
  // income taper (eco1): full income up to `from` best wealth, then down to `min` × income over `span` powers of ten
  eco: { from: 1e8, min: 0.3, span: 4 } };
let liveCache = null, liveAt = 0;

let ready = false;
async function adminSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY AUTOINCREMENT, created INTEGER NOT NULL, op TEXT NOT NULL,
      pid TEXT NOT NULL DEFAULT '', pname TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '')`),
    db.prepare('CREATE TABLE IF NOT EXISTS admin_note (pid TEXT PRIMARY KEY, txt TEXT NOT NULL, updated INTEGER NOT NULL)'),
    // scheduled live events: days = local weekdays '0'..'6' (Sunday = 0) or '' with a date for a one-time event
    db.prepare(`CREATE TABLE IF NOT EXISTS sched (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, cfg TEXT NOT NULL, days TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, dur REAL NOT NULL, tz REAL NOT NULL DEFAULT 0, push TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1, last TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL)`),
  ]);
  try { await db.prepare('ALTER TABLE players ADD COLUMN mute_until INTEGER NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  try { await db.prepare('ALTER TABLE players ADD COLUMN reset_at INTEGER NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  ready = true;
}

const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f\u007f<>]/g, ' ').trim().slice(0, n);
const num = (v, lo, hi, def = 0) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : def; };
const audit = (db, op, pid, pname, detail) => db.prepare('INSERT INTO admin_log (created, op, pid, pname, detail) VALUES (?1, ?2, ?3, ?4, ?5)')
  .bind(Date.now(), op, pid || '', pname || '', typeof detail === 'string' ? detail.slice(0, 300) : JSON.stringify(detail || {}).slice(0, 300));
const gemLog = (db, player, delta, reason) => db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)')
  .bind(crypto.randomUUID(), player, delta, reason, Date.now());
const all = async (db, sql, ...a) => { try { return (await db.prepare(sql).bind(...a).all()).results || []; } catch { return []; } };
const one = async (db, sql, ...a) => { try { return await db.prepare(sql).bind(...a).first(); } catch { return null; } };

// Live settings, with expired parts dropped. Cached for 20 seconds per server.
export async function liveGet(db, fresh) {
  const now = Date.now();
  if (!fresh && liveCache && now - liveAt < 20000) return liveCache;
  let v = {};
  try { v = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'live'").first('value')) || '{}') || {}; } catch { v = {}; }
  const l = { ...LIVE0, ...v };
  if (l.ev && !(l.ev.until > now)) l.ev = null;
  if (l.gb && !(l.gb.until > now)) l.gb = null;
  if (l.notice && !(l.notice.until > now)) l.notice = null;
  if (l.maint && !l.maint.on) l.maint = null;
  liveCache = l; liveAt = now;
  return l;
}
// extra gems on a purchase: the biggest of a top-up bonus event, the Eid bonus, and the first top-up offer
// (a player who never bought gems before); n = gems, why = the gem log reason
export async function gemBonus(db, gems, player, at) {
  try {
    const l = await liveGet(db);
    let pct = l.gb ? l.gb.pct : 0, why = 'topup bonus';
    const e = await rmEidBonus(db);
    if (e > pct) { pct = e; why = 'eid bonus'; }
    const ny = await nyBonus(db);
    if (ny > pct) { pct = ny; why = 'newyear bonus'; }
    // the comeback offer counts for a top-up asked for while it ran (a manual one may be approved later), once
    let back = false;
    if (player) {
      const r = await one(db, 'SELECT cb_until, cb_pct FROM players WHERE id = ?1', player);
      if (r && r.cb_until && r.cb_until >= (at || Date.now()) && r.cb_pct > pct) { pct = r.cb_pct; why = 'back bonus'; back = true; }
    }
    if (player && l.first && l.first.on && l.first.pct > pct) {
      const pg = await db.prepare('SELECT paid_gems FROM players WHERE id = ?1').bind(player).first('paid_gems');
      // the starter pack does not use up the first top-up offer
      const onlyStarter = pg && pg <= STARTER.gems && !(await db.prepare(`SELECT COUNT(*) AS n FROM payments WHERE player = ?1
        AND status IN ('approved', 'paid') AND pack != 'starter'`).bind(player).first('n'));
      if (!pg || onlyStarter) { pct = l.first.pct; why = 'first bonus'; back = false; }
    }
    if (back) await db.prepare('UPDATE players SET cb_until = 0 WHERE id = ?1').bind(player).run();
    return { n: Math.floor(gems * pct / 100), why };
  } catch { return { n: 0, why: '' }; }
}

// The game's saved state, reduced to what the owner needs to see.
function saveSummary(raw) {
  let s;
  try { s = JSON.parse(raw); } catch { return null; }
  if (!s || typeof s !== 'object') return null;
  const cnt = v => Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0;
  return {
    cash: +s.cash || 0, total: +s.total || 0, life: +s.life || 0, best: +s.best || 0, rep: +s.rep || 0, clicks: +s.clicks || 0,
    biz: Array.isArray(s.own) ? s.own.reduce((a, b) => a + (+b || 0), 0) : 0, ups: cnt(s.ups), cos: cnt(s.cos), lux: cnt(s.lux),
    stocks: s.stocks ? Object.values(s.stocks).filter(x => (x && (x.q || x.n || x)) > 0).length : 0,
    uniq: cnt(s.uniq), lang: s.lang || '', cur: s.cur || '', t: +s.t || 0, size: raw.length,
  };
}

export async function adminRoute({ db, env, path, method, body, url, json, isAdmin, payOn }) {
  if (method === 'GET' && path === 'live') {
    await adminSetup(db);
    const l = await liveGet(db);
    let rm = null;
    try { rm = await rmLive(db); } catch { /* no settings yet */ }
    // pay: false when no payment method is set up, so the game shows top-ups as under maintenance
    let pay = true;
    try { if (payOn) pay = await payOn(); } catch { /* keep it on */ }
    return json({ ev: l.ev, gb: l.gb ? { pct: l.gb.pct, until: l.gb.until } : null, maint: l.maint, off: l.off || [], pay, chatOff: !!l.chatOff, notice: l.notice,
      first: l.first && l.first.on ? { pct: l.first.pct } : null, rm, eco: l.eco, tap: await tapPrices(db).catch(() => null), host: await mainHost(db), ny: await nyLive(db).catch(() => null) });
  }
  if (method !== 'POST' || !path.startsWith('admin/x/')) return null;
  if (!(await isAdmin(body.key))) return json({ error: 'forbidden' }, 403);
  await adminSetup(db);
  const op = path.slice(8), now = Date.now();
  if (body.host) { try { await mainHostSeen(db, body.host); } catch { /* not needed */ } }
  const sx = op.startsWith('sup/') ? await supAdmin(db, op, body, json, audit) : op.startsWith('rm/') ? await rmAdmin(db, op, body, json, audit)
    : /^(ai|mod|paper)(\/|$)/.test(op) ? await aiAdmin(env, db, op, body, json, audit) : op.startsWith('wd/') ? await wdAdmin(env, db, op, body, json, audit)
    : op.startsWith('err/') ? await errAdmin(db, op, body, json, audit) : op === 'newp' ? await growthAdmin(db, op, body, json) : op === 'wdist' ? await wdistAdmin(db, body, json) : op === 'fuse' ? await fuseAdmin(db, json) : op === 'bk' ? await bkAdmin(db, body, json, audit) : /^ab(\/|$)/.test(op) ? await abAdmin(db, op, body, json, audit) : /^pwm(\/|$)/.test(op) ? await pwmAdmin(env, db, op, body, json, audit) : /^wk(\/|$)/.test(op) ? await wkAdmin(env, db, op, body, json, audit, 'https://wealth-empires.com') : /^ppp(\/|$)/.test(op) ? await pppAdmin(db, op, body, json, audit) : /^ny(\/|$)/.test(op) ? await nyAdmin(db, op, body, json, audit) : null;
  if (sx) return sx;

  // marketing (panel «mk2»): players per source with day-1 / day-7 return and money, influencer codes
  if (op === 'mkt') {
    const days = Math.max(1, Math.min(365, Math.floor(Number(body.days) || 30))), from = now - days * D;
    const { results: srcs } = await db.prepare(`SELECT COALESCE(NULLIF(p.src, ''), 'direct') AS s, COUNT(*) AS n,
        SUM(p.created < ?2) AS e1, SUM(p.created < ?2 AND p.updated > p.created + ?4) AS d1,
        SUM(p.created < ?3) AS e7, SUM(p.created < ?3 AND p.updated > p.created + 7 * ?4) AS d7,
        SUM(m.usd IS NOT NULL) AS payers, ROUND(SUM(COALESCE(m.usd, 0)), 2) AS usd
      FROM players p LEFT JOIN (SELECT player, SUM(usd) AS usd FROM payments WHERE status IN ('approved', 'paid') GROUP BY player) m ON m.player = p.id
      WHERE p.created > ?1 AND p.id NOT IN (SELECT player FROM bots) GROUP BY s ORDER BY n DESC LIMIT 40`).bind(from, now - D, now - 7 * D, D).all();
    let codes = [];
    try { codes = await promoList(db); } catch { codes = []; }
    return json({ ok: true, days, srcs, codes });
  }
  if (op === 'promo/set') {
    const r = await promoSet(db, body);
    if (r.error) return json(r, 400);
    await audit(db, 'promo', '', r.code, { gems: body.gems, cap: body.cap, days: body.days, on: body.on, name: body.name }).run();
    return json(r);
  }

  // launch checklist: what is set up and what still needs the owner (domain and legal pages are checked by the panel itself)
  if (op === 'ready') {
    const sv = async n => { try { return (await db.prepare('SELECT value FROM settings WHERE name = ?1').bind(n).first('value')) || ''; } catch { return ''; } };
    const c = async (sql, ...a) => { try { return ((await one(db, sql, ...a)) || {}).n || 0; } catch { return 0; } };
    let pm = []; try { pm = JSON.parse((await sv('pay_methods')) || '[]'); } catch { pm = []; }
    const ak = await autoKeys(env, db).catch(() => ({})), ao = autoOn(ak);
    const live = await liveGet(db, true);
    let ai = {}; try { ai = JSON.parse((await sv('ai_cfg')) || '{}'); } catch { ai = {}; }
    const key = String(env.ADMIN_KEY || (await sv('admin_key')) || '').trim();
    let oids = []; try { oids = JSON.parse((await sv('owner_ids')) || '[]'); } catch { oids = []; }
    const wdAt = +(await sv('wd_at')) || 0;
    return json({ ok: true, now, r: {
      pay: { manual: Array.isArray(pm) ? pm.length : 0, ziina: ao.ziina, paypal: ao.paypal, test: !!ak.test, off: (live.off || []).includes('pay') },
      ads: { client: await sv('ads_client'), test: (await sv('ads_test')) === '1' },
      google: !!(env.GOOGLE_CLIENT_ID || await sv('google_client_id')),
      ai: { bound: !!env.AI, guard: ai.guard !== false && ai.guard !== 0, paper: ai.paper !== false && ai.paper !== 0 },
      cron: wdAt, vapid: !!(await sv('vapid')), subs: await c('SELECT COUNT(DISTINCT player) AS n FROM push_subs'),
      owner: await ownerDevices(db).then(x => Array.isArray(x) ? x.length : (+x || 0)).catch(() => 0), oids: Array.isArray(oids) ? oids.length : 0,
      bk: await bkAge(db), err: await errCount(db), keyLen: key.length,
      pend: await c("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending'"),
      maint: !!(live.maint && (live.maint.on || live.maint === true)), off: (live.off || []).filter(x => x !== 'pay'),
      wd: await c("SELECT COUNT(*) AS n FROM wd_rep WHERE seen = 0 AND lvl = 'hi'"),
      sup: await c('SELECT COUNT(*) AS n FROM tickets WHERE a_new = 1'),
      players: await c('SELECT COUNT(*) AS n FROM players'),
    } });
  }

  if (op === 'feed') {
    const c = async (sql, ...a) => ((await one(db, sql, ...a)) || {}).n || 0;
    return json({
      ok: true, live: await liveGet(db, true), now, pay: payOn ? await payOn().catch(() => true) : true, bk: await bkAge(db),
      k: {
        online: await c('SELECT COUNT(*) AS n FROM players WHERE updated > ?1', now - 5 * 60000),
        act1: await c('SELECT COUNT(*) AS n FROM players WHERE updated > ?1', now - D),
        new1: await c('SELECT COUNT(*) AS n FROM players WHERE created > ?1 AND id NOT IN (SELECT player FROM bots)', now - D),
        players: await c('SELECT COUNT(*) AS n FROM players'),
        pend: await c("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending'"),
        sus: await c('SELECT COUNT(*) AS n FROM players WHERE ac_f > 0 AND trust = 0 AND banned = 0'),
        rev1: await c("SELECT ROUND(COALESCE(SUM(usd), 0), 2) AS n FROM payments WHERE status IN ('approved', 'paid') AND created > ?1", now - D),
        rev30: await c("SELECT ROUND(COALESCE(SUM(usd), 0), 2) AS n FROM payments WHERE status IN ('approved', 'paid') AND created > ?1", now - 30 * D),
        chat1: await c('SELECT COUNT(*) AS n FROM chat WHERE created > ?1', now - D),
        gems: await c('SELECT COALESCE(SUM(gems), 0) AS n FROM players WHERE banned = 0'),
        banned: await c('SELECT COUNT(*) AS n FROM players WHERE banned = 1'),
        subs: await c('SELECT COUNT(DISTINCT player) AS n FROM push_subs'),
        sup: await c('SELECT COUNT(*) AS n FROM tickets WHERE a_new = 1'),
        err: await errCount(db),
      },
      joined: await all(db, 'SELECT id, name, cur, src, created FROM players ORDER BY created DESC LIMIT 8'),
      pays: await all(db, 'SELECT id, player, player_name, gems, usd, method, status, created FROM payments ORDER BY created DESC LIMIT 8'),
      big: await all(db, `SELECT g.player, p.name, g.delta, g.reason, g.created FROM gemlog g LEFT JOIN players p ON p.id = g.player
        WHERE g.created > ?1 AND ABS(g.delta) >= 200 ORDER BY g.created DESC LIMIT 8`, now - 3 * D),
      log: await all(db, 'SELECT * FROM admin_log ORDER BY id DESC LIMIT 8'),
    });
  }

  if (op === 'players') {
    const q = txt(body.q, 40), off = Math.floor(num(body.off, 0, 100000));
    const SORT = { wealth: 'p.wealth DESC', nw: 'p.nw DESC', new: 'p.created DESC', seen: 'p.updated DESC', gems: 'p.gems DESC', paid: 'p.paid_gems DESC', sus: 'p.ac_t DESC' };
    const FILT = {
      all: '1', online: `p.updated > ${now - 5 * 60000}`, today: `p.created > ${now - D}`, act7: `p.updated > ${now - 7 * D}`,
      banned: 'p.banned = 1', sus: 'p.ac_f > 0 AND p.trust = 0', vip: `p.vip != '' AND p.vip_until > ${now}`,
      payers: 'p.paid_gems > 0', muted: `p.mute_until > ${now}`, acct: 'a.player IS NOT NULL', guest: 'a.player IS NULL',
    };
    const order = SORT[body.sort] || SORT.wealth, where = FILT[body.f] || FILT.all;
    const binds = [];
    let qw = '';
    if (q) { qw = ' AND (p.name LIKE ?1 OR a.uname LIKE ?1 OR p.id LIKE ?2)'; binds.push('%' + q.replace(/[%_]/g, '') + '%', q.replace(/[%_]/g, '') + '%'); }
    const list = await all(db, `SELECT p.id, p.name, p.cur, p.wealth, p.nw, p.gems, p.paid_gems, p.banned, p.ac_f, p.trust, p.created, p.updated, p.src,
        CASE WHEN p.vip_until > ${now} THEN p.vip ELSE '' END AS vip, p.mute_until, a.uname
      FROM players p LEFT JOIN accounts a ON a.player = p.id WHERE ${where}${qw} ORDER BY ${order} LIMIT 51 OFFSET ${off}`, ...binds);
    const total = ((await one(db, `SELECT COUNT(*) AS n FROM players p LEFT JOIN accounts a ON a.player = p.id WHERE ${where}${qw}`, ...binds)) || {}).n || 0;
    return json({ ok: true, list: list.slice(0, 50), more: list.length > 50, total });
  }

  if (op === 'player') {
    const pid = String(body.pid || '');
    const p = await one(db, 'SELECT * FROM players WHERE id = ?1', pid);
    if (!p) return json({ error: 'not_found' }, 404);
    delete p.tok;
    for (const k of ['cos', 'city', 'intl', 'frames', 'lux', 'skins', 'skin']) if (typeof p[k] === 'string') { try { p[k] = JSON.parse(p[k]); } catch { /* keep text */ } }
    const acc = await one(db, 'SELECT uname, email, phone, google IS NOT NULL AS google, created, fails, lock_until FROM accounts WHERE player = ?1', pid);
    const save = await one(db, 'SELECT data, updated FROM saves WHERE player = ?1', pid);
    const clan = await one(db, 'SELECT c.id, c.name, c.tag FROM clan_members m JOIN clans c ON c.id = m.clan WHERE m.player = ?1', pid);
    const inviter = await one(db, 'SELECT r.inviter, p.name FROM refs r JOIN players p ON p.id = r.inviter WHERE r.invitee = ?1', pid);
    const note = await one(db, 'SELECT txt, updated FROM admin_note WHERE pid = ?1', pid);
    return json({
      ok: true, p, acc, clan, inviter, note,
      save: save ? { ...saveSummary(save.data), updated: save.updated } : null,
      daily: await one(db, 'SELECT streak, best, claimed FROM daily WHERE player = ?1', pid),
      invited: ((await one(db, 'SELECT COUNT(*) AS n FROM refs WHERE inviter = ?1', pid)) || {}).n || 0,
      gemlog: await all(db, 'SELECT delta, reason, created FROM gemlog WHERE player = ?1 ORDER BY created DESC LIMIT 40', pid),
      pays: await all(db, 'SELECT id, pack, gems, usd, method, status, created FROM payments WHERE player = ?1 ORDER BY created DESC LIMIT 20', pid),
      chat: await all(db, 'SELECT id, room, msg, created FROM chat WHERE player = ?1 ORDER BY id DESC LIMIT 25', pid),
      inbox: ((await one(db, 'SELECT COUNT(*) AS n FROM inbox WHERE player = ?1 AND claimed = 0', pid)) || {}).n || 0,
      subs: await all(db, 'SELECT lang, created, last_sent FROM push_subs WHERE player = ?1', pid),
      sessions: ((await one(db, 'SELECT COUNT(*) AS n FROM sessions WHERE player = ?1', pid)) || {}).n || 0,
      listings: await all(db, "SELECT id, kind, price, created FROM listings WHERE seller = ?1 AND status = 'open'", pid),
      log: await all(db, 'SELECT * FROM admin_log WHERE pid = ?1 ORDER BY id DESC LIMIT 20', pid),
    });
  }

  // one player's report: who they are, how they play, money and gems, social, safety, name history (panel drawer «📄 تقرير»)
  if (op === 'preport') {
    const pid = String(body.pid || ''), now = Date.now(), D = 86400000, today = Math.floor(now / D);
    const p = await one(db, 'SELECT id, name, wealth, nw, gems, paid_gems, cur, src, created, updated, banned, ac_f, vip, vip_until, vip_mo, nm_free, nm_cards, reset_at FROM players WHERE id = ?1', pid);
    if (!p) return json({ error: 'not_found' }, 404);
    const n = async (sql, ...a) => (((await one(db, sql, ...a)) || {}).n) || 0;
    const acc = await one(db, 'SELECT uname, email, phone, google IS NOT NULL AND google != \'\' AS google, created, fails, lock_until, tmp_until FROM accounts WHERE player = ?1', pid);
    const seen = await all(db, 'SELECT d FROM seen WHERE player = ?1 ORDER BY d DESC LIMIT 400', pid);
    const days = seen.map(r => +r.d), dmax = days.length ? days[0] : 0;
    const pays = await one(db, "SELECT COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd, MIN(created) AS first, MAX(created) AS last FROM payments WHERE player = ?1 AND status = 'approved'", pid) || {};
    const gin = await all(db, 'SELECT reason, SUM(delta) AS g, COUNT(*) AS n FROM gemlog WHERE player = ?1 AND delta > 0 GROUP BY reason ORDER BY g DESC LIMIT 60', pid);
    const gout = await all(db, 'SELECT reason, -SUM(delta) AS g, COUNT(*) AS n FROM gemlog WHERE player = ?1 AND delta < 0 GROUP BY reason ORDER BY g DESC LIMIT 60', pid);
    // gem reasons carry dates/numbers ("league week 2905 #2"): group them by their words
    const grp = rows => { const m = {}; for (const r of rows) { const k = String(r.reason || '').replace(/[\d#:.-]+/g, '').replace(/\s+/g, ' ').trim() || '?'; m[k] = (m[k] || 0) + (+r.g || 0); }
      return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, g]) => ({ k, g })); };
    const feats = await all(db, 'SELECT k, SUM(n) AS n FROM feat WHERE p = ?1 AND d > ?2 GROUP BY k ORDER BY n DESC LIMIT 12', pid, today - 30);
    const perf = await one(db, 'SELECT weak, cores, mem, mob, fps, created FROM perf WHERE player = ?1 ORDER BY created DESC LIMIT 1', pid);
    const clan = await one(db, 'SELECT c.name, c.tag, m.joined FROM clan_members m JOIN clans c ON c.id = m.clan WHERE m.player = ?1', pid);
    return json({
      ok: true, now, p, acc, clan, perf,
      days: { total: days.length, d7: days.filter(d => d > dmax - 7 && dmax >= today - 1).length, d30: days.filter(d => d > today - 30).length, last: dmax },
      pays: { n: pays.n || 0, usd: Math.round((pays.usd || 0) * 100) / 100, first: pays.first || 0, last: pays.last || 0,
        pending: await n("SELECT COUNT(*) AS n FROM payments WHERE player = ?1 AND status = 'pending'", pid) },
      gems: { in: grp(gin), out: grp(gout), tin: gin.reduce((a, r) => a + (+r.g || 0), 0), tout: gout.reduce((a, r) => a + (+r.g || 0), 0) },
      social: {
        friends: await n("SELECT COUNT(*) AS n FROM friends WHERE (a = ?1 OR b = ?1) AND st = 'f'", pid),
        invited: await n('SELECT COUNT(*) AS n FROM refs WHERE inviter = ?1', pid),
        chat: await n('SELECT COUNT(*) AS n FROM chat WHERE player = ?1', pid),
        chat7: await n('SELECT COUNT(*) AS n FROM chat WHERE player = ?1 AND created > ?2', pid, now - 7 * D),
        held: await n('SELECT COUNT(*) AS n FROM chat_hold WHERE player = ?1', pid),
        tickets: await n('SELECT COUNT(*) AS n FROM tickets WHERE player = ?1', pid),
        open: await n("SELECT COUNT(*) AS n FROM tickets WHERE player = ?1 AND status != 'closed'", pid),
      },
      safety: {
        toofast: await n("SELECT COUNT(*) AS n FROM wd_ev WHERE k = 'toofast' AND key = ?1", pid),
        bots: await all(db, "SELECT k, SUM(n) AS n FROM feat WHERE p = ?1 AND k LIKE 'tap_bot_%' GROUP BY k", pid),
        actions: await all(db, 'SELECT op, COUNT(*) AS n, MAX(created) AS last FROM admin_log WHERE pid = ?1 GROUP BY op ORDER BY last DESC LIMIT 12', pid),
      },
      feats, names: await all(db, 'SELECT old, new, how, created FROM name_log WHERE player = ?1 ORDER BY id DESC LIMIT 20', pid),
    });
  }

  // temporary password for a player's account, by player id or username; the password is shown once and never logged
  if (op === 'pwreset') {
    let pid = String(body.pid || '');
    if (!pid && body.uname) pid = ((await one(db, 'SELECT player FROM accounts WHERE ukey = ?1', String(body.uname).normalize('NFKC').trim().toLowerCase())) || {}).player || '';
    const p = pid && await one(db, 'SELECT id, name FROM players WHERE id = ?1', pid);
    if (!p) return json({ error: 'not_found' }, 404);
    const r = await resetPass(db, pid);
    if (!r) return json({ error: 'no_account' }, 409);
    await audit(db, 'pwreset', pid, p.name, { uname: r.uname }).run();
    return json({ ok: true, uname: r.uname, temp: r.temp, pid, name: p.name });
  }
  // how the offers did: who saw them, who went to the shop, who paid, and the money; plus support and FAQ use
  if (op === 'offers') {
    const days = [7, 30, 60].includes(Number(body.days)) ? Number(body.days) : 30, from = now - days * D, d0 = Math.floor(from / D);
    const ev = {};
    try {
      const { results } = await db.prepare(`SELECT k, COUNT(DISTINCT p) AS u, SUM(n) AS n FROM feat WHERE d >= ?1 AND (k LIKE 'first_%' OR k LIKE 'back_%'
        OR k LIKE 'faq_%' OR k LIKE 'sup_%' OR k LIKE 'pw_%' OR k LIKE 'rm_%') GROUP BY k`).bind(d0).all();
      for (const r of results) ev[r.k] = { u: r.u || 0, n: r.n || 0 };
    } catch { /* no usage numbers yet */ }
    const { results: pays } = await db.prepare(`SELECT bonus, COUNT(*) AS n, COUNT(DISTINCT player) AS u, ROUND(COALESCE(SUM(usd), 0), 2) AS usd,
        COALESCE(SUM(bonus_gems), 0) AS g FROM payments WHERE status IN ('approved', 'paid') AND created > ?1 GROUP BY bonus`).bind(from).all();
    const pay = {};
    for (const r of pays) pay[r.bonus || 'none'] = r;
    // payers and money in the period, and how much of the money came with an offer
    const firstNew = ((await one(db, 'SELECT COUNT(*) AS n FROM players WHERE created > ?1 AND id NOT IN (SELECT player FROM bots)', from)) || {}).n || 0;
    const back = await one(db, `SELECT COUNT(*) AS n, SUM(cb_until = 0) AS used FROM players WHERE cb_at > ?1`, from) || {};
    const backBuy = await one(db, `SELECT COUNT(DISTINCT p.id) AS u, ROUND(COALESCE(SUM(m.usd), 0), 2) AS usd FROM players p JOIN payments m ON m.player = p.id
      WHERE p.cb_at > ?1 AND m.status IN ('approved', 'paid') AND m.created > p.cb_at AND m.created < p.cb_at + 30 * ?2`, from, D) || {};
    const sup = await one(db, `SELECT COUNT(*) AS n, SUM(cat = 'acc') AS acc, SUM(cat = 'pay') AS pay FROM tickets WHERE created > ?1`, from) || {};
    return json({ ok: true, days, ev, pay, firstNew, back: { got: back.n || 0, used: back.used || 0, buyers30: backBuy.u || 0, usd30: backBuy.usd || 0 }, sup });
  }
  // tap power: prices and what sold (gems spent per item, buyers, free tries, golden coins)
  if (op === 'tap' || op === 'tap/set') {
    if (op === 'tap/set') {
      const p = await tapPricesSet(db, body.prices);
      if (!p) return json({ error: 'bad_input' }, 400);
      await audit(db, 'tap', '', '', p).run();
    }
    const days = [7, 30, 60].includes(Number(body.days)) ? Number(body.days) : 30, from = now - days * D, d0 = Math.floor(from / D);
    const rows = await all(db, `SELECT CASE WHEN reason LIKE 'tapoff:%' THEN 'off' ELSE substr(reason, 5, instr(substr(reason, 5), ':') - 1) END AS k,
      COUNT(*) AS n, COUNT(DISTINCT player) AS u, -SUM(delta) AS g FROM gemlog WHERE created > ?1 AND (reason LIKE 'tap:%' OR reason LIKE 'tapoff:%') GROUP BY k`, from);
    const sold = {};
    for (const r of rows) sold[r.k] = { n: r.n || 0, u: r.u || 0, g: r.g || 0 };
    const trial = ((await one(db, "SELECT COUNT(*) AS n FROM claims WHERE key = 'taptrial' AND created > ?1", from)) || {}).n || 0;
    const ev = {};
    for (const r of await all(db, "SELECT k, COUNT(DISTINCT p) AS u, SUM(n) AS n FROM feat WHERE d >= ?1 AND (k LIKE 'tap%' OR k LIKE 'gold_%') GROUP BY k", d0)) ev[r.k] = { u: r.u || 0, n: r.n || 0 };
    return json({ ok: true, days, prices: await tapPrices(db, true), sold, trial, ev });
  }
  // cash with gems (gx1): prices the owner sets, and what sold
  if (op === 'gx' || op === 'gx/set') {
    if (op === 'gx/set') {
      const p = await gxPricesSet(db, body.prices);
      if (!p) return json({ error: 'bad_input' }, 400);
      await audit(db, 'gx', '', '', p).run();
    }
    const days = [7, 30, 60].includes(Number(body.days)) ? Number(body.days) : 30, from = now - days * D, d0 = Math.floor(from / D);
    const rows = await all(db, "SELECT substr(reason, 6) AS h, COUNT(*) AS n, COUNT(DISTINCT player) AS u, -SUM(delta) AS g FROM gemlog WHERE created > ?1 AND reason LIKE 'cash:%' GROUP BY h", from);
    const sold = {};
    for (const r of rows) sold[r.h] = { n: r.n || 0, u: r.u || 0, g: r.g || 0 };
    const op1 = (await one(db, "SELECT COUNT(DISTINCT p) AS u FROM feat WHERE d >= ?1 AND k = 'gx_open'", d0)) || {};
    return json({ ok: true, days, prices: await gxPrices(db, true), sold, opened: op1.u || 0 });
  }
  // VIP: subscribers now, renewals, free trial funnel, gems in, and who ends soon
  if (op === 'vip') {
    const days = [7, 30, 60].includes(Number(body.days)) ? Number(body.days) : 30, from = now - days * D, d0 = Math.floor(from / D);
    const act = {};
    for (const r of await all(db, `SELECT vip, COUNT(*) AS n, SUM(vip_mo >= 2) AS st FROM players WHERE banned = 0 AND vip != '' AND vip_until > ?1
      AND NOT (vip_tr > 0 AND vip_tr = vip_until) GROUP BY vip`, now)) act[r.vip] = { n: r.n || 0, st: r.st || 0 };
    const tr = await one(db, `SELECT COUNT(*) AS n, SUM(vip_tr = vip_until AND vip_until > ?2) AS on1, SUM(vip_last > 0) AS paid FROM players WHERE vip_tr > ?1`, from, now) || {};
    const ren = await one(db, `SELECT SUM(vip_mo >= 2) AS r, SUM(vip_mo >= 1) AS all1, MAX(vip_mo) AS top FROM players WHERE vip_last > ?1`, from) || {};
    const lost = await one(db, 'SELECT COUNT(*) AS n FROM players WHERE vip_last > ?1 AND vip_last <= ?2', from, now) || {};
    const sold = {};
    for (const r of await all(db, `SELECT substr(reason, 5) AS k, COUNT(*) AS n, -SUM(delta) AS g FROM gemlog WHERE created > ?1 AND reason LIKE 'vip %'
      AND reason NOT IN ('vip day', 'vip upgrade refund') GROUP BY k`, from)) {
      const [t, o] = String(r.k).split(' '), x = sold[t] || (sold[t] = { n: 0, g: 0, off: 0 });
      x.n += r.n || 0; x.g += r.g || 0; if (o) x.off += r.n || 0;
    }
    const refund = ((await one(db, "SELECT SUM(delta) AS g FROM gemlog WHERE created > ?1 AND reason = 'vip upgrade refund'", from)) || {}).g || 0;
    const soon = await all(db, `SELECT id, name, vip, vip_until, vip_mo FROM players WHERE banned = 0 AND vip != '' AND vip_until > ?1 AND vip_until < ?2
      AND NOT (vip_tr > 0 AND vip_tr = vip_until) ORDER BY vip_until LIMIT 30`, now, now + 3 * D);
    const ev = {};
    for (const r of await all(db, "SELECT k, COUNT(DISTINCT p) AS u FROM feat WHERE d >= ?1 AND (k LIKE 'vtr_%' OR k LIKE 'vip_%') GROUP BY k", d0)) ev[r.k] = r.u || 0;
    return json({ ok: true, days, act, trial: { n: tr.n || 0, on: tr.on1 || 0, paid: tr.paid || 0 },
      ren: { r: ren.r || 0, all: ren.all1 || 0, top: ren.top || 0 }, lost: lost.n || 0, sold, refund, soon, ev });
  }
  if (op === 'act') {
    const pid = String(body.pid || '');
    const p = await one(db, 'SELECT id, name, gems, nw, wealth, banned FROM players WHERE id = ?1', pid);
    if (!p) return json({ error: 'not_found' }, 404);
    const a = String(body.op || ''), msg = txt(body.msg, 300);
    const done = async (detail, extra) => { await audit(db, a, pid, p.name, detail).run(); return json({ ok: true, ...(extra || {}) }); };
    if (a === 'gems') {
      const n = Math.trunc(num(body.n, -1e6, 1e6));
      if (!n) return json({ error: 'bad_input' }, 400);
      const why = txt(body.why, 60) || (n > 0 ? 'gift' : 'removed');
      const delta = n < 0 ? -Math.min(-n, p.gems) : n;
      await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(pid, delta), gemLog(db, pid, delta, 'admin: ' + why)]);
      if (n > 0 && body.tell !== false) await db.prepare('INSERT INTO inbox (id, player, kind, data, created) VALUES (?1, ?2, ?3, ?4, ?5)')
        .bind(crypto.randomUUID(), pid, 'amsg', JSON.stringify({ msg: msg || '', gems: delta }), now).run();
      return done({ n: delta, why }, { gems: p.gems + delta });
    }
    if (a === 'cash') {
      const v = num(body.amount, 0, 1e24);
      if (!(v > 0)) return json({ error: 'bad_input' }, 400);
      await db.batch([
        db.prepare('INSERT INTO inbox (id, player, kind, data, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), pid, 'agift', JSON.stringify({ amount: v, msg }), now),
        db.prepare('UPDATE players SET grants = grants + ?2 WHERE id = ?1').bind(pid, v),
      ]);
      if (body.push) await pushEvent(db, pid, 'adm', { t: msg || '🎁' });
      return done({ amount: v, msg });
    }
    if (a === 'msg') {
      if (!msg) return json({ error: 'bad_input' }, 400);
      await db.prepare('INSERT INTO inbox (id, player, kind, data, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), pid, 'amsg', JSON.stringify({ msg }), now).run();
      if (body.push) await pushEvent(db, pid, 'adm', { t: msg });
      return done({ msg, push: !!body.push });
    }
    if (a === 'push') {
      if (!msg) return json({ error: 'bad_input' }, 400);
      await pushEvent(db, pid, 'adm', { t: msg });
      return done({ msg });
    }
    if (a === 'boost') {
      const x = num(body.x, 1, 10, 2), h = num(body.hours, 0, 24 * 30, 1);
      const until = h > 0 ? now + h * 3600000 : 0;
      await db.prepare('UPDATE players SET boost_until = ?2, boost_x = ?3 WHERE id = ?1').bind(pid, until, h > 0 ? x : 1).run();
      return done({ x, h });
    }
    if (a === 'vip') {
      const tier = VIPS.includes(body.tier) ? body.tier : '', days = num(body.days, 0, 3650, 30);
      await db.prepare('UPDATE players SET vip = ?2, vip_until = ?3 WHERE id = ?1').bind(pid, tier, tier ? now + days * D : 0).run();
      return done({ tier, days });
    }
    if (a === 'ban') {
      await db.prepare('UPDATE players SET banned = ?2 WHERE id = ?1').bind(pid, body.on === false ? 0 : 1).run();
      return done({ on: body.on !== false });
    }
    if (a === 'trust') {
      await db.prepare('UPDATE players SET trust = ?2, ac_f = 0, ac_b = 2 WHERE id = ?1').bind(pid, body.on === false ? 0 : 1).run();
      return done({ on: body.on !== false });
    }
    if (a === 'mute') {
      const h = num(body.hours, 0, 24 * 365);
      await db.prepare('UPDATE players SET mute_until = ?2 WHERE id = ?1').bind(pid, h > 0 ? now + h * 3600000 : 0).run();
      return done({ h });
    }
    if (a === 'rename') {
      const n = txt(body.name, 24);
      if (!n) return json({ error: 'bad_input' }, 400);
      await nameWrite(db, pid, p.name, n, 'owner');
      return done({ from: p.name, to: n });
    }
    // start the player over from zero: progress and holdings go; the account, name, payments, one-time rewards already
    // collected (claims) and (unless asked) gems stay.
    // The game on their devices sees reset_at on its next call to the server and starts a new save.
    if (a === 'reset') {
      const by = sql => db.prepare(sql).bind(pid);
      const gems = body.gems ? p.gems : 0;
      const q = [
        by('DELETE FROM saves WHERE player = ?1'), by('DELETE FROM daily WHERE player = ?1'),
        by('DELETE FROM ipo_hold WHERE player = ?1'), by('DELETE FROM amega_hold WHERE player = ?1'), by('DELETE FROM fund_hold WHERE player = ?1'),
        by("UPDATE listings SET status = 'cancelled' WHERE seller = ?1 AND status = 'open'"),
        db.prepare('UPDATE players SET wealth = 0, nw = 0, grants = 0, reset_at = ?2' + (gems ? ', gems = 0' : '') + ' WHERE id = ?1').bind(pid, now),
      ];
      if (gems) q.push(gemLog(db, pid, -gems, 'admin: reset'));
      await db.batch(q);
      // tables that only some servers have; a missing one is fine
      for (const sql of ['DELETE FROM rm WHERE player = ?1', 'DELETE FROM feed_state WHERE player = ?1']) { try { await by(sql).run(); } catch { /* none */ } }
      return done({ w: p.wealth, gems });
    }
    if (a === 'chatwipe') {
      const r = await db.prepare('DELETE FROM chat WHERE player = ?1').bind(pid).run();
      return done({ n: r.meta.changes || 0 }, { n: r.meta.changes || 0 });
    }
    if (a === 'kick') {
      const r = await db.prepare('DELETE FROM sessions WHERE player = ?1').bind(pid).run();
      return done({ n: r.meta.changes || 0 });
    }
    if (a === 'unlock') {
      await db.prepare('UPDATE accounts SET fails = 0, lock_until = 0 WHERE player = ?1').bind(pid).run();
      return done('');
    }
    if (a === 'note') {
      const t = txt(body.txt, 1000);
      if (t) await db.prepare('INSERT OR REPLACE INTO admin_note (pid, txt, updated) VALUES (?1, ?2, ?3)').bind(pid, t, now).run();
      else await db.prepare('DELETE FROM admin_note WHERE pid = ?1').bind(pid).run();
      return done(t.slice(0, 80));
    }
    return json({ error: 'bad_input' }, 400);
  }

  // a quick gem sale: extra gems on every top-up for a few hours, with a note to every player
  if (op === 'sale') {
    const pct = Math.round(num(body.pct, 5, 200, 50)), hours = num(body.hours, 1, 72, 2);
    await liveSet(db, { gb: { pct, hours } }, now);
    let pushed = false;
    if (body.push) {
      const h = Math.round(hours);
      await pushAll(db, `🔥 عرض الجواهر بدأ! +${pct}% جواهر زيادة على أي شحنة لمدة ${h === 1 ? 'ساعة' : h === 2 ? 'ساعتين' : h + ' ساعات'} بس`,
        `🔥 Gem sale is on! +${pct}% extra gems on every top-up for ${h === 1 ? '1 hour' : h + ' hours'} only`);
      pushed = true;
    }
    await audit(db, 'sale', '', '', { pct, hours, push: pushed }).run();
    return json({ ok: true, live: await liveGet(db, true), pushed });
  }
  if (op === 'live') {
    const b = body.live || {};
    await liveSet(db, b, now);
    await audit(db, 'live', '', '', JSON.stringify(b)).run();
    return json({ ok: true, live: await liveGet(db, true) });
  }

  /* ---- the owner's phone ---- */
  if (op === 'osub') {
    const ok = await ownerSub(db, String((body.sub && body.sub.endpoint) || body.endpoint || ''), body.on !== false, txt(body.label, 60));
    return ok ? json({ ok: true, devices: (await ownerDevices(db)).length }) : json({ error: 'bad_input' }, 400);
  }
  if (op === 'oprefs') {
    const p = await ownerPrefs(db, body.prefs);
    const dev = await ownerDevices(db), me = String(body.endpoint || '');
    return json({ ok: true, prefs: p, devices: dev.map(d => ({ label: d.label, created: d.created, me: d.ep === me })) });
  }
  // today's report so far (the same text the phone gets at 23:30); send: also push it now
  if (op === 'oreport') {
    const t = await ownerReport(db, now, await ownerPrefs(db), false);
    let sent = 0;
    if (body.send) { await ownerAlert(db, 'daily', t, '/admin.html#ov', true); sent = await ownerFlush(db, url ? url.origin : ''); }
    return json({ ok: true, text: t, sent });
  }
  if (op === 'otest') {
    await ownerAlert(db, 'test', '✅ التنبيهات شغالة على الجهاز ده', '/admin.html', true);
    const sent = await ownerFlush(db, url ? url.origin : '');
    return json({ ok: true, sent });
  }

  /* ---- scheduled events ---- */
  if (op === 'sched/list') {
    return json({ ok: true, list: (await all(db, 'SELECT * FROM sched ORDER BY enabled DESC, id DESC')).map(r => ({ ...r, cfg: JSON.parse(r.cfg || '{}'), push: r.push ? JSON.parse(r.push) : null, next: schedNext(r, now) })) });
  }
  if (op === 'sched/add') {
    const s = body.s || {}, kind = ['ev', 'gb', 'notice'].includes(s.kind) ? s.kind : '';
    const at = /^([01]\d|2[0-3]):[0-5]\d$/.test(s.at || '') ? s.at : '';
    const days = [...new Set(String(s.days || '').replace(/[^0-6]/g, ''))].sort().join('');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(s.date || '') ? s.date : '';
    if (!kind || !at || (!days && !date)) return json({ error: 'bad_input' }, 400);
    const c = s.cfg || {};
    const cfg = kind === 'ev' ? { x: num(c.x, 1.1, 10, 2), ar: txt(c.ar, 120), en: txt(c.en, 120) }
      : kind === 'gb' ? { pct: Math.round(num(c.pct, 1, 300, 20)) } : { ar: txt(c.ar, 160), en: txt(c.en, 160) };
    if (kind === 'notice' && !cfg.ar && !cfg.en) return json({ error: 'bad_input' }, 400);
    const push = s.push && (txt(s.push.ar, 200) || txt(s.push.en, 200)) ? JSON.stringify({ ar: txt(s.push.ar, 200), en: txt(s.push.en, 200) }) : '';
    const dur = num(s.dur, 0.25, 24 * 14, 6), tz = num(s.tz, -12, 14, 2);
    await db.prepare('INSERT INTO sched (kind, cfg, days, date, at, dur, tz, push, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
      .bind(kind, JSON.stringify(cfg), days ? days : '', days ? '' : date, at, dur, tz, push, now).run();
    await audit(db, 'sched', '', '', { add: kind, days, date, at, dur, cfg }).run();
    return json({ ok: true });
  }
  if (op === 'sched/set') {
    const id = Math.floor(num(body.id, 0, 1e9));
    if (body.del) await db.prepare('DELETE FROM sched WHERE id = ?1').bind(id).run();
    else await db.prepare('UPDATE sched SET enabled = ?2 WHERE id = ?1').bind(id, body.on ? 1 : 0).run();
    await audit(db, 'sched', '', '', { id, del: !!body.del, on: !!body.on }).run();
    return json({ ok: true });
  }

  /* ---- a message (and maybe gems) to one group of players ---- */
  if (op === 'seg') {
    const w = segWhere(String(body.seg || ''), now);
    if (!w) return json({ error: 'bad_input' }, 400);
    const ids = (await all(db, `SELECT p.id FROM players p WHERE p.banned = 0 AND ${w} LIMIT 20000`)).map(r => r.id);
    const devices = ids.length ? ((await one(db, `SELECT COUNT(*) AS n FROM push_subs WHERE player IN (SELECT p.id FROM players p WHERE p.banned = 0 AND ${w})`)) || {}).n || 0 : 0;
    if (!body.send) return json({ ok: true, players: ids.length, devices });
    const ar = txt(body.ar, 200), en = txt(body.en, 200), gems = Math.trunc(num(body.gems, 0, 10000)), go = /^[a-z]{1,12}$/.test(body.go || '') ? body.go : '';
    if (!ar && !en) return json({ error: 'bad_input' }, 400);
    if (!ids.length) return json({ ok: true, players: 0, pushed: 0 });
    const pushed = await pushSegment(db, ids, ar, en, go);
    if (gems > 0 || body.inbox) {
      const data = JSON.stringify({ msg: ar || en, msg_en: en || ar, ...(gems > 0 ? { gems } : {}) });
      for (let i = 0; i < ids.length; i += 90) {
        const part = ids.slice(i, i + 90), qs = part.map((_, j) => '?' + (j + 3)).join(',');
        const q = [db.prepare(`INSERT INTO inbox (id, player, kind, data, created) SELECT lower(hex(randomblob(16))), id, 'amsg', ?1, ?2 FROM players WHERE id IN (${qs})`).bind(data, now, ...part)];
        if (gems > 0) q.push(
          db.prepare(`UPDATE players SET gems = gems + ?1 WHERE id IN (${qs.replace(/\?(\d+)/g, (m, n) => '?' + (n - 1))})`).bind(gems, ...part),
          db.prepare(`INSERT INTO gemlog (id, player, delta, reason, created) SELECT lower(hex(randomblob(16))), id, ?1, ?2, ?3 FROM players WHERE id IN (${qs.replace(/\?(\d+)/g, (m, n) => '?' + (+n + 1))})`).bind(gems, 'admin: group ' + body.seg, now, ...part));
        await db.batch(q);
      }
    }
    await audit(db, 'seg', '', '', { seg: body.seg, n: ids.length, pushed, gems, msg: ar || en }).run();
    return json({ ok: true, players: ids.length, pushed });
  }

  if (op === 'chat') {
    const q = txt(body.q, 40);
    const list = q
      ? await all(db, "SELECT id, room, player, name, msg, created FROM chat WHERE room NOT LIKE 'd:%' AND (msg LIKE ?1 OR name LIKE ?1) ORDER BY id DESC LIMIT 150", '%' + q.replace(/[%_]/g, '') + '%')
      : await all(db, "SELECT id, room, player, name, msg, created FROM chat WHERE room NOT LIKE 'd:%' ORDER BY id DESC LIMIT 150");
    return json({ ok: true, list });
  }

  if (op === 'market') {
    return json({ ok: true, list: await all(db, "SELECT id, seller, seller_name, kind, item, value, price, created FROM listings WHERE status = 'open' ORDER BY created DESC LIMIT 100") });
  }

  if (op === 'mass') {
    const days = Math.floor(num(body.days, 1, 365, 7)), n = Math.trunc(num(body.n, 1, 10000));
    if (!n) return json({ error: 'bad_input' }, 400);
    const msg = txt(body.msg, 200), why = 'admin: all ' + (txt(body.why, 40) || 'gift');
    const since = now - days * D;
    await db.batch([
      db.prepare(`INSERT INTO gemlog (id, player, delta, reason, created) SELECT lower(hex(randomblob(16))), id, ?1, ?2, ?3 FROM players WHERE banned = 0 AND updated > ?4`).bind(n, why, now, since),
      db.prepare(`INSERT INTO inbox (id, player, kind, data, created) SELECT lower(hex(randomblob(16))), id, 'amsg', ?1, ?2 FROM players WHERE banned = 0 AND updated > ?3`)
        .bind(JSON.stringify({ msg, gems: n }), now, since),
    ]);
    const r = await db.prepare('UPDATE players SET gems = gems + ?1 WHERE banned = 0 AND updated > ?2').bind(n, since).run();
    if (body.push && msg) await pushBroadcast(db, msg);
    await audit(db, 'mass', '', '', { n, days, msg, count: r.meta.changes || 0 }).run();
    return json({ ok: true, count: r.meta.changes || 0 });
  }

  if (op === 'audit') {
    const off = Math.floor(num(body.off, 0, 100000));
    return json({ ok: true, list: await all(db, `SELECT * FROM admin_log ORDER BY id DESC LIMIT 100 OFFSET ${off}`) });
  }
  return json({ error: 'not_found' }, 404);
}

// change live settings (from the panel or a schedule); until = now + hours, or the time given
async function liveSet(db, b, now) {
  const cur = await liveGet(db, true), l = { ...cur };
  const till = (h, u) => u > now ? u : now + num(h, 0.1, 24 * 30, 1) * 3600000;
  if ('ev' in b) l.ev = b.ev ? { x: num(b.ev.x, 1.1, 10, 2), until: till(b.ev.hours, b.ev.until), ar: txt(b.ev.ar, 120), en: txt(b.ev.en, 120) } : null;
  if ('gb' in b) l.gb = b.gb ? { pct: Math.round(num(b.gb.pct, 1, 300, 20)), until: till(b.gb.hours, b.gb.until) } : null;
  if ('maint' in b) l.maint = b.maint ? { on: true, ar: txt(b.maint.ar, 200), en: txt(b.maint.en, 200) } : null;
  if ('chatOff' in b) l.chatOff = !!b.chatOff;
  // sections under maintenance: game tab names, plus 'pay' for top-ups
  if ('off' in b) l.off = [...new Set((Array.isArray(b.off) ? b.off : []).map(x => String(x)).filter(x => /^[a-z]{2,8}$/.test(x) && x !== 'home' && x !== 'admin'))].slice(0, 30);
  if ('notice' in b) l.notice = b.notice ? { ar: txt(b.notice.ar, 160), en: txt(b.notice.en, 160), until: till(b.notice.hours, b.notice.until) } : null;
  if ('back' in b) l.back = { on: !!(b.back && b.back.on), pct: Math.round(num(b.back && b.back.pct, 10, 300, 50)),
    days: Math.round(num(b.back && b.back.days, 3, 90, 10)), hours: Math.round(num(b.back && b.back.hours, 1, 168, 24)) };
  if ('eco' in b) l.eco = { from: num(b.eco && b.eco.from, 1e5, 1e15, 1e8), min: num(b.eco && b.eco.min, 0.1, 1, 0.3), span: num(b.eco && b.eco.span, 1, 8, 4) };
  if ('first' in b) l.first = { on: !!(b.first && b.first.on), pct: Math.round(num(b.first && b.first.pct, 10, 300, 100)) };
  await db.prepare("INSERT INTO settings (name, value) VALUES ('live', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(l)).run();
  liveCache = null;
  return l;
}

// player groups for messages; p = players
function segWhere(seg, now) {
  const S = {
    all: '1',
    away3: `p.updated BETWEEN ${now - 14 * D} AND ${now - 3 * D}`,
    away14: `p.updated BETWEEN ${now - 60 * D} AND ${now - 14 * D}`,
    new3: `p.created > ${now - 3 * D}`,
    act7: `p.updated > ${now - 7 * D}`,
    act7free: `p.updated > ${now - 7 * D} AND p.paid_gems = 0`,
    payers: 'p.paid_gems > 0',
    payaway: `p.paid_gems > 0 AND p.updated < ${now - 3 * D}`,
    vipend: `p.vip != '' AND p.vip_until BETWEEN ${now - 7 * D} AND ${now + 3 * D}`,
    egypt: "p.region = 'egypt'", gulf: "p.region = 'gulf'", west: "p.region = 'west'",
    top100: 'p.id IN (SELECT id FROM players WHERE banned = 0 ORDER BY wealth DESC LIMIT 100)',
    streak7: 'p.id IN (SELECT player FROM daily WHERE streak >= 7)',
    guest: 'p.id NOT IN (SELECT player FROM accounts)',
  };
  return S[seg] || null;
}

// local date (YYYY-MM-DD) and weekday of a time in a fixed offset (hours)
const localDay = (t, tz) => { const d = new Date(t + tz * 3600000); return { date: d.toISOString().slice(0, 10), wd: d.getUTCDay() }; };
// when a schedule's window starts on a local date
const startOn = (r, date) => Date.parse(date + 'T' + r.at + ':00Z') - r.tz * 3600000;
// the next time it starts (for the panel), or 0
function schedNext(r, now) {
  if (!r.enabled) return 0;
  if (r.date) { const s = startOn(r, r.date); return s + r.dur * 3600000 > now ? s : 0; }
  for (let i = -1; i < 8; i++) {
    const { date, wd } = localDay(now + i * D, r.tz);
    if (!r.days.includes(String(wd))) continue;
    const s = startOn(r, date);
    if (s + r.dur * 3600000 > now && r.last !== date) return s;
  }
  return 0;
}
// every minute: start scheduled events whose window has come (once per local day each)
export async function adminCron(db) {
  try { await adminSetup(db); } catch { return; }
  const now = Date.now();
  try { await rmCron(db, now); } catch { /* Ramadan tables not there yet */ }
  try { await nyCron(db, now); } catch { /* New Year event is extra */ }
  try { await errCron(db, now); } catch { /* none yet */ }
  try { await growthCron(db, now); } catch { /* none yet */ }
  const { results } = await db.prepare('SELECT * FROM sched WHERE enabled = 1').all();
  for (const r of results) {
    for (const back of [0, -1]) {                 // today, or a window that began yesterday and is still open
      const { date, wd } = localDay(now + back * D, r.tz);
      if (r.date ? r.date !== date : !r.days.includes(String(wd))) continue;
      const s = startOn(r, date), e = s + r.dur * 3600000;
      if (now < s || now >= e || r.last === date) continue;
      const claim = await db.prepare('UPDATE sched SET last = ?2, enabled = CASE WHEN date != \'\' THEN 0 ELSE enabled END WHERE id = ?1 AND last != ?2').bind(r.id, date).run();
      if (!claim.meta.changes) break;               // another run took it
      const cfg = JSON.parse(r.cfg || '{}');
      await liveSet(db, { [r.kind]: { ...cfg, until: e } }, now);
      await audit(db, 'sched', '', '', { run: r.id, kind: r.kind, cfg }).run();
      if (r.push) {
        try {
          const p = JSON.parse(r.push);
          const ids = (await all(db, `SELECT id FROM players WHERE banned = 0 AND updated > ?1 LIMIT 20000`, now - 30 * D)).map(x => x.id);
          await pushSegment(db, ids, p.ar, p.en, '');
        } catch { /* push is extra */ }
      }
      const what = r.kind === 'ev' ? `🚀 دخل ×${cfg.x}` : r.kind === 'gb' ? `🎁 +${cfg.pct}% جواهر على الشحن` : '📌 بانر';
      await ownerAlert(db, 'sched', `🗓️ الحدث المتجدول بدأ: ${what} لمدة ${r.dur} ساعة`, '/admin.html#lv');
      break;
    }
  }
}

// comeback offer: a player who paid before and comes back after `days` away gets +pct% gems on one top-up for `hours`
// (at most once a month). Called from score() before it updates the player's last-seen time.
let cbReady = false;
export async function backGrant(db, id, lastSeen, now) {
  const l = await liveGet(db), b = l.back;
  if (!b || !b.on || now - lastSeen < b.days * 86400000) return null;
  if (!cbReady) {
    for (const c of ['cb_until INTEGER NOT NULL DEFAULT 0', 'cb_pct INTEGER NOT NULL DEFAULT 0', 'cb_at INTEGER NOT NULL DEFAULT 0']) {
      try { await db.prepare('ALTER TABLE players ADD COLUMN ' + c).run(); } catch { /* exists */ }
    }
    cbReady = true;
  }
  const r = await db.prepare('UPDATE players SET cb_until = ?2, cb_pct = ?3, cb_at = ?4 WHERE id = ?1 AND paid_gems > 0 AND cb_at < ?5')
    .bind(id, now + b.hours * 3600000, b.pct, now, now - 30 * 86400000).run();
  if (!r.meta.changes) return null;
  const p = await db.prepare('SELECT name FROM players WHERE id = ?1').bind(id).first();
  await ownerAlert(db, 'back', `👋 ${p ? p.name : '?'} رجع بعد ${Math.round((now - lastSeen) / 86400000)} يوم، وخد عرض الرجوع +${b.pct}%`, '/admin.html#pl');
  return { pct: b.pct, until: now + b.hours * 3600000 };
}
