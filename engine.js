// Money Checker engine. Plain functions, no DOM.
// Classic script (not a module) so index.html works when opened as a local file; Node loads it with require().
(function (root) {
'use strict';

// ---------- Day: a calendar day as days since 1970-01-01. No time, no time zone. ----------
function day(y, m, d) { // Howard Hinnant's days_from_civil
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400), yoe = yy - era * 400;
  const mp = (m + 9) % 12, doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
function parts(o) {
  const z = o + 719468, era = Math.floor(z / 146097), doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153), d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad2 = n => String(n).padStart(2, '0');
const D = {
  day, parts,
  iso: o => { const p = parts(o); return `${String(p.y).padStart(4, '0')}-${pad2(p.m)}-${pad2(p.d)}`; },
  fromIso: s => { const p = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return p ? day(+p[1], +p[2], +p[3]) : null; },
  short: o => { const p = parts(o); return `${MON[p.m - 1]} ${p.d}`; },
  weekday: o => (((o + 4) % 7) + 7) % 7,
  withWeekday: o => `${WD[D.weekday(o)]} ${D.short(o)}`,
  monthStart: o => { const p = parts(o); return day(p.y, p.m, 1); },
  monthEnd: o => { const p = parts(o); return (p.m === 12 ? day(p.y + 1, 1, 1) : day(p.y, p.m + 1, 1)) - 1; },
  monthName: o => { const p = parts(o); return `${MONTH[p.m - 1]} ${p.y}`; },
  year: o => parts(o).y,
};

// ---------- Money: whole cents, never floats ----------
const M = {
  cents(text) {
    const t = String(text).replace(/,/g, '').trim();
    const m = /^(\d+)\.(\d{2})$/.exec(t);
    return m ? +m[1] * 100 + +m[2] : null;
  },
  plain(c) {
    const a = Math.abs(c);
    return Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + pad2(a % 100);
  },
  dollars: c => '$' + M.plain(c),
  signed: c => (c > 0 ? '+' : c < 0 ? '−' : '') + M.plain(c),
};

// ---------- Reading the Sample Bank layout ----------
const FLAG_WORDS = { directionUnclear: 'In or out?', balanceDisagrees: 'Balance does not follow', dateOutsidePeriod: 'Date outside the period' };
const LAYOUT = 'Sample Bank checking statement (text PDF, one table per page)';

/** Why a PDF did not import. `code` tells the screen which next step to offer: unsupported_layout, password, wrong_password, scanned, not_pdf. */
class ReadError extends Error { constructor(msg, code = 'unreadable', more = {}) { super(msg); this.code = code; Object.assign(this, more); } }

/** pdf.js text items of one page → lines of word tokens with x edges, top line first. */
function linesFromItems(page, items) {
  const byY = new Map();
  for (const it of items) {
    const s = (it.str || '').trim();
    if (!s) continue;
    const y = Math.round(it.transform[5]);
    const key = [...byY.keys()].find(k => Math.abs(k - y) <= 2) ?? y;
    if (!byY.has(key)) byY.set(key, []);
    // One pdf.js item can hold several words; split them and share the width out by character.
    const x = it.transform[4], per = it.width / Math.max(1, it.str.length);
    const re = /\S+/g; let m;
    while ((m = re.exec(it.str))) byY.get(key).push({ s: m[0], x0: x + m.index * per, x1: x + (m.index + m[0].length) * per, h: Math.abs(it.transform[3]) || it.height || 10 });
  }
  return [...byY.entries()].sort((a, b) => b[0] - a[0]).map(([y, toks]) => {
    toks.sort((a, b) => a.x0 - b.x0);
    const h = Math.max(...toks.map(t => t.h));
    return { page, toks, text: toks.map(t => t.s).join(' '), rect: { x: toks[0].x0, y: y - h * 0.3, w: toks[toks.length - 1].x1 - toks[0].x0, h: h * 1.3 } };
  });
}

/** Reads a PDF with the given pdf.js library. Bytes stay on this computer. Returns one statement per account in the file. */
async function readPdf(pdfjs, bytes, password) {
  let doc;
  try { doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false, ...(password ? { password } : {}) }).promise; }
  catch (e) {
    if (e && e.name === 'PasswordException') throw password ? new ReadError('That password did not open it.', 'wrong_password') : new ReadError('This statement is locked with a password.', 'password');
    throw new ReadError('That file could not be opened as a PDF.', 'not_pdf');
  }
  const lines = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    lines.push(...linesFromItems(i, tc.items));
  }
  if (!lines.length) throw new ReadError('This looks like a scanned copy. A statement downloaded from your bank is easier to read.', 'scanned');
  return parseAny(lines, doc.numPages);
}

const mdy = s => { const p = s.split(/[\/-]/).map(Number); return p.length === 3 ? day(p[2], p[0], p[1]) : null; };
const MONEY = /^\d[\d,]*\.\d{2}$/;
const LAYOUTS = ['Sample Bank checking', 'Redstone Federal Credit Union (all accounts in the file)', 'Sample Credit Union (made-up test file)', 'Chase credit card'];

// Names to put in a problem report when the layout is unknown. Only the bank's name: never numbers.
const KNOWN_BANKS = ['Chase', 'Capital One', 'Bank of America', 'Wells Fargo', 'Citi', 'Discover', 'American Express', 'U.S. Bank', 'PNC', 'Truist', 'Navy Federal', 'USAA', 'Synchrony', 'Barclays', 'Ally', 'Regions', 'Fifth Third', 'TD Bank', 'Apple Card'];
/** "Chase" and "credit card statement", from the words on the page. Used for the report only. */
function guessBank(lines) {
  const up = lines.slice(0, 400).map(l => l.text.toUpperCase()).join('\n');
  const bank = KNOWN_BANKS.find(b => new RegExp(`\\b${b.toUpperCase().replace(/[.]/g, '\\.')}\\b`).test(up)) || null;
  const kind = /CREDIT LIMIT|MINIMUM PAYMENT/.test(up) ? 'credit card statement' : 'bank statement';
  return { bank, kind };
}
function parseAny(lines, pageCount) {
  const has = w => lines.some(l => l.text.toUpperCase().includes(w));
  if (has('SAMPLE BANK')) return [parseStatement(lines, pageCount)];
  if (has('REDFCU.ORG') || has('REDSTONE FEDERAL')) return parseRedstone(lines, pageCount);
  if (has('SAMPLE CREDIT UNION')) return parseRedstone(lines, pageCount, 'Sample Credit Union', LAYOUTS[2]);
  if (has('CHASE') && has('ACCOUNT ACTIVITY') && has('OPENING/CLOSING DATE')) return [parseChase(lines, pageCount)];
  throw new ReadError("We can open this PDF, but we can't read this statement layout yet.", 'unsupported_layout', guessBank(lines));
}

/**
 * Chase credit card: "Opening/Closing Date 10/18/26 - 11/17/26", "Previous Balance $0.00", "New Balance $434.56",
 * then ACCOUNT ACTIVITY rows "MM/DD description amount" under PAYMENTS AND OTHER CREDITS, PURCHASE, FEES, INTEREST.
 * A card balance is money owed, so it is kept negative: a purchase is money out (−), a payment or credit is money in (+).
 * The section, not the words, says what a row is: "ALLSTATE *PAYMENT" under PURCHASE is a purchase.
 */
function parseChase(lines, pageCount) {
  const no = why => new ReadError('This looks like a Chase card statement, but ' + why, 'unsupported_layout', { bank: 'Chase', kind: 'credit card statement' });
  const find = re => { for (const l of lines) { const m = re.exec(l.text); if (m) return m; } return null; };
  const per = find(/Opening\/Closing Date\s+(\d{2})\/(\d{2})\/(\d{2})\s*-\s*(\d{2})\/(\d{2})\/(\d{2})/);
  if (!per) throw no('I did not find the opening and closing dates.');
  const start = day(2000 + +per[3], +per[1], +per[2]), end = day(2000 + +per[6], +per[4], +per[5]);
  const bal = re => { const m = find(re); return m ? (m[1] ? -1 : 1) * M.cents(m[2]) : null; };
  const prev = bal(/^Previous Balance\s+(-?)\$([\d,]+\.\d{2})/), next = bal(/New Balance:?\s+(-?)\$([\d,]+\.\d{2})/);
  if (prev == null || next == null) throw no('I did not find the previous and new balances.');
  const acct = find(/Account Number:?\s+(?:X{4}\s+){3}(\d{4})/i);
  if (!acct) throw no('I did not find the account number.');
  const prod = find(/\bCHASE ((?:FREEDOM|SAPPHIRE|SLATE|INK|AMAZON|PRIME|UNITED|SOUTHWEST|MARRIOTT|IHG|DISNEY|AEROPLAN|BRITISH|HYATT)(?: [A-Z]+){0,2})$/);
  const name = prod ? 'Chase ' + prod[1].split(' ').map(w => w[0] + w.slice(1).toLowerCase()).join(' ') : 'Chase card';
  const s = { bank: 'Chase', accountName: name, accountKey: acct[1], accountType: 'card', periodStart: start, periodEnd: end, opening: -prev, closing: -next, rows: [], pageCount, layout: LAYOUTS[3], reviewed: false };
  const seen = {}, ey = parts(end).y;
  let on = false, section = null;
  for (const line of lines) {
    const up = line.text.toUpperCase();
    if (up === 'ACCOUNT ACTIVITY' || up === 'ACCOUNT ACTIVITY (CONTINUED)') { on = true; continue; }
    if (!on) continue;
    if (/^INTEREST CHARGES$|TOTALS YEAR-TO-DATE/.test(up)) { on = false; continue; }
    if (/^PAYMENTS AND OTHER CREDITS/.test(up)) { section = 'credit'; continue; }
    if (/^PURCHASES?$|^CASH ADVANCES?$|^BALANCE TRANSFERS?$|^FEES CHARGED$|^INTEREST CHARGED$/.test(up)) { section = /^PURCHASE/.test(up) ? 'purchase' : 'charge'; continue; }
    const m = /^(\d{2})\/(\d{2})\s+(.+?)\s+(-?)([\d,]*\d\.\d{2})$/.exec(line.text);
    if (!m || !section) continue;
    let posted = day(ey, +m[1], +m[2]); if (posted > end) posted = day(ey - 1, +m[1], +m[2]); // a cycle that crosses New Year
    const size = M.cents(m[5]), credit = m[4] === '-';
    const flags = posted < start || posted > end ? ['dateOutsidePeriod'] : [];
    const cardKind = credit ? (section === 'credit' && /PAYMENT/i.test(m[3]) ? 'payment' : 'credit') : section === 'purchase' ? 'purchase' : 'charge';
    const base = `${s.accountKey}|${D.iso(posted)}|${size}|${m[3].toUpperCase()}`, n = seen[base] || 0; seen[base] = n + 1;
    s.rows.push({ id: `${base}#${n}`, posted, description: m[3], amount: credit ? size : -size, printedBalance: null, page: line.page, rect: line.rect, flags, hint: null, cardKind });
  }
  if (!s.rows.length && prev !== next) throw no('I did not find its transactions.');
  s.id = `${s.accountKey}|${D.iso(start)}|${D.iso(end)}`;
  return s;
}

/** Column edges from a header line, or null. Amounts are right-aligned to these edges. */
function headerCols(line, outWord, inWord, outChars) {
  const up = line.toks.map(t => t.s.toUpperCase());
  const i = up.indexOf(outWord), j = up.indexOf(inWord), k = up.indexOf('BALANCE');
  if (i < 0 || j < 0 || k < 0) return null;
  const w = line.toks[i];
  return { w: w.x1, d: line.toks[j].x1, b: line.toks[k].x1, ch: (w.x1 - w.x0) / outChars };
}

/** One table row → a statement row. st carries key, start, end, running, seen and rows between calls. */
function addRow(st, line, cols, mon, dd, descFrom) {
  const money = line.toks.map((t, i) => ({ t, i })).filter(o => MONEY.test(o.t.s));
  if (!money.length) return null;
  // The last number ending near the BALANCE edge is the running balance.
  let balance = null, am = money[0];
  const last = money[money.length - 1];
  if (money.length >= 2 && Math.abs(last.t.x1 - cols.b) <= 3 * cols.ch) { balance = M.cents(last.t.s); am = money[money.length - 2]; }
  const size = M.cents(am.t.s);
  if (size == null) return null;
  const toW = Math.abs(am.t.x1 - cols.w) / cols.ch, toD = Math.abs(am.t.x1 - cols.d) / cols.ch;
  const flags = []; let hint = null;
  // One that ends near neither edge is not clearly in either column.
  if (Math.min(toW, toD) > 2) flags.push('directionUnclear');
  let amount = toD < toW ? size : -size;

  const p = parts(st.start);
  let posted = day(p.y, mon, dd);
  if (posted < st.start) posted = day(p.y + 1, mon, dd); // a period that crosses New Year
  if (posted < st.start || posted > st.end) flags.push('dateOutsidePeriod');
  const desc = line.toks.slice(descFrom, am.i).map(t => t.s).join(' ');

  if (balance != null) {
    if (st.running + amount !== balance) {
      if (!flags.includes('directionUnclear')) flags.push('balanceDisagrees');
      hint = st.running - amount === balance
        ? `The balance column goes ${amount > 0 ? 'down' : 'up'} by ${M.plain(size)} here, so this looks like money ${amount > 0 ? 'out' : 'in'}.`
        : `The balance column changes by ${M.signed(balance - st.running)} here.`;
    } else if (flags.includes('directionUnclear')) {
      hint = `The balance column agrees with money ${amount > 0 ? 'in' : 'out'}.`;
    }
    st.running = balance; // follow the bank's printed balance from here on
  } else st.running += amount;
  // Never fix it silently: the person answers the flag.
  if (flags.includes('directionUnclear')) amount = toD <= toW ? size : -size;

  const base = `${st.key}|${D.iso(posted)}|${size}|${desc.toUpperCase()}`;
  const n = st.seen[base] || 0; st.seen[base] = n + 1;
  const row = { id: `${base}#${n}`, posted, description: desc, amount, printedBalance: balance, page: line.page, rect: line.rect, flags, hint };
  st.rows.push(row);
  return row;
}

function parseStatement(lines, pageCount) {
  const no = why => new ReadError('I can only read the Sample Bank checking layout for now. ' + why);
  const find = re => { for (const l of lines) { const m = re.exec(l.text); if (m) return m; } return null; };
  if (!lines.some(l => l.text.toUpperCase().includes('SAMPLE BANK'))) throw no('I did not find "Sample Bank" at the top.');
  const acct = find(/^\s*(.+?)\s+Account ending\s+(\d{4})/);
  if (!acct) throw no('I did not find the account number.');
  const per = find(/Statement period\s+(\d{2}\/\d{2}\/\d{4})\s*-\s*(\d{2}\/\d{2}\/\d{4})/);
  const start = per && mdy(per[1]), end = per && mdy(per[2]);
  if (start == null || end == null || start > end) throw no('I did not find the statement period.');
  const op = find(/Opening balance\s+([\d,]+\.\d{2})/), cl = find(/Closing balance\s+([\d,]+\.\d{2})/);
  const opening = op && M.cents(op[1]), closing = cl && M.cents(cl[1]);
  if (opening == null || closing == null) throw no('I did not find the opening and closing balances.');

  let cols = null; const st = { key: acct[2], start, end, running: opening, seen: {}, rows: [] };
  for (const line of lines) {
    // Each page repeats the header; read its column edges every time.
    const h = headerCols(line, 'WITHDRAWALS', 'DEPOSITS', 11);
    if (h) { cols = h; continue; }
    if (!cols) continue;
    const dm = /^(\d{2})\/(\d{2})$/.exec(line.toks[0].s);
    if (dm) addRow(st, line, cols, +dm[1], +dm[2], 1);
  }
  if (!cols) throw no('I did not find the table header.');
  const s = { bank: 'Sample Bank', accountName: acct[1].trim(), accountKey: acct[2], accountType: 'checkingSavings', periodStart: start, periodEnd: end, opening, closing, rows: st.rows, pageCount, layout: LAYOUT, reviewed: false };
  s.id = `${s.accountKey}|${D.iso(start)}|${D.iso(end)}`;
  return s;
}

/**
 * Redstone FCU: one PDF holds every account. Each account starts with "<Name> - * * * 123",
 * rows are "MM-DD MM-DD description amount balance", and a description can wrap onto the next lines.
 * Each account ends with "MM-DD Previous Balance" and "MM-DD Closing Date ... New Balance".
 */
