// Run: npm test. Can a person find every posted line? Made-up statements from tools/make-sample-history.js, compared line by line.
const test = require('node:test');
const assert = require('node:assert/strict');
const MC = require('../engine.js');
const H = require('../tools/make-sample-history.js');
const { D } = MC;
const pdfjs = (() => { const w = console.warn, l = console.log; console.warn = console.log = () => {};
  try { return require('pdfjs-dist/legacy/build/pdf.js'); } finally { console.warn = w; console.log = l; } })();
const quiet = async f => { const w = console.log; console.log = () => {}; try { return await f(); } finally { console.log = w; } };

async function load(files, lib = MC.newLibrary()) {
  for (const f of files) (await quiet(() => MC.readPdf(pdfjs, new Uint8Array(f.bytes)))).forEach(s => MC.addStatement(lib, s));
  return lib;
}
/** Every truth line must match exactly one list row on account, date, cents, the bank's first line and page. Returns what does not. */
function compare(lib, truth, list = MC.allTxns(lib)) {
  const ko = Object.fromEntries(lib.statements.map(s => [s.id, s.accountKey]));
  const key = r => [r.account, r.date, r.cents, r.description, r.page].join(' | ');
  const have = new Map();
  for (const t of list) { const k = key({ account: ko[t.statementId], date: D.iso(t.posted), cents: t.amount, description: t.head || t.description, page: t.page }); have.set(k, (have.get(k) || 0) + 1); }
  const want = new Map(); for (const r of truth) want.set(key(r), (want.get(key(r)) || 0) + 1);
  const bad = [];
  for (const [k, n] of want) if ((have.get(k) || 0) !== n) bad.push(`expected ${n}, found ${have.get(k) || 0}: ${k}`);
  for (const [k, n] of have) if (!want.has(k)) bad.push(`not in the PDF (${n}): ${k}`);
  return bad;
}
const FILES = H.build(), TRUTH = FILES.flatMap(f => f.truth);

test('every posted line is in the list once, with its own date, amount, words and page, account by account', async () => {
  const lib = await load(FILES);
  assert.deepEqual(compare(lib, TRUTH), []);
  for (const acct of ['214', '381', '6060']) {
    const n = TRUTH.filter(r => r.account === acct).length;
    assert.equal(MC.findTxns(lib, { account: acct }).length, n, `account ••${acct}`);
  }
  assert.equal(MC.allTxns(lib).length, 61);
  assert.ok(TRUTH.some(r => r.page === 2 && r.account === '381'), 'November Savings is on page 2');
});

test('two identical purchases on the same day both survive, and importing every file again adds nothing', async () => {
  const lib = await load(FILES);
  const cafe = MC.findTxns(lib, { q: 'corner cafe 9.75', from: D.day(2026, 11, 3), to: D.day(2026, 11, 3) });
  assert.equal(cafe.length, 2);
  assert.notEqual(cafe[0].id, cafe[1].id);
  const ids = MC.allTxns(lib).map(t => t.id).join();
  await load(FILES, lib); await load([...FILES].reverse(), lib);
  assert.equal(MC.allTxns(lib).map(t => t.id).join(), ids);
});

