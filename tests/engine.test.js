// Run: npm test (from Money-Checker/web). Ports of the Swift tests, plus the export contract.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const MC = require('../engine.js');
const { D, M } = MC;

const pdfjs = (() => { // pdf.js prints canvas warnings in Node; reading text does not need canvas.
  const warn = console.warn, log = console.log; console.warn = console.log = () => {};
  try { return require('pdfjs-dist/legacy/build/pdf.js'); } finally { console.warn = warn; console.log = log; }
})();
const FIX = path.join(__dirname, '../fixtures');
const read = async name => (await MC.readPdf(pdfjs, new Uint8Array(fs.readFileSync(path.join(FIX, name)))))[0];
const OCT = 'sample-bank-checking-2026-11-03.pdf', NOV = 'sample-bank-checking-2026-12-03.pdf';
const d = (m, dd, y = 2026) => D.day(y, m, dd);
const C0 = { payrollSource: null, bills: new Set() };
const txn = (id, posted, description, amount) => ({ id, posted, description, amount, flags: [], edited: false });
const groceries = (t, c = C0) => MC.categories(t, c).find(x => x.name === 'Groceries')?.cents || 0;

// What SampleStatements.swift drew for November (money in positive).
const NOV_ROWS = [[11,5,'QUICKFUEL',-4800],[11,7,'NOODLE HOUSE',-4000],[11,8,'PHONE CO',-6500],[11,9,'FRESH MART #212',-3760],[11,10,'PHARMACY',-3850],
  [11,13,'ACME CO PAYROLL',185000],[11,13,'TO SAVINGS 7730',-10000],[11,13,'TACO STAND',-4200],[11,14,'FRESH MART #212',-6825],[11,15,'SAFE AUTO INSURANCE',-14200],
  [11,15,'CORNER CAFE',-2800],[11,16,'QUICKFUEL',-5200],[11,18,'VISTA CARD AUTOPAY',-25000],[11,18,'CORNER AUTO REPAIR',-38640],[11,19,'FRESH MART #212',-4175],
  [11,20,'CITY ELECTRIC',-9600],[11,20,'NOODLE HOUSE',-5500],[11,21,'PIZZA PLACE',-3700],[11,22,'STREAMFLIX',-1599],[11,23,'FITPASS',-4120],
  [11,24,'FRESH MART #212',-5000],[11,25,'STUDENT LOAN',-18000],[11,26,'FAMILY DINER',-5000],[11,27,'ACME CO PAYROLL',185000],[11,27,'TO SAVINGS 7730',-10000],
  [11,28,'FRESH MART #212',-5000],[11,29,'TACO STAND',-3800],[12,1,'RENT OAK APTS',-120000],[12,1,'FRESH MART #212',-4000],[12,2,'QUICKFUEL',-4500]];

test('money and days', () => {
  assert.equal(MC.M.cents('1,234.56'), 123456);
  assert.equal(MC.M.cents('12.5'), null);
  assert.equal(MC.M.signed(-123456), '−1,234.56');
  assert.equal(D.iso(d(2, 29, 2028)), '2028-02-29');
  assert.equal(D.withWeekday(d(11, 13)), 'Fri Nov 13');
  assert.equal(D.monthEnd(d(12, 5)), d(12, 31));
});

test('date proof: November groceries $300, the Dec 1 purchase goes to the Nov 27 check and December', () => {
  const cov = [[d(10, 1), d(12, 31)]];
  const cycles = MC.buildCycles([d(10, 30), d(11, 13), d(11, 27), d(12, 11)], cov);
  const g = (m, dd, dollars, n) => txn('g' + n, d(m, dd), 'FRESH MART #212', -dollars * 100);
  const list = [g(11, 1, 50, 1), g(11, 12, 40, 2), g(11, 13, 100, 3), g(11, 26, 60, 4), g(11, 27, 20, 5), g(11, 30, 30, 6)];
  const nov = MC.monthReport(d(11, 1), list, cycles, cov, C0);
  assert.equal(groceries(nov.totals), 30000);
  assert.deepEqual(nov.parts.map(p => groceries(p.totals)), [9000, 16000, 5000]);
  assert.deepEqual(nov.parts.map(p => p.cycle.start), [d(10, 30), d(11, 13), d(11, 27)]);

  list.push(g(12, 1, 40, 7));
  assert.equal(groceries(MC.monthReport(d(11, 1), list, cycles, cov, C0).totals), 30000, 'November must stay $300');
  assert.equal(groceries(MC.monthReport(d(12, 1), list, cycles, cov, C0).totals), 4000);
  const nov27 = cycles.find(c => c.start === d(11, 27));
  assert.equal(MC.containing(d(12, 1), cycles).start, d(11, 27));
  assert.equal(nov27.end, d(12, 10));
  assert.equal(groceries(MC.totals(MC.rowsInCycle(list, nov27), C0)), 9000);
});

test('a cycle ends the day before the next payday; the last one is open', () => {
  const cy = MC.buildCycles([d(10, 30), d(11, 13)], [[d(10, 1), d(11, 20)]]);
  assert.equal(cy[0].end, d(11, 12));
  assert.equal(cy[1].end, null);
  assert.equal(cy[1].seenThrough, d(11, 20));
  assert.equal(cy[1].daysSeen, 8);
});

test('an early deposit moves the cycle', () => {
  const cy = MC.buildCycles([d(11, 13), d(11, 25), d(12, 11)], [[d(11, 1), d(12, 31)]]);
  assert.equal(cy[0].end, d(11, 24));
  assert.equal(cy[1].start, d(11, 25));
  assert.equal(cy[1].end, d(12, 10));
});

test('three paydays in one month; a cycle crosses month end', () => {
  const cov = [[d(9, 1), d(11, 30)]];
  const cy = MC.buildCycles([d(10, 2), d(10, 16), d(10, 30), d(11, 13)], cov);
  const oct = MC.monthReport(d(10, 1), [txn('a', d(10, 1), 'CAFE', -500), txn('b', d(10, 31), 'CAFE', -700)], cy, cov, C0);
  assert.deepEqual(oct.parts.map(p => p.cycle?.start ?? null), [null, d(10, 30)]);
  assert.equal(cy[2].end, d(11, 12));
});

test('missing coverage is labelled', () => {
  const cy = MC.buildCycles([d(10, 2), d(10, 16)], [[d(10, 4), d(11, 3)]]);
  assert.deepEqual(cy[0].missing, [[d(10, 2), d(10, 3)]]);
});

test('reads the header and every row with its page', async () => {
  const s = await read(NOV);
  assert.equal(s.accountKey, '4821');
  assert.equal(s.accountName, 'Everyday Checking');
  assert.equal(s.periodStart, d(11, 4));
  assert.equal(s.periodEnd, d(12, 3));
  assert.equal(s.rows.length, NOV_ROWS.length);
  assert.equal(s.pageCount, 3);
  assert.deepEqual([...new Set(s.rows.map(r => r.page))], [1, 2, 3]);
  s.rows.forEach((r, i) => {
    if (r.flags.includes('directionUnclear')) return;
    const [m, dd, desc, cents] = NOV_ROWS[i];
    assert.equal(r.posted, d(m, dd), desc);
    assert.equal(r.description, desc);
    assert.equal(r.amount, cents, desc);
    assert.ok(r.rect.w > 0);
  });
  assert.equal(s.rows.filter(r => r.posted === d(12, 1)).length, 2, 'Dec rows get the right month');
});

test('the misread row is flagged, and fixing it balances', async () => {
  const lib = MC.newLibrary(), s = await read(NOV);
  assert.equal(MC.addStatement(lib, s), 'added');
  const flagged = s.rows.filter(r => r.flags.length);
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].description, 'FRESH MART #212');
  assert.equal(flagged[0].amount, 4175, 'read as money in');
  assert.match(flagged[0].hint, /money out/);
  assert.equal(MC.difference(lib, s), 8350);
  lib.edits[flagged[0].id] = { direction: 'moneyOut' };
  assert.equal(MC.difference(lib, s), 0);
  assert.ok(!MC.txns(lib, s).some(t => t.needsReview));
});

test('re-import keeps fixes and adds no copies, through a save and load', async () => {
  let lib = MC.newLibrary();
  const s = await read(NOV);
  MC.addStatement(lib, s);
  lib.edits[s.rows.find(r => r.flags.length).id] = { direction: 'moneyOut' };
  const before = MC.allTxns(lib).length;
  assert.equal(MC.addStatement(lib, await read(NOV)), 'replaced');
  assert.equal(lib.statements.length, 1);
  assert.equal(MC.allTxns(lib).length, before);
  assert.equal(MC.difference(lib, lib.statements[0]), 0, 'the fix survived');
  lib = JSON.parse(JSON.stringify(lib));
  assert.equal(MC.difference(lib, lib.statements[0]), 0);
});

test('refuses files it cannot read', async () => {
  await assert.rejects(MC.readPdf(pdfjs, new Uint8Array([1, 2, 3])), /could not be opened/);
  assert.throws(() => MC.parseStatement([{ page: 1, toks: [{ s: 'OTHER', x0: 0, x1: 1 }], text: 'OTHER BANK' }], 1), /Sample Bank/);
});

async function sampleFlow() {
  const lib = MC.newLibrary();
  for (const f of [OCT, NOV]) MC.addStatement(lib, await read(f));
  lib.edits[lib.statements[1].rows.find(r => r.flags.length).id] = { direction: 'moneyOut' };
  lib.payrollSource = 'ACME CO PAYROLL';
  lib.paydays = MC.allTxns(lib).filter(t => MC.kind(MC.classifier(lib), t) === 'paycheck').map(t => t.posted);
  lib.billMerchants = ['PHONE CO', 'STREAMFLIX', 'CITY ELECTRIC', 'RENT OAK APTS', 'GYM', 'SAFE AUTO INSURANCE'];
  for (const s of lib.statements) s.reviewed = true;
  return lib;
}

