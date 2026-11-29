import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, APP_NAME } from './config.js';

const $app = document.getElementById('app');
const configured = SUPABASE_URL.startsWith('http') && !SUPABASE_ANON_KEY.startsWith('PASTE');
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
}) : null;

// ---------------------------------------------------------------- state
const S = {
  session: null, me: null,
  profiles: [], brands: [], statuses: [], types: [],
  tasks: new Map(),
  loaded: false, olderDoneLoaded: false,
  route: { page: 'today', id: null, task: null },
  view: localStorage.getItem('pm.view') || 'list',
  group: localStorage.getItem('pm.group') || 'date',
  f: { q: '', status: 'open', type: '', who: '', when: '', brand: '' },
  comments: [], activity: [],
  saving: 0, saveError: '',
  channel: null, offline: !navigator.onLine,
};
const DONE_WINDOW_DAYS = 45;

// ---------------------------------------------------------------- helpers
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => { try { const x = new URL(String(u || '').trim()); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };
const isUrlOrEmpty = (u) => !String(u || '').trim() || !!safeUrl(u);
const byId = (arr, id) => arr.find((x) => x.id === id);
const statusOf = (k) => S.statuses.find((s) => s.key === k) || { key: k, label: k, color: '#8a8f98', position: 99 };
const typeOf = (k) => S.types.find((t) => t.key === k) || { key: k, label: k, needs_design: true };
const brandOf = (id) => byId(S.brands, id);
const person = (id) => byId(S.profiles, id);
const pname = (id) => person(id)?.name || 'Someone';
const initials = (n) => (n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const isAdmin = () => S.me?.role === 'admin' && S.me?.active;
const PRIORITIES = [['urgent', 'Urgent', '#e5484d'], ['high', 'High', '#f5a524'], ['normal', 'Normal', '#3e63dd'], ['low', 'Low', '#8a8f98']];
const prioOf = (k) => PRIORITIES.find((p) => p[0] === k);
const prioTag = (k) => { const p = prioOf(k); return p ? `<span class="type" style="color:${p[2]};border-color:${p[2]}55">${p[1]}</span>` : ''; };
const fmtDue = (iso) => { if (!iso) return ''; const d = new Date(iso); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
const doneKeys = () => new Set(S.statuses.filter((s) => s.is_done).map((s) => s.key));
const isDone = (t) => doneKeys().has(t.status);

function flowFor(task) {
  const needsDesign = typeOf(task.type).needs_design;
  return [...S.statuses].sort((a, b) => a.position - b.position).filter((s) => needsDesign || !s.design_only);
}
function nextStatus(task) {
  const flow = flowFor(task);
  const i = flow.findIndex((s) => s.key === task.status);
  if (i === -1) return flow[0]?.key;           // e.g. a design-only status on a plain-text task
  return flow[i + 1]?.key || null;
}

const dayStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
function sendDate(t) {
  if (!t.send_at) return null;
  const d = new Date(t.send_at);
  if (t.send_time_set) return d;
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); // date-only: keep the calendar day
}
const fmtDay = (d) => d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const fmtTime = (d) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
function fmtSend(t, short) {
  const d = sendDate(t); if (!d) return '';
  const today = dayStart(new Date()); const day = dayStart(d);
  const diff = Math.round((day - today) / 864e5);
  const label = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : fmtDay(d);
  return t.send_time_set ? `${label}${short ? ' ' : ', '}${fmtTime(d)}` : label;
}
const isLate = (t) => { const d = sendDate(t); if (!d || isDone(t)) return false; return t.send_time_set ? d < new Date() : d < dayStart(new Date()); };
function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`; if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}
const pad = (n) => String(n).padStart(2, '0');
function toInputs(t) {
  const d = sendDate(t); if (!d) return { date: '', time: '' };
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: t.send_time_set ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '' };
}
function fromInputs(date, time) {
  if (!date) return { send_at: null, send_time_set: true };
  if (!time) return { send_at: `${date}T12:00:00Z`, send_time_set: false };
  return { send_at: new Date(`${date}T${time}`).toISOString(), send_time_set: true };
}
const urlsIn = (text) => [...new Set((String(text || '').match(/https?:\/\/[^\s<>()"']+/g) || []).map((u) => u.replace(/[.,;:!?]+$/, '')))];
function errMsg(e) {
  const m = e?.message || String(e);
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'No connection. Check your internet and try again.';
  if (/row-level security|permission denied/i.test(m)) return 'You do not have permission to do that.';
  return m;
}

function toast(msg, opts = {}) {
  const el = document.createElement('div');
  el.className = 'toast' + (opts.error ? ' err' : '');
  el.textContent = msg;
  if (opts.undo) {
    const b = document.createElement('button');
    b.textContent = 'Undo'; b.style.cssText = 'margin-left:12px;background:none;border:0;color:#9db4ff;font-weight:600;padding:0';
    b.onclick = () => { opts.undo(); el.remove(); };
    el.appendChild(b);
  }
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), opts.error ? 6000 : 4000);
}

async function fetchAll(build) {
  const out = []; const size = 1000;
  for (let from = 0; ; from += size) {
    const { data, error } = await build().range(from, from + size - 1);
    if (error) throw error;
    out.push(...data);
    if (data.length < size) return out;
  }
}

// ---------------------------------------------------------------- data
async function loadMe() {
  const { data, error } = await sb.from('profiles').select('*').eq('user_id', S.session.user.id).maybeSingle();
  if (error) throw error;
  S.me = data;
}

async function loadAll() {
  const since = new Date(Date.now() - DONE_WINDOW_DAYS * 864e5).toISOString();
  const [st, ty, pr, br] = await Promise.all([
    sb.from('statuses').select('*').order('position'),
    sb.from('task_types').select('*').order('position'),
    sb.from('profiles').select('*').order('name'),
    sb.from('brands').select('*').order('position').order('name'),
  ]);
  for (const r of [st, ty, pr, br]) if (r.error) throw r.error;
  S.statuses = st.data; S.types = ty.data; S.profiles = pr.data; S.brands = br.data;
  const done = S.statuses.filter((s) => s.is_done).map((s) => s.key);
  const open = await fetchAll(() => {
    let q = sb.from('tasks').select('*').eq('archived', false).order('id');
    if (done.length) q = q.not('status', 'in', `(${done.join(',')})`);
    return q;
  });
  const recent = done.length ? await fetchAll(() => sb.from('tasks').select('*').eq('archived', false)
    .in('status', done).gte('completed_at', since).order('id')) : [];
  const m = new Map();
  for (const t of [...open, ...recent]) m.set(t.id, t);
  if (S.olderDoneLoaded) for (const [id, t] of S.tasks) if (!m.has(id) && isDone(t)) m.set(id, t);
  S.tasks = m;
  S.loaded = true;
}

async function loadOlderDone() {
  const done = S.statuses.filter((s) => s.is_done).map((s) => s.key);
  const rows = await fetchAll(() => sb.from('tasks').select('*').eq('archived', false).in('status', done).order('id'));
  for (const t of rows) S.tasks.set(t.id, t);
  S.olderDoneLoaded = true;
}

function subscribe() {
  if (S.channel) sb.removeChannel(S.channel);
  S.channel = sb.channel('pm')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, (p) => {
      if (p.eventType === 'DELETE') S.tasks.delete(p.old.id);
      else if (p.new.archived) S.tasks.delete(p.new.id);
      else S.tasks.set(p.new.id, p.new);
      scheduleRender();
      if (S.route.task && (p.new?.id === S.route.task || p.old?.id === S.route.task)) loadTaskExtras(S.route.task);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'comments' }, (p) => {
      const tid = p.new?.task_id || p.old?.task_id;
      if (S.route.task && (!tid || tid === S.route.task)) loadTaskExtras(S.route.task);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'brands' }, async () => {
      const { data } = await sb.from('brands').select('*').order('position').order('name');
      if (data) { S.brands = data; scheduleRender(); }
    })
    .subscribe((status) => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setTimeout(() => refresh(true), 5000);
    });
}

let refreshing = false;
async function refresh(resub) {
  if (refreshing || !S.me?.active) return;
  refreshing = true;
  try { await loadAll(); if (resub) subscribe(); render(); }
  catch (e) { toast(errMsg(e), { error: true }); }
  finally { refreshing = false; }
}

async function loadTaskExtras(id) {
  const [c, a] = await Promise.all([
    sb.from('comments').select('*').eq('task_id', id).order('created_at'),
    sb.from('activity').select('*').eq('task_id', id).order('created_at', { ascending: false }).limit(40),
  ]);
  if (S.route.task !== id) return;
  S.comments = c.data || []; S.activity = a.data || [];
  renderDrawerExtras();
}

async function updateTask(id, patch, opts = {}) {
  const before = S.tasks.get(id); if (!before) return false;
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k]]));
  S.tasks.set(id, { ...before, ...patch });
  S.saving++; setSaved();
  if (!opts.noRender) scheduleRender();
  const { data, error } = await sb.from('tasks').update(patch).eq('id', id).select().maybeSingle();
  S.saving--;
  if (error || !data) {
    const cur = S.tasks.get(id); if (cur) S.tasks.set(id, { ...cur, ...old });
    S.saveError = error ? errMsg(error) : 'This task no longer exists.';
    toast('Not saved: ' + S.saveError, { error: true });
    setSaved(); render();
    return false;
  }
  S.saveError = '';
  S.tasks.set(id, data); setSaved();
  if (!opts.noRender) scheduleRender();
  return true;
}

async function setStatus(id, status) {
  const t = S.tasks.get(id); if (!t || t.status === status) return;
  const prev = t.status;
  if (await updateTask(id, { status })) {
    toast(`${t.title.slice(0, 40)} → ${statusOf(status).label}`, { undo: () => updateTask(id, { status: prev }) });
  }
}

// ---------------------------------------------------------------- routing
function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, task] = raw.split('/t/');
  const [page, id] = (path || 'today').split('/');
  const pages = ['today', 'all', 'mine', 'brand', 'team', 'brands'];
  S.route = { page: pages.includes(page) ? page : 'today', id: id || null, task: task || null };
}
const basePath = () => '#/' + S.route.page + (S.route.id ? '/' + S.route.id : '');
function go(hash) { if (location.hash === hash) onRoute(); else location.hash = hash; }
function openTask(id) { go(basePath() + '/t/' + id); }
function closeTask() { flushPending(); go(basePath()); }
let lastTask = null;
function onRoute() {
  parseRoute();
  if (S.route.task !== lastTask) { S.comments = []; S.activity = []; S.cdraft = ''; if (S.route.task) loadTaskExtras(S.route.task); }
  lastTask = S.route.task;
  render();
}
window.addEventListener('hashchange', onRoute);

// ---------------------------------------------------------------- filtering
function visibleTasks() {
  const r = S.route; const f = S.f; const uid = S.me.id;
  const q = f.q.trim().toLowerCase();
  const today0 = dayStart(new Date()); const tom0 = addDays(today0, 1); const after = addDays(today0, 2);
  const week = addDays(today0, 7);
  let list = [...S.tasks.values()].filter((t) => !brandOf(t.brand_id)?.archived || r.page === 'brand');
  if (r.page === 'brand') list = list.filter((t) => t.brand_id === r.id);
  else if (f.brand) list = list.filter((t) => t.brand_id === f.brand);
  if (r.page === 'mine') list = list.filter((t) => t.assignees.includes(uid));
  if (r.page === 'today') list = list.filter((t) => { const d = sendDate(t); return !isDone(t) && d && d < after; });
  if (f.status === 'open') list = list.filter((t) => !isDone(t));
  else if (f.status !== 'all') list = list.filter((t) => t.status === f.status);
  if (f.type) list = list.filter((t) => t.type === f.type);
  if (f.who === 'none') list = list.filter((t) => !t.assignees.length);
  else if (f.who) list = list.filter((t) => t.assignees.includes(f.who));
  if (f.when && r.page !== 'today') list = list.filter((t) => {
    const d = sendDate(t);
    if (f.when === 'none') return !d;
    if (!d) return false;
    if (f.when === 'overdue') return isLate(t);
    if (f.when === 'today') return d >= today0 && d < tom0;
    if (f.when === 'tomorrow') return d >= tom0 && d < after;
    if (f.when === 'week') return d >= today0 && d < week;
    return true;
  });
  if (q) list = list.filter((t) => (t.title + ' ' + (brandOf(t.brand_id)?.name || '') + ' ' + t.description).toLowerCase().includes(q));
  return list.sort((a, b) => {
    const da = sendDate(a), db = sendDate(b);
    if (da && db && +da !== +db) return da - db;
    if (!da !== !db) return da ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}

function groupTasks(list) {
  if (S.group === 'status' && S.route.page !== 'today') {
    return [...S.statuses].sort((a, b) => a.position - b.position)
      .map((s) => ({ key: s.key, label: s.label, color: s.color, items: list.filter((t) => t.status === s.key) }))
      .filter((g) => g.items.length);
  }
  const today0 = dayStart(new Date());
  const groups = new Map();
  const put = (key, label, t, cls) => { if (!groups.has(key)) groups.set(key, { key, label, cls, items: [] }); groups.get(key).items.push(t); };
  for (const t of list) {
    const d = sendDate(t);
    if (!d) { put('~none', 'No send date', t); continue; }
    if (isLate(t) && dayStart(d) < today0) { put('!late', 'Overdue', t, 'overdue'); continue; }
    const day = dayStart(d); const diff = Math.round((day - today0) / 864e5);
    const label = diff === 0 ? 'Today · ' + fmtDay(day) : diff === 1 ? 'Tomorrow · ' + fmtDay(day) : fmtDay(day);
    put(day.toISOString(), label, t);
  }
  return [...groups.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}

// ---------------------------------------------------------------- render: auth
function renderSetup() {
  $app.innerHTML = `<div class="auth"><div class="auth-card"><h1>${esc(APP_NAME)}</h1>
    <p>Not connected yet. Put the Supabase URL and anon key in <b>config.js</b>.</p></div></div>`;
}

function renderAuth(mode = 'in', msg = '') {
  const up = mode === 'up';
  $app.innerHTML = `<div class="auth"><form class="auth-card" id="authForm" autocomplete="on">
    <h1>${esc(APP_NAME)}</h1>
    <p>${up ? 'Create your account. An admin will approve it.' : 'Sign in to see your tasks.'}</p>
    ${up ? `<label class="field"><span>Your name</span><input class="input" name="name" required autocomplete="name"></label>` : ''}
    <label class="field"><span>Email</span><input class="input" name="email" type="email" required autocomplete="email"></label>
    <label class="field"><span>Password</span><input class="input" name="password" type="password" required minlength="8" autocomplete="${up ? 'new-password' : 'current-password'}"></label>
    <div class="form-error" id="authErr">${esc(msg)}</div>
    <button class="btn primary" type="submit">${up ? 'Create account' : 'Sign in'}</button>
    <div class="auth-switch">${up ? 'Have an account?' : 'New here?'} <button type="button" id="authSwitch">${up ? 'Sign in' : 'Create an account'}</button>
    ${up ? '' : '<div style="margin-top:8px">Forgot your password? Ask an admin to reset it.</div>'}</div>
  </form></div>`;
  document.getElementById('authSwitch').onclick = () => renderAuth(up ? 'in' : 'up');
  document.getElementById('authForm').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target); const btn = e.target.querySelector('button[type=submit]');
    const err = document.getElementById('authErr'); err.textContent = ''; btn.disabled = true;
    const email = String(fd.get('email')).trim().toLowerCase(); const password = String(fd.get('password'));
    try {
      if (up) {
        const { data, error } = await sb.auth.signUp({ email, password, options: { data: { name: String(fd.get('name')).trim() }, emailRedirectTo: location.origin + location.pathname } });
        if (error) throw error;
        if (!data.session) { renderAuth('in', 'Account created. Check your email to confirm it, then sign in.'); return; }
      } else {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (ex) {
      err.textContent = /Invalid login/i.test(ex.message) ? 'Wrong email or password.' : errMsg(ex);
      btn.disabled = false;
    }
  };
}

function renderPending() {
  $app.innerHTML = `<div class="auth"><div class="auth-card"><h1>Waiting for approval</h1>
    <p>Hi ${esc(S.me?.name || '')}. An admin needs to approve <b>${esc(S.me?.email || '')}</b> before you can see tasks.</p>
    <button class="btn primary" id="recheck">Check again</button>
    <div class="auth-switch"><button id="out">Sign out</button></div></div></div>`;
  document.getElementById('recheck').onclick = () => boot();
  document.getElementById('out').onclick = () => sb.auth.signOut();
}

// ---------------------------------------------------------------- render: app
let renderQueued = false;
function scheduleRender() { if (!renderQueued) { renderQueued = true; requestAnimationFrame(() => { renderQueued = false; render(); }); } }

function render() {
  if (!S.me?.active || !S.loaded) return;
  // keep focus & caret if the user is typing in the drawer / search
  const ae = document.activeElement; const keep = ae && ae.dataset && ae.dataset.keep;
  const caret = keep ? [ae.selectionStart, ae.selectionEnd] : null;
  const scroll = document.querySelector('.content')?.scrollTop || 0;
  const dscroll = document.querySelector('.drawer-body')?.scrollTop || 0;

  if (!document.querySelector('.shell')) {
    $app.innerHTML = `<div class="shell"><aside class="side" id="side"></aside>
      <section class="main"><div id="offline" class="offline" hidden>You are offline. Changes will not save until you reconnect.</div>
      <div id="top"></div><div class="content" id="content"></div></section></div><div id="drawer"></div><div id="modal"></div>`;
  }
  document.getElementById('offline').hidden = !S.offline;
  renderSide();
  renderMain();
  renderDrawer();
  document.querySelector('.content').scrollTop = scroll;
  const db = document.querySelector('.drawer-body'); if (db) db.scrollTop = dscroll;
  if (keep) {
    const el = document.querySelector(`[data-keep="${keep}"]`);
    if (el && el !== document.activeElement) { el.focus(); try { el.setSelectionRange(...caret); } catch {} }
  }
}

function renderSide() {
  const r = S.route; const uid = S.me.id;
  const open = [...S.tasks.values()].filter((t) => !isDone(t));
  const count = (fn) => open.filter(fn).length || '';
  const today0 = addDays(dayStart(new Date()), 2);
  const nav = (hash, label, n, on) => `<a class="nav-item ${on ? 'on' : ''}" href="${hash}"><span class="name">${label}</span><span class="count">${n}</span></a>`;
  const brands = S.brands.filter((b) => !b.archived);
  document.getElementById('side').innerHTML = `
    <div class="side-head"><span class="logo">A</span>${esc(APP_NAME)}</div>
    <div class="side-scroll">
    <nav>
      ${nav('#/today', 'Due soon', count((t) => { const d = sendDate(t); return d && d < today0; }), r.page === 'today')}
      ${nav('#/mine', 'My tasks', count((t) => t.assignees.includes(uid)), r.page === 'mine')}
      ${nav('#/all', 'All brands', open.length || '', r.page === 'all')}
    </nav>
    <div class="nav-label"><span>Brands</span>${isAdmin() ? '<button data-act="newBrand" title="Add brand">+</button>' : ''}</div>
    <nav>
      ${brands.map((b) => {
        const nu = safeUrl(b.notion_url);
        return `<div style="display:flex;align-items:center;gap:2px">
          <a class="nav-item ${r.page === 'brand' && r.id === b.id ? 'on' : ''}" style="flex:1;min-width:0" href="#/brand/${b.id}"><span class="name">${esc(b.name)}</span><span class="count">${count((t) => t.brand_id === b.id)}</span></a>
          ${nu ? `<a class="notion-dot" href="${esc(nu)}" target="_blank" rel="noopener" title="${esc(b.name)} brain in Notion">N</a>` : `<span class="notion-dot missing" title="No Notion link yet">N</span>`}
        </div>`;
      }).join('')}
    </nav>
    ${isAdmin() ? `<div class="nav-label"><span>Admin</span></div><nav>
      ${nav('#/brands', 'Brands &amp; links', '', r.page === 'brands')}
      ${nav('#/team', 'Team', S.profiles.filter((p) => !p.active).length ? `${S.profiles.filter((p) => !p.active).length} waiting` : '', r.page === 'team')}
    </nav>` : ''}
    </div>
    <div class="side-foot"><span class="av">${esc(initials(S.me.name))}</span><span class="who" data-act="profile" style="cursor:pointer" title="Your profile">${esc(S.me.name)}</span>
      <button data-act="signout" title="Sign out">Sign out</button></div>`;
}

function filterBar(showBrand) {
  const f = S.f; const r = S.route;
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`;
  const active = S.profiles.filter((p) => p.active);
  return `<div class="filters">
    <input class="input search" placeholder="Search tasks" value="${esc(f.q)}" data-f="q" data-keep="search">
    <select class="input" data-f="status">${opt('open', 'Open tasks', f.status)}${opt('all', 'All statuses', f.status)}
      ${S.statuses.map((s) => opt(s.key, s.label, f.status)).join('')}</select>
    <select class="input" data-f="type">${opt('', 'All types', f.type)}${S.types.map((t) => opt(t.key, t.label, f.type)).join('')}</select>
    <select class="input" data-f="who">${opt('', 'Anyone', f.who)}${opt(S.me.id, 'Me', f.who)}${opt('none', 'Unassigned', f.who)}
      ${active.filter((p) => p.id !== S.me.id).map((p) => opt(p.id, p.name, f.who)).join('')}</select>
    ${showBrand ? `<select class="input" data-f="brand">${opt('', 'All brands', f.brand)}${S.brands.filter((b) => !b.archived).map((b) => opt(b.id, b.name, f.brand)).join('')}</select>` : ''}
    ${r.page !== 'today' ? `<select class="input" data-f="when">${opt('', 'Any date', f.when)}${opt('overdue', 'Overdue', f.when)}${opt('today', 'Today', f.when)}
      ${opt('tomorrow', 'Tomorrow', f.when)}${opt('week', 'Next 7 days', f.when)}${opt('none', 'No send date', f.when)}</select>` : ''}
    <span class="spacer" style="flex:1"></span>
    ${r.page !== 'today' ? `<span class="seg">${['date', 'status'].map((g) => `<button data-group="${g}" class="${S.group === g ? 'on' : ''}">By ${g}</button>`).join('')}</span>` : ''}
    <span class="seg">${['list', 'board'].map((v) => `<button data-view="${v}" class="${S.view === v ? 'on' : ''}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</span>
  </div>`;
}

function renderMain() {
  const r = S.route; const top = document.getElementById('top'); const content = document.getElementById('content');
  const menu = `<button class="btn small menu-btn" data-act="menu">☰</button>`;
  if (r.page === 'team') { top.innerHTML = `<div class="topbar">${menu}<h2>Team</h2><span class="spacer"></span><button class="btn primary" data-act="newPerson">Add person</button></div>`; content.innerHTML = teamPage(); return; }
  if (r.page === 'brands') {
    top.innerHTML = `<div class="topbar">${menu}<h2>Brands &amp; links</h2><span class="spacer"></span><button class="btn primary" data-act="newBrand">Add brand</button></div>`;
    content.innerHTML = brandsPage(); return;
  }
  let title = 'Due soon: overdue, today & tomorrow'; let links = '';
  if (r.page === 'all') title = 'All brands';
  if (r.page === 'mine') title = 'My tasks';
  if (r.page === 'brand') {
    const b = brandOf(r.id);
    if (!b) { top.innerHTML = `<div class="topbar">${menu}<h2>Brand not found</h2></div>`; content.innerHTML = ''; return; }
    title = b.name;
    const chip = (u, label, strong) => { const s = safeUrl(u); return s ? `<a class="chip-link ${strong ? 'strong' : ''}" href="${esc(s)}" target="_blank" rel="noopener">${label} ↗</a>` : (strong ? `<span class="chip-link missing">No Notion link yet${isAdmin() ? ' · add it in Brands &amp; links' : ''}</span>` : ''); };
    links = `<div class="brand-links">${chip(b.notion_url, 'Brand brain (Notion)', true)}${chip(b.figma_url, 'Figma')}${chip(b.klaviyo_url, 'Klaviyo')}${chip(b.calendar_url, 'Calendar')}
      ${isAdmin() ? `<button class="btn small" data-act="editBrand" data-id="${b.id}">Edit brand</button>` : ''}</div>
      ${b.notes ? `<div style="padding:0 20px 8px;color:var(--muted);font-size:13px;white-space:pre-wrap">${esc(b.notes)}</div>` : ''}`;
  }
  top.innerHTML = `<div class="topbar">${menu}<h2>${esc(title)}</h2><span class="spacer"></span>
    <button class="btn primary" data-act="newTask">New task</button></div>${links}${filterBar(r.page !== 'brand')}`;
  const list = visibleTasks();
  const showOlder = !S.olderDoneLoaded && (S.f.status === 'all' || doneKeys().has(S.f.status)) && r.page !== 'today';
  const older = showOlder ? `<div style="text-align:center;margin-top:10px"><button class="btn small" data-act="older">Load completed tasks older than ${DONE_WINDOW_DAYS} days</button></div>` : '';
  if (!list.length) { content.innerHTML = `<div class="empty">${r.page === 'today' ? 'Nothing overdue, due today or tomorrow. 🎉' : 'No tasks match.'}</div>${older}`; return; }
  content.innerHTML = (S.view === 'board' ? boardView(list) : listView(list)) + older;
}

function pill(t, clickable = true) {
  const s = statusOf(t.status);
  const tag = clickable ? 'button' : 'span';
  return `<${tag} class="pill" ${clickable ? `data-act="statusMenu" data-id="${t.id}"` : ''} style="color:${esc(s.color)};border-color:${esc(s.color)}33;background:${esc(s.color)}12"><i style="background:${esc(s.color)}"></i>${esc(s.label)}</${tag}>`;
}
const avatars = (ids) => `<span class="avatars">${ids.slice(0, 3).map((id) => `<span class="av" title="${esc(pname(id))}">${esc(initials(pname(id)))}</span>`).join('')}${ids.length > 3 ? `<span class="av">+${ids.length - 3}</span>` : ''}</span>`;
function linkIcons(t) {
  const b = brandOf(t.brand_id);
  const one = (u, l, title) => { const s = safeUrl(u); return s ? `<a class="lk" href="${esc(s)}" target="_blank" rel="noopener" title="${title}">${l}</a>` : `<span class="lk off">${l}</span>`; };
  return `<span class="links">${one(b?.notion_url, 'N', 'Brand brain (Notion)')}${one(t.copy_doc_url, 'D', 'Copy doc')}${one(t.figma_url, 'F', 'Figma')}</span>`;
}

function listView(list) {
  return groupTasks(list).map((g) => `<div class="group">
    <div class="group-head ${g.cls || ''}">${g.color ? `<i style="width:8px;height:8px;border-radius:50%;background:${esc(g.color)}"></i>` : ''}${esc(g.label)} <span class="n">${g.items.length}</span></div>
    <div class="rows">${g.items.map((t) => `<div class="row ${S.route.task === t.id ? 'sel' : ''}" data-open="${t.id}">
      <div>${pill(t)}</div>
      <div class="title" title="${esc(t.title)}">${esc(t.title)}</div>
      <div class="muted hide-sm">${esc(brandOf(t.brand_id)?.name || '')}</div>
      <div class="hide-sm" style="display:flex;gap:4px;overflow:hidden">${prioTag(t.priority)}<span class="type">${esc(typeOf(t.type).label)}</span></div>
      <div class="muted ${isLate(t) ? 'late' : ''}" title="${t.due_at ? 'Work due ' + esc(fmtDue(t.due_at)) : ''}">${esc(fmtSend(t, true)) || (t.due_at ? 'Due ' + esc(fmtDue(t.due_at)) : '')}</div>
      <div class="hide-sm">${avatars(t.assignees)}</div>
      <div class="hide-sm">${linkIcons(t)}</div>
    </div>`).join('')}</div></div>`).join('');
}

function boardView(list) {
  const cols = [...S.statuses].sort((a, b) => a.position - b.position)
    .filter((s) => S.f.status === 'all' || S.f.status === s.key || (S.f.status === 'open' && !s.is_done));
  return `<div class="board">${cols.map((s) => {
    const items = list.filter((t) => t.status === s.key);
    return `<div class="col" data-col="${s.key}"><div class="col-head"><i style="width:8px;height:8px;border-radius:50%;background:${esc(s.color)}"></i>${esc(s.label)} <span class="n">${items.length}</span></div>
      <div class="col-body">${items.map((t) => `<div class="card" draggable="true" data-open="${t.id}" data-drag="${t.id}">
        <div class="t">${esc(t.title)}</div>
        <div class="meta"><span>${esc(brandOf(t.brand_id)?.name || '')}</span>${t.send_at ? `<span class="${isLate(t) ? 'late' : ''}" style="${isLate(t) ? 'color:var(--danger)' : ''}">· ${esc(fmtSend(t, true))}</span>` : ''}
        ${prioTag(t.priority)}<span class="type">${esc(typeOf(t.type).label)}</span>${avatars(t.assignees)}</div></div>`).join('')}</div></div>`;
  }).join('')}</div>`;
}

// ---------------------------------------------------------------- drawer
function renderDrawer() {
  const el = document.getElementById('drawer');
  const id = S.route.task;
  if (!id) { el.innerHTML = ''; el.dataset.task = ''; return; }
  const t = S.tasks.get(id);
  if (!t) {
    el.innerHTML = `<div class="drawer-bg" data-act="closeTask"></div><div class="drawer"><div class="drawer-head"><span class="saved"></span><button class="btn small" data-act="closeTask">Close</button></div>
      <div class="drawer-body"><p class="empty">Loading task…</p></div></div>`;
    fetchSingle(id);
    return;
  }
  // Keep whatever the user is typing: never overwrite a focused field or one with an unsaved edit.
  const keepVals = {};
  if (el.dataset.task === id) el.querySelectorAll('[data-field]').forEach((x) => {
    if (x === document.activeElement || pending.has(id + ':' + x.dataset.field)) keepVals[x.dataset.field] = x.value;
  });
  el.dataset.task = id;
  const b = brandOf(t.brand_id); const flow = flowFor(t); const next = nextStatus(t);
  const inp = toInputs(t);
  const active = S.profiles.filter((p) => p.active || t.assignees.includes(p.id));
  const link = (u, label, strong) => { const s = safeUrl(u); return s ? `<a class="chip-link ${strong ? 'strong' : ''}" href="${esc(s)}" target="_blank" rel="noopener">${label} ↗</a>` : ''; };
  el.innerHTML = `<div class="drawer-bg" data-act="closeTask"></div>
  <div class="drawer" role="dialog" aria-label="Task">
    <div class="drawer-head"><span class="saved" id="saved"></span>
      <button class="btn small" data-act="copyLink" data-id="${t.id}">Copy link</button>
      ${isAdmin() ? `<button class="btn small danger" data-act="deleteTask" data-id="${t.id}">Delete</button>` : `<button class="btn small" data-act="archiveTask" data-id="${t.id}">Archive</button>`}
      <button class="btn small" data-act="closeTask">Close</button></div>
    <div class="drawer-body">
      <div style="font-size:12.5px;color:var(--muted);margin-bottom:2px"><a href="#/brand/${t.brand_id}">${esc(b?.name || 'No brand')}</a></div>
      <textarea class="title-input" rows="1" data-field="title" data-keep="title">${esc(t.title)}</textarea>
      <div class="links-row">${link(b?.notion_url, 'Brand brain (Notion)', true)}${link(t.copy_doc_url, 'Copy doc')}${link(t.figma_url, 'Figma')}${link(b?.klaviyo_url, 'Klaviyo')}${link(t.clickup_url, 'Old ClickUp task')}</div>
      <div class="steps">
        ${flow.map((s) => `<button class="step ${s.key === t.status ? 'on' : ''}" data-act="setStatus" data-id="${t.id}" data-status="${s.key}" style="${s.key === t.status ? `color:${esc(s.color)}` : ''}"><i style="background:${esc(s.color)}"></i>${esc(s.label)}</button>`).join('')}
        ${!flow.some((s) => s.key === t.status) ? `<span class="step on" style="color:${esc(statusOf(t.status).color)}"><i style="background:${esc(statusOf(t.status).color)}"></i>${esc(statusOf(t.status).label)}</span>` : ''}
        ${next ? `<button class="btn primary small next-btn" data-act="setStatus" data-id="${t.id}" data-status="${next}">Move to ${esc(statusOf(next).label)} →</button>` : ''}
      </div>
      <div class="grid2">
        <label class="field"><span>Brand</span><select class="input" data-field="brand_id">${S.brands.filter((x) => !x.archived || x.id === t.brand_id).map((x) => `<option value="${x.id}" ${x.id === t.brand_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
        <label class="field"><span>Type</span><select class="input" data-field="type">${S.types.map((x) => `<option value="${x.key}" ${x.key === t.type ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
        <label class="field"><span>Send date</span><input class="input" type="date" data-field="send_date" value="${inp.date}"></label>
        <label class="field"><span>Send time (optional)</span><input class="input" type="time" data-field="send_time" value="${inp.time}" ${inp.date ? '' : 'disabled'}></label>
        <label class="field"><span>Copy doc link</span><input class="input" data-field="copy_doc_url" data-keep="copy" placeholder="https://docs.google.com/…" value="${esc(t.copy_doc_url || '')}"></label>
        <label class="field"><span>Figma link</span><input class="input" data-field="figma_url" data-keep="figma" placeholder="https://www.figma.com/…" value="${esc(t.figma_url || '')}"></label>
        <label class="field"><span>Priority</span><select class="input" data-field="priority"><option value="">None</option>${PRIORITIES.map((p) => `<option value="${p[0]}" ${t.priority === p[0] ? 'selected' : ''}>${p[1]}</option>`).join('')}</select></label>
        <label class="field"><span>Work due date (deadline for the task)</span><input class="input" type="date" data-field="due_date" value="${t.due_at ? toInputs({ send_at: t.due_at, send_time_set: false }).date : ''}"></label>
      </div>
      <div class="field"><span style="display:block;font-size:12px;color:var(--muted);margin-bottom:6px;font-weight:500">Assigned to</span>
        <div class="assignee-box">${active.map((p) => `<label class="${t.assignees.includes(p.id) ? 'on' : ''}"><input type="checkbox" data-assign="${p.id}" ${t.assignees.includes(p.id) ? 'checked' : ''}>${esc(p.name)}</label>`).join('') || '<span class="muted">No team members yet</span>'}</div></div>
      <div class="section-title">Details, copy &amp; notes</div>
      <textarea class="input" data-field="description" data-keep="desc" rows="10" placeholder="Brief, subject lines, copy, notes for the designer…">${esc(t.description)}</textarea>
      <div class="found-links">${urlsIn(t.description).map((u) => { const s = safeUrl(u); return s ? `<a href="${esc(s)}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\/(www\.)?/, ''))}</a>` : ''; }).join('')}</div>
      <div id="extras"></div>
      <div style="color:var(--faint);font-size:12px;margin-top:18px">Created ${esc(ago(t.created_at))}${t.created_by ? ' by ' + esc(pname(t.created_by)) : ''} · updated ${esc(ago(t.updated_at))}${t.clickup_id ? ' · imported from ClickUp' : ''}</div>
    </div>
  </div>`;
  for (const [f, v] of Object.entries(keepVals)) { const x = el.querySelector(`[data-field="${f}"]`); if (x) x.value = v; }
  autoGrow(el.querySelector('.title-input'));
  renderDrawerExtras();
  setSaved();
}

async function fetchSingle(id) {
  const { data } = await sb.from('tasks').select('*').eq('id', id).maybeSingle();
  if (data) { S.tasks.set(id, data); render(); }
  else if (S.route.task === id) { toast('That task was deleted or archived.', { error: true }); closeTask(); }
}

function renderDrawerExtras() {
  const box = document.getElementById('extras'); if (!box) return;
  const draft = S.cdraft || '';
  const actLine = (a) => {
    let what = a.kind;
    if (a.kind === 'created') what = 'created this task';
    if (a.kind === 'status') what = `moved ${statusOf(a.detail.from).label} → ${statusOf(a.detail.to).label}`;
    if (a.kind === 'assignees') what = `set assignees: ${(a.detail.to || []).map(pname).join(', ') || 'nobody'}`;
    if (a.kind === 'send_at') what = a.detail.to ? `changed send date to ${new Date(a.detail.to).toLocaleString()}` : 'removed the send date';
    return `<div class="act">${esc(a.actor ? pname(a.actor) : 'System')} ${esc(what)} · ${esc(ago(a.created_at))}</div>`;
  };
  box.innerHTML = `<div class="section-title">Comments</div>
    ${S.comments.map((c) => `<div class="comment"><div class="by"><b>${esc(pname(c.author))}</b><span>${esc(ago(c.created_at))}</span>
      ${c.author === S.me.id || isAdmin() ? `<button data-act="delComment" data-id="${c.id}">Delete</button>` : ''}</div><div class="body">${linkify(c.body)}</div></div>`).join('') || '<div class="act">No comments yet.</div>'}
    <form class="comment-form" id="cform"><textarea class="input" id="cbody" data-keep="cbody" placeholder="Write a comment…" required>${esc(draft)}</textarea><button class="btn primary" type="submit">Send</button></form>
    <div class="section-title">History</div>${S.activity.map(actLine).join('') || '<div class="act">—</div>'}`;
}
function linkify(text) {
  return esc(text).replace(/https?:\/\/[^\s<>()"']+/g, (u) => { const s = safeUrl(u.replace(/&amp;/g, '&')); return s ? `<a href="${esc(s)}" target="_blank" rel="noopener">${u}</a>` : u; });
}
function autoGrow(el) { if (!el) return; el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; }
function setSaved() {
  const el = document.getElementById('saved'); if (!el) return;
  el.className = 'saved' + (S.saveError ? ' err' : '');
  el.textContent = S.saving ? 'Saving…' : S.saveError ? 'Not saved' : 'All changes saved';
}

// debounced text saves
const pending = new Map();
function queueSave(id, field, value, delay = 700) {
  const key = id + ':' + field;
  clearTimeout(pending.get(key)?.timer);
  pending.set(key, { id, field, value, timer: setTimeout(() => { pending.delete(key); saveField(id, field, value); }, delay) });
}
function flushPending() {
  for (const [key, p] of pending) { clearTimeout(p.timer); pending.delete(key); saveField(p.id, p.field, p.value); }
}
window.addEventListener('beforeunload', (e) => { if (pending.size || S.saving) { flushPending(); e.preventDefault(); e.returnValue = ''; } });

function saveField(id, field, value) {
  const t = S.tasks.get(id); if (!t) return;
  if (field === 'title') {
    const v = value.trim();
    if (!v) { toast('A task needs a title.', { error: true }); render(); return; }
    if (v !== t.title) updateTask(id, { title: v }, { noRender: true });
    return;
  }
  if (field === 'copy_doc_url' || field === 'figma_url') {
    const v = value.trim();
    if (!isUrlOrEmpty(v)) { S.saveError = 'Links must start with https://'; setSaved(); toast('Links must start with https://', { error: true }); return; }
    if ((t[field] || '') !== v) updateTask(id, { [field]: v || null }, { noRender: true });
    return;
  }
  if (field === 'description' && value !== t.description) updateTask(id, { description: value }, { noRender: true });
}

// ---------------------------------------------------------------- admin pages
function teamPage() {
  if (!isAdmin()) return '<div class="empty">Admins only.</div>';
  const rows = [...S.profiles].sort((a, b) => (a.active === b.active ? a.name.localeCompare(b.name) : a.active ? 1 : -1));
  return `<p style="color:var(--muted);margin-top:0">Add a person here, then send them the app link. They click "Create an account" with the same email and they are in. Anyone else who signs up waits here for your approval.</p>
  <table class="table"><tr><th>Name</th><th>Email</th><th>Role</th><th>Access</th><th></th></tr>
  ${rows.map((p) => `<tr><td>${esc(p.name)}${p.id === S.me.id ? ' <span class="badge">you</span>' : ''}</td><td>${esc(p.email)}</td>
    <td><select class="input" data-role="${p.id}" style="width:auto">${['member', 'admin'].map((r) => `<option ${p.role === r ? 'selected' : ''} value="${r}">${r === 'admin' ? 'Admin' : 'Team member'}</option>`).join('')}</select></td>
    <td>${p.active ? (p.user_id ? '<span class="badge">Active</span>' : '<span class="badge">Not signed up yet</span>') : '<span class="badge warn">Waiting</span>'}</td>
    <td style="text-align:right;white-space:nowrap">${p.active
      ? (p.id === S.me.id ? '' : `<button class="btn small" data-act="toggleActive" data-id="${p.id}">Remove access</button>`)
      : `<button class="btn small primary" data-act="toggleActive" data-id="${p.id}">Approve</button>`}
      ${p.user_id ? `<button class="btn small" data-act="resetPw" data-id="${p.id}">Set password</button>` : `<button class="btn small" data-act="editPerson" data-id="${p.id}">Edit</button>`}</td></tr>`).join('')}
  </table>`;
}

function brandsPage() {
  if (!isAdmin()) return '<div class="empty">Admins only.</div>';
  const cell = (u) => { const s = safeUrl(u); return s ? `<a href="${esc(s)}" target="_blank" rel="noopener">open ↗</a>` : '<span style="color:var(--faint)">—</span>'; };
  return `<table class="table"><tr><th>Brand</th><th>Notion brain</th><th>Figma</th><th>Klaviyo</th><th>Calendar</th><th>Open tasks</th><th></th></tr>
  ${S.brands.map((b) => `<tr style="${b.archived ? 'opacity:.5' : ''}"><td><a href="#/brand/${b.id}">${esc(b.name)}</a>${b.archived ? ' <span class="badge">archived</span>' : ''}</td>
    <td>${safeUrl(b.notion_url) ? cell(b.notion_url) : '<span class="badge warn">missing</span>'}</td><td>${cell(b.figma_url)}</td><td>${cell(b.klaviyo_url)}</td><td>${cell(b.calendar_url)}</td>
    <td>${[...S.tasks.values()].filter((t) => t.brand_id === b.id && !isDone(t)).length}</td>
    <td style="text-align:right"><button class="btn small" data-act="editBrand" data-id="${b.id}">Edit</button></td></tr>`).join('')}</table>`;
}

// ---------------------------------------------------------------- modals
function modal(html, onSubmit) {
  const el = document.getElementById('modal');
  el.innerHTML = `<div class="modal-bg" data-act="closeModal"><form class="modal" id="mform" novalidate>${html}<div class="form-error" id="merr"></div>
    <div class="modal-actions"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn primary" type="submit">Save</button></div></form></div>`;
  const form = document.getElementById('mform');
  form.querySelector('input,select,textarea')?.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    try { const msg = await onSubmit(new FormData(form)); if (msg) throw new Error(msg); el.innerHTML = ''; }
    catch (ex) { document.getElementById('merr').textContent = errMsg(ex); btn.disabled = false; }
  };
}
const closeModal = () => { document.getElementById('modal').innerHTML = ''; };

function newTaskModal() {
  const brandId = S.route.page === 'brand' ? S.route.id : S.f.brand || '';
  const active = S.profiles.filter((p) => p.active);
  modal(`<h3>New task</h3>
    <label class="field"><span>Brand</span><select class="input" name="brand_id" required><option value="">Choose a brand</option>
      ${S.brands.filter((b) => !b.archived).map((b) => `<option value="${b.id}" ${b.id === brandId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
    <label class="field"><span>Title</span><input class="input" name="title" required placeholder="e.g. DESIGN | Black Friday early access"></label>
    <div class="grid2">
      <label class="field"><span>Type</span><select class="input" name="type">${S.types.map((t) => `<option value="${t.key}">${esc(t.label)}</option>`).join('')}</select></label>
      <label class="field"><span>Status</span><select class="input" name="status">${S.statuses.filter((s) => !s.is_done).map((s) => `<option value="${s.key}">${esc(s.label)}</option>`).join('')}</select></label>
      <label class="field"><span>Send date</span><input class="input" type="date" name="date"></label>
      <label class="field"><span>Send time (optional)</span><input class="input" type="time" name="time"></label>
    </div>
    <label class="field"><span>Assign to</span><select class="input" name="assignee"><option value="">Nobody yet</option>${active.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>`,
  async (fd) => {
    const title = String(fd.get('title') || '').trim();
    if (!fd.get('brand_id')) return 'Choose a brand.';
    if (!title) return 'Give the task a title.';
    const when = fromInputs(fd.get('date'), fd.get('time'));
    const row = { brand_id: fd.get('brand_id'), title, type: fd.get('type'), status: fd.get('status'), ...when, assignees: fd.get('assignee') ? [fd.get('assignee')] : [] };
    if (!typeOf(row.type).needs_design && statusOf(row.status).design_only) row.status = 'upload_to_klaviyo';
    const { data, error } = await sb.from('tasks').insert(row).select().single();
    if (error) throw error;
    S.tasks.set(data.id, data); openTask(data.id);
  });
}

function brandModal(id) {
  const b = id ? brandOf(id) : {};
  const f = (name, label, ph) => `<label class="field"><span>${label}</span><input class="input" name="${name}" value="${esc(b[name] || '')}" placeholder="${ph}"></label>`;
  modal(`<h3>${id ? 'Edit brand' : 'Add brand'}</h3>
    <label class="field"><span>Name</span><input class="input" name="name" required value="${esc(b.name || '')}"></label>
    ${f('notion_url', 'Notion brain link', 'https://www.notion.so/…')}${f('figma_url', 'Figma file', 'https://www.figma.com/…')}
    ${f('klaviyo_url', 'Klaviyo account', 'https://www.klaviyo.com/…')}${f('calendar_url', 'Campaign calendar', 'https://docs.google.com/…')}
    <label class="field"><span>Notes for the team</span><textarea class="input" name="notes" style="min-height:70px">${esc(b.notes || '')}</textarea></label>
    ${id ? `<label style="display:flex;gap:8px;align-items:center;margin-bottom:8px"><input type="checkbox" name="archived" ${b.archived ? 'checked' : ''}> Archived (hidden from the sidebar)</label>` : ''}`,
  async (fd) => {
    const row = { name: String(fd.get('name') || '').trim(), notes: String(fd.get('notes') || '').trim() || null };
    if (!row.name) return 'Name is required.';
    for (const k of ['notion_url', 'figma_url', 'klaviyo_url', 'calendar_url']) {
      const v = String(fd.get(k) || '').trim();
      if (!isUrlOrEmpty(v)) return 'Links must start with https://';
      row[k] = v || null;
    }
    if (id) row.archived = fd.get('archived') === 'on';
    const q = id ? sb.from('brands').update(row).eq('id', id) : sb.from('brands').insert({ ...row, position: S.brands.length });
    const { error } = await q;
    if (error) throw /duplicate/i.test(error.message) ? new Error('A brand with that name already exists.') : error;
    const { data } = await sb.from('brands').select('*').order('position').order('name');
    if (data) S.brands = data; render();
  });
}

function profileModal() {
  modal(`<h3>Your profile</h3>
    <label class="field"><span>Name</span><input class="input" name="name" required value="${esc(S.me.name)}"></label>
    <label class="field"><span>New password (leave empty to keep)</span><input class="input" name="pw" type="password" minlength="8" autocomplete="new-password"></label>`,
  async (fd) => {
    const name = String(fd.get('name') || '').trim(); const pw = String(fd.get('pw') || '');
    if (!name) return 'Name is required.';
    if (pw && pw.length < 8) return 'Password must be at least 8 characters.';
    const { error } = await sb.from('profiles').update({ name }).eq('id', S.me.id);
    if (error) throw error;
    if (pw) { const r = await sb.auth.updateUser({ password: pw }); if (r.error) throw r.error; }
    S.me.name = name; const p = person(S.me.id); if (p) p.name = name;
    toast('Saved'); render();
  });
}

function resetPwModal(id) {
  const p = person(id);
  modal(`<h3>Set a password for ${esc(p.name)}</h3><p style="color:var(--muted);margin-top:0">Send it to them privately. They can change it from their profile.</p>
    <label class="field"><span>New password</span><input class="input" name="pw" minlength="8" required></label>`,
  async (fd) => {
    const pw = String(fd.get('pw') || '');
    if (pw.length < 8) return 'At least 8 characters.';
    const { error } = await sb.rpc('admin_set_password', { target: id, new_password: pw });
    if (error) throw error;
    toast('Password updated');
  });
}

function personModal(id) {
  const p = id ? person(id) : {};
  modal(`<h3>${id ? 'Edit person' : 'Add person'}</h3>
    <label class="field"><span>Name</span><input class="input" name="name" required value="${esc(p.name || '')}"></label>
    <label class="field"><span>Email they will sign up with</span><input class="input" name="email" type="email" required value="${esc(p.email || '')}"></label>
    <label class="field"><span>Role</span><select class="input" name="role"><option value="member">Team member</option><option value="admin" ${p.role === 'admin' ? 'selected' : ''}>Admin</option></select></label>`,
  async (fd) => {
    const row = { name: String(fd.get('name') || '').trim(), email: String(fd.get('email') || '').trim().toLowerCase(), role: fd.get('role') };
    if (!row.name || !/^\S+@\S+\.\S+$/.test(row.email)) return 'Enter a name and a valid email.';
    const { error } = id ? await sb.from('profiles').update(row).eq('id', id) : await sb.from('profiles').insert({ ...row, active: true });
    if (error) throw /duplicate/i.test(error.message) ? new Error('That email is already on the team.') : error;
    await reloadProfiles(); render(); toast(id ? 'Saved' : `${row.name} added`);
  });
}

async function reloadProfiles() {
  const { data, error } = await sb.from('profiles').select('*').order('name');
  if (error) throw error;
  S.profiles = data; S.me = person(S.me.id) || S.me;
}

// status popover
function statusMenu(btn, id) {
  document.querySelector('.popover')?.remove();
  const t = S.tasks.get(id); if (!t) return;
  const next = nextStatus(t);
  const flow = flowFor(t);
  const box = document.createElement('div');
  box.className = 'popover';
  box.style.cssText = 'position:fixed;z-index:35;background:#fff;border:1px solid var(--line);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.12);padding:4px;min-width:190px';
  box.innerHTML = flow.map((s) => `<button data-act="setStatus" data-id="${id}" data-status="${s.key}" style="display:flex;width:100%;align-items:center;gap:8px;border:0;background:${s.key === t.status ? 'var(--line2)' : 'none'};padding:7px 9px;border-radius:5px;text-align:left;font-weight:${s.key === next ? 650 : 400}">
    <i style="width:8px;height:8px;border-radius:50%;background:${esc(s.color)}"></i>${esc(s.label)}${s.key === next ? '<span style="margin-left:auto;color:var(--faint);font-size:11px">next</span>' : ''}</button>`).join('');
  document.body.appendChild(box);
  const r = btn.getBoundingClientRect();
  box.style.left = Math.min(r.left, innerWidth - 210) + 'px';
  box.style.top = (r.bottom + 4 + box.offsetHeight > innerHeight ? r.top - box.offsetHeight - 4 : r.bottom + 4) + 'px';
}

// ---------------------------------------------------------------- events
document.addEventListener('click', async (e) => {
  const pop = document.querySelector('.popover');
  if (pop && !pop.contains(e.target) && !e.target.closest('[data-act="statusMenu"]')) pop.remove();
  const a = e.target.closest('[data-act]');
  if (a) {
    const act = a.dataset.act; const id = a.dataset.id;
    if (act === 'closeModal' && e.target !== a && a.classList.contains('modal-bg')) return; // clicks inside the modal
    e.preventDefault(); e.stopPropagation();
    try {
      if (act === 'statusMenu') statusMenu(a, id);
      else if (act === 'setStatus') { document.querySelector('.popover')?.remove(); await setStatus(id, a.dataset.status); }
      else if (act === 'newTask') newTaskModal();
      else if (act === 'newBrand') brandModal(null);
      else if (act === 'editBrand') brandModal(id);
      else if (act === 'closeModal') closeModal();
      else if (act === 'closeTask') closeTask();
      else if (act === 'profile') profileModal();
      else if (act === 'signout') { flushPending(); await sb.auth.signOut(); }
      else if (act === 'menu') document.getElementById('side').classList.toggle('open');
      else if (act === 'older') { a.disabled = true; await loadOlderDone(); render(); }
      else if (act === 'copyLink') { await navigator.clipboard.writeText(location.href); toast('Link copied'); }
      else if (act === 'archiveTask') {
        if (!confirm('Archive this task? It disappears from every list.')) return;
        if (await updateTask(id, { archived: true })) { S.tasks.delete(id); closeTask(); toast('Task archived'); }
      } else if (act === 'deleteTask') {
        if (!confirm('Delete this task for good? This cannot be undone.')) return;
        const { error } = await sb.from('tasks').delete().eq('id', id);
        if (error) throw error;
        S.tasks.delete(id); closeTask(); toast('Task deleted');
      } else if (act === 'delComment') {
        if (!confirm('Delete this comment?')) return;
        const { error } = await sb.from('comments').delete().eq('id', id);
        if (error) throw error;
        loadTaskExtras(S.route.task);
      } else if (act === 'toggleActive') {
        const p = person(id);
        const { error } = await sb.from('profiles').update({ active: !p.active }).eq('id', id);
        if (error) throw error;
        await reloadProfiles(); render(); toast(p.active ? 'Access removed' : `${p.name} approved`);
      } else if (act === 'resetPw') resetPwModal(id);
      else if (act === 'newPerson') personModal(null);
      else if (act === 'editPerson') personModal(id);
    } catch (ex) { toast(errMsg(ex), { error: true }); }
    return;
  }
  if (e.target.closest('a')) { document.getElementById('side')?.classList.remove('open'); return; }
  const row = e.target.closest('[data-open]');
  if (row) openTask(row.dataset.open);
  const g = e.target.closest('[data-group]'); if (g) { S.group = g.dataset.group; localStorage.setItem('pm.group', S.group); render(); }
  const v = e.target.closest('[data-view]'); if (v) { S.view = v.dataset.view; localStorage.setItem('pm.view', S.view); render(); }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.f === 'q') { S.f.q = el.value; scheduleRender(); return; }
  if (el.id === 'cbody') { S.cdraft = el.value; return; }
  const id = S.route.task; const field = el.dataset.field;
  if (!id || !field) return;
  if (field === 'title') { autoGrow(el); queueSave(id, 'title', el.value, 900); }
  if (field === 'description') queueSave(id, 'description', el.value);
  if (field === 'copy_doc_url' || field === 'figma_url') queueSave(id, field, el.value, 1200);
});

document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.dataset.f && el.dataset.f !== 'q') { S.f[el.dataset.f] = el.value; render(); return; }
  if (el.dataset.role) {
    const { error } = await sb.from('profiles').update({ role: el.value }).eq('id', el.dataset.role);
    if (error) toast(errMsg(error), { error: true }); else toast('Role updated');
    await reloadProfiles().catch(() => {}); render(); return;
  }
  const id = S.route.task; if (!id) return;
  const t = S.tasks.get(id); if (!t) return;
  if (el.dataset.assign) {
    const set = new Set(t.assignees);
    el.checked ? set.add(el.dataset.assign) : set.delete(el.dataset.assign);
    await updateTask(id, { assignees: [...set] }); return;
  }
  const field = el.dataset.field;
  if (field === 'brand_id') await updateTask(id, { brand_id: el.value });
  if (field === 'priority') await updateTask(id, { priority: el.value || null });
  if (field === 'due_date') await updateTask(id, { due_at: el.value ? `${el.value}T12:00:00Z` : null });
  if (field === 'type') {
    const patch = { type: el.value };
    if (!typeOf(el.value).needs_design && statusOf(t.status).design_only) patch.status = 'upload_to_klaviyo';
    await updateTask(id, patch);
    if (patch.status) toast('No design needed, so it moved to Upload to Klaviyo');
  }
  if (field === 'send_date' || field === 'send_time') {
    const d = document.querySelector('[data-field="send_date"]').value; const tm = document.querySelector('[data-field="send_time"]').value;
    await updateTask(id, fromInputs(d, tm));
  }
});

document.addEventListener('focusout', (e) => {
  const f = e.target.dataset?.field; const id = S.route.task;
  if (!id || !f) return;
  const key = id + ':' + f;
  if (pending.has(key)) { const p = pending.get(key); clearTimeout(p.timer); pending.delete(key); saveField(p.id, p.field, p.value); }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (document.querySelector('.popover')) document.querySelector('.popover').remove();
    else if (document.getElementById('modal')?.innerHTML) closeModal();
    else if (S.route.task) closeTask();
  }
  if (e.key === 'Enter' && e.target.dataset?.field === 'title') { e.preventDefault(); e.target.blur(); }
});

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'cform') return;
  e.preventDefault();
  const ta = document.getElementById('cbody'); const body = ta.value.trim(); if (!body) return;
  const btn = e.target.querySelector('button'); btn.disabled = true;
  const { error } = await sb.from('comments').insert({ task_id: S.route.task, body, author: S.me.id });
  btn.disabled = false;
  if (error) { toast(errMsg(error), { error: true }); return; }
  ta.value = ''; S.cdraft = ''; loadTaskExtras(S.route.task);
});

// board drag & drop
document.addEventListener('dragstart', (e) => { const c = e.target.closest?.('[data-drag]'); if (c) e.dataTransfer.setData('text/plain', c.dataset.drag); });
document.addEventListener('dragover', (e) => { const col = e.target.closest?.('[data-col]'); if (col) { e.preventDefault(); col.classList.add('drop'); } });
document.addEventListener('dragleave', (e) => { const col = e.target.closest?.('[data-col]'); if (col && !col.contains(e.relatedTarget)) col.classList.remove('drop'); });
document.addEventListener('drop', (e) => {
  const col = e.target.closest?.('[data-col]'); if (!col) return;
  e.preventDefault(); col.classList.remove('drop');
  const id = e.dataTransfer.getData('text/plain'); if (id) setStatus(id, col.dataset.col);
});

window.addEventListener('online', () => { S.offline = false; refresh(true); });
window.addEventListener('offline', () => { S.offline = true; render(); });
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (Date.now() - hiddenAt > 60000) refresh(true);   // back after a while: make sure nothing was missed
});
setInterval(() => { if (!document.hidden) refresh(false); }, 5 * 60000); // safety net next to live updates
setInterval(() => { if (!document.hidden && !document.activeElement?.dataset?.keep) scheduleRender(); }, 60000); // keep "today"/"overdue" fresh

// ---------------------------------------------------------------- boot
let booting = false;
async function boot() {
  if (booting) return; booting = true;
  try {
    const { data } = await sb.auth.getSession();
    S.session = data.session;
    if (!S.session) { S.me = null; S.loaded = false; renderAuth(); return; }
    await loadMe();
    if (!S.me) { $app.innerHTML = '<div class="auth"><div class="auth-card"><h1>Setting up your account…</h1></div></div>'; setTimeout(() => { booting = false; boot(); }, 1500); return; }
    if (!S.me.active) { renderPending(); return; }
    $app.innerHTML = '<div class="auth"><div class="auth-card"><h1>Loading…</h1></div></div>';
    await loadAll();
    parseRoute(); lastTask = S.route.task; if (S.route.task) loadTaskExtras(S.route.task);
    subscribe();
    render();
  } catch (e) {
    $app.innerHTML = `<div class="auth"><div class="auth-card"><h1>Could not load</h1><p>${esc(errMsg(e))}</p><button class="btn primary" onclick="location.reload()">Try again</button></div></div>`;
  } finally { booting = false; }
}

if (!configured) renderSetup();
else {
  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_IN' && !S.loaded) boot();
    if (event === 'SIGNED_OUT') { if (S.channel) sb.removeChannel(S.channel); S.channel = null; S.me = null; S.loaded = false; S.tasks = new Map(); renderAuth(); }
  });
  boot();
}
