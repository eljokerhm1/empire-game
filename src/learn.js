// Daily money quiz (qz1) and mentors (mnt1).
// Quiz: one question a day for everyone (UAE day), one answer per player. Right = QZ_GEMS, every QZ_STREAK right days in a row = +QZ_BONUS.
// The right answer stays on the server until the player answers.
// Mentors: a player with MNT_MIN_W+ wealth and MNT_MIN_AGE days can switch "available"; a new player (MENTEE_AGE days, under MENTEE_W)
// picks one. They become friends, and both get gems when the new player reaches each step (with play days, so empty accounts don't pay).
import { log as gemLog } from './shop.js';
import { pushEvent } from './push.js';

const DAY = 86400000;
const dayOf = t => Math.floor((t + 4 * 3600000) / DAY);
export const QZ_GEMS = 3, QZ_STREAK = 7, QZ_BONUS = 10;
export const MNT_MIN_W = 1e9, MNT_MIN_AGE = 7, MNT_MAX = 5, MNT_WIN = 30, MENTEE_AGE = 3, MENTEE_W = 1e6;
// [wealth step, new player's gems, mentor's gems, play days needed]
export const MNT_STEPS = [[1e6, 5, 5, 2], [1e8, 10, 10, 3], [1e10, 20, 20, 5]];

