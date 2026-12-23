// Feature usage for the owner's dashboard: how many times each feature was used per day, and by how many players.
//   POST /api/ev/log {id, token, ev: {key: count}}   (through extraRoute; the game sends a batch about once a minute)
// Server-side events (notifications sent, invites joined, ...) are added with featAdd directly.
// Kept for 60 days.

const KEY_RE = /^[a-z0-9_]{2,24}$/;
const DAY = 86400000;
let ready = false;

export async function featSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS feat (d INTEGER NOT NULL, k TEXT NOT NULL, p TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (d, k, p))`),
    db.prepare('CREATE INDEX IF NOT EXISTS feat_dk ON feat (d, k)'),
  ]);
  ready = true;
}

// evs: {key: count}; player may be null (a device that is not linked to a player)
export async function featAdd(db, player, evs) {
  try {
    await featSetup(db);
    const d = Math.floor(Date.now() / DAY), p = String(player || '-').slice(0, 40), q = [];
    for (const [k, v] of Object.entries(evs || {}).slice(0, 30)) {
      if (!KEY_RE.test(k)) continue;
      const n = Math.max(1, Math.min(50, Math.floor(Number(v) || 1)));
      q.push(db.prepare('INSERT INTO feat (d, k, p, n) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(d, k, p) DO UPDATE SET n = n + ?4').bind(d, k, p, n));
    }
    if (q.length) await db.batch(q);
    if (Math.random() < 0.01) await db.prepare('DELETE FROM feat WHERE d < ?1').bind(d - 60).run();
  } catch { /* usage numbers are extra */ }
}

// per feature: uses and players today (UTC day) and over the last 7 days; plus notification devices
export async function featReport(db, now) {
  await featSetup(db);
  const d = Math.floor(now / DAY);
  const { results } = await db.prepare(`SELECT k, SUM(CASE WHEN d = ?1 THEN n ELSE 0 END) AS n1, COUNT(DISTINCT CASE WHEN d = ?1 THEN p END) AS u1,
      SUM(n) AS n7, COUNT(DISTINCT p) AS u7 FROM feat WHERE d > ?2 GROUP BY k`).bind(d, d - 7).all();
  let subs = 0, subP = 0;
  try {
    const r = await db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT player) AS p FROM push_subs').first();
    subs = r.n || 0; subP = r.p || 0;
  } catch { /* no notifications yet */ }
  return { list: results, subs, subP };
}

// Feature health for the owner (panel «st» card «🧩 المميزات شغالة ولا لا»): per feature, players who opened it / used it in the last 7 days,
// the 7 days before, and how many of its users played 3+ of the last 7 days (against every active player). Keys come from the game's evLog.
export const FUSE = [
  ['td', '📋 لوحة النهارده', ['td_open', 'td_icon'], ['td_icon']], ['qz', '🧠 مسألة اليوم', ['qz_open'], ['qz_ans']],
  ['prd', '🔮 التوقعات', ['prd_open'], ['prd_set', 'prd_claim']], ['rush', '🍳 ساعة الذروة', ['rush_open'], ['rush_play']],
  ['glb', '🌍 حدث نهاية الأسبوع', ['glb_open'], ['glb_give', 'glb_claim']], ['wx', '🌦️ الطقس', ['wx_open'], []],
  ['sty', '📖 قصة الأسبوع', ['sty_open'], ['sty_ch']], ['chr', '🤲 حملات الخير', ['chr_open'], ['chr_give']],
  ['brd', '🏷️ البراند', ['brd_open'], ['brd_set']], ['exp', '🚢 التصدير', ['exp_open'], ['exp_ship_']],
  ['myr', '🏛️ العمدة', ['myr_open'], ['myr_vote', 'myr_perk']], ['frn', '🏪 الفروع', ['frn_open'], ['frn_ask', 'frn_ok']],
  ['fb', '⚽ دوري البيزنس', ['fb_open'], ['fb_pick', 'fb_get', 'fb_prize']], ['iv', '🎤 اللقاء الصحفي', ['iv_open'], ['iv_res_']],
  ['hg', '🤝 فِصال الموردين', ['hg_open'], ['hg_deal_']], ['du', '⚔️ المبارزات', ['du_open'], ['du_ask', 'du_ok']],
  ['yr', '🎁 حصاد السنة', ['yr_open'], ['yr_share', 'yr_save']], ['alb', '📸 الألبوم', ['alb_open'], ['alb_swap', 'alb_set']],
  ['dv', '💼 صفقات الاستثمار', [], ['dv_start_']], ['lim', '🎯 أوامر الأسعار', [], ['lim_set']],
  ['cal', '📅 تقويم الأحداث', ['cal_open'], ['cal_on']],
  ['cb', '🐋 وحش التحالف', ['cb_open'], ['cb_hit']],
  ['at', '🔁 تبادل كروت الألبوم', ['albt_open'], ['albt_ask', 'albt_ok']],
  ['fm', '👔 مديرين المحافظ', ['fm_open'], ['fm_hire_', 'fm_put']],
  ['ac', '🧮 المحاسبين', ['ac_open'], ['ac_hire_']],
  ['onl', '🟢 الأونلاين دلوقتي', ['onl_open'], ['onl_add']],
  ['gx', '💵 كاش بالجواهر', ['gx_open'], ['gx_buy_']],
  ['eff', '🌱 كفاءة التشغيل', ['eff_open'], ['eff_buy_']],
  ['wkr', '📊 تقرير الأسبوع', ['wkr_show'], ['wkr_go', 'wkr_share']],
  ['bk', '🧾 الديون والإفلاس', ['bk_open'], ['bk_deal', 'bk_ext', 'bk_paid', 'bk_bk']],
  ['nj', '🧭 مشوار أول 7 أيام', ['nj_open'], ['nj_1', 'nj_2', 'nj_3', 'nj_4', 'nj_5', 'nj_6', 'nj_7']],
  ['mnt', '🎓 المرشدين', ['mnt_open'], ['mnt_pick', 'mnt_claim']], ['adv', '💡 المستشار المالي', ['adv_open'], ['adv_ask']],
];
const fuseHit = (k, list) => list.some(x => x.endsWith('_') ? k.startsWith(x) : k === x);
export async function fuseAdmin(db, json) {
  await featSetup(db);
  const now = Date.now(), d = Math.floor(now / DAY), dU = Math.floor((now + 4 * 3600000) / DAY);
  const { results } = await db.prepare("SELECT d, k, p, n FROM feat WHERE d > ?1 AND p != '-' LIMIT 300000").bind(d - 14).all();
  let seen = new Map();
  try {
    const { results: sr } = await db.prepare('SELECT player, COUNT(*) AS c FROM seen WHERE d > ?1 GROUP BY player').bind(dU - 7).all();
    seen = new Map(sr.map(r => [r.player, r.c]));
  } catch { /* no seen table yet */ }
  const act = seen.size, loyal = [...seen.values()].filter(c => c >= 3).length;
  const out = FUSE.map(([key, name, open, use]) => {
    const o = new Set(), u = new Set(), u0 = new Set();let n = 0;
    for (const r of results) {
      const now7 = r.d > d - 7;
      if (now7 && fuseHit(r.k, open)) o.add(r.p);
      if (fuseHit(r.k, use)) { if (now7) { u.add(r.p); n += r.n; } else u0.add(r.p); }
    }
    if (!use.length) for (const p of o) u.add(p);
    const ul = [...u].filter(p => (seen.get(p) || 0) >= 3).length;
    return { key, name, open: Math.max(o.size, u.size), used: u.size, uses: n, prev: u0.size, loyal: u.size ? ul / u.size : 0 };
  });
  // habit-hour reminders (hab1) against the plain ones: sent / opened in the last 7 days
  const hab = { s: 0, o: 0, s0: 0, o0: 0 };
  for (const r of results) if (r.d > d - 7) { if (r.k === 'ps_remh') hab.s += r.n; else if (r.k === 'po_remh') hab.o += r.n; else if (r.k === 'ps_rem') hab.s0 += r.n; else if (r.k === 'po_rem') hab.o0 += r.n; }
  const steps = [1, 2, 3, 4, 5, 6, 7].map(i => new Set(results.filter(r => r.k === 'nj_' + i).map(r => r.p)).size);
  return json({ ok: true, active: act, loyal: act ? loyal / act : 0, hab, nj: steps, list: out.sort((a, b) => b.used - a.used || b.open - a.open) });
}
