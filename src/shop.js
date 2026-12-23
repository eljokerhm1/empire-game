import { gemBonus, liveGet } from './admin.js';
// Gems, VIP, chests, name frames, announcements, payment requests and redeem codes.
// Gems are bought with real money, so every balance and every spend lives here on the server.
//
//   GET  /api/shop/config                          catalog, packs, payment methods
//   GET  /api/announcements                        active announcements
//   POST /api/shop/me        {id, token}           gems, VIP, frames, boost, your payment requests
//   POST /api/shop/pay       {id, token, pack, method, ref}   ask for gems after paying
//   POST /api/shop/redeem    {id, token, code}
//   POST /api/shop/vip       {id, token, tier}
//   POST /api/shop/vipday    {id, token}           the daily VIP gift
//   POST /api/shop/gift      {id, token, k}        a one-time gift (e.g. econ1)
//   POST /api/shop/chest     {id, token, kind}
//   POST /api/shop/frame     {id, token, frame}    buy (first time) or wear a frame; '' takes it off
//   POST /api/shop/announce  {id, token, text}
//   POST /api/shop/checkout  {id, token, pack, provider}  Ziina / PayPal: returns {url} to send the player to
//   POST /api/shop/confirm   {id, token}           check this player's open card payments and add the gems
// Admin (key):
//   POST /api/admin/pay/list      pending + recent requests
//   POST /api/admin/pay/decide    {id, ok}
//   POST /api/admin/methods/set   {methods: [{name, details}]}
//   POST /api/admin/codes/create  {gems, uses, count}
//   POST /api/admin/announce/remove {id}
//   POST /api/admin/autopay/set   {ziina, paypalId, paypalSecret, test}  '' keeps a key, '-' deletes it

import { pushBroadcast, pushUpdate, ownerAlert } from './push.js';
import { pppCfg, pppPct, priced, STARTER, starterCan, starterVip } from './price.js';
import { autoKeys, autoOn, saveAutoKeys, createCheckout, checkPaid, PayError } from './autopay.js';
import { playCfg, playOn, playCheck, playConsume, playTest, tokenId } from './play.js';

// Real-money packs (USD; shown converted for each currency).
export const PACKS = [
  { id: 'p100', gems: 100, usd: 0.99 },
  { id: 'p550', gems: 550, usd: 4.99 },
  { id: 'p1200', gems: 1200, usd: 9.99 },
  { id: 'p2600', gems: 2600, usd: 19.99 },
  { id: 'p7000', gems: 7000, usd: 49.99 },
];
const DAY = 86400000;
// Monthly tiers. VIP saves time and gives comfort and status; it must not buy first place.
// day = gems for the daily VIP gift (well under the price over a month), chest = the free daily chest.
export const VIP = {
  bronze: { gems: 120, days: 30, bonus: 8, offlineH: 6, day: 1, chest: '', adSkip: 1, energy: 10, chestFast: 0, guard: 0 },
  silver: { gems: 300, days: 30, bonus: 15, offlineH: 8, day: 3, chest: '', adSkip: 2, energy: 20, chestFast: 0, guard: 0 },
  gold: { gems: 800, days: 30, bonus: 25, offlineH: 12, day: 8, chest: 'bronze', adSkip: 4, energy: 35, chestFast: 25, guard: 25 },
  royal: { gems: 2000, days: 30, bonus: 40, offlineH: 24, day: 20, chest: 'silver', adSkip: 6, energy: 50, chestFast: 50, guard: 50 },
  // diamond: comfort and status on top of royal (managers, accountant, looks), not more income
  diamond: { gems: 4000, days: 30, bonus: 40, offlineH: 36, day: 40, chest: 'gold', adSkip: 8, energy: 60, chestFast: 60, guard: 60 },
};
const VIP_RANK = { '': 0, bronze: 1, silver: 2, gold: 3, royal: 4, diamond: 5 };
// Renewing while VIP still has <= VIP_EARLY_WIN days left adds VIP_EARLY_DAYS free days.
// vip_mo = months in a row (a buy within VIP_GRACE of the end keeps the streak; an upgrade does not count twice).
// Free trial: gold for TRIAL_H hours, once, for players seen on 2+ days who never had paid VIP;
// after it ends the first subscription is TRIAL_OFF % off for TRIAL_OFF_DAYS days.
export const VIP_EARLY_DAYS = 3, VIP_EARLY_WIN = 7, VIP_GRACE = 3, TRIAL_H = 24, TRIAL_OFF = 20, TRIAL_OFF_DAYS = 3;
// Each chest: list of [chance %, reward]. Rewards: cash = hours of the player's income,
// boost = income ×x for hours, lux = a luxury item index, gems = gems back.
export const CHESTS = {
  bronze: { gems: 50, odds: [[60, { cash: 0.5 }], [25, { cash: 2 }], [10, { boost: 2, hours: 1 }], [5, { gems: 80 }]] },
  silver: { gems: 150, odds: [[45, { cash: 3 }], [20, { cash: 8 }], [25, { boost: 2, hours: 3 }], [8, { lux: [1, 5, 9, 19] }], [2, { gems: 400 }]] },
  gold: { gems: 400, odds: [[35, { cash: 12 }], [20, { cash: 24 }], [25, { boost: 2, hours: 12 }], [15, { lux: [3, 7, 10, 14, 20] }], [5, { gems: 1200 }]] },
};
export const FRAMES = { fire: 150, neon: 200, diamond: 300, royal: 600 };
// frames won in events: worn when owned, never sold
const PRIZE_FRAMES = ['hilal', 'ny'];
// economy update (lower late-game multipliers): 50 gems for everyone who was already playing
const GIFTS = { econ1: { gems: 50, before: Date.parse('2026-12-14T16:00:00Z') } };
const OFFLINE_X2_GEMS = 20;

