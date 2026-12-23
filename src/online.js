// Who is online now (onl1): a box in the game with the number of players in the game and a list of names with the flag of the
// country they play from (Cloudflare's request country, two letters; never a city or anything else). A player can hide themselves
// from the list in the settings (still counted). The game pings while its page is visible.
//   POST onl/ping {hide}     -> {ok}
//   POST onl/list            -> {n, cc:[[cc,count]..], me_cc, list:[{id,name,cc,vip,fr,new}]}
const ONL_MS = 3 * 60000, NEW_MS = 5 * 60000, LIST_N = 40;

let ready = false;
export async function onlSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS onl (player TEXT PRIMARY KEY, cc TEXT NOT NULL DEFAULT \'\', at INTEGER NOT NULL, since INTEGER NOT NULL, hide INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE INDEX IF NOT EXISTS onl_at ON onl (at)'),
  ]);
  ready = true;
}

export async function onlRoute({ db, path, body, json, player, cc }) {
  if (path !== 'onl/ping' && path !== 'onl/list') return null;
  const me = await player(body);
  if (!me) return json({ error: 'auth' }, 403);
  const now = Date.now();
  if (path === 'onl/ping') {
    const c = /^[A-Z]{2}$/.test(cc || '') && cc !== 'XX' && cc !== 'T1' ? cc : '';
    // a new visit starts when the last ping is older than the online window
    await db.prepare(`INSERT INTO onl (player, cc, at, since, hide) VALUES (?1, ?2, ?3, ?3, ?4)
      ON CONFLICT(player) DO UPDATE SET cc = CASE WHEN ?2 != '' THEN ?2 ELSE cc END, since = CASE WHEN at < ?3 - ?5 THEN ?3 ELSE since END, at = ?3, hide = ?4`)
      .bind(me.id, c, now, body.hide ? 1 : 0, ONL_MS).run();
    return json({ ok: true });
  }
  const from = now - ONL_MS;
  const [n, ccs, mine, list] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS n FROM onl o JOIN players p ON p.id = o.player WHERE o.at > ?1 AND p.banned = 0').bind(from).first('n'),
    db.prepare("SELECT o.cc, COUNT(*) AS n FROM onl o JOIN players p ON p.id = o.player WHERE o.at > ?1 AND p.banned = 0 AND o.cc != '' GROUP BY o.cc ORDER BY n DESC LIMIT 6").bind(from).all(),
    db.prepare('SELECT cc FROM onl WHERE player = ?1').bind(me.id).first('cc'),
    db.prepare(`SELECT p.id, p.name, o.cc, o.since, COALESCE(CASE WHEN p.vip_until > ?2 THEN p.vip END, '') AS vip FROM onl o JOIN players p ON p.id = o.player
      WHERE o.at > ?1 AND p.banned = 0 AND o.hide = 0 AND p.id != ?3 ORDER BY o.since DESC LIMIT ?4`).bind(from, now, me.id, LIST_N).all(),
  ]);
  const ids = list.results.map(r => r.id);
  let fr = new Set();
  if (ids.length) {
    const q = await db.prepare(`SELECT a, b, st FROM friends WHERE (a = ?1 AND b IN (SELECT value FROM json_each(?2))) OR (b = ?1 AND a IN (SELECT value FROM json_each(?2)))`)
      .bind(me.id, JSON.stringify(ids)).all().catch(() => ({ results: [] }));
    fr = new Map(q.results.map(r => [r.a === me.id ? r.b : r.a, r.st]));
  }
  return json({
    n: n || 0, me_cc: mine || '', cc: ccs.results.map(r => [r.cc, r.n]),
    list: list.results.map(r => ({ id: r.id, name: r.name, cc: r.cc, vip: r.vip, fr: fr.get(r.id) || '', new: now - r.since < NEW_MS ? 1 : 0 })),
  });
}
