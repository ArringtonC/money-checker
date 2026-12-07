// Money Checker screens. Everything stays in this browser: profiles and answers in localStorage, PDF copies in IndexedDB.
// The numbers come from engine.js (MC), never from the screens.
'use strict';
const { D, M } = MC;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayIso = () => { const n = new Date(); return D.iso(D.day(n.getFullYear(), n.getMonth() + 1, n.getDate())); };
const plural = (n, w, many) => `${n} ${n === 1 ? w : many || w + 's'}`;
const span = (a, b) => a === b ? D.short(a) : `${D.short(a)} – ${D.short(b)}`;
const monthWord = m => D.monthName(m).split(' ')[0];
if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

// ---------- storage ----------
const LS = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { U.error = 'I could not save in this browser: ' + e.message; return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* nothing to remove */ } },
};
const idb = (() => {
  let dbp;
  const open = () => dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('moneychecker', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('pdfs');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction('pdfs', mode); const q = fn(t.objectStore('pdfs')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); };
  return { put: (k, v) => tx('readwrite', s => s.put(v, k)), get: k => tx('readonly', s => s.get(k)), del: k => tx('readwrite', s => s.delete(k)),
    dropPrefix: p => tx('readwrite', s => s.delete(IDBKeyRange.bound(p, p + '￿'))) };
})();
/** One key per PDF file, so a file with five accounts is stored once. FNV-1a of the bytes plus the length. */
function pdfHash(bytes) { let h = 0x811c9dc5; for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619) >>> 0; } return h.toString(16) + '-' + bytes.length; }
const pdfKey = s => s.pdfKey ? `${profiles.current}|pdf|${s.pdfKey}` : `${profiles.current}|${s.id}`; // older imports kept one copy per statement

let profiles = LS.get('mc.profiles') || { list: [], current: null };
let lib = null;
const U = { view: 'home', notice: null, error: null };
function resetUI() {
  Object.assign(U, { statementId: null, rowId: null, onlyFlagged: false, fix: null, cyc: null, vs: null, day: null, moved: null, a: null, b: null,
    month: null, acct: '', detail: null, tx: null, lastImport: null, openConn: null, confirmDelete: false, showFile: false, paydayOpen: false,
    review: false, qnew: null, undo: null, answered: null, walk: null, walkAt: null, ask: false, more: false, filesOpen: false, importResult: null, failed: [], report: null, reviewFrom: null, year: null, cmpPick: null, cmp: null, cmpDaily: false, yearSum: false, find: null, recOpen: null, recWhy: null, recUndo: null });
}
resetUI();
let waitChecked = false; // waiting files are tried again once per page load
function loadProfile(id) {
  waitChecked = false; profiles.current = id; LS.set('mc.profiles', profiles);
  lib = id ? readLib(id) : null;
  resetUI(); U.notice = null; U.error = damaged;
}
let damaged = null;
/** The saved library, checked. Damaged text is kept under another key and named, never silently replaced. */
function readLib(id) {
  damaged = null; let raw = null;
  try { raw = localStorage.getItem('mc.lib.' + id); } catch { /* storage blocked */ }
  if (raw == null) return MC.newLibrary();
  let v = null; try { v = JSON.parse(raw); } catch { /* damaged */ }
  if (v && typeof v === 'object' && Array.isArray(v.statements ?? []) && v.statements !== null) return Object.assign(MC.newLibrary(), v);
  try { localStorage.setItem('mc.lib.' + id + '.damaged', raw); } catch { /* full */ }
  damaged = 'The saved data in this browser was damaged, so I started this profile empty. The damaged copy is kept. Add your PDFs again to rebuild it.';
  return MC.newLibrary();
}
const saveLib = () => LS.set('mc.lib.' + profiles.current, lib);
const me = () => profiles.list.find(p => p.id === profiles.current);
loadProfile(profiles.list.some(p => p.id === profiles.current) ? profiles.current : profiles.list[0]?.id || null);

// ---------- derived ----------
function derive() {
  const c = MC.classifier(lib), all = MC.allTxns(lib), cov = MC.coverage(lib), cycles = MC.buildCycles(lib.paydays, cov);
  return { c, all, cov, cycles };
}
const stmt = () => lib.statements.find(s => s.id === U.statementId) || null;
const stmtOf = t => lib.statements.find(s => s.id === t.statementId);
const txById = id => MC.allTxns(lib).find(t => t.id === id) || null;
const period = s => `${span(s.periodStart, s.periodEnd)}, ${D.year(s.periodEnd)}`;
const nameOf = t => MC.displayName(t.head || t.description).name;

