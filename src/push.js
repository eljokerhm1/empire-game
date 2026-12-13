// Web push without payloads: the server only wakes the phone; the service worker then asks
// /api/push/msg what to show. That way no message encryption is needed, only a VAPID signature.
//
//   GET  /api/push/key                       {key}   public VAPID key for subscribing
//   POST /api/push/sub   {id, token, sub, lang}      save this device's subscription
//   POST /api/push/unsub {endpoint}
//   GET  /api/push/msg?ep=<endpoint>         {title, body, url}   what the woken device should show
//
// A cron trigger (every minute) queues reminders for players who have been away and sends
// queued notifications, a few dozen per run (Workers limit outgoing requests per invocation).

const H = 3600000;
const EV = ['chest', 'con', 'en'];
const PER_RUN = 40;
// only real push services, so the server never posts to arbitrary addresses
const EP_RE = /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;

const TXT = {
  ar: {
    title: '👑 إمبراطوريتك',
    off: '💰 خزنتك اتملت! أرباحك وقفت عند 8 ساعات، ارجع لمّها وكمّل.',
    day: '🎁 مكافأتك اليومية وعجلة الحظ مستنيينك. متضيّعش الـ streak!',
    test: '✅ الإشعارات شغالة! هيوصلك تنبيه لما صندوقك يجهز أو عقدك يخلص.',
    chest: '🎁 صندوقك جاهز للفتح! ادخل افتحه وخد الجايزة.',
    con: '📦 عقد شركتك خلص! ادخل استلم النتيجة.',
    en: '⚡ طاقة الضغط اتملت على الآخر. ارجع اضغط واكسب!',
  },
  en: {
    title: '👑 Your empire',
    off: '💰 Your vault is full! Earnings stopped at 8 hours, come back and collect.',
    day: '🎁 Your daily reward and lucky wheel are waiting. Keep your streak!',
    test: '✅ Notifications work! You will be told when a chest is ready or a contract ends.',
    chest: '🎁 Your chest is ready to open! Come and claim the prize.',
    con: '📦 Your company contract has ended! Come and collect the result.',
    en: '⚡ Your tap energy is full. Come back and tap!',
  },
};

let ready = false;
export async function pushSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS push_subs (ep TEXT PRIMARY KEY, player TEXT, lang TEXT NOT NULL DEFAULT 'ar',
      created INTEGER NOT NULL, pending TEXT, pend_at INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL DEFAULT 0,
      last_sent INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS push_player ON push_subs (player)'),
    db.prepare('CREATE INDEX IF NOT EXISTS push_pending ON push_subs (pending, sent_at)'),
  ]);
  for (const col of ['next_at INTEGER NOT NULL DEFAULT 0', 'next_k TEXT']) {
    try { await db.prepare('ALTER TABLE push_subs ADD COLUMN ' + col).run(); } catch { /* already there */ }
  }
  ready = true;
}

/* ---------- VAPID ---------- */
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = s => b64u(new TextEncoder().encode(s));