function parseRedstone(lines, pageCount, bank = 'Redstone FCU', layout = LAYOUTS[1]) {
  const no = why => new ReadError(`This looks like a ${bank} statement, but ` + why);
  const close = lines.map(l => /Statement Closing Date|^\S*\d{3}\s+(\d{2}-\d{2}-\d{4})$/.exec(l.text)).find(m => m && m[1]);
  const end = close && mdy(close[1]);
  if (end == null) throw no('I did not find the statement closing date.');
  const ey = parts(end).y, em = parts(end).m;
  const dateOf = (mon, dd) => day(mon > em ? ey - 1 : ey, mon, dd);

  const out = []; let cur = null, cols = null, last = null;
  const finish = () => {
    if (!cur) return;
    if (cur.opening == null || cur.closing == null) throw no(`I did not find the balances for ${cur.name}.`);
    // A row before the Previous Balance line is read with a guessed start; reread now that the start is known.
    const s = { bank, accountName: cur.name, accountKey: cur.key, accountType: 'checkingSavings', periodStart: cur.start, periodEnd: end, opening: cur.opening, closing: cur.closing, rows: [], pageCount, layout, reviewed: false };
    const st = { key: cur.key, start: cur.start, end, running: cur.opening, seen: {}, rows: s.rows };
    for (const r of cur.raw) { const row = addRow(st, r.line, r.cols, r.mon, r.dd, 2); if (row && r.more.length) { row.head = row.description; row.description += ' ' + r.more.join(' '); } }
    s.id = `${s.accountKey}|${D.iso(s.periodStart)}|${D.iso(end)}`;
    out.push(s);
  };
  for (const line of lines) {
    const h = headerCols(line, 'DEBITS(-)', 'CREDITS(+)', 9);
    if (h) { cols = h; last = null; continue; }
    const a = /^(.+?)\s+-\s+\*\s*\*\s*\*\s*(\d{3,4})$/.exec(line.text);
    if (a) { finish(); cur = { name: a[1].trim(), key: a[2], raw: [], opening: null, closing: null, start: null }; last = null; continue; }
    if (!cur || !cols) continue;
    const pb = /^(\d{2})-(\d{2})\s+Previous Balance\s+([\d,]+\.\d{2})$/.exec(line.text);
    if (pb) { cur.start = dateOf(+pb[1], +pb[2]); cur.opening = M.cents(pb[3]); last = null; continue; }
    const nb = /New Balance\s+([\d,]+\.\d{2})$/.exec(line.text);
    if (nb) { cur.closing = M.cents(nb[1]); last = null; continue; }
    const dm = /^(\d{2})-(\d{2})$/.exec(line.toks[0].s);
    if (dm && /^\d{2}-\d{2}$/.test(line.toks[1]?.s || '') && line.toks.some(t => MONEY.test(t.s))) {
      last = { line, cols, mon: +dm[1], dd: +dm[2], more: [] }; cur.raw.push(last); continue;
    }
    // A wrapped description sits under the description column, right after its row.
    if (last && line.text !== '.' && line.toks[0].x0 >= last.line.toks[2].x0 - 2 && !line.toks.some(t => MONEY.test(t.s))) { last.more.push(line.text); continue; }
    last = null;
  }
  finish();
  if (!out.length) throw no('I did not find any accounts in it.');
  return out;
}

// ---------- Library: everything one profile imported and decided ----------
const newLibrary = () => ({ statements: [], edits: {}, payrollSource: null, paydays: [], billMerchants: [], notBills: [], pairs: [], notPairs: [],
  accounts: [], links: {}, linkRules: {}, linkSkip: {}, kinds: {}, skipped: [], ownRefs: {} });
const accountLabel = s => `${s.accountName} ••${s.accountKey}`;

