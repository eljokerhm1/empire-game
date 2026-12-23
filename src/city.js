// Mayor election (myr1) and brand branches (frn1).
// Mayor: one election per country (= currency) per week (Monday-based, UTC+4). Candidates = the MYR_CANDS richest registered players of
// that currency when the week's first request comes in. Every registered player of that currency votes once a week (not for themselves,
// MYR_VOTE_GEMS for voting). The winner of week w is mayor in week w+1 and picks one perk (MYR_PERKS) for all players of the currency;
// picking pays MYR_GEMS once. The game applies the perk on the device.
// Branches: a player with a brand asks a friend to host a branch; once accepted the owner gets FRN_OWN % and the host FRN_HOST % income
// (on the device), FRN_MAX branches each way. Either side can close it.
import { log as gemLog } from './shop.js';
import { pushEvent, pushAll } from './push.js';

const DAY = 86400000, UAE = 4 * 3600000;
const dayOf = t => Math.floor((t + UAE) / DAY);
const weekOf = d => Math.floor((d + 3) / 7);
export const MYR_CANDS = 5, MYR_VOTE_GEMS = 2, MYR_GEMS = 10;
export const MYR_PERKS = ['food', 'move', 'shop', 'build', 'exp'];
export const FRN_MAX = 3, FRN_OWN = 2, FRN_HOST = 2;
const ACC = 'id IN (SELECT player FROM accounts)';

let ready = false;
export async function citySetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS myr_c (w INTEGER NOT NULL, cur TEXT NOT NULL, player TEXT NOT NULL, name TEXT NOT NULL, wealth REAL NOT NULL, votes INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (w, cur, player))'),
    db.prepare('CREATE TABLE IF NOT EXISTS myr_v (w INTEGER NOT NULL, player TEXT NOT NULL, cand TEXT NOT NULL, PRIMARY KEY (w, player))'),
    db.prepare('CREATE TABLE IF NOT EXISTS myr_m (w INTEGER NOT NULL, cur TEXT NOT NULL, player TEXT NOT NULL, name TEXT NOT NULL, perk TEXT NOT NULL DEFAULT \'\', PRIMARY KEY (w, cur))'),
    db.prepare("CREATE TABLE IF NOT EXISTS frn (owner TEXT NOT NULL, host TEXT NOT NULL, st TEXT NOT NULL DEFAULT 'p', at INTEGER NOT NULL, PRIMARY KEY (owner, host))"),
    db.prepare('CREATE INDEX IF NOT EXISTS frn_host ON frn (host, st)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS duel (id INTEGER PRIMARY KEY AUTOINCREMENT, a TEXT NOT NULL, b TEXT NOT NULL, st TEXT NOT NULL DEFAULT 'p',
      at INTEGER NOT NULL, ends INTEGER NOT NULL DEFAULT 0, a0 REAL NOT NULL DEFAULT 0, b0 REAL NOT NULL DEFAULT 0, a1 REAL NOT NULL DEFAULT 0, b1 REAL NOT NULL DEFAULT 0,
      win TEXT NOT NULL DEFAULT '', paid INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS duel_a ON duel (a, st)'), db.prepare('CREATE INDEX IF NOT EXISTS duel_b ON duel (b, st)'),
    db.prepare('CREATE TABLE IF NOT EXISTS spn (w INTEGER NOT NULL, player TEXT NOT NULL, t INTEGER NOT NULL, d INTEGER NOT NULL, PRIMARY KEY (w, player))'),
  ]);
  try { await db.prepare("ALTER TABLE spn ADD COLUMN lg TEXT NOT NULL DEFAULT ''").run(); } catch { /* already there */ }
  ready = true;
}