// [question ar, options ar, question en, options en, right index, why ar, why en, guide page]
export const QZ = [
  ['مشروع تمنه 1000 وبيكسب 10 في الثانية، ومشروع تمنه 6000 وبيكسب 40 في الثانية. أنهي يرجّع تمنه أسرع؟', ['الأول', 'التاني', 'زي بعض'],
    'A business costs 1,000 and earns 10 a second; another costs 6,000 and earns 40 a second. Which pays back faster?', ['The first', 'The second', 'The same'], 0,
    'الأول بيرجّع تمنه في 100 ثانية، والتاني في 150. الأرخص هنا أسرع رغم إن دخله أقل.', 'The first pays back in 100 seconds, the second in 150. The cheaper one is faster here even though it earns less.', 'learn'],
  ['حاجة بتكبر 10% كل فترة. بعد كام فترة تقريباً تبقى الضعف؟', ['3', '7', '20'], 'Something grows 10% each period. After about how many periods does it double?', ['3', '7', '20'], 1,
    'بقاعدة الـ72: 72 ÷ 10 ≈ 7 فترات. ده سحر النمو المركب.', 'By the rule of 72: 72 ÷ 10 ≈ 7 periods. That is compound growth at work.', 'learn'],
  ['إيه معنى «تنويع المخاطرة»؟', ['تحط كل فلوسك في أحسن سهم', 'توزع فلوسك على حاجات مختلفة', 'ماتستثمرش خالص'], 'What does "spreading risk" mean?', ['Put all your money in the best stock', 'Split your money over different things', 'Never invest'], 1,
    'لما توزّع، وقوع حاجة واحدة مش بيكسرك.', 'When you spread it, one fall does not break you.', 'learn'],
  ['ليه تسيب جزء من الكاش احتياطي؟', ['علشان الأزمات والمرتبات المفاجئة', 'علشان الكاش بيكسب فايدة كبيرة', 'مفيش سبب'], 'Why keep part of your cash in reserve?', ['For crises and sudden costs', 'Because cash earns high interest', 'No reason'], 0,
    'الاحتياطي بيخليك تعدّي الأزمة من غير ما تبيع مشاريع بنص تمنها.', 'A reserve gets you through a crisis without selling businesses at half price.', 'learn'],
  ['الشمعة الخضرا في الرسم معناها إيه؟', ['السعر قفل أعلى من ما فتح', 'السعر قفل أقل من ما فتح', 'السوق مقفول'], 'What does a green candle on the chart mean?', ['The price closed above where it opened', 'The price closed below where it opened', 'The market is closed'], 0,
    'الخضرا = طلوع في الفترة دي، والحمرا = نزول.', 'Green = the price rose in that period, red = it fell.', 'markets'],
  ['إيه فايدة «الأمر عند سعر»؟', ['بيشتري أو يبيع لوحده لما السعر يوصل للرقم اللي اخترته', 'بيضمن إنك تكسب', 'بيلغي العمولة'], 'What is a price order for?', ['It buys or sells by itself when the price reaches your number', 'It guarantees a profit', 'It removes fees'], 0,
    'بيخليك تنفذ خطتك من غير ما تقعد تراقب، ومن غير ما الخوف أو الطمع يتحكم فيك.', 'It runs your plan without watching the screen, and without fear or greed deciding for you.', 'markets'],
  ['اللي ماسك كام في المية من أسهم شركة يبقى المسيطر عليها في اللعبة؟', ['25%', '51%', '90%'], 'In the game, what share of a company makes you its controller?', ['25%', '51%', '90%'], 1,
    'أكتر من النص (51%) بيدّيك السيطرة ودخل السيطرة.', 'More than half (51%) gives you control and the control income.', 'markets'],
  ['لما توصل لـ 25 وحدة من نفس المشروع بيحصل إيه؟', ['الدخل بيتضاعف', 'المشروع بيتقفل', 'السعر بيقل للنص'], 'What happens when you reach 25 units of the same business?', ['Its income doubles', 'It closes', 'Its price halves'], 0,
    'عند 25 و50 و100 و200 و300 و400 وحدة دخل المشروع بيتضاعف.', 'At 25, 50, 100, 200, 300 and 400 units the business income doubles.', 'invest'],
  ['لو بعت مشروع، بترجعلك كام تقريباً من تمنه؟', ['كله', 'حوالي النص', 'ولا حاجة'], 'If you sell a business, roughly how much of its price comes back?', ['All of it', 'About half', 'Nothing'], 1,
    'البيع بنص التمن تقريباً، فخليه للطوارئ بس.', 'Selling returns about half, so keep it for emergencies.', 'invest'],
  ['إيه اللي بيحصل لو التفتيش جه وورقة من أوراقك خلصانة؟', ['ولا حاجة', 'غرامة أو استئناف أو مهلة', 'المشروع بيكسب أكتر'], 'What happens if an inspector finds an expired paper?', ['Nothing', 'A fine, an appeal or a grace period', 'The business earns more'], 1,
    'جدد أوراقك قبل ما تخلص علشان سجلك يتحسن ودخلك يزيد شوية.', 'Renew papers before they expire so your record improves and your income gets a small boost.', 'invest'],
  ['في صفقات الاستثمار، إيه فايدة التأمين؟', ['بيرجعلك نص المبلغ لو خسرت', 'بيضاعف الربح', 'بيقصّر المدة'], 'In investment deals, what does insurance do?', ['Returns half the stake if you lose', 'Doubles the profit', 'Shortens the time'], 0,
    'التأمين مفيد أكتر في الصفقات الجريئة اللي فرصتها أقل.', 'Insurance helps most on daring deals with lower odds.', 'invest'],
  ['الصفقة الجريئة مقارنة بالآمنة:', ['ربح أكبر وفرصة نجاح أقل', 'ربح أقل وفرصة أكبر', 'زي بعض'], 'A daring deal compared with a safe one:', ['Bigger profit, lower odds', 'Smaller profit, higher odds', 'The same'], 0,
    'كل ما الربح المتوقع يكبر، المخاطرة عادة بتكبر معاه.', 'The bigger the expected profit, the bigger the risk usually is.', 'invest'],
  ['إمتى يكون وقت مناسب للبداية من جديد بنفوذ؟', ['أول ما تبدأ اللعبة', 'لما التقدم يبقى بطيء جداً والنقاط هتزود دخلك كتير', 'عمرك ما تعملها'], 'When is a good time to start over with influence?', ['As soon as you start', 'When progress is very slow and the points would raise income a lot', 'Never'], 1,
    'نقاط النفوذ بتخلي البداية التانية أسرع بكتير.', 'Influence points make the next run much faster.', 'invest'],
  ['لو بتقارن مشروعين، أهم رقم تبص عليه:', ['اسم المشروع', 'مدة الاسترداد', 'لون الكارت'], 'When comparing two businesses, the key number is:', ['The name', 'The payback time', 'The card colour'], 1,
    'مدة الاسترداد بتقولك فلوسك هترجع إمتى.', 'Payback time tells you when your money comes back.', 'learn'],
  ['إيه أكبر غلطة في البورصة؟', ['تبيع وانت خايف بعد نزلة وتشتري وانت طمعان بعد طلعة', 'تعمل خطة', 'توزع فلوسك'], 'What is the biggest stock market mistake?', ['Selling in fear after a drop and buying in greed after a rise', 'Having a plan', 'Spreading your money'], 0,
    'خطة مكتوبة قبل التداول بتحميك من المشاعر.', 'A written plan before trading protects you from emotions.', 'learn'],
  ['إعادة استثمار الأرباح يعني:', ['تصرف الأرباح', 'تشتري بيها حاجة بتكسب كمان', 'تسيبها في الخزنة'], 'Reinvesting profits means:', ['Spending them', 'Buying more things that earn', 'Leaving them in the safe'], 1,
    'كده الأرباح بتولّد أرباح، ودي الفائدة المركبة.', 'That way profits make profits: compound growth.', 'learn'],
  ['صندوق الاستثمار بيقلل المخاطرة إزاي؟', ['بيجمع فلوس ناس كتير ويوزعها', 'بيضمن الربح', 'بيشتري سهم واحد بس'], 'How does an investment fund lower risk?', ['It pools many people\'s money and spreads it', 'It guarantees profit', 'It buys one stock only'], 0,
    'التوزيع على حاجات كتير بيقلل أثر وقوع أي واحدة.', 'Spreading over many holdings softens any single fall.', 'markets'],
  ['تقرير الأرباح في اللعبة مين بيحدد نتيجته؟', ['أول لاعب يعرف', 'السيرفر، ومحدش يعرفها قبل الإعلان', 'أكبر مساهم'], 'Who decides an earnings report result in the game?', ['The first player to guess', 'The server; nobody knows before the report', 'The biggest holder'], 1,
    'علشان كده ناس كتير بتقلل المخاطرة قبل التقرير.', 'That is why many players lower risk before a report.', 'markets'],
  ['لو صندوق طوارئ بيغطي مصاريف كام شهر، بيحميك من إيه؟', ['إنك تبيع حاجة مهمة بخسارة أو تستلف بفايدة عالية', 'من الضرايب', 'من التضخم بالكامل'], 'An emergency fund covering a few months of costs protects you from:', ['Selling something at a loss or borrowing at a high rate', 'Taxes', 'Inflation entirely'], 0,
    'الاحتياطي بيدّيك وقت تفكر بدل ما تتصرف تحت ضغط.', 'A reserve gives you time to think instead of acting under pressure.', 'learn'],
  ['التضخم يعني:', ['الأسعار بتزيد مع الوقت فالفلوس بتشتري أقل', 'الأسعار بتقل', 'الفلوس بتزيد لوحدها'], 'Inflation means:', ['Prices rise over time, so money buys less', 'Prices fall', 'Money grows by itself'], 0,
    'علشان كده الفلوس النايمة بتخسر من قيمتها مع الوقت.', 'That is why idle money slowly loses value.', 'learn'],
  ['الفايدة البسيطة على 1000 بنسبة 10% في السنة لمدة 3 سنين:', ['300', '331', '1000'], 'Simple interest on 1,000 at 10% a year for 3 years:', ['300', '331', '1,000'], 0,
    'البسيطة بتتحسب على الأصل بس: 100 × 3. المركبة كانت هتبقى 331.', 'Simple interest is on the original only: 100 × 3. Compound would be 331.', 'learn'],
  ['الفايدة المركبة على 1000 بنسبة 10% لمدة سنتين تبقى كام؟', ['200', '210', '100'], 'Compound interest on 1,000 at 10% for two years is:', ['200', '210', '100'], 1,
    'السنة الأولى 100، والتانية 10% من 1100 = 110، المجموع 210.', 'Year one 100, year two 10% of 1,100 = 110, total 210.', 'learn'],
  ['الدخل الثابت من المشاريع مهم ليه لو البورصة وقعت؟', ['بيحميك ويخليك تشتري رخيص', 'مالوش علاقة', 'بيوقع معاها'], 'Why does steady business income matter when the market falls?', ['It protects you and lets you buy cheap', 'It does not', 'It falls too'], 0,
    'الدخل الثابت بيدّيك فلوس جديدة حتى والسوق نازل.', 'Steady income keeps new money coming even in a falling market.', 'markets'],
  ['في حرب التحالفات النتيجة بتتحسب بإيه؟', ['متوسط نسبة نمو ثروة الأعضاء', 'أغنى عضو', 'عدد الأعضاء'], 'How is the alliance war scored?', ['The members\' average wealth growth', 'The richest member', 'The number of members'], 0,
    'علشان كده تحالف صغير ممكن يكسب لو أعضاؤه كبروا بسرعة.', 'So a small alliance can win if its members grow fast.', 'alliances'],
  ['التحدي اليومي للتحالف بيطلب من كل عضو يودع كام من ثروته؟', ['1%', '10%', '50%'], 'The alliance daily challenge asks each member to deposit:', ['1% of their wealth', '10%', '50%'], 0,
    'لو 60% من الأعضاء عملوه، كل واحد بياخد جواهر وجزء من إيداعه يرجعله.', 'If 60% of members do it, each gets gems and part of the deposit back.', 'alliances'],
  ['كأس الدول بيتحسب على أحسن كام لاعب في كل دولة؟', ['10', '50', 'كل اللاعيبة'], 'The Country Cup counts each country\'s best:', ['10 players', '50 players', 'All players'], 1,
    'نقاطك هي نسبة نمو ثروتك في الأسبوع، فكل لاعب بيفرق.', 'Your points are your weekly growth, so every player counts.', 'contests'],
  ['«أبطال اليوم» بيرتب اللاعيبة بإيه؟', ['أكبر ثروة', 'أكبر نسبة نمو النهارده', 'أقدم حساب'], 'Today\'s champions ranks players by:', ['Biggest wealth', 'Biggest growth today', 'Oldest account'], 1,
    'كده حتى اللاعب الجديد عنده فرصة يطلع فوق.', 'So even a new player can reach the top.', 'contests'],
  ['درع السلسلة بيعمل إيه؟', ['بيحمي سلسلة الدخول لو فوّت يوم', 'بيضاعف الجواهر', 'بيحمي من الاستحواذ'], 'What does a streak shield do?', ['Protects your login streak if you miss a day', 'Doubles gems', 'Stops takeovers'], 0,
    'تقدر تشيل لحد درعين، وكل درع بيغطي يوم.', 'You can hold up to two, each covers one day.', 'gems-vip'],
  ['مين بيستفيد من «المدير الذهبي»؟', ['اللي مش بيفتح اللعبة كتير', 'اللي بيضغط بس', 'محدش'], 'Who benefits most from the golden manager?', ['Players who do not open the game often', 'Players who only tap', 'Nobody'], 0,
    'بيشتري المشاريع والترقيات لوحده وانت مش موجود.', 'It buys businesses and upgrades for you while you are away.', 'gems-vip'],
  ['الشركة اللي بتكسب لما الطاقة تغلى غالباً:', ['شركة بترول', 'شركة طيران', 'مطعم'], 'Which company usually gains when energy gets dearer?', ['An oil company', 'An airline', 'A restaurant'], 0,
    'شركات الطيران بتخسر لأن الوقود مصروف كبير عندها. ده سبب التوزيع بين قطاعات مختلفة.', 'Airlines lose because fuel is a big cost. That is why you spread across sectors.', 'learn'],
  ['السهم نزل 50%. محتاج يطلع كام علشان يرجع لسعره الأول؟', ['50%', '100%', '25%'], 'A stock falls 50%. How much must it rise to get back?', ['50%', '100%', '25%'], 1,
    'من 100 لـ 50 نزول 50%، ومن 50 لـ 100 طلوع 100%. الخسارة الكبيرة صعب تتعوض.', '100 to 50 is −50%, but 50 to 100 is +100%. Big losses are hard to recover.', 'learn'],
  ['قاعدة بسيطة لتقليل المخاطرة في البورصة:', ['ماتحطش في سهم واحد أكتر من جزء محدد من فلوسك', 'حط كل حاجة في سهم واحد', 'اشتري أي حاجة طالعة'], 'A simple rule to lower stock risk:', ['Cap how much goes into one stock', 'Put everything in one stock', 'Buy whatever is rising'], 0,
    'مثلاً: مش أكتر من ربع فلوسك في سهم واحد.', 'For example: no more than a quarter of your money in one stock.', 'learn'],
  ['الإشاعة في اللعبة بتعمل إيه في السهم؟', ['بتنزله فترة', 'بتطلعه للأبد', 'ولا حاجة'], 'What does a rumour do to a stock in the game?', ['Pushes it down for a while', 'Lifts it forever', 'Nothing'], 0,
    'والرقابة المالية ممكن تحقق مع اللي بيطلّع إشاعات كتير.', 'And the regulator may investigate players behind too many rumours.', 'markets'],
  ['لما حد يزايد عليك في المزاد الأسبوعي، فلوسك:', ['بترجعلك', 'بتضيع', 'بتروح للفايز'], 'If someone outbids you in the weekly auction, your money:', ['Comes back to you', 'Is lost', 'Goes to the winner'], 0,
    'الأعلى سعراً وقت القفل هو اللي بيكسب.', 'The highest bid at closing wins.', 'markets'],
  ['ترقيات الدخل الكبيرة مقارنة بمشروع جديد بنفس السعر:', ['غالباً أحسن', 'دايماً أسوأ', 'مالهاش لازمة'], 'A big income upgrade versus a new business at the same price:', ['Often better', 'Always worse', 'Useless'], 0,
    'لأنها بتضاعف دخل كل مشاريعك مرة واحدة.', 'Because it multiplies the income of all your businesses at once.', 'invest'],
  ['الشريك في صفقة الاستثمار:', ['بيزود الفرصة وياخد جزء من الربح', 'بياخد كل الربح', 'بيضمن النجاح'], 'A partner in an investment deal:', ['Raises the odds and takes part of the profit', 'Takes all the profit', 'Guarantees success'], 0,
    'احسبها: هل الفرصة الأعلى تستاهل الجزء اللي هيروح للشريك؟', 'Do the maths: are the better odds worth the partner\'s share?', 'invest'],
  ['المصروف الثابت هو:', ['مصروف بيتدفع سواء كسبت أو لأ، زي المرتبات', 'مصروف مرة واحدة', 'ربح'], 'A fixed cost is:', ['A cost you pay whether you earn or not, like wages', 'A one-off cost', 'A profit'], 0,
    'كل ما تكبر المصاريف الثابتة بتكبر، فخلي حسابك ليها.', 'Fixed costs grow as you grow, so plan for them.', 'invest'],
  ['فلوس الغياب في اللعبة:', ['ليها حد أقصى من الساعات', 'مالهاش حد', 'مش موجودة'], 'Away earnings in the game:', ['Have a maximum number of hours', 'Have no limit', 'Do not exist'], 0,
    'المدير و VIP وميزة الساعات الزيادة بيطوّلوا المدة.', 'Managers, VIP and the extra-hours perk make it longer.', 'start'],
  ['إمتى بتبان «العملة الذهبية»؟', ['وانت بتضغط أحياناً', 'لما تشتري جواهر', 'مرة في السنة'], 'When does the golden coin appear?', ['Now and then while you tap', 'When you buy gems', 'Once a year'], 0,
    'لو لحقتها ممكن تديك فلوس كتير أو تضاعف الضغط أو الدخل دقايق.', 'Catch it for a burst of cash or a few minutes of boosted taps or income.', 'start'],
  ['الفلوس في إمبراطورية الثروة:', ['افتراضية ومينفعش تتسحب', 'حقيقية', 'بتتحول لذهب'], 'The money in Wealth Empire is:', ['Virtual and cannot be withdrawn', 'Real', 'Turned into gold'], 0,
    'اللعبة للتسلية ولتعلم طريقة تفكير المستثمر.', 'The game is for fun and learning how investors think.', 'faq'],
];

