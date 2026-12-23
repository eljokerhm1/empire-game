// Web push without payloads: the server only wakes the phone; the service worker then asks
// /api/push/msg what to show. That way no message encryption is needed, only a VAPID signature.
//
//   GET  /api/push/key                       {key}   public VAPID key for subscribing
//   POST /api/push/sub   {id, token, sub, lang}      save this device's subscription
//   POST /api/push/unsub {endpoint}
//   GET  /api/push/msg?ep=<endpoint>         {title, body, url}   what the woken device should show
//
// A cron trigger (every minute) queues reminders for players who have been away and sends
// queued notifications, a few dozen per run (Workers limit outgoing requests per invocation).

import { featAdd } from './stats.js';
import { ttWarn } from './tap.js';
import { calCron } from './cal.js';

const H = 3600000;
const EV = ['chest', 'con', 'en', 'lim', 'lic', 'dl', 'ex', 'dbt'];
// reminder series for players who are away: [time away, message]
// 'nv' = a part of the game the player has not opened for a while (sent by the game), else the ads note
const STEPS = [[45 * 60000, 'earn'], [3 * H, 'nv'], [8 * H, 'off'], [22 * H, 'day'], [3 * 24 * H, 'back'], [7 * 24 * H, 'back2']];
const GAP = 2 * H;
const NV = ['mkt', 'co', 'world', 'lux', 'bank', 'daily', 'lb', 'clan', 'pm', 'cards'];
// rough local time from the player's currency, so nobody is woken up (quiet 23:00 to 09:00)
const TZ = { egp: 2, aed: 4, sar: 3, kwd: 3, qar: 3, bhd: 3, omr: 4, usd: -5, eur: 1 };
function quiet(cur, now) { const h = (new Date(now).getUTCHours() + (TZ[cur] ?? 3) + 24) % 24; return h >= 23 || h < 8; }
const PER_RUN = 40;
// Habit hour (hab1): each device keeps a 24-slot count of the UTC hours it was open in (one count per hour, from push/when);
// the daily and come-back notes wait for the hour the player usually plays, at most HB_WAIT past their normal time.
const HB_WAIT = 20 * H, HB_MIN = 4;
function hbAdd(hb, now) { let a; try { a = JSON.parse(hb); } catch { a = null; } if (!Array.isArray(a) || a.length !== 24) a = Array(24).fill(0);
  a[new Date(now).getUTCHours()]++; if (a.reduce((x, y) => x + y, 0) > 120) a = a.map(x => Math.floor(x / 2)); return JSON.stringify(a); }
export function hbHour(hb) { let a; try { a = JSON.parse(hb); } catch { return -1; } if (!Array.isArray(a) || a.length !== 24) return -1;
  // busiest hour, smoothed with its neighbours so one long evening does not hide the habit
  let best = -1, bv = 0; for (let h = 0; h < 24; h++) { const v = a[h] * 2 + a[(h + 23) % 24] + a[(h + 1) % 24]; if (v > bv) { bv = v; best = h; } }
  return best >= 0 && a[best] >= HB_MIN ? best : -1; }
// only real push services, so the server never posts to arbitrary addresses
const EP_RE = /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;

