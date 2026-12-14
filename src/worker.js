// Entry point: /api/* goes to the leaderboard API, everything else is the game (public/).
import { handleApi } from './api.js';
import { pushCron } from './push.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, url.pathname.slice(5).replace(/\/+$/, ''));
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
    ctx.waitUntil(pushCron(env, 'https://empire-game.uniteduae.workers.dev'));
  },
};
