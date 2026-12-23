// Tap power prices (gems) and lengths (minutes). The owner can change the prices from the admin panel
// (settings 'tap_prices'); the lengths stay fixed. 'off' is the once-a-day offer, 'trial' the one free try.
export const TAP_ITEMS = { x2: [20, 30], off: [10, 30], a1h: [30, 60], a1d: [200, 1440], trial: [0, 10], vip: [0, 30] };
export const TAP_KEYS = ['x2', 'off', 'a1h', 'a1d'];
export const TAP_AUTO = ['a1h', 'a1d', 'trial', 'vip'];
let cache = null, at = 0;
export async function tapPrices(db, fresh) {
  const now = Date.now();
  if (!fresh && cache && now - at < 20000) return cache;
  let v = {};
  try { v = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'tap_prices'").first('value')) || '{}') || {}; } catch { v = {}; }
  const out = {};
  for (const k of TAP_KEYS) { const x = Math.round(Number(v[k])); out[k] = Number.isFinite(x) && x >= 1 && x <= 5000 ? x : TAP_ITEMS[k][0]; }
  cache = out; at = now;
  return out;
}
export async function tapPricesSet(db, b) {
  const out = {};
  for (const k of TAP_KEYS) { const x = Math.round(Number(b && b[k])); if (!Number.isFinite(x) || x < 1 || x > 5000) return null; out[k] = x; }
  await db.prepare("INSERT INTO settings (name, value) VALUES ('tap_prices', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(out)).run();
  cache = null;
  return tapPrices(db, true);
}

// cash with gems (gx1): gems for h hours of income; the owner sets them from the panel (settings 'gx_prices')
export const GX_DEF = { 1: 6, 4: 20, 12: 50, 24: 90 };
let gxc = null, gxat = 0;
export async function gxPrices(db, fresh) {
  const now = Date.now();
  if (!fresh && gxc && now - gxat < 20000) return gxc;
  let v = {};
  try { v = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'gx_prices'").first('value')) || '{}') || {}; } catch { v = {}; }
  const out = {};
  for (const h of Object.keys(GX_DEF)) { const x = Math.round(Number(v[h])); out[h] = Number.isFinite(x) && x >= 1 && x <= 5000 ? x : GX_DEF[h]; }
  gxc = out; gxat = now;
  return out;
}
export async function gxPricesSet(db, b) {
  const out = {};
  for (const h of Object.keys(GX_DEF)) { const x = Math.round(Number(b && b[h])); if (!Number.isFinite(x) || x < 1 || x > 5000) return null; out[h] = x; }
  await db.prepare("INSERT INTO settings (name, value) VALUES ('gx_prices', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(out)).run();
  gxc = null;
  return gxPrices(db, true);
}

/* ---------- weekly tap tournament ----------
   Points come from the game with each score update (body.tp = {w, s}: the week and the points so far that week):
   a tap = 1 point (2 with a ×2 tap boost, 3 with ×3), the auto-tapper 1 point a second (half while closed).
   The server only lets them grow by TT_RATE a second since the last update. Players play in a league by their
   wealth when their week starts (tp_lg), so new players can win too. The first update of a new week closes the
   last one and pays the league's top 3 (only the request that moves the week can pay). */
export const TT_PRIZES = [[40, 25, 15], [60, 40, 25], [80, 50, 30]], TT_RATE = 12, TT_MIN = 300;
export const ttLeague = w => (w >= 1e13 ? 2 : w >= 1e9 ? 1 : 0);
const WEEK = 7 * 86400000, D4 = 4 * 86400000, HOUR = 3600000;
const weekOf = t => Math.floor((t - D4) / WEEK);
export const ttEnds = t => (weekOf(t) + 1) * WEEK + D4;
const ttOf = '(CASE WHEN tp_w = ?1 AND tp_lg = ?3 THEN tp_s WHEN tp_pw = ?1 AND tp_plg = ?3 THEN tp_ps ELSE 0 END)';
let ttReady = false;
export async function ttSetup(db) {
  if (ttReady) return;
  for (const col of ['tp_w INTEGER NOT NULL DEFAULT 0', 'tp_s REAL NOT NULL DEFAULT 0', 'tp_at INTEGER NOT NULL DEFAULT 0', 'tp_pw INTEGER NOT NULL DEFAULT 0',
    'tp_ps REAL NOT NULL DEFAULT 0', "tp_res TEXT NOT NULL DEFAULT ''", 'tp_lg INTEGER NOT NULL DEFAULT -1', 'tp_plg INTEGER NOT NULL DEFAULT -1', 'tp_pn INTEGER NOT NULL DEFAULT 0']) {
    try { await db.prepare('ALTER TABLE players ADD COLUMN ' + col).run(); } catch { /* exists */ }
  }
  try { await db.prepare('CREATE INDEX IF NOT EXISTS players_tp ON players (tp_w, tp_s)').run(); } catch { /* exists */ }
  ttReady = true;
}
// called from the score update; returns last week's result once (or null). push = pushEvent (for "you were passed")
export async function ttScore(db, id, tp, now, gemLog, push, name) {
  await ttSetup(db);
  const cw = weekOf(now);
  let row = await db.prepare('SELECT tp_w, tp_s, tp_at, tp_res, tp_lg, wealth, banned FROM players WHERE id = ?1').bind(id).first();
  if (!row || row.banned) return null;
  if (row.tp_w !== cw) {
    const oldLg = row.tp_lg >= 0 ? row.tp_lg : ttLeague(row.wealth), lg = ttLeague(row.wealth);
    const r = await db.prepare('UPDATE players SET tp_pw = tp_w, tp_ps = tp_s, tp_plg = ?4, tp_w = ?2, tp_s = 0, tp_at = ?3, tp_lg = ?5 WHERE id = ?1 AND tp_w != ?2')
      .bind(id, cw, now, oldLg, lg).run();
    if (r.meta.changes && row.tp_w === cw - 1 && row.tp_s >= TT_MIN) {
      const W = row.tp_w, above = await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND ${ttOf} > ?2`).bind(W, row.tp_s, oldLg).first('n');
      if (above < 3) {
        const gems = TT_PRIZES[oldLg][above], res = JSON.stringify({ w: W, rank: above + 1, s: Math.floor(row.tp_s), gems, lg: oldLg });
        await db.batch([db.prepare('UPDATE players SET gems = gems + ?2, tp_res = ?3 WHERE id = ?1').bind(id, gems, res), gemLog(db, id, gems, 'tap week ' + W + ' L' + oldLg + ' #' + (above + 1))]);
      }
    }
    row = { tp_w: cw, tp_s: 0, tp_at: now, tp_lg: lg, tp_res: (await db.prepare('SELECT tp_res FROM players WHERE id = ?1').bind(id).first('tp_res')) || '' };
  } else if (row.tp_lg < 0) {
    row.tp_lg = ttLeague(row.wealth);
    await db.prepare('UPDATE players SET tp_lg = ?2 WHERE id = ?1').bind(id, row.tp_lg).run();
  }
  if (tp && Number(tp.w) === cw && Number.isFinite(Number(tp.s))) {
    const room = Math.max(0, now - (row.tp_at || now)) / 1000 * TT_RATE + 30;
    const add = Math.max(0, Math.min(Number(tp.s) - row.tp_s, room));
    if (add > 0) {
      await db.prepare('UPDATE players SET tp_s = tp_s + ?2, tp_at = ?3 WHERE id = ?1').bind(id, add, now).run();
      // the player just passed someone in their league: tell them (not while they play, at most every 6 hours)
      if (push) {
        try {
          const v = await db.prepare(`SELECT id, updated, tp_pn FROM players WHERE banned = 0 AND tp_w = ?1 AND tp_lg = ?2 AND tp_s > ?3 AND tp_s <= ?4 AND id != ?5
            ORDER BY tp_s DESC LIMIT 1`).bind(cw, row.tp_lg, row.tp_s, row.tp_s + add, id).first();
          if (v && v.updated < now - 3 * 60000 && v.tp_pn < now - 6 * HOUR && row.tp_s + add >= 50) {
            await db.prepare('UPDATE players SET tp_pn = ?2 WHERE id = ?1').bind(v.id, now).run();
            await push(db, v.id, 'ttpass', { n: String(name || '').slice(0, 30) });
          }
        } catch { /* notes are extra */ }
      }
    } else await db.prepare('UPDATE players SET tp_at = ?2 WHERE id = ?1').bind(id, now).run();
  }
  let res = null;
  if (row.tp_res && (await db.prepare("UPDATE players SET tp_res = '' WHERE id = ?1 AND tp_res = ?2").bind(id, row.tp_res).run()).meta.changes) {
    try { res = JSON.parse(row.tp_res); } catch { /* none */ }
  }
  return res;
}
export async function ttTop(db, me, now) {
  await ttSetup(db);
  const cw = weekOf(now);
  const r = await db.prepare('SELECT tp_w, tp_s, tp_lg, wealth FROM players WHERE id = ?1').bind(me).first();
  const lg = r && r.tp_w === cw && r.tp_lg >= 0 ? r.tp_lg : ttLeague(r ? r.wealth : 0), s = r && r.tp_w === cw ? r.tp_s : 0;
  const { results } = await db.prepare('SELECT id, name, tp_s AS s FROM players WHERE banned = 0 AND tp_w = ?1 AND tp_lg = ?2 AND tp_s > 0 ORDER BY tp_s DESC LIMIT 20').bind(cw, lg).all();
  const n = await db.prepare('SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND tp_w = ?1 AND tp_lg = ?2 AND tp_s > 0').bind(cw, lg).first('n');
  const above = s > 0 ? await db.prepare('SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND tp_w = ?1 AND tp_lg = ?2 AND tp_s > ?3').bind(cw, lg, s).first('n') : null;
  return { w: cw, lg, ends: ttEnds(now), n, prizes: TT_PRIZES[lg], min: TT_MIN, players: results.map(x => ({ id: x.id, name: x.name, s: Math.floor(x.s) })),
    me: { s: Math.floor(s), rank: above == null ? 0 : above + 1 } };
}
// the day before the cup ends (once a week): the top 3 of each league hear to hold on, places 4–10 how many points they need
export async function ttWarn(db, now, push) {
  const ends = ttEnds(now);
  if (ends - now > 24 * HOUR || ends - now < 2 * HOUR) return;
  await ttSetup(db);
  const cw = weekOf(now);
  if ((await db.prepare("SELECT value FROM settings WHERE name = 'tt_warn'").first('value')) === String(cw)) return;
  await db.prepare("INSERT INTO settings (name, value) VALUES ('tt_warn', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(String(cw)).run();
  for (const lg of [0, 1, 2]) {
    const { results } = await db.prepare('SELECT id, tp_s FROM players WHERE banned = 0 AND tp_w = ?1 AND tp_lg = ?2 AND tp_s > 0 ORDER BY tp_s DESC LIMIT 10').bind(cw, lg).all();
    const third = results[2] ? results[2].tp_s : 0;
    for (let i = 0; i < results.length; i++) {
      const x = results[i];
      if (i < 3) { if (x.tp_s >= TT_MIN) await push(db, x.id, 'tttop', { n: String(i + 1) }); continue; }
      if (x.tp_s < 50) continue;
      await push(db, x.id, 'ttnear', { n: String(i + 1), q: Math.ceil(Math.max(third - x.tp_s + 1, TT_MIN - x.tp_s, 1)) });
    }
  }
}
