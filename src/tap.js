// Tap power prices (gems) and lengths (minutes). The owner can change the prices from the admin panel
// (settings 'tap_prices'); the lengths stay fixed. 'off' is the once-a-day offer, 'trial' the one free try.
export const TAP_ITEMS = { x2: [20, 30], off: [10, 30], a1h: [30, 60], a1d: [200, 1440], trial: [0, 10] };
export const TAP_KEYS = ['x2', 'off', 'a1h', 'a1d'];
export const TAP_AUTO = ['a1h', 'a1d', 'trial'];
let cache = null, at = 0;
export async function tapPrices(db, fresh) {
  const now = Date.now();
  if (!fresh && cache && now - at < 20000) return cache;
  let v = {};
  try { v = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'tap_prices'").first('value')) || '{}') || {}; } catch { v = {}; }
  const out = {};
  for (const k of TAP_KEYS) { const x = Math.round(Number(v[k])); out[k] = Number.isFinite(x) && x >= 1 && x <= 5000 ? x : TAP_ITEMS[k][0]; }
  cache = out; at = now;
  return out;
}
export async function tapPricesSet(db, b) {
  const out = {};
  for (const k of TAP_KEYS) { const x = Math.round(Number(b && b[k])); if (!Number.isFinite(x) || x < 1 || x > 5000) return null; out[k] = x; }
  await db.prepare("INSERT INTO settings (name, value) VALUES ('tap_prices', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(out)).run();
  cache = null;
  return tapPrices(db, true);
}
