import { civicPublic } from './civic.js';
// Player profiles, avatars, gifts ("support") and theft attempts between players.
//
//   GET  /api/profile?id=<id>                       public profile
//   GET  /api/avatar?id=<id>                        profile photo (jpeg)
//   POST /api/social/sync   {id, token, def, lux}   your defense % and luxury items, for your profile
//   POST /api/social/avatar {id, token, data}       data:image/jpeg;base64,... (max ~60 KB) or '' to remove
//   POST /api/social/gift   {id, token, to, amount, msg}
//   POST /api/social/steal  {id, token, to}
//   POST /api/social/feed   {id, token}             who supported you or tried to rob you
//
// Money lives in each player's game, so transfers are delivered through the market inbox:
// kinds 'gift' (+), 'robbed' (-) and 'fine' (+, a caught thief's fine).

const DAY = 86400000;
const GIFT_SHARE = 0.15, GIFTS_PER_DAY = 5, GIFT_FLOOR = 1e6;
const STEAL_GAP = 20 * 60000, STEALS_ON_TARGET_PER_DAY = 3, STEAL_MIN_TARGET = 1e6;
const VIP_GUARD = { gold: 0.25, royal: 0.5, diamond: 0.6 };
const STEAL_BASE = 0.45, STEAL_FROM_TARGET = 0.01, STEAL_FROM_THIEF = 0.10, FINE = 0.03, MAX_DEF = 0.75;
export const GIFT_MSGS = 6;

let ready = false;
export async function socialSetup(db) {
  if (ready) return;
  for (const col of ['def REAL NOT NULL DEFAULT 0', "lux TEXT NOT NULL DEFAULT '[]'", "avatar TEXT NOT NULL DEFAULT ''"]) {
    try { await db.prepare('ALTER TABLE players ADD COLUMN ' + col).run(); } catch { /* exists */ }
  }
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS social (id TEXT PRIMARY KEY, player TEXT NOT NULL, actor TEXT NOT NULL, actor_name TEXT NOT NULL,
      kind TEXT NOT NULL, amount REAL NOT NULL, msg INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS social_player ON social (player, created DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS social_actor ON social (actor, kind, created DESC)'),
  ]);
  ready = true;
}

const ID_RE = /^[0-9a-f-]{36}$/;
function randFloat() { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 4294967296; }
const deliver = (db, player, kind, data) => db.prepare('INSERT INTO inbox (id, player, kind, data, created) VALUES (?1, ?2, ?3, ?4, ?5)')
  .bind(crypto.randomUUID(), player, kind, JSON.stringify(data), Date.now());