test('full flow on the sample PDFs', async () => {
  const lib = MC.newLibrary();
  for (const f of [OCT, NOV]) MC.addStatement(lib, await read(f));
  lib.edits[lib.statements[1].rows.find(r => r.flags.length).id] = { direction: 'moneyOut' };
  assert.deepEqual(lib.statements.map(s => MC.difference(lib, s)), [0, 0]);
  assert.deepEqual(MC.payrollCandidates(MC.allTxns(lib)), ['ACME CO PAYROLL']);
  lib.payrollSource = 'ACME CO PAYROLL';
  lib.paydays = MC.allTxns(lib).filter(t => MC.kind(MC.classifier(lib), t) === 'paycheck').map(t => t.posted);
  assert.deepEqual(lib.paydays, [d(10, 16), d(10, 30), d(11, 13), d(11, 27)]);
  const sus = MC.suspectedBills(MC.allTxns(lib), MC.classifier(lib), []);
  assert.deepEqual(Object.keys(sus).sort(), ['CITY ELECTRIC', 'FITPASS', 'PHONE CO', 'RENT OAK APTS', 'STREAMFLIX']);
  lib.billMerchants = ['PHONE CO', 'STREAMFLIX', 'CITY ELECTRIC', 'RENT OAK APTS', 'GYM', 'SAFE AUTO INSURANCE'];

  const c = MC.classifier(lib), all = MC.allTxns(lib), cy = MC.buildCycles(lib.paydays, MC.coverage(lib));
  assert.deepEqual(cy.map(x => x.label), ['Oct 16 paycheck', 'Oct 30 paycheck', 'Nov 13 paycheck', 'Nov 27 paycheck']);
  assert.ok(cy[3].isOpen);
  assert.equal(cy[3].seenThrough, d(12, 3));
  assert.equal(cy[3].daysSeen, 7);

  const cmp = MC.compare(cy[1], cy[2], all, c);
  assert.equal(cmp.headline, 'In the Nov 13 paycheck, you spent $4.91 less than in the Oct 30 one. Bills were $1,046.01 less. Everyday purchases were $611.10 more and debt payments $430.00 more.');
  assert.deepEqual(cmp.reasons, ['$611.10 more in everyday purchases', '$430.00 more in debt payments']);
  assert.equal(cmp.ta.net, 20950);
  assert.equal(cmp.tb.net, 21441);
  assert.equal(cmp.topCategory.name, 'Car repair');
  assert.equal(cmp.biggestRow.description, 'CORNER AUTO REPAIR');
  assert.deepEqual(cmp.biggestBills.map(x => MC.dayNumber(x.cycle, x.txn.posted)), [3, 3]);

  const cFit = MC.classifier({ ...lib, billMerchants: [...lib.billMerchants, 'FITPASS'] });
  const fit = MC.compare(cy[1], cy[2], all, cFit);
  assert.equal(fit.tb.by.flexible, cmp.tb.by.flexible - 4120);
  assert.equal(fit.tb.by.bill, cmp.tb.by.bill + 4120);
  assert.equal(fit.tb.net, cmp.tb.net);

  const soFar = MC.compare(cy[2], cy[3], all, c);
  assert.equal(soFar.matchedDays, 7);
  assert.equal(soFar.ta.by.flexible - soFar.tb.by.flexible, 44540);
  assert.ok(soFar.headline.startsWith('In the 7 days after each payday, you spent'));

  const month = MC.monthReport(d(11, 1), all, cy, MC.coverage(lib), c);
  assert.deepEqual(month.missing, []);
  assert.equal(groceries(month.totals, c), 30000);
  assert.equal(month.totals.by.debt, 43000);
  assert.equal(month.totals.by.transfer, 20000);
  assert.deepEqual(MC.monthReport(d(10, 1), all, cy, MC.coverage(lib), c).missing, [[d(10, 1), d(10, 3)]]);

  const rep = MC.repeatAcross(cy, all, c);
  assert.equal(rep.category, 'Dining');
  assert.equal(rep.bill, 'RENT OAK APTS');
  assert.ok(rep.higherWithout);
  assert.deepEqual(rep.each.map(e => [e.cycle.label, e.paid, e.cents]), [['Oct 16 paycheck', false, 15800], ['Oct 30 paycheck', true, 6400], ['Nov 13 paycheck', false, 21200]]);
});

const SAMPLE = path.join(__dirname, '../sample/sam.moneychecker.json');

test('export matches the sample file (the format contract)', async () => {
  const file = MC.exportFile(await sampleFlow(), 'Sam', '2026-12-04');
  if (process.env.UPDATE_SAMPLE) fs.writeFileSync(SAMPLE, JSON.stringify(file, null, 2) + '\n');
  assert.deepEqual(file, JSON.parse(fs.readFileSync(SAMPLE, 'utf8')), 'Export changed. If on purpose, raise the version, then run UPDATE_SAMPLE=1 npm test.');
  assert.deepEqual(MC.validateExport(file), []);
  assert.equal(file.transactions.length, 55);
  assert.equal(file.transactions.filter(t => t.edited).length, 1);
});

test('export leaves out a statement that is not reviewed or does not balance', async () => {
  const lib = await sampleFlow();
  lib.statements.forEach(s => { s.reviewed = false; });
  assert.equal(MC.exportFile(lib, 'Sam', '2026-12-04').statements.length, 2, 'both balance with no open row, so both count as checked');
  lib.edits = {};
  assert.deepEqual(MC.exportFile(lib, 'Sam', '2026-12-04').statements.map(s => s.periodEnd), ['2026-11-03'], 'off by $83.50 with an open row → out');
  assert.equal(MC.fileName('Riley Ann'), 'riley-ann.moneychecker.json');
});

test('validateExport catches a broken file', () => {
  const f = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
  f.version = 2; delete f.transactions[0].kind;
  const p = MC.validateExport(f);
  assert.ok(p.some(x => x.includes('version')));
  f.version = 1;
  assert.ok(MC.validateExport(f).some(x => x.includes('transactions[0]')));
});

test('Redstone layout: every account in one file, wrapped descriptions, balances check', () => {
  // Made-up rows placed at the real layout's x edges (debits end 452, credits 514, balance 592).
  const L = (page, words) => {
    const toks = words.map(([s, x0, x1]) => ({ s, x0, x1 }));
    return { page, toks, text: words.map(w => w[0]).join(' '), rect: { x: 0, y: 0, w: 1, h: 1 } };
  };
  const desc = (s, x = 123) => s.split(' ').map((w, i) => [w, x + i * 40, x + i * 40 + 30]);
  const row = (date, words, amt, inCol, bal) => L(1, [[date, 29, 55], [date, 70, 96], ...desc(words), [amt, (inCol ? 514 : 452) - 30, inCol ? 514 : 452], [bal, 549, 592]]);
  const header = L(1, [['Date', 31, 50], ['Debits(-)', 400, 445], ['Credits(+)', 457, 508], ['Balance', 540, 582]]);
  const lines = [
    L(1, [['www.redfcu.org', 300, 400]]), L(1, [['***********999', 300, 380], ['01-10-2027', 400, 450]]),
    header, L(1, [['Everyday', 125, 170], ['Checking', 175, 220], ['-', 225, 230], ['*', 235, 240], ['*', 245, 250], ['*', 255, 260], ['214', 265, 280]]),
    row('12-12', 'Electronic Deposit PAYDAY CO', '1,000.00', true, '1,100.00'),
    L(1, desc('NET PAY')),
    row('01-02', 'Point Of Sale Withdrawal CORNER SHOP', '25.50', false, '1,074.50'),
    L(1, [['.', 29, 31]]), L(2, [['220', 29, 40], ['Wynn', 45, 70]]),
    L(2, [['12-11', 29, 55], ['Previous', 123, 166], ['Balance', 171, 209], ['100.00', 549, 592]]),
    L(2, [['01-10', 29, 55], ['Closing', 123, 160], ['Date', 165, 190], ['...', 195, 205], ['New', 210, 225], ['Balance', 230, 266], ['1,074.50', 549, 592]]),
    header, L(2, [['Rainy', 125, 160], ['Day', 165, 185], ['-', 190, 195], ['*', 200, 205], ['*', 210, 215], ['*', 220, 225], ['457', 230, 245]]),
    L(2, [['12-11', 29, 55], ['Previous', 123, 166], ['Balance', 171, 209], ['50.00', 549, 592]]),
    L(2, [['01-10', 29, 55], ['Closing', 123, 160], ['Date', 165, 190], ['...', 195, 205], ['New', 210, 225], ['Balance', 230, 266], ['50.00', 549, 592]]),
  ];
  const [chk, sav] = MC.parseRedstone(lines, 2);
  assert.equal(chk.accountName, 'Everyday Checking'); assert.equal(chk.accountKey, '214');
  assert.equal(D.iso(chk.periodStart), '2026-12-11'); assert.equal(D.iso(chk.periodEnd), '2027-01-10');
  assert.deepEqual(chk.rows.map(r => [D.iso(r.posted), r.description, r.amount, r.flags.length]), [
    ['2026-12-12', 'Electronic Deposit PAYDAY CO NET PAY', 100000, 0],
    ['2027-01-02', 'Point Of Sale Withdrawal CORNER SHOP', -2550, 0]]);
  const lib = MC.newLibrary(); MC.addStatement(lib, chk); MC.addStatement(lib, sav);
  assert.equal(MC.difference(lib, chk), 0);
  assert.equal(sav.accountName, 'Rainy Day'); assert.equal(sav.rows.length, 0); assert.equal(MC.difference(lib, sav), 0);
  assert.throws(() => MC.parseRedstone(lines.slice(0, 1), 1), /closing date/);
});

// ---------- The month home screen, on a made-up three-account statement (tools/make-sample-cu.js) ----------
const CU = 'sample-credit-union-2026-11-10.pdf';
const readAll = async name => MC.readPdf(pdfjs, new Uint8Array(fs.readFileSync(path.join(FIX, name))));
async function cuLib() {
  const lib = MC.newLibrary(), list = await readAll(CU);
  list.forEach(s => MC.addStatement(lib, s));
  return { lib, list };
}

