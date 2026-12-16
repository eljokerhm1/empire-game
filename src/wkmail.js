// Weekly email report to the owner (wkmail1). Cloudflare Email Routing sends it (binding MAIL = send_email, no fixed address: it can
// only reach addresses verified in the owner's Cloudflare account). Settings 'wk_mail' = {to, on, last (week sent)}; the address lives
// in D1 (panel «nt»), never in the repo. The cron sends it once a week on Sunday from 09:00 Cairo time.
import { EmailMessage } from 'cloudflare:email';
import { weekOf } from './extra.js';

const D = 86400000;
const EMAIL_RE = /^[^\s@<>"]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/i;
export const MAIL_FROM = 'report@wealth-empires.com';

export async function wkGet(db) {
  try { return JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'wk_mail'").first('value')) || '{}') || {}; } catch { return {}; }
}
async function wkPut(db, v) {
  await db.prepare("INSERT INTO settings (name, value) VALUES ('wk_mail', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(v)).run();
}

// numbers for the 7 days before `end`, and the 7 before those
async function wkNumbers(db, end) {
  const n = async (sql, ...a) => { try { return Number((await db.prepare(sql).bind(...a).first('n')) || 0); } catch { return 0; } };
  const all = async (sql, ...a) => { try { return (await db.prepare(sql).bind(...a).all()).results || []; } catch { return []; } };
  const span = async (a, b) => ({
    nw: await n('SELECT COUNT(*) AS n FROM players WHERE created >= ?1 AND created < ?2', a, b),
    act: await n('SELECT COUNT(DISTINCT player) AS n FROM seen WHERE d >= ?1 AND d < ?2', Math.floor(a / D), Math.floor(b / D)),
    usd: await n("SELECT ROUND(COALESCE(SUM(usd), 0), 2) AS n FROM payments WHERE status IN ('approved', 'paid') AND created >= ?1 AND created < ?2", a, b),
    pays: await n("SELECT COUNT(*) AS n FROM payments WHERE status IN ('approved', 'paid') AND created >= ?1 AND created < ?2", a, b),
    payers: await n("SELECT COUNT(DISTINCT player) AS n FROM payments WHERE status IN ('approved', 'paid') AND created >= ?1 AND created < ?2", a, b),
    // new players of the span who played again on a later day
    back: await n(`SELECT COUNT(*) AS n FROM players p WHERE p.created >= ?1 AND p.created < ?2 AND EXISTS (SELECT 1 FROM seen s WHERE s.player = p.id AND s.d > p.created / ${D})`, a, b),
    spent: await n('SELECT COALESCE(-SUM(delta), 0) AS n FROM gemlog WHERE delta < 0 AND created >= ?1 AND created < ?2', a, b),
  });
  const cur = await span(end - 7 * D, end), prev = await span(end - 14 * D, end - 7 * D);
  const srcs = await all(`SELECT COALESCE(NULLIF(p.src, ''), 'direct') AS s, COUNT(*) AS n,
      SUM(EXISTS (SELECT 1 FROM seen x WHERE x.player = p.id AND x.d > p.created / ${D})) AS back,
      SUM(EXISTS (SELECT 1 FROM payments m WHERE m.player = p.id AND m.status IN ('approved', 'paid'))) AS paid
    FROM players p WHERE p.created >= ?1 AND p.created < ?2 GROUP BY s ORDER BY n DESC LIMIT 6`, end - 7 * D, end);
  const codes = await all('SELECT u.code, COUNT(*) AS n, c.name FROM promo_use u LEFT JOIN promo c ON c.code = u.code WHERE u.created >= ?1 AND u.created < ?2 GROUP BY u.code ORDER BY n DESC LIMIT 5', end - 7 * D, end);
  let cc = null;
  try { cc = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'cc_last'").first('value')) || 'null'); } catch { cc = null; }
  const todo = {
    pend: await n("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending'"),
    sup: await n("SELECT COUNT(*) AS n FROM tickets WHERE status = 'open' AND a_new = 1"),
    wd: await n('SELECT COUNT(*) AS n FROM wd_rep WHERE seen = 0'),
    err: await n('SELECT COUNT(*) AS n FROM errs WHERE last > ?1', end - 7 * D),
  };
  return { cur, prev, srcs, codes, cc, todo };
}

const CCN = { aed: '🇦🇪 الإمارات', sar: '🇸🇦 السعودية', egp: '🇪🇬 مصر', kwd: '🇰🇼 الكويت', qar: '🇶🇦 قطر', bhd: '🇧🇭 البحرين', omr: '🇴🇲 عُمان', usd: '🇺🇸 أمريكا', eur: '🇪🇺 أوروبا' };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ch = (a, b) => (b > 0 ? ` <span style="color:${a >= b ? '#16a34a' : '#dc2626'}">${a >= b ? '▲' : '▼'}${Math.abs(Math.round((a / b - 1) * 100))}%</span>` : '');
const pc = (a, b) => (b ? Math.round(a / b * 100) + '%' : '—');

export function wkHtml(v, site) {
  const c = v.cur, p = v.prev;
  const kpi = (t, val, d) => `<td style="padding:10px;border:1px solid #e5e7eb;border-radius:8px;text-align:center"><div style="font-size:12px;color:#6b7280">${t}</div><div style="font-size:20px;font-weight:700">${val}</div><div style="font-size:12px">${d || ''}</div></td>`;
  const tr = cells => `<tr>${cells.map(x => `<td style="padding:6px 8px;border-bottom:1px solid #eee">${x}</td>`).join('')}</tr>`;
  const todo = [v.todo.pend && `⏳ ${v.todo.pend} طلب شحن مستني موافقتك`, v.todo.sup && `🛟 ${v.todo.sup} تذكرة دعم جديدة`,
    v.todo.wd && `🩺 ${v.todo.wd} تقرير من المراقب مش متقري`, v.todo.err && `🐞 ${v.todo.err} نوع خطأ على أجهزة اللاعيبة الأسبوع ده`].filter(Boolean);
  return `<!doctype html><html dir="rtl" lang="ar"><body style="font-family:Tahoma,Arial,sans-serif;background:#f6f7f9;margin:0;padding:16px;color:#111">
<div style="max-width:620px;margin:auto;background:#fff;border-radius:14px;padding:20px">
<h2 style="margin:0 0 4px">📊 تقرير الأسبوع · إمبراطورية الثروة</h2><div style="color:#6b7280;font-size:13px;margin-bottom:14px">آخر 7 أيام مقارنة بالأسبوع اللي قبله</div>
<table style="width:100%;border-spacing:6px"><tr>${kpi('💵 الفلوس', '$' + c.usd, ch(c.usd, p.usd))}${kpi('🧾 شحنات', c.pays, ch(c.pays, p.pays))}${kpi('💳 دفعوا', c.payers, ch(c.payers, p.payers))}</tr>
<tr>${kpi('🆕 لاعيبة جداد', c.nw, ch(c.nw, p.nw))}${kpi('👥 لعبوا', c.act, ch(c.act, p.act))}${kpi('🔁 الجداد اللي رجعوا', pc(c.back, c.nw), 'قبلها ' + pc(p.back, p.nw))}</tr></table>
<p style="font-size:13px;color:#374151">💎 اتصرف ${c.spent} جوهرة${ch(c.spent, p.spent)}</p>
<h3 style="margin:16px 0 6px">🔗 الجداد جم منين</h3>
<table style="width:100%;border-collapse:collapse;font-size:14px">${tr(['<b>المصدر</b>', '<b>جداد</b>', '<b>رجعوا</b>', '<b>دفعوا</b>'])}${v.srcs.map(r => tr([esc(r.s), r.n, pc(r.back, r.n), r.paid])).join('') || tr(['مفيش لاعيبة جداد الأسبوع ده', '', '', ''])}</table>
${v.codes.length ? `<h3 style="margin:16px 0 6px">🎤 أكواد المؤثرين</h3><table style="width:100%;border-collapse:collapse;font-size:14px">${tr(['<b>الكود</b>', '<b>المؤثر</b>', '<b>استخدموه</b>'])}${v.codes.map(r => tr([esc(r.code), esc(r.name || '—'), r.n])).join('')}</table>` : ''}
${v.cc && v.cc.list && v.cc.list.length ? `<h3 style="margin:16px 0 6px">🌍 كأس الدول</h3><p style="font-size:14px">${v.cc.list.map((r, i) => ['🥇', '🥈', '🥉'][i] + ' ' + (CCN[r.cur] || r.cur)).join(' · ')}</p>` : ''}
<h3 style="margin:16px 0 6px">📌 محتاج منك</h3><p style="font-size:14px;line-height:1.8">${todo.length ? todo.join('<br>') : '✅ مفيش حاجة مستنياك'}</p>
<p style="margin-top:18px"><a href="${site}/admin.html#mk2" style="background:#c9962a;color:#fff;padding:10px 16px;border-radius:10px;text-decoration:none;font-weight:700">افتح لوحة التحكم</a></p>
<p style="font-size:11px;color:#9ca3af;margin-top:18px">الإيميل ده بيتبعت كل أحد الصبح. توقّفه من لوحة التحكم ← تنبيهات موبايلي.</p></div></body></html>`;
}

const b64 = s => { const b = new TextEncoder().encode(s); let t = ''; for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(t); };
function mime(to, subject, html) {
  const body = b64(html).replace(/.{76}/g, '$&\r\n');
  return [`From: "Wealth Empire" <${MAIL_FROM}>`, `To: <${to}>`, `Subject: =?UTF-8?B?${b64(subject)}?=`,
    `Message-ID: <${crypto.randomUUID()}@wealth-empires.com>`, `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body].join('\r\n');
}

// send now; returns {ok} or {error}
export async function wkSend(env, to, site) {
  if (!env.MAIL) return { error: 'no_mail' };
  if (!EMAIL_RE.test(to || '')) return { error: 'no_address' };
  const v = await wkNumbers(env.DB, Date.now());
  const subject = `📊 تقرير الأسبوع: $${v.cur.usd} · ${v.cur.nw} لاعب جديد`;
  try { await env.MAIL.send(new EmailMessage(MAIL_FROM, to, mime(to, subject, wkHtml(v, site)))); } catch (e) { return { error: 'send', msg: String(e && e.message || e).slice(0, 200) }; }
  return { ok: true };
}

// from the scheduled worker: Sunday from 09:00 Cairo, once a week
export async function wkCron(env, site) {
  const db = env.DB, c = await wkGet(db);
  if (!c.on || !c.to) return;
  const cairo = new Date(Date.now() + 2 * 3600000);
  if (cairo.getUTCDay() !== 0 || cairo.getUTCHours() < 9) return;
  const w = weekOf(Date.now());
  if (c.last === w) return;
  await wkPut(db, { ...c, last: w });
  await wkSend(env, c.to, site);
}

// owner: admin/x/wk {op: get | set {to, on} | send}
export async function wkAdmin(env, db, op, body, json, audit, site) {
  const c = await wkGet(db);
  if (op === 'wk') return json({ ok: true, to: c.to || '', on: !!c.on, mail: !!env.MAIL });
  if (op === 'wk/set') {
    const to = String(body.to || '').trim();
    if (to && !EMAIL_RE.test(to)) return json({ error: 'bad_input' }, 400);
    await wkPut(db, { ...c, to, on: !!body.on && !!to });
    await audit(db, 'wkmail', '', '', { on: !!body.on }).run();
    return json({ ok: true });
  }
  if (op === 'wk/send') {
    const r = await wkSend(env, c.to, site);
    return r.ok ? json(r) : json(r, 400);
  }
  return null;
}
