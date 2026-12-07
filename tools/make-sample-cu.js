// Writes fixtures/sample-credit-union-2026-11-10.pdf: a made-up three-account statement in the
// "every account in one file" table layout. All names and numbers are fictional. Run: node tools/make-sample-cu.js
// `node tools/make-sample-cu.js walk` writes sample-walkthrough-2026-11-10.pdf: the same file plus an AT&T bill payment,
// two Chase card payments and a second transfer to ••7702, for the review walkthrough.
'use strict';
const fs = require('fs'), path = require('path');
const CW = 5.4; // Courier 9pt: every character is 0.6 em wide, so right edges are exact
const money = c => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });

const ACCOUNTS = [
  { name: 'Everyday Checking', key: '214', opening: 184217, rows: [
    ['10-12', 'Point Of Sale Withdrawal GREEN LEAF GROCERY #14', -8642, 'OAKDALE CA Card #4410'],
    ['10-14', 'Electronic Withdrawal CITY POWER - BILL PAY', -9640],
    ['10-16', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
    ['10-17', 'Withdrawal Internet Transfer TO : XXXX0381', -30000],
    ['10-18', 'Electronic Withdrawal STREAMBOX - SUBSCRIPTION', -1599],
    ['10-19', 'Point Of Sale Withdrawal CORNER CAFE', -1250, 'OAKDALE CA Card #4410'],
    ['10-20', 'Electronic Withdrawal VISTA CARD - CARD PAYMENT', -25000],
    ['10-22', 'Point Of Sale Withdrawal QUICKFUEL #88', -4820, 'OAKDALE CA Card #4410'],
    ['10-24', 'Point Of Sale Withdrawal GREEN LEAF GROCERY #14', -11235, 'OAKDALE CA Card #4410'],
    ['10-25', 'Electronic Withdrawal BRIGHTWAVE PHONE - BILL PAY', -6500],
    ['10-26', 'Withdrawal Internet Transfer TO : XXXX7702', -20000],
    ['10-27', 'Point Of Sale Withdrawal NOODLE HOUSE', -3875, 'OAKDALE CA Card #4410'],
    ['10-30', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
    ['10-31', 'Withdrawal Internet Transfer TO : XXXX0381', -30000],
    ['11-01', 'Electronic Withdrawal RIVERSIDE APARTMENTS - RENT', -135000],
    ['11-02', 'Point Of Sale Withdrawal GREEN LEAF GROCERY #14', -9410, 'OAKDALE CA Card #4410'],
    ['11-03', 'Point Of Sale Withdrawal CORNER CAFE', -975, 'OAKDALE CA Card #4410'],
    ['11-04', 'Electronic Withdrawal ORBIT AUTO LOAN - LOAN PMT', -31000],
    ['11-05', 'Point Of Sale Withdrawal QUICKFUEL #88', -5160, 'OAKDALE CA Card #4410'],
    ['11-06', 'Withdrawal Online Transfer', -10000],
    ['11-07', 'Point Of Sale Withdrawal PAGE TURNER BOOKS', -2740, 'OAKDALE CA Card #4410'],
    ['11-08', 'Point Of Sale Withdrawal GREEN LEAF GROCERY #14', -7388, 'OAKDALE CA Card #4410'],
    ['11-10', 'Point Of Sale Withdrawal NOODLE HOUSE', -4120, 'OAKDALE CA Card #4410'],
  ] },
  { name: 'Savings', key: '381', opening: 410533, rows: [
    ['10-17', 'Deposit Internet Transfer FROM : XXXX0214', 30000],
    ['10-31', 'Deposit Internet Transfer FROM : XXXX0214', 30000],
    ['10-31', 'Credit Dividend', 42],
    ['11-03', 'Point Of Sale Withdrawal HARBOR HARDWARE', -4218, 'OAKDALE CA Card #4410'],
    ['11-03', 'Fee Excess Withdrawal', -500],
    ['11-07', 'Deposit Online Transfer', 10000],
  ] },
  { name: 'Travel Fund', key: '457', opening: 64000, rows: [] },
];

// `next` writes sample-walkthrough-2026-12-10.pdf: the statement after it. Its ••7702 transfer and Chase payment
// should reuse earlier answers; a $150 transfer that two accounts could have received should ask.
const NEXT = process.argv[2] === 'next', WALK = NEXT || process.argv[2] === 'walk';
if (WALK) {
  ACCOUNTS[0].rows.push(
    ['10-21', 'Electronic Withdrawal CHASE CREDIT CRD - EPAY', -18149],
    ['11-06', 'Electronic Withdrawal AT&T - BILL PAYMENT', -9598],
    ['11-08', 'Electronic Withdrawal CHASE CREDIT CRD - EPAY', -45294],
    ['11-09', 'Withdrawal Internet Transfer TO : XXXX7702', -5000]);
  ACCOUNTS[0].rows.sort((a, b) => a[0].localeCompare(b[0])); // stable: same-day rows keep their order
}
if (NEXT) {
  const rows = [
    [['11-13', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
     ['11-14', 'Point Of Sale Withdrawal GREEN LEAF GROCERY #14', -9120, 'OAKDALE CA Card #4410'],
     ['11-16', 'Withdrawal Internet Transfer TO : XXXX7702', -7500],
     ['11-18', 'Electronic Withdrawal CHASE CREDIT CRD - EPAY', -21000],
     ['11-20', 'Withdrawal Online Transfer', -15000],
     ['11-22', 'Point Of Sale Withdrawal CORNER CAFE', -1150, 'OAKDALE CA Card #4410'],
     ['11-27', 'Electronic Deposit NORTHWIND LABS - PAYROLL', 241000],
     ['12-01', 'Electronic Withdrawal RIVERSIDE APARTMENTS - RENT', -135000],
     ['12-04', 'Point Of Sale Withdrawal QUICKFUEL #88', -4410, 'OAKDALE CA Card #4410']],
    [['11-21', 'Deposit Online Transfer', 15000]],
    [['11-21', 'Deposit Online Transfer', 15000]]];
  ACCOUNTS.forEach((a, i) => { a.opening += a.rows.reduce((n, r) => n + r[2], 0); a.rows = rows[i]; });
}
const [FROM, TO, CLOSE] = NEXT ? ['11-11', '12-10', '12-10-2026'] : ['10-11', '11-10', '11-10-2026'];

// ---- lay out text runs: [page, x, y, text] ----
const runs = []; let page = 0, y = 0;
const newPage = () => { page++; y = 750; text(29, 'Sample Credit Union'); text(400, `Page ${page}`); y -= 14; text(29, '100 Example Way, Oakdale, CA 00000 - samplecu.example'); y -= 24; };
const text = (x, s) => runs.push([page, x, y, s]);
const right = (x1, s) => text(x1 - s.length * CW, s);
const header = () => { text(31, 'Date'); text(70, 'Eff. Date'); text(200, 'Account Activity'); text(400, 'Debits(-)'); text(457, 'Credits(+)'); text(552.2, 'Balance'); y -= 14; };
const need = n => { if (y - n * 12 < 60) newPage(); };

newPage();
text(29, 'Statement of Accounts'); y -= 14;
text(29, 'Member Number'); text(140, 'Statement Closing Date'); y -= 12;
text(29, '*******5521'); text(140, CLOSE); y -= 24;
for (const a of ACCOUNTS) {
  need(6); header();
  text(125, `${a.name} - * * * ${a.key}`); y -= 12;
  let bal = a.opening;
  for (const [d, desc, amt, more] of a.rows) {
    need(more ? 2 : 1);
    bal += amt;
    text(29, d); text(70, d); text(123, desc);
    right(amt < 0 ? 452 : 514, money(Math.abs(amt))); right(592, money(bal)); y -= 12;
    if (more) { text(123, more); y -= 12; }
  }
  need(2);
  text(29, FROM); text(123, 'Previous Balance'); right(592, money(a.opening)); y -= 12;
  text(29, TO); text(123, 'Closing Date ... New Balance'); right(592, money(bal)); y -= 24;
}

// ---- write a plain PDF with the standard Courier font ----
const esc = s => s.replace(/[\\()]/g, m => '\\' + m);
const pages = [...new Set(runs.map(r => r[0]))];
const objs = [];
objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>';
const kids = [];
pages.forEach((p, i) => {
  const content = 'BT /F1 9 Tf\n' + runs.filter(r => r[0] === p).map(r => `1 0 0 1 ${r[1].toFixed(2)} ${r[2]} Tm (${esc(r[3])}) Tj`).join('\n') + '\nET';
  const pid = 4 + i * 2, cid = pid + 1; kids.push(`${pid} 0 R`);
  objs[pid] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${cid} 0 R >>`;
  objs[cid] = `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`;
});
objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
let out = '%PDF-1.4\n'; const offs = [];
for (let i = 1; i < objs.length; i++) { offs[i] = Buffer.byteLength(out); out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
const xref = Buffer.byteLength(out);
out += `xref\n0 ${objs.length}\n0000000000 65535 f \n` + offs.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
const file = path.join(__dirname, '../fixtures/' + (NEXT ? 'sample-walkthrough-2026-12-10.pdf' : WALK ? 'sample-walkthrough-2026-11-10.pdf' : 'sample-credit-union-2026-11-10.pdf'));
fs.writeFileSync(file, out);
console.log('wrote', file, pages.length, 'pages');
