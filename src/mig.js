// Moving to the game's own domain (mig1). A browser keeps the game (save, player id, settings) per address, so a player
// opening the old workers.dev address would start from zero on the new one. Instead the old page hands its stored game to
// the server for a few minutes (POST /api/mig/put -> one-time code) and opens the new address with ?mig=<code>; the new page
// reads it once (GET /api/mig/get?c=) before the game starts. The new address is settings 'main_host', saved when the owner
// opens the control panel there (admin.js), so nothing moves before the domain works.
const TTL = 15 * 60000;
export const MIG_MAX = 600000;

async function migSetup(db) {
  await db.prepare('CREATE TABLE IF NOT EXISTS mig (c TEXT PRIMARY KEY, data TEXT NOT NULL, created INTEGER NOT NULL)').run();
}
export async function mainHost(db) {
  try { return (await db.prepare("SELECT value FROM settings WHERE name = 'main_host'").first('value')) || ''; } catch { return ''; }
}
// the owner opened the panel on a real domain: that is the game's address from now on
export async function mainHostSeen(db, host) {
  const h = String(host || '').toLowerCase();
  if (!/^[a-z0-9.-]{3,80}$/.test(h) || /(workers\.dev|pages\.dev|localhost|127\.0\.0\.1)$/.test(h) || h === await mainHost(db)) return;
  await db.prepare("INSERT INTO settings (name, value) VALUES ('main_host', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(h).run();
}

export async function migRoute({ db, path, method, url, body, json }) {
  if (path === 'mig/put' && method === 'POST') {
    const d = body && body.data;
    if (!d || typeof d !== 'object' || Array.isArray(d)) return json({ error: 'bad_input' }, 400);
    const keep = {};
    for (const [k, v] of Object.entries(d)) if (/^(egp-|empire)[\w-]{0,40}$/.test(k) && typeof v === 'string') keep[k] = v;
    await migSetup(db);
    const c = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
    await db.prepare('DELETE FROM mig WHERE created < ?1').bind(Date.now() - TTL).run();
    if ((await db.prepare('SELECT COUNT(*) AS n FROM mig').first('n')) > 3000) return json({ error: 'busy' }, 429);
    await db.prepare('INSERT INTO mig (c, data, created) VALUES (?1, ?2, ?3)').bind(c, JSON.stringify(keep), Date.now()).run();
    return json({ ok: true, c });
  }
  if (path === 'mig/get' && method === 'GET') {
    const c = url.searchParams.get('c') || '';
    if (!/^[0-9a-f]{32}$/.test(c)) return json({ error: 'bad_input' }, 400);
    await migSetup(db);
    const r = await db.prepare('SELECT data, created FROM mig WHERE c = ?1').bind(c).first();
    if (!r || Date.now() - r.created > TTL) return json({ error: 'not_found' }, 404);
    await db.prepare('DELETE FROM mig WHERE c = ?1').bind(c).run();   // works once
    return json({ ok: true, data: JSON.parse(r.data) });
  }
  return null;
}