/* ---------- "what's new": game updates shown in the game and sent as a notification ---------- */
// go = where the "try it" button takes the player: a tab name or a key the game knows (am, ipo, pauc, fund, ern, mega, ctl)
//
// UPD_CODE is published by itself: each deploy adds the entries the database does not have yet (by key),
// and the cron sends ONE notification for the new ones (daytime in Cairo, at most once every 20 hours).
// To announce a new feature, add an entry here with a new key. Keep each text under 200 characters.
const UPD_CODE = [
  ['am1', 'am', '🏗️ مشاريع عربية عملاقة', 'موّل مع باقي اللاعبين مشاريع زي العاصمة الإدارية وقناة السويس، واللي يوصل لـ51% يستحوذ على المشروع. مكانها: العالم ← تحت.',
    '🏗️ Arab mega projects', 'Fund giant projects with other players; whoever reaches 51% takes control. Where: World tab, at the bottom.'],
  ['ipo1', 'ipo', '📈 ادرج شركتك في البورصة', 'لما شركتك توصل «شركة كبرى» تقدر تطرحها، واللاعبين يشتروا أسهمها ويقبضوا أرباح. اللي يجمع 51% يسيطر. مكانها: الشركات.',
    '📈 List your company', 'Once a company is "Major" you can list it; players buy shares and earn dividends, and 51% takes control. Where: Companies tab.'],
  ['pauc1', 'pauc', '🏛️ مزاد المشاريع الحكومية', 'كل أسبوع مشروع جديد في المزاد، وأعلى مزايدة تكسبه ويدّيها دخل على طول. مكانها: الشركات ← تحت.',
    '🏛️ Government project auction', 'A new project is auctioned every week; the top bid wins it for good. Where: Companies tab, at the bottom.'],
  ['fund1', 'fund', '💼 صناديق استثمار اللاعبين', 'استثمر في صندوق لاعب أغنى منك، وفلوسك تكبر مع ثروته لحد 3 أضعاف. مكانها: الشركات ← تحت.',
    '💼 Player investment funds', 'Put money in a richer player\'s fund and it grows with their wealth, up to 3×. Where: Companies tab, at the bottom.'],
  ['ern1', 'ern', '📊 تقارير الأرباح', 'كل يومين الشركات بتعلن أرباحها: راهن السهم هيطلع ولا ينزل. مكانها: البورصة.',
    '📊 Earnings reports', 'Every two days companies report earnings: bet whether the stock goes up or down. Where: Market tab.'],
  ['amcap1', 'am', '⚡ طاقة المشاريع العربية', 'كل مشروع عربي ليه طاقة، والكارت بيوريك حصتك مالية قد إيه منها والفلوس الجاية بتكسب كام. وزّع فلوسك على أكتر من مشروع. مكانها: العالم ← تحت.',
    '⚡ Arab mega project capacity', 'Each project has a capacity; its card shows how full your stake is and what new money earns. Spread your money. Where: World tab, at the bottom.'],
  ['paucw1', 'pauc', '⏱️ المزاد بيقولك هترجع فلوسك إمتى', 'تحت كل زرار مزايدة هتلاقي المبلغ هيرجعلك في قد إيه، وتحذير لو المزايدة ضخمة وعائدها ضعيف. مكانها: الشركات ← تحت.',
    '⏱️ Auction payback times', 'Each bid button now shows how long the bid takes to pay back, with a warning for huge low-return bids. Where: Companies tab, at the bottom.'],
  ['div1', 'ipo', '💹 أرباح الأسهم من دخل الشركة', 'توزيعات الأسهم بقت من دخل الشركة الحقيقي، والمسيطر بياخد مرة ونص. كارت كل شركة بيوريك السهم بيرجّع تمنه في قد إيه. مكانها: الشركات.',
    '💹 Dividends from real income', 'Dividends now come from each company\'s real income, and controllers get 1.5×. Each card shows how fast a share pays back. Where: Companies tab.'],
  ['tow1', 'ipo', '🚨 إنذار قبل الاستحواذ على شركتك', 'لو لاعب جمع 35% أو 45% من أسهم شركتك المدرجة هيوصلك إشعار وتحذير في كارت الشركة، عشان تلحق تشتري أسهمك تاني قبل ما يوصل 51%.',
    '🚨 Takeover warning', 'If a player gathers 35% or 45% of your listed company you get a notification and a warning on its card, so you can buy shares back before they hit 51%.'],
  ['ctl1', 'ctl', '👑 ترتيب المسيطرين', 'ترتيب جديد للاعبين المسيطرين على مشاريع عربية وشركات لاعبين، وشارة 👑 جنب اسمهم في الترتيب والشات. مكانها: الترتيب العام ← المسيطرين.',
    '👑 Controllers ranking', 'A new ranking of players who control Arab mega projects and other players\' companies, with a 👑 badge in the leaderboard and chat.'],
  ['coach1', 'coach', '🎓 مستشارك الشخصي', 'لو وقفت شوية ومش عارف تعمل إيه، مستشارك هيطلعلك بنصيحة: اشتري هنا، بيع هنا وخد مكسبك، أو جمّع لحاجة أكبر — ومع كل نصيحة درس صغير في أصول التداول والتكبير.',
    '🎓 Your personal adviser', 'If you pause and are not sure what to do next, your adviser pops up with a move: buy here, sell here and lock in your profit, or save for something bigger, each with a short trading lesson.'],
  ['ret1', 'lb', '📋 ملخص رجوعك وملخص أسبوعك', 'لما ترجع اللعبة بعد غياب هتلاقي ملخص باللي حصل لأسهمك وأكتر سهم طلع في سوقك، ومستشارك يجهّزلك أول خطوة. وكل جمعة هيوصلك إشعار بثروتك كبرت قد إيه وترتيبك في بلدك.',
    '📋 Return and weekly summaries', 'Back after a break? See what your stocks did, your market\'s top mover and your adviser\'s first move. Each week a notification shows how your wealth grew and your rank in your country.'],
  ['ref2', 'share', '🤝 دعوة الصحاب بقت أحسن', 'دلوقتي لما صاحبك يوصل مليار هتاخد 100 جوهرة كمان، وهيوصلك إشعار أول ما يدخل وأول ما مكافأتك تجهز. وفي زرار مشاركة جديد. مكانها: ادعي صحابك.',
    '🤝 Better friend invites', 'When your friend reaches a billion you now get 100 more gems, and you get a notification when they join and when your reward is ready. There is a new share button too.'],
  ['streak1', 'daily', '🔥 سلسلة أيام الدخول', 'كل يوم تدخل فيه سلسلتك بتكبر 🔥 وفيه مكافآت كبيرة في يوم 3 و7 و14 و30 و60 و100. ولو فوّت يوم تقدر تنقذ سلسلتك بالجواهر. مكانها: المكافآت اليومية.',
    '🔥 Login streak', 'Every day you play your streak grows 🔥, with big rewards on days 3, 7, 14, 30, 60 and 100. Miss a day and you can save your streak with gems. Find it in Daily rewards.'],
  ['chattr1', 'chat', '🌐 ترجمة الشات', 'الشات بقى بيترجم لوحده: رسايل الإنجليزي تظهرلك بالعربي والعكس. اضغط «عرض الأصل» تشوف الكلام الأصلي، وتقدر تقفل الترجمة التلقائية من زرارها تحت الشات.',
    '🌐 Chat translation', 'Chat now translates by itself: Arabic messages show in English for you and the other way round. Tap «show original» to see the original words, or turn auto-translate off below the chat.'],
  ['card2', 'card', '📸 صورة إمبراطوريتي', 'صورة جاهزة بثروتك وترتيبك وسلسلتك 🔥، بمقاس بوست أو ستوري للحالة. فيها لينك دعوتك، فأي صاحب يدخل منها بتكسبوا جواهر. مكانها: ملفك ← صورة إمبراطوريتي.',
    '📸 My empire card', 'A ready image with your wealth, rank and streak 🔥, as a post or a story. It carries your invite link, so friends who join from it earn you gems. Find it in your profile.'],
  ['first1', 'vip', '🎁 عرض أول شحنة', 'أول شحنة ليك بتاخد فيها ضعف الجواهر، مرة واحدة بس. الباقات في المتجر.',
    '🎁 First top-up offer', 'Your first top-up brings double gems, one time only. Find the packs in the Shop.'],
  ['sup1', 'sup', '🛟 الدعم الفني جوه اللعبة', 'عندك مشكلة أو اقتراح؟ دوس زرار 🛟 الدعم وابعتلنا، وهنرد عليك جوه اللعبة ويوصلك إشعار بالرد.',
    '🛟 Support in the game', 'A problem or an idea? Tap 🛟 Support and send it to us; we answer inside the game and you get a notification.'],
  ['fr1', 'soc', '👥 أصحابي والشات الخاص', 'ضيف أي لاعب صاحب من بروفايله، وشوف مين أونلاين، وكلمه خاص 💬 أو ادعمه 🤝. هتلاقيهم في «المجتمع» ← «أصحابي».',
    '👥 Friends and private chat', 'Add any player as a friend from their profile, see who is online, chat privately 💬 or support them 🤝. Find them in Community → My friends.'],
  ['today1', 'lb', '🔥 أبطال اليوم', 'ترتيب جديد كل يوم حسب نسبة نموك من أول النهارده، فأي حد يقدر يطلع الأول. وكمان بقيت تشوف عدد المتصلين دلوقتي 🟢.',
    '🔥 Today\'s champions', 'A new board every day, ranked by how much you grew since the day started, so anyone can top it. You can also see how many players are online 🟢.'],
  ['tapcup2', 'home', '🏆 دوريات بطولة الضغط', 'البطولة بقت 3 دوريات: 🌱 المبتدئين و⚡ المحترفين و👑 العمالقة، كل واحد بيتنافس مع اللي في مستواه وكل دوري ليه جوايزه. وهيوصلك إشعار لو حد عدّاك!', '🏆 Tap cup leagues', 'The cup now has 3 leagues: 🌱 Rookie, ⚡ Pro and 👑 Giants. You play against players at your level and each league has its own prizes. You also get a note when someone passes you!'],
  ['viphub1', 'home', '👑 كل مميزات VIP في مكان واحد', 'دوس على شارة VIP اللي على كارتك تشوف كل مميزاتك وزرار لكل ميزة: الهدية اليومية، مساعد الضغط، المكافآت من غير إعلانات، الرادار وشات VIP.', '👑 All VIP perks in one place', 'Tap the VIP badge on your card to see every perk with a button for each: daily gift, auto-tapper, ad-free rewards, radar and VIP chat.'],
  ['inst2', 'home', '📲 تثبيت اللعبة بقى أسهل', 'زرار التثبيت بقى يشرحلك الخطوات حسب موبايلك، ولو فاتح من فيسبوك أو تيك توك يفتحلك اللعبة في المتصفح عشان تثبتها.', '📲 Installing the game is easier', 'The install button now shows steps for your phone, and if you opened from Facebook or TikTok it helps you open the game in your browser to install it.'],
  ['vip2', 'vipp', '👑 VIP بقى أحسن', 'جدّد قبل ما الباقة تخلص وخد 3 أيام هدية، وشارة شهورك ورا بعض، ولكل باقة لون اسم في الشات والترتيب وإطار لصورتك وشكل مميز لكارتك.', '👑 VIP got better', 'Renew before your plan ends for 3 free days, a months-in-a-row badge, and each plan now gives a name colour in chat and rankings, an avatar ring and a special card look.'],
  ['paper1', 'home', '📰 جريدة الإمبراطورية', 'كل يوم المغرب بتنزل جريدة فيها أخبار اللعبة الحقيقية: مين على القمة، مين طاير، الاستحواذات والشركات الجديدة. تلاقيها في الرئيسية، ويمكن اسمك يطلع فيها!', '📰 Empire Daily', 'Every evening a paper with real news from the game: who is on top, who is flying, takeovers and new companies. Find it on Home, your name might be in it!'],
  ['adv1', 'home', '💡 المستشار المالي', 'مستشار ذكي بيبص على أرقام لعبتك ويقولك تشتري إيه وتحوّش لإيه عشان تكبر أسرع. نصيحتين في اليوم ببلاش، ولحد 30 مع VIP. تلاقيه في الرئيسية.', '💡 Money advisor', 'A smart advisor looks at your game numbers and tells you what to buy or save for to grow faster. 2 tips a day free, up to 30 with VIP. Find it on Home.'],
  ['dom1', 'home', '🌐 عنوان جديد للعبة', 'اللعبة بقت على wealth-empires.com — أسهل في الحفظ والمشاركة، ولعبتك بتتنقل معاك لوحدها. لو مثبّتها على الموبايل، ثبّتها تاني من العنوان الجديد.', '🌐 New game address', 'The game now lives at wealth-empires.com: easier to remember and share, and your game moves with you. If you installed it on your phone, install it again from the new address.'],
  ['ccup1', 'lb', '🌍 كأس الدول', 'كل أسبوع البلاد بتتنافس: نمو ثروتك الأسبوع ده = نقط لبلدك. لاعيبة البلد الكسبانة بياخدوا جواهر. الترتيب فوق لوحة الترتيب.', '🌍 Country Cup', 'Every week countries compete: your wealth growth this week = points for your country. Players of the winning country get gems. See it on top of the leaderboard.'],
  ['rlink1', 'share', '🔗 لينك دعوة قصير', 'لينك الدعوة بقى قصير وباسمك، زي wealth-empires.com/r/karim. سهل تحطه في البايو، وتقدر تغيّر اسمه من «تحدَّ أصدقاءك».', '🔗 Short invite link', 'Your invite link is now short and has your name, like wealth-empires.com/r/karim. Easy to put in your bio, and you can change it in «Challenge friends».'],
  ['vid1', 'share', '🎬 فيديو إمبراطوريتي', 'اعمل فيديو 10 ثواني لإمبراطوريتك بلينكك وانشره على تيك توك أو الستوري. تلاقيه تحت صورة الثروة في «تحدَّ أصدقاءك».', '🎬 My empire video', 'Make a 10-second video of your empire with your link and post it on TikTok or your story. Find it under the wealth card in «Challenge friends».'],
  ['ny1', 'home', '🎆 حدث رأس السنة', 'عدّاد لليلة رأس السنة في الصفحة الرئيسية، و12 بالليل: ألعاب نارية + هدية جواهر + تحدي السنة الجديدة وجايزته إطار 🎆 وجواهر.', '🎆 New Year event', 'A New Year countdown on Home. At midnight: fireworks, a gem gift and the New Year challenge with the 🎆 frame and gems as prizes.'],
  ['nmcard1', 'vip', '🪪 كارت تغيير الاسم', 'اسمك بتختاره وانت بتعمل الحساب، وليك تغيير واحد مجاني بعده. لو عايز تغيّره تاني اشتري «كارت تغيير الاسم» بالجواهر من المتجر، تبويب الإطارات.', '🪪 Name change card', 'You pick your name when you make your account, and get one free change after that. To change it again, buy a «Name change card» with gems in the shop, Frames tab.'],
  ['cndl1', 'mkt', '🕯️ البورصة بالشموع', 'رسومات الأسهم بقت شموع: الخضرا يعني السهم طلع والحمرا يعني نزل، والخط الرفيع أعلى وأقل سعر. وزرار «اشتري» في رادار السوق بيفتحلك السهم على طول.', '🕯️ Candlestick charts', 'Stock charts are candles now: green means the price went up, red means it went down, the thin line shows the high and low. The radar «Buy» button now opens the stock.'],
  ['acct2', 'home', '🔐 دخول أسهل', 'تقدر تدخل حسابك باسم المستخدم أو بالإيميل أو رقم الموبايل اللي سجلت بيهم، والموبايل بيعرض يحفظلك كلمة السر.', '🔐 Easier login', 'Log in with your username, or the email or phone number you signed up with, and your phone offers to save the password.'],
  ['lic1', 'biz', '🗂️ أوراقك الرسمية وزيارات مفاجئة', 'الجهات الرقابية بقت تزورك أكتر وتراجع أوراقك: السجل التجاري والبلدية والضرايب والتأمينات والدفاع المدني. جدّدها من قسم المشاريع، والمنتهي = مخالفة أو محكمة.', '🗂️ Official papers and surprise visits', 'Regulators visit more often now and check your papers: trade register, municipality, tax, insurance and civil defence. Renew them in Projects; expired means a fine or court.'],
  ['gems1', 'vip', '💎 فايدة أكبر للجواهر', 'استنى أقل: افتح الخزنة أو خلّص العقد والصفقة أو املأ طاقة الضغط بالجواهر. وفيه مميزات بالجواهر بس: خانة خزنة وصفقة رابعة، خزنات أسرع، وأوامر أكتر.', '💎 More from your gems', 'Wait less: open a chest, finish a contract or a deal, or refill tap energy with gems. Plus gems-only perks: a 4th chest and deal slot, faster chests, more orders.'],
  ['gems2', 'vip', '🛡️ درع وديكور ومدير ذهبي', 'درع بيحمي سلسلة المكافأة اليومية لو فوّت يوم، ومدير ذهبي بيشتري المشاريع والتطويرات لوحده، وديكور لمدينتك يشوفه كل اللي يزور صفحتك. كله بالجواهر.',
    '🛡️ Shields, decor and a golden manager', 'A shield keeps your daily streak if you miss a day, a golden manager buys projects and upgrades by itself, and decor for your city that visitors see. All with gems.'],
  ['gems3', 'vip', '🛒 عرض الأسبوع بالجواهر', 'كل اتنين ميزة أو ديكور بخصم 30% في المتجر. وجديد: «فلوس الغياب أطول» 6 ساعات زيادة، ومحامي النجوم في المحكمة الاقتصادية بالجواهر.',
    '🛒 Deal of the week', 'Every Monday one perk or decoration is 30% off in the shop. New too: longer away earnings (+6 hours) and a star lawyer for gems at the economic court.'],
  ['clan1', 'clan', '🚩 علم التحالف', 'في «تحالفي»: الأعضاء بيجمعوا جواهر سوا ويفتحوا علم للتحالف، والزعيم يرفعه جنب اسم التحالف في الترتيب وفي صفحات الأعضاء.',
    '🚩 Alliance flag', 'In «My alliance»: members put gems in together to open a flag, and the leader raises it next to the alliance name on the board and in members\' profiles.'],
  ['decg1', 'soc', '🎁 اهدي صاحبك ديكور', 'افتح صفحة أي حد من أصحابك واضغط «اهديه ديكور»: يظهر في مدينته وفي صفحته، وهيوصله إشعار إنك بعتهوله.',
    '🎁 Gift a friend a decoration', 'Open a friend\'s profile and tap «Gift a decoration»: it shows in their city and profile, and they get a note that it came from you.'],
  ['qz1', 'qz', '🧠 مسألة اليوم', 'كل يوم سؤال فلوس جديد في الرئيسية. جاوب صح وخد 3 💎، وكل 7 أيام صح ورا بعض +10 💎 كمان. وكل إجابة معاها شرح ولينك للدليل.', '🧠 Question of the day', 'A new money question on Home every day. Answer right for 3 💎, and every 7 right days in a row adds 10 💎. Each answer comes with a short lesson.'],
  ['mnt1', 'mnt', '🎓 المرشد', 'اللاعب الجديد يختار مرشد خبير في أول 3 أيام، وبيبقوا أصحاب. كل ما الجديد يوصل مرحلة الاتنين ياخدوا جواهر. عندك مليار؟ خليك متاح كمرشد من كارت الرئيسية.', '🎓 Mentors', 'New players pick an experienced mentor in their first 3 days and become friends. Both get gems at each step. Over a billion? Become a mentor from the Home card.'],
  ['alb1', 'alb', '📸 ألبوم المعالم', 'اجمع 24 كارت لمعالم في 4 مجموعات من المكافآت والمهام والصفقات ووقت اللعب. كل مجموعة كاملة = +3% دخل دايم، والكل = +8% كمان. الكروت المكررة بتتبدل.', '📸 Landmarks album', 'Collect 24 landmark cards in 4 sets from rewards, missions, deals and play time. Each full set = +3% income for good, all sets = +8% more. Spares can be swapped.'],
  ['prd1', 'prd', '🔮 توقعات البورصة', 'كل يوم في الرئيسية: توقّع 3 أسهم هتطلع ولا هتنزل بعد 24 ساعة. كل توقع صح = 1 💎، والتلاتة صح +2 💎. من غير رهان.', '🔮 Market predictions', 'Every day on Home: guess if 3 stocks will be up or down in 24 hours. 1 💎 per right guess, +2 💎 for all 3. No betting.'],
  ['rush1', 'rush', '🍳 ساعة الذروة', 'لعبة 30 ثانية في الرئيسية: اخدم الزباين بسرعة قبل ما صبرهم يخلص. مرتين في اليوم، وعلى قد ما تخدم بتكسب فلوس.', '🍳 Rush hour', 'A 30-second game on Home: serve customers before they lose patience. Twice a day; the more you serve, the more you earn.'],
  ['glb1', 'glb', '🌍 حدث نهاية الأسبوع', 'من الجمعة للأحد: كل اللاعيبة بيبنوا مشروع واحد مع بعض. حط طوبك، وكل مرحلة نوصلها بتدّي كل البنائين جواهر.', '🌍 Weekend event', 'Friday to Sunday: all players build one project together. Add your bricks; every stage reached pays gems to all builders.'],
  ['wx1', 'wx', '🌦️ طقس مدينتك', 'كل يوم طقس جديد لمدينتك بيغيّر دخل المشاريع: الحر بيزود العصاير، والمطر بيزود التوصيل والمطاعم. شوف النهارده وبكرة من الرئيسية.', '🌦️ City weather', 'Every day brings new weather that changes project income: heat helps drink stands, rain helps delivery and restaurants. See today and tomorrow on Home.'],
  ['sty1', 'sty', '📖 قصة الأسبوع', 'قصة جديدة كل أسبوع في 5 فصول، فصل بيفتح كل يوم من الاتنين للجمعة. كل فصل فيه مهمة وجايزة، والفصل الأخير 10 💎.', '📖 Story of the week', 'A new story every week in 5 chapters, one a day Monday to Friday. Each chapter has a task and a reward; the last one gives 10 💎.'],
  ['chr1', 'chr', '🤲 حملات الخير', 'اتبرع بفلوس اللعبة لمدرسة أو مستشفى أو بير مية. كل 5 تبرعات بتبني المبنى في مدينتك: +1% دخل على طول ولقب «فاعل خير» في صفحتك.', '🤲 Charity campaigns', 'Give game cash to a school, hospital or well. Every 5 gifts build it in your city: +1% income for good and a Good Samaritan title.'],
  ['brd1', 'brd', '🏷️ علامتك التجارية', 'سمّي شركتك واختار شعار ولون من الرئيسية. البراند بيظهر فوق مدينتك وفي صفحتك، وأول مرة ببلاش.', '🏷️ Your brand', 'Name your company and pick a logo and colour on Home. Your brand shows over your city and on your profile. The first one is free.'],
  ['exp1', 'exp', '🌍 خطوط التصدير', 'في «المشاريع»: صدّر بضاعتك لـ 6 دول بالبحر أو الجو. الأسعار بتتغير كل يوم، والبحر مكسبه أكتر بس فيه عواصف وجمارك.', '🌍 Export lines', 'In Businesses: ship goods to 6 countries by sea or air. Prices change daily; sea pays more but storms and customs can hit.'],
  ['tdb1', 'td', '📋 لوحة النهارده', 'كل حاجات اليوم في لوحة واحدة على الرئيسية: تشوف إيه اللي خلص بعلامة ✓ وإيه اللي فاضل بنقطة حمرا. دوس الأيقونة تفتحها.', '📋 Today board', 'All of today\'s tasks in one board on Home: ✓ for done, a red dot for what is left. Tap an icon to open it.'],
  ['myr1', 'myr', '🏛️ انتخابات العمدة', 'كل أسبوع أغنى 5 في بلدك بيترشحوا. صوّت (+2 💎)، واللي يكسب يبقى العمدة ويختار ميزة لكل لاعيبة البلد الأسبوع الجاي.', '🏛️ Mayor election', 'Each week the 5 richest in your country run. Vote (+2 💎); the winner becomes mayor and picks a perk for every player of the country next week.'],
  ['frn1', 'frn', '🏪 فروع البراند', 'افتح فرع للبراند بتاعك في مدينة صاحبك: انت تكسب +2% دخل وهو +2% عن كل فرع، ويافطتك تظهر في مدينته.', '🏪 Brand branches', 'Open a branch of your brand in a friend\'s city: +2% income for you and +2% for them per branch, and your sign shows in their city.'],
  ['hg1', 'hg', '🤝 فِصال الموردين', 'كل يوم مورّد بيعرض يقلّل مصاريف التشغيل 20% لمدة 12 ساعة. فاصل معاه 3 جولات، بس لو زوّدتها ممكن يزعل ويمشي!', '🤝 Supplier haggle', 'Every day a supplier offers to cut running costs 20% for 12 hours. Haggle over 3 rounds, but push too hard and he walks away!'],
  ['fb1', 'fb', '⚽ دوري البيزنس', '8 فرق وماتش كل يوم الساعة 8 بالليل. ارعى فريق للأسبوع: كل فوز بفلوس، ولو كسب الدوري تاخد 8 💎.', '⚽ Business league', '8 teams, a match every day at 8 PM. Sponsor a team for the week: every win pays, and 8 💎 if it wins the league.'],
  ['iv1', 'iv', '🎤 لقاء صحفي', 'صحفي بيسألك 3 أسئلة كل يوم. الإجابات الكويسة بتحسّن صورة شركتك: لحد +10% دخل لمدة 6 ساعات.', '🎤 Press interview', 'A reporter asks you 3 questions every day. Good answers lift your company\'s image: up to +10% income for 6 hours.'],
  ['brd2', 'lb', '🏷️ شعار البراند في الترتيب', 'شعار البراند بتاعك بقى بيظهر جنب اسمك في الترتيب العام وعلى شركتك في البورصة.', '🏷️ Brand logo on the boards', 'Your brand logo now shows next to your name on the leaderboard and on your listed company.'],
  ['tdpn1', 'td', '🔔 تذكير لوحة النهارده', 'لو الإشعارات شغالة: الساعة 8:30 بالليل هيوصلك تذكير بعدد الحاجات اللي لسه فاضلة في لوحة النهارده.', '🔔 Today board reminder', 'With notifications on, at 8:30 PM you get a reminder of how many things are still left on today\'s board.'],
  ['yr1', 'yr', '🎁 حصاد سنتك 2026', 'كارت سنتك في اللعبة جاهز على الرئيسية: أيام اللعب، أعلى ثروة، الشحنات، المبارزات وغيرها. شاركه مع أصحابك!', '🎁 Your 2026 in review', 'Your year card is ready on Home: days played, best wealth, shipments, duels and more. Share it with your friends!'],
  ['du1', 'duel', '⚔️ المبارزات', 'اتحدى صاحبك 24 ساعة: اللي ثروته تكبر بنسبة أكبر يكسب 5 💎 ولقب «كسب مبارزة». من بروفايل صاحبك أو من لوحة النهارده.', '⚔️ Duels', 'Challenge a friend for 24 hours: biggest wealth growth wins 5 💎 and a «Duel winner» title. From a friend\'s profile or the Today board.'],
  ['cal1', 'cal', '📅 تقويم الأحداث', 'كل المواعيد في شاشة واحدة: ماتش الدوري، حدث الويكند، العمدة والبطولات. دوس 🔔 فكّرني ويوصلك إشعار قبلها. تحت لوحة النهارده', '📅 Events calendar', 'Every timed event in one place: league match, weekend event, mayor and cups. Tap 🔔 Remind me for a notice before it starts. Under the Today board'],
  ['cb1', 'boss', '🐋 وحش التحالف الأسبوعي', 'كل أسبوع شركة منافسة بتهاجم تحالفك. اضربوها مع بعض 3 مرات في اليوم، وكل مرحلة توقع من الـ3 بتدّي جواهر لكل اللي شارك. في تاب تحالفي', '🐋 Weekly alliance boss', 'Every week a rival corporation attacks your alliance. Hit it together, 3 times a day; each of its 3 stages that falls pays gems to everyone who helped. In My alliance'],
  ['at1', 'alb', '🔁 بدّل كروت الألبوم مع أصحابك', 'عندك كارت مكرر؟ بدّله مع صاحبك بكارت ناقصك من نفس الندرة. افتح الألبوم من لوحة النهارده ← «بدّل مع صاحب»، أو من بروفايل صاحبك.', '🔁 Swap album cards with friends', 'Got a spare card? Swap it with a friend for a card you are missing, same rarity. Open the album from Today → «Swap with a friend», or from a friend\'s profile.'],
  ['logo1', 'home', '👑 شعار جديد للإمبراطورية', 'شكل جديد للعبة: شعار ذهبي جديد للأيقونة والموقع. على أندرويد الأيقونة بتتحدث لوحدها، وعلى آيفون امسحها من الشاشة وضيفها تاني عشان يظهر الجديد.', '👑 A new look for the empire', 'New golden logo for the app icon and the site. On Android the icon updates by itself; on iPhone remove it from the Home Screen and add it again to see the new one.'],
  ['gg1', 'home', '🔐 ادخل بجيميل بضغطة', 'مش لازم تفتكر باسورد: ادخل بحساب جوجل من شاشة الدخول. لو حسابك متسجل بنفس الجيميل، هيدخلك عليه هو ويتربط بجوجل.', '🔐 Sign in with Google', 'No password to remember: sign in with your Google account. If your account uses the same Gmail, it signs you in to it and links Google.'],
  ['onl1', 'home', '🟢 مين أونلاين دلوقتي', 'في الرئيسية هتلاقي عدد اللاعيبة الفاتحين وأعلام بلادهم. دوس عليها تشوف أساميهم ومين من بلدك، وتضيف أي حد صاحبك بضغطة.', '🟢 Who is online now', 'Home shows how many players are on and their flags. Tap it to see names, who is from your country, and add anyone as a friend.'],
  ['fm1', 'mkt', '👔 مديرين محافظ ومحاسبين', 'في البورصة عيّن مدير يتاجر بفلوسك كل 20 دقيقة (مش دايماً بيكسب!). وفي الضرايب عيّن محاسب يقلل المصاريف والضرايب مقابل مرتب.', '👔 Portfolio managers and accountants', 'In Markets, hire a manager who trades your money every 20 min (not always right!). In Taxes, an accountant cuts costs and tax for a salary.'],
  ['vip3', 'vipp', '👑 VIP بقى 5 مستويات', 'برونزي وفضي وذهبي وملكي وماسي، وكل مستوى بسعره ومميزاته: أماكن مديرين أكتر وعمولة أقل ومكتب محاسبة وشكل الماس.', '👑 VIP now has 5 levels', 'Bronze, Silver, Gold, Royal and Diamond, each with its price and perks: more manager places, lower fees, an accounting firm, diamond looks.'],
  ['calm1', 'home', '🧘 لعب أهدى', 'الشبابيك اللي بتطلع لوحدها بقت بتستنى دورها ومابتقطعش ضغطك، والرسايل بتظهر ورا بعض بدل ما تتزحم.', '🧘 Calmer play', 'Windows that pop up by themselves now wait their turn and never cut into your tapping, and messages show one after another.'],
  ['bk1', 'home', '🧾 الديون والإفلاس', 'غرامة أو قرض مش قادر تسدده بقى دين بيكبر 1% كل ساعة وليه 24 ساعة. سدده أو اعمل تسوية، وإلا هتفلس وتخسر نص مشاريعك وتبدأ من تاني.', '🧾 Debts and bankruptcy', 'A fine or loan you cannot pay becomes a debt that grows 1% an hour, due in 24 h. Pay or settle it, or go bankrupt: lose half your projects and start again.'],
  ['fbl1', 'fb', '⚽ دوري بلدك', 'دوري البيزنس بقى بفرق من مدن بلدك! ولما ثروتك تكبر يفتحلك دوري أوروبا ودوري العالم. ارعى فريق واكسب كل جولة.', '⚽ Your country league', 'The business league now has teams from cities in your country! As you get richer, the European and World leagues open. Sponsor a team and win each round.'],
  ['call2', 'home', '📞 متصلين جداد', 'شخصيات المكالمات اتجددت: نوجا لايف بلوجرة اللايفات، وريكس صاحب مصانع الروبوتات، وحكايات جديدة لباقي المتصلين. ردّ على المكالمة الجاية وشوف مين.', '📞 New callers', 'The phone callers got a refresh: Skye Rivers the luxury vlogger, Rex the robot-factory owner and new stories for the rest. Answer your next call and see who it is.'],
  ['nb2', 'biz', '🔕 رسايل أقل', 'لما تشتري نفس المشروع تاني بيظهر «+1» صغير فوق الزرار بدل رسالة كل مرة، و«جنون النقر» بيقولك مرة واحدة بس.', '🔕 Fewer pop-ups', 'Buying the same project again shows a small «+1» over the button instead of a message each time, and «tap frenzy» tells you only once.'],
  ['nb1', 'home', '🌱 بداية أسهل', 'اللاعب الجديد بيبدأ بشاشة بسيطة: الكاش والعملة والمشاريع بس. 10 ضغطات تكفي أول كشك، والشرح بيوديك للمكان الصح. وبعد شوية بيظهر الباقي.', '🌱 An easier start', 'New players start on a simple screen: cash, the coin and projects. 10 taps buy the first kiosk and the guide points the way. The rest appears a few minutes later.'],
  ['mgr9', 'mgr', '🤖 المديرين بيكمّلوا شغلهم', 'لما ترجع للعبة بعد غياب، المديرين بيعوّضوا اللي فاتهم: جولة لكل ربع ساعة لحد 10 جولات، وبيقولولك عملوا كام حاجة واستثمروا قد إيه.', '🤖 Managers catch up', 'When you come back, your managers make up for the time away: one round per 15 minutes, up to 10, and tell you how many moves they made and how much they invested.'],
  ['hold4', 'co', '🏛️ المدير العام بيعيّن المديرين', 'لو الكاش الواقف كتير، المدير العام بتاع الشركة القابضة يقدر يقرر بالذكاء الاصطناعي إنه يعيّن ويطوّر المديرين المستثمرين، في حدود نص الكاش.', '🏛️ The GM hires managers', 'With lots of idle cash, your holding GM can decide with AI to hire and upgrade the investing managers, using at most half your cash.'],
  ['mgr8', 'mgr', '💰 المديرين بيستثمروا الكاش الواقف', 'لما الكاش يعدّي 35% من ثروتك، المديرين بيصرفوا ميزانية أكبر لحد 4 أضعاف، في حاجات بترجّع تمنها في 7 أيام. ومعاه زرار يعيّن ويطوّر المديرين المستثمرين مرة واحدة.', '💰 Managers invest idle cash', 'When cash is over 35% of your wealth, managers spend a bigger budget (up to x4) on what pays back within 7 days. Plus one button to hire and upgrade the investing managers.'],
  ['nw3', 'home', '🏦 ثروتك متقسمة', 'دوس على «ثروتك كلها» تحت الكاش وشوف ثروتك فين: كاش، مشاريع، أسهم، شركات، فخامة، عقارات، العالم. ومعاها رسم لآخر 24 ساعة وزرار يوديك لكل قسم.', '🏦 Wealth breakdown', 'Tap «Total wealth» under your cash to see where it sits: cash, projects, stocks, companies, luxury, real estate, world. With a 24h chart and a button to each part.'],
  ['nw2', 'home', '🏦 عداد الثروة اتصلح', 'ثروتك بقت بتحسب الفلوس اللي في الصفقات والشحنات، فمبقتش بتنزل فجأة لما المديرين يستثمروا. والرقم الكبير اسمه «الكاش اللي معاك» وتحته «ثروتك كلها». ومدير المشاريع مبقاش يصرف على مشاريع مش بترجّع تمنها.', '🏦 Wealth counter fixed', 'Your wealth now counts money in deals and shipments, so it no longer drops when managers invest. The big number is your cash and below it your total wealth. The projects manager no longer buys projects that never pay back.'],
  ['wx2', 'mgr', '🌦️ مدير المشاريع بيتابع الجو', 'مدير المشاريع بقى بيشتري المشاريع اللي الجو مكبّر دخلها النهارده وبكرة الأول، ومن المستوى 3 بيبيع المشروع اللي الجو موقّفه يومين لو بيعه أكسب. وكل المديرين ليهم زرار إيقاف وتشغيل، والمدير العام للشركة بقى بالجواهر كمان.', '🌦️ The projects manager follows the weather', 'The projects manager buys what the weather boosts today and tomorrow first, and from level 3 sells a kind slowed two days when selling pays more. Every manager has on/off, and company general managers can be hired with gems.'],
  ['hold3', 'co', '🧠 المدير العام بياخد قرارات', 'المدير العام للقابضة بقى يقرر بالذكاء الاصطناعي: يستثمر في أحسن قطاع، يبيع السهم الخسران، يرفد الخاين. وتقدر تخليه يقرر لوحده كل 6 ساعات.', '🧠 The general manager decides', 'The holding general manager now decides with AI: invest in the best sector, sell a losing stock, fire a traitor. He can decide by himself every 6 hours.'],
  ['wld2', 'world', '🌐 31 دولة في 6 قارات', 'التوسع الدولي بقى 31 دولة: أوروبا وآسيا وأفريقيا والأمريكتين وأوقيانوسيا والعالم العربي. ومدير التوسع بيفتح شركات ويشتري رخص دول جديدة لوحده. لقب جديد عند 15 دولة.', '🌐 31 countries on 6 continents', 'Global expansion now has 31 countries on 6 continents. The expansion manager opens companies and buys new country licenses by himself. New title at 15 countries.'],
  ['trd2', 'mgr', '📈 أسهم أكتر لمدير التداول', 'مدير التداول بقى يمسك أسهم أكتر في نفس الوقت حسب الـ VIP: فضي 4، ذهبي 5، ملكي 7، ماسي 10.', '📈 More stocks for the trading manager', 'The trading manager holds more stocks at once by VIP: silver 4, gold 5, royal 7, diamond 10.'],
  ['hold2', 'co', '📈 القابضة بقت فاكرة', 'لوحة القابضة بتسجّل دخل كل قطاع كل نص ساعة، وبتوريك خط صغير وسهم: القطاع ده بيكبر ولا بيقل من امبارح.', '📈 The holding remembers', 'The holding board saves each sector income every 30 minutes and shows a small line and arrow: growing or shrinking since yesterday.'],
  ['mgr5', 'mgr', '🧑‍💼 مديرين للشركات والعقارات والعالمي', '4 مديرين جداد في «مديرين الأعمال»: مدير الشركات بيوسّع ويعيّن ويفتح فروع، مدير العقارات بيبني ويشتري أراضي، ومدير للشركات العالمية ومدير للمشاريع الكبرى. بالكاش أو بالجواهر.', '🧑‍💼 Managers for companies, real estate and the world', '4 new business managers: companies (expand, hire, branches), real estate (build, buy land), world companies and mega projects. Cash or gems.'],
  ['hold1', 'co', '🏛️ الشركة القابضة', 'أسّس شركة قابضة وجمّع تحتها كل شركاتك واستثماراتك. كل قطاع بإدارته، وكل وحدة متقيّمة: كسبانة ولا ضعيفة، ومدير عام بالذكاء الاصطناعي بيكتبلك تقرير.', '🏛️ Holding company', 'Found a holding company with all your companies and investments under it. Each sector has its management, each unit a rating, and an AI general manager writes you a report.'],
  ['mgr3', 'mgr', '📋 تقرير المديرين النهارده', 'فوق شاشة «مديرين الأعمال» بقى فيه تقرير: كل مدير عمل كام عملية النهارده، صرف قد إيه، رجّعلك قد إيه، وقد إيه لسه شغال، والمكسب أو الخسارة.', '📋 Managers today', 'The business managers screen now opens with a report: how many actions each manager took today, what he spent, what came back, what is still running, and the profit or loss.'],
  ['hr2', 'co', '🕵️ جواسيس وحرامية في شركاتك', 'المدير العام بقى يرفد ويعيّن على حسب الخبرة والأداء. وخلي بالك: فيه جواسيس بيسرّبوا أسرارك وحرامية بيسرقوا من الفروع. اعمل تحقيق واكشفهم، وارفدهم أو حوّل الجاسوس لعميل مزدوج.', '🕵️ Spies and thieves in your companies', 'The general manager now hires and fires by experience and performance. Watch out: spies leak your secrets and thieves steal from branches. Investigate, then fire them or turn a spy into a double agent.'],
  ['exw1', 'mgr', '🌍 التصدير للعالم كله + مدير التصدير', 'خطوط التصدير بقت لـ 29 دولة في 4 مناطق، و3 أسواق نار كل يوم. ومدير خطوط التصدير الجديد بيشحن ويستلم لوحده، وفي المستوى التالت بيفتحلك خط زيادة.', '🌍 Exports to the whole world + export manager', 'Export lines now reach 29 countries in 4 regions, with 3 hot markets a day. The new export lines manager ships and collects by himself, and level 3 adds one more line.'],
  ['dvm1', 'mgr', '🤖 مدير صفقات الاستثمار', 'مدير جديد في «مديرين الأعمال»: بيبدأ أحسن صفقة استثمار لوحده وبيستلم نتيجتها. المستوى التالت بياخد الصفقات الجريئة كمان ومعاها تأمين. بالكاش أو بالجواهر.', '🤖 Investment deals manager', 'A new business manager: starts the best investment deal by himself and collects the result. Level 3 also takes daring deals, with insurance. Cash or gems.'],
  ['cmp1', 'co', '📣 الحملات بتكبر كل ما تشغّلها', 'كل ما تشغّل نفس الحملة في شركتك، نسبتها بتزيد 10% من أصلها، لحد ما توصل الضعف بعد 10 مرات. وتحت كل حملة مكتوب نسبتها المرة اللي بعدها.', '📣 Campaigns grow every time you run them', 'Each run of the same campaign in a company adds 10% of its base boost, up to double after 10 runs. Each campaign shows what the run after gives.'],
  ['con1', 'vip', '✏️ غيّر اسم شركتك بالجواهر', 'في المتجر، كارت «تغيير اسم شركة» بـ 40 جوهرة: اختار أي شركة من شركاتك (غير المطروحة في البورصة) واكتبلها اسم جديد.', '✏️ Rename your company with gems', 'In the shop, the «Rename a company» card for 40 gems: pick any of your companies (not listed on the exchange) and give it a new name.'],
  ['lux2', 'lux', '💎 47 حاجة فاخرة جديدة', 'متجر الرفاهية فيه دلوقتي 70 حاجة: 4 أقسام جديدة (مجوهرات، فن ومقتنيات، خيول ورياضة، فضاء وتكنولوجيا) وحاجات أغلى في الساعات والعربيات واليخوت والطيارات والعقارات.', '💎 47 new luxury items', 'The luxury shop now has 70 items: 4 new sections (jewellery, art, horses and sport, space and tech) and pricier watches, cars, yachts, planes and property.'],
  ['hr1', 'co', '🏢 إدارة الشركات: مديرين وفروع ومحاسبة', 'في «⚙️ إدارة» الشركة: عيّن مدير عام ومدير لكل فرع. كل نص ساعة مراجعة للحضور والغياب والعجز والخسارة، والخصومات بتنزل من المدير للعامل حسب السياسة اللي تختارها.', '🏢 Company staff: managers, branches, accountability', 'In a company\'s «⚙️ Manage»: appoint a general manager and a manager for each branch. Every 30 min a review of attendance, shortfalls and losses, with deductions from manager to worker by your policy.'],
  ['mgr2', 'mgr', '🧑‍💼 مديرين جداد وتوظيف بالجواهر', 'مدير التطوير بيشتري التطويرات لوحده، ومدير الرفاهية بيشتري الحاجات الفاخرة. وأي مدير تقدر توظفه أو ترقّيه بالكاش أو بالجواهر.', '🧑‍💼 New managers, hire with gems', 'The upgrades manager buys upgrades by himself and the luxury manager buys luxury items. Hire or promote any manager with cash or with gems.'],
  ['net1', 'home', '📴 اللعبة شغالة من غير نت', 'لو النت قطع، لعبتك بتكمل وبتتحفظ على موبايلك، وأول ما النت يرجع بتتحفظ على حسابك لوحدها.', '📴 Plays without internet', 'If the internet drops, your game keeps running and saving on your phone, and saves to your account by itself once you are back online.'],
  ['zm1', 'set', '🔠 حجم الكلام', 'لو الكلام صغير عليك، كبّره من الإعدادات: صغير، عادي، كبير، أو أكبر. بيتحفظ على جهازك.', '🔠 Text size', 'Text too small? Make it bigger in Settings: small, normal, large or larger. Saved on your device.'],
  ['wkr1', 'home', '📊 تقرير أسبوعك', 'أول ما يبدأ أسبوع جديد، هتشوف إمبراطوريتك كسبت كام الأسبوع اللي فات، وكبرت قد إيه، واشتريت كام مشروع، ومقارنة بالأسبوع اللي قبله.', '📊 Your weekly report', 'When a new week starts you see what your empire earned last week, how much it grew and how many projects you bought, against the week before.'],
  ['sync1', 'home', '☁️ لعبتك واحدة على كل أجهزتك', 'لو بتلعب من الموبايل واللاب، اللعبة بقت بتجيب آخر نسخة لوحدها. وفي الإعدادات تشوف آخر حفظ على السيرفر، وزرار «احفظ دلوقتي».', '☁️ One game on all your devices', 'Play on phone and laptop: the game now loads your latest progress by itself. Settings shows your last online save, with a «Save now» button.'],
  ['hap1', 'home', '📳 اهتزاز خفيف', 'على موبايلات أندرويد، الموبايل بيهتز اهتزازة خفيفة مع كل ضغطة على العملة ومع الشراء. تقدر تقفله من إعدادات الصوت.', '📳 Light vibration', 'On Android phones you now feel a light buzz on every coin tap and purchase. Turn it off in the sound settings.'],
  ['eff1', 'biz', '🌱 قلّل تكاليف التشغيل', 'استثمر في طاقة شمسية وأتمتة وعقود توريد ومقر ملكك: كل واحدة بتقلّل تكاليفك على طول وبترجّع تمنها. من كارت «تكاليف التشغيل».', '🌱 Cut your running costs', 'Invest in solar, automation, supplier contracts and your own HQ: each cuts your costs for good and pays for itself. Open it from the Running costs card.'],
  ['gx1', 'home', '💵 ادفع بالجواهر', 'أي حاجة بالكاش تقدر تدفعها بالجواهر: زرار ＋ جنب كاشك، أو لما الكاش مايكفيش هتلاقي «كاش بالجواهر» على طول. لحد 5 مرات في اليوم.', '💵 Pay with gems', 'Anything priced in cash can now be paid with gems: tap ＋ next to your cash, or pick «Cash with gems» when you are short. Up to 5 times a day.'],
  ['mus3', 'home', '🎧 موسيقى جديدة للعبة', 'اللعبة بقى ليها أغنية واحدة متسجلة: بيانو وجاز ودرامز ناعمة، هادية ومن غير أي زنّة. تقدر تكتمها من زرار الصوت.', '🎧 New game music', 'The game now has one recorded song: piano, jazz chords and soft drums, calm with no hum. Mute it from the sound button.'],
  ['dv1', 'biz', '💼 صفقات استثمار', 'في «المشاريع»: صفقات آمنة وطموحة وجريئة، كل واحدة بفرصة نجاح وعائد ومدة. زوّد فرصتك بدراسة جدوى أو شريك، أو أمّن نفسك ضد الخسارة.', '💼 Investment deals', 'In Projects: safe, bold and daring deals, each with its odds, return and time. Raise your odds with a study or a partner, or insure against a loss.'],
  ['gfb1', 'soc', '💛 رد الجميل', 'لما حد يبعتلك هدية، هيظهرلك كارت في الرئيسية فيه اسمه ورسالته، وزرار «رد الجميل» يوديك لبروفايله على طول.', '💛 Pay it back', 'When someone sends you a gift, a card on Home shows their name and message, with «Pay it back» that takes you straight to their profile.'],
  ['pwm1', 'home', '🔑 نسيت كلمة السر؟ رجّعها لوحدك', 'من شاشة الدخول اضغط «نسيت كلمة السر؟» واكتب اسم المستخدم أو الإيميل، هيوصلك كود على إيميلك تختار بيه كلمة سر جديدة في دقيقة.', '🔑 Forgot your password? Fix it yourself', 'On the login screen tap «Forgot your password?» and type your username or email: a code arrives by email and you choose a new password in a minute.'],
  ['lgvip1', 'biz', '🗂️ أوراقك من غير قلق', 'الـ VIP بيجدد أوراقك الرسمية لوحده قبل ما تخلص (تقدر توقفه من كارت الأوراق في المشاريع). ولو مش VIP هيوصلك إشعار قبل ما ورقة تخلص بنص ساعة.', '🗂️ Papers without worry', 'VIP now renews your official papers by itself before they run out (switch it off on the papers card in Projects). Not VIP? You get a notification 30 minutes before one runs out.'],
  ['lim1', 'mkt', '🎯 أوامر عند سعر', 'من نافذة أي سهم: «أمر عند سعر» يشتري أو يبيع لوحده لما السعر يوصل للي حددته، حتى واللعبة مقفولة، ويبعتلك إشعار.', '🎯 Orders at a price', 'From any stock window: «Order at a price» buys or sells by itself when the price reaches your target, even with the game closed, and notifies you.'],
  ['qk2', 'mkt', '⚡ شراء وبيع أسرع', 'في كل الأسواق وفي نافذة السهم: لو مش معاك السهم تشتري بـ 25% أو 50% أو بكل فلوسك، ولو معاك تبيع 25% أو 50% أو الكل بضغطة واحدة.', '⚡ Faster trading', 'In every market and the stock window: not holding it, buy with 25%, 50% or all your cash; holding it, sell 25%, 50% or all in one tap.'],
  ['starter1', 'vip', '🎁 باقة البداية', 'عرض مرة واحدة بس: جواهر كتير + VIP أيام ببلاش بسعر صغير. تلاقيها في المتجر ← الجواهر.', '🎁 Starter pack', 'A once-only offer: lots of gems + free VIP days for a small price. Find it in Shop → Gems.'],
  ['guide1', 'share', '📘 دليل اللعبة', 'دليل كامل للعبة: البداية، الاستثمار، الأسواق، التحالفات، المسابقات والجواهر. تلاقيه في «تحدَّ أصدقاءك» ← حسابك، وفي الدعم الفني.', '📘 Game guide', 'A full guide: getting started, investing, markets, alliances, contests and gems. Find it in «Challenge friends» → your account, and in Support.'],
  ['refcon1', 'share', '🏆 مسابقة الدعوات الشهرية', 'كل شهر: أكتر 10 جابوا أصحاب حقيقيين للعبة ياخدوا جواهر، الأول 300 💎 والتاني 200 والتالت 100. شوف ترتيبك في «ادعي صاحبك».', '🏆 Monthly invite contest', 'Every month the top 10 who bring real friends win gems: 300 💎 for 1st, 200 for 2nd, 100 for 3rd. See your place in «Invite friends».'],
  ['cwar1', 'clan', '⚔️ حرب التحالفات الأسبوعية', 'كل أسبوع تحالفك (3 أعضاء أو أكتر) بيتقابل مع تحالف قريب منه في القوة. اللي أعضاؤه ثروتهم بتكبر أسرع يكسب، وكل عضو ياخد 15 💎. شوفها في «تحالفي».', '⚔️ Weekly alliance war', 'Every week your alliance (3+ members) meets one of similar power. The side whose members grow faster wins, and each member gets 15 💎. See it in «My alliance».'],
  ['paper2', 'home', '📰 اسمك في الجريدة!', 'لو جريدة الإمبراطورية كتبت عنك خبر (أغنى لاعب، طاير النهارده، استحواذ، شركة جديدة...) هيوصلك إشعار على طول تقرا الخبر.', '📰 Your name in the paper!', 'When Empire Daily writes about you (richest, flying today, a takeover, a new company...) you get a notification to read the story right away.'],
  ['guard1', 'chat', '🛡️ الشات بقى أأمن', 'فيه حارس بيمسك الشتايم والنصب وأرقام التليفون وبيع الحسابات والجواهر برا اللعبة قبل ما توصل لحد. خلّي الشات محترم وممتع للكل 🙏', '🛡️ A safer chat', 'A guard now stops insults, scams, phone numbers and selling accounts or gems outside the game before anyone sees them. Keep the chat friendly 🙏'],
  ['tapcup1', 'home', '🏆 بطولة الضغط الأسبوعية', 'بطولة جديدة كل أسبوع: كل ضغطة بنقطة، والضغطة ×2 بنقطتين، ومساعد الضغط بيجمعلك نقط. أول 3 بياخدوا جواهر! والـ VIP ليهم مساعد ضغط 30 دقيقة ببلاش كل يوم 👑', '🏆 Weekly tap cup', 'A new cup every week: each tap is a point, taps ×2 are worth 2, and the auto-tapper collects points for you. The top 3 win gems! VIP members get 30 free auto-tapper minutes every day 👑'],
  ['tapp2', 'home', '🪙 العملة الذهبية', 'وانت بتضغط ممكن تظهر عملة ذهبية لثواني، امسكها وخد جايزة! وكمان جرّب مساعد الضغط 10 دقايق ببلاش من «قوة الضغط».', '🪙 The golden coin', 'While you tap, a golden coin may show up for a few seconds. Catch it for a prize! You can also try the auto-tapper free for 10 minutes in «Tap power».'],
  ['tapp1', 'home', '🚀 قوة الضغط', 'تحت زرار الضغط: اتفرج على إعلان وخد ضغطة ×2، أو شغّل مساعد الضغط بالجواهر يضغط مكانك ضغطتين في الثانية حتى وانت قافل اللعبة.', '🚀 Tap power', 'Under the tap button: watch an ad for ×2 taps, or use gems for the auto-tapper, which taps twice a second for you even while the game is closed.'],
  ['reft1', 'share', '🎁 بونص الدعوات', 'ادعي صحابك واكسب أكتر: 3 أصحاب يوصلوا مليون = +20 💎 زيادة، و10 أصحاب = +100 💎، فوق جواهر كل دعوة.',
    '🎁 Invite bonuses', 'Invite more, earn more: 3 friends who reach a million = +20 💎 extra, 10 friends = +100 💎, on top of each invite\'s gems.'],
  ['name1', 'home', '👑 إمبراطورية الثروة', 'اللعبة بقى اسمها «إمبراطورية الثروة» في كل البلاد. نفس اللعبة ونفس حسابك، الاسم بس اللي اتغير.',
    '👑 Wealth Empire', 'The game is now called «Wealth Empire» in every country. Same game and same account, only the name changed.'],
  ['clanch1', 'clan', '🎯 تحدي التحالف اليومي', 'كل يوم: لو أغلب أعضاء تحالفك حطّوا 1% من ثروتهم في الخزنة، كل واحد فيهم ياخد 3 💎 ومكافأة 20%. وجنب كل عضو زرار «🤝 ادعم».',
    '🎯 Daily alliance challenge', 'Every day: if most of your alliance puts 1% of their wealth in the vault, each of them gets 3 💎 and a 20% bonus. Plus a «🤝 Support» button by each member.'],
  ['upf1', 'ups', '⚡ فلاتر الترقيات', 'في الترقيات بقى فيه فلاتر: الكل، تقدر تشتريها، الضغط، الدخل، واللي اتشترت. هتلاقي اللي محتاجه أسرع.',
    '⚡ Upgrade filters', 'Upgrades now have filters: all, can buy, taps, income and bought, so you find what you need faster.'],
  ['pro1', 'home', '✨ شكل جديد أهدى وأشيك', 'صممنا اللعبة من جديد بشكل احترافي زي تطبيقات البنوك والبورصة: ألوان هادية، أرقام أوضح، وزرار ضغط معدني جديد.',
    '✨ A cleaner, sharper look', 'The game has a new professional look, like a banking or trading app: calmer colours, clearer numbers and a new metal tap button.'],
  ['bg1', 'home', '🎨 لون اللعبة بيتغير مع مستواك', 'كل ما توصل لمستوى ثروة جديد، خلفية اللعبة وكارت ثروتك بياخدوا لونه: من الأخضر للنحاسي والفضي والدهبي… لحد ألوان المجرّة.',
    '🎨 Colours that follow your level', 'Each new wealth level gives the background and your wealth card its own colours: green, copper, silver, gold… up to galaxy colours.'],
  ['sell1', 'home', '💰 بيع الكل من محفظتي', 'في «محفظتي» بقى فيه زرار «بيع الكل» لكل قسم (مشاريع، شركات، عقارات، أسهم، كماليات) وزرار «بيع كل حاجة». دوس على شريط مصادر دخلك في الرئيسية.',
    '💰 Sell all from My portfolio', 'My portfolio now has «Sell all» for each section (projects, companies, property, stocks, luxury) and «Sell everything». Tap your income bar on Home.'],
  ['speed1', 'home', '⚡ اللعبة بقت أخف', 'خففنا الحركة والرسوم عشان اللعبة تبقى أسرع وتاكل بطارية أقل، خصوصاً على الموبايلات القديمة. نفس الشكل، بس أخف.',
    '⚡ A lighter game', 'We trimmed animations and drawing so the game runs faster and uses less battery, especially on older phones. Same look, lighter.'],
];
const UPD_OLD = 5;                  // the first entries were published (without a notification) before keys existed
let updSynced = false, updCronAt = 0;
async function updSetup(db) {
  if (updSynced) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS updates (id INTEGER PRIMARY KEY AUTOINCREMENT, created INTEGER NOT NULL, go TEXT NOT NULL DEFAULT '',
    ar_t TEXT NOT NULL, ar_b TEXT NOT NULL, en_t TEXT NOT NULL, en_b TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0)`).run();
  for (const col of ['ukey TEXT', 'pushed INTEGER NOT NULL DEFAULT 1']) {
    try { await db.prepare('ALTER TABLE updates ADD COLUMN ' + col).run(); } catch { /* exists */ }
  }
  await db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS updates_key ON updates (ukey)').run();
  // entries seeded before keys existed get their key, so they are not added twice
  await db.batch(UPD_CODE.slice(0, UPD_OLD).map(u => db.prepare('UPDATE updates SET ukey = ?1 WHERE ukey IS NULL AND ar_t = ?2').bind(u[0], u[2])));
  const now = Date.now();
  await db.batch(UPD_CODE.map((u, i) => db.prepare(`INSERT OR IGNORE INTO updates (created, ukey, go, ar_t, ar_b, en_t, en_b, pushed) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`)
    .bind(now + i, u[0], u[1], u[2], u[3], u[4], u[5], i < UPD_OLD ? 1 : 0)));
  updSynced = true;
}
// cron: one notification for the code updates that were not announced yet
export async function updCron(db) {
  const now = Date.now();
  if (now - updCronAt < 10 * 60000) return;
  updCronAt = now;
  await updSetup(db);
  const h = (new Date(now).getUTCHours() + 2) % 24;                     // Cairo time
  if (h < 10 || h >= 22) return;
  await db.prepare('UPDATE updates SET pushed = 1 WHERE pushed = 0 AND (removed = 1 OR created < ?1)').bind(now - 3 * 24 * 3600000).run();
  const { results } = await db.prepare('SELECT id, go, ar_t, ar_b, en_t, en_b FROM updates WHERE pushed = 0 AND ukey IS NOT NULL ORDER BY id').all();
  if (!results.length) return;
  const last = Number(await db.prepare("SELECT value FROM settings WHERE name = 'upd_push_at'").first('value')) || 0;
  if (now - last < 20 * 3600000) return;
  const one = results.length === 1, u = results[0];
  const msg = one ? u : {
    go: '', ar_t: `${results.length} حاجات جديدة في اللعبة`, en_t: `${results.length} new things in the game`,
    ar_b: results.map(r => r.ar_t).join(' · ').slice(0, 200), en_b: results.map(r => r.en_t).join(' · ').slice(0, 200),
  };
  await db.prepare("INSERT INTO settings (name, value) VALUES ('upd_push_at', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(String(now)).run();
  await db.prepare(`UPDATE updates SET pushed = 1 WHERE id IN (${results.map(() => '?').join(',')})`).bind(...results.map(r => r.id)).run();
  await pushUpdate(db, msg);
}
const updText = (v, n) => String(v || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
const ANNOUNCE_GEMS = 100, ANNOUNCE_HOURS = 24, ANNOUNCE_GAP_MS = 30 * 60000;

let ready = false;
export async function shopSetup(db) {
  if (ready) return;
  for (const col of ["gems INTEGER NOT NULL DEFAULT 0", "vip TEXT NOT NULL DEFAULT ''", 'vip_until INTEGER NOT NULL DEFAULT 0',
    "frame TEXT NOT NULL DEFAULT ''", "frames TEXT NOT NULL DEFAULT '[]'", 'boost_until INTEGER NOT NULL DEFAULT 0', 'boost_x REAL NOT NULL DEFAULT 1',
    "vip_day TEXT NOT NULL DEFAULT ''", 'paid_gems INTEGER NOT NULL DEFAULT 0',
    'cb_until INTEGER NOT NULL DEFAULT 0', 'cb_pct INTEGER NOT NULL DEFAULT 0', 'cb_at INTEGER NOT NULL DEFAULT 0',
    'vip_mo INTEGER NOT NULL DEFAULT 0', 'vip_tr INTEGER NOT NULL DEFAULT 0', 'vip_last INTEGER NOT NULL DEFAULT 0']) {
    try { await db.prepare('ALTER TABLE players ADD COLUMN ' + col).run(); } catch { /* exists */ }
  }
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, player TEXT NOT NULL, player_name TEXT NOT NULL,
      pack TEXT NOT NULL, gems INTEGER NOT NULL, usd REAL NOT NULL, cur TEXT NOT NULL, method TEXT NOT NULL, ref TEXT NOT NULL,
      status TEXT NOT NULL, created INTEGER NOT NULL, decided INTEGER)`),
    db.prepare('CREATE INDEX IF NOT EXISTS payments_status ON payments (status, created)'),
    db.prepare('CREATE INDEX IF NOT EXISTS payments_player ON payments (player, created)'),
    db.prepare('CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, gems INTEGER NOT NULL, uses_left INTEGER NOT NULL, created INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS code_uses (code TEXT NOT NULL, player TEXT NOT NULL, used INTEGER NOT NULL, PRIMARY KEY (code, player))'),
    db.prepare(`CREATE TABLE IF NOT EXISTS announcements (id TEXT PRIMARY KEY, player TEXT NOT NULL, name TEXT NOT NULL, frame TEXT NOT NULL,
      text TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, removed INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE TABLE IF NOT EXISTS gemlog (id TEXT PRIMARY KEY, player TEXT NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, created INTEGER NOT NULL)'),
  ]);
  for (const col of ["ext TEXT NOT NULL DEFAULT ''", "provider TEXT NOT NULL DEFAULT ''"]) {
    try { await db.prepare('ALTER TABLE payments ADD COLUMN ' + col).run(); } catch { /* exists */ }
  }
  // which offer a top-up got (first, back, eid, topup), for the panel's offers report
  for (const c of ["bonus TEXT NOT NULL DEFAULT ''", 'bonus_gems INTEGER NOT NULL DEFAULT 0']) {
    try { await db.prepare('ALTER TABLE payments ADD COLUMN ' + c).run(); } catch { /* exists */ }
  }
  ready = true;
}

// Mark an open card payment paid and add the gems, once.
async function credit(db, pay, name) {
  const r = await db.prepare("UPDATE payments SET status = 'approved', decided = ?2 WHERE id = ?1 AND status = 'open'").bind(pay.id, Date.now()).run();
  if (!r.meta.changes) return 0;
  const st = pay.pack === STARTER.id;
  const bx = st ? { n: 0, why: '' } : await gemBonus(db, pay.gems, pay.player, pay.created), extra = bx.n;
  await db.batch([
    db.prepare('UPDATE players SET gems = gems + ?2, paid_gems = paid_gems + ?3 WHERE id = ?1').bind(pay.player, pay.gems + extra, pay.gems),
    log(db, pay.player, pay.gems, 'card payment ' + pay.id),
    ...(st ? [starterVip(db, pay.player)] : []),
    ...(extra ? [log(db, pay.player, extra, bx.why), db.prepare('UPDATE payments SET bonus = ?2, bonus_gems = ?3 WHERE id = ?1').bind(pay.id, bx.why.split(' ')[0], extra)] : []),
  ]);
  await ownerAlert(db, 'card', `💵 دفع بالكارت: ${name || pay.player_name || '?'} · ${pay.gems} 💎 · $${pay.usd}`, '/admin.html#pay');
  return pay.gems + extra;
}

// The watchdog's fix for card payments the player paid but never came back to confirm: ask the provider and add the gems.
export async function cardSweep(env, db) {
  const k = await autoKeys(env, db), now = Date.now(), out = { checked: 0, paid: [], failed: 0 };
  const { results } = await db.prepare(`SELECT id, player, player_name, pack, gems, usd, ext, provider, created FROM payments
    WHERE status = 'open' AND provider != '' AND created > ?1 AND created < ?2 ORDER BY created LIMIT 20`).bind(now - 2 * DAY, now - 10 * 60000).all();
  for (const pay of results) {
    out.checked++;
    let st = '';
    try { st = await checkPaid(k, pay); } catch { st = ''; }
    if (st === 'paid') { const g = await credit(db, pay, pay.player_name); if (g) out.paid.push({ name: pay.player_name, gems: g, usd: pay.usd }); }
    else if (st === 'failed') { await db.prepare("UPDATE payments SET status = 'failed', decided = ?2 WHERE id = ?1 AND status = 'open'").bind(pay.id, now).run(); out.failed++; }
  }
  return out;
}

const uid = () => crypto.randomUUID();
export const log = (db, player, delta, reason) =>
  db.prepare('INSERT INTO gemlog (id, player, delta, reason, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(uid(), player, delta, reason, Date.now());

// Take gems only if the player has enough; true when it worked.
async function spend(db, player, gems, reason) {
  const r = await db.prepare('UPDATE players SET gems = gems - ?2 WHERE id = ?1 AND gems >= ?2').bind(player, gems).run();
  if (!r.meta.changes) return false;
  await log(db, player, -gems, reason).run();
  return true;
}

function randInt(n) { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; }
function roll(odds) {
  let x = randInt(10000) / 100;
  for (const [p, reward] of odds) { if (x < p) return reward; x -= p; }
  return odds[odds.length - 1][1];
}

async function methods(db) {
  const v = await db.prepare("SELECT value FROM settings WHERE name = 'pay_methods'").first('value');
  try { const m = JSON.parse(v || '[]'); return Array.isArray(m) ? m : []; } catch { return []; }
}

// at least one way to pay is set up (a manual method or Ziina / PayPal keys)
export async function payReady(env, db) {
  if ((await methods(db)).length) return true;
  const k = await autoKeys(env, db), a = autoOn(k);
  return !k.test && (a.ziina || a.paypal); // in test mode players see top-ups as under maintenance (the owner's device sees them)
}
async function ownerPid(db, id) {
  try { const ids = JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'owner_ids'").first('value')) || '[]'); return Array.isArray(ids) && ids.includes(id); }
  catch { return false; }
}
// the owner put top-ups under maintenance from the panel
async function payOff(db) { try { return ((await liveGet(db)).off || []).includes('pay'); } catch { return false; } }

async function me(db, p) {
  const row = await db.prepare('SELECT gems, vip, vip_until, frame, frames, boost_until, boost_x, vip_day, paid_gems, cb_until, cb_pct, vip_mo, vip_tr, vip_last, created FROM players WHERE id = ?1').bind(p.id).first();
  const { results } = await db.prepare('SELECT id, pack, gems, usd, cur, method, status, created FROM payments WHERE player = ?1 ORDER BY created DESC LIMIT 10').bind(p.id).all();
  const now = Date.now();
  const vipOn = row.vip && row.vip_until > now;
  return {
    gems: row.gems, vip: vipOn ? row.vip : '', vip_until: vipOn ? row.vip_until : 0,
    vip_day: vipOn && row.vip_day !== dayKey(now), lvl: vipLevel(row.paid_gems), paid: row.paid_gems,
    frame: row.frame, frames: JSON.parse(row.frames || '[]'),
    boost_until: row.boost_until > now ? row.boost_until : 0, boost_x: row.boost_until > now ? row.boost_x : 1,
    cb: row.cb_until > now ? { until: row.cb_until, pct: row.cb_pct } : null,
    vip_mo: row.vip_mo, trial: await trialInfo(db, p.id, row, now), early: { days: VIP_EARLY_DAYS, win: VIP_EARLY_WIN },
    payments: results, starter: await starterCan(db, p.id).catch(() => false),
    // paid gems without the starter pack (the first top-up offer still counts after it)
    paid_x: Math.max(0, row.paid_gems - (results.some(x => x.pack === STARTER.id && (x.status === 'approved' || x.status === 'paid')) ? STARTER.gems : 0)),
  };
}

const dayKey = t => new Date(t).toISOString().slice(0, 10);
const trialOn = (r, now) => !!(r.vip_tr && r.vip_until === r.vip_tr && r.vip_until > now);
const trialOff = (r, now) => !!(r.vip_tr && !r.vip_last && now >= r.vip_tr && now < r.vip_tr + TRIAL_OFF_DAYS * DAY);
// can: the trial can be started now; on: it is running (until); off/off_until: the first-subscription discount after it
async function trialInfo(db, pid, r, now) {
  const t = { on: trialOn(r, now), until: r.vip_tr || 0, h: TRIAL_H, pct: TRIAL_OFF };
  if (trialOff(r, now)) { t.off = TRIAL_OFF; t.off_until = r.vip_tr + TRIAL_OFF_DAYS * DAY; }
  t.can = !r.vip_tr && !r.vip_last && !r.vip_mo && !(r.vip && r.vip_until > now) && await trialSeen(db, pid, r, now);
  return t;
}
async function trialSeen(db, pid, r, now) {
  try { return (await db.prepare('SELECT COUNT(*) AS n FROM seen WHERE player = ?1').bind(pid).first('n')) >= 2; }
  catch { return now - (r.created || now) > 2 * DAY; }
}
// Lifetime VIP level from gems bought with real money: status only (badge and colour), never income.
export const VIP_LEVELS = [100, 550, 1200, 2600, 5000, 10000, 20000, 40000, 70000, 100000];
export const vipLevel = paid => VIP_LEVELS.filter(x => paid >= x).length;

// Roll one chest and apply its server-side parts (boost, gems); cash and items are added in the game.
export async function openChest(db, pid, c) {
  const r = roll(c.odds), reward = {};
  if (r.cash) reward.cashHours = r.cash;
  if (r.boost) {
    const now = Date.now(), row = await db.prepare('SELECT boost_until, boost_x FROM players WHERE id = ?1').bind(pid).first();
    const until = Math.max(now, row.boost_until > now ? row.boost_until : now) + r.hours * 3600000;
    await db.prepare('UPDATE players SET boost_until = ?2, boost_x = ?3 WHERE id = ?1').bind(pid, until, Math.max(r.boost, row.boost_until > now ? row.boost_x : 1)).run();
    reward.boost = r.boost; reward.hours = r.hours;
  }
  if (r.lux) reward.lux = r.lux[randInt(r.lux.length)];
  if (r.gems) {
    await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(pid, r.gems), log(db, pid, r.gems, 'chest prize')]);
    reward.gems = r.gems;
  }
  return reward;
}

const CODE_RE = /^EMP-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', part = () => Array.from({ length: 4 }, () => abc[randInt(abc.length)]).join('');
  return `EMP-${part()}-${part()}`;
}
function cleanText(raw, max) {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export async function shopRoute({ db, env = {}, path, method, url, body, player, isAdmin, json, country = '' }) {
  const pct = async () => { try { return pppPct(await pppCfg(db), country); } catch { return 0; } };
  if (method === 'GET' && path === 'shop/config') {
    const k = await autoKeys(env, db), off = await pct();
    return json({ packs: PACKS.map(x => priced(x, off)), ppp: off, starter: priced(STARTER, off), vip: VIP, chests: CHESTS, frames: FRAMES, announce: ANNOUNCE_GEMS, methods: await methods(db), auto: autoOn(k), test: k.test, play: playOn(await playCfg(env, db)) });
  }
  if (method === 'GET' && path === 'updates') {
    await updSetup(db);
    const { results } = await db.prepare('SELECT id, created, go, ar_t, ar_b, en_t, en_b FROM updates WHERE removed = 0 ORDER BY id DESC LIMIT 30').all();
    return json({ list: results });
  }
  if (method === 'GET' && path === 'announcements') {
    const { results } = await db.prepare(`SELECT a.id, a.name, a.frame, a.text, a.created, a.expires, a.player = 'admin' AS adm FROM announcements a
      LEFT JOIN players p ON p.id = a.player
      WHERE a.removed = 0 AND a.expires > ?1 AND (a.player = 'admin' OR p.banned = 0) ORDER BY a.created DESC LIMIT 10`).bind(Date.now()).all();
    return json({ list: results });
  }
  if (method !== 'POST') return null;

  /* ---------- admin ---------- */
  if (path.startsWith('admin/')) {
    const which = path.slice(6);
    if (!['pay/list', 'pay/decide', 'methods/set', 'codes/create', 'announce/remove', 'announce/post', 'autopay/set', 'upd/post', 'upd/remove', 'play/get', 'play/set', 'play/test'].includes(which)) return null;
    if (!(await isAdmin(body.key))) return json({ error: 'forbidden' }, 403);
    if (which === 'pay/list') {
      const { results } = await db.prepare(`SELECT id, player, player_name, pack, gems, usd, cur, method, ref, status, created, decided FROM payments
        ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created DESC LIMIT 100`).all();
      const k = await autoKeys(env, db);
      return json({ list: results, methods: await methods(db), auto: autoOn(k), test: k.test, play: playOn(await playCfg(env, db)) });
    }
    if (which === 'pay/decide') {
      const pay = await db.prepare("SELECT * FROM payments WHERE id = ?1 AND status = 'pending'").bind(String(body.id || '')).first();
      if (!pay) return json({ error: 'gone' }, 409);
      const ok = body.ok === true, now = Date.now();
      const r = await db.prepare("UPDATE payments SET status = ?2, decided = ?3 WHERE id = ?1 AND status = 'pending'").bind(pay.id, ok ? 'approved' : 'rejected', now).run();
      if (!r.meta.changes) return json({ error: 'gone' }, 409);
      const st = pay.pack === STARTER.id;
      const bx = ok && !st ? await gemBonus(db, pay.gems, pay.player, pay.created) : { n: 0 }, extra = bx.n;
      if (ok) await db.batch([
        db.prepare('UPDATE players SET gems = gems + ?2, paid_gems = paid_gems + ?3 WHERE id = ?1').bind(pay.player, pay.gems + extra, pay.gems),
        log(db, pay.player, pay.gems, 'payment ' + pay.id),
        ...(st ? [starterVip(db, pay.player)] : []),
        ...(extra ? [log(db, pay.player, extra, bx.why), db.prepare('UPDATE payments SET bonus = ?2, bonus_gems = ?3 WHERE id = ?1').bind(pay.id, bx.why.split(' ')[0], extra)] : []),
      ]);
      return json({ ok: true });
    }
    if (which === 'methods/set') {
      const list = Array.isArray(body.methods) ? body.methods.slice(0, 8).map(m => ({
        name: cleanText(m && m.name, 40), details: String((m && m.details) || '').replace(/[<>]/g, '').slice(0, 600),
      })).filter(m => m.name) : [];
      await db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('pay_methods', ?1)").bind(JSON.stringify(list)).run();
      return json({ ok: true, methods: list });
    }
    if (which === 'codes/create') {
      const gems = Math.floor(Number(body.gems)), uses = Math.floor(Number(body.uses) || 1), count = Math.min(Math.floor(Number(body.count) || 1), 50);
      if (!(gems > 0 && gems <= 1e6 && uses > 0 && uses <= 10000 && count > 0)) return json({ error: 'bad_input' }, 400);
      const codes = Array.from({ length: count }, newCode), now = Date.now();
      await db.batch(codes.map(c => db.prepare('INSERT INTO codes (code, gems, uses_left, created) VALUES (?1, ?2, ?3, ?4)').bind(c, gems, uses, now)));
      return json({ ok: true, codes });
    }
    // Google Play Billing (gplay1): package, fingerprints, service account key (the key is never sent back)
    if (which === 'play/get' || which === 'play/set' || which === 'play/test') {
      if (which === 'play/set') {
        const st = [];
        const pkg = String(body.pkg || '').trim();
        if (pkg === '-' || /^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(pkg)) st.push(pkg === '-' ? db.prepare("DELETE FROM settings WHERE name = 'play_pkg'") : db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('play_pkg', ?1)").bind(pkg));
        if (typeof body.sha === 'string' && body.sha.trim()) st.push(db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('play_sha', ?1)").bind(body.sha.trim().slice(0, 600)));
        const sa = typeof body.sa === 'string' ? body.sa.trim() : '';
        if (sa === '-') st.push(db.prepare("DELETE FROM settings WHERE name = 'play_sa'"));
        else if (sa) {
          let j = null; try { j = JSON.parse(sa); } catch { j = null; }
          if (!j || !j.client_email || !j.private_key) return json({ error: 'bad_key' }, 400);
          st.push(db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES ('play_sa', ?1)").bind(JSON.stringify({ client_email: j.client_email, private_key: j.private_key })));
        }
        if (st.length) await db.batch(st);
      }
      const c = await playCfg(env, db);
      const out = { ok: true, pkg: c.pkg, sha: c.sha, sa: c.sa ? c.sa.client_email : '', on: playOn(c) };
      if (which === 'play/test') out.test = await playTest(c);
      return json(out);
    }
    if (which === 'autopay/set') {
      await saveAutoKeys(db, body);
      const k = await autoKeys(env, db);
      return json({ ok: true, auto: autoOn(k), test: k.test });
    }
    // the owner's message to every player, for a few minutes
    if (which === 'announce/post') {
      const text = String(body.text || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 200);
      const minutes = Math.max(1, Math.min(1440, Math.floor(Number(body.minutes) || 5)));
      if (!text) return json({ error: 'bad_input' }, 400);
      const now = Date.now();
      await db.prepare("INSERT INTO announcements (id, player, name, frame, text, created, expires) VALUES (?1, 'admin', ?2, 'royal', ?3, ?4, ?5)")
        .bind(crypto.randomUUID(), String(body.name || '👑').slice(0, 24), text, now, now + minutes * 60000).run();
      if (body.push !== false) await pushBroadcast(db, text);
      return json({ ok: true });
    }
    // a new update: shown in the game to everyone, and (unless push is false) a notification in each player's language
    if (which === 'upd/post') {
      await updSetup(db);
      const u = { go: /^[a-z]{1,12}$/.test(String(body.go || '')) ? String(body.go) : '', ar_t: updText(body.ar_t, 80), ar_b: updText(body.ar_b, 300), en_t: updText(body.en_t, 80), en_b: updText(body.en_b, 300) };
      if (!u.ar_t && !u.en_t) return json({ error: 'bad_input' }, 400);
      if (!u.ar_t) { u.ar_t = u.en_t; u.ar_b = u.ar_b || u.en_b; }
      if (!u.en_t) { u.en_t = u.ar_t; u.en_b = u.en_b || u.ar_b; }
      const r = await db.prepare('INSERT INTO updates (created, go, ar_t, ar_b, en_t, en_b) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(Date.now(), u.go, u.ar_t, u.ar_b, u.en_t, u.en_b).run();
      if (body.push !== false) await pushUpdate(db, u);
      return json({ ok: true, id: r.meta.last_row_id });
    }
    if (which === 'upd/remove') {
      await updSetup(db);
      await db.prepare('UPDATE updates SET removed = 1 WHERE id = ?1').bind(Math.floor(Number(body.id) || 0)).run();
      return json({ ok: true });
    }
    if (which === 'announce/remove') {
      await db.prepare('UPDATE announcements SET removed = 1 WHERE id = ?1').bind(String(body.id || '')).run();
      return json({ ok: true });
    }
  }

  if (!path.startsWith('shop/')) return null;
  const p = await player(body);
  if (!p) return json({ error: 'not_yours' }, 403);
  if (p.banned) return json({ error: 'banned' }, 403);
  const what = path.slice(5);

  if (what === 'me') return json(await me(db, p));

  if ((what === 'pay' || what === 'checkout') && await payOff(db)) return json({ error: 'maint' }, 503);

  // a pack at this visitor's price; the starter pack only while the player can still buy it
  const packFind = async id => {
    const off = await pct();
    if (id === STARTER.id) return (await starterCan(db, p.id)) ? priced(STARTER, off) : null;
    const b = PACKS.find(x => x.id === id);
    return b ? priced(b, off) : null;
  };
  if (what === 'pay') {
    const pack = await packFind(body.pack);
    const list = await methods(db), m = list.find(x => x.name === body.method);
    const ref = cleanText(body.ref, 120), cur = cleanText(body.cur, 3).toLowerCase() || 'usd';
    if (!pack || !m || ref.length < 3) return json({ error: 'bad_input' }, 400);
    const pending = await db.prepare("SELECT COUNT(*) AS n FROM payments WHERE player = ?1 AND status = 'pending'").bind(p.id).first('n');
    if (pending >= 5) return json({ error: 'too_many' }, 429);
    await db.prepare(`INSERT INTO payments (id, player, player_name, pack, gems, usd, cur, method, ref, status, created)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', ?10)`).bind(uid(), p.id, p.name, pack.id, pack.gems, pack.usd, cur, m.name, ref, Date.now()).run();
    await ownerAlert(db, 'pay', `💳 طلب شحن جديد مستني موافقتك: ${p.name} · ${pack.gems} 💎 · $${pack.usd} (${m.name})`, '/admin.html#pay');
    return json({ ok: true, ...(await me(db, p)) });
  }

  if (what === 'checkout') {
    const pack = await packFind(body.pack), provider = String(body.provider || '');
    const k = await autoKeys(env, db);
    if (!pack || !autoOn(k)[provider]) return json({ error: 'bad_input' }, 400);
    // test (sandbox) mode: test cards cost nothing, so only the owner's own game accounts may check out
    if (k.test && !(await ownerPid(db, p.id))) return json({ error: 'maint' }, 503);
    const now = Date.now();
    await db.prepare("UPDATE payments SET status = 'expired' WHERE player = ?1 AND status = 'open' AND created < ?2").bind(p.id, now - 2 * DAY).run();
    const open = await db.prepare("SELECT COUNT(*) AS n FROM payments WHERE player = ?1 AND status = 'open'").bind(p.id).first('n');
    if (open >= 5) return json({ error: 'too_many' }, 429);
    const pay = { id: uid(), gems: pack.gems, usd: pack.usd };
    const origin = new URL(url).origin;
    const back = { ok: `${origin}/?paid=${pay.id}`, cancel: `${origin}/?paycancel=${pay.id}` };
    let out;
    try { out = await createCheckout(k, provider, pay, back); }
    catch (e) { return json({ error: e instanceof PayError ? e.message : 'provider_error' }, 502); }
    const label = provider === 'ziina' ? 'Ziina' : 'PayPal';
    await db.prepare(`INSERT INTO payments (id, player, player_name, pack, gems, usd, cur, method, ref, status, created, ext, provider)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'open', ?10, ?11, ?12)`)
      .bind(pay.id, p.id, p.name, pack.id, pack.gems, pack.usd, provider === 'ziina' ? 'aed' : 'usd', label, out.ext, now, out.ext, provider).run();
    return json({ ok: true, url: out.url });
  }

  if (what === 'confirm') {
    const k = await autoKeys(env, db);
    const { results } = await db.prepare(`SELECT id, player, pack, gems, usd, ext, provider, created FROM payments
      WHERE player = ?1 AND status = 'open' AND created > ?2 ORDER BY created DESC LIMIT 5`).bind(p.id, Date.now() - 2 * DAY).all();
    let added = 0;
    for (const pay of results) {
      const st = await checkPaid(k, pay);
      if (st === 'paid') added += await credit(db, pay, p.name);
      else if (st === 'failed') await db.prepare("UPDATE payments SET status = 'failed', decided = ?2 WHERE id = ?1 AND status = 'open'").bind(pay.id, Date.now()).run();
    }
    return json({ ok: true, added, ...(await me(db, p)) });
  }

  // Google Play purchase from the Android app: check the token with Google, credit once, consume (gplay1)
  if (what === 'play') {
    const sku = String(body.sku || ''), token = String(body.pt || ''); // 'pt': 'token' is the player's session token
    if (!/^[a-z0-9_.]{2,40}$/.test(sku) || token.length < 10 || token.length > 2000) return json({ error: 'bad_input' }, 400);
    const c = await playCfg(env, db);
    if (!playOn(c)) return json({ error: 'maint' }, 503);
    const pack = sku === STARTER.id ? STARTER : PACKS.find(x => x.id === sku);
    if (!pack) return json({ error: 'bad_input' }, 400);
    const pid = await tokenId(token);
    const old = await db.prepare('SELECT player, status FROM payments WHERE id = ?1').bind(pid).first();
    if (old && old.player !== p.id) return json({ error: 'not_yours' }, 403);
    if (old && old.status === 'approved') { try { await playConsume(c, sku, token); } catch { /* next time */ } return json({ ok: true, added: 0, ...(await me(db, p)) }); }
    let r;
    try { r = await playCheck(c, sku, token); } catch { return json({ error: 'provider_error' }, 502); }
    if (r.state === 'pending') return json({ error: 'pending' }, 409);
    if (r.state !== 'paid') return json({ error: 'bad_purchase' }, 400);
    const now = Date.now();
    await db.prepare(`INSERT OR IGNORE INTO payments (id, player, player_name, pack, gems, usd, cur, method, ref, status, created, ext, provider)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'usd', 'Google Play', ?7, 'open', ?8, ?9, 'gplay')`).bind(pid, p.id, p.name, pack.id, pack.gems, pack.usd, (r.orderId || '').slice(0, 120), now, token.slice(0, 600)).run();
    const added = await credit(db, { id: pid, player: p.id, player_name: p.name, pack: pack.id, gems: pack.gems, usd: pack.usd, created: now }, p.name);
    try { await playConsume(c, sku, token); } catch { /* the token stays credited; consumed on the next try */ }
    return json({ ok: true, added, ...(await me(db, p)) });
  }

  // Double the offline earnings: the money is added in the game, here we only take the gems.
  if (what === 'double') {
    if (!(await spend(db, p.id, OFFLINE_X2_GEMS, 'offline x2'))) return json({ error: 'no_gems' }, 402);
    return json({ ok: true, ...(await me(db, p)) });
  }

  if (what === 'redeem') {
    const code = String(body.code || '').trim().toUpperCase();
    if (!CODE_RE.test(code)) return json({ error: 'bad_code' }, 400);
    const c = await db.prepare('SELECT gems, uses_left FROM codes WHERE code = ?1').bind(code).first();
    if (!c || c.uses_left < 1) return json({ error: 'bad_code' }, 400);
    try {
      await db.prepare('INSERT INTO code_uses (code, player, used) VALUES (?1, ?2, ?3)').bind(code, p.id, Date.now()).run();
    } catch { return json({ error: 'code_used' }, 409); }
    const r = await db.prepare('UPDATE codes SET uses_left = uses_left - 1 WHERE code = ?1 AND uses_left > 0').bind(code).run();
    if (!r.meta.changes) return json({ error: 'bad_code' }, 400);
    await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(p.id, c.gems), log(db, p.id, c.gems, 'code ' + code)]);
    return json({ ok: true, gems: c.gems, ...(await me(db, p)) });
  }

  if (what === 'vip') {
    const tier = body.tier, v = VIP[tier];
    if (!v) return json({ error: 'bad_input' }, 400);
    const row = await db.prepare('SELECT vip, vip_until, vip_mo, vip_tr, vip_last FROM players WHERE id = ?1').bind(p.id).first();
    const now = Date.now(), tr = trialOn(row, now), active = !tr && row.vip && VIP[row.vip] && row.vip_until > now;
    if (active && VIP_RANK[row.vip] > VIP_RANK[tier]) return json({ error: 'have_better' }, 409);
    // the first subscription during / just after the free trial is cheaper
    const off = (tr || trialOff(row, now)) && !row.vip_last ? TRIAL_OFF : 0, price = Math.ceil(v.gems * (100 - off) / 100);
    if (!(await spend(db, p.id, price, 'vip ' + tier + (off ? ' trial' + off : '')))) return json({ error: 'no_gems' }, 402);
    // upgrading: the unused days of the lower tier come back as gems
    let back = 0;
    if (active && row.vip !== tier) back = Math.floor(VIP[row.vip].gems * Math.min(1, (row.vip_until - now) / (VIP[row.vip].days * DAY)));
    if (back > 0) await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(p.id, back), log(db, p.id, back, 'vip upgrade refund')]);
    // renewing before it ends: a few free days on top
    const early = active && row.vip_until - now <= VIP_EARLY_WIN * DAY ? VIP_EARLY_DAYS : 0;
    const until = (active && row.vip === tier ? row.vip_until : now) + (v.days + early) * DAY;
    const mo = active && row.vip !== tier ? Math.max(1, row.vip_mo) : active || (row.vip_last && now - row.vip_last < VIP_GRACE * DAY) ? row.vip_mo + 1 : 1;
    await db.prepare('UPDATE players SET vip = ?2, vip_until = ?3, vip_mo = ?4, vip_last = ?3 WHERE id = ?1').bind(p.id, tier, until, mo).run();
    return json({ ok: true, back, early, off, ...(await me(db, p)) });
  }

  // free VIP trial: gold for a day, once
  if (what === 'viptrial') {
    const now = Date.now();
    const row = await db.prepare('SELECT vip, vip_until, vip_mo, vip_tr, vip_last, created FROM players WHERE id = ?1').bind(p.id).first();
    if (!(await trialInfo(db, p.id, row, now)).can) return json({ error: 'taken' }, 409);
    const until = now + TRIAL_H * 3600000;
    const r = await db.prepare("UPDATE players SET vip = 'gold', vip_until = ?2, vip_tr = ?2 WHERE id = ?1 AND vip_tr = 0").bind(p.id, until).run();
    if (!r.meta.changes) return json({ error: 'taken' }, 409);
    return json({ ok: true, ...(await me(db, p)) });
  }

  // one-time gifts: given once per player, only to players who joined before the gift's date
  if (what === 'gift') {
    const g = GIFTS[body.k];
    if (!g) return json({ error: 'bad_input' }, 400);
    const row = await db.prepare('SELECT created FROM players WHERE id = ?1').bind(p.id).first();
    if (!row || row.created >= g.before) return json({ error: 'new' }, 409);
    const r = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(p.id, 'gift_' + body.k, Date.now()).run();
    if (!r.meta.changes) return json({ error: 'taken' }, 409);
    await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(p.id, g.gems), log(db, p.id, g.gems, 'gift ' + body.k)]);
    return json({ ok: true, gift: g.gems, ...(await me(db, p)) });
  }

  // the daily VIP gift: a few gems, and for gold and royal a free chest; once per UTC day
  if (what === 'vipday') {
    const row = await db.prepare('SELECT vip, vip_until FROM players WHERE id = ?1').bind(p.id).first();
    const now = Date.now(), v = row.vip_until > now && VIP[row.vip];
    if (!v) return json({ error: 'no_vip' }, 403);
    const day = dayKey(now);
    const r = await db.prepare('UPDATE players SET vip_day = ?2, gems = gems + ?3 WHERE id = ?1 AND vip_day != ?2').bind(p.id, day, v.day).run();
    if (!r.meta.changes) return json({ error: 'taken' }, 409);
    await log(db, p.id, v.day, 'vip day').run();
    const reward = { gems: v.day };
    if (v.chest) { const c = await openChest(db, p.id, CHESTS[v.chest]); Object.assign(reward, c, { chest: v.chest, gems: v.day + (c.gems || 0) }); }
    return json({ ok: true, reward, ...(await me(db, p)) });
  }

  if (what === 'chest') {
    const c = CHESTS[body.kind];
    if (!c) return json({ error: 'bad_input' }, 400);
    if (!(await spend(db, p.id, c.gems, 'chest ' + body.kind))) return json({ error: 'no_gems' }, 402);
    const reward = await openChest(db, p.id, c);
    return json({ ok: true, reward, ...(await me(db, p)) });
  }

  if (what === 'frame') {
    const f = String(body.frame || '');
    const row = await db.prepare('SELECT frames FROM players WHERE id = ?1').bind(p.id).first();
    const owned = JSON.parse(row.frames || '[]');
    if (f && !(f in FRAMES) && !(PRIZE_FRAMES.includes(f) && owned.includes(f))) return json({ error: 'bad_input' }, 400);
    if (f && !owned.includes(f)) {
      if (!(await spend(db, p.id, FRAMES[f], 'frame ' + f))) return json({ error: 'no_gems' }, 402);
      owned.push(f);
    }
    await db.prepare('UPDATE players SET frames = ?2, frame = ?3 WHERE id = ?1').bind(p.id, JSON.stringify(owned), f).run();
    return json({ ok: true, ...(await me(db, p)) });
  }

  if (what === 'announce') {
    const text = cleanText(body.text, 120);
    if (text.length < 3) return json({ error: 'bad_input' }, 400);
    const last = await db.prepare('SELECT MAX(created) AS t FROM announcements WHERE player = ?1').bind(p.id).first('t');
    if (last && Date.now() - last < ANNOUNCE_GAP_MS) return json({ error: 'slow_down' }, 429);
    if (!(await spend(db, p.id, ANNOUNCE_GEMS, 'announcement'))) return json({ error: 'no_gems' }, 402);
    const row = await db.prepare('SELECT frame FROM players WHERE id = ?1').bind(p.id).first();
    const now = Date.now();
    await db.prepare('INSERT INTO announcements (id, player, name, frame, text, created, expires) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
      .bind(uid(), p.id, p.name, row.frame || '', text, now, now + ANNOUNCE_HOURS * 3600000).run();
    return json({ ok: true, ...(await me(db, p)) });
  }
  return null;
}
