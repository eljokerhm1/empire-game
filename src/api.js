// Leaderboard API for the game (called from src/worker.js for /api/* requests).
// Needs a D1 database bound as DB, and an ADMIN_KEY secret for the admin panel.
//
//   GET  /api/top?region=all|gulf|egypt|west&me=<id>   top 100 + your rank
//   POST /api/score        {id, token, name, wealth, cur}   save your best wealth
//   POST /api/admin/check  {key}                            is this the admin key?
//   POST /api/admin/ban    {key, id, ban}                   hide / restore a player

const CURS = { aed: 'gulf', sar: 'gulf', kwd: 'gulf', qar: 'gulf', bhd: 'gulf', omr: 'gulf', usd: 'west', eur: 'west', egp: 'egypt' };
const REGIONS = ['all', 'gulf', 'egypt', 'west'];
const MAX_WEALTH = 1e24;       // above everything the game can reach honestly
const MIN_GAP_MS = 10_000;     // one save every 10 seconds per player
const GROWTH_PER_MIN = 10;     // best wealth may grow at most ×10 per minute
const GROWTH_FLOOR = 1e5;      // ...counted from at least this much

let ready = false;
async function setup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY, tok TEXT NOT NULL, name TEXT NOT NULL, wealth REAL NOT NULL DEFAULT 0,
      cur TEXT NOT NULL, region TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      banned INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS players_wealth ON players (banned, wealth DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS players_region ON players (banned, region, wealth DESC)'),
    db.prepare('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)'),
  ]);
  ready = true;
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// Constant-time comparison, so the admin key can't be guessed from response timing.
function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// The admin key comes from the ADMIN_KEY secret, or else from the D1 table `settings`
// (row name = 'admin_key'), which the owner can fill in from the D1 console.
async function adminKey(env) {
  if (typeof env.ADMIN_KEY === 'string' && env.ADMIN_KEY.trim()) return env.ADMIN_KEY.trim();
  const v = await env.DB.prepare("SELECT value FROM settings WHERE name = 'admin_key'").first('value');
  return typeof v === 'string' ? v.trim() : '';
}
async function isAdmin(env, key) {
  const k = await adminKey(env);
  return k.length >= 12 && same(typeof key === 'string' ? key.trim() : '', k);
}
// Why the admin login failed, without revealing anything about the key itself.
async function adminProblem(env) {
  const k = await adminKey(env);
  return !k ? 'no_key' : k.length < 12 ? 'key_too_short' : 'wrong_key';
}

function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩<>]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 24);
}

async function top(db, url) {
  const region = REGIONS.includes(url.searchParams.get('region')) ? url.searchParams.get('region') : 'all';
  const where = region === 'all' ? 'banned = 0' : 'banned = 0 AND region = ?1';
  const bind = region === 'all' ? [] : [region];
  const { results } = await db.prepare(
    `SELECT id, name, wealth, cur FROM players WHERE ${where} ORDER BY wealth DESC, updated ASC LIMIT 100`
  ).bind(...bind).all();
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE ${where}`).bind(...bind).first('n');

  let me = null;
  const id = url.searchParams.get('me');
  if (id && /^[0-9a-f-]{36}$/.test(id)) {
    const row = await db.prepare('SELECT wealth, banned FROM players WHERE id = ?1').bind(id).first();
    if (row && !row.banned) {
      const above = await db.prepare(
        `SELECT COUNT(*) AS n FROM players WHERE ${where} AND wealth > ?${bind.length + 1}`
      ).bind(...bind, row.wealth).first('n');
      me = { rank: above + 1, wealth: row.wealth };
    }
  }
  return json({ region, total, players: results, me });
}

async function score(db, body) {
  const { id, token } = body;
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return json({ error: 'bad_id' }, 400);
  if (typeof token !== 'string' || !/^[0-9a-f]{32,64}$/.test(token)) return json({ error: 'bad_token' }, 400);
  const name = cleanName(body.name);
  if (!name) return json({ error: 'bad_name' }, 400);
  const cur = CURS[body.cur] ? body.cur : 'usd';
  const wealth = Number(body.wealth);
  if (!Number.isFinite(wealth) || wealth < 0 || wealth > MAX_WEALTH) return json({ error: 'bad_wealth' }, 400);

  const now = Date.now();
  const tok = await sha256(token);
  const row = await db.prepare('SELECT tok, wealth, updated, banned FROM players WHERE id = ?1').bind(id).first();

  if (!row) {
    // New players start from (almost) nothing.
    if (wealth > 1e6) return json({ error: 'too_fast' }, 422);
    await db.prepare(`INSERT INTO players (id, tok, name, wealth, cur, region, created, updated)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`).bind(id, tok, name, wealth, cur, CURS[cur], now).run();
    return json({ ok: true });
  }
  if (!same(row.tok, tok)) return json({ error: 'not_yours' }, 403);
  if (row.banned) return json({ ok: true });            // quietly ignored
  if (now - row.updated < MIN_GAP_MS) return json({ error: 'slow_down' }, 429);

  const minutes = Math.min((now - row.updated) / 60000, 600);
  const allowed = Math.max(row.wealth, GROWTH_FLOOR) * Math.pow(GROWTH_PER_MIN, minutes);
  if (wealth > allowed) return json({ error: 'too_fast' }, 422);

  // Best wealth never goes down; name and currency follow the player's latest choice.
  await db.prepare(`UPDATE players SET name = ?2, wealth = MAX(wealth, ?3), cur = ?4, region = ?5, updated = ?6
    WHERE id = ?1`).bind(id, name, wealth, cur, CURS[cur], now).run();
  return json({ ok: true });
}

export async function handleApi(request, env, path) {
  if (!env.DB) return json({ error: 'no_database' }, 503);
  const db = env.DB;
  await setup(db);
  const url = new URL(request.url);

  try {
    if (request.method === 'GET' && path === 'top') return await top(db, url);
    if (request.method !== 'POST') return json({ error: 'not_found' }, 404);

    const len = Number(request.headers.get('content-length') || 0);
    if (len > 2048) return json({ error: 'too_big' }, 413);
    let body;
    try { body = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
    if (!body || typeof body !== 'object') return json({ error: 'bad_json' }, 400);

    if (path === 'score') return await score(db, body);
    if (path === 'admin/check') return (await isAdmin(env, body.key)) ? json({ ok: true }) : json({ ok: false, error: await adminProblem(env) }, 403);
    if (path === 'admin/ban') {
      if (!(await isAdmin(env, body.key))) return json({ error: 'forbidden' }, 403);
      if (typeof body.id !== 'string') return json({ error: 'bad_id' }, 400);
      await db.prepare('UPDATE players SET banned = ?2 WHERE id = ?1').bind(body.id, body.ban === false ? 0 : 1).run();
      return json({ ok: true });
    }
    return json({ error: 'not_found' }, 404);
  } catch (e) {
    return json({ error: 'server_error' }, 500);
  }
}