function applyEdit(row, edit, statementId) {
  let amount = row.amount;
  if (edit) {
    const size = edit.amount ?? Math.abs(amount);
    const dir = edit.direction ?? (amount >= 0 ? 'moneyIn' : 'moneyOut');
    amount = dir === 'moneyIn' ? size : -size;
  }
  const edited = !!edit;
  return { id: row.id, statementId, posted: edit?.posted ?? row.posted, description: row.description, head: row.head || row.description, amount, page: row.page, rect: row.rect, flags: row.flags, hint: row.hint, edited, needsReview: row.flags.length > 0 && !edited, ...(row.cardKind ? { cardKind: row.cardKind } : {}) };
}
const txns = (lib, s) => s.rows.map(r => applyEdit(r, lib.edits[r.id], s.id));
function allTxns(lib, statements = lib.statements) {
  const seen = new Set(), out = [];
  for (const s of statements) for (const t of txns(lib, s)) if (!seen.has(t.id)) { seen.add(t.id); out.push(t); }
  return out.sort((a, b) => a.posted - b.posted || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
const computedClosing = (lib, s) => s.opening + txns(lib, s).reduce((n, t) => n + t.amount, 0);
const difference = (lib, s) => computedClosing(lib, s) - s.closing;

/** Adds a statement, or replaces the same one (same account and period). Fixes are kept. */
function addStatement(lib, s) {
  const i = lib.statements.findIndex(x => x.id === s.id);
  if (i >= 0) { s.reviewed = lib.statements[i].reviewed && difference(lib, s) === 0; lib.statements[i] = s; return 'replaced'; }
  lib.statements.push(s);
  lib.statements.sort((a, b) => a.accountKey.localeCompare(b.accountKey) || a.periodStart - b.periodStart);
  return 'added';
}

function mergeRanges(ranges) {
  const out = [];
  for (const r of [...ranges].sort((a, b) => a[0] - b[0])) {
    const l = out[out.length - 1];
    if (l && r[0] <= l[1] + 1) l[1] = Math.max(l[1], r[1]); else out.push([r[0], r[1]]);
  }
  return out;
}
/** Days of `window` that no statement covers. */
function gaps(lo, hi, coverage) {
  const out = []; let cur = lo;
  for (const c of coverage) {
    if (c[1] < lo || c[0] > hi) continue;
    if (c[0] > cur) out.push([cur, c[0] - 1]);
    cur = Math.max(cur, c[1] + 1);
  }
  if (cur <= hi) out.push([cur, hi]);
  return out;
}
const coverage = lib => mergeRanges(lib.statements.map(s => [s.periodStart, s.periodEnd]));
/** Statement ids of credit card statements. Their rows are charges and payments on a card, never bank withdrawals. */
const cardIds = lib => new Set(lib.statements.filter(s => s.accountType === 'card').map(s => s.id));

// ---------- Kinds and categories ----------
const KINDS = ['paycheck', 'otherIn', 'bill', 'flexible', 'debt', 'transfer'];
const KIND_TITLE = { paycheck: 'Paycheck income', otherIn: 'Other money in', bill: 'Bills paid', flexible: 'Flexible spending', debt: 'Debt payments', transfer: 'Transfers' };
/** "FRESH MART #212" → "FRESH MART". Same shop, any branch. */
const merchant = d => d.toUpperCase().replace(/#\s*\d+/g, '').split(' ').filter(Boolean).join(' ');
function classifier(lib) {
  const tp = transferPairs(lib);
  return { payrollSource: lib.payrollSource, bills: new Set(lib.billMerchants), kinds: lib.kinds || {}, card: cardIds(lib),
    internal: new Set(Object.keys(moveStatus(lib, tp))),
    maybeMoved: new Set(tp.suggested.flatMap(x => [x.out.id, ...x.options.map(o => o.id)])), // waiting for your answer
    ownOpen: ownOpen(lib, tp), unsure: unsureType(lib, tp) };
}
// "CARD PAYMENT" says what a payment is; a bare "PAYMENT" or "AUTOPAY" does not (it may be a bill).
const SURE_DEBT = ['LOAN', 'CARD PAYMENT', 'CREDIT CRD', 'STORECRD', 'CARD PMT', 'MORTGAGE'];
const sureDebt = m => SURE_DEBT.some(w => m.includes(w)) || /\bCARD\b.*(AUTOPAY|PAYMENT|\bPMT\b)/.test(m);
const UNSURE_DEBT = ['AUTOPAY', ' PMT', 'PAYMENT', 'EPAY'];
const FEE = /\bFEES?\b|SERVICE CHARGE|OVERDRAFT|\bNSF\b|INTEREST CHARGE/;
const isFee = t => t.amount < 0 && FEE.test((t.head || t.description).toUpperCase());
// Cash taken out at an ATM or a teller: it left the bank, but what it bought is unknown. It is its own line.
const isCash = t => t.amount < 0 && /^(ATM WITHDRAWAL|ATM CASH|CASH WITHDRAWAL)\b|\bATM WITHDRAWAL\b/.test((t.head || t.description).toUpperCase());
/** Payments whose type the statement does not settle. They count nowhere until you answer. */
function unsureType(lib, tp) {
  const out = new Set(), moved = new Set([...tp.confirmed, ...tp.suggested].flatMap(p => [p.out.id, ...(p.in ? [p.in.id] : p.options.map(o => o.id))])), card = cardIds(lib);
  for (const t of allTxns(lib)) {
    if (t.amount >= 0 || card.has(t.statementId) || moved.has(t.id) || lib.links?.[t.id] || lib.kinds?.[t.id] || lib.linkSkip?.[t.id] === 'no') continue;
    const m = merchant(t.description), ik = investKey(t);
    if (ik) { if (!lib.investRefs?.[ik] && !(lib.notInvest || []).includes(ik)) out.add(t.id); continue; }
    if (lib.billMerchants.includes(m) || sureDebt(m) || !UNSURE_DEBT.some(w => m.includes(w))) continue;
    if ((m.includes('SAVINGS') || m.includes('TRANSFER')) && !m.includes('PURCHASE')) continue;
    out.add(t.id);
  }
  return out;
}
/** Rows naming an account number you have not answered about ("Is it yours?"). Counted nowhere until you answer. */
function ownOpen(lib, tp) {
  const done = new Set([...tp.confirmed.flatMap(p => [p.out.id, p.in.id]), ...tp.suggested.flatMap(x => [x.out.id, ...x.options.map(o => o.id)])]);
  const keys = (lib.accounts || []).map(a => a.last4).filter(Boolean); // an imported account's number with no matching row on its statement still waits
  const out = new Set(), card = cardIds(lib);
  for (const t of allTxns(lib)) {
    if (done.has(t.id) || card.has(t.statementId) || lib.links?.[t.id] || saidNotOwn(lib, t) || lib.kinds?.[t.id] || rememberedOwn(lib, t)) continue;
    const d = refs((t.head || t.description).toUpperCase())[0];
    if (d && (lib.ownNot?.[t.id] || !keys.some(k => d.endsWith(k)) || numberFits(lib, t).length >= 2)) out.add(t.id);
  }
  return out;
}
function kind(c, t) {
  const m = merchant(t.description);
  if (c.internal?.has(t.id)) return 'transfer'; // one side of a move between two of your own accounts
  if (c.kinds?.[t.id]) return c.kinds[t.id]; // you corrected the type
  if (c.card?.has(t.statementId)) return t.amount < 0 ? 'flexible' : 'otherIn'; // the card statement's section already said what it is
  if (t.amount > 0) return c.payrollSource && m === merchant(c.payrollSource) ? 'paycheck' : 'otherIn';
  // "PAYPAL INSTANT TRANSFER - PURCHASE" is spending, not a move between accounts.
  if ((m.includes('SAVINGS') || m.includes('TRANSFER')) && !m.includes('PURCHASE')) return 'transfer';
  if (c.bills.has(m)) return 'bill'; // your answer beats a keyword
  if ([...SURE_DEBT, ...UNSURE_DEBT].some(w => m.includes(w))) return 'debt';
  return 'flexible';
}
// shortcut: a keyword list fitted to the sample layout; upgrade to person-set categories.
const CATS = [['Groceries', ['FRESH MART', 'GROCER', 'MARKET']], ['Dining', ['CAFE', 'NOODLE', 'PIZZA', 'TACO', 'DINER', 'RESTAURANT']],
  ['Gas', ['FUEL', 'GAS']], ['Car repair', ['AUTO REPAIR']], ['Health', ['PHARMACY']]];
function category(t) { const m = merchant(t.description); for (const [n, w] of CATS) if (w.some(x => m.includes(x))) return n; return 'Other'; }

/** Money-out merchants that look monthly: two or more months, amounts within 10%, 26–35 days apart. */
function suspectedBills(list, c, notBills) {
  const by = {};
  for (const t of list) if (kind(c, t) === 'flexible') (by[merchant(t.description)] ||= []).push(t);
  const out = {};
  for (const [m, rows] of Object.entries(by)) {
    if (notBills.includes(m) || rows.length < 2) continue;
    rows.sort((a, b) => a.posted - b.posted);
    for (let i = 1; i < rows.length; i++) {
      const gap = rows[i].posted - rows[i - 1].posted, a = Math.abs(rows[i - 1].amount), b = Math.abs(rows[i].amount);
      if (gap >= 26 && gap <= 35 && Math.max(a, b) * 10 <= Math.min(a, b) * 11) { out[m] = rows; break; }
    }
  }
  return out;
}
/** Deposit descriptions seen two or more times: the choices for "which one is my paycheck". */
/** Deposit sources seen two or more times, the most money first. A dividend or interest credit is never a paycheck. */
function payrollCandidates(list) {
  const n = {}, sum = {};
  for (const t of list) if (t.amount > 0 && !/TRANSFER|XFER|DIVIDEND|INTEREST/.test(t.description.toUpperCase())) { const m = merchant(t.description); n[m] = (n[m] || 0) + 1; sum[m] = (sum[m] || 0) + t.amount; }
  return Object.keys(n).filter(k => n[k] >= 2).sort((a, b) => sum[b] - sum[a] || (a < b ? -1 : 1));
}

// ---------- Paycheck cycles: payday to the day before the next confirmed payday ----------
function buildCycles(paydays, cov) {
  const days = [...new Set(paydays)].sort((a, b) => a - b);
  const lastCovered = cov.length ? Math.max(...cov.map(r => r[1])) : null;
  return days.map((start, i) => {
    const end = i + 1 < days.length ? days[i + 1] - 1 : null;
    const horizon = end ?? Math.max(start - 1, lastCovered ?? start - 1);
    let seen = lastCovered != null ? Math.min(horizon, lastCovered) : horizon;
    const missing = horizon >= start ? gaps(start, horizon, cov) : [];
    const tail = missing[missing.length - 1];
    if (tail && tail[1] === horizon) seen = tail[0] - 1;
    return { start, end, seenThrough: seen, missing, isOpen: end == null, label: `${D.short(start)} paycheck`,
      daysSeen: Math.max(0, seen - start + 1), length: end == null ? null : end - start + 1,
      rangeText: `${D.short(start)} – ${end == null ? 'now' : D.short(end)}` };
  });
}
const containing = (d, cycles) => [...cycles].reverse().find(c => d >= c.start && (c.end == null || d <= c.end)) || null;
const dayNumber = (c, d) => d - c.start + 1;

// ---------- Totals and reports ----------
function totals(list, c) {
  const t = { by: Object.fromEntries(KINDS.map(k => [k, 0])), net: 0, rows: list };
  // A move between two of your accounts is neither in nor out; both sides are left out, so the table adds up to net.
  for (const x of list) { if ((c.card?.has(x.statementId) && x.amount > 0) || c.internal?.has(x.id) || c.maybeMoved?.has(x.id) || c.ownOpen?.has(x.id) || c.unsure?.has(x.id)) continue; t.by[kind(c, x)] += Math.abs(x.amount); t.net += x.amount; }
  return t;
}
function categories(t, c) {
  const g = {};
  for (const x of t.rows) if (kind(c, x) === 'flexible') (g[category(x)] ||= []).push(x);
  return Object.entries(g).map(([name, rows]) => ({ name, cents: rows.reduce((n, r) => n + Math.abs(r.amount), 0), rows })).sort((a, b) => b.cents - a.cents);
}
function rowsInCycle(list, cy, throughDay) {
  const last = throughDay != null ? cy.start + throughDay - 1 : (cy.end ?? cy.seenThrough);
  return list.filter(t => t.posted >= cy.start && t.posted <= last);
}
const rowsInMonth = (list, m) => list.filter(t => t.posted >= D.monthStart(m) && t.posted <= D.monthEnd(m));
const isNext = (a, b) => a.end != null && a.end + 1 === b.start;

/** Two cycles side by side. An open cycle is compared on the days both have. */
function compare(a, b, list, c) {
  const matched = a.isOpen || b.isOpen ? Math.min(a.daysSeen, b.daysSeen) : null;
  const ta = totals(rowsInCycle(list, a, matched), c), tb = totals(rowsInCycle(list, b, matched), c);
  const dBill = tb.by.bill - ta.by.bill, dNet = tb.net - ta.net;
  const ref = b.start > a.start && isNext(a, b) ? 'in the previous paycheck' : `in the ${a.label}`;

  // Worded for each case; never a sentence that lies about direction.

  const reasons = [];
  const add = (v, more, less) => { if (v > 0) reasons.push(`${M.dollars(v)} ${more}`); if (v < 0) reasons.push(`${M.dollars(-v)} ${less}`); };
  add(tb.by.flexible - ta.by.flexible, 'more in everyday purchases', 'less in everyday purchases');
  add(tb.by.debt - ta.by.debt, 'more in debt payments', 'less in debt payments');
  add(tb.by.transfer - ta.by.transfer, 'more sent to other accounts', 'less sent to other accounts');
  add(ta.by.paycheck - tb.by.paycheck, 'less paycheck income', 'more paycheck income');
  add(ta.by.otherIn - tb.by.otherIn, 'less other money in', 'more other money in');

  const biggestBills = [[a, ta], [b, tb]].map(([cy, t]) => {
    const r = t.rows.filter(x => kind(c, x) === 'bill').sort((p, q) => Math.abs(q.amount) - Math.abs(p.amount))[0];
    return r ? { cycle: cy, txn: r } : null;
  }).filter(Boolean);

  const effect = { paycheck: 1, otherIn: 1, bill: -1, flexible: -1, debt: -1, transfer: -1 };
  const driver = KINDS.map(k => ({ kind: k, change: tb.by[k] - ta.by[k], effect: (tb.by[k] - ta.by[k]) * effect[k] }))
    .filter(x => x.change).sort((p, q) => Math.abs(q.change) - Math.abs(p.change))[0] || null;
  if (driver) {
    const side = driver.change > 0 ? tb : ta;
    driver.rows = side.rows.filter(x => !c.internal?.has(x.id) && kind(c, x) === driver.kind).sort((p, q) => Math.abs(q.amount) - Math.abs(p.amount)).slice(0, 3);
    driver.cycle = driver.change > 0 ? b : a;
  }
  // The headline is about spending (everything out), then names what drove it, from the same totals as the table.
  // "Spent" means one thing everywhere: bills + everyday purchases + debt payments. Money sent to other people is shown apart.
  const outOf = t => t.by.bill + t.by.flexible + t.by.debt, dOut = outOf(tb) - outOf(ta);
  const how = dOut === 0 ? 'the same' : `${M.dollars(Math.abs(dOut))} ${dOut > 0 ? 'more' : 'less'}`;
  const one = a.label.replace(' paycheck', ' one');
  let headline = matched != null ? `In the ${matched} days after each payday, you spent ${how} from your ${b.label} than from your ${one}.` : `In the ${b.label}, you spent ${how} than in the ${one}.`;
  if (dOut === 0) headline = headline.replace(' than from your', ' as from your').replace(' than in the', ' as in the');
  const DRIVER = { paycheck: 'Paycheck income', otherIn: 'Other money in', bill: 'Bills', flexible: 'Everyday purchases', debt: 'Debt payments', transfer: 'Money sent to other people or accounts' };
  const spendDriver = ['bill', 'flexible', 'debt'].map(k => ({ k, d: tb.by[k] - ta.by[k] })).filter(x => x.d).sort((p, q) => Math.abs(q.d) - Math.abs(p.d))[0];
  if (spendDriver) {
    const side = spendDriver.d > 0 ? tb : ta, top = side.rows.filter(x => !c.internal?.has(x.id) && kind(c, x) === spendDriver.k).sort((p, q) => Math.abs(q.amount) - Math.abs(p.amount))[0];
    const otherSide = spendDriver.d > 0 ? ta : tb, onlyHere = top && !otherSide.rows.some(x => merchant(x.description) === merchant(top.description));
    if (spendDriver.k === 'bill' && top && spendDriver.d > 0 && onlyHere && Math.abs(top.amount) * 2 >= Math.abs(dOut)) {
      // The parts named add up to the total: bills change + everyday change + debt change.
      const f = tb.by.flexible - ta.by.flexible, dd = tb.by.debt - ta.by.debt, w = (v, n) => v ? `${n} ${M.dollars(Math.abs(v))} ${v > 0 ? 'more' : 'less'}` : null;
      const rest = [w(f, 'everyday purchases were'), w(dd, 'debt payments')].filter(Boolean).join(' and ').replace(/^debt payments/, 'debt payments were');
      headline += ` Bills were ${M.dollars(Math.abs(spendDriver.d))} more, mostly ${displayName(top.head || top.description).name} (${M.dollars(Math.abs(top.amount))} on ${D.short(top.posted)}), which the ${a.label.replace(' paycheck', '')} paycheck did not have.${rest ? ` ${rest[0].toUpperCase()}${rest.slice(1)}.` : ''}`;
      return finish();
    }
    headline += ` ${DRIVER[spendDriver.k]} ${/s$/.test(DRIVER[spendDriver.k]) ? 'were' : 'was'} ${M.dollars(Math.abs(spendDriver.d))} ${spendDriver.d > 0 ? 'more' : 'less'}.`;
    if (spendDriver.k === 'bill') {
      const rest = dOut - spendDriver.d, f = tb.by.flexible - ta.by.flexible, dd = tb.by.debt - ta.by.debt;
      const part = (v, w) => v ? `${w} ${M.dollars(Math.abs(v))} ${v > 0 ? 'more' : 'less'}` : null;
      const parts = [part(f, 'everyday purchases were'), part(dd, 'debt payments')].filter(Boolean);
      if (parts.length) { const t = parts.join(' and ').replace(/^debt payments/, 'debt payments were'); headline += ` ${t[0].toUpperCase()}${t.slice(1)}.`; }
      else if (!rest) headline += ' Everything else was the same.';
    }
  }
  return finish();
  function finish() {
  const ca = Object.fromEntries(categories(ta, c).map(x => [x.name, x])), cb = Object.fromEntries(categories(tb, c).map(x => [x.name, x]));
  let top = null;
  for (const n of [...new Set([...Object.keys(ca), ...Object.keys(cb)])].sort()) {
    const d = { name: n, a: ca[n]?.cents || 0, b: cb[n]?.cents || 0, rowsA: ca[n]?.rows || [], rowsB: cb[n]?.rows || [] };
    if (d.a !== d.b && Math.abs(d.b - d.a) > Math.abs((top?.b || 0) - (top?.a || 0))) top = d;
  }
  let explanation = null, biggestRow = null;
  if (top) {
    const hiB = top.b > top.a, [hi, lo] = hiB ? [b, a] : [a, b];
    const [nHi, nLo] = hiB ? [top.rowsB.length, top.rowsA.length] : [top.rowsA.length, top.rowsB.length];
    const p = n => n === 1 ? '1 purchase' : `${n} purchases`;
    explanation = `${top.name} ${/s$/.test(top.name) ? 'were' : 'was'} ${M.dollars(Math.abs(top.b - top.a))} higher in the ${hi.label} (${p(nHi)}) than in the ${lo.label} (${p(nLo)}).`;
    biggestRow = [...(hiB ? top.rowsB : top.rowsA)].sort((p2, q) => Math.abs(q.amount) - Math.abs(p2.amount))[0];
  }
  const catRows = [...new Set([...Object.keys(ca), ...Object.keys(cb)])].map(k => ({ name: k, a: ca[k]?.cents || 0, b: cb[k]?.cents || 0 }))
    .sort((p, q) => Math.abs(q.b - q.a) - Math.abs(p.b - p.a));
  return { a, b, matchedDays: matched, ta, tb, headline, reasons, biggestBills, driver, topCategory: top, explanation, biggestRow, catRows,
    change: k => tb.by[k] - ta.by[k], netChange: dNet, outA: outOf(ta), outB: outOf(tb), outChange: dOut };
  }
}

/** A calendar month, counted by posted date. */
function monthReport(month, list, cycles, cov, c) {
  const m = D.monthStart(month), rows = rowsInMonth(list, m), t = totals(rows, c);
  const missing = gaps(m, D.monthEnd(m), cov);
  const grouped = new Map();
  for (const r of rows) { const k = containing(r.posted, cycles)?.start ?? null; if (!grouped.has(k)) grouped.set(k, []); grouped.get(k).push(r); }
  const parts2 = [...grouped.keys()].sort((x, y) => (x ?? -Infinity) - (y ?? -Infinity))
    .map(k => ({ cycle: k == null ? null : cycles.find(cy => cy.start === k), totals: totals(grouped.get(k), c) }));

  // Observation vs pattern: compare each category across fully covered months, this one and earlier.
  const months = []; let cur = m;
  while (!gaps(cur, D.monthEnd(cur), cov).length) { months.unshift(cur); cur = D.monthStart(cur - 1); }
  const fullThis = months[months.length - 1] === m;
  const observations = categories(t, c).map(cat => {
    const series = months.map(mo => categories(totals(rowsInMonth(list, mo), c), c).find(x => x.name === cat.name)?.cents || 0);
    const ups = series.slice(1).map((v, i) => v > series[i]);
    const isPattern = fullThis && series.length >= 3 && (ups.every(Boolean) || ups.every(u => !u));
    let text;
    if (!fullThis) text = `${cat.name}: ${M.dollars(cat.cents)} so far. This month is not fully covered, so this is one observation.`;
    else if (series.length < 2) text = `${cat.name}: ${M.dollars(cat.cents)}. The month before is not fully covered, so this is one observation.`;
    else if (isPattern) text = `${cat.name}: ${M.dollars(cat.cents)}. It went ${ups[0] ? 'up' : 'down'} every month for ${series.length} months. A pattern.`;
    else text = `${cat.name}: ${M.dollars(cat.cents)}, against ${M.dollars(series[series.length - 2])} the month before. One observation, ${series.length} months covered.`;
    return { name: cat.name, text, isPattern, rows: cat.rows };
  });
  return { month: m, totals: t, parts: parts2, missing, observations };
}

/**
 * A repeat across closed checks: the category that differs most between checks that paid the biggest bill and
 * checks that did not. Needs 3 closed checks, and the category must show in every one, so a one-off never wins.
 */
function repeatAcross(cycles, list, c) {
  const closed = cycles.filter(cy => !cy.isOpen);
  if (closed.length < 3) return null;
  const bills = list.filter(t => kind(c, t) === 'bill').sort((p, q) => Math.abs(q.amount) - Math.abs(p.amount));
  if (!bills.length) return null;
  const big = merchant(bills[0].description);
  const info = closed.map(cy => {
    const rows = rowsInCycle(list, cy);
    return { cycle: cy, paid: rows.some(t => merchant(t.description) === big), cats: categories(totals(rows, c), c) };
  });
  const yes = info.filter(o => o.paid), no = info.filter(o => !o.paid);
  if (!yes.length || !no.length) return null;
  const avg = (g, n) => g.reduce((s, o) => s + (o.cats.find(x => x.name === n)?.cents || 0), 0) / g.length;
  const names = [...new Set(info.flatMap(o => o.cats.map(x => x.name)))].filter(n => info.every(o => o.cats.some(x => x.name === n)));
  let best = null;
  for (const n of names.sort()) { const d = Math.abs(avg(no, n) - avg(yes, n)); if (d > 0 && (!best || d > best.d)) best = { n, d }; }
  if (!best) return null;
  const rowsOf = o => o.cats.find(x => x.name === best.n);
  const each = info.map(o => ({ cycle: o.cycle, paid: o.paid, cents: rowsOf(o).cents, rows: rowsOf(o).rows }));
  const higherWithout = avg(no, best.n) > avg(yes, best.n);
  return { category: best.n, bill: big, each, higherWithout, closedCount: closed.length };
}

// ---------- Transfers between your own accounts ----------
/** Account digits a description points at: "TO : XXXX0381" → ["0381"]. */
const refs = d => [...d.toUpperCase().matchAll(/X{2,}\s*(\d{3,})/g)].map(m => m[1]);
const refersTo = (d, key) => refs(d).some(r => r.endsWith(key) || key.endsWith(r));
const TRANSFERISH = /TRANSFER|XFER/;

/**
 * Pairs a money-out row in one of your accounts with the same amount coming into another, within 3 days.
 * Sure when a description names the other account and only one row fits; those count without asking.
 * Pairs you confirmed come first. Anything else that fits is a suggestion for you to answer.
 */
function transferPairs(lib) {
  const all = allTxns(lib), acct = {};
  for (const s of lib.statements) acct[s.id] = s.accountKey;
  const key = t => acct[t.statementId], byId = new Map(all.map(t => [t.id, t]));
  const no = new Set(lib.notPairs || []), used = new Set(), confirmed = [], suggested = [];
  for (const p of lib.pairs || []) {
    const o = byId.get(p.out), i = byId.get(p.in);
    if (o && i && !used.has(o.id) && !used.has(i.id)) { confirmed.push({ out: o, in: i, how: 'you' }); used.add(o.id); used.add(i.id); }
  }
  // A card payment: a bank withdrawal the bank calls a card payment, naming the card's bank, and a payment on that
  // card's statement, same amount, the card's date up to 7 days before or 2 after the bank's. Linked only when each has one fit.
  const cards = cardIds(lib), bankOf = {}; for (const s of lib.statements) bankOf[s.id] = s.bank;
  const issuer = i => payeeWords(bankOf[i.statementId] || '');
  const cardFit = (o, i) => cards.has(i.statementId) && !cards.has(o.statementId) && i.cardKind === 'payment' && i.amount === -o.amount
    && o.posted - i.posted <= 7 && i.posted - o.posted <= 2 && sureDebt(merchant(o.description)) && issuer(i).length
    && issuer(i).every(w => (o.head || o.description).toUpperCase().includes(w)) && !no.has(o.id + '>' + i.id);
  const pays = all.filter(i => cards.has(i.statementId) && i.cardKind === 'payment' && !used.has(i.id));
  const outsFor = i => all.filter(o => o.amount < 0 && !used.has(o.id) && cardFit(o, i));
  const cardSuggest = [];
  for (const i of pays) {
    const os = outsFor(i); if (!os.length) continue;
    if (os.length === 1 && pays.filter(j => !used.has(j.id) && cardFit(os[0], j)).length === 1) { confirmed.push({ out: os[0], in: i, how: 'statements' }); used.add(os[0].id); used.add(i.id); }
  }
  for (const o of all) if (o.amount < 0 && !used.has(o.id)) { const is = pays.filter(i => !used.has(i.id) && cardFit(o, i)); if (is.length) { cardSuggest.push({ out: o, options: is }); used.add(o.id); } }
  const ref = (o, i) => refersTo(o.description, key(i)) || refersTo(i.description, key(o));
  const fits = o => all.filter(i => i.amount > 0 && !used.has(i.id) && !cards.has(i.statementId) && key(i) !== key(o) && i.amount === -o.amount
    && Math.abs(i.posted - o.posted) <= 3 && !no.has(o.id + '>' + i.id)
    && (ref(o, i) || (TRANSFERISH.test(o.description.toUpperCase()) && TRANSFERISH.test(i.description.toUpperCase()))));
  for (const o of all) {
    if (o.amount >= 0 || used.has(o.id) || cards.has(o.statementId)) continue;
    const cs = fits(o); if (!cs.length) continue;
    const sure = cs.filter(i => ref(o, i));
    // Rows with the same date and words are interchangeable; any one of them is the match.
    if (sure.length && new Set(sure.map(i => i.posted + '|' + i.description)).size === 1) { confirmed.push({ out: o, in: sure[0], how: 'auto' }); used.add(o.id); used.add(sure[0].id); }
    else suggested.push({ out: o, options: cs });
  }
  suggested.push(...cardSuggest);
  return { confirmed, suggested: suggested.map(x => ({ out: x.out, options: x.options.filter(i => !used.has(i.id)) })).filter(x => x.options.length) };
}


// A withdrawal to a brokerage may be your own money moving to your investment account, not spending. It waits for your answer.
const INVEST = /\b(BROKERAGE|SCHWAB|FIDELITY|VANGUARD|ROBINHOOD|E\*?TRADE|WEALTHFRONT|BETTERMENT|ACORNS|MONEYLINK)\b/;
const investKey = t => INVEST.test((t.head || t.description).toUpperCase()) ? payee(t).split(' ')[0].toUpperCase() : null;
/** The investment account an earlier answer named for this brokerage. */
const investRef = (lib, t) => { const k = t.amount < 0 && investKey(t); return k ? lib.investRefs?.[k] || null : null; };
/** "imp:100", or an account you added as savings or checking: money there is still yours. */
const isOwnRef = (lib, ref) => !!ref && (ref.startsWith('imp:') || ['savings', 'checking', 'investment'].includes((lib.accounts || []).find(a => 'id:' + a.id === ref)?.type));
/** The account a row's printed digits point at, when you said earlier that number is yours. */
function rememberedOwn(lib, t) {
  if (lib.ownNot?.[t.id]) return null; // "Not this one": this row is asked again, whatever the number's answer
  const d = refs((t.head || t.description).toUpperCase())[0]; if (!d) return null;
  const k = Object.keys(lib.ownRefs || {}).find(x => d.endsWith(x));
  return k ? lib.ownRefs[k] : null;
}
/** Every account (imported or named by you) whose number the printed digits could mean, other than the row's own. */
function numberFits(lib, t, accts = accountList(lib)) {
  const d = refs((t.head || t.description).toUpperCase())[0]; if (!d) return [];
  const own = lib.statements.find(s => s.id === t.statementId)?.accountKey;
  return accts.filter(a => { const n = a.imported ? a.key : a.last4; return n && n !== own && d.endsWith(n); });
}
/** The last 4 digits a row's description points at ("TO : XXXX7702" → "7702"), or null. */
const numberOf = t => { const d = refs((t.head || t.description).toUpperCase())[0]; return d ? d.slice(-4) : null; };
/** You said this row, or this account number, is someone else's. A row you reopened with "Not this one" is asked again. */
const saidNotOwn = (lib, t) => lib.linkSkip?.[t.id] === 'no' || (!lib.ownNot?.[t.id] && !lib.links?.[t.id] && !!numberOf(t) && !!lib.notOwnRefs?.[numberOf(t)]);
/**
 * Answer one account-number question. `ids` are the transfers you ticked; `all` is every transfer the question listed.
 * ref = your account: the ticked ones link to it and the number is remembered. ref = null: they went to someone else.
 * Unticked ones stay open. Totals never change: this only says which part an amount belongs to.
 */
function answerOwn(lib, all, ids, ref) {
  const tick = new Set(ids), rows = allTxns(lib).filter(t => all.includes(t.id));
  if (!tick.size || [...tick].some(id => !all.includes(id))) throw new Error('Tick at least one transfer from this question.');
  const k = numberOf(rows[0]);
  lib.ownNot ||= {}; lib.ownRefs ||= {}; lib.notOwnRefs ||= {};
  for (const id of all) {
    if (!tick.has(id)) { lib.ownNot[id] = true; continue; } // left out: asked again on its own
    delete lib.ownNot[id];
    if (ref) { lib.links[id] = { account: ref }; delete lib.linkSkip[id]; } else { delete lib.links[id]; lib.linkSkip[id] = 'no'; }
  }
  // Two accounts of yours end in these digits and you left some transfers out: do not remember yet, the rest may go elsewhere.
  const unsure = ref && all.some(id => !tick.has(id)) && numberFits(lib, rows[0]).length >= 2;
  if (k) { if (ref) { if (unsure) delete lib.ownRefs[k]; else lib.ownRefs[k] = ref; delete lib.notOwnRefs[k]; } else { lib.notOwnRefs[k] = true; delete lib.ownRefs[k]; } }
  // One number that went to two different accounts of yours: remember nothing, so each new transfer is asked.
  if (k && splitNumber(lib, k)) delete lib.ownRefs[k];
}
/** True when transfers to this number were answered with two or more different accounts of yours. */
function splitNumber(lib, k) {
  const refsTo = new Set(allTxns(lib).filter(t => numberOf(t) === k && lib.links?.[t.id] && isOwnRef(lib, lib.links[t.id].account)).map(t => lib.links[t.id].account));
  return refsTo.size > 1;
}
/** Every account number you answered about, with its answer and its transfers, newest number first. */
function answeredNumbers(lib) {
  const by = new Map(), add = (k, ref) => by.set(k, { k, ref, mine: !!ref, refs: ref ? [ref] : [], rows: [] });
  for (const [k, ref] of Object.entries(lib.ownRefs || {})) add(k, ref);
  for (const k of Object.keys(lib.notOwnRefs || {})) if (!by.has(k)) add(k, null);
  // A number split across two of your accounts is not remembered, but its answers still show here, with every account.
  for (const t of allTxns(lib)) { const k = numberOf(t), l = lib.links?.[t.id]; if (!k || !l || !isOwnRef(lib, l.account)) continue;
    if (!by.has(k)) add(k, null); const e = by.get(k); e.mine = true; if (!e.refs.includes(l.account)) e.refs.push(l.account); }
  for (const t of allTxns(lib)) { const k = numberOf(t), e = k && by.get(k); if (e && !lib.ownNot?.[t.id] && (lib.links?.[t.id] || lib.linkSkip?.[t.id] === 'no' || rememberedOwn(lib, t) || saidNotOwn(lib, t))) e.rows.push(t); }
  return [...by.values()].filter(e => e.rows.length);
}
/** "Ask me again" for a whole number: forget its answer and reopen every transfer to or from it. Totals never change. */
function forgetNumber(lib, k) {
  for (const t of allTxns(lib)) if (numberOf(t) === k) {
    if (lib.links[t.id] && isOwnRef(lib, lib.links[t.id].account)) delete lib.links[t.id];
    if (lib.linkSkip[t.id] === 'no') delete lib.linkSkip[t.id];
    if (lib.ownNot) delete lib.ownNot[t.id];
  }
  if (lib.ownRefs) delete lib.ownRefs[k]; if (lib.notOwnRefs) delete lib.notOwnRefs[k];
}
/** "Not this one": reopen one transfer you answered (or that was remembered). Every other row keeps its answer. */
function reopenOwn(lib, id) {
  const t = allTxns(lib).find(x => x.id === id);
  if (!t || !numberOf(t)) throw new Error('That transfer does not name an account number.');
  if (!lib.links[id] && lib.linkSkip[id] !== 'no' && !rememberedOwn(lib, t) && !saidNotOwn(lib, t)) throw new Error('That transfer is already open.');
  delete lib.links[id]; if (lib.linkSkip[id] === 'no') delete lib.linkSkip[id];
  (lib.ownNot ||= {})[id] = true;
}
/**
 * Every row that is money moving between your own accounts, and how we know:
 * 'matched' = both statement entries were found; 'confirmed' = you named the account for this row;
 * 'remembered' = an earlier answer named the account. Only 'matched' has seen the other side.
 */
function moveStatus(lib, tp = transferPairs(lib)) {
  const out = {};
  for (const p of tp.confirmed) { out[p.out.id] = { how: 'matched', other: p.in, by: p.how }; out[p.in.id] = { how: 'matched', other: p.out, by: p.how }; }
  const open = new Set(tp.suggested.flatMap(x => [x.out.id, ...x.options.map(o => o.id)]));
  for (const t of allTxns(lib)) {
    if (out[t.id] || open.has(t.id) || lib.kinds?.[t.id] || saidNotOwn(lib, t)) continue;
    const l = lib.links?.[t.id];
    if (l) { if (isOwnRef(lib, l.account)) out[t.id] = { how: 'confirmed', to: l.account }; continue; }
    const r = rememberedOwn(lib, t) || investRef(lib, t);
    if (r && isOwnRef(lib, r)) out[t.id] = { how: 'remembered', to: r };
  }
  return out;
}

// ---------- Accounts you pay or get money from, found through payments ----------
const ACCOUNT_TYPES = { card: 'Credit card', loan: 'Loan', savings: 'Savings', checking: 'Checking', investment: 'Investment', person: 'Person', other: 'Other account' };
const importedRef = key => 'imp:' + key;
/** Every account: the ones with imported statements, then the ones you named through payments. */
function accountList(lib) {
  const imp = [...new Set(lib.statements.map(s => s.accountKey))].map(k => {
    const st = lib.statements.filter(s => s.accountKey === k);
    const card = st[0].accountType === 'card';
    return { ref: importedRef(k), name: accountLabel(st[0]), type: card ? 'card' : 'checking', imported: true, key: k, statements: st,
      ...(card ? { issuer: payeeWords(st[0].bank), last4: k } : {}) };
  });
  return [...imp, ...(lib.accounts || []).map(a => ({ ref: 'id:' + a.id, name: a.name + (a.last4 ? ` ••${a.last4}` : ''), type: a.type, imported: false, last4: a.last4 || null, issuer: a.issuer || null, noAuto: !!a.noAuto }))];
}
/** The name words that identify an issuer: "Capital One Venture ••1234" → ["CAPITAL", "ONE"]. */
const issuerWords = name => name.toUpperCase().replace(/••\d+/, '').split(/\s+/).filter(w => w.length > 2 && !/^(CARD|CREDIT|LOAN|ACCOUNT|SAVINGS|CHECKING|VENTURE|QUICKSILVER|REWARDS)$/.test(w)).slice(0, 2);
// The payee words a card or loan payment prints: "Chase Credit CRD" → ["CHASE"]. Saved with a card so its next payment is known.
const GENERIC = /^(CREDIT|CRD|CARD|CARDS|PAYMENT|PAYMENTS|PMT|EPAY|AUTOPAY|AUTO|BILL|ONLINE|WEB|ACH|DEBIT|LOAN|THE|INC)$/;
const payeeWords = s => String(s).toUpperCase().split(/[^A-Z0-9&]+/).filter(w => w.length > 1 && !GENERIC.test(w)).slice(0, 2);
const issuerOf = a => a.issuer?.length ? a.issuer : issuerWords(a.name);
const accountName = (lib, ref) => accountList(lib).find(a => a.ref === ref)?.name || 'An account';

/**
 * Rows that look like money moving to or from an account outside the statements: a card or loan payment,
 * a transfer out, or a transfer in. Each one carries the question to ask and what you already answered.
 */
function linkQuestions(lib) {
  const c = classifier(lib), ko = keyOf(lib), out = [];
  const accts = accountList(lib);
  // A row that may be one side of your own transfer gets that question first, not this one.
  const tp = transferPairs(lib), maybePair = new Set(tp.suggested.flatMap(x => [x.out.id, ...x.options.map(o => o.id)]));
  const paired = new Set(tp.confirmed.flatMap(p => [p.out.id, p.in.id]));
  const card = cardIds(lib);
  for (const t of allTxns(lib)) {
    if (paired.has(t.id) || maybePair.has(t.id) || card.has(t.statementId) || saidNotOwn(lib, t)) continue;
    const words = (t.head || t.description).toUpperCase(), k = kind(c, t), digits = refs(words)[0] || null;
    const dir = t.amount < 0 && (k === 'debt' || k === 'transfer' || digits) ? 'out' : t.amount > 0 && (TRANSFERISH.test(words) || digits) ? 'in' : null;
    if (!dir) continue;
    const group = displayName(t.head || t.description).name;
    // A remembered answer for this kind of row, or an account whose last digits the bank printed.
    // Two of your accounts end in the same digits: never pick one. Ask which, then remember the answer.
    const fitsNum = digits ? numberFits(lib, t, accts) : [], numTwo = fitsNum.length >= 2;
    const byDigits = digits && !lib.ownNot?.[t.id] && !numTwo && accts.find(a => !a.imported && a.last4 && digits.endsWith(a.last4)); // a reopened row is asked again
    // Two of your cards or loans from the same issuer ("Capital One …") both fit: ask which one instead of guessing.
    const issuer = accts.filter(a => (a.type === 'card' || a.type === 'loan') && issuerOf(a).length && issuerOf(a).every(w => words.includes(w)));
    const twoFit = !byDigits && issuer.length >= 2;
    // Known without asking: your answer for this row, a number you said is yours, or the card's printed digits.
    // The issuer's name alone ("CHASE") never decides it: you may have two Chase cards. It only suggests.
    const own = !lib.links?.[t.id] && !lib.kinds?.[t.id] && rememberedOwn(lib, t);
    const link = lib.links?.[t.id] || (own ? { account: own, remembered: true } : byDigits && !lib.kinds?.[t.id] ? { account: byDigits.ref, remembered: true } : null);
    const suggestion = link || twoFit ? null : (byDigits?.ref || lib.linkRules?.[group] || (issuer.length === 1 ? issuer[0].ref : null));
    out.push({ t, dir, question: twoFit ? (issuer.every(a => a.type === 'card') ? 'Which card?' : 'Which account?') : dir === 'out' ? 'Which account did you pay?' : 'Which account did this come from?', fits: twoFit ? issuer.map(a => a.ref) : null,
      known: importedRef(ko[t.statementId]), group, digits, kind: k, link, suggestion, later: lib.linkSkip?.[t.id] === 'later', numFits: numTwo ? fitsNum.map(a => a.ref) : null });
  }
  return out;
}
/** Unanswered questions, grouped by similar description, newest first. */
function linkGroups(lib, month = null) {
  const m = month == null ? null : [D.monthStart(month), D.monthEnd(month)], by = new Map();
  for (const q of linkQuestions(lib)) {
    if (q.link || (m && (q.t.posted < m[0] || q.t.posted > m[1]))) continue;
    const k = q.dir + '|' + q.group + (q.fits ? '|?' : '');
    if (!by.has(k)) by.set(k, { key: k, group: q.group, dir: q.dir, question: q.question, fits: q.fits, items: [] });
    by.get(k).items.push(q);
  }
  return [...by.values()].map(g => ({ ...g, suggestion: g.items.find(q => q.suggestion)?.suggestion || null, later: g.items.every(q => q.later),
    cents: g.items.reduce((n, q) => n + Math.abs(q.t.amount), 0) })).sort((a, b) => a.later - b.later || b.items[0].t.posted - a.items[0].t.posted);
}
/** Answer: link rows to an account and remember it for this kind of row next time. */
function linkRows(lib, ids, ref, group) {
  for (const id of ids) { lib.links[id] = { account: ref }; delete lib.linkSkip[id]; }
  if (group) lib.linkRules[group] = ref;
}
/** Money between accounts in a month: your own transfers and the links you confirmed. Each holds its rows. */
function connections(lib, month = null) {
  const ko = keyOf(lib), m = month == null ? null : [D.monthStart(month), D.monthEnd(month)];
  const inM = t => !m || (t.posted >= m[0] && t.posted <= m[1]), map = new Map();
  const add = (from, to, rows, cents) => { const k = from + '>' + to; if (!map.has(k)) map.set(k, { from, to, rows: [], cents: 0 }); const e = map.get(k); e.rows.push(...rows); e.cents += cents; };
  for (const p of transferPairs(lib).confirmed) if (inM(p.out)) add(importedRef(ko[p.out.statementId]), importedRef(ko[p.in.statementId]), [p.out, p.in], -p.out.amount);
  for (const q of linkQuestions(lib)) if (q.link && inM(q.t)) q.dir === 'out' ? add(q.known, q.link.account, [q.t], -q.t.amount) : add(q.link.account, q.known, [q.t], q.t.amount);
  return [...map.values()].map(e => ({ ...e, fromName: accountName(lib, e.from), toName: accountName(lib, e.to) })).sort((a, b) => b.cents - a.cents);
}


// ---------- Questions: one at a time, most useful first ----------
const money = t => M.dollars(Math.abs(t.amount));
const plural = (n, w) => `${n} ${n === 1 ? w : w + 's'}`;
/**
 * Everything still unclear, as plain questions about money you recognise. Each has a type the screen
 * turns into outcome buttons. Questions you skipped stay, last. `month` limits it to one calendar month.
 */
function openQuestions(lib, month = null) {
  const all = allTxns(lib), m = month == null ? null : [D.monthStart(month), D.monthEnd(month)];
  const inM = t => !m || (t.posted >= m[0] && t.posted <= m[1]);
  const acct = t => accountLabel(lib.statements.find(s => s.id === t.statementId));
  const qs = [];
  for (const b of likelyBills(lib, all.filter(inM))) {
    const t = b.rows[0], cents = b.rows.reduce((n, r) => n - r.amount, 0);
    qs.push({ id: 'bill|' + b.m, type: 'bill', m: b.m, t, rows: b.rows, cents, rank: 0,
      short: `${b.name} · ${money(t)} on ${D.short(t.posted)}`, ask: 'Is it a bill?', kindWord: 'possible bill',
      title: `Is ${b.name}, ${money(t)}, a bill?`, sub: `${D.short(t.posted)} · from ${acct(t)}${b.rows.length > 1 ? ` · ${b.rows.length} payments` : ''}` });
  }
  for (const x of transferPairs(lib).suggested) if (inM(x.out) && x.options.length > 1) {
    qs.push({ id: 'pairpick|' + x.out.id, type: 'pairpick', t: x.out, options: x.options, rows: [x.out, ...x.options], cents: -x.out.amount, rank: 1,
      short: `${money(x.out)} from ${acct(x.out)} on ${D.short(x.out.posted)} · which account got it?`, ask: 'Which account?', kindWord: 'transfer',
      title: `${money(x.out)} left ${acct(x.out)}. ${x.options.length} of your accounts got ${money(x.out)}. Which one was it?`,
      sub: `${D.short(x.out.posted)} out · ${x.options.map(o => `${acct(o)} ${D.short(o.posted)}`).join(' · ')}` });
  }
  for (const x of transferPairs(lib).suggested) if (inM(x.out) && x.options.length === 1) for (const o of x.options) {
    qs.push({ id: `pair|${x.out.id}>${o.id}`, type: 'pair', t: x.out, other: o, rows: [x.out, o], cents: -x.out.amount, rank: 1,
      short: `${money(x.out)} from ${acct(x.out)} to ${acct(o)} · ${D.short(x.out.posted)}`, ask: 'Same money?', kindWord: 'transfer',
      title: `Did you move ${money(x.out)} from ${acct(x.out)} to ${acct(o)}?`, sub: `${D.short(x.out.posted)} out · ${D.short(o.posted)} in · same amount` });
  }
  // Brokerage withdrawals: one question per brokerage. Until you answer, they count in no spending total.
  const c0 = classifier(lib), inv = new Map();
  for (const t of all) if (inM(t) && c0.unsure.has(t.id) && investKey(t)) { const k = investKey(t); if (!inv.has(k)) inv.set(k, []); inv.get(k).push(t); }
  for (const [k, rows] of inv) {
    const name = titled(k), cents = rows.reduce((n, t) => n - t.amount, 0), t = rows[rows.length - 1];
    qs.push({ id: 'invest|' + k, type: 'invest', key: k, name, t, rows, cents, rank: 1, kindWord: 'possible transfer to investments', ask: 'Your investment account?',
      short: `${name} · ${plural(rows.length, 'withdrawal')}, ${M.dollars(cents)} · your investment account?`,
      title: rows.length === 1 ? `Did you move ${money(t)} to your ${name} account?` : `Did you move these ${plural(rows.length, 'withdrawal')} (${M.dollars(cents)}) to your ${name} account?`,
      sub: rows.map(r => `${D.short(r.posted)} ${money(r)}`).join(' · ') + ` · from ${acct(t)}` });
  }
  if (!lib.paydays.length) {
    const card = cardIds(lib), cand = payrollCandidates(all.filter(t => !card.has(t.statementId))).filter(m => !(lib.notPayroll || []).includes(m))[0];
    if (cand) {
      const rows = all.filter(t => t.amount > 0 && merchant(t.description) === cand), t = rows[rows.length - 1];
      qs.push({ id: 'pay|' + cand, type: 'payroll', m: cand, t, rows, cents: t.amount, rank: 2,
        short: `${displayName(t.head || t.description).name} · ${rows.length} deposits of ${money(t)}`, ask: 'Your paycheck?', kindWord: 'paycheck',
        title: `Is ${displayName(t.head || t.description).name} your paycheck?`, sub: rows.map(r => `${D.short(r.posted)} ${money(r)}`).join(' · ') + ` · into ${acct(t)}` });
    }
  }
  // Card payments the bank names, when exactly one of your cards is from that bank: one question listing them all.
  // You tick the ones that went to that card; the rest stay open. Statements are checked first (transferPairs), so this is what they could not prove.
  const lq = linkQuestions(lib), grouped = new Set(), accts = accountList(lib);
  for (const card of accts.filter(a => a.type === 'card' && issuerOf(a).length)) {
    const items = lq.filter(q => !q.link && inM(q.t) && q.dir === 'out' && q.kind === 'debt' && !q.fits && !grouped.has(q.t.id) && sureDebt(merchant(q.t.description))
      && issuerOf(card).every(w => (q.t.head || q.t.description).toUpperCase().includes(w))
      && accts.filter(a => a.type === 'card' && issuerOf(a).length && issuerOf(a).every(w => (q.t.head || q.t.description).toUpperCase().includes(w))).length === 1);
    if (!items.length) continue;
    items.forEach(q => grouped.add(q.t.id));
    const st = card.statements || [], name = `${issuerOf(card).map(titled).join(' ')} card${card.last4 ? ` ending in ${card.last4}` : ''}`;
    const why = t => {
      if (!st.length) return "You have not added this card's statement, so I cannot check it.";
      const s0 = Math.min(...st.map(x => x.periodStart)), s1 = Math.max(...st.map(x => x.periodEnd));
      if (t.posted < s0) return `It is from before this card's first statement, which starts ${D.short(s0)}.`;
      if (t.posted > s1) return `It is after this card's last statement, which ends ${D.short(s1)}.`;
      return `It falls within this card's statement dates, but the statement shows no ${money(t)} payment.`;
    };
    const rows = items.map(q => q.t).sort((a, b) => a.posted - b.posted);
    qs.push({ id: 'cardpick|' + card.ref, type: 'cardpick', card: card.ref, cardName: name, t: rows[rows.length - 1], rows, cents: rows.reduce((n, t) => n - t.amount, 0), rank: 3,
      items: rows.map(t => ({ t, from: acct(t), why: why(t) })), kindWord: 'card payment', ask: 'Which went to this card?',
      short: `${plural(rows.length, 'payment')} to ${titled(issuerOf(card)[0])} · which went to your ${name}?`,
      title: rows.length === 1 ? `Did this payment go to your ${name}?` : `Which of these payments went to your ${name}?`,
      sub: rows.length === 1 ? `The bank calls it a ${issuerOf(card).map(titled).join(' ')} card payment.` : `The bank calls each one a ${issuerOf(card).map(titled).join(' ')} card payment. Tick the ones you know.` });
  }
  const own = new Map(); // account number → its open transfers, asked as one question below
  for (const q of lq) {
    if (q.link || !inM(q.t) || grouped.has(q.t.id)) continue;
    const t = q.t, words = (t.head || t.description).toUpperCase(), name = q.group, dir = q.dir;
    const known = q.digits && !lib.ownNot?.[t.id] && !q.numFits && accountList(lib).some(a => a.last4 && q.digits.endsWith(a.last4));
    const match = q.digits ? lib.statements.find(s => q.digits.endsWith(s.accountKey) && s.accountKey !== keyOf(lib)[q.t.statementId]) : null;
    const type = q.kind === 'debt' ? (/LOAN|MORTGAGE/.test(words) ? 'loan' : 'card') : q.digits && !known ? 'own' : 'which';
    const where = `${D.short(t.posted)} · ${dir === 'out' ? 'from' : 'into'} ${acct(t)}`;
    const have = accountList(lib).some(a => !a.imported && a.type === (type === 'loan' ? 'loan' : 'card'));
    const from = acct(t).replace(/ ••\d+$/, '');
    const sure = sureDebt(merchant(t.description)); // the bank's words already say it is a card payment: only the card is open
    const billish = type === 'card' && !sure && !q.fits && /\bBILL\b/.test(words); // "AT&T - BILL PAYMENT": most likely a bill, so ask that
    const issuerName = (w => w.length ? w.map(titled).join(' ') : name)(payeeWords(q.group));
    const title = billish ? `Was this your ${payee(t)} bill?`
      : type === 'card' && q.fits ? `Which ${issuerName} card did you pay?`
      : type === 'card' && sure ? `Was this payment for your ${issuerName} card?`
      : type === 'card' && !sure && !q.fits ? `You paid ${money(t)} to ${name} from ${from}. The bank does not say what kind of payment it was. What was it?`
      : type === 'card' ? (q.fits ? `You paid ${money(t)} to ${name}. Which ${name.split(' ')[0]} card?` : have ? `You paid ${name} ${money(t)} from ${from}. Which card was it?` : `You paid ${money(t)} to ${name} from ${from}. Is ${name} your credit card?`)
      : type === 'loan' ? (have ? `You paid ${name} ${money(t)} from ${from}. Which loan was it?` : `You paid ${money(t)} to ${name} from ${from}. Is ${name} your loan?`)
      : type === 'own' && match ? `${money(t)} ${dir === 'out' ? 'went to' : 'came from'} an account ending ${q.digits.slice(-4)}. Your ${accountLabel(match)} shows no matching ${dir === 'out' ? 'deposit' : 'withdrawal'}. Was it that account?`
      : type === 'own' ? `${money(t)} ${dir === 'out' ? 'went to' : 'came from'} an account ending ${q.digits.slice(-4)}. Is it yours?`
      : dir === 'out' ? `${money(t)} went to ${name}. Where did it go?` : `${money(t)} came from ${name}. Where from?`;
    const ask = type === 'card' ? (have ? 'Which card?' : 'Is it your card?') : type === 'loan' ? (have ? 'Which loan?' : 'Is it your loan?') : type === 'own' ? 'Is it yours?' : 'Where did it go?';
    const kindWord = type === 'card' ? 'card payment' : type === 'loan' ? 'loan payment' : type === 'own' ? 'transfer to check' : 'transfer';
    const short = type === 'own' ? `${money(t)} ${dir === 'out' ? 'to' : 'from'} ••${q.digits.slice(-4)} on ${D.short(t.posted)} · your account or someone else?` : `${name} · ${dir === 'out' ? 'paid' : 'got'} ${money(t)} on ${D.short(t.posted)} ${dir === 'out' ? 'from' : 'into'} ${acct(t)}`;
    if (type === 'own') { const k = q.digits.slice(-4); if (!own.has(k)) own.set(k, { k, digits: q.digits, match, choices: q.numFits, items: [] }); own.get(k).items.push({ t, dir, title, sub: where, short }); continue; }
    qs.push({ id: 'link|' + t.id, type, dir, t, short, ask, kindWord, rows: [t], cents: Math.abs(t.amount), rank: 3, group: q.group, digits: q.digits, fits: q.fits, suggestion: q.suggestion, title,
      sub: billish ? `You paid ${money(t)} from ${from} on ${D.short(t.posted)}.` : type === 'card' && (sure || q.fits) ? `${money(t)} · ${D.short(t.posted)} · from ${acct(t)}` : where, issuerName, sure, billish, payee: payee(t), issuer: payeeWords(q.group), match: match ? importedRef(match.accountKey) : null });
  }
  // One question per account number. One transfer reads as before; several list every date and amount.
  for (const g of own.values()) {
    const items = g.items.sort((a, b) => a.t.posted - b.t.posted), n = items.length, last = items[n - 1];
    const dirs = new Set(items.map(i => i.dir)), verb = dirs.size > 1 ? 'went to or came from' : dirs.has('out') ? 'went to' : 'came from';
    const cents = items.reduce((s, i) => s + Math.abs(i.t.amount), 0);
    const which = g.choices ? `${g.choices.length} of your accounts end in ${g.k}. Which one was it?` : null;
    const title = which ? `${n === 1 ? `${M.dollars(cents)} ${verb}` : `${n} transfers ${verb}`} an account ending ${g.k}. ${which}` : n === 1 ? items[0].title : g.match
      ? `${n} transfers ${verb} an account ending ${g.k}. Your ${accountLabel(g.match)} shows no matching entries. Was it that account?`
      : `${n} transfers ${verb} an account ending ${g.k}. Are they yours?`;
    qs.push({ id: 'own|' + g.k, type: 'own', dir: last.dir, t: last.t, rows: items.map(i => i.t), items: items.map(i => ({ t: i.t, dir: i.dir, acct: acct(i.t) })), cents, rank: n > 1 || g.choices ? -1 : 3, digits: g.digits, // several transfers, or two accounts to choose from: ask it first
      title, sub: n === 1 ? items[0].sub : `${M.dollars(cents)} in all · ${span(items[0].t.posted, last.t.posted)}`, ask: n === 1 ? 'Is it yours?' : 'Are they yours?', kindWord: 'account number to check',
      short: n === 1 ? items[0].short : `${n} transfers ${dirs.size > 1 ? 'to and from' : dirs.has('out') ? 'to' : 'from'} ••${g.k} · ${M.dollars(cents)} · your account or someone else?`,
      match: g.choices ? null : g.match ? importedRef(g.match.accountKey) : null, choices: g.choices || null });
  }
  const skipped = new Set(lib.skipped || []);
  for (const q of qs) q.later = skipped.has(q.id);
  return qs.sort((a, b) => a.later - b.later || a.rank - b.rank || b.cents - a.cents);
}

// ---------- Readable names ----------
const PREFIX = /^(ELECTRONIC WITHDRAWAL|ELECTRONIC DEPOSIT|POINT OF SALE WITHDRAWAL|POS WITHDRAWAL|POS RETURN|ATM WITHDRAWAL|NOW DEPOSIT|IAT DEPOSIT|DESCRIPTIVE DEPOSIT|DEPOSIT|WITHDRAWAL)\s+/i;
const titled = w => w.includes('-') && !/[a-z]/.test(w) ? w.split('-').map(titled).join('-') : /[a-z&]/.test(w) || w.length <= 3 ? w : w[0] + w.slice(1).toLowerCase();
/** Who was paid, in the bank's words: "AT&T - BILL PAYMENT" → "AT&T", "ATT*BILL PAYMENT" → "ATT". */
const payee = t => (t.head || t.description).replace(PREFIX, '').split(/\s+-\s+|\*/)[0].trim().split(/\s+/).map(titled).join(' ');
/** "Point Of Sale Withdrawal GREEN LEAF GROCERY #14" → "Green Leaf Grocery". The bank's words stay on the row. */
function displayName(desc) {
  const tr = /TRANSFER\s+(TO|FROM)\s*:\s*X+(\d+)/i.exec(desc);
  if (tr) return { name: `Transfer ${tr[1].toLowerCase()} ••${tr[2].slice(-4)}`, confident: true };
  const toks = desc.replace(PREFIX, '').split(' - ')[0].split(/\s+/).filter(Boolean);
  const keep = [];
  for (const w of toks) { if (keep.length && /\d/.test(w)) break; keep.push(w); }
  const name = keep.map(titled).join(' ').replace(/[\s,-]+$/, '');
  return /[A-Za-z]{3}/.test(name) ? { name, confident: name.toUpperCase() !== desc.toUpperCase() } : { name: desc, confident: false };
}

/** Everyday merchants that look like bills: monthly repeats, or words such as RENT or BILL PAY. You confirm each one. */
const BILL_WORDS = ['RENT', 'BILL PAY', 'SUBSCRIPTION', 'UTILIT', 'INSURANCE', 'PHONE', 'ELECTRIC', 'INTERNET', 'WATER'];
function likelyBills(lib, list) {
  const c = classifier(lib); list = list.filter(t => !c.card.has(t.statementId)); // shortcut: a bill charged to a card stays a card purchase; ask about it when someone needs it
  const sus = suspectedBills(list, c, lib.notBills), out = new Map();
  for (const t of list) {
    if (kind(c, t) !== 'flexible') continue;
    const m = merchant(t.description);
    if (lib.notBills.includes(m) || TRANSFERISH.test(m) || !(sus[m] || BILL_WORDS.some(w => m.includes(w)))) continue; // "Internet Transfer" is not an internet bill
    if (!out.has(m)) out.set(m, { m, name: displayName(t.head || t.description).name, rows: [] });
    out.get(m).rows.push(t);
  }
  return [...out.values()];
}

// ---------- One calendar month: the home screen ----------
const GROUPS = ['income', 'bills', 'everyday', 'cash', 'fees', 'debt', 'moved', 'sentOut', 'pending', 'cardBuy', 'cardCredit', 'cardPay'];
const GROUP_TITLE = { income: 'Money in', bills: 'Bills', everyday: 'Everyday purchases', cash: 'Cash withdrawals', fees: 'Bank fees', debt: 'Debt payments', moved: 'Moved between your accounts', sentOut: 'Sent to other people or accounts', pending: 'Unclassified', maybeBill: 'Bill or everyday?',
  cardBuy: 'Card purchases', cardCredit: 'Card credits', cardPay: 'Payments to cards' };
function group(c, t) {
  // A card row is never a bank withdrawal or deposit: purchases, credits (refunds, statement credits) and payments stay apart.
  if (c.card?.has(t.statementId)) return t.amount < 0 ? 'cardBuy' : t.cardKind === 'payment' ? 'cardPay' : 'cardCredit';
  if (c.internal.has(t.id)) return 'moved';
  if (c.maybeMoved?.has(t.id) || c.ownOpen?.has(t.id) || c.unsure?.has(t.id)) return 'pending'; // counted nowhere until you answer
  if (t.amount > 0) return 'income';
  if (isFee(t) && kind(c, t) === 'flexible') return 'fees';
  if (isCash(t) && kind(c, t) === 'flexible') return 'cash';
  return { bill: 'bills', flexible: 'everyday', debt: 'debt', transfer: 'sentOut' }[kind(c, t)];
}
const accountKeys = (lib, account) => [...new Set(lib.statements.map(s => s.accountKey))].filter(k => !account || k === account);
const keyOf = lib => { const o = {}; for (const s of lib.statements) o[s.id] = s.accountKey; return o; };
/** "Nov 1 – Nov 10" from day ordinals. */
const span = (a, b) => a === b ? D.short(a) : D.year(a) !== D.year(b) ? `${D.short(a)}, ${D.year(a)} – ${D.short(b)}, ${D.year(b)}` : `${D.short(a)} – ${D.short(b)}`;

/** What the statements cover inside a month, said in words. Accounts that differ are named. */
function monthCoverage(lib, month, account) {
  const m0 = D.monthStart(month), m1 = D.monthEnd(m0);
  const per = accountKeys(lib, account).map(k => {
    const st = lib.statements.filter(s => s.accountKey === k);
    const cov = mergeRanges(st.map(s => [s.periodStart, s.periodEnd]));
    return { key: k, label: accountLabel(st[0]), ranges: cov.map(r => [Math.max(r[0], m0), Math.min(r[1], m1)]).filter(r => r[0] <= r[1]) };
  });
  const words = ranges => {
    if (!ranges.length) return 'No statement covers this month';
    const out = [], first = ranges[0][0], last = ranges[ranges.length - 1][1];
    if (first > m0) out.push(`Coverage begins ${D.short(first)}`);
    for (let i = 1; i < ranges.length; i++) out.push(`Missing ${span(ranges[i - 1][1] + 1, ranges[i][0] - 1)}`);
    if (last < m1) out.push(`Activity through ${D.short(last)}`);
    return out.length ? out.join(' · ') : 'Full month covered';
  };
  per.forEach(a => { a.text = words(a.ranges); });
  const same = per.every(a => JSON.stringify(a.ranges) === JSON.stringify(per[0].ranges));
  const union = mergeRanges(per.flatMap(a => a.ranges));
  return { text: per.length ? (same ? per[0].text : words(union)) : 'No statements yet', same, accounts: per, line: same ? null : coverageLine(lib, per),
    from: union.length ? union[0][0] : null, to: union.length ? union[union.length - 1][1] : null, full: same && per.length > 0 && per[0].text === 'Full month covered' };
}

/**
 * One line for accounts that cover different days: "All 4 accounts through Nov 10 · Chase Freedom ••4321 only Nov 11 – Nov 17".
 * It never says a day is covered by an account that does not cover it.
 */
function coverageLine(lib, per) {
  const one = per.filter(a => a.ranges.length === 1), seen = per.filter(a => a.ranges.length);
  if (one.length === per.length && per.every(a => a.ranges[0][0] === per[0].ranges[0][0])) {
    const common = Math.min(...per.map(a => a.ranges[0][1])), later = per.filter(a => a.ranges[0][1] > common);
    return [`All ${per.length} accounts ${per[0].ranges[0][0] === common ? 'on' : 'through'} ${D.short(common)}`,
      ...later.map(a => `${a.label} ${later.length === 1 ? 'only ' : ''}${span(common + 1, a.ranges[0][1])}`)].join(' · ');
  }
  // Different starts: name each set of accounts that share the same days.
  const by = new Map();
  for (const a of seen) { const k = JSON.stringify(a.ranges); if (!by.has(k)) by.set(k, []); by.get(k).push(a); }
  const bankOf = k => lib.statements.find(s => s.accountKey === k)?.bank;
  return [...by.values()].sort((x, y) => y.length - x.length).map(g => {
    const who = g.length === 1 ? g[0].label : (b => b && g.every(a => bankOf(a.key) === b) ? `${b}, ${g.length} accounts` : `${g.length} accounts`)(bankOf(g[0].key));
    return `${who} ${g[0].ranges.map(r => span(r[0], r[1])).join(' and ')}`;
  }).join(' · ');
}

// ---------- Cash minus card debt: from statement balances only, each with its date ----------
/** An account's balance at the end of day d, from a statement that covers d (its opening counts for the day before it starts). Null when none does. */
function balanceAt(lib, key, d) {
  const st = lib.statements.filter(s => s.accountKey === key && s.periodStart - 1 <= d && d <= s.periodEnd).sort((a, b) => b.periodStart - a.periodStart)[0];
  return st ? st.opening + txns(lib, st).filter(t => t.posted <= d).reduce((n, t) => n + t.amount, 0) : null;
}
const isCardKey = (lib, key) => lib.statements.some(s => s.accountKey === key && s.accountType === 'card');
/**
 * Where you stand. month null: each account's latest statement balance. month set: its balance at the start of the month and
 * on the last day a statement covers in that month. An account with no balance at both ends of the month is left out and named.
 * A card balance is owed money: it counts against cash. Nothing is guessed for a day no statement covers.
 */
function standing(lib, month = null) {
  const keys = [...new Set(lib.statements.map(s => s.accountKey))], label = k => accountLabel(lib.statements.find(s => s.accountKey === k));
  const sum = (list, f) => list.reduce((n, a) => n + f(a), 0);
  if (month == null) {
    const accounts = keys.map(k => { const st = lib.statements.filter(s => s.accountKey === k).sort((a, b) => b.periodEnd - a.periodEnd)[0];
      return { key: k, label: label(k), card: st.accountType === 'card', cents: st.closing, date: st.periodEnd }; });
    const cash = sum(accounts.filter(a => !a.card), a => a.cents), owed = -sum(accounts.filter(a => a.card), a => a.cents);
    const newest = Math.max(...accounts.map(a => a.date)), from = Math.min(...accounts.map(a => a.date));
    return { cash, owed, net: cash - owed, from, to: newest, accounts, stale: accounts.filter(a => newest - a.date > 30) };
  }
  const m0 = D.monthStart(month), m1 = D.monthEnd(m0), lastCovered = k => Math.max(...lib.statements.filter(s => s.accountKey === k && s.periodStart <= m1 && s.periodEnd >= m0 - 1).map(s => Math.min(s.periodEnd, m1)), -Infinity);
  const accounts = [], left = [];
  for (const k of keys) {
    const end = lastCovered(k), a = balanceAt(lib, k, m0 - 1), b = end >= m0 ? balanceAt(lib, k, end) : null;
    if (a == null || b == null) { const last = lib.statements.filter(s => s.accountKey === k).sort((x, y) => y.periodEnd - x.periodEnd)[0]; left.push({ key: k, label: label(k), card: isCardKey(lib, k), name: last.bank === 'Chase' || isCardKey(lib, k) ? last.bank : label(k), lastDate: last.periodEnd, lastCents: last.closing }); continue; }
    accounts.push({ key: k, label: label(k), card: isCardKey(lib, k), start: a, end: b, endDate: end, change: b - a });
  }
  if (!accounts.length) return { month: m0, empty: true, left };
  const start = sum(accounts, a => a.start), end = sum(accounts, a => a.end);
  // The dates each group of balances runs through, said once: "Bank balances through Nov 30 · Chase through Nov 17".
  const bankEnd = Math.max(...accounts.filter(a => !a.card).map(a => a.endDate), -Infinity), cardEnds = accounts.filter(a => a.card);
  const parts = [...(bankEnd > -Infinity ? [`Bank balances through ${D.short(bankEnd)}`] : []), ...cardEnds.map(a => `${lib.statements.find(s => s.accountKey === a.key).bank} through ${D.short(a.endDate)}`)];
  const same = new Set(accounts.map(a => a.endDate)).size === 1;
  return { month: m0, accounts, left, start, end, change: end - start, startDate: m0, endDate: Math.max(...accounts.map(a => a.endDate)), same,
    withCards: cardEnds.length > 0, dates: parts.join(' · ') };
}

/** A statement counts as checked when it balances and no row is unclear, or when you marked it. */
const isChecked = (lib, s) => s.reviewed || (difference(lib, s) === 0 && !txns(lib, s).some(t => t.needsReview));

/** Status of one imported account statement, so an empty account is never mistaken for a misread one. */
function accountStatus(lib, s) {
  const diff = difference(lib, s), flagged = txns(lib, s).filter(t => t.needsReview).length;
  if (!s.rows.length) return s.opening === s.closing
    ? { ok: true, word: 'No activity', detail: `No rows, and the balance stayed ${M.dollars(s.closing)}.`, diff }
    : { ok: false, word: 'Possible reading problem', detail: `The balance changed by ${M.signed(s.closing - s.opening)} but I read no rows.`, diff };
  if (flagged) return { ok: false, word: `${flagged} ${flagged === 1 ? 'row needs' : 'rows need'} review`, detail: diff ? `Off by ${M.dollars(diff)}.` : 'Balances, but a row is unclear.', diff };
  if (diff) return { ok: false, word: `Off by ${M.dollars(diff)}`, detail: 'The rows do not add up to the closing balance.', diff };
  return { ok: true, word: 'Balances', detail: `Opening ${M.dollars(s.opening)} + ${s.rows.length} rows = closing ${M.dollars(s.closing)}.`, diff };
}

/** One imported file (all its accounts): what to say right after import. */
function importSummary(lib, statements) {
  const start = Math.min(...statements.map(s => s.periodStart)), end = Math.max(...statements.map(s => s.periodEnd));
  return { institution: statements[0].bank, start, end, latestMonth: D.monthStart(end),
    rows: statements.reduce((n, s) => n + s.rows.length, 0),
    accounts: statements.map(s => ({ id: s.id, key: s.accountKey, label: accountLabel(s), rows: s.rows.length, reviewed: s.reviewed, status: accountStatus(lib, s) })) };
}

/** Months that have any statement day, oldest first. */
function monthsCovered(lib) {
  const out = new Set();
  for (const s of lib.statements) for (let m = D.monthStart(s.periodStart); m <= s.periodEnd; m = D.monthEnd(m) + 1) out.add(m);
  return [...out].sort((a, b) => a - b);
}
const latestMonth = lib => { const m = monthsCovered(lib); return m.length ? m[m.length - 1] : null; };

/**
 * Where the money went in one calendar month, counted by posted date. `account` is an account key or null for all.
 * Moves between your own accounts are kept apart; with all accounts their two sides net to zero.
 */
function monthOverview(lib, month, account = null) {
  const c = classifier(lib), ko = keyOf(lib), m0 = D.monthStart(month), m1 = D.monthEnd(m0);
  const rows = allTxns(lib).filter(t => t.posted >= m0 && t.posted <= m1 && (!account || ko[t.statementId] === account));
  const groups = Object.fromEntries(GROUPS.map(g => [g, { cents: 0, rows: [] }]));
  for (const t of rows) { const g = groups[group(c, t)]; g.rows.push(t); g.cents += Math.abs(t.amount); }
  // A payment that looks like a bill waits on its own row until you answer, so Everyday shows only what is certain.
  const maybe = new Set(likelyBills(lib, rows).flatMap(b => b.rows.map(t => t.id)));
  groups.maybeBill = { cents: 0, rows: groups.everyday.rows.filter(t => maybe.has(t.id)) };
  groups.maybeBill.cents = groups.maybeBill.rows.reduce((n, t) => n - t.amount, 0);
  groups.everyday.rows = groups.everyday.rows.filter(t => !maybe.has(t.id));
  groups.everyday.cents -= groups.maybeBill.cents;
  const moved = groups.moved.rows;
  // A possible own transfer has two sides; an unknown account number has one. Count the money once.
  const pendingCents = groups.pending.rows.reduce((n, t) => n + Math.abs(t.amount) / (c.maybeMoved.has(t.id) ? 2 : 1), 0);
  const income = groups.income.rows, pay = income.filter(t => kind(c, t) === 'paycheck');
  const pending = lib.statements.filter(s => (!account || s.accountKey === account) && s.periodStart <= m1 && s.periodEnd >= m0 && !isChecked(lib, s));
  // Money in and Money out count every deposit and withdrawal except moves between your accounts,
  // so an answer only moves an amount between lines: the totals stay what the bank shows.
  // Waiting rows split by what is missing: what a payment was for (it left your accounts), or where money went or came from.
  const pick = f => { const r = groups.pending.rows.filter(f); return { cents: r.reduce((n, t) => n + Math.abs(t.amount), 0), rows: r }; };
  groups.unsorted = pick(t => t.amount < 0 && c.unsure.has(t.id));
  groups.unknownOut = pick(t => t.amount < 0 && !c.unsure.has(t.id));
  groups.unknownIn = pick(t => t.amount > 0);
  // Spent counts card purchases too; the payment that later pays the card is a move, so nothing counts twice.
  const bankSpent = groups.bills.cents + groups.everyday.cents + groups.cash.cents + groups.fees.cents + groups.debt.cents + groups.maybeBill.cents;
  const spent = bankSpent + groups.cardBuy.cents;
  const paidOut = bankSpent + groups.sentOut.cents + groups.unsorted.cents;
  const movedOutCents = -groups.moved.rows.filter(t => t.amount < 0).reduce((n, t) => n + t.amount, 0);
  // Withdrawn is every withdrawal on the bank statements: an answer moves money between its parts, never changes it.
  // Card purchases are not withdrawals: buying on credit takes nothing out of a bank account until the card is paid.
  return { month: m0, account, rows, groups, pendingCents, coverage: monthCoverage(lib, m0, account), paidOut,
    withdrawn: paidOut + movedOutCents + groups.unknownOut.cents, received: groups.income.cents + groups.unknownIn.cents,
    paychecks: { cents: pay.reduce((n, t) => n + t.amount, 0), rows: pay },
    movedOut: -moved.filter(t => t.amount < 0).reduce((n, t) => n + t.amount, 0), movedIn: moved.filter(t => t.amount > 0).reduce((n, t) => n + t.amount, 0),
    spent, pending: pending.map(s => ({ id: s.id, label: accountLabel(s), status: accountStatus(lib, s) })), c, keyOf: ko };
}

/**
 * Compare spending: the same days of two months, on the accounts that cover those days in both.
 * An account that does not cover them is left out and named. Missing days are never counted as $0.
 * Spending = bills + everyday + card purchases + bank fees + debt payments. Moves, card repayments,
 * credits and withdrawals waiting for an answer are shown apart, so nothing is counted twice.
 */
const SPEND_LINES = [['everyday', 'Everyday purchases'], ['bills', 'Bills'], ['cash', 'Cash withdrawals'], ['cardBuy', 'Card purchases'], ['fees', 'Bank fees'], ['debt', 'Debt payments']];
const OTHER_LINES = [['waiting', 'Waiting for your answer'], ['cardRepay', 'Paid to my cards'], ['sentOut', 'Sent to other people'], ['moved', 'Moved between my accounts'], ['cardCredit', 'Card credits and refunds']];
function compareSpending(lib, month, account = null, prevMonth = null) {
  const m0 = D.monthStart(month), p0 = prevMonth == null ? D.monthStart(m0 - 1) : D.monthStart(prevMonth);
  const lenM = D.monthEnd(m0) - m0 + 1, lenP = D.monthEnd(p0) - p0 + 1;
  const cur = monthCoverage(lib, m0, account).accounts, prev = monthCoverage(lib, p0, account).accounts;
  const dom = (r, base) => [r[0] - base + 1, r[1] - base + 1];
  const nameOf = k => { const st = lib.statements.find(s => s.accountKey === k), same = new Set(lib.statements.filter(s => s.bank === st.bank).map(s => s.accountKey));
    return same.size === 1 ? st.bank : accountLabel(st); };
  // Each account: the days of the month it covers in both months (first covered stretch; shortcut: a gap inside a month ends it there).
  const per = cur.map(a => { const b = prev.find(x => x.key === a.key);
    const c = a.ranges[0] && dom(a.ranges[0], m0), q = b?.ranges[0] && dom(b.ranges[0], p0);
    const i = c && q ? [Math.max(c[0], q[0]), Math.min(c[1], q[1], lenP, lenM)] : null;
    return { key: a.key, label: a.label, cur: c, prev: q, both: i && i[0] <= i[1] ? i : null }; });
  let inc = per.filter(a => a.both);
  const meet = l => l.length ? [Math.max(...l.map(a => a.both[0])), Math.min(...l.map(a => a.both[1]))] : null;
  let w = meet(inc);
  while (inc.length && w[0] > w[1]) { inc = inc.slice().sort((a, b) => (a.both[1] - a.both[0]) - (b.both[1] - b.both[0])).slice(1); w = meet(inc); }
  const curSpan = w && [m0 + w[0] - 1, m0 + w[1] - 1], prevSpan = w && [p0 + w[0] - 1, p0 + w[1] - 1];
  // Why an account is left out: the days in the compared span it has no statement for.
  const missing = a => {
    const st = lib.statements.filter(s => s.accountKey === a.key), cov = mergeRanges(st.map(s => [s.periodStart, s.periodEnd]));
    const want = curSpan ? [prevSpan, curSpan] : a.cur ? [[p0 + a.cur[0] - 1, Math.min(p0 + a.cur[1] - 1, D.monthEnd(p0))], [m0 + a.cur[0] - 1, m0 + a.cur[1] - 1]] : [[p0, D.monthEnd(p0)], [m0, D.monthEnd(m0)]];
    return want.flatMap(r => gaps(r[0], r[1], cov));
  };
  const out = per.filter(a => !inc.includes(a)).map(a => ({ key: a.key, name: nameOf(a.key), gaps: missing(a) }));
  const outWords = out.map(a => `${a.name} has no statement covering ${a.gaps.map(g => span(g[0], g[1])).join(' and ')}.`);
  if (!inc.length) {
    const a = out[0];
    const g = a?.gaps.map(x => span(x[0], x[1])).join(' and ');
    const have = per.find(x => x.key === a?.key)?.cur, mon = MONTH[parts(p0).m - 1];
    const curName = MONTH[parts(m0).m - 1];
    const text = a && !have ? `${a.name} has no statement for ${curName} yet. Add the ${a.name} statement that covers ${curName} to compare it with ${mon}.`
      : a && a.gaps.length ? `${a.name} has no statement covering ${g}, so I can't compare ${span(m0 + have[0] - 1, m0 + have[1] - 1)} with the same days of ${mon}. Add the ${a.name} statement that covers ${g} to complete the comparison.` : 'No statement covers these months.';
    return { ok: false, month: m0, prevMonth: p0, text, excluded: out };
  }
  const banks = [...new Set(inc.map(a => lib.statements.find(s => s.accountKey === a.key).bank))];
  const who = inc.length === 1 ? inc[0].label : banks.length === 1 ? `${inc.length} ${banks[0].replace(/ (FCU|Federal Credit Union)$/, '')} accounts` : `${inc.length} accounts`;
  const keys = new Set(inc.map(a => a.key)), c = classifier(lib), ko = keyOf(lib);
  const inSpan = (t, r) => t.posted >= r[0] && t.posted <= r[1] && keys.has(ko[t.statementId]);
  const all = allTxns(lib), A = all.filter(t => inSpan(t, prevSpan)), B = all.filter(t => inSpan(t, curSpan));
  // With one account chosen, a move to another of your accounts still left it; with all, its other side is in here too.
  // A payment to one of your cards is not spending: the card's own purchases are. It gets its own excluded line.
  const ms = moveStatus(lib), cardSt = new Set(lib.statements.filter(x => x.accountType === 'card').map(x => x.id));
  const toCard = t => (ms[t.id]?.other && cardSt.has(ms[t.id].other.statementId)) || accountList(lib).some(a => a.type === 'card' && a.ref === (ms[t.id]?.to));
  const lineOf = t => { const g = group(c, t); return g === 'pending' ? (t.amount < 0 ? 'waiting' : null) : g === 'moved' ? (t.amount < 0 ? (toCard(t) ? 'cardRepay' : 'moved') : null) : g; };
  // "Chase card payment", not the bank's "Chase Credit CRD".
  const isCardPay = t => t.amount < 0 && sureDebt(merchant(t.description)) && !/LOAN|MORTGAGE/.test((t.head || t.description).toUpperCase());
  const nameOf2 = t => isCardPay(t) && payeeWords(displayName(t.head || t.description).name).length ? `${titled(payeeWords(displayName(t.head || t.description).name)[0])} card payment` : displayName(t.head || t.description).name;
  const sum = rows => rows.reduce((n, t) => n + Math.abs(t.amount), 0);
  const lines = [...SPEND_LINES, ...OTHER_LINES].map(([k, title]) => {
    const ra = A.filter(t => lineOf(t) === k), rb = B.filter(t => lineOf(t) === k), a = sum(ra), b = sum(rb);
    const by = new Map();
    for (const [rows, side] of [[ra, 'a'], [rb, 'b']]) for (const t of rows) { const n = nameOf2(t); if (!by.has(n)) by.set(n, { name: n, a: 0, b: 0, rows: [] }); const e = by.get(n); e[side] += Math.abs(t.amount); e.rows.push(t); }
    const merchants = [...by.values()].map(e => ({ ...e, diff: e.b - e.a, rows: e.rows.sort((x, y) => x.posted - y.posted) })).sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff) || (x.name < y.name ? -1 : 1));
    return { k, title, spend: SPEND_LINES.some(l => l[0] === k), a, b, diff: b - a, rowsA: ra, rowsB: rb, merchants };
  }).filter(l => l.a || l.b);
  const spend = lines.filter(l => l.spend), spentA = spend.reduce((n, l) => n + l.a, 0), spentB = spend.reduce((n, l) => n + l.b, 0);
  const lead = spend.slice().sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff))[0] || null;
  const waiting = lines.find(l => l.k === 'waiting');
  const d = spentB - spentA, sp = r => span(r[0], r[1]);
  const curName = MONTH[parts(m0).m - 1], prevName = MONTH[parts(p0).m - 1];
  const when = w[0] === 1 ? `in the first ${w[1]} days of ${curName}` : `on ${sp(curSpan)} than on ${sp(prevSpan)}`;
  const headline = d === 0 ? `Spending was the same ${w[0] === 1 ? `in the first ${w[1]} days of ${curName} and ${prevName}` : `on ${sp(curSpan)} and ${sp(prevSpan)}`}: ${M.dollars(spentB)}.`
    : `Spending was ${M.dollars(Math.abs(d))} ${d > 0 ? 'higher' : 'lower'} ${when}.`;
  // The cause names the entries, so a payment that did not repeat is not read as a bill that went away.
  const NOUN = { cash: 'cash withdrawal', everyday: 'purchase', cardBuy: 'card purchase', fees: 'fee', bills: 'payment', debt: 'payment' };
  const top = lead && lead.diff ? lead.merchants[0] : null, onDays = rows => rows.map(t => `${M.dollars(-t.amount)} on ${D.short(t.posted)}`).join(', ');
  let cause = null, evidence = null;
  if (top) {
    const ra = top.rows.filter(t => t.posted <= prevSpan[1]), rb = top.rows.filter(t => t.posted >= curSpan[0]), noun = NOUN[lead.k] || 'payment';
    const named = /card payment$/.test(top.name), one = r => named ? `A ${M.dollars(-r.amount)} ${top.name} posted on ${D.short(r.posted)}.` : `A ${M.dollars(-r.amount)} ${top.name} ${noun} posted on ${D.short(r.posted)}.`;
    const rest = lead.diff - top.diff, part = rest ? ` Everything else in ${lead.title.toLowerCase()} ${rest > 0 ? 'rose' : 'fell'} by ${M.dollars(Math.abs(rest))}.` : '';
    cause = ra.length === 1 && !rb.length ? `${one(ra[0])} No ${named ? top.name : `matching ${noun}`} appears ${sp(curSpan)}.${part}`
      : rb.length === 1 && !ra.length ? `${one(rb[0])} None appears ${sp(prevSpan)}.${part}`
      : ra.length <= 3 && rb.length <= 3 ? `${lead.k === 'cash' ? `ATM cash at ${top.name}` : top.name}: ${ra.length ? onDays(ra) : 'nothing'} in ${prevName}, ${rb.length ? onDays(rb) : 'nothing'} in ${curName}.${part}`
      : `${lead.title} ${lead.diff > 0 ? 'rose' : 'fell'} by ${M.dollars(Math.abs(lead.diff))}, most of it ${top.name}.`;
    evidence = [...ra, ...rb].sort((x, y) => x.amount - y.amount)[0];
  }
  const notes = [], debtCard = [...A, ...B].filter(t => lineOf(t) === 'debt' && isCardPay(t)), repay = lines.find(l => l.k === 'cardRepay');
  if (debtCard.length) notes.push(`Card payments count as spending under Debt payments, because the card's statement is not added. With it, the payment is no longer spending, and the card's purchases count only for days its statement covers.`);
  if (repay) {
    const t = [...repay.rowsA, ...repay.rowsB][0], card = ms[t.id]?.other ? lib.statements.find(x => x.id === ms[t.id].other.statementId) : null;
    const label = card ? accountLabel(card) : accountName(lib, ms[t.id]?.to), inside = card && keys.has(card.accountKey);
    notes.push(`${M.dollars(repay.a + repay.b)} paid to your ${label} is not counted as spending. It paid for purchases on the card. ${inside ? 'Those purchases count under Card purchases.' : `${card ? card.bank : 'That card'} is left out of this comparison, so those purchases are not counted either.`}`);
  }
  const waitA = waiting?.a || 0, waitB = waiting?.b || 0;
  const wait = !waiting ? null : waitA && waitB ? `${prevName} has ${M.dollars(waitA)} and ${curName} has ${M.dollars(waitB)} to review. Your comparison may change.`
    : `${waitA ? prevName : curName} still has ${M.dollars(waitA || waitB)} to review. Your comparison may change.`;
  const waitMonth = !waiting ? null : waitA && waitB ? null : waitA ? p0 : m0;
  lines.sort((x, y) => (y.spend - x.spend) || Math.abs(y.diff) - Math.abs(x.diff));
  return { ok: true, month: m0, prevMonth: p0, curSpan, prevSpan, days: w[1] - w[0] + 1, included: inc.map(a => a.key), excluded: out,
    text: `Comparing ${who}.${outWords.length ? ' ' + outWords.join(' ') : ''}`, lines, spentA, spentB, diff: d, lead, headline, cause, evidence, wait, waitMonth, note: notes.join(' ') || null, cardPayCounted: debtCard.length > 0,
    withdrawnA: A.filter(t => t.amount < 0 && !c.card.has(t.statementId)).reduce((n, t) => n - t.amount, 0), withdrawnB: B.filter(t => t.amount < 0 && !c.card.has(t.statementId)).reduce((n, t) => n - t.amount, 0) };
}

