// Link previews (WhatsApp, Facebook, X, Telegram ...): their crawlers do not run the game's script, so the Worker
// adds the Open Graph tags to the game page, in the language of the link (?lang=en / ?lang=ar) or of the visitor.
// Arabic is the default (most players, and crawlers usually send no language).

const OG = {
  ar: {
    title: 'إمبراطورية الثروة 👑 ابني إمبراطوريتك من الصفر',
    desc: 'لعبة مجانية من المتصفح: اشتري مشاريع، العب في البورصة، زايد في المزادات، ونافس صحابك على لقب أغنى واحد. من غير تحميل.',
    alt: 'إمبراطورية الثروة: عملة دهب عليها تاج',
    locale: 'ar_AR', alt_locale: 'en_US', site: 'إمبراطورية الثروة',
  },
  en: {
    title: 'Wealth Empire 👑 Build your empire from zero',
    desc: 'A free browser game: buy businesses, trade stocks, win auctions and race your friends to the top. No download.',
    alt: 'Wealth Empire: a gold coin with a crown',
    locale: 'en_US', alt_locale: 'ar_AR', site: 'Wealth Empire',
  },
};

export function ogLang(request, url) {
  const q = (url.searchParams.get('lang') || '').toLowerCase();
  if (q === 'en' || q === 'ar') return q;
  const al = (request.headers.get('accept-language') || '').toLowerCase().trim();
  return al && !al.startsWith('ar') && /^[a-z]/.test(al) ? 'en' : 'ar';
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export async function ogPage(request, env, url) {
  const res = await env.ASSETS.fetch(new Request(request.url, { method: 'GET', headers: { 'accept-encoding': request.headers.get('accept-encoding') || '' } }));
  if (!res.ok || !(res.headers.get('content-type') || '').includes('text/html')) return res;
  const lang = ogLang(request, url), t = OG[lang], img = `${url.origin}/og-${lang}.jpg?v=2`;
  const fe = String(res.headers.get('etag') || '').replace(/^W\//, '').replace(/"/g, '');
  // AdSense site check: Google reads this meta tag (publisher id set in the panel; public anyway, it is in /ads.txt)
  let pub = '';
  try { pub = String((await env.DB.prepare("SELECT value FROM settings WHERE name = 'ads_client'").first('value')) || ''); } catch { /* no table yet */ }
  if (!/^ca-pub-\d{10,20}$/.test(pub)) pub = '';
  const tag = fe ? `W/"${fe}-${lang}${pub ? '-' + pub.slice(-6) : ''}"` : '';
  if (tag && (request.headers.get('if-none-match') || '').split(',').map(s => s.trim()).includes(tag)) {
    return new Response(null, { status: 304, headers: { etag: tag, vary: 'Accept-Language', 'cache-control': 'no-cache' } });
  }
  const tags = [
    ['name', 'description', t.desc], ['property', 'og:type', 'website'], ['property', 'og:site_name', t.site],
    ['property', 'og:title', t.title], ['property', 'og:description', t.desc], ['property', 'og:url', url.origin + '/'],
    ['property', 'og:image', img], ['property', 'og:image:type', 'image/jpeg'], ['property', 'og:image:width', '1200'],
    ['property', 'og:image:height', '630'], ['property', 'og:image:alt', t.alt], ['property', 'og:locale', t.locale],
    ['property', 'og:locale:alternate', t.alt_locale], ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', t.title], ['name', 'twitter:description', t.desc], ['name', 'twitter:image', img],
  ].map(([a, k, v]) => `<meta ${a}="${k}" content="${esc(v)}">`).join('\n')
    + (pub ? `\n<meta name="google-adsense-account" content="${pub}">` : '')
    + (/workers\.dev$/.test(url.hostname) ? '' : `\n<link rel="canonical" href="${url.origin}/${lang === 'en' ? '?lang=en' : ''}">`);
  // the page title in the link's language too (search results show it)
  const out = new HTMLRewriter().on('head', { element(e) { e.append(tags, { html: true }); } })
    .on('title', { element(e) { e.setInnerContent(t.title); } })
    .on('html', { element(e) { if (lang === 'en') e.setAttribute('lang', 'en'); } }).transform(res);
  const h = new Headers(out.headers);
  h.delete('etag');
  if (tag) h.set('etag', tag);
  h.set('vary', 'Accept-Language');
  h.set('cache-control', 'no-cache');
  return new Response(out.body, { status: out.status, headers: h });
}