// The key pair is made once and kept in D1 settings, so nothing has to be set up by hand.
async function vapid(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE name = 'vapid'").first('value');
  if (row) {
    const v = JSON.parse(row);
    return { pub: v.pub, key: await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
  }
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = b64u(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  // a second server racing here keeps whichever pair was stored first
  await db.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES ('vapid', ?1)").bind(JSON.stringify({ pub, jwk })).run();
  return vapid(db);
}

async function vapidAuth(v, endpoint, site) {
  const head = b64uStr(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64uStr(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: site }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.key, new TextEncoder().encode(head + '.' + body));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${v.pub}`;
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* ---------- routes ---------- */
export async function pushRoute({ db, path, method, body, url, json }) {
  if (!path.startsWith('push/')) return null;
  await pushSetup(db);

  if (method === 'GET' && path === 'push/key') return json({ key: (await vapid(db)).pub });

  if (method === 'GET' && path === 'push/msg') {
    const ep = url.searchParams.get('ep') || '';
    const row = await db.prepare('SELECT lang, pending FROM push_subs WHERE ep = ?1').bind(ep).first();
    const t = TXT[row && row.lang === 'en' ? 'en' : 'ar'];
    let msg = { title: t.title, body: t.off, url: '/', tag: 'empire' };
    if (row && row.pending) {
      try {
        const p = JSON.parse(row.pending);
        if (p.k === 'b') msg = { title: t.title, body: String(p.t || ''), url: '/', tag: 'empire-b' };
        else if (p.k === 'day') msg = { title: t.title, body: t.day, url: '/', tag: 'empire-day' };
        else if (EV.includes(p.k) || p.k === 'test') msg = { title: t.title, body: t[p.k], url: '/', tag: 'empire-' + p.k };
        else msg = { title: t.title, body: t.off, url: '/', tag: 'empire-off' };
      } catch { /* keep the default */ }
      await db.prepare('UPDATE push_subs SET pending = NULL WHERE ep = ?1').bind(ep).run();
    }
    return json(msg);
  }

  if (method !== 'POST') return null;

  if (path === 'push/sub') {
    const ep = body && body.sub && typeof body.sub.endpoint === 'string' ? body.sub.endpoint : '';
    if (!EP_RE.test(ep) || ep.length > 1000) return json({ error: 'bad_input' }, 400);
    let player = null;
    if (typeof body.id === 'string' && typeof body.token === 'string') {
      const row = await db.prepare('SELECT tok FROM players WHERE id = ?1').bind(body.id).first();
      if (!row || row.tok === await sha256(body.token)) player = body.id;
    }
    const lang = body.lang === 'en' ? 'en' : 'ar';
    await db.prepare(`INSERT INTO push_subs (ep, player, lang, created, last_sent) VALUES (?1, ?2, ?3, ?4, ?4)
      ON CONFLICT(ep) DO UPDATE SET player = COALESCE(?2, player), lang = ?3`).bind(ep, player, lang, Date.now()).run();
    return json({ ok: true });
  }

  // The game says when its next event (chest ready, contract done, energy full) happens while it is in the
  // background, so the phone can be told then; t = 0 clears it when the game is open again.
  if (path === 'push/when') {
    const ep = String(body.endpoint || ''), t = Math.floor(Number(body.t) || 0), k = String(body.k || '');
    const now = Date.now();
    const ok = t === 0 || (EV.includes(k) && t > now - 60000 && t < now + 3 * 24 * H);
    if (!ok) return json({ error: 'bad_input' }, 400);
    await db.prepare('UPDATE push_subs SET next_at = ?2, next_k = ?3 WHERE ep = ?1').bind(ep, t, t ? k : null).run();
    return json({ ok: true });
  }

  // Send a test notification to this device right away (once a minute at most).
  if (path === 'push/test') {
    const ep = String(body.endpoint || '');
    const row = await db.prepare('SELECT sent_at FROM push_subs WHERE ep = ?1').bind(ep).first();
    if (!row) return json({ error: 'not_subscribed' }, 404);
    const now = Date.now();
    if (now - row.sent_at < 60000) return json({ error: 'wait' }, 429);
    await db.prepare('UPDATE push_subs SET pending = ?2, pend_at = ?3, sent_at = ?3, last_sent = ?3 WHERE ep = ?1')
      .bind(ep, '{"k":"test"}', now).run();
    const v = await vapid(db);
    let status = 0;
    try {
      const r = await fetch(ep, { method: 'POST', headers: { TTL: '600', Urgency: 'high', Authorization: await vapidAuth(v, ep, url.origin), 'Content-Length': '0' } });
      status = r.status;
    } catch { /* reported below */ }
    if (status === 404 || status === 410) {
      await db.prepare('DELETE FROM push_subs WHERE ep = ?1').bind(ep).run();
      return json({ error: 'gone' }, 410);
    }
    return json({ ok: status >= 200 && status < 300, status });
  }

  if (path === 'push/unsub') {
    await db.prepare('DELETE FROM push_subs WHERE ep = ?1').bind(String(body.endpoint || '')).run();
    return json({ ok: true });
  }
  return null;
}

// Queue an owner message for every subscribed device.
export async function pushBroadcast(db, text) {
  await pushSetup(db);
  await db.prepare('UPDATE push_subs SET pending = ?1, pend_at = ?2')
    .bind(JSON.stringify({ k: 'b', t: String(text).slice(0, 200) }), Date.now()).run();
}

/* ---------- cron ---------- */
export async function pushCron(env, site) {
  const db = env.DB;
  if (!db) return;
  await db.prepare('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)').run();
  await pushSetup(db);
  const now = Date.now();
  const upd = '(SELECT updated FROM players WHERE players.id = push_subs.player)';
  // away 8 hours: the offline vault is full (once per absence)
  await db.prepare(`UPDATE push_subs SET pending = '{"k":"off"}', pend_at = ?1
    WHERE pending IS NULL AND player IS NOT NULL AND ${upd} < ?2 AND ${upd} > ?3 AND last_sent < ${upd}`)
    .bind(now, now - 8 * H, now - 7 * 24 * H).run();
  // away 22 hours: daily reward (once per absence, after the vault reminder)
  await db.prepare(`UPDATE push_subs SET pending = '{"k":"day"}', pend_at = ?1
    WHERE pending IS NULL AND player IS NOT NULL AND ${upd} < ?2 AND ${upd} > ?3 AND last_sent < ${upd} + ?4`)
    .bind(now, now - 22 * H, now - 7 * 24 * H, 20 * H).run();
  // game events the device asked to be told about (chest ready, contract done, energy full)
  await db.prepare(`UPDATE push_subs SET pending = json_object('k', next_k), pend_at = ?1, next_at = 0
    WHERE pending IS NULL AND next_at > 0 AND next_at <= ?1 AND next_k IS NOT NULL`).bind(now).run();
  // forget messages nobody picked up within a day
  await db.prepare('UPDATE push_subs SET pending = NULL WHERE pending IS NOT NULL AND pend_at < ?1').bind(now - 24 * H).run();

  const { results } = await db.prepare('SELECT ep FROM push_subs WHERE pending IS NOT NULL AND sent_at < pend_at LIMIT ?1').bind(PER_RUN).all();
  if (!results.length) return;
  const v = await vapid(db);
  for (const { ep } of results) {
    let gone = false;
    try {
      const r = await fetch(ep, { method: 'POST', headers: { TTL: '86400', Urgency: 'normal', Authorization: await vapidAuth(v, ep, site), 'Content-Length': '0' } });
      gone = r.status === 404 || r.status === 410;
    } catch { /* try again next minute */ continue; }
    if (gone) await db.prepare('DELETE FROM push_subs WHERE ep = ?1').bind(ep).run();
    else await db.prepare('UPDATE push_subs SET sent_at = ?2, last_sent = ?2 WHERE ep = ?1').bind(ep, now).run();
  }
}
