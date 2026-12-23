import { abCfg } from './ab.js';
import { nameClean, nameProblem, nameWrite, contactClean, contactTaken } from './names.js';
import { wdNote } from './watch.js';
import { pwmOn, pwmSend, pwmCheck } from './pwmail.js';
// Player accounts (username + password, or Google), cloud saves, and the daily features:
// login streak reward, three daily missions and a free daily wheel spin.
//
//   GET  /api/auth/config                                   {google: client id or ''}
//   POST /api/auth/register {id, token, username, password, name, cur}   turn this device's player into an account
//   POST /api/auth/login    {username, password}            -> {id, token, username}
//   POST /api/auth/google   {credential, id?, token?}       sign in / sign up / link with a Google ID token
//   POST /api/auth/me       {id, token}                     -> {account: {username, google, email} | null}
//   POST /api/auth/logout   {id, token}
//   POST /api/save/get      {id, token}                     -> {data, updated}
//   POST /api/save/put      {id, token, data}
//   POST /api/daily/state   {id, token}                     streak, missions, wheel
//   POST /api/daily/claim   {id, token}                     today's streak reward
//   POST /api/daily/mission {id, token, mission}            claim a finished mission ('all' = bonus)
//   POST /api/daily/spin    {id, token, paid?}              spin the wheel (free once a day, or for gems)
//   POST /api/daily/shield  {id, token}                     buy a streak shield (gems)
// Admin (key):
//   POST /api/admin/google/set {clientId}

const DAY = 86400000;
const DAY_SHIFT = 4 * 3600000;                 // the day resets at midnight UAE time (UTC+4)
const today = (t = Date.now()) => Math.floor((t + DAY_SHIFT) / DAY);
const PBKDF2_ITER = 20000;                     // kept modest: Workers have a small CPU budget per request
const SAVE_MAX = 200_000;

export const STREAK = [
  { cash: 1 }, { cash: 2 }, { gems: 4 }, { cash: 4 }, { gems: 8 }, { cash: 8 }, { gems: 20, boost: 2, hours: 2 },
];
// big milestones of the login streak (given on top of that day's reward)
export const STREAK_MS = { 3: { gems: 5 }, 7: { gems: 15 }, 14: { gems: 30, boost: 2, hours: 3 }, 30: { gems: 75 }, 60: { gems: 120, boost: 2, hours: 6 }, 100: { gems: 250 } };
// a streak of 3+ days broken by exactly one missed day can be saved with gems: 10 + 1 per streak day, at most 60
const rescueCost = n => Math.min(60, 10 + n);
// streak shields (gems2): bought ahead with gems, each one covers one missed day by itself when the player comes back
export const SHIELD_GEMS = 20, SHIELD_MAX = 2;
// missed days a claim today would cover with shields (0 = none needed or not enough shields)
const shieldNeed = (row, d) => { const gap = d - row.claimed - 1; return row.claimed > 0 && row.streak >= 1 && gap >= 1 && gap <= (row.shield || 0) ? gap : 0; };
// kind, target, gems. Targets of kind 'earn' and 'play' are minutes of income / of play.
const MISSIONS = [
  ['taps', 150, 2], ['taps', 400, 3], ['biz', 25, 2], ['biz', 60, 3], ['ups', 1, 2], ['stock', 3, 2],
  ['lux', 1, 3], ['earn', 30, 2], ['earn', 90, 3], ['play', 10, 2], ['spin', 1, 1], ['chest', 1, 3],
];
// gems lowered (Dec 2026 review): an engaged free player could keep Gold VIP for free
const MISSION_BONUS = 4;
export const WHEEL = [
  [24, { cash: 1 }], [20, { gems: 2 }], [18, { cash: 3 }], [12, { gems: 5 }],
  [12, { boost: 2, hours: 1 }], [9, { cash: 6 }], [4, { gems: 12 }], [1, { gems: 40 }],
];
const SPIN_GEMS = 25;
// 100 stages by best wealth, each target further than the last: 1K, ~3K, ~10K ... ~1e66.
// Stage s pays 1 + s/5 gems; every 10th also 10 more gems and a 2-hour ×2 boost.
export const STAGE_AT = Array.from({ length: 100 }, (_, s) => s === 0 ? 0 : Number((10 ** (3 + 0.5 * (s - 1) + 0.0015 * (s - 1) ** 2)).toPrecision(2)));
const stageReward = s => (s % 10 === 0 ? { gems: 11 + Math.floor(s / 5), boost: 2, hours: 2 } : { gems: 1 + Math.floor(s / 5) });

