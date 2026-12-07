// The Transactions (Entries) screen: the day-grouped list (phone) or sortable table (hub).
// v1.27: the controls live at the bottom, within thumb reach: a glossy bar (Mine / partner / Family and
// ‹ month ›) that a round button shows or hides, and a round Filter button that opens one search box + dates.

import * as db from '../db.js';
import { cfg } from '../db.js';
import { esc, otherMember, thisMonth, addMonths, monthLabel, stamp } from '../models.js';
import * as cats from '../categories.js';
import * as tx from '../transactions.js';
import * as reports from '../reports.js';
import { BLANK, PRESETS, presetRange, activePreset, hasDateRange, dateRange, filterChips } from '../filters.js';
import { viewOf, whoSeg, whoTabs, payIcon, groupedList } from './rows.js';
import { onSwipe, installBanner, syncReminder, moneyC, $, $$, money, toast, empty, download, sheet } from './components.js';
import { icon } from './icons.js';

let shown = 200;
let lastMonth = ''; // the month to go back to when "All time" is tapped off
const sortState = { key: 'date', dir: -1 };
const BAR_KEY = 'vm-entries-bar'; // 'open' when the bottom bar is shown (remembered on this device)
const monFmt = new Intl.DateTimeFormat('en-IN', { month: 'short' });
const mon = (m) => monFmt.format(new Date(+m.slice(0, 4), +m.slice(5) - 1, 1)); // 'Dec'
const shortMonth = (m) => `${mon(m)} ${m.slice(0, 4)}`; // 'Dec 2026'
const barOpen = () => { try { return localStorage.getItem(BAR_KEY) === 'open'; } catch { return false; } };

