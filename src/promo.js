// Influencer codes (promo1). The owner makes a code per influencer in the panel (gems, max uses, how new a player must be).
// A link wealth-empires.com/c/CODE opens the game with ?code=CODE&src=c-code, so the source table splits per influencer too.
// A new player with an account redeems once (one code per player ever, table promo_use); gems go through gemlog 'promo CODE'.
// Owner side (admin key, from src/admin.js): admin/x/promo/list | promo/set.

const DAY = 86400000;
export const CODE_RE = /^[A-Z0-9]{3,16}$/;
let ready = false;
async function setup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS promo (code TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', gems INTEGER NOT NULL DEFAULT 20,
      cap INTEGER NOT NULL DEFAULT 0, days INTEGER NOT NULL DEFAULT 7, n INTEGER NOT NULL DEFAULT 0, on_ INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL)`),
    db.prepare('CREATE TABLE IF NOT EXISTS promo_use (player TEXT PRIMARY KEY, code TEXT NOT NULL, created INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS promo_use_code ON promo_use (code)'),
  ]);
  ready = true;
}
const norm = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);

// GET /api/promo/who?c=CODE: for the welcome card (gems, influencer's name)
export async function promoWho(db, url, json) {
  await setup(db);
  const c = norm(url.searchParams.get('c'));
  if (!CODE_RE.test(c)) return json({ error: 'bad_input' }, 400);
  const p = await db.prepare('SELECT code, name, gems, cap, n, on_ FROM promo WHERE code = ?1').bind(c).first();
  if (!p || !p.on_ || (p.cap && p.n >= p.cap)) return json({ error: 'not_found' }, 404);
  return json({ code: p.code, name: p.name, gems: p.gems });
}

// POST promo/use {code}: player route (me = checked player row)
export async function promoUse(db, me, body, json) {
  await setup(db);
  const c = norm(body.code), now = Date.now();
  if (!CODE_RE.test(c)) return json({ error: 'bad_input' }, 400);
  const p = await db.prepare('SELECT * FROM promo WHERE code = ?1').bind(c).first();
  if (!p || !p.on_) return json({ error: 'not_found' }, 404);
  if (await db.prepare('SELECT 1 AS x FROM promo_use WHERE player = ?1').bind(me.id).first('x')) return json({ error: 'already' }, 409);
  if (p.cap && p.n >= p.cap) return json({ error: 'full' }, 409);
  const row = await db.prepare('SELECT p.created, (SELECT 1 FROM accounts a WHERE a.player = p.id) AS acc FROM players p WHERE p.id = ?1').bind(me.id).first();
  if (!row || !row.acc) return json({ error: 'no_account' }, 403);
  if (p.days && now - row.created > p.days * DAY) return json({ error: 'too_late' }, 409);
  const ins = await db.prepare('INSERT OR IGNORE INTO promo_use (player, code, created) VALUES (?1, ?2, ?3)').bind(me.id, c, now).run();
  if (!ins.meta.changes) return json({ error: 'already' }, 409);
  // the cap is checked again by the guarded UPDATE, so two players at the same moment can't pass it
  const up = await db.prepare('UPDATE promo SET n = n + 1 WHERE code = ?1 AND (cap = 0 OR n < cap)').bind(c).run();
  if (!up.meta.changes) { await db.prepare('DELETE FROM promo_use WHERE player = ?1').bind(me.id).run(); return json({ error: 'full' }, 409); }
  await db.batch([
    db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, p.gems),
    db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), me.id, p.gems, 'promo ' + c, now),
  ]);
  const gems = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
  return json({ ok: true, got: p.gems, gems, name: p.name });
}

// owner: every code with its numbers. Players "from the link" = players.src 'c-<code>'; "used" = redeemed the gems.
export async function promoList(db) {
  await setup(db);
  const now = Date.now();
  const { results } = await db.prepare(`SELECT c.*,
      (SELECT COUNT(*) FROM players p WHERE p.src = 'c-' || lower(c.code)) AS came,
      (SELECT COUNT(*) FROM players p WHERE p.src = 'c-' || lower(c.code) AND p.created < ?1 AND p.updated > p.created + ?2) AS d1,
      (SELECT COUNT(*) FROM players p WHERE p.src = 'c-' || lower(c.code) AND p.created < ?1) AS e1,
      (SELECT COUNT(*) FROM players p WHERE p.src = 'c-' || lower(c.code) AND p.created < ?3 AND p.updated > p.created + 7 * ?2) AS d7,
      (SELECT COUNT(*) FROM players p WHERE p.src = 'c-' || lower(c.code) AND p.created < ?3) AS e7,
      (SELECT COUNT(DISTINCT m.player) FROM payments m JOIN promo_use u ON u.player = m.player WHERE u.code = c.code AND m.status IN ('approved', 'paid')) AS payers,
      (SELECT ROUND(COALESCE(SUM(m.usd), 0), 2) FROM payments m JOIN promo_use u ON u.player = m.player WHERE u.code = c.code AND m.status IN ('approved', 'paid')) AS usd
    FROM promo c ORDER BY c.created DESC LIMIT 200`).bind(now - DAY, DAY, now - 7 * DAY).all();
  return results.map(r => ({ ...r, on: r.on_ }));
}

// owner: make or change a code {code, name, gems, cap, days, on}
export async function promoSet(db, b) {
  await setup(db);
  const c = norm(b.code);
  if (!CODE_RE.test(c)) return { error: 'bad_code' };
  const gems = Math.max(1, Math.min(500, Math.floor(Number(b.gems) || 20)));
  const cap = Math.max(0, Math.min(1e6, Math.floor(Number(b.cap) || 0)));
  const days = Math.max(0, Math.min(365, Math.floor(Number(b.days ?? 7))));
  const name = String(b.name || '').replace(/[<>\n\r]/g, '').trim().slice(0, 40);
  const on = b.on === false || b.on === 0 ? 0 : 1;
  await db.prepare(`INSERT INTO promo (code, name, gems, cap, days, on_, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
    ON CONFLICT (code) DO UPDATE SET name = ?2, gems = ?3, cap = ?4, days = ?5, on_ = ?6`).bind(c, name, gems, cap, days, on, Date.now()).run();
  return { ok: true, code: c };
}