const TXT = {
  ar: {
    title: '👑 إمبراطوريتك',
    earn: '💼 شركاتك ومشاريعك لسه شغالة وبتكسب وانت برا… ادخل لمّ الأرباح وكبّرها 💰',
    nv_mkt: '📈 بقالك فترة مدخلتش البورصة! الأسعار اتحركت وفيه فرص مستنياك.',
    nv_co: '🏢 شركاتك محتاجاك! فيه عقود وترقيات مستنية قرارك.',
    nv_world: '🌍 الأسواق العالمية مستنياك! وسّع في بلد جديدة أو ابني مشروع عملاق.',
    nv_lux: '💎 فيه كماليات جديدة في المعرض… ضيف لمسة فخامة لإمبراطوريتك.',
    nv_bank: '🏦 البنك مستنيك: ودايع وقروض ممكن تكبّر بيها أرباحك.',
    nv_daily: '🎁 مكافأتك اليومية ومهامك مستنيينك، متضيّعهاش!',
    nv_lb: '🏆 الترتيب اتغيّر وانت غايب! ادخل شوف مكانك.',
    nv_clan: '🤝 تحالفك محتاجك! ادخل شارك في البنك والتحديات.',
    nv_pm: '🛍️ السوق الحر فيه عروض جديدة من اللاعبين.',
    nv_cards: '🃏 كروتك مستنياك! افتح صندوق أو طوّر كارت.',
    off: '💰 خزنتك اتملت! أرباحك وقفت عند 8 ساعات، ارجع لمّها وكمّل.',
    day: '🎁 مكافأتك اليومية وعجلة الحظ مستنيينك. متضيّعش الـ streak!',
    day1: '🏗️ مشاريعك فضلت شغالة وانت برا وأرباحك مستنياك تلمّها. ومكافأة يومك التاني جاهزة 🎁',
    ads: '🎬 فيه مكافآت جديدة مستنياك! اتفرج على إعلان قصير وخد دخلك ×2 أو فلوس ببلاش 💰',
    back: '😢 إمبراطوريتك وحشتنا! ارجع ولاقي هدية رجوع مستنياك 🎁',
    back2: '👑 منافسينك بيكبروا وانت غايب… ارجع خد هديتك وكمّل من مكانك 🚀',
    test: '✅ الإشعارات شغالة! هيوصلك تنبيه لما صندوقك يجهز أو عقدك يخلص.',
    chest: '🎁 صندوقك جاهز للفتح! ادخل افتحه وخد الجايزة.',
    con: '📦 عقد شركتك خلص! ادخل استلم النتيجة.',
    lim: '🎯 السهم وصل للسعر اللي حددته في أمر البورصة! ادخل شوف أمرك.',
    dbt: '🧾 ديونك مستحقة كمان ساعة! ادخل سددها أو اعمل تسوية قبل ما تفلس.',
    lic: '🗂️ ورقة من أوراقك الرسمية هتخلص كمان نص ساعة! جدّدها قبل ما تيجي زيارة تفتيش وتاخد مخالفة.',
    dl: '💼 صفقة الاستثمار بتاعتك خلصت! ادخل شوف نجحت ولا لأ.',
    ex: '🚢 شحنتك وصلت! ادخل استلم فلوسها.',
    td: '📋 فاضلك {n} حاجات النهارده في لوحة النهارده! خلّصهم قبل ما اليوم يخلص',
    ev_duq: '⚔️ {n} بيتحداك في مبارزة 24 ساعة! اللي ثروته تكبر بنسبة أكبر يكسب. ادخل اقبل',
    ev_dua: '⚔️ {n} قبل المبارزة! العداد بدأ: 24 ساعة، كبّر ثروتك',
    ev_duw: '🏆 كسبت المبارزة! ادخل شوف النتيجة',
    ev_dul: '⚔️ {n} كسب المبارزة المرة دي. ادخل اطلب ثأر!',
    ev_dud: '🤝 المبارزة خلصت تعادل! ادخل شوف النتيجة',
    ev_albq: '🔁 {n} عايز يبدّل معاك كارت ألبوم! ادخل شوف العرض',
    ev_alba: '🔁 {n} وافق على التبادل! ادخل استلم الكارت الجديد',
    ev_cbk: '🐋 تحالفك وقّع مرحلة من وحش الأسبوع! خدت {n} 💎. ادخل كمّل على المرحلة الجاية',
    ev_cal_fb: '⚽ ماتش فريقك في دوري البيزنس بعد ربع ساعة! ادخل شجّع واستلم المكسب',
    ev_cal_glb: '🌍 حدث نهاية الأسبوع بدأ! ادخل حط طوبك وكسّب جواهر مع الكل',
    ev_cal_glbx: '⏰ حدث نهاية الأسبوع بيخلص الليلة! ادخل كمّل طوبك واستلم جوايزك',
    ev_cal_myr: '🗳️ التصويت على العمدة بيقفل الليلة! ادخل صوّت وخد جوهرتين',
    ev_cal_cup: '🏆 بطولة الضغط وكأس البلاد وحرب التحالفات بيخلصوا الليلة! آخر فرصة تكبّر نقطك',
    ev_cal_rc: '🎁 مسابقة الدعوات بتخلص الليلة! ادعي صاحب كمان وخد ترتيب أعلى',
    ev_myr: '🏛️ مبروك! اتنتخبت عمدة بلدك الأسبوع ده. ادخل اختار المكافأة اللي هتديها لكل اللاعيبة',
    ev_frnq: '🏪 {n} عايز يفتح فرع في مدينتك! وافق وانتوا الاتنين هتكسبوا دخل زيادة',
    ev_frna: '🏪 {n} وافق على فرع البراند بتاعك في مدينته! دخلك زاد',
    en: '⚡ طاقة الضغط اتملت على الآخر. ارجع اضغط واكسب!',
    vip3: '👑 الـ VIP بتاعك هيخلص خلال 3 أيام. جدّده دلوقتي وخد 3 أيام هدية زيادة 🎁',
    vip1: '⏰ فاضل أقل من يوم على الـ VIP بتاعك! جدّد قبل ما يخلص وخد 3 أيام هدية وحافظ على شهورك ورا بعض 👑',
    vipTr: '👑 تجربة VIP خلصت ودخلك رجع زي الأول. اشترك خلال 3 أيام بخصم 20% وارجع للمميزات كلها 🎁',
    vipEnd: '👑 اشتراك الـ VIP خلص. هديتك اليومية والرادار مستنيين ترجع تجدده 🎁',
    ev_outbid: '⚠️ {by} زايد عليك في مزاد {n}! ادخل زايد تاني قبل ما يقفل.',
    ev_pwin: '🏛️ مبروك! كسبت مزاد {n} والمشروع بقى بتاعك وبيدخلك فلوس.',
    ev_pend: '⏰ فاضل ساعة على قفل مزاد {n} وانت مش أعلى مزايد!',
    ev_ctl: '⚠️ {by} جمع 51% من أسهم {n} وبقى مسيطر عليها! اشتري أسهمك تاني عشان تدافع.',
    ev_amctl: '👑 {by} سحب منك السيطرة على {n}! زوّد حصتك عشان ترجعها.',
    ev_to: '⚔️ {by} بدأ استحواذ عدائي على شركتك {n}! ادخل دافع عنها.',
    ev_tow: '🚨 {by} جمع {q}% من أسهم شركتك {n}! لو وصل 51% هيسيطر عليها. اشتري أسهمك تاني دلوقتي.',
    ev_rumor: '🗣️ في إشاعة بتنزّل سهم شركتك {n} في البورصة لمدة ساعتين.',
    ev_streak: '🔥 سلسلة دخولك {q} يوم هتضيع! استلم مكافأة النهارده قبل ما اليوم يخلص.',
    ev_frq: '👥 {n} بعتلك طلب صداقة! افتح «أصحابي» واقبله',
    ev_decg: '🎁 {n} بعتلك ديكور هدية لمدينتك! ادخل شوفه 🏙️',
    ev_mnt: '🎓 {n} اختارك مرشد ليه! ادخل رحّب بيه، وهتاخدوا جواهر انتوا الاتنين كل ما يكبر',
    ev_atap: '🤖 مساعد الضغط خلص شغله! ادخل شوف كسبلك قد إيه، وجدّده لو عايزه يكمّل',
    ev_ttpass: '👆 {n} عدّاك في بطولة الضغط! ارجع اضغط واسترجع مركزك 🏆',
    ev_tttop: '🏆 انت #{n} في بطولة الضغط! فاضل أقل من يوم، حافظ على مركزك',
    ev_ttnear: '🏆 بطولة الضغط بتخلص بكرة! انت #{n} وفاضلك {q} نقطة وتدخل الجوايز',
    ev_fra: '👥 {n} قبل طلب صداقتك! تقدروا تتكلموا خاص دلوقتي 💬',
    ev_refj: '🤝 صاحبك {n} دخل اللعبة من لينك دعوتك! لما يوصل أول مليون هتاخدوا الاتنين جواهر 💎',
    ev_refr: '💎 صاحبك {n} وصل أول مليون! جواهر الدعوة مستنياك، ادخل خدها.',
    ev_refr2: '💎 صاحبك {n} بقى مليونير بالمليار! مكافأة الدعوة الكبيرة مستنياك.',
    ev_rcwin: '🏆 مبروك! طلعت المركز {n} في مسابقة الدعوات الشهرية وخدت {q} 💎',
    ev_ccwin: '🌍 بلدك كسبت كأس الدول الأسبوع ده! خدت {q} 💎 على مشاركتك',
    ev_cwgo: '⚔️ حرب التحالفات بدأت! تحالفك ضد {n} الأسبوع ده. كبّر ثروتك عشان تحالفك يكسب',
    ev_cwwin: '🏆 تحالفك كسب الحرب ضد {n}! خدت {q} 💎 هدية الفوز',
    ev_cwlose: '⚔️ تحالفك خسر الحرب قدام {n} الأسبوع اللي فات. الحرب الجديدة بدأت، يلا تعويض!',
    ev_paper: '📰 اسمك في جريدة الإمبراطورية النهارده! ادخل اقرا الخبر اللي كتبوه عنك',
  },
  en: {
    title: '👑 Your empire',
    earn: '💼 Your companies and projects are still earning while you are away… come back, collect and grow 💰',
    nv_mkt: '📈 You haven\'t checked the stock market in a while! Prices moved and chances are waiting.',
    nv_co: '🏢 Your companies need you! Contracts and upgrades are waiting for your call.',
    nv_world: '🌍 Global markets are waiting! Expand into a new country or build a mega project.',
    nv_lux: '💎 New luxuries in the showroom… add some style to your empire.',
    nv_bank: '🏦 The bank is waiting: deposits and loans to grow your profits.',
    nv_daily: '🎁 Your daily reward and missions are waiting, don\'t miss them!',
    nv_lb: '🏆 The leaderboard changed while you were away! Come see your place.',
    nv_clan: '🤝 Your alliance needs you! Join the bank and the challenges.',
    nv_pm: '🛍️ The open market has new offers from players.',
    nv_cards: '🃏 Your cards are waiting! Open a chest or upgrade a card.',
    off: '💰 Your vault is full! Earnings stopped at 8 hours, come back and collect.',
    day: '🎁 Your daily reward and lucky wheel are waiting. Keep your streak!',
    day1: '🏗️ Your businesses kept working while you were away. Collect your profits, and your day-2 reward is ready 🎁',
    ads: '🎬 New rewards are waiting! Watch a short ad and get ×2 income or free cash 💰',
    back: '😢 We miss your empire! Come back, a welcome-back gift is waiting 🎁',
    back2: '👑 Your rivals are growing while you are away… come back, take your gift and carry on 🚀',
    test: '✅ Notifications work! You will be told when a chest is ready or a contract ends.',
    chest: '🎁 Your chest is ready to open! Come and claim the prize.',
    con: '📦 Your company contract has ended! Come and collect the result.',
    lim: '🎯 A stock reached the price you set in your order! Come and see your order.',
    dbt: '🧾 Your debts fall due in an hour! Come in and pay or settle before you go bankrupt.',
    lic: '🗂️ One of your official papers runs out in 30 minutes! Renew it before an inspector visits and fines you.',
    dl: '💼 Your investment deal has finished! Come and see if it worked.',
    ex: '🚢 Your shipment has arrived! Come and collect the money.',
    td: '📋 You still have {n} things left on today\'s board! Finish them before the day ends',
    ev_duq: '⚔️ {n} challenged you to a 24-hour duel! Biggest wealth growth wins. Come and accept',
    ev_dua: '⚔️ {n} accepted the duel! The clock is running: 24 hours, grow your wealth',
    ev_duw: '🏆 You won the duel! Come and see the result',
    ev_dul: '⚔️ {n} won the duel this time. Come and ask for a rematch!',
    ev_dud: '🤝 The duel ended in a draw! Come and see the result',
    ev_albq: '🔁 {n} wants to swap an album card with you! Come and see the offer',
    ev_alba: '🔁 {n} accepted the swap! Come and collect your new card',
    ev_cbk: '🐋 Your alliance took down a stage of the weekly boss! You got {n} 💎. Come and hit the next one',
    ev_cal_fb: '⚽ Your team plays in the Business League in 15 minutes! Come and collect the result',
    ev_cal_glb: '🌍 The weekend event has started! Add your bricks and earn gems with everyone',
    ev_cal_glbx: '⏰ The weekend event ends tonight! Add your last bricks and collect your prizes',
    ev_cal_myr: '🗳️ Mayor voting closes tonight! Vote now and get 2 gems',
    ev_cal_cup: '🏆 The tap cup, country cup and alliance war end tonight! Last chance to add points',
    ev_cal_rc: '🎁 The invite contest ends tonight! Invite one more friend to climb',
    ev_myr: '🏛️ Congratulations! You were elected mayor this week. Come and pick the perk for every player of your country',
    ev_frnq: '🏪 {n} wants to open a branch in your city! Accept and you both earn more',
    ev_frna: '🏪 {n} accepted your brand branch in their city! Your income just went up',
    en: '⚡ Your tap energy is full. Come back and tap!',
    vip3: '👑 Your VIP ends in 3 days. Renew now and get 3 extra days free 🎁',
    vip1: '⏰ Less than a day of VIP left! Renew before it ends for 3 free days and keep your month streak 👑',
    vipTr: '👑 Your VIP trial is over and your income is back to normal. Subscribe within 3 days for 20% off 🎁',
    vipEnd: '👑 Your VIP has ended. Your daily gift and the radar are waiting for you to renew 🎁',
    ev_outbid: '⚠️ {by} outbid you in the {n} auction! Bid again before it closes.',
    ev_pwin: '🏛️ Congratulations! You won the {n} auction and the project now earns for you.',
    ev_pend: '⏰ One hour left in the {n} auction and you are not the top bidder!',
    ev_ctl: '⚠️ {by} gathered 51% of {n} and now controls it! Buy your shares back to defend it.',
    ev_amctl: '👑 {by} took control of {n} from you! Add to your stake to win it back.',
    ev_to: '⚔️ {by} started a hostile takeover of your company {n}! Come and defend it.',
    ev_tow: '🚨 {by} now holds {q}% of your company {n}! At 51% they take control. Buy your shares back now.',
    ev_rumor: '🗣️ A rumour is dragging your listed stock {n} down for 2 hours.',
    ev_streak: '🔥 Your {q}-day login streak is about to break! Claim today\'s reward before the day ends.',
    ev_frq: '👥 {n} sent you a friend request! Open «My friends» to accept',
    ev_decg: '🎁 {n} sent you a decoration for your city! Come and see it 🏙️',
    ev_mnt: '🎓 {n} picked you as their mentor! Say hello: you both get gems as they grow',
    ev_atap: '🤖 Your auto-tapper finished! Come see what it earned, and renew it if you want more',
    ev_ttpass: '👆 {n} passed you in the tap cup! Come back and take your place back 🏆',
    ev_tttop: '🏆 You are #{n} in the tap cup! Less than a day left, hold on to it',
    ev_ttnear: '🏆 The tap cup ends tomorrow! You are #{n} and need {q} points to win a prize',
    ev_fra: '👥 {n} accepted your friend request! You can chat privately now 💬',
    ev_refj: '🤝 Your friend {n} joined from your invite link! When they reach their first million you both get gems 💎',
    ev_refr: '💎 Your friend {n} reached their first million! Your invite gems are waiting.',
    ev_refr2: '💎 Your friend {n} reached a billion! Your big invite reward is waiting.',
    ev_rcwin: '🏆 Congratulations! You placed #{n} in the monthly invite contest and got {q} 💎',
    ev_ccwin: '🌍 Your country won the Country Cup this week! You got {q} 💎 for taking part',
    ev_cwgo: '⚔️ The alliance war has begun! Your alliance faces {n} this week. Grow your wealth to help it win',
    ev_cwwin: '🏆 Your alliance won the war against {n}! You got {q} 💎 as the winner\'s prize',
    ev_cwlose: '⚔️ Your alliance lost last week\'s war to {n}. A new war has started, time to strike back!',
    ev_paper: '📰 Your name is in today\'s Empire Daily! Come read what they wrote about you',
  },
};