export async function transactionsScreen(root, ctx) {
  const hub = cfg.mode === 'hub';
  const P = ctx.params;
  const view = viewOf(P);
  const scope = view.scope;
  if ('savedFilters' in cfg) db.delCfg('savedFilters'); // saved filters were removed in v1.27
  // Only the search box and the date can be set here. Type, category, account, member and amount still
  // arrive from links (Summary tiles, Reports, Goals, the Hub dashboard) and show as chips you can remove.
  const f = {
    q: P.get('q') || '', m: P.get('m') || thisMonth(), t: P.get('t') || '', c: P.get('c') || '', a: P.get('a') || '',
    u: P.get('u') || '', min: P.get('min') || '', max: P.get('max') || '', w: view.w === 'me' ? '' : view.w,
    df: P.get('df') || P.get('d') || '', dt: P.get('dt') || P.get('d') || '', // `d` = the old single-date link
  };
  if (hasDateRange(f)) f.m = 'all'; // a date range always means "all time"
  const isMonth = () => /^\d{4}-\d{2}$/.test(f.m);
  if (isMonth()) lastMonth = f.m;
  else if (!lastMonth) lastMonth = thisMonth();
  const chipNames = { cat: (id) => cats.name(id) || 'Unknown', account: (id) => tx.accountName(id) || 'Unknown', member: (id) => tx.memberName(id) };
  const writeUrl = (n) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(n)) if (v && !(k === 'm' && v === thisMonth())) qs.set(k, v);
    history.replaceState(history.state, '', '#/transactions' + (qs.toString() ? '?' + qs : ''));
  };
  const setF = (patch) => {
    writeUrl({ ...f, ...patch });
    shown = 200;
    ctx.refresh();
  };

  let list, tot, page, activeCount, chips;
  const compute = () => {
    const filter = { scope, text: f.q, type: f.t, accountId: f.a, memberId: f.u || view.memberId, min: +f.min || 0, max: +f.max || 0 };
    if (f.c.startsWith('s:')) filter.subcategoryId = f.c.slice(2);
    else if (f.c.startsWith('c:')) filter.categoryId = f.c.slice(2);
    Object.assign(filter, dateRange(f));
    list = tx.query(filter);
    tot = reports.totals(list);
    chips = filterChips(f, chipNames, { money: moneyC });
    activeCount = chips.length;
    if (hub) {
      const dir = sortState.dir;
      const keyFn = { date: (t) => t.date, amount: (t) => t.amount, member: (t) => tx.memberName(t.ownerId), category: (t) => cats.pathLabel(t) }[sortState.key];
      list = list.map((t) => ({ t, k: keyFn(t) })).sort((a, b) => (a.k > b.k ? dir : a.k < b.k ? -dir : 0)).map((x) => x.t); // key looked up once per row, not on every comparison
    }
    page = list.slice(0, shown);
  };
  compute();

  const chipsHTML = () => chips.map((c) => `<button type="button" class="chip-x" data-rm="${c.keys.join(',')}" aria-label="Remove filter: ${esc(c.label)}">${esc(c.label)} <span aria-hidden="true">✕</span></button>`).join('');
  // Balance in hand (Online + Cash) is always shown on your own list, whatever the filters, so it can be checked here.
  const balanceNow = hub || view.w === 'all' ? tx.inHandAll() : tx.inHand(view.w === 'other' ? view.memberId : cfg.memberId).total;
  // On one person's own tab (Mine / MM) the income figure is that person's income AFTER transfers between VJ and MM:
  // own income + money received from the other person - money sent to them. So a salary of 2,57,295 with 15,770
  // sent to MM shows 2,41,525, and MM (no salary, 15,770 received) shows 15,770 instead of 0.
  // The Family tab and the laptop show the plain income and spending (a transfer inside the family nets to zero).
  const ownTab = !hub && view.w !== 'all';
  const incomeAfterTransfers = () => {
    const p = view.w === 'other' ? view.memberId : cfg.memberId;
    let v = tot.income;
    for (const t of list) {
      if (t.type !== 'transfer' || !t.toMemberId) continue;
      const incoming = (t.direction === 'out' && t.toMemberId === p) || (t.direction === 'in' && t.ownerId === p);
      v += incoming ? t.amount : -t.amount;
    }
    return v;
  };
  const totalsHTML = () => {
    const exp = `<span class="expense num" title="Spending">−${moneyC(tot.expense)}</span>`;
    if (!ownTab) return `<span class="income num" title="Income">+${moneyC(tot.income)}</span>` + exp;
    const v = incomeAfterTransfers();
    return `<span class="${v < 0 ? 'expense' : 'income'} num" title="Income after transfers">${v < 0 ? '−' : '+'}${moneyC(Math.abs(v))}</span>` + exp;
  };
  const bottomHTML = () => `
        <span class="sumline small"><span title="Entries">${icon('receipt', { label: 'Entries' })} ${list.length}</span>${totalsHTML()}${balanceNow != null ? `<span class="balchip num ${balanceNow < 0 ? 'expense' : ''}" title="Balance in hand">Bal ${moneyC(balanceNow)}</span>` : ''}</span>
        <span class="row">${activeCount ? `<button class="btn small" data-clear>${icon('close')} Clear filters</button>` : ''}${hub ? `<button class="btn small" data-csv>${icon('download')} CSV</button><button class="btn small" data-bulk disabled>Recategorize</button>` : ''}</span>
`;
  const resultsHTML = () => `
    ${list.length ? (hub ? hubTable(page) : groupedList(page, { dayFilter: true, showMember: scope === 'all', as: view.w === 'me' ? cfg.memberId : view.w === 'other' ? view.memberId : 'family' })) : empty('No entries here.', activeCount ? 'Nothing matches these filters. Tap <b>Clear filters</b> above.' : 'Tap <b>+</b> below to add one.')}
    ${list.length > shown ? `<button class="btn" style="width:100%" data-more-rows>Show ${Math.min(200, list.length - shown)} more (${list.length - shown} left)</button>` : ''}
`;

  // ---- the bottom controls
  const periodText = () => (isMonth() ? monthLabel(f.m, false) : hasDateRange(f) ? 'chosen dates' : 'all time');
  // ‹ [Dec 2026] ›: the middle button switches to All time and back to the same month (fixed width, so the arrows never move)
  const monthHTML = () => `
      <button type="button" class="btn icon" data-mnav="-1" aria-label="Previous month" ${isMonth() ? '' : 'disabled'}>${icon('left')}</button>
      <button type="button" class="mtoggle" data-allmonths aria-pressed="${!isMonth()}" aria-label="${isMonth() ? `${esc(monthLabel(f.m, false))}. Tap for all time` : `${hasDateRange(f) ? 'Chosen dates' : 'All time'}. Tap for ${esc(monthLabel(lastMonth, false))}`}">${isMonth() ? shortMonth(f.m) : hasDateRange(f) ? 'Dates' : 'All time'}</button>
      <button type="button" class="btn icon" data-mnav="1" aria-label="Next month" ${isMonth() ? '' : 'disabled'}>${icon('right')}</button>`;
  const who = view.seg ? whoTabs()[view.w] : null;
  const scopeOrbLabel = (open) => `${open ? 'Hide' : 'Show'} the switcher: ${who ? `${who[1]}, ` : ''}${periodText()}`;
  const scopeOrbInner = (open) => `${icon(open ? 'down' : who ? who[0] : 'calendar')}<span class="tag" aria-hidden="true">${isMonth() ? mon(f.m) : hasDateRange(f) ? 'Dates' : 'All'}</span>`;
  const filterOrb = () => `<button type="button" class="orb filter" data-filter aria-haspopup="dialog" aria-label="Filter${f.q || hasDateRange(f) ? ' (on)' : ''}">${icon('filter')}<span class="badge" aria-hidden="true">${[f.q, hasDateRange(f)].filter(Boolean).length || ''}</span></button>`;
  const open = barOpen();

  const peer = hub ? null : otherMember(cfg.memberId);
  const peerAt = peer && cfg.peerSyncAt?.[peer.id];
  const hasChanges = !hub && db.all('transactions').some((t) => t.ownerId === cfg.memberId && (!peerAt || t.updatedAt > peerAt));
  root.innerHTML = `
    <div class="thumb no-print ${open ? 'open' : ''}" id="tx-thumb">
      <div class="dock glossy ${view.seg ? '' : 'solo'}" id="tx-dock">${view.seg ? whoSeg(view.w, { icons: true }) : ''}<div class="mrow" id="tx-month">${monthHTML()}</div></div>
      <button type="button" class="orb scope" data-bar aria-controls="tx-dock" aria-expanded="${open}" aria-label="${esc(scopeOrbLabel(open))}">${scopeOrbInner(open)}</button>
      <span id="tx-forb">${filterOrb()}</span>
    </div>
    ${hub ? '' : installBanner() + syncReminder(hasChanges, peer)}
    <div class="card">
      <div class="row between" id="tx-bottom">${bottomHTML()}</div>
      <div class="chips active-chips" id="active-chips">${chipsHTML()}</div>
    </div>
    <div id="tx-results">${resultsHTML()}</div>
    <div class="thumb-space" aria-hidden="true"></div>
  `;

  const selected = new Set();
  const bulkBtn = () => $('[data-bulk]', root);
  // Search and dates repaint the list, totals and buttons in place (the filter sheet stays open, the keyboard stays up).
  const repaint = () => {
    writeUrl(f);
    shown = 200;
    compute();
    $('#tx-bottom', root).innerHTML = bottomHTML();
    $('#tx-results', root).innerHTML = resultsHTML();
    $('#active-chips', root).innerHTML = chipsHTML();
    $('#tx-month', root).innerHTML = monthHTML();
    $('#tx-forb', root).innerHTML = filterOrb();
    const o = $('.orb.scope', root);
    const isOpen = $('#tx-thumb', root).classList.contains('open');
    o.innerHTML = scopeOrbInner(isOpen);
    o.setAttribute('aria-label', scopeOrbLabel(isOpen));
    selected.clear();
  };

  // ---- the filter sheet: one search box (note, category, subcategory, amount) and the date
  const datesHTML = () => {
    // a day picked here (or a range from an old link): only that date shows, with ✕ to go back to the presets
    const own = (f.df || f.dt) && !activePreset(f);
    const short = (d) => (d ? new Date(d + 'T00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '…');
    const label = !own ? '' : f.df === f.dt ? short(f.df) : `${short(f.df)} – ${short(f.dt)}`;
    const picker = `<label class="datebtn ${own ? 'on' : 'icon-only'}" title="Pick a date">${icon('calendar')}${label ? ` ${esc(label)}` : ''}<input id="fday" type="date" value="${esc(f.df === f.dt ? f.df : '')}" max="2100-12-31" aria-label="Pick a date"></label>`;
    if (own) return `${picker}<button type="button" class="icon-only" data-cleardate aria-label="Clear the date">${icon('close')}</button>`;
    return PRESETS.map(([k, l]) => `<button type="button" data-preset="${k}" class="${activePreset(f) === k ? 'on' : ''}" aria-pressed="${activePreset(f) === k}">${l}</button>`).join('') + picker;
  };
  const setDates = (df, dt) => {
    Object.assign(f, df || dt ? { df, dt, m: 'all' } : { df: '', dt: '', m: lastMonth });
    repaint();
  };
  const openFilter = () => {
    const s = sheet('Filter', `<div class="stack fsheet">
        <label class="search-field">${icon('search')}<input id="fq" type="search" enterkeyhint="search" autocomplete="off" placeholder="Note, category or amount…" title="Note, category, subcategory or amount. All words must match. Also: >500  <100  cat:food  note:rent" value="${esc(f.q)}" aria-label="Search note, category, subcategory or amount"></label>
        <div><h3 class="flabel">Date</h3><div class="chips date-chips date-row" id="fdates" role="group" aria-label="Date">${datesHTML()}</div></div>
        <div class="row fsheet-foot"><button type="button" class="btn grow" data-fclear>Clear all</button><button type="button" class="btn primary grow" data-close>Done</button></div>
      </div>`, { onClose: () => $('.orb.filter', root)?.focus() });
    const el = s.el;
    const q = $('#fq', el);
    const dates = () => {
      $('#fdates', el).innerHTML = datesHTML();
      const day = $('#fday', el);
      day.onclick = () => { try { day.showPicker?.(); } catch { /* ignore */ } };
      day.onchange = (e) => { setDates(e.target.value, e.target.value); dates(); };
    };
    dates();
    let timer;
    q.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { f.q = q.value; repaint(); }, 200); };
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.preset) { setDates(...Object.values(presetRange(b.dataset.preset))); dates(); }
      else if ('cleardate' in b.dataset) { setDates('', ''); dates(); }
      else if ('fclear' in b.dataset) {
        const hadDates = hasDateRange(f);
        Object.assign(f, BLANK, hadDates ? { m: lastMonth } : {});
        q.value = '';
        repaint(); dates(); q.focus();
      }
    });
    setTimeout(() => q.focus(), 50);
  };

  if (view.seg) {
    // swipe left / right to move between Mine, the other person, and Family
    const order = ['me', 'other', 'all'];
    onSwipe(root, (dir) => {
      const n = order.indexOf(view.w) + (dir === 'next' ? 1 : -1);
      if (n < 0 || n >= order.length) return false;
      setF({ w: order[n] === 'me' ? '' : order[n] });
    });
  }
  root.onclick = async (e) => {
    const b = e.target.closest('button');
    const th = e.target.closest('th[data-sort]');
    if (th) {
      sortState.dir = sortState.key === th.dataset.sort ? -sortState.dir : th.dataset.sort === 'date' || th.dataset.sort === 'amount' ? -1 : 1;
      sortState.key = th.dataset.sort;
      return ctx.refresh();
    }
    if (!b) return;
    if ('bar' in b.dataset) { // show / hide the bottom bar; the button changes in place so it keeps focus
      const th2 = $('#tx-thumb', root);
      const isOpen = th2.classList.toggle('open');
      try { localStorage.setItem(BAR_KEY, isOpen ? 'open' : ''); } catch { /* private mode */ }
      b.setAttribute('aria-expanded', String(isOpen));
      b.setAttribute('aria-label', scopeOrbLabel(isOpen));
      b.innerHTML = scopeOrbInner(isOpen);
    }
    else if ('filter' in b.dataset) openFilter();
    else if ('clear' in b.dataset) setF({ ...BLANK, m: hasDateRange(f) ? lastMonth : f.m });
    else if (b.dataset.rm) setF({ ...Object.fromEntries(b.dataset.rm.split(',').map((k) => [k, ''])), ...(b.dataset.rm.includes('df') ? { m: lastMonth } : {}) });
    else if (b.dataset.day) setF({ df: b.dataset.day, dt: b.dataset.day, m: 'all' });
    else if (b.dataset.w) setF({ w: b.dataset.w === 'me' ? '' : b.dataset.w });
    else if (b.dataset.mnav) setF({ m: addMonths(f.m, Number(b.dataset.mnav)), df: '', dt: '' });
    else if ('allmonths' in b.dataset) setF({ m: isMonth() ? 'all' : lastMonth, df: '', dt: '' });
    else if ('moreRows' in b.dataset) { shown += 200; ctx.refresh(); }
    else if ('csv' in b.dataset) { download(`mm-transactions-${stamp()}.csv`, reports.toCSV(list), 'text/csv'); }
    else if ('bulk' in b.dataset) bulkRecategorize([...selected], ctx);
  };
  root.onchange = (e) => {
    if (e.target.matches('[data-sel]')) {
      e.target.checked ? selected.add(e.target.dataset.sel) : selected.delete(e.target.dataset.sel);
    } else if (e.target.matches('[data-selall]')) {
      $$('[data-sel]', root).forEach((c) => { c.checked = e.target.checked; e.target.checked ? selected.add(c.dataset.sel) : selected.delete(c.dataset.sel); });
    } else return;
    const bb = bulkBtn();
    if (bb) { bb.disabled = !selected.size; bb.textContent = selected.size ? `Recategorize (${selected.size})` : 'Recategorize'; }
  };
}

