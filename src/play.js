// Google Play Billing (gplay1) for the Android app (a Trusted Web Activity of this site on Google Play).
// Inside the Play app the game buys gem packs with the Digital Goods API + Payment Request ('https://play.google.com/billing');
// the purchase token comes here, we ask Google whether it is a real, paid, unconsumed purchase of that product for our package,
// credit it once (payments row id = 'gp_' + hash of the token), then consume it so it can be bought again.
//
// Settings (from the panel, never sent to a browser):
//   play_pkg  Android package name (e.g. com.wealthempires.app)
//   play_sha  SHA-256 certificate fingerprints for /.well-known/assetlinks.json (comma separated; Play Console → App integrity)
//   play_sa   the Google Cloud service account JSON key that may read orders (Play Console → Users and permissions)
// Product ids in Play Console must equal our pack ids: p100, p550, p1200, p2600, p7000, starter.

const B64 = s => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64Bytes = buf => B64(String.fromCharCode(...new Uint8Array(buf)));
export const PLAY_SETTINGS = ['play_pkg', 'play_sha', 'play_sa'];

export async function playCfg(env, db) {
  const { results } = await db.prepare(`SELECT name, value FROM settings WHERE name IN ('play_pkg', 'play_sha', 'play_sa')`).all();
  const s = Object.fromEntries(results.map(r => [r.name, String(r.value || '').trim()]));
  let sa = null;
  try { sa = JSON.parse(env.PLAY_SA || s.play_sa || 'null'); } catch { sa = null; }
  return { pkg: s.play_pkg || '', sha: (s.play_sha || '').split(/[\s,]+/).filter(x => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(x)), sa,
    base: env.PLAY_BASE || 'https://androidpublisher.googleapis.com', tokenUrl: env.PLAY_TOKEN_URL || 'https://oauth2.googleapis.com/token' };
}
export const playOn = c => !!(c.pkg && c.sa && c.sa.client_email && c.sa.private_key);

let tokCache = { k: '', t: '', exp: 0 };
async function accessToken(c) {
  const now = Math.floor(Date.now() / 1000);
  if (tokCache.k === c.sa.client_email && tokCache.exp > now + 60) return tokCache.t;
  const head = B64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = B64(JSON.stringify({ iss: c.sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: c.tokenUrl, iat: now, exp: now + 3600 }));
  const pem = c.sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), ch => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(head + '.' + claim));
  const r = await fetch(c.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + head + '.' + claim + '.' + b64Bytes(sig) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('play_auth');
  tokCache = { k: c.sa.client_email, t: d.access_token, exp: now + (d.expires_in || 3600) };
  return d.access_token;
}

const enc = encodeURIComponent;
// {state: 'paid'|'pending'|'cancelled'|'used'|'bad', orderId}
export async function playCheck(c, sku, token) {
  const at = await accessToken(c);
  const r = await fetch(`${c.base}/androidpublisher/v3/applications/${enc(c.pkg)}/purchases/products/${enc(sku)}/tokens/${enc(token)}`,
    { headers: { authorization: 'Bearer ' + at } });
  if (r.status === 404 || r.status === 400 || r.status === 410) return { state: 'bad' };
  if (!r.ok) throw new Error('play_http_' + r.status);
  const d = await r.json();
  // purchaseState 0 = purchased, 1 = cancelled, 2 = pending; consumptionState 1 = already consumed
  const state = d.purchaseState === 1 ? 'cancelled' : d.purchaseState === 2 ? 'pending' : d.consumptionState === 1 ? 'used' : 'paid';
  return { state, orderId: d.orderId || '', test: d.purchaseType === 0 };
}
export async function playConsume(c, sku, token) {
  const at = await accessToken(c);
  const r = await fetch(`${c.base}/androidpublisher/v3/applications/${enc(c.pkg)}/purchases/products/${enc(sku)}/tokens/${enc(token)}:consume`,
    { method: 'POST', headers: { authorization: 'Bearer ' + at } });
  return r.ok;
}
// a quick check from the panel: can we get a token and read this app's products?
export async function playTest(c) {
  if (!playOn(c)) return { ok: false, why: 'not_set' };
  try {
    const at = await accessToken(c);
    const r = await fetch(`${c.base}/androidpublisher/v3/applications/${enc(c.pkg)}/inappproducts?maxResults=50`, { headers: { authorization: 'Bearer ' + at } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, why: 'http_' + r.status, msg: String((d.error && d.error.message) || '').slice(0, 200) };
    return { ok: true, products: (d.inappproduct || []).map(p => ({ sku: p.sku, status: p.status })) };
  } catch (e) { return { ok: false, why: String(e.message || e).slice(0, 60) }; }
}
export async function tokenId(token) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return 'gp_' + [...new Uint8Array(h)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}
// /.well-known/assetlinks.json: lets the Play app open this site full screen (no browser bar)
export async function assetLinks(env) {
  let c = { pkg: '', sha: [] };
  try { c = await playCfg(env, env.DB); } catch { /* no table yet */ }
  const body = c.pkg && c.sha.length ? [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: c.pkg, sha256_cert_fingerprints: c.sha } }] : [];
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' } });
}