test('import summary: institution, period, every account with its own status', async () => {
  const { lib, list } = await cuLib(), sum = MC.importSummary(lib, list);
  assert.equal(sum.institution, 'Sample Credit Union');
  assert.equal(`${D.iso(sum.start)} ${D.iso(sum.end)}`, '2026-10-11 2026-11-10');
  assert.equal(sum.rows, 29);
  assert.equal(D.monthName(sum.latestMonth), 'November 2026');
  assert.deepEqual(sum.accounts.map(a => [a.label, a.rows, a.status.word]),
    [['Everyday Checking ••214', 23, 'Balances'], ['Savings ••381', 6, 'Balances'], ['Travel Fund ••457', 0, 'No activity']]);
  const broken = { ...list[2], closing: list[2].closing + 500 };
  assert.equal(MC.accountStatus(lib, broken).word, 'Possible reading problem');
});

test('transfers between your accounts: named ones pair by themselves, an unnamed one waits for you, both sides net to zero', async () => {
  const { lib } = await cuLib();
  let tp = MC.transferPairs(lib);
  assert.deepEqual(tp.confirmed.map(p => [D.short(p.out.posted), p.out.amount, p.in.amount, p.how]), [['Oct 17', -30000, 30000, 'auto'], ['Oct 31', -30000, 30000, 'auto']]);
  assert.equal(tp.suggested.length, 1);
  const s = tp.suggested[0];
  assert.equal(`${D.short(s.out.posted)} ${s.out.amount} → ${D.short(s.options[0].posted)}`, 'Nov 6 -10000 → Nov 7');
  lib.pairs.push({ out: s.out.id, in: s.options[0].id });
  tp = MC.transferPairs(lib);
  assert.equal(tp.confirmed.length, 3); assert.equal(tp.suggested.length, 0);
  const nov = MC.monthOverview(lib, d(11, 1));
  assert.equal(nov.movedOut, 10000); assert.equal(nov.movedIn, 10000);
  assert.equal(nov.groups.moved.rows.reduce((n, t) => n + t.amount, 0), 0);
  assert.equal(nov.groups.sentOut.cents, 0, 'the confirmed pair left "sent out"');
  lib.pairs = []; lib.notPairs.push(s.out.id + '>' + s.options[0].id);
  assert.equal(MC.transferPairs(lib).suggested.length, 0, '"not a transfer" is remembered');
});

test('month overview: coverage in words, posted-date totals, savings purchases count, Savings filter', async () => {
  const { lib } = await cuLib();
  const nov = MC.monthOverview(lib, d(11, 1)), oct = MC.monthOverview(lib, d(10, 1));
  assert.equal(nov.coverage.text, 'Activity through Nov 10');
  assert.equal(oct.coverage.text, 'Coverage begins Oct 11');
  assert.equal(MC.latestMonth(lib), d(11, 1));
  assert.equal(nov.groups.everyday.cents, 34011); // includes the hardware purchase paid from savings
  assert.equal(nov.groups.fees.cents, 500, 'the bank fee has its own line');
  assert.equal(nov.groups.maybeBill.cents, 135000, 'the likely rent bill waits on its own row');
  assert.ok(nov.groups.everyday.rows.some(t => t.description.includes('HARBOR HARDWARE')));
  assert.equal(nov.groups.debt.cents, 31000);
  assert.equal(oct.groups.pending.cents, 20000, 'money to an account number nobody answered about waits, counted nowhere'); assert.equal(oct.groups.sentOut.cents, 0);
  assert.equal(oct.movedOut, 60000); assert.equal(oct.movedIn, 60000);
  assert.equal(nov.pending.length, 0, 'every account balances with no unclear row, so none waits for review');
  const sav = MC.monthOverview(lib, d(11, 1), '381');
  assert.deepEqual(sav.rows.map(t => t.amount).sort((a, b) => a - b), [-4218, -500, 10000]);
  assert.equal(sav.groups.everyday.cents, 4218); assert.equal(sav.groups.fees.cents, 500);
  // Bills move out of everyday once confirmed.
  const rent = MC.likelyBills(lib, MC.allTxns(lib)).find(b => b.name === 'Riverside Apartments');
  assert.ok(rent);
  lib.billMerchants.push(rent.m);
  const nov2 = MC.monthOverview(lib, d(11, 1));
  assert.equal(nov2.groups.bills.cents, 135000); assert.equal(nov2.groups.everyday.cents, 169011 - 135000);
});

test('coverage that differs by account is named', () => {
  const lib = MC.newLibrary();
  const st = (key, a, b) => ({ id: key + a, accountKey: key, accountName: 'Acct', periodStart: a, periodEnd: b, opening: 0, closing: 0, rows: [], reviewed: true });
  lib.statements.push(st('111', d(10, 1), d(11, 30)), st('222', d(10, 1), d(11, 3)), st('222', d(11, 10), d(11, 30)));
  const cov = MC.monthCoverage(lib, d(11, 1));
  assert.equal(cov.same, false);
  assert.equal(cov.text, 'Full month covered');
  assert.deepEqual(cov.accounts.map(a => a.text), ['Full month covered', 'Missing Nov 4 – Nov 9']);
});

test('paycheck periods in a month: the one that began last month is counted only for its days in this month', async () => {
  const { lib } = await cuLib();
  lib.payrollSource = MC.payrollCandidates(MC.allTxns(lib))[0];
  assert.match(lib.payrollSource, /NORTHWIND/);
  const c = MC.classifier(lib);
  lib.paydays = MC.allTxns(lib).filter(t => MC.kind(c, t) === 'paycheck').map(t => t.posted);
  const nov = MC.monthPaychecks(lib, MC.monthOverview(lib, d(11, 1)));
  assert.equal(nov.length, 1);
  assert.equal(`${nov[0].cycle.label} ${D.short(nov[0].from)}–${D.short(nov[0].to)}`, 'Oct 30 paycheck Nov 1–Nov 10');
  assert.deepEqual(nov[0].notes, ['Paid Oct 30', 'It runs until your next payday']);
  assert.equal(nov[0].spent, MC.monthOverview(lib, d(11, 1)).spent);
  const oct = MC.monthPaychecks(lib, MC.monthOverview(lib, d(10, 1)));
  assert.deepEqual(oct.map(p => [p.cycle.label, p.spent, p.notes.join('; ')]), [['Oct 16 paycheck', 54279, ''], ['Oct 30 paycheck', 0, 'Continues into November; It runs until your next payday']]);
});

test('Sample Bank: the Dec 1 purchase is in December and in the Nov 27 period, November stays $300', async () => {
  const lib = MC.newLibrary();
  for (const f of [OCT, NOV]) MC.addStatement(lib, await read(f));
  for (const t of MC.allTxns(lib)) if (t.needsReview) lib.edits[t.id] = { direction: 'moneyOut' }; // the misread FRESH MART row, fixed as in the full flow
  lib.payrollSource = 'ACME CO PAYROLL';
  lib.paydays = [d(10, 30), d(11, 13), d(11, 27)];
  const novP = MC.monthPaychecks(lib, MC.monthOverview(lib, d(11, 1))), decP = MC.monthPaychecks(lib, MC.monthOverview(lib, d(12, 1)));
  assert.deepEqual(novP.map(p => p.cycle.label), ['Oct 30 paycheck', 'Nov 13 paycheck', 'Nov 27 paycheck']);
  assert.deepEqual(decP.map(p => p.cycle.label), ['Nov 27 paycheck']);
  const fresh = l => l.filter(t => t.description.startsWith('FRESH MART')).reduce((n, t) => n - t.amount, 0);
  assert.equal(fresh(MC.monthOverview(lib, d(11, 1)).rows), 30000);
  assert.ok(decP[0].rows.some(t => t.posted === d(12, 1) && t.description.startsWith('FRESH MART')));
  assert.ok(MC.rowsInCycle(MC.allTxns(lib), MC.buildCycles(lib.paydays, MC.coverage(lib))[2]).some(t => t.posted === d(12, 1) && t.description.startsWith('FRESH MART')));
});

test('readable names keep the bank words available', () => {
  assert.equal(MC.displayName('Point Of Sale Withdrawal GREEN LEAF GROCERY #14').name, 'Green Leaf Grocery');
  assert.equal(MC.displayName('Withdrawal Internet Transfer TO : XXXX0381').name, 'Transfer to ••0381');
  assert.equal(MC.displayName('Electronic Deposit NORTHWIND LABS - PAYROLL').name, 'Northwind Labs');
  assert.equal(MC.displayName('FRESH MART #212').name, 'Fresh Mart');
});

test('accounts found through payments: ask, answer once for a group, remember it, one row can differ', async () => {
  const { lib } = await cuLib();
  let groups = MC.linkGroups(lib);
  const names = groups.map(g => `${g.dir} ${g.group} ${g.items.length}`).sort();
  assert.deepEqual(names, ['out Orbit Auto Loan 1', 'out Transfer to ••7702 1', 'out Vista Card 1'], 'the possible own transfer is asked as a pair, not here');
  const vista = groups.find(g => g.group === 'Vista Card');
  assert.equal(vista.question, 'Which account did you pay?');
  const lone = MC.newLibrary(); // an incoming transfer with no matching row asks where it came from
  lone.statements.push({ id: 's', accountKey: '214', accountName: 'Checking', periodStart: d(11, 1), periodEnd: d(11, 30), opening: 0, closing: 5000, reviewed: true,
    rows: [{ id: 'r', posted: d(11, 2), description: 'Deposit Internet Transfer FROM : XXXX5555', amount: 5000, flags: [], page: 1, rect: null }] });
  assert.equal(MC.linkGroups(lone)[0].question, 'Which account did this come from?');
  lib.accounts.push({ id: 'v1', name: 'Vista Card', type: 'card', last4: '9012' });
  MC.linkRows(lib, vista.items.map(q => q.t.id), 'id:v1', vista.group);
  assert.ok(!MC.linkGroups(lib).some(g => g.group === 'Vista Card'));
  const conn = MC.connections(lib, d(10, 1));
  assert.deepEqual(conn.map(e => `${e.fromName} > ${e.toName} ${e.cents}`), ['Everyday Checking ••214 > Savings ••381 60000', 'Everyday Checking ••214 > Vista Card ••9012 25000']);
  // A card payment is never linked from the issuer's name alone: with the Vista card on file it is asked, as one card question.
  const row = vista.items[0].t; delete lib.links[row.id];
  assert.equal(MC.linkQuestions(lib).find(q => q.t.id === row.id).link, null);
  const pick = MC.openQuestions(lib).find(q => q.type === 'cardpick');
  assert.equal(pick.title, 'Did this payment go to your Vista card ending in 9012?');
  MC.linkRows(lib, [row.id], pick.card, null);
  // Correcting the type: not a payment to another account.
  const ext = MC.linkGroups(lib).find(g => g.group === 'Transfer to ••7702');
  lib.kinds[ext.items[0].t.id] = 'flexible'; lib.linkSkip[ext.items[0].t.id] = 'no';
  assert.ok(!MC.linkGroups(lib).some(g => g.group === 'Transfer to ••7702'));
  assert.equal(MC.monthOverview(lib, d(10, 1)).groups.everyday.rows.some(t => t.id === ext.items[0].t.id), true);
});

