// In-game support: a player opens a ticket (problem, payment, account, idea, report), the owner answers from
// the control panel, the player gets a notification and reads the answer in the game.
//
//   POST /api/sup/list  {id, token}                  my tickets with their messages, and how many answers are unread
//   POST /api/sup/n     {id, token}                  unread answers (for the dot)
//   POST /api/sup/new   {id, token, cat, text, info}
//   POST /api/sup/reply {id, token, t, text}
//   POST /api/sup/seen  {id, token, t}
// Owner side (admin key, see src/admin.js): supAdmin()

import { pushEvent, ownerAlert } from './push.js';

const CATS = ['bug', 'pay', 'acc', 'idea', 'report', 'other'];
const CAT_AR = { bug: '🐞 مشكلة', pay: '💳 دفع', acc: '🔐 حساب', idea: '💡 اقتراح', report: '🚩 بلاغ', other: '💬 تاني' };
const MAX_OPEN = 3, MAX_NEW_DAY = 5, MAX_MSG_DAY = 30, LEN = 800;
const D = 86400000;

let ready = false;
export async function supSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, player TEXT NOT NULL, name TEXT NOT NULL, cat TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', created INTEGER NOT NULL, updated INTEGER NOT NULL, p_new INTEGER NOT NULL DEFAULT 0,
      a_new INTEGER NOT NULL DEFAULT 1, info TEXT NOT NULL DEFAULT '{}')`),
    db.prepare('CREATE INDEX IF NOT EXISTS tickets_player ON tickets (player, updated DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS tickets_status ON tickets (status, updated DESC)'),
    db.prepare('CREATE TABLE IF NOT EXISTS ticket_msgs (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket INTEGER NOT NULL, who TEXT NOT NULL, txt TEXT NOT NULL, created INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ticket_msgs_t ON ticket_msgs (ticket, id)'),
  ]);
  ready = true;
}

const clean = (v, n) => String(v == null ? '' : v).normalize('NFC').replace(/[\u0000-\u0008\u000b-\u001f\u007f<>]/g, ' ').replace(/[ \t]+/g, ' ').trim().slice(0, n);

async function withMsgs(db, list) {
  if (!list.length) return list;
  const ids = list.map(t => t.id);
  const { results } = await db.prepare(`SELECT ticket, who, txt, created FROM ticket_msgs WHERE ticket IN (${ids.map(() => '?').join(',')}) ORDER BY id`).bind(...ids).all();
  return list.map(t => ({ ...t, msgs: results.filter(m => m.ticket === t.id).map(({ ticket, ...m }) => m) }));
}

export async function supportRoute({ db, path, body, json, player }) {
  if (!path.startsWith('sup/')) return null;
  await supSetup(db);
  const me = await player(body);
  if (!me) return json({ error: 'not_yours' }, 403);
  const now = Date.now();

  if (path === 'sup/n') {
    const n = await db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE player = ?1 AND p_new = 1').bind(me.id).first('n');
    return json({ ok: true, n });
  }
  if (path === 'sup/list') {
    const { results } = await db.prepare('SELECT id, cat, status, created, updated, p_new FROM tickets WHERE player = ?1 ORDER BY updated DESC LIMIT 10').bind(me.id).all();
    return json({ ok: true, list: await withMsgs(db, results), n: results.filter(t => t.p_new).length });
  }
  if (path === 'sup/seen') {
    await db.prepare('UPDATE tickets SET p_new = 0 WHERE id = ?1 AND player = ?2').bind(Math.floor(Number(body.t) || 0), me.id).run();
    return json({ ok: true });
  }
  const sentToday = await db.prepare(`SELECT COUNT(*) AS n FROM ticket_msgs m JOIN tickets t ON t.id = m.ticket
    WHERE t.player = ?1 AND m.who = 'p' AND m.created > ?2`).bind(me.id, now - D).first('n');
  if (sentToday >= MAX_MSG_DAY) return json({ error: 'too_many' }, 429);

  if (path === 'sup/new') {
    const cat = CATS.includes(body.cat) ? body.cat : 'other', text = clean(body.text, LEN);
    if (text.length < 5) return json({ error: 'too_short' }, 400);
    const open = await db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE player = ?1 AND status != 'closed'").bind(me.id).first('n');
    if (open >= MAX_OPEN) return json({ error: 'too_many_open' }, 429);
    const day = await db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE player = ?1 AND created > ?2').bind(me.id, now - D).first('n');
    if (day >= MAX_NEW_DAY) return json({ error: 'too_many' }, 429);
    const info = {};
    const raw = body.info && typeof body.info === 'object' ? body.info : {};
    for (const k of ['lang', 'cur', 'ua', 'scr', 'tab']) if (raw[k] != null) info[k] = clean(raw[k], 160);
    const r = await db.prepare('INSERT INTO tickets (player, name, cat, created, updated, info) VALUES (?1, ?2, ?3, ?4, ?4, ?5)')
      .bind(me.id, me.name, cat, now, JSON.stringify(info)).run();
    const t = r.meta.last_row_id;
    await db.prepare("INSERT INTO ticket_msgs (ticket, who, txt, created) VALUES (?1, 'p', ?2, ?3)").bind(t, text, now).run();
    await ownerAlert(db, 'sup', `🛟 تذكرة جديدة (${CAT_AR[cat]}) من ${me.name}: ${text.slice(0, 120)}`, '/admin.html#sp');
    return json({ ok: true, t });
  }
  if (path === 'sup/reply') {
    const t = Math.floor(Number(body.t) || 0), text = clean(body.text, LEN);
    if (text.length < 1) return json({ error: 'too_short' }, 400);
    const row = await db.prepare('SELECT id, cat FROM tickets WHERE id = ?1 AND player = ?2').bind(t, me.id).first();
    if (!row) return json({ error: 'not_found' }, 404);
    await db.batch([
      db.prepare("INSERT INTO ticket_msgs (ticket, who, txt, created) VALUES (?1, 'p', ?2, ?3)").bind(t, text, now),
      db.prepare("UPDATE tickets SET status = 'open', updated = ?2, a_new = 1, p_new = 0 WHERE id = ?1").bind(t, now),
    ]);
    await ownerAlert(db, 'sup', `🛟 رد جديد من ${me.name}: ${text.slice(0, 120)}`, '/admin.html#sp');
    return json({ ok: true });
  }
  return json({ error: 'not_found' }, 404);
}

// owner side; called from src/admin.js after the key check
export async function supAdmin(db, op, body, json, audit) {
  await supSetup(db);
  const now = Date.now();
  if (op === 'sup/list') {
    const f = String(body.f || 'open');
    const where = f === 'all' ? '1' : f === 'ans' ? "t.status = 'ans'" : f === 'closed' ? "t.status = 'closed'" : "t.status = 'open'";
    const { results } = await db.prepare(`SELECT t.id, t.player, t.name, t.cat, t.status, t.created, t.updated, t.a_new,
        (SELECT txt FROM ticket_msgs m WHERE m.ticket = t.id ORDER BY m.id DESC LIMIT 1) AS last,
        (SELECT COUNT(*) FROM ticket_msgs m WHERE m.ticket = t.id) AS n
      FROM tickets t WHERE ${where} ORDER BY t.a_new DESC, t.updated DESC LIMIT 100`).all();
    const cnt = await db.prepare("SELECT SUM(status = 'open') AS open, SUM(a_new = 1) AS unread FROM tickets").first();
    return json({ ok: true, list: results, open: cnt.open || 0, unread: cnt.unread || 0 });
  }
  if (op === 'sup/get') {
    const t = await db.prepare('SELECT * FROM tickets WHERE id = ?1').bind(Math.floor(Number(body.t) || 0)).first();
    if (!t) return json({ error: 'not_found' }, 404);
    await db.prepare('UPDATE tickets SET a_new = 0 WHERE id = ?1').bind(t.id).run();
    const [x] = await withMsgs(db, [t]);
    try { x.info = JSON.parse(x.info || '{}'); } catch { x.info = {}; }
    const p = await db.prepare('SELECT name, cur, gems, paid_gems, wealth, banned FROM players WHERE id = ?1').bind(t.player).first();
    return json({ ok: true, t: x, p });
  }
  if (op === 'sup/reply') {
    const id = Math.floor(Number(body.t) || 0), text = clean(body.text, 1500), close = !!body.close;
    const t = await db.prepare('SELECT id, player, name FROM tickets WHERE id = ?1').bind(id).first();
    if (!t) return json({ error: 'not_found' }, 404);
    if (!text && !close) return json({ error: 'bad_input' }, 400);
    const q = [db.prepare('UPDATE tickets SET status = ?2, updated = ?3, a_new = 0, p_new = ?4 WHERE id = ?1').bind(id, close ? 'closed' : 'ans', now, text ? 1 : 0)];
    if (text) q.push(db.prepare("INSERT INTO ticket_msgs (ticket, who, txt, created) VALUES (?1, 'a', ?2, ?3)").bind(id, text, now));
    await db.batch(q);
    // a reply carrying a temporary password is not shown on the lock screen
    const secret = /\b[a-z2-9]{5}-[a-z2-9]{5}\b/.test(text);
    if (text) await pushEvent(db, t.player, 'sup', { t: secret ? '🛟 فريق الدعم رد على رسالتك، افتح اللعبة وشوف الرد' : '🛟 ' + text.slice(0, 150) });
    await audit(db, 'sup', t.player, t.name, { t: id, close, msg: text.slice(0, 120).replace(/\b[a-z0-9]{4,8}-[a-z0-9]{4,8}\b/gi, '•••••') } /* never log a temp password */).run();
    return json({ ok: true });
  }
  return null;
}
