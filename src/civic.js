// Charity campaigns (chr1) and the player's brand (brd1).
// Charity: game cash is given on the device (like every spend); the server counts gifts (CHR_DAY a day) per cause.
// Every CHR_STEP gifts to one cause = one building (shown in the city and on the profile, +1% income each on the device, max CHR_KINDS.length).
// Brand: name + logo + colour, shown on the profile, the city and the home card. First one free, then BRD_GEMS per change.
import { log as gemLog } from './shop.js';
import { NAME_BAD } from './names.js';
import { mayorNow, frnHosted, duelWins } from './city.js';

export const CHR_KINDS = ['school', 'hosp', 'well', 'park', 'lib'];
export const CHR_STEP = 5, CHR_DAY = 3;
export const BRD_LOGOS = ['🦅', '🦁', '⭐', '💎', '🔥', '🌙', '⚡', '👑', '🐎', '🌴', '🏛️', '🚀', '🦈', '🌹', '🍀', '🎯'];
export const BRD_COLORS = ['#f5c451', '#3ddc84', '#60a5fa', '#ff6b6b', '#c084fc', '#f97316'];
export const BRD_GEMS = 50, BRD_MIN = 2, BRD_MAX = 20;
const DAY = 86400000, UAE = 4 * 3600000;
const dayOf = t => Math.floor((t + UAE) / DAY);

let ready = false;
export async function civicSetup(db) {
  if (ready) return;
  await db.prepare('CREATE TABLE IF NOT EXISTS charity (player TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (player, k))').run();
  const cols = (await db.prepare('PRAGMA table_info(players)').all()).results.map(c => c.name);
  const add = [['chr_b', 'INTEGER NOT NULL DEFAULT 0'], ['chr_d', 'INTEGER NOT NULL DEFAULT 0'], ['chr_dn', 'INTEGER NOT NULL DEFAULT 0'],
    ['brd_n', "TEXT NOT NULL DEFAULT ''"], ['brd_l', "TEXT NOT NULL DEFAULT ''"], ['brd_c', "TEXT NOT NULL DEFAULT ''"], ['brd_x', 'INTEGER NOT NULL DEFAULT 0']]
    .filter(([c]) => !cols.includes(c));
  for (const [c, t] of add) await db.prepare(`ALTER TABLE players ADD COLUMN ${c} ${t}`).run();
  ready = true;
}

// what other players see (profile, city)
export async function civicPublic(db, id) {
  const p = await db.prepare('SELECT chr_b, brd_n, brd_l, brd_c FROM players WHERE id = ?1').bind(id).first();
  if (!p) return { chr: [], brand: null, mayor: '', frn: [], duw: 0 };
  const { results } = await db.prepare('SELECT k FROM charity WHERE player = ?1 AND n >= ?2').bind(id, CHR_STEP).all();
  return { chr: results.map(r => r.k), brand: p.brd_n ? { n: p.brd_n, l: p.brd_l, c: p.brd_c } : null, mayor: await mayorNow(db, id), frn: await frnHosted(db, id), duw: await duelWins(db, id) };
}