test('two cards from the same issuer: the next payment asks "Which card?"', () => {
  const lib = MC.newLibrary();
  const row = (id, day, desc, amt) => ({ id, posted: d(11, day), description: desc, amount: amt, flags: [], page: 1, rect: null });
  lib.statements.push({ id: 's1', accountKey: '214', accountName: 'Checking', periodStart: d(11, 1), periodEnd: d(11, 30), opening: 500000, closing: 500000 - 240400 - 5000, rows: [
    row('a', 5, 'Electronic Withdrawal CAPITAL ONE - MOBILE PMT', -5000), row('b', 30, 'Electronic Withdrawal CAPITAL ONE - MOBILE PMT', -240400)], reviewed: true });
  lib.accounts.push({ id: 'c1', name: 'Capital One Venture', type: 'card', last4: '1111' });
  let g = MC.linkGroups(lib)[0];
  assert.equal(g.suggestion, 'id:c1', 'one card from that issuer is suggested');
  MC.linkRows(lib, ['a'], 'id:c1', g.group);
  lib.accounts.push({ id: 'c2', name: 'Capital One Quicksilver', type: 'card', last4: '2222' });
  g = MC.linkGroups(lib)[0];
  assert.equal(g.question, 'Which card?'); assert.equal(g.suggestion, null);
  assert.deepEqual(g.fits, ['id:c1', 'id:c2']);
  MC.linkRows(lib, ['b'], 'id:c2', g.group);
  MC.linkRows(lib, ['a'], 'id:c2'); // correct one payment after confirming it
  assert.deepEqual(MC.connections(lib).map(e => `${e.toName} ${e.cents}`), ['Capital One Quicksilver ••2222 245400']);
});

test('questions come one at a time, most useful first; the rent answer moves $1,350 and leaves total out unchanged', async () => {
  const { lib } = await cuLib();
  const nov = d(11, 1);
  let ov = MC.monthOverview(lib, nov), obs = MC.monthObservation(lib, ov);
  assert.equal(obs.waiting, true, 'no "took the most" claim while the rent could be a bill');
  assert.equal(ov.groups.pending.cents, 20000, 'the $100 that may have moved is counted nowhere yet (both sides)');
  assert.equal(ov.groups.income.cents, 0); assert.equal(ov.groups.sentOut.cents, 0);
  const qs = MC.openQuestions(lib, nov);
  assert.deepEqual(qs.map(q => q.type), ['bill', 'pair', 'payroll', 'loan']);
  assert.equal(qs[0].title, 'Is Riverside Apartments, $1,350.00, a bill?');
  assert.equal(qs[0].sub, 'Nov 1 · from Everyday Checking ••214');
  assert.equal(qs[1].title, 'Did you move $100.00 from Everyday Checking ••214 to Savings ••381?');
  assert.equal(qs[3].title, 'You paid $310.00 to Orbit Auto Loan from Everyday Checking. Is Orbit Auto Loan your loan?');
  const out = ov.spent;
  lib.billMerchants.push(qs[0].m);
  ov = MC.monthOverview(lib, nov);
  assert.equal(ov.groups.bills.cents, 135000); assert.equal(ov.groups.everyday.cents, 169011 - 135000); assert.equal(ov.spent, out);
  assert.match(MC.monthObservation(lib, ov).text, /^Bills took the most/);
  lib.skipped.push(MC.openQuestions(lib, nov)[0].id);
  assert.equal(MC.openQuestions(lib, nov).slice(-1)[0].type, 'pair', 'a skipped question waits at the end');
  const oct = MC.openQuestions(lib, d(10, 1));
  assert.ok(oct.some(q => q.type === 'own' && q.title === '$200.00 went to an account ending 7702. Is it yours?'));
  assert.ok(oct.some(q => q.type === 'card' && q.title === 'Was this payment for your Vista card?'));
});

test('paycheck compare: the table adds up to net change, and the explanation names the same driver', async () => {
  const { lib } = await cuLib();
  lib.pairs.push({ out: MC.transferPairs(lib).suggested[0].out.id, in: MC.transferPairs(lib).suggested[0].options[0].id });
  lib.billMerchants.push(MC.likelyBills(lib, MC.allTxns(lib)).find(b => b.name === 'Riverside Apartments').m);
  lib.payrollSource = MC.payrollCandidates(MC.allTxns(lib))[0];
  const c = MC.classifier(lib);
  lib.paydays = MC.allTxns(lib).filter(t => MC.kind(c, t) === 'paycheck').map(t => t.posted);
  const cy = MC.buildCycles(lib.paydays, MC.coverage(lib)), cmp = MC.compare(cy[0], cy[1], MC.allTxns(lib), MC.classifier(lib));
  for (const t of [cmp.ta, cmp.tb]) assert.equal(t.by.paycheck + t.by.otherIn - t.by.bill - t.by.flexible - t.by.debt - t.by.transfer, t.net);
  assert.equal(cmp.tb.by.transfer, 0, 'money moved to savings is not an outflow');
  assert.equal(cmp.driver.kind, 'bill'); assert.equal(cmp.driver.change, 135000);
  assert.equal(cmp.headline, 'In the 12 days after each payday, you spent $1,462.32 more from your Oct 30 paycheck than from your Oct 16 one. Bills were $1,350.00 more, mostly Riverside Apartments ($1,350.00 on Nov 1), which the Oct 16 paycheck did not have. Everyday purchases were $52.32 more and debt payments $60.00 more.');
  assert.equal(cmp.outB - cmp.outA, cmp.outChange);
  assert.equal(cmp.change('bill') + cmp.change('flexible') + cmp.change('debt'), cmp.outChange, 'the sentence\'s parts add up to its total');
});

test('card payments: a known type stays in Debt while you pick the card; an unclear type waits as Unclassified', async () => {
  const { lib } = await cuLib();
  const oct = d(10, 1), vista = MC.allTxns(lib).find(t => t.description.includes('VISTA CARD'));
  const q = MC.openQuestions(lib, oct).find(x => x.t.id === vista.id);
  assert.equal(q.type, 'card', 'the destination card is the only question');
  assert.equal(MC.group(MC.classifier(lib), vista), 'debt', '"CARD PAYMENT" settles the type, so Debt counts it now');
  // Same money, but the bank only says "PAYMENT": the type is unclear.
  const s = lib.statements.find(x => x.rows.some(r => r.id === vista.id)), row = s.rows.find(r => r.id === vista.id);
  const before = JSON.stringify(lib), debtBefore = MC.monthOverview(lib, oct).groups.debt.cents;
  row.description = 'Electronic Withdrawal VISTA - PAYMENT'; row.head = row.description;
  let ov = MC.monthOverview(lib, oct);
  assert.equal(ov.groups.debt.cents, debtBefore - 25000);
  assert.ok(ov.groups.pending.rows.some(t => t.id === vista.id), 'it waits as Unclassified, counted nowhere');
  assert.equal(ov.spent, MC.monthOverview(Object.assign(MC.newLibrary(), JSON.parse(before)), oct).spent - 25000);
  // Answering "it is my Vista card" moves it to Debt; the bank's line is untouched.
  lib.accounts.push({ id: 'v', name: 'Vista Card', type: 'card', last4: null });
  MC.linkRows(lib, [vista.id], 'id:v', 'Vista');
  ov = MC.monthOverview(lib, oct);
  assert.equal(ov.groups.debt.cents, debtBefore);
  assert.equal(row.description, 'Electronic Withdrawal VISTA - PAYMENT'); assert.equal(row.amount, -25000);
});

test('a transfer naming my own account number that never arrives there waits, and the question says so', async () => {
  const { lib } = await cuLib();
  const chk = lib.statements.find(s => s.accountKey === '214'), base = chk.rows[chk.rows.length - 1];
  chk.rows.push({ ...base, id: base.id + '-x', description: 'Withdrawal Internet Transfer TO : XXXX0381', head: 'Withdrawal Internet Transfer TO : XXXX0381', amount: -12345, flags: [] });
  chk.closing -= 12345;
  const t = MC.allTxns(lib).find(x => x.id === base.id + '-x');
  assert.equal(MC.group(MC.classifier(lib), t), 'pending', 'counted nowhere until you answer');
  const q = MC.openQuestions(lib).find(x => x.t.id === t.id);
  assert.equal(q.title, '$123.45 went to an account ending 0381. Your Savings ••381 shows no matching deposit. Was it that account?');
  assert.equal(q.match, 'imp:381');
  MC.linkRows(lib, [t.id], q.match, null);
  assert.equal(MC.group(MC.classifier(lib), t), 'moved', 'yes: a move between my accounts, not spending');
});

// ---------- Review walkthrough (fictional file: AT&T bill payment, two Chase card payments, two transfers to ••7702) ----------
const WALK = 'sample-walkthrough-2026-11-10.pdf';
async function walkLib() { const lib = MC.newLibrary(); (await readAll(WALK)).forEach(s => MC.addStatement(lib, s)); return lib; }
const qFor = (lib, re) => MC.openQuestions(lib).find(q => re.test(q.t.description));
const fig = (lib, m) => { const ov = MC.monthOverview(lib, m), g = ov.groups; return { out: ov.withdrawn, bills: g.bills.cents, unclassified: g.unsorted.cents, debt: g.debt.cents, moved: ov.movedOut }; };

