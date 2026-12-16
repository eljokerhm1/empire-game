// Prices by country (ppp1) and the starter pack (starter1).
// The country comes from Cloudflare (the visitor's IP), not from the currency the player picked, so a Gulf player who
// switches to EGP still pays the Gulf price. Settings 'ppp' = {on, c: {EG: 50, ...}} = % off the USD price per country,
// set in the panel's offers section. Rounded to a friendly price (x.24 / x.49 / x.74 / x.99 under $5, x.49 / x.99 above), never under $0.99.
// Starter pack: one per player ever, STARTER.gems gems + STARTER.vipDays days of VIP (silver, or added to the current plan),
// at STARTER.usd (also priced by country). No other top-up bonus on it.

export const PPP_DEF = { on: 1, c: { EG: 50, SY: 50, YE: 50, SD: 50, LB: 40, DZ: 40, TN: 40, MA: 30, IQ: 30, JO: 25 } };
export const PPP_MAX = 70;
export const STARTER = { id: 'starter', gems: 400, usd: 0.99, vipDays: 3 };
const DAY = 86400000;

export async function pppCfg(db) {
  let v = null;
  try { v = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'ppp'").first('value')) || 'null'); } catch { v = null; }
  return v && typeof v === 'object' ? { on: v.on ? 1 : 0, c: v.c && typeof v.c === 'object' ? v.c : {} } : PPP_DEF;
}
// % off for a country code ('' or unknown = 0)
export function pppPct(cfg, country) {
  if (!cfg || !cfg.on || !country) return 0;
  const p = Number(cfg.c[String(country).toUpperCase()]) || 0;
  return Math.max(0, Math.min(PPP_MAX, Math.round(p)));
}
export function priceOf(usd, pct) {
  if (!pct) return usd;
  const v = usd * (100 - pct) / 100, step = v < 5 ? 0.25 : 0.5;
  // never under $0.99: payment fees (PayPal takes a fixed part of each payment) would eat a smaller price
  return Math.min(usd, Math.max(0.99, Number((Math.round(v / step) * step - 0.01).toFixed(2))));
}
export const priced = (pack, pct) => ({ ...pack, usd: priceOf(pack.usd, pct), full: pack.usd });

// the player never bought (or has a starter request waiting)
export async function starterCan(db, id) {
  const n = await db.prepare(`SELECT COUNT(*) AS n FROM payments WHERE player = ?1 AND pack = 'starter'
    AND (status IN ('approved', 'paid', 'pending') OR (status = 'open' AND created > ?2))`).bind(id, Date.now() - 2 * DAY).first('n');
  return !n;
}
// after the gems of a starter payment were added: the VIP days
export function starterVip(db, id) {
  const now = Date.now();
  return db.prepare(`UPDATE players SET vip = CASE WHEN vip != '' AND vip_until > ?2 THEN vip ELSE 'silver' END,
    vip_until = MAX(vip_until, ?2) + ?3 WHERE id = ?1`).bind(id, now, STARTER.vipDays * DAY);
}

// owner: admin/x/ppp {} → settings + sales by country; ppp/set {on, c}
export async function pppAdmin(db, op, body, json, audit) {
  if (op === 'ppp') {
    const cfg = await pppCfg(db);
    let st = null;
    try {
      st = await db.prepare(`SELECT COUNT(*) AS n, ROUND(COALESCE(SUM(CASE WHEN status IN ('approved', 'paid') THEN usd END), 0), 2) AS sold, SUM(status IN ('approved', 'paid')) AS done
        FROM payments WHERE pack = 'starter'`).first();
    } catch { st = null; }
    return json({ ok: true, cfg, max: PPP_MAX, starter: { ...STARTER, ...(st || {}) } });
  }
  if (op === 'ppp/set') {
    const c = {};
    const src = body.c && typeof body.c === 'object' ? body.c : {};
    for (const [k, v] of Object.entries(src).slice(0, 60)) {
      const code = String(k).toUpperCase(), p = Math.round(Number(v));
      if (/^[A-Z]{2}$/.test(code) && p > 0) c[code] = Math.min(PPP_MAX, p);
    }
    const v = { on: body.on ? 1 : 0, c };
    await db.prepare("INSERT INTO settings (name, value) VALUES ('ppp', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(v)).run();
    await audit(db, 'ppp', '', '', v).run();
    return json({ ok: true, cfg: v });
  }
  return null;
}
