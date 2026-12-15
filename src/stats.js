// Feature usage for the owner's dashboard: how many times each feature was used per day, and by how many players.
//   POST /api/ev/log {id, token, ev: {key: count}}   (through extraRoute; the game sends a batch about once a minute)
// Server-side events (notifications sent, invites joined, ...) are added with featAdd directly.
// Kept for 60 days.

const KEY_RE = /^[a-z0-9_]{2,24}$/;
const DAY = 86400000;
let ready = false;

export async function featSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS feat (d INTEGER NOT NULL, k TEXT NOT NULL, p TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (d, k, p))`),
    db.prepare('CREATE INDEX IF NOT EXISTS feat_dk ON feat (d, k)'),
  ]);
  ready = true;
}

// evs: {key: count}; player may be null (a device that is not linked to a player)
export async function featAdd(db, player, evs) {
  try {
    await featSetup(db);
    const d = Math.floor(Date.now() / DAY), p = String(player || '-').slice(0, 40), q = [];
    for (const [k, v] of Object.entries(evs || {}).slice(0, 30)) {
      if (!KEY_RE.test(k)) continue;
      const n = Math.max(1, Math.min(50, Math.floor(Number(v) || 1)));
      q.push(db.prepare('INSERT INTO feat (d, k, p, n) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(d, k, p) DO UPDATE SET n = n + ?4').bind(d, k, p, n));
    }
    if (q.length) await db.batch(q);
    if (Math.random() < 0.01) await db.prepare('DELETE FROM feat WHERE d < ?1').bind(d - 60).run();
  } catch { /* usage numbers are extra */ }
}

// per feature: uses and players today (UTC day) and over the last 7 days; plus notification devices
export async function featReport(db, now) {
  await featSetup(db);
  const d = Math.floor(now / DAY);
  const { results } = await db.prepare(`SELECT k, SUM(CASE WHEN d = ?1 THEN n ELSE 0 END) AS n1, COUNT(DISTINCT CASE WHEN d = ?1 THEN p END) AS u1,
      SUM(n) AS n7, COUNT(DISTINCT p) AS u7 FROM feat WHERE d > ?2 GROUP BY k`).bind(d, d - 7).all();
  let subs = 0, subP = 0;
  try {
    const r = await db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT player) AS p FROM push_subs').first();
    subs = r.n || 0; subP = r.p || 0;
  } catch { /* no notifications yet */ }
  return { list: results, subs, subP };
}