test('AT&T: "Was this your AT&T bill?" moves $95.98 from Unclassified to Bills, Money out stays, Undo restores', async () => {
  const lib = await walkLib(), q = qFor(lib, /AT&T/), nov = d(11, 1);
  assert.equal(q.title, 'Was this your AT&T bill?');
  assert.equal(q.sub, 'You paid $95.98 from Everyday Checking on Nov 6.');
  const row = JSON.stringify(q.t), was = fig(lib, nov), keep = JSON.stringify(lib);
  assert.ok(MC.monthOverview(lib, nov).groups.unsorted.rows.some(t => t.id === q.t.id), 'the withdrawal is already counted, as Unclassified');
  lib.kinds[q.t.id] = 'bill'; // the "Yes, a bill" answer: this payment only
  const now = fig(lib, nov);
  assert.equal(now.bills - was.bills, 9598);
  assert.equal(was.unclassified - now.unclassified, 9598);
  assert.equal(now.out, was.out, 'total withdrawn stays the same');
  assert.equal(JSON.stringify(MC.allTxns(lib).find(t => t.id === q.t.id)), row, 'the statement entry is unchanged');
  Object.assign(lib, JSON.parse(keep)); // Undo
  assert.deepEqual(fig(lib, nov), was);
});

test('a confirmed account is remembered across months, and each deposit is still checked on its own', async () => {
  const lib = await walkLib(), q = MC.openQuestions(lib).find(x => x.type === 'own');
  assert.equal(q.title, '2 transfers went to an account ending 7702. Are they yours?', 'one question for the number, not one per transfer');
  assert.deepEqual(q.items.map(i => `${D.iso(i.t.posted)} ${i.t.amount}`), ['2026-10-26 -20000', '2026-11-09 -5000']);
  // The October one alone answers "yes": the November one stays open, then is remembered once the number is known.
  const [oct, nov] = q.rows;
  lib.accounts.push({ id: 'h', name: 'House Fund', type: 'savings', last4: '7702' });
  MC.answerOwn(lib, q.rows.map(t => t.id), [oct.id], 'id:h');
  assert.deepEqual(MC.openQuestions(lib).filter(x => x.type === 'own').map(x => x.title), ['$50.00 went to an account ending 7702. Is it yours?'], 'the unticked transfer stays open on its own');
  MC.answerOwn(lib, [nov.id], [nov.id], 'id:h');
  delete lib.links[nov.id]; delete lib.ownNot[nov.id]; // as if only the number were known: a later row is remembered, not confirmed
  assert.ok(!MC.openQuestions(lib).some(x => x.type === 'own'), 'November is not asked again');
  const ms = MC.moveStatus(lib);
  assert.equal(ms[oct.id].how, 'confirmed');
  assert.equal(ms[nov.id].how, 'remembered', 'known destination, but its deposit was never seen');
  assert.equal(MC.group(MC.classifier(lib), nov), 'moved');
  const auto = MC.transferPairs(lib).confirmed.find(p => p.how === 'auto');
  assert.equal(ms[auto.out.id].how, 'matched'); assert.equal(ms[auto.in.id].how, 'matched');
  // Re-import: no repeat question, no duplicate rows.
  const n = MC.allTxns(lib).length, qs = MC.openQuestions(lib).length;
  (await readAll(WALK)).forEach(s => MC.addStatement(lib, s));
  assert.equal(MC.allTxns(lib).length, n); assert.equal(MC.openQuestions(lib).length, qs);
  // A number nobody has answered about gets one targeted question.
  const s = lib.statements.find(x => x.accountKey === '214');
  s.rows.push({ id: 'new9', posted: d(11, 9), description: 'Withdrawal Internet Transfer TO : XXXX9911', amount: -1000, flags: [], page: 1, rect: null });
  assert.deepEqual(MC.openQuestions(lib).filter(q => q.type === 'own').map(q => q.title), ['$10.00 went to an account ending 9911. Is it yours?']);
});

test('Chase: naming the card for one payment links only that one; the other is asked; a second Chase card asks "Which card?"', async () => {
  const lib = await walkLib(), chase = MC.openQuestions(lib).filter(q => /CHASE/.test(q.t.description));
  assert.equal(chase.length, 2);
  assert.deepEqual(chase[0].issuer, ['CHASE']);
  const debt = fig(lib, d(11, 1)).debt;
  lib.accounts.push({ id: 'c1', name: 'Chase Freedom', type: 'card', last4: '1111', issuer: ['CHASE'] });
  MC.linkRows(lib, [chase[0].t.id], 'id:c1', chase[0].group);
  assert.equal(MC.linkQuestions(lib).find(q => q.t.id === chase[1].t.id).link, null, 'the word CHASE alone links nothing');
  const pick = MC.openQuestions(lib).filter(q => q.type === 'cardpick');
  assert.equal(pick.length, 1); assert.deepEqual(pick[0].rows.map(t => t.id), [chase[1].t.id]);
  assert.equal(pick[0].title, 'Did this payment go to your Chase card ending in 1111?');
  assert.equal(fig(lib, d(11, 1)).debt, debt, 'naming the card does not change Debt payments');
  lib.accounts.push({ id: 'c2', name: 'Chase Sapphire', type: 'card', last4: '2222', issuer: ['CHASE'] });
  const which = MC.openQuestions(lib).filter(q => /CHASE/.test(q.t.description));
  assert.equal(which.length, 1); assert.deepEqual(which[0].fits, ['id:c1', 'id:c2']);
  assert.equal(which[0].title, 'Which Chase card did you pay?');
});

test('next statement: a confirmed account and a known card are reused; a transfer two accounts could have received asks once', async () => {
  const lib = await walkLib();
  const oct = d(10, 1), was = MC.monthOverview(lib, oct);
  const own = MC.openQuestions(lib).find(q => q.type === 'own');
  lib.accounts.push({ id: 'h', name: 'House Fund', type: 'savings', last4: '7702' });
  MC.answerOwn(lib, own.rows.map(t => t.id), own.rows.map(t => t.id), 'id:h'); // one answer for both transfers
  const now = MC.monthOverview(lib, oct);
  assert.equal(now.withdrawn, was.withdrawn, 'identifying the account never changes Total withdrawn');
  assert.equal(was.groups.unknownOut.cents - now.groups.unknownOut.cents, 20000, 'it leaves Destination unknown');
  assert.equal(now.movedOut - was.movedOut, 20000, 'and joins Moved between my accounts');
  const chase = MC.openQuestions(lib).find(q => /CHASE/.test(q.t.description));
  assert.equal(chase.title, 'Was this payment for your Chase card?');
  lib.accounts.push({ id: 'c1', name: 'Chase Freedom', type: 'card', last4: '1111', issuer: ['CHASE'] });
  MC.linkRows(lib, [chase.t.id], 'id:c1', chase.group);
  (await readAll('sample-walkthrough-2026-12-10.pdf')).forEach(s => MC.addStatement(lib, s));
  assert.ok(lib.statements.every(s => MC.difference(lib, s) === 0), 'the next statement balances');
  const dec = MC.openQuestions(lib).filter(q => q.t.posted >= d(11, 11));
  assert.ok(!dec.some(q => /7702/.test(q.t.description)), 'no repeat question for ••7702');
  const cp = dec.filter(q => q.type === 'cardpick');
  assert.equal(cp.length, 1, 'the new Chase payment is asked, not assumed, in the one card question');
  assert.deepEqual(cp[0].items.map(i => D.iso(i.t.posted)), ['2026-10-21', '2026-11-18'], 'with the earlier one still open');
  assert.equal(cp[0].items[1].why, "You have not added this card's statement, so I cannot check it.");
  const ms = MC.moveStatus(lib), t7702 = MC.allTxns(lib).find(t => /7702/.test(t.description) && t.posted >= d(11, 11));
  assert.equal(ms[t7702.id].how, 'remembered');
  const pick = dec.filter(q => q.type === 'pairpick');
  assert.equal(pick.length, 1, 'one question for the ambiguous $150');
  assert.equal(pick[0].title, '$150.00 left Everyday Checking ••214. 2 of your accounts got $150.00. Which one was it?');
  lib.pairs.push({ out: pick[0].t.id, in: pick[0].options[0].id });
  assert.equal(MC.moveStatus(lib)[pick[0].t.id].how, 'matched');
});

// ---------- Chase card statements (made-up fixture in the Chase layout) ----------
const CHASE = 'sample-chase-card-2026-11-17.pdf';
const both = async order => { const lib = MC.newLibrary(); for (const f of order) (await readAll(f)).forEach(s => MC.addStatement(lib, s)); return lib; };
const summary = lib => {
  const nov = MC.monthOverview(lib, d(11, 1)), oct = MC.monthOverview(lib, d(10, 1));
  return JSON.stringify({ rows: MC.allTxns(lib).length, bal: lib.statements.map(s => [s.id, MC.difference(lib, s)]),
    pairs: MC.transferPairs(lib).confirmed.map(p => [p.out.id, p.in.id, p.how]), nov: [nov.withdrawn, nov.groups.cardBuy.cents, nov.coverage.line],
    oct: [oct.withdrawn, oct.groups.cardCredit.cents, oct.coverage.line], q: MC.openQuestions(lib).map(q => q.id) });
};

test('Chase reader: balance, both dates, statement credit apart, a purchase named *PAYMENT stays a purchase', async () => {
  const [s] = await readAll(CHASE);
  assert.equal(MC.accountLabel(s), 'Chase Freedom ••4321'); assert.equal(s.accountType, 'card');
  assert.equal(D.iso(s.periodStart), '2026-10-18'); assert.equal(D.iso(s.periodEnd), '2026-11-17');
  const lib = MC.newLibrary(); MC.addStatement(lib, s);
  assert.equal(MC.difference(lib, s), 0, '$120.00 + $434.90 − $452.94 − $25.00 = $76.96');
  assert.equal(s.closing, -7696);
  assert.deepEqual(s.rows.map(r => r.cardKind), ['credit', 'payment', 'purchase', 'purchase', 'purchase', 'purchase', 'purchase', 'purchase']);
  const ins = MC.allTxns(lib).find(r => /SAFEGUARD/.test(r.description));
  assert.equal(MC.group(MC.classifier(lib), ins), 'cardBuy');
  assert.equal(MC.openQuestions(lib).length, 0, 'a card statement alone asks nothing');
});