// candidates of (w, cur), made on first use
async function cands(db, w, cur, make) {
  let { results } = await db.prepare('SELECT player, name, votes, wealth FROM myr_c WHERE w = ?1 AND cur = ?2 ORDER BY votes DESC, wealth DESC').bind(w, cur).all();
  if (!results.length && make) {
    const { results: top } = await db.prepare(`SELECT id, name, wealth FROM players WHERE banned = 0 AND cur = ?1 AND wealth > 0 AND ${ACC} ORDER BY wealth DESC LIMIT ?2`).bind(cur, MYR_CANDS).all();
    if (top.length < 2) return [];
    await db.batch(top.map(p => db.prepare('INSERT OR IGNORE INTO myr_c (w, cur, player, name, wealth) VALUES (?1, ?2, ?3, ?4, ?5)').bind(w, cur, p.id, p.name, p.wealth)));
    ({ results } = await db.prepare('SELECT player, name, votes, wealth FROM myr_c WHERE w = ?1 AND cur = ?2 ORDER BY votes DESC, wealth DESC').bind(w, cur).all());
  }
  return results;
}

// mayor of (w, cur) = winner of w-1 (made once; needs at least one vote)
export async function mayorOf(db, w, cur) {
  let m = await db.prepare('SELECT player, name, perk FROM myr_m WHERE w = ?1 AND cur = ?2').bind(w, cur).first();
  if (m) return m;
  const last = await cands(db, w - 1, cur, false);
  if (!last.length || !last[0].votes) return null;
  const win = last[0];
  const r = await db.prepare('INSERT OR IGNORE INTO myr_m (w, cur, player, name) VALUES (?1, ?2, ?3, ?4)').bind(w, cur, win.player, win.name).run();
  if (r.meta.changes) await pushEvent(db, win.player, 'myr', {});
  return { player: win.player, name: win.name, perk: '' };
}

// shown on profiles: the country this player is mayor of this week
export async function mayorNow(db, id) {
  try { return (await db.prepare('SELECT cur FROM myr_m WHERE w = ?1 AND player = ?2').bind(weekOf(dayOf(Date.now())), id).first('cur')) || ''; } catch { return ''; }
}

// branches hosted by a player (for drawing their city)
export async function frnHosted(db, id) {
  try {
    const { results } = await db.prepare(`SELECT p.brd_n AS n, p.brd_l AS l, p.brd_c AS c FROM frn f JOIN players p ON p.id = f.owner AND p.banned = 0
      WHERE f.host = ?1 AND f.st = 'a' AND p.brd_n != '' LIMIT ?2`).bind(id, FRN_MAX).all();
    return results;
  } catch { return []; }
}

