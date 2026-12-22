// Stock predictions (prd1) and the weekend shared event (glb1).
// Predictions: the game sends 3 picks (up/down) once a day; the server keeps them with the time. The game works out the result from the same
// chart the player sees (prices are made on the device), so the server only checks the picks were made 23h+ before and caps the prize (PRD_MAX).
// Weekend event: Friday 00:00 → Sunday 24:00 (UTC+4). Everyone adds bricks to one shared goal (cash on the device; the server caps bricks a day).
// Each stage reached pays every player with GLB_MIN+ bricks (claims 'glb:<fri>:<stage>').
import { log as gemLog } from './shop.js';
import { pushAll } from './push.js';

const DAY = 86400000, UAE = 4 * 3600000;
const dayOf = t => Math.floor((t + UAE) / DAY);
export const PRD_N = 3, PRD_WAIT = 23 * 3600000, PRD_KEEP = 7;
export const GLB_DAY = 20, GLB_MIN = 5, GLB_STAGES = [[25, 3], [50, 5], [75, 7], [100, 10]], GLB_FLOOR = 300, GLB_PER = 6, GLB_CLAIM_DAYS = 2;
export const STY_GEMS = 10;
export const GLB_THEMES = ['port', 'tower', 'hosp', 'air'];

// the weekend a time belongs to: Friday's day number, or the next Friday when outside it
export function glbWeek(now) {
  const d = dayOf(now), dow = (d + 4) % 7;          // day 0 (1 Jan 1970) was a Thursday: 0 Sun … 5 Fri, 6 Sat
  const back = dow === 5 ? 0 : dow === 6 ? 1 : dow === 0 ? 2 : -1;
  if (back >= 0) return { fri: d - back, on: true };
  const ahead = (5 - dow + 7) % 7;
  return { fri: d + ahead, on: false, last: d + ahead - 7 };
}
const friStart = fri => fri * DAY - UAE;

let ready = false;
export async function eventsSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS prd (player TEXT NOT NULL, d INTEGER NOT NULL, picks TEXT NOT NULL, t0 INTEGER NOT NULL, got INTEGER NOT NULL DEFAULT -1, PRIMARY KEY (player, d))'),
    db.prepare('CREATE TABLE IF NOT EXISTS glb (fri INTEGER PRIMARY KEY, goal INTEGER NOT NULL, total INTEGER NOT NULL DEFAULT 0, theme TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS glb_p (fri INTEGER NOT NULL, player TEXT NOT NULL, bricks INTEGER NOT NULL DEFAULT 0, d INTEGER NOT NULL DEFAULT 0, dn INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (fri, player))'),
  ]);
  ready = true;
}

async function glbRow(db, fri, make) {
  let g = await db.prepare('SELECT fri, goal, total, theme FROM glb WHERE fri = ?1').bind(fri).first();
  if (!g && make) {
    // goal grows with the players active in the last week
    const act = (await db.prepare('SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND updated > ?1').bind(Date.now() - 7 * DAY).first('n')) || 0;
    const goal = Math.max(GLB_FLOOR, Math.round(act * GLB_PER / 10) * 10);
    await db.prepare('INSERT OR IGNORE INTO glb (fri, goal, theme) VALUES (?1, ?2, ?3)').bind(fri, goal, GLB_THEMES[Math.floor(fri / 7) % GLB_THEMES.length]).run();
    g = await db.prepare('SELECT fri, goal, total, theme FROM glb WHERE fri = ?1').bind(fri).first();
  }
  return g;
}