test('Chase + checking: the payment is found on both statements, withdrawals unchanged, card purchases apart, any import order', async () => {
  const a = await both([WALK, CHASE]), b = await both([CHASE, WALK]);
  assert.equal(summary(a), summary(b), 'same result in either order');
  const pairs = MC.transferPairs(a).confirmed.filter(p => p.how === 'statements');
  assert.equal(pairs.length, 1);
  assert.equal(D.iso(pairs[0].out.posted), '2026-11-08'); assert.equal(D.iso(pairs[0].in.posted), '2026-11-05'); assert.equal(pairs[0].in.amount, 45294);
  const walkOnly = await both([WALK]), nov0 = MC.monthOverview(walkOnly, d(11, 1)), nov = MC.monthOverview(a, d(11, 1));
  assert.equal(nov.withdrawn, nov0.withdrawn, 'importing the card never changes Withdrawn from bank accounts');
  assert.equal(nov0.groups.debt.cents - nov.groups.debt.cents, 45294, 'the matched payment leaves Debt payments');
  assert.equal(nov.movedOut - nov0.movedOut, 45294, 'and is a move to my card');
  assert.equal(nov.groups.cardBuy.cents, 4821 + 21000 + 2280, 'November card purchases, Nov 12 and Nov 15 included');
  assert.equal(nov.spent - nov.groups.cardBuy.cents, nov0.spent - 45294, 'spent counts each purchase once');
  assert.equal(nov.coverage.line, 'All 4 accounts through Nov 10 · Chase Freedom ••4321 only Nov 11 – Nov 17');
  const oct = MC.monthOverview(a, d(10, 1));
  assert.equal(oct.groups.cardCredit.cents, 2500, 'the statement credit is its own line');
  assert.equal(oct.received, MC.monthOverview(walkOnly, d(10, 1)).received, 'and is not money in');
  // The Oct 21 $181.49 is in the card's dates but not on it: it stays open, in one optional question.
  const cp = MC.openQuestions(a).find(q => q.type === 'cardpick');
  assert.equal(cp.title, 'Did this payment go to your Chase card ending in 4321?');
  assert.equal(cp.items[0].t.amount, -18149);
  assert.equal(cp.items[0].why, "It falls within this card's statement dates, but the statement shows no $181.49 payment.");
  // An answer survives importing every file again; nothing is added twice.
  MC.linkRows(a, [cp.items[0].t.id], cp.card, null);
  const after = summary(a); for (const s of [...await readAll(WALK), ...await readAll(CHASE)]) MC.addStatement(a, s);
  assert.equal(summary(a), after, 'same entries, links and questions'); assert.equal(MC.allTxns(a).length, MC.allTxns(walkOnly).length + 8);
  assert.equal(MC.moveStatus(a)[cp.items[0].t.id].how, 'confirmed');
});

test('a layout it cannot read says why, with the bank name for the report and never a number', async () => {
  await assert.rejects(readAll('sample-unknown-bank-2026-11-30.pdf'), e => e.code === 'unsupported_layout' && e.bank === null && e.kind === 'bank statement');
  const lines = [{ text: 'www.chase.com Credit Limit $5,000' }];
  assert.deepEqual({ ...MC.guessBank(lines) }, { bank: 'Chase', kind: 'credit card statement' });
});

// ---------- Compare spending ----------
test('compare spending: same days, accounts that cover both; an account without them is named, never counted as $0', async () => {
  const lib = MC.newLibrary();
  for (const f of [WALK, 'sample-walkthrough-2026-12-10.pdf', CHASE]) (await readAll(f)).forEach(s => MC.addStatement(lib, s));
  const dec = MC.compareSpending(lib, d(12, 1));
  assert.equal(dec.ok, true);
  assert.deepEqual([D.iso(dec.prevSpan[0]), D.iso(dec.prevSpan[1]), D.iso(dec.curSpan[0]), D.iso(dec.curSpan[1])], ['2026-11-01', '2026-11-10', '2026-12-01', '2026-12-10']);
  assert.equal(dec.text, 'Comparing 3 Sample Credit Union accounts. Chase has no statement covering Dec 1 – Dec 10.');
  assert.ok(!dec.lines.some(l => l.k === 'cardBuy'), 'Chase rows are left out, not compared with $0');
  assert.equal(dec.headline, 'Spending was $611.01 lower in the first 10 days of December.');
  assert.equal(dec.wait, 'November still has $245.98 to review. Your comparison may change.'); assert.equal(dec.waitMonth, d(11, 1));
  assert.equal(dec.cause, 'A $310.00 Orbit Auto Loan payment posted on Nov 4. No matching payment appears Dec 1 – Dec 10.');
  assert.equal(dec.evidence.amount, -31000);
  const spendLines = dec.lines.filter(l => l.spend);
  assert.equal(dec.spentA, spendLines.reduce((n, l) => n + l.a, 0)); assert.equal(dec.diff, dec.spentB - dec.spentA);
  for (const l of dec.lines) assert.equal(l.merchants.reduce((n, m) => n + m.b - m.a, 0), l.diff, `${l.title}: merchants explain the whole change`);
  // November: the credit union covers Nov 11–30 and Oct 11–30; Chase covers neither stretch in full.
  const nov = MC.compareSpending(lib, d(11, 1));
  assert.equal(nov.text, 'Comparing 3 Sample Credit Union accounts. Chase has no statement covering Oct 11 – Oct 17 and Nov 18 – Nov 30.');
  // One account chosen: only it.
  assert.equal(MC.compareSpending(lib, d(12, 1), '214').text, 'Comparing Everyday Checking ••214.');
  // Only the card: it explains which statement would complete it.
  const card = MC.compareSpending(lib, d(11, 1), '4321');
  assert.equal(card.ok, false);
  assert.equal(card.text, "Chase has no statement covering Oct 1 – Oct 17, so I can't compare Nov 1 – Nov 17 with the same days of October. Add the Chase statement that covers Oct 1 – Oct 17 to complete the comparison.");
});

test('a brokerage withdrawal waits for an answer; "yes" makes it a move, "no" makes it spending; bank withdrawals never change', () => {
  const lib = MC.newLibrary(), row = (id, m, dd, desc, c) => ({ id, posted: d(m, dd), description: desc, amount: c, flags: [], page: 1, rect: null });
  lib.statements.push({ id: 's', bank: 'Test Bank', accountKey: '111', accountName: 'Checking', accountType: 'checkingSavings', periodStart: d(10, 1), periodEnd: d(11, 30), opening: 500000, closing: 500000 - 5000 - 100000 - 8000 - 50000, reviewed: true,
    rows: [row('a', 10, 3, 'Point Of Sale Withdrawal GREEN LEAF GROCERY', -5000), row('b', 10, 5, 'Electronic Withdrawal SCHWAB BROKERAGE - MONEYLINK', -100000),
      row('c', 11, 3, 'Point Of Sale Withdrawal GREEN LEAF GROCERY', -8000), row('e', 11, 5, 'Electronic Withdrawal SCHWAB BROKERAGE - MONEYLINK', -50000)] });
  const r0 = MC.compareSpending(lib, d(11, 1));
  assert.equal(r0.diff, 3000, 'only the groceries count'); assert.equal(r0.wait, 'October has $1,000.00 and November has $500.00 to review. Your comparison may change.');
  const q = MC.openQuestions(lib).find(x => x.type === 'invest');
  assert.equal(q.title, 'Did you move these 2 withdrawals ($1,500.00) to your Schwab account?');
  const w0 = [MC.monthOverview(lib, d(10, 1)).withdrawn, MC.monthOverview(lib, d(11, 1)).withdrawn];
  const yes = JSON.parse(JSON.stringify(lib));
  yes.accounts.push({ id: 'x', name: 'Schwab account', type: 'investment' }); MC.linkRows(yes, q.rows.map(t => t.id), 'id:x', null); yes.investRefs = { SCHWAB: 'id:x' };
  const ry = MC.compareSpending(yes, d(11, 1));
  assert.equal(ry.wait, null); assert.equal(ry.lines.find(l => l.k === 'moved').b, 50000); assert.equal(ry.diff, 3000);
  assert.deepEqual([MC.monthOverview(yes, d(10, 1)).withdrawn, MC.monthOverview(yes, d(11, 1)).withdrawn], w0);
  const no = JSON.parse(JSON.stringify(lib)); no.notInvest = ['SCHWAB']; for (const t of q.rows) no.kinds[t.id] = 'flexible';
  assert.equal(MC.compareSpending(no, d(11, 1)).diff, 3000 - 50000, 'counted as spending, it changes the comparison');
  assert.deepEqual([MC.monthOverview(no, d(10, 1)).withdrawn, MC.monthOverview(no, d(11, 1)).withdrawn], w0);
});

test('paycheck suggestions: the recurring salary first; dividends and interest are never suggested', () => {
  const t = (id, m, dd, desc, c) => ({ id, posted: d(m, dd), description: desc, amount: c });
  const list = [t(1, 9, 30, 'Credit Dividend', 140), t(2, 10, 31, 'Credit Dividend', 35), t(3, 10, 13, 'Electronic Deposit NORTHWIND-LABS NET PAY', 241000), t(4, 10, 27, 'Electronic Deposit NORTHWIND-LABS NET PAY', 241000),
    t(5, 10, 2, 'Electronic Deposit ACME RENT', 50000), t(6, 11, 2, 'Electronic Deposit ACME RENT', 50000), t(7, 10, 31, 'Interest Paid', 5), t(8, 11, 30, 'Interest Paid', 5)];
  assert.deepEqual(MC.payrollCandidates(list), ['ELECTRONIC DEPOSIT NORTHWIND-LABS NET PAY', 'ELECTRONIC DEPOSIT ACME RENT']);
  assert.equal(MC.displayName('Electronic Deposit NORTHWIND-LABS NET PAY').name, 'Northwind-Labs NET PAY'); // short words stay as printed
});