export function brandClean(raw) {
  return String(raw || '').normalize('NFC').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
}
export function brandProblem(n) {
  const len = [...n].length;
  if (len < BRD_MIN) return 'short';
  if (len > BRD_MAX) return 'long';
  if (!/[\p{L}]/u.test(n) || !/^[\p{L}\p{N} &'.\-]+$/u.test(n)) return 'bad';
  if (/\d{5,}/.test(n) || /(https?|www\.|\.com|@)/i.test(n) || NAME_BAD.test(n)) return 'bad';
  return '';
}

export async function civicRoute({ db, path, body, json, player }) {
  if (!path.startsWith('chr/') && !path.startsWith('brd/')) return null;
  const me = await player(body);
  if (!me) return json({ error: 'auth' }, 401);
  if (me.banned) return json({ error: 'banned' }, 403);
  const d = dayOf(Date.now());

  const chrState = async () => {
    const { results: mine } = await db.prepare('SELECT k, n FROM charity WHERE player = ?1').bind(me.id).all();
    const { results: all } = await db.prepare('SELECT k, SUM(CASE WHEN n >= ?1 THEN 1 ELSE 0 END) AS b, COUNT(*) AS p FROM charity WHERE n > 0 GROUP BY k').bind(CHR_STEP).all();
    const p = await db.prepare('SELECT chr_d, chr_dn FROM players WHERE id = ?1').bind(me.id).first();
    return { kinds: CHR_KINDS, step: CHR_STEP, dayMax: CHR_DAY, today: p && p.chr_d === d ? p.chr_dn : 0,
      mine: Object.fromEntries(mine.map(r => [r.k, r.n])), all: Object.fromEntries(all.map(r => [r.k, { b: r.b, p: r.p }])) };
  };
  if (path === 'chr/state') return json(await chrState());
  if (path === 'chr/give') {
    const k = String(body.k || '');
    if (!CHR_KINDS.includes(k)) return json({ error: 'bad_input' }, 400);
    const cur = await db.prepare('SELECT n FROM charity WHERE player = ?1 AND k = ?2').bind(me.id, k).first('n');
    if ((cur || 0) >= CHR_STEP) return json({ error: 'done' }, 409);
    const u = await db.prepare(`UPDATE players SET chr_dn = CASE WHEN chr_d = ?2 THEN chr_dn + 1 ELSE 1 END, chr_d = ?2
      WHERE id = ?1 AND (chr_d != ?2 OR chr_dn < ?3)`).bind(me.id, d, CHR_DAY).run();
    if (!u.meta.changes) return json({ error: 'limit', max: CHR_DAY }, 429);
    await db.prepare('INSERT INTO charity (player, k, n) VALUES (?1, ?2, 1) ON CONFLICT (player, k) DO UPDATE SET n = MIN(n + 1, ?3)').bind(me.id, k, CHR_STEP).run();
    const b = await db.prepare('SELECT COUNT(*) AS b FROM charity WHERE player = ?1 AND n >= ?2').bind(me.id, CHR_STEP).first('b');
    await db.prepare('UPDATE players SET chr_b = ?2 WHERE id = ?1').bind(me.id, b).run();
    return json({ ok: true, built: (cur || 0) + 1 >= CHR_STEP, ...(await chrState()) });
  }

  if (path === 'brd/state') {
    const p = await db.prepare('SELECT brd_n, brd_l, brd_c, brd_x FROM players WHERE id = ?1').bind(me.id).first();
    return json({ brand: p && p.brd_n ? { n: p.brd_n, l: p.brd_l, c: p.brd_c } : null, cost: p && p.brd_x ? BRD_GEMS : 0, logos: BRD_LOGOS, colors: BRD_COLORS, min: BRD_MIN, max: BRD_MAX });
  }
  if (path === 'brd/set') {
    const n = brandClean(body.n), l = String(body.l || ''), c = String(body.c || '');
    const bad = brandProblem(n);
    if (bad) return json({ error: 'brand_' + bad }, 400);
    if (!BRD_LOGOS.includes(l) || !BRD_COLORS.includes(c)) return json({ error: 'bad_input' }, 400);
    const p = await db.prepare('SELECT brd_n, brd_l, brd_c, brd_x, gems FROM players WHERE id = ?1').bind(me.id).first();
    if (p.brd_n === n && p.brd_l === l && p.brd_c === c) return json({ ok: true, brand: { n, l, c }, gems: p.gems });
    const taken = await db.prepare('SELECT 1 AS a FROM players WHERE lower(brd_n) = lower(?1) AND id != ?2 LIMIT 1').bind(n, me.id).first('a');
    if (taken) return json({ error: 'brand_taken' }, 409);
    // only a new name costs gems; changing the logo or colour is free
    const cost = p.brd_x && p.brd_n !== n ? BRD_GEMS : 0;
    if (cost) {
      const u = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(me.id, cost).run();
      if (!u.meta.changes) return json({ error: 'no_gems', need: cost }, 402);
      await gemLog(db, me.id, -cost, 'brand name').run();
    }
    await db.prepare('UPDATE players SET brd_n = ?2, brd_l = ?3, brd_c = ?4, brd_x = 1 WHERE id = ?1').bind(me.id, n, l, c).run();
    const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, brand: { n, l, c }, gems: g, paid: cost });
  }
  return json({ error: 'not_found' }, 404);
}