// Friday: one notification to everyone when the weekend event opens (settings 'glb_pn' = fri)
export async function glbCron(env) {
  const db = env.DB, now = Date.now(), w = glbWeek(now);
  if (!w.on || (now + UAE) % DAY < 9 * 3600000) return;       // from 09:00 UAE on the first day
  if (dayOf(now) !== w.fri) return;
  const done = await db.prepare("SELECT value FROM settings WHERE name = 'glb_pn'").first('value').catch(() => null);
  if (String(done) === String(w.fri)) return;
  await db.prepare("INSERT INTO settings (name, value) VALUES ('glb_pn', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(String(w.fri)).run();
  await eventsSetup(db);
  await glbRow(db, w.fri, true);
  await pushAll(db, '🌍 حدث نهاية الأسبوع بدأ! كل اللاعيبة بيبنوا مع بعض، ساهم وخد جوايز كل مرحلة 🧱',
    '🌍 The weekend event is on! Everyone builds together: add bricks and collect prizes at every stage 🧱');
}

export async function eventsRoute({ db, path, body, json, player }) {
  if (!path.startsWith('prd/') && !path.startsWith('glb/') && !path.startsWith('sty/')) return null;
  const me = await player(body);
  if (!me) return json({ error: 'auth' }, 401);
  if (me.banned) return json({ error: 'banned' }, 403);
  const now = Date.now(), d = dayOf(now);

  /* ---- predictions ---- */
  if (path === 'prd/state') {
    const { results } = await db.prepare('SELECT d, picks, t0, got FROM prd WHERE player = ?1 AND d >= ?2 ORDER BY d DESC').bind(me.id, d - PRD_KEEP).all();
    return json({ day: d, sets: results.map(r => ({ d: r.d, picks: JSON.parse(r.picks), t0: r.t0, got: r.got })), wait: PRD_WAIT, n: PRD_N });
  }
  if (path === 'prd/set') {
    const picks = Array.isArray(body.picks) ? body.picks : [];
    if (picks.length !== PRD_N || !picks.every(p => Array.isArray(p) && /^[A-Z0-9]{2,6}$/.test(String(p[0])) && (p[1] === 1 || p[1] === -1)
      && Number.isFinite(+p[2]) && +p[2] > 0)) return json({ error: 'bad_input' }, 400);
    const r = await db.prepare('INSERT OR IGNORE INTO prd (player, d, picks, t0) VALUES (?1, ?2, ?3, ?4)')
      .bind(me.id, d, JSON.stringify(picks.map(p => [String(p[0]), p[1], +p[2]])), now).run();
    if (!r.meta.changes) return json({ error: 'claimed' }, 409);
    return json({ ok: true, d, t0: now });
  }
  if (path === 'prd/claim') {
    const pd = Number(body.d), n = Number(body.n);
    if (!Number.isInteger(pd) || !Number.isInteger(n) || n < 0 || n > PRD_N) return json({ error: 'bad_input' }, 400);
    const row = await db.prepare('SELECT t0, got FROM prd WHERE player = ?1 AND d = ?2').bind(me.id, pd).first();
    if (!row) return json({ error: 'not_found' }, 404);
    if (now - row.t0 < PRD_WAIT) return json({ error: 'too_early' }, 409);
    if (pd < d - PRD_KEEP) return json({ error: 'expired' }, 409);
    const u = await db.prepare('UPDATE prd SET got = ?3 WHERE player = ?1 AND d = ?2 AND got < 0').bind(me.id, pd, n).run();
    if (!u.meta.changes) return json({ error: 'claimed' }, 409);
    const gems = n + (n === PRD_N ? 2 : 0);
    if (gems) await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, gems), gemLog(db, me.id, gems, 'predict ' + pd)]);
    const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, got: gems, gems: g });
  }

  /* ---- story of the week: the last chapter opens on Friday (5th day from Monday); 10 gems once a week ---- */
  if (path === 'sty/claim') {
    const w = Math.floor((d + 3) / 7), dow = (d + 3) % 7;          // Monday = 0
    if (Number(body.w) !== w) return json({ error: 'bad_input' }, 400);
    if (dow < 4) return json({ error: 'too_early' }, 409);
    const c = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(me.id, 'sty:' + w, now).run();
    if (!c.meta.changes) return json({ error: 'claimed' }, 409);
    await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, STY_GEMS), gemLog(db, me.id, STY_GEMS, 'story ' + w)]);
    const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, got: STY_GEMS, gems: g });
  }

  /* ---- weekend event ---- */
  const w = glbWeek(now);
  // after the weekend, prizes of the last one can still be collected for GLB_CLAIM_DAYS days
  const lastFri = w.on ? w.fri : w.last;
  const claimOpen = w.on || d < lastFri + 3 + GLB_CLAIM_DAYS;
  const fri = w.on ? w.fri : lastFri;
  if (path === 'glb/give') {
    if (!w.on) return json({ error: 'closed' }, 409);
    const n = Number(body.n);
    if (!Number.isInteger(n) || n < 1 || n > 5) return json({ error: 'bad_input' }, 400);
    await glbRow(db, w.fri, true);
    await db.prepare('INSERT OR IGNORE INTO glb_p (fri, player) VALUES (?1, ?2)').bind(w.fri, me.id).run();
    const u = await db.prepare(`UPDATE glb_p SET bricks = bricks + ?3, dn = CASE WHEN d = ?4 THEN dn + ?3 ELSE ?3 END, d = ?4, at = ?5
      WHERE fri = ?1 AND player = ?2 AND (CASE WHEN d = ?4 THEN dn ELSE 0 END) + ?3 <= ?6`).bind(w.fri, me.id, n, d, now, GLB_DAY).run();
    if (!u.meta.changes) return json({ error: 'limit', max: GLB_DAY }, 429);
    await db.prepare('UPDATE glb SET total = total + ?2 WHERE fri = ?1').bind(w.fri, n).run();
  }
  if (path === 'glb/state' || path === 'glb/give' || path === 'glb/claim') {
    const g = await glbRow(db, fri, w.on);
    const mine = g ? await db.prepare('SELECT bricks, d, dn FROM glb_p WHERE fri = ?1 AND player = ?2').bind(fri, me.id).first() : null;
    const bricks = mine ? mine.bricks : 0, today = mine && mine.d === d ? mine.dn : 0;
    const { results: paid } = await db.prepare('SELECT key FROM claims WHERE player = ?1 AND key LIKE ?2').bind(me.id, 'glb:' + fri + ':%').all();
    const pset = new Set(paid.map(r => r.key));
    const pct = g ? Math.min(100, Math.floor(g.total * 100 / g.goal)) : 0;
    const stages = GLB_STAGES.map(([p, gems], i) => ({ p, gems, ok: pct >= p, paid: pset.has(`glb:${fri}:${i}`), i }));
    const ready = claimOpen && bricks >= GLB_MIN ? stages.filter(s => s.ok && !s.paid) : [];
    if (path === 'glb/claim') {
      let got = 0;
      for (const s of ready) {
        const c = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(me.id, `glb:${fri}:${s.i}`, now).run();
        if (c.meta.changes) got += s.gems;
      }
      if (!got) return json({ error: 'nothing' }, 409);
      await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, got), gemLog(db, me.id, got, 'weekend ' + fri)]);
      const gm = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
      return json({ ok: true, got, gems: gm });
    }
    const { results: top } = g ? await db.prepare(`SELECT p.name, x.bricks FROM glb_p x JOIN players p ON p.id = x.player AND p.banned = 0
      WHERE x.fri = ?1 AND x.bricks > 0 ORDER BY x.bricks DESC, x.at ASC LIMIT 10`).bind(fri).all() : { results: [] };
    const n = g ? (await db.prepare('SELECT COUNT(*) AS n FROM glb_p WHERE fri = ?1 AND bricks > 0').bind(fri).first('n')) : 0;
    return json({ on: w.on, fri, theme: g ? g.theme : GLB_THEMES[Math.floor(w.fri / 7) % GLB_THEMES.length], goal: g ? g.goal : 0, total: g ? g.total : 0, pct,
      starts: friStart(w.fri), ends: friStart(fri) + 3 * DAY, claimEnds: friStart(lastFri) + (3 + GLB_CLAIM_DAYS) * DAY, bricks, today, dayMax: GLB_DAY, min: GLB_MIN,
      stages, ready: ready.reduce((a, s) => a + s.gems, 0), top, n, ...(path === 'glb/give' ? { ok: true } : {}) });
  }
  return json({ error: 'not_found' }, 404);
}
