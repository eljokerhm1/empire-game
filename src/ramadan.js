// Ramadan event: a gift every evening from iftar until 4 in the morning (local time by the player's currency),
// prizes at 10, 20 and 30 days, then an Eid gift ("عيدية") and a top-up bonus during Eid.
// Dates and amounts are set in the control panel (settings 'ramadan'); the moon decides, so the owner can move them.
//
//   POST /api/rm/state {id, token}   phase, today's gift, progress, Eid gift
//   POST /api/rm/iftar {id, token}   take today's iftar gift
//   POST /api/rm/eid   {id, token}   take the Eid gift (once)
// Owner side: rmAdmin(); every minute: rmCron() (iftar reminders, start and Eid notices)

import { pushSegment } from './push.js';

const H = 3600000, D = 24 * H;
// rough local time (Feb-Mar, no daylight saving then) and when the gift opens: a few minutes before sunset there
const TZH = { egp: 2, aed: 4, sar: 3, kwd: 3, qar: 3, bhd: 3, omr: 4, usd: -5, eur: 1 };
const IFTAR = { egp: '17:45', aed: '18:15', sar: '17:50', kwd: '17:30', qar: '17:25', bhd: '17:30', omr: '18:00', usd: '18:00', eur: '18:00' };
const ARAB = ['egp', 'aed', 'sar', 'kwd', 'qar', 'bhd', 'omr'];
// 1 Ramadan 1448 is expected around 8 Feb 2027 (moon sighting can move it a day)
export const RM_DEF = { on: 1, start: '2027-02-08', end: '2027-03-09', eid: 3, gems: 5, cashH: 2, eidGems: 50, eidCashH: 12, eidGb: 30 };
// prizes when the count of iftar gifts reaches these
export const RM_MS = { 10: { gems: 30 }, 20: { gems: 60, boost: 2, hours: 6 }, 30: { gems: 150, frame: 'hilal' } };

