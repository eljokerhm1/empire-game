// Album card trades with friends (albtr1). The album lives on the device (S.alb); the game posts a snapshot (cards owned + spare count)
// with alb/sync, the server checks trades against it. A trade = one card each way, same rarity, each side pays one spare (dup).
// The asker's spare is taken on the device when asking (escrow); the answer is applied by each device once (alb/got marks it, so a
// second device cannot apply it again). No gems move between players.
//   POST alb/sync {have:[..'s.i'], dup}     POST alb/peer {with}     POST alb/state
//   POST alb/ask {to, give, want}           POST alb/ok {id}  alb/no {id}  (receiver accepts / either side declines or cancels)
//   POST alb/got {t}  the asker's device takes the result (card on 'a', spare back on 'x'); {applied} only the first time
import { pushEvent } from './push.js';

const KEY = /^[0-3]\.[0-5]$/, DAY = 86400000;
export const AT_TTL = 2 * DAY, AT_OPEN = 3, AT_DAY = 5;
const tier = k => { const i = +k.split('.')[1]; return i < 3 ? 0 : i < 5 ? 1 : 2; };

let ready = false;
export async function albSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS alb_s (player TEXT PRIMARY KEY, have TEXT NOT NULL DEFAULT '[]', dup INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)"),
    db.prepare(`CREATE TABLE IF NOT EXISTS alb_tr (id INTEGER PRIMARY KEY AUTOINCREMENT, a TEXT NOT NULL, b TEXT NOT NULL, give TEXT NOT NULL, want TEXT NOT NULL,
      st TEXT NOT NULL DEFAULT 'p', at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, got INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS alb_tr_a ON alb_tr (a, st)'),
    db.prepare('CREATE INDEX IF NOT EXISTS alb_tr_b ON alb_tr (b, st)'),
  ]);
  ready = true;
}

async function snap(db, id) {
  const r = await db.prepare('SELECT have, dup FROM alb_s WHERE player = ?1').bind(id).first();
  let have = [];
  try { have = JSON.parse(r ? r.have : '[]').filter(k => KEY.test(k)); } catch { /* empty */ }
  return { have, dup: r ? r.dup : 0, known: !!r };
}
async function friends(db, x, y) {
  const [a, b] = x < y ? [x, y] : [y, x];
  return !!(await db.prepare("SELECT 1 AS x FROM friends WHERE a = ?1 AND b = ?2 AND st = 'f'").bind(a, b).first('x'));
}

export async function albRoute({ db, path, body, json, player }) {
  if (!/^alb\/(sync|peer|state|ask|ok|no|got)$/.test(path)) return null;
  const me = await player(body);
  if (!me) return json({ error: 'auth' }, 401);
  if (me.banned) return json({ error: 'banned' }, 403);
  const now = Date.now();
  // pending asks older than AT_TTL count as declined
  await db.prepare("UPDATE alb_tr SET st = 'x' WHERE st = 'p' AND at < ?1 AND (a = ?2 OR b = ?2)").bind(now - AT_TTL, me.id).run();

  if (path === 'alb/sync') {
    const have = [...new Set((Array.isArray(body.have) ? body.have : []).map(String).filter(k => KEY.test(k)))];
    const dup = Math.max(0, Math.min(9999, Math.floor(Number(body.dup) || 0)));
    await db.prepare('INSERT INTO alb_s (player, have, dup, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(player) DO UPDATE SET have = ?2, dup = ?3, at = ?4')
      .bind(me.id, JSON.stringify(have), dup, now).run();
    return json({ ok: true });
  }
  if (path === 'alb/peer') {
    const w = String(body.with || '');
    if (!(await friends(db, me.id, w))) return json({ error: 'not_friend' }, 403);
    const s = await snap(db, w);
    return json({ ok: true, have: s.have, spare: s.dup > 0, known: s.known });
  }
  if (path === 'alb/state') {
    const { results } = await db.prepare(`SELECT t.id, t.a, t.b, t.give, t.want, t.st, t.at, t.got, pa.name AS an, pb.name AS bn FROM alb_tr t
      JOIN players pa ON pa.id = t.a JOIN players pb ON pb.id = t.b
      WHERE (t.b = ?1 AND t.st = 'p') OR (t.a = ?1 AND (t.st = 'p' OR t.got = 0)) OR ((t.a = ?1 OR t.b = ?1) AND t.at > ?2) ORDER BY t.id DESC LIMIT 30`)
      .bind(me.id, now - 3 * DAY).all();
    return json({ ok: true, list: results.map(t => ({ id: t.id, mine: t.a === me.id, who: t.a === me.id ? t.bn : t.an, other: t.a === me.id ? t.b : t.a,
      give: t.give, want: t.want, st: t.st, at: t.at, got: t.got })), ttl: AT_TTL, open: AT_OPEN });
  }
  if (path === 'alb/ask') {
    const to = String(body.to || ''), give = String(body.give || ''), want = String(body.want || '');
    if (!KEY.test(give) || !KEY.test(want) || give === want || tier(give) !== tier(want)) return json({ error: 'bad_input' }, 400);
    if (!(await friends(db, me.id, to))) return json({ error: 'not_friend' }, 403);
    const [sa, sb] = [await snap(db, me.id), await snap(db, to)];
    if (!sa.have.includes(give) || sa.dup < 1 || sa.have.includes(want)) return json({ error: 'mine' }, 409);
    if (!sb.have.includes(want) || sb.dup < 1 || sb.have.includes(give)) return json({ error: 'theirs' }, 409);
    const open = await db.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN b = ?2 THEN 1 ELSE 0 END) AS p FROM alb_tr WHERE a = ?1 AND st = 'p'").bind(me.id, to).first();
    if ((open.n || 0) >= AT_OPEN || (open.p || 0) > 0) return json({ error: 'open' }, 429);
    const day = await db.prepare('SELECT COUNT(*) AS n FROM alb_tr WHERE a = ?1 AND at > ?2').bind(me.id, now - DAY).first('n');
    if (day >= AT_DAY) return json({ error: 'day' }, 429);
    const r = await db.prepare('INSERT INTO alb_tr (a, b, give, want, at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(me.id, to, give, want, now).run();
    // the spare is taken on the device: keep the snapshot in step until the next sync
    await db.prepare('UPDATE alb_s SET dup = MAX(0, dup - 1) WHERE player = ?1').bind(me.id).run();
    await pushEvent(db, to, 'albq', { n: me.name });
    return json({ ok: true, id: r.meta.last_row_id });
  }
  const id = Math.floor(Number(body.t) || 0);
  const t = await db.prepare('SELECT * FROM alb_tr WHERE id = ?1').bind(id).first();
  if (!t || (t.a !== me.id && t.b !== me.id)) return json({ error: 'not_found' }, 404);
  if (path === 'alb/ok') {
    if (t.b !== me.id || t.st !== 'p') return json({ error: 'gone' }, 409);
    const sb = await snap(db, me.id);
    if (!sb.have.includes(t.want) || sb.dup < 1) return json({ error: 'mine' }, 409);
    const r = await db.prepare("UPDATE alb_tr SET st = 'a', done = ?2 WHERE id = ?1 AND st = 'p'").bind(id, now).run();
    if (!r.meta.changes) return json({ error: 'gone' }, 409);
    await db.prepare('UPDATE alb_s SET dup = MAX(0, dup - 1) WHERE player = ?1').bind(me.id).run();
    await pushEvent(db, t.a, 'alba', { n: me.name });
    return json({ ok: true, give: t.give, want: t.want });
  }
  if (path === 'alb/no') {
    const r = await db.prepare("UPDATE alb_tr SET st = 'x', done = ?2 WHERE id = ?1 AND st = 'p'").bind(id, now).run();
    return r.meta.changes ? json({ ok: true }) : json({ error: 'gone' }, 409);
  }
  // alb/got: the asker's device applies the result once
  if (t.a !== me.id || t.st === 'p') return json({ error: 'gone' }, 409);
  const r = await db.prepare('UPDATE alb_tr SET got = 1 WHERE id = ?1 AND got = 0').bind(id).run();
  return json({ ok: true, applied: !!r.meta.changes, st: t.st, want: t.want });
}