// ---------- importing ----------
const APP_VERSION = '2026-12-06';
// "Report this file" opens a new public issue on the project page, filled in. The person reads it before sending.
const REPORT_URL = 'https://github.com/ArringtonC/money-checker/issues/new';
/** A file that did not import stays in the Statements folder, with why, so it can be retried without finding it again. */
const waiting = () => (lib.waiting ||= []);
async function importBytes(fileName, bytes, password) {
  const keep = bytes.slice(0), key = pdfHash(keep); // pdf.js may take over the buffer it reads
  try {
    const list = await MC.readPdf(pdfjsLib, bytes, password); // one statement per account in the file
    await idb.put(`${profiles.current}|pdf|${key}`, keep).catch(() => { U.error = 'I read the statement but could not keep a copy of the PDF in this browser.'; });
    lib.waiting = waiting().filter(w => w.key !== key); // it imported, so it waits no more
    for (const s of list) {
      s.pdfKey = key; s.fileName = fileName;
      MC.addStatement(lib, s);
      idb.del(`${profiles.current}|${s.id}`).catch(() => {}); // a copy from before PDFs were stored once
      U.lastImport.push(s.id);
    }
    pdfDocs.delete(`${profiles.current}|pdf|${key}`);
    saveLib(); return true;
  } catch (e) {
    const code = e instanceof MC.ReadError ? e.code : 'unreadable';
    if (code === 'wrong_password') { U.error = e.message; return false; }
    // Same bytes as a statement already imported: nothing to add.
    if (lib.statements.some(s => s.pdfKey === key)) return true;
    await idb.put(`${profiles.current}|pdf|${key}`, keep).catch(() => {});
    lib.waiting = [...waiting().filter(w => w.key !== key), { key, name: fileName, code, bank: e.bank || null, kind: e.kind || null, at: todayIso() }];
    U.failed.push(key); saveLib(); return false;
  }
}
/** What a waiting file says, and what you can do about it. */
const WAIT_WORDS = {
  unsupported_layout: ['Waiting for support', "Money Checker can open this PDF, but it hasn't learned this statement layout yet."],
  password: ['Locked with a password', 'Enter the password to open this statement on this device.'],
  scanned: ['Scanned copy', 'This looks like a scanned copy. A statement downloaded from your bank is easier to read.'],
  not_pdf: ['Not a PDF it can open', 'This file could not be opened as a PDF.'],
  unreadable: ['Could not be read', 'Something went wrong while reading this file.'],
};
const WAIT_SHORT = { unsupported_layout: "I can't read its layout yet.", password: 'It is locked with a password.', scanned: 'It looks like a scanned copy.', not_pdf: 'It is not a PDF I can open.', unreadable: 'Something went wrong reading it.' };
const waitTitle = w => `${w.bank ? w.bank + ' ' : ''}${w.kind || 'statement'}`.replace(/^./, c => c.toUpperCase());
/** Tries each waiting file again with this version's readers. One that reads now is offered as "ready to import". */
async function checkWaiting() {
  if (waitChecked || !lib?.waiting?.length || !window.pdfjsLib) return; waitChecked = true;
  let changed = false;
  for (const w of lib.waiting.filter(x => x.code === 'unsupported_layout' || x.code === 'unreadable')) {
    const bytes = await idb.get(`${profiles.current}|pdf|${w.key}`).catch(() => null); if (!bytes) continue;
    const ok = await MC.readPdf(pdfjsLib, bytes.slice(0)).then(() => true, () => false);
    if (ok !== !!w.ready) { w.ready = ok; changed = true; }
  }
  if (changed) { saveLib(); render(); }
}
async function retryWaiting(key, password) {
  const w = waiting().find(x => x.key === key); if (!w) return;
  const bytes = await idb.get(`${profiles.current}|pdf|${key}`).catch(() => null);
  if (!bytes) { U.error = 'The copy of this PDF is not kept in this browser. Add the file again.'; render(); return; }
  U.error = null; U.lastImport = []; U.failed = [];
  const ok = await importBytes(w.name, bytes, password);
  if (ok) importDone(1); else { U.failed = []; render(); }
}
/** The screen right after an import: what worked, what waits, where to go next. */
function importDone(total) {
  const st = lib.statements.filter(s => U.lastImport.includes(s.id)), files = new Set(st.map(s => s.pdfKey)).size;
  U.importResult = { total, ok: files, ids: U.lastImport.slice(), failed: U.failed.slice() };
  U.lastImport = st.length ? U.lastImport : null;
  // Something imported: open its latest month, where the money is. Nothing imported: the folder says what happened.
  const months = [...new Set(st.flatMap(s => MC.monthsCovered({ statements: [s] })))].sort((a, b) => a - b);
  const full = me()?.name === 'Sample' ? fullMonth() : null; // a sample opens on a whole month, not a few days
  Object.assign(U, { view: st.length ? 'month' : 'home', month: st.length ? full ?? months[months.length - 1] : U.month, acct: '', detail: null, tx: null, cmpPick: null, notice: null });
  render(); window.scrollTo(0, 0);
}
async function importAll(items) {
  U.error = null; U.lastImport = []; U.failed = []; U.importResult = null; U.notice = `Reading ${items.map(f => f.name).join(', ')}… A long statement can take a few seconds.`;
  render(); await new Promise(r => setTimeout(r, 50)); // let the page show the message before the read starts
  for (const f of items) await importBytes(f.name, await f.bytes());
  importDone(items.length);
}
/** "2 of 3 statements imported", the balances, the payments found on both statements, and each file that waits. */
function importBox() {
  const r = U.importResult; if (!r || !['years', 'home', 'month'].includes(U.view)) return '';
  const st = lib.statements.filter(s => r.ids.includes(s.id)), w = waiting().filter(x => r.failed.includes(x.key));
  const banks = [...new Set(st.map(s => s.bank))], months = [...new Set(st.flatMap(s => MC.monthsCovered({ statements: [s] })))].sort((a, b) => a - b);
  const bad = st.filter(s => !MC.accountStatus(lib, s).ok);
  const found = MC.transferPairs(lib).confirmed.filter(p => p.how === 'statements' && (r.ids.includes(p.in.statementId) || r.ids.includes(p.out.statementId)));
  const last = months[months.length - 1];
  const cov = U.view === 'month' && U.month != null ? MC.monthCoverage(lib, U.month) : null, others = months.filter(m => m !== U.month);
  const head = !st.length ? (r.total === 1 ? "This statement didn't import" : "These statements didn't import")
    : cov ? `Your ${monthWord(U.month)} report is ready${cov.to != null && cov.to < D.monthEnd(U.month) ? ` through ${D.short(cov.to)}` : ''}.${others.length ? ` ${others.map(monthWord).join(' and ')} ${others.length === 1 ? 'was' : 'were'} updated too.` : ''}`
    : r.total > 1 || w.length ? `${r.ok} of ${plural(r.total, 'statement')} imported` : 'Statement imported';
  return `<section class="importbox" role="status"><div class="spread"><b>${head}</b><button class="link small" data-act="closeImportBox">Close</button></div>
    ${st.length ? `<p>${cov && r.total > 1 ? `${r.ok} of ${plural(r.total, 'statement')} imported. ` : ''}Your ${esc(banks.join(' and '))} ${st.length === 1 ? 'account is' : 'accounts are'} ready. ${bad.length ? `<span class="flagbg">${plural(bad.length, 'account')} ${bad.length === 1 ? 'does' : 'do'} not add up to the PDF yet.</span>` : `${st.length === 1 ? 'The balance matches' : 'Every balance matches'} the PDF.`} You can open ${months.map(monthWord).join(months.length > 2 ? ', ' : ' or ').replace(/, ([^,]*)$/, ', or $1')}.</p>` : ''}
    ${found.map(p => `<p class="foundpay"><b>I found this payment on both statements:</b> ${M.dollars(-p.out.amount)} from ${esc(MC.accountLabel(stmtOf(p.out)))}. <button class="link" data-act="tx" data-id="${esc(p.out.id)}">See both</button></p>`).join('')}
    ${w.map(x => `<p class="pending"><b>1 ${esc(waitTitle(x).toLowerCase())} didn't import.</b> ${esc(WAIT_SHORT[x.code] || WAIT_SHORT.unreadable)} Nothing was added from this file: 0 transactions. <button class="link" data-act="view" data-v="files">See it</button></p>`).join('')}
    ${!st.length ? `<div class="row"><button class="pri" data-act="startSample">Try a sample</button>${fileButton('Add another PDF', '')}</div><p class="muted small">You can tell us about this file if you like: <button class="link" data-act="view" data-v="files">Report this file</button>. It is optional.</p>`
      : last != null && U.view !== 'month' ? `<div class="row"><button class="pri" data-act="viewMonth" data-v="${last}">Open ${monthWord(last)}</button></div>` : ''}</section>`;
}
const fromFiles = files => importAll(files.map(f => ({ name: f.name, bytes: async () => new Uint8Array(await f.arrayBuffer()) })));
const fromSamples = set => importAll((window.MC_SAMPLES || []).filter(s => s.set === set).map(s => ({ name: s.name, bytes: async () => Uint8Array.from(atob(s.base64), ch => ch.charCodeAt(0)) })));
const fileButton = (label, cls = 'pri') => `<label class="btn ${cls}">${label}<input type="file" accept="application/pdf,.pdf" multiple hidden data-chg="files"></label>`;

// ---------- PDF page with the row outlined ----------
const pdfDocs = new Map();
const drawTokens = {};
async function drawPdf(s, t, wrapId) {
  const wrap = document.getElementById(wrapId); if (!wrap || !s) return;
  const token = drawTokens[wrapId] = (drawTokens[wrapId] || 0) + 1, key = pdfKey(s);
  try {
    if (!pdfDocs.has(key)) {
      const bytes = await idb.get(key);
      if (!bytes) { wrap.innerHTML = '<p class="muted small pad">The PDF copy is not kept in this browser. Import the file again to see it here.</p>'; wrap.classList.add('nopdf'); wrap.parentElement?.querySelector('[data-act=zoom]')?.setAttribute('hidden', ''); return; }
      pdfDocs.set(key, pdfjsLib.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise);
    }
    const page = await (await pdfDocs.get(key)).getPage(t?.page || 1);
    const dpr = window.devicePixelRatio || 1, base = page.getViewport({ scale: 1 });
    const boxW = wrap.clientWidth || 500, zoom = U.zoomIn ?? boxW < 600, cssW = zoom ? Math.round(boxW * 2.2) : boxW; // a narrow box opens zoomed on the line; a wide one fits the page
    const vp = page.getViewport({ scale: cssW / base.width * dpr });
    const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height; cv.style.width = cssW === boxW ? '100%' : cssW + 'px'; // fit the box exactly unless zoomed
    cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', `PDF page ${t?.page || 1}` + (t ? `, line ${t.description} outlined` : ''));
    await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
    let top = 0, left = 0;
    if (t?.rect) {
      const r = t.rect, [x1, y1, x2, y2] = vp.convertToViewportRectangle([r.x - 3, r.y - 2, r.x + r.w + 3, r.y + r.h + 1]);
      const g = cv.getContext('2d'), X = Math.min(x1, x2), Y = Math.min(y1, y2);
      g.fillStyle = 'rgba(255,196,0,.30)'; g.strokeStyle = '#b07a00'; g.lineWidth = 2 * dpr;
      g.fillRect(X, Y, Math.abs(x2 - x1), Math.abs(y2 - y1)); g.strokeRect(X, Y, Math.abs(x2 - x1), Math.abs(y2 - y1));
      top = Y / dpr; left = zoom ? X / dpr - 8 : 0; // zoomed: the date and the name show first
    }
    if (token !== drawTokens[wrapId] || !document.body.contains(wrap)) return;
    wrap.replaceChildren(cv);
    wrap.scrollTop = Math.max(0, top - wrap.clientHeight / 2);
    wrap.scrollLeft = Math.max(0, left);
  } catch (e) { wrap.textContent = 'I could not show the PDF: ' + e.message; }
}
async function openPdfTab(s) {
  const bytes = await idb.get(pdfKey(s)).catch(() => null);
  if (!bytes) { U.error = 'The PDF copy is not kept in this browser. Import the file again.'; render(); return; }
  window.open(URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })), '_blank', 'noopener');
}

// ---------- shared pieces ----------
const views = {};
/** Rows as a list you can press: readable name first, the bank's own words under it. */
function txList(rows, empty = 'No transactions.') {
  if (!rows.length) return `<p class="muted small">${empty}</p>`;
  const ms = MC.moveStatus(lib);
  return `<ul class="txl">${rows.map(t => { const n = MC.displayName(t.head || t.description), s = stmtOf(t), st = ms[t.id];
    return `<li><button class="tx ${t.id === U.tx ? 'on' : ''}" data-act="tx" data-id="${esc(t.id)}">
      <span class="td">${D.short(t.posted)}</span>
      <span class="tn"><b>${esc(n.name)}</b>${n.confident ? `<span class="to">${esc(t.description)}</span>` : ''}${st ? `<span class="mtag ${st.how}">${esc(moveWords(st, t))}</span>` : ''}</span>
      <span class="ta">${s ? '••' + esc(s.accountKey) : ''}</span>
      <span class="tm">${M.signed(t.amount)}</span></button></li>`; }).join('')}</ul>`;
}
/** How a move between your accounts is known. Only "matched" has seen both statement entries. */
const isCardStmt = t => stmtOf(t)?.accountType === 'card';
const moveWords = (st, t) => st.how === 'matched' && (isCardStmt(t) || isCardStmt(st.other)) ? 'Found on both statements'
  : st.how === 'matched' ? `${t.amount < 0 ? 'Receiving deposit' : 'Sending withdrawal'} found`
  : `${st.how === 'confirmed' ? 'You identified' : 'Remembered'} ${MC.accountName(lib, st.to)} · ${t.amount < 0 ? 'receiving deposit' : 'sending withdrawal'} hasn't appeared yet`;
const accountOptions = (sel, only) => MC.accountList(lib).filter(a => !only || only.includes(a.ref))
  .map(a => `<option value="${esc(a.ref)}" ${a.ref === sel ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
const daysIn = m => D.monthEnd(m) - m + 1;
/** Whole percentages that add up to 100 (largest remainder). */
function sharesOf(list) {
  const total = list.reduce((n, v) => n + v, 0); if (!total) return list.map(() => 0);
  const raw = list.map(v => v * 100 / total), out = raw.map(Math.floor);
  let left = 100 - out.reduce((n, v) => n + v, 0);
  raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0 && list[i]) { out[i]++; left--; } });
  return out;
}
const signedDollars = n => (n < 0 ? '−' : '+') + M.dollars(Math.abs(n));

views.welcome = () => `
  <section class="empty welcome" data-drop>
    <h1 class="serif">Money Checker</h1>
    <p class="lede">See where your money went, from your bank statement PDFs.</p>
    <div class="choices">
      <div class="choice">${fileButton('Add my statement', 'pri big')}<span class="muted small">A PDF from your bank's website. You can also drop it on this page.</span></div>
      <div class="choice"><button class="big" data-act="startSample">Try a sample</button><span class="muted small">Made-up statements, to see how it works. Nothing of yours.</span></div>
    </div>
    ${HOWTO}
    <p class="muted small">Everything stays in this browser on this computer. Money Checker uploads nothing.</p>
  </section>`;
/** How to get a statement PDF, shown where a new user adds one. */
const HOWTO = `<details class="howto"><summary>How do I get my statement PDF?</summary>
  <ol><li>Sign in to your bank's website or app.</li><li>Open <b>Statements</b>. Some banks call it <b>Documents</b>.</li><li>Download each monthly statement as a PDF. Two or more months let you compare them.</li></ol>
  <p class="muted small">Money Checker reads Redstone Federal Credit Union and Chase credit card statements today. From another bank, add the PDF anyway. It waits in your folder until it can be read.</p></details>`;
/** A profile for this person. The first visit makes one called "Me"; the sample gets its own, so made-up money never mixes with yours. */
function useProfile(name) {
  const got = profiles.list.find(x => x.name.toLowerCase() === name.toLowerCase());
  if (got) { if (got.id !== profiles.current) loadProfile(got.id); return; }
  const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  profiles.list.push({ id, name }); loadProfile(id);
}
const startSample = () => { useProfile('Sample'); if (lib.statements.length) { U.month = fullMonth() ?? MC.latestMonth(lib); go('month'); } else fromSamples('cu'); };
/** The newest month that every bank account's statements cover from the 1st to the last day. */
const fullMonth = () => { const keys = [...new Set(lib.statements.filter(s => s.accountType !== 'card').map(s => s.accountKey))]; /* a card's cycle never matches a calendar month */ return MC.monthsCovered(lib).filter(m => keys.every(k => MC.covers(lib, k, m, D.monthEnd(m)))).pop() ?? null; };

// ---------- Getting started: a few easy steps for a new user. Cut: delete guideBox() and its calls, and the views.welcome steps list. ----------
const markStep = k => { if (lib && !lib.guide?.[k]) { lib.guide = { ...(lib.guide || {}), [k]: true }; saveLib(); } };
function guideSteps() {
  const months = MC.monthsCovered(lib), last = months[months.length - 1], nq = MC.openQuestions(lib).length, g = lib.guide || {};
  return [
    { k: 'add', label: 'Add your statements', done: lib.statements.length > 0 },
    { k: 'month', label: 'Open your latest month', help: 'Money in, money out, and where it went.', done: !!g.month, act: last != null ? `<button class="pri" data-act="viewMonth" data-v="${last}">Open ${monthWord(last)}</button>` : '' },
    // Only a month that can be compared: the same days of the month before must be on a statement.
    ...((cm => cm != null ? [{ k: 'compare', label: 'Compare spending with the month before', help: 'The same days of both months, side by side.', done: !!g.compare, act: `<button class="pri" data-act="guideCompare" data-v="${cm}">Compare ${monthWord(cm)}</button>` }] : [])
      (months.slice().reverse().find(m => MC.compareSpending(lib, m).ok))),
    { k: 'review', label: 'Answer a few questions (optional)', help: 'When a statement can\'t tell where money went, I ask. Your totals never change.', done: !!g.review || !nq, act: nq ? `<button class="pri" data-act="startReview" data-all="1">Answer questions</button>` : '' },
  ];
}
function guideBox() {
  if (!lib?.statements.length || lib.guide?.hidden) return '';
  const steps = guideSteps(), done = steps.filter(x => x.done).length, next = steps.find(x => !x.done);
  if (!next) return '';
  return `<section class="guide" aria-label="Getting started"><div class="spread"><b>Getting started · ${done} of ${steps.length} done</b><button class="link small" data-act="hideGuide">Hide</button></div>
    <ol class="steps">${steps.map(x => `<li class="${x.done ? 'done' : x === next ? 'next' : ''}"><b>${esc(x.label)}</b>${x === next && x.help ? ` <span>${esc(x.help)}</span>` : ''}</li>`).join('')}</ol>
    ${next.act ? `<div class="row">${next.act}</div>` : ''}</section>`;
}

const FOLDER = '<svg class="fi" viewBox="0 0 24 20" aria-hidden="true"><path d="M1 3.5A2.5 2.5 0 0 1 3.5 1h5.2l2.3 2.4h9.5A2.5 2.5 0 0 1 23 5.9v10.6a2.5 2.5 0 0 1-2.5 2.5h-17A2.5 2.5 0 0 1 1 16.5z"/></svg>';
const bigFolder = '<span class="folder" aria-hidden="true"><span class="tab"></span><span class="back"></span><span class="paper"></span><span class="paper p2"></span><span class="front"></span></span>';
const chev = '<span class="chev" aria-hidden="true">›</span>';
const back = (v, label) => `<button class="link back" data-act="view" data-v="${v}">‹ ${esc(label)}</button>`;
const dropHint = '<span class="muted small">or drop PDFs anywhere on this page</span>';

// ---------- Statements folder: the first thing you see ----------
function emptyStart() {
  return `<section class="empty home" data-drop>
    ${bigFolder}
    <h1 class="serif">Statements</h1>
    <p class="strong">Add your statement PDFs</p>
    ${HOWTO}
    <div class="dropzone"><b>Drop PDFs here</b>${fileButton('Choose files', 'pri')}</div>
    <p class="muted small">Use the PDFs from your bank's website. I read them in this browser and never send them anywhere.</p>
    ${window.MC_SAMPLES ? `<p class="small">Just looking? <button class="link" data-act="startSample">Try a sample</button></p>` : ''}
  </section>`;
}
/** One entry per PDF file (a file can hold several accounts). */
function fileGroups() {
  const by = new Map();
  for (const s of lib.statements) { const k = s.pdfKey || s.id; if (!by.has(k)) by.set(k, []); by.get(k).push(s); }
  return [...by.values()].map(st => ({ st, name: st[0].fileName || `${st[0].bank} statement`, sum: MC.importSummary(lib, st) })).sort((a, b) => b.sum.end - a.sum.end);
}
const yearsOf = () => [...new Set(MC.monthsCovered(lib).map(m => D.year(m)))].sort((a, b) => b - a);
const monthsOf = y => MC.monthsCovered(lib).filter(m => D.year(m) === y).reverse();
const monthSpan = m => { const c = MC.monthOverview(lib, m).coverage; return c.from == null ? '' : c.full ? 'Full month' : span(c.from, c.to); };
const readyLine = () => { const r = waiting().filter(w => w.ready); return r.length ? `<p class="importbox"><b>Your ${esc(r[0].bank || '')} statement is ready to import.</b> <button class="pri" data-act="retry" data-key="${esc(r[0].key)}">Import now</button></p>` : ''; };
views.home = () => {
  if (!lib.statements.length && waiting().length) return (importBox() || `<p class="pending">${plural(waiting().length, 'file')} did not import. <button class="link" data-act="view" data-v="files">See ${waiting().length === 1 ? 'it' : 'them'}</button></p>`) + emptyStart();
  if (!lib.statements.length) return emptyStart();
  const files = fileGroups(), all = MC.coverage(lib), nw = waiting().length;
  return `<section class="empty home" data-drop>
    <button class="folderbtn" data-act="view" data-v="years">${bigFolder}<span class="serif h1">Statements</span>
      <span class="muted small">${plural(files.length, 'file')}${nw ? ` · ${nw} waiting` : ''} · ${span(all[0][0], all[all.length - 1][1])}, ${D.year(all[all.length - 1][1])}</span></button>
    ${readyLine()}
    ${guideBox()}
    <div class="row center"><button class="${waiting().some(w => w.ready) || guideBox() ? '' : 'pri'}" data-act="view" data-v="years">Open</button>${fileButton('Add PDFs', '')}</div>
    <p class="muted small">${dropHint}</p>
  </section>`;
};
views.years = () => {
  if (!lib.statements.length) return views.home();
  return `${back('home', 'Statements')}
  ${importBox()}${U.importResult ? '' : readyLine()}
  ${U.importResult ? '' : guideBox()}
  <h1 class="serif withicon">${FOLDER} Statements</h1>
  <ul class="months">${yearsOf().map(y => { const ms = monthsOf(y);
    return `<li><button class="monthrow" data-act="openYear" data-v="${y}"><span class="ll">${FOLDER}<span class="lt"><b class="serif">${y}</b><span class="muted small">${plural(ms.length, 'month')} · ${ms.slice().reverse().map(monthWord).join(', ')}</span></span></span>${chev}</button></li>`; }).join('')}</ul>
  ${waiting().length && !U.importResult ? `<p class="pending">${plural(waiting().length, 'file')} did not import. <button class="link" data-act="view" data-v="files">See ${waiting().length === 1 ? 'it' : 'them'}</button></p>` : ''}
  <div class="row monthfoot"><button data-act="view" data-v="files">View original PDFs</button>${fileButton('Add PDFs', '')}</div>`;
};
function waitingList() {
  const w = waiting(); if (!w.length) return '';
  return `<ul class="acctlist waitlist">${w.map(x => { const [word, why] = WAIT_WORDS[x.code] || WAIT_WORDS.unreadable, open = U.report === x.key;
    return `<li class="wait"><div><b>${esc(waitTitle(x))} · ${x.ready ? 'Ready to import' : esc(word)}</b>
      <span class="small">${x.ready ? `Your ${esc(x.bank || '')} statement is ready to import. Money Checker can read it now.` : esc(why)}${lib.statements.length ? ' Your totals do not include it yet.' : ''}</span>
      <span class="muted small">${esc(x.name)} · added ${esc(x.at)}</span>
      ${x.code === 'password' ? `<form class="row" data-form="unlock" data-key="${esc(x.key)}"><label>Password <input type="password" name="pw" autocomplete="off" required></label><button class="pri">Unlock PDF</button></form>` : ''}
      ${open ? reportForm(x) : ''}</div>
      <span class="row">${x.ready ? `<button class="pri" data-act="retry" data-key="${esc(x.key)}">Import now</button>` : ''}
        ${x.code === 'scanned' || x.code === 'not_pdf' ? fileButton('Choose another PDF', '') : ''}
        ${x.code !== 'not_pdf' ? `<button data-act="viewWaiting" data-key="${esc(x.key)}">Open PDF</button>` : ''}
        ${x.ready || open ? '' : `<button data-act="report" data-key="${esc(x.key)}" aria-expanded="${open}">Report this file</button>`}
        <button class="link small" data-act="dropWaiting" data-key="${esc(x.key)}">Remove</button></span></li>`; }).join('')}</ul>`;
}
/** A private report: the bank's name, the statement type, the step and the error code. Never the PDF, its name, numbers or balances. */
function reportForm(x) {
  return `<form class="stack report" data-form="report" data-key="${esc(x.key)}">
    <p class="small">This opens a report on the Money Checker GitHub page, in a new tab. Reports there are public. You can read it and change it before you send it. It does not include the PDF, the file name, account numbers, balances or transactions.</p>
    <label class="stack small">Anything else you noticed? (optional)<textarea name="note" rows="3" maxlength="600"></textarea></label>
    <div class="row"><button class="pri">Open the report</button><button type="button" class="link" data-act="report" data-key="${esc(x.key)}">Cancel</button></div></form>`;
}
function reportMail(x, note) {
  const kind = x.kind || 'statement', bank = x.bank ? `${x.bank} ` : '';
  const got = lib.statements.length ? [...new Set(lib.statements.map(s => s.bank))] : [];
  const what = { unsupported_layout: `Money Checker could open the ${bank}PDF, but it couldn't read the transaction layout.`, password: 'The PDF is locked with a password, and it did not open.',
    scanned: 'The PDF looks like a scanned copy, so there was no text to read.', not_pdf: 'The file could not be opened as a PDF.', unreadable: 'Something went wrong while reading the file.' }[x.code] || 'The file did not import.';
  const need = { unsupported_layout: `Support for this ${bank}layout so I can retry the saved file.`, password: 'Help opening a locked statement.', scanned: 'Advice on getting a statement Money Checker can read.' }[x.code] || 'Help importing this statement.';
  const ua = navigator.userAgent, browser = (/Edg\/(\d+)/.exec(ua) && 'Edge ' + /Edg\/(\d+)/.exec(ua)[1]) || (/Firefox\/(\d+)/.exec(ua) && 'Firefox ' + /Firefox\/(\d+)/.exec(ua)[1]) || (/Chrome\/(\d+)/.exec(ua) && 'Chrome ' + /Chrome\/(\d+)/.exec(ua)[1]) || (/Version\/(\d+).*Safari/.exec(ua) && 'Safari ' + /Version\/(\d+)/.exec(ua)[1]) || 'another browser';
  const subject = `Money Checker couldn't import a ${bank}${kind}`;
  const body = ['Hi,', '', `I tried to import a ${bank}${kind}.${got.length ? ` My ${got.join(' and ')} statements imported.` : ''}`, what, '',
    `- File affected: ${bank}${kind}`, '- What happened: The import stopped before any of its transactions were added.',
    `- What I see now: ${got.length ? `My monthly totals include only the statements that imported.` : 'No statements are in Money Checker yet.'} The PDF is saved in my Statements folder as "${(WAIT_WORDS[x.code] || WAIT_WORDS.unreadable)[0]}".`,
    `- What I need: ${need}`, ...(note ? ['', 'Anything else I noticed:', note] : []), '', `Technical details: ${APP_VERSION} · ${browser} · ${x.code}`].join('\n');
  return `${REPORT_URL}?title=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
views.files = () => {
  if (!lib.statements.length && !waiting().length) return emptyStart();
  return `${back('years', 'Statements')}
  <h1 class="serif">Original PDFs</h1>
  ${waitingList()}
  <ul class="acctlist">${fileGroups().map(f => { const ms = MC.monthsCovered(lib).filter(m => m <= f.sum.end && D.monthEnd(m) >= f.sum.start);
    return `<li><div><b>${esc(f.name)}</b><span class="muted small">${esc(f.sum.institution)} · ${span(f.sum.start, f.sum.end)}, ${D.year(f.sum.end)} · ${plural(f.st.length, 'account')}${f.sum.accounts.every(a => a.status.ok) ? ' · every balance matches' : ''}</span>
      <span class="small">Months: ${ms.map(m => `<button class="link" data-act="viewMonth" data-v="${m}">${monthWord(m)}</button>`).join(', ')}</span></div>
      <button data-act="openPdf" data-id="${esc(f.st[0].id)}">Open PDF</button></li>`; }).join('')}</ul>
  <p class="row">${fileButton('Add PDFs', '')} ${dropHint}</p>`;
};
views.year = () => {
  if (!lib.statements.length) return emptyStart();
  const ys = yearsOf(); if (!ys.includes(U.year)) U.year = ys[0];
  const ms = monthsOf(U.year), pick = U.cmpPick;
  const sum = U.yearSum ? yearSummary(ms) : '';
  return `${back('years', 'Statements')}
  <h1 class="serif">${U.year}</h1>
  ${gapNote(D.day(U.year, 1, 1), D.day(U.year, 12, 31))}
  ${pick ? `<p class="pending" role="status">Choose two months to compare. ${pick.length ? `${monthWord(pick[0])} chosen.` : ''} <button class="link" data-act="cmpCancel">Cancel</button></p>` : ''}
  <ul class="months">${ms.map(m => { const ov = MC.monthOverview(lib, m), on = pick?.includes(m);
    return `<li><button class="monthrow ${on ? 'on' : ''}" data-act="${pick ? 'cmpPick' : 'viewMonth'}" data-v="${m}" ${pick ? `aria-pressed="${!!on}"` : ''}>
      <span class="ll">${pick ? `<span class="check" aria-hidden="true">${on ? '✓' : ''}</span>` : FOLDER}<span class="lt"><b class="serif">${monthWord(m)}</b><span class="muted small">${monthSpan(m)}</span></span></span>
      <span class="la small"><span class="nw">In ${M.dollars(ov.received)}</span> · <span class="nw">Withdrawn ${M.dollars(ov.withdrawn)}</span>${ov.groups.cardBuy.cents ? ` · <span class="nw">Card ${M.dollars(ov.groups.cardBuy.cents)}</span>` : ''}</span>${pick ? '' : chev}</button></li>`; }).join('')}</ul>
  <div class="row monthfoot">${ms.length > 1 && !pick ? '<button data-act="cmpStart">Compare months</button>' : ''}
    <button data-act="yearSum" aria-expanded="${!!U.yearSum}">${U.yearSum ? 'Hide year summary' : 'Year summary'}</button>
    ${pick ? '' : '<button data-act="findOpen" data-v="year">View all transactions</button>'}</div>
  ${sum}`;
};
function yearSummary(ms) {
  const ovs = ms.map(m => MC.monthOverview(lib, m)), add = f => ovs.reduce((n, o) => n + f(o), 0);
  const ranges = MC.mergeRanges(ovs.map(o => o.coverage).filter(c => c.from != null).map(c => [c.from, c.to]));
  return `<section class="block"><h2 class="serif">${U.year} so far</h2>${gapNote(D.day(U.year, 1, 1), D.day(U.year, 12, 31))}
    <p class="muted small">Includes ${ranges.map(r => span(r[0], r[1])).join(' and ')} only: the days your statements cover.</p>
    <ul class="lines">${[['Money in', add(o => o.received)], ['Withdrawn from bank accounts', add(o => o.withdrawn)], ['Card purchases', add(o => o.groups.cardBuy.cents)], ['Paid outside my accounts', add(o => o.paidOut)], ['Bank fees', add(o => o.groups.fees.cents)], ['Moved between my accounts', add(o => o.movedOut)]]
      .map(([l, c]) => `<li><div class="line"><span class="ll">${l}</span><span class="la">${M.dollars(c)}</span></div></li>`).join('')}</ul></section>`;
}
const CMP = [['received', 'Money in'], ['withdrawn', 'Withdrawn from bank accounts'], ['cardBuy', 'Card purchases'], ['cardCredit', 'Card credits'], ['paidOut', 'Paid outside my accounts'], ['bills', 'Bills'], ['everyday', 'Everyday purchases'], ['cash', 'Cash withdrawals'], ['fees', 'Bank fees'], ['debt', 'Debt payments'],
  ['maybeBill', 'Bill or everyday?'], ['sentOut', 'Sent to other people'], ['unsorted', 'Not sorted yet'], ['moved', 'Moved between my accounts'], ['unknownOut', 'Destination unknown'], ['unknownIn', 'Source unknown']];
/** The figures a month shows, by line, so an answer or a comparison reads them the same way. */
function figures(ov) {
  const g = ov.groups, o = { received: ov.received, withdrawn: ov.withdrawn, paidOut: ov.paidOut, moved: ov.movedOut };
  for (const k of ['bills', 'everyday', 'cash', 'fees', 'debt', 'maybeBill', 'sentOut', 'unsorted', 'unknownOut', 'unknownIn', 'cardBuy', 'cardCredit']) o[k] = g[k].cents;
  return o;
}
const coveredDays = cov => MC.mergeRanges(cov.accounts.flatMap(a => a.ranges)).reduce((n, r) => n + r[1] - r[0] + 1, 0);
views.compare = () => {
  if (!lib.statements.length || !U.cmp) return views.year();
  const [a, b] = U.cmp, oa = MC.monthOverview(lib, a), ob = MC.monthOverview(lib, b), fa = figures(oa), fb = figures(ob);
  const da = coveredDays(oa.coverage), db = coveredDays(ob.coverage), daily = U.cmpDaily;
  const val = (f, k, d) => daily ? Math.round(f[k] / (d || 1)) : f[k];
  const diff = n => n === 0 ? '$0.00' : (n < 0 ? '−' : '+') + M.dollars(Math.abs(n));
  const uneven = [oa, ob].filter(o => !o.coverage.same);
  return `${back('year', String(D.year(b)))}
  <h1 class="serif">${monthWord(a)} vs ${monthWord(b)}</h1>
  <div class="row seg" role="group" aria-label="Show"><button data-act="cmpDaily" data-v="0" aria-pressed="${!daily}">Totals</button><button data-act="cmpDaily" data-v="1" aria-pressed="${!!daily}">Average per covered day</button></div>
  ${uneven.map(o => `<p class="pending">${monthWord(o.month)}: your accounts cover different days. ${o.coverage.accounts.map(x => `${esc(x.label)}: ${esc(x.text)}`).join(' · ')}</p>`).join('')}
  <div class="tablewrap"><table class="cmpm"><thead><tr><th>Category</th>
    <th>${monthWord(a)}<span class="muted small">${monthSpan(a)} · ${plural(da, 'day')} covered</span></th>
    <th>${monthWord(b)}<span class="muted small">${monthSpan(b)} · ${plural(db, 'day')} covered</span></th>
    <th>Difference<span class="muted small">${monthWord(b)} minus ${monthWord(a)}</span></th></tr></thead>
    <tbody>${CMP.filter(([k]) => fa[k] || fb[k]).map(([k, l]) => { const x = val(fa, k, da), y = val(fb, k, db);
      return `<tr><td>${l}</td><td>${M.dollars(x)}</td><td>${M.dollars(y)}</td><td>${diff(y - x)}</td></tr>`; }).join('')}</tbody></table></div>
  ${daily ? '' : da !== db ? `<p class="muted small">${monthWord(a)} has ${da} covered days and ${monthWord(b)} has ${db}, so totals can differ for that reason alone. Choose "Average per covered day" to compare pace.</p>` : ''}
  <div class="row monthfoot"><button data-act="viewMonth" data-v="${a}">Open ${monthWord(a)}</button><button data-act="viewMonth" data-v="${b}">Open ${monthWord(b)}</button></div>`;
};

// ---------- One month: confirmed figures only, quiet by default ----------
views.month = () => {
  if (!lib.statements.length) return emptyStart();
  const months = MC.monthsCovered(lib);
  if (U.month == null || !months.includes(U.month)) U.month = MC.latestMonth(lib);
  const keys = [...new Set(lib.statements.map(s => s.accountKey))];
  if (U.acct && !keys.includes(U.acct)) U.acct = '';
  const ov = MC.monthOverview(lib, U.month, U.acct || null), cov = ov.coverage, g = ov.groups;
  const i = months.indexOf(U.month), prev = months[i - 1], next = months[i + 1];
  const labelOf = k => MC.accountLabel(lib.statements.find(s => s.accountKey === k));
  const days = cov.from == null ? 0 : cov.to - cov.from + 1;
  const m0 = U.month, m1 = D.monthEnd(m0);
  const files = fileGroups().filter(f => f.st.some(s => s.periodStart <= m1 && s.periodEnd >= m0));
  const detail = (k, rows) => U.detail === k ? `<div class="detail">${txList(rows)}</div>` : '';
  const line = (k, label, cents, sub, rows, cls = '') => `<li class="${cls}"><button class="line ${U.detail === k ? 'on' : ''}" data-act="detail" data-v="${k}" aria-expanded="${U.detail === k}" ${rows.length ? '' : 'disabled'}>
      <span class="ll">${label}${sub ? `<span class="muted small">${sub}</span>` : ''}</span><span class="la">${M.dollars(cents)}${rows.length ? `<span class="chev" aria-hidden="true">${U.detail === k ? '⌄' : '›'}</span>` : ''}</span></button>${detail(k, rows)}</li>`;
  // Total withdrawn is every withdrawal on the statements. Under it: paid outside my accounts, moved between them, destination unknown.
  const paidParts = [['bills', 'Bills'], ['everyday', 'Everyday purchases'], ['cash', 'Cash withdrawals'], ['fees', 'Bank fees'], ['debt', 'Debt payments'], ['maybeBill', 'Bill or everyday?'], ['sentOut', 'Sent to other people'], ['unsorted', 'Not sorted yet']].filter(([k]) => g[k].cents);
  const inParts = g.unknownIn.cents ? [['income', 'Sorted'], ['unknownIn', 'Source unknown']].filter(([k]) => g[k].cents) : [];
  const byDate = rows => rows.slice().sort((a, b) => a.posted - b.posted);
  const paidRows = byDate(paidParts.flatMap(([k]) => g[k].rows)), movedOutRows = g.moved.rows.filter(t => t.amount < 0);
  const outRows = byDate([...paidRows, ...movedOutRows, ...g.unknownOut.rows]), inRows = byDate([...g.income.rows, ...g.unknownIn.rows]);
  const nq = MC.openQuestions(lib, U.month).length;
  U.year = D.year(U.month);
  markStep('month');
  const mon = monthWord(U.month), qs = MC.openQuestions(lib, U.month), sp = spendParts(ov);
  return `${back('reports', 'Reports')}
  ${importBox()}
  <p class="byline"><b>${esc(me().name)}</b><span class="muted small">Money Checker</span></p>
  <header class="mhead">
    <div class="mnav">
      <button class="icon" data-act="month" data-v="${prev ?? ''}" ${prev == null ? 'disabled' : ''} aria-label="Previous month">‹</button>
      <h1 class="serif">${D.monthName(U.month)}</h1>
      <button class="icon" data-act="month" data-v="${next ?? ''}" ${next == null ? 'disabled' : ''} aria-label="Next month">›</button>
    </div>
    <label class="acctsel"><span class="sr">Account</span><select data-chg="acct"><option value="">All accounts</option>${keys.map(k => `<option value="${k}" ${k === U.acct ? 'selected' : ''}>${esc(labelOf(k))}</option>`).join('')}</select></label>
  </header>
  <div class="covwrap"><p class="muted small">Monthly report · ${cov.line ? esc(cov.line) : cov.from == null ? esc(cov.text) : `${span(cov.from, cov.to)}${cov.full ? '' : ` · ${days} of ${daysIn(U.month)} days`}`}</p></div>
  ${findTop(`Find a charge in ${monthWord(U.month)}`)}
  ${reportOverview(ov, qs, sp)}
  <div class="row reportacts"><button data-act="findOpen" data-v="month">View all transactions</button>${U.walk == null ? `<button data-act="walk" data-v="${U.walkAt ?? 0}">${U.walkAt != null ? `Continue the walkthrough (${U.walkAt + 1} of 4)` : 'Walk me through my report'}</button>` : ''}</div>
  <section class="rsec" id="r-in">${walkGuide(0, ov, sp, qs)}<div class="spread"><h2 class="serif">Money in</h2><b class="rbig">${M.dollars(ov.received)}</b></div>
    <details ${U.detail === 'in' ? 'open' : ''}><summary>${inRows.length ? plural(inRows.length, 'deposit') : 'Nothing came in'}</summary>${txList(inRows)}</details></section>
  <section class="rsec" id="r-bills">${walkGuide(1, ov, sp, qs)}<div class="spread"><h2 class="serif">Bills</h2><b class="rbig">${M.dollars(g.bills.cents)}</b></div>
    ${g.bills.rows.length ? `<details ${U.detail === 'bills' ? 'open' : ''}><summary>See bills</summary>${txList(byDate(g.bills.rows))}</details>` : `<p class="muted small">No payment is marked as a bill yet.${g.maybeBill.cents ? ` ${M.dollars(g.maybeBill.cents)} may be one: it is in the red slice below.` : ''}</p>`}
    ${recLine(ov)}</section>
  <section class="rsec" id="r-spend">${walkGuide(2, ov, sp, qs)}<h2 class="serif">Spending habits</h2>${spendCircle(ov, sp)}${answerResult()}</section>
  <section class="rsec" id="needs">${walkGuide(3, ov, sp, qs)}<h2 class="serif">Questions</h2>
    ${qs.length ? `<p class="muted small">Optional. ${plural(qs.length, 'question')} the statements could not settle. An answer only moves an amount between lines, and your totals stay the same.</p>
      ${U.detail === 'qs' ? questionCard(qs, `Your ${mon} report`) : `<button data-act="detail" data-v="qs">Review ${plural(qs.length, 'question')}</button>`}` : `<p>Nothing. Every amount in ${mon} is sorted.</p>`}</section>
  <details class="rsec more" ${U.more ? 'open' : ''} data-toggle="more"><summary><h2 class="serif">Accounts, balances and changes</h2></summary>
    <h3>What I found</h3>${foundSection(ov, files)}
    <h3>Every amount</h3>
    ${ov.pending.length ? `<p class="pending">${ov.pending.map(p => esc(p.label)).join(', ')} ${ov.pending.length === 1 ? 'does' : 'do'} not add up to the PDF yet, so these figures may be off. <button class="link" data-act="rows" data-id="${esc(ov.pending[0].id)}">See why</button></p>` : ''}
    <ul class="lines totals">
      ${line('in', 'Money in', ov.received, inRows.length ? plural(inRows.length, 'deposit') : 'Nothing came in', inRows)}
      ${inParts.map(([k, label]) => line(k, label, g[k].cents, '', g[k].rows, 'subline')).join('')}
      ${line('out', 'Withdrawn from bank accounts', ov.withdrawn, outRows.length ? plural(outRows.length, 'withdrawal') : 'Nothing went out', outRows)}
      ${line('paid', 'Paid outside my accounts', ov.paidOut, '', paidRows, 'subline')}
      ${paidParts.map(([k, label]) => line(k, label, g[k].cents, '', g[k].rows, 'subline sub2')).join('')}
      ${movedOutRows.length || (!U.acct && g.moved.rows.length) ? line('moved', 'Moved between my accounts', ov.movedOut, '', U.acct ? movedOutRows : g.moved.rows, 'subline') : ''}
      ${g.unknownOut.cents ? line('unknownOut', 'Destination unknown', g.unknownOut.cents, '', g.unknownOut.rows, 'subline') : ''}
      ${U.acct && ov.movedIn ? line('movedIn', 'Moved in from my other accounts', ov.movedIn, '', g.moved.rows.filter(t => t.amount > 0)) : ''}
      ${g.cardBuy.rows.length ? line('cardBuy', 'Card purchases', g.cardBuy.cents, `${plural(g.cardBuy.rows.length, 'purchase')} · not withdrawn from a bank account`, byDate(g.cardBuy.rows)) : ''}
      ${g.cardCredit.rows.length ? line('cardCredit', 'Card credits', g.cardCredit.cents, 'Statement credits and refunds · not a payment from you', byDate(g.cardCredit.rows)) : ''}
      ${g.cardPay.rows.length && U.acct ? line('cardPay', 'Payments to this card', g.cardPay.cents, '', byDate(g.cardPay.rows)) : ''}
    </ul>
    <h3>What changed</h3>${changedSection(ov, prev)}
    <h3>How your accounts connect</h3>${connectSection(ov)}${standingMonth(ov)}
  </details>
  ${askOverlay(qs)}
  <div class="row monthfoot">
    ${prev != null ? `<button data-act="view" data-v="spend">Compare spending</button>` : ''}
    ${nq ? `<button data-act="startReview">Review ${monthWord(U.month)} <span class="count">${nq}</span></button>` : ''}
    <button data-act="view" data-v="patterns">Explore patterns</button>
  </div>`;
};

// ---------- Compare spending: the same days of this month and the month before, on the accounts that cover both ----------
views.spend = () => {
  if (!lib.statements.length) return emptyStart();
  if (U.month == null) U.month = MC.latestMonth(lib);
  const r = MC.compareSpending(lib, U.month, U.acct || null), sp = x => span(x[0], x[1]);
  markStep('compare');
  const top = `<button class="link back" data-act="view" data-v="month">‹ ${D.monthName(U.month)}${U.acct ? ` · ${esc(MC.accountLabel(lib.statements.find(s => s.accountKey === U.acct)))}` : ''}</button>
    <h1 class="serif">Compare spending</h1>`;
  if (!r.ok) return top + `<p class="pending">${esc(r.text)}</p>`;
  const wait = r.lines.find(l => l.k === 'waiting');
  const row = l => { const k = 'sc:' + l.k, open = U.detail === k;
    return `<tr class="${l.spend ? '' : 'notspend'}"><td><button class="link catbtn" data-act="detail" data-v="${k}" aria-expanded="${open}">${esc(l.title)} ${open ? '⌄' : '›'}</button></td><td>${M.dollars(l.a)}</td><td>${M.dollars(l.b)}</td><td>${signedDollars(l.diff)}</td></tr>
      ${open ? `<tr class="why"><td colspan="4">${whyList(l, r)}</td></tr>` : ''}`; };
  const spend = r.lines.filter(l => l.spend), other = r.lines.filter(l => !l.spend);
  const done = U.answered ? `<div class="answered" role="status"><p><b>${esc(U.answered.text)}</b> ${U.undo ? '<button class="link" data-act="undo">Undo</button>' : ''}</p></div>` : '';
  return `${top}
  ${done}
  <p class="cov">${esc(sp(r.curSpan))} vs ${esc(sp(r.prevSpan))}</p>
  <p class="muted small">${esc(r.text)}</p>
  <div class="obs"><div><p class="serif">${esc(r.headline)}</p>${r.wait ? `<p class="small"><b>${esc(r.wait)}</b></p>` : ''}
    ${r.cause ? `<p>${esc(r.cause)}</p><p>${r.evidence ? `<button class="link" data-act="tx" data-id="${esc(r.evidence.id)}">View statement entry</button> · ` : ''}<button class="link" data-act="detail" data-v="sc:${r.lead.k}">See every ${esc(r.lead.title.toLowerCase())} entry</button></p>` : ''}</div></div>
  ${r.note ? `<p class="muted small">${esc(r.note)}</p>` : ''}
  ${wait ? `<p><button data-act="startReview" data-month="${r.waitMonth ?? ''}">${r.waitMonth != null ? `Review ${monthWord(r.waitMonth)} payments` : 'Review payments'}</button></p>` : ''}
  <div class="tablewrap"><table class="cmpm spendcmp"><thead><tr><th>Spending</th><th>${esc(sp(r.prevSpan))}</th><th>${esc(sp(r.curSpan))}</th><th>Change</th></tr></thead>
    <tbody>${spend.map(row).join('')}<tr class="total"><td><b>Spent</b></td><td><b>${M.dollars(r.spentA)}</b></td><td><b>${M.dollars(r.spentB)}</b></td><td><b>${signedDollars(r.diff)}</b></td></tr></tbody>
    ${other.length ? `<tbody><tr class="sub"><th colspan="4">Excluded from this comparison</th></tr>${other.map(row).join('')}</tbody>` : ''}</table></div>
  <p class="muted small">Withdrawn from bank accounts: ${M.dollars(r.withdrawnA)} and ${M.dollars(r.withdrawnB)}. Moves between your accounts are not spending. ${r.cardPayCounted ? 'Card payments count as spending here, until the card statement is added.' : 'Payments to your cards are not spending.'} Amounts waiting for an answer may be.</p>
  <div class="row monthfoot"><button data-act="view" data-v="month">Back to ${monthWord(U.month)}</button><button data-act="view" data-v="paycheck">Compare by paycheck</button></div>`;
};
/** The merchants behind one line's change, each with its transactions from both periods. */
function whyList(l, r) {
  const ms = l.merchants, shown = ms.slice(0, 8), sp = x => span(x[0], x[1]);
  const entry = t => `<li class="entry"><span>${D.short(t.posted)}</span><span class="ea">${M.dollars(-t.amount)}</span><button class="link small" data-act="tx" data-id="${esc(t.id)}">View statement entry</button></li>`;
  return `<ul class="whylist">${shown.map(m => `<li><div class="wh"><b>${esc(m.name)}</b><span class="wd">${signedDollars(m.diff)}</span></div>
    <ul class="entries">${m.rows.map(entry).join('')}</ul></li>`).join('')}</ul>${ms.length > shown.length ? `<p class="muted small">${plural(ms.length - shown.length, 'more name')} with smaller changes.</p>` : ''}`;
}

// ---------- The monthly report: one finding first, then what was found, where money went, what changed, how accounts connect, what needs you ----------
/** What spending is made of, for the circle. "Needs an answer" is money that surely left as spending but whose category is open;
 * a possible move between your own accounts is not here, it stays out of spending until the statements show more. */
function spendParts(ov) {
  const g = ov.groups;
  const parts = [['bills', 'Bills', '#2f6f5e'], ['everyday', 'Everyday purchases', '#b8935a'], ['cash', 'Cash withdrawals', '#6b7f99'], ['debt', 'Debt payments', '#8a6fa8'],
    ['cardBuy', 'Card purchases', '#4f97a3'], ['fees', 'Bank fees', '#a19a8f']].map(([k, label, color]) => ({ k, label, color, cents: g[k].cents, rows: g[k].rows }));
  const needRows = [...g.maybeBill.rows, ...g.unsorted.rows];
  parts.push({ k: 'needs', label: 'Needs an answer', color: 'var(--bad)', cents: g.maybeBill.cents + g.unsorted.cents, rows: needRows, red: true });
  const list = parts.filter(p => p.cents > 0);
  return { list, total: list.reduce((n, p) => n + p.cents, 0), needs: list.find(p => p.red) || null };
}
function reportOverview(ov, qs, sp) {
  const cov = ov.coverage, when = cov.from == null ? '' : cov.full ? ` in ${monthWord(ov.month)}` : ` from ${D.short(cov.from)} to ${D.short(cov.to)}`;
  const spentRows = sp.list.flatMap(p => p.rows).filter(t => t.amount < 0), big = spentRows.slice().sort((a, b) => a.amount - b.amount)[0];
  return `<section class="overview-box"><p class="serif">You received ${M.dollars(ov.received)} and spent ${M.dollars(sp.total)}${when}.${big ? ` Your largest payment was ${M.dollars(-big.amount)} to ${esc(nameOf(big))}.` : ''}</p>
    ${sp.needs ? `<p class="small">${M.dollars(sp.needs.cents)} of that still needs a category. It is the red slice below.</p>` : ''}
    ${gapNote(ov.month, D.monthEnd(ov.month))}</section>`;
}
/** One line you can see without opening anything: a statement that does not add up, or a file that did not import. */
function gapNote(from, to) {
  const short = MC.findGaps(lib, from, to, U.acct || null).filter(g => g.kind === 'short'), wait = waiting();
  if (!short.length && !wait.length) return '';
  const parts = [...short.map(g => `${esc(g.label)} does not add up to its PDF (off by ${M.dollars(Math.abs(g.cents))}), so a line may be missing`),
    ...wait.map(w => `“${esc(w.name)}” did not import`)];
  return `<p class="pending small" role="status">These figures may be short: ${parts.join('; ')}. ${short.length ? `<button class="link" data-act="rows" data-id="${esc(short[0].statementId)}">See why</button>` : '<button class="link" data-act="view" data-v="files">See the file</button>'}</p>`;
}
function spendCircle(ov, sp) {
  if (!sp.total) return `<p class="muted">No spending in these days.</p>`;
  let at = 0;
  const slices = sp.list.map(p => { const size = p.cents / sp.total * 100, gap = sp.list.length > 1 ? 0.8 : 0;
    const c = `<circle cx="50" cy="50" r="40" pathLength="100" fill="none" stroke="${p.color}" stroke-width="14" stroke-dasharray="${Math.max(size - gap, 0.4)} ${100 - Math.max(size - gap, 0.4)}" stroke-dashoffset="${-at}" data-act="${p.red ? 'ask' : 'detail'}" data-v="${p.red ? '' : 'sp-' + p.k}" tabindex="-1"><title>${esc(p.label)} ${M.dollars(p.cents)}</title></circle>`;
    at += size; return c; }).join('');
  const groceries = sp.list.find(p => p.k === 'everyday');
  return `<p class="small">${groceries ? `Everyday purchases came to ${M.dollars(groceries.cents)} across ${plural(groceries.rows.length, 'purchase')}.` : ''}</p>
    <div class="ringwrap"><div class="ring"><svg viewBox="0 0 100 100" role="img" aria-label="Spending by category. Use the category buttons for details.">${slices}</svg>
      <div class="center"><b class="serif">${M.dollars(sp.total)}</b><span class="muted small">total spent</span></div></div>
      <div class="keys">${sp.list.map(p => `<button class="key ${p.red ? 'red' : ''}" data-act="${p.red ? 'ask' : 'detail'}" data-v="${p.red ? '' : 'sp-' + p.k}" aria-expanded="${U.detail === 'sp-' + p.k}">
        <span><i class="dot" style="background:${p.color}"></i>${esc(p.label)}</span><b>${M.dollars(p.cents)} ›</b></button>
        ${U.detail === 'sp-' + p.k ? `<div class="detail">${txList(p.rows.slice().sort((a, b) => a.posted - b.posted))}</div>` : ''}`).join('')}</div></div>`;
}
/** The first question about money in the red slice, asked on its own over the report. */
function askOverlay(qs) {
  if (!U.ask) return '';
  const sp = spendParts(MC.monthOverview(lib, U.month, U.acct || null)), ids = new Set(sp.needs ? sp.needs.rows.map(t => t.id) : []);
  const q = qs.find(x => x.rows.some(t => ids.has(t.id)));
  if (!q) { U.ask = false; return ''; }
  return `<div class="askwrap" role="dialog" aria-modal="true" aria-label="A question about the red slice"><div class="askbox">
    <div class="spread"><span class="muted small">${D.monthName(U.month)} · Needs an answer</span><button class="icon" data-act="askClose" aria-label="Close">✕</button></div>
    ${questionCard([q], 'One question')}</div></div>`;
}
const WALK_TO = ['r-in', 'r-bills', 'r-spend', 'needs'];
/** A scripted guide through this month's report, from this month's figures. Exit keeps the step, so you can come back to it. */
function walkGuide(i, ov, sp, qs) {
  if (U.walk !== i) return '';
  const g = ov.groups, ins = [...g.income.rows, ...g.unknownIn.rows], bills = g.bills.rows, ev = sp.list.find(p => p.k === 'everyday'), top = sp.list.filter(p => !p.red).sort((a, b) => b.cents - a.cents)[0];
  const text = [
    ins.length ? `You received ${M.dollars(ov.received)} in ${plural(ins.length, 'deposit')}. Open “${plural(ins.length, 'deposit')}” to check each date.` : 'No money came in on these days.',
    bills.length ? `Your bills came to ${M.dollars(g.bills.cents)}: ${bills.slice(0, 3).map(t => `${nameOf(t)} ${M.dollars(-t.amount)}`).join(', ')}${bills.length > 3 ? ' and more' : ''}. Open “See bills” for the dates.` : `No payment is marked as a bill yet.${g.maybeBill.cents ? ` ${M.dollars(g.maybeBill.cents)} may be one; it is in the red slice.` : ''}`,
    `You spent ${M.dollars(sp.total)}. ${top ? `${top.label} ${/s$/.test(top.label) ? 'were' : 'was'} the largest part, ${M.dollars(top.cents)}${top.k === 'everyday' && ev ? ` across ${plural(ev.rows.length, 'purchase')}` : ''}.` : ''} Tap a category to see what went into it.`,
    sp.needs ? `The red slice is ${M.dollars(sp.needs.cents)} that still needs a category. Tap it to choose, or finish and come back later.` : `Every payment is sorted. Spending is ${M.dollars(sp.total)}.`,
  ][i];
  return `<aside class="walk" aria-live="polite"><span class="muted small">Report walkthrough · ${i + 1} of 4</span><p>${esc(text)}</p>
    <div class="row">${i ? `<button data-act="walk" data-v="${i - 1}">Back</button>` : ''}<button class="pri" data-act="walk" data-v="${i < 3 ? i + 1 : 'done'}">${['Next: bills', 'Next: spending', 'Next: questions', 'Finish'][i]}</button><button class="link" data-act="walkExit">Exit</button></div></aside>`;
}
function foundSection(ov, files) {
  const cov = ov.coverage, status = k => { const s = lib.statements.filter(x => x.accountKey === k && x.periodStart <= D.monthEnd(ov.month) && x.periodEnd >= ov.month); return s.every(x => MC.accountStatus(lib, x).ok) ? 'balances match the PDF' : 'does not add up to the PDF yet'; };
  const missing = waiting();
  return `<ul class="found-list">${cov.accounts.filter(a => a.ranges.length).map(a => `<li><b>${esc(a.label)}</b> <span class="muted small">${esc(a.ranges.map(r => span(r[0], r[1])).join(' and '))} · ${status(a.key)}</span></li>`).join('')}</ul>
    ${cov.accounts.filter(a => !a.ranges.length).map(a => `<p class="muted small">${esc(a.label)} has no statement for ${monthWord(ov.month)}.</p>`).join('')}
    ${missing.map(w => `<p class="pending small">${esc(waitTitle(w))} didn't import, so it is not in this report. <button class="link" data-act="view" data-v="files">See it</button></p>`).join('')}
    <p class="muted small">From ${files.map(f => `<button class="link" data-act="openPdf" data-id="${esc(f.st[0].id)}">${esc(f.name)}</button>`).join(', ')}.</p>`;
}
function changedSection(ov, prev) {
  const one = MC.monthObservation(lib, ov).text;
  if (prev == null) return `<p>This is the first month here, so there is nothing to compare yet. ${esc(one)}</p>`;
  const r = MC.compareSpending(lib, ov.month, U.acct || null);
  if (!r.ok) { // one period so far: say what happened, then the one statement that would allow a comparison
    const gapsNeeded = MC.mergeRanges((r.excluded || []).flatMap(a => a.gaps.filter(g => g[1] < ov.month)));
    return `<p>${esc(one)}</p><p class="muted small">${gapsNeeded.length ? `To compare with ${monthWord(prev)}, add the statement that covers ${gapsNeeded.map(g => span(g[0], g[1])).join(' and ')}.` : esc(r.text)}</p>`;
  }
  return `<p><b>${esc(r.headline)}</b> ${esc(r.cause || '')}</p><p class="muted small">${esc(r.text)} ${esc(r.wait || '')}</p>
    <p>${r.evidence ? `<button class="link small" data-act="tx" data-id="${esc(r.evidence.id)}">See why</button> · ` : ''}<button class="link small" data-act="view" data-v="spend">See the full comparison</button>${lib.paydays.length > 1 ? ` · <button class="link small" data-act="view" data-v="paycheck">Compare paychecks</button>` : ''}</p>`;
}
function connectSection(ov) {
  const m0 = ov.month, m1 = D.monthEnd(m0), inM = t => t.posted >= m0 && t.posted <= m1, ko = ov.keyOf, mine = t => !U.acct || ko[t.statementId] === U.acct;
  const pairs = MC.transferPairs(lib).confirmed.filter(p => inM(p.out) && (mine(p.out) || mine(p.in)));
  const ms = MC.moveStatus(lib), oneSide = MC.allTxns(lib).filter(t => inM(t) && mine(t) && t.amount < 0 && ms[t.id] && ms[t.id].how !== 'matched');
  const lab = t => esc(MC.accountLabel(stmtOf(t)));
  const lines = [...pairs.map(p => p.how === 'statements'
      ? `I found the same ${M.dollars(-p.out.amount)} payment in ${lab(p.out)} and on your ${lab(p.in)}. <button class="link small" data-act="tx" data-id="${esc(p.out.id)}">See both entries</button>`
      : `${M.dollars(-p.out.amount)} moved from ${lab(p.out)} to ${lab(p.in)} on ${D.short(p.out.posted)}. <button class="link small" data-act="tx" data-id="${esc(p.out.id)}">See both entries</button>`),
    ...oneSide.map(t => `${M.dollars(-t.amount)} went to ${esc(MC.accountName(lib, ms[t.id].to))} on ${D.short(t.posted)}. Its statement is not here, so only this side is seen. <button class="link small" data-act="tx" data-id="${esc(t.id)}">See the entry</button>`)];
  if (!lines.length) return `<p>No money moved between your accounts in ${monthWord(m0)}.</p>`;
  const show = U.detail === 'connect' ? lines : lines.slice(0, 3);
  return `<ul class="found-list">${show.map(l => `<li>${l}</li>`).join('')}</ul>${lines.length > 3 ? `<button class="link small" data-act="detail" data-v="connect">${U.detail === 'connect' ? 'Show fewer' : `Show all ${lines.length}`}</button>` : ''}`;
}
/** Reports: every month, newest first, grouped by year. */
/** "Find a charge": type, press Enter or Find, and the list opens with the words already in the box. */
const findTop = label => `<form class="findtop" data-form="findTop" role="search"><label><span class="sr">${esc(label)}</span><input name="q" type="search" placeholder="Find a charge: name or amount" autocomplete="off" enterkeyhint="search"></label><button class="pri">Find</button></form>`;
views.reports = () => {
  if (!lib.statements.length) return emptyStart();
  return `<h1 class="serif">Reports</h1>
  ${findTop('Find any charge')}
  ${yearsOf().map(y => `<h2 class="serif">${y}</h2><ul class="months">${monthsOf(y).map(m => { const ov = MC.monthOverview(lib, m);
    return `<li><button class="monthrow" data-act="viewMonth" data-v="${m}"><span class="ll">${FOLDER}<span class="lt"><b class="serif">${monthWord(m)}</b><span class="muted small">${monthSpan(m)}</span></span></span>
      <span class="la small">Spent ${M.dollars(ov.spent)}</span>${chev}</button></li>`; }).join('')}</ul>`).join('')}`;
};

// ---------- All transactions: every row the statements hold, found by name, the bank's words or amount ----------
/** Opens on the report's own month (or year) and account. U.month and U.acct are not touched, so going back finds the report as it was. */
function openFind(scope, q = '') {
  if (U.view === 'txns' && U.find) { U.find = { ...U.find, q, scope }; U.tx = null; go('txns'); return; } // from a row inside the list: Back returns to the list
  const m = U.month ?? MC.latestMonth(lib);
  U.find = { q, scope, month: m, year: U.view === 'year' ? U.year : D.year(m), acct: U.view === 'year' ? '' : U.acct || '', from: ['year', 'recurring', 'reports'].includes(U.view) ? U.view : 'month' }; // the year summary has no account filter
  U.tx = null; go('txns');
  if (matchMedia('(pointer: fine)').matches) $('[data-inp=findQ]')?.focus(); // phones skip this: the keyboard would cover the list
}
const findWhen = f => f.scope === 'month' ? monthWord(f.month) : f.scope === 'year' ? String(f.year) : 'All imported dates';
/** The dates the list covers: the month or year, cut to the days your statements cover. */
function findRange(f) {
  const lo = Math.min(...lib.statements.map(s => s.periodStart)), hi = Math.max(...lib.statements.map(s => s.periodEnd));
  const [a, b] = f.scope === 'month' ? [D.monthStart(f.month), D.monthEnd(f.month)] : f.scope === 'year' ? [D.day(f.year, 1, 1), D.day(f.year, 12, 31)] : [lo, hi];
  return [Math.max(a, lo), Math.min(b, hi)];
}
/** The words you typed, highlighted where they matched. Amounts light up when the amount matched. */
function marked(text, q) {
  const words = MC.searchWords(q).filter(w => w.length > 1 && !/[_/]/.test(w)).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return esc(text);
  return String(text).split(new RegExp(`(${words.join('|')})`, 'gi')).map((p, n) => n % 2 ? `<mark>${esc(p)}</mark>` : esc(p)).join(''); // split the raw text, then escape each piece
}
let findTimer = null;
/** Where each page was scrolled when you left it, so an on-page back link lands in the same place, like browser Back. */
const lastY = new Map();
/** The sheet's PDF box is narrow (under 600px) on phones and small windows: the same test the drawing uses. */
const sheetNarrow = () => ($('#sheetPdf')?.clientWidth || (innerWidth < 760 ? innerWidth : Math.min(720, innerWidth * .5))) < 600;
/** After the sheet closes, the row that opened it has the focus again, so the keyboard keeps its place. */
const refocus = () => { const id = U.txFrom; U.txFrom = null; if (id) [...document.querySelectorAll('[data-act=tx]')].find(b => b.dataset.id === id)?.focus(); };
const amountHit = (t, q) => MC.searchWords(q).some(w => MC.amountHit(t, w)); // the engine's own words, so the highlight matches the search
function findRow(t, where, years, q = '') {
  const n = MC.displayName(t.head || t.description), s = stmtOf(t), w = where[t.id];
  return `<li><button class="tx fx ${t.id === U.tx ? 'on' : ''}" data-act="tx" data-id="${esc(t.id)}">
    <span class="td">${MC.searchWords(q).some(w => MC.dateHit(t, w)) ? `<mark>${D.short(t.posted)}</mark>` : D.short(t.posted)}${years ? `<span class="muted small">${D.year(t.posted)}</span>` : ''}</span>
    <span class="tn"><b>${marked(n.name, q)}</b>${n.confident ? `<span class="to">${marked(t.description, q)}</span>` : ''}
      <span class="fmeta"><span class="nw">${s ? esc(MC.accountLabel(s)) : ''}</span>${w ? `<span class="nw cat${w.label === 'Needs an answer' ? ' need' : ''}">${esc(w.label)}</span>` : ''}</span></span>
    <span class="tm">${amountHit(t, q) ? `<mark>${M.signed(t.amount)}</mark>` : M.signed(t.amount)}</span></button></li>`;
}
/** Rows with a month heading each time the month changes, when the list spans more than one month. */
function findList(rows, where, q) {
  const months = new Set(rows.map(t => D.monthStart(t.posted))), years = new Set(rows.map(t => D.year(t.posted))).size > 1;
  let cur = null;
  return `<ul class="txl">${rows.map(t => { const m = D.monthStart(t.posted), head = !q && months.size > 1 && m !== cur ? `<li class="mhd">${D.monthName(m)}</li>` : ''; cur = m; return head + findRow(t, where, years, q); }).join('')}</ul>`;
}
/** The count, the gaps and the rows. Typing in the search box redraws only this part, so the box keeps its focus. */
function findBody(f) {
  const [from, to] = findRange(f), rows = MC.findTxns(lib, { q: f.q, from, to, account: f.acct || null });
  const all = f.q ? MC.findTxns(lib, { from, to, account: f.acct || null }).length : rows.length;
  // Across months the newest charge comes first; inside one month the statement's own order stays.
  if (new Set(rows.map(t => D.monthStart(t.posted))).size > 1) rows.reverse();
  const shown = rows.slice(0, U.findMore || 200), where = MC.countedAs(lib, shown);
  const gaps = MC.findGaps(lib, from, to, f.acct || null), wait = waiting();
  // Two kinds: something could not be read (loud, first), and dates no statement covers yet (quiet).
  const bad = [...gaps.filter(g => g.kind === 'short').map(g => `<li>${esc(g.label)}, ${span(g.from, g.to)}: the lines I read differ from the PDF's balance by ${M.dollars(Math.abs(g.cents))}, so a line may be missing. <button class="link" data-act="rows" data-id="${esc(g.statementId)}">Check the statement</button></li>`),
    ...(wait.length ? [`<li>${wait.map(w => `“${esc(w.name)}”`).join(', ')} did not import, so ${wait.length === 1 ? 'its' : 'their'} transactions are not here. <button class="link" data-act="view" data-v="files">See ${wait.length === 1 ? 'it' : 'them'}</button></li>`] : [])];
  const quiet = gaps.filter(g => g.kind === 'days').map(g => `${esc(g.label)}: no statement for ${span(g.from, g.to)} yet`);
  return `${bad.length ? `<div class="gaps" role="status"><b>Something may be missing</b><ul>${bad.join('')}</ul></div>` : ''}<p class="muted small" role="status" aria-live="polite">${f.q ? `${plural(rows.length, 'match', 'matches')} of ${plural(all, 'transaction')}` : plural(rows.length, 'transaction')} · ${span(from, to)}</p>
    ${rows.length ? findList(shown, where, f.q) + (rows.length > shown.length ? `<p><button data-act="findMore">${rows.length - shown.length > 200 ? `Show 200 more of ${rows.length - shown.length}` : `Show ${rows.length - shown.length} more`}</button></p>` : '')
      : `<div class="findempty"><p><b>No transaction matches “${esc(f.q)}” in ${esc(findWhen(f))}${f.acct ? ' for this account' : ''}.</b></p>
        <p class="muted small">Try part of the name, or an amount such as 30.58.</p>
        <div class="row">${f.scope !== 'all' ? '<button data-act="findScope" data-v="all">Search all imported dates</button>' : ''}${f.acct ? '<button data-act="findAllAccts">Search all accounts</button>' : ''}</div></div>`}
    ${quiet.length ? `<p class="muted small">${quiet.join(' · ')}.</p>` : ''}`;
}
views.txns = () => {
  if (!lib.statements.length) return emptyStart();
  const f = U.find ||= { q: '', scope: 'month', month: U.month ?? MC.latestMonth(lib), year: D.year(MC.latestMonth(lib)), acct: '', from: 'month' };
  const keys = [...new Set(lib.statements.map(s => s.accountKey))], labelOf = k => MC.accountLabel(lib.statements.find(s => s.accountKey === k));
  const home = f.scope === 'year' ? 'year' : 'month'; // the menu names the range the list shows
  return `<button class="link back" data-act="findBack">‹ ${f.from === 'year' ? esc(String(f.year)) : f.from === 'recurring' ? 'Recurring payments' : f.from === 'reports' ? 'Reports' : esc(D.monthName(f.month))}</button>
  <h1 class="serif findh">All transactions</h1>
  <div class="findbar">
    <div class="row searchrow"><label class="search"><span class="sr">Search transactions</span><input type="search" data-inp="findQ" value="${esc(f.q)}" placeholder="Name or amount" autocomplete="off" enterkeyhint="search"></label><button class="link" data-act="findClear" ${f.q ? '' : 'hidden'}>Clear</button></div>
    <div class="row findopts"><label class="acctsel"><span class="sr">Dates</span><select data-chg="findScope">
        <option value="${home}" ${f.scope !== 'all' ? 'selected' : ''}>${esc(home === 'year' ? String(f.year) : D.monthName(f.month))}</option>
        <option value="all" ${f.scope === 'all' ? 'selected' : ''}>All imported dates</option></select></label>
      <label class="acctsel"><span class="sr">Account</span><select data-chg="findAcct"><option value="">All accounts</option>${keys.map(k => `<option value="${k}" ${k === f.acct ? 'selected' : ''}>${esc(labelOf(k))}</option>`).join('')}</select></label></div>
  </div>
  <div id="findBody">${findBody(f)}</div>`;
};

