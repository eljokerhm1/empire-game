// Entry point: /api/* goes to the leaderboard API, everything else is the game (public/).
import { handleApi } from './api.js';
import { pushCron } from './push.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, url.pathname.slice(5).replace(/\/+$/, ''));
    return env.ASSETS.fetch(request);
  },
  // every minute: queue "come back" reminders and send queued push notifications
  async scheduled(event, env, ctx) {
    ctx.waitUntil(pushCron(env, 'https://empire-game.uniteduae.workers.dev'));
  },
};
