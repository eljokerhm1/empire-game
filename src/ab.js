// A/B tests (ab1). A test splits NEW players (first visit) into A and B; the game picks the side from the player id, remembers it
// on the device and tells the server once (ab/join). The panel («mk2» → 🧪) shows, per side: players, account made, played 15 min,
// came back the next day / after a week, paying players and money; the owner can stop the test or make one side the rule for everyone.
// Settings 'ab' = {<key>: {on, pct (share in B), win ('' | 'a' | 'b')}}; the game reads it from /api/auth/config.
//   acct: A = account first (sign-up box when the game opens), B = play first (sign-up box after 3 minutes of play)

const D = 86400000;
export const AB_DEF = {
  acct: { ar: 'الحساب: A = أول ما اللعبة تفتح · B = بعد 3 دقايق لعب', en: 'Account: A = when the game opens · B = after 3 minutes of play' },
};
const DEF = { acct: { on: 0, pct: 50, win: '' } };

let ready = false;
async function setup(db) {
  if (ready) return;
  await db.prepare('CREATE TABLE IF NOT EXISTS ab_join (player TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (player, k))').run();
  ready = true;
}

export async function abCfg(db) {
  let c = {};
  try { c = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'ab'").first('value')) || '{}') || {}; } catch { c = {}; }
  const out = {};
  for (const k of Object.keys(AB_DEF)) {
    const x = { ...DEF[k], ...(c[k] || {}) };
    out[k] = { on: x.on ? 1 : 0, pct: Math.max(5, Math.min(95, Math.floor(Number(x.pct) || 50))), win: ['a', 'b'].includes(x.win) ? x.win : '' };
  }
  return out;
}

// player route: POST ab/join {k, v}
export async function abJoin(db, me, body, json) {
  await setup(db);
  const k = String(body.k || ''), v = String(body.v || '');
  if (!AB_DEF[k] || !['a', 'b'].includes(v)) return json({ error: 'bad_input' }, 400);
  await db.prepare('INSERT OR IGNORE INTO ab_join (player, k, v, created) VALUES (?1, ?2, ?3, ?4)').bind(me.id, k, v, Date.now()).run();
  return json({ ok: true });
}

// owner: every test with its settings and numbers per side
export async function abAdmin(db, op, body, json, audit) {
  await setup(db);
  if (op === 'ab/set') {
    const k = String(body.k || '');
    if (!AB_DEF[k]) return json({ error: 'bad_input' }, 400);
    const all = await abCfg(db);
    const x = all[k];
    if (body.on !== undefined) x.on = body.on ? 1 : 0;
    if (body.pct !== undefined) x.pct = Math.max(5, Math.min(95, Math.floor(Number(body.pct) || 50)));
    if (body.win !== undefined) x.win = ['a', 'b'].includes(body.win) ? body.win : '';
    if (x.win) x.on = 0; // a decided test stops splitting: everyone gets the winner
    await db.prepare("INSERT INTO settings (name, value) VALUES ('ab', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(all)).run();
    await audit(db, 'ab', '', k, x).run();
    return json({ ok: true, cfg: all });
  }
  if (op !== 'ab') return null;
  const cfg = await abCfg(db), now = Date.now(), list = [];
  for (const k of Object.keys(AB_DEF)) {
    const { results } = await db.prepare(`SELECT j.v, COUNT(*) AS n,
        SUM(EXISTS (SELECT 1 FROM accounts a WHERE a.player = j.player)) AS acct,
        SUM(EXISTS (SELECT 1 FROM feat f WHERE f.p = j.player AND f.k = 'n_15m')) AS m15,
        SUM(p.created < ?2) AS e1, SUM(p.created < ?2 AND EXISTS (SELECT 1 FROM seen s WHERE s.player = j.player AND s.d = p.created / ${D} + 1)) AS d1,
        SUM(p.created < ?3) AS e7, SUM(p.created < ?3 AND EXISTS (SELECT 1 FROM seen s WHERE s.player = j.player AND s.d >= p.created / ${D} + 7)) AS d7,
        SUM(m.usd IS NOT NULL) AS payers, ROUND(SUM(COALESCE(m.usd, 0)), 2) AS usd, MIN(j.created) AS since
      FROM ab_join j JOIN players p ON p.id = j.player
      LEFT JOIN (SELECT player, SUM(usd) AS usd FROM payments WHERE status IN ('approved', 'paid') GROUP BY player) m ON m.player = j.player
      WHERE j.k = ?1 GROUP BY j.v`).bind(k, now - D, now - 7 * D).all().catch(() => ({ results: [] }));
    list.push({ k, ...AB_DEF[k], cfg: cfg[k], sides: results });
  }
  return json({ ok: true, list });
}