// ---------- Recurring payments: a label on rows you can already find. Paid means posted; anything ahead says "Expected around". ----------
function recLine(ov) {
  const r = MC.recurringMonth(lib, U.month, U.acct || null), mon = monthWord(U.month);
  if (!r.items.length) return '';
  const d = r.changed?.diff || 0;
  const lead = r.uncovered ? `No statement covers ${mon} yet.` : !r.paid.length && r.partial.length ? partialWords(r.partial, mon) : r.paid.length ? `${plural(r.paid.length, 'payment')} posted in ${mon}: ${M.dollars(r.total)}${d ? `, ${M.dollars(Math.abs(d))} ${d > 0 ? 'more' : 'less'} than in ${monthWord(U.month - 1)}` : ''}.` : `No recurring payment posted in ${mon}.`;
  const unmarked = !ov.groups.bills.cents && r.paid.some(x => needsCat(x.i));
  return `<div class="recline"><p><b>Recurring bills and subscriptions.</b> ${esc(lead)}${unmarked ? ' Found on your statements. None is marked as a bill yet, so they count under Needs an answer.' : ''}</p>
    <div class="row"><button data-act="view" data-v="recurring">See recurring payments</button>${r.ask.length ? `<button data-act="recAsk">Check ${plural(r.ask.length, 'charge')}</button>` : ''}</div></div>`;
}
/** "Everyday Checking ••214 is covered only through Dec 10." */
const partialWords = (list, mon) => list.map(p => p.through ? `${p.label} is covered only through ${D.short(p.through)}.` : `${p.label} has no statement for ${mon} yet.`).join(' ');
function recRows(rows) { const where = MC.countedAs(lib, rows); return `<ul class="txl">${rows.map(t => findRow(t, where, new Set(rows.map(x => D.year(x.posted))).size > 1)).join('')}</ul>`; }
function recDetail(i) {
  const yr = D.year(U.month), py = MC.paidInYear(i, yr);
  return `<div class="recdetail">
    <p class="small">${esc(i.word)} · ${esc(i.account)} · last charged ${D.short(i.last.posted)}</p>
    <p><b>Paid in ${yr}: ${M.dollars(py.cents)}</b> <span class="muted small">· ${plural(py.rows.length, 'charge')} found on your statements</span></p>
    ${i.perMonth ? `<p class="small">About ${M.dollars(i.perMonth)} a month at this rate.</p>` : ''}
    ${i.expected && i.status !== 'likely' ? `<p class="small">Expected around ${D.short(i.expected)}${D.year(i.expected) !== yr ? `, ${D.year(i.expected)}` : ''}. <span class="muted">From past charges, not a due date.</span></p>` : ''}
    ${needsCat(i) ? (bq => bq ? `<p class="small">On your report it counts under <b>Needs an answer</b>. Is it a bill?</p>
      <div class="row recconfirm"><button class="pri" data-act="answer" data-q="${esc(bq.id)}" data-v="yes">It is a bill</button><button data-act="answer" data-q="${esc(bq.id)}" data-v="no">Not a bill</button></div>`
      : `<p class="small">On your report it still counts under <b>Needs an answer</b>. <button class="link" data-act="view" data-v="month">Answer it on the report</button></p>`)(MC.openQuestions(lib).find(q => q.type === 'bill' && q.rows.some(r => i.rows.some(x => x.id === r.id)))) : ''}
    ${i.status === 'likely' ? `<div class="row recconfirm"><button class="pri" data-act="recAnswer" data-k="${esc(i.key)}" data-v="${i.freq}">Yes, ${esc(i.word.toLowerCase())}</button><button data-act="recAnswer" data-k="${esc(i.key)}" data-v="once">No, it does not repeat</button></div>` : ''}
    ${i.perYear && i.status !== 'likely' ? `<p class="small muted">Estimated yearly cost: ${M.dollars(i.perYear)}. An estimate, not a charge.</p>` : ''}
    ${recRows(i.rows)}
    <div class="row"><button class="link small" data-act="findMerchant" data-q="${esc(i.name.toLowerCase())}">Find these in All transactions</button>
      <button class="link small" data-act="recAnswer" data-k="${esc(i.key)}" data-v="once">Not a recurring payment</button></div></div>`;
}
/** The charge still waits for "Is it a bill?" on the report: say so here too, so the two pages agree. */
const needsCat = i => { const t = i.rows[i.rows.length - 1]; return MC.countedAs(lib, [t])[t.id]?.label === 'Needs an answer'; };
function recItem(i, cents, when, list = '') {
  const id = list + i.key, open = U.recOpen === id; // the same merchant can sit in two lists; each opens on its own
  return `<li><button class="recrow ${open ? 'on' : ''}" data-act="recOpen" data-v="${esc(id)}" aria-expanded="${open}">
    <span class="tn"><b>${esc(i.name)}</b><span class="fmeta"><span class="nw">${esc(i.word)}</span>${i.status === 'likely' ? '<span class="nw muted">not confirmed</span>' : ''}<span class="nw">${esc(i.account)}</span>${when ? `<span class="nw">${when}</span>` : ''}${needsCat(i) ? '<span class="nw cat need">needs a category</span>' : ''}</span></span>
    <span class="tm">${M.dollars(cents)}<span class="chev" aria-hidden="true">${open ? '⌄' : '›'}</span></span></button>${open ? recDetail(i) : ''}</li>`;
}
function recAsk(i) {
  const two = i.status === 'likely', varies = i.status === 'varies', ds = [...new Set(i.rows.map(t => D.short(t.posted)))], mon = ds.length > 2 ? `${ds.slice(0, -1).join(', ')} and ${ds[ds.length - 1]}` : ds.join(' and ');
  const q = two ? `${esc(i.name)} charged ${M.dollars(i.cents)} on ${mon}. Does it renew ${esc(i.word.toLowerCase())}?`
    : varies ? `${esc(i.name)} charged on ${mon}, at uneven times. Is it a bill that repeats?`
    : i.status === 'unsteady' ? `${esc(i.name)} charged on ${mon}, ${esc(i.word.toLowerCase())}, with different amounts. Does it repeat?` : `Does this ${M.dollars(i.cents)} ${esc(i.name)} charge renew?`;
  const btn = (v, l, pri) => `<button ${pri ? 'class="pri"' : ''} data-act="recAnswer" data-k="${esc(i.key)}" data-v="${v}">${l}</button>`;
  return `<li class="recask"><p>${i.skipped ? '<span class="muted small">You skipped this. </span>' : ''}${q}</p>
    <div class="row">${two || i.status === 'unsteady' ? btn(i.freq, `Yes, ${esc(i.word.toLowerCase())}`, true) : varies ? btn('varies', 'Yes, timing varies', true) : `${btn('monthly', 'Every month')}${btn('quarterly', 'Every 3 months')}${btn('yearly', 'Every year')}`}${btn('once', varies || two || i.status === 'unsteady' ? 'No, it does not repeat' : 'No, only once')}${i.skipped ? '' : btn('skip', 'Skip')}</div>
    <details class="raw"><summary>See ${i.rows.length === 1 ? 'the charge' : `the ${i.rows.length} charges`}</summary>${recRows(i.rows)}</details></li>`;
}
views.recurring = () => {
  if (!lib.statements.length) return emptyStart();
  if (U.month == null) U.month = MC.latestMonth(lib);
  const r = MC.recurringMonth(lib, U.month, U.acct || null), mon = monthWord(U.month);
  const done = U.answered && !U.recUndo ? `<div class="answered rectoast" role="status"><p><b>${esc(U.answered.text)}</b> ${U.undo ? '<button class="link" data-act="undo">Undo</button>' : ''} <button class="link" data-act="toastClose" aria-label="Close">✕</button></p></div>`
    : U.recUndo ? `<div class="answered rectoast" role="status"><p><b>${esc(U.recUndo.text)}</b> <button class="link" data-act="recUndo">Undo</button> <button class="link" data-act="toastClose" aria-label="Close">✕</button></p></div>` : '';
  return `<button class="link back" data-act="backTo" data-v="month">‹ ${esc(D.monthName(U.month))}</button>
  <h1 class="serif">Recurring payments</h1>
  <p class="muted small">Bills and subscriptions that repeat on your statements${U.acct ? `, ${esc(MC.accountLabel(lib.statements.find(s => s.accountKey === U.acct)))} only` : ''}. Each one stays in its own spending line, so nothing counts twice.</p>
  ${done}
  ${r.partial.length ? `<p class="pending small">${esc(partialWords(r.partial, mon))} Charges after that date are not here yet.</p>` : ''}
  <section class="rsec"><div class="spread"><h2 class="serif">Paid in ${mon}</h2><b class="rbig">${M.dollars(r.total)}</b></div>
    ${r.paid.length ? `<ul class="reclist">${r.paid.map(x => { const nx = r.expected.find(e => e.i.key === x.i.key); return recItem(x.i, x.cents, `paid ${D.short(x.rows[x.rows.length - 1].posted)}${nx ? ` · next around ${D.short(nx.on)}` : ''}`); }).join('')}</ul>` : `<p class="muted small">${r.uncovered ? `No statement covers ${mon} yet.` : r.partial.length ? '' : `No recurring payment posted in ${mon}.`}</p>`}

    ${r.paid.length && r.expected.length ? '<p class="muted small">“Next around” comes from past charges. Statements print no due dates.</p>' : ''}
    ${r.paid.some(x => x.i.status === 'likely') ? '<p class="muted small">“Not confirmed” means I saw a steady gap only twice. It counts here. Open it to confirm.</p>' : ''}</section>
  ${r.expected.some(e => !r.paid.some(x => x.i.key === e.i.key)) ? `<section class="rsec"><h2 class="serif">Expected next</h2><p class="muted small">From past charges. A statement shows no due dates, so these are estimates.</p>
    <ul class="reclist">${r.expected.filter(e => !r.paid.some(x => x.i.key === e.i.key)).map(x => recItem(x.i, x.i.cents, `around ${D.short(x.on)}`, 'next:')).join('')}</ul></section>` : ''}
  ${r.changed && (r.changed.text || r.changed.reasons.length || (!r.partial.length && r.changed.missing.length)) ? `<section class="rsec"><h2 class="serif">What changed</h2>${r.changed.text ? `<p class="serif lead">${esc(r.changed.text)}</p>` : ''}
    ${r.partial.length ? '' : r.changed.missing.map(t => `<p class="pending small">${esc(t)}</p>`).join('')}
    <ul class="whylist">${r.changed.reasons.map((x, n) => `<li><p>${esc(x.text)} <button class="link small" data-act="recWhy" data-v="${n}" aria-expanded="${U.recWhy === n}">${U.recWhy === n ? 'Hide the charges' : 'See the charges'}</button></p>${U.recWhy === n ? recRows(x.rows) : ''}</li>`).join('')}</ul></section>` : ''}
  ${r.unsure.some(i => i.status !== 'likely') ? `<section class="rsec" id="recask"><h2 class="serif">Not sure yet</h2><p class="muted small">Optional. These are not counted above. Your answer only labels them, and every one stays in All transactions either way.</p>
    <ul class="asklist">${r.unsure.filter(i => i.status !== 'likely').map(recAsk).join('')}</ul></section>` : ''}
  ${r.answered.length ? `<details class="rsec more"><summary><h2 class="serif">Your answers</h2></summary><ul class="lines">${r.answered.map(a => `<li class="spread"><span>${esc(a.name)} · ${a.said === 'once' ? 'not recurring' : esc(MC.FREQ_WORD[a.said]?.toLowerCase() || 'timing varies')}</span><button class="link" data-act="recAgain" data-k="${esc(a.key)}">Ask me again</button></li>`).join('')}</ul></details>` : ''}`;
};