// names the server knows only by number: government projects (weekly auction) and Arab mega projects
const PAUC_N = [['الطريق الساحلي من الإسكندرية لمطروح', 'the Alexandria–Matrouh highway'], ['محطة تحلية العين السخنة', 'the Ain Sokhna desalination plant'],
  ['المدينة الطبية في جدة', 'the Jeddah medical city'], ['مطار غرب الجيزة', 'the West Giza airport'], ['المدينة الجامعية في أبوظبي', 'the Abu Dhabi university city'],
  ['شبكة كهربا القاهرة الذكية', 'the Cairo smart grid'], ['كوبري أسوان المعلّق', 'the Aswan suspension bridge'], ['المنطقة الصناعية في الرياض', 'the Riyadh industrial zone']];
const AMEGA_N = { ncap: ['العاصمة الإدارية الجديدة', 'the New Administrative Capital'], suez: ['المنطقة الاقتصادية لقناة السويس', 'the Suez Canal Economic Zone'],
  alam: ['مدينة العلمين الجديدة', 'New Alamein City'], benban: ['مجمع بنبان للطاقة الشمسية', 'the Benban Solar Park'], gmetro: ['مترو القاهرة الكبرى', 'the Greater Cairo Metro'],
  horizon: ['مدينة الأفق', 'Red Sea Horizon City'], pearl: ['جزر اللؤلؤ', 'the Pearl Islands'], doha: ['مدينة الدوحة الرياضية', 'Doha Sports City'],
  duqm: ['ميناء الدقم', 'Duqm Global Port'], atlas: ['مزارع رياح الأطلس', 'the Atlas Wind Farms'], aqaba: ['منتجعات العقبة', 'the Aqaba Resorts'] };