let ready = false;
async function rmSetup(db) {
  if (ready) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS rm (player TEXT NOT NULL, season TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, last TEXT NOT NULL DEFAULT '',
    eid INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (player, season))`).run();
  ready = true;
}
export async function rmCfg(db) {
  let v = {};
  try { v = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'ramadan'").first('value')) || '{}') || {}; } catch { v = {}; }
  return { ...RM_DEF, ...v };
}
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * D).toISOString().slice(0, 10);

// where a player (by currency) is in the event right now
export function rmPhase(cfg, cur, now) {
  const tz = TZH[cur] ?? 3, local = new Date(now + tz * H), hm = local.toISOString().slice(11, 16), early = local.getUTCHours() < 4;
  // after midnight and before 4 the evening before still counts (iftar to suhoor)
  const day = new Date(now + tz * H - (early ? D : 0)).toISOString().slice(0, 10);
  const iftar = IFTAR[cur] || '18:00';
  const eidEnd = addDays(cfg.end, cfg.eid);
  const phase = !cfg.on ? 'off' : day < cfg.start ? 'pre' : day <= cfg.end ? 'rm' : day <= eidEnd ? 'eid' : 'off';
  const open = phase === 'rm' && (early || hm >= iftar);
  const opensAt = Date.parse(day + 'T' + iftar + ':00Z') - tz * H;
  const dayNo = phase === 'rm' ? Math.round((Date.parse(day) - Date.parse(cfg.start)) / D) + 1 : 0;
  return { phase, day, open, opensAt, dayNo, days: Math.round((Date.parse(cfg.end) - Date.parse(cfg.start)) / D) + 1, iftar };
}
// top-up bonus while Eid runs (Cairo time), for src/admin.js gemBonus
export async function rmEidBonus(db) {
  try { const c = await rmCfg(db); return rmPhase(c, 'egp', Date.now()).phase === 'eid' ? c.eidGb : 0; } catch { return 0; }
}
// public part for /api/live
export async function rmLive(db) {
  const c = await rmCfg(db);
  const p = rmPhase(c, 'egp', Date.now());
  return c.on && p.phase !== 'off' ? { start: c.start, end: c.end, eid: c.eid, phase: p.phase, eidGb: c.eidGb } : null;
}

const gemLog = (db, player, delta, reason) => db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)')
  .bind(crypto.randomUUID(), player, delta, reason, Date.now());

export async function rmRoute({ db, path, body, json, player }) {
  if (!path.startsWith('rm/')) return null;
  await rmSetup(db);
  const me = await player(body);
  if (!me) return json({ error: 'not_yours' }, 403);
  const now = Date.now(), cfg = await rmCfg(db);
  const cur = (await db.prepare('SELECT cur FROM players WHERE id = ?1').bind(me.id).first('cur')) || 'egp';
  const ph = rmPhase(cfg, cur, now), season = cfg.start;
  await db.prepare('INSERT OR IGNORE INTO rm (player, season) VALUES (?1, ?2)').bind(me.id, season).run();
  let row = await db.prepare('SELECT n, last, eid FROM rm WHERE player = ?1 AND season = ?2').bind(me.id, season).first();
  const state = () => ({ ok: true, ...ph, n: row.n, took: row.last === ph.day, eidTook: !!row.eid, gems: cfg.gems, cashH: cfg.cashH,
    eidGems: cfg.eidGems, eidCashH: cfg.eidCashH, eidGb: cfg.eidGb, ms: RM_MS, start: cfg.start, end: cfg.end });

  if (path === 'rm/state') return json(state());

  if (path === 'rm/iftar') {
    if (ph.phase !== 'rm') return json({ error: 'not_now' }, 409);
    if (!ph.open) return json({ error: 'not_yet', at: ph.opensAt }, 409);
    const r = await db.prepare('UPDATE rm SET n = n + 1, last = ?3 WHERE player = ?1 AND season = ?2 AND last != ?3 AND n < ?4').bind(me.id, season, ph.day, ph.days).run();
    if (!r.meta.changes) return json({ error: 'taken' }, 409);
    row = await db.prepare('SELECT n, last, eid FROM rm WHERE player = ?1 AND season = ?2').bind(me.id, season).first();
    const ms = RM_MS[row.n] || null, gems = cfg.gems + (ms ? ms.gems || 0 : 0);
    const q = [db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, cfg.gems), gemLog(db, me.id, cfg.gems, 'ramadan iftar')];
    if (ms && ms.gems) q.push(db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, ms.gems), gemLog(db, me.id, ms.gems, 'ramadan day ' + row.n));
    await db.batch(q);
    if (ms && ms.boost) {
      const b = await db.prepare('SELECT boost_until, boost_x FROM players WHERE id = ?1').bind(me.id).first();
      const until = Math.max(now, b.boost_until > now ? b.boost_until : now) + ms.hours * H;
      await db.prepare('UPDATE players SET boost_until = ?2, boost_x = ?3 WHERE id = ?1').bind(me.id, until, Math.max(ms.boost, b.boost_until > now ? b.boost_x : 1)).run();
    }
    if (ms && ms.frame) {
      const f = await db.prepare('SELECT frames FROM players WHERE id = ?1').bind(me.id).first('frames');
      let list = [];
      try { list = JSON.parse(f || '[]'); } catch { list = []; }
      if (!list.includes(ms.frame)) { list.push(ms.frame); await db.prepare('UPDATE players SET frames = ?2 WHERE id = ?1').bind(me.id, JSON.stringify(list)).run(); }
    }
    return json({ ...state(), got: { gems, cashH: cfg.cashH, ms } });
  }

  if (path === 'rm/eid') {
    if (ph.phase !== 'eid') return json({ error: 'not_now' }, 409);
    const r = await db.prepare('UPDATE rm SET eid = 1 WHERE player = ?1 AND season = ?2 AND eid = 0').bind(me.id, season).run();
    if (!r.meta.changes) return json({ error: 'taken' }, 409);
    await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, cfg.eidGems), gemLog(db, me.id, cfg.eidGems, 'eid gift')]);
    row.eid = 1;
    return json({ ...state(), got: { gems: cfg.eidGems, cashH: cfg.eidCashH } });
  }
  return json({ error: 'not_found' }, 404);
}

// owner side; called from src/admin.js after the key check
export async function rmAdmin(db, op, body, json, audit) {
  await rmSetup(db);
  if (op === 'rm/get') {
    const c = await rmCfg(db), now = Date.now(), ph = rmPhase(c, 'egp', now);
    const st = await db.prepare(`SELECT COUNT(*) AS players, COALESCE(SUM(n), 0) AS gifts, SUM(last = ?2) AS today, SUM(eid) AS eid,
      SUM(n >= 10) AS m10, SUM(n >= 20) AS m20, SUM(n >= 30) AS m30 FROM rm WHERE season = ?1 AND n + eid > 0`).bind(c.start, ph.day).first();
    return json({ ok: true, cfg: c, phase: ph, st, ms: RM_MS });
  }
  if (op === 'rm/set') {
    const b = body.cfg || {}, c = await rmCfg(db), dOk = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    const n = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, Math.round(x))) : d; };
    const v = {
      on: b.on === undefined ? c.on : (b.on ? 1 : 0),
      start: dOk(b.start) ? b.start : c.start, end: dOk(b.end) ? b.end : c.end,
      eid: n(b.eid, 1, 5, c.eid), gems: n(b.gems, 0, 100, c.gems), cashH: n(b.cashH, 0, 24, c.cashH),
      eidGems: n(b.eidGems, 0, 1000, c.eidGems), eidCashH: n(b.eidCashH, 0, 48, c.eidCashH), eidGb: n(b.eidGb, 0, 200, c.eidGb),
    };
    if (v.end < v.start || (Date.parse(v.end) - Date.parse(v.start)) / D > 31) return json({ error: 'bad_input' }, 400);
    await db.prepare("INSERT INTO settings (name, value) VALUES ('ramadan', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(v)).run();
    await audit(db, 'rm', '', '', v).run();
    return json({ ok: true, cfg: v });
  }
  return null;
}

// every minute: the start notice, an iftar reminder in each country when its gift opens, and the Eid notice
export async function rmCron(db, now) {
  const cfg = await rmCfg(db);
  if (!cfg.on) return;
  await rmSetup(db);
  const flag = async k => (await db.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES (?1, '1')").bind('rmf_' + k).run()).meta.changes === 1;
  const cairo = rmPhase(cfg, 'egp', now), hour = new Date(now + 2 * H).getUTCHours();
  if (cairo.phase === 'rm' && hour >= 12 && hour < 22 && await flag(cfg.start + '_start')) {
    const ids = (await db.prepare('SELECT id FROM players WHERE banned = 0 AND updated > ?1 LIMIT 20000').bind(now - 30 * D).all()).results.map(r => r.id);
    await pushSegment(db, ids, '🌙 رمضان كريم! حدث رمضان بدأ: هدية كل يوم على الإفطار، وجوايز كبيرة لما تكمّل 10 و20 و30 يوم 🎁',
      '🌙 Ramadan Kareem! The Ramadan event has begun: a gift every evening at iftar, and big prizes at 10, 20 and 30 days 🎁', 'rm');
  }
  if (cairo.phase === 'eid' && hour >= 9 && hour < 22 && await flag(cfg.start + '_eid')) {
    const ids = (await db.prepare('SELECT id FROM players WHERE banned = 0 AND updated > ?1 LIMIT 20000').bind(now - 30 * D).all()).results.map(r => r.id);
    await pushSegment(db, ids, `🎉 عيد سعيد! عيديتك مستنياك في اللعبة، وكمان +${cfg.eidGb}% جواهر على أي شحن أيام العيد`,
      `🎉 Eid Mubarak! Your Eid gift is waiting in the game, plus +${cfg.eidGb}% gems on every top-up during Eid`, 'rm');
  }
  for (const cur of ARAB) {
    const p = rmPhase(cfg, cur, now);
    const local = new Date(now + (TZH[cur] ?? 3) * H);
    if (p.phase !== 'rm' || !p.open || local.getUTCHours() < 4 || local.getUTCHours() >= 22) continue;
    if (!(await flag(p.day + '_' + cur))) continue;
    const ids = (await db.prepare(`SELECT p.id FROM players p WHERE p.banned = 0 AND p.cur = ?1 AND p.updated > ?2
      AND p.id NOT IN (SELECT player FROM rm WHERE season = ?3 AND last = ?4) LIMIT 20000`).bind(cur, now - 14 * D, cfg.start, p.day).all()).results.map(r => r.id);
    await pushSegment(db, ids, `🌙 هدية الإفطار جاهزة! يوم ${p.dayNo} من رمضان، ادخل خدها قبل السحور 🎁`,
      `🌙 Your iftar gift is ready! Day ${p.dayNo} of Ramadan, grab it before suhoor 🎁`, 'rm');
  }
}