export async function cityRoute({ db, path, body, json, player, cc = '' }) {
  if (!/^(myr|frn|spn|duel|yr)\//.test(path)) return null;
  const me = await player(body);
  if (!me) return json({ error: 'auth' }, 401);
  if (me.banned) return json({ error: 'banned' }, 403);
  const now = Date.now(), d = dayOf(now), w = weekOf(d);
  const acct = await db.prepare('SELECT 1 AS a FROM accounts WHERE player = ?1').bind(me.id).first('a');
  me.cur = (await db.prepare('SELECT cur FROM players WHERE id = ?1').bind(me.id).first('cur')) || 'egp';

  /* ---- duel: 24 h wealth growth race between two friends ---- */
  if (path.startsWith('duel/')) {
    if (!acct) return json({ error: 'account' }, 403);
    await duelSettle(db, me.id, now);
    if (path === 'duel/ask') {
      const to = String(body.to || '');
      if (to === me.id || !(await friendsOk(db, me.id, to))) return json({ error: 'not_friend' }, 403);
      const open = await db.prepare("SELECT COUNT(*) AS n FROM duel WHERE (a = ?1 OR b = ?1) AND st IN ('p', 'a')").bind(me.id).first('n');
      if (open >= DU_MAX) return json({ error: 'full', max: DU_MAX }, 409);
      const pair = await db.prepare("SELECT 1 AS x FROM duel WHERE ((a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)) AND st IN ('p', 'a')").bind(me.id, to).first('x');
      if (pair) return json({ error: 'claimed' }, 409);
      await db.prepare('INSERT INTO duel (a, b, at) VALUES (?1, ?2, ?3)').bind(me.id, to, now).run();
      await pushEvent(db, to, 'duq', { n: me.name });
    }
    if (path === 'duel/ok') {
      const id = Number(body.d) || 0;
      const r = await db.prepare(`UPDATE duel SET st = 'a', ends = ?3, a0 = (SELECT wealth FROM players WHERE id = duel.a), b0 = (SELECT wealth FROM players WHERE id = duel.b)
        WHERE id = ?1 AND b = ?2 AND st = 'p' AND at > ?4`).bind(id, me.id, now + DU_MS, now - DU_MS).run();
      if (!r.meta.changes) return json({ error: 'not_found' }, 404);
      const a = await db.prepare('SELECT a FROM duel WHERE id = ?1').bind(id).first('a');
      await pushEvent(db, a, 'dua', { n: me.name });
    }
    if (path === 'duel/no') await db.prepare("DELETE FROM duel WHERE id = ?1 AND (a = ?2 OR b = ?2) AND st = 'p'").bind(Number(body.d) || 0, me.id).run();
    if (['duel/state', 'duel/ask', 'duel/ok', 'duel/no'].includes(path)) {
      const { results } = await db.prepare(`SELECT d.*, pa.name AS an, pb.name AS bn, pa.wealth AS aw, pb.wealth AS bw FROM duel d JOIN players pa ON pa.id = d.a JOIN players pb ON pb.id = d.b
        WHERE (d.a = ?1 OR d.b = ?1) AND (d.st IN ('p', 'a') OR d.ends > ?2) ORDER BY d.st = 'x', d.at DESC LIMIT 12`).bind(me.id, now - 3 * DAY).all();
      const list = results.filter(d => d.st !== 'p' || d.at > now - DU_MS).map(d => {
        const live = d.st === 'a', ga = live ? (d.a0 > 0 ? d.aw / d.a0 - 1 : 0) : (d.a0 > 0 ? d.a1 / d.a0 - 1 : 0), gb = live ? (d.b0 > 0 ? d.bw / d.b0 - 1 : 0) : (d.b0 > 0 ? d.b1 / d.b0 - 1 : 0);
        const mine = d.a === me.id;
        return { id: d.id, st: d.st, in: d.b === me.id && d.st === 'p', other: mine ? d.b : d.a, name: mine ? d.bn : d.an, at: d.at, ends: d.ends,
          me: mine ? ga : gb, them: mine ? gb : ga, win: d.win === '' ? '' : d.win === me.id ? 'me' : 'them', paid: d.paid && d.win === me.id };
      });
      const wins = await db.prepare("SELECT COUNT(*) AS n FROM duel WHERE win = ?1").bind(me.id).first('n');
      return json({ ok: true, list, max: DU_MAX, gems: DU_GEMS, wins });
    }
    return json({ error: 'not_found' }, 404);
  }

  /* ---- year in review ---- */
  if (path === 'yr/state') {
    const y = new Date(now + UAE).getUTCFullYear(), d0 = Math.floor(Date.UTC(y, 0, 1) / DAY);
    const p = await db.prepare('SELECT wealth, created FROM players WHERE id = ?1').bind(me.id).first();
    const q = (sql, ...a) => db.prepare(sql).bind(...a).first('n');
    const days = await q('SELECT COUNT(*) AS n FROM seen WHERE player = ?1 AND d >= ?2', me.id, d0).catch(() => 0);
    const above = await q(`SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND wealth > ?1 AND ${ACC}`, p.wealth);
    const all = await q(`SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND wealth > 0 AND ${ACC}`);
    const votes = await q('SELECT COUNT(*) AS n FROM myr_v WHERE player = ?1', me.id);
    const league = await q('SELECT COUNT(*) AS n FROM spn WHERE player = ?1', me.id);
    const duels = await q('SELECT COUNT(*) AS n FROM duel WHERE win = ?1', me.id);
    const friends = await q("SELECT COUNT(*) AS n FROM friends WHERE (a = ?1 OR b = ?1) AND st = 'f'", me.id).catch(() => 0);
    return json({ ok: true, y, created: p.created, days, rank: above + 1, all, top: all ? Math.max(1, Math.ceil((above + 1) / all * 100)) : 100, votes, league, duels, friends });
  }

  /* ---- football league ---- */
  if (path.startsWith('spn/')) {
    const dow = d - (7 * w - 3);
    // leagues (fbl1): the local league comes from the country the game is opened from (else the currency); the European and world
    // leagues open with wealth. Old rows have lg '' (the original league, kept for countries without their own).
    const local = SPN_CC[String(cc || '').toUpperCase()] || SPN_CUR[me.cur] || '';
    const lgs = [{ k: local, min: 0, ok: true }, ...SPN_ELITE.map(([k, min]) => ({ k, min, ok: (me.wealth || 0) >= min }))];
    const okLg = k => lgs.some(x => x.k === k && x.ok);
    const mine0 = await db.prepare('SELECT t, d, lg FROM spn WHERE w = ?1 AND player = ?2').bind(w, me.id).first();
    const want = typeof body.lg === 'string' ? body.lg : null;
    const lg = want !== null && okLg(want) ? want : mine0 ? mine0.lg : local;
    if (path === 'spn/set') {
      const t = Number(body.t);
      if (!Number.isInteger(t) || t < 0 || t >= SPN_TEAMS || (want !== null && !okLg(want))) return json({ error: 'bad_input' }, 400);
      const first = now >= spnKick(w, dow) ? dow + 1 : dow; // a round already played today does not count
      const r = await db.prepare('INSERT OR IGNORE INTO spn (w, player, t, d, lg) VALUES (?1, ?2, ?3, ?4, ?5)').bind(w, me.id, t, first, lg).run();
      if (!r.meta.changes) return json({ error: 'claimed' }, 409);
    }
    if (path === 'spn/claim') {
      const last = await db.prepare('SELECT t, d, lg FROM spn WHERE w = ?1 AND player = ?2').bind(w - 1, me.id).first();
      if (!last || last.d > SPN_LATE || last.t !== spnTable(w - 1, Infinity, last.lg)[0].t) return json({ error: 'no_prize' }, 409);
      const c = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(me.id, 'spn:' + (w - 1), now).run();
      if (!c.meta.changes) return json({ error: 'claimed' }, 409);
      await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, SPN_GEMS), gemLog(db, me.id, SPN_GEMS, 'league ' + (w - 1))]);
    }
    if (['spn/state', 'spn/set', 'spn/claim'].includes(path)) {
      const m1 = await db.prepare('SELECT t, d, lg FROM spn WHERE w = ?1 AND player = ?2').bind(w, me.id).first();
      const mine = m1 && m1.lg === lg ? m1 : null;
      const last = await db.prepare('SELECT t, d, lg FROM spn WHERE w = ?1 AND player = ?2').bind(w - 1, me.id).first();
      const { results: fans } = await db.prepare('SELECT t, COUNT(*) AS n FROM spn WHERE w = ?1 AND lg = ?2 GROUP BY t').bind(w, lg).all();
      const got = last ? await db.prepare('SELECT 1 AS x FROM claims WHERE player = ?1 AND key = ?2').bind(me.id, 'spn:' + (w - 1)).first('x') : null;
      const champ = spnTable(w - 1, Infinity, last ? last.lg : lg)[0].t;
      const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
      return json({ ok: true, w, dow, start: spnKick(w, 0) - SPN_KICK, rounds: spnRounds(w, now, lg), table: spnTable(w, now, lg), mine: mine ? mine.t : -1, mineD: mine ? mine.d : -1,
        lg, lgs, local, mineLg: m1 ? m1.lg : null, mineT: m1 ? m1.t : -1, lastLg: last ? last.lg : null,
        fans: Object.fromEntries(fans.map(f => [f.t, f.n])), last: { champ, mine: last ? last.t : -1, prize: !!(last && last.t === champ && last.d <= SPN_LATE && !got) },
        late: SPN_LATE, prizeGems: SPN_GEMS, gems: g });
    }
    return json({ error: 'not_found' }, 404);
  }

  /* ---- mayor ---- */
  if (path.startsWith('myr/')) {
    const cur = me.cur;
    if (path === 'myr/vote') {
      if (!acct) return json({ error: 'account' }, 403);
      const c = String(body.c || '');
      if (c === me.id) return json({ error: 'self' }, 400);
      const list = await cands(db, w, cur, true);
      if (!list.some(x => x.player === c)) return json({ error: 'bad_input' }, 400);
      const v = await db.prepare('INSERT OR IGNORE INTO myr_v (w, player, cand) VALUES (?1, ?2, ?3)').bind(w, me.id, c).run();
      if (!v.meta.changes) return json({ error: 'claimed' }, 409);
      await db.batch([db.prepare('UPDATE myr_c SET votes = votes + 1 WHERE w = ?1 AND cur = ?2 AND player = ?3').bind(w, cur, c),
        db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, MYR_VOTE_GEMS), gemLog(db, me.id, MYR_VOTE_GEMS, 'mayor vote ' + w)]);
    }
    if (path === 'myr/perk') {
      const k = String(body.k || '');
      if (!MYR_PERKS.includes(k)) return json({ error: 'bad_input' }, 400);
      const m = await mayorOf(db, w, cur);
      if (!m || m.player !== me.id) return json({ error: 'not_mayor' }, 403);
      const u = await db.prepare("UPDATE myr_m SET perk = ?3 WHERE w = ?1 AND cur = ?2 AND player = ?4 AND perk = ''").bind(w, cur, k, me.id).run();
      if (!u.meta.changes) return json({ error: 'claimed' }, 409);
      await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, MYR_GEMS), gemLog(db, me.id, MYR_GEMS, 'mayor ' + w)]);
    }
    if (path === 'myr/state' || path === 'myr/vote' || path === 'myr/perk') {
      const list = await cands(db, w, cur, true);
      const mine = await db.prepare('SELECT cand FROM myr_v WHERE w = ?1 AND player = ?2').bind(w, me.id).first('cand');
      const mayor = await mayorOf(db, w, cur);
      const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
      const voters = list.reduce((a, x) => a + x.votes, 0);
      return json({ ok: true, w, cur, ends: (w * 7 + 4) * DAY - UAE, cands: list.map(x => ({ id: x.player, name: x.name, votes: x.votes, w: x.wealth })),
        vote: mine || '', voters, mayor: mayor ? { id: mayor.player, name: mayor.name, perk: mayor.perk } : null, me: me.id, acct: !!acct,
        perks: MYR_PERKS, voteGems: MYR_VOTE_GEMS, mayorGems: MYR_GEMS, gems: g });
    }
    return json({ error: 'not_found' }, 404);
  }

  /* ---- branches ---- */
  const brand = await db.prepare('SELECT brd_n FROM players WHERE id = ?1').bind(me.id).first('brd_n');
  const isFriend = async o => { const [a, b] = me.id < o ? [me.id, o] : [o, me.id]; return !!(await db.prepare("SELECT 1 AS x FROM friends WHERE a = ?1 AND b = ?2 AND st = 'f'").bind(a, b).first('x')); };
  if (path === 'frn/ask') {
    const to = String(body.to || '');
    if (!brand) return json({ error: 'no_brand' }, 409);
    if (to === me.id || !(await isFriend(to))) return json({ error: 'not_friend' }, 403);
    const own = await db.prepare('SELECT COUNT(*) AS n FROM frn WHERE owner = ?1').bind(me.id).first('n');
    if (own >= FRN_MAX) return json({ error: 'full', max: FRN_MAX }, 409);
    const host = await db.prepare("SELECT COUNT(*) AS n FROM frn WHERE host = ?1 AND st = 'a'").bind(to).first('n');
    if (host >= FRN_MAX) return json({ error: 'host_full', max: FRN_MAX }, 409);
    const r = await db.prepare('INSERT OR IGNORE INTO frn (owner, host, at) VALUES (?1, ?2, ?3)').bind(me.id, to, now).run();
    if (!r.meta.changes) return json({ error: 'claimed' }, 409);
    await pushEvent(db, to, 'frnq', { n: brand });
  }
  if (path === 'frn/ok' || path === 'frn/no') {
    const from = String(body.from || '');
    if (path === 'frn/ok') {
      const host = await db.prepare("SELECT COUNT(*) AS n FROM frn WHERE host = ?1 AND st = 'a'").bind(me.id).first('n');
      if (host >= FRN_MAX) return json({ error: 'host_full', max: FRN_MAX }, 409);
      const u = await db.prepare("UPDATE frn SET st = 'a', at = ?3 WHERE owner = ?1 AND host = ?2 AND st = 'p'").bind(from, me.id, now).run();
      if (!u.meta.changes) return json({ error: 'not_found' }, 404);
      await pushEvent(db, from, 'frna', { n: me.name });
    } else await db.prepare("DELETE FROM frn WHERE owner = ?1 AND host = ?2 AND st = 'p'").bind(from, me.id).run();
  }
  if (path === 'frn/del') {
    const o = String(body.with || '');
    await db.prepare('DELETE FROM frn WHERE (owner = ?1 AND host = ?2) OR (owner = ?2 AND host = ?1)').bind(me.id, o).run();
  }
  if (['frn/state', 'frn/ask', 'frn/ok', 'frn/no', 'frn/del'].includes(path)) {
    const { results: own } = await db.prepare('SELECT f.host AS id, p.name, f.st, f.at FROM frn f JOIN players p ON p.id = f.host WHERE f.owner = ?1 ORDER BY f.at').bind(me.id).all();
    const { results: host } = await db.prepare(`SELECT f.owner AS id, p.name, p.brd_n AS n, p.brd_l AS l, p.brd_c AS c, f.st, f.at FROM frn f JOIN players p ON p.id = f.owner
      WHERE f.host = ?1 ORDER BY f.at`).bind(me.id).all();
    return json({ ok: true, brand: !!brand, own, host, max: FRN_MAX, ownPct: FRN_OWN, hostPct: FRN_HOST });
  }
  return json({ error: 'not_found' }, 404);
}