/** One sentence about the month, from the data only. Compares the same days of the month before when both are covered. */
function monthObservation(lib, ov) {
  const { coverage: cov, month: m0 } = ov, spendKeys = ['bills', 'everyday', 'cash', 'fees', 'debt', 'cardBuy'];
  if (cov.from == null) return { text: 'No statement covers this month yet.', rows: [] };
  if (!ov.spent) return { text: `No spending posted ${span(cov.from, cov.to)}.`, rows: [] };
  // Never claim "took the most" while a bill answer could change which group is largest.
  const maybe = ov.groups.maybeBill.cents;
  if (maybe) {
    const base = spendKeys.map(k => [k, ov.groups[k].cents]);
    const now = base.map(([k, v]) => [k, v + (k === 'everyday' ? maybe : 0)]), after = base.map(([k, v]) => [k, v + (k === 'bills' ? maybe : 0)]);
    const top = l => l.slice().sort((a, b) => b[1] - a[1])[0][0];
    const b = likelyBills(lib, ov.rows).sort((x, y) => y.rows.reduce((n, t) => n - t.amount, 0) - x.rows.reduce((n, t) => n - t.amount, 0))[0];
    if (top(now) !== top(after)) {
      const share = Math.round(maybe * 100 / ov.spent);
      return { text: `${b.name}, ${M.dollars(maybe)}, is ${share}% of the ${M.dollars(ov.spent)} you spent from ${D.short(cov.from)} to ${D.short(cov.to)}.`, rows: ov.groups.maybeBill.rows, waiting: true };
    }
    const n = likelyBills(lib, ov.rows).length, k = top(now);
    return { text: `${GROUP_TITLE[k]} took the most from ${D.short(cov.from)} to ${D.short(cov.to)}. Answer the ${n === 1 ? 'bill question' : n + ' bill questions'} above and I will give you the exact share.`, rows: [...ov.groups[k].rows, ...(k === 'everyday' ? ov.groups.maybeBill.rows : [])] };
  }
  const dA = D.parts(cov.from).d, dB = D.parts(cov.to).d, p0 = D.monthStart(m0 - 1);
  const pFrom = p0 + dA - 1, pTo = Math.min(p0 + dB - 1, D.monthEnd(p0));
  const prevCov = monthCoverage(lib, p0, ov.account);
  const covered = prevCov.accounts.length && prevCov.accounts.every(a => a.ranges.some(r => r[0] <= pFrom && r[1] >= pTo));
  if (covered) {
    const prev = monthOverview(lib, p0, ov.account), inWin = t => t.posted >= pFrom && t.posted <= pTo;
    const before = Object.fromEntries(spendKeys.map(k => [k, prev.groups[k].rows.filter(inWin)]));
    const sum = l => l.reduce((n, t) => n + Math.abs(t.amount), 0);
    const k = spendKeys.map(k => ({ k, d: ov.groups[k].cents - sum(before[k]) })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0];
    if (k.d) {
      const name = GROUP_TITLE[k.k].toLowerCase(), by = {};
      for (const t of ov.groups[k.k].rows) by[displayName(t.head || t.description).name] = (by[displayName(t.head || t.description).name] || 0) + Math.abs(t.amount);
      for (const t of before[k.k]) by[displayName(t.head || t.description).name] = (by[displayName(t.head || t.description).name] || 0) - Math.abs(t.amount);
      const top = Object.entries(by).sort((a, b) => (k.d > 0 ? b[1] - a[1] : a[1] - b[1]))[0];
      return { text: `${name[0].toUpperCase() + name.slice(1)} were ${M.dollars(Math.abs(k.d))} ${k.d > 0 ? 'higher' : 'lower'} than ${span(pFrom, pTo)}${top && top[1] ? `, mostly ${top[0]}` : ''}.`,
        rows: [...ov.groups[k.k].rows, ...before[k.k]].sort((a, b) => b.posted - a.posted), compared: [pFrom, pTo] };
    }
  }
  const top = spendKeys.map(k => ({ k, ...ov.groups[k] })).sort((a, b) => b.cents - a.cents)[0];
  const big = [...top.rows].sort((a, b) => a.amount - b.amount)[0];
  const share = Math.round(top.cents * 100 / ov.spent);
  const when = cov.from === cov.to ? `on ${D.short(cov.from)}` : `from ${D.short(cov.from)} to ${D.short(cov.to)}`;
  return { text: `${GROUP_TITLE[top.k]} took the most ${when}: ${M.dollars(top.cents)} of ${M.dollars(ov.spent)} spent (${share}%). The largest was ${displayName(big.head || big.description).name}, ${M.dollars(-big.amount)} on ${D.short(big.posted)}.`, rows: top.rows };
}

