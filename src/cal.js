// Events calendar (cal1): the game lists the coming times (league kick-off, weekend event, mayor vote/result, cups ending,
// invite contest) from its own clock; «فكّرني» stores one reminder here. calCron turns due reminders into push events
// (push.js texts ev_cal_<k>), which wait for the player's daytime like every other event.
//   POST cal/state            {list: [[k, at]]}
//   POST cal/set {k, at, on}  add / remove one reminder
export const CAL_K = ['fb', 'glb', 'glbx', 'myr', 'cup', 'rc'];
const CAL_MAX = 20, DAY = 86400000;

let ready = false;
export async function calSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS cal_rem (player TEXT NOT NULL, k TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (player, k, at))'),
    db.prepare('CREATE INDEX IF NOT EXISTS cal_at ON cal_rem (at)'),
  ]);
  ready = true;
}

export async function calRoute({ db, path, body, json, player }) {
  if (!path.startsWith('cal/')) return null;
  const me = await player(body);
  if (!me) return json({ error: 'auth' }, 401);
  if (me.banned) return json({ error: 'banned' }, 403);
  const now = Date.now();
  const list = async () => (await db.prepare('SELECT k, at FROM cal_rem WHERE player = ?1 AND at > ?2 ORDER BY at').bind(me.id, now).all()).results.map(r => [r.k, r.at]);
  if (path === 'cal/state') return json({ ok: true, list: await list() });
  if (path === 'cal/set') {
    const k = String(body.k || ''), at = Math.floor(Number(body.at) || 0);
    if (!CAL_K.includes(k) || !(at > now && at < now + 35 * DAY)) return json({ error: 'bad_input' }, 400);
    if (body.on) {
      const n = await db.prepare('SELECT COUNT(*) AS n FROM cal_rem WHERE player = ?1 AND at > ?2').bind(me.id, now).first('n');
      if (n >= CAL_MAX) return json({ error: 'full' }, 429);
      await db.prepare('INSERT OR IGNORE INTO cal_rem (player, k, at) VALUES (?1, ?2, ?3)').bind(me.id, k, at).run();
    } else await db.prepare('DELETE FROM cal_rem WHERE player = ?1 AND k = ?2 AND at = ?3').bind(me.id, k, at).run();
    return json({ ok: true, list: await list() });
  }
  return json({ error: 'not_found' }, 404);
}

// every minute from pushCron: due reminders → push events (a reminder over 2 hours late is dropped)
export async function calCron(db, now, pushEvent) {
  await calSetup(db);
  const { results } = await db.prepare('SELECT player, k, at FROM cal_rem WHERE at <= ?1 LIMIT 200').bind(now).all();
  if (!results.length) return;
  for (const r of results) if (now - r.at < 2 * 3600000) await pushEvent(db, r.player, 'cal_' + r.k);
  await db.prepare('DELETE FROM cal_rem WHERE at <= ?1').bind(now).run();
}