const note = (db, player, actor, name, kind, amount, msg = 0) => db.prepare(
  'INSERT INTO social (id, player, actor, actor_name, kind, amount, msg, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
  .bind(crypto.randomUUID(), player, actor, name, kind, amount, msg, Date.now());

export async function socialRoute({ db, path, method, url, body, json, player }) {
  if (method === 'GET' && path === 'profile') {
    const id = url.searchParams.get('id') || '';
    if (!ID_RE.test(id)) return json({ error: 'bad_id' }, 400);
    const p = await db.prepare(`SELECT id, name, wealth, cur, created, frame, def, lux, avatar != '' AS pic,
      CASE WHEN vip_until > ?2 THEN vip ELSE '' END AS vip, CASE WHEN vip_until > ?2 THEN vip_mo ELSE 0 END AS vip_mo FROM players WHERE id = ?1 AND banned = 0`).bind(id, Date.now()).first();
    if (!p) return json({ error: 'not_found' }, 404);
    const { results } = await db.prepare(`SELECT kind, COUNT(*) AS n FROM social WHERE actor = ?1 GROUP BY kind`).bind(id).all();
    const st = Object.fromEntries(results.map(r => [r.kind, r.n]));
    const rank = await db.prepare('SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND wealth > ?1').bind(p.wealth).first('n');
    const cv = await civicPublic(db, id);
    return json({ ...p, pic: !!p.pic, lux: JSON.parse(p.lux || '[]'), rank: rank + 1, chr: cv.chr, brand: cv.brand, mayor: cv.mayor, frn: cv.frn, duw: cv.duw,
      stats: { gifts: st.gift || 0, stolen: st.steal_ok || 0, caught: st.steal_fail || 0 } });
  }
  if (method === 'GET' && path === 'avatar') {
    const id = url.searchParams.get('id') || '';
    if (!ID_RE.test(id)) return new Response('', { status: 404 });
    const a = await db.prepare("SELECT avatar FROM players WHERE id = ?1 AND banned = 0").bind(id).first('avatar');
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(a || '');
    if (!m) return new Response('', { status: 404 });
    return new Response(Uint8Array.from(atob(m[1]), c => c.charCodeAt(0)), {
      headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' },
    });
  }
  if (method !== 'POST' || !path.startsWith('social/')) return null;
  const me = await player(body);
  if (!me) return json({ error: 'not_yours' }, 403);
  if (me.banned) return json({ error: 'banned' }, 403);
  const what = path.slice(7);

  if (what === 'sync') {
    const def = Math.max(0, Math.min(MAX_DEF, Number(body.def) || 0));
    const lux = Array.isArray(body.lux) ? [...new Set(body.lux.map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < 64))].slice(0, 40) : [];
    await db.prepare('UPDATE players SET def = ?2, lux = ?3 WHERE id = ?1').bind(me.id, def, JSON.stringify(lux)).run();
    return json({ ok: true });
  }
  if (what === 'avatar') {
    const data = typeof body.data === 'string' ? body.data : '';
    if (data && (data.length > 80000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(data))) return json({ error: 'bad_input' }, 400);
    await db.prepare('UPDATE players SET avatar = ?2 WHERE id = ?1').bind(me.id, data).run();
    return json({ ok: true });
  }
  if (what === 'feed') {
    const { results } = await db.prepare(`SELECT actor, actor_name, kind, amount, msg, created FROM social WHERE player = ?1
      ORDER BY created DESC LIMIT 40`).bind(me.id).all();
    return json({ list: results });
  }

  const to = String(body.to || '');
  if (!ID_RE.test(to) || to === me.id) return json({ error: 'bad_input' }, 400);
  const target = await db.prepare(`SELECT id, name, wealth, def, banned, CASE WHEN vip_until > ?2 THEN vip ELSE '' END AS vip FROM players WHERE id = ?1`).bind(to, Date.now()).first();
  if (!target || target.banned) return json({ error: 'not_found' }, 404);
  const now = Date.now();

  if (what === 'gift') {
    const amount = Math.floor(Number(body.amount));
    const msg = Math.max(0, Math.min(GIFT_MSGS - 1, Math.floor(Number(body.msg) || 0)));
    if (!(amount >= 1) || amount > me.wealth * GIFT_SHARE) return json({ error: 'too_much', max: Math.floor(me.wealth * GIFT_SHARE) }, 400);
    const sent = await db.prepare("SELECT COUNT(*) AS n FROM social WHERE actor = ?1 AND kind = 'gift' AND created > ?2").bind(me.id, now - DAY).first('n');
    if (sent >= GIFTS_PER_DAY) return json({ error: 'gift_limit' }, 429);
    // one player can't be filled up from many others (or from spare accounts): in a day they receive at most their own best wealth
    const got = await db.prepare("SELECT COALESCE(SUM(amount), 0) AS a FROM social WHERE player = ?1 AND kind = 'gift' AND created > ?2").bind(to, now - DAY).first('a');
    const room = Math.floor(Math.max(GIFT_FLOOR, target.wealth || 0) - got);
    if (amount > room) return json({ error: 'gift_full', max: Math.max(0, room) }, 409);
    await db.batch([
      note(db, to, me.id, me.name, 'gift', amount, msg),
      deliver(db, to, 'gift', { amount, from: me.name, msg, fid: me.id }),
      db.prepare('UPDATE players SET grants = grants + ?2 WHERE id = ?1').bind(to, amount),
    ]);
    return json({ ok: true, amount });
  }

  if (what === 'steal') {
    const acc = await db.prepare('SELECT 1 AS a FROM accounts WHERE player = ?1').bind(me.id).first('a');
    if (!acc) return json({ error: 'no_account' }, 403);
    if (target.wealth < STEAL_MIN_TARGET) return json({ error: 'too_poor' }, 409);
    const last = await db.prepare("SELECT MAX(created) AS t FROM social WHERE actor = ?1 AND kind LIKE 'steal_%'").bind(me.id).first('t');
    if (last && now - last < STEAL_GAP) return json({ error: 'cooldown', wait: Math.ceil((STEAL_GAP - (now - last)) / 60000) }, 429);
    const onTarget = await db.prepare("SELECT COUNT(*) AS n, SUM(actor = ?2) AS mine FROM social WHERE player = ?1 AND kind LIKE 'steal_%' AND created > ?3")
      .bind(to, me.id, now - DAY).first();
    if ((onTarget.mine || 0) > 0) return json({ error: 'same_target' }, 429);
    if ((onTarget.n || 0) >= STEALS_ON_TARGET_PER_DAY) return json({ error: 'target_guarded' }, 429);
    const chance = STEAL_BASE * (1 - Math.min(MAX_DEF, target.def || 0));
    const myWealth = Math.max(me.wealth, 1e4);
    if (randFloat() < chance) {
      // VIP is robbed for less: gold 25% less, royal 50% less
      const amount = Math.floor(Math.min(target.wealth * STEAL_FROM_TARGET, myWealth * STEAL_FROM_THIEF) * (1 - (VIP_GUARD[target.vip] || 0)));
      await db.batch([
        note(db, to, me.id, me.name, 'steal_ok', amount),
        deliver(db, to, 'robbed', { amount, from: me.name }),
        db.prepare('UPDATE players SET grants = grants + ?2 WHERE id = ?1').bind(me.id, amount),
      ]);
      return json({ ok: true, success: true, amount, chance });
    }
    const fine = Math.floor(myWealth * FINE);
    await db.batch([
      note(db, to, me.id, me.name, 'steal_fail', fine),
      deliver(db, to, 'fine', { amount: fine, from: me.name }),
      db.prepare('UPDATE players SET grants = grants + ?2 WHERE id = ?1').bind(to, fine),
    ]);
    return json({ ok: true, success: false, fine, chance });
  }
  return null;
}
