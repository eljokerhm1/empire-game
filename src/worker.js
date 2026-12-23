// Entry point: /api/* goes to the leaderboard API, everything else is the game (public/).
import { assetLinks } from './play.js';
import { glbCron } from './events.js';
import { yrCron } from './city.js';
import { wkCron } from './wkmail.js';
import { handleApi } from './api.js';
import { pushCron } from './push.js';
import { settlePauc } from './extra.js';
import { updCron } from './shop.js';
import { adminCron } from './admin.js';
import { ogPage } from './og.js';
import { paperCron } from './ai.js';
import { wdCron } from './watch.js';
import { cwarCron } from './cwar.js';
import { rcCron } from './refcon.js';
import { ccupCron } from './ccup.js';
import { slugCode } from './slug.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // www.wealth-empires.com -> wealth-empires.com (one address for links, search engines and saved games)
    if (url.hostname.startsWith('www.')) { url.hostname = url.hostname.slice(4); return Response.redirect(url.toString(), 301); }
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, url.pathname.slice(5).replace(/\/+$/, ''));
    // short links: /r/<name> = a player's invite, /c/<CODE> = an influencer's code (the game picks both up from the query)
    const sl = url.pathname.match(/^\/([rc])\/([^/]{1,40})\/?$/);
    if (sl && request.method === 'GET') {
      const to = new URL('/', url.origin), lang = url.searchParams.get('lang');
      if (sl[1] === 'r') {
        let code = '';
        try { code = await slugCode(env.DB, sl[2]); } catch { /* no table yet */ }
        if (code) { to.searchParams.set('ref', code); to.searchParams.set('src', 'invite'); }
      } else {
        const c = decodeURIComponent(sl[2]).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
        if (c.length >= 3) { to.searchParams.set('code', c); to.searchParams.set('src', 'c-' + c.toLowerCase()); }
      }
      if (lang === 'en' || lang === 'ar') to.searchParams.set('lang', lang);
      return Response.redirect(to.toString(), 302);
    }
    // the game page: add the link-preview tags (WhatsApp, Facebook, X ...)
    if ((url.pathname === '/' || url.pathname === '/index.html') && request.method === 'GET') {
      try { return await ogPage(request, env, url); } catch { return env.ASSETS.fetch(request); }
    }
    // Android app (Google Play) link to this site, from the panel's Google Play settings
    if (url.pathname === '/.well-known/assetlinks.json') return assetLinks(env);
    // ads.txt names the AdSense account allowed to sell ads here (set from the admin panel)
    if (url.pathname === '/ads.txt') {
      let client = '';
      try { client = (await env.DB.prepare("SELECT value FROM settings WHERE name = 'ads_client'").first('value')) || ''; } catch { /* no table yet */ }
      const pub = client.replace(/^ca-/, '');
      return new Response(pub ? `google.com, ${pub}, DIRECT, f08c47fec0942fa0\n` : '# no ad network set up yet\n',
        { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' } });
    }
    return env.ASSETS.fetch(request);
  },
  // every minute: queue "come back" reminders and send queued push notifications
  async scheduled(event, env, ctx) {
    // the weekly project auction closes on time even if nobody opens it, so the winner hears at once
    ctx.waitUntil((async () => { try { await settlePauc(env.DB); } catch { /* table not there yet */ } try { await updCron(env.DB); } catch { /* tables not there yet */ } try { await adminCron(env.DB); } catch { /* panel tables not there yet */ } try { await paperCron(env); } catch { /* the paper is extra */ } try { await wdCron(env); } catch { /* the watchdog is extra */ } try { await cwarCron(env); } catch { /* alliance war tables not there yet */ } try { await rcCron(env); } catch { /* invite contest is extra */ } try { await ccupCron(env); } catch { /* country cup is extra */ } try { await glbCron(env); } catch { /* weekend event is extra */ } try { await yrCron(env); } catch { /* year in review note is extra */ } try { await wkCron(env, 'https://wealth-empires.com'); } catch { /* weekly email is extra */ } await pushCron(env, 'https://wealth-empires.com'); })());
  },
};
