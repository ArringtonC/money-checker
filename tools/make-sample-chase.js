// Writes two made-up fixtures. All names and numbers are fictional. Run: node tools/make-sample-chase.js
// - fixtures/sample-chase-card-2026-11-17.pdf: a card statement in the Chase layout, Oct 18 – Nov 17. Its Nov 5 payment
//   is the $452.94 that leaves Everyday Checking ••214 on Nov 8 in sample-walkthrough-2026-11-10.pdf; the $181.49 on Oct 21 is not on it.
// - fixtures/sample-unknown-bank-2026-11-30.pdf: a statement in a layout Money Checker does not read, to test the waiting list.
'use strict';
const fs = require('fs'), path = require('path');
const CW = 5.4; // Courier 9pt: each character is 0.6 em wide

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
const sheet = () => { const runs = []; let y = 750; return { runs, line(x, s) { runs.push([x, y, s]); }, right(x1, s) { runs.push([x1 - s.length * CW, y, s]); }, down(n = 12) { y -= n; } }; };

// ---- the card statement ----
const CREDITS = [['10/30', 'STATEMENT CREDIT', -2500], ['11/05', 'Payment Thank You-Mobile', -45294]];
const PURCHASES = [['10/19', 'COFFEE CORNER OAKDALE CA', 640], ['10/24', 'PIXEL STREAM 800-555-0100 CA', 1499],
  ['10/28', 'SAFEGUARD INS *PAYMENT OAKDALE CA', 13250], ['11/02', 'GREEN LEAF GROCERY OAKDALE CA', 4821],
  ['11/12', 'CITY CLINIC OAKDALE CA', 21000], ['11/15', 'BOOK NOOK OAKDALE CA', 2280]];
const money = c => (c < 0 ? '-' : '') + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
const prev = 12000, bought = PURCHASES.reduce((n, r) => n + r[2], 0), credited = CREDITS.reduce((n, r) => n + r[2], 0), next = prev + bought + credited;
const p1 = sheet();
p1.line(40, 'Manage your account online at: www.chase.com/cardhelp'); p1.down(20);
p1.line(40, 'CHASE FREEDOM'); p1.down(20);
p1.line(40, 'ACCOUNT SUMMARY'); p1.down();
p1.line(40, 'Account Number: XXXX XXXX XXXX 4321'); p1.down();
p1.line(40, `Previous Balance $${money(prev)}`); p1.down();
p1.line(40, `Payment, Credits -$${money(-credited)}`); p1.down();
p1.line(40, `Purchases +$${money(bought)}`); p1.down();
p1.line(40, `New Balance $${money(next)}`); p1.down();
p1.line(40, 'Opening/Closing Date 10/18/26 - 11/17/26'); p1.down();
p1.line(40, 'Credit Limit $5,000'); p1.down();
p1.line(40, 'Minimum Payment Due $25.00');
const p2 = sheet();
p2.line(40, 'ACCOUNT ACTIVITY'); p2.down(16);
p2.line(40, 'PAYMENTS AND OTHER CREDITS'); p2.down();
for (const [d, desc, c] of CREDITS) { p2.line(40, d); p2.line(90, desc); p2.right(560, money(c)); p2.down(); }
p2.line(40, 'PURCHASE'); p2.down();
for (const [d, desc, c] of PURCHASES) { p2.line(40, d); p2.line(90, desc); p2.right(560, money(c)); p2.down(); }
p2.down(12); p2.line(40, '2026 Totals Year-to-Date'); p2.down(); p2.line(40, 'INTEREST CHARGES');
const dir = path.join(__dirname, '../fixtures/');
fs.writeFileSync(dir + 'sample-chase-card-2026-11-17.pdf', pdf([p1.runs, p2.runs]));

// ---- a layout it does not read ----
const u = sheet();
u.line(40, 'Northwind Savings Bank'); u.down(); u.line(40, 'Monthly statement, November 1 - November 30, 2026'); u.down(20);
u.line(40, 'Beginning balance 1,000.00'); u.down(); u.line(40, '11/04 Coffee 4.50'); u.down(); u.line(40, 'Ending balance 995.50');
fs.writeFileSync(dir + 'sample-unknown-bank-2026-11-30.pdf', pdf([u.runs]));
console.log('wrote sample-chase-card-2026-11-17.pdf (new balance', money(next) + ') and sample-unknown-bank-2026-11-30.pdf');