test('ATM cash is its own line, counted once, and the comparison names the entries', () => {
  const lib = MC.newLibrary(), row = (id, m, dd, desc, c) => ({ id, posted: d(m, dd), description: desc, amount: c, flags: [], page: 1, rect: null });
  lib.statements.push({ id: 's', bank: 'Test Bank', accountKey: '111', accountName: 'Checking', accountType: 'checkingSavings', periodStart: d(10, 1), periodEnd: d(11, 30), opening: 100000, closing: 100000 - 50000 - 4000 - 2000, reviewed: true,
    rows: [row('a', 10, 4, 'ATM Withdrawal TEST BANK 12 Main St', -50000), row('b', 11, 6, 'ATM Withdrawal TEST BANK 12 Main St', -4000), row('c', 11, 7, 'Point Of Sale Withdrawal CORNER CAFE', -2000)] });
  const ov = MC.monthOverview(lib, d(10, 1));
  assert.equal(ov.groups.cash.cents, 50000); assert.equal(ov.groups.everyday.cents, 0); assert.equal(ov.withdrawn, 50000);
  const r = MC.compareSpending(lib, d(11, 1));
  assert.equal(r.headline, 'Spending was $440.00 lower in the first 30 days of November.');
  assert.equal(r.lead.title, 'Cash withdrawals');
  assert.equal(r.cause, 'ATM cash at Test Bank: $500.00 on Oct 4 in October, $40.00 on Nov 6 in November.');
});

// ---------- One question per account number ----------
const NEXT = 'sample-walkthrough-2026-12-10.pdf';
const ownQs = lib => MC.openQuestions(lib).filter(q => q.type === 'own');
const totalsOf = lib => MC.monthsCovered(lib).map(m => { const o = MC.monthOverview(lib, m); return [D.iso(m), o.withdrawn, o.received]; });
async function threeTransfers() { const lib = MC.newLibrary(); for (const f of [WALK, NEXT]) (await readAll(f)).forEach(s => MC.addStatement(lib, s)); return lib; }

test('one account number, one question: the three ••7702 transfers are listed with their dates and amounts', async () => {
  const lib = await threeTransfers(), q = ownQs(lib).filter(x => x.digits.endsWith('7702'));
  assert.equal(q.length, 1);
  assert.equal(q[0].title, '3 transfers went to an account ending 7702. Are they yours?');
  assert.deepEqual(q[0].items.map(i => `${D.short(i.t.posted)} ${M.dollars(-i.t.amount)} ${i.acct}`),
    ['Oct 26 $200.00 Everyday Checking ••214', 'Nov 9 $50.00 Everyday Checking ••214', 'Nov 16 $75.00 Everyday Checking ••214']);
  assert.equal(q[0].sub, '$325.00 in all · Oct 26 – Nov 16');
  assert.equal(q[0].short, '3 transfers to ••7702 · $325.00 · your account or someone else?');
});

test('one answer covers every ticked transfer; totals never move; "Not this one" reopens exactly one; a remembered "no" works the same', async () => {
  const lib = await threeTransfers(), q = ownQs(lib).find(x => x.digits.endsWith('7702')), ids = q.rows.map(t => t.id), before = totalsOf(lib);
  lib.accounts.push({ id: 'h', name: 'House Fund', type: 'savings', last4: null });
  MC.answerOwn(lib, ids, ids, 'id:h');
  assert.deepEqual(ids.map(id => lib.links[id]?.account), ['id:h', 'id:h', 'id:h'], 'all three linked');
  assert.equal(ownQs(lib).length, 0, 'no ••7702 question left');
  assert.deepEqual(totalsOf(lib), before, 'withdrawn and money in are unchanged in every month');
  const ms = MC.moveStatus(lib);
  assert.deepEqual(ids.map(id => ms[id].how), ['confirmed', 'confirmed', 'confirmed'], 'each still checked on its own: no deposit was seen');
  // Not this one: the Nov 9 transfer reopens; the other two keep their answer.
  MC.reopenOwn(lib, ids[1]);
  assert.deepEqual(ownQs(lib).map(x => x.rows.map(t => t.id)), [[ids[1]]]);
  assert.equal(lib.links[ids[0]].account, 'id:h'); assert.equal(lib.links[ids[2]].account, 'id:h');
  assert.deepEqual(totalsOf(lib), before);
  // Someone else's, for the reopened one: it stays answered, and the number's earlier answer is replaced for later rows.
  MC.answerOwn(lib, [ids[1]], [ids[1]], null);
  assert.equal(ownQs(lib).length, 0); assert.equal(lib.linkSkip[ids[1]], 'no'); assert.equal(MC.moveStatus(lib)[ids[1]], undefined);
  assert.deepEqual(totalsOf(lib), before);
  assert.throws(() => MC.answerOwn(lib, ids, [], 'id:h'), /Tick at least one/);
  assert.throws(() => MC.answerOwn(lib, [ids[0]], [ids[1]], 'id:h'), /Tick at least one/);
});

test('untick before answering: that transfer stays open, the rest are linked, and a "no" covers a group too', async () => {
  const lib = await threeTransfers(), q = ownQs(lib).find(x => x.digits.endsWith('7702')), ids = q.rows.map(t => t.id), before = totalsOf(lib);
  MC.answerOwn(lib, ids, [ids[0], ids[2]], null);
  assert.deepEqual(ids.map(id => lib.linkSkip[id] || 'open'), ['no', 'open', 'no']);
  assert.deepEqual(ownQs(lib).map(x => x.rows.map(t => t.id)), [[ids[1]]], 'only the unticked one is asked');
  assert.deepEqual(totalsOf(lib), before);
  // A later statement's transfer to the same number is not asked: the "no" is remembered.
  const s = lib.statements.find(x => x.accountKey === '214');
  s.rows.push({ id: 'late7702', posted: d(12, 5), description: 'Withdrawal Internet Transfer TO : XXXX7702', amount: -1500, flags: [], page: 1, rect: null });
  assert.ok(!ownQs(lib).some(x => x.rows.some(t => t.id === 'late7702')));
});

test('control: a statement with every account number answered or matched asks no account question', async () => {
  const lib = MC.newLibrary(); (await readAll('sample-bank-checking-2026-11-03.pdf')).forEach(s => MC.addStatement(lib, s));
  assert.equal(ownQs(lib).length, 0);
});

test('account numbers you answered: listed with their transfers; "Ask me again" reopens all of them and keeps totals', async () => {
  const lib = await threeTransfers(), q = ownQs(lib).find(x => x.digits.endsWith('7702')), ids = q.rows.map(t => t.id), before = totalsOf(lib);
  lib.accounts.push({ id: 'h', name: 'House Fund', type: 'savings', last4: null });
  MC.answerOwn(lib, ids, ids, 'id:h');
  const list = MC.answeredNumbers(lib).find(e => e.k === '7702');
  assert.equal(list.mine, true); assert.equal(list.rows.length, 3);
  MC.forgetNumber(lib, '7702');
  assert.deepEqual(ownQs(lib).find(x => x.digits.endsWith('7702')).rows.map(t => t.id), ids, 'all three asked again, as one question');
  assert.ok(!MC.answeredNumbers(lib).some(e => e.k === '7702'));
  assert.deepEqual(totalsOf(lib), before);
});

test('two of your accounts end in the same four digits: ask which one first, then remember the answer', async () => {
  const lib = await threeTransfers();
  lib.accounts.push({ id: 'h', name: 'House Fund', type: 'savings', last4: '7702' }, { id: 'k', name: 'Kids Fund', type: 'savings', last4: '7702' });
  const before = totalsOf(lib), q = ownQs(lib).find(x => x.digits.endsWith('7702'));
  assert.ok(q, 'asked, not linked to either account');
  assert.deepEqual(q.choices, ['id:h', 'id:k']);
  assert.equal(q.title, '3 transfers went to an account ending 7702. 2 of your accounts end in 7702. Which one was it?');
  assert.ok(Object.values(MC.moveStatus(lib)).every(m => m.to !== 'id:h' && m.to !== 'id:k'), 'nothing remembered before the answer');
  const ids = q.rows.map(t => t.id); MC.answerOwn(lib, ids, ids, 'id:k');
  assert.equal(lib.ownRefs['7702'], 'id:k');
  assert.deepEqual(totalsOf(lib), before, 'the answer moves parts, not totals');
  const s = lib.statements.find(x => x.accountKey === '214');
  s.rows.push({ id: 'late7702', posted: d(12, 5), description: 'Withdrawal Internet Transfer TO : XXXX7702', amount: -1500, flags: [], page: 1, rect: null });
  assert.equal(MC.moveStatus(lib).late7702.to, 'id:k', 'after the answer, the next transfer is remembered to the account you chose');
  // With only one account ending 7702, nothing is asked: it is known.
  const one = await threeTransfers(); one.accounts.push({ id: 'h', name: 'House Fund', type: 'savings', last4: '7702' });
  assert.ok(!ownQs(one).some(x => x.digits.endsWith('7702')));
});

