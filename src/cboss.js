// Weekly alliance boss (cboss1): every alliance of CB_MIN+ members faces the week's rival corporation (client names it from b = w % 6).
// Three stages; HP is set when a stage starts from the members active in the last 3 days. Each member has CB_HITS_DAY hits a UAE day
// (the game takes some cash per hit); damage is rolled here. When a stage falls, every member with CB_PAY_MIN+ hits this week who joined
// over a day before gets CB_GEMS[stage] (claims 'cboss:<w>:<stage>', gemlog 'alliance boss <w>'), push ev_cbk.
//   POST boss/state   POST boss/hit
import { weekOf } from './extra.js';
import { log as gemLog } from './shop.js';
import { pushEvent } from './push.js';

const DAY = 86400000, WEEK = 7 * DAY, UAE = 4 * 3600000;
export const CB_MIN = 2, CB_HITS_DAY = 3, CB_PAY_MIN = 3, CB_GEMS = [5, 8, 12], CB_STAGE = [4, 6, 8], CB_BOSSES = 6;
const dayU = t => Math.floor((t + UAE) / DAY);
const ends = w => (w + 1) * WEEK + 4 * DAY;

let ready = false;
export async function cbossSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS cboss (clan TEXT NOT NULL, w INTEGER NOT NULL, st INTEGER NOT NULL DEFAULT 0, hp INTEGER NOT NULL,
      max INTEGER NOT NULL, act INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (clan, w))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS cboss_h (clan TEXT NOT NULL, w INTEGER NOT NULL, player TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0,
      dmg INTEGER NOT NULL DEFAULT 0, d INTEGER NOT NULL DEFAULT 0, dh INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (clan, w, player))`),
  ]);
  ready = true;
}

async function stageHp(db, clan, st, now) {
  const act = await db.prepare(`SELECT COUNT(*) AS n FROM clan_members m JOIN players p ON p.id = m.player
    WHERE m.clan = ?1 AND p.banned = 0 AND p.updated > ?2`).bind(clan, now - 3 * DAY).first('n');
  const a = Math.max(CB_MIN, Math.min(30, act || 0));
  return { act: a, hp: a * CB_STAGE[st] * 10 };
}

async function bossRow(db, clan, w, now) {
  let r = await db.prepare('SELECT * FROM cboss WHERE clan = ?1 AND w = ?2').bind(clan, w).first();
  if (!r) {
    const s = await stageHp(db, clan, 0, now);
    await db.prepare('INSERT OR IGNORE INTO cboss (clan, w, st, hp, max, act, at) VALUES (?1, ?2, 0, ?3, ?3, ?4, ?5)').bind(clan, w, s.hp, s.act, now).run();
    r = await db.prepare('SELECT * FROM cboss WHERE clan = ?1 AND w = ?2').bind(clan, w).first();
  }
  return r;
}

async function bossState(db, me, now) {
  const m = await db.prepare('SELECT clan, joined FROM clan_members WHERE player = ?1').bind(me).first();
  if (!m) return { on: false, clan: false };
  const n = await db.prepare('SELECT COUNT(*) AS n FROM clan_members WHERE clan = ?1').bind(m.clan).first('n');
  const w = weekOf(now), base = { w, b: ((w % CB_BOSSES) + CB_BOSSES) % CB_BOSSES, ends: ends(w), gems: CB_GEMS, hitsDay: CB_HITS_DAY, payMin: CB_PAY_MIN };
  if (n < CB_MIN) return { on: false, clan: true, need: CB_MIN, ...base };
  const r = await bossRow(db, m.clan, w, now);
  const h = await db.prepare('SELECT hits, dmg, d, dh FROM cboss_h WHERE clan = ?1 AND w = ?2 AND player = ?3').bind(m.clan, w, me).first();
  const today = dayU(now), left = CB_HITS_DAY - (h && h.d === today ? h.dh : 0);
  const { results: top } = await db.prepare(`SELECT p.name, h.hits, h.dmg FROM cboss_h h JOIN players p ON p.id = h.player
    WHERE h.clan = ?1 AND h.w = ?2 ORDER BY h.dmg DESC LIMIT 10`).bind(m.clan, w).all();
  return { on: true, clan: true, ...base, st: r.st, hp: r.hp, max: r.max, act: r.act, hits: h ? h.hits : 0, dmg: h ? h.dmg : 0, left, top,
    newbie: m.joined > now - DAY };
}

export async function cbossRoute({ db, path, body, json, player }) {
  if (!path.startsWith('boss/')) return null;
  const me = await player(body);
  if (!me) return json({ error: 'auth' }, 401);
  if (me.banned) return json({ error: 'banned' }, 403);
  const now = Date.now();
  if (path === 'boss/state') return json({ ok: true, ...(await bossState(db, me.id, now)) });
  if (path !== 'boss/hit') return json({ error: 'not_found' }, 404);

  const s0 = await bossState(db, me.id, now);
  if (!s0.on) return json({ error: s0.clan ? 'small' : 'no_clan' }, 409);
  if (s0.st >= 3) return json({ error: 'done' }, 409);
  if (s0.left <= 0) return json({ error: 'tomorrow' }, 409);
  const m = await db.prepare('SELECT clan FROM clan_members WHERE player = ?1').bind(me.id).first('clan');
  const w = s0.w, today = dayU(now);
  // take today's hit first (one row per member), so two taps at once cannot pass the daily limit
  await db.prepare('INSERT OR IGNORE INTO cboss_h (clan, w, player) VALUES (?1, ?2, ?3)').bind(m, w, me.id).run();
  const take = await db.prepare(`UPDATE cboss_h SET dh = CASE WHEN d = ?4 THEN dh + 1 ELSE 1 END, d = ?4, hits = hits + 1
    WHERE clan = ?1 AND w = ?2 AND player = ?3 AND (d != ?4 OR dh < ?5)`).bind(m, w, me.id, today, CB_HITS_DAY).run();
  if (!take.meta.changes) return json({ error: 'tomorrow' }, 409);
  const crit = Math.random() < 0.12, dmg = Math.round((8 + Math.random() * 4) * (crit ? 2.5 : 1));
  const hit = await db.prepare('UPDATE cboss SET hp = MAX(0, hp - ?3) WHERE clan = ?1 AND w = ?2 AND st < 3 AND hp > 0').bind(m, w, dmg).run();
  let fell = -1, paid = 0;
  if (hit.meta.changes) {
    await db.prepare('UPDATE cboss_h SET dmg = dmg + ?4 WHERE clan = ?1 AND w = ?2 AND player = ?3').bind(m, w, me.id, dmg).run();
    const r = await db.prepare('SELECT st, hp FROM cboss WHERE clan = ?1 AND w = ?2').bind(m, w).first();
    if (r && r.hp === 0 && r.st < 3) {
      const nx = r.st + 1, s = nx < 3 ? await stageHp(db, m, nx, now) : { hp: 0, act: 0 };
      const up = await db.prepare('UPDATE cboss SET st = ?3, hp = ?4, max = CASE WHEN ?4 > 0 THEN ?4 ELSE max END, act = CASE WHEN ?5 > 0 THEN ?5 ELSE act END, at = ?6 WHERE clan = ?1 AND w = ?2 AND st = ?7 AND hp = 0')
        .bind(m, w, nx, s.hp, s.act, now, r.st).run();
      if (up.meta.changes) {
        fell = r.st;
        const g = CB_GEMS[r.st], key = 'cboss:' + w + ':' + r.st;
        const { results } = await db.prepare(`SELECT h.player FROM cboss_h h JOIN clan_members c ON c.player = h.player AND c.clan = h.clan
          WHERE h.clan = ?1 AND h.w = ?2 AND h.hits >= ?3 AND c.joined < ?4`).bind(m, w, CB_PAY_MIN, now - DAY).all();
        for (const x of results) {
          const c = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(x.player, key, now).run();
          if (!c.meta.changes) continue;
          await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(x.player, g), gemLog(db, x.player, g, 'alliance boss ' + w)]);
          if (x.player === me.id) paid = g; else await pushEvent(db, x.player, 'cbk', { n: g });
        }
      }
    }
  } else {
    // the stage fell a moment ago: give the hit back
    await db.prepare('UPDATE cboss_h SET dh = MAX(0, dh - 1), hits = MAX(0, hits - 1) WHERE clan = ?1 AND w = ?2 AND player = ?3').bind(m, w, me.id).run();
    return json({ error: 'busy', ...(await bossState(db, me.id, now)) }, 409);
  }
  const gems = paid ? await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems') : undefined;
  return json({ ...(await bossState(db, me.id, now)), ok: true, hit: dmg, crit, fell, paid, bal: gems });
}