/**
 * Each paycheck period that touches the month, with only its days inside the month counted.
 * A period that began last month is included. Spending is bills + everyday + debt, on the same scale for all.
 */
function monthPaychecks(lib, ov) {
  const cycles = buildCycles(lib.paydays, coverage(lib)), m0 = ov.month, m1 = D.monthEnd(m0), c = ov.c;
  const ko = ov.keyOf, inAcct = t => !ov.account || ko[t.statementId] === ov.account;
  const all = allTxns(lib).filter(inAcct);
  return cycles.map((cy, index) => ({ cy, index })).filter(({ cy }) => cy.start <= m1 && (cy.end ?? cy.seenThrough) >= m0).map(({ cy, index }) => {
    const from = Math.max(cy.start, m0), to = Math.min(cy.end ?? cy.seenThrough, m1);
    const rows = all.filter(t => t.posted >= from && t.posted <= to);
    const by = { bills: 0, everyday: 0, cash: 0, fees: 0, debt: 0, cardBuy: 0 };
    for (const t of rows) { const g = group(c, t); if (g in by) by[g] += -t.amount; }
    const bill = rows.filter(t => group(c, t) === 'bills').sort((a, b) => a.amount - b.amount)[0] || null;
    const notes = [];
    if (cy.start < m0) notes.push(`Paid ${D.short(cy.start)}`);
    if ((cy.end ?? cy.seenThrough) > m1) notes.push(cy.end ? `Continues to ${D.short(cy.end)}` : `Continues into ${MONTH[D.parts(m1 + 1).m - 1]}`);
    if (cy.isOpen) notes.push('It runs until your next payday');
    return { index, cycle: cy, from, to, rows, by, spent: by.bills + by.everyday + by.cash + by.fees + by.debt + by.cardBuy, biggestBill: bill, partial: notes.length > 0, notes };
  });
}

