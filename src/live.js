// Real prices for gold, silver, oil and well-known cryptocurrencies, in US dollars.
//
//   GET /api/live  ->  { t, q: { BTC: { p, ch, hi, lo, spark: [...] , src }, ... } }
//
// Sources (no API keys needed): CoinGecko for crypto (Kraken as a backup),
// Yahoo Finance futures charts for gold, silver and oil (tokenized gold/silver on CoinGecko as a backup).
// Results are cached for 30 seconds so all players share a few upstream calls a minute,
// and the last good answer is kept in D1 for when every source is down.

const TTL = 30_000;
const CG = { BTC: 'bitcoin', ETH: 'ethereum', BNB: 'binancecoin', SOL: 'solana', XRP: 'ripple', DOGE: 'dogecoin', XAU: 'pax-gold', XAG: 'kinesis-silver' };
const YH = { XAU: 'GC=F', XAG: 'SI=F', BRENT: 'BZ=F', WTI: 'CL=F' };
const KR = { BTC: ['XXBTZUSD', 'XBTUSD'], ETH: ['XETHZUSD', 'ETHUSD'], SOL: ['SOLUSD'], XRP: ['XXRPZUSD', 'XRPUSD'], DOGE: ['XDGUSD', 'XXDGZUSD'] };
const CRYPTO = ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE'];
const HEADERS = { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; empire-game/1.0)' };

const num = v => (typeof v === 'number' && isFinite(v) && v > 0 ? v : null);
function thin(a, n = 48) {
  const v = (a || []).filter(x => num(x));
  if (v.length <= n) return v.map(x => +x.toPrecision(7));
  const out = [];
  for (let i = 0; i < n; i++) out.push(+v[Math.round(i * (v.length - 1) / (n - 1))].toPrecision(7));
  return out;
}
async function getJson(url, ms = 6000) {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error('http ' + r.status);
  return r.json();
}

async function fromCoinGecko(env) {
  const base = env.LIVE_CG || 'https://api.coingecko.com';
  const d = await getJson(`${base}/api/v3/coins/markets?vs_currency=usd&ids=${Object.values(CG).join(',')}&sparkline=true&price_change_percentage=24h`);
  const out = {};
  for (const [id, cg] of Object.entries(CG)) {
    const c = Array.isArray(d) && d.find(x => x.id === cg);
    const p = c && num(c.current_price);
    if (!p) continue;
    out[id] = { p, ch: +(c.price_change_percentage_24h || 0).toFixed(3), hi: num(c.high_24h) || p, lo: num(c.low_24h) || p,
      spark: thin([...(c.sparkline_in_7d?.price || []).slice(-24), p], 25), src: 'cg' };
  }
  return out;
}

async function fromKraken(env) {
  const base = env.LIVE_KR || 'https://api.kraken.com';
  const pairs = Object.values(KR).map(x => x.at(-1)).join(',');
  const d = await getJson(`${base}/0/public/Ticker?pair=${pairs}`);
  const out = {};
  for (const [id, keys] of Object.entries(KR)) {
    const k = keys.find(k => d.result && d.result[k]);
    if (!k) continue;
    const t = d.result[k], p = num(+t.c[0]), o = num(+t.o);
    if (!p) continue;
    out[id] = { p, ch: o ? +((p / o - 1) * 100).toFixed(3) : 0, hi: num(+t.h[1]) || p, lo: num(+t.l[1]) || p, spark: o ? [o, p] : [p], src: 'kr' };
  }
  return out;
}

async function fromYahoo(env) {
  const base = env.LIVE_YH || 'https://query1.finance.yahoo.com';
  const res = await Promise.allSettled(Object.entries(YH).map(async ([id, sym]) => {
    const d = await getJson(`${base}/v8/finance/chart/${encodeURIComponent(sym)}?interval=30m&range=2d`);
    const r = d?.chart?.result?.[0], m = r?.meta || {};
    const closes = (r?.indicators?.quote?.[0]?.close || []).filter(x => num(x));
    const p = num(m.regularMarketPrice) || closes.at(-1);
    if (!p) throw new Error('no price');
    const prev = num(m.chartPreviousClose) || num(m.previousClose) || closes[0] || p;
    const day = closes.slice(-48);
    return [id, { p, ch: +((p / prev - 1) * 100).toFixed(3), hi: Math.max(p, ...day), lo: Math.min(p, ...day), spark: thin([...day, p], 25), src: 'yh' }];
  }));
  return Object.fromEntries(res.filter(x => x.status === 'fulfilled').map(x => x.value));
}

let mem = null;
async function stored(db) {
  try { const v = await db.prepare("SELECT value FROM settings WHERE name = 'live_last'").first('value'); return v ? JSON.parse(v) : null; } catch { return null; }
}

async function getLive(env, db) {
  const now = Date.now();
  if (mem && now - mem.t < TTL) return mem;
  const cache = globalThis.caches?.default, key = new Request('https://live-prices.invalid/v1');
  if (cache) {
    try { const hit = await cache.match(key); if (hit) { const d = await hit.json(); if (now - d.t < TTL) { mem = d; return d; } } } catch { /* ignore */ }
  }
  const prev = mem || await stored(db);
  const [cg, yh] = await Promise.allSettled([fromCoinGecko(env), fromYahoo(env)]);
  const q = { ...(cg.status === 'fulfilled' ? cg.value : {}) };
  // commodities: futures from Yahoo win over the tokenized gold/silver from CoinGecko
  if (yh.status === 'fulfilled') Object.assign(q, yh.value);
  if (CRYPTO.some(id => !q[id])) {
    try { const kr = await fromKraken(env); for (const id in kr) if (!q[id]) q[id] = kr[id]; } catch { /* ignore */ }
  }
  // anything still missing keeps its last known value, marked as old
  if (prev && prev.q) for (const id in prev.q) if (!q[id]) q[id] = { ...prev.q[id], old: 1 };
  if (!Object.keys(q).length) return prev || { t: now, q: {} };
  const fresh = Object.values(q).some(x => !x.old);
  const out = { t: fresh ? now : (prev?.t || now), q };
  mem = { ...out, t: now }; // do not hammer upstream for the next 30 s either way
  if (fresh) {
    if (cache) { try { await cache.put(key, new Response(JSON.stringify(out), { headers: { 'cache-control': 'max-age=60', 'content-type': 'application/json' } })); } catch { /* ignore */ } }
    try { await db.prepare("INSERT INTO settings (name, value) VALUES ('live_last', ?1) ON CONFLICT(name) DO UPDATE SET value = ?1").bind(JSON.stringify(out)).run(); } catch { /* ignore */ }
  }
  return out;
}

export async function liveRoute({ db, env, path, method, json }) {
  if (method !== 'GET' || path !== 'live') return null;
  const d = await getLive(env, db);
  return new Response(JSON.stringify(d), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=15' },
  });
}