// weekly summary: growth of current net worth over the week and rank on the home-country board
const WK_TXT = {
  ar: { t: '📊 ملخص أسبوعك', up: 'ثروتك زادت {g}% الأسبوع ده، وإنت رقم {r} في {c}. كمّل كده! 💪', x: 'ثروتك بقت {x} أضعاف الأسبوع ده، وإنت رقم {r} في {c}. أداء جامد! 🔥',
    down: 'ثروتك قلّت {g}% الأسبوع ده، وإنت رقم {r} في {c}. ادخل ومستشارك هيقولك تبدأ منين.', flat: 'ثروتك ثابتة تقريباً الأسبوع ده، وإنت رقم {r} في {c}. حرّك فلوسك عشان تطلع!',
    first: 'إنت دلوقتي رقم {r} في {c}. كل أسبوع هنبعتلك ثروتك كبرت قد إيه.' },
  en: { t: '📊 Your week in review', up: 'Your wealth grew {g}% this week and you are #{r} in {c}. Keep it up! 💪', x: 'Your wealth grew {x}× this week and you are #{r} in {c}. Great run! 🔥',
    down: 'Your wealth fell {g}% this week and you are #{r} in {c}. Come back and your adviser will show you where to start.', flat: 'Your wealth barely moved this week and you are #{r} in {c}. Put your money to work to climb!',
    first: 'You are #{r} in {c} right now. Every week we will tell you how much your wealth grew.' },
};
const WK_C = { eg: ['مصر', 'Egypt'], ae: ['الإمارات', 'the UAE'], sa: ['السعودية', 'Saudi Arabia'], us: ['أمريكا', 'the US'], de: ['أوروبا', 'Europe'], uk: ['بريطانيا', 'the UK'], cn: ['الصين', 'China'], in: ['الهند', 'India'] };
function wkText(lang, p) {
  const T = WK_TXT[lang === 'en' ? 'en' : 'ar'], g = Number(p.g), r = String(Math.max(1, Math.floor(Number(p.r) || 1)));
  const c = (WK_C[p.h] || WK_C.eg)[lang === 'en' ? 1 : 0];
  let b;
  if (p.f || !isFinite(g)) b = T.first;
  else if (g >= 1) b = T.x.replace('{x}', (1 + g >= 100 ? String(Math.round(1 + g)) : (1 + g).toFixed(1).replace(/\.0$/, '')));
  else if (g >= 0.005) b = T.up.replace('{g}', (g * 100).toFixed(g < 0.1 ? 1 : 0));
  else if (g <= -0.005) b = T.down.replace('{g}', (-g * 100).toFixed(-g < 0.1 ? 1 : 0));
  else b = T.flat;
  return { title: T.t, body: b.replace('{r}', r).replace('{c}', c) };
}
// Friday afternoon local time (Sunday for usd/eur), once a week per player who has notifications and played this month
let wkReady = false;
async function weeklyQueue(db, now) {
  if (!wkReady) {
    for (const col of ['wk_nw REAL NOT NULL DEFAULT 0', 'wk_t INTEGER NOT NULL DEFAULT 0'])
      try { await db.prepare('ALTER TABLE players ADD COLUMN ' + col).run(); } catch { /* already there */ }
    wkReady = true;
  }
  const curs = Object.keys(TZ).filter(c => {
    const d = new Date(now + TZ[c] * H), h = d.getUTCHours();
    return d.getUTCDay() === (c === 'usd' || c === 'eur' ? 0 : 5) && h >= 12 && h < 21;
  });
  if (!curs.length) return;
  const { results } = await db.prepare(`SELECT p.id, p.home, p.wealth, p.nw, p.wk_nw, p.wk_t,
      (SELECT COUNT(*) FROM players q WHERE q.banned = 0 AND q.home = p.home AND q.wealth > p.wealth) AS above
    FROM players p WHERE p.banned = 0 AND p.wk_t < ?1 AND p.updated > ?2 AND p.cur IN (${curs.map((_, i) => '?' + (i + 3)).join(',')})
      AND EXISTS (SELECT 1 FROM push_subs s WHERE s.player = p.id AND s.pending IS NULL) LIMIT 40`)
    .bind(now - 6 * 24 * H, now - 30 * 24 * H, ...curs).all();
  for (const r of results) {
    const nw = r.nw > 0 ? r.nw : r.wealth, first = !(r.wk_t > 0 && r.wk_nw > 0);
    const msg = { k: 'w', h: r.home || 'eg', r: r.above + 1, f: first ? 1 : 0, g: first ? 0 : Math.round((nw / r.wk_nw - 1) * 10000) / 10000 };
    await db.batch([
      db.prepare('UPDATE push_subs SET pending = ?2, pend_at = ?3 WHERE player = ?1 AND pending IS NULL').bind(r.id, JSON.stringify(msg), now),
      db.prepare('UPDATE players SET wk_nw = ?2, wk_t = ?3 WHERE id = ?1').bind(r.id, nw, now),
    ]);
  }
}
// login streak about to break: 2 to 5 hours before the daily reset (midnight UAE time), streaks of 3+ days, once a day
const SDAY = 86400000, SSHIFT = 4 * H;
async function streakRisk(db, now) {
  const d = Math.floor((now + SSHIFT) / SDAY), left = (d + 1) * SDAY - SSHIFT - now;
  if (left < 2 * H || left > 5 * H) return;
  const { results } = await db.prepare(`SELECT s.ep, s.player, dl.streak, COALESCE(NULLIF(s.cur, ''), p.cur) AS cur FROM push_subs s
      JOIN daily dl ON dl.player = s.player JOIN players p ON p.id = s.player
    WHERE s.pending IS NULL AND s.srisk != ?1 AND dl.claimed = ?2 AND dl.streak >= 3 AND p.banned = 0 LIMIT 300`).bind(d, d - 1).all();
  const q = [];
  for (const r of results) {
    if (quiet(r.cur, now)) continue;
    q.push(db.prepare('UPDATE push_subs SET pending = ?2, pend_at = ?3, srisk = ?4 WHERE ep = ?1 AND pending IS NULL')
      .bind(r.ep, JSON.stringify({ k: 'e', e: 'streak', q: r.streak }), now, d));
  }
  if (q.length) await db.batch(q);
}
function evText(t, lang, p) {
  const en = lang === 'en' ? 1 : 0;
  const n = p.p != null ? (PAUC_N[p.p] || PAUC_N[0])[en] : p.m ? (AMEGA_N[p.m] || ['', ''])[en] : String(p.n || '');
  return String(t['ev_' + p.e] || t.off).replace('{n}', n.slice(0, 60)).replace('{by}', String(p.by || '?').slice(0, 30)).replace('{q}', String(Math.floor(Number(p.q) || 0)));
}
// game events for one player (outbid, takeover, ...): queued here, sent to every device of theirs by the cron
export async function pushEvent(db, player, e, args) {
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS push_ev (id INTEGER PRIMARY KEY AUTOINCREMENT, player TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL)').run();
    await db.prepare('INSERT INTO push_ev (player, data, created) VALUES (?1, ?2, ?3)').bind(player, JSON.stringify({ e, ...(args || {}) }), Date.now()).run();
  } catch { /* notifications are extra */ }
}

let ready = false;
export async function pushSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS push_subs (ep TEXT PRIMARY KEY, player TEXT, lang TEXT NOT NULL DEFAULT 'ar',
      created INTEGER NOT NULL, pending TEXT, pend_at INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL DEFAULT 0,
      last_sent INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS push_player ON push_subs (player)'),
    db.prepare('CREATE INDEX IF NOT EXISTS push_pending ON push_subs (pending, sent_at)'),
  ]);
  for (const col of ['next_at INTEGER NOT NULL DEFAULT 0', 'next_k TEXT', 'rem_n INTEGER NOT NULL DEFAULT 0', 'rem_for INTEGER NOT NULL DEFAULT 0', "vip_rem TEXT NOT NULL DEFAULT ''",
    'seen INTEGER NOT NULL DEFAULT 0', "cur TEXT NOT NULL DEFAULT ''", "nv TEXT NOT NULL DEFAULT ''", 'srisk INTEGER NOT NULL DEFAULT 0', "hb TEXT NOT NULL DEFAULT ''", 'hb_k INTEGER NOT NULL DEFAULT 0']) {
    try { await db.prepare('ALTER TABLE push_subs ADD COLUMN ' + col).run(); } catch { /* already there */ }
  }
  ready = true;
}