function hubTable(list) {
  const arrow = (k) => (sortState.key === k ? (sortState.dir > 0 ? ' ▲' : ' ▼') : '');
  return `<div class="card" style="padding:0"><div class="table-wrap"><table class="tbl">
    <thead><tr><th><input type="checkbox" data-selall aria-label="Select all"></th>
      <th data-sort="date">Date${arrow('date')}</th><th data-sort="member">Member${arrow('member')}</th><th data-sort="category">Category${arrow('category')}</th>
      <th>Note</th><th>Account</th><th class="r" data-sort="amount">Amount${arrow('amount')}</th><th></th></tr></thead>
    <tbody>${list.map((t) => `<tr>
      <td><input type="checkbox" data-sel="${esc(t.id)}" aria-label="Select"></td>
      <td class="num">${esc(t.date)}</td>
      <td><span class="dot" style="background:${esc(tx.memberColor(t.ownerId))}"></span> ${esc(tx.memberName(t.ownerId))}</td>
      <td>${esc(cats.pathLabel(t))}</td><td>${esc(t.note)}</td><td>${payIcon(t)} ${esc(tx.accountName(t.accountId))}</td>
      <td class="r num ${t.type}">${t.type === 'income' ? '+' : t.type === 'expense' ? '−' : ''}${money(t.amount)}</td>
      <td>${tx.canEdit(t) ? `<a href="#/add?id=${esc(t.id)}" aria-label="Edit">${icon('edit')}</a>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
}

function bulkRecategorize(ids, ctx) {
  const rows = ids.map((id) => db.get('transactions', id)).filter(Boolean);
  const types = new Set(rows.map((t) => t.type));
  if (types.size !== 1 || types.has('transfer')) { toast('Select entries of one type (all expense, or all income).'); return; }
  const type = [...types][0];
  const tree = cats.tree(type);
  const s = sheet(`Recategorize ${rows.length} entries`, `
    <form class="stack">
      <label class="field"><span>Category</span><select name="cat" required><option value="">Choose…</option>${tree.map(({ cat }) => `<option value="${esc(cat.id)}">${esc(cat.icon)} ${esc(cat.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Subcategory (optional)</span><select name="sub"><option value="">None</option></select></label>
      <p class="muted small">This changes the Hub's copy of these entries. Members keep their own category on their phones.</p>
      <div class="row end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Apply</button></div>
    </form>`);
  const form = $('form', s.el);
  form.cat.onchange = () => {
    const subs = tree.find((x) => x.cat.id === form.cat.value)?.subs || [];
    form.sub.innerHTML = '<option value="">None</option>' + subs.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    await tx.updateMany(rows.map((t) => t.id), { categoryId: form.cat.value, subcategoryId: form.sub.value || null });
    s.close();
    toast(`${rows.length} entries updated`);
    ctx.refresh();
  };
}