// ---------- Export: a backup file other tools can read ----------
const EXPORT_FORMAT = 'moneychecker.export', EXPORT_VERSION = 1;
const fileName = name => (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'profile') + '.moneychecker.json';

/** Only statements that balance with no unclear row (or that you marked) go in. */
function exportFile(lib, profileName, todayIso) {
  const ok = lib.statements.filter(s => s.accountType !== 'card' && isChecked(lib, s) && difference(lib, s) === 0); // shortcut: the export format has no card accounts yet
  const c = classifier(lib);
  const accounts = [];
  for (const s of ok) if (!accounts.some(a => a.last4 === s.accountKey)) accounts.push({ name: s.accountName, last4: s.accountKey, type: 'checking' });
  const acctOf = {}; for (const s of ok) acctOf[s.id] = s.accountKey;
  return {
    format: EXPORT_FORMAT, version: EXPORT_VERSION,
    profile: { name: profileName },
    exportedOn: todayIso,
    accounts,
    statements: ok.map(s => ({ account: s.accountKey, periodStart: D.iso(s.periodStart), periodEnd: D.iso(s.periodEnd), openingCents: s.opening, closingCents: s.closing, rowCount: s.rows.length })),
    payrollSource: lib.payrollSource || null,
    paydays: [...new Set(lib.paydays)].sort((a, b) => a - b).map(D.iso),
    bills: [...lib.billMerchants].sort(),
    transactions: allTxns(lib, ok).map(t => {
      const k = kind(c, t);
      return { id: t.id, account: acctOf[t.statementId], posted: D.iso(t.posted), description: t.description, amountCents: t.amount, kind: k, category: k === 'flexible' ? category(t) : null, edited: t.edited };
    }),
  };
}

