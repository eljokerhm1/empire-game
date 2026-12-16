// New Year event (ny1). Settings 'ny' (panel «rm» section) override NY_DEF.
// Phases by the player's local time (time zone from the currency):
//   pre   (from `pre` until local midnight of 1 January): countdown card
//   party (1 January → `end`): a gift once (`gems`), fireworks, and the New Year challenge
//   done  (3 days after `end`): the challenge results
// Challenge: a player joins the first time they open the event during the party (table ny: base = their wealth then).
// Score = growth % since then (capped at NY_CAP). After `end` (Cairo) the cron gives the best `top` players with a base of
// at least `min` the 🎆 frame and `prize` gems, once (claims 'ny:<season>'). Top-up bonus `gb` % for `gbDays` days from 1 January (Cairo).
import { pushSegment } from './push.js';

const H = 3600000, D = 24 * H;
const TZH = { egp: 2, aed: 4, sar: 3, kwd: 3, qar: 3, bhd: 3, omr: 4, usd: -5, eur: 1 };
export const NY_CAP = 1000;
export const NY_DEF = { on: 1, season: '2027', pre: '2026-12-16', end: '2027-01-07', gems: 50, gb: 25, gbDays: 3, top: 20, prize: 50, min: 100000 };

let ready = false;
async function nySetup(db) {
  if (ready) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS ny (player TEXT NOT NULL, season TEXT NOT NULL, base REAL NOT NULL, gift INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL, PRIMARY KEY (player, season))`).run();
  ready = true;
}
export async function nyCfg(db) {
  let v = {};
  try { v = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'ny'").first('value')) || '{}') || {}; } catch { v = {}; }
  return { ...NY_DEF, ...v };
}
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * D).toISOString().slice(0, 10);

export function nyPhase(cfg, cur, now) {
  const tz = TZH[cur] ?? 3, day = new Date(now + tz * H).toISOString().slice(0, 10), jan1 = cfg.season + '-01-01';
  const at = Date.parse(jan1 + 'T00:00:00Z') - tz * H;
  const phase = !cfg.on ? 'off' : day < cfg.pre ? 'off' : day < jan1 ? 'pre' : day <= cfg.end ? 'party' : day <= addDays(cfg.end, 3) ? 'done' : 'off';
  return { phase, at, day, endAt: Date.parse(addDays(cfg.end, 1) + 'T00:00:00Z') - tz * H };
}
// top-up bonus (Cairo time), for gemBonus in src/admin.js
export async function nyBonus(db) {
  try {
    const c = await nyCfg(db), p = nyPhase(c, 'egp', Date.now());
    return p.phase === 'party' && p.day < addDays(c.season + '-01-01', c.gbDays) ? c.gb : 0;
  } catch { return 0; }
}
// public part for /api/live
export async function nyLive(db) {
  const c = await nyCfg(db), p = nyPhase(c, 'egp', Date.now());
  return p.phase === 'off' ? null : { phase: p.phase, season: c.season, pre: c.pre, end: c.end };
}

const PCT = `MIN(MAX(p.wealth / n.base - 1, 0) * 100, ${NY_CAP})`;
async function board(db, cfg, n) {
  return (await db.prepare(`SELECT p.id, p.name, ROUND(${PCT}, 1) AS pct FROM ny n JOIN players p ON p.id = n.player
    WHERE n.season = ?1 AND n.base >= ?2 AND p.banned = 0 ORDER BY pct DESC, n.base DESC LIMIT ?3`).bind(cfg.season, cfg.min, n).all()).results;
}

export async function nyRoute(db, me, path, json) {
  if (!path.startsWith('ny/')) return null;
  await nySetup(db);
  const cfg = await nyCfg(db), now = Date.now();
  const p = await db.prepare('SELECT cur, wealth FROM players WHERE id = ?1').bind(me.id).first();
  const ph = nyPhase(cfg, (p && p.cur) || 'egp', now);
  if (ph.phase === 'party') {
    await db.prepare('INSERT OR IGNORE INTO ny (player, season, base, created) VALUES (?1, ?2, ?3, ?4)').bind(me.id, cfg.season, Math.max(1, (p && p.wealth) || 1), now).run();
  }
  const row = await db.prepare('SELECT base, gift FROM ny WHERE player = ?1 AND season = ?2').bind(me.id, cfg.season).first();
  const state = async () => {
    let res = null;
    try { res = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'ny_res'").first('value')) || 'null'); } catch { res = null; }
    const top = ph.phase === 'party' ? await board(db, cfg, 10) : [];
    let mine = null;
    if (row && ph.phase !== 'pre') {
      const pct = Math.min(Math.max((p.wealth / row.base - 1) * 100, 0), NY_CAP);
      const ahead = row.base >= cfg.min ? await db.prepare(`SELECT COUNT(*) AS n FROM ny n JOIN players p ON p.id = n.player
        WHERE n.season = ?1 AND n.base >= ?2 AND p.banned = 0 AND ${PCT} > ?3`).bind(cfg.season, cfg.min, pct).first('n') : null;
      mine = { pct: Math.round(pct * 10) / 10, rank: ahead == null ? 0 : ahead + 1, ok: row.base >= cfg.min };
    }
    return { ok: true, ...ph, season: cfg.season, gems: cfg.gems, gb: cfg.gb, gbDays: cfg.gbDays, top: cfg.top, prize: cfg.prize, min: cfg.min,
      gift: !!(row && row.gift), board: top.map(r => ({ name: r.name, pct: r.pct, me: r.id === me.id ? 1 : 0 })), me: mine,
      res: res && res.season === cfg.season ? res : null };
  };
  if (path === 'ny/state') return json(await state());
  if (path === 'ny/gift') {
    if (ph.phase !== 'party') return json({ error: 'not_now' }, 409);
    const r = await db.prepare('UPDATE ny SET gift = 1 WHERE player = ?1 AND season = ?2 AND gift = 0').bind(me.id, cfg.season).run();
    if (!r.meta.changes) return json({ error: 'taken' }, 409);
    await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, cfg.gems),
      db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), me.id, cfg.gems, 'new year ' + cfg.season, now)]);
    row.gift = 1;
    return json({ ...(await state()), got: cfg.gems });
  }
  return json({ error: 'not_found' }, 404);
}

// every minute (from adminCron): the countdown evening note, midnight notes per country, and the challenge prizes
export async function nyCron(db, now) {
  const cfg = await nyCfg(db);
  if (!cfg.on) return;
  await nySetup(db);
  const flag = async k => (await db.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES (?1, '1')").bind('nyf_' + cfg.season + '_' + k).run()).meta.changes === 1;
  const active = async (cur) => (await db.prepare(`SELECT id FROM players WHERE banned = 0 AND updated > ?1 ${cur ? 'AND cur = ?2' : ''} LIMIT 20000`)
    .bind(...(cur ? [now - 30 * D, cur] : [now - 30 * D])).all()).results.map(r => r.id);
  const cairo = nyPhase(cfg, 'egp', now), hour = new Date(now + 2 * H).getUTCHours();
  // 31 December evening: the countdown
  if (cairo.phase === 'pre' && cairo.at - now < 6 * H && hour >= 18 && await flag('eve')) {
    await pushSegment(db, await active(), '🎆 الليلة رأس السنة! ادخل اللعبة قبل 12 بالليل: ألعاب نارية وهدية جواهر ليك وتحدي السنة الجديدة',
      '🎆 It’s New Year’s Eve! Open the game before midnight: fireworks, a gem gift and the New Year challenge', 'ny');
  }
  // midnight in each country
  for (const cur of Object.keys(TZH)) {
    const p = nyPhase(cfg, cur, now);
    if (p.phase !== 'party' || now - p.at > 3 * H) continue;
    if (!(await flag('mid_' + cur))) continue;
    await pushSegment(db, await active(cur), `🎆 كل سنة وانت طيب! هدية ${cfg.gems} 💎 مستنياك، وتحدي السنة الجديدة بدأ: كبّر ثروتك لحد ${cfg.end.slice(8)} يناير`,
      `🎆 Happy New Year! A ${cfg.gems} 💎 gift is waiting, and the New Year challenge has begun: grow your wealth until January ${+cfg.end.slice(8)}`, 'ny');
  }
  // after the end (Cairo): prizes, once
  if (cairo.phase !== 'done' && !(cairo.phase === 'off' && cairo.day > cfg.end)) return;
  if (!(await flag('done'))) return;
  const list = await board(db, cfg, cfg.top), paid = [];
  for (const r of list) {
    const c = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(r.id, 'ny:' + cfg.season, now).run();
    if (!c.meta.changes) continue;
    const f = await db.prepare('SELECT frames FROM players WHERE id = ?1').bind(r.id).first('frames');
    let fr = [];
    try { fr = JSON.parse(f || '[]'); } catch { fr = []; }
    if (!fr.includes('ny')) fr.push('ny');
    await db.batch([db.prepare('UPDATE players SET gems = gems + ?2, frames = ?3 WHERE id = ?1').bind(r.id, cfg.prize, JSON.stringify(fr)),
      db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), r.id, cfg.prize, 'new year challenge ' + cfg.season, now)]);
    paid.push(r);
  }
  await db.prepare("INSERT INTO settings (name, value) VALUES ('ny_res', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1")
    .bind(JSON.stringify({ season: cfg.season, list: list.slice(0, 10).map(r => ({ name: r.name, pct: r.pct })) })).run();
  if (paid.length) await pushSegment(db, paid.map(r => r.id), `🎆 مبروك! انت من أبطال تحدي السنة الجديدة: كسبت ${cfg.prize} 💎 وإطار 🎆 تلبسه من المتجر`,
    `🎆 Congratulations! You are a New Year challenge champion: ${cfg.prize} 💎 and the 🎆 frame, wear it from the shop`, 'ny');
}

// owner side (src/admin.js): ny/get, ny/set {cfg}
export async function nyAdmin(db, op, body, json, audit) {
  await nySetup(db);
  if (op === 'ny/get') {
    const c = await nyCfg(db), ph = nyPhase(c, 'egp', Date.now());
    const st = await db.prepare('SELECT COUNT(*) AS players, COALESCE(SUM(gift), 0) AS gifts FROM ny WHERE season = ?1').bind(c.season).first();
    return json({ ok: true, cfg: c, phase: ph.phase, st, board: await board(db, c, 10) });
  }
  if (op === 'ny/set') {
    const b = body.cfg || {}, c = await nyCfg(db), dOk = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    const n = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, Math.round(x))) : d; };
    const v = {
      on: b.on === undefined ? c.on : (b.on ? 1 : 0), season: c.season,
      pre: dOk(b.pre) ? b.pre : c.pre, end: dOk(b.end) ? b.end : c.end,
      gems: n(b.gems, 0, 500, c.gems), gb: n(b.gb, 0, 200, c.gb), gbDays: n(b.gbDays, 0, 7, c.gbDays),
      top: n(b.top, 0, 100, c.top), prize: n(b.prize, 0, 1000, c.prize), min: n(b.min, 0, 1e12, c.min),
    };
    if (v.pre >= v.season + '-01-01' || v.end < v.season + '-01-01' || v.end > v.season + '-01-31') return json({ error: 'bad_input' }, 400);
    await db.prepare("INSERT INTO settings (name, value) VALUES ('ny', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(v)).run();
    await audit(db, 'ny', '', '', v).run();
    return json({ ok: true, cfg: v });
  }
  return null;
}