let ready = false;
export async function learnSetup(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS quiz (player TEXT PRIMARY KEY, d INTEGER NOT NULL DEFAULT 0, pick INTEGER NOT NULL DEFAULT -1, streak INTEGER NOT NULL DEFAULT 0, best INTEGER NOT NULL DEFAULT 0, ok_n INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE TABLE IF NOT EXISTS mentees (mentee TEXT PRIMARY KEY, mentor TEXT NOT NULL, created INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS mentees_mentor ON mentees (mentor, created)'),
  ]);
  try { await db.prepare('ALTER TABLE players ADD COLUMN mnt_on INTEGER NOT NULL DEFAULT 0').run(); } catch { /* exists */ }
  ready = true;
}

const qOf = d => QZ[((d * 17) % QZ.length + QZ.length) % QZ.length];
function qView(d, lang, pick) {
  const q = qOf(d), en = lang === 'en';
  const v = { d, q: en ? q[2] : q[0], opts: en ? q[3] : q[1], page: q[7] };
  if (pick >= 0) Object.assign(v, { pick, right: q[4], ok: pick === q[4], why: en ? q[6] : q[5] });
  return v;
}

const wOf = p => Math.max(p.wealth || 0, p.nw || 0);
async function playDays(db, id) { return (await db.prepare('SELECT COUNT(*) AS n FROM seen WHERE player = ?1').bind(id).first('n').catch(() => 0)) || 0; }
async function steps(db, me, mentee, mentor, now) {
  // each step: reached? paid to me? (key per mentee, step and side)
  const p = await db.prepare('SELECT wealth, nw FROM players WHERE id = ?1').bind(mentee).first();
  const days = await playDays(db, mentee), side = me === mentor ? 'm' : 's';
  const { results } = await db.prepare("SELECT key FROM claims WHERE player = ?1 AND key LIKE ?2").bind(me, 'mnt:' + mentee + ':%').all();
  const paid = new Set(results.map(r => r.key));
  return MNT_STEPS.map(([at, gs, gm, dn], i) => ({ at, g: side === 'm' ? gm : gs, ok: !!p && wOf(p) >= at && days >= dn, days: dn, paid: paid.has(`mnt:${mentee}:${i}:${side}`), i, side }));
}

