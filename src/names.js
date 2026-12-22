// Player names (name1): a name is chosen at sign-up, then one free change; more changes need a «name card» bought with gems.
//   players.nm_set   1 once the player chose the name themselves (sign-up, the first Google pick, or the owner renamed them)
//   players.nm_free  free changes left (1 for everyone)
//   players.nm_cards name cards owned
//   table name_log   every change (the owner's player report reads it)
// The game sends the name with every score, but only these routes (and the owner) change it.

export const NAME_CARD_GEMS = 100;
const NAME_MIN = 3, NAME_MAX = 20;
// names that would pass for the game's staff, or carry a link
export const NAME_BAD = /(admin|adm1n|owner|moderator|\bmod\b|support|official|system|staff|wealth\s*empire|ادمن|أدمن|آدمن|الادمن|الأدمن|مدير\s*اللعبة|الإدارة|الادارة|إدارة\s*اللعبة|ادارة\s*اللعبة|الدعم|دعم\s*فني|رسمي|المطور|إمبراطورية\s*الثروة|امبراطورية\s*الثروة|https?:|www\.|\.com|\.net|\.org|@)/i;

export function nameClean(raw) {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 24);
}

export async function namesSetup(db) {
  for (const sql of [
    'ALTER TABLE players ADD COLUMN nm_set INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE players ADD COLUMN nm_free INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE players ADD COLUMN nm_cards INTEGER NOT NULL DEFAULT 0',
  ]) { try { await db.prepare(sql).run(); } catch { /* exists */ } }
  await db.prepare(`CREATE TABLE IF NOT EXISTS name_log (id INTEGER PRIMARY KEY AUTOINCREMENT, player TEXT NOT NULL, old TEXT, new TEXT,
    how TEXT, created INTEGER NOT NULL)`).run();
  try { await db.prepare('CREATE INDEX IF NOT EXISTS name_log_p ON name_log (player, created)').run(); } catch { /* exists */ }
  // once: players who already had an account keep the name they have as their own choice
  if (!(await db.prepare("SELECT 1 AS a FROM settings WHERE name = 'nm_mig'").first('a'))) {
    await db.prepare('UPDATE players SET nm_set = 1 WHERE id IN (SELECT player FROM accounts)').run();
    await db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('nm_mig', '1')").run();
  }
}

// '' when the name is fine, else the error code the game shows
export async function nameProblem(db, name, selfId) {
  const n = nameClean(name);
  if ([...n].length < NAME_MIN) return 'name_short';
  if ([...n].length > NAME_MAX) return 'name_long';
  if (!/[\p{L}]/u.test(n)) return 'name_bad';
  if (NAME_BAD.test(n)) return 'name_bad';
  const taken = await db.prepare('SELECT 1 AS a FROM players WHERE lower(name) = lower(?1) AND id != ?2 LIMIT 1').bind(n, selfId || '').first('a');
  return taken ? 'name_taken' : '';
}

export async function nameWrite(db, id, old, name, how) {
  await db.batch([
    db.prepare('UPDATE players SET name = ?2, nm_set = 1 WHERE id = ?1').bind(id, name),
    db.prepare('INSERT INTO name_log (player, old, new, how, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(id, old || '', name, how, Date.now()),
  ]);
}

async function state(db, id) {
  const r = await db.prepare('SELECT name, nm_set, nm_free, nm_cards, gems FROM players WHERE id = ?1').bind(id).first();
  return { name: r.name, set: !!r.nm_set, free: r.nm_free, cards: r.nm_cards, gems: r.gems, price: NAME_CARD_GEMS };
}

export async function nameRoute(db, me, path, body, json, gemLog) {
  const acct = await db.prepare('SELECT 1 AS a FROM accounts WHERE player = ?1').bind(me.id).first('a');
  if (path === 'nm/state') return json(await state(db, me.id));
  if (!acct) return json({ error: 'no_account' }, 403);

  if (path === 'nm/set') {
    const name = nameClean(body.name), st = await state(db, me.id);
    if (name === st.name) return json({ error: 'name_same' }, 400);
    const bad = await nameProblem(db, name, me.id);
    if (bad) return json({ error: bad }, 400);
    // first choice (Google sign-up) → free; then the one free change; then a card
    let how, upd;
    if (!st.set) { how = 'first'; upd = 'UPDATE players SET nm_set = 1 WHERE id = ?1'; }
    else if (st.free > 0) { how = 'free'; upd = 'UPDATE players SET nm_free = nm_free - 1 WHERE id = ?1 AND nm_free > 0'; }
    else if (st.cards > 0) { how = 'card'; upd = 'UPDATE players SET nm_cards = nm_cards - 1 WHERE id = ?1 AND nm_cards > 0'; }
    else return json({ error: 'need_card' }, 402);
    const r = await db.prepare(upd).bind(me.id).run();
    if (how !== 'first' && !r.meta.changes) return json({ error: 'need_card' }, 402);
    await nameWrite(db, me.id, st.name, name, how);
    return json({ ok: true, how, ...(await state(db, me.id)) });
  }

  if (path === 'nm/card') {
    const r = await db.prepare('UPDATE players SET gems = gems - ?2, nm_cards = nm_cards + 1 WHERE id = ?1 AND gems >= ?2').bind(me.id, NAME_CARD_GEMS).run();
    if (!r.meta.changes) return json({ error: 'no_gems' }, 402);
    await gemLog(db, me.id, -NAME_CARD_GEMS, 'name card').run();
    return json({ ok: true, ...(await state(db, me.id)) });
  }
  return null;
}

// Contact at sign-up: an email or a phone number (one is required). Stored in accounts.email / accounts.phone.
export function contactClean(v) {
  const s = typeof v === 'string' ? v.normalize('NFKC').trim().replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)) : '';
  if (!s) return { error: 'contact_need' };
  if (s.includes('@')) {
    const e = s.toLowerCase();
    if (e.length > 120 || !/^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/.test(e)) return { error: 'contact_bad' };
    return { email: e };
  }
  const p = s.replace(/[\s\-().]/g, '');
  if (!/^\+?\d{8,15}$/.test(p)) return { error: 'contact_bad' };
  return { phone: p.startsWith('00') ? '+' + p.slice(2) : p };
}
export async function contactTaken(db, c) {
  if (c.email) return !!(await db.prepare('SELECT 1 AS t FROM accounts WHERE lower(email) = ?1').bind(c.email).first('t'));
  const tail = c.phone.replace(/^\+/, '').slice(-9);
  return !!(await db.prepare("SELECT 1 AS t FROM accounts WHERE phone IS NOT NULL AND substr(replace(phone,'+',''), -9) = ?1").bind(tail).first('t'));
}