// ---------- Cash minus card debt: the number, the change and the dates first; the balances one tap away ----------
const wholeDollars = c => '$' + M.plain(Math.round(Math.abs(c) / 100) * 100).replace(/\.00$/, '');
const signedWhole = c => (c < 0 ? '−' : '') + wholeDollars(c);
function standingMonth(ov) {
  if (U.acct) return ''; // one account alone is not "cash minus card debt"
  const r = MC.standing(lib, ov.month); if (r.empty) return '';
  const mon = monthWord(ov.month), amt = wholeDollars(r.change), open = U.detail === 'standing';
  const title = r.withCards ? `Cash minus card debt in ${mon}` : `Cash in your bank accounts in ${mon}`;
  const change = r.change === 0 ? 'No change' : r.withCards ? `Cash minus card debt ${r.change > 0 ? 'rose' : 'fell'} ${amt} using the balances available.` : `${r.change > 0 ? 'Up' : 'Down'} ${amt} through ${D.short(r.endDate)}.`;
  const dates = r.withCards ? r.dates : `Through ${D.short(r.endDate)}`;
  return `<section class="stand month-stand" aria-label="${esc(title)}">
    <div class="eyebrow">${esc(title)}</div>
    <div class="asof">${esc(dates)}</div>
    <div class="startend"><div><span class="muted small">${D.short(r.startDate)}</span><b>${signedWhole(r.start)}</b></div><span class="arrow" aria-hidden="true">→</span><div><span class="muted small">${r.same ? D.short(r.endDate) : 'Latest'}</span><b class="bigend">${signedWhole(r.end)}</b></div></div>
    <p class="say"><b class="${r.change >= 0 ? 'up' : 'down'}">${esc(change)}</b></p>
    ${r.left.map(a => `<p class="muted small">${esc(a.name)} is left out until you add a ${mon} statement.</p>`).join('')}
    <button class="link small" data-act="detail" data-v="standing" aria-expanded="${open}">${open ? 'Hide balances' : 'See balances'}</button>
    ${open ? `<ul class="rows chg">${r.accounts.map(a => `<li><span class="n">${esc(a.label)}</span><span class="a ${a.change > 0 ? 'up' : a.change < 0 ? 'down' : ''}">${a.change < 0 ? '−' : a.change > 0 ? '+' : ''}${M.dollars(Math.abs(a.change))}</span>
      <span class="d">${owedWords(a.start, a.card)} → ${owedWords(a.end, a.card)} · ${D.short(r.startDate)} to ${D.short(a.endDate)}</span></li>`).join('')}</ul>
      ${r.withCards ? '<p class="muted small">Owing less on a card counts as a gain.</p>' : ''}` : ''}
  </section>`;
}
const owedWords = (c, card) => card ? `${M.dollars(Math.abs(c))} ${c <= 0 ? 'owed' : 'credit'}` : M.dollars(c);
function standingNow() {
  if (!lib.statements.length) return '';
  const r = MC.standing(lib), open = U.detail === 'standingNow', neg = r.net < 0;
  const row = a => `<li><span class="n">${esc(a.label)}</span><span class="a">${a.card ? owedWords(a.cents, true) : M.dollars(a.cents)}</span><span class="d">${D.short(a.date)}</span></li>`;
  return `<section class="stand" aria-label="Cash minus card debt">
    <div class="eyebrow">Cash minus card debt</div>
    <div class="big ${neg ? 'neg' : ''}">${signedWhole(r.net)}</div>
    <div class="asof">From your latest statements · ${r.from === r.to ? D.short(r.to) : `${D.short(r.from)} to ${D.short(r.to)}`} · ${plural(r.accounts.length, 'account')}</div>
    <p class="say">${neg ? `You owe ${wholeDollars(r.net)} more on cards than you have in cash.` : `You have ${wholeDollars(r.net)} more cash than card debt.`}</p>
    <div class="meter ${neg ? 'neg' : ''}" aria-hidden="true"><i class="cash" style="flex:${Math.max(r.cash, 0)}"></i><i class="owe" style="flex:${r.owed};min-width:${r.owed ? 6 : 0}px"></i></div>
    <div class="legend"><span><b>${wholeDollars(r.cash)}</b> cash</span><span><b>${wholeDollars(r.owed)}</b> on cards</span></div>
    ${r.stale.map(a => `<p class="pending small">${esc(a.label)} is from ${D.short(a.date)}, more than a month before the others. Add its newer statement for a closer number.</p>`).join('')}
    <button class="link small" data-act="detail" data-v="standingNow" aria-expanded="${open}">${open ? 'Hide balances' : 'See balances'}</button>
    ${open ? `<div class="cols"><div class="col"><h3>Cash</h3><ul class="rows">${r.accounts.filter(a => !a.card).map(row).join('')}</ul></div>
      ${r.accounts.some(a => a.card) ? `<div class="col"><h3>Credit cards</h3><ul class="rows">${r.accounts.filter(a => a.card).map(row).join('')}</ul></div>` : ''}</div>
      <p class="muted small">Only accounts with a statement here are counted. ${fileButton('Add a statement', '')}</p>` : ''}
  </section>`;
}

