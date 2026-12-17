// "Forgot password" by an email code (pwmail1). Cloudflare's send_email binding only reaches verified addresses,
// so player mail goes through Resend (https://resend.com): the owner pastes the API key in the panel («nt» → «🔑 نسيت كلمة السر»),
// settings 'mail_api' = {key, from}. The key never goes back to the panel or the game.
// Codes: table pw_codes, one per account, 6 digits, stored hashed, 15 minutes, 5 tries; 3 sends an hour per account,
// MAIL_DAY sends a day for the whole game (settings 'mail_day' = {d, n}) so a flood cannot use up the plan.

const EMAIL_RE = /^[^\s@<>"]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/i;
export const MAIL_FROM_DEF = 'Wealth Empire <no-reply@wealth-empires.com>';
const MAIL_DAY = 300;
const CODE_MIN = 15, CODE_TRIES = 5, SEND_HOUR = 3;

let ready = false;
export async function pwmSetup(db) {
  if (ready) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS pw_codes (player TEXT PRIMARY KEY, h TEXT NOT NULL, until INTEGER NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0, sent_n INTEGER NOT NULL DEFAULT 0, sent_from INTEGER NOT NULL DEFAULT 0)`).run();
  ready = true;
}

async function cfgGet(db) {
  try { return JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'mail_api'").first('value')) || '{}') || {}; } catch { return {}; }
}
export async function pwmOn(db, env) { const c = await cfgGet(db); return !!(c.key || (env && env.TR_FAKE)); }

const TXT = {
  ar: { s: 'كود تغيير كلمة السر: {c}', h: 'كود تغيير كلمة السر في «إمبراطورية الثروة»', b: 'اكتب الكود ده في اللعبة علشان تختار كلمة سر جديدة. الكود شغال 15 دقيقة.', n: 'لو مش انت اللي طلبته، تجاهل الإيميل ده وكلمة السر هتفضل زي ما هي.' },
  en: { s: 'Password reset code: {c}', h: 'Your Wealth Empire password reset code', b: 'Type this code in the game to choose a new password. It works for 15 minutes.', n: 'If you did not ask for it, ignore this email and your password stays the same.' },
};

async function send(db, env, to, code, lang) {
  const c = await cfgGet(db), t = TXT[lang === 'en' ? 'en' : 'ar'], rtl = lang !== 'en';
  if (!c.key) return env && env.TR_FAKE ? { ok: true, fake: true } : { error: 'no_mail' };
  const html = `<div dir="${rtl ? 'rtl' : 'ltr'}" style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;background:#0f172a;color:#e2e8f0;border-radius:14px">
<h2 style="margin:0 0 12px;color:#f5b301">👑 ${t.h}</h2><p>${t.b}</p>
<p style="font-size:34px;letter-spacing:8px;font-weight:bold;text-align:center;background:#1e293b;border-radius:10px;padding:14px;color:#fff" dir="ltr">${code}</p>
<p style="color:#94a3b8;font-size:13px">${t.n}</p></div>`;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { authorization: 'Bearer ' + c.key, 'content-type': 'application/json' },
      body: JSON.stringify({ from: c.from || MAIL_FROM_DEF, to: [to], subject: t.s.replace('{c}', code), html, text: `${t.b}\n\n${code}\n\n${t.n}` }),
    });
    if (!r.ok) return { error: 'send', status: r.status, msg: (await r.text()).slice(0, 200) };
    return { ok: true };
  } catch (e) { return { error: 'send', msg: String(e && e.message || e).slice(0, 200) }; }
}

const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const codeHash = async (player, code) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('pwm:' + player + ':' + code)));

// a code for this account (acc = {player, email}); the answer to the game never says whether the account exists
export async function pwmSend(db, env, acc, lang) {
  await pwmSetup(db);
  if (!acc || !acc.email || !EMAIL_RE.test(acc.email)) return { ok: true };
  const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
  const row = await db.prepare('SELECT sent_n, sent_from FROM pw_codes WHERE player = ?1').bind(acc.player).first();
  const fresh = !row || now - row.sent_from > 3600000, n = fresh ? 0 : row.sent_n;
  if (n >= SEND_HOUR) return { error: 'too_many' };
  let md = {};
  try { md = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'mail_day'").first('value')) || '{}') || {}; } catch { /* new */ }
  if (md.d !== day) md = { d: day, n: 0 };
  if (md.n >= MAIL_DAY) return { error: 'too_many' };
  const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  const r = await send(db, env, acc.email, code, lang);
  if (!r.ok) return r;
  md.n++;
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('mail_day', ?1)").bind(JSON.stringify(md)),
    db.prepare(`INSERT INTO pw_codes (player, h, until, tries, sent_n, sent_from) VALUES (?1, ?2, ?3, 0, ?4, ?5)
      ON CONFLICT(player) DO UPDATE SET h = ?2, until = ?3, tries = 0, sent_n = ?4, sent_from = ?5`)
      .bind(acc.player, await codeHash(acc.player, code), now + CODE_MIN * 60000, n + 1, fresh ? now : row.sent_from),
  ]);
  return r.fake ? { ok: true, dev_code: code } : { ok: true };
}

// true when the code is right (it is then used up)
export async function pwmCheck(db, player, code) {
  await pwmSetup(db);
  const row = await db.prepare('SELECT h, until, tries FROM pw_codes WHERE player = ?1').bind(player).first();
  if (!row || row.until < Date.now() || row.tries >= CODE_TRIES) return false;
  if (!/^\d{6}$/.test(String(code || '')) || (await codeHash(player, String(code))) !== row.h) {
    await db.prepare('UPDATE pw_codes SET tries = tries + 1 WHERE player = ?1').bind(player).run();
    return false;
  }
  await db.prepare('UPDATE pw_codes SET until = 0 WHERE player = ?1').bind(player).run();
  return true;
}

// owner: admin/x/pwm {op: pwm | pwm/set {key, from} | pwm/test {to}}
export async function pwmAdmin(env, db, op, body, json, audit) {
  const c = await cfgGet(db);
  if (op === 'pwm') {
    let md = {};
    try { md = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'mail_day'").first('value')) || '{}') || {}; } catch { /* none */ }
    return json({ ok: true, on: !!c.key, from: c.from || MAIL_FROM_DEF, today: md.d === new Date().toISOString().slice(0, 10) ? md.n : 0, max: MAIL_DAY });
  }
  if (op === 'pwm/set') {
    const key = String(body.apiKey || '').trim(), from = String(body.from || '').trim().slice(0, 120);
    if (key && !/^re_[\w-]{10,200}$/.test(key)) return json({ error: 'bad_input' }, 400);
    if (from && !/@[a-z0-9.-]+\.[a-z]{2,}>?$/i.test(from)) return json({ error: 'bad_input' }, 400);
    const v = { key: body.clear ? '' : key || c.key || '', from: from || c.from || '' };
    await db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('mail_api', ?1)").bind(JSON.stringify(v)).run();
    await audit(db, 'pwmail', '', '', { on: !!v.key }).run();
    return json({ ok: true, on: !!v.key });
  }
  if (op === 'pwm/test') {
    const to = String(body.to || '').trim();
    if (!EMAIL_RE.test(to)) return json({ error: 'bad_input' }, 400);
    const r = await send(db, env, to, '123456', 'ar');
    return r.ok ? json({ ok: true }) : json({ error: r.error === 'no_mail' ? 'rs_nokey' : 'rs_send', status: r.status, msg: r.msg }, 400);
  }
  return null;
}
