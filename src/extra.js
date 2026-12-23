import { civicPublic } from './civic.js';
import { nyRoute } from './newyear.js';
import { nameRoute, namesSetup } from './names.js';
import { liveGet } from './admin.js';
// Alliances, weekly leagues, the weekly auction, hostile takeovers, player IPOs, cities to visit,
// titles, achievements / battle pass / quick-challenge gems, and card & coin skins.
//
//   POST /api/ex/sync     {id, token, cos, own, re, title, wk, ws}   what others see of you + your weekly score
//   GET  /api/ex/city?id= another player's city, companies, title, alliance, league, auction trophies
//   POST /api/ex/me       {id, token}         gems, skins, battle pass, claimed rewards
//   GET  /api/clan/list                       top alliances this week
//   POST /api/clan/mine | clan/create {name, tag, emblem} | clan/join {clan} | clan/leave
//   POST /api/clan/deposit {amount} | clan/give {to, amount} | clan/kick {to} | clan/claim | clan/chal (daily challenge)
//   POST /api/league/state                    your league, your group and last week's result
//   GET  /api/auction                         this week's unique item;  POST /api/auction/bid {amount}
//   POST /api/to/list | to/buy {to, co} | to/defend {tid}        hostile takeovers
//   GET  /api/ipo/list                        POST /api/ipo/create {co} | ipo/trade {ipo, qty, amount}
//   POST /api/gem/claim {kind: ach|chal|pass, key, lvl, track}   POST /api/gem/buy {kind: skin|pass, key}
//   POST /api/gem/wear {card, coin}
//   GET  /api/intl/top?m=eg                   top investors in one foreign market (values sent by ex/sync as wv)
//   POST /api/ref/set {code} | ref/state | ref/claim      invite a friend: both sides get gems when the friend gets rich
//   POST /api/chat/list {room: g|cont|clan, since} | chat/send {room, msg}   world, continent and alliance chat
//   POST /api/acct/delete {confirm: 'DELETE'}  delete the account and its data
//
// Money lives in each player's game: whatever moves between players goes through the inbox
// (kinds clan, refund, unique, toco, lostco, ipo), and the receiver's leaderboard grant is raised.

