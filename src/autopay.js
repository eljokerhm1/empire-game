// Automatic card payments through Ziina (AED) and PayPal (USD).
//
// Keys come from Cloudflare secrets when set (ZIINA_KEY, PAYPAL_CLIENT_ID, PAYPAL_SECRET, PAY_TEST),
// otherwise from the admin panel, which stores them in the D1 settings table. They are never sent
// back to the browser.
//
// Flow: the game asks /api/shop/checkout -> we open a payment with the provider and send the player
// there -> the provider brings them back to /?paid=<our payment id> -> the game asks /api/shop/confirm
// -> we ask the provider whether it was paid (PayPal: we capture it) and only then add the gems.

const USD_TO_AED = 3.6725;
export const aedFils = usd => Math.round(usd * USD_TO_AED * 100);

const SETTING_NAMES = ['ziina_key', 'paypal_client_id', 'paypal_secret', 'pay_test'];

export async function autoKeys(env, db) {
  const { results } = await db.prepare(`SELECT name, value FROM settings WHERE name IN (${SETTING_NAMES.map(() => '?').join(',')})`)
    .bind(...SETTING_NAMES).all();
  const s = Object.fromEntries(results.map(r => [r.name, String(r.value || '').trim()]));
  const pick = (envName, setName) => String(env[envName] || s[setName] || '').trim();
  const test = pick('PAY_TEST', 'pay_test') === '1';
  return {
    test,
    ziina: pick('ZIINA_KEY', 'ziina_key'),
    paypalId: pick('PAYPAL_CLIENT_ID', 'paypal_client_id'),
    paypalSecret: pick('PAYPAL_SECRET', 'paypal_secret'),
    // Only used by local tests, to point at a fake provider.
    ziinaBase: env.ZIINA_BASE || 'https://api-v2.ziina.com/api',
    paypalBase: env.PAYPAL_BASE || (test ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com'),
  };
}

export const autoOn = k => ({ ziina: !!k.ziina, paypal: !!(k.paypalId && k.paypalSecret) });

export async function saveAutoKeys(db, body) {
  const stmts = [];
  for (const [field, name] of [['ziina', 'ziina_key'], ['paypalId', 'paypal_client_id'], ['paypalSecret', 'paypal_secret']]) {
    const v = typeof body[field] === 'string' ? body[field].trim() : '';
    if (v === '-') stmts.push(db.prepare('DELETE FROM settings WHERE name = ?1').bind(name));
    else if (v) stmts.push(db.prepare('INSERT OR REPLACE INTO settings (name, value) VALUES (?1, ?2)').bind(name, v.slice(0, 400)));
  }
  if (typeof body.test === 'boolean') stmts.push(db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('pay_test', ?1)").bind(body.test ? '1' : '0'));
  if (stmts.length) await db.batch(stmts);
}

class PayError extends Error {}

async function call(url, init) {
  let r;
  try { r = await fetch(url, init); } catch (e) { throw new PayError('provider_down'); }
  let d = {};
  try { d = await r.json(); } catch { /* empty */ }
  return { ok: r.ok, status: r.status, d };
}

/* ---------- Ziina ---------- */
async function ziinaCreate(k, pay, back) {
  const { ok, d } = await call(k.ziinaBase + '/payment_intent', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + k.ziina, 'content-type': 'application/json' },
    body: JSON.stringify({
      amount: aedFils(pay.usd), currency_code: 'AED', message: `${pay.gems} gems`,
      success_url: back.ok, cancel_url: back.cancel, failure_url: back.cancel, test: k.test,
    }),
  });
  if (!ok || !d.id || !d.redirect_url) throw new PayError('provider_error');
  return { ext: String(d.id), url: String(d.redirect_url) };
}
async function ziinaPaid(k, pay) {
  const { ok, d } = await call(k.ziinaBase + '/payment_intent/' + encodeURIComponent(pay.ext), {
    headers: { authorization: 'Bearer ' + k.ziina },
  });
  if (!ok) return 'unknown';
  if (d.status === 'completed') return Number(d.amount) >= aedFils(pay.usd) ? 'paid' : 'unknown';
  if (d.status === 'failed' || d.status === 'canceled') return 'failed';
  return 'waiting';
}

/* ---------- PayPal ---------- */
async function paypalToken(k) {
  const { ok, d } = await call(k.paypalBase + '/v1/oauth2/token', {
    method: 'POST',
    headers: { authorization: 'Basic ' + btoa(k.paypalId + ':' + k.paypalSecret), 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!ok || !d.access_token) throw new PayError('provider_error');
  return d.access_token;
}
async function paypalCreate(k, pay, back) {
  const t = await paypalToken(k);
  const { ok, d } = await call(k.paypalBase + '/v2/checkout/orders', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json', 'paypal-request-id': pay.id },
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [{ reference_id: pay.id, custom_id: pay.id, description: `${pay.gems} gems`,
        amount: { currency_code: 'USD', value: pay.usd.toFixed(2) } }],
      payment_source: { paypal: { experience_context: {
        return_url: back.ok, cancel_url: back.cancel, user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING' } } },
    }),
  });
  const link = (d.links || []).find(l => l.rel === 'payer-action' || l.rel === 'approve');
  if (!ok || !d.id || !link) throw new PayError('provider_error');
  return { ext: String(d.id), url: String(link.href) };
}
const paypalDone = (d, pay) => {
  const cap = d.purchase_units?.[0]?.payments?.captures?.[0];
  return d.status === 'COMPLETED' && cap && cap.status === 'COMPLETED' && cap.amount?.currency_code === 'USD'
    && Number(cap.amount.value) >= pay.usd - 0.001;
};
async function paypalPaid(k, pay) {
  const t = await paypalToken(k), h = { authorization: 'Bearer ' + t, 'content-type': 'application/json' };
  const cap = await call(k.paypalBase + `/v2/checkout/orders/${encodeURIComponent(pay.ext)}/capture`, {
    method: 'POST', headers: { ...h, 'paypal-request-id': 'cap-' + pay.id }, body: '{}',
  });
  if (cap.ok && paypalDone(cap.d, pay)) return 'paid';
  // Already captured, not approved yet, or something else: read the order as it is.
  const got = await call(k.paypalBase + '/v2/checkout/orders/' + encodeURIComponent(pay.ext), { headers: h });
  if (got.ok && paypalDone(got.d, pay)) return 'paid';
  if (got.ok && got.d.status === 'VOIDED') return 'failed';
  return 'waiting';
}

export async function createCheckout(k, provider, pay, back) {
  if (provider === 'ziina') return ziinaCreate(k, pay, back);
  if (provider === 'paypal') return paypalCreate(k, pay, back);
  throw new PayError('bad_input');
}
export async function checkPaid(k, pay) {
  try {
    if (pay.provider === 'ziina' && k.ziina) return await ziinaPaid(k, pay);
    if (pay.provider === 'paypal' && k.paypalId) return await paypalPaid(k, pay);
  } catch { /* provider down: try again later */ }
  return 'unknown';
}
export { PayError };
