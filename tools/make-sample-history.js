// Made-up statements with known lines, for the "find every charge" and recurring tests. All names and numbers are fictional.
// Writes fixtures/sample-history-2026-{08,09,10,11}.pdf (Sample Credit Union: Everyday Checking ••214 + Savings ••381, one
// calendar month each) and fixtures/sample-history-card-2026-11-17.pdf (a Chase-layout card, Oct 18 – Nov 17).
// require() it to get TRUTH: every line drawn, with its page, so a test can compare the app's list against it line by line.
// Run: node tools/make-sample-history.js
'use strict';
const fs = require('fs'), path = require('path');
const CW = 5.4; // Courier 9pt: every character is 0.6 em wide
const money = c => (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
const POS = 'OAKDALE CA Card #4410';

// [MM-DD, description, cents (money in positive), second line or null]
const MONTHS = {
  '08': {
    checking: [
      ['08-01', 'Electronic Withdrawal RIVERSIDE APARTMENTS - RENT', -135000],
      ['08-04', 'Point Of Sale Withdrawal GREEN LEAF GROCERY #14', -8642, POS],
      ['08-07', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
      ['08-09', 'Electronic Withdrawal OAKDALE WATER - BILL PAY', -4210],
      ['08-12', 'Electronic Withdrawal STREAMBOX - SUBSCRIPTION', -1599],
      ['08-14', 'Electronic Withdrawal CITY POWER - BILL PAY', -9640],
      ['08-15', 'Electronic Withdrawal IRONWORKS GYM - MEMBERSHIP', -2999],
      ['08-18', 'Point Of Sale Withdrawal CORNER CAFE', -975, POS],
      ['08-20', 'Electronic Withdrawal PIXELPASS ANIME - QUARTERLY', -3058],
      ['08-21', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
      ['08-22', 'Withdrawal Internet Transfer TO : XXXX0381', -20000],
      ['08-26', 'Point Of Sale Withdrawal GREEN LEAF GROCERY #14', -11235, POS],
    ],
    savings: [['08-22', 'Deposit Internet Transfer FROM : XXXX0214', 20000], ['08-31', 'Credit Dividend', 38]],
  },
  '09': {
    checking: [
      ['09-01', 'Electronic Withdrawal RIVERSIDE APARTMENTS - RENT', -135000],
      ['09-04', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
      ['09-06', 'Point Of Sale Withdrawal QUICKFUEL #88', -4820, POS],
      ['09-12', 'Electronic Withdrawal STREAMBOX - SUBSCRIPTION', -1599],
      ['09-14', 'Electronic Withdrawal CITY POWER - BILL PAY', -10215],
      ['09-15', 'Electronic Withdrawal IRONWORKS GYM - MEMBERSHIP', -2999],
      ['09-18', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
      ['09-19', 'Point Of Sale Withdrawal GREEN LEAF GROCERY #14', -9410, POS],
      ['09-22', 'Withdrawal Internet Transfer TO : XXXX0381', -20000],
      ['09-27', 'Point Of Sale Withdrawal NOODLE HOUSE', -3875, POS],
    ],
    savings: [['09-22', 'Deposit Internet Transfer FROM : XXXX0214', 20000], ['09-30', 'Credit Dividend', 41]],
  },
  '10': {
    checking: [
      ['10-01', 'Electronic Withdrawal RIVERSIDE APARTMENTS - RENT', -135000],
      ['10-02', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
      ['10-03', 'Point Of Sale Withdrawal PAGE TURNER BOOKS', -2740, POS],
      ['10-08', 'Electronic Deposit PAGE TURNER BOOKS - REFUND', 2740],
      ['10-12', 'Electronic Withdrawal STREAMBOX - SUBSCRIPTION', -1599],
      ['10-14', 'Electronic Withdrawal CITY POWER - BILL PAY', -9980],
      ['10-15', 'Electronic Withdrawal IRONWORKS GYM - MEMBERSHIP', -2999],
      ['10-16', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
      ['10-21', 'Point Of Sale Withdrawal GREEN LEAF GROCERY #14', -7388, POS],
      ['10-22', 'Withdrawal Internet Transfer TO : XXXX0381', -20000],
      ['10-25', 'Electronic Withdrawal OAKDALE WATER - BILL PAY', -4485],
      ['10-30', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
    ],
    savings: [['10-22', 'Deposit Internet Transfer FROM : XXXX0214', 20000], ['10-29', 'Fee Excess Withdrawal', -500], ['10-31', 'Credit Dividend', 44]],
  },
  '11': {
    checking: [
      ['11-01', 'Electronic Withdrawal RIVERSIDE APARTMENTS - RENT', -135000],
      ['11-03', 'Point Of Sale Withdrawal CORNER CAFE', -975, POS], // two identical purchases on the same day: both must survive
      ['11-03', 'Point Of Sale Withdrawal CORNER CAFE', -975, POS],
      ['11-05', 'Electronic Withdrawal CHASE CREDIT CRD - EPAY', -21000],
      ['11-07', 'Point Of Sale Withdrawal ZQX*KLEMM 8841', -4718, 'SEATTLE WA Card #4410'],
      ['11-12', 'Electronic Withdrawal STREAMBOX - SUBSCRIPTION', -1599],
      ['11-13', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
      ['11-14', 'Electronic Withdrawal CITY POWER - BILL PAY', -11260],
      ['11-15', 'Electronic Withdrawal IRONWORKS GYM - MEMBERSHIP', -3499],
      ['11-18', 'Point Of Sale Withdrawal GREEN LEAF GROCERY #14', -9120, POS],
      ['11-20', 'Electronic Withdrawal PIXELPASS ANIME - QUARTERLY', -3058],
      ['11-22', 'Withdrawal Internet Transfer TO : XXXX0381', -20000],
      ['11-27', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
    ],
    // November puts Savings on its own page, so the test checks a page number other than 1.
    savings: [['11-22', 'Deposit Internet Transfer FROM : XXXX0214', 20000], ['11-30', 'Credit Dividend', 47]],
    newPageBefore: 'savings',
  },
};
const LAST = { '08': '31', '09': '30', '10': '31', '11': '30' };
const OPEN = { checking: 312455, savings: 410533 };

/** One month's PDF text runs and the truth rows it drew. `drop` removes one drawn row (for the planted test copy only). */
function creditUnion(mm, opening, drop = null) {
  const spec = MONTHS[mm], runs = [], truth = []; let page = 0, y = 0;
  const text = (x, s) => runs.push([page, x, y, s]);
  const right = (x1, s) => text(x1 - s.length * CW, s);
  const newPage = () => { page++; y = 750; text(29, 'Sample Credit Union'); text(400, `Page ${page}`); y -= 14; text(29, '100 Example Way, Oakdale, CA 00000 - samplecu.example'); y -= 24; };
  const header = () => { text(31, 'Date'); text(70, 'Eff. Date'); text(200, 'Account Activity'); text(400, 'Debits(-)'); text(457, 'Credits(+)'); text(552.2, 'Balance'); y -= 14; };
  const need = n => { if (y - n * 12 < 60) newPage(); };
  newPage();
  text(29, 'Statement of Accounts'); y -= 14;
  text(29, 'Member Number'); text(140, 'Statement Closing Date'); y -= 12;
  text(29, '*******5521'); text(140, `${mm}-${LAST[mm]}-2026`); y -= 24;
  const closing = {};
  for (const [acct, name, key] of [['checking', 'Everyday Checking', '214'], ['savings', 'Savings', '381']]) {
    if (spec.newPageBefore === acct) newPage();
    need(6); header();
    text(125, `${name} - * * * ${key}`); y -= 12;
    let bal = opening[acct];
    spec[acct].forEach(([d, desc, amt, more], i) => {
      bal += amt;
      if (drop && drop.acct === acct && drop.index === i) return; /* the planted copy: the bank's balances count it, the line is not drawn */
      need(more ? 2 : 1);
      text(29, d); text(70, d); text(123, desc);
      right(amt < 0 ? 452 : 514, money(amt)); right(592, money(bal)); y -= 12;
      if (more) { text(123, more); y -= 12; }
      truth.push({ account: key, date: `2026-${d}`, cents: amt, description: desc, page });
    });
    need(2);
    text(29, `${mm}-01`); text(123, 'Previous Balance'); right(592, money(opening[acct])); y -= 12;
    text(29, `${mm}-${LAST[mm]}`); text(123, 'Closing Date ... New Balance'); right(592, money(bal)); y -= 24;
    closing[acct] = bal;
  }
  return { pages: [...new Set(runs.map(r => r[0]))].map(p => runs.filter(r => r[0] === p).map(r => [r[1], r[2], r[3]])), truth, closing };
}

// The card: its Nov 6 payment is the $210.00 that leaves Everyday Checking on Nov 5.
const CARD_CREDITS = [['11/02', 'RETURN BOOK NOOK OAKDALE CA', -2280], ['11/06', 'Payment Thank You-Mobile', -21000]];
const CARD_BUYS = [['10/24', 'BOOK NOOK OAKDALE CA', 2280], ['10/29', 'COFFEE CORNER OAKDALE CA', 640], ['11/09', 'CITY CLINIC OAKDALE CA', 12500]];
function card() {
  const prev = 30000, next = prev + CARD_BUYS.reduce((n, r) => n + r[2], 0) + CARD_CREDITS.reduce((n, r) => n + r[2], 0);
  const sign = c => (c < 0 ? '-' : '') + money(c);
  let y = 750; const p1 = [], p2 = [];
  const line = (p, x, s) => p.push([x, y, s]);
  line(p1, 40, 'Manage your account online at: www.chase.com/cardhelp'); y -= 20;
  line(p1, 40, 'CHASE FREEDOM'); y -= 20;
  line(p1, 40, 'ACCOUNT SUMMARY'); y -= 12;
  line(p1, 40, 'Account Number: XXXX XXXX XXXX 6060'); y -= 12;
  line(p1, 40, `Previous Balance $${money(prev)}`); y -= 12;
  line(p1, 40, `New Balance $${money(next)}`); y -= 12;
  line(p1, 40, 'Opening/Closing Date 10/18/26 - 11/17/26');
  y = 750; const truth = [];
  line(p2, 40, 'ACCOUNT ACTIVITY'); y -= 16;
  const rows = (title, list) => { line(p2, 40, title); y -= 12;
    for (const [d, desc, c] of list) { line(p2, 40, d); line(p2, 90, desc); p2.push([560 - sign(c).length * CW, y, sign(c)]); y -= 12;
      truth.push({ account: '6060', date: `2026-${d.replace('/', '-')}`, cents: -c, description: desc, page: 2 }); } };
  rows('PAYMENTS AND OTHER CREDITS', CARD_CREDITS); rows('PURCHASE', CARD_BUYS);
  y -= 12; line(p2, 40, '2026 Totals Year-to-Date');
  return { pages: [p1, p2], truth };
}

function pdf(pages) { // pages: [[x, y, text], ...] per page
  const esc = s => s.replace(/[\\()]/g, m => '\\' + m);
  const objs = [], kids = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>';
  pages.forEach((runs, i) => {
    const content = 'BT /F1 9 Tf\n' + runs.map(r => `1 0 0 1 ${r[0].toFixed(2)} ${r[1]} Tm (${esc(r[2])}) Tj`).join('\n') + '\nET';
    const pid = 4 + i * 2, cid = pid + 1; kids.push(`${pid} 0 R`);
    objs[pid] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${cid} 0 R >>`;
    objs[cid] = `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`;
  });
  objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n'; const offs = [];
  for (let i = 1; i < objs.length; i++) { offs[i] = Buffer.byteLength(out); out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n` + offs.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  return out + `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

/** Every file: { name, bytes, truth }. `drop` = { month, acct, index } builds the planted copy with one line missing. */
function build(drop = null) {
  const files = []; let opening = { ...OPEN };
  for (const mm of Object.keys(MONTHS)) {
    const m = creditUnion(mm, opening, drop && drop.month === mm ? drop : null);
    files.push({ name: `sample-history-2026-${mm}.pdf`, bytes: Buffer.from(pdf(m.pages)), truth: m.truth });
    opening = m.closing;
  }
  const c = card();
  files.push({ name: 'sample-history-card-2026-11-17.pdf', bytes: Buffer.from(pdf(c.pages)), truth: c.truth });
  return files;
}

module.exports = { build, MONTHS };
if (require.main === module) {
  for (const f of build()) fs.writeFileSync(path.join(__dirname, '../fixtures', f.name), f.bytes);
  console.log('wrote', build().map(f => `${f.name} (${f.truth.length} lines)`).join(', '));
}