import { vipLevel, openChest, CHESTS } from './shop.js';
import { chatGuard, advRoute, holdRoute } from './ai.js';
import { cwarState } from './cwar.js';
import { rcState } from './refcon.js';
import { slugMine, slugSet } from './slug.js';
import { promoWho, promoUse } from './promo.js';
import { ccState } from './ccup.js';
import { abJoin } from './ab.js';
import { nmkOf } from './api.js';
import { pushEvent } from './push.js';
import { featAdd } from './stats.js';
import { TAP_ITEMS, TAP_AUTO, tapPrices, ttTop, gxPrices } from './tap.js';
const DAY = 86400000, WEEK = 7 * DAY;
export const weekOf = t => Math.floor((t - 4 * DAY) / WEEK);          // weeks start Monday 00:00 UTC
const dayOf = t => Math.floor((t + 4 * 3600000) / DAY);
const monthOf = t => { const d = new Date(t); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
const ID_RE = /^[0-9a-f-]{36}$/;
const SECTOR_COST = [5e3, 8e4, 1.5e6, 3e7, 6e8, 1.2e10, 2.5e11, 5e12, 1e14, 2e15];
// a listed company's base income per second (before the holder's own multipliers), as the game computes it
const coIncBase = (s, L, E = 0, B = 0) => { const c = SECTOR_COST[s]; return c * 0.04 * Math.pow(c, -0.27) * L * Math.pow(1.08, L - 1) * (1 + 0.04 * E) * (1 + 0.4 * B) * 0.7; };
// dividends per share per second: a share of the company's real income, never more than the old 72-hour yield on its base price
const DIV_PAY = 0.4;
function ipoDps(i) {
  let inc = Number(i.inc) || 0;
  if (!(inc > 0)) {                      // listed before income was stored: estimate the level from its value (no extras)
    const c = SECTOR_COST[i.s] || SECTOR_COST[0], L = Math.max(1, Math.round(Math.log(1 + i.base * 1e6 / 0.7 * 0.35 / c) / Math.log(1.35)));
    inc = coIncBase(i.s || 0, L);
  }
  return Math.min(i.base / (72 * 3600), DIV_PAY * inc / IPO_SHARES);
}
const coInvested = (s, L, E = 0, B = 0) => SECTOR_COST[s] * ((Math.pow(1.35, L) - 1) / 0.35 + 0.3 * (Math.pow(1.08, E) - 1) / 0.08 + 8 * (Math.pow(2.5, B) - 1) / 1.5);
// International expansion: the markets a player can open companies in, and the referral rules.
const MARKETS = ['ae', 'sa', 'eg', 'us', 'uk', 'cn', 'in', 'de'];
const REF_GEMS = 50, REF_AT = 1e6, REF_MAX = 20, REF_WINDOW = 7 * DAY;
// second step: when the friend reaches a billion the inviter gets REF_GEMS2 and the friend REF_GEMS2I more
const REF_AT2 = 1e9, REF_GEMS2 = 100, REF_GEMS2I = 50;
// extra once-only bonuses for the number of invited friends who reached their first million (claims keys reft3 / reft10)
const REF_TIERS = [[3, 20], [10, 100]];
// Chat rooms: everyone ('g'), your continent (from your currency, so it can't be faked) and your alliance.
const CONTINENT = { aed: 'asia', sar: 'asia', kwd: 'asia', qar: 'asia', bhd: 'asia', omr: 'asia', egp: 'africa', usd: 'america', eur: 'europe' };
// friends and private chat (a private room is 'd:<a>:<b>' with a < b; only friends can read or write it)
const FR_MAX = 100, FR_REQ_DAY = 20, FR_ON = 3 * 60000;
const frPair = (x, y) => (x < y ? [x, y] : [y, x]);
const dmRoom = (x, y) => 'd:' + frPair(x, y).join(':');
const CHAT_GAP = 3000, CHAT_KEEP = 3 * DAY, CHAT_LEN = 200, CHAT_PAGE = 60;
// chat translation: up to TR_MAX messages per request, at most TR_DAY machine translations a day (the free allowance)
const TR_MAX = 20, TR_DAY = 4000, TR_NAME = { ar: 'arabic', en: 'english' };
let trReady = false;
async function trSetup(db) {
  if (trReady) return;
  await db.prepare('CREATE TABLE IF NOT EXISTS chat_tr (id INTEGER NOT NULL, lang TEXT NOT NULL, txt TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (id, lang))').run();
  trReady = true;
}
// mostly Arabic letters -> 'ar', mostly Latin -> 'en', no real words (emoji, numbers) -> '' (left as is)
function trLang(t) {
  const a = (String(t).match(/[\u0600-\u06FF]/g) || []).length, l = (String(t).match(/[A-Za-z]/g) || []).length;
  return a + l < 2 ? '' : a >= l ? 'ar' : 'en';
}
async function trBudget(db, now) {
  const day = Math.floor(now / DAY), k = 'tr_day';
  const row = await db.prepare('SELECT value FROM settings WHERE name = ?1').bind(k).first('value');
  let [d, n] = String(row || '0:0').split(':').map(Number);
  if (d !== day) { d = day; n = 0; }
  if (n >= TR_DAY) return false;
  await db.prepare('INSERT INTO settings (name, value) VALUES (?1, ?2) ON CONFLICT(name) DO UPDATE SET value = ?2').bind(k, d + ':' + (n + 1)).run();
  return true;
}
const refCode = id => id.replace(/-/g, '').slice(0, 8);
const coPow = c => c.L + c.E / 4 + c.B * 4;

const CLAN_MAX = 20, CLAN_PRIZE = 20, KICK_BAN = 24 * 3600000;
// daily alliance challenge: enough members each put at least 1% of their wealth in the vault today; each of them then
// collects gems and a cash bonus on top of what they put in. Alliances of fewer than 3 members have no challenge.
const CH_MIN_MEMBERS = 3, CH_SHARE = 0.6, CH_DEP = 0.01, CH_GEMS = 3, CH_BONUS = 0.2;
const chNeed = n => n < CH_MIN_MEMBERS ? 0 : Math.min(n, Math.max(CH_MIN_MEMBERS, Math.ceil(n * CH_SHARE)));
// counted when the day's deposits reached 1% of the wealth the player had at that moment (ch_ok = that day)
const chOk = (m, d) => m.ch_ok === d;
const LG_MAX = 4, LG_UP = 10;
// Weekly league prizes: gems grow with the league, chests only when at least LG_CHEST_N players took part.
const LG_MULT = [1, 1.5, 2, 3, 4], LG_CHEST_N = 5;
export function lgPrize(L, rank, n) {
  const m = LG_MULT[L] || 1;
  if (!rank || rank > n) return null;
  const chest = n >= LG_CHEST_N;
  if (rank === 1) return { gems: Math.round(30 * m), chest: chest ? (L >= 2 ? 'gold' : 'silver') : '' };
  if (rank <= 3) return { gems: Math.round(20 * m), chest: chest ? (L >= 2 ? 'silver' : 'bronze') : '' };
  if (rank <= LG_UP) return { gems: Math.round(10 * m), chest: chest && L >= 1 ? 'bronze' : '' };
  if (rank <= Math.ceil(n / 2)) return { gems: Math.round(3 * m), chest: '' };
  return null;
}
const lgTable = L => [[1, 1], [2, 3], [4, LG_UP], [LG_UP + 1, 0]].map(([a, b]) => ({ a, b, ...lgPrize(L, a, 99) }));
const AUCTION_MIN = 1e6, AUCTION_STEP = 1.1, AUCTION_ITEMS = 8;
const TO_STEP = 15, TO_WIN = 60, TO_COST = 0.15, TO_GAP = 10 * 60000, TO_EXPIRE = 2 * DAY;
const IPO_HOLD_SINCE = 1797186319000;   // when the server started recording who holds which shares
const IPO_SHARES = 300000, IPO_MAX = 3, IPO_TIER = 40, IPO_FEE = 0.02;
const IPO_GEMS = 40;
const ERN_P = 8640;                  // earnings report period in game ticks (20 s): two days
const PAUC_ITEMS = 8, PAUC_MIN = 1e9, PAUC_STEP = 1.1;   // weekly auction for the rights to a government project
const FUND_MIN_W = 1e9, FUND_MIN = 1e6, FUND_FEE = 0.1, FUND_CAP = 3;   // investment funds run by players
const IPO_CTL = Math.ceil(IPO_SHARES * 0.51);
const IPO_WARN = [0.35, 0.45].map(f => Math.ceil(IPO_SHARES * f));   // the owner is warned when a buyer crosses these           // holding this many shares controls a listed company
const RUMOR_H = 2 * 3600000, RUMOR_CATCH = 0.35;         // a rumour lasts 2 hours; the regulator catches 35%
// Arab mega projects funded jointly by players: id → minimum ticket (game money)
const AMEGA = { ncap: 5e9, suez: 2e10, alam: 3e9, benban: 1e10, gmetro: 8e9, horizon: 5e10, pearl: 3e10, doha: 2e10, duqm: 1.5e10, atlas: 6e9, aqaba: 4e9 };
export const ACH = {
  tap1k: 2, tap10k: 5, tap100k: 10, biz100: 3, biz1000: 8, co1: 2, coLegend: 15, emp1000: 10, lux10: 5,
  dip: 8, robbed10: 5, thief: 5, giver: 5, loan: 4, loanBig: 8, re10: 5, mall: 8, decide20: 5, inv5: 5,
  chal10: 5, stage25: 5, stage50: 10, stage75: 15, clan: 3, auction: 10, takeover: 10, ipo: 10, crash: 8,
  effA: 2, effM: 5, effX: 12,
};
const PASS_FREE = { 5: 2, 10: 3, 15: 3, 20: 5, 25: 5, 30: 10 };
const PASS_PREM = { 3: 5, 8: 10, 13: 10, 18: 15, 23: 20, 28: 30 };
const PASS_SKINS = { 15: 'card_aurora', 30: 'coin_fire' };
const PASS_GEMS = 300, CHAL_PER_DAY = 3;
// gem-only perks (gems1), kept with the skins: permanent, one buy each
export const PERKS = { perk_ch4: 150, perk_dv4: 120, perk_chf: 200, perk_lo12: 60, perk_mgr: 250, perk_off: 180 };
// city decorations (gems2): drawn in the player's own city and in their profile for everyone, kept with the skins
export const DECOR = { dec_park: 60, dec_fount: 80, dec_statue: 100, dec_fire: 120, dec_yacht: 150, dec_tower: 200 };
// deal of the week (gems3): one perk or decoration DEAL_PCT % off, the same for everyone, changes every Monday 00:00 UTC
const DEAL_PCT = 30;
// alliance flags (clan1): members put gems in together; a flag opens when its pool reaches the price, the leader picks the one shown
export const FLAGS = { fl_gold: 300, fl_fire: 300, fl_sea: 300, fl_royal: 500, fl_night: 500, fl_rainbow: 800 };
const FLAG_GIVE_MAX = 500;
export function weekDeal(now = Date.now()) {
  const keys = [...Object.keys(PERKS), ...Object.keys(DECOR)], w = weekOf(now);
  const k = keys[((w * 7 + 3) % keys.length + keys.length) % keys.length];
  return { k, pct: DEAL_PCT, ends: (w + 1) * WEEK + 4 * DAY };
}
const dealCost = (k, c, now) => (weekDeal(now).k === k ? Math.ceil(c * (100 - DEAL_PCT) / 100) : c);
// skipping a wait with gems (gems1): price per minute left, rounded up, at least 1; 'en' (tap energy) and 'dvr' (new deals) are fixed
// business managers with gems instead of cash (mgr2): price of level 1, 2, 3; the game mirrors this table
// company rename card (con1): gems per rename, the game shows the same number
export const CONAME_GEMS = 40;
export const MGR_GEMS = { off: [25, 60, 120], biz: [30, 70, 140], trd: [40, 90, 180], ups: [25, 60, 120], lux: [25, 60, 120], dvm: [35, 80, 160], exm: [35, 80, 160], com: [35, 80, 160], rem: [30, 70, 140], wcm: [35, 80, 160], mgm: [35, 80, 160] };
const SKIP = { ch: 12, con: 10, dv: 8 }, SKIP_FIX = { en: 5, dvr: 3, law: 15 }, SKIP_MAX_MIN = 24 * 60;
const GX_DAY = 5, GX_FLOOR = 2e6;
export const skipCost = (what, min) => SKIP_FIX[what] || Math.max(1, Math.ceil(Math.min(SKIP_MAX_MIN, Math.max(0, min)) / SKIP[what]));
export const SKINS = { card_metal: 150, card_emerald: 250, card_ruby: 250, card_diamond: 500, coin_silver: 100, coin_emerald: 200, coin_diamond: 400 };

let ready = false;
export async function extraSetup(db) {
  await namesSetup(db);
  if (ready) return;
  for (const col of ["cos TEXT NOT NULL DEFAULT '[]'", "city TEXT NOT NULL DEFAULT '{}'", "title TEXT NOT NULL DEFAULT ''",
    'lg INTEGER NOT NULL DEFAULT 0', 'lg_w INTEGER NOT NULL DEFAULT 0', 'lg_s REAL NOT NULL DEFAULT 0',
    'lg_pw INTEGER NOT NULL DEFAULT 0', 'lg_ps REAL NOT NULL DEFAULT 0', 'lg_pl INTEGER NOT NULL DEFAULT 0',
    "lg_res TEXT NOT NULL DEFAULT ''", "skins TEXT NOT NULL DEFAULT '[]'", "skin TEXT NOT NULL DEFAULT '{}'",
    "intl TEXT NOT NULL DEFAULT '{}'"]) {
    try { await db.prepare('ALTER TABLE players ADD COLUMN ' + col).run(); } catch { /* exists */ }
  }
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS clans (id TEXT PRIMARY KEY, name TEXT NOT NULL, tag TEXT NOT NULL, emblem INTEGER NOT NULL,
      owner TEXT NOT NULL, bank REAL NOT NULL DEFAULT 0, created INTEGER NOT NULL)`),
    db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS clans_tag ON clans (tag)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS clan_members (player TEXT PRIMARY KEY, clan TEXT NOT NULL, joined INTEGER NOT NULL,
      given REAL NOT NULL DEFAULT 0, claimed_w INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS clan_members_clan ON clan_members (clan)'),
    db.prepare('CREATE TABLE IF NOT EXISTS clan_kicks (clan TEXT NOT NULL, player TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (clan, player))'),
    db.prepare(`CREATE TABLE IF NOT EXISTS auctions (week INTEGER PRIMARY KEY, item INTEGER NOT NULL, top REAL NOT NULL DEFAULT 0,
      top_player TEXT, top_name TEXT, bids INTEGER NOT NULL DEFAULT 0, settled INTEGER NOT NULL DEFAULT 0)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS takeovers (id TEXT PRIMARY KEY, attacker TEXT NOT NULL, attacker_name TEXT NOT NULL,
      target TEXT NOT NULL, target_name TEXT NOT NULL, co TEXT NOT NULL, value REAL NOT NULL, stake INTEGER NOT NULL,
      paid REAL NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS takeovers_t ON takeovers (target, status)'),
    db.prepare('CREATE INDEX IF NOT EXISTS takeovers_a ON takeovers (attacker, status)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS ipos (id TEXT PRIMARY KEY, owner TEXT NOT NULL, owner_name TEXT NOT NULL, name TEXT NOT NULL,
      s INTEGER NOT NULL, base REAL NOT NULL, sold REAL NOT NULL DEFAULT 0, created INTEGER NOT NULL)`),
    db.prepare('CREATE TABLE IF NOT EXISTS claims (player TEXT NOT NULL, key TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (player, key))'),
    db.prepare(`CREATE TABLE IF NOT EXISTS refs (invitee TEXT PRIMARY KEY, inviter TEXT NOT NULL, created INTEGER NOT NULL,
      paid_i INTEGER NOT NULL DEFAULT 0, paid_r INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS refs_inviter ON refs (inviter)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, player TEXT NOT NULL,
      name TEXT NOT NULL, tag TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', vip TEXT NOT NULL DEFAULT '', msg TEXT NOT NULL, created INTEGER NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS chat_room ON chat (room, id DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS chat_player ON chat (player, created DESC)'),
    db.prepare('CREATE TABLE IF NOT EXISTS ipo_hold (player TEXT NOT NULL, ipo TEXT NOT NULL, qty REAL NOT NULL DEFAULT 0, PRIMARY KEY (player, ipo))'),
    db.prepare('CREATE TABLE IF NOT EXISTS amega_hold (player TEXT NOT NULL, mega TEXT NOT NULL, amt REAL NOT NULL DEFAULT 0, name TEXT NOT NULL DEFAULT \'\', PRIMARY KEY (player, mega))'),
    db.prepare('CREATE INDEX IF NOT EXISTS amega_hold_m ON amega_hold (mega, amt DESC)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS pauc (week INTEGER PRIMARY KEY, item INTEGER NOT NULL, top REAL NOT NULL DEFAULT 0,
      top_player TEXT, top_name TEXT, bids INTEGER NOT NULL DEFAULT 0, settled INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE TABLE IF NOT EXISTS pauc_bid (week INTEGER NOT NULL, player TEXT NOT NULL, PRIMARY KEY (week, player))'),
    db.prepare(`CREATE TABLE IF NOT EXISTS funds (id TEXT PRIMARY KEY, owner TEXT NOT NULL UNIQUE, owner_name TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL)`),
    db.prepare('CREATE TABLE IF NOT EXISTS fund_hold (player TEXT NOT NULL, fund TEXT NOT NULL, amt REAL NOT NULL, w_in REAL NOT NULL, PRIMARY KEY (player, fund))'),
  ]);
  for (const col of ["clans ADD COLUMN flag TEXT NOT NULL DEFAULT ''", "clans ADD COLUMN flags TEXT NOT NULL DEFAULT '[]'",
    "clans ADD COLUMN fpool TEXT NOT NULL DEFAULT '{}'", 'clan_members ADD COLUMN fgems INTEGER NOT NULL DEFAULT 0']) {
    try { await db.prepare('ALTER TABLE ' + col).run(); } catch { /* exists */ }
  }
  try { await db.prepare('ALTER TABLE players ADD COLUMN nw REAL NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  try { await db.prepare('ALTER TABLE fund_hold ADD COLUMN v2 INTEGER NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  for (const col of ['rum INTEGER NOT NULL DEFAULT 0', "rum_by TEXT NOT NULL DEFAULT ''", 'inc REAL NOT NULL DEFAULT 0']) {
    try { await db.prepare('ALTER TABLE ipos ADD COLUMN ' + col).run(); } catch { /* exists */ }
  }
  try { await db.prepare('ALTER TABLE chat ADD COLUMN lvl INTEGER NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  for (const col of ['paid_i2 INTEGER NOT NULL DEFAULT 0', 'paid_r2 INTEGER NOT NULL DEFAULT 0'])
    try { await db.prepare('ALTER TABLE refs ADD COLUMN ' + col).run(); } catch { /* exists */ }
  // friends: one row per pair (a < b); st 'p' = request sent by `by`, 'f' = friends
  await db.prepare(`CREATE TABLE IF NOT EXISTS friends (a TEXT NOT NULL, b TEXT NOT NULL, st TEXT NOT NULL, by TEXT NOT NULL, created INTEGER NOT NULL,
    PRIMARY KEY (a, b))`).run();
  try { await db.prepare('CREATE INDEX IF NOT EXISTS friends_b ON friends (b)').run(); } catch { /* exists */ }
  try { await db.prepare('ALTER TABLE players ADD COLUMN atap_u INTEGER NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  for (const col of ['dep_d INTEGER NOT NULL DEFAULT 0', 'dep_a REAL NOT NULL DEFAULT 0', 'ch_ok INTEGER NOT NULL DEFAULT 0']) {
    try { await db.prepare('ALTER TABLE clan_members ADD COLUMN ' + col).run(); } catch { /* exists */ }
  }
  ready = true;
}

const uid = () => crypto.randomUUID();
const deliver = (db, player, kind, data) => db.prepare('INSERT INTO inbox (id, player, kind, data, created) VALUES (?1, ?2, ?3, ?4, ?5)')
  .bind(uid(), player, kind, JSON.stringify(data), Date.now());
const grant = (db, player, v) => db.prepare('UPDATE players SET grants = grants + ?2 WHERE id = ?1').bind(player, Math.max(0, v));
const note = (db, player, actor, name, kind, amount) => db.prepare(
  'INSERT INTO social (id, player, actor, actor_name, kind, amount, msg, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)')
  .bind(uid(), player, actor, name, kind, amount, Date.now());
const gemLog = (db, player, delta, reason) =>
  db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(uid(), player, delta, reason, Date.now());
function clean(raw, max) {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function readCo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = Number(raw.s), L = Number(raw.L), E = Number(raw.E || 0), B = Number(raw.B || 0), n = clean(String(raw.n || ''), 28);
  if (!n || !Number.isInteger(s) || s < 0 || s >= SECTOR_COST.length || !Number.isInteger(L) || L < 1 || L > 400) return null;
  if (!Number.isInteger(B) || B < 0 || B > 30 || !Number.isInteger(E) || E < 0 || E > 25 * (B + 1)) return null;
  return { n, s, L, E, B };
}
const num = (v, lo, hi) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : lo; };
async function hasAccount(db, id) { return !!(await db.prepare('SELECT 1 AS a FROM accounts WHERE player = ?1').bind(id).first('a')); }

/* ---------------- leagues ---------------- */
const scoreFor = "CASE WHEN lg_w = ?1 AND lg = ?2 THEN lg_s WHEN lg_pw = ?1 AND lg_pl = ?2 THEN lg_ps ELSE 0 END";
async function lgRoll(db, id) {
  const cw = weekOf(Date.now());
  const p = await db.prepare('SELECT lg, lg_w, lg_s FROM players WHERE id = ?1').bind(id).first();
  if (!p || p.lg_w === cw) return;
  let lg = p.lg, res = null, prize = null;
  if (p.lg_w > 0 && p.lg_s > 0) {
    const W = p.lg_w, L = p.lg;
    const above = await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND (${scoreFor}) > ?3`).bind(W, L, p.lg_s).first('n');
    const n = await db.prepare(`SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND (${scoreFor}) > 0`).bind(W, L).first('n');
    const rank = above + 1;
    if (rank <= LG_UP && L < LG_MAX) lg = L + 1;
    else if (n >= 15 && rank > n - LG_UP && L > 0) lg = L - 1;
    prize = lgPrize(L, rank, n);
    res = { w: W, rank, n, from: L, to: lg, gems: prize ? prize.gems : 0 };
  }
  const gems = prize ? prize.gems : 0;
  // move the week first (only one request can), then open the chest for whoever moved it
  const r = await db.prepare(`UPDATE players SET lg_pw = lg_w, lg_ps = lg_s, lg_pl = lg, lg = ?2, lg_w = ?3, lg_s = 0, lg_res = ?4, gems = gems + ?5
    WHERE id = ?1 AND lg_w = ?6`).bind(id, lg, cw, res ? JSON.stringify(res) : '', gems, p.lg_w).run();
  if (!r.meta.changes) return;
  if (gems) await gemLog(db, id, gems, 'league week ' + p.lg_w + ' #' + res.rank).run();
  if (prize && prize.chest && CHESTS[prize.chest]) {
    res.chest = prize.chest; res.reward = await openChest(db, id, CHESTS[prize.chest]);
    await db.prepare('UPDATE players SET lg_res = ?2 WHERE id = ?1').bind(id, JSON.stringify(res)).run();
  }
}

/* ---------------- auction ---------------- */
async function settleAuctions(db) {
  const cw = weekOf(Date.now());
  const { results } = await db.prepare('SELECT week, item, top, top_player FROM auctions WHERE week < ?1 AND settled = 0 LIMIT 5').bind(cw).all();
  for (const a of results) {
    const r = await db.prepare('UPDATE auctions SET settled = 1 WHERE week = ?1 AND settled = 0').bind(a.week).run();
    if (r.meta.changes && a.top_player) await db.batch([deliver(db, a.top_player, 'unique', { u: a.item, w: a.week, amount: a.top }), grant(db, a.top_player, a.top)]);
  }
}
async function auctionNow(db) {
  const cw = weekOf(Date.now());
  await db.prepare('INSERT OR IGNORE INTO auctions (week, item) VALUES (?1, ?2)').bind(cw, ((cw % AUCTION_ITEMS) + AUCTION_ITEMS) % AUCTION_ITEMS).run();
  return db.prepare('SELECT week, item, top, top_player, top_name, bids FROM auctions WHERE week = ?1').bind(cw).first();
}

export async function settlePauc(db) {
  const cw = weekOf(Date.now());
  const { results } = await db.prepare('SELECT week, item, top, top_player FROM pauc WHERE week < ?1 AND settled = 0 LIMIT 5').bind(cw).all();
  for (const a of results) {
    const r = await db.prepare('UPDATE pauc SET settled = 1 WHERE week = ?1 AND settled = 0').bind(a.week).run();
    if (r.meta.changes && a.top_player) {
      await db.batch([deliver(db, a.top_player, 'pwin', { p: a.item, w: a.week, amount: a.top }), grant(db, a.top_player, a.top)]);
      await pushEvent(db, a.top_player, 'pwin', { p: a.item });
    }
  }
}
async function paucNow(db) {
  const cw = weekOf(Date.now());
  await db.prepare('INSERT OR IGNORE INTO pauc (week, item) VALUES (?1, ?2)').bind(cw, ((cw * 3 % PAUC_ITEMS) + PAUC_ITEMS) % PAUC_ITEMS).run();
  return db.prepare('SELECT week, item, top, top_player, top_name, bids FROM pauc WHERE week = ?1').bind(cw).first();
}
// a fund grows with its manager's wealth (square root, capped), so managers who grow fast pay their investors well
const fundMult = (wNow, wIn) => Math.max(0.5, Math.min(FUND_CAP, Math.sqrt(Math.max(wNow, 1) / Math.max(wIn, 1))));

/* ---------------- takeovers ---------------- */
async function expireTakeovers(db) {
  const { results } = await db.prepare("SELECT id, attacker, paid FROM takeovers WHERE status = 'open' AND updated < ?1 LIMIT 20").bind(Date.now() - TO_EXPIRE).all();
  for (const t of results) {
    const r = await db.prepare("UPDATE takeovers SET status = 'expired', updated = ?2 WHERE id = ?1 AND status = 'open'").bind(t.id, Date.now()).run();
    if (r.meta.changes) await db.batch([deliver(db, t.attacker, 'refund', { amount: t.paid * 0.5, why: 'to_expired' }), grant(db, t.attacker, t.paid * 0.5)]);
  }
}

/* ---------------- clans ---------------- */
const clanScore = `SUM(CASE WHEN p.lg_w = ?1 THEN p.lg_s WHEN p.lg_pw = ?1 THEN p.lg_ps ELSE 0 END)`;
// No links (with or without http) and the commonest insults masked; players can also hide anyone with 🔇.
const BAD = /(?<![؀-ۿ])(كس ?[اأ]مك?|كسم|ابن ال?(كلب|متناكة|شرموطة|وسخة)|شرموط[ةه]?|متناك|منيوك|معرص|عرص|يلعن ?(دين|ابو)\S*)(?![؀-ۿ])|\b(fuck\w*|shit|bitch\w*|asshole|whore|cunt)\b/gi;
function chatFilter(m) {
  return m.replace(/\b(https?:\/\/|www\.)\S+/gi, '…')
    .replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|net|org|io|me|co|app|xyz|ly|gg|tk|ru|info|biz|link|site|online|store|shop|eg|ae|sa)\b\S*/gi, '…')
    .replace(/(t\.me|wa\.me|bit\.ly)\/?\S*/gi, '…')
    .replace(BAD, w => '*'.repeat(Math.min(6, [...w].length)));
}
async function clanRanking(db, W, limit = 50) {
  const { results } = await db.prepare(`SELECT c.id, c.name, c.tag, c.emblem, c.flag, c.bank, COUNT(m.player) AS members, SUM(p.wealth) AS power, ${clanScore} AS score
    FROM clans c JOIN clan_members m ON m.clan = c.id JOIN players p ON p.id = m.player AND p.banned = 0
    GROUP BY c.id ORDER BY score DESC, power DESC LIMIT ${limit}`).bind(W).all();
  return results;
}
const clanLevel = bank => Math.max(0, Math.min(10, Math.floor(Math.log10(Math.max(1, bank))) - 5));

export async function extraRoute({ db, path, method, url, body, json, player, env }) {
  const now = Date.now(), cw = weekOf(now);
  if (method === 'GET') {
    // the name behind an invite link, for the welcome card a new player sees
    if (path === 'ref/who') {
      const code = String(url.searchParams.get('c') || '').toLowerCase();
      if (!/^[0-9a-f]{8}$/.test(code)) return json({ error: 'bad_input' }, 400);
      const { results } = await db.prepare("SELECT name FROM players WHERE banned = 0 AND substr(replace(id, '-', ''), 1, 8) = ?1 LIMIT 2").bind(code).all();
      if (results.length !== 1) return json({ error: 'not_found' }, 404);
      return json({ name: results[0].name, gems: REF_GEMS, at: REF_AT, gems2: REF_GEMS2I, at2: REF_AT2 });
    }
    if (path === 'promo/who') return promoWho(db, url, json);
    if (path === 'ex/city') {
      const id = url.searchParams.get('id') || '';
      if (!ID_RE.test(id)) return json({ error: 'bad_id' }, 400);
      const p = await db.prepare('SELECT id, name, cur, cos, city, title, lg, skins FROM players WHERE id = ?1 AND banned = 0').bind(id).first();
      if (!p) return json({ error: 'not_found' }, 404);
      const clan = await db.prepare('SELECT c.id, c.name, c.tag, c.emblem, c.flag FROM clan_members m JOIN clans c ON c.id = m.clan WHERE m.player = ?1').bind(id).first();
      const { results } = await db.prepare('SELECT item FROM auctions WHERE top_player = ?1 AND week < ?2').bind(id, cw).all();
      const tos = await db.prepare("SELECT id, co, stake, attacker FROM takeovers WHERE target = ?1 AND status = 'open'").bind(id).all();
      let dec = []; try { dec = JSON.parse(p.skins || '[]').filter(k => Object.hasOwn(DECOR, k)); } catch { /* none */ }
      const cv = await civicPublic(db, id);
      return json({ id: p.id, cos: JSON.parse(p.cos || '[]'), city: JSON.parse(p.city || '{}'), dec, chr: cv.chr, brand: cv.brand, mayor: cv.mayor, frn: cv.frn, duw: cv.duw, title: p.title, lg: p.lg, clan: clan || null,
        uniq: results.map(r => r.item), takeovers: tos.results.map(t => ({ id: t.id, co: JSON.parse(t.co), stake: t.stake, attacker: t.attacker })) });
    }
    if (path === 'clan/list') {
      const list = await clanRanking(db, cw);
      return json({ list: list.map(c => ({ ...c, level: clanLevel(c.bank) })) });
    }
    if (path === 'pauc') {
      await settlePauc(db);
      const a = await paucNow(db);
      const { results } = await db.prepare('SELECT week, item, top, top_name FROM pauc WHERE week < ?1 AND top_player IS NOT NULL ORDER BY week DESC LIMIT 5').bind(cw).all();
      return json({ ...a, ends: (cw + 1) * WEEK + 4 * DAY, min: Math.ceil(Math.max(PAUC_MIN, a.top * PAUC_STEP)), past: results });
    }
    if (path === 'fund/list') {
      const { results } = await db.prepare(`SELECT f.id, f.owner, f.owner_name, f.name, f.created, CASE WHEN p.nw > 0 THEN p.nw ELSE p.wealth END AS wealth,
        (SELECT COUNT(*) FROM fund_hold h WHERE h.fund = f.id) AS n, (SELECT COALESCE(SUM(h.amt), 0) FROM fund_hold h WHERE h.fund = f.id) AS aum
        FROM funds f JOIN players p ON p.id = f.owner AND p.banned = 0 ORDER BY aum DESC LIMIT 40`).all();
      return json({ list: results, fee: FUND_FEE, cap: FUND_CAP, min_w: FUND_MIN_W });
    }
    if (path === 'auction') {
      await settleAuctions(db);
      const a = await auctionNow(db);
      const { results } = await db.prepare('SELECT week, item, top, top_name FROM auctions WHERE week < ?1 AND top_player IS NOT NULL ORDER BY week DESC LIMIT 5').bind(cw).all();
      return json({ ...a, ends: (cw + 1) * WEEK + 4 * DAY, min: Math.ceil(Math.max(AUCTION_MIN, a.top * AUCTION_STEP)), past: results });
    }
    if (path === 'intl/top') {
      const m = url.searchParams.get('m');
      if (!MARKETS.includes(m)) return json({ error: 'bad_input' }, 400);
      const { results } = await db.prepare(`SELECT id, name, cur, title, CAST(json_extract(intl, '$.' || ?1) AS REAL) AS v FROM players
        WHERE banned = 0 AND CAST(json_extract(intl, '$.' || ?1) AS REAL) > 0 ORDER BY v DESC LIMIT 20`).bind(m).all();
      return json({ list: results });
    }
    // controllers ranking: players who hold 51%+ of an Arab mega project or of another player's listed company
    if (path === 'ctl/top') {
      const { results: am } = await db.prepare(`SELECT h.mega, h.player FROM amega_hold h
        JOIN (SELECT mega, SUM(amt) AS tot, MAX(amt) AS mx FROM amega_hold GROUP BY mega) t ON t.mega = h.mega AND h.amt = t.mx
        WHERE t.tot > 0 AND h.amt >= 0.51 * t.tot`).all();
      const { results: co } = await db.prepare(`SELECT h.player, i.name FROM ipo_hold h JOIN ipos i ON i.id = h.ipo
        WHERE h.qty >= ?1 AND h.player != i.owner`).bind(IPO_CTL).all();
      const by = {};
      const at = id => by[id] || (by[id] = { id, am: [], co: [] });
      for (const r of am) at(r.player).am.push(r.mega);
      for (const r of co) at(r.player).co.push(r.name);
      const ids = Object.keys(by);
      const info = {};
      for (let k = 0; k < ids.length; k += 90) {
        const part = ids.slice(k, k + 90);
        const { results } = await db.prepare(`SELECT id, name, cur, wealth, frame, vip FROM players WHERE banned = 0 AND id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
        for (const r of results) info[r.id] = r;
      }
      const list = ids.filter(id => info[id]).map(id => ({ ...info[id], am: by[id].am, co: by[id].co.slice(0, 12), n: by[id].am.length + by[id].co.length }))
        .sort((a, b) => b.n - a.n || b.am.length - a.am.length || b.wealth - a.wealth);
      const meId = url.searchParams.get('me') || '';
      const mi = list.findIndex(p => p.id === meId);
      const all = {};
      for (const p of list.slice(0, 1000)) all[p.id] = p.n;
      return json({ players: list.slice(0, 50), total: list.length, me: mi >= 0 ? { rank: mi + 1, n: list[mi].n } : null, all });
    }
    if (path === 'ipo/list') {
      const { results } = await db.prepare(`SELECT i.id, i.owner, i.owner_name, i.name, i.s, i.base, i.sold, i.created, i.rum, i.inc,
        (SELECT h.player FROM ipo_hold h WHERE h.ipo = i.id ORDER BY h.qty DESC LIMIT 1) AS top,
        (SELECT h.qty FROM ipo_hold h WHERE h.ipo = i.id ORDER BY h.qty DESC LIMIT 1) AS top_q,
        (SELECT q.name FROM ipo_hold h JOIN players q ON q.id = h.player WHERE h.ipo = i.id ORDER BY h.qty DESC LIMIT 1) AS top_name,
        p.brd_n AS bn, p.brd_l AS bl, p.brd_c AS bc
        FROM ipos i JOIN players p ON p.id = i.owner AND p.banned = 0 ORDER BY i.created DESC LIMIT 60`).all();
      for (const r of results) { r.dps = ipoDps(r); delete r.inc; }
      return json({ list: results, shares: IPO_SHARES, ctl: IPO_CTL, now: Date.now() });
    }
    return null;
  }

  // earnings reports: whether a stock beat or missed is decided here with a secret, and told only once the report is out
  if (path === 'ern/signs' && method === 'POST') {
    const q = (Array.isArray(body.q) ? body.q : []).slice(0, 400);
    const now = Date.now(), out = {};
    let secret = await db.prepare("SELECT value FROM settings WHERE name = 'ern_secret'").first('value');
    if (!secret) {
      await db.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES ('ern_secret', ?1)").bind(uid() + uid()).run();
      secret = await db.prepare("SELECT value FROM settings WHERE name = 'ern_secret'").first('value');
    }
    for (const [id, n] of q) {
      const sid = String(id || '').slice(0, 12), k = Math.floor(Number(n));
      if (!/^[A-Za-z0-9_-]+$/.test(sid) || !Number.isFinite(k)) continue;
      const seed = [...sid].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 100000;
      if (now < (k * ERN_P + seed % ERN_P) * 20000) continue;       // not reported yet
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret + '|' + sid + '|' + k)));
      out[sid + ':' + k] = d[0] < 128 ? -1 : 1;
    }
    return json({ s: out });
  }

  const known = /^(ex|clan|league|auction|pauc|fund|to|ipo|amega|gem|ref|acct|chat|ev|fr|tt|adv|hold|promo|cc|ab|ny|nm)\//.test(path);
  if (!known) return null;
  const me = await player(body);
  if (!me) return json({ error: 'not_yours' }, 403);
  if (me.banned) return json({ error: 'banned' }, 403);

  /* ---- feature usage counts from the game (owner's dashboard) ---- */
  if (path === 'ev/log') {
    if (body.ev && typeof body.ev === 'object') await featAdd(db, me.id, body.ev);
    return json({ ok: true });
  }

  /* ---- sync & me ---- */
  if (path === 'ex/sync') {
    const coCap = Math.max(me.wealth, 1e4) * 2;
    const cos = (Array.isArray(body.cos) ? body.cos : []).slice(0, 40).map(readCo).filter(c => c && coInvested(c.s, c.L, c.E, c.B) * 0.7 <= coCap);
    const own = (Array.isArray(body.own) ? body.own : []).slice(0, 16).map(v => Math.floor(num(v, 0, 1e6)));
    const re = (Array.isArray(body.re) ? body.re : []).slice(0, 60).map(v => Math.floor(num(v, 0, 3)));
    const title = clean(String(body.title || ''), 16);
    const wv = {};
    if (body.wv && typeof body.wv === 'object') for (const m of MARKETS) { const v = num(body.wv[m], 0, coCap); if (v > 0) wv[m] = Math.round(v); }
    const mcur = await db.prepare('SELECT cur FROM players WHERE id = ?1').bind(me.id).first('cur');
    await db.prepare('UPDATE players SET intl = ?2, nmk = ?3 WHERE id = ?1').bind(me.id, JSON.stringify(wv), nmkOf(mcur, wv)).run();
    await lgRoll(db, me.id);
    const lgr = await db.prepare('SELECT lg_res FROM players WHERE id = ?1').bind(me.id).first('lg_res');
    const ws = num(body.ws, 0, Math.max(me.wealth * 50, 1e7));
    await db.prepare(`UPDATE players SET cos = ?2, city = ?3, title = ?4, lg_s = CASE WHEN ?5 = ?6 THEN MAX(lg_s, ?7) ELSE lg_s END WHERE id = ?1`)
      .bind(me.id, JSON.stringify(cos), JSON.stringify({ own, re }), title, Number(body.wk), cw, ws).run();
    return json({ ok: true, lgr: lgr ? 1 : 0 });
  }
  /* ---- chat ---- */
  if (path === 'chat/list' || path === 'chat/send') {
    const info = await db.prepare(`SELECT p.cur, p.title, CASE WHEN p.vip_until > ?2 THEN p.vip ELSE '' END AS vip, p.paid_gems, m.clan, c.tag,
      (SELECT 1 FROM accounts a WHERE a.player = p.id) AS acc FROM players p LEFT JOIN clan_members m ON m.player = p.id LEFT JOIN clans c ON c.id = m.clan WHERE p.id = ?1`).bind(me.id, now).first();
    const cont = CONTINENT[info.cur] || 'asia';
    const want = String(body.room || 'g');
    const vipRoom = ['gold', 'royal', 'diamond'].includes(info.vip);
    let room = want === 'g' ? 'g' : want === 'cont' ? 'k:' + cont : want === 'clan' ? (info.clan ? 'c:' + info.clan : '') : want === 'vip' ? (vipRoom ? 'v' : '') : '';
    if (want === 'dm') {
      const to = String(body.to || ''), [a, b] = frPair(me.id, to);
      const f = ID_RE.test(to) ? await db.prepare("SELECT 1 AS x FROM friends WHERE a = ?1 AND b = ?2 AND st = 'f'").bind(a, b).first('x') : null;
      if (!f) return json({ error: 'not_friend' }, 403);
      room = dmRoom(me.id, to);
    }
    if (!room) return json({ error: want === 'clan' ? 'no_clan' : want === 'vip' ? 'no_vip' : 'bad_input' }, 400);
    if (path === 'chat/send') {
      if (!info.acc) return json({ error: 'no_account' }, 403);
      // the owner can switch chat off for everyone, or mute one player for a while (admin panel)
      if ((await liveGet(db)).chatOff) return json({ error: 'chat_off' }, 403);
      const mu = await db.prepare('SELECT mute_until FROM players WHERE id = ?1').bind(me.id).first('mute_until').catch(() => 0);
      if (mu > now) return json({ error: 'muted', until: mu }, 403);
      const raw = clean(String(body.msg || ''), CHAT_LEN);
      let msg = chatFilter(raw);
      if (!msg.trim()) return json({ error: 'bad_input' }, 400);
      const last = await db.prepare('SELECT created, msg FROM chat WHERE player = ?1 ORDER BY created DESC LIMIT 1').bind(me.id).first();
      if (last && now - last.created < CHAT_GAP) return json({ error: 'slow' }, 429);
      if (last && last.msg === msg && now - last.created < 60000) return json({ error: 'slow' }, 429);
      // the chat guard holds insults, scams and outside contacts for the owner to look at (src/ai.js)
      let g = null;
      try { g = await chatGuard(env, db, me, room, { tag: info.tag, title: info.title, vip: info.vip, lvl: vipLevel(info.paid_gems || 0) }, raw); } catch { g = null; }
      if (g) return json({ ok: true, held: g.held, muted: g.muted || 0, room: want, cont, list: [] });
      await db.prepare('INSERT INTO chat (room, player, name, tag, title, vip, msg, created, lvl) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
        .bind(room, me.id, me.name, info.tag || '', info.title || '', info.vip || '', msg, now, vipLevel(info.paid_gems || 0)).run();
      if (Math.random() < 0.05) await db.prepare('DELETE FROM chat WHERE created < ?1').bind(now - CHAT_KEEP).run();
    }
    const since = Math.max(0, Math.floor(Number(body.since) || 0));
    const { results } = await db.prepare(`SELECT ch.id, ch.player, ch.name, ch.tag, ch.title, ch.vip, ch.lvl, ch.msg, ch.created FROM chat ch JOIN players p ON p.id = ch.player AND p.banned = 0
      WHERE ch.room = ?1 AND ch.id > ?2 AND ch.created > ?3 ORDER BY ch.id DESC LIMIT ${CHAT_PAGE}`).bind(room, since, now - CHAT_KEEP).all();
    return json({ ok: true, room: want, cont, list: results.reverse() });
  }

  /* ---- friends ---- */
  if (path === 'fr/list') {
    const { results } = await db.prepare(`SELECT f.st, f.by, p.id, p.name, p.wealth, p.cur, p.updated FROM friends f
      JOIN players p ON p.id = CASE WHEN f.a = ?1 THEN f.b ELSE f.a END AND p.banned = 0
      WHERE f.a = ?1 OR f.b = ?1 ORDER BY p.updated DESC LIMIT ${FR_MAX + 50}`).bind(me.id).all();
    // the newest private message each friend sent me, so the game can mark unread chats
    const { results: dm } = await db.prepare(`SELECT room, MAX(id) AS id FROM chat WHERE (room LIKE ?1 OR room LIKE ?2) AND player != ?3 AND created > ?4 GROUP BY room`)
      .bind('d:' + me.id + ':%', 'd:%:' + me.id, me.id, now - CHAT_KEEP).all();
    const last = {};
    for (const r of dm) last[r.room] = r.id;
    const row = r => ({ id: r.id, name: r.name, wealth: r.wealth, cur: r.cur, on: now - r.updated < FR_ON, seen: r.updated });
    return json({ ok: true, max: FR_MAX,
      friends: results.filter(r => r.st === 'f').map(r => ({ ...row(r), dm: last[dmRoom(me.id, r.id)] || 0 })),
      inc: results.filter(r => r.st === 'p' && r.by !== me.id).map(row),
      out: results.filter(r => r.st === 'p' && r.by === me.id).map(row) });
  }
  if (path === 'fr/add' || path === 'fr/accept' || path === 'fr/del') {
    const to = String(body.to || '');
    if (!ID_RE.test(to) || to === me.id) return json({ error: 'bad_input' }, 400);
    const [a, b] = frPair(me.id, to);
    const cur = await db.prepare('SELECT st, by FROM friends WHERE a = ?1 AND b = ?2').bind(a, b).first();
    if (path === 'fr/del') {
      await db.prepare('DELETE FROM friends WHERE a = ?1 AND b = ?2').bind(a, b).run();
      return json({ ok: true });
    }
    if (!(await hasAccount(db, me.id))) return json({ error: 'no_account' }, 403);
    if (cur && cur.st === 'f') return json({ ok: true, st: 'f' });
    if (path === 'fr/accept' || (cur && cur.st === 'p' && cur.by === to)) {
      if (!cur || cur.by !== to) return json({ error: 'not_found' }, 404);
      const n = await db.prepare("SELECT COUNT(*) AS n FROM friends WHERE (a = ?1 OR b = ?1) AND st = 'f'").bind(me.id).first('n');
      if (n >= FR_MAX) return json({ error: 'fr_full' }, 409);
      await db.prepare("UPDATE friends SET st = 'f', created = ?3 WHERE a = ?1 AND b = ?2").bind(a, b, now).run();
      await pushEvent(db, to, 'fra', { n: me.name });
      return json({ ok: true, st: 'f' });
    }
    if (cur) return json({ ok: true, st: 'p' });
    const t = await db.prepare('SELECT banned FROM players WHERE id = ?1').bind(to).first();
    if (!t || t.banned) return json({ error: 'not_found' }, 404);
    const c = await db.prepare(`SELECT COUNT(*) AS n, SUM(CASE WHEN st = 'p' AND by = ?1 AND created > ?2 THEN 1 ELSE 0 END) AS d FROM friends WHERE a = ?1 OR b = ?1`)
      .bind(me.id, now - DAY).first();
    if ((c.n || 0) >= FR_MAX + 50) return json({ error: 'fr_full' }, 409);
    if ((c.d || 0) >= FR_REQ_DAY) return json({ error: 'limit' }, 429);
    await db.prepare("INSERT OR IGNORE INTO friends (a, b, st, by, created) VALUES (?1, ?2, 'p', ?3, ?4)").bind(a, b, me.id, now).run();
    await pushEvent(db, to, 'frq', { n: me.name });
    return json({ ok: true, st: 'p' });
  }

  /* ---- chat translation (Arabic <-> English), each message translated once per language and kept ---- */
  if (path === 'chat/tr') {
    const to = body.to === 'en' ? 'en' : 'ar';
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(v => Math.floor(Number(v) || 0)).filter(v => v > 0).slice(0, TR_MAX);
    if (!ids.length) return json({ ok: true, tr: {} });
    await trSetup(db);
    const qs = ids.map((_, i) => '?' + (i + 2)).join(',');
    const { results: have } = await db.prepare(`SELECT id, txt FROM chat_tr WHERE lang = ?1 AND id IN (${qs})`).bind(to, ...ids).all();
    const tr = {};
    for (const r of have) tr[r.id] = r.txt;
    const need = ids.filter(id => tr[id] == null);
    if (need.length) {
      const { results: msgs } = await db.prepare(`SELECT id, msg FROM chat WHERE id IN (${need.map((_, i) => '?' + (i + 1)).join(',')})`).bind(...need).all();
      const ai = env && env.AI, fake = env && env.TR_FAKE === '1';
      for (const m of msgs) {
        const from = trLang(m.msg);
        if (!from || from === to) { tr[m.id] = ''; continue; }   // already in the reader's language, or nothing to translate
        if (!ai && !fake) return json({ error: 'no_translator', tr }, 503);
        if (!(await trBudget(db, now))) return json({ error: 'busy', tr }, 429);
        let txt = '';
        try {
          if (fake) txt = '[' + to + '] ' + m.msg;
          else {
            const run = async (a, b) => String(((await ai.run('@cf/meta/m2m100-1.2b', { text: m.msg, source_lang: a, target_lang: b })) || {}).translated_text || '');
            txt = await run(from, to);
            if (!txt.trim()) txt = await run(TR_NAME[from], TR_NAME[to]);   // some model versions want language names
          }
        } catch { txt = ''; }
        txt = chatFilter(clean(txt, CHAT_LEN * 2));
        if (!txt.trim()) continue;                         // failed: try again next time
        tr[m.id] = txt;
        await db.prepare('INSERT OR REPLACE INTO chat_tr (id, lang, txt, created) VALUES (?1, ?2, ?3, ?4)').bind(m.id, to, txt, now).run();
      }
      if (Math.random() < 0.02) await db.prepare('DELETE FROM chat_tr WHERE created < ?1').bind(now - CHAT_KEEP).run();
    }
    return json({ ok: true, tr });
  }

  /* ---- invite a friend: both get gems once the friend reaches REF_AT ---- */
  if (path === 'ref/set') {
    const code = String(body.code || '').toLowerCase();
    if (!/^[0-9a-f]{8}$/.test(code)) return json({ error: 'bad_input' }, 400);
    if (refCode(me.id) === code) return json({ error: 'self' }, 400);
    const row = await db.prepare('SELECT p.created, (SELECT 1 FROM accounts a WHERE a.player = p.id) AS acc FROM players p WHERE p.id = ?1').bind(me.id).first();
    if (!row || !row.acc) return json({ error: 'no_account' }, 403);
    if (now - row.created > REF_WINDOW) return json({ error: 'too_late' }, 409);
    if (await db.prepare('SELECT 1 AS a FROM refs WHERE invitee = ?1').bind(me.id).first('a')) return json({ error: 'already' }, 409);
    const { results } = await db.prepare("SELECT id FROM players WHERE banned = 0 AND substr(replace(id, '-', ''), 1, 8) = ?1 LIMIT 2").bind(code).all();
    if (results.length !== 1) return json({ error: 'not_found' }, 404);
    const inviter = results[0].id;
    if (await db.prepare('SELECT 1 AS a FROM refs WHERE invitee = ?1 AND inviter = ?2').bind(inviter, me.id).first('a')) return json({ error: 'self' }, 400);
    const n = await db.prepare('SELECT COUNT(*) AS n FROM refs WHERE inviter = ?1').bind(inviter).first('n');
    if (n >= REF_MAX) return json({ error: 'limit' }, 429);
    const ins = await db.prepare('INSERT OR IGNORE INTO refs (invitee, inviter, created) VALUES (?1, ?2, ?3)').bind(me.id, inviter, now).run();
    if (ins.meta.changes) {
      await pushEvent(db, inviter, 'refj', { n: me.name });
      await featAdd(db, inviter, { ref_join: 1 });
    }
    return json({ ok: true });
  }
  if (path === 'adv/ask' || path === 'adv/state') return advRoute(env, db, me, path, body, json);
  if (path === 'hold/ask' || path === 'hold/state' || path === 'hold/decide') return holdRoute(env, db, me, path, body, json);
  if (path === 'ref/slug') return slugSet(db, me, body.slug, json);
  if (path === 'promo/use') return promoUse(db, me, body, json);
  if (path === 'ab/join') return abJoin(db, me, body, json);
  if (path.startsWith('ny/')) return nyRoute(db, me, path, json);
  if (path.startsWith('nm/')) return nameRoute(db, me, path, body, json, gemLog);
  if (path === 'cc/state') return json({ ok: true, ...(await ccState(db, me)) });
  if (path === 'ref/contest') return json({ ok: true, ...(await rcState(db, me)) });
  if (path === 'ref/state' || path === 'ref/claim') {
    const { results } = await db.prepare(`SELECT r.invitee, r.paid_r, r.paid_r2, p.name, p.wealth, p.banned FROM refs r JOIN players p ON p.id = r.invitee
      WHERE r.inviter = ?1 ORDER BY r.created DESC LIMIT ${REF_MAX}`).bind(me.id).all();
    const mine = await db.prepare(`SELECT r.inviter, r.paid_i, r.paid_i2, p.name FROM refs r JOIN players p ON p.id = r.inviter WHERE r.invitee = ?1`).bind(me.id).first();
    const ready = results.filter(r => !r.paid_r && !r.banned && r.wealth >= REF_AT);
    const ready2 = results.filter(r => !r.paid_r2 && !r.banned && r.wealth >= REF_AT2);
    const meReady = !!(mine && !mine.paid_i && me.wealth >= REF_AT);
    const meReady2 = !!(mine && !mine.paid_i2 && me.wealth >= REF_AT2);
    const qual = results.filter(r => !r.banned && r.wealth >= REF_AT).length;
    const { results: tPaid } = await db.prepare("SELECT key FROM claims WHERE player = ?1 AND key LIKE 'reft%'").bind(me.id).all();
    const tiers = REF_TIERS.map(([n, g]) => ({ n, g, paid: tPaid.some(t => t.key === 'reft' + n), ok: qual >= n }));
    const tReady = tiers.filter(t => t.ok && !t.paid);
    const readyGems = ready.length * REF_GEMS + ready2.length * REF_GEMS2 + (meReady ? REF_GEMS : 0) + (meReady2 ? REF_GEMS2I : 0) + tReady.reduce((a, t) => a + t.g, 0);
    if (path === 'ref/claim') {
      let gems = 0;
      for (const r of ready) {
        const u = await db.prepare('UPDATE refs SET paid_r = 1 WHERE invitee = ?1 AND inviter = ?2 AND paid_r = 0').bind(r.invitee, me.id).run();
        if (u.meta.changes) gems += REF_GEMS;
      }
      for (const r of ready2) {
        const u = await db.prepare('UPDATE refs SET paid_r2 = 1 WHERE invitee = ?1 AND inviter = ?2 AND paid_r2 = 0').bind(r.invitee, me.id).run();
        if (u.meta.changes) gems += REF_GEMS2;
      }
      if (meReady) {
        const u = await db.prepare('UPDATE refs SET paid_i = 1 WHERE invitee = ?1 AND paid_i = 0').bind(me.id).run();
        if (u.meta.changes) gems += REF_GEMS;
      }
      if (meReady2) {
        const u = await db.prepare('UPDATE refs SET paid_i2 = 1 WHERE invitee = ?1 AND paid_i2 = 0').bind(me.id).run();
        if (u.meta.changes) gems += REF_GEMS2I;
      }
      for (const t of tReady) {
        const u = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(me.id, 'reft' + t.n, now).run();
        if (u.meta.changes) gems += t.g;
      }
      if (!gems) return json({ error: 'nothing' }, 409);
      await featAdd(db, me.id, { ref_claim: 1 });
      await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, gems), gemLog(db, me.id, gems, 'referral')]);
      const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
      return json({ ok: true, got: gems, gems: g });
    }
    return json({ code: refCode(me.id), slug: await slugMine(db, me).catch(() => ''), gems: REF_GEMS, at: REF_AT, max: REF_MAX, gems2: REF_GEMS2, gems2i: REF_GEMS2I, at2: REF_AT2,
      list: results.map(r => ({ name: r.name, done: r.wealth >= REF_AT, paid: !!r.paid_r, done2: r.wealth >= REF_AT2, paid2: !!r.paid_r2 })),
      ready: ready.length + ready2.length + (meReady ? 1 : 0) + (meReady2 ? 1 : 0) + tReady.length, readyGems, qual, tiers,
      inviter: mine ? { name: mine.name, paid: !!mine.paid_i, ready: meReady || meReady2, paid2: !!mine.paid_i2 } : null });
  }

  /* ---- delete my account and everything tied to it ---- */
  if (path === 'acct/delete') {
    if (body.confirm !== 'DELETE') return json({ error: 'bad_input' }, 400);
    const own = await db.prepare('SELECT id FROM clans WHERE owner = ?1').bind(me.id).first();
    if (own) {
      const next = await db.prepare('SELECT player FROM clan_members WHERE clan = ?1 AND player != ?2 ORDER BY joined LIMIT 1').bind(own.id, me.id).first('player');
      if (next) await db.prepare('UPDATE clans SET owner = ?2 WHERE id = ?1').bind(own.id, next).run();
      else await db.prepare('DELETE FROM clans WHERE id = ?1').bind(own.id).run();
    }
    const by = sql => db.prepare(sql).bind(me.id);
    await db.batch([
      by('DELETE FROM clan_members WHERE player = ?1'), by('DELETE FROM accounts WHERE player = ?1'), by('DELETE FROM sessions WHERE player = ?1'),
      by('DELETE FROM saves WHERE player = ?1'), by('DELETE FROM daily WHERE player = ?1'), by('DELETE FROM inbox WHERE player = ?1'),
      by('DELETE FROM social WHERE player = ?1 OR actor = ?1'), by('DELETE FROM claims WHERE player = ?1'), by('DELETE FROM ipo_hold WHERE player = ?1'), by('DELETE FROM amega_hold WHERE player = ?1'), by('DELETE FROM fund_hold WHERE player = ?1'), by('DELETE FROM funds WHERE owner = ?1'),
      by('DELETE FROM refs WHERE invitee = ?1 OR inviter = ?1'), by('DELETE FROM mentees WHERE mentee = ?1 OR mentor = ?1'), by('DELETE FROM quiz WHERE player = ?1'), by('DELETE FROM cal_rem WHERE player = ?1'), by('DELETE FROM cboss_h WHERE player = ?1'), by('DELETE FROM alb_s WHERE player = ?1'), by('DELETE FROM onl WHERE player = ?1'), by('DELETE FROM alb_tr WHERE a = ?1 OR b = ?1'), by('DELETE FROM prd WHERE player = ?1'), by('DELETE FROM charity WHERE player = ?1'), by('DELETE FROM myr_v WHERE player = ?1'), by('DELETE FROM spn WHERE player = ?1'), by('DELETE FROM duel WHERE a = ?1 OR b = ?1'), by('DELETE FROM frn WHERE owner = ?1 OR host = ?1'), by('DELETE FROM glb_p WHERE player = ?1'), by('DELETE FROM friends WHERE a = ?1 OR b = ?1'), by('DELETE FROM chat WHERE player = ?1'), by('DELETE FROM ipos WHERE owner = ?1'),
      by("UPDATE listings SET status = 'cancelled' WHERE seller = ?1 AND status = 'open'"),
      by('DELETE FROM players WHERE id = ?1'),
    ]);
    return json({ ok: true });
  }

  if (path === 'ex/me') {
    const p = await db.prepare('SELECT gems, skins, skin FROM players WHERE id = ?1').bind(me.id).first();
    const m = monthOf(now);
    const { results } = await db.prepare("SELECT key FROM claims WHERE player = ?1 AND (key LIKE 'ach:%' OR key LIKE ?2 OR key LIKE ?3)")
      .bind(me.id, 'pass:' + m + ':%', 'chal:' + dayOf(now) + ':%').all();
    const keys = results.map(r => r.key);
    return json({ gems: p.gems, skins: JSON.parse(p.skins || '[]'), skin: JSON.parse(p.skin || '{}'), month: m, deal: weekDeal(now),
      premium: keys.includes('pass:' + m + ':buy'), claims: keys, passMax: passMax(now), chalLeft: CHAL_PER_DAY - keys.filter(k => k.startsWith('chal:')).length });
  }

  /* ---- gems: achievements, challenges, battle pass, skins ---- */
  if (path === 'gem/claim') {
    const kind = body.kind;
    let key, gems = 0, skin = '';
    if (kind === 'ach') { if (!ACH[body.key]) return json({ error: 'bad_input' }, 400); key = 'ach:' + body.key; gems = ACH[body.key]; }
    else if (kind === 'chal') {
      const d = dayOf(now);
      const n = await db.prepare('SELECT COUNT(*) AS n FROM claims WHERE player = ?1 AND key LIKE ?2').bind(me.id, 'chal:' + d + ':%').first('n');
      if (n >= CHAL_PER_DAY) return json({ error: 'limit' }, 429);
      key = 'chal:' + d + ':' + n; gems = 1;
    } else if (kind === 'pass') {
      const lvl = Number(body.lvl), m = monthOf(now), prem = body.track === 'p';
      if (!Number.isInteger(lvl) || lvl < 1 || lvl > 30) return json({ error: 'bad_input' }, 400);
      if (lvl > passMax(now)) return json({ error: 'too_early' }, 409);
      if (prem && !(await db.prepare('SELECT 1 AS a FROM claims WHERE player = ?1 AND key = ?2').bind(me.id, 'pass:' + m + ':buy').first('a'))) return json({ error: 'no_pass' }, 403);
      key = 'pass:' + m + ':' + lvl + (prem ? 'p' : 'f');
      gems = (prem ? PASS_PREM : PASS_FREE)[lvl] || 0;
      if (prem) skin = PASS_SKINS[lvl] || '';
    } else return json({ error: 'bad_input' }, 400);
    const r = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(me.id, key, now).run();
    if (!r.meta.changes) return json({ error: 'claimed' }, 409);
    const st = [];
    if (gems) st.push(db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, gems), gemLog(db, me.id, gems, key));
    if (skin) st.push(db.prepare(`UPDATE players SET skins = json_insert(skins, '$[#]', ?2) WHERE id = ?1 AND NOT EXISTS
      (SELECT 1 FROM json_each(players.skins) WHERE value = ?2)`).bind(me.id, skin));
    if (st.length) await db.batch(st);
    const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, got: gems, skin, gems: g });
  }
  if (path === 'gem/buy') {
    let cost, key, skin = '', min = 0;
    // tap power: prices from the admin panel; the free try once per player, the half-price offer once a day
    if (body.kind === 'tap' && Object.hasOwn(TAP_ITEMS, body.key)) {
      const k = body.key; min = TAP_ITEMS[k][1]; cost = k === 'trial' || k === 'vip' ? 0 : (await tapPrices(db))[k];
      // VIP: 30 free minutes a day while the membership is on
      if (k === 'vip' && !(await db.prepare("SELECT 1 AS a FROM players WHERE id = ?1 AND vip != '' AND vip_until > ?2").bind(me.id, now).first('a'))) return json({ error: 'no_vip' }, 403);
      key = k === 'trial' ? 'taptrial' : k === 'vip' ? 'tapvip:' + dayOf(now) : k === 'off' ? 'tapoff:' + dayOf(now) : 'tap:' + k + ':' + now;
    }
    else if (body.kind === 'pass') { cost = PASS_GEMS; key = 'pass:' + monthOf(now) + ':buy'; }
    else if (body.kind === 'skin' && SKINS[body.key]) { cost = SKINS[body.key]; skin = body.key; key = 'skin:' + skin; }
    else if (body.kind === 'perk' && PERKS[body.key]) { cost = dealCost(body.key, PERKS[body.key], now); skin = body.key; key = 'perk:' + skin; }
    else if (body.kind === 'decor' && DECOR[body.key]) { cost = dealCost(body.key, DECOR[body.key], now); skin = body.key; key = 'decor:' + skin; }
    else if (body.kind === 'coname') { cost = CONAME_GEMS; key = 'coname:' + now; }
    else if (body.kind === 'hrgm') { cost = 25; key = 'hrgm:' + now; }
    else if (body.kind === 'mgr' && typeof body.key === 'string' && /^[a-z]+:[123]$/.test(body.key) && Object.hasOwn(MGR_GEMS, body.key.split(':')[0])) {
      const [k, l] = body.key.split(':'); cost = MGR_GEMS[k][+l - 1]; key = 'mgr:' + k + ':' + l;
    }
    else return json({ error: 'bad_input' }, 400);
    const have = await db.prepare('SELECT 1 AS a FROM claims WHERE player = ?1 AND key = ?2').bind(me.id, key).first('a');
    // a manager level paid with gems once is never charged again (a phone wiped or a second device just gets it back)
    if (have && body.kind === 'mgr') return json({ ok: true, already: true, gems: await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems') });
    if (have) return json({ error: 'claimed' }, 409);
    const r = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(me.id, cost).run();
    if (!r.meta.changes) return json({ error: 'no_gems' }, 402);
    const st = [db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(me.id, key, now)];
    if (cost) st.push(gemLog(db, me.id, -cost, key));
    // the auto-tapper's end is kept here too, so the cron can tell the player when it runs out
    if (body.kind === 'tap' && TAP_AUTO.includes(body.key)) st.push(db.prepare('UPDATE players SET atap_u = MAX(atap_u, ?2) + ?3 WHERE id = ?1').bind(me.id, now, min * 60000));
    if (skin) st.push(db.prepare(`UPDATE players SET skins = json_insert(skins, '$[#]', ?2) WHERE id = ?1 AND NOT EXISTS
      (SELECT 1 FROM json_each(players.skins) WHERE value = ?2)`).bind(me.id, skin));
    await db.batch(st);
    const g = await db.prepare('SELECT gems, skins, atap_u FROM players WHERE id = ?1').bind(me.id).first();
    return json({ ok: true, gems: g.gems, skins: JSON.parse(g.skins || '[]'), min, until: g.atap_u || 0 });
  }
  // skip a wait with gems: the game says what and how many minutes are left (it only shortens its own timer)
  if (path === 'gem/gift') {
    const to = String(body.to || ''), k = String(body.key || '');
    if (!ID_RE.test(to) || to === me.id || !Object.hasOwn(DECOR, k)) return json({ error: 'bad_input' }, 400);
    const [a, b] = frPair(me.id, to);
    if (!(await db.prepare("SELECT 1 AS x FROM friends WHERE a = ?1 AND b = ?2 AND st = 'f'").bind(a, b).first('x'))) return json({ error: 'not_friend' }, 403);
    const t = await db.prepare('SELECT skins FROM players WHERE id = ?1 AND banned = 0').bind(to).first();
    if (!t) return json({ error: 'not_found' }, 404);
    if (JSON.parse(t.skins || '[]').includes(k)) return json({ error: 'has_it' }, 409);
    const cost = dealCost(k, DECOR[k], now);
    const pay = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(me.id, cost).run();
    if (!pay.meta.changes) return json({ error: 'no_gems' }, 402);
    const add = await db.prepare(`UPDATE players SET skins = json_insert(skins, '$[#]', ?2) WHERE id = ?1 AND NOT EXISTS
      (SELECT 1 FROM json_each(players.skins) WHERE value = ?2)`).bind(to, k).run();
    if (!add.meta.changes) { await db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, cost).run(); return json({ error: 'has_it' }, 409); }
    await db.batch([gemLog(db, me.id, -cost, 'decor gift ' + k),
      db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(to, 'decor:' + k, now),
      deliver(db, to, 'decorg', { k, from: me.name, fid: me.id })]);
    await pushEvent(db, to, 'decg', { n: me.name });
    const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, cost, gems: g });
  }
  if (path === 'gem/skip') {
    const what = String(body.what || '');
    if (!SKIP[what] && !SKIP_FIX[what]) return json({ error: 'bad_input' }, 400);
    const min = Number(body.min) || 0, cost = skipCost(what, min);
    const r = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(me.id, cost).run();
    if (!r.meta.changes) return json({ error: 'no_gems', cost }, 402);
    await gemLog(db, me.id, -cost, 'skip:' + what).run();
    const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, cost, gems: g });
  }
  // cash for gems (gx1): hours of income bought with gems. The device says how much cash that is (its economy runs there);
  // the server caps it by the player's wealth, counts it as a grant (anti-cheat) and lifts every growth-contest start by the same
  // amount, so gem cash never moves a player up a growth board.
  if (path === 'gem/cash' || path === 'gem/cashq') {
    const p = await db.prepare('SELECT wealth, nw FROM players WHERE id = ?1').bind(me.id).first();
    const unit = Math.max(GX_FLOOR, (p && p.wealth) || 0, (p && p.nw) || 0) / 6, d0 = dayOf(now) * DAY - 4 * 3600000;
    const n = await db.prepare("SELECT COUNT(*) AS n FROM gemlog WHERE player = ?1 AND reason LIKE 'cash:%' AND created >= ?2").bind(me.id, d0).first('n');
    if (path === 'gem/cashq') return json({ ok: true, unit, left: Math.max(0, GX_DAY - n), max: GX_DAY, prices: await gxPrices(db) });
    const GX = await gxPrices(db), h = Number(body.h), cost = GX[h];
    if (!cost) return json({ error: 'bad_input' }, 400);
    const v = Math.min(Math.max(0, Number(body.v) || 0), unit * h);
    if (!(v > 0)) return json({ error: 'bad_input' }, 400);
    if (n >= GX_DAY) return json({ error: 'limit', max: GX_DAY }, 429);
    const r = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(me.id, cost).run();
    if (!r.meta.changes) return json({ error: 'no_gems', cost }, 402);
    await db.batch([gemLog(db, me.id, -cost, 'cash:' + h), grant(db, me.id, v),
      db.prepare('UPDATE players SET gw_base = CASE WHEN gw_base > 0 THEN gw_base + ?2 ELSE gw_base END, gd_base = CASE WHEN gd_base > 0 THEN gd_base + ?2 ELSE gd_base END WHERE id = ?1').bind(me.id, v)]);
    for (const q of ["UPDATE duel SET a0 = a0 + ?2 WHERE a = ?1 AND st = 'a'", "UPDATE duel SET b0 = b0 + ?2 WHERE b = ?1 AND st = 'a'", 'UPDATE ny SET base = base + ?2 WHERE player = ?1']) {
      try { await db.prepare(q).bind(me.id, v).run(); } catch { /* table not made yet */ }
    }
    const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, cost, v, gems: g, left: GX_DAY - n - 1 });
  }
  if (path === 'tt/top') return json({ ok: true, ...(await ttTop(db, me.id, now)) });
  if (path === 'gem/wear') {
    const p = await db.prepare('SELECT skins FROM players WHERE id = ?1').bind(me.id).first();
    const own = JSON.parse(p.skins || '[]');
    const card = own.includes(body.card) && String(body.card).startsWith('card_') ? body.card : '';
    const coin = own.includes(body.coin) && String(body.coin).startsWith('coin_') ? body.coin : '';
    await db.prepare('UPDATE players SET skin = ?2 WHERE id = ?1').bind(me.id, JSON.stringify({ card, coin })).run();
    return json({ ok: true, skin: { card, coin } });
  }

  /* ---- leagues ---- */
  if (path === 'league/state') {
    await lgRoll(db, me.id);
    const p = await db.prepare('SELECT lg, lg_s, lg_res FROM players WHERE id = ?1').bind(me.id).first();
    const { results } = await db.prepare(`SELECT id, name, lg_s AS score, title FROM players WHERE banned = 0 AND lg = ?1 AND lg_w = ?2 AND lg_s > 0
      ORDER BY lg_s DESC LIMIT 30`).bind(p.lg, cw).all();
    const above = await db.prepare('SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND lg = ?1 AND lg_w = ?2 AND lg_s > ?3').bind(p.lg, cw, p.lg_s).first('n');
    const n = await db.prepare('SELECT COUNT(*) AS n FROM players WHERE banned = 0 AND lg = ?1 AND lg_w = ?2 AND lg_s > 0').bind(p.lg, cw).first('n');
    let res = null; try { res = p.lg_res ? JSON.parse(p.lg_res) : null; } catch { /* none */ }
    // hand the result out once: two requests at the same moment can't both collect the chest's cash
    if (res && !(await db.prepare("UPDATE players SET lg_res = '' WHERE id = ?1 AND lg_res = ?2").bind(me.id, p.lg_res).run()).meta.changes) res = null;
    return json({ lg: p.lg, score: p.lg_s, rank: p.lg_s > 0 ? above + 1 : 0, n, list: results, ends: (cw + 1) * WEEK + 4 * DAY, res, up: LG_UP, prizes: lgTable(p.lg), mine: lgPrize(p.lg, p.lg_s > 0 ? above + 1 : 0, n), chestN: LG_CHEST_N });
  }

  /* ---- project-rights auction ---- */
  if (path === 'pauc/bid') {
    if (!(await hasAccount(db, me.id))) return json({ error: 'no_account' }, 403);
    await settlePauc(db);
    const a = await paucNow(db);
    const amount = Math.floor(Number(body.amount));
    const min = Math.ceil(Math.max(PAUC_MIN, a.top * PAUC_STEP));
    if (!(amount >= min)) return json({ error: 'low_bid', min }, 409);
    if (amount > Math.max(me.wealth, 0)) return json({ error: 'too_poor' }, 422);
    const r = await db.prepare('UPDATE pauc SET top = ?2, top_player = ?3, top_name = ?4, bids = bids + 1 WHERE week = ?1 AND top = ?5')
      .bind(a.week, amount, me.id, me.name, a.top).run();
    if (!r.meta.changes) return json({ error: 'outbid' }, 409);
    await db.prepare('INSERT OR IGNORE INTO pauc_bid (week, player) VALUES (?1, ?2)').bind(a.week, me.id).run();
    if (a.top_player) {
      await db.batch([deliver(db, a.top_player, 'refund', { amount: a.top, why: 'outbid', by: me.name }), grant(db, a.top_player, a.top)]);
      if (a.top_player !== me.id) await pushEvent(db, a.top_player, 'outbid', { p: a.item, by: me.name });
    }
    return json({ ok: true, top: amount });
  }

  /* ---- investment funds ---- */
  if (path === 'fund/mine') {
    const own = await db.prepare('SELECT id, name FROM funds WHERE owner = ?1').bind(me.id).first();
    const { results } = await db.prepare(`SELECT h.fund, h.amt, h.w_in, CASE WHEN h.v2 = 1 AND p.nw > 0 THEN p.nw ELSE p.wealth END AS wealth FROM fund_hold h JOIN funds f ON f.id = h.fund JOIN players p ON p.id = f.owner WHERE h.player = ?1`).bind(me.id).all();
    return json({ own, hold: results.map(h => ({ fund: h.fund, amt: h.amt, value: h.amt * fundMult(h.wealth, h.w_in) })) });
  }
  if (path === 'fund/create') {
    if (!(await hasAccount(db, me.id))) return json({ error: 'no_account' }, 403);
    if (me.wealth < FUND_MIN_W) return json({ error: 'too_poor', need: FUND_MIN_W }, 422);
    const name = String(body.name || '').replace(/[<>]/g, '').trim().slice(0, 24);
    if (name.length < 2) return json({ error: 'bad_input' }, 400);
    const r = await db.prepare('INSERT OR IGNORE INTO funds (id, owner, owner_name, name, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(uid(), me.id, me.name, name, now).run();
    if (!r.meta.changes) return json({ error: 'too_many' }, 409);
    return json({ ok: true });
  }
  if (path === 'fund/inv') {
    const f = await db.prepare('SELECT f.id, f.owner, f.name, CASE WHEN p.nw > 0 THEN p.nw ELSE p.wealth END AS wealth, p.wealth AS best FROM funds f JOIN players p ON p.id = f.owner WHERE f.id = ?1').bind(String(body.fund || '')).first();
    if (!f) return json({ error: 'gone' }, 409);
    if (f.owner === me.id) return json({ error: 'own' }, 400);
    const amount = Number(body.amount) || 0;
    if (!(amount >= FUND_MIN)) return json({ error: 'low_bid', min: FUND_MIN }, 409);
    if (amount > Math.max(me.wealth, 1e4)) return json({ error: 'too_poor' }, 422);
    const h = await db.prepare('SELECT amt, w_in, v2 FROM fund_hold WHERE player = ?1 AND fund = ?2').bind(me.id, f.id).first();
    const cur = h ? h.amt * fundMult(h.v2 ? f.wealth : f.best, h.w_in) : 0;   // fold what is there at today's value into one position
    await db.prepare(`INSERT INTO fund_hold (player, fund, amt, w_in, v2) VALUES (?1, ?2, ?3, ?4, 1) ON CONFLICT (player, fund) DO UPDATE SET amt = ?3, w_in = ?4, v2 = 1`)
      .bind(me.id, f.id, cur + amount, f.wealth).run();
    return json({ ok: true, amt: cur + amount });
  }
  if (path === 'fund/out') {
    const h = await db.prepare(`SELECT h.amt, h.w_in, f.id, f.owner, f.name, CASE WHEN h.v2 = 1 AND p.nw > 0 THEN p.nw ELSE p.wealth END AS wealth FROM fund_hold h JOIN funds f ON f.id = h.fund JOIN players p ON p.id = f.owner
      WHERE h.player = ?1 AND h.fund = ?2`).bind(me.id, String(body.fund || '')).first();
    if (!h) return json({ error: 'no_shares' }, 409);
    const r = await db.prepare('DELETE FROM fund_hold WHERE player = ?1 AND fund = ?2').bind(me.id, h.id).run();
    if (!r.meta.changes) return json({ error: 'gone' }, 409);
    const value = h.amt * fundMult(h.wealth, h.w_in), fee = Math.max(0, value - h.amt) * FUND_FEE;
    if (fee > 0) await db.batch([deliver(db, h.owner, 'fundfee', { amount: fee, from: me.name, n: h.name }), grant(db, h.owner, fee)]);
    return json({ ok: true, value: value - fee, fee });
  }

  /* ---- auction ---- */
  if (path === 'auction/bid') {
    await settleAuctions(db);
    const a = await auctionNow(db);
    const amount = Math.floor(Number(body.amount));
    const min = Math.ceil(Math.max(AUCTION_MIN, a.top * AUCTION_STEP));
    if (!(amount >= min)) return json({ error: 'low_bid', min }, 409);
    if (amount > Math.max(me.wealth, 0)) return json({ error: 'too_poor' }, 422);
    const r = await db.prepare(`UPDATE auctions SET top = ?2, top_player = ?3, top_name = ?4, bids = bids + 1 WHERE week = ?1 AND top = ?5`)
      .bind(a.week, amount, me.id, me.name, a.top).run();
    if (!r.meta.changes) return json({ error: 'outbid' }, 409);
    if (a.top_player) await db.batch([deliver(db, a.top_player, 'refund', { amount: a.top, why: 'outbid', by: me.name }), grant(db, a.top_player, a.top)]);
    return json({ ok: true, top: amount });
  }

  /* ---- takeovers ---- */
  if (path === 'to/list') {
    await expireTakeovers(db);
    const { results } = await db.prepare(`SELECT id, attacker, attacker_name, target, target_name, co, value, stake, paid, status, updated FROM takeovers
      WHERE (attacker = ?1 OR target = ?1) AND (status = 'open' OR updated > ?2) ORDER BY updated DESC LIMIT 30`).bind(me.id, now - 3 * DAY).all();
    return json({ list: results.map(t => ({ ...t, co: JSON.parse(t.co), step: t.value * TO_COST })), win: TO_WIN, stepPct: TO_STEP });
  }
  if (path === 'to/buy') {
    if (!(await hasAccount(db, me.id))) return json({ error: 'no_account' }, 403);
    await expireTakeovers(db);
    const to = String(body.to || '');
    if (!ID_RE.test(to) || to === me.id) return json({ error: 'bad_input' }, 400);
    const t = await db.prepare('SELECT id, name, cos, banned FROM players WHERE id = ?1').bind(to).first();
    if (!t || t.banned) return json({ error: 'not_found' }, 404);
    const co = readCo(JSON.parse(t.cos || '[]')[Number(body.co)]);
    if (!co) return json({ error: 'gone' }, 409);
    const value = coInvested(co.s, co.L, co.E, co.B) * 0.7, step = value * TO_COST;
    if (step > me.wealth * 0.5) return json({ error: 'too_poor', need: step }, 422);
    const key = JSON.stringify(co);
    let row = await db.prepare("SELECT * FROM takeovers WHERE target = ?1 AND co = ?2 AND status = 'open'").bind(to, key).first();
    if (row && row.attacker !== me.id) return json({ error: 'taken' }, 409);
    if (!row && await db.prepare("SELECT 1 AS a FROM takeovers WHERE target = ?1 AND co = ?2 AND status = 'pill' AND updated > ?3").bind(to, key, now - DAY).first('a'))
      return json({ error: 'pill' }, 409);
    if (row && now - row.updated < TO_GAP) return json({ error: 'cooldown', wait: Math.ceil((TO_GAP - (now - row.updated)) / 60000) }, 429);
    if (!row) {
      const open = await db.prepare("SELECT COUNT(*) AS n FROM takeovers WHERE attacker = ?1 AND status = 'open'").bind(me.id).first('n');
      if (open >= 3) return json({ error: 'too_many' }, 429);
      row = { id: uid(), stake: 0, paid: 0 };
      await db.prepare(`INSERT INTO takeovers (id, attacker, attacker_name, target, target_name, co, value, stake, paid, status, created, updated)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, 0, 'open', ?8, ?8)`).bind(row.id, me.id, me.name, to, t.name, key, value, now - TO_GAP).run();
    }
    const stake = Math.min(100, row.stake + TO_STEP), paid = row.paid + step;
    if (stake >= TO_WIN) {
      const r = await db.prepare("UPDATE takeovers SET stake = ?2, paid = ?3, status = 'won', updated = ?4 WHERE id = ?1 AND status = 'open' AND stake = ?5")
        .bind(row.id, stake, paid, now, row.stake).run();
      if (!r.meta.changes) return json({ error: 'gone' }, 409);
      const cos = JSON.parse(t.cos || '[]').filter(c => JSON.stringify(readCo(c)) !== key);
      await db.batch([
        deliver(db, me.id, 'toco', { item: co, from: t.name }), grant(db, me.id, value),
        deliver(db, to, 'lostco', { item: co, amount: paid * 0.8, from: me.name }), grant(db, to, paid * 0.8),
        db.prepare('UPDATE players SET cos = ?2 WHERE id = ?1').bind(to, JSON.stringify(cos)),
        note(db, to, me.id, me.name, 'to_won', paid * 0.8),
      ]);
      return json({ ok: true, won: true, stake, cost: step, item: co });
    }
    const r = await db.prepare("UPDATE takeovers SET stake = ?2, paid = ?3, updated = ?4 WHERE id = ?1 AND status = 'open' AND stake = ?5")
      .bind(row.id, stake, paid, now, row.stake).run();
    if (!r.meta.changes) return json({ error: 'gone' }, 409);
    if (row.stake === 0) { await note(db, to, me.id, me.name, 'to_start', value).run(); await pushEvent(db, to, 'to', { n: co.n, by: me.name }); }
    return json({ ok: true, won: false, stake, cost: step, tid: row.id });
  }
  if (path === 'to/defend') {
    const row = await db.prepare("SELECT * FROM takeovers WHERE id = ?1 AND target = ?2 AND status = 'open'").bind(String(body.tid || ''), me.id).first();
    if (!row) return json({ error: 'gone' }, 409);
    const mode = body.mode === 'pill' ? 'pill' : body.mode === 'knight' ? 'knight' : '';
    const step = row.value * TO_COST * (mode === 'pill' ? 2.5 : mode === 'knight' ? 0.5 : 1);
    if (step > Math.max(me.wealth, 1e4)) return json({ error: 'too_poor', need: step }, 422);
    const stake = mode === 'pill' ? 0 : Math.max(0, row.stake - TO_STEP * (mode === 'knight' ? 2 : 1));
    const r = await db.prepare(`UPDATE takeovers SET stake = ?2, status = ?3, updated = ?4 WHERE id = ?1 AND status = 'open' AND stake = ?5`)
      .bind(row.id, stake, stake === 0 ? (mode === 'pill' ? 'pill' : 'defended') : 'open', now, row.stake).run();
    if (!r.meta.changes) return json({ error: 'gone' }, 409);
    if (stake === 0) await db.batch([deliver(db, row.attacker, 'refund', { amount: row.paid * (mode === 'pill' ? 0.3 : 0.5), why: 'to_failed', by: me.name }), grant(db, row.attacker, row.paid * (mode === 'pill' ? 0.3 : 0.5))]);
    return json({ ok: true, stake, cost: step, mode });
  }

  /* ---- IPOs ---- */
  if (path === 'ipo/create') {
    const co = readCo(body.co);
    if (!co) return json({ error: 'bad_input' }, 400);
    if (coPow(co) < IPO_TIER) return json({ error: 'too_small' }, 409);
    const value = coInvested(co.s, co.L, co.E, co.B) * 0.7;
    if (value > Math.max(me.wealth, 1e4) * 2) return json({ error: 'too_valuable' }, 422);
    const n = await db.prepare('SELECT COUNT(*) AS n FROM ipos WHERE owner = ?1').bind(me.id).first('n');
    if (n >= IPO_MAX) return json({ error: 'too_many' }, 429);
    const dup = await db.prepare('SELECT 1 AS a FROM ipos WHERE owner = ?1 AND name = ?2').bind(me.id, co.n).first('a');
    if (dup) return json({ error: 'dup' }, 409);
    if (body.pay === 'gems') {
      const g = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(me.id, IPO_GEMS).run();
      if (!g.meta.changes) return json({ error: 'no_gems' }, 402);
      await gemLog(db, me.id, -IPO_GEMS, 'ipo:' + co.n).run();
    }
    const id = uid(), base = value / 1e6;
    const inc = coIncBase(co.s, co.L, co.E, co.B);
    await db.prepare('INSERT INTO ipos (id, owner, owner_name, name, s, base, sold, created, inc) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8)')
      .bind(id, me.id, me.name, co.n, co.s, base, now, inc).run();
    return json({ ok: true, ipo: { id, owner: me.id, owner_name: me.name, name: co.n, s: co.s, base, sold: 0, created: now, dps: ipoDps({ s: co.s, base, inc }) }, cash: value * 0.3 });
  }
  if (path === 'ipo/trade') {
    const i = await db.prepare('SELECT * FROM ipos WHERE id = ?1').bind(String(body.ipo || '')).first();
    if (!i) return json({ error: 'gone' }, 409);
    const qty = Math.floor(Number(body.qty)), amount = Math.abs(Number(body.amount) || 0);
    if (!qty || Math.abs(qty) > IPO_SHARES || amount > i.base * Math.abs(qty) * 6) return json({ error: 'bad_input' }, 400);
    if (qty > 0) {
      if (amount > Math.max(me.wealth, 1e4)) return json({ error: 'too_poor' }, 422);
      const r = await db.prepare('UPDATE ipos SET sold = sold + ?2 WHERE id = ?1 AND sold + ?2 <= ?3').bind(i.id, qty, IPO_SHARES).run();
      if (!r.meta.changes) return json({ error: 'sold_out' }, 409);
      const before = await db.prepare('SELECT qty FROM ipo_hold WHERE player = ?1 AND ipo = ?2').bind(me.id, i.id).first('qty') || 0;
      const hold = db.prepare('INSERT INTO ipo_hold (player, ipo, qty) VALUES (?1, ?2, ?3) ON CONFLICT (player, ipo) DO UPDATE SET qty = qty + ?3').bind(me.id, i.id, qty);
      if (i.owner === me.id) await hold.run();
      else {
        const fee = amount * IPO_FEE, ops = [deliver(db, i.owner, 'ipo', { amount: fee, from: me.name, n: i.name }), grant(db, i.owner, fee), hold];
        const ctl = before < IPO_CTL && before + qty >= IPO_CTL;
        if (ctl) ops.push(deliver(db, i.owner, 'ipoctl', { from: me.name, n: i.name }));
        await db.batch(ops);
        if (ctl) await pushEvent(db, i.owner, 'ctl', { n: i.name, by: me.name });
        else {
          const w = IPO_WARN.filter(t => before < t && before + qty >= t).pop();     // the highest level crossed by this buy
          if (w) {
            const q = Math.floor((before + qty) / IPO_SHARES * 100);
            await deliver(db, i.owner, 'ipowarn', { from: me.name, n: i.name, q }).run();
            await pushEvent(db, i.owner, 'tow', { n: i.name, by: me.name, q });
          }
        }
      }
    } else {
      // you can only sell shares you bought
      const r = await db.prepare('UPDATE ipo_hold SET qty = qty + ?3 WHERE player = ?1 AND ipo = ?2 AND qty + ?3 >= 0').bind(me.id, i.id, qty).run();
      // shares bought before holdings were recorded (older listings) can still be sold once
      const legacy = !r.meta.changes && i.created < IPO_HOLD_SINCE
        && !(await db.prepare('SELECT 1 AS a FROM ipo_hold WHERE player = ?1 AND ipo = ?2').bind(me.id, i.id).first('a'));
      if (!r.meta.changes && !legacy) return json({ error: 'no_shares' }, 409);
      if (legacy) await db.prepare('INSERT OR IGNORE INTO ipo_hold (player, ipo, qty) VALUES (?1, ?2, 0)').bind(me.id, i.id).run();
      await db.prepare('UPDATE ipos SET sold = MAX(0, sold + ?2) WHERE id = ?1').bind(i.id, qty).run();
    }
    const sold = await db.prepare('SELECT sold FROM ipos WHERE id = ?1').bind(i.id).first('sold');
    return json({ ok: true, sold });
  }

  if (path === 'ipo/rumor') {
    const i = await db.prepare('SELECT * FROM ipos WHERE id = ?1').bind(String(body.ipo || '')).first();
    if (!i) return json({ error: 'gone' }, 409);
    if (i.owner === me.id) return json({ error: 'own' }, 400);
    if ((i.rum || 0) > now) return json({ error: 'busy' }, 409);
    const cost = i.base * IPO_SHARES * 0.03;
    if (cost > Math.max(me.wealth, 1e4)) return json({ error: 'too_poor', need: cost }, 422);
    if (Math.random() < RUMOR_CATCH) return json({ ok: true, caught: true, cost, fine: cost * 3 });
    await db.batch([db.prepare('UPDATE ipos SET rum = ?2, rum_by = ?3 WHERE id = ?1').bind(i.id, now + RUMOR_H, me.id),
      note(db, i.owner, me.id, '?', 'rumor', 0)]);
    await pushEvent(db, i.owner, 'rumor', { n: i.name });
    return json({ ok: true, caught: false, cost, until: now + RUMOR_H });
  }

  /* ---- Arab mega projects: joint funding, 51% controls ---- */
  if (path === 'amega/list') {
    const { results } = await db.prepare(`SELECT mega, SUM(amt) AS total, COUNT(*) AS n FROM amega_hold WHERE amt > 0 GROUP BY mega`).all();
    const mineR = (await db.prepare('SELECT mega, amt FROM amega_hold WHERE player = ?1').bind(me.id).all()).results;
    const out = {};
    for (const id of Object.keys(AMEGA)) out[id] = { min: AMEGA[id], total: 0, n: 0, mine: 0, top: null, top_name: '', top_amt: 0 };
    for (const r of results) if (out[r.mega]) Object.assign(out[r.mega], { total: r.total, n: r.n });
    for (const r of mineR) if (out[r.mega]) out[r.mega].mine = r.amt;
    const tops = await db.batch(Object.keys(AMEGA).map(id => db.prepare('SELECT player, name, amt FROM amega_hold WHERE mega = ?1 AND amt > 0 ORDER BY amt DESC LIMIT 1').bind(id)));
    Object.keys(AMEGA).forEach((id, k) => { const t = tops[k].results[0]; if (t) Object.assign(out[id], { top: t.player, top_name: t.name, top_amt: t.amt }); });
    return json({ list: out });
  }
  if (path === 'amega/inv') {
    const id = String(body.mega || ''), amount = Number(body.amount) || 0;
    if (!AMEGA[id] || !amount) return json({ error: 'bad_input' }, 400);
    const topOf = async () => {
      const t = await db.prepare('SELECT player, amt FROM amega_hold WHERE mega = ?1 AND amt > 0 ORDER BY amt DESC LIMIT 1').bind(id).first();
      const tot = await db.prepare('SELECT SUM(amt) AS s FROM amega_hold WHERE mega = ?1').bind(id).first('s') || 0;
      return t && tot > 0 && t.amt / tot >= 0.51 ? t.player : null;
    };
    const ctl0 = await topOf();
    if (amount > 0) {
      if (amount < AMEGA[id]) return json({ error: 'low_bid', min: AMEGA[id] }, 409);
      if (amount > Math.max(me.wealth, 1e4)) return json({ error: 'too_poor' }, 422);
      await db.prepare(`INSERT INTO amega_hold (player, mega, amt, name) VALUES (?1, ?2, ?3, ?4)
        ON CONFLICT (player, mega) DO UPDATE SET amt = amt + ?3, name = ?4`).bind(me.id, id, amount, me.name).run();
    } else {
      const r = await db.prepare('UPDATE amega_hold SET amt = amt + ?3 WHERE player = ?1 AND mega = ?2 AND amt + ?3 >= -1').bind(me.id, id, amount).run();
      if (!r.meta.changes) return json({ error: 'no_shares' }, 409);
      await db.prepare('DELETE FROM amega_hold WHERE player = ?1 AND mega = ?2 AND amt <= 1').bind(me.id, id).run();
    }
    const t = await db.prepare('SELECT SUM(amt) AS total FROM amega_hold WHERE mega = ?1').bind(id).first('total') || 0;
    const mine = await db.prepare('SELECT amt FROM amega_hold WHERE player = ?1 AND mega = ?2').bind(me.id, id).first('amt') || 0;
    const ctl1 = await topOf();
    if (ctl0 && ctl0 !== me.id && ctl1 !== ctl0) await pushEvent(db, ctl0, 'amctl', { m: id, by: me.name });
    return json({ ok: true, total: t, mine });
  }

  /* ---- clans ---- */
  const mine = await db.prepare('SELECT m.clan, m.joined, m.given, m.claimed_w, m.fgems, c.owner, c.name, c.tag, c.emblem, c.bank, c.flag, c.flags, c.fpool FROM clan_members m JOIN clans c ON c.id = m.clan WHERE m.player = ?1').bind(me.id).first();
  if (path === 'clan/mine') {
    if (!mine) return json({ clan: null });
    const { results } = await db.prepare(`SELECT p.id, p.name, p.wealth, p.title, m.given, m.fgems, m.joined, m.dep_d, m.dep_a, m.ch_ok, CASE WHEN p.lg_w = ?2 THEN p.lg_s ELSE 0 END AS score
      FROM clan_members m JOIN players p ON p.id = m.player WHERE m.clan = ?1 ORDER BY score DESC, p.wealth DESC`).bind(mine.clan, cw).all();
    const rank = (await clanRanking(db, cw, 200)).findIndex(c => c.id === mine.clan) + 1;
    const last = await clanRanking(db, cw - 1, 1);
    const prize = last[0] && last[0].id === mine.clan && last[0].score > 0 && mine.claimed_w < cw - 1 && mine.joined < (cw) * WEEK + 4 * DAY;
    const d = dayOf(now), need = chNeed(results.length);
    const meRow = results.find(m => m.id === me.id) || {};
    const got = need ? await db.prepare('SELECT 1 AS x FROM claims WHERE player = ?1 AND key = ?2').bind(me.id, 'clanch:' + d).first('x') : null;
    const ch = need ? { need, n: results.filter(m => chOk(m, d)).length, gems: CH_GEMS, bonus: CH_BONUS,
      min: Math.ceil(Math.max(1, (meRow.wealth || 0) * CH_DEP)), dep: meRow.dep_d === d ? meRow.dep_a : 0, ok: chOk(meRow, d), got: !!got } : null;
    for (const m of results) { m.today = chOk(m, d); delete m.dep_d; delete m.dep_a; delete m.ch_ok; }
    let war = null;
    try { war = await cwarState(db, mine.clan); } catch { /* the war card is extra */ }
    const fl = { on: mine.flag, have: JSON.parse(mine.flags || '[]'), pool: JSON.parse(mine.fpool || '{}'), price: FLAGS, max: FLAG_GIVE_MAX };
    return json({ ch, war, fl, clan: { id: mine.clan, name: mine.name, tag: mine.tag, emblem: mine.emblem, flag: mine.flag, bank: mine.bank, owner: mine.owner, level: clanLevel(mine.bank), rank },
      members: results, prize: !!prize, prizeGems: CLAN_PRIZE, max: CLAN_MAX });
  }
  if (path === 'clan/flag/give') {
    if (!mine) return json({ error: 'no_clan' }, 409);
    const k = String(body.k || '');
    if (!Object.hasOwn(FLAGS, k)) return json({ error: 'bad_input' }, 400);
    const have = JSON.parse(mine.flags || '[]'), pool = JSON.parse(mine.fpool || '{}');
    if (have.includes(k)) return json({ error: 'claimed' }, 409);
    const n = Math.min(Math.floor(num(body.n, 1, FLAG_GIVE_MAX)), FLAGS[k] - (pool[k] || 0));
    if (!(n >= 1)) return json({ error: 'bad_input' }, 400);
    const pay = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(me.id, n).run();
    if (!pay.meta.changes) return json({ error: 'no_gems' }, 402);
    const np = { ...pool, [k]: (pool[k] || 0) + n }, open = np[k] >= FLAGS[k];
    if (open) delete np[k];
    const nh = open ? [...have, k] : have, nf = open && !mine.flag ? k : mine.flag;
    // only if nobody changed the pool meanwhile; otherwise the gems go back and the player tries again
    const r = await db.prepare('UPDATE clans SET fpool = ?2, flags = ?3, flag = ?4 WHERE id = ?1 AND fpool = ?5 AND flags = ?6')
      .bind(mine.clan, JSON.stringify(np), JSON.stringify(nh), nf, mine.fpool, mine.flags).run();
    if (!r.meta.changes) { await db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, n).run(); return json({ error: 'busy' }, 409); }
    await db.batch([gemLog(db, me.id, -n, 'clan flag ' + k), db.prepare('UPDATE clan_members SET fgems = fgems + ?2 WHERE player = ?1').bind(me.id, n)]);
    const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, n, open, gems: g, fl: { on: nf, have: nh, pool: np, price: FLAGS, max: FLAG_GIVE_MAX } });
  }
  if (path === 'clan/flag/set') {
    if (!mine) return json({ error: 'no_clan' }, 409);
    if (mine.owner !== me.id) return json({ error: 'not_owner' }, 403);
    const k = String(body.k || ''), have = JSON.parse(mine.flags || '[]');
    if (k && !have.includes(k)) return json({ error: 'bad_input' }, 400);
    await db.prepare('UPDATE clans SET flag = ?2 WHERE id = ?1').bind(mine.clan, k).run();
    return json({ ok: true, on: k });
  }
  if (path === 'clan/create') {
    if (mine) return json({ error: 'in_clan' }, 409);
    if (!(await hasAccount(db, me.id))) return json({ error: 'no_account' }, 403);
    if (me.wealth < 1e6) return json({ error: 'too_poor' }, 422);
    const name = clean(String(body.name || ''), 24), tag = clean(String(body.tag || ''), 5).toUpperCase(), emblem = Math.floor(num(body.emblem, 0, 11));
    if (name.length < 3 || tag.length < 2) return json({ error: 'bad_input' }, 400);
    const id = uid();
    try {
      await db.batch([
        db.prepare('INSERT INTO clans (id, name, tag, emblem, owner, bank, created) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)').bind(id, name, tag, emblem, me.id, now),
        db.prepare('INSERT INTO clan_members (player, clan, joined) VALUES (?1, ?2, ?3)').bind(me.id, id, now),
      ]);
    } catch { return json({ error: 'tag_taken' }, 409); }
    return json({ ok: true, clan: id });
  }
  if (path === 'clan/join') {
    if (mine) return json({ error: 'in_clan' }, 409);
    if (!(await hasAccount(db, me.id))) return json({ error: 'no_account' }, 403);
    const c = await db.prepare('SELECT id FROM clans WHERE id = ?1').bind(String(body.clan || '')).first();
    if (!c) return json({ error: 'not_found' }, 404);
    // someone the leader removed can't walk straight back in
    const kicked = await db.prepare('SELECT until FROM clan_kicks WHERE clan = ?1 AND player = ?2').bind(c.id, me.id).first('until');
    if (kicked && kicked > now) return json({ error: 'kicked', h: Math.ceil((kicked - now) / 3600000) }, 403);
    // the member count is checked in the same statement, so two players can't both take the last place
    const r = await db.prepare(`INSERT OR IGNORE INTO clan_members (player, clan, joined, claimed_w)
      SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM clan_members WHERE clan = ?2) < ?5`).bind(me.id, c.id, now, cw - 1, CLAN_MAX).run();
    if (!r.meta.changes) return json({ error: 'full' }, 409);
    return json({ ok: true });
  }
  if (!mine) return json({ error: 'no_clan' }, 409);
  if (path === 'clan/leave') {
    await db.prepare('DELETE FROM clan_members WHERE player = ?1').bind(me.id).run();
    if (mine.owner === me.id) {
      // the longest-standing member with an account becomes leader
      const next = await db.prepare(`SELECT m.player FROM clan_members m LEFT JOIN accounts a ON a.player = m.player
        WHERE m.clan = ?1 ORDER BY (a.player IS NULL), m.joined LIMIT 1`).bind(mine.clan).first('player');
      if (next) await db.prepare('UPDATE clans SET owner = ?2 WHERE id = ?1').bind(mine.clan, next).run();
      else await db.prepare('DELETE FROM clans WHERE id = ?1').bind(mine.clan).run();
    }
    return json({ ok: true });
  }
  if (path === 'clan/deposit') {
    const amount = Math.floor(Number(body.amount)), d = dayOf(now), cap = Math.max(me.wealth, 1e4) * 0.5;
    if (!(amount >= 1) || amount > cap) return json({ error: 'too_much' }, 400);
    // at most half your wealth per day in total, so the bank can't be filled from nothing
    const r = await db.prepare(`UPDATE clan_members SET given = given + ?2, dep_a = CASE WHEN dep_d = ?3 THEN dep_a ELSE 0 END + ?2, dep_d = ?3
      WHERE player = ?1 AND (CASE WHEN dep_d = ?3 THEN dep_a ELSE 0 END) + ?2 <= ?4`).bind(me.id, amount, d, cap).run();
    if (!r.meta.changes) return json({ error: 'too_much' }, 400);
    await db.batch([
      db.prepare('UPDATE clans SET bank = bank + ?2 WHERE id = ?1').bind(mine.clan, amount),
      db.prepare('UPDATE clan_members SET ch_ok = ?2 WHERE player = ?1 AND dep_d = ?2 AND dep_a >= ?3').bind(me.id, d, Math.max(1, (me.wealth || 0) * CH_DEP)),
    ]);
    return json({ ok: true });
  }
  if (path === 'clan/give' || path === 'clan/kick') {
    if (mine.owner !== me.id) return json({ error: 'not_owner' }, 403);
    const to = String(body.to || '');
    const m = await db.prepare('SELECT player FROM clan_members WHERE player = ?1 AND clan = ?2').bind(to, mine.clan).first();
    if (!m) return json({ error: 'not_found' }, 404);
    if (path === 'clan/give' && to === me.id) return json({ error: 'bad_input' }, 400);
    if (path === 'clan/kick') {
      if (to === me.id) return json({ error: 'bad_input' }, 400);
      await db.batch([
        db.prepare('DELETE FROM clan_members WHERE player = ?1').bind(to),
        db.prepare('INSERT OR REPLACE INTO clan_kicks (clan, player, until) VALUES (?1, ?2, ?3)').bind(mine.clan, to, now + KICK_BAN),
      ]);
      return json({ ok: true });
    }
    const amount = Math.floor(Number(body.amount));
    if (!(amount >= 1)) return json({ error: 'bad_input' }, 400);
    const r = await db.prepare('UPDATE clans SET bank = bank - ?2 WHERE id = ?1 AND bank >= ?2').bind(mine.clan, amount).run();
    if (!r.meta.changes) return json({ error: 'too_much' }, 400);
    await db.batch([deliver(db, to, 'clan', { amount, from: mine.name }), grant(db, to, amount)]);
    return json({ ok: true });
  }
  if (path === 'clan/chal') {
    const d = dayOf(now);
    const { results } = await db.prepare(`SELECT m.player AS id, m.dep_d, m.dep_a, m.ch_ok, p.wealth FROM clan_members m JOIN players p ON p.id = m.player
      WHERE m.clan = ?1`).bind(mine.clan).all();
    const need = chNeed(results.length), meRow = results.find(m => m.id === me.id);
    if (!need || !meRow || !chOk(meRow, d) || results.filter(m => chOk(m, d)).length < need) return json({ error: 'not_yet' }, 409);
    const r = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(me.id, 'clanch:' + d, now).run();
    if (!r.meta.changes) return json({ error: 'claimed' }, 409);
    const cash = Math.floor(meRow.dep_a * CH_BONUS);
    await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, CH_GEMS), gemLog(db, me.id, CH_GEMS, 'clan day ' + d), grant(db, me.id, cash)]);
    return json({ ok: true, gems: CH_GEMS, cash });
  }
  if (path === 'clan/claim') {
    const last = await clanRanking(db, cw - 1, 1);
    if (!(last[0] && last[0].id === mine.clan && last[0].score > 0 && mine.claimed_w < cw - 1)) return json({ error: 'no_prize' }, 409);
    const r = await db.prepare('UPDATE clan_members SET claimed_w = ?2 WHERE player = ?1 AND claimed_w < ?2').bind(me.id, cw - 1).run();
    if (!r.meta.changes) return json({ error: 'claimed' }, 409);
    await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, CLAN_PRIZE), gemLog(db, me.id, CLAN_PRIZE, 'clan week ' + (cw - 1))]);
    return json({ ok: true, gems: CLAN_PRIZE });
  }
  return json({ error: 'not_found' }, 404);
}

// Highest battle-pass level that can be claimed so far this month (stops anyone claiming all 30 on day one).
function passMax(t) { const d = new Date(t).getUTCDate(); return Math.min(30, 3 + Math.floor(d * 1.2)); }
