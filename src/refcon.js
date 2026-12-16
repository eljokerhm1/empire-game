// Monthly invite contest (refcon1): who brought the most real players this month. A friend counts when they joined
// through the link this month, reached REF_AT wealth, played on 2+ days and is not banned (so empty accounts don't count).
// The month is UTC+4 like the daily boards. The cron pays the top 10 once the month is over (claims 'rcon:<month>').
import { pushEvent } from './push.js';

const H = 3600000, OFF = 4 * H, REF_AT = 1e6;
export const RC_PRIZES = [300, 200, 100, 30, 30, 30, 30, 30, 30, 30], RC_MIN = 2;
// month key = y*100 + m (1-12) in UTC+4; its start and end in ms
const monthOf = t => { const d = new Date(t + OFF); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
const monthStart = k => Date.UTC(Math.floor(k / 100), (k % 100) - 1, 1) - OFF;
const monthNext = k => (k % 100 === 12 ? (Math.floor(k / 100) + 1) * 100 + 1 : k + 1);

async function board(db, k, limit) {
  try {
    const { results } = await db.prepare(`SELECT r.inviter AS id, p.name, COUNT(*) AS n, MAX(r.created) AS last FROM refs r
      JOIN players i ON i.id = r.invitee JOIN players p ON p.id = r.inviter
      WHERE r.created >= ?1 AND r.created < ?2 AND i.banned = 0 AND p.banned = 0 AND i.wealth >= ?3
        AND (SELECT COUNT(*) FROM seen s WHERE s.player = i.id) >= 2
      GROUP BY r.inviter ORDER BY n DESC, last ASC LIMIT ${limit}`).bind(monthStart(k), monthStart(monthNext(k)), REF_AT).all();
    return results || [];
  } catch { return []; }
}

// the card in «invite friends»: this month's top 10, my count and place, last month's winners
export async function rcState(db, me) {
  const k = monthOf(Date.now()), top = await board(db, k, 200);
  const i = top.findIndex(r => r.id === me.id);
  let last = null;
  try { last = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'rc_last'").first('value')) || 'null'); } catch { last = null; }
  return {
    end: monthStart(monthNext(k)), prizes: RC_PRIZES, min: RC_MIN, at: REF_AT,
    top: top.slice(0, 10).map(r => ({ name: r.name, n: r.n, me: r.id === me.id })),
    mine: { n: i >= 0 ? top[i].n : 0, rank: i >= 0 ? i + 1 : 0 }, last,
  };
}

// from the scheduled worker: once a month (settings 'rc_m'), pay last month's top 10
export async function rcCron(env) {
  const db = env.DB, k = monthOf(Date.now());
  const at = await db.prepare("SELECT value FROM settings WHERE name = 'rc_m'").first('value').catch(() => null);
  if (Number(at) === k) return;
  await db.prepare("INSERT INTO settings (name, value) VALUES ('rc_m', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(String(k)).run();
  if (!at) return; // first run: nothing to pay yet
  const pm = Number(at), top = (await board(db, pm, 10)).filter(r => r.n >= RC_MIN), now = Date.now(), win = [];
  for (let j = 0; j < top.length; j++) {
    const r = top[j], g = RC_PRIZES[j];
    const c = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(r.id, 'rcon:' + pm, now).run();
    win.push({ name: r.name, n: r.n, gems: g });
    if (!c.meta.changes) continue; // paid by an earlier run
    await db.batch([
      db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(r.id, g),
      db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), r.id, g, 'invite contest ' + pm, now),
    ]);
    await pushEvent(db, r.id, 'rcwin', { n: String(j + 1), q: g });
  }
  await db.prepare("INSERT INTO settings (name, value) VALUES ('rc_last', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1")
    .bind(JSON.stringify({ m: pm, list: win.slice(0, 3) })).run();
}