test('planted: a copy of the list missing one of the identical purchases fails the line-by-line check', async () => {
  const lib = await load(FILES);
  const list = MC.allTxns(lib), i = list.findIndex(t => /CORNER CAFE/.test(t.description) && D.iso(t.posted) === '2026-11-03');
  const bad = compare(lib, TRUTH, list.filter((_, j) => j !== i));
  assert.equal(bad.length, 1);
  assert.match(bad[0], /expected 2, found 1: 214 \| 2026-11-03 \| -975 \| Point Of Sale Withdrawal CORNER CAFE \| 1/);
  // The same mistake inside the reader (same-day twins sharing one id) is caught too.
  const twins = list.map(t => ({ ...t, id: t.id.replace(/#\d+$/, '') })), seen = new Set();
  assert.equal(compare(lib, TRUTH, twins.filter(t => !seen.has(t.id) && seen.add(t.id))).length, 1);
});

test('a line the reader never got shows as a gap: the statement no longer adds up to its printed balance', async () => {
  const drop = H.MONTHS['11'].checking.findIndex(r => /CORNER CAFE/.test(r[1]));
  const lib = await load(H.build({ month: '11', acct: 'checking', index: drop }));
  assert.equal(compare(lib, TRUTH).length, 1);
  const gaps = MC.findGaps(lib, D.day(2026, 11, 1), D.day(2026, 11, 30));
  const short = gaps.filter(g => g.kind === 'short');
  assert.equal(short.length, 1);
  assert.equal(short[0].label, 'Everyday Checking ••214');
  assert.equal(Math.abs(short[0].cents), 975);
  assert.equal(MC.findGaps(await load(FILES), D.day(2026, 11, 1), D.day(2026, 11, 30)).filter(g => g.kind === 'short').length, 0, 'clean files: no gap');
});

test('days a statement does not cover are named: the card ends Nov 17', async () => {
  const lib = await load(FILES);
  const days = MC.findGaps(lib, D.day(2026, 11, 1), D.day(2026, 11, 30)).filter(g => g.kind === 'days');
  assert.deepEqual(days.map(g => [g.label, D.iso(g.from), D.iso(g.to)]), [['Chase Freedom ••6060', '2026-11-18', '2026-11-30']]);
});

test('search by the name, by the bank\'s own words, and by amount', async () => {
  const lib = await load(FILES);
  const ids = q => MC.findTxns(lib, { q }).map(t => D.iso(t.posted));
  assert.deepEqual(ids('pixelpass'), ['2026-08-20', '2026-11-20']);
  assert.deepEqual(ids('30.58'), ['2026-08-20', '2026-11-20']);
  assert.deepEqual(ids('$30.58'), ['2026-08-20', '2026-11-20']);
  assert.deepEqual(ids('klemm'), ['2026-11-07']);
  assert.deepEqual(ids('seattle'), ['2026-11-07'], 'the second line of the bank\'s words');
  assert.deepEqual(ids('47.18'), ['2026-11-07']);
  assert.deepEqual(ids('1,350'), ['2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01']);
  assert.deepEqual(ids('nothing like this'), []);
  const nov = MC.findTxns(lib, { q: 'pixelpass', from: D.day(2026, 11, 1), to: D.day(2026, 11, 30) });
  assert.equal(nov.length, 1);
});

test('every kind of row is findable, and each says where it counts in the report', async () => {
  const lib = await load(FILES);
  const all = MC.allTxns(lib), where = MC.countedAs(lib, all);
  assert.equal(Object.keys(where).length, all.length, 'every row counts somewhere');
  const kinds = new Set(Object.values(where).map(w => w.k));
  for (const k of ['income', 'everyday', 'fees', 'moved', 'cardBuy', 'cardCredit', 'cardPay', 'maybeBill']) assert.ok(kinds.has(k), k);
  const refund = all.find(t => /REFUND/.test(t.description));
  assert.equal(where[refund.id].label, 'Money in');
});

test('the card payment: both entries are findable and linked, and it is not counted as spending', async () => {
  const lib = await load(FILES);
  const pay = MC.findTxns(lib, { q: '210.00' });
  assert.deepEqual(pay.map(t => t.head || t.description), ['Electronic Withdrawal CHASE CREDIT CRD - EPAY', 'Payment Thank You-Mobile']);
  const pair = MC.transferPairs(lib).confirmed.find(p => p.out.id === pay[0].id);
  assert.equal(pair.in.id, pay[1].id);
  const nov = MC.monthOverview(lib, D.day(2026, 11, 1));
  assert.equal(nov.groups.cardBuy.cents, 12500, 'the card purchase counts');
  assert.ok(!nov.groups.everyday.rows.some(t => t.id === pay[0].id) && !nov.groups.debt.rows.some(t => t.id === pay[0].id), 'the payment does not count again');
});

// ---------- Recurring: built on the same rows ----------
const NOV = D.day(2026, 11, 1);
const figures = lib => MC.monthsCovered(lib).map(m => { const o = MC.monthOverview(lib, m); return JSON.stringify([o.received, o.withdrawn, o.spent, o.paidOut, Object.fromEntries(Object.entries(o.groups).map(([k, g]) => [k, g.cents]))]); }).join();

test('the quarterly merchant: two charges at a steady gap, so I ask; search and Recurring hold the same two rows', async () => {
  const lib = await load(FILES);
  const r = MC.recurringMonth(lib, NOV), px = r.items.find(i => i.name === 'Pixelpass Anime');
  assert.equal(px.status, 'likely'); assert.equal(px.word, 'Every 3 months');
  assert.deepEqual(r.ask.map(i => i.name).sort(), ['Oakdale Water', 'Pixelpass Anime']);
  assert.deepEqual(px.rows.map(t => t.id), MC.findTxns(lib, { q: 'pixelpass' }).map(t => t.id));
  assert.equal(r.paid.find(x => x.i.key === px.key).cents, 3058, 'counted, and shown as not confirmed');
  assert.equal(px.unsure, true);
  assert.equal(MC.paidInYear(px, 2026).cents, 6116);
});

test('confirmed quarterly: November $30.58 paid, 2026 $61.16 paid, about $10.19 a month, and no report figure moves', async () => {
  const lib = await load(FILES), before = figures(lib);
  const key = MC.recurringItems(lib).find(i => i.name === 'Pixelpass Anime').key;
  MC.answerRecurring(lib, key, 'quarterly');
  const r = MC.recurringMonth(lib, NOV), px = r.items.find(i => i.key === key);
  assert.equal(r.paid.find(x => x.i.key === key).cents, 3058);
  assert.equal(MC.paidInYear(px, 2026).cents, 6116);
  assert.equal(MC.paidInYear(px, 2026).rows.length, 2);
  assert.equal(px.perMonth, 1019); // 3058 / 3, rounded to the cent
  assert.equal(MC.M.dollars(px.perMonth), '$10.19');
  assert.equal(D.iso(px.expected), '2027-02-19');
  assert.equal(px.perYear, 12232, '4 × $30.58');
  assert.equal(MC.recurringItems(lib).find(i => i.name === 'Riverside Apartments').perYear, 1620000, '12 × $1,350');
  assert.ok(r.changed.reasons.some(x => x.text === 'Pixelpass Anime ($30.58, every 3 months) posted in November.'));
  assert.equal(figures(lib), before, 'recurring is a label: every report figure is the same');
  MC.answerRecurring(lib, key, null);
  assert.equal(MC.recurringItems(lib).find(i => i.key === key).status, 'likely', 'Undo puts the question back');
});

test('Skip keeps both charges findable; "only once" drops it from Recurring but never from the list', async () => {
  const lib = await load(FILES), key = MC.recurringItems(lib).find(i => i.name === 'Pixelpass Anime').key;
  MC.answerRecurring(lib, key, 'skip');
  const r = MC.recurringMonth(lib, NOV);
  assert.ok(!r.ask.some(i => i.key === key));
  assert.ok(r.unsure.some(i => i.key === key), 'still shown as not sure');
  assert.equal(MC.findTxns(lib, { q: 'pixelpass' }).length, 2);
  MC.answerRecurring(lib, key, 'once');
  assert.ok(!MC.recurringItems(lib).some(i => i.key === key));
  assert.equal(MC.findTxns(lib, { q: '30.58' }).length, 2);
});

test('steady monthly charges are recognised without a question; uneven bills say "Timing varies"; groceries are not recurring', async () => {
  const lib = await load(FILES), items = MC.recurringItems(lib), by = n => items.find(i => i.name === n);
  for (const n of ['Riverside Apartments', 'Streambox', 'City Power', 'Ironworks GYM']) { assert.equal(by(n).status, 'seen', n); assert.equal(by(n).word, 'Every month', n); }
  assert.equal(by('Oakdale Water').word, 'Timing varies');
  assert.equal(by('Oakdale Water').expected, null, 'no expected date without a steady gap');
  assert.ok(!by('Green Leaf Grocery') && !by('Corner Cafe'));
  const r = MC.recurringMonth(lib, NOV);
  assert.equal(r.total, 135000 + 1599 + 11260 + 3499 + 3058, 'the quarterly charge counts, not yet confirmed');
  assert.ok(!r.paid.some(x => x.i.name === 'Oakdale Water'), 'timing varies counts only once you say yes');
  assert.ok(r.ask.some(i => i.name === 'Oakdale Water'));
  assert.ok(r.changed.reasons.some(x => x.text === 'Ironworks GYM went from $29.99 to $34.99.'));
  assert.deepEqual(r.expected.map(x => [x.i.name, D.iso(x.on)]), [['Riverside Apartments', '2026-12-01'], ['Streambox', '2026-12-12'], ['City Power', '2026-12-14'], ['Ironworks GYM', '2026-12-15']]);
});

test('a payment to my card says so in the list', async () => {
  const lib = await load(FILES), t = MC.findTxns(lib, { q: 'chase credit' })[0];
  assert.equal(MC.countedAs(lib, [t])[t.id].label, 'Paid to my card');
});

// ---------- Made-up libraries for the edges the PDFs do not reach ----------
function synth(rowsByAcct) {
  const lib = MC.newLibrary();
  for (const [key, type, rows] of rowsByAcct) {
    const list = rows.map(([iso, desc, cents], n) => ({ id: `${key}|${iso}|${desc}#${n}`, posted: D.day(+iso.slice(0, 4), +iso.slice(5, 7), +iso.slice(8)), description: desc, amount: cents, flags: [], page: 1, rect: null, ...(type === 'card' ? { cardKind: cents < 0 ? 'purchase' : 'credit' } : {}) }));
    const from = Math.min(...list.map(t => t.posted)), to = Math.max(...list.map(t => t.posted));
    MC.addStatement(lib, { id: `${key}|x`, bank: 'Test Bank', accountName: type === 'card' ? 'Test Card' : 'Checking', accountKey: key, accountType: type === 'card' ? 'card' : 'checkingSavings',
      periodStart: from, periodEnd: to, opening: 0, closing: list.reduce((n, t) => n + t.amount, 0), rows: list, pageCount: 1, reviewed: false });
  }
  return lib;
}
test('recurring edges: a card subscription, gaps of exactly 26 and 35 days, one renewing charge asked, a yearly answer, "Timing varies" by answer', () => {
  const lib = synth([['9001', 'card', [['2026-01-10', 'STREAMFLIX', -999], ['2026-02-10', 'STREAMFLIX', -999], ['2026-03-10', 'STREAMFLIX', -999]]],
    ['1111', 'bank', [['2026-01-01', 'EDGE CLUB MEMBERSHIP', -1000], ['2026-01-27', 'EDGE CLUB MEMBERSHIP', -1000], ['2026-03-03', 'EDGE CLUB MEMBERSHIP', -1000],
      ['2026-02-02', 'ACME INSURANCE ANNUAL', -60000], ['2026-01-05', 'HILLTOP PHONE BILL PAY', -5000], ['2026-02-25', 'HILLTOP PHONE BILL PAY', -5000]]]]);
  const by = n => MC.recurringItems(lib).find(i => i.name.toUpperCase().startsWith(n));
  assert.equal(by('STREAMFLIX').status, 'seen', 'a card purchase can recur');
  assert.equal(by('EDGE CLUB').word, 'Every month', '26 and 35 days are both a month');
  assert.equal(by('ACME').status, 'single');
  assert.ok(MC.recurringMonth(lib, D.day(2026, 2, 1)).ask.some(i => i.name.toUpperCase().startsWith('ACME')), 'one renewing charge is asked');
  MC.answerRecurring(lib, by('ACME').key, 'yearly');
  assert.equal(by('ACME').word, 'Every year'); assert.equal(by('ACME').perMonth, 5000); assert.equal(by('ACME').perYear, 60000);
  assert.equal(by('HILLTOP').word, 'Timing varies');
  MC.answerRecurring(lib, by('HILLTOP').key, 'varies');
  assert.equal(by('HILLTOP').status, 'confirmed'); assert.equal(by('HILLTOP').expected, null); assert.equal(by('HILLTOP').word, 'Timing varies');
  MC.answerRecurring(lib, by('EDGE CLUB').key, 'weekly');
  assert.equal(by('EDGE CLUB').word, 'Every week'); assert.equal(by('EDGE CLUB').perYear, 52000);
  MC.answerRecurring(lib, by('EDGE CLUB').key, 'biweekly');
  assert.equal(by('EDGE CLUB').perYear, 26000);
});
test('a confirmed bill says Bills in the list, and a whole-dollar search matches the dollars only', async () => {
  const lib = await load(FILES);
  lib.billMerchants = [MC.merchant('Electronic Withdrawal CITY POWER - BILL PAY')];
  const t = MC.findTxns(lib, { q: 'city power', from: D.day(2026, 11, 1), to: D.day(2026, 11, 30) })[0];
  assert.equal(MC.countedAs(lib, [t])[t.id].label, 'Bills');
  assert.deepEqual(MC.findTxns(lib, { q: '112' }).map(x => D.iso(x.posted)), ['2026-08-26', '2026-11-14'], '$112.35 and $112.60');
  assert.deepEqual(MC.findTxns(lib, { q: '9' }).map(x => x.amount), [-975, -975, -975], 'dollars 9 means $9.xx, not every 9');
});

test('round 1 review: look-alike words, a skipped month, two charges on one day, signs and dates in search, and a missing statement', async () => {
  const lib = synth([['1111', 'bank', [['2026-08-10', 'WATERFRONT GRILL', -4100], ['2026-10-26', 'WATERFRONT GRILL', -4100], ['2026-09-02', 'CAR RENTAL CO', -9000], ['2026-09-03', "BILL'S BURGERS", -1200],
    ['2026-08-16', 'FAMILY SWIM CLUB', -4000], ['2026-08-16', 'FAMILY SWIM CLUB', -4000], ['2026-09-16', 'FAMILY SWIM CLUB', -4000], ['2026-09-16', 'FAMILY SWIM CLUB', -4000], ['2026-10-16', 'FAMILY SWIM CLUB', -4000], ['2026-10-16', 'FAMILY SWIM CLUB', -4000],
    ['2026-08-05', 'CLOUDBOX STORAGE', -299], ['2026-09-05', 'CLOUDBOX STORAGE', -299], ['2026-11-05', 'CLOUDBOX STORAGE', -299]]]]);
  const names = MC.recurringItems(lib).map(i => [i.name.toUpperCase(), i.status]);
  assert.ok(!names.some(([n]) => /WATERFRONT|RENTAL|BILL'S/.test(n)), 'shops are not bills: ' + JSON.stringify(names));
  assert.deepEqual(names.find(([n]) => n.startsWith('FAMILY')), ['FAMILY SWIM CLUB', 'seen'], 'two charges on one day are one date');
  assert.equal(MC.recurringItems(lib).find(i => i.name.toUpperCase().startsWith('FAMILY')).cents, 8000);
  assert.deepEqual(names.find(([n]) => n.startsWith('CLOUDBOX')), ['CLOUDBOX STORAGE', 'likely'], 'a skipped month is asked, not dropped');
  const h = await load(FILES), n = q => MC.findTxns(h, { q }).length;
  for (const q of ['30.58', '$30.58', '-30.58', '−30.58', '-$30.58']) assert.equal(n(q), 2, q);
  assert.equal(n('+22.80'), 2, 'the purchase and its refund');
  for (const q of ['nov 20', 'Nov 20', '11/20', '2026-11-20']) assert.equal(n(q), 1, q);
  assert.equal(n('pixelpass nov 20'), 1);
  // Without the November bank statement, nothing is said to be missing from November.
  const part = await load(FILES.filter(f => !/2026-11\.pdf$/.test(f.name)));
  const r = MC.recurringMonth(part, D.day(2026, 11, 1));
  assert.ok(!r.changed?.reasons.length, 'no "not in November" claims');
  assert.ok(r.changed?.missing.some(t => /Everyday Checking ••214 has no statement for all of November/.test(t)), JSON.stringify(r.changed));
});

test('every answer can be asked again', async () => {
  const lib = await load(FILES), key = MC.recurringItems(lib).find(i => i.name === 'Pixelpass Anime').key;
  MC.answerRecurring(lib, key, 'once');
  assert.deepEqual(MC.answeredRecurring(lib).map(a => [a.name, a.said]), [['Pixelpass Anime', 'once']]);
  MC.answerRecurring(lib, key, null);
  assert.equal(MC.recurringItems(lib).find(i => i.key === key).status, 'likely');
});

test('round 2 review: shop visits are not bills, bill words only where the bank puts them, month words only as dates, expected dates only past coverage', async () => {
  const lib = synth([['1111', 'bank', [['2026-11-03', 'QUICKFUEL #88', -4810], ['2026-11-10', 'QUICKFUEL #88', -5220], ['2026-10-02', 'NOODLE HOUSE', -1990], ['2026-11-01', 'NOODLE HOUSE', -2210],
    ['2026-11-02', 'GREEN LEAF GROCERY', -7000], ['2026-11-09', 'GREEN LEAF GROCERY', -9100], ['2026-11-16', 'GREEN LEAF GROCERY', -6400], ['2026-11-23', 'GREEN LEAF GROCERY', -8500],
    ['2026-11-05', 'WATER STREET CAFE', -900], ['2026-11-06', 'PHONE REPAIR SHOP', -4000], ['2026-11-07', 'BILL MILLER BBQ', -1500],
    ['2026-06-12', 'STREAMBOX - SUBSCRIPTION', -1599], ['2026-07-12', 'STREAMBOX - SUBSCRIPTION', -1599], ['2026-08-12', 'STREAMBOX - SUBSCRIPTION', -1599], ['2026-09-12', 'STREAMBOX - SUBSCRIPTION', -1599],
    ['2026-09-30', 'SEPHORA', -3000], ['2026-09-30', 'BAKERY', -3000], ['2026-11-04', 'MARATHON SPORTS', -4000], ['2026-11-08', '24/7 FITNESS', -2500], ['2026-11-30', 'ACH_DEBIT COMCAST', -8000]]]]);
  const items = MC.recurringItems(lib).map(i => i.name.toUpperCase());
  for (const shop of ['QUICKFUEL', 'NOODLE', 'GREEN LEAF', 'WATER STREET', 'PHONE REPAIR', 'BILL MILLER']) assert.ok(!items.some(n => n.startsWith(shop)), shop + ' is not recurring: ' + items);
  const sep = MC.recurringMonth(lib, D.day(2026, 9, 1));
  assert.deepEqual(sep.expected, [], 'Oct 12 is inside the statements and nothing posted, so it is not "expected"');
  const n = q => MC.findTxns(lib, { q }).map(t => t.description);
  assert.deepEqual(n('marathon 40'), ['MARATHON SPORTS']);
  assert.deepEqual(n('sephora 30'), ['SEPHORA']);
  assert.deepEqual(n('24/7 fitness'), ['24/7 FITNESS']);
  assert.deepEqual(n('ach_debit'), ['ACH_DEBIT COMCAST']);
  assert.deepEqual(n('sep 30').sort(), ['BAKERY', 'SEPHORA']);
  for (const q of ['11/30/2026', '11/30/26', 'november 30']) assert.deepEqual(n(q), ['ACH_DEBIT COMCAST'], q);
  assert.deepEqual(MC.searchWords('−30.58 Nov 20'), ['30.58', 'nov_20'], 'the screen highlights the same words the engine searched');
});
test('the place a row counts is cached until the library changes', async () => {
  const lib = await load(FILES), t = MC.findTxns(lib, { q: 'city power', from: D.day(2026, 11, 1) })[0];
  assert.equal(MC.countedAs(lib, [t])[t.id].label, 'Needs an answer');
  lib.billMerchants = [MC.merchant(t.head)];
  assert.equal(MC.countedAs(lib, [t])[t.id].label, 'Bills', 'an answer is seen at once');
});

test('round 5 review: changing bank words are one merchant, weekly one-price buys are asked, steady dates with changing amounts are asked, more date forms', async () => {
  const lib = synth([['1111', 'bank', [['2026-08-03', 'STREAMFLIX 4410', -999], ['2026-09-03', 'STREAMFLIX 5521', -999], ['2026-10-03', 'STREAMFLIX 7302', -1099],
    ['2026-11-02', 'BEAN HOUSE', -525], ['2026-11-09', 'BEAN HOUSE', -525], ['2026-11-16', 'BEAN HOUSE', -525], ['2026-11-23', 'BEAN HOUSE', -525],
    ['2026-08-20', 'CLOUD GAMES', -1500], ['2026-09-20', 'CLOUD GAMES', -2600], ['2026-10-20', 'CLOUD GAMES', -900]]]]);
  const by = n => MC.recurringItems(lib).find(i => i.name.toUpperCase().startsWith(n));
  assert.equal(by('STREAMFLIX').rows.length, 3, 'one merchant'); assert.equal(by('STREAMFLIX').status, 'seen');
  assert.equal(by('BEAN HOUSE').status, 'unsteady', 'asked'); assert.ok(!MC.recurringMonth(lib, D.day(2026, 11, 1)).paid.some(x => x.i.name.toUpperCase().startsWith('BEAN')), 'not counted');
  assert.equal(by('CLOUD GAMES').status, 'unsteady');
  const h = await load(FILES), n = q => MC.findTxns(h, { q }).length;
  for (const q of ['11-07', 'nov 07', '7 nov', 'Nov 7, 2026', 'klemm november']) assert.equal(n(q), 1, q);
});
