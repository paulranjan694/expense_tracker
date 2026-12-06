(() => {
  'use strict';

  const cfg = window.APP_CONFIG || {};
  const $ = (sel, root = document) => root.querySelector(sel);

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */
  // Whole rupees show as ₹12,000; anything with paise always shows two decimals (₹450.50).
  const inr = (digits) => new Intl.NumberFormat('en-IN', {
    style: 'currency', currency: 'INR', minimumFractionDigits: digits, maximumFractionDigits: digits
  });
  const nf0 = inr(0);
  const nf2 = inr(2);
  const money = (n) => {
    const v = Number(n) || 0;
    return Math.round(v * 100) % 100 === 0 ? nf0.format(v) : nf2.format(v);
  };
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => ymd(new Date());
  const curMonth = () => today().slice(0, 7);
  const addMonths = (m, delta) => {
    const [y, mo] = m.split('-').map(Number);
    const d = new Date(y, mo - 1 + delta, 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  };
  const monthLabel = (m) => {
    const [y, mo] = m.split('-').map(Number);
    return new Date(y, mo - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  };
  const dayLabel = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  };
  const monthBounds = (m) => [`${m}-01`, `${addMonths(m, 1)}-01`];

  // Tiny DOM builder. Uses textContent only, so notes can never inject HTML.
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.setAttribute('style', v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const SVGNS = 'http://www.w3.org/2000/svg';
  function s(tag, attrs = {}, ...kids) {
    const el = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    for (const kid of kids.flat()) {
      if (kid == null) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const cacheGet = (k) => { try { return JSON.parse(localStorage.getItem('et.' + k)); } catch { return null; } };
  const cacheSet = (k, v) => { try { localStorage.setItem('et.' + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };
  const cacheClear = () => {
    try {
      Object.keys(localStorage).filter((k) => k.startsWith('et.')).forEach((k) => localStorage.removeItem(k));
    } catch { /* ignore */ }
  };

  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function showFatal(msg) {
    const el = $('#fatal');
    el.textContent = msg;
    el.hidden = false;
  }

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */
  const state = {
    entered: false,
    cats: [],
    expenses: [],
    month: curMonth(),
    tab: 'expenses',
    editing: null,
    lastRefresh: 0
  };
  let sb = null;
  let chartToken = 0;

  const catName = (id) => (state.cats.find((c) => c.id === id) || {}).name || 'Unknown';
  const sortCats = () => state.cats.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  /* ------------------------------------------------------------------ */
  /* Data access                                                         */
  /* ------------------------------------------------------------------ */
  const EXP_COLS = 'id,spent_on,amount,category_id,note,struck,added_by';

  async function loadCats() {
    const { data, error } = await sb.from('categories').select('id,name');
    if (error) throw error;
    state.cats = data;
    sortCats();
    cacheSet('cats', state.cats);
  }

  async function loadExpenses() {
    const [from, to] = monthBounds(state.month);
    const { data, error } = await sb
      .from('expenses')
      .select(EXP_COLS)
      .gte('spent_on', from)
      .lt('spent_on', to)
      .order('spent_on', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) throw error;
    state.expenses = data;
    cacheSet('exp.' + state.month, data);
  }

  function setOnline(ok) {
    $('#offline-banner').hidden = ok;
  }

  async function refresh() {
    try {
      await Promise.all([loadCats(), loadExpenses()]);
      state.lastRefresh = Date.now();
      setOnline(true);
    } catch (err) {
      console.error(err);
      state.cats = cacheGet('cats') || state.cats;
      state.expenses = cacheGet('exp.' + state.month) || [];
      setOnline(false);
    }
    render();
  }

  /* ------------------------------------------------------------------ */
  /* Rendering                                                           */
  /* ------------------------------------------------------------------ */
  function render() {
    $('#month-label').textContent = monthLabel(state.month);
    $('#next-month').disabled = state.month >= curMonth();
    if (state.tab === 'expenses') renderList();
    else renderChart();
    renderSummary();
  }

  function renderSummary() {
    const live = state.expenses.filter((e) => !e.struck);
    const struck = state.expenses.length - live.length;
    const cents = live.reduce((sum, e) => sum + Math.round(Number(e.amount) * 100), 0);
    $('#month-total').textContent = money(cents / 100);
    $('#month-meta').textContent =
      `${live.length} ${live.length === 1 ? 'entry' : 'entries'} this month` +
      (struck ? ` · ${struck} struck out` : '');
  }

  function renderList() {
    const list = $('#list');
    list.replaceChildren();
    if (!state.expenses.length) {
      list.append(h('p', { class: 'empty' }, 'No expenses in this month yet. Tap + to add one.'));
      return;
    }
    const byDate = new Map();
    for (const e of state.expenses) {
      if (!byDate.has(e.spent_on)) byDate.set(e.spent_on, []);
      byDate.get(e.spent_on).push(e);
    }
    for (const [date, items] of byDate) {
      const cents = items.filter((e) => !e.struck).reduce((sum, e) => sum + Math.round(Number(e.amount) * 100), 0);
      list.append(
        h('section', { class: 'day' },
          h('header', { class: 'day-head' },
            h('span', {}, dayLabel(date)),
            h('span', {}, money(cents / 100))),
          items.map(rowEl))
      );
    }
  }

  function rowEl(e) {
    return h('article', { class: 'row' + (e.struck ? ' struck' : '') },
      h('div', { class: 'row-main' },
        h('div', { class: 'row-top' },
          h('span', { class: 'chip' }, catName(e.category_id)),
          e.struck ? h('span', { class: 'tag' }, 'struck out') : null),
        e.note ? h('div', { class: 'note' }, e.note) : null,
        e.added_by ? h('div', { class: 'by' }, 'by ' + e.added_by.split('@')[0]) : null),
      h('div', { class: 'row-side' },
        h('div', { class: 'amount' }, money(e.amount)),
        h('div', { class: 'actions' },
          h('button', { type: 'button', onclick: () => openDialog(e) }, 'Edit'),
          h('button', { type: 'button', onclick: () => toggleStrike(e) }, e.struck ? 'Restore' : 'Strike out'))));
  }

  /* ---------- Chart: where is the money going? ---------- */
  function chartBounds(range) {
    const now = curMonth();
    if (range === 'month') return monthBounds(state.month);
    if (range === 'last3') return [`${addMonths(now, -2)}-01`, `${addMonths(now, 1)}-01`];
    if (range === 'year') return [`${now.slice(0, 4)}-01-01`, `${Number(now.slice(0, 4)) + 1}-01-01`];
    return [null, null];
  }

  async function fetchChartRows(from, to) {
    const size = 1000;
    let all = [];
    for (let page = 0; ; page++) {
      let q = sb.from('expenses').select('amount,category_id').eq('struck', false).order('id');
      if (from) q = q.gte('spent_on', from);
      if (to) q = q.lt('spent_on', to);
      const { data, error } = await q.range(page * size, page * size + size - 1);
      if (error) throw error;
      all = all.concat(data);
      if (data.length < size) break;
    }
    return all;
  }

  async function renderChart() {
    const token = ++chartToken;
    const box = $('#chart-box');
    const range = $('#range').value;
    const [from, to] = chartBounds(range);
    const key = `chart.${range}.${from || 'all'}`;
    box.replaceChildren(h('p', { class: 'empty' }, 'Loading…'));
    let rows;
    try {
      rows = await fetchChartRows(from, to);
      cacheSet(key, rows);
    } catch (err) {
      console.error(err);
      rows = cacheGet(key);
    }
    if (token !== chartToken) return; // a newer render replaced this one
    if (!rows) {
      box.replaceChildren(h('p', { class: 'empty' }, 'Could not load chart data. Check your connection.'));
      return;
    }
    drawChart(box, rows);
  }

  function drawChart(box, rows) {
    const sums = new Map();
    let totalCents = 0;
    for (const r of rows) {
      const c = Math.round(Number(r.amount) * 100);
      sums.set(r.category_id, (sums.get(r.category_id) || 0) + c);
      totalCents += c;
    }
    if (!totalCents) {
      box.replaceChildren(h('p', { class: 'empty' }, 'No spending in this period yet.'));
      return;
    }

    let items = [...sums.entries()]
      .map(([id, cents]) => ({ name: catName(id), cents }))
      .sort((a, b) => b.cents - a.cents);
    const MAX_SLICES = 7;
    if (items.length > MAX_SLICES + 1) {
      const rest = items.slice(MAX_SLICES);
      items = items.slice(0, MAX_SLICES);
      items.push({
        name: `Everything else (${rest.length})`,
        cents: rest.reduce((sum, i) => sum + i.cents, 0)
      });
    }
    items.forEach((it, i) => { it.pct = (it.cents / totalCents) * 100; it.color = `var(--c${i + 1})`; });

    // Donut (circumference 100 so dash lengths equal percentages)
    let acc = 0;
    const svg = s('svg', { class: 'donut', viewBox: '0 0 42 42', role: 'img', 'aria-label': 'Spending share by category' },
      s('circle', { cx: 21, cy: 21, r: 15.915, fill: 'none', stroke: 'var(--line)', 'stroke-width': 6 }),
      items.map((it) => {
        const seg = s('circle', {
          cx: 21, cy: 21, r: 15.915, fill: 'none',
          stroke: it.color, 'stroke-width': 6,
          'stroke-dasharray': `${it.pct} ${100 - it.pct}`,
          'stroke-dashoffset': 25 - acc
        });
        acc += it.pct;
        return seg;
      }),
      s('text', { x: 21, y: 19.5, 'font-size': 2.4, opacity: 0.6 }, 'Total'),
      s('text', { x: 21, y: 24, 'font-size': 3.6, 'font-weight': 700 }, money(totalCents / 100))
    );

    const top = items[0];
    const max = top.cents;
    box.replaceChildren(
      h('p', { class: 'chart-headline' },
        'Most spent on ', h('strong', {}, top.name), ` — ${money(top.cents / 100)} (${top.pct.toFixed(0)}%)`),
      h('div', { class: 'donut-wrap' }, svg),
      h('div', { class: 'legend' },
        items.map((it) =>
          h('div', { class: 'legend-row' },
            h('div', { class: 'legend-top' },
              h('span', { class: 'legend-name' },
                h('span', { class: 'dot', style: `background:${it.color}` }), it.name),
              h('span', { class: 'legend-val' }, money(it.cents / 100),
                h('span', { class: 'pct' }, `${it.pct.toFixed(1)}%`))),
            h('div', { class: 'bar' },
              h('span', { style: `width:${(it.cents / max) * 100}%;background:${it.color}` })))))
    );
  }

  /* ------------------------------------------------------------------ */
  /* Add / edit                                                          */
  /* ------------------------------------------------------------------ */
  const NEW_CAT = '__new__';
  const userError = (message) => Object.assign(new Error(message), { userError: true });

  function fillCategorySelect(selectedId) {
    const sel = $('#f-category');
    sel.replaceChildren(
      ...state.cats.map((c) => h('option', { value: c.id }, c.name)),
      h('option', { value: NEW_CAT }, '+ New category…')
    );
    const fallback = cacheGet('lastcat');
    const pick = [selectedId, fallback].find((id) => id && state.cats.some((c) => c.id === id));
    sel.value = pick || (state.cats[0] ? state.cats[0].id : NEW_CAT);
    syncNewCatField();
  }

  function syncNewCatField() {
    const isNew = $('#f-category').value === NEW_CAT;
    $('#newcat-wrap').hidden = !isNew;
    if (isNew) $('#f-newcat').focus();
  }

  function openDialog(entry) {
    state.editing = entry || null;
    $('#dlg-title').textContent = entry ? 'Edit expense' : 'Add expense';
    $('#form-msg').textContent = '';
    $('#f-newcat').value = '';
    $('#f-amount').value = entry ? String(entry.amount) : '';
    $('#f-date').value = entry ? entry.spent_on : today();
    $('#f-note').value = entry ? (entry.note || '') : '';
    fillCategorySelect(entry ? entry.category_id : null);
    $('#save-btn').disabled = false;
    $('#dlg').showModal();
    if (!entry) $('#f-amount').focus();
  }

  async function ensureCategory() {
    const sel = $('#f-category').value;
    if (sel !== NEW_CAT) return sel;
    const name = $('#f-newcat').value.trim().replace(/\s+/g, ' ');
    if (!name) throw userError('Type a name for the new category.');
    if (name.length > 40) throw userError('Category names can be at most 40 characters.');
    const existing = state.cats.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing.id;
    const { data, error } = await sb.from('categories').insert({ name }).select('id,name').single();
    if (error) {
      if (error.code === '23505') { // someone just added the same name
        await loadCats();
        const again = state.cats.find((c) => c.name.toLowerCase() === name.toLowerCase());
        if (again) return again.id;
      }
      throw error;
    }
    state.cats.push(data);
    sortCats();
    cacheSet('cats', state.cats);
    return data.id;
  }

  async function onSave(ev) {
    ev.preventDefault();
    const msg = $('#form-msg');
    msg.textContent = '';

    const amount = Math.round($('#f-amount').valueAsNumber * 100) / 100;
    const date = $('#f-date').value;
    const note = $('#f-note').value.trim();
    if (!Number.isFinite(amount) || amount <= 0) { msg.textContent = 'Enter an amount greater than 0.'; return; }
    if (amount >= 1e10) { msg.textContent = 'That amount is too large.'; return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { msg.textContent = 'Pick a date.'; return; }
    if (!navigator.onLine) { msg.textContent = "You're offline. Your entry is still here — save once you're back online."; return; }

    const btn = $('#save-btn');
    btn.disabled = true;
    try {
      const category_id = await ensureCategory();
      const payload = { spent_on: date, amount, category_id, note: note || null };
      const q = state.editing
        ? sb.from('expenses').update(payload).eq('id', state.editing.id)
        : sb.from('expenses').insert(payload);
      const { error } = await q.select('id').single();
      if (error) throw error;

      cacheSet('lastcat', category_id);
      state.month = date.slice(0, 7); // jump to the month that now holds this entry
      $('#dlg').close();
      toast(state.editing ? 'Changes saved' : 'Expense added');
      await refresh();
    } catch (err) {
      if (!err.userError) console.error(err); // validation messages are expected, not errors
      msg.textContent = err.message || 'Could not save. Try again.';
    } finally {
      btn.disabled = false;
    }
  }

  async function toggleStrike(e) {
    if (!navigator.onLine) { toast("You're offline — try again when connected."); return; }
    const next = !e.struck;
    const { error } = await sb.from('expenses').update({ struck: next }).eq('id', e.id);
    if (error) { toast('Could not update: ' + error.message); return; }
    e.struck = next;
    cacheSet('exp.' + state.month, state.expenses);
    render();
    toast(next ? 'Struck out (excluded from totals)' : 'Restored');
  }

  /* ------------------------------------------------------------------ */
  /* Navigation                                                          */
  /* ------------------------------------------------------------------ */
  function setTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $('#tab-expenses').hidden = tab !== 'expenses';
    $('#tab-chart').hidden = tab !== 'chart';
    render();
  }

  async function changeMonth(delta) {
    const next = addMonths(state.month, delta);
    if (next > curMonth()) return;
    state.month = next;
    await refresh();
  }

  /* ------------------------------------------------------------------ */
  /* Auth + startup                                                      */
  /* ------------------------------------------------------------------ */
  function enterApp() {
    $('#auth-view').hidden = true;
    $('#app-view').hidden = false;
    const cachedCats = cacheGet('cats');
    if (cachedCats) state.cats = cachedCats;
    refresh();
  }

  function leaveApp() {
    $('#app-view').hidden = true;
    $('#auth-view').hidden = false;
    $('#login-password').value = '';
    $('#login-btn').disabled = false;
    state.cats = [];
    state.expenses = [];
  }

  function wireUi() {
    $('#login-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const msg = $('#login-msg');
      msg.textContent = '';
      const btn = $('#login-btn');
      btn.disabled = true;
      const { error } = await sb.auth.signInWithPassword({
        email: $('#login-email').value.trim(),
        password: $('#login-password').value
      });
      if (error) { msg.textContent = error.message; btn.disabled = false; }
    });

    $('#signout').addEventListener('click', async () => {
      await sb.auth.signOut();
      cacheClear();
    });

    $('#prev-month').addEventListener('click', () => changeMonth(-1));
    $('#next-month').addEventListener('click', () => changeMonth(1));
    $('#add-btn').addEventListener('click', () => openDialog(null));
    $('#cancel-btn').addEventListener('click', () => $('#dlg').close());
    $('#dlg').addEventListener('click', (e) => { if (e.target === $('#dlg')) $('#dlg').close(); });
    $('#f-category').addEventListener('change', syncNewCatField);
    $('#expense-form').addEventListener('submit', onSave);
    $('#range').addEventListener('change', renderChart);
    document.querySelectorAll('.tabs button').forEach((b) =>
      b.addEventListener('click', () => setTab(b.dataset.tab)));

    // Keep the two phones in step: refresh when coming back to the app.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.entered && Date.now() - state.lastRefresh > 20000) refresh();
    });
    window.addEventListener('online', () => { if (state.entered) refresh(); });
    window.addEventListener('offline', () => { if (state.entered) setOnline(false); });
  }

  function start() {
    const url = String(cfg.SUPABASE_URL || '');
    const key = String(cfg.SUPABASE_ANON_KEY || '');
    if (!url || !key || url.includes('YOUR-') || key.includes('YOUR-')) {
      showFatal('Setup needed: open config.js and paste in your Supabase project URL and anon key (see README.md).');
      return;
    }
    if (!window.supabase || !window.supabase.createClient) {
      showFatal('Could not load the Supabase library. Connect to the internet once and reload.');
      return;
    }
    sb = window.supabase.createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } });
    wireUi();

    sb.auth.onAuthStateChange((_event, session) => {
      // Deferred: calling Supabase inside this callback can deadlock.
      setTimeout(() => {
        if (session) {
          if (!state.entered) { state.entered = true; enterApp(); }
        } else {
          state.entered = false;
          leaveApp();
        }
      }, 0);
    });
  }

  start();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker failed:', err));
    });
  }
})();