test('the $452.94 card payment in the December comparison: bank only, then Chase added in either order', async () => {
  const B = [WALK, NEXT], build = async order => { const lib = MC.newLibrary(); for (const f of order) (await readAll(f)).forEach(s => MC.addStatement(lib, s)); return lib; };
  const look = lib => { const t = MC.allTxns(lib).find(x => x.amount === -45294), r = MC.compareSpending(lib, d(12, 1));
    return { t, r, line: r.lines.find(l => l.rowsA.some(x => x.id === t.id)), nov: MC.monthOverview(lib, d(11, 1)) }; };
  // Bank only: the payment is a Debt payment, counted as spending, and the screen says why.
  const a = look(await build(B));
  assert.equal(a.t.description, 'Electronic Withdrawal CHASE CREDIT CRD - EPAY'); assert.equal(D.iso(a.t.posted), '2026-11-08');
  assert.equal(a.line.k, 'debt'); assert.equal(a.line.spend, true);
  assert.equal(a.r.spentA, 245805); assert.equal(a.r.headline, 'Spending was $1,063.95 lower in the first 10 days of December.');
  assert.equal(a.r.cause, 'A $452.94 Chase card payment posted on Nov 8. No Chase card payment appears Dec 1 – Dec 10. Everything else in debt payments fell by $310.00.');
  assert.match(a.r.note, /count as spending under Debt payments, because the card's statement is not added/);
  // Chase added, in either order: the payment is matched to the card, excluded as Paid to my cards, and the screen says so.
  for (const order of [[...B, CHASE], [CHASE, ...B]]) {
    const b = look(await build(order));
    assert.equal(MC.moveStatus(await build(order))[b.t.id].how, 'matched');
    assert.equal(b.line.k, 'cardRepay'); assert.equal(b.line.spend, false);
    assert.equal(b.r.spentA, a.r.spentA - 45294, 'spending drops by exactly the payment');
    assert.equal(b.r.headline, 'Spending was $611.01 lower in the first 10 days of December.');
    assert.equal(b.r.note, '$452.94 paid to your Chase Freedom ••4321 is not counted as spending. It paid for purchases on the card. Chase is left out of this comparison, so those purchases are not counted either.');
    assert.deepEqual([b.nov.withdrawn, b.r.withdrawnA, b.r.withdrawnB], [a.nov.withdrawn, a.r.withdrawnA, a.r.withdrawnB], 'bank withdrawals never change');
    // The whole comparison, line by line, worked out by hand from the made-up statements.
    assert.deepEqual(b.r.lines.map(l => [l.k, l.a, l.b]), [['debt', 31000, 0], ['everyday', 169011, 139410], ['fees', 500, 0], ['cardRepay', 45294, 0], ['waiting', 24598, 0]]);
    assert.equal(b.r.text, 'Comparing 3 Sample Credit Union accounts. Chase has no statement covering Dec 1 – Dec 10.');
    assert.deepEqual([b.r.spentA, b.r.spentB, b.r.diff, b.r.days], [200511, 139410, -61101, 10]);
  }
  assert.deepEqual(a.r.lines.map(l => [l.k, l.a, l.b]), [['debt', 76294, 0], ['everyday', 169011, 139410], ['fees', 500, 0], ['waiting', 24598, 0]]);
  assert.equal(a.r.text, 'Comparing 3 Sample Credit Union accounts.');
  assert.deepEqual([a.r.spentA, a.r.spentB, a.r.diff, a.r.days, a.r.withdrawnA, a.r.withdrawnB], [245805, 139410, -106395, 10, 270403, 139410]);
  assert.deepEqual(a.r.lead.merchants.map(m => [m.name, m.a, m.b]), [['Chase card payment', 45294, 0], ['Orbit Auto Loan', 31000, 0]]);
});

test('same four digits, different accounts: two to House Fund, one to Kids Fund; reopen either; reimport keeps every answer', async () => {
  const lib = await threeTransfers(), before = totalsOf(lib);
  lib.accounts.push({ id: 'h', name: 'House Fund', type: 'savings', last4: '7702' }, { id: 'k', name: 'Kids Fund', type: 'savings', last4: '7702' });
  const q = ownQs(lib).find(x => x.digits.endsWith('7702')), [r0, r1, r2] = q.rows.map(t => t.id), linkOf = id => lib.links[id]?.account || 'open';
  // Untick the Nov 16 one, answer House Fund for the other two.
  MC.answerOwn(lib, [r0, r1, r2], [r0, r1], 'id:h');
  assert.deepEqual([r0, r1, r2].map(linkOf), ['id:h', 'id:h', 'open']);
  const q2 = ownQs(lib).find(x => x.digits.endsWith('7702'));
  assert.deepEqual(q2.rows.map(t => t.id), [r2], 'the unticked one is asked on its own');
  assert.deepEqual(q2.choices, ['id:h', 'id:k'], 'and still asks which account');
  MC.answerOwn(lib, [r2], [r2], 'id:k');
  assert.deepEqual([r0, r1, r2].map(linkOf), ['id:h', 'id:h', 'id:k']);
  assert.equal(MC.splitNumber(lib, '7702'), true); assert.equal(lib.ownRefs['7702'], undefined, 'a split number is not remembered');
  assert.deepEqual(totalsOf(lib), before);
  // Reopen a House Fund one and make it Kids Fund; reopen the Kids Fund one and make it House Fund.
  MC.reopenOwn(lib, r1); assert.deepEqual([r0, r1, r2].map(linkOf), ['id:h', 'open', 'id:k']);
  MC.answerOwn(lib, [r1], [r1], 'id:k');
  MC.reopenOwn(lib, r2); MC.answerOwn(lib, [r2], [r2], 'id:h');
  assert.deepEqual([r0, r1, r2].map(linkOf), ['id:h', 'id:k', 'id:h']);
  assert.deepEqual(totalsOf(lib), before);
  // Import both statements again: every answer stays, nothing is asked again, no row is added.
  const n = MC.allTxns(lib).length;
  for (const f of [WALK, NEXT]) (await readAll(f)).forEach(s => MC.addStatement(lib, s));
  assert.equal(MC.allTxns(lib).length, n);
  assert.deepEqual([r0, r1, r2].map(linkOf), ['id:h', 'id:k', 'id:h']);
  assert.ok(!ownQs(lib).some(x => x.digits.endsWith('7702')));
  // A new transfer to 7702 is asked, because the number goes to two accounts.
  lib.statements.find(x => x.accountKey === '214').rows.push({ id: 'late7702', posted: d(12, 5), description: 'Withdrawal Internet Transfer TO : XXXX7702', amount: -1500, flags: [], page: 1, rect: null });
  assert.deepEqual(ownQs(lib).find(x => x.digits.endsWith('7702')).rows.map(t => t.id), ['late7702']);
});

// ---------- Cash minus card debt ----------
const stmt = (id, key, type, bank, from, to, opening, rows) => ({ id, bank, accountKey: key, accountName: type === 'card' ? 'Test Card' : 'Checking', accountType: type,
  periodStart: from, periodEnd: to, opening, closing: opening + rows.reduce((n, r) => n + r.amount, 0), rows, pageCount: 1, reviewed: true });
const r1 = (id, posted, description, amount, cardKind) => ({ id, posted, description, amount, flags: [], page: 1, rect: null, ...(cardKind ? { cardKind } : {}) });

test('cash minus card debt: $1,000 cash, $200 owed, then $100 paid to the card: still $800 once both statements show it', () => {
  const lib = MC.newLibrary();
  MC.addStatement(lib, stmt('c|n', '111', 'checkingSavings', 'Test Bank', d(11, 1), d(11, 30), 100000, [r1('pay', d(11, 20), 'Electronic Withdrawal TEST CARD - CARD PAYMENT', -10000)]));
  MC.addStatement(lib, stmt('k|n', '999', 'card', 'TestCard', d(11, 1), d(11, 30), -20000, [r1('got', d(11, 18), 'Payment Thank You', 10000, 'payment')]));
  const now = MC.standing(lib);
  assert.deepEqual([now.cash, now.owed, now.net], [90000, 10000, 80000], 'cash $900, owed $100, still $800');
  const nov = MC.standing(lib, d(11, 1));
  assert.deepEqual([nov.start, nov.end, nov.change], [80000, 80000, 0], 'paying the card changes nothing');
  assert.equal(nov.dates, 'Bank balances through Nov 30 · TestCard through Nov 30'); assert.equal(nov.same, true);
});

test('cash minus card debt: when only the bank statement shows the payment, the two dates are visible and the card month is not guessed', () => {
  const lib = MC.newLibrary();
  MC.addStatement(lib, stmt('c|n', '111', 'checkingSavings', 'Test Bank', d(11, 1), d(11, 30), 100000, [r1('pay', d(11, 20), 'Electronic Withdrawal TEST CARD - CARD PAYMENT', -10000)]));
  MC.addStatement(lib, stmt('k|o', '999', 'card', 'TestCard', d(10, 1), d(10, 31), -20000, []));
  const now = MC.standing(lib);
  assert.deepEqual([now.cash, now.owed, now.net], [90000, 20000, 70000]);
  assert.deepEqual([D.iso(now.from), D.iso(now.to)], ['2026-10-31', '2026-11-30'], 'the screen shows both dates');
  const nov = MC.standing(lib, d(11, 1));
  assert.equal(nov.withCards, false, 'the card has no November statement, so it is left out');
  assert.deepEqual(nov.left.map(a => [a.key, D.iso(a.lastDate), a.lastCents]), [['999', '2026-10-31', -20000]]);
  assert.deepEqual([nov.start, nov.end, nov.change], [100000, 90000, -10000], 'bank cash only, from statements that cover both ends');
});

test('cash minus card debt on the made-up sample: now, November with Chase to Nov 17, December without Chase', async () => {
  const lib = MC.newLibrary(); for (const f of [WALK, NEXT, CHASE]) (await readAll(f)).forEach(s => MC.addStatement(lib, s));
  const now = MC.standing(lib);
  assert.deepEqual([now.cash, now.owed, now.net, D.iso(now.from), D.iso(now.to)], [1088499, 7696, 1080803, '2026-11-17', '2026-12-10']);
  const nov = MC.standing(lib, d(11, 1));
  assert.deepEqual([nov.start, nov.end, nov.change], [1005193, 1220213, 215020]);
  assert.equal(nov.dates, 'Bank balances through Nov 30 · Chase through Nov 17'); assert.equal(nov.same, false);
  assert.deepEqual(nov.accounts.map(a => [a.key, a.change]), [['214', 162545], ['381', 20282], ['4321', 17193], ['457', 15000]]);
  const dec = MC.standing(lib, d(12, 1));
  assert.equal(dec.withCards, false); assert.deepEqual([dec.start, dec.end, dec.change], [1227909, 1088499, -139410]);
  assert.equal(dec.change, -MC.monthOverview(lib, d(12, 1)).withdrawn, 'December so far: the change is exactly what was withdrawn');
  assert.deepEqual(dec.left.map(a => a.name), ['Chase']);
});
