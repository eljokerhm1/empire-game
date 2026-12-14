// Live feed: short messages every player sees for a few seconds at the top of the screen.
//
//   POST /api/feed/hi   {id, token}          "X just opened the game" (once per 30 minutes per player)
//   POST /api/feed/buy  {id, token, k, i}    "X bought <luxury item> / opened a <sector> company" (once per 2 minutes)
//   GET  /api/feed/list?since=<id>           the newest events of the last 15 minutes
//
// Stage-ups and reaching the top 3 are not reported by the game: the server works them out itself
// from the wealth each score update stores (feedCheck), so nobody can fake them.

import { STAGE_AT } from './account.js';

const MIN = 60000;
const KEEP = 15 * MIN;
const BUY_KIND = ['lux', 'co'];

let ready = false;
export async function feedSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS feed (id INTEGER PRIMARY KEY AUTOINCREMENT, player TEXT NOT NULL, name TEXT NOT NULL,
      k TEXT NOT NULL, a INTEGER NOT NULL DEFAULT 0, r INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS feed_created ON feed (created)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS feed_state (player TEXT PRIMARY KEY, stage INTEGER NOT NULL DEFAULT 0, top INTEGER NOT NULL DEFAULT 0,
      hi_at INTEGER NOT NULL DEFAULT 0, buy_at INTEGER NOT NULL DEFAULT 0)`),
  ]);
  ready = true;
}

const stageOf = w => { let s = 0; for (let i = 1; i < STAGE_AT.length; i++) if (w >= STAGE_AT[i]) s = i; return s; };
const rankOf = async (db, w) => 1 + await db.prepare('SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND wealth > ?1').bind(w).first('n');

function add(db, player, name, k, a, r, now) {
  return db.prepare('INSERT INTO feed (player, name, k, a, r, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(player, name, k, a, r, now);
}

// Called after a score update: announce a new stage, and entering (or climbing inside) the top 3.
export async function feedCheck(db, id) {
  await feedSetup(db);
  const p = await db.prepare('SELECT name, wealth, banned FROM players WHERE id = ?1').bind(id).first();
  if (!p || p.banned) return;
  const now = Date.now(), s = stageOf(p.wealth);
  const st = await db.prepare('SELECT stage, top FROM feed_state WHERE player = ?1').bind(id).first();
  if (!st) {
    // first time we see this player: remember where they are without announcing old progress
    await db.prepare('INSERT OR IGNORE INTO feed_state (player, stage) VALUES (?1, ?2)').bind(id, s).run();
    return;
  }
  const third = await db.prepare('SELECT wealth FROM players WHERE banned = 0 ORDER BY wealth DESC LIMIT 1 OFFSET 2').first('wealth');
  const inTop = third == null || p.wealth >= third;
  const stageUp = s > st.stage;
  if (!stageUp && !inTop && !st.top) return;
  const rank = (stageUp || inTop) ? await rankOf(db, p.wealth) : 0;
  const q = [];
  // the stage is claimed in the same statement, so two updates at once announce it only once
  if (stageUp) {
    q.push(add(db, id, p.name, 'stage', s + 1, rank, now));
  }
  const top = rank >= 1 && rank <= 3 ? rank : 0;
  if (top && (!st.top || top < st.top)) q.push(add(db, id, p.name, 'top', top, top, now));
  if (stageUp) {
    const r = await db.prepare('UPDATE feed_state SET stage = ?2, top = ?3 WHERE player = ?1 AND stage < ?2').bind(id, s, top).run();
    if (!r.meta.changes) return;
  } else {
    await db.prepare('UPDATE feed_state SET top = ?2 WHERE player = ?1').bind(id, top).run();
  }
  if (q.length) await db.batch(q);
}

export async function feedRoute({ db, path, method, url, body, json, player }) {
  if (!path.startsWith('feed/')) return null;
  await feedSetup(db);
  const now = Date.now();

  if (method === 'GET' && path === 'feed/list') {
    const since = Math.max(0, Math.floor(Number(url.searchParams.get('since')) || 0));
    const { results } = await db.prepare(`SELECT f.id, f.player, f.name, f.k, f.a, f.r, f.created FROM feed f JOIN players p ON p.id = f.player AND p.banned = 0
      WHERE f.id > ?1 AND f.created > ?2 ORDER BY f.id DESC LIMIT 15`).bind(since, now - KEEP).all();
    if (Math.random() < 0.02) await db.prepare('DELETE FROM feed WHERE created < ?1').bind(now - 24 * 60 * MIN).run();
    return json({ list: results.reverse(), now });
  }
  if (method !== 'POST') return null;

  const me = await player(body);
  if (!me) return json({ error: 'not_yours' }, 403);
  if (me.banned) return json({ ok: true });
  await db.prepare('INSERT OR IGNORE INTO feed_state (player, stage) VALUES (?1, ?2)').bind(me.id, stageOf(me.wealth)).run();

  if (path === 'feed/hi') {
    const r = await db.prepare('UPDATE feed_state SET hi_at = ?2 WHERE player = ?1 AND hi_at < ?3').bind(me.id, now, now - 30 * MIN).run();
    if (!r.meta.changes) return json({ ok: true, quiet: true });
    await add(db, me.id, me.name, 'hi', 0, await rankOf(db, me.wealth), now).run();
    return json({ ok: true });
  }
  if (path === 'feed/buy') {
    const k = String(body.k || ''), i = Math.floor(Number(body.i));
    if (!BUY_KIND.includes(k) || !(i >= 0 && i < 200)) return json({ error: 'bad_input' }, 400);
    const r = await db.prepare('UPDATE feed_state SET buy_at = ?2 WHERE player = ?1 AND buy_at < ?3').bind(me.id, now, now - 2 * MIN).run();
    if (!r.meta.changes) return json({ ok: true, quiet: true });
    await add(db, me.id, me.name, k, i, 0, now).run();
    return json({ ok: true });
  }
  return null;
}
