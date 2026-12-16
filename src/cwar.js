// Weekly alliance war (cwar1): at the start of each week, alliances of CW_MIN+ members are paired by power
// (1st vs 2nd, 3rd vs 4th, ...). An alliance's score = the average weekly growth of its members who were in it
// before the week started (a member who did not play counts 0, one member's growth is capped at CW_CAP).
// When the week ends the cron settles it: every member of the winner gets CW_GEMS gems, both sides get a note.
import { weekOf } from './extra.js';
import { pushEvent } from './push.js';

const DAY = 86400000, WEEK = 7 * DAY;
export const CW_MIN = 3, CW_GEMS = 15, CW_CAP = 3;
const weekStart = w => w * WEEK + 4 * DAY;

let ready = false;
async function cwSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS clan_war (w INTEGER NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, an TEXT NOT NULL, bn TEXT NOT NULL,
      sa REAL NOT NULL DEFAULT 0, sb REAL NOT NULL DEFAULT 0, win TEXT NOT NULL DEFAULT '', done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (w, a))`),
    db.prepare('CREATE INDEX IF NOT EXISTS clan_war_b ON clan_war (w, b)'),
  ]);
  try { await db.prepare('ALTER TABLE clans ADD COLUMN cw_won INTEGER NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  ready = true;
}

// growth of week W for one player row (still in W, or already moved on and kept in gw_pg)
const G = `CASE WHEN p.gw_w = ?1 AND p.gw_base > 0 THEN p.wealth / p.gw_base WHEN p.gw_pw = ?1 THEN p.gw_pg ELSE 1 END`;
// average growth in % of one alliance's members for week W (members who joined before the week started)
async function cwScore(db, W, clan) {
  const r = await db.prepare(`SELECT COUNT(*) AS n, AVG(MIN(MAX(${G} - 1, 0), ${CW_CAP})) AS g FROM clan_members m JOIN players p ON p.id = m.player
    WHERE m.clan = ?2 AND m.joined < ?3 AND p.banned = 0`).bind(W, clan, weekStart(W)).first();
  return { n: (r && r.n) || 0, g: Math.round(((r && r.g) || 0) * 10000) / 100 };
}

// pair this week's alliances; called once a week (the first cron of the week), safe to repeat
async function cwPair(db, W) {
  if (await db.prepare('SELECT 1 AS x FROM clan_war WHERE w = ?1 LIMIT 1').bind(W).first('x')) return 0;
  const { results } = await db.prepare(`SELECT c.id, c.name, c.tag, COUNT(m.player) AS n, SUM(p.wealth) AS power FROM clans c
    JOIN clan_members m ON m.clan = c.id JOIN players p ON p.id = m.player AND p.banned = 0
    GROUP BY c.id HAVING n >= ?1 ORDER BY power DESC LIMIT 400`).bind(CW_MIN).all();
  const q = [], nm = c => c.name + (c.tag ? ' [' + c.tag + ']' : '');
  for (let i = 0; i + 1 < results.length; i += 2) {
    const a = results[i], b = results[i + 1];
    q.push(db.prepare('INSERT OR IGNORE INTO clan_war (w, a, b, an, bn) VALUES (?1, ?2, ?3, ?4, ?5)').bind(W, a.id, b.id, nm(a), nm(b)));
  }
  if (q.length) await db.batch(q);
  // tell the members (one note each)
  for (let i = 0; i + 1 < results.length; i += 2) {
    const a = results[i], b = results[i + 1];
    for (const [me, op] of [[a, b], [b, a]]) {
      const { results: ms } = await db.prepare('SELECT player FROM clan_members WHERE clan = ?1').bind(me.id).all();
      for (const m of ms) await pushEvent(db, m.player, 'cwgo', { n: nm(op) });
    }
  }
  return q.length;
}

// settle week W: only the call that flips `done` pays
async function cwSettle(db, W) {
  const { results } = await db.prepare('SELECT * FROM clan_war WHERE w = ?1 AND done = 0').bind(W).all();
  for (const r of results) {
    const A = await cwScore(db, W, r.a), B = await cwScore(db, W, r.b);
    const win = A.g > B.g && A.g > 0 ? r.a : B.g > A.g && B.g > 0 ? r.b : '';
    const f = await db.prepare('UPDATE clan_war SET done = 1, sa = ?3, sb = ?4, win = ?5 WHERE w = ?1 AND a = ?2 AND done = 0').bind(W, r.a, A.g, B.g, win).run();
    if (!f.meta.changes) continue;
    const ws = weekStart(W), key = 'cwar:' + W, now = Date.now();
    if (win) {
      const lose = win === r.a ? r.b : r.a, opName = win === r.a ? r.bn : r.an, myName = win === r.a ? r.an : r.bn;
      const { results: ms } = await db.prepare(`SELECT m.player FROM clan_members m JOIN players p ON p.id = m.player
        WHERE m.clan = ?1 AND m.joined < ?2 AND p.banned = 0`).bind(win, ws).all();
      const q = [db.prepare('UPDATE clans SET cw_won = cw_won + 1 WHERE id = ?1').bind(win)];
      for (const m of ms) {
        q.push(db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(m.player, key, now));
        q.push(db.prepare(`UPDATE players SET gems = gems + ?2 WHERE id = ?1 AND (SELECT created FROM claims WHERE player = ?1 AND key = ?3) = ?4`).bind(m.player, CW_GEMS, key, now));
        q.push(db.prepare(`INSERT INTO gemlog (id, player, delta, reason, created) SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT created FROM claims WHERE player = ?2 AND key = ?6) = ?5`)
          .bind(crypto.randomUUID(), m.player, CW_GEMS, 'clan war ' + W, now, key));
      }
      for (let i = 0; i < q.length; i += 90) await db.batch(q.slice(i, i + 90));
      for (const m of ms) await pushEvent(db, m.player, 'cwwin', { n: opName, q: CW_GEMS });
      const { results: ls } = await db.prepare('SELECT player FROM clan_members WHERE clan = ?1').bind(lose).all();
      for (const m of ls) await pushEvent(db, m.player, 'cwlose', { n: myName });
    }
  }
}

// from the scheduled worker every minute: one settings read unless the week changed
export async function cwarCron(env) {
  const db = env.DB, W = weekOf(Date.now());
  const at = await db.prepare("SELECT value FROM settings WHERE name = 'cwar_w'").first('value').catch(() => null);
  if (Number(at) === W) return;
  await cwSetup(db);
  await db.prepare("INSERT INTO settings (name, value) VALUES ('cwar_w', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(String(W)).run();
  await cwSettle(db, W - 1);
  await cwPair(db, W);
}

// the war card in «my alliance»: this week's match (live scores) and last week's result
export async function cwarState(db, clan) {
  await cwSetup(db);
  const W = weekOf(Date.now());
  const row = await db.prepare('SELECT * FROM clan_war WHERE w = ?1 AND (a = ?2 OR b = ?2)').bind(W, clan).first();
  let war = null;
  if (row) {
    const meA = row.a === clan, A = await cwScore(db, W, row.a), B = await cwScore(db, W, row.b);
    war = { end: weekStart(W + 1), gems: CW_GEMS, me: { name: meA ? row.an : row.bn, g: meA ? A.g : B.g, n: meA ? A.n : B.n },
      op: { name: meA ? row.bn : row.an, g: meA ? B.g : A.g, n: meA ? B.n : A.n } };
  }
  const p = await db.prepare('SELECT * FROM clan_war WHERE w = ?1 AND (a = ?2 OR b = ?2) AND done = 1').bind(W - 1, clan).first();
  const last = p ? { won: p.win === clan, tie: !p.win, op: p.a === clan ? p.bn : p.an, me: p.a === clan ? p.sa : p.sb, them: p.a === clan ? p.sb : p.sa } : null;
  const c = await db.prepare('SELECT cw_won FROM clans WHERE id = ?1').bind(clan).first('cw_won').catch(() => 0);
  return { war, last, wins: c || 0, min: CW_MIN, gems: CW_GEMS };
}