/** Problems with an export file, in plain words. Empty means the file is valid. A program that reads it should run the same checks. */
function validateExport(f) {
  const p = [], isIso = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v), str = v => typeof v === 'string' && v.length > 0;
  if (!f || typeof f !== 'object') return ['The file is not a JSON object.'];
  if (f.format !== EXPORT_FORMAT) p.push(`format must be "${EXPORT_FORMAT}".`);
  if (f.version !== EXPORT_VERSION) p.push(`version must be ${EXPORT_VERSION}.`);
  if (!str(f.profile?.name)) p.push('profile.name is missing.');
  if (!isIso(f.exportedOn)) p.push('exportedOn must be a YYYY-MM-DD date.');
  for (const k of ['accounts', 'statements', 'paydays', 'bills', 'transactions']) if (!Array.isArray(f[k])) p.push(`${k} must be a list.`);
  if (p.length) return p;
  if (!(f.payrollSource === null || str(f.payrollSource))) p.push('payrollSource must be text or null.');
  f.accounts.forEach((a, i) => { if (!str(a.name) || !/^\d{3,4}$/.test(a.last4) || a.type !== 'checking') p.push(`accounts[${i}] is not complete.`); });
  const last4 = new Set(f.accounts.map(a => a.last4));
  f.statements.forEach((s, i) => {
    if (!last4.has(s.account) || !isIso(s.periodStart) || !isIso(s.periodEnd) || !Number.isInteger(s.openingCents) || !Number.isInteger(s.closingCents) || !Number.isInteger(s.rowCount)) p.push(`statements[${i}] is not complete.`);
  });
  f.paydays.forEach((d, i) => { if (!isIso(d)) p.push(`paydays[${i}] is not a date.`); });
  f.bills.forEach((b, i) => { if (!str(b)) p.push(`bills[${i}] is empty.`); });
  const ids = new Set();
  f.transactions.forEach((t, i) => {
    const ok = str(t.id) && last4.has(t.account) && isIso(t.posted) && str(t.description) && Number.isInteger(t.amountCents)
      && KINDS.includes(t.kind) && (t.kind === 'flexible' ? str(t.category) : t.category === null) && typeof t.edited === 'boolean';
    if (!ok) p.push(`transactions[${i}] is not complete.`);
    if (ids.has(t.id)) p.push(`transactions[${i}] repeats id ${t.id}.`);
    ids.add(t.id);
  });
  return p;
}

// ---------- Find any row: by name, by the bank's own words, or by amount. Finding never depends on how a row is sorted. ----------
/** "$30.58", "30.58" and "30" find a $30.58 row; "klemm" finds "ZQX*KLEMM 8841". Every word must match. */
const MONTHS3 = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_WORD = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)';
/** The words of a search, as the engine and the highlight both read them. "nov 20" stays one word; a sign before an amount is dropped. */
function searchWords(q) {
  return String(q || '').toLowerCase().replace(/\$/g, ' ').replace(/(\d),(\d)/g, '$1$2')
    .replace(new RegExp(`(?<![a-z])${MONTH_WORD}\\.?\\s+(\\d{1,2})(?![\\d/])`, 'g'), (m, mo, d) => `${mo.slice(0, 3)}_${+d}`)
    .replace(new RegExp(`(?<![\\d.])(\\d{1,2})\\s+${MONTH_WORD}(?![a-z])`, 'g'), (m, d, mo) => `${mo.slice(0, 3)}_${+d}`)
    .replace(/(?<![\d/.-])(\d{2})-(\d{2})(?![\d-])/g, '$1/$2')
    .replace(new RegExp(`(?<![a-z_])${MONTH_WORD}(?![a-z_])`, 'g'), mo => `month_${mo.slice(0, 3)}`)
    .split(/\s+/).map(w => w.replace(/^[-−+]+(?=\d)/, '').replace(/,$/, '')).filter(Boolean);
}
/** Does one search word name this row's date? "nov_20", "11/20", "11/20/26", "11/20/2026", "2026-11-20". */
function dateHit(t, w) {
  if (w.startsWith('month_')) return MONTHS3[+D.iso(t.posted).slice(5, 7) - 1] === w.slice(6);
  const p = D.iso(t.posted), y = p.slice(0, 4), m = +p.slice(5, 7), d = +p.slice(8);
  return [`${MONTHS3[m - 1]}_${d}`, p, `${m}/${d}`, `${p.slice(5, 7)}/${p.slice(8)}`, `${m}/${d}/${y}`, `${m}/${d}/${y.slice(2)}`, `${p.slice(5, 7)}/${p.slice(8)}/${y}`, `${p.slice(5, 7)}/${p.slice(8)}/${y.slice(2)}`].includes(w);
}
/** Does one search word match this row's amount? "30.58" and "30.5" by start, "30" by whole dollars. */
function amountHit(t, w) {
  const amt = (Math.abs(t.amount) / 100).toFixed(2);
  return /^\d+\.\d{0,2}$/.test(w) ? amt.startsWith(w) : /^\d+$/.test(w) && amt.split('.')[0] === w;
}
function findTxns(lib, { q = '', from = null, to = null, account = null } = {}) {
  // "−30.58", "-$30.58" and "+22.80" are typed the way the list prints them: the sign is dropped before the amount test.
  const ko = keyOf(lib), words = searchWords(q);
  // A word with "_" or "/" that names no date is still tried as text: "24/7 fitness", "ach_debit".
  const hit = (t, w) => amountHit(t, w) || dateHit(t, w) || (/^20\d\d$/.test(w) && D.year(t.posted) === +w) || (displayName(t.head || t.description).name + ' ' + t.description).toLowerCase().includes(w.replace(/^([a-z]{3})_(\d)/, '$1 $2'));
  return allTxns(lib).filter(t => (from == null || t.posted >= from) && (to == null || t.posted <= to)
    && (!account || ko[t.statementId] === account) && words.every(w => hit(t, w)));
}
const COUNTED = { income: 'Money in', bills: 'Bills', everyday: 'Everyday purchases', cash: 'Cash withdrawals', fees: 'Bank fees', debt: 'Debt payments',
  moved: 'Moved between my accounts', sentOut: 'Sent to other people', maybeBill: 'Needs an answer', unsorted: 'Needs an answer',
  unknownOut: 'Destination unknown', unknownIn: 'Source unknown', cardBuy: 'Card purchases', cardCredit: 'Card credits', cardPay: 'Payments to this card' };