// ---------- Patterns: interpretations and paycheck comparisons, one click deeper ----------
views.patterns = () => {
  if (!lib.statements.length) return emptyStart();
  if (U.month == null) U.month = MC.latestMonth(lib);
  const ov = MC.monthOverview(lib, U.month, U.acct || null), g = ov.groups, obs = MC.monthObservation(lib, ov);
  const bars = ['bills', 'everyday', 'cash', 'fees', 'debt', ...(g.maybeBill.cents ? ['maybeBill'] : [])].filter(k => g[k].cents).sort((a, b) => g[b].cents - g[a].cents);
  const pct = sharesOf(bars.map(k => g[k].cents)), detail = (k, rows) => U.detail === k ? `<div class="detail">${txList(rows)}</div>` : '';
  return `<button class="link" data-act="view" data-v="month">← ${D.monthName(U.month)}</button>
  <h1 class="serif">Patterns in ${D.monthName(U.month)}</h1>
  <div class="obs"><p class="serif">${esc(obs.text)}</p>${obs.rows.length ? `<button class="link" data-act="detail" data-v="obs" aria-expanded="${U.detail === 'obs'}">${U.detail === 'obs' ? 'Hide' : `Show the ${plural(obs.rows.length, 'transaction')}`}</button>` : ''}</div>
  ${detail('obs', obs.rows)}
  <section class="went"><div class="spread"><h2 class="serif">Where your money went</h2><span class="la">Spent ${M.dollars(ov.spent)}</span></div>
    <ul class="bars">${bars.map((k, i) => `<li><button class="bar b-${k === 'maybeBill' ? 'maybe' : k} ${U.detail === k ? 'on' : ''}" data-act="detail" data-v="${k}" aria-expanded="${U.detail === k}">
      <span class="bl">${k === 'maybeBill' ? 'Unclassified · bill or everyday' : MC.GROUP_TITLE[k]}<span class="muted small"> · ${plural(g[k].rows.length, 'transaction')} · ${pct[i] || '<1'}%</span></span>
      <span class="ba">${M.dollars(g[k].cents)}</span><span class="track"><span class="fill" style="width:${(ov.spent ? g[k].cents / ov.spent * 100 : 0).toFixed(1)}%"></span></span></button>${detail(k, g[k].rows)}</li>`).join('')}</ul>
    <p class="muted small">Money sent to other people and moves between your accounts are not spending.</p></section>
  <section class="pays">${paySlices(ov)}</section>
  <p><button data-act="view" data-v="paycheck">Compare paychecks</button></p>`;
};

const monthQs = () => MC.openQuestions(lib, U.month);
/** After the month's last answer: done, unless a paycheck it compares with still has bills to confirm. */
function lastLine(month) {
  const cov = MC.monthCoverage(lib, month), whole = cov.full;
  const others = MC.openQuestions(lib).filter(q => D.monthStart(q.t.posted) !== month);
  const done = whole ? `That was the last question. ${monthWord(month)} is counted.` : `That was the last question for ${span(cov.from, cov.to)}.`;
  return `<p><b>${done}</b>${others.length ? ` ${plural(others.length, 'question')} from other months wait on Accounts. <button class="link" data-act="startReview">Review them ›</button>` : ''}</p>`;
}
/** One paycheck so far: what came in on payday, what was spent, what is left. */
function sliceMoney(p, month) {
  const { c, all } = derive(), cy = p.cycle, to = cy.end ?? cy.seenThrough;
  const rows = all.filter(t => t.posted >= cy.start && t.posted <= to), tt = MC.totals(rows, c);
  const pay = tt.by.paycheck, other = tt.by.otherIn, spent = tt.by.bill + tt.by.flexible + tt.by.debt, sent = tt.by.transfer;
  if (!pay) return '';
  if (!p.spent && to > D.monthEnd(month)) return `<div class="small">${M.dollars(pay)} paycheck on ${D.short(cy.start)} · nothing spent ${span(p.from, p.to)} · the rest is in ${monthWord(D.monthEnd(month) + 1)}</div>`;
  const open = t => c.maybeMoved.has(t.id) || c.ownOpen.has(t.id) || c.unsure.has(t.id);
  const waiting = rows.filter(open).reduce((n, t) => n + Math.abs(t.amount) / (c.maybeMoved.has(t.id) ? 2 : 1), 0);
  const share = Math.min(100, Math.round(spent * 100 / (pay + other)));
  const otherRows = rows.filter(t => t.amount > 0 && MC.kind(c, t) === 'otherIn' && !c.internal.has(t.id));
  const otherName = otherRows.length === 1 ? `${nameOf(otherRows[0]).toLowerCase()} (${MC.accountLabel(stmtOf(otherRows[0]))})` : 'other money in';
  return `<div class="small">${M.dollars(pay)} paycheck${other ? ` + ${M.dollars(other)} ${esc(otherName)}` : ''} · ${M.dollars(spent)} spent${cy.isOpen ? ' so far' : ''}${sent ? ` · ${M.dollars(sent)} sent to others` : ''}${waiting ? ` · <b>Left: ${signedDollars(tt.net)}</b> before the ${M.dollars(waiting)} you have not sorted${answerLink(rows.filter(open), '· Answer it ›')}` : ` · <b>${signedDollars(tt.net)} left${cy.isOpen ? ` through ${D.short(cy.seenThrough)}` : ''}</b>`}</div>
    <span class="track" title="${share}% of this paycheck spent"><span class="fill" style="width:${share}%"></span></span><span class="muted small">${share}% of this paycheck spent${cy.isOpen ? ' so far' : ''}</span>`;
}
/** The paycheck from an earlier month whose days this month runs on, with what it brought in. */
function coveringPay(ov) {
  if (!lib.paydays.length) return null;
  const s = MC.monthPaychecks(lib, ov).find(p => p.cycle.start < ov.month);
  if (!s) return null;
  const { c, all } = derive(), inCents = all.filter(t => t.posted === s.cycle.start && MC.kind(c, t) === 'paycheck').reduce((n, t) => n + t.amount, 0);
  return inCents ? { cycle: s.cycle, inCents } : null;
}
/** "$100.00 out of Everyday Checking and into Savings: the same money" — so two rows never read as twice the money. */
function pendingWords(rows) {
  const c = MC.classifier(lib), pair = rows.filter(t => c.maybeMoved.has(t.id)), own = rows.filter(t => c.ownOpen.has(t.id)), unsure = rows.filter(t => c.unsure.has(t.id));
  const acct = t => MC.accountLabel(stmtOf(t)).replace(/ ••\d+$/, '');
  const parts = [];
  if (pair.length >= 2) { const o = pair.find(t => t.amount < 0), i = pair.find(t => t.amount > 0); if (o && i) parts.push(`${M.dollars(-o.amount)} left ${acct(o)} on ${D.short(o.posted)}. ${M.dollars(i.amount)} reached ${acct(i)} on ${D.short(i.posted)}`); }
  for (const t of unsure) parts.push(`${M.dollars(-t.amount)} to ${nameOf(t)}: the bank does not say what kind of payment it is`);
  for (const t of own) parts.push(`${M.dollars(Math.abs(t.amount))} ${t.amount < 0 ? 'to' : 'from'} an account number you have not named`);
  return parts.join('. ') + '. I count it nowhere until you say.';
}
/** "everyday purchases $52.32 more" for the month's paycheck compare, to show when an answer moves it. */
function cmpWords(month) {
  if (!lib.paydays.length) return null;
  const { c, all, cycles } = derive(), sl = MC.monthPaychecks(lib, MC.monthOverview(lib, month)), last = sl[sl.length - 1];
  if (!last || last.index < 1) return null;
  const cmp = MC.compare(cycles[last.index - 1], cycles[last.index], all, c), w = (v, n) => `${n} ${M.dollars(Math.abs(v))} ${v >= 0 ? 'more' : 'less'}`;
  return `${w(cmp.change('bill'), 'bills now')}, ${w(cmp.change('flexible'), 'everyday purchases')}. Spent stays ${M.dollars(Math.abs(cmp.outChange))} ${cmp.outChange >= 0 ? 'more' : 'less'}`;
}
/** A link that opens the exact question about these rows, wherever it is in the list. */
function answerLink(rows, label = 'Answer it now ›') {
  const q = MC.openQuestions(lib).find(x => x.rows.some(r => rows.some(t => t.id === r.id)));
  if (!q) return '';
  const onCard = U.view === 'month' && MC.openQuestions(lib, U.month).length > 0;
  if (onCard) return '';
  const here = U.view === 'month' && MC.openQuestions(lib, U.month).some(x => x.id === q.id);
  return ` <button class="link small" data-act="${here ? 'focusQ' : 'startReview'}" data-q="${esc(q.id)}">${label}</button>`;
}
function importLine() {
  if (!U.lastImport?.length) return '';
  const st = lib.statements.filter(s => U.lastImport.includes(s.id)); if (!st.length) return '';
  const sum = MC.importSummary(lib, st), bad = sum.accounts.filter(a => !a.status.ok);
  return `${esc(sum.institution)}, ${span(sum.start, sum.end)}. ${bad.length ? `<span class="flagbg">${bad.length} of ${sum.accounts.length} accounts need a look.</span> <button class="link" data-act="view" data-v="accounts">Review statements</button>. ` : 'Every balance matches the PDF. '}`;
}