let ready = false;
export async function accountSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS accounts (player TEXT PRIMARY KEY, ukey TEXT UNIQUE, uname TEXT, pass TEXT,
      email TEXT, google TEXT UNIQUE, created INTEGER NOT NULL, fails INTEGER NOT NULL DEFAULT 0, lock_until INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE TABLE IF NOT EXISTS sessions (tok TEXT PRIMARY KEY, player TEXT NOT NULL, created INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS sessions_player ON sessions (player)'),
    db.prepare('CREATE TABLE IF NOT EXISTS saves (player TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS daily (player TEXT PRIMARY KEY, streak INTEGER NOT NULL DEFAULT 0, claimed INTEGER NOT NULL DEFAULT 0,
      spun INTEGER NOT NULL DEFAULT 0, mday INTEGER NOT NULL DEFAULT 0, mdone TEXT NOT NULL DEFAULT '[]')`),
  ]);
  try { await db.prepare("ALTER TABLE daily ADD COLUMN stages TEXT NOT NULL DEFAULT '[]'").run(); } catch { /* exists */ }
  try { await db.prepare('ALTER TABLE daily ADD COLUMN best INTEGER NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  try { await db.prepare('ALTER TABLE daily ADD COLUMN shield INTEGER NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  // a temporary password set by the owner (support) works until tmp_until, and the player must then choose a new one
  try { await db.prepare('ALTER TABLE accounts ADD COLUMN tmp_until INTEGER NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  try { await db.prepare('ALTER TABLE accounts ADD COLUMN phone TEXT').run(); } catch { /* exists */ }
  ready = true;
}

/* ---------- small helpers ---------- */
const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async text => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const b64url = s => unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const newToken = () => { const a = new Uint8Array(32); crypto.getRandomValues(a); return hex(a); };
function randInt(n) { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; }
const CURS = { aed: 'gulf', sar: 'gulf', kwd: 'gulf', qar: 'gulf', bhd: 'gulf', omr: 'gulf', usd: 'west', eur: 'west', egp: 'egypt' };
const ID_RE = /^[0-9a-f-]{36}$/, TOK_RE = /^[0-9a-f]{32,64}$/;
const UNAME_RE = /^[\p{L}\p{N}_.]{3,20}$/u;
const ukeyOf = u => u.normalize('NFKC').toLowerCase();
function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
}

async function hashPass(pw, salt = crypto.getRandomValues(new Uint8Array(16)), iter = PBKDF2_ITER) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
  return `pbkdf2$${iter}$${b64(salt)}$${b64(bits)}`;
}
async function checkPass(pw, stored) {
  const [kind, iter, salt] = String(stored || '').split('$');
  if (kind !== 'pbkdf2') return false;
  return same(await hashPass(pw, unb64(salt), Number(iter)), stored);
}

// A device's own token (players.tok) or a login session token both prove who the player is.
export async function tokOk(db, id, tokHash, rowTok) {
  if (same(rowTok, tokHash)) return true;
  const s = await db.prepare('SELECT 1 AS ok FROM sessions WHERE tok = ?1 AND player = ?2').bind(tokHash, id).first('ok');
  return !!s;
}
async function who(db, body) {
  const { id, token } = body || {};
  if (typeof id !== 'string' || !ID_RE.test(id) || typeof token !== 'string' || !TOK_RE.test(token)) return null;
  const row = await db.prepare('SELECT id, tok, name, banned FROM players WHERE id = ?1').bind(id).first();
  if (!row || !(await tokOk(db, id, await sha256(token), row.tok))) return null;
  return row;
}
async function session(db, player) {
  const token = newToken();
  await db.prepare('INSERT INTO sessions (tok, player, created) VALUES (?1, ?2, ?3)').bind(await sha256(token), player, Date.now()).run();
  return token;
}
// Make a player row for a device that never reached the leaderboard yet.
async function ensurePlayer(db, body, name) {
  const { id, token } = body;
  if (typeof id !== 'string' || !ID_RE.test(id) || typeof token !== 'string' || !TOK_RE.test(token)) return { error: 'bad_id' };
  const row = await db.prepare('SELECT id, tok FROM players WHERE id = ?1').bind(id).first();
  const tok = await sha256(token);
  if (row) return (await tokOk(db, id, tok, row.tok)) ? { id } : { error: 'not_yours' };
  const cur = CURS[body.cur] ? body.cur : 'usd', now = Date.now();
  // same rule as the leaderboard: a new player starts under 1M
  const w = Number(body.wealth), wealth = Number.isFinite(w) && w > 0 ? Math.min(w, 1e6) : 0;
  const src = typeof body.src === 'string' && /^[a-z0-9_-]{1,24}$/.test(body.src) ? body.src : null;
  await db.prepare(`INSERT INTO players (id, tok, name, wealth, cur, region, created, updated, src) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8)`)
    .bind(id, tok, name, wealth, cur, CURS[cur], now, src).run();
  return { id, fresh: true };
}

/* ---------- Google ID tokens ---------- */
let certs = null, certsAt = 0;
async function googleKeys(env) {
  if (certs && Date.now() - certsAt < 3600000) return certs;
  const r = await fetch(env.GOOGLE_CERTS || 'https://www.googleapis.com/oauth2/v3/certs');
  if (!r.ok) throw new Error('certs');
  certs = (await r.json()).keys || []; certsAt = Date.now();
  return certs;
}
async function googleId(env, db, credential) {
  const clientId = await googleClient(env, db);
  if (!clientId || typeof credential !== 'string') return null;
  const parts = credential.split('.');
  if (parts.length !== 3) return null;
  let head, pay;
  try { head = JSON.parse(new TextDecoder().decode(b64url(parts[0]))); pay = JSON.parse(new TextDecoder().decode(b64url(parts[1]))); } catch { return null; }
  if (head.alg !== 'RS256') return null;
  const jwk = (await googleKeys(env)).find(k => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(parts[2]), enc.encode(parts[0] + '.' + parts[1]));
  if (!ok) return null;
  if (pay.aud !== clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(pay.iss)) return null;
  if (!(pay.exp * 1000 > Date.now()) || !pay.sub) return null;
  return { sub: String(pay.sub), email: pay.email_verified ? String(pay.email || '') : '', name: String(pay.given_name || pay.name || '') };
}
async function googleClient(env, db) {
  if (env.GOOGLE_CLIENT_ID) return String(env.GOOGLE_CLIENT_ID).trim();
  const v = await db.prepare("SELECT value FROM settings WHERE name = 'google_client_id'").first('value');
  return String(v || '').trim();
}
// A free username built from a Google name or e-mail.
async function freeName(db, base) {
  let b = (base || '').normalize('NFKC').replace(/[^\p{L}\p{N}_.]/gu, '').slice(0, 14);
  if (b.length < 3) b = 'player';
  for (let i = 0; i < 20; i++) {
    const u = i ? b + (1000 + randInt(9000)) : b;
    const taken = await db.prepare('SELECT 1 AS t FROM accounts WHERE ukey = ?1').bind(ukeyOf(u)).first('t');
    if (!taken) return u;
  }
  return b + newToken().slice(0, 6);
}

/* ---------- daily ---------- */
function hashNum(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
// A player's first day (made today, UAE day) gets no missions for sections that open later (stocks, luxury).
const LATE_KINDS = ['stock', 'lux'];
async function missionsOf(db, player, day) {
  let fresh = false;
  try { const c = await db.prepare('SELECT created FROM players WHERE id = ?1').bind(player).first('created'); fresh = c >= day * DAY - DAY_SHIFT; } catch { /* old row */ }
  return missionsFor(player, day, fresh);
}
function missionsFor(player, day, fresh) {
  let h = hashNum(player + ':' + day);
  const pool = MISSIONS.map((m, i) => i).filter(i => !fresh || !LATE_KINDS.includes(MISSIONS[i][0])), out = [], kinds = new Set();
  while (out.length < 3 && pool.length) {
    const j = h % pool.length; h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
    const i = pool.splice(j, 1)[0], [kind, n, gems] = MISSIONS[i];
    if (kinds.has(kind)) continue;
    kinds.add(kind); out.push({ id: 'm' + i, kind, n, gems });
  }
  return out;
}
async function dailyRow(db, player) {
  await db.prepare('INSERT OR IGNORE INTO daily (player) VALUES (?1)').bind(player).run();
  const row = await db.prepare('SELECT * FROM daily WHERE player = ?1').bind(player).first();
  const d = today();
  if (row.mday !== d) { row.mday = d; row.mdone = '[]'; await db.prepare("UPDATE daily SET mday = ?2, mdone = '[]' WHERE player = ?1").bind(player, d).run(); }
  return row;
}
async function serverDone(db, player, kind, row) {
  const d = today();
  if (kind === 'spin') return row.spun === d;
  if (kind === 'chest') {
    const since = d * DAY - DAY_SHIFT;
    return !!(await db.prepare("SELECT 1 AS x FROM gemlog WHERE player = ?1 AND reason LIKE 'chest %' AND reason != 'chest prize' AND created >= ?2 LIMIT 1").bind(player, since).first('x'));
  }
  return null;
}
async function dailyState(db, player) {
  const row = await dailyRow(db, player), d = today(), done = JSON.parse(row.mdone || '[]');
  const missions = [];
  for (const m of await missionsOf(db, player, d)) missions.push({ ...m, claimed: done.includes(m.id), server: await serverDone(db, player, m.kind, row) });
  const sh = row.claimed === d ? 0 : shieldNeed(row, d);
  const streakNext = row.claimed === d ? row.streak : row.claimed === d - 1 || sh ? row.streak + 1 : 1;
  return {
    day: d, streak: row.streak, canClaim: row.claimed !== d, nextIndex: (streakNext - 1) % 7, streakNext,
    rewards: STREAK, missions, bonus: MISSION_BONUS, bonusClaimed: done.includes('all'),
    wheel: WHEEL.map(w => w[1]), wheelOdds: WHEEL.map(w => w[0]), spinFree: row.spun !== d, spinGems: SPIN_GEMS,
    resetIn: (d + 1) * DAY - DAY_SHIFT - Date.now(),
    best: Math.max(row.best || 0, row.streak), ms: STREAK_MS,
    rescue: !sh && row.claimed === d - 2 && row.streak >= 3 ? { n: row.streak, cost: rescueCost(row.streak) } : null,
    shield: row.shield || 0, shieldMax: SHIELD_MAX, shieldCost: SHIELD_GEMS, shieldUse: sh,
  };
}
async function give(db, player, r, why) {
  const stmts = [];
  if (r.gems) stmts.push(db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(player, r.gems),
    db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), player, r.gems, why, Date.now()));
  if (r.boost) {
    const now = Date.now(), row = await db.prepare('SELECT boost_until, boost_x FROM players WHERE id = ?1').bind(player).first();
    const live = row && row.boost_until > now;
    stmts.push(db.prepare('UPDATE players SET boost_until = ?2, boost_x = ?3 WHERE id = ?1')
      .bind(player, (live ? row.boost_until : now) + r.hours * 3600000, Math.max(r.boost, live ? row.boost_x : 1)));
  }
  if (stmts.length) await db.batch(stmts);
}

/* ---------- routes ---------- */
export async function accountRoute({ db, env, path, method, body, json, isAdmin }) {
  if (method === 'GET' && path === 'auth/config') {
    const rows = (await db.prepare("SELECT name, value FROM settings WHERE name IN ('cf_beacon', 'px_meta', 'px_tt', 'ads_client', 'ads_test')").all()).results || [];
    const v = n => String((rows.find(r => r.name === n) || {}).value || '');
    return json({ google: await googleClient(env, db), cfb: v('cf_beacon'), px: { meta: v('px_meta'), tt: v('px_tt') },
      ads: { client: v('ads_client'), test: v('ads_test') === '1' }, ab: await abCfg(db).catch(() => ({})), pwmail: await pwmOn(db, env).catch(() => false) });
  }
  if (method !== 'POST') return null;

  if (path === 'admin/google/set') {
    if (!(await isAdmin(body.key))) return json({ error: 'forbidden' }, 403);
    const v = String(body.clientId || '').trim();
    if (v && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(v)) return json({ error: 'bad_input' }, 400);
    if (v) await db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('google_client_id', ?1)").bind(v).run();
    else await db.prepare("DELETE FROM settings WHERE name = 'google_client_id'").run();
    return json({ ok: true, google: v });
  }

  // Cloudflare Web Analytics beacon token (public: it is sent to every visitor's browser).
  if (path === 'admin/cfb/set') {
    if (!(await isAdmin(body.key))) return json({ error: 'forbidden' }, 403);
    const v = String(body.token || '').trim();
    if (v && !/^[A-Za-z0-9_-]{16,64}$/.test(v)) return json({ error: 'bad_input' }, 400);
    if (v) await db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('cf_beacon', ?1)").bind(v).run();
    else await db.prepare("DELETE FROM settings WHERE name = 'cf_beacon'").run();
    return json({ ok: true, cfb: v });
  }

  // Google AdSense publisher id for rewarded ads (public: it is in every page and in /ads.txt); test = Google's test ads.
  if (path === 'admin/ads/set') {
    if (!(await isAdmin(body.key))) return json({ error: 'forbidden' }, 403);
    // accepts the id itself, the ads.txt line or the whole AdSense <script> snippet pasted from Google
    const raw = String(body.client || '').trim(), m = raw.match(/pub-(\d{10,20})/);
    const client = m ? 'ca-pub-' + m[1] : raw;
    if (client && !/^ca-pub-\d{10,20}$/.test(client)) return json({ error: 'bad_input' }, 400);
    if (client) await db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('ads_client', ?1)").bind(client).run();
    else await db.prepare("DELETE FROM settings WHERE name = 'ads_client'").run();
    await db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('ads_test', ?1)").bind(body.test ? '1' : '0').run();
    return json({ ok: true, ads: { client, test: !!body.test } });
  }

  // Meta (Facebook/Instagram) and TikTok pixel ids: public, they are sent to every visitor's browser.
  if (path === 'admin/pixels/set') {
    if (!(await isAdmin(body.key))) return json({ error: 'forbidden' }, 403);
    const meta = String(body.meta || '').trim(), tt = String(body.tt || '').trim().toUpperCase();
    if ((meta && !/^\d{8,20}$/.test(meta)) || (tt && !/^[A-Z0-9]{10,32}$/.test(tt))) return json({ error: 'bad_input' }, 400);
    for (const [n, val] of [['px_meta', meta], ['px_tt', tt]]) {
      if (val) await db.prepare('INSERT OR REPLACE INTO settings (name, value) VALUES (?1, ?2)').bind(n, val).run();
      else await db.prepare('DELETE FROM settings WHERE name = ?1').bind(n).run();
    }
    return json({ ok: true, px: { meta, tt } });
  }

  if (path === 'auth/register') {
    const username = typeof body.username === 'string' ? body.username.normalize('NFKC').trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!UNAME_RE.test(username)) return json({ error: 'bad_username' }, 400);
    if (password.length < 6 || password.length > 200) return json({ error: 'short_password' }, 400);
    const ukey = ukeyOf(username);
    if (await db.prepare('SELECT 1 AS t FROM accounts WHERE ukey = ?1').bind(ukey).first('t')) return json({ error: 'taken' }, 409);
    // easy sign-up (su2): the email/phone is optional (it is only for a forgotten password), and with no game name the
    // username is used (or a free variant of it); the player keeps the one free rename for later
    const ct = String(body.contact || '').trim() ? contactClean(body.contact) : {};
    if (ct.error) return json({ error: ct.error }, 400);
    if ((ct.email || ct.phone) && await contactTaken(db, ct)) return json({ error: 'contact_taken' }, 409);
    const selfId = typeof body.id === 'string' ? body.id : '';
    let nm = nameClean(body.name), nbad = '';
    if (nm) { nbad = await nameProblem(db, nm, selfId); if (nbad) return json({ error: nbad }, 400); }
    else {
      const base = nameClean(username).slice(0, 14);
      const tries = [base, ...Array.from({ length: 6 }, () => base + (10 + Math.floor(Math.random() * 990)))];
      for (const t of tries) { if (!(await nameProblem(db, t, selfId))) { nm = t; break; } }
      if (!nm) nm = (body.cur === 'usd' || body.cur === 'eur' || body.cur === 'gbp' ? 'Player ' : 'لاعب ') + (1000 + Math.floor(Math.random() * 9000));
    }
    const p = await ensurePlayer(db, body, nm);
    if (p.error) return json({ error: p.error }, 403);
    const has = await db.prepare('SELECT ukey FROM accounts WHERE player = ?1').bind(p.id).first();
    if (has && has.ukey) return json({ error: 'has_account' }, 409);
    const pass = await hashPass(password);
    try {
      if (has) await db.prepare('UPDATE accounts SET ukey = ?2, uname = ?3, pass = ?4, email = COALESCE(email, ?5), phone = ?6 WHERE player = ?1').bind(p.id, ukey, username, pass, ct.email || null, ct.phone || null).run();
      else await db.prepare('INSERT INTO accounts (player, ukey, uname, pass, email, phone, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)').bind(p.id, ukey, username, pass, ct.email || null, ct.phone || null, Date.now()).run();
    } catch { return json({ error: 'taken' }, 409); }
    const old = (await db.prepare('SELECT name FROM players WHERE id = ?1').bind(p.id).first('name')) || '';
    await nameWrite(db, p.id, old, nm, 'signup');
    return json({ ok: true, username, name: nm });
  }

  // forgot password (pwmail1): a 6-digit code to the account's email, then a new password with it
  if (path === 'auth/forgot' || path === 'auth/reset') {
    const login = typeof body.login === 'string' ? body.login.normalize('NFKC').trim().slice(0, 120) : '';
    if (!login) return json({ error: 'bad_input' }, 400);
    const cols = 'SELECT player, uname, email, lock_until FROM accounts WHERE ';
    let acc = await db.prepare(cols + 'ukey = ?1').bind(ukeyOf(login)).first();
    if (!acc) { const ct = contactClean(login); if (ct.email) acc = await db.prepare(cols + 'lower(email) = ?1 LIMIT 1').bind(ct.email).first(); }
    if (path === 'auth/forgot') {
      if (!(await pwmOn(db, env))) return json({ error: 'no_mail' }, 400);
      const r = await pwmSend(db, env, acc, body.lang);
      if (r.error === 'too_many') return json({ error: 'too_many' }, 429);
      if (r.error) return json({ error: 'mail_fail' }, 502);
      return json(r);
    }
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 6 || password.length > 200) return json({ error: 'short_password' }, 400);
    if (!acc || !(await pwmCheck(db, acc.player, body.code))) return json({ error: 'bad_code' }, 403);
    const ban = await db.prepare('SELECT banned FROM players WHERE id = ?1').bind(acc.player).first('banned');
    if (ban) return json({ error: 'banned' }, 403);
    await db.prepare('UPDATE accounts SET pass = ?2, tmp_until = 0, fails = 0, lock_until = 0 WHERE player = ?1').bind(acc.player, await hashPass(password)).run();
    await db.prepare('DELETE FROM sessions WHERE player = ?1').bind(acc.player).run();   // every other device is signed out
    return json({ ok: true, id: acc.player, token: await session(db, acc.player), username: acc.uname });
  }
  if (path === 'auth/login') {
    const username = typeof body.username === 'string' ? body.username.normalize('NFKC').trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username || !password || password.length > 200) return json({ error: 'wrong_login' }, 400);
    // the login box takes the username, or the email / phone number given at sign-up
    const cols = 'SELECT player, uname, pass, fails, lock_until, tmp_until FROM accounts WHERE ';
    let acc = await db.prepare(cols + 'ukey = ?1').bind(ukeyOf(username)).first();
    if (!acc) {
      const ct = contactClean(username);
      if (ct.email) acc = await db.prepare(cols + 'lower(email) = ?1 AND pass IS NOT NULL LIMIT 1').bind(ct.email).first();
      else if (ct.phone) acc = await db.prepare(cols + "phone IS NOT NULL AND substr(replace(phone,'+',''), -9) = ?1 LIMIT 1").bind(ct.phone.replace(/^\+/, '').slice(-9)).first();
    }
    const now = Date.now();
    if (acc && acc.lock_until > now) return json({ error: 'locked', wait: Math.ceil((acc.lock_until - now) / 60000) }, 429);
    if (!acc || !(await checkPass(password, acc.pass))) {
      if (acc) {
        const fails = acc.fails + 1;
        if (fails >= 5) await wdNote(db, 'locked', acc.player, '');
        await db.prepare('UPDATE accounts SET fails = ?2, lock_until = ?3 WHERE player = ?1').bind(acc.player, fails >= 5 ? 0 : fails, fails >= 5 ? now + 10 * 60000 : 0).run();
      }
      return json({ error: 'wrong_login' }, 403);
    }
    if (acc.tmp_until && acc.tmp_until < now) return json({ error: 'temp_expired' }, 403);
    await db.prepare('UPDATE accounts SET fails = 0, lock_until = 0 WHERE player = ?1').bind(acc.player).run();
    const ban = await db.prepare('SELECT banned FROM players WHERE id = ?1').bind(acc.player).first('banned');
    if (ban) return json({ error: 'banned' }, 403);
    return json({ ok: true, id: acc.player, token: await session(db, acc.player), username: acc.uname, ...(acc.tmp_until ? { tmp: true } : {}) });
  }

  if (path === 'auth/google') {
    let g;
    try { g = await googleId(env, db, body.credential); } catch { return json({ error: 'google_down' }, 502); }
    if (!g) return json({ error: 'bad_google' }, 403);
    const found = await db.prepare('SELECT player, uname FROM accounts WHERE google = ?1').bind(g.sub).first();
    if (found) {
      const ban = await db.prepare('SELECT banned FROM players WHERE id = ?1').bind(found.player).first('banned');
      if (ban) return json({ error: 'banned' }, 403);
      return json({ ok: true, id: found.player, token: await session(db, found.player), username: found.uname, login: true });
    }
    // Not seen before: attach Google to this device's player (making an account if it has none).
    const me = await who(db, body);
    // Google checked this e-mail (g.email is only set when verified): an account that signed up with it is the same person,
    // so log in to it and link Google instead of making a second account (only when this device has no account of its own).
    if (g.email) {
      const mine = me ? await db.prepare('SELECT 1 AS t FROM accounts WHERE player = ?1').bind(me.id).first('t') : null;
      const byMail = mine ? null : await db.prepare("SELECT player, uname FROM accounts WHERE lower(email) = ?1 AND (google IS NULL OR google = '')")
        .bind(g.email.toLowerCase()).first();
      if (byMail) {
        const ban = await db.prepare('SELECT banned FROM players WHERE id = ?1').bind(byMail.player).first('banned');
        if (ban) return json({ error: 'banned' }, 403);
        await db.prepare('UPDATE accounts SET google = ?2 WHERE player = ?1').bind(byMail.player, g.sub).run();
        return json({ ok: true, id: byMail.player, token: await session(db, byMail.player), username: byMail.uname, login: true });
      }
    }
    if (me) {
      const acc = await db.prepare('SELECT player, uname, google FROM accounts WHERE player = ?1').bind(me.id).first();
      if (acc && acc.google) return json({ error: 'other_google' }, 409);
      if (acc) {
        await db.prepare('UPDATE accounts SET google = ?2, email = ?3 WHERE player = ?1').bind(me.id, g.sub, g.email).run();
        return json({ ok: true, id: me.id, token: body.token, username: acc.uname, linked: true });
      }
      const uname = await freeName(db, g.name || g.email.split('@')[0]);
      await db.prepare('INSERT INTO accounts (player, ukey, uname, email, google, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
        .bind(me.id, ukeyOf(uname), uname, g.email, g.sub, Date.now()).run();
      return json({ ok: true, id: me.id, token: body.token, username: uname, created: true });
    }
    const p = await ensurePlayer(db, body, cleanName(g.name) || 'Player');
    if (p.error) return json({ error: p.error }, 403);
    const uname = await freeName(db, g.name || g.email.split('@')[0]);
    await db.prepare('INSERT INTO accounts (player, ukey, uname, email, google, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
      .bind(p.id, ukeyOf(uname), uname, g.email, g.sub, Date.now()).run();
    return json({ ok: true, id: p.id, token: body.token, username: uname, created: true });
  }

  if (!['auth/me', 'auth/logout', 'auth/passwd', 'save/get', 'save/put', 'save/at', 'daily/state', 'daily/claim', 'daily/mission', 'daily/spin', 'daily/shield', 'stage/state', 'stage/claim'].includes(path)) return null;
  const me = await who(db, body);
  if (path === 'auth/me' && !me) return json({ account: null, known: false });
  if (!me) return json({ error: 'not_yours' }, 403);

  if (path === 'auth/me') {
    const acc = await db.prepare('SELECT uname, email, google, pass FROM accounts WHERE player = ?1').bind(me.id).first();
    let reset = 0;
    try { reset = (await db.prepare('SELECT reset_at FROM players WHERE id = ?1').bind(me.id).first('reset_at')) || 0; } catch { /* older table */ }
    const nmr = await db.prepare('SELECT name, nm_set FROM players WHERE id = ?1').bind(me.id).first();
    return json({ known: true, reset, name: nmr ? nmr.name : '', nmSet: !!(nmr && nmr.nm_set), account: acc ? { username: acc.uname, google: !!acc.google, email: acc.email || '', password: !!acc.pass } : null });
  }
  // choose a new password: after a temporary one no old password is asked for; otherwise the current one is
  if (path === 'auth/passwd') {
    const acc = await db.prepare('SELECT pass, tmp_until FROM accounts WHERE player = ?1').bind(me.id).first();
    if (!acc) return json({ error: 'no_account' }, 403);
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 6 || password.length > 200) return json({ error: 'short_password' }, 400);
    if (!acc.tmp_until && acc.pass && !(await checkPass(String(body.old || ''), acc.pass))) return json({ error: 'wrong_login' }, 403);
    await db.prepare('UPDATE accounts SET pass = ?2, tmp_until = 0, fails = 0, lock_until = 0 WHERE player = ?1').bind(me.id, await hashPass(password)).run();
    // other devices signed in to this account are signed out; this one stays
    await db.prepare('DELETE FROM sessions WHERE player = ?1 AND tok != ?2').bind(me.id, await sha256(body.token)).run();
    return json({ ok: true });
  }
  if (path === 'auth/logout') {
    await db.prepare('DELETE FROM sessions WHERE tok = ?1 AND player = ?2').bind(await sha256(body.token), me.id).run();
    return json({ ok: true });
  }
  const acc = await db.prepare('SELECT 1 AS a FROM accounts WHERE player = ?1').bind(me.id).first('a');
  if (!acc) return json({ error: 'no_account' }, 403);
  if (me.banned) return json({ error: 'banned' }, 403);

  if (path === 'save/get') {
    const row = await db.prepare('SELECT data, updated FROM saves WHERE player = ?1').bind(me.id).first();
    return json(row ? { data: row.data, updated: row.updated } : { data: null });
  }
  // sync1: `updated` of the cloud save, so a device can see that another device saved since it last synced
  if (path === 'save/at') {
    const u = await db.prepare('SELECT updated FROM saves WHERE player = ?1').bind(me.id).first('updated');
    return json({ updated: u || 0 });
  }
  if (path === 'save/put') {
    const data = typeof body.data === 'string' ? body.data : '';
    if (!data || data.length > SAVE_MAX) return json({ error: 'bad_input' }, 400);
    try { if (typeof JSON.parse(data) !== 'object') throw 0; } catch { return json({ error: 'bad_input' }, 400); }
    // `base` = the cloud save's `updated` this device last saw; a newer one came from another device: never overwrite it blindly
    // (the device then compares progress and keeps the bigger game). Old pages send no base and keep the old behaviour.
    const base = Number(body.base);
    if (body.base !== undefined && Number.isFinite(base)) {
      const u = await db.prepare('SELECT updated FROM saves WHERE player = ?1').bind(me.id).first('updated');
      if (u && u > base) return json({ error: 'newer', updated: u }, 409);
    }
    const now = Date.now();
    await db.prepare('INSERT OR REPLACE INTO saves (player, data, updated) VALUES (?1, ?2, ?3)').bind(me.id, data, now).run();
    return json({ ok: true, updated: now });
  }

  if (path === 'stage/state' || path === 'stage/claim') {
    await dailyRow(db, me.id);
    const row = await db.prepare('SELECT stages FROM daily WHERE player = ?1').bind(me.id).first();
    const got = JSON.parse(row.stages || '[]');
    if (path === 'stage/claim') {
      const s = Math.floor(Number(body.stage));
      if (!(s >= 1 && s < STAGE_AT.length)) return json({ error: 'bad_input' }, 400);
      if (got.includes(s)) return json({ error: 'claimed' }, 409);
      const w = await db.prepare('SELECT wealth FROM players WHERE id = ?1').bind(me.id).first('wealth');
      if (!(w >= STAGE_AT[s])) return json({ error: 'not_yet' }, 409);
      const r = await db.prepare('UPDATE daily SET stages = ?2 WHERE player = ?1 AND stages = ?3').bind(me.id, JSON.stringify([...got, s]), row.stages).run();
      if (!r.meta.changes) return json({ error: 'claimed' }, 409);
      const reward = stageReward(s);
      await give(db, me.id, reward, 'stage ' + s);
      return json({ ok: true, reward, got: [...got, s] });
    }
    return json({ got, at: STAGE_AT, rewards: STAGE_AT.map((_, s) => s ? stageReward(s) : null) });
  }
  if (path === 'daily/state') return json(await dailyState(db, me.id));
  if (path === 'daily/claim') {
    const row = await dailyRow(db, me.id), d = today();
    if (row.claimed === d) return json({ error: 'claimed' }, 409);
    // body.rescue: pay gems to keep a 3+ day streak that missed exactly one day
    const used = shieldNeed(row, d);
    const save = !used && !!body.rescue && row.claimed === d - 2 && row.streak >= 3;
    if (save) {
      const cost = rescueCost(row.streak);
      const pay = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(me.id, cost).run();
      if (!pay.meta.changes) return json({ error: 'no_gems' }, 402);
      await db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), me.id, -cost, 'streak rescue', Date.now()).run();
    }
    const streak = row.claimed === d - 1 || save || used ? row.streak + 1 : 1;
    const r = await db.prepare('UPDATE daily SET streak = ?2, claimed = ?3, best = MAX(best, ?2), shield = shield - ?5 WHERE player = ?1 AND claimed = ?4 AND shield >= ?5')
      .bind(me.id, streak, d, row.claimed, used).run();
    if (!r.meta.changes) {
      if (save) await db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, rescueCost(row.streak)).run();
      return json({ error: 'claimed' }, 409);
    }
    const reward = STREAK[(streak - 1) % 7];
    await give(db, me.id, reward, 'daily day ' + streak);
    const ms = STREAK_MS[streak] || null;
    if (ms) await give(db, me.id, ms, 'streak ' + streak);
    return json({ ok: true, streak, reward, ms, saved: save, shielded: used, ...(await dailyState(db, me.id)) });
  }
  if (path === 'daily/shield') {
    const row = await dailyRow(db, me.id);
    if ((row.shield || 0) >= SHIELD_MAX) return json({ error: 'full' }, 409);
    const pay = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(me.id, SHIELD_GEMS).run();
    if (!pay.meta.changes) return json({ error: 'no_gems' }, 402);
    const r = await db.prepare('UPDATE daily SET shield = shield + 1 WHERE player = ?1 AND shield < ?2').bind(me.id, SHIELD_MAX).run();
    if (!r.meta.changes) {
      await db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, SHIELD_GEMS).run();
      return json({ error: 'full' }, 409);
    }
    await db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), me.id, -SHIELD_GEMS, 'streak shield', Date.now()).run();
    const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, gems: g, ...(await dailyState(db, me.id)) });
  }
  if (path === 'daily/mission') {
    const row = await dailyRow(db, me.id), d = today(), done = JSON.parse(row.mdone || '[]');
    const list = await missionsOf(db, me.id, d), id = String(body.mission || '');
    let reward;
    if (id === 'all') {
      if (!list.every(m => done.includes(m.id))) return json({ error: 'not_done' }, 409);
      reward = { gems: MISSION_BONUS };
    } else {
      const m = list.find(x => x.id === id);
      if (!m) return json({ error: 'bad_input' }, 400);
      const sd = await serverDone(db, me.id, m.kind, row);
      if (sd === false) return json({ error: 'not_done' }, 409);
      reward = { gems: m.gems };
    }
    if (done.includes(id)) return json({ error: 'claimed' }, 409);
    const r = await db.prepare('UPDATE daily SET mdone = ?2 WHERE player = ?1 AND mdone = ?3 AND mday = ?4')
      .bind(me.id, JSON.stringify([...done, id]), row.mdone, d).run();
    if (!r.meta.changes) return json({ error: 'claimed' }, 409);
    await give(db, me.id, reward, 'mission ' + id);
    return json({ ok: true, reward, ...(await dailyState(db, me.id)) });
  }
  if (path === 'daily/spin') {
    const row = await dailyRow(db, me.id), d = today();
    if (body.paid === true) {
      const r = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(me.id, SPIN_GEMS).run();
      if (!r.meta.changes) return json({ error: 'no_gems' }, 402);
      await db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), me.id, -SPIN_GEMS, 'wheel spin', Date.now()).run();
    } else {
      if (row.spun === d) return json({ error: 'claimed' }, 409);
      const r = await db.prepare('UPDATE daily SET spun = ?2 WHERE player = ?1 AND spun = ?3').bind(me.id, d, row.spun).run();
      if (!r.meta.changes) return json({ error: 'claimed' }, 409);
    }
    let x = randInt(10000) / 100, index = WHEEL.length - 1;
    for (let i = 0; i < WHEEL.length; i++) { if (x < WHEEL[i][0]) { index = i; break; } x -= WHEEL[i][0]; }
    const reward = WHEEL[index][1];
    await give(db, me.id, reward, 'wheel');
    return json({ ok: true, index, reward, ...(await dailyState(db, me.id)) });
  }
  return null;
}

// the owner (support) sets a temporary password for a player's account: it works for 48 hours, and at sign-in the game
// asks for a new one. Easy to read out: no 0/O or 1/l/I.
export async function resetPass(db, player) {
  await accountSetup(db);
  const acc = await db.prepare('SELECT uname FROM accounts WHERE player = ?1').bind(player).first();
  if (!acc) return null;
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789', r = crypto.getRandomValues(new Uint8Array(10));
  const temp = [...r].map(x => abc[x % abc.length]).join('').replace(/^(.{5})/, '$1-');
  await db.prepare('UPDATE accounts SET pass = ?2, tmp_until = ?3, fails = 0, lock_until = 0 WHERE player = ?1')
    .bind(player, await hashPass(temp), Date.now() + 48 * 3600000).run();
  return { uname: acc.uname, temp };
}