/* football league: SPN_TEAMS fictional teams, one round a day Mon..Sun at 20:00 UTC+4 (round robin, circle method), results seeded by week */
export const SPN_TEAMS = 8, SPN_GEMS = 8, SPN_LATE = 2;
// local leagues by IP country, then by currency; team names (real cities, made-up team names) live on the client (FBL)
const SPN_CC = { EG: 'eg', SA: 'sa', AE: 'ae', KW: 'kw', QA: 'qa', BH: 'bh', OM: 'om', MA: 'ma', DZ: 'dz', TN: 'tn', JO: 'jo', IQ: 'iq',
  GB: 'gb', ES: 'es', DE: 'de', IT: 'it', FR: 'fr', US: 'us' };
const SPN_CUR = { egp: 'eg', sar: 'sa', aed: 'ae', kwd: 'kw', qar: 'qa', bhd: 'bh', omr: 'om', usd: 'us' };
export const SPN_ELITE = [['eu', 1e11], ['wd', 1e14]];
const SPN_KICK = 20 * 3600000;
const spnKick = (w, r) => (7 * w - 3 + r) * DAY - UAE + SPN_KICK;
function spnRnd(...k) { let h = 2166136261; for (const c of k.join(':')) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } h ^= h >>> 13; h = Math.imul(h, 2246822507); h ^= h >>> 16; return (h >>> 0) / 4294967296; }
function spnGoals(l, ...k) { const L = Math.exp(-l); let p = 1, n = -1; let i = 0; do { n++; p *= spnRnd(...k, i++); } while (p > L && n < 7); return n; }
function spnPair(r) { const a = [0]; for (let i = 0; i < 7; i++) a.push(1 + (i + r) % 7); return [0, 1, 2, 3].map(i => [a[i], a[7 - i]]); }
export function spnRounds(w, now, lg = '') {
  const L = lg ? [lg] : []; // '' keeps the original seeds
  const str = [...Array(SPN_TEAMS)].map((_, t) => 0.7 + spnRnd('s', ...L, w, t) * 0.8);
  return [...Array(7)].map((_, r) => ({ at: spnKick(w, r), m: spnPair(r).map(([a, b]) => {
    if (now < spnKick(w, r)) return [a, b];
    return [a, b, spnGoals(1.35 * str[a] / str[b] ** 0.5, 'g', ...L, w, r, a), spnGoals(1.35 * str[b] / str[a] ** 0.5, 'g', ...L, w, r, b)];
  }) }));
}
export function spnTable(w, now, lg = '') {
  const t = [...Array(SPN_TEAMS)].map((_, i) => ({ t: i, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 }));
  for (const r of spnRounds(w, now, lg)) for (const m of r.m) {
    if (m.length < 4) continue;
    const [a, b, ga, gb] = m, A = t[a], B = t[b];
    A.p++; B.p++; A.gf += ga; A.ga += gb; B.gf += gb; B.ga += ga;
    if (ga > gb) { A.w++; B.l++; A.pts += 3; } else if (gb > ga) { B.w++; A.l++; B.pts += 3; } else { A.d++; B.d++; A.pts++; B.pts++; }
  }
  return t.sort((x, y) => y.pts - x.pts || (y.gf - y.ga) - (x.gf - x.ga) || y.gf - x.gf || x.t - y.t);
}

