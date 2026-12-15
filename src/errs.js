// Errors from players' devices: the game sends its uncaught script errors here, grouped by where they happen,
// so the owner sees them in the control panel (section «er») before anyone complains.
//   POST /api/err {msg, src, line, col, stack, ver, lang, tab, id?}   no login needed (guests too)
// Owner side (admin key, through src/admin.js): admin/x/err/list {f}, admin/x/err/set {sig, status: 'ok'|'new'|'del'}
// An error reaching 3 different devices sends one owner alert (kind 'err'); one marked fixed that comes back turns new again.

import { ownerAlert } from './push.js';

const D = 86400000;
let ready = false;
async function errSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS errs (sig TEXT PRIMARY KEY, msg TEXT NOT NULL, src TEXT NOT NULL, line INTEGER NOT NULL,
      stack TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, devs INTEGER NOT NULL DEFAULT 0, first INTEGER NOT NULL, last INTEGER NOT NULL,
      ua TEXT NOT NULL DEFAULT '', info TEXT NOT NULL DEFAULT '', player TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'new', told INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE TABLE IF NOT EXISTS err_dev (sig TEXT NOT NULL, dev TEXT NOT NULL, PRIMARY KEY (sig, dev))'),
  ]);
  ready = true;
}

const cut = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').slice(0, n);
// noise from browser extensions, other sites' scripts, old browsers and lost connections: not ours to fix
const NOISE = /^(Script error\.?|ResizeObserver loop|Non-Error promise rejection|.*(Failed to fetch|NetworkError|Load failed|network error|The operation was aborted)|.*chrome-extension:|.*moz-extension:|.*safari-extension:)/i;

async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].slice(0, 10).map(x => x.toString(16).padStart(2, '0')).join('');
}

// at most 30 reports a minute from one address (per worker instance): stops a loop on one device, while
// many phones behind one mobile-carrier address still get through (the game sends at most 8 per visit)
const RL = new Map();
function limited(ip, now) {
  if (RL.size > 5000) RL.clear();
  const r = RL.get(ip) || { t: now, n: 0 };
  if (now - r.t > 60000) { r.t = now; r.n = 0; }
  r.n++; RL.set(ip, r);
  return r.n > 30;
}

export async function errRoute({ db, path, body, json, request }) {
  if (path !== 'err') return null;
  const now = Date.now(), ip = (request && request.headers.get('cf-connecting-ip')) || '?';
  if (limited(ip, now)) return json({ ok: true });
  const msg = cut(body.msg, 300).trim(), src = cut(body.src, 200), line = Math.max(0, Math.floor(Number(body.line) || 0));
  const origin = request ? new URL(request.url).origin : '';
  if (!msg || NOISE.test(msg) || (src && !src.startsWith(origin + '/'))) return json({ ok: true });     // only our own pages
  await errSetup(db);
  // same message at the same place = same error (numbers in messages vary, so they are left out of the key)
  const place = src.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '') + ':' + line;
  const sig = await sha(msg.replace(/\d+/g, '#') + '|' + place);
  const ua = cut(request && request.headers.get('user-agent'), 200);
  const dev = typeof body.id === 'string' && /^[0-9a-f-]{36}$/.test(body.id) ? body.id : await sha(ip + ua);
  const info = JSON.stringify({ ver: cut(body.ver, 20), lang: cut(body.lang, 4), tab: cut(body.tab, 20), col: Math.floor(Number(body.col) || 0), scr: cut(body.scr, 15) });
  const r = await db.batch([
    db.prepare(`INSERT INTO errs (sig, msg, src, line, stack, n, devs, first, last, ua, info, player) VALUES (?1, ?2, ?3, ?4, ?5, 1, 0, ?6, ?6, ?7, ?8, ?9)
      ON CONFLICT (sig) DO UPDATE SET n = n + 1, last = ?6, ua = ?7, info = ?8, player = CASE WHEN ?9 != '' THEN ?9 ELSE player END,
        stack = CASE WHEN length(?5) > length(stack) THEN ?5 ELSE stack END, status = CASE WHEN status = 'ok' THEN 'new' ELSE status END,
        told = CASE WHEN status = 'ok' THEN 0 ELSE told END`)
      .bind(sig, msg, place, line, cut(body.stack, 1500), now, ua, info, dev === body.id ? dev : ''),
    db.prepare('INSERT OR IGNORE INTO err_dev (sig, dev) VALUES (?1, ?2)').bind(sig, dev),
  ]);
  if (r[1].meta.changes) {
    await db.prepare('UPDATE errs SET devs = devs + 1 WHERE sig = ?1').bind(sig).run();
    const e = await db.prepare('SELECT devs, told FROM errs WHERE sig = ?1').bind(sig).first();
    if (e && e.devs >= 3 && !e.told) {
      await db.prepare('UPDATE errs SET told = 1 WHERE sig = ?1').bind(sig).run();
      await ownerAlert(db, 'err', `🐞 خطأ في اللعبة ظهر عند ${e.devs} أجهزة: ${msg.slice(0, 90)}`, '/admin.html#er');
    }
  }
  return json({ ok: true });
}

export async function errAdmin(db, op, body, json, audit) {
  await errSetup(db);
  const now = Date.now();
  if (op === 'err/list') {
    const f = String(body.f || 'new');
    const where = f === 'ok' ? "status = 'ok'" : f === 'all' ? '1' : "status = 'new'";
    const { results } = await db.prepare(`SELECT sig, msg, src, line, stack, n, devs, first, last, ua, info, player, status FROM errs WHERE ${where}
      ORDER BY (last > ?1) DESC, devs DESC, last DESC LIMIT 100`).bind(now - D).all();
    const k = await db.prepare("SELECT SUM(status = 'new') AS open, SUM(last > ?1) AS day, COALESCE(SUM(CASE WHEN last > ?1 THEN n END), 0) AS n FROM errs").bind(now - D).first();
    return json({ ok: true, list: results.map(r => { try { r.info = JSON.parse(r.info); } catch { r.info = {}; } return r; }), k });
  }
  if (op === 'err/set') {
    const sig = String(body.sig || ''), st = String(body.status || '');
    if (st === 'all_ok') {
      await db.prepare("UPDATE errs SET status = 'ok' WHERE status = 'new'").run();
    } else if (st === 'del') {
      await db.batch([db.prepare('DELETE FROM errs WHERE sig = ?1').bind(sig), db.prepare('DELETE FROM err_dev WHERE sig = ?1').bind(sig)]);
    } else if (st === 'ok' || st === 'new') {
      await db.prepare('UPDATE errs SET status = ?2, told = CASE WHEN ?2 = \'ok\' THEN 0 ELSE told END WHERE sig = ?1').bind(sig, st).run();
    } else return json({ error: 'bad_input' }, 400);
    await audit(db, 'err', '', '', { sig, status: st }).run();
    return json({ ok: true });
  }
  return null;
}

// once a day: forget errors not seen for 30 days
export async function errCron(db, now) {
  if (new Date(now).getUTCMinutes() !== 7 || new Date(now).getUTCHours() !== 3) return;
  await errSetup(db);
  const old = now - 30 * D;
  await db.batch([
    db.prepare('DELETE FROM err_dev WHERE sig IN (SELECT sig FROM errs WHERE last < ?1)').bind(old),
    db.prepare('DELETE FROM errs WHERE last < ?1').bind(old),
  ]);
}

// new errors for the panel's badge
export async function errCount(db) {
  try { await errSetup(db); return (await db.prepare("SELECT COUNT(*) AS n FROM errs WHERE status = 'new' AND devs >= 2").first('n')) || 0; } catch { return 0; }
}
