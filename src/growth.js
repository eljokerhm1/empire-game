// New players and game speed, for the control panel's «nw» page.
//   - seen: one row per player per day they played (written from score(), at most once a day), for "came back next day / after a week"
//   - milestones: the game logs n_* usage events once per device (tutorial, first buy, 1/5/15/30 minutes ...) into `feat` (src/stats.js)
//   - perf: one short speed report per visit from the player's device (POST /api/perf): load times, frames a second, device class
// Owner side (admin key, through src/admin.js): admin/x/newp {days}

const D = 86400000;
const day = t => Math.floor(t / D);

let ready = false;
async function growthSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS seen (player TEXT NOT NULL, d INTEGER NOT NULL, PRIMARY KEY (player, d))'),
    db.prepare(`CREATE TABLE IF NOT EXISTS perf (id INTEGER PRIMARY KEY AUTOINCREMENT, created INTEGER NOT NULL, player TEXT NOT NULL,
      weak INTEGER NOT NULL, cores INTEGER NOT NULL, mem REAL NOT NULL, net TEXT NOT NULL, mob INTEGER NOT NULL,
      ttfb INTEGER NOT NULL, fcp INTEGER NOT NULL, dcl INTEGER NOT NULL, load INTEGER NOT NULL, fps INTEGER NOT NULL, lt INTEGER NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS perf_created ON perf (created)'),
    db.prepare('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS bots (player TEXT PRIMARY KEY, why TEXT NOT NULL, at INTEGER NOT NULL)'),
  ]);
  // when counting began: players who joined earlier have no milestones, so the page only looks at players from then on
  await db.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES ('growth_start', ?1)").bind(String(Date.now())).run();
  ready = true;
}

// from score(): the player is here today (only written when their last visit was on an earlier day)
export async function seenMark(db, player, lastSeen, now) {
  if (day(lastSeen) === day(now)) return;
  await growthSetup(db);
  await db.prepare('INSERT OR IGNORE INTO seen (player, d) VALUES (?1, ?2)').bind(player, day(now)).run();
}
// a new player's first day
export async function seenFirst(db, player, now) {
  await growthSetup(db);
  await db.prepare('INSERT OR IGNORE INTO seen (player, d) VALUES (?1, ?2)').bind(player, day(now)).run();
}

const RL = new Map();
export async function perfRoute({ db, path, body, json, request }) {
  if (path !== 'perf') return null;
  const now = Date.now(), ip = (request && request.headers.get('cf-connecting-ip')) || '?';
  if (RL.size > 5000) RL.clear();
  const r = RL.get(ip) || { t: now, n: 0 };
  if (now - r.t > 60000) { r.t = now; r.n = 0; }
  if (++r.n > 30) { RL.set(ip, r); return json({ ok: true }); }
  RL.set(ip, r);
  const n = (v, hi) => Math.max(0, Math.min(hi, Math.round(Number(v) || 0)));
  const cores = n(body.cores, 64), mem = Math.max(0, Math.min(64, Number(body.mem) || 0));
  // browsers report at most 8 GB (navigator.deviceMemory); more = a crawler or headless browser on a server
  if (mem > 8 && typeof body.id === 'string' && /^[0-9a-f-]{36}$/.test(body.id)) await botMark(db, body.id, 'mem');
  const net = ['slow-2g', '2g', '3g', '4g'].includes(body.net) ? body.net : '';
  // a weak device: a phone with 4 cores or fewer, or any device with 3 GB of memory or less (iPhones do not tell memory)
  // 2 = the game measured this device as slow and runs it in light mode (slw1)
  const weak = body.slow ? 2 : (body.mob && cores && cores <= 4) || (mem && mem <= 3) ? 1 : 0;
  const id = typeof body.id === 'string' && /^[0-9a-f-]{36}$/.test(body.id) ? body.id : '';
  await growthSetup(db);
  await db.prepare(`INSERT INTO perf (created, player, weak, cores, mem, net, mob, ttfb, fcp, dcl, load, fps, lt)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`)
    .bind(now, id, weak, cores, mem, net + (body.save ? '+save' : ''), body.mob ? 1 : 0,
      n(body.ttfb, 120000), n(body.fcp, 120000), n(body.dcl, 120000), n(body.load, 120000), Math.min(60, n(body.fps, 240)), n(body.lt, 1000)).run();
  return json({ ok: true });
}

// once a day: forget old rows
export async function growthCron(db, now) {
  if (new Date(now).getUTCMinutes() !== 9 || new Date(now).getUTCHours() !== 3) return;
  await growthSetup(db);
  await db.batch([
    db.prepare('DELETE FROM perf WHERE created < ?1').bind(now - 45 * D),
    db.prepare('DELETE FROM seen WHERE d < ?1').bind(day(now) - 120),
  ]);
}

const pct = (a, b) => (b ? Math.round(a / b * 1000) / 10 : null);
const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const p75 = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length * 0.75)]; };

export async function growthAdmin(db, op, body, json) {
  if (op !== 'newp') return null;
  await growthSetup(db);
  const now = Date.now(), days = [7, 30, 60].includes(Number(body.days)) ? Number(body.days) : 30;
  const start = Number((await db.prepare("SELECT value FROM settings WHERE name = 'growth_start'").first('value')) || 0);
  const from = Math.max(now - days * D, start), today = day(now);
  // the cohort: players who joined in the period (not the owner's test account names; banned ones left out)
  const cohort = `SELECT id, created, src, cur, updated FROM players WHERE created > ?1 AND banned = 0 AND id NOT IN (SELECT player FROM bots)`;
  const bots = (await db.prepare('SELECT COUNT(*) AS n FROM players WHERE created > ?1 AND id IN (SELECT player FROM bots)').bind(from).first('n')) || 0;
  const total = (await db.prepare(`SELECT COUNT(*) AS n FROM (${cohort})`).bind(from).first('n')) || 0;
  const ms = {};
  try {
    const { results } = await db.prepare(`SELECT f.k, COUNT(DISTINCT f.p) AS u FROM feat f JOIN (${cohort}) c ON c.id = f.p
      WHERE (f.k LIKE 'n\\_%' ESCAPE '\\' OR f.k = 'su_quick') GROUP BY f.k`).bind(from).all();
    for (const r of results) ms[r.k] = r.u;
  } catch { /* no usage numbers yet */ }
  // came back: the next day, and a week or more later (only players old enough to have had the chance)
  const ret = await db.prepare(`SELECT
      SUM(c.created < ?2) AS e1, SUM(c.created < ?2 AND EXISTS (SELECT 1 FROM seen s WHERE s.player = c.id AND s.d = c.created / ${D} + 1)) AS d1,
      SUM(c.created < ?3) AS e7, SUM(c.created < ?3 AND EXISTS (SELECT 1 FROM seen s WHERE s.player = c.id AND s.d >= c.created / ${D} + 7)) AS d7,
      SUM(c.created < ?2 AND c.updated > c.created + ${D}) AS back
    FROM (${cohort}) c`).bind(from, (today - 1) * D, (today - 7) * D).first() || {};
  const acct = (await db.prepare(`SELECT COUNT(*) AS n FROM accounts a JOIN (${cohort}) c ON c.id = a.player`).bind(from).first('n').catch(() => 0)) || 0;
  const paid = (await db.prepare(`SELECT COUNT(DISTINCT m.player) AS n FROM payments m JOIN (${cohort}) c ON c.id = m.player WHERE m.status IN ('approved', 'paid')`).bind(from).first('n').catch(() => 0)) || 0;

  // the same steps split by where they came from, their currency, and their device
  const split = async (col, label) => {
    const { results } = await db.prepare(`SELECT ${col} AS g, COUNT(*) AS n,
        SUM(EXISTS (SELECT 1 FROM feat f WHERE f.p = c.id AND f.k = 'n_buy1')) AS buy1,
        SUM(EXISTS (SELECT 1 FROM feat f WHERE f.p = c.id AND f.k = 'n_15m')) AS m15,
        SUM(c.created < ?2) AS e1, SUM(c.created < ?2 AND EXISTS (SELECT 1 FROM seen s WHERE s.player = c.id AND s.d = c.created / ${D} + 1)) AS d1,
        SUM(EXISTS (SELECT 1 FROM payments m WHERE m.player = c.id AND m.status IN ('approved', 'paid'))) AS paid
      FROM (${cohort}) c GROUP BY g ORDER BY n DESC LIMIT 12`).bind(from, (today - 1) * D).all().catch(() => ({ results: [] }));
    return { label, rows: results.map(r => ({ g: r.g || '—', n: r.n, buy1: pct(r.buy1, r.n), m15: pct(r.m15, r.n), d1: pct(r.d1, r.e1), paid: pct(r.paid, r.n) })) };
  };
  const dev = `COALESCE((SELECT CASE WHEN p.weak = 1 THEN 'weak' ELSE 'strong' END FROM perf p WHERE p.player = c.id ORDER BY p.id LIMIT 1), '?')`;
  const splits = [await split("COALESCE(NULLIF(c.src, ''), 'direct')", 'src'), await split('c.cur', 'cur'), await split(dev, 'dev')];

  // speed on players' devices in the period
  const { results: pr } = await db.prepare('SELECT weak, net, mob, fcp, load, fps, lt FROM perf WHERE created > ?1 ORDER BY id DESC LIMIT 5000').bind(from).all();
  const grp = rows => ({ n: rows.length, fcp: median(rows.map(r => r.fcp)), fcp75: p75(rows.map(r => r.fcp)), load: median(rows.map(r => r.load)),
    load75: p75(rows.map(r => r.load)), fps: median(rows.map(r => r.fps)), slow: pct(rows.filter(r => r.fps && r.fps < 30).length, rows.length) });
  const perf = { all: grp(pr), weak: grp(pr.filter(r => r.weak)), strong: grp(pr.filter(r => !r.weak)),
    net: Object.fromEntries(['4g', '3g', '2g', ''].map(k => [k || '?', grp(pr.filter(r => (r.net || '').replace('+save', '') === k || (k === '2g' && /2g/.test(r.net || ''))))])) };

  return json({ ok: true, days, start, total, bots, ms, ret: { e1: ret.e1 || 0, d1: ret.d1 || 0, e7: ret.e7 || 0, d7: ret.d7 || 0, back: ret.back || 0 }, acct, paid, splits, perf });
}

// Wealth spread (panel «pl» card): registered, not banned players with wealth > 0, grouped by powers of ten of their best wealth.
// `act` = seen in the last 7 days. Also the median and the share of all wealth held by the top 1% and 10%.
export async function wdistAdmin(db, body, json) {
  const now = Date.now(), act = !!body.act;
  const { results } = await db.prepare(`SELECT wealth FROM players WHERE wealth > 0 AND banned = 0 AND id IN (SELECT player FROM accounts)
    ${act ? 'AND updated > ?1' : 'AND ?1 = ?1'} ORDER BY wealth DESC LIMIT 50000`).bind(now - 7 * 86400000).all();
  const w = results.map(r => r.wealth), n = w.length, b = {};
  for (const v of w) { const k = Math.max(0, Math.floor(Math.log10(v))); b[k] = (b[k] || 0) + 1; }
  const sum = w.reduce((a, v) => a + v, 0), part = f => n ? w.slice(0, Math.max(1, Math.round(n * f))).reduce((a, v) => a + v, 0) / sum : 0;
  return json({ ok: true, n, buckets: (() => { const ks = Object.keys(b).map(Number); if (!ks.length) return []; const out = []; for (let k = Math.min(...ks); k <= Math.max(...ks); k++) out.push([k, b[k] || 0]); return out; })(),
    median: n ? w[Math.floor(n / 2)] : 0, top: n ? w[0] : 0, top1: part(0.01), top10: part(0.1) });
}

// bot1: crawlers and headless browsers (search engines, ad and link-preview checkers, test robots) run the game page and look like
// new players. They are kept in table bots and left out of every "new players" count (panel, nightly report, funnel, sources).
const BOT_UA = /bot\b|bot\/|crawl|spider|slurp|mediapartners|adsbot|google-inspectiontool|googleother|lighthouse|pagespeed|headlesschrome|facebookexternalhit|meta-externalagent|bytespider|tiktokspider|petalbot|yandex|baiduspider|python|curl|wget|go-http|java\/|node-fetch|axios|playwright|puppeteer|phantomjs|selenium/i;
// cloud and data-centre networks: people don't browse from these (Cloudflare is left out: WARP users are real people)
const BOT_ASN = /^(google llc|amazon|amazon\.com|amazon technologies|microsoft corporation|digitalocean|ovh|hetzner|linode|akamai|oracle|alibaba|tencent|bytedance|facebook|meta platforms|choopa|vultr|the constant company|m247|leaseweb|contabo|scaleway|datacamp|hostinger)/i;
export function botWhy(request) {
  try {
    const ua = request.headers.get('user-agent') || '';
    if (!ua || BOT_UA.test(ua)) return 'ua';
    const org = String((request.cf && request.cf.asOrganization) || '');
    if (org && BOT_ASN.test(org)) return 'net';
  } catch { /* not a worker request */ }
  return '';
}
const BM = new Set();
export async function botMark(db, id, why) {
  if (!id || BM.has(id)) return;
  if (BM.size > 20000) BM.clear();
  BM.add(id);
  try { await growthSetup(db); await db.prepare('INSERT OR IGNORE INTO bots (player, why, at) VALUES (?1, ?2, ?3)').bind(id, why, Date.now()).run(); } catch { /* counted next time */ }
}
