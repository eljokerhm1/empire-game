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

/* ---------- weekly tap tournament ----------
   Points come from the game with each score update (body.tp = {w, s}: the week and the points so far that week):
   a tap = 1 point (2 with a ×2 tap boost, 3 with ×3), the auto-tapper 1 point a second (half while closed).
   The server only lets them grow by TT_RATE a second since the last update. The first update of a new week
   closes the last one and pays the top 3 (only the request that moves the week can pay). */
export const TT_PRIZES = [80, 50, 30], TT_RATE = 12, TT_MIN = 300;
const WEEK = 7 * 86400000, D4 = 4 * 86400000;
const weekOf = t => Math.floor((t - D4) / WEEK);
export const ttEnds = t => (weekOf(t) + 1) * WEEK + D4;
const ttOf = '(CASE WHEN tp_w = ?1 THEN tp_s WHEN tp_pw = ?1 THEN tp_ps ELSE 0 END)';
let ttReady = false;
export async function ttSetup(db) {
  if (ttReady) return;
  for (const col of ['tp_w INTEGER NOT NULL DEFAULT 0', 'tp_s REAL NOT NULL DEFAULT 0', 'tp_at INTEGER NOT NULL DEFAULT 0', 'tp_pw INTEGER NOT NULL DEFAULT 0',
    'tp_ps REAL NOT NULL DEFAULT 0', "tp_res TEXT NOT NULL DEFAULT ''"]) {
    try { await db.prepare('ALTER TABLE players ADD COLUMN ' + col).run(); } catch { /* exists */ }
  }
  try { await db.prepare('CREATE INDEX IF NOT EXISTS players_tp ON players (tp_w, tp_s)').run(); } catch { /* exists */ }
  ttReady = true;
}
// called from the score update; returns last week's result once (or null)
export async function ttScore(db, id, tp, now, gemLog) {
  await ttSetup(db);
  const cw = weekOf(now);
  let row = await db.prepare('SELECT tp_w, tp_s, tp_at, tp_res, banned FROM players WHERE id = ?1').bind(id).first();
  if (!row) return null;
  if (row.tp_w !== cw) {
    const r = await db.prepare('UPDATE players SET tp_pw = tp_w, tp_ps = tp_s, tp_w = ?2, tp_s = 0, tp_at = ?3 WHERE id = ?1 AND tp_w != ?2').bind(id, cw, now).run();
    if (r.meta.changes && row.tp_w === cw - 1 && row.tp_s >= TT_MIN && !row.banned) {
      const W = row.tp_w, above = await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND ${ttOf} > ?2`).bind(W, row.tp_s).first('n');
      if (above < TT_PRIZES.length) {
        const gems = TT_PRIZES[above], res = JSON.stringify({ w: W, rank: above + 1, s: Math.floor(row.tp_s), gems });
        await db.batch([db.prepare('UPDATE players SET gems = gems + ?2, tp_res = ?3 WHERE id = ?1').bind(id, gems, res), gemLog(db, id, gems, 'tap week ' + W + ' #' + (above + 1))]);
      }
    }
    row = { tp_w: cw, tp_s: 0, tp_at: now, tp_res: (await db.prepare('SELECT tp_res FROM players WHERE id = ?1').bind(id).first('tp_res')) || '' };
  }
  if (tp && Number(tp.w) === cw && Number.isFinite(Number(tp.s)) && !row.banned) {
    const room = Math.max(0, now - (row.tp_at || now)) / 1000 * TT_RATE + 30;
    const add = Math.max(0, Math.min(Number(tp.s) - row.tp_s, room));
    if (add > 0) await db.prepare('UPDATE players SET tp_s = tp_s + ?2, tp_at = ?3 WHERE id = ?1').bind(id, add, now).run();
    else await db.prepare('UPDATE players SET tp_at = ?2 WHERE id = ?1').bind(id, now).run();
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
  const { results } = await db.prepare('SELECT id, name, tp_s AS s FROM players WHERE banned = 0 AND tp_w = ?1 AND tp_s > 0 ORDER BY tp_s DESC LIMIT 20').bind(cw).all();
  const n = await db.prepare('SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND tp_w = ?1 AND tp_s > 0').bind(cw).first('n');
  let mine = null;
  if (me) {
    const r = await db.prepare('SELECT tp_w, tp_s FROM players WHERE id = ?1').bind(me).first();
    const s = r && r.tp_w === cw ? r.tp_s : 0;
    const above = s > 0 ? await db.prepare('SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND tp_w = ?1 AND tp_s > ?2').bind(cw, s).first('n') : null;
    mine = { s: Math.floor(s), rank: above == null ? 0 : above + 1 };
  }
  return { w: cw, ends: ttEnds(now), n, prizes: TT_PRIZES, min: TT_MIN, players: results.map(r => ({ id: r.id, name: r.name, s: Math.floor(r.s) })), me: mine };
}
