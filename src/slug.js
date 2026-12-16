// Short invite links (rlink1): wealth-empires.com/r/<name> instead of /?ref=<code>. Each player gets a Latin slug made
// from their name (Arabic letters are written in Latin), unique, and can change it from «invite friends».
// GET /r/<slug> (src/worker.js) answers 302 to /?ref=<code>&src=invite, keeping ?lang=.

let ready = false;
async function setup(db) {
  if (ready) return;
  try { await db.prepare('ALTER TABLE players ADD COLUMN rslug TEXT').run(); } catch { /* exists */ }
  await db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS players_rslug ON players (rslug)').run();
  ready = true;
}
const AR = { 'ا': 'a', 'أ': 'a', 'إ': 'e', 'آ': 'a', 'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'g', 'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z',
  'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'ع': 'a', 'غ': 'gh', 'ف': 'f', 'ق': 'k', 'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n',
  'ه': 'h', 'ة': 'a', 'و': 'w', 'ي': 'y', 'ى': 'a', 'ئ': 'e', 'ؤ': 'o', 'ء': '' };
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,19}$/;
const RESERVED = /^(admin|api|www|story|privacy|terms|help|support|wealth|empire|official|null|undefined)/;
export function slugOf(name) {
  let s = '';
  for (const ch of String(name || '').toLowerCase()) s += AR[ch] ?? ch;
  // Arabic words without short vowels read better with an 'a' after a doubled-up consonant run; keep it simple: drop doubles
  s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/(.)\1+/g, '$1').slice(0, 16).replace(/-+$/, '');
  return s.length >= 3 && !RESERVED.test(s) ? s : '';
}
const code8 = id => id.replace(/-/g, '').slice(0, 8);

// my slug, made on first use
export async function slugMine(db, me) {
  await setup(db);
  const cur = await db.prepare('SELECT rslug FROM players WHERE id = ?1').bind(me.id).first('rslug');
  if (cur) return cur;
  const base = slugOf(me.name) || 'p' + code8(me.id).slice(0, 5);
  for (let i = 0; i < 6; i++) {
    const s = i ? (base.slice(0, 15) + '-' + Math.floor(10 + Math.random() * (i < 3 ? 90 : 9000))) : base;
    try {
      const r = await db.prepare('UPDATE players SET rslug = ?2 WHERE id = ?1 AND rslug IS NULL').bind(me.id, s).run();
      if (r.meta.changes) return s;
      return (await db.prepare('SELECT rslug FROM players WHERE id = ?1').bind(me.id).first('rslug')) || '';
    } catch { /* taken: try the next one */ }
  }
  return '';
}

// change my slug {slug}
export async function slugSet(db, me, raw, json) {
  await setup(db);
  const s = String(raw || '').toLowerCase().trim();
  if (!SLUG_RE.test(s) || RESERVED.test(s) || /^[0-9a-f]{8}$/.test(s)) return json({ error: 'bad_input' }, 400);
  try { await db.prepare('UPDATE players SET rslug = ?2 WHERE id = ?1').bind(me.id, s).run(); } catch { return json({ error: 'taken' }, 409); }
  return json({ ok: true, slug: s });
}

// /r/<slug> → the invite code behind it (or the 8-letter code itself)
export async function slugCode(db, raw) {
  const s = decodeURIComponent(String(raw || '')).toLowerCase().replace(/\/+$/, '');
  if (/^[0-9a-f]{8}$/.test(s)) return s;
  if (!SLUG_RE.test(s)) return '';
  await setup(db);
  const id = await db.prepare('SELECT id FROM players WHERE rslug = ?1 AND banned = 0').bind(s).first('id').catch(() => null);
  return id ? code8(id) : '';
}
