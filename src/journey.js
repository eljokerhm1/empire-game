// First 7 days journey (nj1): one small task a day for new players; the game checks the task (today's counters on the device),
// the server checks the rest: account, joined within NJ_AGE days, steps in order, one step a UAE day, and at least n play days (`seen`).
//   POST nj/state        {on, age, days, got, today, gems}
//   POST nj/claim {n}    pays NJ_GEMS[n-1] (claims 'nj:<n>', gemlog 'journey <n>'); step 7 also gives the park decoration
import { log as gemLog } from './shop.js';

export const NJ_GEMS = [3, 4, 5, 6, 8, 10, 15];
export const NJ_AGE = 30;            // days after joining the journey stays open
const NJ_DECOR = 'dec_park', DAY = 86400000, UAE = 4 * 3600000;
const dayOf = t => Math.floor((t + UAE) / DAY);

async function njState(db, id, now) {
  const p = await db.prepare('SELECT created FROM players WHERE id = ?1').bind(id).first();
  const { results } = await db.prepare("SELECT key, created FROM claims WHERE player = ?1 AND key LIKE 'nj:%'").bind(id).all();
  const got = results.map(r => Number(r.key.slice(3))).filter(n => n >= 1 && n <= 7).sort((a, b) => a - b);
  const today = results.some(r => dayOf(r.created) === dayOf(now));
  let days = 0;
  try { days = await db.prepare('SELECT COUNT(*) AS n FROM seen WHERE player = ?1').bind(id).first('n'); } catch { /* no table yet */ }
  const age = p ? (now - p.created) / DAY : 999;
  return { on: age < NJ_AGE && got.length < 7, age, days: Math.max(1, days), got, today, gems: NJ_GEMS };
}

export async function journeyRoute({ db, path, body, json, player }) {
  if (!path.startsWith('nj/')) return null;
  const me = await player(body);
  if (!me) return json({ error: 'auth' }, 401);
  if (me.banned) return json({ error: 'banned' }, 403);
  const now = Date.now();
  if (path === 'nj/state') return json({ ok: true, ...(await njState(db, me.id, now)) });
  if (path === 'nj/claim') {
    const acct = await db.prepare('SELECT 1 AS a FROM accounts WHERE player = ?1').bind(me.id).first('a');
    if (!acct) return json({ error: 'account' }, 403);
    const st = await njState(db, me.id, now), n = Math.floor(Number(body.n) || 0);
    if (!st.on) return json({ error: 'closed' }, 409);
    if (n !== st.got.length + 1) return json({ error: 'order' }, 409);
    if (st.today) return json({ error: 'tomorrow' }, 409);
    if (st.days < n) return json({ error: 'days' }, 409);
    const c = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(me.id, 'nj:' + n, now).run();
    if (!c.meta.changes) return json({ error: 'claimed' }, 409);
    const g = NJ_GEMS[n - 1], q = [db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, g), gemLog(db, me.id, g, 'journey ' + n)];
    if (n === 7) {
      q.push(db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(me.id, 'decor:' + NJ_DECOR, now));
      q.push(db.prepare(`UPDATE players SET skins = json_insert(COALESCE(skins, '[]'), '$[#]', ?2) WHERE id = ?1 AND NOT EXISTS
        (SELECT 1 FROM json_each(COALESCE(players.skins, '[]')) WHERE value = ?2)`).bind(me.id, NJ_DECOR));
    }
    await db.batch(q);
    const gems = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, add: g, bal: gems, decor: n === 7 ? NJ_DECOR : '', ...(await njState(db, me.id, now)) });
  }
  return json({ error: 'not_found' }, 404);
}