/** Where each row counts in its month's report. */
const countedCache = new WeakMap();
function countedAs(lib, rows) {
  // shortcut: the whole library as text is the cache key, so any change (an answer, an import) starts over. Fast enough for years of rows.
  const stamp = JSON.stringify({ ...lib, recurring: null }); let c = countedCache.get(lib); // a recurring answer moves no amount
  if (!c || c.stamp !== stamp) countedCache.set(lib, c = { stamp, months: new Map() });
  const out = {};
  for (const m of [...new Set(rows.map(t => D.monthStart(t.posted)))]) {
    if (!c.months.has(m)) c.months.set(m, countedMonth(lib, m));
    const g = c.months.get(m); for (const t of rows) if (g[t.id] && D.monthStart(t.posted) === m) out[t.id] = g[t.id];
  }
  return out;
}
/** Where each row of one month counts, read from monthOverview so the list and the report never disagree. */
function countedMonth(lib, month) {
  const out = {}, card = cardIds(lib), toCard = new Set(transferPairs(lib).confirmed.filter(p => card.has(p.in.statementId)).map(p => p.out.id));
  const g = monthOverview(lib, month).groups;
  for (const k of Object.keys(COUNTED)) for (const t of g[k].rows) out[t.id] = { k, label: k === 'moved' && toCard.has(t.id) ? 'Paid to my card' : COUNTED[k] };
  return out;
}
/** What may be missing between `from` and `to`: statements that do not add up to their printed balance, and days an account has no statement. */
function findGaps(lib, from, to, account = null) {
  const short = lib.statements.filter(s => (!account || s.accountKey === account) && s.periodStart <= to && s.periodEnd >= from && difference(lib, s) !== 0)
    .map(s => ({ kind: 'short', label: accountLabel(s), from: s.periodStart, to: s.periodEnd, cents: difference(lib, s), statementId: s.id }));
  const lo = Math.max(from, Math.min(...lib.statements.map(s => s.periodStart))), hi = Math.min(to, Math.max(...lib.statements.map(s => s.periodEnd)));
  const days = accountKeys(lib, account).flatMap(k => { const st = lib.statements.filter(s => s.accountKey === k);
    return lo > hi ? [] : gaps(lo, hi, mergeRanges(st.map(s => [s.periodStart, s.periodEnd]))).map(g => ({ kind: 'days', label: accountLabel(st[0]), from: g[0], to: g[1] })); });
  return [...short, ...days];
}

// ---------- Recurring bills and subscriptions: a label on rows you can already find. It never adds or moves an amount. ----------
const FREQS = [['weekly', 6, 8, 'Every week'], ['biweekly', 13, 16, 'Every 2 weeks'], ['monthly', 26, 35, 'Every month'], ['quarterly', 84, 98, 'Every 3 months'], ['yearly', 350, 380, 'Every year']];
const FREQ_WORD = Object.fromEntries(FREQS.map(f => [f[0], f[3]]));
const PER_YEAR = { weekly: 52, biweekly: 26, monthly: 12, quarterly: 4, yearly: 1 }; // whole periods, so $1,350 a month is $16,200 a year
const FREQ_DAYS = { weekly: 7, biweekly: 14, monthly: 30.44, quarterly: 91.31, yearly: 365.25 };
// Whole words only: "WATERFRONT GRILL", "CAR RENTAL" and "BILL'S BURGERS" are shops, not bills.
const RENEW_WORDS = /(?<![\w'])(SUBSCRIPTION|MEMBERSHIP|QUARTERLY|MONTHLY|ANNUAL|RENEWAL|BILL|BILL PAY|RENT|INSURANCE|UTILITY|UTILITIES|PHONE|ELECTRIC|INTERNET|WATER)(?![\w'])/;
/** Money that left for something: the same lines the report counts as spending. Moves, deposits and waiting rows are never recurring. */
const RECUR_GROUPS = new Set(['bills', 'everyday', 'maybeBill', 'debt', 'cardBuy']);
const fits = (g, f, k = 1) => g >= f[1] * k && g <= f[2] * k;
/** Bill words count only where the bank puts what the payment is for: after " - ", or as the last word. "WATER STREET CAFE" is a cafe. */
const renews = key => key.includes(' - ') ? RENEW_WORDS.test(key.split(' - ').pop()) : /\bBILL PAY$/.test(key) || RENEW_WORDS.test(key.split(' ').pop());
/** Same amount every time, or within 15% of the middle one: a gym fee or a power bill, not a shop visit. */
const steadyAmounts = (rows, pct) => { const a = rows.map(t => -t.amount).sort((x, y) => x - y), mid = a[a.length >> 1]; return a.every(v => Math.abs(v - mid) <= mid * pct); };
/**
 * Every merchant that repeats, from posted rows only. Charges on the same day count as one date.
 * seen: 3 or more dates at a steady gap. likely: 2 dates at a steady gap, or a steady gap with one period skipped; counted, and I ask.
 * single: 1 date whose words say it renews; I ask. varies: renewing words but no steady gap; I ask.
 * Your answer (lib.recurring[key]) wins over all of these.
 */
const recurKey = t => displayName(t.head || t.description).name.toUpperCase();
function recurringItems(lib, account = null) {
  const ko = keyOf(lib), by = new Map(), all = allTxns(lib).filter(t => !account || ko[t.statementId] === account);
  const where = countedAs(lib, all);
  for (const t of all) {
    if (t.amount >= 0 || !RECUR_GROUPS.has(where[t.id]?.k)) continue;
    const k = recurKey(t); // the short name, so "STREAMFLIX 4410" and "STREAMFLIX 5521" are one merchant
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(t);
  }
  const answers = lib.recurring || {}, out = [];
  for (const [key, rows] of by) {
    const days = [...new Set(rows.map(t => t.posted))], gaps = days.slice(1).map((d, i) => d - days[i]);
    const steady = gaps.length ? FREQS.find(f => gaps.every(g => fits(g, f))) : null;
    const loose = !steady && days.length >= 3 ? FREQS.find(f => gaps.filter(g => fits(g, f)).length * 2 >= gaps.length && gaps.every(g => fits(g, f) || fits(g, f, 2))) : null;
    const words = rows.some(t => renews(merchant(t.head || t.description))), said = answers[key], perDay = days.map(d => ({ amount: rows.filter(t => t.posted === d).reduce((n, t) => n + t.amount, 0) }));
    // A steady gap alone is not enough: two shop visits a week apart are shopping. It also needs the same amount, bill words, or 3+ dates of a monthly-or-longer cadence with steady amounts.
    const evidence = f => words || steadyAmounts(perDay, 0) || (days.length >= 3 && FREQ_DAYS[f[0]] >= 26 && steadyAmounts(perDay, 0.15));
    // Weekly and two-week shop visits at one price (a coffee every Monday) are asked about, never counted on their own.
    const shortGap = f => f && FREQ_DAYS[f[0]] < 26 && !words;
    let status = steady && evidence(steady) && !shortGap(steady) ? (days.length >= 3 ? 'seen' : 'likely') : loose && evidence(loose) && !shortGap(loose) ? 'likely'
      : (f => f && days.length >= 3 && (FREQ_DAYS[f[0]] >= 26 || steadyAmounts(perDay, 0)))(steady || loose) ? 'unsteady' : days.length === 1 ? (words ? 'single' : null) : words ? 'varies' : null;
    let freq = ['likely', 'seen', 'unsteady'].includes(status) ? (steady || loose)[0] : null;
    if (said === 'once') continue;
    if (said && said !== 'skip') { status = 'confirmed'; freq = said === 'varies' ? null : said; }
    if (!status) continue;
    const last = rows[rows.length - 1], s = lib.statements.find(x => x.id === last.statementId);
    const lastDay = rows.filter(t => t.posted === last.posted), every = freq ? FREQ_DAYS[freq] : null, cents = lastDay.reduce((n, t) => n - t.amount, 0);
    out.push({ key, name: displayName(last.head || last.description).name, rows, status, freq, skipped: said === 'skip', said: said || null,
      unsure: ['likely', 'single', 'varies', 'unsteady'].includes(status), acct: ko[last.statementId],
      word: freq ? FREQ_WORD[freq] : 'Timing varies', last, cents, account: accountLabel(s),
      expected: freq && ['seen', 'confirmed'].includes(status) ? last.posted + Math.round(every) : null,
      perMonth: freq && ['quarterly', 'yearly'].includes(freq) ? Math.round(cents / (freq === 'quarterly' ? 3 : 12)) : null,
      perYear: freq ? cents * PER_YEAR[freq] : null });
  }
  return out.sort((a, b) => b.cents - a.cents);
}
/** Counted under Paid: seen, confirmed, and likely (shown as not confirmed). "Timing varies" counts only once you say yes. */
const paidRecurring = i => ['seen', 'confirmed', 'likely'].includes(i.status);
/** Does this account have statements for every day from a to b? */
function covers(lib, key, a, b) { return !gaps(a, b, mergeRanges(lib.statements.filter(s => s.accountKey === key).map(s => [s.periodStart, s.periodEnd]))).length; }
/** The recurring view for one month: what posted, what is expected next, what changed against the month before, and what I need to ask. */
function recurringMonth(lib, month, account = null) {
  const m0 = D.monthStart(month), m1 = D.monthEnd(m0), items = recurringItems(lib, account);
  const inMonth = (i, a, b) => i.rows.filter(t => t.posted >= a && t.posted <= b);
  const counted = items.filter(paidRecurring);
  const paid = counted.map(i => ({ i, rows: inMonth(i, m0, m1) })).filter(x => x.rows.length).map(x => ({ ...x, cents: x.rows.reduce((n, t) => n - t.amount, 0) }));
  // Expected only after the dates the account's statements cover: a date inside them that has no charge is not "expected", it did not post.
  const covEndOf = k => Math.max(...lib.statements.filter(s => s.accountKey === k).map(s => s.periodEnd));
  const expected = counted.filter(i => i.expected != null && i.expected > Math.max(m1, i.last.posted, covEndOf(i.acct)) && i.last.posted <= m1 && i.expected - m1 <= FREQ_DAYS[i.freq] + 5)
    .map(i => ({ i, on: i.expected })).sort((a, b) => a.on - b.on);
  // What changed: the month before, merchant by merchant, only where that merchant's account has statements for both whole months.
  // A statement that is not here is named, never read as "it did not post".
  const p0 = D.monthStart(m0 - 1), p1 = m0 - 1, cur = new Map(paid.map(x => [x.i.key, x])), reasons = [], missing = new Set();
  let prevTotal = 0, curTotal = 0;
  const mon = D.monthName(m0).split(' ')[0], before = D.monthName(p0).split(' ')[0];
  for (const i of counted) {
    if (!covers(lib, i.acct, p0, p1) || !covers(lib, i.acct, m0, m1)) { if (inMonth(i, p0, m1).length) missing.add(i.acct); continue; }
    const a = inMonth(i, p0, p1).reduce((n, t) => n - t.amount, 0), b = cur.get(i.key)?.cents || 0; prevTotal += a; curTotal += b;
    if (a === b) continue;
    const rows = [...inMonth(i, p0, p1), ...inMonth(i, m0, m1)];
    const why = a && b ? `${i.name} went from ${M.dollars(a)} to ${M.dollars(b)}.`
      : b && i.freq && i.freq !== 'monthly' ? `${i.name} (${M.dollars(b)}, ${i.word.toLowerCase()}) posted in ${mon}.`
      : b ? `${i.name} (${M.dollars(b)}) posted in ${mon} but not in ${before}.`
      : `${i.name} (${M.dollars(a)}) posted in ${before} but not in ${mon}.`;
    reasons.push({ i, diff: b - a, text: why, rows });
  }
  reasons.sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));
  const missingText = [...missing].map(k => { const s = lib.statements.find(x => x.accountKey === k); return `${accountLabel(s)} has no statement for all of ${covers(lib, k, m0, m1) ? before : mon}, so its charges are not compared.`; });
  const compared = reasons.length || counted.some(i => covers(lib, i.acct, p0, p1) && covers(lib, i.acct, m0, m1));
  const changed = !compared ? (missingText.length ? { text: null, reasons: [], missing: missingText } : null)
    : { text: curTotal === prevTotal ? `Recurring payments were the same as in ${before}: ${M.dollars(curTotal)}.` : `Recurring payments were ${M.dollars(Math.abs(curTotal - prevTotal))} ${curTotal > prevTotal ? 'higher' : 'lower'} in ${mon} than in ${before}.`, reasons, missing: missingText, diff: curTotal - prevTotal };
  const total = paid.reduce((n, x) => n + x.cents, 0);
  const ask = items.filter(i => i.unsure && !i.skipped), unsure = items.filter(i => i.unsure);
  const anyCover = lib.statements.some(s => (!account || s.accountKey === account) && s.periodStart <= m1 && s.periodEnd >= m0);
  // Accounts that hold recurring charges but have no statement for all of this month: "no payment posted" would be a guess there.
  const partial = [...new Set(counted.map(i => i.acct))].filter(k => !covers(lib, k, m0, m1)).map(k => {
    const st = lib.statements.filter(s => s.accountKey === k), inside = st.filter(s => s.periodStart <= m1 && s.periodEnd >= m0);
    return { label: accountLabel(st[0]), through: inside.length ? Math.min(m1, Math.max(...inside.map(s => s.periodEnd))) : null };
  });
  return { month: m0, items, paid, total, prevTotal, expected, changed, ask, unsure, uncovered: !anyCover, partial, answered: answeredRecurring(lib) };
}
/** Every answer you gave, so any of them can be asked again. */
function answeredRecurring(lib) {
  const names = new Map();
  for (const t of allTxns(lib)) { const k = recurKey(t); if (!names.has(k)) names.set(k, displayName(t.head || t.description).name); }
  return Object.entries(lib.recurring || {}).filter(([k, v]) => v !== 'skip' && names.has(k)).map(([key, said]) => ({ key, said, name: names.get(key) }));
}
/** "PixelPass Anime: $61.16 in 2026, 2 charges." Paid means found on a statement, nothing projected. */
function paidInYear(item, year) {
  const rows = item.rows.filter(t => D.year(t.posted) === year);
  return { rows, cents: rows.reduce((n, t) => n - t.amount, 0) };
}
/** Your answer about one merchant. Moves no amount: the report's lines stay as they were. */
function answerRecurring(lib, key, v) { lib.recurring ||= {}; if (v == null) delete lib.recurring[key]; else lib.recurring[key] = v; }

const MC = { D, M, FLAG_WORDS, LAYOUT, LAYOUTS, ReadError, linesFromItems, readPdf, parseStatement, parseRedstone, parseChase, guessBank, newLibrary, accountLabel, txns, allTxns,
  computedClosing, difference, addStatement, mergeRanges, gaps, coverage, KINDS, KIND_TITLE, merchant, classifier, kind, category,
  suspectedBills, payrollCandidates, buildCycles, containing, dayNumber, totals, categories, rowsInCycle, rowsInMonth, compare,
  monthReport, repeatAcross, transferPairs, moveStatus, rememberedOwn, isOwnRef, payeeWords, payee, titled, displayName, likelyBills, group, isChecked, openQuestions, ACCOUNT_TYPES, accountList, accountName, linkQuestions, linkGroups, linkRows, connections, GROUPS, GROUP_TITLE, monthCoverage, accountStatus, importSummary, monthsCovered, latestMonth,
  monthOverview, covers, findTxns, searchWords, amountHit, dateHit, countedAs, findGaps, COUNTED, recurringItems, recurringMonth, paidInYear, answerRecurring, answeredRecurring, FREQ_WORD, monthObservation, monthPaychecks, standing, balanceAt, compareSpending, investKey, answerOwn, reopenOwn, numberOf, saidNotOwn, answeredNumbers, forgetNumber, numberFits, splitNumber, EXPORT_FORMAT, EXPORT_VERSION, fileName, exportFile, validateExport };
if (typeof module !== 'undefined' && module.exports) module.exports = MC; else root.MC = MC;
})(this);