/* ---------- VAPID ---------- */
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = s => b64u(new TextEncoder().encode(s));

// The key pair is made once and kept in D1 settings, so nothing has to be set up by hand.
async function vapid(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE name = 'vapid'").first('value');
  if (row) {
    const v = JSON.parse(row);
    return { pub: v.pub, key: await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
  }
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = b64u(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  // a second server racing here keeps whichever pair was stored first
  await db.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES ('vapid', ?1)").bind(JSON.stringify({ pub, jwk })).run();
  return vapid(db);
}

async function vapidAuth(v, endpoint, site) {
  const head = b64uStr(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64uStr(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: site }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.key, new TextEncoder().encode(head + '.' + body));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${v.pub}`;
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* ---------- routes ---------- */
export async function pushRoute({ db, path, method, body, url, json }) {
  if (!path.startsWith('push/')) return null;
  await pushSetup(db);

  if (method === 'GET' && path === 'push/key') return json({ key: (await vapid(db)).pub });

  if (method === 'GET' && path === 'push/msg') {
    const ep = url.searchParams.get('ep') || '';
    // the owner's own alerts (admin panel) come first; this phone may also be subscribed as a player
    const om = await ownerMsg(db, ep);
    if (om) return json(om);
    const row = await db.prepare('SELECT lang, pending, player FROM push_subs WHERE ep = ?1').bind(ep).first();
    const t = TXT[row && row.lang === 'en' ? 'en' : 'ar'];
    let msg = { title: t.title, body: t.off, url: '/', tag: 'empire' };
    if (row && row.pending) {
      try {
        const p = JSON.parse(row.pending);
        if (p.k === 'b') msg = { title: t.title, body: String(p.t || ''), url: /^[a-z0-9]{1,10}$/.test(p.g || '') ? '/?go=' + p.g : '/', tag: 'empire-b' };
        else if (p.k === 's') msg = { title: t.title, body: String(p.t || '').slice(0, 200), url: /^[a-z]{1,12}$/.test(p.go || '') ? '/?go=' + p.go : '/', tag: 'empire-s' };
        else if (p.k === 'u') { const x = (row.lang === 'en' ? p.en : p.ar) || ['', '']; msg = { title: '🆕 ' + String(x[0] || t.title).slice(0, 80), body: String(x[1] || '').slice(0, 200), url: '/?go=' + encodeURIComponent(/^[a-z]{1,12}$/.test(p.go || '') ? p.go : 'upd'), tag: 'empire-u' }; }
        else if (p.k === 'e' && (p.e === 'adm' || p.e === 'sup')) msg = { title: t.title, body: String(p.t || '').slice(0, 200), url: p.e === 'sup' ? '/?go=sup' : '/', tag: 'empire-' + p.e };
        else if (p.k === 'e') msg = { title: t.title, body: evText(t, row.lang, p), url: ['tow', 'ctl', 'to', 'rumor'].includes(p.e) ? '/?go=ipo' : ['refj', 'refr', 'refr2', 'rcwin'].includes(p.e) ? '/?go=share' : p.e === 'streak' ? '/?go=daily' : p.e === 'paper' ? '/?go=paper' : /^alb/.test(p.e) ? '/?go=alb' : /^c[wb]/.test(p.e) ? '/?go=clan' : p.e === 'ccwin' ? '/?go=cc' : /^cal_/.test(p.e) ? '/?go=' + ({ cal_fb: 'fb', cal_glb: 'glb', cal_glbx: 'glb', cal_myr: 'myr', cal_cup: 'cal', cal_rc: 'share' }[p.e] || 'cal') : p.e === 'myr' ? '/?go=myr' : /^du/.test(p.e) ? '/?go=duel' : /^frn/.test(p.e) ? '/?go=frn' : '/', tag: 'empire-e-' + p.e };
        else if (p.k === 'w') { const w = wkText(row.lang, p); msg = { title: w.title, body: w.body, url: '/?go=lb', tag: 'empire-w' }; }
        else if (p.k === 'day') msg = { title: t.title, body: t.day, url: '/', tag: 'empire-day' };
        else if (/^td[1-9]$/.test(p.k || '')) msg = { title: t.title, body: t.td.replace('{n}', p.k.slice(2)), url: '/?go=td', tag: 'empire-td' };
        else if (typeof t[p.k] === 'string' && p.k !== 'title') msg = { title: t.title, body: t[p.k], url: /^vip/.test(p.k) ? '/?go=vipp' : p.k === 'lim' ? '/?go=mkt' : p.k === 'ex' ? '/?go=exp' : (p.k === 'lic' || p.k === 'dl') ? '/?go=biz' : '/', tag: 'empire-' + p.k };
        else msg = { title: t.title, body: t.off, url: '/', tag: 'empire-off' };
      } catch { /* keep the default */ }
      await db.prepare('UPDATE push_subs SET pending = NULL WHERE ep = ?1').bind(ep).run();
      // count it for the dashboard, and mark the link so the game can count the open
      let kind = 'rem';
      try { const p = JSON.parse(row.pending); kind = p.k === 'e' ? 'e' : ['w', 'u', 'b', 's', 'test'].includes(p.k) ? p.k : p.h ? 'remh' : 'rem'; } catch { /* reminder */ }
      if (kind !== 'test') {
        await featAdd(db, row.player, { ['ps_' + kind]: 1 });
        msg.url += (msg.url.includes('?') ? '&' : '?') + 'pn=' + kind;
      }
    }
    return json(msg);
  }

  if (method !== 'POST') return null;

  if (path === 'push/sub') {
    const ep = body && body.sub && typeof body.sub.endpoint === 'string' ? body.sub.endpoint : '';
    if (!EP_RE.test(ep) || ep.length > 1000) return json({ error: 'bad_input' }, 400);
    let player = null;
    if (typeof body.id === 'string' && typeof body.token === 'string') {
      const row = await db.prepare('SELECT tok FROM players WHERE id = ?1').bind(body.id).first();
      if (!row || row.tok === await sha256(body.token)) player = body.id;
    }
    const lang = body.lang === 'en' ? 'en' : 'ar';
    await db.prepare(`INSERT INTO push_subs (ep, player, lang, created, last_sent) VALUES (?1, ?2, ?3, ?4, ?4)
      ON CONFLICT(ep) DO UPDATE SET player = COALESCE(?2, player), lang = ?3`).bind(ep, player, lang, Date.now()).run();
    return json({ ok: true });
  }

  // The game says when its next event (chest ready, contract done, energy full) happens while it is in the
  // background, so the phone can be told then; t = 0 clears it when the game is open again.
  if (path === 'push/when') {
    const ep = String(body.endpoint || ''), t = Math.floor(Number(body.t) || 0), k = String(body.k || '');
    const now = Date.now();
    const ok = t === 0 || ((EV.includes(k) || /^td[1-9]$/.test(k)) && t > now - 60000 && t < now + 3 * 24 * H);
    if (!ok) return json({ error: 'bad_input' }, 400);
    // every call also says "the player was here just now": the come-back series counts from this,
    // so it works for every device (also ones that never send a score, like the owner's)
    const cur = /^[a-z]{3}$/.test(body.cur || '') ? body.cur : '', nv = NV.includes(body.nv) ? body.nv : '';
    const lang = body.lang === 'en' ? 'en' : body.lang === 'ar' ? 'ar' : '';
    const hk = Math.floor(now / H), hr = await db.prepare('SELECT hb, hb_k FROM push_subs WHERE ep = ?1').bind(ep).first();
    const hb = hr && hr.hb_k !== hk ? hbAdd(hr.hb, now) : hr ? hr.hb : '';
    await db.prepare(`UPDATE push_subs SET next_at = ?2, next_k = ?3, seen = ?4, cur = CASE WHEN ?5 = '' THEN cur ELSE ?5 END, nv = ?6,
      lang = CASE WHEN ?7 = '' THEN lang ELSE ?7 END, hb = ?8, hb_k = ?9 WHERE ep = ?1`).bind(ep, t, t ? k : null, now, cur, nv, lang, hb, hk).run();
    return json({ ok: true });
  }

  // Send a test notification to this device right away (once a minute at most).
  if (path === 'push/test') {
    const ep = String(body.endpoint || '');
    const row = await db.prepare('SELECT sent_at FROM push_subs WHERE ep = ?1').bind(ep).first();
    if (!row) return json({ error: 'not_subscribed' }, 404);
    const now = Date.now();
    if (now - row.sent_at < 60000) return json({ error: 'wait' }, 429);
    await db.prepare('UPDATE push_subs SET pending = ?2, pend_at = ?3, sent_at = ?3, last_sent = ?3 WHERE ep = ?1')
      .bind(ep, '{"k":"test"}', now).run();
    const v = await vapid(db);
    let status = 0;
    try {
      const r = await fetch(ep, { method: 'POST', headers: { TTL: '600', Urgency: 'high', Authorization: await vapidAuth(v, ep, url.origin), 'Content-Length': '0' } });
      status = r.status;
    } catch { /* reported below */ }
    if (status === 404 || status === 410) {
      await db.prepare('DELETE FROM push_subs WHERE ep = ?1').bind(ep).run();
      return json({ error: 'gone' }, 410);
    }
    return json({ ok: status >= 200 && status < 300, status });
  }

  if (path === 'push/unsub') {
    await db.prepare('DELETE FROM push_subs WHERE ep = ?1').bind(String(body.endpoint || '')).run();
    return json({ ok: true });
  }
  return null;
}

// Queue an owner message for every subscribed device.
// one message to every device, each in its own language
export async function pushAll(db, ar, en, go) {
  await pushSetup(db);
  const now = Date.now(), g = /^[a-z0-9]{1,10}$/.test(go || '') ? { g: go } : {};
  await db.batch([
    db.prepare("UPDATE push_subs SET pending = ?1, pend_at = ?2 WHERE lang = 'en'").bind(JSON.stringify({ k: 'b', t: String(en || ar).slice(0, 200), ...g }), now),
    db.prepare("UPDATE push_subs SET pending = ?1, pend_at = ?2 WHERE lang != 'en'").bind(JSON.stringify({ k: 'b', t: String(ar || en).slice(0, 200), ...g }), now),
  ]);
}
export async function pushBroadcast(db, text) {
  await pushSetup(db);
  await db.prepare('UPDATE push_subs SET pending = ?1, pend_at = ?2')
    .bind(JSON.stringify({ k: 'b', t: String(text).slice(0, 200) }), Date.now()).run();
}

// Queue a game update ("what's new") for every subscribed device; the text follows each device's language
export async function pushUpdate(db, u) {
  await pushSetup(db);
  await db.prepare('UPDATE push_subs SET pending = ?1, pend_at = ?2')
    .bind(JSON.stringify({ k: 'u', go: u.go || '', ar: [u.ar_t, u.ar_b], en: [u.en_t, u.en_b] }), Date.now()).run();
}

/* ---------- cron ---------- */
// an hour before the weekly project auction closes, everyone who bid and is not on top is told (once a week)
async function auctionWarn(db, now) {
  const DAY = 24 * H, WEEK = 7 * DAY, cw = Math.floor((now - 4 * DAY) / WEEK), ends = (cw + 1) * WEEK + 4 * DAY;
  if (ends - now > H) return;
  const seen = await db.prepare("SELECT value FROM settings WHERE name = 'pauc_warn'").first('value');
  if (seen === String(cw)) return;
  await db.prepare("INSERT INTO settings (name, value) VALUES ('pauc_warn', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(String(cw)).run();
  const a = await db.prepare('SELECT item, top_player FROM pauc WHERE week = ?1').bind(cw).first();
  if (!a) return;
  const { results } = await db.prepare('SELECT player FROM pauc_bid WHERE week = ?1').bind(cw).all();
  for (const r of results) if (r.player !== a.top_player) await pushEvent(db, r.player, 'pend', { p: a.item });
}

// the auto-tapper ran out: players who are not in the game right now get a note (players in the game see it there)
async function atapDone(db, now) {
  let rows = [];
  try { rows = (await db.prepare('SELECT id, updated FROM players WHERE atap_u > 0 AND atap_u <= ?1 LIMIT 100').bind(now).all()).results || []; } catch { return; }
  if (!rows.length) return;
  for (const r of rows) if (!(r.updated > now - 3 * 60000)) await pushEvent(db, r.id, 'atap');
  await db.prepare(`UPDATE players SET atap_u = 0 WHERE id IN (${rows.map(() => '?').join(',')}) AND atap_u <= ${now}`).bind(...rows.map(r => r.id)).run();
}

export async function pushCron(env, site) {
  const db = env.DB;
  if (!db) return;
  await db.prepare('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)').run();
  await pushSetup(db);
  const now = Date.now();
  const ads = !!(await db.prepare("SELECT value FROM settings WHERE name = 'ads_client'").first('value'));

  // game events first, so they are not held back by a reminder; at night they wait (up to 12 hours)
  const q = [];
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS push_ev (id INTEGER PRIMARY KEY AUTOINCREMENT, player TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL)').run();
    await auctionWarn(db, now);
    await atapDone(db, now);
    try { await ttWarn(db, now, pushEvent); } catch { /* the cup is extra */ }
    try { await calCron(db, now, pushEvent); } catch { /* the calendar is extra */ }
    const { results: evs } = await db.prepare('SELECT e.id, e.player, e.data, e.created, p.cur FROM push_ev e LEFT JOIN players p ON p.id = e.player ORDER BY e.id LIMIT 200').all();
    const done = [];
    for (const ev of evs) {
      if (now - ev.created > 12 * H) { done.push(ev.id); continue; }
      if (quiet(ev.cur, now)) continue;
      const busy = await db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE player = ?1 AND pending IS NOT NULL').bind(ev.player).first('n');
      if (busy) continue;                                  // one at a time per player; the next minute takes the rest
      const p = JSON.parse(ev.data);
      await db.prepare('UPDATE push_subs SET pending = ?2, pend_at = ?3 WHERE player = ?1 AND pending IS NULL')
        .bind(ev.player, JSON.stringify({ k: 'e', ...p }), now).run();
      done.push(ev.id);
    }
    if (done.length) await db.prepare(`DELETE FROM push_ev WHERE id IN (${done.map(() => '?').join(',')})`).bind(...done).run();
  } catch { /* tables of the extra features may not exist yet */ }

  // Players who stopped playing get a short, spaced-out series (one step at a time, at least GAP apart,
  // never at night where they live): rewards to watch for, full vault, daily reward, then two "come back" notes.
  // "last here" = the device's own last visit (seen), or the last score for devices from before that existed
  const { results: away } = await db.prepare(`SELECT ep, rem_n, rem_for, nv, cu AS cur, at, pc, hb FROM (
      SELECT s.ep, s.rem_n, s.rem_for, s.nv, s.hb, s.last_sent, s.pending, COALESCE(NULLIF(s.cur, ''), p.cur) AS cu, COALESCE(p.created, 0) AS pc,
        CASE WHEN s.seen > 0 THEN s.seen ELSE COALESCE(p.updated, 0) END AS at
      FROM push_subs s LEFT JOIN players p ON p.id = s.player WHERE COALESCE(p.banned, 0) = 0)
    WHERE pending IS NULL AND at < ?1 AND at > ?2 AND last_sent < ?3 LIMIT 300`).bind(now - STEPS[0][0], now - 14 * 24 * H, now - GAP).all();
  for (const r of away) {
    if (quiet(r.cur, now)) continue;
    const done = r.rem_for === r.at ? r.rem_n : 0, gone = now - r.at;
    let pick = -1;
    STEPS.forEach(([t], i) => { if (i >= done && gone >= t) pick = i; });
    if (pick < 0) continue;
    let k = STEPS[pick][1];
    if (k === 'nv') k = r.nv ? 'nv_' + r.nv : ads ? 'ads' : 'earn';
    // a player in their first two days gets a warmer "day 2" note instead of the daily-reward one
    if (k === 'day' && r.pc > now - 2 * 24 * H) k = 'day1';
    // daily and come-back notes: wait for the hour this player usually plays (hab1)
    let hab = false;
    if (pick >= 3) {
      const hh = hbHour(r.hb);
      if (hh >= 0) {
        if (new Date(now).getUTCHours() !== hh) { if (gone < STEPS[pick][0] + HB_WAIT) continue; } else hab = true;
      }
    }
    q.push(db.prepare('UPDATE push_subs SET pending = ?2, pend_at = ?3, rem_n = ?4, rem_for = ?5 WHERE ep = ?1 AND pending IS NULL')
      .bind(r.ep, JSON.stringify(hab ? { k, h: 1 } : { k }), now, pick + 1, r.at));
  }
  // game events the device asked to be told about (chest ready, contract done, energy full), held back at night
  const { results: due } = await db.prepare(`SELECT s.ep, s.next_k, COALESCE(NULLIF(s.cur, ''), p.cur) AS cur FROM push_subs s LEFT JOIN players p ON p.id = s.player
    WHERE s.pending IS NULL AND s.next_at > 0 AND s.next_at <= ?1 AND s.next_k IS NOT NULL LIMIT 300`).bind(now).all();
  for (const r of due) {
    if (quiet(r.cur, now)) continue;
    q.push(db.prepare('UPDATE push_subs SET pending = ?2, pend_at = ?3, next_at = 0 WHERE ep = ?1 AND pending IS NULL')
      .bind(r.ep, JSON.stringify({ k: r.next_k }), now));
  }
  // VIP: one note 3 days before it ends and one when it has ended (not at night)
  try {
    const { results: vips } = await db.prepare(`SELECT s.ep, s.vip_rem, p.vip_until, p.vip_tr, p.cur FROM push_subs s JOIN players p ON p.id = s.player AND p.banned = 0
      WHERE s.pending IS NULL AND p.vip != '' AND p.vip_until > ?1 AND p.vip_until < ?2 LIMIT 300`).bind(now - 2 * 24 * H, now + 3 * 24 * H).all();
    const RK = { vip3: 1, vip1: 2, vipEnd: 3, vipTr: 3 };
    for (const r of vips) {
      if (quiet(r.cur, now)) continue;
      const tr = r.vip_tr && r.vip_tr === r.vip_until;
      if (tr && r.vip_until > now) continue; // a running free trial gets no "renew" notes
      const k = r.vip_until <= now ? (tr ? 'vipTr' : 'vipEnd') : r.vip_until - now <= 24 * H ? 'vip1' : 'vip3', tag = r.vip_until + ':' + k;
      const [pu, pk] = String(r.vip_rem || '').split(':');
      if (pu === String(r.vip_until) && (RK[pk] || 0) >= RK[k]) continue;
      q.push(db.prepare('UPDATE push_subs SET pending = ?2, pend_at = ?3, vip_rem = ?4 WHERE ep = ?1 AND pending IS NULL')
        .bind(r.ep, JSON.stringify({ k }), now, tag));
    }
  } catch { /* players table without VIP columns yet */ }
  if (q.length) await db.batch(q);
  try { await weeklyQueue(db, now); } catch { /* players table not there yet */ }
  try { await streakRisk(db, now); } catch { /* daily table not there yet */ }
  try { await ownerCron(db, site, now); } catch { /* owner alerts are extra */ }
  // forget messages nobody picked up within a day
  await db.prepare('UPDATE push_subs SET pending = NULL WHERE pending IS NOT NULL AND pend_at < ?1').bind(now - 24 * H).run();

  const { results } = await db.prepare('SELECT ep FROM push_subs WHERE pending IS NOT NULL AND sent_at < pend_at LIMIT ?1').bind(PER_RUN).all();
  if (!results.length) return;
  const v = await vapid(db);
  for (const { ep } of results) {
    let gone = false;
    try {
      const r = await fetch(ep, { method: 'POST', headers: { TTL: '86400', Urgency: 'high', Authorization: await vapidAuth(v, ep, site), 'Content-Length': '0' } });
      gone = r.status === 404 || r.status === 410;
    } catch { /* try again next minute */ continue; }
    if (gone) await db.prepare('DELETE FROM push_subs WHERE ep = ?1').bind(ep).run();
    else await db.prepare('UPDATE push_subs SET sent_at = ?2, last_sent = ?2 WHERE ep = ?1').bind(ep, now).run();
  }
}

/* ---------- the owner's own phone (admin panel alerts) ----------
   Kept apart from push_subs: one phone can be both the owner's and a player's device. */
export const OWNER_KINDS = ['pay', 'card', 'sus', 'daily', 'sched', 'sup', 'back', 'err', 'mod', 'watch'];
const OWNER_DEF = { pay: 1, card: 1, sus: 1, daily: 1, sched: 1, sup: 1, back: 0, err: 1, mod: 1, watch: 1, tz: 2 };
let ownerReady = false;
async function ownerSetup(db) {
  if (ownerReady) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS owner_subs (ep TEXT PRIMARY KEY, created INTEGER NOT NULL, pending INTEGER NOT NULL DEFAULT 0, label TEXT NOT NULL DEFAULT '')"),
    db.prepare(`CREATE TABLE IF NOT EXISTS owner_q (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, t TEXT NOT NULL, url TEXT NOT NULL,
      created INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)'),
  ]);
  ownerReady = true;
}
export async function ownerPrefs(db, set) {
  await ownerSetup(db);
  let p = {};
  try { p = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'oalert'").first('value')) || '{}') || {}; } catch { p = {}; }
  p = { ...OWNER_DEF, ...p };
  if (set && typeof set === 'object') {
    for (const k of OWNER_KINDS) if (k in set) p[k] = set[k] ? 1 : 0;
    if ('tz' in set) p.tz = Math.max(-12, Math.min(14, Number(set.tz) || 0));
    await db.prepare("INSERT INTO settings (name, value) VALUES ('oalert', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(p)).run();
  }
  return p;
}
export async function ownerSub(db, ep, on, label) {
  await ownerSetup(db);
  if (!EP_RE.test(ep) || ep.length > 1000) return false;
  if (on) await db.prepare('INSERT INTO owner_subs (ep, created, label) VALUES (?1, ?2, ?3) ON CONFLICT(ep) DO UPDATE SET label = ?3').bind(ep, Date.now(), String(label || '').slice(0, 60)).run();
  else await db.prepare('DELETE FROM owner_subs WHERE ep = ?1').bind(ep).run();
  return true;
}
export async function ownerDevices(db) {
  await ownerSetup(db);
  return (await db.prepare('SELECT ep, created, label FROM owner_subs ORDER BY created').all()).results || [];
}
// queue one alert for the owner's phones (sent by the cron within a minute); never fails the caller
export async function ownerAlert(db, kind, text, url, force) {
  try {
    await ownerSetup(db);
    if (!force && !(await ownerPrefs(db))[kind]) return;
    const n = await db.prepare('SELECT COUNT(*) AS n FROM owner_subs').first('n');
    if (!n) return;
    await db.prepare('INSERT INTO owner_q (kind, t, url, created) VALUES (?1, ?2, ?3, ?4)').bind(kind, String(text).slice(0, kind === 'daily' ? 400 : 200), url || '/admin.html', Date.now()).run();
  } catch { /* alerts are extra */ }
}
async function ownerMsg(db, ep) {
  try {
    await ownerSetup(db);
    const r = await db.prepare('SELECT pending FROM owner_subs WHERE ep = ?1').bind(ep).first();
    if (!r || !r.pending) return null;
    await db.prepare('UPDATE owner_subs SET pending = 0 WHERE ep = ?1').bind(ep).run();
    const m = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'omsg'").first('value')) || 'null');
    return m ? { title: m.title, body: m.body, url: m.url, tag: 'empire-owner-' + m.at } : null;
  } catch { return null; }
}
// the day in numbers, every night at 23:30 in the owner's time zone (today from midnight until now), compared with yesterday
async function ownerDaily(db, now, p) {
  const tz = (Number(p.tz) || 0) * H, local = new Date(now + tz), day = local.toISOString().slice(0, 10);
  if (local.getUTCHours() * 60 + local.getUTCMinutes() < 23 * 60 + 30) return;
  const last = await db.prepare("SELECT value FROM settings WHERE name = 'odaily'").first('value');
  if (last === day) return;
  await db.prepare("INSERT INTO settings (name, value) VALUES ('odaily', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(day).run();
  await ownerAlert(db, 'daily', await ownerReport(db, now, p, true), '/admin.html#ov');
}
export async function ownerReport(db, now, p, keep) {
  const tz = (Number(p.tz) || 0) * H, start = Math.floor((now + tz) / (24 * H)) * 24 * H - tz;
  const c = async (sql, ...a) => { try { return (await db.prepare(sql).bind(...a).first('n')) || 0; } catch { return 0; } };
  const pay = await db.prepare("SELECT ROUND(COALESCE(SUM(usd), 0), 2) AS usd, COUNT(*) AS n FROM payments WHERE status IN ('approved', 'paid') AND created > ?1").bind(start).first().catch(() => null) || {};
  const v = {
    usd: +pay.usd || 0, pays: pay.n || 0,
    nw: await c('SELECT COUNT(*) AS n FROM players WHERE created > ?1 AND id NOT IN (SELECT player FROM bots)', start),
    act: await c('SELECT COUNT(*) AS n FROM players WHERE updated > ?1', start),
    // players who joined yesterday and came back today
    d1: await c('SELECT COUNT(*) AS n FROM players WHERE created BETWEEN ?1 AND ?2 AND updated > ?2', start - 24 * H, start),
    d1n: await c('SELECT COUNT(*) AS n FROM players WHERE created BETWEEN ?1 AND ?2', start - 24 * H, start),
    spent: await c('SELECT COALESCE(-SUM(delta), 0) AS n FROM gemlog WHERE delta < 0 AND created > ?1', start),
    tap: await c("SELECT COALESCE(-SUM(delta), 0) AS n FROM gemlog WHERE delta < 0 AND created > ?1 AND (reason LIKE 'tap:%' OR reason LIKE 'tapoff:%')", start),
    ads: await c("SELECT COALESCE(SUM(n), 0) AS n FROM feat WHERE d = ?1 AND k = 'ad_view'", Math.floor(now / (24 * H))),
    pend: await c("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending'"),
  };
  let y = {};
  try { y = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'odaily_v'").first('value')) || '{}') || {}; } catch { y = {}; }
  if (keep) await db.prepare("INSERT INTO settings (name, value) VALUES ('odaily_v', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(v)).run().catch(() => {});
  const ch = k => (y[k] > 0 ? ` (${v[k] >= y[k] ? '↑' : '↓'}${Math.abs(Math.round((v[k] / y[k] - 1) * 100))}%)` : '');
  return `📊 تقرير النهارده\n💵 $${v.usd} من ${v.pays} شحنة${ch('usd')}\n👥 ${v.act} نشط${ch('act')} · 🆕 ${v.nw} جديد` +
    (v.d1n ? ` · 🔁 رجع ${v.d1}/${v.d1n} من جداد امبارح` : '') + `\n💎 اتصرف ${v.spent} جوهرة (قوة الضغط ${v.tap}) · 🎬 ${v.ads} إعلان` + (v.pend ? `\n⏳ ${v.pend} طلب شحن مستني` : '');
}
export async function ownerCron(db, site, now) {
  await ownerSetup(db);
  const subs = await ownerDevices(db);
  if (!subs.length) return;
  const p = await ownerPrefs(db);
  if (p.daily) await ownerDaily(db, now, p);
  await ownerFlush(db, site);
}
// send what is queued now (also used by the panel's test button)
export async function ownerFlush(db, site) {
  await ownerSetup(db);
  const { results: q } = await db.prepare('SELECT id, t, url FROM owner_q WHERE sent = 0 ORDER BY id LIMIT 20').all();
  if (!q.length) return 0;
  const now = Date.now();
  const m = q.length === 1 ? { title: '🛎️ لوحة التحكم', body: q[0].t, url: q[0].url }
    : { title: `🛎️ ${q.length} تنبيهات جديدة`, body: q.map(r => r.t).join('\n').slice(0, 400), url: q[0].url };
  await db.batch([
    db.prepare("INSERT INTO settings (name, value) VALUES ('omsg', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify({ ...m, at: now })),
    db.prepare(`UPDATE owner_q SET sent = 1 WHERE id IN (${q.map(r => r.id).join(',')})`),
    db.prepare('UPDATE owner_subs SET pending = 1'),
    db.prepare('DELETE FROM owner_q WHERE created < ?1').bind(now - 30 * 24 * H),
  ]);
  const v = await vapid(db);
  let sent = 0;
  for (const { ep } of await ownerDevices(db)) {
    try {
      const r = await fetch(ep, { method: 'POST', headers: { TTL: '86400', Urgency: 'high', Authorization: await vapidAuth(v, ep, site), 'Content-Length': '0' } });
      if (r.status === 404 || r.status === 410) await db.prepare('DELETE FROM owner_subs WHERE ep = ?1').bind(ep).run();
      else if (r.ok) sent++;
    } catch { /* next time */ }
  }
  return sent;
}
// a message to a group of players: each device gets the text in its own language
export async function pushSegment(db, ids, ar, en, go) {
  await pushSetup(db);
  if (!ids.length) return 0;
  const now = Date.now(), pa = JSON.stringify({ k: 's', t: ar || en, go: go || '' }), pe = JSON.stringify({ k: 's', t: en || ar, go: go || '' });
  let n = 0;
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90), qs = part.map((_, j) => '?' + (j + 3)).join(',');
    const r = await db.batch([
      db.prepare(`UPDATE push_subs SET pending = ?1, pend_at = ?2 WHERE lang = 'en' AND player IN (${qs})`).bind(pe, now, ...part),
      db.prepare(`UPDATE push_subs SET pending = ?1, pend_at = ?2 WHERE lang != 'en' AND player IN (${qs})`).bind(pa, now, ...part),
    ]);
    n += r.reduce((a, x) => a + ((x.meta && x.meta.changes) || 0), 0);
  }
  return n;
}
