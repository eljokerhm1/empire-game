// Weekly country cup (ccup1): countries (= the player's currency: UAE, Saudi, Egypt, Kuwait ...) race on weekly growth.
// A player's points = their wealth growth this week in % (capped at CC_CAP), for players who joined before the week started.
// A country's score = the sum of its CC_TOP best players' points, so a country of 30 strong players can beat a big one.
// The first cron of a new week settles the last one: everyone of the top 3 countries with ≥ CC_MIN points gets CC_GEMS[place]
// (claims 'ccup:<w>', gemlog 'country cup <w>', push ev_ccwin for the winning country's players).
import { weekOf } from './extra.js';
import { pushEvent } from './push.js';

const DAY = 86400000, WEEK = 7 * DAY;
const weekStart = w => w * WEEK + 4 * DAY;
export const CC_CAP = 100, CC_TOP = 50, CC_MIN = 5, CC_GEMS = [10, 6, 3], CC_PUSH = 500;
export const CC_CURS = ['aed', 'sar', 'egp', 'kwd', 'qar', 'bhd', 'omr', 'usd', 'eur'];

// points of one player row for week W (still in W, or moved on and kept in gw_pg), 0..CC_CAP
const PTS = `MIN(MAX((CASE WHEN gw_w = ?1 AND gw_base > 0 THEN wealth / gw_base WHEN gw_pw = ?1 THEN gw_pg ELSE 1 END) - 1, 0) * 100, ${CC_CAP})`;
const WHERE = `banned = 0 AND created < ?2 AND cur IN (${CC_CURS.map(c => `'${c}'`).join(',')})`;

// the board for week W: [{cur, s, n}] best first (n = players with points)
async function ccBoard(db, W) {
  const { results } = await db.prepare(`SELECT cur, ROUND(SUM(pts), 1) AS s, COUNT(*) AS n FROM (
      SELECT cur, pts, ROW_NUMBER() OVER (PARTITION BY cur ORDER BY pts DESC) AS rk FROM (SELECT cur, ${PTS} AS pts FROM players WHERE ${WHERE}) WHERE pts > 0
    ) WHERE rk <= ${CC_TOP} GROUP BY cur ORDER BY s DESC`).bind(W, weekStart(W)).all();
  const got = new Set(results.map(r => r.cur));
  return [...results, ...CC_CURS.filter(c => !got.has(c)).map(cur => ({ cur, s: 0, n: 0 }))];
}

// for the game: this week's board, my points, my country's place, last week's result
export async function ccState(db, me) {
  const W = weekOf(Date.now()), list = await ccBoard(db, W);
  const row = await db.prepare(`SELECT cur, created, ${PTS} AS pts FROM players WHERE id = ?2`).bind(W, me.id).first();
  let last = null;
  try { last = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'cc_last'").first('value')) || 'null'); } catch { last = null; }
  return {
    w: W, end: weekStart(W + 1), list, top: CC_TOP, cap: CC_CAP, min: CC_MIN, gems: CC_GEMS,
    me: row ? { cur: row.cur, pts: Math.round((row.pts || 0) * 10) / 10, fresh: row.created >= weekStart(W) ? 1 : 0, place: list.findIndex(r => r.cur === row.cur) + 1 } : null,
    last,
  };
}

// from the scheduled worker, every minute (one settings read): settle the week that just ended
export async function ccupCron(env) {
  const db = env.DB, W = weekOf(Date.now());
  const at = await db.prepare("SELECT value FROM settings WHERE name = 'cc_w'").first('value').catch(() => null);
  if (Number(at) === W) return;
  await db.prepare("INSERT INTO settings (name, value) VALUES ('cc_w', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(String(W)).run();
  if (!at) return; // first run: the cup starts this week
  const P = W - 1, board = (await ccBoard(db, P)).filter(r => r.s > 0).slice(0, 3), now = Date.now();
  for (let i = 0; i < board.length; i++) {
    const g = CC_GEMS[i];
    const { results } = await db.prepare(`SELECT id FROM (SELECT id, ${PTS} AS pts FROM players WHERE ${WHERE} AND cur = ?3) WHERE pts >= ?4 ORDER BY pts DESC LIMIT 5000`)
      .bind(P, weekStart(P), board[i].cur, CC_MIN).all();
    for (let k = 0; k < results.length; k += 40) {
      const part = results.slice(k, k + 40), st = [];
      for (const r of part) {
        st.push(db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(r.id, 'ccup:' + P, now));
      }
      const res = await db.batch(st), paid = part.filter((r, j) => res[j].meta.changes);
      if (paid.length) await db.batch(paid.flatMap(r => [
        db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(r.id, g),
        db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), r.id, g, 'country cup ' + P, now),
      ]));
      if (i === 0) for (const r of paid) if (k + paid.indexOf(r) < CC_PUSH) await pushEvent(db, r.id, 'ccwin', { q: g });
    }
    board[i].paid = results.length;
  }
  await db.prepare("INSERT INTO settings (name, value) VALUES ('cc_last', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1")
    .bind(JSON.stringify({ w: P, list: board.map((r, i) => ({ cur: r.cur, s: r.s, gems: CC_GEMS[i] })) })).run();
}