export async function learnRoute({ db, path, body, json, player }) {
  if (!path.startsWith('quiz/') && !path.startsWith('mnt/')) return null;
  const me = await player(body);
  if (!me) return json({ error: 'auth' }, 401);
  if (me.banned) return json({ error: 'banned' }, 403);
  const now = Date.now(), d = dayOf(now), lang = body.lang === 'en' ? 'en' : 'ar';

  /* ---- daily quiz ---- */
  if (path === 'quiz/today' || path === 'quiz/answer') {
    let r = await db.prepare('SELECT d, pick, streak, best, ok_n FROM quiz WHERE player = ?1').bind(me.id).first();
    if (!r) r = { d: 0, pick: -1, streak: 0, best: 0, ok_n: 0 };
    // a missed day or a wrong answer breaks the run
    const streak = r.d >= d - 1 ? r.streak : 0;
    if (path === 'quiz/today') {
      const done = r.d === d;
      return json({ ...qView(d, lang, done ? r.pick : -1), done, streak: done ? r.streak : streak, best: r.best, n: r.ok_n, reward: QZ_GEMS, every: QZ_STREAK, bonus: QZ_BONUS });
    }
    const pick = Number(body.pick), q = qOf(d);
    if (!Number.isInteger(pick) || pick < 0 || pick >= q[1].length) return json({ error: 'bad_input' }, 400);
    const ok = pick === q[4], ns = ok ? streak + 1 : 0;
    const u = await db.prepare(`INSERT INTO quiz (player, d, pick, streak, best, ok_n) VALUES (?1, ?2, ?3, ?4, ?4, ?5)
      ON CONFLICT(player) DO UPDATE SET d = ?2, pick = ?3, streak = ?4, best = MAX(best, ?4), ok_n = ok_n + ?5 WHERE quiz.d < ?2`).bind(me.id, d, pick, ns, ok ? 1 : 0).run();
    if (!u.meta.changes) return json({ error: 'claimed' }, 409);
    const got = ok ? QZ_GEMS + (ns % QZ_STREAK === 0 ? QZ_BONUS : 0) : 0;
    if (got) await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, got), gemLog(db, me.id, got, 'quiz ' + d)]);
    const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
    return json({ ok: true, ...qView(d, lang, pick), done: true, got, streak: ns, best: Math.max(r.best, ns), n: r.ok_n + (ok ? 1 : 0), gems: g });
  }

  /* ---- mentors ---- */
  const prow = await db.prepare('SELECT created, wealth, nw, mnt_on FROM players WHERE id = ?1').bind(me.id).first();
  const age = (now - (prow.created || now)) / DAY;
  const canMentor = wOf(prow) >= MNT_MIN_W && age >= MNT_MIN_AGE;
  const myMentor = await db.prepare('SELECT m.mentor, m.created, p.name, p.cur FROM mentees m JOIN players p ON p.id = m.mentor WHERE m.mentee = ?1').bind(me.id).first();
  const canPick = !myMentor && age <= MENTEE_AGE && wOf(prow) < MENTEE_W;
  const slotsUsed = async id => (await db.prepare('SELECT COUNT(*) AS n FROM mentees WHERE mentor = ?1 AND created > ?2').bind(id, now - MNT_WIN * DAY).first('n')) || 0;

  if (path === 'mnt/toggle') {
    if (!canMentor) return json({ error: 'not_yet' }, 403);
    await db.prepare('UPDATE players SET mnt_on = ?2 WHERE id = ?1').bind(me.id, body.on ? 1 : 0).run();
    return json({ ok: true, on: !!body.on });
  }
  if (path === 'mnt/list') {
    if (!canPick) return json({ list: [] });
    const { results } = await db.prepare(`SELECT p.id, p.name, p.cur, p.title, MAX(p.wealth, p.nw) AS w,
      (SELECT COUNT(*) FROM mentees m WHERE m.mentor = p.id AND m.created > ?3) AS n FROM players p
      WHERE p.banned = 0 AND p.mnt_on = 1 AND p.id != ?1 AND MAX(p.wealth, p.nw) >= ?2 AND p.updated > ?4
      ORDER BY p.updated DESC LIMIT 60`).bind(me.id, MNT_MIN_W, now - MNT_WIN * DAY, now - 3 * DAY).all();
    return json({ list: results.filter(r => r.n < MNT_MAX).slice(0, 20), max: MNT_MAX });
  }
  if (path === 'mnt/pick') {
    const id = String(body.mentor || '');
    if (!canPick) return json({ error: 'not_allowed' }, 403);
    if (!/^[0-9a-f-]{36}$/.test(id) || id === me.id) return json({ error: 'bad_input' }, 400);
    const m = await db.prepare('SELECT id, name, wealth, nw, mnt_on, banned FROM players WHERE id = ?1').bind(id).first();
    if (!m || m.banned || !m.mnt_on || wOf(m) < MNT_MIN_W) return json({ error: 'not_found' }, 404);
    if (await slotsUsed(id) >= MNT_MAX) return json({ error: 'full' }, 409);
    const r = await db.prepare('INSERT OR IGNORE INTO mentees (mentee, mentor, created) VALUES (?1, ?2, ?3)').bind(me.id, id, now).run();
    if (!r.meta.changes) return json({ error: 'claimed' }, 409);
    // friends at once, so they can message and send gifts
    const [a, b] = me.id < id ? [me.id, id] : [id, me.id];
    await db.prepare("INSERT INTO friends (a, b, st, by, created) VALUES (?1, ?2, 'f', ?3, ?4) ON CONFLICT(a, b) DO UPDATE SET st = 'f'").bind(a, b, me.id, now).run().catch(() => {});
    await pushEvent(db, id, 'mnt', { n: me.name });
    return json({ ok: true, mentor: { id, name: m.name } });
  }
  if (path === 'mnt/state' || path === 'mnt/claim') {
    const { results: kids } = await db.prepare(`SELECT m.mentee, m.created, p.name, p.cur, MAX(p.wealth, p.nw) AS w FROM mentees m JOIN players p ON p.id = m.mentee
      WHERE m.mentor = ?1 AND p.banned = 0 ORDER BY m.created DESC LIMIT 20`).bind(me.id).all();
    const mine = [];
    for (const k of kids) mine.push({ id: k.mentee, name: k.name, cur: k.cur, w: k.w, since: k.created, steps: await steps(db, me.id, k.mentee, me.id, now) });
    const up = myMentor ? { id: myMentor.mentor, name: myMentor.name, cur: myMentor.cur, since: myMentor.created, steps: await steps(db, me.id, me.id, myMentor.mentor, now) } : null;
    const readyAll = [...mine.flatMap(k => k.steps.filter(s => s.ok && !s.paid).map(s => ({ ...s, mentee: k.id }))),
      ...(up ? up.steps.filter(s => s.ok && !s.paid).map(s => ({ ...s, mentee: me.id })) : [])];
    if (path === 'mnt/claim') {
      let got = 0;
      for (const s of readyAll) {
        const c = await db.prepare('INSERT OR IGNORE INTO claims (player, key, created) VALUES (?1, ?2, ?3)').bind(me.id, `mnt:${s.mentee}:${s.i}:${s.side}`, now).run();
        if (c.meta.changes) got += s.g;
      }
      if (!got) return json({ error: 'nothing' }, 409);
      await db.batch([db.prepare('UPDATE players SET gems = gems + ?2 WHERE id = ?1').bind(me.id, got), gemLog(db, me.id, got, 'mentor')]);
      const g = await db.prepare('SELECT gems FROM players WHERE id = ?1').bind(me.id).first('gems');
      return json({ ok: true, got, gems: g });
    }
    return json({ canMentor, on: !!prow.mnt_on, canPick, minW: MNT_MIN_W, minAge: MNT_MIN_AGE, max: MNT_MAX, used: await slotsUsed(me.id),
      menteeAge: MENTEE_AGE, menteeW: MENTEE_W, stepsDef: MNT_STEPS, mine, up, ready: readyAll.reduce((a, s) => a + s.g, 0) });
  }
  return json({ error: 'not_found' }, 404);
}