/* duels */
export const DU_MAX = 3, DU_GEMS = 5, DU_MS = 24 * 3600000;
async function friendsOk(db, x, y) {
  const [a, b] = x < y ? [x, y] : [y, x];
  return !!(await db.prepare("SELECT 1 AS x FROM friends WHERE a = ?1 AND b = ?2 AND st = 'f'").bind(a, b).first('x'));
}
// finish this player's duels that ran out: growth = wealth now / wealth at the start; the winner gets DU_GEMS once a day
async function duelSettle(db, id, now) {
  const { results } = await db.prepare("SELECT id FROM duel WHERE (a = ?1 OR b = ?1) AND st = 'a' AND ends <= ?2 LIMIT 5").bind(id, now).all();
  for (const { id: did } of results) {
    const u = await db.prepare(`UPDATE duel SET st = 'x', a1 = (SELECT wealth FROM players WHERE id = duel.a), b1 = (SELECT wealth FROM players WHERE id = duel.b)
      WHERE id = ?1 AND st = 'a'`).bind(did).run();
    if (!u.meta.changes) continue;
    const d = await db.prepare('SELECT * FROM duel WHERE id = ?1').bind(did).first();
    const ga = d.a0 > 0 ? d.a1 / d.a0 : 1, gb = d.b0 > 0 ? d.b1 / d.b0 : 1;
    const win = Math.abs(ga - gb) < 1e-9 ? '' : ga > gb ? d.a : d.b;
    if (!win) { await pushEvent(db, d.a, 'dud', {}); await pushEvent(db, d.b, 'dud', {}); continue; }
    const lose = win === d.a ? d.b : d.a, wn = await db.prepare('SELECT name FROM players WHERE id = ?1').bind(win).first('name');
    const c = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(win, 'duelday:' + dayOf(now), now).run();
    const st = [db.prepare('UPDATE duel SET win = ?2, paid = ?3 WHERE id = ?1').bind(did, win, c.meta.changes ? 1 : 0)];
    if (c.meta.changes) st.push(db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(win, DU_GEMS), gemLog(db, win, DU_GEMS, 'duel ' + did));
    await db.batch(st);
    await pushEvent(db, win, 'duw', {}); await pushEvent(db, lose, 'dul', { n: wn });
  }
}
// duels won in the last 7 days (profile title)
export async function duelWins(db, id) {
  try { return await db.prepare('SELECT COUNT(*) AS n FROM duel WHERE win = ?1 AND ends > ?2').bind(id, Date.now() - 7 * DAY).first('n'); } catch { return 0; }
}

// year in review: one notification to everyone on 28 Dec from 18:00 UTC+4 (or later until the 31st if the cron missed it), once a year
export async function yrCron(env) {
  const db = env.DB, t = new Date(Date.now() + UAE);
  if (t.getUTCMonth() !== 11 || t.getUTCDate() < 28 || (t.getUTCDate() === 28 && t.getUTCHours() < 18)) return;
  const y = String(t.getUTCFullYear());
  const done = await db.prepare("SELECT value FROM settings WHERE name = 'yr_pn'").first('value').catch(() => null);
  if (String(done) === y) return;
  await db.prepare("INSERT INTO settings (name, value) VALUES ('yr_pn', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(y).run();
  await pushAll(db, `🎁 حصاد سنتك ${y} جاهز! شوف أرقامك وشارك الكارت مع أصحابك`, `🎁 Your ${y} in review is ready! See your numbers and share the card with friends`, 'yr');
}