/** One question at a time: what happened, then buttons named for what they do. */
function questionCard(qs, heading) {
  const focus = qs.findIndex(x => x.id === U.qFocus);
  if (focus > 0) qs = [qs[focus], ...qs.slice(0, focus), ...qs.slice(focus + 1)];
  const q = qs[0], t = q.t, skipped = qs.filter(x => x.later).length;
  const b = (v, label, cls = '') => `<button class="${cls}" data-act="answer" data-q="${esc(q.id)}" data-v="${esc(v)}">${label}</button>`;
  const cards = MC.accountList(lib).filter(a => (!a.imported || a.type === 'card') && (q.type === 'loan' ? a.type === 'loan' : a.type === 'card') && (!q.fits || q.fits.includes(a.ref)));
  const mine = MC.accountList(lib).filter(a => a.ref !== 'imp:' + stmtOf(t).accountKey);
  let buttons = '';
  if (q.type === 'bill') buttons = b('yes', 'Count as a bill', 'pri') + b('no', 'Everyday purchase');
  if (q.type === 'invest') buttons = b('yes', `Yes, my ${esc(q.name)} account`, 'pri') + b('no', 'No, it was spending');
  if (q.type === 'pair') buttons = b('yes', 'Yes, I moved it', 'pri') + b('no', 'No, they are separate');
  if (q.type === 'pairpick') buttons = q.options.map((o, i) => b('pick:' + o.id, esc(MC.accountLabel(stmtOf(o))), i ? '' : 'pri')).join('') + b('neither', 'Neither');
  if (q.type === 'payroll') buttons = b('yes', 'Yes, that is my paycheck', 'pri') + b('no', 'No');
  if (q.type === 'card' || q.type === 'loan') {
    const word = q.type === 'card' ? 'card' : 'loan';
    const sug = cards.find(a => a.ref === q.suggestion);
    const issuer = q.issuer?.length ? q.issuer.map(MC.titled).join(' ') : q.group;
    buttons = (sug ? b('acct:' + sug.ref, `Yes, ${esc(sug.name)}`, 'pri') : '') + cards.filter(a => a !== sug).map(a => b('acct:' + a.ref, esc(a.name))).join('')
      + `<button class="${sug || cards.length ? '' : 'pri'}" data-act="qnew" aria-expanded="${U.qnew === q.id}">${cards.length ? `A different ${word}` : q.sure ? `My ${esc(issuer)} card` : `Yes, it is my ${word}`}</button>` + (q.sure ? b('othercard', 'Someone else\'s card') : b('notdebt', `No, not a ${word} payment`)) + (cards.length ? '' : `<p class="muted small wide">Next: its name and last 4 digits.</p>`);
    if (q.type === 'card' && !q.sure && !q.fits) buttons = q.billish // the title asks what it was, so the buttons answer that, cards on file or not
      ? b('bill', 'Yes, a bill', 'pri') + `<button data-act="qnew" aria-expanded="${U.qnew === q.id}">No, a card payment</button>` + b('notdebt', 'No, everyday spending')
      : b('bill', 'A bill', 'pri') + `<button data-act="qnew" aria-expanded="${U.qnew === q.id}">A card payment</button>` + b('notdebt', 'Everyday purchase');
    // The bank says it is a card payment: first ask if it was your card, then which one (cards on file, or add one).
    if (q.type === 'card' && q.fits) buttons = cards.map((a, i) => b('acct:' + a.ref, esc(a.name), i ? '' : 'pri')).join('');
    else if (q.type === 'card' && q.sure) buttons = U.qyes === q.id
      ? cards.map(a => b('acct:' + a.ref, esc(a.name))).join('') + (U.qnew === q.id ? '' : `<button data-act="qnew">Add a card</button>`)
      : `<button class="pri" data-act="qyes" data-q="${esc(q.id)}">Yes, my ${esc(q.issuerName)} card</button>` + b('othercard', 'No, someone else\'s card');
    if (U.qnew === q.id) buttons += newAccountForm(q, q.sure && q.issuer?.length ? `${issuer} card` : q.group, word === 'card' ? 'card' : 'loan', `Save ${word}`);
  }
  if (q.type === 'own') {
    // Several transfers to one account number: list each one, ticked. One answer covers the ticked ones; unticked ones stay open.
    const many = q.items.length > 1, off = U.ownOff || new Set();
    const list = many ? `<ul class="picklist wide">${q.items.map(i => `<li><label class="pick"><input type="checkbox" data-chg="ownpick" value="${esc(i.t.id)}" ${off.has(i.t.id) ? '' : 'checked'}>
        <span class="pl"><b>${M.dollars(Math.abs(i.t.amount))}</b> · ${D.short(i.t.posted)} · ${i.dir === 'out' ? 'from' : 'into'} ${esc(i.acct)}</span></label></li>`).join('')}</ul>
      <p class="muted small wide">${q.choices ? 'Untick any that went to a different account. They stay open.' : 'Untick any that are not yours. They stay open.'}</p>` : '';
    buttons = list + (U.qnew === q.id ? newAccountForm(q, `Account ••${q.digits.slice(-4)}`, 'savings', 'Save account')
      : q.choices ? q.choices.map(ref => b('acct:' + ref, esc(MC.accountName(lib, ref)))).join('') /* none filled: the app does not lean toward either account */ + `<button data-act="qnew">Another account of mine</button>` + b('others', "No, someone else's")
      : q.match ? b('acct:' + q.match, `Yes, ${esc(MC.accountName(lib, q.match))}`, 'pri') + `<button data-act="qnew">Another account of mine</button>` + b('others', 'No, someone else')
      : b('mine', many ? 'Yes, they are mine' : 'Yes, it is mine', 'pri') + b('others', many ? "No, someone else's" : 'No, someone else or a payment'));
  }
  if (q.type === 'cardpick') {
    // Tick the payments you know went to this card. Unticked ones stay open; nothing is guessed from the word "Chase".
    buttons = `<form class="stack wide" data-form="cardpick" data-q="${esc(q.id)}"><ul class="picklist">${q.items.map(i => `<li><label class="pick"><input type="checkbox" name="id" value="${esc(i.t.id)}" ${q.items.length === 1 ? 'checked' : ''}>
        <span class="pl"><b>${M.dollars(-i.t.amount)}</b> · ${D.short(i.t.posted)} · from ${esc(i.from)}</span></label>
        <details class="why small"><summary>Why is this open?</summary><p class="muted">${esc(i.why)}</p></details></li>`).join('')}</ul>
      <div class="row"><button class="pri">${q.items.length === 1 ? `Yes, link it to this card` : 'Link the ones I ticked'}</button>${b('unsure', "I'm not sure")}${fileButton('Add another statement', '')}</div></form>`;
  }
  if (q.type === 'which') {
    buttons = `<select data-qsel="${esc(q.id)}" aria-label="Account"><option value="">Choose my account…</option>${mine.map(a => `<option value="${esc(a.ref)}">${esc(a.name)}</option>`).join('')}</select>`
      + b('others', q.dir === 'out' ? 'Someone else or a payment' : 'Someone else');
  }
  return `<section class="qcard" aria-label="Questions">
    <div class="spread small"><span class="muted">${esc(heading)}</span>${heading === 'One question' ? '' /* asked alone from the red slice: no count */ : `<span class="muted">${qs.length} left in ${(r => r != null ? monthWord(r) : 'all months')(U.reviewMonth ?? (U.view === 'month' ? U.month : null))}${skipped ? ` · ${skipped} skipped` : ''}</span>`}</div>
    <h2 class="serif">${esc(q.title)}</h2>
    <p class="muted small">${esc(q.sub)}</p>
    <div class="row">${buttons}</div>
    <div class="spread small"><details class="raw"><summary>View statement entry</summary><p>“${esc(t.description)}”${q.other ? `<br>“${esc(q.other.description)}”` : ''}</p><button class="link" data-act="tx" data-id="${esc(t.id)}">Show it on the PDF</button></details>
      <span class="row"><button class="link" data-act="skip" data-q="${esc(q.id)}">${q.later ? 'Decide later' : 'Skip for now'}</button></span></div>
  </section>`;
}
function newAccountForm(q, name, type, label) {
  return `<form class="row newacct" data-form="qnew" data-q="${esc(q.id)}">
    <label>Name <input type="text" name="name" value="${esc(name)}" maxlength="40" required></label>
    <label>Type <select name="type">${Object.entries(MC.ACCOUNT_TYPES).filter(([k]) => k !== 'person').map(([k, v]) => `<option value="${k}" ${k === type ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label>Last 4 digits <span class="muted small">of ${esc(name)} (optional${type === 'card' ? ', they are on the card' : ''}; they tell two ${type === 'loan' ? 'loans' : type === 'card' ? 'cards' : 'accounts'} apart)</span> <input type="text" name="last4" inputmode="numeric" maxlength="4" size="5" value="${esc((q.digits || '').slice(-4))}"></label>
    <button class="pri">${label}</button><button type="button" class="link" data-act="qnewCancel">Cancel</button></form>`;
}
/** After an answer: one short line saying where the money moved, with Undo. Totals never change, only their parts. */
const PARTS = CMP.filter(([k]) => !['received', 'withdrawn', 'paidOut'].includes(k)).concat([['income', 'Sorted deposits']]);
function answerResult() {
  const r = U.answered; if (!r || r.month !== U.month) return '';
  const now = figures(MC.monthOverview(lib, r.month, U.acct || null)); now.income = now.received - now.unknownIn; r.snap.income ??= r.snap.received - r.snap.unknownIn;
  const down = PARTS.filter(([k]) => now[k] < r.snap[k]), up = PARTS.filter(([k]) => now[k] > r.snap[k]);
  const line = !r.plain && down.length === 1 && up.length === 1 ? `Moved ${M.dollars(r.snap[down[0][0]] - now[down[0][0]])} from ${down[0][1]} to ${up[0][1]}.` : r.text;
  return `<div class="answered" role="status"><p><b>${esc(line)}</b> ${U.undo ? '<button class="link" data-act="undo">Undo</button>' : ''}</p>
    ${r.nameAcct && lib.accounts.some(a => a.id === r.nameAcct && a.name === 'My account') ? `<form class="row small" data-form="nameAcct" data-id="${esc(r.nameAcct)}"><label>Name it (optional) <input type="text" name="name" placeholder="House Fund" maxlength="40"></label><button>Save name</button></form>` : ''}
    ${r.changed ? `<details class="small changeone"><summary>Change one</summary><ul class="entries">${r.changed.map(id => txById(id)).filter(Boolean).map(t => `<li class="entry"><span>${D.short(t.posted)}</span><span class="ea">${M.dollars(Math.abs(t.amount))}</span><button class="link small" data-act="reopen" data-id="${esc(t.id)}">Not this one</button></li>`).join('')}</ul></details>` : ''}
    ${r.remember ? `<p class="small muted">${esc(r.remember)} ${r.thisTime ? '<button class="link" data-act="thisTime">This time only</button>' : ''}${r.billAll ? `<button class="link" data-act="billAll">Count every ${esc(r.billAll.name)} payment as a bill</button>` : ''}</p>` : ''}</div>`;
}

function paySlices(ov) {
  const head = `<h2 class="serif">Paychecks in ${monthWord(ov.month)}</h2>`;
  const payQ = MC.openQuestions(lib, ov.month).find(q => q.type === 'payroll');
  if (!lib.paydays.length) return head + (payQ
    ? `<p class="muted">Is the ${M.dollars(payQ.t.amount)} from ${esc(nameOf(payQ.t))} on ${D.short(payQ.t.posted)} your paycheck? Answer it and I will split ${monthWord(ov.month)} by paycheck.</p>`
    : `<p class="muted">No deposit repeats yet. <button class="link" data-act="view" data-v="paycheck">Add your paydays</button> to split ${monthWord(ov.month)} by paycheck.</p>`);
  const slices = MC.monthPaychecks(lib, ov);
  if (!slices.length) return head + `<p class="muted">No payday touches ${monthWord(ov.month)}. <button class="link" data-act="view" data-v="paycheck">Change paydays</button></p>`;
  const first = slices[0];
  const before = ov.coverage.from != null && ov.coverage.from < first.from ? `<p class="muted small">${span(ov.coverage.from, first.from - 1)} come before your first payday, so they are in no paycheck.</p>` : '';
  return head + summaryLine(slices) + `<ul class="slices">${slices.map(p => `<li>
      <div class="spread"><span><b>${p.cycle.label}</b> <span class="muted">· ${span(p.from, p.to)} in ${monthWord(ov.month)}</span></span></div>
      ${sliceMoney(p, ov.month)}
      <div class="small">${p.biggestBill ? `Largest bill: ${esc(nameOf(p.biggestBill))} ${M.dollars(-p.biggestBill.amount)} on ${D.short(p.biggestBill.posted)}` : (lb => lb.length ? `<span class="flagword">${plural(lb.length, 'possible bill')} to confirm</span>${answerLink(lb.flatMap(b => b.rows), '›')}` : '<span class="muted">No bill in these days</span>')(MC.likelyBills(lib, p.rows))}${p.notes.length ? ` · <span class="muted">${esc(p.notes.join(' · '))}</span>` : ''}</div>
      <button class="link small" data-act="openCycle" data-i="${p.index}">Open the full ${esc(p.cycle.label)}</button></li>`).join('')}</ul>${before}`;
}
/** The latest paycheck in this month against the one before, on the same number of days. Only with confirmed paydays. */
function summaryLine(slices) {
  const { c, all, cycles } = derive(), last = slices[slices.length - 1], i = last.index, cy = cycles[i];
  // On a month the paycheck runs past, its days in the next month would not belong here.
  if (i < 1 || (cy.end ?? cy.seenThrough) > D.monthEnd(slices[0].from)) return '';
  const cmp = MC.compare(cycles[i - 1], cy, all, c);
  return `<div class="paysum"><p>${esc(cmp.headline)} ${openBills([cycles[i - 1], cy])}</p><button class="pri" data-act="openCycle" data-i="${i}">Compare paychecks</button></div>`;
}

/** Open bill questions in the paychecks compared: they change the split between bills and everyday, never the total spent. */
function openBills(cys) {
  const qs = MC.openQuestions(lib).filter(q => q.type === 'bill');
  const per = cys.map(cy => ({ cy, qs: qs.filter(q => q.rows.some(r => r.posted >= cy.start && r.posted <= (cy.end ?? cy.seenThrough))) })).filter(o => o.qs.length);
  if (!per.length) return '';
  const n = new Set(per.flatMap(o => o.qs.map(q => q.id))).size;
  return `<span class="flagword">This can change: ${per.map(o => `${plural(o.qs.length, `${o.cy.label.replace(' paycheck', '')} charge`)} might be ${o.qs.length === 1 ? 'a bill' : 'bills'}.`).join(' ')}</span> <button class="link" data-act="startReview" data-q="${esc(per[0].qs[0].id)}">Answer ${plural(n, 'question')}</button>`;
}

// ---------- Transaction source: beside the list on a wide screen, full screen on a phone ----------
function sheet() {
  const t = U.tx && txById(U.tx); if (!t) return '';
  const s = stmtOf(t), n = MC.displayName(t.head || t.description), row = s.rows.find(r => r.id === t.id);
  const tp = MC.transferPairs(lib), pair = tp.confirmed.find(p => p.out.id === t.id || p.in.id === t.id);
  const other = pair ? (pair.out.id === t.id ? pair.in : pair.out) : null;
  const q = MC.openQuestions(lib).find(x => x.rows.some(r => r.id === t.id));
  const link = MC.linkQuestions(lib).find(x => x.t.id === t.id && x.link);
  const cardPair = pair?.how === 'statements', title = cardPair ? `Payment to ${MC.accountLabel(stmtOf(pair.in))}` : n.name;
  return `<aside class="sheet" role="dialog" aria-modal="false" aria-label="Source of ${esc(title)}">
    <div class="spread"><h2 class="serif" tabindex="-1">${esc(title)}</h2><button class="icon" data-act="closeTx" aria-label="Close">✕</button></div>
    <p><b>${M.signed(t.amount)}</b> · ${D.withWeekday(t.posted)} · ${esc(MC.accountLabel(s))}</p>
    <div class="bankline"><span class="muted small">The bank's line</span><p>${esc(D.iso(row.posted).slice(5))} · ${esc(t.description)} · ${M.signed(row.amount)}${row.printedBalance != null ? ` · balance ${M.plain(row.printedBalance)}` : ''}</p></div>
    <p class="small">${(() => { const w = MC.countedAs(lib, [t])[t.id], tr = /TRANSFER\s+(?:TO|FROM)\s*:\s*X+(\d{4})/i.exec(t.description), k = MC.findTxns(lib, { q: tr ? `transfer ${tr[1]}` : n.name.toLowerCase() }).length - 1;
      return `${w ? `Counts as <b>${esc(w.label)}</b> in ${monthWord(t.posted)}.` : ''}${k > 0 ? ` <button class="link" data-act="toOther">${k === 1 ? 'One other time' : `${k} other times`} below</button>` : ''}`; })()}</p>
    ${other && pair.how === 'statements' ? `<div class="pairbox"><b>I found this payment on both statements.</b>
      <div class="pair2"><div><span class="muted small">Left ${esc(MC.accountLabel(stmtOf(pair.out)))}</span><b>${M.dollars(-pair.out.amount)}</b><span>${D.withWeekday(pair.out.posted)}</span><span class="muted small">“${esc(pair.out.description)}”</span></div>
        <div><span class="muted small">Paid to ${esc(MC.accountLabel(stmtOf(pair.in)))}</span><b>${M.dollars(pair.in.amount)}</b><span>${D.withWeekday(pair.in.posted)}</span><span class="muted small">“${esc(pair.in.description)}”</span></div></div>
      <p class="muted small">${pair.in.posted === pair.out.posted ? 'Both on the same day.' : `The card shows it ${plural(Math.abs(pair.out.posted - pair.in.posted), 'day')} ${pair.in.posted < pair.out.posted ? 'before' : 'after'} the bank.`}</p>
      <div><button class="link" data-act="tx" data-id="${esc(other.id)}">Show the other line</button> · <button class="link small" data-act="unpair" data-out="${esc(pair.out.id)}">Not the same payment</button></div></div>`
    : other ? `<div class="pairbox"><b>The same ${M.dollars(-pair.out.amount)} left ${esc(MC.accountLabel(stmtOf(pair.out)))} on ${D.short(pair.out.posted)} and arrived in ${esc(MC.accountLabel(stmtOf(pair.in)))} on ${D.short(pair.in.posted)}.</b>
      <div><button class="link" data-act="tx" data-id="${esc(other.id)}">Show the other line</button> <span class="muted small">· both statement entries matched${pair.how === 'auto' ? ' by amount, date and account number' : ', and you confirmed it'}</span></div>
      ${pair.how === 'you' ? `<button class="link small" data-act="unpair" data-out="${esc(pair.out.id)}">Not a transfer after all</button>` : ''}</div>` : ''}
    ${link ? `<div class="pairbox"><b>${link.dir === 'out' ? (MC.isOwnRef(lib, link.link.account) ? 'Went to' : 'Paid to') : 'Came from'} ${esc(MC.accountName(lib, link.link.account))}</b>
      <p class="muted small">${link.link.remembered ? 'Known from an earlier answer.' : 'You confirmed this account.'}${MC.isOwnRef(lib, link.link.account) ? ` The ${t.amount < 0 ? 'deposit' : 'withdrawal'} is not on a statement here yet, so the two entries are not matched.` : ''}</p>
      <form class="row" data-form="linkOne" data-id="${esc(t.id)}"><select name="acct" aria-label="Change account">${accountOptions(link.link.account)}</select><button>Change</button></form></div>` : ''}
    ${!q && MC.numberOf(t) && (link || MC.saidNotOwn(lib, t)) ? `<div class="pairbox">${link ? '' : `<b>You said this went to someone else.</b>`}<p class="small"><button class="link" data-act="reopen" data-id="${esc(t.id)}">Not this one</button> <span class="muted">asks about this transfer again on its own. Your other answers stay.</span></p></div>` : ''}
    ${q ? `<div class="pairbox"><b>${esc(q.title)}</b><button class="link small" data-act="closeTx">Answer it on the page</button></div>` : ''}
    <div class="pdfwrap tall" id="sheetPdf" tabindex="0" aria-label="PDF page, scrolls"><p class="muted small pad">Loading the PDF…</p></div>
    ${(U.zoomIn ?? sheetNarrow()) ? '<p class="muted small">Swipe sideways in the page to see the amount.</p>' : ''}<button class="link small" data-act="zoom">${(U.zoomIn ?? sheetNarrow()) ? 'Fit the whole page' : 'Zoom in to read'}</button>
    <div class="spread small"><span class="muted">PDF page ${t.page} · ${period(s)}</span><button class="link" data-act="reviewRow" data-id="${esc(t.id)}" data-s="${esc(s.id)}">Open the whole statement</button></div>
    ${(() => { const w = MC.countedAs(lib, [t])[t.id], tr = /TRANSFER\s+(?:TO|FROM)\s*:\s*X+(\d{4})/i.exec(t.description), q = tr ? `transfer ${tr[1]}` : n.name.toLowerCase();
      const others = MC.findTxns(lib, { q }).filter(x => x.id !== t.id), shown = others.slice(-6); // the most recent other times
      return `<div class="othertimes" id="othertimes"><span class="muted small">${others.length ? `${others.length === 1 ? 'One other time' : `${others.length} other times`} on your statements` : 'The only time on your statements'}</span>
        ${others.length ? `<div class="chips">${shown.map(x => `<button class="chip" data-act="tx" data-id="${esc(x.id)}">${D.short(x.posted)}${D.year(x.posted) !== D.year(t.posted) ? ` ${D.year(x.posted)}` : ''} · ${M.signed(x.amount)}</button>`).join('')}</div>` : ''}
        ${others.length ? `<button class="link small" data-act="findMerchant" data-q="${esc(q)}">See all ${others.length + 1} in All transactions</button>` : ''}</div>`; })()}
  </aside>`;
}

// ---------- Accounts ----------
views.accounts = () => {
  if (!lib.statements.length) return emptyStart();
  const list = MC.accountList(lib), qs = MC.openQuestions(lib, U.review ? U.reviewMonth : null), conns = MC.connections(lib);
  if (U.month == null) U.month = MC.latestMonth(lib);
  const back = U.reviewFrom === 'month' ? D.monthName(U.month) : U.reviewFrom === 'patterns' ? 'Patterns' : 'All accounts';
  let html = U.reviewFrom ? `<button class="link back" data-act="endReview">‹ ${back}</button>` : '';
  const scope = U.reviewMonth != null ? monthWord(U.reviewMonth) : 'all months';
  html += `<h1 class="serif">${U.review ? `Review ${scope}` : 'Accounts'}</h1>`;
  if (U.review && qs.length) html += `<p class="muted small">Optional. An answer only sorts an amount. Your totals stay the same.</p>` + answerResultAll() + questionCard(qs, `Review ${scope}`);
  else if (U.review) html += answerResultAll() + `<p>Nothing left to review in ${scope}.</p><p><button class="pri" data-act="endReview">${U.reviewFrom ? `Back to ${esc(back)}` : 'Done'}</button></p>`;
  else {
    html += answerResultAll() + standingNow();
    const kinds = {}; for (const q of qs) kinds[q.kindWord] = (kinds[q.kindWord] || 0) + 1;
    // Accounts first. The questions are one optional row under them; the full list folds away.
    const cta = qs.length ? `<section class="reviewcta"><div class="spread"><div><b>Review transactions · ${plural(qs.length, 'question')}</b><span class="muted small">Optional. ${(e => e.slice(0, 3).map(([k, n]) => plural(n, k)).join(', ') + (e.length > 3 ? ' and more' : ''))(Object.entries(kinds).sort((a, b) => b[1] - a[1]))}.</span></div><button class="pri" data-act="startReview" data-all="1">Review</button></div>
      <details class="qall" ${U.qall ? 'open' : ''} data-toggle="qall"><summary>See all ${qs.length}</summary><ul class="acctlist">${qs.map(q => `<li><div><b>${esc(q.short)}</b>${q.later ? '<span class="muted small">skipped for now</span>' : ''}</div><button data-act="startReview" data-q="${esc(q.id)}">Answer</button></li>`).join('')}</ul></details></section>`
      : `<p class="muted">Nothing to review. Every transaction is sorted.</p>`;
    html += `<ul class="acctlist">${list.map(a => {
      if (a.imported) {
        const st = a.statements, last = st[st.length - 1], status = MC.accountStatus(lib, last);
        return `<li><div><b>${esc(a.name)}</b><span>${M.dollars(last.closing)}${a.type === 'card' ? (last.closing <= 0 ? ' owed' : ' credit') : ''} <span class="muted small">on ${D.short(last.periodEnd)} · ${status.ok ? (last.rows.length ? 'matches the PDF' : 'no activity') : esc(status.word.toLowerCase())}</span></span></div>
          <button data-act="rows" data-id="${esc(last.id)}">View statement</button></li>`;
      }
      const paid = conns.filter(e => e.to === a.ref), got = conns.filter(e => e.from === a.ref), open = U.openConn === a.ref;
      const total = l => l.reduce((n, e) => n + e.cents, 0);
      return `<li><div><b>${esc(a.name)}</b><span class="muted small">${esc(MC.ACCOUNT_TYPES[a.type] || 'Account')} · found through payments${paid.length ? ` · paid ${M.dollars(total(paid))} from ${esc([...new Set(paid.map(e => e.fromName))].join(', '))}` : ''}${got.length ? ` · sent ${M.dollars(total(got))}` : ''}</span>
        ${a.type === 'card' || a.type === 'loan' ? `<span class="muted small">Balance and ${a.type === 'card' ? 'purchases' : 'interest'}: ${a.type} statement needed</span>` : ''}</div>
        <button data-act="conn" data-v="${esc(a.ref)}" aria-expanded="${open}">${open ? 'Hide' : 'View payments'}</button>
        ${open ? `<div class="detail wide">${txList([...paid, ...got].flatMap(e => e.rows))}</div>` : ''}</li>`;
    }).join('')}</ul>`;
    html += cta;
    html += answeredNumbersBox(); // feature: answered account numbers. Cut: delete this line and answeredNumbersBox().
    const moves = conns.filter(e => e.from.startsWith('imp:') && e.to.startsWith('imp:'));
    if (moves.length) html += `<section class="block"><h2 class="serif">Moved between your accounts</h2><ul class="lines">${moves.map(e => { const k = e.from + '>' + e.to;
      return `<li><button class="line ${U.openConn === k ? 'on' : ''}" data-act="conn" data-v="${esc(k)}"><span class="ll">${esc(e.fromName)} → ${esc(e.toName)}<span class="muted small">${span(Math.min(...e.rows.map(t => t.posted)), Math.max(...e.rows.map(t => t.posted)))} · ${plural(e.rows.length / 2, 'transfer')} · not spending</span></span><span class="la">${M.dollars(e.cents)}</span></button>
        ${U.openConn === k ? `<div class="detail">${txList(e.rows)}</div>` : ''}</li>`; }).join('')}</ul></section>`;
  }
  html += statementReview();
  return html;
};
/** Account numbers you answered, each with "Ask me again" so a wrong answer is easy to take back. */
function answeredNumbersBox() {
  const list = MC.answeredNumbers(lib); if (!list.length) return '';
  return `<section class="block"><h2 class="serif">Account numbers you answered</h2><ul class="acctlist">${list.map(e => `<li><div><b>••${esc(e.k)} · ${e.mine ? `your ${e.refs.map(r => esc(MC.accountName(lib, r).replace(/ ••\d+$/, ''))).join(' and ')}` : "someone else's"}</b>
    <span class="muted small">${plural(e.rows.length, 'transfer')} · ${M.dollars(e.rows.reduce((n, t) => n + Math.abs(t.amount), 0))} · ${span(e.rows[0].posted, e.rows[e.rows.length - 1].posted)}</span></div>
    <button data-act="forgetNumber" data-v="${esc(e.k)}">Ask me again</button></li>`).join('')}</ul></section>`;
}
function answerResultAll() {
  const r = U.answered; if (!r) return '';
  const keep = U.month; U.month = r.month; const html = answerResult(); U.month = keep; return html;
}
function statementReview() {
  const s = stmt(); if (!s) return '';
  const list = MC.txns(lib, s), diff = MC.difference(lib, s);
  const twice = diff ? list.find(t => Math.abs(t.amount) * 2 === Math.abs(diff)) : null;
  const rows = U.onlyFlagged ? list.filter(t => t.needsReview || t.edited) : list;
  const t = list.find(x => x.id === U.rowId) || null;
  return `<section class="block" id="review"><h2 class="serif">Review statement · ${esc(MC.accountLabel(s))}</h2><p class="muted small">${period(s)} · ${plural(s.pageCount, 'page')}</p>
    <div class="grid2"><div class="stack">
    <div class="box" id="recon">
      <span class="tag">Verify totals</span>
      <div class="spread"><div class="big">${diff === 0 ? 'Balances · difference $0.00' : `<span class="flagbg">Off by ${M.dollars(diff)}</span>`}</div>
        ${s.reviewed ? '<span class="pill ok">Reviewed</span>' : `<button class="pri" data-act="markReviewed" ${diff ? 'disabled title="The statement must balance first."' : ''}>Mark reviewed</button>`}</div>
      <div class="muted small">Opening ${M.dollars(s.opening)} + activity = ${M.dollars(MC.computedClosing(lib, s))} · statement says ${M.dollars(s.closing)}</div>
      ${twice ? `<div class="muted small">${M.dollars(diff)} is exactly twice one row (${D.short(twice.posted)} ${esc(twice.description)}, ${M.dollars(Math.abs(twice.amount))}). It may be in the wrong direction.</div>` : ''}
      ${!s.rows.length ? `<div class="small">${esc(MC.accountStatus(lib, s).detail)}</div>` : ''}
    </div>
    <div class="box">
      <div class="spread"><span class="tag">Transactions</span>
        <label class="row small"><input type="checkbox" data-chg="onlyFlagged" ${U.onlyFlagged ? 'checked' : ''}> Only rows that need review or were edited</label></div>
      <div class="scrollx"><table class="t rows"><thead><tr><th>Posted</th><th>Description</th><th class="r">Amount</th><th>Page</th><th></th></tr></thead><tbody>
      ${rows.map(x => `<tr class="${x.needsReview ? 'flag' : ''} ${x.id === U.rowId ? 'sel' : ''}">
        <td>${D.short(x.posted)}</td><td>${esc(x.description)}${x.needsReview ? ' · ' + esc(MC.FLAG_WORDS[x.flags[0]]) : ''}</td>
        <td class="r">${M.signed(x.amount)}</td>
        <td><button class="link" data-act="row" data-id="${esc(x.id)}" aria-label="Show ${esc(x.description)} on page ${x.page}">p${x.page} ↗</button></td>
        <td>${x.needsReview ? `<button data-act="row" data-id="${esc(x.id)}">Fix</button>` : x.edited ? '<span class="pill pick">Edited</span>' : ''}</td></tr>`).join('') || `<tr><td colspan="5" class="muted">${s.rows.length ? 'No rows need review.' : 'This statement has no rows.'}</td></tr>`}
      </tbody></table></div>
    </div></div>
    <div class="stack">
      <div class="box" id="pdfBox">
        <b>${t ? `PDF page ${t.page} · ${esc(t.description)} outlined` : 'PDF page 1'}</b>
        <div class="pdfwrap" id="pdfWrap"><p class="muted small pad">Loading the PDF…</p></div>
        <div class="muted small">${t ? esc(t.hint || 'This is the line the row came from.') : 'Press a page link on any row to outline its line here.'}</div>
      </div>
      ${t ? fixBox(s, t) : ''}
    </div></div></section>`;
}

function fixBox(s, t) {
  const row = s.rows.find(r => r.id === t.id);
  const f = U.fix ||= { dir: t.amount >= 0 ? 'moneyIn' : 'moneyOut', amount: M.plain(t.amount), date: D.iso(t.posted) };
  return `<div class="box" id="fixBox">
    <b>Fix row · ${D.short(row.posted)} ${esc(row.description)}</b>
    ${t.needsReview ? `<div><b>${esc(t.flags.map(x => MC.FLAG_WORDS[x]).join(' · '))}</b></div>` : ''}
    <div class="row">Direction <span class="toggle" role="group" aria-label="Direction">
      <button data-act="dir" data-v="moneyOut" aria-pressed="${f.dir === 'moneyOut'}">Money out</button><button data-act="dir" data-v="moneyIn" aria-pressed="${f.dir === 'moneyIn'}">Money in</button></span></div>
    <div class="row"><label>Amount <input type="text" inputmode="decimal" size="10" value="${esc(f.amount)}" data-inp="fixAmount"></label>
      <label>Posted <input type="date" value="${f.date}" data-inp="fixDate"></label></div>
    <div class="row"><button class="pri" data-act="saveFix">Save fix</button>${t.edited ? '<button data-act="undoFix">Undo my fix</button>' : ''}
      <span class="muted small">Read as ${M.signed(row.amount)} on ${D.short(row.posted)}</span></div>
    <div class="muted small">Your fix is kept if you import this PDF again.</div>
  </div>`;
}

// ---------- Statements ----------

// ---------- Statements ----------
views.statements = () => {
  const byFile = new Map();
  for (const s of lib.statements) { const k = s.pdfKey || s.id; if (!byFile.has(k)) byFile.set(k, []); byFile.get(k).push(s); }
  return `<h1 class="serif">Statements</h1>
  <div class="row">${fileButton('Add a bank statement PDF')}${!lib.statements.length && window.MC_SAMPLES ? '<button data-act="samples" data-v="cu">Try made-up statements</button>' : ''}</div>
  ${[...byFile.values()].reverse().map(st => { const sum = MC.importSummary(lib, st);
    return `<section class="block"><div class="spread"><h2 class="serif">${esc(sum.institution)} · ${span(sum.start, sum.end)}, ${D.year(sum.end)}</h2>
      <span class="row"><button data-act="openPdf" data-id="${esc(st[0].id)}">Open the PDF</button><button data-act="viewMonth" data-v="${sum.latestMonth}">See ${monthWord(sum.latestMonth)}</button></span></div>
      <ul class="acctlist">${sum.accounts.map(a => { const s = st.find(x => x.id === a.id), fixes = s.rows.filter(r => lib.edits[r.id]).length;
        return `<li><div><b>${esc(a.label)}</b><span class="muted small">${plural(a.rows, 'transaction')} · ${a.status.ok ? (a.rows ? 'matches the PDF' : 'no activity') : esc(a.status.word.toLowerCase())}${fixes ? ` · ${plural(fixes, 'correction')}` : ''}</span></div>
          ${a.rows ? `<button data-act="rows" data-id="${esc(a.id)}">See ${plural(a.rows, 'transaction')}</button>` : ''}</li>`; }).join('')}</ul></section>`; }).join('')}`;
};

// ---------- My paychecks ----------
views.paycheck = () => {
  if (!lib.statements.length) return emptyStart();
  const { c, all, cycles } = derive();
  if (!cycles.length) {
    const qs = MC.openQuestions(lib).filter(q => q.type === 'payroll');
    return `<h1 class="serif">My paychecks</h1>${qs.length ? questionCard(qs, 'Find your paycheck') : '<p class="muted">No deposit repeats yet, so I cannot find your paycheck. Add a payday below.</p>'}${paydaysAndBills(null, [])}`;
  }
  if (U.b == null || U.b >= cycles.length) U.b = cycles.length - 1;
  U.cyc = U.b;
  const cy = cycles[U.b], rows = MC.rowsInCycle(all, cy);
  const g = Object.fromEntries(MC.GROUPS.map(k => [k, []]));
  for (const t of rows) g[MC.group(c, t)].push(t);
  const sum = l => l.reduce((n, t) => n + Math.abs(t.amount), 0), top = Math.max(1, ['bills', 'everyday', 'debt'].reduce((n, k) => n + sum(g[k]), 0));
  return `<button class="link" data-act="view" data-v="month">← ${U.month != null ? D.monthName(U.month) : 'My month'}</button>
  <h1 class="serif">My paychecks</h1>
  ${cycles.length >= 2 ? payView(cycles) : ''}
  <section class="block"><h2 class="serif">The full ${cy.label}</h2>
    <p class="cov">${cy.isOpen ? `${span(cy.start, cy.seenThrough)} so far` : `${span(cy.start, cy.end)} · ${cy.length} days`}</p>${cy.isOpen ? '<p class="muted small">Add the next statement to finish this paycheck.</p>' : ''}
    ${cy.missing.map(x => `<p><span class="pill flag">No statement covers ${span(x[0], x[1])}</span></p>`).join('')}
    <ul class="bars">${['bills', 'everyday', 'debt'].map(k => `<li><button class="bar b-${k} ${U.detail === 'c' + k ? 'on' : ''}" data-act="detail" data-v="c${k}">
      <span class="bl">${MC.GROUP_TITLE[k]}<span class="muted small"> · ${plural(g[k].length, 'transaction')}</span></span><span class="ba">${M.dollars(sum(g[k]))}</span>
      <span class="track"><span class="fill" style="width:${(sum(g[k]) / top * 100).toFixed(1)}%"></span></span></button>${U.detail === 'c' + k ? `<div class="detail">${txList(g[k])}</div>` : ''}</li>`).join('')}</ul>
    <details><summary>All ${plural(rows.length, 'transaction')} in this paycheck, by posted date</summary>${txList(rows)}</details>
  </section>
  ${cycles.length >= 2 ? chartBox(cycles, cy, all, c) : ''}
  ${paydaysAndBills(cy, cycles)}`;
};

function payView(cycles) {
  const { c, all } = derive();
  if (U.a == null || U.a >= cycles.length || U.a === U.b) U.a = U.b > 0 ? U.b - 1 : 1;
  const A = cycles[U.a], B = cycles[U.b], cmp = MC.compare(A, B, all, c), days = cmp.matchedDays;
  const opt = sel => cycles.map((x, i) => `<option value="${i}" ${i === sel ? 'selected' : ''}>${x.label}${x.isOpen ? ' (so far)' : ''}</option>`).join('');
  const line = (k, lab) => cmp.ta.by[k] || cmp.tb.by[k] ? `<tr><td>${lab}</td><td class="r">${M.plain(cmp.ta.by[k])}</td><td class="r">${M.plain(cmp.tb.by[k])}</td><td class="r">${M.signed(cmp.change(k))}</td></tr>` : '';
  const dr = cmp.driver;
  const short = x => x.label.replace(' paycheck', '');
  return `<section class="block"><h2 class="serif">Compare two paychecks</h2>
  <div class="row"><select data-chg="a" aria-label="First paycheck">${opt(U.a)}</select> vs <select data-chg="b" aria-label="Second paycheck">${opt(U.b)}</select></div>
  <p class="big serif">${esc(cmp.headline)}</p>${openBills([A, B]) ? `<p>${openBills([A, B])}</p>` : ''}
  <p class="muted small">${days != null ? `First ${days} days after each payday` : `Both paychecks finished · ${A.length} and ${B.length} days`}${[A, B].some(x => x.missing.length) ? ' · <span class="flagbg">a statement is missing for part of these days</span>' : ''}</p>
  <div class="scrollx"><table class="t cmpt"><thead><tr><th></th><th class="r">${short(A)}</th><th class="r">${short(B)}</th><th class="r">Change</th></tr></thead><tbody>
    ${line('paycheck', 'Income')}${line('otherIn', 'Other in')}${line('bill', 'Bills')}${line('flexible', 'Everyday purchases')}${line('debt', 'Debt payments')}
    <tr><td><b>Spent</b></td><td class="r"><b>${M.plain(cmp.outA)}</b></td><td class="r"><b>${M.plain(cmp.outB)}</b></td><td class="r"><b>${M.signed(cmp.outChange)}</b></td></tr>
    ${line('transfer', 'Sent to others')}
    <tr class="hl"><td><b>Left over</b></td><td class="r"><b>${M.signed(cmp.ta.net)}</b></td><td class="r"><b>${M.signed(cmp.tb.net)}</b></td><td class="r"><b>${M.signed(cmp.netChange)}</b></td></tr></tbody></table></div>
  <p class="muted small">Money sent to others and money moved between your own accounts are not spending.</p>
  ${cmp.explanation ? `<details><summary>Inside everyday purchases</summary><p>${esc(cmp.explanation)}</p>
    <div class="scrollx"><table class="t cmpt"><thead><tr><th></th><th class="r">${short(A)}</th><th class="r">${short(B)}</th><th class="r">Change</th></tr></thead><tbody>
    ${cmp.catRows.map(o => `<tr><td>${o.name}</td><td class="r">${M.plain(o.a)}</td><td class="r">${M.plain(o.b)}</td><td class="r">${M.signed(o.b - o.a)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
  </section>`;
}

/** Paydays and the bills you marked, kept with the paychecks they shape. */
function paydaysAndBills(cy, cycles) {
  const { all } = derive();
  const named = m => { const t = all.find(x => MC.merchant(x.description) === m); return t ? nameOf(t) : m; };
  return `<section class="block"><h2 class="serif">Paydays and bills</h2>
    <p>${lib.payrollSource ? `Your paycheck comes from <b>${esc(named(lib.payrollSource))}</b>.` : 'No paycheck chosen yet.'} Paydays: ${[...lib.paydays].sort((a, b) => a - b).map(D.short).join(', ') || 'none yet'}.</p>
    ${paydayMenu(cy)}
    <p>${lib.billMerchants.length ? 'Bills you marked:' : 'No bills marked yet. Questions on My month ask about likely bills.'}</p>
    ${lib.billMerchants.length ? `<ul class="acctlist">${lib.billMerchants.map(m => `<li><div><b>${esc(named(m))}</b></div><button data-act="notBill" data-m="${esc(m)}">Not a bill</button></li>`).join('')}</ul>` : ''}
  </section>`;
}
function paydayMenu(cy) {
  return `<details ${U.paydayOpen ? 'open' : ''} data-toggle="paydayOpen"><summary>Change paydays</summary>
    ${cy ? `<form class="row" data-form="movePayday"><span>Move the ${D.short(cy.start)} payday to</span><input type="date" name="to" value="${D.iso(cy.start)}" required><button>Move</button></form>
    <div class="row"><button data-act="removePayday">${D.short(cy.start)} is not a payday</button></div>` : ''}
    <form class="row" data-form="addPayday"><span>Add a payday</span><input type="date" name="day" required><button>Add</button></form>
    <div class="muted small">A paycheck period starts on payday and ends the day before the next confirmed payday. If pay came early, move the payday to the day the money arrived.</div>
  </details>`;
}

function chartBox(cycles, cy, all, c) {
  U.vs = U.a != null && U.a !== U.cyc ? U.a : U.cyc > 0 ? U.cyc - 1 : 1; // the chart follows the picks at the top
  const v = cycles[U.vs];
  const len = x => x.isOpen ? x.daysSeen : x.length;
  const seen = Math.max(1, Math.min(len(cy), len(v))), sp = Math.max(len(cy), len(v), 2);
  if (U.day == null || U.day > seen) U.day = seen; // start on the last day both paychecks have
  const flex = x => MC.rowsInCycle(all, x).filter(t => MC.kind(c, t) === 'flexible');
  const cum = x => { const r = flex(x), out = []; let run = 0; for (let d = 1; d <= len(x); d++) { for (const t of r) if (MC.dayNumber(x, t.posted) === d) run += -t.amount; out.push(run); } return out; };
  const A = cum(cy), B = cum(v), top = Math.ceil(Math.max(...A, ...B, 10000) / 20000) * 20000;
  const W = 600, H = 280, L = 80, R = 16, T = 14, Bm = 62, X = d => L + (d - 1) * (W - L - R) / (sp - 1), Y = n => T + (H - T - Bm) * (1 - n / top);
  let g = '';
  for (let k = 0; k <= top; k += top / 4) g += `<line x1="${L}" x2="${W - R}" y1="${Y(k)}" y2="${Y(k)}" stroke="var(--faint)"/><text x="${L - 6}" y="${Y(k) + 4}" text-anchor="end" class="m">$${Math.round(k / 100)}</text>`;
  for (let d = 1; d <= sp; d++) if (sp <= 16 || d % 2) g += `<text x="${X(d)}" y="${H - 34}" text-anchor="middle" class="m">${d}</text>`;
  g += `<text x="${(L + W - R) / 2}" y="${H - 2}" text-anchor="middle" class="m">day of the paycheck</text>`;
  const path = arr => arr.map((n, i) => `${i ? 'L' : 'M'}${X(i + 1).toFixed(1)},${Y(n).toFixed(1)}`).join('');
  g += `<line x1="${X(U.day)}" x2="${X(U.day)}" y1="${T}" y2="${H - Bm}" stroke="var(--teal)" stroke-dasharray="4 3"/>`;
  g += `<path d="${path(B)}" fill="none" stroke="var(--muted)" stroke-width="2.5" stroke-dasharray="6 4"/><path d="${path(A)}" fill="none" stroke="var(--ink)" stroke-width="3"/>`;
  g += `<circle cx="${X(U.day)}" cy="${Y(A[U.day - 1])}" r="5" fill="var(--ink)"/><circle cx="${X(U.day)}" cy="${Y(B[U.day - 1])}" r="5" fill="var(--paper)" stroke="var(--muted)" stroke-width="2"/>`;
  g += `<rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - Bm}" fill="transparent" data-act="chartDay" data-l="${L}" data-w="${W - L - R}" data-span="${sp}" data-seen="${seen}" style="cursor:pointer"/>`;
  const a = A[U.day - 1], b = B[U.day - 1], gap = a - b;
  return `<div class="box chart">
    <div class="spread"><b>Everyday purchases, added up by day since payday</b>
</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Everyday purchases added up by day: ${cy.label} solid line, ${v.label} dashed line">${g}</svg>
    <div class="row muted small"><span>━ ${cy.label}</span><span>╍ ${v.label}</span></div>
    <div>${gap === 0 ? `By day ${U.day}, everyday purchases were the same in both checks.` : `By day ${U.day}, everyday purchases were ${M.dollars(Math.abs(gap))} ${gap > 0 ? 'higher' : 'lower'} in the ${cy.label} than in the ${v.label}.`} Bills are not in this line.</div>
  </div>`;
}

// ---------- Profile and export ----------

// ---------- Profile and saving a copy ----------
views.profile = () => {
  const p = me();
  const ex = MC.exportFile(lib, p.name, todayIso());
  const off = lib.statements.filter(s => MC.difference(lib, s) !== 0 || MC.txns(lib, s).some(t => t.needsReview));
  const files = new Set(lib.statements.map(s => s.pdfKey || s.id)).size;
  const fixes = Object.keys(lib.edits).length;
  const answers = Object.keys(lib.recurring || {}).length + lib.billMerchants.length + lib.notBills.length + lib.pairs.length + lib.notPairs.length + Object.keys(lib.links).length
    + Object.values(lib.linkSkip).filter(v => v === 'no').length + (lib.payrollSource ? 1 : 0) + (lib.notPayroll || []).length;
  return `<h1 class="serif">${esc(p.name)} <span class="muted">· profile and backup</span></h1>
    <section class="block" id="exportBox"><h2 class="serif">Save a copy</h2>
      ${!lib.statements.length ? '<p class="muted">Add a statement first.</p>'
        : `<p>${off.length ? `${off.map(s => esc(MC.accountLabel(s))).join(', ')} ${off.length === 1 ? 'does' : 'do'} not add up yet, so ${off.length === 1 ? 'it stays' : 'they stay'} out. <button class="link" data-act="rows" data-id="${esc(off[0].id)}">Show me</button>` : ''}</p>
        <div class="row"><button class="pri" data-act="export" ${ex.statements.length ? '' : 'disabled'}>Save ${esc(p.name)}'s file</button><span class="muted small">${esc(MC.fileName(p.name))} · ${plural(ex.transactions.length, 'transaction')} · goes to your Downloads folder</span></div>
        <p>This file holds ${esc(p.name)}'s checked bank statements, their transactions, paydays and bills. Card statements and recurring answers stay only in this browser. Keep it safe.</p>
        ${ex.statements.length ? `<div><button class="link small" data-act="showFile">${U.showFile ? 'Hide what is in the file' : 'See what is in the file'}</button></div>${U.showFile ? `<pre class="file">${esc(JSON.stringify(ex, null, 2))}</pre>` : ''}` : ''}`}
    </section>
    <section class="block"><h2 class="serif">What ${esc(p.name)}'s profile holds</h2>
      ${lib.statements.length ? `<table class="t">
        <tr><td>Statements</td><td>${plural(files, 'statement')} · ${plural(new Set(lib.statements.map(s => s.accountKey)).size, 'account')} on ${files === 1 ? 'it' : 'them'} · ${D.short(Math.min(...lib.statements.map(s => s.periodStart)))} – ${D.short(Math.max(...lib.statements.map(s => s.periodEnd)))}</td></tr>
        <tr><td>Accounts</td><td>${MC.accountList(lib).map(a => esc(a.name)).join(', ')}</td></tr>
        <tr><td>Answers you gave</td><td>${answers || 'none yet'}</td></tr>
        <tr><td>Transactions you edited by hand</td><td>${fixes || 'none'}</td></tr>
        <tr><td>Paydays</td><td>${[...lib.paydays].sort((a, b) => a - b).map(D.short).join(' · ') || 'none yet'}</td></tr>
        <tr><td>Bills</td><td>${lib.billMerchants.length || 'none marked'}</td></tr></table>` : '<p>No statements yet.</p>'}
    </section>
    <section class="block"><h2 class="serif">Profiles</h2>
      <div class="row">${profiles.list.filter(x => x.id !== p.id).map(x => `<button data-act="switch" data-id="${x.id}">Switch to ${esc(x.name)}</button>`).join('')}</div>
      <form class="row" data-form="addProfile"><label>Add a profile <input type="text" name="name" placeholder="Name" required maxlength="40"></label><button>Add</button></form>
      <form class="row" data-form="rename"><label>Rename <input type="text" name="name" value="${esc(p.name)}" required maxlength="40"></label><button>Save</button></form>
      ${U.confirmDelete ? `<div class="row error">Delete ${esc(p.name)}'s statements, answers and PDFs from this browser? This cannot be undone. <button class="danger" data-act="deleteProfile">Delete for good</button><button data-act="keepProfile">Keep</button></div>`
        : `<div class="dangerzone"><button class="danger" data-act="askDelete">Delete this profile</button></div>`}
    </section>`;
};

// ---------- render ----------
function render() {
  const p = me();
  $('#side').hidden = !p;
  if (p) { $('#profileBtn').textContent = p.name + ' ▾'; $('#profileBtn').setAttribute('aria-label', 'Profile and backup'); $('#profileBtn').title = 'Profile and backup'; }
  document.querySelectorAll('#side [data-v]').forEach(b => { b.setAttribute('aria-current', b.dataset.v === (['years', 'year', 'files', 'compare', 'statements'].includes(U.view) ? 'home' : ['month', 'patterns', 'paycheck', 'spend', 'recurring'].includes(U.view) || (U.review && U.reviewFrom) ? 'reports' : U.view) ? 'page' : 'false'); if (b.id !== 'profileBtn') b.hidden = !!p && !lib.statements.length && b.dataset.v !== 'home'; });
  const accBtn = document.querySelector('#side nav [data-v="accounts"]'), nq = p && lib.statements.length ? MC.openQuestions(lib).length : 0;
  if (accBtn) accBtn.textContent = 'Accounts'; // the count lives on Review transactions, so the nav stays quiet
  const msgs = (U.error ? `<div class="error" role="alert">${esc(U.error)}</div>` : '') + (U.notice ? `<div class="notice" role="status">${esc(U.notice)}</div>` : '');
  $('#main').innerHTML = msgs + (p ? (views[U.view] || views.month)() : views.welcome());
  $('#sheet').innerHTML = p ? sheet() : '';
  if (p && !restoring) saveState(); // Back returns to this screen
  document.body.classList.toggle('no-side', !p); // first visit: no side menu, so the page uses the whole width
  document.body.classList.toggle('has-sheet', !!(p && U.tx && $('#sheet').firstElementChild));
  if (p && U.view === 'accounts') { const s = stmt(); if (s) drawPdf(s, MC.txns(lib, s).find(t => t.id === U.rowId), 'pdfWrap'); }
  if (p && U.tx) { const t = txById(U.tx); if (t) drawPdf(stmtOf(t), t, 'sheetPdf'); }
  if (p) checkWaiting();
}
// Another tab saved this profile: load its copy, so this tab never writes an older library over it.
window.addEventListener('storage', e => {
  if (!profiles.current || e.key !== 'mc.lib.' + profiles.current) return;
  const keep = { view: U.view, month: U.month, acct: U.acct, find: U.find };
  lib = readLib(profiles.current); if (damaged) U.error = damaged;
  Object.assign(U, keep, { tx: null, answered: null, undo: null, recUndo: null }); U.notice = 'Updated with changes from another tab.'; render();
});
// Browser Back goes to the screen before, not out of the app.
function saveState() { try { history.replaceState({ view: U.view, month: U.month, acct: U.acct, find: U.find || null, tx: !!(U.tx && history.state?.tx) }, ''); } catch { /* file: pages may refuse */ } }
let restoring = false;
window.addEventListener('popstate', e => { const st = e.state; if (!st || !me()) return;
  if (U.tx && !st.tx && st.view === U.view) { U.tx = null; render(); refocus(); return; } // Back from the PDF sheet: close it, stay on the list
  if (st.tx && !U.tx) { history.back(); return; } // a sheet that is no longer open: step past it
  restoring = true; const y = st.y; Object.assign(U, { month: st.month, acct: st.acct || '', find: st.find ? { ...st.find } : U.find, review: false, reviewFrom: null, tx: null }); go(st.view); restoring = false; if (y) scrollTo(0, y); }); // Back lands where you were on the page
function go(view, back = false) { lastY.set(U.view, scrollY); if (!restoring && me()) try { history.replaceState({ ...history.state, y: scrollY }, ''); history.pushState({ view, month: U.month, acct: U.acct, find: U.find || null }, ''); } catch { /* file: pages may refuse; Back then leaves */ }
  U.view = view; U.tx = null; if (view !== 'home' && view !== 'years') U.notice = null; U.error = null; U.detail = null; U.answered = null; U.qDone = 0; U.qFocus = null; U.recUndo = null; U.recWhy = null; render(); window.scrollTo(0, back ? lastY.get(view) || 0 : 0); }
function flash(sel) { const el = $(sel); if (!el) return; el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
function setBills(list) { lib.billMerchants = [...new Set(list)].sort(); saveLib(); }
function confirmPayroll() { const { c, all } = derive(); lib.paydays = [...new Set([...lib.paydays, ...all.filter(t => MC.kind(c, t) === 'paycheck').map(t => t.posted)])].sort((a, b) => a - b); U.cyc = null; saveLib(); }

// ---------- answering questions ----------
// The question as it was shown: a month's question lists only that month's transfers, so the answer covers only those.
const shownMonth = () => U.review ? U.reviewMonth : U.view === 'month' ? U.month : null;
const findQ = id => MC.openQuestions(lib, shownMonth()).find(q => q.id === id) || MC.openQuestions(lib).find(q => q.id === id);
/** Keeps what the month looked like before an answer, so the screen can show what moved and Undo can put it back. */
function before(q) {
  // On My month the answer is judged in the month on screen; in Review, in the month the transaction posted.
  const month = U.view === 'month' && U.month != null ? U.month : D.monthStart(q.t.posted), ov = MC.monthOverview(lib, month, U.acct || null);
  U.undo = JSON.stringify(lib);
  return { month, cmpBefore: cmpWords(month), snap: figures(ov) };
}
function answered(snap, text, more = {}) { saveLib(); U.ask = false; U.answered = { ...snap, text, ...more }; U.qnew = null; U.qyes = null; U.qFocus = more.next || null; /* a transfer you unticked is asked next */ U.error = null; U.qDone = (U.qDone || 0) + 1; render(); }
/** Links a row to an account. A number you say is yours, or a card the bank names, is remembered for later rows. */
/** Answer an account-number question: the ticked transfers get the answer, unticked ones stay open. ref null = someone else's. */
function ownAnswer(q, ref, snap = before(q)) {
  const all = q.rows.map(t => t.id), off = U.ownOff || new Set(), ticked = all.filter(id => !off.has(id));
  if (!ticked.length) { U.undo = null; U.error = 'Tick at least one transfer, or choose Skip for now.'; render(); return; }
  MC.answerOwn(lib, all, ticked, ref); U.ownOff = new Set();
  const k = q.digits.slice(-4), rows = q.rows.filter(t => ticked.includes(t.id));
  const name = ref ? MC.accountName(lib, ref).replace(/^My account/, 'your account') : null; // a just-made account reads as your account
  const sum = M.dollars(rows.reduce((n, t) => n + Math.abs(t.amount), 0)), left = all.length - ticked.length;
  const one = rows.length === 1, verb = rows[0].amount < 0 ? 'went to' : 'came from';
  const text = ref ? (one ? `${sum} ${verb} ${name}.` : `Linked ${rows.length} transfers (${sum}) to ${name}.`) : (one ? `Kept ${sum} as money to or from someone else.` : `Kept ${rows.length} transfers (${sum}) as someone else's.`);
  const ms = MC.moveStatus(lib), unseen = ref && rows.some(t => ms[t.id]?.how !== 'matched');
  const split = ref && MC.splitNumber(lib, k), held = ref && !lib.ownRefs?.[k];
  const remember = held && !split ? `${left ? `${plural(left, 'transfer')} you unticked ${left === 1 ? 'is' : 'are'} next. ` : ''}I will remember ••${k} once every transfer to it is answered.` : split ? `••${k} went to more than one of your accounts, so I will ask about each new transfer to it.${left ? ` ${plural(left, 'transfer')} you unticked ${left === 1 ? 'stays' : 'stay'} open.` : ''}` : `${ref ? `Remembered for next time: ••${k} is ${name.startsWith('your ') ? 'your account' : `your ${name.replace(/ ••\d+$/, '')}`}.` : `Remembered: ••${k} is someone else's.`}${unseen ? ' Each transfer is still checked on its own: the other side has not appeared yet.' : ''}${left ? ` ${plural(left, 'transfer')} you unticked ${left === 1 ? 'stays' : 'stay'} open.` : ''}`;
  const fresh = ref && lib.accounts.find(a => 'id:' + a.id === ref && a.name === 'My account');
  answered(snap, text, { plain: true, remember, next: left ? 'own|' + k : null, changed: rows.length > 1 ? ticked : null, nameAcct: fresh ? fresh.id : null, ...(ref && lib.ownRefs?.[k] ? { thisTime: { own: k } } : {}) });
}
function linkTo(q, ref, snap = before(q)) {
  if (q.type === 'own') return ownAnswer(q, ref, snap);
  const amt = M.dollars(Math.abs(q.t.amount)), name = MC.accountName(lib, ref);
  MC.linkRows(lib, [q.t.id], ref, q.group);
  const acct = lib.accounts.find(a => 'id:' + a.id === ref);
  if (q.digits && MC.isOwnRef(lib, ref)) {
    const k = q.digits.slice(-4); lib.ownRefs = { ...(lib.ownRefs || {}), [k]: ref };
    const matched = MC.moveStatus(lib)[q.t.id]?.how === 'matched';
    return answered(snap, `${amt} ${q.dir === 'out' ? 'went to' : 'came from'} ${name}.`, { thisTime: { own: k },
      remember: `Remembered for next time: ••${k} is your ${name}.${matched ? '' : ` The ${q.dir === 'out' ? 'receiving deposit' : 'sending withdrawal'} hasn't appeared yet.`}` });
  }
  if (acct && (acct.type === 'card' || acct.type === 'loan') && q.issuer?.length && !acct.issuer) acct.issuer = q.issuer;
  // Only this payment. Other payments to the same bank are asked about, together, never assumed.
  const left = MC.openQuestions(lib).find(x => x.type === 'cardpick' && x.card === ref);
  answered(snap, `${amt} paid to ${name}.`, left ? { remember: `Only this payment. ${plural(left.items.length, 'other payment')} to ${MC.titled(q.issuer?.[0] || '')} still ${left.items.length === 1 ? 'needs' : 'need'} your answer.` } : {});
}
function answer(q, v) {
  const name = nameOf(q.t), amt = M.dollars(Math.abs(q.t.amount)), snap = before(q);
  if (q.type === 'own' && v === 'others') return ownAnswer(q, null, snap);
  if (q.type === 'own' && v === 'mine') { // one tap: a new account of yours ending in these digits; name it later if you like
    const id = 'a' + Date.now().toString(36), k = q.digits.slice(-4);
    lib.accounts.push({ id, name: 'My account', type: 'savings', last4: k });
    return ownAnswer(q, 'id:' + id, snap);
  }
  if (q.type === 'invest') {
    if (v === 'yes') {
      const id = 'a' + Date.now().toString(36); lib.accounts.push({ id, name: `${q.name} account`, type: 'investment', last4: null });
      MC.linkRows(lib, q.rows.map(t => t.id), 'id:' + id, null); lib.investRefs = { ...(lib.investRefs || {}), [q.key]: 'id:' + id };
      answered(snap, `${M.dollars(q.cents)} went to your ${q.name} account. It is not spending.`, { plain: true, remember: `Remembered: withdrawals to ${q.name} go to your ${q.name} account.` });
    } else {
      lib.notInvest = [...new Set([...(lib.notInvest || []), q.key])]; for (const t of q.rows) lib.kinds[t.id] = 'flexible';
      answered(snap, `Counted ${M.dollars(q.cents)} to ${q.name} as spending.`, { plain: true });
    }
    return;
  }
  if (q.type === 'cardpick') { lib.skipped = [...new Set([...(lib.skipped || []), q.id])]; answered(snap, `Left ${plural(q.items.length, 'payment')} open. Nothing was linked.`); return; }
  if (q.type === 'pairpick') {
    if (v.startsWith('pick:')) { const o = q.options.find(x => x.id === v.slice(5)); lib.pairs.push({ out: q.t.id, in: o.id }); answered(snap, `${amt} moved to ${MC.accountLabel(stmtOf(o))}.`); }
    else { lib.notPairs.push(...q.options.map(o => q.t.id + '>' + o.id)); answered(snap, `Kept ${amt} apart from both deposits.`); }
    return;
  }
  if (q.type === 'bill') {
    const sum = M.dollars(q.cents);
    if (v === 'yes') { setBills([...lib.billMerchants, q.m]); lib.notBills = lib.notBills.filter(x => x !== q.m); answered(snap, `Counted ${name} as a bill. ${sum} moved from Needs an answer to Bills.`, { plain: true }); }
    else { lib.notBills = [...new Set([...lib.notBills, q.m])]; answered(snap, `Counted ${name} as an everyday purchase. ${sum} moved from Needs an answer to Everyday purchases.`, { plain: true }); }
  } else if (q.type === 'pair') {
    if (v === 'yes') { lib.pairs.push({ out: q.t.id, in: q.other.id }); answered(snap, `Marked ${amt} as moved between your accounts. Both entries stay on their statements.`); }
    else { lib.notPairs.push(q.t.id + '>' + q.other.id); answered(snap, 'Kept them as two separate transactions.'); }
  } else if (q.type === 'payroll') {
    if (v === 'yes') { lib.payrollSource = q.m; confirmPayroll(); answered(snap, `Your paydays: ${lib.paydays.map(D.short).join(', ')}.`); }
    else { lib.notPayroll = [...new Set([...(lib.notPayroll || []), q.m])]; answered(snap, `${name} is not your paycheck.`); }
  } else if (v.startsWith('acct:')) { U.undo = null; linkTo(q, v.slice(5)); }
  else if (v === 'notdebt') { lib.kinds[q.t.id] = 'flexible'; lib.linkSkip[q.t.id] = 'no'; answered(snap, `Counted ${name} as an everyday purchase.`); }
  else if (v === 'bill') { lib.kinds[q.t.id] = 'bill'; answered(snap, `Counted ${q.payee || name} ${amt} as a bill.`, { remember: 'Only this payment.', billAll: { m: MC.merchant(q.t.description), name: q.payee || name } }); }
  else if (v === 'othercard') { lib.kinds[q.t.id] = 'transfer'; lib.linkSkip[q.t.id] = 'no'; answered(snap, `Counted ${amt} as money sent to someone else's card.`); }
  else if (v === 'others') { lib.linkSkip[q.t.id] = 'no'; answered(snap, q.dir === 'out' ? `Kept ${amt} as money sent to someone else.` : `Kept ${amt} as money in from someone else.`); }
}

// ---------- actions ----------
const act = {
  view: el => { U.review = false; U.reviewFrom = null; go(el.dataset.v); },
  samples: el => fromSamples(el.dataset.v),
  startSample: () => startSample(),
  month: el => { if (el.dataset.v === '') return; U.month = +el.dataset.v; U.detail = null; U.tx = null; U.answered = null; U.qDone = 0; render(); },
  viewMonth: el => { U.month = +el.dataset.v; U.acct = ''; U.notice = null; go('month'); },
  closeImport: () => { U.lastImport = null; render(); },
  closeImportBox: () => { U.importResult = null; render(); },
  forgetNumber: el => { const k = el.dataset.v, e = MC.answeredNumbers(lib).find(x => x.k === k); if (!e) return; const snap = before({ t: e.rows[e.rows.length - 1] });
    MC.forgetNumber(lib, k); answered(snap, `I will ask about ••${k} again: ${plural(e.rows.length, 'transfer')} ${e.rows.length === 1 ? 'is' : 'are'} open.`, { plain: true }); },
  // "Not this one": reopen one transfer; the others keep their answer. Undo puts it back.
  reopen: el => { const t = txById(el.dataset.id); if (!t) return; const snap = before({ t }); MC.reopenOwn(lib, t.id);
    U.tx = null; answered(snap, `The ${M.dollars(Math.abs(t.amount))} transfer on ${D.short(t.posted)} is open again. I will ask about it on its own.`, { plain: true }); },
  retry: el => retryWaiting(el.dataset.key),
  report: el => { U.report = U.report === el.dataset.key ? null : el.dataset.key; render(); },
  dropWaiting: async el => { const k = el.dataset.key; lib.waiting = waiting().filter(w => w.key !== k); if (!lib.statements.some(s => s.pdfKey === k)) await idb.del(`${profiles.current}|pdf|${k}`).catch(() => {}); saveLib(); render(); },
  viewWaiting: async el => { const bytes = await idb.get(`${profiles.current}|pdf|${el.dataset.key}`).catch(() => null);
    if (!bytes) { U.error = 'The copy of this PDF is not kept in this browser. Add the file again.'; render(); return; }
    window.open(URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })), '_blank', 'noopener'); },
  closeAnswered: () => { U.answered = null; render(); },
  detail: el => { U.detail = U.detail === el.dataset.v ? null : el.dataset.v; render(); },
  tx: el => { if (!U.tx && !restoring) try { history.pushState({ ...history.state, tx: true }, ''); } catch { /* file: pages may refuse */ } if (!U.tx) U.txFrom = el.dataset.id; U.tx = el.dataset.id; render(); $('.sheet h2')?.focus(); }, // Back closes the sheet
  toOther: () => $('.othertimes')?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
  findOpen: el => openFind(el.dataset.v || 'month'),
  findNav: () => { if (U.view === 'txns') return; U.month ??= MC.latestMonth(lib); U.find = null; const v = U.view; if (v === 'year') U.view = 'month'; openFind('month'); if (v === 'year') U.find.from = 'month'; }, // the menu and the list name the same range
  toastClose: () => { U.recUndo = null; U.answered = null; render(); },
  // Check N charges: open the first one counted but not confirmed, or the first question below.
  recAsk: () => { const r = MC.recurringMonth(lib, U.month, U.acct || null), first = r.paid.find(x => x.i.status === 'likely');
    if (first) U.recOpen = first.i.key; go('recurring'); (first ? [...document.querySelectorAll('.recrow')].find(b => b.dataset.v === first.i.key) : $('#recask'))?.scrollIntoView({ block: 'start' }); },
  recOpen: el => { const v = el.dataset.v; U.recOpen = U.recOpen === v ? null : v; const y = scrollY; render(); scrollTo(0, y); [...document.querySelectorAll('.recrow')].find(b => b.dataset.v === v)?.focus(); },
  recWhy: el => { U.recWhy = U.recWhy === +el.dataset.v ? null : +el.dataset.v; render(); },
  recAnswer: el => { const k = el.dataset.k, v = el.dataset.v, i = MC.recurringItems(lib, U.acct || null).find(x => x.key === k); if (!i) return;
    const prev = lib.recurring?.[k] ?? null; MC.answerRecurring(lib, k, v); saveLib(); U.answered = null; U.undo = null;
    const text = v === 'skip' ? `Skipped ${i.name}. Its charges stay in All transactions.` : v === 'once' ? `${i.name} is not recurring. Its charges stay in All transactions.` : `${i.name} renews ${MC.FREQ_WORD[v].toLowerCase()}.`;
    U.recUndo = { k, prev, text }; U.recOpen = v === 'once' || v === 'skip' ? null : k; const y = scrollY; render(); scrollTo(0, y); }, // the place stays; the receipt floats in view
  recAgain: el => { const k = el.dataset.k, prev = lib.recurring?.[k] ?? null, a = MC.answeredRecurring(lib).find(x => x.key === k); MC.answerRecurring(lib, k, null); saveLib();
    U.recUndo = { k, prev, text: `I will ask about ${a?.name || 'it'} again.` }; const y = scrollY; render(); scrollTo(0, y); },
  recUndo: () => { const u = U.recUndo; if (!u) return; MC.answerRecurring(lib, u.k, u.prev); saveLib(); U.recUndo = null; render(); },
  findMerchant: el => openFind('all', el.dataset.q),
  findScope: el => { U.find.scope = el.dataset.v; U.tx = null; render(); },
  findAllAccts: () => { U.find.acct = ''; render(); },
  findMore: () => { U.findMore = (U.findMore || 200) + 200; render(); },
  findClear: () => { U.find.q = ''; U.tx = null; render(); $('[data-inp=findQ]')?.focus(); },
  findBack: () => go(U.find?.from || 'month', true),
  backTo: el => go(el.dataset.v, true),
  closeTx: () => { if (history.state?.tx) history.back(); else { U.tx = null; render(); refocus(); } },
  focusQ: el => { U.qFocus = el.dataset.q; render(); flash('.qcard'); },
  zoom: () => { U.zoomIn = !(U.zoomIn ?? sheetNarrow()); render(); },
  answer: el => { const q = findQ(el.dataset.q); U.recUndo = null; if (q) answer(q, el.dataset.v); },
  skip: el => { U.ask = false; lib.skipped = [...new Set([...(lib.skipped || []).filter(x => x !== el.dataset.q), el.dataset.q])]; U.qnew = null; saveLib(); render(); },
  undo: () => { if (!U.undo) return; lib = Object.assign(MC.newLibrary(), JSON.parse(U.undo)); U.undo = null; U.answered = null; U.qDone = Math.max(0, (U.qDone || 0) - 1); saveLib(); render(); },
  qnew: el => { U.qnew = el.closest('.qcard')?.querySelector('[data-act=skip]')?.dataset.q || null; render(); },
  qnewCancel: () => { U.qnew = null; render(); },
  toggleFiles: () => { U.filesOpen = !U.filesOpen; render(); },
  openYear: el => { U.year = +el.dataset.v; U.cmpPick = null; U.yearSum = false; go('year'); },
  yearSum: () => { U.yearSum = !U.yearSum; render(); },
  cmpStart: () => { U.cmpPick = []; render(); },
  cmpCancel: () => { U.cmpPick = null; render(); },
  cmpPick: el => { // the comparison opens as soon as the second month is chosen
    const m = +el.dataset.v; U.cmpPick = U.cmpPick.includes(m) ? U.cmpPick.filter(x => x !== m) : [...U.cmpPick, m];
    if (U.cmpPick.length === 2) { U.cmp = U.cmpPick.slice().sort((a, b) => a - b); U.cmpPick = null; go('compare'); } else render();
  },
  cmpDaily: el => { U.cmpDaily = el.dataset.v === '1'; render(); },
  thisTime: () => { const t = U.answered?.thisTime; if (!t) return;
    if (t.own) { const r = { ...lib.ownRefs }; delete r[t.own]; lib.ownRefs = r; }
    if (t.card) { const a = lib.accounts.find(x => x.id === t.card); if (a) a.noAuto = true; }
    U.answered = { ...U.answered, thisTime: null, remember: 'Only this payment. I will ask about the next one.' }; saveLib(); render(); },
  billAll: () => { const b = U.answered?.billAll; if (!b) return; setBills([...lib.billMerchants, b.m]); U.answered = { ...U.answered, billAll: null, remember: `Every ${b.name} payment counts as a bill.` }; render(); },
  qyes: el => { U.qyes = el.dataset.q; U.qnew = MC.accountList(lib).some(a => a.type === 'card') ? null : el.dataset.q; render(); },
  walk: el => { const v = el.dataset.v; if (v === 'done') { U.walk = null; U.walkAt = null; render(); return; }
    U.walk = +v; U.walkAt = null; render(); document.getElementById(WALK_TO[U.walk])?.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
  walkExit: () => { U.walkAt = U.walk; U.walk = null; render(); }, // the page stays where it is; the button offers to continue from this step
  ask: () => { U.ask = true; render(); },
  askClose: () => { U.ask = false; render(); },
  jump: el => document.getElementById(el.dataset.v)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
  hideGuide: () => { lib.guide = { ...(lib.guide || {}), hidden: true }; saveLib(); render(); },
  guideCompare: el => { U.month = +el.dataset.v; U.acct = ''; go('spend'); },
  startReview: el => { markStep('review'); if (U.view !== 'accounts') U.reviewFrom = U.view; U.reviewMonth = el?.dataset?.month ? +el.dataset.month : el?.dataset?.all || !['month', 'patterns'].includes(U.view) ? null : U.month; U.review = true; U.view = 'accounts'; U.qFocus = el?.dataset?.q || null; U.answered = null; U.qDone = 0; render(); window.scrollTo(0, 0); },
  endReview: () => { U.review = false; U.reviewMonth = null; U.answered = U.reviewFrom === 'spend' && U.undo ? U.answered : null; /* Compare spending keeps the last answer and its Undo */ U.qFocus = null; if (U.reviewFrom) { U.view = U.reviewFrom; U.reviewFrom = null; } render(); window.scrollTo(0, 0); },
  unpair: el => { const p = lib.pairs.find(x => x.out === el.dataset.out) || MC.transferPairs(lib).confirmed.find(x => x.out.id === el.dataset.out && x.how === 'statements');
    if (p) { lib.pairs = lib.pairs.filter(x => x !== p); lib.notPairs.push((p.out.id || p.out) + '>' + (p.in.id || p.in)); } U.tx = null; saveLib(); render(); },
  openCycle: el => { U.b = +el.dataset.i; U.a = null; go('paycheck'); },
  conn: el => { U.openConn = U.openConn === el.dataset.v ? null : el.dataset.v; render(); },
  row: el => { U.rowId = el.dataset.id; U.fix = null; render(); flash('#pdfBox'); },
  dir: el => { U.fix.dir = el.dataset.v; render(); },
  saveFix() {
    const s = stmt(), row = s.rows.find(r => r.id === U.rowId), cents = M.cents(U.fix.amount), day = D.fromIso(U.fix.date);
    if (cents == null) { U.error = 'Type the amount like 41.75.'; render(); return; }
    if (day == null) { U.error = 'Pick a date.'; render(); return; }
    const readDir = row.amount >= 0 ? 'moneyIn' : 'moneyOut';
    const e = { direction: U.fix.dir === readDir ? undefined : U.fix.dir, amount: cents === Math.abs(row.amount) ? undefined : cents, posted: day === row.posted ? undefined : day };
    const changed = e.direction || e.amount != null || e.posted != null;
    // Saving the row unchanged still counts as an answer to its flag.
    if (changed || row.flags.length) lib.edits[row.id] = JSON.parse(JSON.stringify(e)); else delete lib.edits[row.id];
    if (MC.difference(lib, s) !== 0) s.reviewed = false;
    saveLib(); U.fix = null; U.error = null; U.notice = null; render(); flash('#recon');
  },
  undoFix() { const s = stmt(); delete lib.edits[U.rowId]; if (MC.difference(lib, s) !== 0) s.reviewed = false; U.fix = null; saveLib(); render(); },
  markReviewed() { const s = stmt(); if (MC.difference(lib, s) === 0) { s.reviewed = true; saveLib(); render(); } },
  removePayday() { const { cycles } = derive(); const d = cycles[U.cyc].start; lib.paydays = lib.paydays.filter(x => x !== d); U.cyc = null; U.b = null; saveLib(); render(); },
  notBill: el => { setBills(lib.billMerchants.filter(x => x !== el.dataset.m)); lib.notBills = [...new Set([...lib.notBills, el.dataset.m])]; saveLib(); render(); },
  chartDay(el, e) {
    const svg = el.ownerSVGElement, pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const x = pt.matrixTransform(svg.getScreenCTM().inverse()).x;
    U.day = Math.max(1, Math.min(+el.dataset.seen, Math.round((x - +el.dataset.l) / (+el.dataset.w / (+el.dataset.span - 1))) + 1)); render();
  },
  openPdf: el => openPdfTab(lib.statements.find(s => s.id === el.dataset.id)),
  rows: el => { U.statementId = el.dataset.id; U.rowId = null; U.fix = null; U.view = 'accounts'; U.review = false; U.tx = null; render(); flash('#review'); },
  reviewRow: el => { U.statementId = el.dataset.s; U.rowId = el.dataset.id; U.fix = null; U.tx = null; U.view = 'accounts'; U.review = false; render(); flash('#pdfBox'); },
  switch: el => { loadProfile(el.dataset.id); go('month'); },
  askDelete: () => { U.confirmDelete = true; render(); },
  keepProfile: () => { U.confirmDelete = false; render(); },
  async deleteProfile() {
    const id = profiles.current;
    LS.del('mc.lib.' + id);
    await idb.dropPrefix(id + '|').catch(() => {});
    for (const k of [...pdfDocs.keys()]) if (k.startsWith(id + '|')) pdfDocs.delete(k);
    profiles.list = profiles.list.filter(x => x.id !== id);
    loadProfile(profiles.list[0]?.id || null);
    U.view = profiles.list.length ? 'profile' : 'month'; render();
  },
  export() {
    const p = me(), file = MC.exportFile(lib, p.name, todayIso()), problems = MC.validateExport(file);
    if (problems.length) { U.error = 'The file did not pass its own check: ' + problems.join(' '); render(); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2) + '\n'], { type: 'application/json' }));
    a.download = MC.fileName(p.name); document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    U.notice = `Saved ${MC.fileName(p.name)} to your Downloads folder.`; render();
  },
  showFile: () => { U.showFile = !U.showFile; render(); },
};
const forms = {
  findTop: f => openFind(U.view === 'reports' ? 'all' : 'month', f.q.value.trim()),
  addProfile(f) {
    const nm = f.name.value.trim(); if (!nm) return;
    if (profiles.list.some(x => x.name.toLowerCase() === nm.toLowerCase())) { U.error = `There is already a profile called ${nm}.`; render(); return; }
    const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    profiles.list.push({ id, name: nm }); loadProfile(id); go('month');
  },
  rename(f) {
    const nm = f.name.value.trim(); if (!nm) return;
    if (profiles.list.some(x => x.id !== profiles.current && x.name.toLowerCase() === nm.toLowerCase())) { U.error = `There is already a profile called ${nm}.`; render(); return; }
    me().name = nm; LS.set('mc.profiles', profiles); U.notice = 'Renamed.'; render();
  },
  qnew(f) {
    const q = findQ(f.dataset.q), nm = f.name.value.trim(); if (!q || !nm) return;
    const id = 'a' + Date.now().toString(36), last4 = f.last4.value.trim();
    const snap = before(q); // before the new account exists, so the receipt compares with what you saw
    lib.accounts.push({ id, name: nm, type: f.type.value, last4: /^\d{2,4}$/.test(last4) ? last4 : null });
    linkTo(q, 'id:' + id, snap);
  },
  nameAcct(f) { const a = lib.accounts.find(x => x.id === f.dataset.id), nm = f.name.value.trim(); if (!a || !nm) return; a.name = nm; saveLib();
    U.answered = { ...U.answered, text: U.answered.text.replace('your account', nm), remember: U.answered.remember?.replace('is your account', 'is your ' + nm), nameAcct: null }; render(); },
  cardpick(f) {
    const q = findQ(f.dataset.q); if (!q) return;
    const ids = [...f.querySelectorAll('input[name=id]:checked')].map(x => x.value);
    if (!ids.length) { U.error = `Tick the payments that went to your ${q.cardName}, or choose "I'm not sure".`; render(); return; }
    const snap = before(q), sum = q.items.filter(i => ids.includes(i.t.id)).reduce((n, i) => n - i.t.amount, 0);
    MC.linkRows(lib, ids, q.card, null);
    const rest = q.items.length - ids.length;
    answered(snap, `Linked ${ids.length === 1 ? M.dollars(sum) : `${plural(ids.length, 'payment')} (${M.dollars(sum)})`} to your ${q.cardName}.`, { plain: true, ...(rest ? { remember: `${plural(rest, 'payment')} ${rest === 1 ? 'stays' : 'stay'} open. Their destination is still unknown.` } : {}) });
  },
  async unlock(f) { const pw = f.pw.value; f.pw.value = ''; if (pw) await retryWaiting(f.dataset.key, pw); },
  report(f) { const x = waiting().find(w => w.key === f.dataset.key); if (!x) return; window.open(reportMail(x, f.note.value.trim()), '_blank', 'noopener'); U.report = null; render(); },
  linkOne(f) { const ref = f.acct.value; if (!ref) return; MC.linkRows(lib, [f.dataset.id], ref, null); saveLib(); render(); },
  movePayday(f) { const { cycles } = derive(), from = cycles[U.cyc].start, to = D.fromIso(f.to.value); if (to == null) return; lib.paydays = [...new Set(lib.paydays.filter(x => x !== from).concat(to))].sort((a, b) => a - b); U.cyc = null; saveLib(); render(); },
  addPayday(f) { const d = D.fromIso(f.day.value); if (d == null) return; lib.paydays = [...new Set([...lib.paydays, d])].sort((a, b) => a - b); U.cyc = null; saveLib(); render(); },
};
const changes = {
  ownpick: el => { const s = U.ownOff ||= new Set(); if (el.checked) s.delete(el.value); else s.add(el.value); },
  files: el => { const f = [...el.files]; el.value = ''; if (!f.length) return; if (!me()) useProfile('Me'); fromFiles(f); }, // cleared so the same file can be chosen again
  acct: el => { U.acct = el.value; U.detail = null; U.tx = null; render(); },
  findAcct: el => { U.find.acct = el.value; U.tx = null; render(); },
  findScope: el => { U.find.scope = el.value; U.tx = null; render(); },
  onlyFlagged: el => { U.onlyFlagged = el.checked; render(); },
  vs: el => { U.vs = +el.value; render(); },
  a: el => { U.a = +el.value; if (U.a === U.b) U.b = null; render(); },
  b: el => { U.b = +el.value; if (U.a === U.b) U.a = null; render(); },
};
const inputs = {
  fixAmount: el => { U.fix.amount = el.value; },
  findQ: el => { U.find.q = el.value; U.tx = null; U.findMore = 0; $('[data-act=findClear]').hidden = !el.value; clearTimeout(findTimer); findTimer = setTimeout(() => { if (U.view !== 'txns') return; $('#findBody').innerHTML = findBody(U.find); $('#sheet').innerHTML = ''; document.body.classList.remove('has-sheet'); saveState();  }, 150); }, // waits for a pause in typing, so long histories stay quick
  fixDate: el => { U.fix.date = el.value; },
  day: el => { U.day = +el.value; const y = window.scrollY; render(); window.scrollTo(0, y); $('#daySlider')?.focus(); },
};
document.addEventListener('click', e => { const el = e.target.closest('[data-act]'); if (el && act[el.dataset.act] && !el.disabled) { e.preventDefault(); act[el.dataset.act](el, e); } });
document.addEventListener('submit', e => { const f = e.target.closest('[data-form]'); if (f) { e.preventDefault(); U.error = null; forms[f.dataset.form](f); } });
document.addEventListener('change', e => {
  const el = e.target.closest('[data-chg]'); if (el) { changes[el.dataset.chg](el); return; }
  const qs = e.target.closest('[data-qsel]'); if (qs && qs.value) { const q = findQ(qs.dataset.qsel); if (q) linkTo(q, qs.value); }
});
document.addEventListener('input', e => { const el = e.target.closest('[data-inp]'); if (el) inputs[el.dataset.inp](el); });
document.addEventListener('toggle', e => { if (e.target.dataset?.toggle) U[e.target.dataset.toggle] = e.target.open; }, true);
let resizeTimer; window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (U.tx) { const t = txById(U.tx); if (t) drawPdf(stmtOf(t), t, 'sheetPdf'); } }, 150); });
// Drop PDFs anywhere on the page.
document.addEventListener('dragover', e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); document.body.classList.add('dragging'); } });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
document.addEventListener('drop', e => {
  document.body.classList.remove('dragging');
  e.preventDefault();
  const f = [...(e.dataTransfer?.files || [])].filter(x => /\.pdf$/i.test(x.name) || x.type === 'application/pdf');
  if (f.length) { if (!me()) useProfile('Me'); fromFiles(f); } else { U.error = 'Drop PDF files only.'; render(); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && U.tx) act.closeTx(); });
if (!window.pdfjsLib) U.error = 'The PDF reader did not load. Keep the vendor folder next to index.html.';
try { const st = history.state; if (st?.view && me() && lib.statements.length && views[st.view]) Object.assign(U, { view: st.view, month: st.month ?? null, acct: st.acct || '', find: st.find || null }); } catch { /* no saved screen */ } // reload stays where you were
render();

// If anything fails outside the normal checks, say so on the page instead of doing nothing.
function showFailure(msg) {
  const box = document.createElement('div'); box.className = 'error'; box.setAttribute('role', 'alert');
  box.textContent = 'Something went wrong: ' + msg + '. Reload the page and try again. If it keeps happening, tell me this message.';
  $('#main').prepend(box);
}
window.addEventListener('error', e => showFailure(e.message || 'unknown error'));
window.addEventListener('unhandledrejection', e => showFailure(e.reason?.message || String(e.reason)));
