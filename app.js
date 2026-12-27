import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, APP_NAME } from './config.js';

const $app = document.getElementById('app');
const configured = SUPABASE_URL.startsWith('http') && !SUPABASE_ANON_KEY.startsWith('PASTE');
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
}) : null;

// ---------------------------------------------------------------- state
const S = {
  session: null, me: null, labels: [], cfiles: [], editComment: null, ccount: new Map(), showActivity: !!localStorage.getItem('pm.activity'),
  profiles: [], brands: [], statuses: [], types: [],
  tasks: new Map(),
  loaded: false, olderDoneLoaded: false,
  route: { page: 'today', id: null, task: null },
  view: localStorage.getItem('pm.view') || 'list',
  group: localStorage.getItem('pm.group') || 'date',
  f: { q: '', status: 'open', type: '', who: '', when: '', brand: '', bgroup: '' },
  dirty: new Map(), tools: [], archived: new Map(), archivedLoaded: false, sel: new Set(), qadd: null, cal: null,
  reviewGroup: localStorage.getItem('pm.reviewGroup') ?? '',
  perf: null, perfBrand: null, perfRange: { key: '30' }, perfSearch: '', perfTab: 'camps', perfCols: false, perfOpen: new Set(), perfBusy: '', perfSettings: false, perfSort: { camps: { key: 'send_time', dir: -1 } },
  dashGroup: localStorage.getItem('pm.dashGroup2') ?? '',
  comments: [], activity: [],
  mine: false, mineList: [], myLinks: [], pdraft: '', plinks: false, popenSec: new Set(),   // the private Personal section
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
const cname = (c) => (c.author ? pname(c.author) : c.author_name || 'Someone');   // comments copied from Trello carry their own name
const initials = (n) => (n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const isAdmin = () => S.me?.role === 'admin' && S.me?.active;
// Designers never receive other designers' tasks, so no counts or names of their work can show anywhere.
const mineOnly = (t) => isAdmin() || (t.status !== COPY && (!t.assignees?.length || t.assignees.includes(S.me?.id)));
const PRIORITIES = [['urgent', 'Urgent', '#e5484d'], ['high', 'High', '#f5a524'], ['normal', 'Normal', '#3e63dd'], ['low', 'Low', '#8a8f98']];
const prioOf = (k) => PRIORITIES.find((p) => p[0] === k);
const fmtDue = (iso) => { if (!iso) return ''; const d = new Date(iso); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
let doneCache = [null, new Set()];
const doneKeys = () => { if (doneCache[0] !== S.statuses) doneCache = [S.statuses, new Set(S.statuses.filter((s) => s.is_done).map((s) => s.key))]; return doneCache[1]; };
const isDone = (t) => doneKeys().has(t.status);
const COPY = 'copy_needed';   // lives only on the admin Copy needed page, never on brand boards

function flowFor(task) {
  const needsDesign = typeOf(task.type).needs_design;
  const group = brandOf(task.brand_id)?.brand_group || 'main';
  return [...S.statuses].sort((a, b) => a.position - b.position)
    .filter((s) => (needsDesign || !s.design_only) && (!s.brand_group || s.brand_group === group)   // internal review is LTV Lab only
      && (s.key !== CLIENT || !!brandOf(task.brand_id)?.client_review)
      && (s.key !== READY || task.category === 'campaign')
      && (s.key !== COPY || task.status === COPY));   // flows and LTV Lab go straight to complete   // client review only for brands whose client approves
}
// LTV Lab design emails: only the admin can take one past internal review (the database enforces this too)
const REVIEW = 'internal_review';
const CLIENT = 'client_review';
const UPLOAD = 'upload_to_klaviyo';
const READY = 'ready_to_schedule';   // uploaded to Klaviyo as a draft, not yet scheduled (main-brand campaigns only)
// where the admin reviews: LTV Lab = Internal review; main brands = Design completed (the designer finishing it is the cue)
const gateKey = (task) => (brandOf(task.brand_id)?.brand_group === 'ltv' ? REVIEW : typeOf(task.type).needs_design ? 'design_completed' : null);
const isReviewable = (t) => t.status === gateKey(t);
function needsApproval(task, status) {
  if (isAdmin()) return false;
  const flow = flowFor(task); const gate = flow.findIndex((s) => s.key === gateKey(task));
  const from = flow.findIndex((s) => s.key === task.status); const to = flow.findIndex((s) => s.key === status);
  const client = flow.findIndex((s) => s.key === CLIENT);   // only the admin records the client's approval, for every type
  return (gate !== -1 && from <= gate && to > gate) || (client !== -1 && from === client && to > client);
}
const approvalMsg = (task) => task.status === CLIENT ? 'Only your admin moves it on after the client approves.' : `Move it to ${statusOf(gateKey(task)).label}. Your admin approves it from there.`;
function blockedMove(task, status) {
  if (!flowFor(task).some((s) => s.key === status)) {
    if (status === COPY) return 'Copy needed tasks come from the campaign calendar, so nothing is moved there by hand.';
    if (status === READY) return 'Ready to schedule is only for main brand campaigns.';
    if (status === CLIENT) return 'Client review is only for brands whose client approves emails.';
    return status === REVIEW && typeOf(task.type).needs_design ? 'Internal review is only for LTV Lab brands.' : `${typeOf(task.type).label} tasks skip design, so they can't go to ${statusOf(status).label}.`;
  }
  return needsApproval(task, status) ? approvalMsg(task) : '';
}
const toReview = () => [...S.tasks.values()].filter((t) => isReviewable(t) && !brandOf(t.brand_id)?.archived)
  .sort((a, b) => String(a.send_at || '9999').localeCompare(String(b.send_at || '9999')));
// emails and SMS still to be uploaded as drafts: the same list the upload syncs work from (they skip ZZ test brands too)
const toUpload = () => [...S.tasks.values()].filter((t) => { const b = brandOf(t.brand_id); return t.status === UPLOAD && !t.archived && !b?.archived && !b?.name.startsWith('ZZ'); })
  .sort((a, b) => String(a.send_at || '9999').localeCompare(String(b.send_at || '9999')));
const platformOf = (b) => (b?.name === 'Femfuelz' ? 'Omnisend' : 'Klaviyo');
// emails and SMS the admin has to send to the client, soonest send first
const withClient = () => [...S.tasks.values()].filter((t) => t.status === CLIENT && !t.archived && !brandOf(t.brand_id)?.archived)
  .sort((a, b) => String(a.send_at || '9999').localeCompare(String(b.send_at || '9999')));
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
// LTV Lab hired us for the design only: once it is approved here it waits for LTV Lab, so it is never late or due for us
const withPartner = (t) => t.status === 'design_completed' && brandOf(t.brand_id)?.brand_group === 'ltv';
const sendLate = (t) => { const d = sendDate(t); if (!d || isDone(t) || withPartner(t)) return false; return t.send_time_set ? d < new Date() : d < dayStart(new Date()); };
// Due date: the day the designer must finish. Always 10 days before the send date (the database sets it; it can be edited by hand).
const DUE_GAP_DAYS = 10;
const WORK_DONE = new Set(['design_completed', 'client_review', 'upload_to_klaviyo', 'ready_to_schedule', 'complete']);
const workDone = (t) => isDone(t) || WORK_DONE.has(t.status);
function dueDate(t) { if (!t.due_at) return null; const d = new Date(t.due_at); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }
const dueFromSend = (t) => { const d = sendDate(t); if (!d) return null; const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() - DUE_GAP_DAYS, 12)); return x.toISOString(); };
const dueNote = (t) => { const d = dueDate(t); const s = sendDate(t); if (!s) return 'Add a send date and this fills in'; if (!d) return ''; const n = Math.round((dayStart(s) - d) / 864e5); return n > 0 ? `${n} day${n === 1 ? '' : 's'} before the send date` : n ? 'After the send date' : 'Same day as the send date'; };
const dueLate = (t) => { const d = dueDate(t); return !!d && !workDone(t) && d < dayStart(new Date()); };
const isLate = (t) => dueLate(t) || sendLate(t);
function fmtDueDay(t) {
  const d = dueDate(t); if (!d) return '';
  const diff = Math.round((d - dayStart(new Date())) / 864e5);
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : fmtDay(d);
}
const dueCls = (t) => { const d = dueDate(t); if (!d) return ''; return workDone(t) ? 'done' : dueLate(t) ? 'late' : d.getTime() === dayStart(new Date()).getTime() ? 'today' : ''; };
function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`; if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}
function stepFor(t) {
  const admin = isAdmin(); const uid = S.me?.id; const names = t.assignees.filter((x) => x !== uid).map((x) => (pname(x) || '').split(' ')[0]);
  const you = t.assignees.includes(uid) && !names.length;
  if (isDone(t)) return '';
  if (withPartner(t)) return 'Waiting for LTV Lab to approve';
  if (isReviewable(t)) return admin ? 'You: check the design' : 'Waiting for review';
  if (t.status === CLIENT) return admin && !t.client_asked_at ? 'You: send it to the client' : 'Waiting for the client';
  if (t.status === UPLOAD) return admin ? `You: upload it to ${platformOf(brandOf(t.brand_id))}` : 'Approved. Nothing left for you';
  if (t.status === READY) return admin ? 'You: schedule it' : 'Approved. Nothing left for you';
  if (!t.assignees.length) return admin ? 'Nobody is on it: pick a designer' : 'Nobody is on it yet';
  return admin && !you ? `${names.join(' and ')}: finish the design` : 'Finish the design, then move it on';
}
const stepLine = (t) => (['today', 'mine'].includes(S.route.page) ? `<small class="nstep">${esc(stepFor(t))}</small>` : '');
const needsNow = (t) => { if (isDone(t) || withPartner(t)) return false; const d = sendDate(t); return isLate(t) || (!!d && d < addDays(dayStart(new Date()), 2)); };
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
    b.textContent = 'Undo'; b.className = 'toast-undo';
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
  // everything is asked for at once; the finished steps are remembered from last time so the tasks need not wait for them
  let guess = null; try { guess = JSON.parse(localStorage.getItem('pm.doneKeys') || 'null'); } catch { /* ignore */ }
  const getTasks = (done) => Promise.all([
    fetchAll(() => {
      let q = sb.from('tasks').select('*').eq('archived', false).order('id');
      if (done.length) q = q.not('status', 'in', `(${done.join(',')})`);
      return q;
    }),
    done.length ? fetchAll(() => sb.from('tasks').select('*').eq('archived', false)
      .in('status', done).gte('completed_at', since).order('id')) : [],
  ]);
  const early = Array.isArray(guess) && guess.length ? getTasks(guess) : null; early?.catch(() => {});
  const personal = loadPersonal();
  const [st, ty, pr, br] = await Promise.all([
    sb.from('statuses').select('*').order('position'),
    sb.from('task_types').select('*').order('position'),
    sb.from('profiles').select('*').order('name'),
    sb.from('brands').select('*').order('position').order('name'),
    loadTools(), loadLabels(),
  ]);
  for (const r of [st, ty, pr, br]) if (r.error) throw r.error;
  S.statuses = st.data; S.types = ty.data; S.profiles = pr.data; S.brands = br.data;
  // the client approves plain text and SMS too, so Client review is not a design-only step
  S.statuses = S.statuses.map((x) => (x.key === CLIENT ? { ...x, design_only: false } : x));
  const done = [...doneKeys()]; const same = early && done.length === guess.length && done.every((k) => guess.includes(k));
  if (!same) localStorage.setItem('pm.doneKeys', JSON.stringify(done));
  const [open, recent] = await (same ? early : getTasks(done));
  await personal;
  const m = new Map();
  for (const t of [...open, ...recent]) if (mineOnly(t)) m.set(t.id, t);
  if (S.olderDoneLoaded) for (const [id, t] of S.tasks) if (!m.has(id) && isDone(t)) m.set(id, t);
  for (const [id, patch] of S.dirty) { const t = m.get(id); if (t) m.set(id, { ...t, ...patch }); }  // unsaved local edits win
  S.tasks = m;
  S.loaded = true;
  loadCommentCounts().then(scheduleRender).catch(() => {});
}
// ---------------------------------------------------------------- Personal (private to one owner; the database enforces it)
async function loadPersonal() {
  try {
    const [a, t, l] = await Promise.all([sb.from('personal_access').select('user_id'), sb.from('personal_tasks').select('*').order('created_at'), sb.from('personal_links').select('*').order('position').order('name')]);
    S.mine = !a.error && (a.data || []).length > 0;
    if (!S.mine) { S.mineList = []; S.myLinks = []; return; }
    if (!t.error) S.mineList = t.data || [];
    if (!l.error) S.myLinks = l.data || [];
  } catch { S.mine = false; S.mineList = []; S.myLinks = []; }
}
const failed = (r) => { if (r.error) toast('Not saved: ' + errMsg(r.error), { error: true }); return !!r.error; };
const pget = (id) => S.mineList.find((x) => x.id === id);
const pput = (row) => { S.mineList = S.mineList.map((x) => (x.id === row.id ? row : x)); };
const doneFields = (done) => ({ done, done_at: done ? new Date().toISOString() : null, in_progress: false, sort_order: null });
// the task is on the list the moment you press Enter; saving happens behind it, so you can keep typing the next one
async function addPersonal(title) {
  const row = { id: crypto.randomUUID(), title, folder: 'Mine', ...doneFields(false) };
  S.mineList = [...S.mineList, { ...row, notes: '', priority: null, due_date: null, archived: false, created_at: new Date().toISOString() }]; render();
  const r = await sb.from('personal_tasks').insert(row).select().single();
  if (failed(r)) {
    S.mineList = S.mineList.filter((x) => x.id !== row.id); render();
    const box = document.querySelector('.pl-new input'); if (box && !box.value) box.value = title; return;   // nothing you typed is lost
  }
  const now = pget(row.id); pput({ ...r.data, ...(now ? { title: now.title, notes: now.notes, due_date: now.due_date, done: now.done, done_at: now.done_at, archived: now.archived } : {}) }); render();
}
// change several tasks at once; shows the change straight away and puts it back if saving fails
async function psave(ids, patch, quiet) {
  const before = ids.map(pget).filter(Boolean); if (!before.length) return false;
  for (const t of before) pput({ ...t, ...patch });
  if (!quiet) render();
  const r = await sb.from('personal_tasks').update(patch).in('id', before.map((t) => t.id));
  if (failed(r)) { before.forEach(pput); render(); return false; }
  return true;
}
async function parchive(ids, archived) {
  if (!(await psave(ids, { archived }))) return;
  if (S.route.page === 'personal' && ids.includes(S.route.task)) closeTask(); else render();
  toast(`${ids.length} task${ids.length > 1 ? 's' : ''} ${archived ? 'removed' : 'put back'}`, { undo: () => psave(ids, { archived: !archived }) });
}
async function pdelete(ids) {
  if (!ids.length || !confirm(`Delete ${ids.length > 1 ? ids.length + ' tasks' : 'this task'} for good? This cannot be undone.`)) return;
  const r = await sb.from('personal_tasks').delete().in('id', ids);
  if (failed(r)) return;
  S.mineList = S.mineList.filter((x) => !ids.includes(x.id));
  if (S.route.page === 'personal' && ids.includes(S.route.task)) closeTask(); else render();
  toast('Deleted');
}


const dateOnly = (d) => (d ? new Date(d + 'T00:00:00') : null);
function dueText(t) {
  const d = dateOnly(t.due_date); if (!d) return '';
  const diff = Math.round((d - dayStart(new Date())) / 864e5);
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : fmtDay(d);
}
const pLate = (t) => !t.done && !!t.due_date && t.due_date < ymd(new Date());
const pcheck = (t) => `<button class="pcheck" data-act="ptoggle" data-id="${t.id}" aria-label="${t.done ? 'Mark as not done' : 'Mark done'}" title="${t.done ? 'Mark as not done' : 'Mark done'}">${t.done ? '✓' : ''}</button>`;

// ---- Personal Tasks: type, press Enter, tick it off. One short list of your own tasks.
// Long client notes that the Claude chats add ("waiting (on …)", "ready. …") stay out of it, folded away under the list.
const fromClaude = (t) => t.folder === 'Claude' || (!t.folder && /^\s*(waiting|ready|blocked)\b/i.test(t.notes || ''));
const soonEnd = () => ymd(addDays(dayStart(new Date()), 7));
const byDue = (a, b) => String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')) || String(b.created_at).localeCompare(String(a.created_at));
function plists() {
  const open = S.mineList.filter((t) => !t.archived && !t.done); const mine = open.filter((t) => !fromClaude(t)); const end = soonEnd();
  return {
    now: mine.filter((t) => !t.due_date || t.due_date <= end).sort(byDue),
    later: mine.filter((t) => t.due_date && t.due_date > end).sort(byDue),
    claude: open.filter(fromClaude).sort(byDue),
    done: S.mineList.filter((t) => t.done || t.archived).sort((a, b) => String(b.done_at || b.created_at).localeCompare(String(a.done_at || a.created_at))),
  };
}
const pcount = () => plists().now.length;
function prow(t) {
  const off = t.done || t.archived; const when = t.done && t.done_at ? fmtDay(new Date(t.done_at)) : dueText(t);
  return `<div class="pl-row ${t.done ? 'done' : ''}" data-act="popen" data-id="${t.id}">${pcheck(t)}<span class="pl-t">${esc(t.title)}</span>
    ${when ? `<span class="pl-when ${off ? '' : pLate(t) ? 'late' : t.due_date === ymd(new Date()) ? 'today' : ''}">${esc(when)}</span>` : ''}
    ${t.archived ? `<button class="pl-x word" data-act="prestore" data-id="${t.id}">Put back</button>` : `<button class="pl-x" data-act="parch" data-id="${t.id}" title="Remove" aria-label="Remove">✕</button>`}</div>`;
}
function renderPersonal(top, content, menu) {
  const kit = S.route.id === 'toolkit';
  if (S.route.id && !kit) { S.route.id = null; history.replaceState(null, '', '#/personal' + (S.route.task ? '/t/' + S.route.task : '')); }   // links from the older layouts
  if (!kit) S.plinks = false;
  paint(top, `<div class="topbar">${menu}<h2>${kit ? 'Agency toolkit' : 'Personal Tasks'}</h2><span class="spacer"></span>${kit ? `<button class="btn" data-act="klinks">${S.plinks ? 'Done' : 'Edit links'}</button><a class="btn" href="#/personal">Back to tasks</a>` : '<a class="btn ghost" href="#/personal/toolkit">Toolkit</a>'}</div>`);
  if (kit) { paint(content, toolkit()); return; }
  // the add box is drawn once and never again, so nothing can interrupt typing
  const had = content.querySelector('.pl-new');
  paint(content, `<div class="pl"><form class="pl-new" data-pform="new"><span>+</span><input name="title" maxlength="500" placeholder="Add a task, press Enter" autocomplete="off" aria-label="Add a task"></form><div id="plist"></div></div>`);
  if (!had && !S.route.task && innerWidth > 900) focusAdd();   // open the page and just start typing
  const L = plists(); const today = ymd(new Date());
  const fold = (key, label, list, more = '', note = '') => {
    if (!list.length) return ''; const on = S.popenSec.has(key); const cap = key === 'done' && !S.popenSec.has('all') ? 30 : 9999;
    return `<section class="pl-sec"><button class="pl-fold" data-act="psec" data-id="${key}" aria-expanded="${on}"><i>${on ? '▾' : '▸'}</i>${label}<em>${list.length}</em>${more}</button>
      ${on ? `${note}${list.slice(0, cap).map(prow).join('')}${list.length > cap ? '<button class="pl-link" data-act="psec" data-id="all">Show all</button>' : ''}` : ''}</section>`;
  };
  const due = L.claude.filter((t) => t.due_date && t.due_date <= today).length;
  paint(document.getElementById('plist'), `${L.now.length ? L.now.map(prow).join('') : '<p class="pl-none">Nothing to do. Add a task above.</p>'}
    <div class="pl-more">${fold('later', 'Later', L.later)}${fold('claude', 'Added by Claude', L.claude, due ? `<small>${due} due</small>` : '',
    '<p class="pl-note">Client notes from your Claude chats. Open one to move it to your list. <button class="pl-link" data-act="pclear">Remove all</button></p>')}${fold('done', 'Done and removed', L.done)}</div>`);
}
// a small window for one task: name, date, note
function renderPersonalTask(el) {
  const t = pget(S.route.task); const id = t?.id || S.route.task;
  if (el.dataset.task !== id) { const fresh = !el.dataset.task; el.innerHTML = ''; el._html = null; el.dataset.task = id; el.className = fresh ? 'opening' : ''; S.editDesc = false; if (fresh) setTimeout(() => { el.className = ''; }, 450); }
  paint(el, `<div class="drawer-bg" data-act="closeTask"></div><div class="drawer pl-task" role="dialog" aria-label="Task"><div class="pl-bar" id="nbar"></div>
    ${t ? '<div class="pl-page"><textarea class="pl-title" rows="1" data-pfield="title" data-keep="ptitle" maxlength="500" aria-label="Task" spellcheck="false"></textarea><div id="nmeta"></div><div class="pl-body" id="nbody"></div></div>' : '<p class="pl-none">This task no longer exists.</p>'}</div>`);
  const btn = (act, label, cls = '') => `<button class="btn small ${cls}" data-act="${act}" data-id="${id}">${label}</button>`;
  paint(document.getElementById('nbar'), `${!t ? '' : t.archived ? btn('prestore', 'Put back', 'primary') + btn('pdel', 'Delete for good', 'ghost') : btn('ptoggle', t.done ? 'Not done' : 'Done', t.done ? '' : 'primary') + btn('parch', 'Remove', 'ghost') + (!t.done && fromClaude(t) ? btn('pmine', 'Move to my list', 'ghost') : '')}
    <span style="flex:1"></span><button class="btn small ghost" data-act="closeTask" aria-label="Close" title="Close">✕</button>`);
  if (!t) return;
  paint(document.getElementById('nmeta'), `<label class="pl-due ${pLate(t) ? 'late' : ''}">Due <input type="date" data-pfield="due_date" value="${esc(t.due_date || '')}"></label>`);
  const write = S.editDesc || !String(t.notes || '').trim();
  paint(document.getElementById('nbody'), write ? '<textarea class="pl-text" data-pfield="notes" data-keep="pnotes" placeholder="Add a note" aria-label="Note"></textarea>' : `<div class="doc">${renderDoc(t.notes)}</div>`);
  for (const f of ['title', 'notes']) {
    const x = el.querySelector(`[data-pfield="${f}"]`); if (!x || x === document.activeElement || ptimers.has(id + ':' + f)) continue;
    if (x.value !== (t[f] || '')) x.value = t[f] || '';
    ngrow(x);
  }
}
function ngrow(x) { const el = x.closest('.pl-page'); const y = el?.scrollTop; autoGrow(x); if (el) el.scrollTop = y; }
function editNote(at) {
  if (!S.editDesc) { S.editDesc = true; render(); }
  const x = document.querySelector('#nbody textarea'); if (!x) return;
  x.focus({ preventScroll: true }); if (at !== undefined) x.setSelectionRange(at, at);
}
// click the note to write in it, with the cursor where you clicked; click away and links work again
document.addEventListener('click', (e) => {
  const box = e.target.closest?.('#nbody'); if (!box || box.querySelector('textarea') || e.target.closest('a') || !getSelection().isCollapsed) return;
  const notes = pget(S.route.task)?.notes || ''; const r = document.caretRangeFromPoint?.(e.clientX, e.clientY); let at = notes.length;
  if (r?.startContainer.nodeType === 3) { const i = notes.indexOf(r.startContainer.data.slice(0, 80)); if (i >= 0) at = i + r.startOffset; }
  editNote(at);
});
document.addEventListener('focusin', (e) => { if (e.target.dataset?.pfield === 'notes') S.editDesc = true; });   // a first note must not turn into plain text while it is being typed
document.addEventListener('focusout', (e) => {
  const f = e.target.dataset?.pfield; if (f !== 'notes' && f !== 'title') return;
  pflush();
  if (f === 'notes') setTimeout(() => { if (S.editDesc && S.route.page === 'personal' && document.activeElement?.dataset?.pfield !== 'notes') { S.editDesc = false; render(); } }, 150);
});
const focusAdd = () => document.querySelector('.pl-new input')?.focus({ preventScroll: true });

// save a field of the open Personal task; typing is saved after a short pause
const ptimers = new Map();
function pfield(el, delay) {
  const id = S.route.task; const field = el.dataset.pfield; const value = el.value; const key = id + ':' + field;
  const run = () => {
    ptimers.delete(key);
    const t = pget(id); if (!t) return;
    const v = field === 'title' ? value.trim() : field === 'notes' ? value : value || null;
    if (field === 'title' && !v) { toast('A task needs a title.', { error: true }); render(); return; }
    if (v !== (t[field] ?? (field === 'notes' ? '' : null))) psave([id], { [field]: v, ...(field === 'notes' && !t.folder && !fromClaude(t) ? { folder: 'Mine' } : {}) }, false);   // your own note never sends a task to the Claude part
  };
  clearTimeout(ptimers.get(key)?.timer);
  if (!delay) { run(); return; }
  ptimers.set(key, { run, timer: setTimeout(run, delay) });
}
const pflush = () => { for (const p of [...ptimers.values()]) { clearTimeout(p.timer); p.run(); } };

// the agency toolkit, grouped by category, with each tool's own logo
const KIT_ORDER = ['Everyday', 'Email platforms', 'Design', 'Sales & clients'];
function logoFor(url) {
  let u; try { u = new URL(url); } catch { return ''; }
  const g = (name) => `https://ssl.gstatic.com/images/branding/product/2x/${name}_2020q4_96dp.png`;
  if (u.hostname === 'calendar.google.com') return g('calendar');
  if (u.hostname === 'mail.google.com') return g('gmail');
  if (u.hostname === 'docs.google.com' && u.pathname.startsWith('/forms')) return g('forms');
  const host = u.hostname.replace(/^(www|app)\./, '');
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`;
}
const categoryOf = (l) => l.category || 'Other';
function toolkit() {
  const tile = (l) => {
    const url = safeUrl(l.url); const logo = url ? logoFor(url) : '';
    const inner = `<span class="klogo"><b>${esc((l.name.trim()[0] || '?').toUpperCase())}</b>${logo ? `<img src="${esc(logo)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span><span class="kname">${esc(l.name)}</span>`;
    if (S.plinks || !url) return `<button class="ktile ${url ? '' : 'empty'}" data-act="klink" data-id="${l.id}">${inner}<span class="khint">${url ? 'Edit' : 'Add link'}</span></button>`;
    return `<a class="ktile" href="${esc(url)}" target="_blank" rel="noopener">${inner}<span class="khint">↗</span></a>`;
  };
  const rank = (c) => { const i = KIT_ORDER.indexOf(c); return i === -1 ? (c === 'Other' ? 99 : 50) : i; };
  const cats = [...new Set(S.myLinks.map(categoryOf))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return `<div class="kit">${cats.map((c) => `<section class="ksec"><h3>${esc(c)}</h3><div class="kgrid">${S.myLinks.filter((l) => categoryOf(l) === c).map(tile).join('')}</div></section>`).join('')}
    ${S.plinks || !S.myLinks.length ? '<div class="kgrid"><button class="ktile empty add" data-act="klink" data-id="">+ Add link</button></div>' : ''}</div>`;
}
function linkModal(id) {
  const l = S.myLinks.find((x) => x.id === id) || {};
  const cats = [...new Set([...KIT_ORDER, ...S.myLinks.map(categoryOf)])];
  modal(`<h3>${l.id ? 'Edit link' : 'Add link'}</h3>
    <label class="field"><span>Name</span><input class="input" name="name" maxlength="60" required value="${esc(l.name || '')}"></label>
    <label class="field"><span>Link</span><input class="input" name="url" placeholder="https://…" value="${esc(l.url || '')}"></label>
    <label class="field"><span>Category</span><input class="input" name="category" list="kcats" maxlength="40" value="${esc(l.category || '')}" placeholder="Pick one or type a new one"><datalist id="kcats">${cats.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist></label>
    ${l.id ? '<label style="display:flex;gap:8px;align-items:center;margin-bottom:8px"><input type="checkbox" name="remove"> Remove this link</label>' : ''}`,
  async (fd) => {
    const name = String(fd.get('name') || '').trim(); const url = String(fd.get('url') || '').trim(); const category = String(fd.get('category') || '').trim() || null;
    if (!name) return 'Name is required.';
    if (!isUrlOrEmpty(url)) return 'Links must start with https://';
    const r = l.id && fd.get('remove') === 'on' ? await sb.from('personal_links').delete().eq('id', l.id)
      : l.id ? await sb.from('personal_links').update({ name, url: url || null, category }).eq('id', l.id)
        : await sb.from('personal_links').insert({ name, url: url || null, category, position: S.myLinks.length + 1 });
    if (r.error) throw r.error;
    await loadPersonal(); render();
  });
}
// every Personal button in one place
async function pact(act, id, el) {
  if (act === 'ptoggle') {
    const t = pget(id); if (!t) return true;
    if (await psave([id], doneFields(!t.done)) && !t.done) toast('Done', { undo: () => psave([id], { done: false, done_at: null, in_progress: t.in_progress, sort_order: t.sort_order }) });
  }
  else if (act === 'popen') openTask(id);
  else if (act === 'pnew') { if (S.route.id || S.route.task) go('#/personal'); render(); focusAdd(); }
  else if (act === 'psec') { S.popenSec.has(id) ? S.popenSec.delete(id) : S.popenSec.add(id); render(); }
  else if (act === 'pmine') { if (await psave([id], { folder: 'Mine' })) { closeTask(); toast('Moved to your list', { undo: () => psave([id], { folder: 'Claude' }) }); } }
  else if (act === 'pclear') { const ids = plists().claude.map((t) => t.id); if (ids.length && confirm(`Remove all ${ids.length} tasks added by Claude? They stay under Done and removed, so you can put any back.`)) await parchive(ids, true); }
  else if (act === 'parch') await parchive([id], true);
  else if (act === 'prestore') await parchive([id], false);
  else if (act === 'pdel') await pdelete([id]);
  else if (act === 'klinks') { S.plinks = !S.plinks; render(); }
  else if (act === 'klink') linkModal(id);
  else return false;
  return true;
}
async function loadLabels() {
  const { data } = await sb.from('labels').select('*').order('name');
  if (data) S.labels = data;
}
async function loadCommentCounts() {
  const rows = await fetchAll(() => sb.from('comments').select('task_id').order('id'));
  const n = new Map(); for (const r of rows) n.set(r.task_id, (n.get(r.task_id) || 0) + 1);
  S.ccount = n;
}

async function loadOlderDone() {
  const done = S.statuses.filter((s) => s.is_done).map((s) => s.key);
  const rows = await fetchAll(() => sb.from('tasks').select('*').eq('archived', false).in('status', done).order('id'));
  for (const t of rows) if (mineOnly(t)) S.tasks.set(t.id, t);
  S.olderDoneLoaded = true;
}

function subscribe() {
  if (S.channel) { const old = S.channel; S.channel = null; sb.removeChannel(old).catch(() => {}); }
  S.channel = sb.channel('pm-' + Date.now())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, (p) => {
      if (p.eventType === 'DELETE') { S.tasks.delete(p.old.id); S.archived.delete(p.old.id); }
      else {
        // merge: large unchanged columns (like a long brief) can be left out of live updates
        const prev = getTask(p.new.id) || {};
        const row = { ...prev };
        for (const [k, v] of Object.entries(p.new)) if (v !== undefined) row[k] = v;
        if (S.dirty.has(row.id)) Object.assign(row, S.dirty.get(row.id));
        if (!mineOnly(row)) { S.tasks.delete(row.id); S.archived.delete(row.id); }
        else if (row.archived) { S.tasks.delete(row.id); if (S.archivedLoaded) S.archived.set(row.id, row); }
        if (p.old && S.wkAct && prev.status && prev.status !== row.status) S.wkAct.at = 0;   // a step changed: recount Done this week
        if (mineOnly(row) && !row.archived) { S.archived.delete(row.id); S.tasks.set(row.id, row); }
      }
      scheduleRender();
      if (S.route.task && (p.new?.id === S.route.task || p.old?.id === S.route.task)) loadTaskExtras(S.route.task);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'comments' }, (p) => {
      const tid = p.new?.task_id || p.old?.task_id;
      if (S.route.task && (!tid || tid === S.route.task)) loadTaskExtras(S.route.task);
      clearTimeout(subscribe.counts); subscribe.counts = setTimeout(() => loadCommentCounts().then(scheduleRender).catch(() => {}), 800);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'labels' }, async () => { await loadLabels(); scheduleRender(); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tools' }, async () => { await loadTools(); scheduleRender(); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'brands' }, async () => {
      const { data } = await sb.from('brands').select('*').order('position').order('name');
      if (data) { S.brands = data; scheduleRender(); }
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') retryWait = 5000;
      if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && !retryTimer) {
        retryTimer = setTimeout(() => { retryTimer = null; refresh(true); }, retryWait);
        retryWait = Math.min(retryWait * 2, 5 * 60000);
      }
    });
}
let retryTimer = null; let retryWait = 5000;

let refreshing = false;
async function refresh(resub) {
  if (refreshing || !S.me?.active) return;
  refreshing = true;
  try { await loadAll(); if (resub) subscribe(); render(); }
  catch (e) { toast(errMsg(e), { error: true }); }
  finally { refreshing = false; }
}

async function loadTaskExtras(id) {
  if (S.route.page === 'personal') return;
  const [c, a] = await Promise.all([
    sb.from('comments').select('*').eq('task_id', id).order('created_at'),
    sb.from('activity').select('*').eq('task_id', id).order('created_at', { ascending: false }).limit(40),
  ]);
  if (S.route.task !== id || c.error || a.error) return;   // keep what is on screen if the read failed
  S.comments = c.data; S.activity = a.data; dcLatest(id);
  renderDrawerExtras();
}

let editSeq = 0; const latestEdit = new Map();   // "task:field" -> newest save that touched it
async function updateTask(id, patch, opts = {}) {
  const before = getTask(id); if (!before) return false;
  if (('send_at' in patch || 'send_time_set' in patch) && !('due_at' in patch)) { const dd = dueFromSend({ ...before, ...patch }); if (dd) patch = { ...patch, due_at: dd }; }
  const home = before.archived ? S.archived : S.tasks;
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k]]));
  home.set(id, { ...before, ...patch });
  const mine = ++editSeq; for (const k of Object.keys(patch)) latestEdit.set(id + ':' + k, mine);
  const newer = (k) => (latestEdit.get(id + ':' + k) || 0) > mine;
  S.saving++; setSaved();
  if (!opts.noRender) scheduleRender();
  const { data, error } = !isAdmin() && 'assignees' in patch && Object.keys(patch).length === 1 ? await saveAssignees(id, patch.assignees)
    : await sb.from('tasks').update(patch).eq('id', id).select().maybeSingle();
  S.saving--;
  if (error || !data) {
    S.saveError = error ? errMsg(error) : isAdmin() ? 'This task no longer exists.' : 'This task is no longer yours.';
    if (opts.keepLocal && error) {
      // keep what the person typed on screen and in memory; retry automatically
      S.dirty.set(id, { ...(S.dirty.get(id) || {}), ...patch });
      toast('Not saved yet: ' + S.saveError + ' Your text is kept and will save when the connection is back.', { error: true });
      setSaved(); return false;
    }
    const cur = home.get(id); if (cur) home.set(id, { ...cur, ...Object.fromEntries(Object.entries(old).filter(([k]) => !newer(k))) });
    toast('Not saved: ' + S.saveError, { error: true });
    setSaved(); repaint();
    return false;
  }
  S.saveError = '';
  if (S.dirty.has(id)) { const d = S.dirty.get(id); for (const k of Object.keys(patch)) delete d[k]; if (!Object.keys(d).length) S.dirty.delete(id); }
  const now = getTask(id); const row = { ...data };
  if (now) for (const k of Object.keys(row)) if (newer(k)) row[k] = now[k];
  if (!mineOnly(row)) { S.tasks.delete(id); S.archived.delete(id); if (S.route.task === id) closeTask(); }
  else if (row.archived) { S.tasks.delete(id); S.archived.set(id, row); } else { S.archived.delete(id); S.tasks.set(id, row); }
  if ('status' in patch && S.wkAct) S.wkAct.at = 0;
  setSaved();
  if (!opts.noRender) scheduleRender();
  return true;
}

// The database hides other people's tasks from designers, so a task they give away (or create for someone else) cannot be read back.
async function saveAssignees(id, people) {
  const { error } = await sb.rpc('assign_task', { target: id, people }); if (error) return { data: null, error };
  const was = getTask(id); if (was && !mineOnly({ ...was, assignees: people })) return { data: { ...was, assignees: people }, error: null };
  return sb.from('tasks').select('*').eq('id', id).maybeSingle();
}
async function insertTask(row) {
  if (mineOnly(row)) return sb.from('tasks').insert(row).select().single();
  const { error } = await sb.from('tasks').insert(row); return { data: null, error };
}
async function setStatus(id, status, opts = {}) {
  const t = getTask(id); if (!t || t.status === status) return false;
  const why = opts.force ? '' : blockedMove(t, status); if (why) { toast(why, { error: true }); return false; }
  const prev = t.status; const prevOrder = t.sort_order ?? null;
  if (await updateTask(id, { status, sort_order: null })) {
    toast(`${cleanTitle(t).slice(0, 48)} → ${statusOf(status).label}`, { undo: () => updateTask(id, { status: prev, sort_order: prevOrder }) });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- routing
function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, task] = raw.split('/t/');
  const home = isAdmin() ? 'today' : 'mine';   // designers land on their own tasks
  const [page, id] = (path || home).split('/');
  const pages = ['today', 'all', 'mine', 'brand', 'team', 'brands', 'dashboard', 'performance', 'copy', 'work', 'sched', 'client', 'review', 'upload', 'personal', 'check'];
  S.route = { page: pages.includes(page) ? page : home, id: id || null, task: task || null };
}
const basePath = () => '#/' + S.route.page + (S.route.id ? '/' + S.route.id : '');
function go(hash) { if (location.hash === hash) onRoute(); else location.hash = hash; }
function openTask(id) { go(basePath() + '/t/' + id); }
// A shared link always opens the task inside its brand, whichever screen it was copied from.
function taskLink(id) {
  const brand = getTask(id)?.brand_id;
  return `${location.origin}${location.pathname}#/${brand ? 'brand/' + brand : 'all'}/t/${id}`;
}
const brandLink = (id) => `${location.origin}${location.pathname}#/brand/${id}`;
const copyTaskLink = (id) => copyLink(taskLink(id));
async function copyText(text, msg) { try { await navigator.clipboard.writeText(text); toast(msg); } catch { prompt('Copy this:', text); } }
async function copyLink(url) {
  try { await navigator.clipboard.writeText(url); toast('Link copied. Paste it anywhere.'); }
  catch { prompt('Copy this link:', url); }
}
function closeTask() { flushPending(); pflush(); go(basePath()); }
let lastTask = null;
function resetFilters() { Object.assign(S.f, { q: '', status: 'open', type: '', who: '', when: '', brand: '', bgroup: '' }); }
const hasFilters = () => !!(S.f.q || S.f.type || S.f.who || S.f.when || S.f.brand || S.f.bgroup);
// '#/today/overdue', '#/all/week', '#/all/s-<step>' and '#/all/p-<person>' open a list already filtered
function preset(from) {
  const { page, id } = S.route; if (!id || !['today', 'all'].includes(page)) return;
  if (from === 'dashboard') S.f.bgroup = S.dashGroup || '';
  if (page === 'today' && id === 'overdue') S.f.when = 'overdue';
  if (page === 'all' && id === 'week') S.f.when = 'week';
  if (page === 'all' && id.startsWith('s-')) { const [step, grp] = id.slice(2).split('~'); S.f.status = step; if (grp) S.f.bgroup = grp; }
  if (page === 'all' && id.startsWith('p-')) S.f.who = id.slice(2);
}
function onRoute() {
  const before = S.route.page + '/' + S.route.id;
  parseRoute();
  if (before !== S.route.page + '/' + S.route.id) { S.sel.clear(); S.qadd = null; resetFilters(); preset(before.split('/')[0]); }
  document.querySelector('.popover')?.remove();
  closeSide();
  if (S.route.task !== lastTask) { pflush(); S.comments = []; S.activity = []; S.cdraft = ''; S.cfiles = []; S.editComment = null; document.querySelector('.popover')?.remove(); if (S.route.task) loadTaskExtras(S.route.task); }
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
  const arch = f.status === 'archived' && r.page !== 'today';
  let list = [...(arch ? S.archived : S.tasks).values()].filter((t) => t.status !== COPY && (!brandOf(t.brand_id)?.archived || r.page === 'brand'));
  if (r.page === 'brand') list = list.filter((t) => t.brand_id === r.id);
  else if (f.brand) list = list.filter((t) => t.brand_id === f.brand);
  else if (f.bgroup) list = list.filter((t) => brandOf(t.brand_id)?.brand_group === f.bgroup);
  if (r.page === 'mine') list = list.filter((t) => t.assignees.includes(uid));
  if (r.page === 'today') list = list.filter(needsNow);
  if (f.status === 'open' || r.page === 'today') list = list.filter((t) => !isDone(t));
  else if (f.status !== 'all' && !arch) list = list.filter((t) => t.status === f.status);
  if (f.type) list = list.filter((t) => (f.type.startsWith('k:') ? t.category === f.type.slice(2) : t.type === f.type));
  if (f.who === 'none' && r.page !== 'mine') list = list.filter((t) => !t.assignees.length);
  else if (f.who && r.page !== 'mine') list = list.filter((t) => t.assignees.includes(f.who));
  if (f.when) list = list.filter((t) => {
    const d = sendDate(t);
    if (f.when === 'none') return !d;
    if (f.when === 'overdue') return isLate(t);
    if (!d) return false;
    if (f.when === 'today') return d >= today0 && d < tom0;
    if (f.when === 'tomorrow') return d >= tom0 && d < after;
    if (f.when === 'week') return d >= today0 && d < week;
    return true;
  });
  if (q) list = list.filter((t) => (t.title + ' ' + (brandOf(t.brand_id)?.name || '') + ' ' + t.description).toLowerCase().includes(q));
  return list.sort((a, b) => {
    // tasks arranged by hand come first, in that order; the rest follow by send date
    const oa = a.sort_order ?? null, ob = b.sort_order ?? null;
    if (oa !== null && ob !== null && oa !== ob) return oa - ob;
    if ((oa === null) !== (ob === null)) return oa === null ? 1 : -1;
    const da = sendDate(a), db = sendDate(b);
    if (da && db && +da !== +db) return da - db;
    if (!da !== !db) return da ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}

function groupTasks(list) {
  if (S.group === 'status' && S.route.page !== 'today') {
    return [...S.statuses].sort((a, b) => a.position - b.position).filter((s) => s.key !== COPY)
      .map((s) => ({ key: s.key, label: s.label, color: s.color, items: list.filter((t) => t.status === s.key) }))
      .filter((g) => g.items.length);
  }
  const today0 = dayStart(new Date());
  const groups = new Map();
  const put = (key, label, t, cls) => { if (!groups.has(key)) groups.set(key, { key, label, cls, items: [] }); groups.get(key).items.push(t); };
  for (const t of list) {
    const d = sendDate(t);
    if (withPartner(t)) { put('~wait', 'Waiting for LTV Lab', t); continue; }
    if (dueLate(t) || (d && sendLate(t) && dayStart(d) < today0)) { put('!late', 'Overdue', t, 'overdue'); continue; }
    if (!d) { put('~none', 'No send date', t); continue; }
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
    <div class="auth-switch">No login yet, or forgot your password? Ask your admin.</div>
  </form></div>`;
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

// Redraw a part of the screen only when it actually changed, and keep the scroll position inside it.
const SCROLLERS = '.cp-pop, .side-scroll, .hbars, .cday, .preview';
function paint(el, html) {
  if (!el || el._html === html) return false;
  const kept = [...el.querySelectorAll(SCROLLERS)].map((x) => x.scrollTop);
  el.innerHTML = html; el._html = html;
  el.querySelectorAll(SCROLLERS).forEach((x, i) => { if (kept[i]) x.scrollTop = kept[i]; });
  return true;
}
// put the screen back to what is saved, e.g. after a change was refused
function repaint() { document.querySelectorAll('#side, #top, #content, #drawer, #extras, #bulk').forEach((el) => { el._html = null; }); render(); }
let renderLater = false; let lastPage = ''; let lastShown = null;
function render() {
  if (!S.me?.active || !S.loaded) return;
  if (drag?.ghost || bdrag?.ghost) { renderLater = true; return; }   // never redraw under a card being dragged
  // keep focus & caret if the user is typing in the drawer / search
  const ae = document.activeElement; const keep = ae && ae.dataset && ae.dataset.keep;
  const caret = keep ? [ae.selectionStart, ae.selectionEnd] : null;
  const scroll = document.querySelector('.content')?.scrollTop || 0;
  const sideways = document.querySelector('.content')?.scrollLeft || 0;
  const dscroll = document.querySelector('.drawer-body')?.scrollTop || 0;
  const side = document.querySelector('.t-side')?.scrollTop || 0;
  const mscroll = document.querySelector('.drawer-cols')?.scrollTop || 0;
  const colScroll = new Map([...document.querySelectorAll('.col')].map((c) => [S.route.page + S.route.id + c.dataset.col, c.querySelector('.col-body')?.scrollTop || 0]));

  if (!document.querySelector('.shell')) {
    $app.innerHTML = `<div class="shell"><aside class="side" id="side"></aside>
      <section class="main"><div id="offline" class="offline" hidden>You are offline. Changes will not save until you reconnect.</div>
      <div id="top"></div><div class="content" id="content"></div></section></div><div id="drawer"></div><div id="modal"></div><div id="bulk"></div><div class="side-scrim" data-act="menu"></div><nav class="tabbar" id="tabbar" aria-label="Main"></nav>`;
  }
  document.getElementById('offline').hidden = !S.offline;
  renderSide();
  renderTabbar();
  renderMain();
  bulkBar();
  renderDrawer();
  // a new page or task starts at the top; otherwise stay exactly where you were
  const page = `${S.route.page}/${S.route.id}/${S.view}`; const samePage = page === lastPage; lastPage = page;
  const sameTask = S.route.task === lastShown; lastShown = S.route.task;
  const put = (sel, top, left) => { const x = document.querySelector(sel); if (!x) return; if (x.scrollTop !== top) x.scrollTop = top; if (left !== undefined && x.scrollLeft !== left) x.scrollLeft = left; };
  put('.content', samePage ? scroll : 0, samePage ? sideways : 0);
  put('.drawer-body', sameTask ? dscroll : 0); put('.t-side', sameTask ? side : 0); put('.drawer-cols', sameTask ? mscroll : 0);
  for (const c of document.querySelectorAll('.col')) { const y = colScroll.get(S.route.page + S.route.id + c.dataset.col); if (y) c.querySelector('.col-body').scrollTop = y; }
  if (keep) {
    const el = document.querySelector(`[data-keep="${keep}"]`);
    if (el && el !== document.activeElement) { el.focus(); try { el.setSelectionRange(...caret); } catch {} }
  }
}

// ---- small icons
const ICON_LINK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6.5 9.5l3-3"/><path d="M7 4.5l1.2-1.2a2.6 2.6 0 0 1 3.7 3.7L10.7 8.2"/><path d="M9 11.5l-1.2 1.2a2.6 2.6 0 0 1-3.7-3.7L5.3 7.8"/></svg>';
const linkBtn = (t) => `<button class="copy-link" data-act="copyLink" data-id="${t.id}" title="Copy link to this task" aria-label="Copy link to this task">${ICON_LINK}</button>`;
const ICON = {
  clip: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M13 7.5l-5 5a3 3 0 01-4.3-4.2l5.4-5.4a2 2 0 012.9 2.8l-5.3 5.4a1 1 0 01-1.5-1.4l4.8-4.9"/></svg>',
  clock: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/></svg>',
  lines: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 4h10M3 8h10M3 12h6"/></svg>',
  chat: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 3h10v8H7l-3 2.5V11H3z"/></svg>',
  image: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M3 12l3.5-3.5 2.5 2.5 2-2 2.5 2.5"/></svg>',
  notion: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="2" width="11" height="12" rx="2"/><path d="M5.5 5.5v5M5.5 5.5l5 5M10.5 5.5v5"/></svg>',
  ext: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 3H3.5A1.5 1.5 0 0 0 2 4.5v8A1.5 1.5 0 0 0 3.5 14h8a1.5 1.5 0 0 0 1.5-1.5V10M9 2h5v5M14 2 7 9"/></svg>',
  search: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>',
};

// ---- readable titles: drop the brand, send date and type that are shown elsewhere
const MONTHS_RE = '(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*';
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
function sentence(s) {
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length < 5 || letters !== letters.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^\s*[a-z])|([.!?]\s+[a-z])/g, (m) => m.toUpperCase()).replace(/\bi\b/g, 'I');
}
const titleCache = new Map();
// The task name is the campaign's name everywhere (Google Docs, Figma, Alif PM), so it is always shown exactly as written.
function cleanTitle(t) { return t.title; }
function tidyTitle(t) {
  let s = t.title || '';
  const b = brandOf(t.brand_id)?.name || '';
  s = s.replace(/\(\s*send\s+on[^)]*\)/ig, ' ');
  // "Brand | ..." or "Brand // ..." prefix, also spelling variants like "SoulBrew", "Verano Auto"
  const m = s.match(/^\s*([^|/]{2,40}?)\s*(\||\/\/)\s*/);
  if (m && b && (squash(m[1]).startsWith(squash(b).slice(0, 5)) || squash(b).startsWith(squash(m[1]).slice(0, 5)))) s = s.slice(m[0].length);
  if (b) s = s.replace(new RegExp('^\\s*' + reEsc(b) + '\\s*[|:\\-–]\\s*', 'i'), '');
  s = s.replace(new RegExp('\\[' + MONTHS_RE + '\\]\\s*\\d{0,2}\\s*(//)?', 'ig'), ' ');
  s = s.replace(/\b(CAMPAIGN|DESIGN|PLAIN[\s-]?TEXT|SMS|EMAIL)\s*\/\//ig, ' ');
  s = s.replace(/\bFLOW\s*\/\/\s*/ig, 'FLOW: ');
  s = s.replace(/^\s*tab\s*\d+\s+for\s+[^|·]{2,40}[|·]\s*/i, '');
  s = s.replace(/\s*\/\/\s*/g, ' · ').replace(/\s*\|\s*/g, ' · ');
  s = s.replace(/^[\s·:|-]+|[\s·:|-]+$/g, '').replace(/\s{2,}/g, ' ');
  s = s.replace(/^(design(ed)? email|plain[\s-]?text( email)?|sms|campaign)\s*·\s*/i, '');
  s = s.replace(/^((mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?((\d{1,2}\s+[a-z]{3,9})|([a-z]{3,9}\s+\d{1,2}))\s*·\s*/i, '');
  s = s.replace(/^(design(ed)? email|plain[\s-]?text( email)?|sms)\s*·\s*/i, '');
  // drop trailing tag segments like "· Design · Send 2026-11-15" (type and date are shown elsewhere)
  const parts = s.split(' · ');
  while (parts.length > 1 && /^(send\b.*|.{0,30}\bdesign\b.{0,30}|plain[\s-]?text.{0,20}|sms|campaign|email \d+ of \d+)$/i.test(parts[parts.length - 1].trim())) parts.pop();
  s = parts.join(' · ').replace(/[\s·:|-]+$/g, '');
  s = sentence(s).replace(/^flow: /i, 'Flow: ');
  return s || t.title;
}

// ---- ClickUp markdown -> clean, safe HTML
function linkLabel(url, text) {
  const u = url.toLowerCase();
  const plain = !text || /^https?:\/\//i.test(text) || text.replace(/\\/g, '') === url;
  if (!plain) return text;
  if (u.includes('figma.com')) return 'Figma';
  if (u.includes('docs.google.com/document')) return 'Google Doc';
  if (u.includes('docs.google.com/spreadsheets')) return 'Google Sheet';
  if (u.includes('drive.google.com')) return 'Google Drive';
  if (u.includes('notion.')) return 'Notion';
  if (u.includes('klaviyo.com')) return 'Klaviyo';
  if (u.includes('loom.com')) return 'Loom video';
  try { const x = new URL(url); const p = x.pathname.replace(/\/$/, ''); return x.hostname.replace(/^www\./, '') + (p.length > 1 ? (p.length > 28 ? p.slice(0, 26) + '…' : p) : ''); } catch { return url; }
}
function renderDoc(md) {
  if (!String(md || '').trim()) return '<p class="empty-doc">No details yet. Click Edit to add the brief, copy and notes.</p>';
  const links = [];
  const hold = (url, text) => { const s = safeUrl(url); if (!s) return text || url; links.push([s, linkLabel(s, text)]); return `\u0000${links.length - 1}\u0000`; };
  let s = String(md).replace(/\r/g, '');
  s = s.replace(/\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/g, (_, text, url) => hold(url, text.replace(/\\(.)/g, '$1')));
  s = s.replace(/https?:\/\/[^\s<>()"'\u0000]+/g, (u) => { const tail = (u.match(/[.,;:!?]+$/) || [''])[0]; return hold(u.slice(0, u.length - tail.length)) + tail; });
  s = s.replace(/\\([\\`*_{}\[\]()#+\-.!|~>])/g, '$1');
  s = esc(s);
  const out = []; let para = []; let list = [];
  const flushP = () => { if (para.length) { out.push(`<p>${para.join('<br>')}</p>`); para = []; } };
  const flushL = () => { if (list.length) { out.push(`<ul>${list.map((x) => `<li>${x}</li>`).join('')}</ul>`); list = []; } };
  const inline = (x) => x.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|\s)_([^_]+)_(?=\s|$)/g, '$1<em>$2</em>');
  for (const raw of s.split('\n')) {
    const line = raw.trim();
    if (!line) { flushP(); flushL(); continue; }
    if (/^(-{3,}|\*{3,})$/.test(line)) { flushP(); flushL(); out.push('<hr>'); continue; }
    const fold = line.match(/^\**-{2,}\s*(.*?)\s*-{2,}\**$/);
    if (fold) { flushP(); flushL(); out.push('<hr>' + (fold[1] ? `<span class="label">${fold[1]}</span>` : '')); continue; }
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (h) { flushP(); flushL(); out.push(`<h3>${inline(h[1])}</h3>`); continue; }
    const li = line.match(/^(?:[-•]\s*|\*\s+|\d+[.)]\s+)(?:\[[ xX]\]\s*)?(\S.*)$/);
    if (li) { flushP(); list.push(inline(li[1])); continue; }
    flushL();
    const lab = line.match(/^\*\*([^*]{1,60})\*\*:?$/);
    if (lab) { flushP(); out.push(`<span class="label">${lab[1]}</span>`); continue; }
    para.push(inline(line));
  }
  flushP(); flushL();
  return out.join('').replace(/\u0000(\d+)\u0000/g, (_, i) => { const [u, l] = links[+i]; return `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(l)} ↗</a>`; });
}

function dot(t, clickable = true) {
  const s = statusOf(t.status);
  const flow = flowFor(t); const i = flow.findIndex((x) => x.key === t.status);
  const cls = s.is_done ? 'full' : i > 0 ? 'half' : '';
  const tag = clickable ? 'button' : 'span';
  return `<${tag} class="dot ${cls}" style="--c:${esc(s.color)}" title="${esc(s.label)}${clickable ? ' (click to change)' : ''}" ${clickable ? `data-act="statusMenu" data-id="${t.id}"` : ''}></${tag}>`;
}
const avatars = (ids) => `<span class="avatars">${ids.slice(0, 2).map((id) => `<span class="av" title="${esc(pname(id))}">${esc(initials(pname(id)))}</span>`).join('')}${ids.length > 2 ? `<span class="av">+${ids.length - 2}</span>` : ''}</span>`;
// ---- design previews (private images; the app asks for short-lived links)
const covers = new Map(); const wanted = new Set(); let coverTimer = null;
function fileUrl(bucket, path) {
  if (!path) return '';
  const key = bucket + '|' + path;
  const hit = covers.get(key);
  if (hit && hit.until > Date.now()) return hit.url;
  wanted.add(key);
  if (!coverTimer) coverTimer = setTimeout(loadCovers, 30);
  return '';
}
const coverUrl = (path) => fileUrl('previews', path);
async function loadCovers() {
  const keys = [...wanted]; wanted.clear(); coverTimer = null;
  // remember failures for a minute so a missing file is not asked for again and again
  for (const k of keys) covers.set(k, { url: '', until: Date.now() + 60000 });
  let found = false;
  for (const bucket of new Set(keys.map((k) => k.split('|')[0]))) {
    const paths = keys.filter((k) => k.startsWith(bucket + '|')).map((k) => k.slice(bucket.length + 1));
    const { data, error } = await sb.storage.from(bucket).createSignedUrls(paths, 86400);
    if (error) continue;
    for (const r of data || []) if (r.signedUrl) { covers.set(bucket + '|' + r.path, { url: r.signedUrl, until: Date.now() + 80000 * 1000 }); found = true; }
  }
  if (found) scheduleRender();
}
// shrink to email width as JPEG so thousands of previews fit in the free storage
async function shrinkImage(file, maxWidth = 600) {
  const img = await createImageBitmap(file);
  const w = Math.min(maxWidth, img.width); const h = Math.round(img.height * w / img.width);
  const c = document.createElement('canvas'); c.width = w; c.height = Math.min(h, 16000);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, w, h);
  for (const q of [0.82, 0.65, 0.45]) {
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= 3 * 1024 * 1024) return blob;
  }
  throw new Error('That image is too large. Export it smaller and try again.');
}
let uploading = false;
async function setPreview(id, file) {
  const t = getTask(id); if (!t || uploading) return;
  if (!/^image\//.test(file.type)) { toast('Choose an image (PNG or JPG).', { error: true }); return; }
  uploading = true; toast('Adding the preview…');
  try {
    const blob = await shrinkImage(file);
    const path = `${id}/${Date.now()}.jpg`;
    const up = await sb.storage.from('previews').upload(path, blob, { contentType: 'image/jpeg' });
    if (up.error) throw up.error;
    const old = t.cover_path;
    if (await updateTask(id, { cover_path: path })) { if (old) sb.storage.from('previews').remove([old]); toast('Design preview added'); }
    else sb.storage.from('previews').remove([path]);
  } catch (e) { toast('Preview not added: ' + errMsg(e), { error: true }); }
  uploading = false;
}
async function removePreview(id) {
  const t = getTask(id); if (!t?.cover_path || !confirm('Remove this design preview?')) return;
  const old = t.cover_path;
  if (await updateTask(id, { cover_path: null })) sb.storage.from('previews').remove([old]);
}
const labelsOf = (t) => (t.label_ids || []).map((id) => S.labels.find((l) => l.id === id)).filter(Boolean);
const LABEL_COLORS = ['#16a34a', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#7c3aed', '#2563eb', '#0d9488'];
const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#6366f1');
const labelChips = (t) => labelsOf(t).map((l) => `<span class="tag label" style="--l:${safeColor(l.color)}" title="${esc(l.name)}">${esc(l.name)}</span>`).join('');
function tagMenu(btn) {
  document.querySelector('.popover')?.remove();
  const box = document.createElement('div'); box.className = 'popover tag-pop';
  box.dataset.color = LABEL_COLORS[S.labels.length % LABEL_COLORS.length];
  document.body.appendChild(box);
  drawTagMenu();
  const r = btn.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(r.left, innerWidth - 276)) + 'px';
  box.style.top = Math.max(8, Math.min(r.bottom + 6, innerHeight - box.offsetHeight - 8)) + 'px';
  box.querySelector('input')?.focus();
}
function drawTagMenu() {
  const box = document.querySelector('.tag-pop'); const t = getTask(S.route.task);
  if (!box || !t) return;
  const typed = box.querySelector('input')?.value || '';
  const on = new Set(t.label_ids || []);
  box.innerHTML = `<div class="pop-title">Tags</div>
    <div class="tag-list">${S.labels.map((l) => `<div class="tag-line"><button type="button" data-act="toggleTag" data-id="${l.id}" aria-pressed="${on.has(l.id)}"><span class="tag label" style="--l:${safeColor(l.color)}">${esc(l.name)}</span><span class="hint">${on.has(l.id) ? '✓' : ''}</span></button>${isAdmin() ? `<button type="button" class="tag-edit" data-act="editTag" data-id="${l.id}" title="Rename or delete">✎</button>` : ''}</div>`).join('') || '<div class="pop-note">No tags yet. Make the first one below.</div>'}</div>
    <form id="newTag"><input class="input" name="name" placeholder="New tag name" maxlength="30" autocomplete="off" required value="${esc(typed)}">
      <div class="swatches">${LABEL_COLORS.map((c) => `<button type="button" data-act="tagColor" data-id="${c}" style="--l:${c}" class="${box.dataset.color === c ? 'on' : ''}" aria-label="Colour ${c}"></button>`).join('')}</div>
      <button type="submit" class="btn small primary">Add tag</button></form>`;
}
async function toggleTag(taskId, labelId) {
  const t = getTask(taskId); if (!t) return;
  const ids = (t.label_ids || []).filter((x) => S.labels.some((l) => l.id === x));
  const next = ids.includes(labelId) ? ids.filter((x) => x !== labelId) : [...ids, labelId];
  const saving = updateTask(taskId, { label_ids: next });
  drawTagMenu(); await saving; drawTagMenu();
}
function labelModal(id) {
  const l = S.labels.find((x) => x.id === id); if (!l) return;
  document.querySelector('.popover')?.remove();
  modal(`<h3>Edit tag</h3>
    <label class="field"><span>Name</span><input class="input" name="name" maxlength="30" required value="${esc(l.name)}"></label>
    <label class="field"><span>Colour</span><input class="input" name="color" type="color" value="${safeColor(l.color)}" style="height:40px;padding:4px"></label>
    <button type="button" class="btn small ghost danger" data-act="deleteTag" data-id="${l.id}">Delete this tag from all tasks</button>`,
  async (fd) => {
    const name = String(fd.get('name') || '').trim(); if (!name) return 'Name is required.';
    const { error } = await sb.from('labels').update({ name, color: safeColor(String(fd.get('color'))) }).eq('id', id);
    if (error) throw /duplicate/i.test(error.message) ? new Error('A tag with that name already exists.') : error;
    await loadLabels(); render();
  });
}
const fileSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const isImage = (type) => /^image\/(png|jpe?g|gif|webp)$/.test(type || '');
function addCommentFiles(files) {
  for (const file of files) {
    if (S.cfiles.length >= 6) { toast('Up to 6 files per comment.', { error: true }); break; }
    if (file.size > 10 * 1048576 && !isImage(file.type)) { toast(`${file.name} is over 10 MB. Share it as a link instead.`, { error: true }); continue; }
    S.cfiles.push(file);
  }
  renderDrawerExtras();
}
async function uploadAttachments(taskId, files, done) {
  for (let file of files) {
    let name = file.name || 'screenshot.png'; let type = file.type || 'application/octet-stream';
    if (isImage(type) && file.size > 3 * 1048576) { file = await shrinkImage(file, 1600); type = 'image/jpeg'; name = name.replace(/\.\w+$/, '') + '.jpg'; }
    const path = `${taskId}/${crypto.randomUUID()}-${name.replace(/[^\w.-]+/g, '_').slice(-60)}`;
    const up = await sb.storage.from('attachments').upload(path, file, { contentType: type });
    if (up.error) throw up.error;
    done.push({ path, name, size: file.size, type });
  }
}
function attachmentsHtml(list, editing) {
  if (!list?.length) return '';
  return `<div class="files">${list.map((f) => {
    const url = fileUrl('attachments', f.path);
    const remove = editing ? `<button type="button" class="file-x" data-act="dropAttachment" data-id="${esc(f.path)}" title="Remove">✕</button>` : '';
    const open = url ? `href="${esc(url)}" target="_blank" rel="noopener"` : '';
    return `<span class="file-wrap">${isImage(f.type) && url ? `<a class="thumb" ${open} title="${esc(f.name)}"><img src="${esc(url)}" alt="${esc(f.name)}" loading="lazy"></a>` : `<a class="file" ${open}>${ICON.clip}<span>${esc(f.name)}</span><small>${fileSize(f.size)}</small></a>`}${remove}</span>`;
  }).join('')}</div>`;
}
async function saveComment(id) {
  const c = S.comments.find((x) => x.id === id); if (!c) return;
  const body = document.getElementById('cedit').value.trim();
  const keep = (c.attachments || []).filter((f) => !S.editDropped.has(f.path));
  if (!body && !keep.length) { toast('Write something, or delete the comment instead.', { error: true }); return; }
  const { data, error } = await sb.from('comments').update({ body, attachments: keep, edited_at: new Date().toISOString() }).eq('id', id).select().maybeSingle();
  if (error || !data) { toast('Not saved: ' + errMsg(error || { message: 'The comment no longer exists.' }), { error: true }); return; }
  if (S.editDropped.size) sb.storage.from('attachments').remove([...S.editDropped]);
  S.editComment = null; await loadTaskExtras(S.route.task);
}
const avatarTone = (name) => `--h:${[...String(name)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 360, 7)}`;
function cardFoot(t) {
  const d = sendDate(t); const today = d && ymd(d) === ymd(new Date());
  const n = S.ccount?.get(t.id) || 0;
  return `<div class="cfoot">
    ${dueDate(t) ? `<span class="chip due ${dueCls(t)}" title="Due date: the designer finishes by this day">${ICON.clock}Due ${esc(fmtDueDay(t))}</span>` : ''}
    ${d ? (dueDate(t) ? `<span class="ci sends" title="Send date">Sends ${esc(fmtSend(t, false).replace(/,\s.*$/, ''))}</span>` : `<span class="chip ${isDone(t) ? 'done' : sendLate(t) ? 'late' : today ? 'today' : ''}" title="Send date">${ICON.clock}${esc(fmtSend(t, true))}</span>`) : ''}
    ${t.description ? `<span class="ci" title="Has a brief">${ICON.lines}</span>` : ''}
    ${n ? `<span class="ci" title="${n} comment${n > 1 ? 's' : ''}">${ICON.chat}${n}</span>` : ''}
    ${t.figma_url ? '<span class="ci" title="Has a Figma design">Figma</span>' : ''}
    ${avatars(t.assignees)}</div>`;
}
const flag = (p) => p === 'urgent' ? '<span class="flag" title="Urgent">!!</span>' : p === 'high' ? '<span class="flag high" title="High priority">!</span>' : '';
const TYPE_TAG = { design: ['Design', 'tag-design'], plain_text: ['Plain text', 'tag-plain'], sms: ['SMS', 'tag-sms'] };
const kind = (t) => {
  const ty = TYPE_TAG[t.type];
  return `<span class="tags">${ty ? `<span class="tag ${ty[1]}" title="${ty[0]}">${ty[0]}</span>` : ''}${t.category ? `<span class="tag ${t.category === 'flow' ? 'tag-flow' : 'tag-camp'}" title="${t.category === 'flow' ? 'Flow' : 'Campaign'}">${t.category === 'flow' ? 'Flow' : 'Campaign'}</span>` : ''}${labelChips(t)}</span>`;
};

// ---- brand logo (image with a letter tile behind it, so a broken image never shows)
const GROUPS = [['main', 'Main brands'], ['ltv', 'LTV Lab brands'], ['other', 'Other']];
function brandLogo(b, size = 18) {
  if (!b) return '';
  const u = safeUrl(b.logo_url);
  return `<span class="logo-tile" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.5)}px">${esc((b.name || '?').replace(/^the\s+/i, '')[0].toUpperCase())}${u ? `<img src="${esc(u)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>`;
}

// ---- theme
function applyTheme() {
  const pref = localStorage.getItem('pm.theme') || 'light';
  const dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#111113' : '#fbfaf8');
}
applyTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
function toggleTheme() {
  const dark = document.documentElement.dataset.theme === 'dark';
  localStorage.setItem('pm.theme', dark ? 'light' : 'dark');
  applyTheme(); render();
}
const ICON_MOON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z"/></svg>';
const ICON_SUN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="3"/><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1"/></svg>';
// sidebar icons
const svg = (d) => `<svg class="nav-ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const NAV_IC = {
  upload: svg('<path d="M8 10.5V3M5 5.8L8 2.8l3 3"/><path d="M3 10.5v2a1 1 0 001 1h8a1 1 0 001-1v-2"/>'),
  lock: svg('<rect x="3.5" y="7" width="9" height="6.500" rx="1.500"/><path d="M5.500 7V5.500a2.500 2.500 0 015 0V7"/>'),
  soon: svg('<circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.2 1.4"/>'),
  mine: svg('<circle cx="8" cy="5.4" r="2.7"/><path d="M3 13.5c.6-2.7 2.6-4 5-4s4.4 1.3 5 4"/>'),
  all: svg('<path d="M6 4h8M6 8h8M6 12h8"/><path d="M2.5 4h.01M2.5 8h.01M2.5 12h.01"/>'),
  dashboard: svg('<path d="M2.5 13.5h11"/><path d="M4.5 11V8M8 11V3.5M11.5 11V6"/>'),
  desk: svg('<rect x="3" y="3" width="10" height="11" rx="1.5"/><path d="M6 3V2h4v1"/><path d="M5.8 8.8l1.6 1.6 3-3.2"/>'),
  brands: svg('<path d="M2.5 2.5h5l6 6-5 5-6-6z"/><path d="M5.4 5.4h.01"/>'),
  team: svg('<circle cx="6" cy="5.6" r="2.3"/><path d="M1.8 13c.5-2.3 2.2-3.4 4.2-3.4s3.7 1.1 4.2 3.4"/><path d="M10.5 3.6a2.3 2.3 0 010 4.1M12 9.9c1.2.5 1.9 1.5 2.2 3.1"/>'),
  check: svg('<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M5.2 8.2l2 2 3.6-4"/>'),
  images: svg('<rect x="2" y="2.5" width="12" height="9" rx="1.5"/><path d="M3 10l3-3 2.5 2.5L10 8l3.5 3"/><path d="M8 13v1.5M6 13.8l2 1.4 2-1.4"/>'),
  font: svg('<path d="M2 13l3.6-10h.8L10 13M3.3 9.6h5.4"/><circle cx="12.4" cy="10.6" r="2"/><path d="M14.4 8.6V13"/>'),
  tool: svg('<rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/>'),
};
const toolIcon = (t) => /review desk/i.test(t.name) ? NAV_IC.desk : /design check/i.test(t.name) ? NAV_IC.check : /extract|image/i.test(t.name) ? NAV_IC.images : /font/i.test(t.name) ? NAV_IC.font : NAV_IC.tool;
const closeSide = () => { document.getElementById('side')?.classList.remove('open'); document.body.classList.remove('side-open'); };
const ICON_GRID = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></svg>';

// ---- performance (admin only; numbers come from the database, never straight from Klaviyo; no AI calls)
async function perfLoad() {
  const [kc, rf, st, fl] = await Promise.all([sb.rpc('perf_connected'), sb.from('perf_refresh').select('*'), sb.from('perf_settings').select('*').eq('id', 1).maybeSingle(), sb.rpc('perf_flags')]);
  S.perf = { connected: new Set(kc.data || []), refresh: new Map((rf.data || []).map((x) => [x.brand_id, x])), st: st.data || {}, flags: fl.data || [], data: S.perf?.data || {} };
  if (!S.perfBrand || S.perfBrand === 'all') S.perfBrand = [...S.perf.connected][0] || null;
  if (S.perfBrand && S.perf.connected.has(S.perfBrand)) await perfBrandLoad(S.perfBrand, true);
  if (S.route.page === 'performance') render(); else repaint?.();
}
async function perfBrandLoad(id, force) {
  if (S.perf.data[id] && !force) return;
  const q = (t) => sb.from(t).select('*').eq('brand_id', id).limit(5000);
  const [c, f, m, d, fm] = await Promise.all([q('perf_campaigns'), q('perf_flows'), q('perf_flow_msgs'), q('perf_daily'), q('perf_forms')]);
  S.perf.data[id] = { camps: c.data || [], flows: f.data || [], msgs: m.data || [], forms: fm.data || [], daily: (d.data || []).sort((a, b) => (a.day > b.day ? 1 : -1)) };
}
const pNum = (v) => (v == null ? '–' : Math.round(Number(v)).toLocaleString());
const pPct = (v, d = 2) => (v == null ? '–' : (Number(v) * 100).toFixed(d) + '%');
const pSum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
const pWavg = (rows, k) => { const n = pSum(rows, 'recipients'); return n ? rows.reduce((a, r) => a + (Number(r[k]) || 0) * (Number(r.recipients) || 0), 0) / n : null; };
const uymd = (d) => d.toISOString().slice(0, 10);
const addD = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return uymd(d); };
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);
function perfRange() {
  const r = S.perfRange; const today = uymd(new Date()); let start; let end = today;
  if (r.key === '7' || r.key === '30' || r.key === '90') start = addD(today, -(Number(r.key) - 1));
  else if (r.key === 'month') start = today.slice(0, 8) + '01';
  else { start = r.start || addD(today, -29); end = r.end || today; if (start > end) [start, end] = [end, start]; }
  const len = daysBetween(start, end) + 1;
  return { start, end, len, pStart: addD(start, -len), pEnd: addD(start, -1), preset: ['7', '30', '90'].includes(r.key) ? r.key : null };
}
const PINFO = { store: 'Every order placed in the store, not only from email.', email: 'Money made from emails: campaigns plus flows.', camp: 'Money made from one-off emails you send on a date.', flow: 'Money made from automatic emails (welcome, cart, and so on).',
  orders: 'Orders that came from an email.', click: 'Out of everyone who got the email, how many clicked.', conv: 'Out of everyone who got the email, how many bought.', unsub: 'People who clicked unsubscribe. Lower is better.', del: 'Out of every email we tried to send, how many reached an inbox.', spam: 'People who pressed the spam button. Even a tiny number hurts delivery.', bounce: 'Emails that could not be delivered, for example because the address is old or fake.' };
const info = (k) => `<span class="pinfo" title="${esc(PINFO[k])}">ⓘ</span>`;
function spark(vals, up = true) {
  if (!vals || vals.length < 2) return '';
  const w = 90; const h = 26; const max = Math.max(...vals); const min = Math.min(...vals); const span = max - min || 1;
  const pts = vals.map((v, i) => `${(i / (vals.length - 1) * w).toFixed(1)},${(h - 3 - ((v - min) / span) * (h - 6)).toFixed(1)}`).join(' ');
  return `<svg class="pspark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${up ? '#1f9d5b' : '#d23b30'}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
const pDelta = (cur, prev, lowerIsBetter = false) => {
  if (cur == null || prev == null || !(prev > 0)) return '<span class="pdelta flat">no earlier number</span>';
  const ch = (cur - prev) / prev; if (Math.abs(ch) < 0.005) return '<span class="pdelta flat">– about the same</span>';
  const good = lowerIsBetter ? ch < 0 : ch > 0;
  return `<span class="pdelta ${good ? 'up' : 'down'}">${ch > 0 ? '▲' : '▼'} ${Math.abs(ch * 100).toFixed(0)}% ${good ? 'better' : 'worse'}</span>`;
};
function perfModel(id) {
  const P = S.perf; const D = P.data[id]; if (!D) return null; const R = perfRange(); const rf = P.refresh.get(id) || {}; const st = P.st;
  // Klaviyo's channel split can be missing, so email money = campaign money (on its send day) + flow money.
  const cdays = new Map(); for (const c of D.camps) if (c.send_time) { const d = uymd(new Date(c.send_time)); const o = cdays.get(d) || { r: 0, n: 0 }; o.r += Number(c.revenue) || 0; o.n += Number(c.orders) || 0; cdays.set(d, o); }
  const days = D.daily.map((x) => ({ ...x, email_rev: (Number(x.flow_rev) || 0) + (cdays.get(x.day)?.r || 0), email_orders: Number(x.email_orders) || 0 }));
  const cur = days.filter((x) => x.day >= R.start && x.day <= R.end); const prv = days.filter((x) => x.day >= R.pStart && x.day <= R.pEnd);
  const campsIn = (a, b) => D.camps.filter((c) => c.send_time && uymd(new Date(c.send_time)) >= a && uymd(new Date(c.send_time)) <= b && c.recipients > 0);
  const camps = campsIn(R.start, R.end); const pcamps = campsIn(R.pStart, R.pEnd);
  const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const fPeriod = R.preset ? ['d' + R.preset, 'p' + R.preset] : (rf.cx_start === R.start && rf.cx_end === R.end ? ['cx', 'cxp'] : null);
  const flows = fPeriod ? D.flows.filter((f) => f.period === fPeriod[0]) : []; const pflows = fPeriod ? D.flows.filter((f) => f.period === fPeriod[1]) : [];
  const m = { R, rf, D, cur, prv, camps, pcamps, flows, pflows, fPeriod, needFlows: !fPeriod,
    store: sum(cur, 'store_rev'), pStore: sum(prv, 'store_rev'), email: sum(cur, 'email_rev'), pEmail: sum(prv, 'email_rev'), flowRev: sum(cur, 'flow_rev'), pFlowRev: sum(prv, 'flow_rev'),
    orders: 0, pOrders: 0 };
  m.orders = camps.reduce((a, c) => a + (Number(c.orders) || 0), 0) + flows.reduce((a, f) => a + (Number(f.orders) || 0), 0);
  m.pOrders = pcamps.reduce((a, c) => a + (Number(c.orders) || 0), 0) + pflows.reduce((a, f) => a + (Number(f.orders) || 0), 0);
  m.campRev = Math.max(0, m.email - m.flowRev); m.pCampRev = Math.max(0, m.pEmail - m.pFlowRev);
  m.click = pWavg(camps, 'click_rate'); m.pClick = pWavg(pcamps, 'click_rate'); m.conv = pWavg(camps, 'conversion_rate'); m.pConv = pWavg(pcamps, 'conversion_rate');
  m.unsub = pWavg(camps, 'unsub_rate'); m.pUnsub = pWavg(pcamps, 'unsub_rate'); m.avgRpr = camps.length ? sum(camps, 'revenue') / (sum(camps, 'recipients') || 1) : null;
  m.avg = Object.fromEntries(['open_rate', 'click_rate', 'conversion_rate', 'unsub_rate', 'spam_rate', 'bounce_rate'].map((k) => [k, pWavg(camps, k)]));
  m.cur = cur; m.st = st;
  return m;
}
function perfInsights(m, name, money) {
  const out = []; const ch = (a, b) => (b > 0 ? (a - b) / b : null);
  const e = ch(m.email, m.pEmail);
  if (e != null && Math.abs(e) >= 0.03) out.push(`Email revenue is ${e > 0 ? 'up' : 'down'} ${Math.abs(e * 100).toFixed(0)}% compared with the period before (${money(m.email)} vs ${money(m.pEmail)}).`);
  else if (m.email > 0) out.push(`Email made ${money(m.email)} in this period, about the same as before.`);
  const best = [...m.camps].sort((a, b) => b.revenue - a.revenue)[0];
  if (best && best.revenue > 0) out.push(`Your best campaign was "${best.name}" (${new Date(best.send_time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}), ${money(best.revenue)}.`);
  for (const f of m.flows) { const p = m.pflows.find((x) => x.flow_id === f.flow_id); if (/live/i.test(f.status || '') && !(f.revenue > 0) && p && p.revenue > 0) { out.push(`"${f.name}" made ${money(0)} this period, it made ${money(p.revenue)} before. Check it.`); break; } }
  const bad = m.camps.find((c) => c.unsub_rate > m.st.unsub_max);
  if (bad) out.push(`Unsubscribes are high on "${bad.name}" (${pPct(bad.unsub_rate)}).`);
  if (m.store > 0 && m.email > 0) out.push(`Email is ${(m.email / m.store * 100).toFixed(0)}% of all store revenue.`);
  const lowc = m.camps.filter((c) => c.click_rate < m.st.click_min).length; if (lowc) out.push(`${lowc} campaign${lowc > 1 ? 's' : ''} had fewer than ${pPct(m.st.click_min, 0)} of people click.`);
  if (m.needFlows && m.R.preset == null) out.push('Flow numbers for this custom range need to be loaded (button in the Flows section).');
  return out.slice(0, 6);
}
function lineChart(cur, money) {
  if (cur.length < 2) return '<div class="muted-note">Not enough days yet.</div>';
  const W = 760; const H = 220; const pl = 8; const pb = 22; const max = Math.max(1, ...cur.map((d) => Math.max(d.store_rev, d.email_rev)));
  const x = (i) => pl + (i / (cur.length - 1)) * (W - pl * 2); const y = (v) => H - pb - (v / max) * (H - pb - 14);
  const line = (k, c) => `<polyline points="${cur.map((d, i) => `${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`).join(' ')}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>`;
  const lab = [0, Math.floor(cur.length / 2), cur.length - 1].map((i) => `<text x="${x(i)}" y="${H - 5}" font-size="11" fill="#8a8f98" text-anchor="${i === 0 ? 'start' : i === cur.length - 1 ? 'end' : 'middle'}">${esc(new Date(cur[i].day + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }))}</text>`).join('');
  return `<svg class="pchart" viewBox="0 0 ${W} ${H}"><line x1="${pl}" x2="${W - pl}" y1="${H - pb}" y2="${H - pb}" stroke="#e3e0d8"/><text x="${pl}" y="11" font-size="11" fill="#8a8f98">${esc(money(max))}</text>${line('store_rev', '#9aa3b2')}${line('email_rev', '#4f46e5')}${lab}</svg>
    <div class="plegend"><span><i style="background:#9aa3b2"></i>All store orders</span><span><i style="background:#4f46e5"></i>Money from emails</span></div>`;
}
function barChart(cur, money) {
  const weeks = []; for (let i = 0; i < cur.length; i += 7) { const w = cur.slice(i, i + 7); const fl = pSum(w, 'flow_rev'); weeks.push({ d: w[0].day, flow: fl, camp: Math.max(0, pSum(w, 'email_rev') - fl) }); }
  if (!weeks.length) return '<div class="muted-note">Not enough days yet.</div>';
  const W = 760; const H = 220; const pb = 22; const max = Math.max(1, ...weeks.map((w) => w.flow + w.camp)); const bw = Math.min(46, (W / weeks.length) * 0.6);
  const bars = weeks.map((w, i) => { const cx = (i + 0.5) * (W / weeks.length); const hc = (w.camp / max) * (H - pb - 14); const hf = (w.flow / max) * (H - pb - 14);
    return `<rect x="${cx - bw / 2}" y="${H - pb - hc}" width="${bw}" height="${hc}" rx="3" fill="#4f46e5"/><rect x="${cx - bw / 2}" y="${H - pb - hc - hf - 2}" width="${bw}" height="${hf}" rx="3" fill="#8fb8f5"/>
      <text x="${cx}" y="${H - 5}" font-size="11" fill="#8a8f98" text-anchor="middle">${esc(new Date(w.d + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }))}</text>`; }).join('');
  return `<svg class="pchart" viewBox="0 0 ${W} ${H}"><text x="8" y="11" font-size="11" fill="#8a8f98">${esc(money(max))}</text>${bars}</svg><div class="plegend"><span><i style="background:#4f46e5"></i>Campaigns</span><span><i style="background:#8fb8f5"></i>Flows</span><span class="psub">per week</span></div>`;
}
const CHECK = { click: 'Check the subject line, the first screen of the email and the button.', unsub: 'Check if the offer or the email count was too pushy for this list.', spam: 'Check who it was sent to and how often. Spam complaints hurt delivery.', bounce: 'Check the list for old or fake emails and clean it.', revenue: 'Look at which campaigns and flows made less than before.', flowzero: 'Open the flow in Klaviyo and check it is still live and its filters still match people.', nosend: 'Schedule the next campaign.' };
const pGrade = (r, avg) => {
  if (!(r.recipients > 0) || !(avg > 0)) return ['', '–', ''];
  const x = (Number(r.rpr) || 0) / avg;
  return x >= 1.25 ? ['good', '🟢 Great', `Makes ${x.toFixed(1)}x this brand's usual money per person.`] : x < 0.6 ? ['bad', '🔴 Needs fixing', `Makes only ${Math.round(x * 100)}% of this brand's usual money per person.`] : ['ok', '🟡 OK', "Close to this brand's usual money per person."];
};
function perfDetail(r, money, link) {
  const t = (l, v, tip) => `<div class="pdt" title="${esc(tip)}"><span>${l}</span><b>${v}</b></div>`;
  return `<div class="pdetail">${t('Sent to', pNum(r.recipients), 'People who got this email.')}${t('Delivered', pPct(1 - (r.bounce_rate || 0), 1), 'Out of everyone we tried to reach, how many actually got it.')}${t('Opened*', pPct(r.open_rate, 1), 'Apple Mail inflates this number, so it is never flagged.')}${t('Clicked', pPct(r.click_rate), `About ${Math.round(r.click_rate * 1000)} out of every 1,000 people clicked a link.`)}
    ${t('Bought', pPct(r.conversion_rate), `About ${Math.round(r.conversion_rate * 1000)} out of every 1,000 people bought.`)}${t('Orders', pNum(r.orders), 'Orders that came from this email.')}${t('Money per person', Number(r.rpr || 0).toFixed(2), 'Average money made for each person who got it.')}${t('Money made', money(r.revenue), 'Money from orders after this email.')}
    ${t('Unsubscribed', pPct(r.unsub_rate), `${Math.round(r.unsub_rate * 1000)} out of every 1,000 people unsubscribed.`)}${t('Marked spam', pPct(r.spam_rate, 3), 'People who pressed the spam button. Keep this very low.')}${t('Bounced', pPct(r.bounce_rate), 'Emails that could not be delivered.')}</div>${link ? `<a class="btn small ghost" href="${esc(link)}" target="_blank" rel="noopener">Open in Klaviyo ↗</a>` : ''}`;
}
function perfCampTable(m, money) {
  const k = S.perfSort.camps; const st = m.st; const q = (S.perfSearch || '').toLowerCase();
  const withRpr = m.camps.filter((c) => c.recipients > 0); const ranked = [...withRpr].sort((a, b) => b.rpr - a.rpr);
  const bestId = withRpr.length >= 3 ? ranked[0].campaign_id : null; const worstId = withRpr.length >= 3 ? ranked[ranked.length - 1].campaign_id : null;
  const rows = m.camps.filter((c) => !q || String(c.name).toLowerCase().includes(q));
  const get = (r) => (k.key === 'name' ? String(r.name || '').toLowerCase() : k.key === 'send_time' ? r.send_time || '' : Number(r[k.key]) || 0);
  rows.sort((a, b) => (get(a) > get(b) ? 1 : get(a) < get(b) ? -1 : 0) * k.dir);
  const th = (key, label, cls = '') => `<th class="${cls}"><button data-pf="sort" data-kind="camps" data-k="${key}">${label}${k.key === key ? (k.dir > 0 ? ' ↑' : ' ↓') : ''}</button></th>`;
  const flag = (cond) => (cond ? 'pbad' : '');
  return `<div class="phead2"><input class="input psearch" data-pf-search placeholder="Search campaigns…" value="${esc(S.perfSearch || '')}"><span class="psub">${m.camps.length} sent in this period. Click a row for every number.</span></div>
  <div class="ptable-wrap"><table class="ptable roomy"><thead><tr>${th('send_time', 'Date')}${th('name', 'Campaign')}<th>How it did</th>${th('recipients', 'Sent to', 'n')}${th('click_rate', 'Clicked', 'n')}${th('unsub_rate', 'Unsubscribed', 'n')}${th('bounce_rate', 'Bounced', 'n')}${th('revenue', 'Money made', 'n')}</tr></thead><tbody>
  ${rows.map((r) => { const [cls, word, why] = pGrade(r, m.avgRpr); const id = 'c:' + r.campaign_id; const open = S.perfOpen.has(id);
    return `<tr class="pclick ${r.campaign_id === bestId ? 'prow-best' : r.campaign_id === worstId ? 'prow-worst' : ''}" data-pf="toggleFlow" data-id="${esc(id)}"><td>${esc(r.send_time ? new Date(r.send_time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '–')}</td><td class="pname"><span class="pclamp">${open ? '▾' : '▸'} ${esc(r.name)}</span></td>
    <td><span class="prate ${cls}" title="${esc(why)}">${word}</span></td><td class="n">${pNum(r.recipients)}</td><td class="n ${flag(r.click_rate < st.click_min)}">${pPct(r.click_rate)}</td><td class="n ${flag(r.unsub_rate > st.unsub_max)}">${pPct(r.unsub_rate)}</td><td class="n ${flag(r.bounce_rate > st.bounce_max)}">${pPct(r.bounce_rate)}</td><td class="n"><b>${money(r.revenue)}</b></td></tr>
    ${open ? `<tr class="pmsg"><td colspan="8">${perfDetail(r, money, `https://www.klaviyo.com/campaign/${encodeURIComponent(r.campaign_id)}/reports/overview`)}</td></tr>` : ''}`; }).join('') || '<tr><td colspan="8" class="muted-note">No campaigns in this period.</td></tr>'}</tbody></table></div>`;
}
function perfFlowTable(m, money) {
  if (m.needFlows) return `<div class="muted-note">Flow numbers for this range are not loaded yet. <button class="btn small primary" data-pf="loadFlows" ${S.perfBusy ? 'disabled' : ''}>Load flows for this range</button> It takes about a minute.</div>`;
  const rank = (f) => (/live/i.test(f.status || '') ? 0 : /manual/i.test(f.status || '') ? 1 : 2);
  const rows = [...m.flows].sort((a, b) => rank(a) - rank(b) || b.revenue - a.revenue); const st = m.st;
  const avg = (() => { const n = pSum(m.flows, 'recipients'); return n ? pSum(m.flows, 'revenue') / n : 0; })();
  const label = (s) => (/live/i.test(s || '') ? 'Live' : /manual/i.test(s || '') ? 'Manual' : /draft/i.test(s || '') ? 'Draft' : s || '–');
  const prevOf = (f) => m.pflows.find((x) => x.flow_id === f.flow_id);
  const msgs = (f) => (S.perf.data[S.perfBrand]?.msgs || []).filter((x) => x.flow_id === f.flow_id && x.period === m.fPeriod[0]);
  const flag = (cond) => (cond ? 'pbad' : '');
  return `<div class="ptable-wrap"><table class="ptable roomy"><thead><tr><th>Status</th><th>Flow</th><th>How it did</th><th class="n">Sent to</th><th class="n">Clicked</th><th class="n">Unsubscribed</th><th class="n">Bounced</th><th class="n">Money made</th><th class="n">Compared with before</th></tr></thead><tbody>
  ${rows.map((f) => { const p = prevOf(f); const id = 'f:' + f.flow_id; const open = S.perfOpen.has(id); const [cls, word, why] = pGrade(f, avg);
    return `<tr class="pclick" data-pf="toggleFlow" data-id="${esc(id)}"><td><span class="pst ${/live/i.test(f.status || '') ? 'live' : ''}">${label(f.status)}</span></td><td class="pname"><span class="pclamp">${open ? '▾' : '▸'} ${esc(f.name)}</span></td><td><span class="prate ${cls}" title="${esc(why)}">${word}</span></td>
    <td class="n">${pNum(f.recipients)}</td><td class="n ${flag(f.recipients > 0 && f.click_rate < st.click_min)}">${pPct(f.click_rate)}</td><td class="n ${flag(f.unsub_rate > st.unsub_max)}">${pPct(f.unsub_rate)}</td><td class="n ${flag(f.bounce_rate > st.bounce_max)}">${pPct(f.bounce_rate)}</td><td class="n"><b>${money(f.revenue)}</b></td><td class="n">${pDelta(f.revenue, p?.revenue)}</td></tr>
    ${open ? `<tr class="pmsg"><td colspan="9">${perfDetail(f, money, '')}${msgs(f).length ? `<div class="pmsgs"><b>Each email in this flow</b>${msgs(f).map((x) => `<div class="pmrow"><span class="pmn">${esc(x.name)}</span><span>Sent to <b>${pNum(x.recipients)}</b></span><span>Clicked <b>${pPct(x.click_rate)}</b></span><span>Unsubscribed <b>${pPct(x.unsub_rate)}</b></span><span>Bounced <b>${pPct(x.bounce_rate)}</b></span><span>Money <b>${money(x.revenue)}</b></span></div>`).join('')}</div>` : ''}</td></tr>` : ''}`; }).join('') || '<tr><td colspan="9" class="muted-note">No flow data yet.</td></tr>'}</tbody></table></div>`;
}
// Needs attention, grouped and in plain words: one card per problem, with what to do.
function perfAttention(flags) {
  const g = {}; for (const f of flags) (g[f.rule] ||= []).push(f);
  const out = []; const add = (rule, title, todo, items) => out.push({ rule, title, todo, items: [...new Set(items)] });
  const n = (arr, w) => `${arr.length} ${w}${arr.length > 1 ? 's' : ''}`;
  if (g.revenue) add('revenue', 'Money from emails dropped a lot compared with before.', CHECK.revenue, []);
  (g.flowzero || []).forEach((f) => add('flowzero:' + f.what, `"${f.what}" stopped making money.`, CHECK.flowzero, []));
  if (g.spam) add('spam', `${n(g.spam, 'email')} got marked as spam too often.`, 'Spam hurts every future email. Check who you sent it to and cut back how often you email them.', g.spam.map((f) => `${f.what} (${f.detail})`));
  if (g.bounce) add('bounce', `${n(g.bounce, 'email')} could not reach many people.`, 'Clean the list: remove old and fake email addresses.', g.bounce.map((f) => `${f.what} (${f.detail})`));
  if (g.unsub) add('unsub', `${n(g.unsub, 'email')} made more people unsubscribe than normal.`, 'Send fewer discount emails in a row, and make sure the email is not too pushy.', g.unsub.map((f) => `${f.what} (${f.detail})`));
  if (g.click) add('click', `${n(g.click, 'email')} got very few clicks.`, 'Try a clearer button and a shorter email.', g.click.map((f) => `${f.what} (${f.detail})`));
  if (g.nosend) add('nosend', 'No campaign was sent in the last week.', CHECK.nosend, []);
  return out;
}
const verdict = (cur, prev, what, lower = false, extra = '') => {
  if (cur == null || !(prev > 0)) return '<div class="pverdict flat">Not enough earlier data to judge.</div>';
  const ch = (cur - prev) / prev; if (Math.abs(ch) < 0.03) return `<div class="pverdict flat">OK: about the same as before.${extra}</div>`;
  const good = lower ? ch < 0 : ch > 0; return `<div class="pverdict ${good ? 'up' : 'down'}">${good ? 'Good' : 'Bad'}: ${what} ${ch > 0 ? 'up' : 'down'} ${Math.abs(ch * 100).toFixed(0)}%.${extra}</div>`;
};
function perfPage() {
  const P = S.perf; if (!P) return '<div class="muted-note" style="padding:24px">Loading…</div>';
  const brands = S.brands.filter((b) => !b.archived && b.brand_group === 'main').sort((a, b) => a.name.localeCompare(b.name));
  const sel = brands.find((b) => b.id === S.perfBrand); const on = sel && P.connected.has(sel.id);
  const R = perfRange();
  const picker = `<div class="ppick"><input id="pf-pick" list="pf-brands" placeholder="Search or choose a brand…" value="${esc(sel ? sel.name : '')}" autocomplete="off" data-pf-pick>
    <datalist id="pf-brands">${brands.map((b) => `<option value="${esc(b.name)}">${P.connected.has(b.id) ? '' : 'Connect Klaviyo'}</option>`).join('')}</datalist>
    <span class="tabs seg">${[['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['month', 'This month'], ['custom', 'Custom']].map(([k, l]) => `<button data-pf="range" data-k="${k}" class="${S.perfRange.key === k ? 'on' : ''}">${l}</button>`).join('')}</span>
    ${S.perfRange.key === 'custom' ? `<input type="date" class="input pdate" data-pf-date="start" value="${R.start}"> to <input type="date" class="input pdate" data-pf-date="end" value="${R.end}">` : ''}</div>`;
  const settings = S.perfSettings ? (() => { const rules = [['click', 'Clicked below', 'click_min', '%'], ['unsub', 'Unsubscribed above', 'unsub_max', '%'], ['spam', 'Marked spam above', 'spam_max', '%'], ['bounce', 'Bounced above', 'bounce_max', '%'],
    ['revenue', 'Money from emails down more than', 'revenue_drop', '%'], ['flowzero', 'A live flow made no money but did before', null], ['nosend', 'No campaign sent in the last', 'no_campaign_days', 'days']];
    return `<section class="pbox"><div class="phead2"><h3>Red flag rules</h3></div>${rules.map(([k, l, f, u]) => `<label class="prule"><input type="checkbox" data-rule="${k}" ${P.st.off?.includes(k) ? '' : 'checked'}> <span>${l}</span>
      ${f ? `<input type="number" step="any" data-field="${f}" value="${u === '%' ? +(P.st[f] * 100).toFixed(3) : P.st[f]}"> ${u}` : ''}</label>`).join('')}
    <div style="margin-top:10px"><button class="btn small primary" data-pf="saveSettings">Save rules</button> <button class="btn small ghost" data-pf="settings">Close</button></div></section>`; })() : '';
  if (!sel) return `<div class="dash perf">${settings}${picker}<div class="muted-note">Choose a brand above.</div></div>`;
  if (!on) return `<div class="dash perf">${settings}${picker}<section class="pbox"><div class="phead2"><h3>${esc(sel.name)}</h3><span class="pconn">Connect Klaviyo</span></div><div class="pkey"><p>Paste a read-only Klaviyo private API key for ${esc(sel.name)}. It is saved on the server and never shown again.</p>
    <input id="pf-key" type="password" autocomplete="off" placeholder="pk_…" spellcheck="false"> <button class="btn small primary" data-pf="saveKey">Save key</button></div></section></div>`;
  const rf = P.refresh.get(sel.id) || {};
  if (!rf.refreshed_at) return `<div class="dash perf">${settings}${picker}<section class="pbox"><div class="phead2"><h3>${esc(sel.name)}</h3><span class="pconn yes">Connected</span><span class="spacer"></span><button class="btn small ghost" data-pf="removeKey">Disconnect</button></div>
    <div class="muted-note">${rf.error ? esc(rf.error) : 'Connected. Click Refresh now at the top to pull the numbers (a few minutes the first time).'}</div></section></div>`;
  const m = perfModel(sel.id); if (!m) { perfBrandLoad(sel.id).then(() => render()); return '<div class="muted-note" style="padding:24px">Loading…</div>'; }
  const cur = rf.currency || 'USD'; const money = (v) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(Number(v) || 0); } catch { return pNum(v); } };
  const series = (k) => m.cur.map((d) => d[k]); const ch = (a, b) => (b > 0 ? (a - b) / b : null);
  const share = m.store > 0 ? m.email / m.store : null; const flags = P.flags.filter((f) => f.brand_id === sel.id);
  const rs = (k) => spark(m.camps.slice().sort((a, b) => (a.send_time > b.send_time ? 1 : -1)).map((c) => c[k]), true);
  const kpi = (label, tip, val, c_, p_, spk, ver, sub = '', lower = false) => `<div class="ptile"><span class="pk">${label} ${info(tip)}</span><b>${val}</b>${sub ? `<span class="psub">${sub}</span>` : ''}<span class="prow">${pDelta(c_, p_, lower)}${spk}</span>${ver}</div>`;
  const e = ch(m.email, m.pEmail); const periodWord = R.len === 7 ? 'week' : R.len === 30 || R.len === 31 ? '30 days' : `${R.len} days`;
  const summary = m.email > 0 ? `Your emails made ${money(m.email)} in the last ${periodWord}${e == null ? '' : `, ${Math.abs(e * 100).toFixed(0)}% ${e >= 0 ? 'more' : 'less'} than the ${R.len} days before`}. That is ${share == null ? '–' : (share * 100).toFixed(0) + '%'} of all store sales.` : 'No email sales in this period yet.';
  const att = perfAttention(flags);
  const delivered = (rows) => { const b = pWavg(rows, 'bounce_rate'); return b == null ? null : 1 - b; };
  const del = delivered(m.camps); const pdel = delivered(m.pcamps); const spam = pWavg(m.camps, 'spam_rate'); const pspam = pWavg(m.pcamps, 'spam_rate'); const bnc = pWavg(m.camps, 'bounce_rate'); const pbnc = pWavg(m.pcamps, 'bounce_rate');
  const live = (m.D.forms || []).filter((f) => /live/i.test(f.status || '')); const forms = (live.some((f) => f.viewed > 0) ? live.filter((f) => f.viewed > 0) : live).sort((a, b) => (b.submits || 0) - (a.submits || 0));
  const tabs = [['camps', `Campaigns (${m.camps.length})`], ['flows', `Flows (${m.flows.length})`], ['attn', `Needs attention (${att.length})`]]; const tab = S.perfTab;
  const attnHtml = att.map((a) => { const open = S.perfOpen.has('a:' + a.rule); return `<div class="pattn"><div class="pa-main"><b>${esc(a.title)}</b><p><span class="pa-do">What to do:</span> ${esc(a.todo)}</p>
      ${a.items.length ? `<button class="btn small ghost" data-pf="toggleFlow" data-id="${esc('a:' + a.rule)}">${open ? 'Hide' : 'Show'} the ${a.items.length} email${a.items.length > 1 ? 's' : ''}</button>${open ? `<ul>${a.items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}` : ''}</div></div>`; }).join('') || '<div class="muted-note">Nothing needs attention. Nice.</div>';
  return `<div class="dash perf">${settings}<div class="pbar">${picker}<span class="psub">Updated ${esc(new Date(rf.refreshed_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span><button class="btn small ghost" data-pf="removeKey">Disconnect</button></div>
    <h2 class="psummary">${esc(summary)}</h2>
    ${att.length ? `<section class="pbox ptodo"><div class="phead2"><h3>What to do this week</h3></div>${att.slice(0, 3).map((a, i) => `<p><b>${i + 1}.</b> ${esc(a.title)} ${esc(a.todo)}</p>`).join('')}</section>` : ''}
    <div class="ptiles">
      ${kpi('Store revenue', 'store', money(m.store), m.store, m.pStore, spark(series('store_rev')), verdict(m.store, m.pStore, 'store sales'))}
      ${kpi('Money from emails', 'email', money(m.email), m.email, m.pEmail, spark(series('email_rev')), verdict(m.email, m.pEmail, 'email money'), share == null ? '' : (share * 100).toFixed(0) + '% of store revenue')}
      ${kpi('Campaign money', 'camp', money(m.campRev), m.campRev, m.pCampRev, spark(series('email_rev').map((v, i) => Math.max(0, v - (m.cur[i].flow_rev || 0)))), verdict(m.campRev, m.pCampRev, 'campaign money', false, ` ${m.camps.length} sent vs ${m.pcamps.length} before.`))}
      ${kpi('Flow money', 'flow', money(m.flowRev), m.flowRev, m.pFlowRev, spark(series('flow_rev')), verdict(m.flowRev, m.pFlowRev, 'flow money'))}</div>
    <div class="ptiles">
      ${kpi('Delivered', 'del', pPct(del, 1), del, pdel, rs('bounce_rate'), verdict(del, pdel, 'delivery'), 'Emails that reached people')}
      ${kpi('Unsubscribed', 'unsub', pPct(m.unsub), m.unsub, m.pUnsub, rs('unsub_rate'), verdict(m.unsub, m.pUnsub, 'unsubscribes', true), 'People who left the list', true)}
      ${kpi('Marked spam', 'spam', pPct(spam, 3), spam, pspam, rs('spam_rate'), verdict(spam, pspam, 'spam reports', true), 'Keep this very low', true)}
      ${kpi('Bounced', 'bounce', pPct(bnc), bnc, pbnc, rs('bounce_rate'), verdict(bnc, pbnc, 'bounces', true), 'Emails that failed', true)}</div>
    <section class="pbox"><div class="phead2"><h3>Store revenue vs email money, every day</h3></div>${lineChart(m.cur, money)}</section>
    <section class="pbox"><div class="phead2"><h3>Pop-up forms</h3><span class="psub">Live forms, last 30 days. Fewer sign-ups than usual means the pop-up needs a look.</span></div>
      ${forms.length ? `<div class="ptable-wrap"><table class="ptable roomy"><thead><tr><th>Form</th><th class="n">Seen by</th><th class="n">Signed up</th><th class="n">Sign-up rate</th></tr></thead><tbody>${forms.map((f) => `<tr><td class="pname"><span class="pclamp">${esc(f.name)}</span></td><td class="n">${pNum(f.viewed)}</td><td class="n"><b>${pNum(f.submits)}</b></td><td class="n" title="${Math.round((f.submit_rate || 0) * 1000)} out of every 1,000 people who saw it signed up.">${pPct(f.submit_rate, 1)}</td></tr>`).join('')}</tbody></table></div>` : `<div class="muted-note">${rf.forms_error ? 'Could not load forms: ' + esc(rf.forms_error) : 'No live pop-up forms found. Click Refresh now to load them.'}</div>`}</section>
    <section class="pbox"><div class="ptabs">${tabs.map(([k, l]) => `<button data-pf="tab" data-k="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${tab === 'camps' ? perfCampTable(m, money) : tab === 'flows' ? `<div class="phead2"><span class="psub">Automatic emails. Live flows first. Click a flow for every number and each email in it.</span></div>${perfFlowTable(m, money)}` : attnHtml}</section>
    <p class="muted-note">*"Opened" is inflated by Apple Mail privacy, so it is never flagged. Grades compare money per person with this brand's own average. All money is in ${esc(cur)}.</p></div>`;
}
async function perfCall(body) {
  const { data, error } = await sb.functions.invoke('perf', { body });
  if (error) { let m = 'Something went wrong. Try again.'; try { m = (await error.context.json()).error || m; } catch { /* keep default */ } throw new Error(m); }
  return data;
}
document.addEventListener('input', (e) => { const t = e.target; if (t.matches?.('[data-pf-search]') && isAdmin()) { S.perfSearch = t.value; const pos = t.selectionStart; render(); const n = document.querySelector('[data-pf-search]'); n?.focus(); n?.setSelectionRange(pos, pos); } });
document.addEventListener('change', async (e) => {
  const t = e.target; if (!isAdmin()) return;
  if (t.matches?.('[data-pf-pick]')) {
    const b = S.brands.find((x) => x.brand_group === 'main' && x.name.toLowerCase() === t.value.trim().toLowerCase());
    if (b) { S.perfBrand = b.id; if (S.perf.connected.has(b.id)) await perfBrandLoad(b.id); render(); }
  } else if (t.matches?.('[data-pf-date]')) { S.perfRange[t.dataset.pfDate] = t.value; render(); }
});
document.addEventListener('click', async (e) => {
  const row = e.target.closest('[data-pf-open]'); if (row && isAdmin() && !e.target.closest('a,button,input')) { window.open(row.dataset.pfOpen, '_blank', 'noopener'); return; }
  const el = e.target.closest('[data-pf]'); if (!el || !isAdmin()) return;
  const a = el.dataset.pf; const P = S.perf;
  if (a === 'range') { S.perfRange.key = el.dataset.k; if (el.dataset.k === 'custom' && !S.perfRange.start) { const r = perfRange(); S.perfRange.start = r.start; S.perfRange.end = r.end; } render(); }
  else if (a === 'sort') { const k = S.perfSort[el.dataset.kind]; const key = el.dataset.k; k.dir = k.key === key ? -k.dir : -1; k.key = key; render(); }
  else if (a === 'tab') { S.perfTab = el.dataset.k; render(); }
  else if (a === 'cols') { S.perfCols = !S.perfCols; render(); }
  else if (a === 'allFlags') { S.perfAllFlags = !S.perfAllFlags; render(); }
  else if (a === 'toggleFlow') { const id = el.dataset.id; S.perfOpen.has(id) ? S.perfOpen.delete(id) : S.perfOpen.add(id); render(); }
  else if (a === 'settings') { S.perfSettings = !S.perfSettings; render(); }
  else if (a === 'saveSettings') {
    const patch = { off: [...document.querySelectorAll('[data-rule]')].filter((x) => !x.checked).map((x) => x.dataset.rule) };
    for (const f of document.querySelectorAll('[data-field]')) { const v = Number(f.value); if (!Number.isFinite(v) || v < 0) { toast('Check the numbers.', { error: true }); return; } patch[f.dataset.field] = f.dataset.field === 'no_campaign_days' ? Math.round(v) : v / 100; }
    const { error } = await sb.from('perf_settings').update(patch).eq('id', 1);
    if (error) { toast('Could not save the rules.', { error: true }); return; }
    S.perfSettings = false; await perfLoad(); toast('Rules saved');
  }
  else if (a === 'saveKey') {
    const inp = document.getElementById('pf-key'); const key = inp?.value.trim(); if (!key) return; el.disabled = true;
    try { await perfCall({ action: 'save_key', brand_id: S.perfBrand, key }); inp.value = ''; toast('Connected. Click Refresh now to pull the numbers.'); await perfLoad(); }
    catch (err) { toast(err.message, { error: true }); el.disabled = false; }
  }
  else if (a === 'removeKey') {
    if (!confirm('Disconnect this brand? Its saved key and numbers are deleted.')) return;
    try { await perfCall({ action: 'remove_key', brand_id: S.perfBrand }); delete P.data[S.perfBrand]; await perfLoad(); toast('Disconnected'); } catch (err) { toast(err.message, { error: true }); }
  }
  else if (a === 'loadFlows') {
    if (S.perfBusy) return; const r = perfRange(); S.perfBusy = 'Loading flows…'; render();
    try { await perfCall({ action: 'flow_range', brand_id: S.perfBrand, start: r.start, end: r.end }); await perfLoad(); } catch (err) { toast(err.message, { error: true }); }
    S.perfBusy = ''; render();
  }
  else if (a === 'refresh') {
    if (S.perfBusy || !P) return;
    try {
      let problem = '';
      for (let step = 1; step <= 8; step++) {
        for (let tryNo = 0; tryNo < 4; tryNo++) {
          S.perfBusy = `Refreshing ${step}/8…`; render();
          const out = await perfCall({ step }); const errs = (out.results || []).filter((x) => x && x.ok === false).map((x) => x.error);
          if (errs.includes('RATE_LIMIT') && tryNo < 3) { S.perfBusy = `Klaviyo asked us to wait (${step}/8)…`; render(); await new Promise((r) => setTimeout(r, 40000)); continue; }
          problem = problem || errs.find((x) => x && x !== 'RATE_LIMIT') || ''; break;
        }
      }
      if (problem) toast(problem, { error: true }); else toast('Numbers refreshed');
    } catch (err) { toast(err.message, { error: true }); }
    S.perfBusy = ''; await perfLoad();
  }
});

// ---- copy needed (admin only): every email whose copy is still to be written, across all brands
const cpS = () => S.route.page === 'upload' ? (S.up ||= { brands: new Set(), type: '', open: new Set(['overdue', 'today', 'week', 'later']), pick: false }) : S.route.page === 'review' ? (S.rv ||= { brands: new Set(), type: '', open: new Set(['overdue', 'today', 'week', 'later']), pick: false }) : S.route.page === 'client' ? (S.cl ||= { brands: new Set(), type: '', open: new Set(['overdue', 'today', 'week', 'later']), pick: false }) : S.route.page === 'sched' ? (S.sc ||= { brands: new Set(), type: '', open: new Set(['overdue', 'today', 'week', 'later']), pick: false }) : S.route.page === 'work' ? (S.wk ||= { brands: new Set(), type: '', open: new Set(['overdue', 'today', 'week', 'later']), pick: false }) : (S.cp ||= { brands: new Set(), type: '', open: new Set(['overdue', 'today', 'week', 'later']), pick: false });
const cpMain = (t) => { const b = brandOf(t.brand_id); return b && !b.archived && (b.brand_group || 'main') === 'main'; };   // LTV Lab brands get no copy from us
const cpAll = () => [...S.tasks.values()].filter((t) => t.status === COPY && !t.archived && cpMain(t));
const cpCount = () => cpAll().length;
async function cpLoad() {
  S.cpSync = null;
  try { const { data } = await sb.from('copy_sync').select('synced_at').maybeSingle(); S.cpSync = data?.synced_at || null; } catch { S.cpSync = null; }
  if (S.route.page === 'copy') render();
}
const cpSynced = () => S.cpSync ? new Date(S.cpSync).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : (S.cpSync === undefined ? '...' : 'never');
const cpDay = (d) => d ? d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) : 'No date';
const cpYmd = (d) => d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
const cpType = (t) => t.type === 'plain_text' ? 'Plain text' : t.category === 'flow' ? 'Flow' : 'Campaign';
const CP_TYPES = { campaign: ['Campaign', '#3e63dd'], flow: ['Flow', '#8e4ec6'], plain: ['Plain text', '#12a594'] };
const cpKind = (t) => t.type === 'plain_text' ? 'plain' : t.category === 'flow' ? 'flow' : 'campaign';
const cpTag = (k) => `<span class="cp-tag" style="--c:${CP_TYPES[k][1]}">${CP_TYPES[k][0]}</span>`;
function cpRow(t, done) {
  const b = brandOf(t.brand_id); const due = dueDate(t); const send = sendDate(t); const t0 = dayStart(new Date());
  const n = due ? Math.round((due - t0) / 864e5) : null;
  let chip = ['', 'No due date'];
  if (done) chip = ['ok', 'Approved ' + fmtDue(t.copy_approved_at)];
  else if (n !== null) chip = n < 0 ? ['late', `${-n} day${n === -1 ? '' : 's'} overdue`] : n === 0 ? ['today', 'Due today'] : n <= 7 ? ['soon', `${n} day${n === 1 ? '' : 's'} left`] : ['', `${n} days left`];
  const cmd = `/write-email-copy ${b?.name || ''} ${cpYmd(send)}`;
  return `<div class="cprow ${done ? 'isdone' : ''}" data-cp-open="${t.id}">
    <div class="cp-logo">${brandLogo(b, 40)}</div>
    <div class="cp-main"><b class="cp-name">${esc(cleanTitle(t))}</b>
      <span class="cp-sub"><span class="cp-brand">${esc(b?.name || '')}</span>${cpTag(cpKind(t))}${t.calendar_removed ? '<span class="cp-tag grey" title="This row is no longer in the calendar. Nothing was deleted.">Removed from calendar?</span>' : ''}</span></div>
    <div class="cp-dates">${done ? '' : `<div><i>Copy due</i><b>${cpDay(due)}</b></div>`}<div><i>Sends</i><b>${cpDay(send)}</b></div></div>
    <span class="cp-chip ${chip[0]}">${esc(chip[1])}</span>
    <div class="cp-acts"><button class="btn small primary" data-cp="cmd" data-cmd="${esc(cmd)}" title="${esc(cmd)}">Copy command</button>${t.calendar_url ? `<a class="btn small ghost" href="${esc(safeUrl(t.calendar_url))}" target="_blank" rel="noopener">Calendar ↗</a>` : ''}</div>
  </div>`;
}
const WK_LATER = ['internal_review', 'design_completed', 'client_review', 'upload_to_klaviyo', 'ready_to_schedule', 'complete'];
const wkWho = () => (isAdmin() ? S.route.id : S.me.id) || S.me.id;
const wkMine = (t) => t.assignees?.includes(wkWho()) && !t.archived && !brandOf(t.brand_id)?.archived;
const wkStart = () => { const d = dayStart(new Date()); return addDays(d, -((d.getDay() + 6) % 7)); };   // this Monday 00:00: the Done counter restarts here every week
async function wkLoad() {
  const k = Math.max(+wkStart(), +new Date('2026-12-17T09:50:24Z')); if (wkLoad.busy || (S.wkAct?.k === k && Date.now() - S.wkAct.at < 60000)) return;
  wkLoad.busy = true;
  try {
    const rows = await fetchAll(() => sb.from('activity').select('id,task_id,detail,created_at').eq('kind', 'status').gte('created_at', new Date(k).toISOString()).order('id'));
    const m = new Map(), m2 = new Map(), m3 = new Map(), m4 = new Map(), m5 = new Map(); const pos = (key) => statusOf(key).position;
    for (const { task_id, detail: d, created_at } of rows) {
      if (!d?.from || !d.to || pos(d.to) <= pos(d.from)) continue;   // only a step forward counts, not work sent back
      const put = (map) => { if (!map.has(task_id) || map.get(task_id) < created_at) map.set(task_id, created_at); };
      const tk = S.tasks.get(task_id); if (tk && d.from === gateKey(tk)) put(m4); if (d.from === 'design_needed') put(m); if (d.from === UPLOAD) put(m5); if (d.from === READY) put(m2); if (d.from === CLIENT) put(m3);
    }
    S.wkAct = { k, at: Date.now(), m, m2, m3, m4, m5 };
  } catch { S.wkAct = { k, at: Date.now(), m: S.wkAct?.m || new Map(), m2: S.wkAct?.m2 || new Map(), m3: S.wkAct?.m3 || new Map(), m4: S.wkAct?.m4 || new Map(), m5: S.wkAct?.m5 || new Map() }; }
  finally { wkLoad.busy = false; }
  scheduleRender();
}
const wkPast = (t, key) => statusOf(t.status).position > statusOf(key).position;   // still past that step now
const wkOpen = () => [...S.tasks.values()].filter((t) => wkMine(t) && t.status === 'design_needed');
const wkCount = (uid) => [...S.tasks.values()].filter((t) => t.assignees?.includes(uid) && !t.archived && !brandOf(t.brand_id)?.archived && t.status === 'design_needed').length;
function wkRow(t, done) {
  const b = brandOf(t.brand_id); const due = dueDate(t); const send = sendDate(t); const t0 = dayStart(new Date());
  const n = due ? Math.round((due - t0) / 864e5) : null;
  let chip = ['', 'No due date'];
  if (done) chip = ['ok', 'Now: ' + statusOf(t.status).label];
  else if (n !== null) chip = n < 0 ? ['late', `${-n} day${n === -1 ? '' : 's'} overdue`] : n === 0 ? ['today', 'Due today'] : n <= 7 ? ['soon', `${n} day${n === 1 ? '' : 's'} left`] : ['', `${n} days left`];
  const fig = t.figma_url || b?.figma_url;
  return `<div class="cprow ${done ? 'isdone' : ''}" data-cp-open="${t.id}">
    <div class="cp-logo">${brandLogo(b, 40)}</div>
    <div class="cp-main"><b class="cp-name">${esc(cleanTitle(t))}</b><span class="cp-sub"><span class="cp-brand">${esc(b?.name || '')}</span>${cpTag(cpKind(t))}</span></div>
    <div class="cp-dates">${done ? '' : `<div><i>Design due</i><b>${cpDay(due)}</b></div>`}<div><i>Sends</i><b>${cpDay(send)}</b></div></div>
    <span class="cp-chip ${chip[0]}">${esc(chip[1])}</span>
    <div class="cp-acts">${fig ? `<a class="btn small primary" href="${esc(safeUrl(fig))}" target="_blank" rel="noopener">Figma ↗</a>` : ''}${t.copy_doc_url ? `<a class="btn small ghost" href="${esc(safeUrl(t.copy_doc_url))}" target="_blank" rel="noopener">Copy doc ↗</a>` : ''}</div>
  </div>`;
}
const clMsg = (t) => { const b = brandOf(t.brand_id); const d = typeOf(t.type).needs_design; const link = d ? t.figma_url : t.copy_doc_url; if (!link) return '';
  return `Hi ${b?.client_review_greeting || (b?.name || '') + ' team'}, this email is ready for your review:\n\n${t.title}\n${d ? 'Design (Figma)' : 'Copy'}: ${link}\n\nPlease add any changes as comments${d ? ' in Figma' : ' in the doc'}, or reply "approved" here when it is good. Once approved, we will move it forward to be scheduled.`; };
function clRow(t, done) {
  const b = brandOf(t.brand_id); const u = schedUrgency(t); const msg = clMsg(t);
  const chip = done ? ['ok', 'Approved'] : [u.cls === 'late' ? (u.label === 'Overdue' ? 'late' : 'today') : u.cls === 'soon' ? 'soon' : '', u.label];
  return `<div class="cprow ${done ? 'isdone' : ''}" data-cp-open="${t.id}">
    <div class="cp-logo">${brandLogo(b, 40)}</div>
    <div class="cp-main"><b class="cp-name">${esc(cleanTitle(t))}</b><span class="cp-sub"><span class="cp-brand">${esc(b?.name || '')}</span>${cpTag(cpKind(t))}${done ? '' : `<span class="cp-tag grey">${t.client_asked_at ? 'Sent ' + agoText(t.client_asked_at) : 'Not sent yet'}</span>`}</span></div>
    <div class="cp-dates"><div><i>Sends</i><b>${esc(schedSend(t) || 'No date')}</b></div></div>
    <span class="cp-chip ${chip[0]}">${esc(chip[1])}</span>
    <div class="cp-acts">${done ? '' : `${msg ? `<button class="btn small primary" data-cp="msg" data-id="${t.id}" title="Copy the message to send the client">${t.client_asked_at ? 'Copy reminder' : 'Copy message'}</button>` : ''}${clientLink(t)}<button class="btn small ghost" data-act="setStatus" data-id="${t.id}" data-status="upload_to_klaviyo" title="Moves it to Upload to Klaviyo">Client approved</button>`}</div>
  </div>`;
}
function scRow(t, done) {
  const b = brandOf(t.brand_id); const u = schedUrgency(t); const kl = safeUrl(t.klaviyo_url);
  const chip = done ? ['ok', 'Scheduled'] : [u.cls === 'late' ? (u.label === 'Overdue' ? 'late' : 'today') : u.cls === 'soon' ? 'soon' : '', u.label];
  return `<div class="cprow ${done ? 'isdone' : ''}" data-cp-open="${t.id}">
    <div class="cp-logo">${brandLogo(b, 40)}</div>
    <div class="cp-main"><b class="cp-name">${esc(cleanTitle(t))}</b><span class="cp-sub"><span class="cp-brand">${esc(b?.name || '')}</span>${cpTag(cpKind(t))}</span></div>
    <div class="cp-dates"><div><i>Sends</i><b>${esc(schedSend(t) || 'No date')}</b></div></div>
    <span class="cp-chip ${chip[0]}">${esc(chip[1])}</span>
    <div class="cp-acts">${kl ? `<a class="btn small primary" href="${esc(kl)}" target="_blank" rel="noopener">Klaviyo ↗</a>` : ''}${done ? '' : `<button class="btn small ${kl ? 'ghost' : 'primary'}" data-act="markScheduled" data-id="${t.id}" title="You scheduled it in Klaviyo. Moves it to Complete.">Mark scheduled</button>`}</div>
  </div>`;
}
function rvRow(t, done) {
  const b = brandOf(t.brand_id); const u = schedUrgency(t); const next = nextStatus(t);
  const chip = done ? ['ok', 'Approved'] : [u.cls === 'late' ? (u.label === 'Overdue' ? 'late' : 'today') : u.cls === 'soon' ? 'soon' : '', u.label];
  return `<div class="cprow ${done ? 'isdone' : ''}" data-cp-open="${t.id}">
    <div class="cp-logo">${brandLogo(b, 40)}</div>
    <div class="cp-main"><b class="cp-name">${esc(cleanTitle(t))}</b><span class="cp-sub"><span class="cp-brand">${esc(b?.name || '')}</span>${cpTag(cpKind(t))}</span></div>
    <div class="cp-dates"><div><i>Sends</i><b>${esc(schedSend(t) || 'No date')}</b></div></div>
    <span class="cp-chip ${chip[0]}">${esc(chip[1])}</span>
    <div class="cp-acts">${done ? '' : `${next ? `<button class="btn small primary" data-act="setStatus" data-id="${t.id}" data-status="${esc(next)}" title="Moves it to ${esc(statusOf(next).label)}">Approve</button>` : ''}${clientLink(t)}<button class="btn small ghost" data-act="needsChanges" data-id="${t.id}" title="Sends it back to the designer">Needs changes</button>`}</div>
  </div>`;
}
function upRow(t, done) {
  const b = brandOf(t.brand_id); const u = schedUrgency(t); const next = nextStatus(t); const pf = platformOf(b);
  const chip = done ? ['ok', 'Uploaded'] : [u.cls === 'late' ? (u.label === 'Overdue' ? 'late' : 'today') : u.cls === 'soon' ? 'soon' : '', u.label];
  const fig = typeOf(t.type).needs_design ? safeUrl(t.figma_url) : ''; const doc = safeUrl(t.copy_doc_url); const acc = safeUrl(done ? t.klaviyo_url : b?.klaviyo_url);
  return `<div class="cprow ${done ? 'isdone' : ''}" data-cp-open="${t.id}">
    <div class="cp-logo">${brandLogo(b, 40)}</div>
    <div class="cp-main"><b class="cp-name">${esc(cleanTitle(t))}</b><span class="cp-sub"><span class="cp-brand">${esc(b?.name || '')}</span>${cpTag(cpKind(t))}<span class="cp-tag grey">${pf}</span></span></div>
    <div class="cp-dates"><div><i>Sends</i><b>${esc(schedSend(t) || 'No date')}</b></div></div>
    <span class="cp-chip ${chip[0]}">${esc(chip[1])}</span>
    <div class="cp-acts">${done ? '' : `${next ? `<button class="btn small primary" data-act="setStatus" data-id="${t.id}" data-status="${esc(next)}" title="You uploaded it. Moves it to ${esc(statusOf(next).label)}">Mark uploaded</button>` : ''}`}${fig ? `<a class="btn small" href="${esc(fig)}" target="_blank" rel="noopener">Figma ↗</a>` : ''}${doc ? `<a class="btn small ${fig ? 'ghost' : ''}" href="${esc(doc)}" target="_blank" rel="noopener">Copy doc ↗</a>` : ''}${acc ? `<a class="btn small ghost" href="${esc(acc)}" target="_blank" rel="noopener">${pf} ↗</a>` : ''}</div>
  </div>`;
}
function copyPage(mode) {
  const work = mode === 'work', client = mode === 'client', review = mode === 'review', upload = mode === 'upload', sched = mode === 'sched' || client || review || upload;
  const grpName = review || upload ? (S.reviewGroup || '') : ''; const inGrp = (t) => !grpName || (brandOf(t.brand_id)?.brand_group === 'ltv' ? 'ltv' : 'main') === grpName;
  const doneKey = upload ? 'm5' : review ? 'm4' : client ? 'm3' : 'm2';
  const c = cpS(); const t0 = dayStart(new Date()); const wk = addDays(t0, 7);
  const cq = (c.q || '').trim().toLowerCase(); const bf = (t) => inGrp(t) && (!c.brands.size || c.brands.has(t.brand_id)) && (!c.type || cpKind(t) === c.type) && (!cq || (t.title + ' ' + (brandOf(t.brand_id)?.name || '')).toLowerCase().includes(cq));
  const cmp = (a, b) => ((dueDate(a)?.getTime() ?? 9e15) - (dueDate(b)?.getTime() ?? 9e15)) || ((sendDate(a)?.getTime() ?? 9e15) - (sendDate(b)?.getTime() ?? 9e15)) || ((a.category === 'flow') - (b.category === 'flow'));
  const open = (work ? wkOpen() : upload ? toUpload() : review ? toReview() : client ? withClient() : sched ? toSchedule() : cpAll()).filter(bf).sort(sched ? (a, b) => (sendDate(a)?.getTime() ?? 9e15) - (sendDate(b)?.getTime() ?? 9e15) : cmp);
  const day = (t) => (sched ? (sendDate(t) ? dayStart(sendDate(t)) : null) : dueDate(t));
  const g = { overdue: open.filter((t) => day(t) && day(t) < t0), today: open.filter((t) => day(t) && +day(t) === +t0), week: open.filter((t) => day(t) && day(t) > t0 && day(t) <= wk) };
  g.later = open.filter((t) => !day(t) || day(t) > wk);
  const doneL = (work ? [...S.tasks.values()].filter((t) => wkMine(t) && S.wkAct?.m.has(t.id) && wkPast(t, 'design_needed'))
    : sched ? [...S.tasks.values()].filter((t) => !t.archived && S.wkAct?.[doneKey]?.has(t.id) && wkPast(t, upload ? UPLOAD : review ? gateKey(t) : client ? CLIENT : READY))
    : [...S.tasks.values()].filter((t) => t.status !== COPY && !t.archived && t.copy_approved_at && new Date(t.copy_approved_at) >= wkStart() && cpMain(t))).filter(bf)
    .sort((a, b) => sched ? new Date(S.wkAct?.[doneKey].get(b.id)) - new Date(S.wkAct?.[doneKey].get(a.id)) : work ? new Date(S.wkAct?.m.get(b.id)) - new Date(S.wkAct?.m.get(a.id)) : new Date(b.copy_approved_at) - new Date(a.copy_approved_at));
  const mineIds = (work || sched) ? new Set([...open, ...doneL].map((t) => t.brand_id)) : null;
  const brands = S.brands.filter((b) => !b.archived && ((work || sched) ? mineIds.has(b.id) || c.brands.has(b.id) : (b.brand_group || 'main') === 'main')).sort((a, b) => a.name.localeCompare(b.name));
  const sel = [...c.brands].map((id) => brandOf(id)).filter(Boolean);
  const trig = !sel.length ? '<span class="cp-all">All brands</span>' : `<span class="cp-stack">${sel.slice(0, 3).map((b) => brandLogo(b, 22)).join('')}</span><span>${sel.length === 1 ? esc(sel[0].name) : sel.length + ' brands'}</span>`;
  const stat = (n, l, cls, k) => `<button class="cp-stat ${cls}" data-cp="jump" data-k="${k}"><b>${n}</b><span>${l}</span></button>`;
  const grp = (k, title, list, cls, isDone) => { const o = c.open.has(k); return `<section class="cpgrp ${cls}" id="cpg-${k}"><button class="cp-ghead" data-cp="grp" data-k="${k}"><span class="cp-dot"></span><span class="chev ${o ? '' : 'shut'}">▾</span>${title}<em>${list.length}</em></button>${o ? (list.length ? list.map((t) => (upload ? upRow : review ? rvRow : client ? clRow : sched ? scRow : work ? wkRow : cpRow)(t, isDone)).join('') : '<div class="cp-none">Nothing here.</div>') : ''}</section>`; };
  const typeChip = (k, label, col) => `<button class="cp-fchip ${c.type === k ? 'on' : ''}" style="--c:${col}" data-cp="type" data-v="${k}">${label}</button>`;
  return `<div class="cpwrap">
    <div class="cp-bar"><div class="cpick"><button class="cp-trig ${sel.length ? 'set' : ''}" data-cp="pick">${trig}<span class="caret">▾</span></button>
      ${c.pick ? `<div class="cp-pop"><input class="input" placeholder="Search brands" data-cp-q data-keep="cpbrand" value="${esc(c.bq || '')}"><label class="cp-opt"><input type="checkbox" data-cp-brand="" ${!c.brands.size ? 'checked' : ''}><span class="cp-all-ic">All</span> All brands</label>
        ${brands.map((b) => `<label class="cp-opt" data-nm="${esc(b.name.toLowerCase())}" ${c.bq && !b.name.toLowerCase().includes(c.bq.trim().toLowerCase()) ? 'style="display:none"' : ''}><input type="checkbox" data-cp-brand="${b.id}" ${c.brands.has(b.id) ? 'checked' : ''}>${brandLogo(b, 24)} ${esc(b.name)}</label>`).join('')}</div>` : ''}</div>
      <div class="cp-filters">${typeChip('', 'All types', '#71717a')}${typeChip('campaign', 'Campaign', CP_TYPES.campaign[1])}${typeChip('flow', 'Flow', CP_TYPES.flow[1])}${typeChip('plain', 'Plain text', CP_TYPES.plain[1])}</div>
      <label class="search cp-search">${ICON.search}<input placeholder="Search" data-cp-find data-keep="cpfind" aria-label="Search this page" value="${esc(c.q || '')}"></label></div>
    <div class="cp-stats">${stat(g.overdue.length, sched ? 'Past send date' : 'Overdue', 'red', 'overdue')}${stat(g.today.length, sched ? 'Sends today' : 'Due today', 'amber', 'today')}${stat(g.week.length, 'Next 7 days', 'blue', 'week')}${stat(doneL.length, 'Done this week', 'ok', 'done')}</div>
    ${grp('overdue', sched ? 'Past send date' : 'Overdue', g.overdue, 'red')}${grp('today', sched ? 'Sends today' : 'Due today', g.today, 'amber')}${grp('week', 'Next 7 days', g.week, 'blue')}${grp('later', 'Later', g.later, 'grey')}${grp('done', upload ? 'Done · uploaded this week' : review ? 'Done · approved this week' : client ? 'Done · client approved this week' : sched ? 'Done · scheduled this week' : work ? 'Done this week · starts again every Monday' : 'Done · copy approved this week', doneL, 'ok', true)}
  </div>`;
}
document.addEventListener('change', (e) => {
  const t = e.target; if (!['copy', 'work', 'sched', 'client', 'review', 'upload'].includes(S.route.page)) return; const c = cpS();
  if (t.matches?.('[data-cp-brand]')) { const id = t.dataset.cpBrand; if (!id) c.brands.clear(); else if (t.checked) c.brands.add(id); else c.brands.delete(id); render(); }
});
document.addEventListener('input', (e) => { const t = e.target; if (t.matches?.('[data-cp-find]')) { cpS().q = t.value; scheduleRender(); return; } if (t.matches?.('[data-cp-q]')) { cpS().bq = t.value; const q = t.value.trim().toLowerCase(); document.querySelectorAll('.cp-opt[data-nm]').forEach((l) => { l.style.display = !q || l.dataset.nm.includes(q) ? '' : 'none'; }); } });
document.addEventListener('click', async (e) => {
  if (!['copy', 'work', 'sched', 'client', 'review', 'upload'].includes(S.route.page)) return; const c = cpS();
  const el = e.target.closest('[data-cp]');
  if (!el) {
    if (c.pick && !e.target.closest('.cpick')) { c.pick = false; render(); return; }
    const row = e.target.closest('[data-cp-open]'); if (row && !e.target.closest('a,button,input,label')) openTask(row.dataset.cpOpen);
    return;
  }
  const a = el.dataset.cp;
  if (a === 'pick') { c.pick = !c.pick; c.bq = ''; render(); }
  else if (a === 'msg') { const t = getTask(el.dataset.id); const m = t && (t.client_asked_at ? clRemind(t) : clMsg(t)); if (m) await clientSent(t.id, m); }
  else if (a === 'link') { const u = location.origin + location.pathname + '#/work'; await copyText(u, 'Link copied. It opens the designer\'s own dashboard after sign-in.'); }
  else if (a === 'type') { c.type = el.dataset.v; render(); }
  else if (a === 'jump') { const k = el.dataset.k; c.open.add(k); render(); document.getElementById('cpg-' + k)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else if (a === 'grp') { const k = el.dataset.k; if (c.open.has(k)) c.open.delete(k); else c.open.add(k); render(); }
  else if (a === 'cmd') { try { await navigator.clipboard.writeText(el.dataset.cmd); toast('Copied: ' + el.dataset.cmd); } catch { toast('Could not copy', { error: true }); } }
});

// ---- dashboard
function dashboardPage() {
  const g = S.dashGroup;
  const inGroup = (t) => !g || brandOf(t.brand_id)?.brand_group === g;
  const all = [...S.tasks.values()].filter((t) => t.status !== COPY && inGroup(t) && !brandOf(t.brand_id)?.archived);
  const open = all.filter((t) => !isDone(t));
  const today0 = dayStart(new Date()); const week = addDays(today0, 7);
  const late = open.filter(isLate);
  const thisWeek = open.filter((t) => { const d = sendDate(t); return d && d >= today0 && d < week; });
  if (!S.doneStats || Date.now() - S.doneStats.at > 120000) loadDoneStats();
  const doneRows = (S.doneStats?.rows || []).filter((t) => !g || brandOf(t.brand_id)?.brand_group === g);
  const unassigned = open.filter((t) => !t.assignees.length);

  const tile = (label, value, note, href, warn) => `<a class="tile" ${href ? `href="${href}"` : ''}><span class="tile-k">${label}</span><span class="tile-v ${warn && value ? 'late' : ''}">${value}</span><span class="tile-n">${note}</span></a>`;
  const bars = (rows, max, opts = {}) => rows.length ? `<div class="hbars">${rows.map((r) => `
    <a class="hbar" ${r.href ? `href="${r.href}"` : ''} title="${esc(r.label)}: ${r.value}${r.late ? `, ${r.late} overdue` : ''}">
      <span class="hbar-l">${r.icon || ''}<span class="hbar-name">${esc(r.label)}</span></span>
      <span class="hbar-track"><span class="hbar-fill" style="width:${max && r.value ? Math.max(2, (r.value / max) * 100) : 0}%;${r.color ? `background:${esc(r.color)}` : ''}"></span>${r.late ? `<span class="hbar-late" style="width:${(r.late / max) * 100}%"></span>` : ''}</span>
      <span class="hbar-v">${r.value}${r.late ? ` <span class="late">· ${r.late} late</span>` : ''}</span>
    </a>`).join('')}</div>` : '<div class="muted-note">Nothing here.</div>';

  // pipeline by status
  const flow = [...S.statuses].sort((a, b) => a.position - b.position).filter((s) => !s.is_done && (!s.brand_group || !g || s.brand_group === g));
  const statusRows = flow.filter((s) => s.key !== COPY).map((s) => ({ label: s.label, value: open.filter((t) => t.status === s.key).length, color: s.color, href: `#/all/s-${s.key}`, icon: `<span class="dot" style="--c:${esc(s.color)}"></span>` }));
  const sMax = Math.max(1, ...statusRows.map((r) => r.value));

  // workload by person
  const people = S.profiles.filter((p) => p.active);
  const personRows = people.map((p) => {
    const mine = open.filter((t) => t.assignees.includes(p.id));
    return { label: p.name, value: mine.length, late: mine.filter(isLate).length, href: `#/all/p-${p.id}`, icon: `<span class="av">${esc(initials(p.name))}</span>` };
  }).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  personRows.push({ label: 'Unassigned', value: unassigned.length, late: unassigned.filter(isLate).length, href: '#/all/p-none', icon: '<span class="av">–</span>' });
  const pMax = Math.max(1, ...personRows.map((r) => r.value));

  // by brand
  const brandRows = S.brands.filter((b) => !b.archived && (!g || b.brand_group === g)).map((b) => {
    const mine = open.filter((t) => t.brand_id === b.id);
    return { label: b.name, value: mine.length, late: mine.filter(isLate).length, icon: brandLogo(b, 18), href: `#/brand/${b.id}` };
  }).filter((r) => r.value).sort((a, b) => b.value - a.value);
  const bMax = Math.max(1, ...brandRows.map((r) => r.value));

  // finished per week, last 6 weeks
  const weekStart = (d) => { const x = dayStart(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
  const w0 = weekStart(new Date());
  const weeks = [...Array(6)].map((_, i) => { const s = addDays(w0, -7 * (5 - i)); return { s, e: addDays(s, 7), n: 0 }; });
  for (const t of doneRows) { const d = new Date(t.completed_at); const w = weeks.find((x) => d >= x.s && d < x.e); if (w) w.n++; }
  const wMax = Math.max(1, ...weeks.map((w) => w.n));
  const columns = `<div class="vbars">${weeks.map((w, i) => `<div class="vbar" title="Week of ${esc(fmtDay(w.s))}: ${w.n} completed">
      <span class="vbar-v">${w.n || ''}</span><span class="vbar-fill" style="height:${(w.n / wMax) * 100}%"></span>
      <span class="vbar-l">${i === 5 ? 'This week' : esc(w.s.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</span></div>`).join('')}</div>`;

  return `<div class="dash">
    <div class="tiles">
      ${tile('Open tasks', open.length, 'not complete yet', '#/all')}
      ${tile('Overdue', late.length, 'past the due or send date', '#/today/overdue', true)}
      ${tile('Sending in 7 days', thisWeek.length, 'from today', '#/all/week')}
      ${tile('Waiting on you', myQueue().flatMap((q) => q.list).filter(inGroup).length, 'emails, grouped in My tasks', '#/mine')}
    </div>
    <div class="panels">
      <section class="panel"><h3>Where work is</h3><p class="panel-sub">Open tasks by status</p>${bars(statusRows, sMax)}</section>
      <section class="panel"><h3>Finished per week</h3><p class="panel-sub">Tasks moved to Complete</p>${columns}</section>
      <section class="panel"><h3>Workload</h3><p class="panel-sub">Open tasks per person · <span class="key-late"></span> overdue part</p>${bars(personRows, pMax)}</section>
      <section class="panel"><h3>Brands</h3><p class="panel-sub">Open tasks per brand · <span class="key-late"></span> overdue part</p>${bars(brandRows, bMax)}</section>
    </div>
  </div>`;
}

let doneStatsLoading = false;
async function loadDoneStats() {
  if (doneStatsLoading) return; doneStatsLoading = true;
  try {
    const since = addDays(dayStart(new Date()), -49).toISOString();
    const done = [...doneKeys()];
    const rows = await fetchAll(() => sb.from('tasks').select('id,brand_id,completed_at').in('status', done).gte('completed_at', since).order('id'));
    S.doneStats = { at: Date.now(), rows };
    if (S.route.page === 'dashboard') render();
  } catch (e) { toast(errMsg(e), { error: true }); }
  finally { doneStatsLoading = false; }
}

// ---- tools (Brands & links page, admin)
function toolsBlock() {
  return `<div class="section-title" style="margin-top:44px">Tools <button class="btn small ghost" data-act="newTool">Add tool</button></div>
    <p class="note" style="margin-top:-4px">Everyone sees these under Tools. Ones marked admins only show under Only you.</p>
    <table class="table">${S.tools.map((t) => `<tr><td>${esc(t.name)}${t.admin_only ? ' <span class="badge">admins only</span>' : ''}</td><td style="color:var(--muted)">${esc(t.description || '')}</td>
      <td><a class="u" href="${esc(safeUrl(t.url))}" target="_blank" rel="noopener">open ↗</a></td>
      <td style="text-align:right"><button class="btn small ghost" data-act="editTool" data-id="${t.id}">Edit</button></td></tr>`).join('') || '<tr><td style="color:var(--muted)">No tools yet.</td></tr>'}</table>`;
}
function toolModal(id) {
  const t = id ? S.tools.find((x) => x.id === id) : {};
  modal(`<h3>${id ? 'Edit tool' : 'Add tool'}</h3>
    <label class="field"><span>Name</span><input class="input" name="name" required value="${esc(t.name || '')}"></label>
    <label class="field"><span>Link</span><input class="input" name="url" required value="${esc(t.url || '')}" placeholder="https://…"></label>
    <label class="field"><span>What it is for (optional)</span><input class="input" name="description" value="${esc(t.description || '')}"></label>
    <label style="display:flex;gap:8px;align-items:center;margin-bottom:12px"><input type="checkbox" name="admin_only" ${t.admin_only ? 'checked' : ''}> Only admins can see it</label>
    ${id ? `<label style="display:flex;gap:8px;align-items:center;margin-bottom:8px"><input type="checkbox" name="remove"> Remove this tool</label>` : ''}`,
  async (fd) => {
    if (id && fd.get('remove') === 'on') { const { error } = await sb.from('tools').delete().eq('id', id); if (error) throw error; }
    else {
      const row = { name: String(fd.get('name') || '').trim(), url: String(fd.get('url') || '').trim(), description: String(fd.get('description') || '').trim() || null, admin_only: fd.get('admin_only') === 'on' };
      if (!row.name || !safeUrl(row.url)) return 'Add a name and a link starting with https://';
      const { error } = id ? await sb.from('tools').update(row).eq('id', id) : await sb.from('tools').insert({ ...row, position: S.tools.length + 1 });
      if (error) throw error;
    }
    await loadTools(); render();
  });
}
async function loadTools() {
  const { data, error } = await sb.from('tools').select('*').order('position').order('name');
  if (!error) S.tools = data || [];
}

// ---- brand options
function brandMenu(btn, id) {
  document.querySelector('.popover')?.remove();
  const b = brandOf(id); if (!b) return;
  const box = document.createElement('div'); box.className = 'popover';
  box.innerHTML = `<button data-act="editBrand" data-id="${id}">Edit name, group &amp; links</button>
    <button data-act="${b.archived ? 'unarchiveBrand' : 'archiveBrand'}" data-id="${id}">${b.archived ? 'Unarchive brand' : 'Archive brand'}<span class="hint">hides it</span></button>
    <button data-act="deleteBrand" data-id="${id}" style="color:var(--danger)">Delete brand…</button>`;
  document.body.appendChild(box);
  const r = btn.getBoundingClientRect();
  box.style.left = Math.min(r.left, innerWidth - 240) + 'px';
  box.style.top = (r.bottom + 6 + 130 > innerHeight ? r.top - 130 : r.bottom + 6) + 'px';
}
async function reloadBrands() {
  const { data, error } = await sb.from('brands').select('*').order('position').order('name');
  if (error) throw error; S.brands = data; render();
}
async function setBrandArchived(id, archived) {
  const b = brandOf(id);
  const { error } = await sb.from('brands').update({ archived }).eq('id', id);
  if (error) throw error;
  await reloadBrands();
  if (archived && S.route.page === 'brand' && S.route.id === id) go('#/all');
  toast(archived ? `${b.name} archived. Find it under Brands, links & tools.` : `${b.name} is back in the sidebar`, archived ? { undo: () => setBrandArchived(id, false) } : {});
}
async function deleteBrand(id) {
  const b = brandOf(id); if (!b) return;
  const { count, error: ce } = await sb.from('tasks').select('id', { count: 'exact', head: true }).eq('brand_id', id);
  if (ce) throw ce;
  const msg = count
    ? `Delete ${b.name} and all ${count} of its tasks for good? This cannot be undone.\n\nTo just hide the brand, press Cancel and use Archive instead.`
    : `Delete ${b.name}? It has no tasks. This cannot be undone.`;
  if (!confirm(msg)) return;
  if (count) { const { error } = await sb.from('tasks').delete().eq('brand_id', id); if (error) throw error; }
  const { error } = await sb.from('brands').delete().eq('id', id);
  if (error) throw error;
  for (const [tid, t] of S.tasks) if (t.brand_id === id) S.tasks.delete(tid);
  for (const [tid, t] of S.archived) if (t.brand_id === id) S.archived.delete(tid);
  if (S.route.page === 'brand' && S.route.id === id) go('#/all');
  await reloadBrands(); toast(`${b.name} deleted`);
}

// ---- invite text
function inviteText(p) {
  const url = location.origin + location.pathname;
  return `Hi ${p.name.split(' ')[0]}, we now manage all brand tasks in Alif PM.\n\n1. Open ${url}\n2. Sign in with ${p.email} and the temporary password I send you separately.\n3. Click your name (bottom left) and set your own password.\n4. Add it as an app. Computer (Chrome): menu > Cast, save and share > Install page as app. iPhone: Share > Add to Home Screen. Android: menu > Add to Home screen.\n\nYou will land on "My tasks". Move a task's status as soon as your part is done.`;
}

// ---- quick finder (Cmd/Ctrl + K): pages, brands and tasks, including old and archived ones
function finder() {
  closeSide();
  const el = document.getElementById('modal');
  el.innerHTML = `<div class="modal-bg" data-act="closeModal"><div class="modal finder"><input class="input" id="fq" placeholder="Search tasks, brands and pages…" autocomplete="off"><div id="fres" class="fres"></div></div></div>`;
  const bg = el.querySelector('.modal-bg'); bg.addEventListener('mousedown', (ev) => { S.downOnBackdrop = ev.target === ev.currentTarget; });
  const q = document.getElementById('fq'); q.focus();
  const admin = isAdmin();
  const pages = (admin ? [['Due soon', '#/today', NAV_IC.soon]] : []).concat([['My tasks', '#/mine', NAV_IC.mine], ['All tasks', '#/all', NAV_IC.all]]).concat(dcShown() ? [['Check design', '#/check', NAV_IC.check]] : [])
    .concat(admin ? [['Emails to review', '#/review', NAV_IC.check], ['Copy needed', '#/copy', NAV_IC.all], ['Client review', '#/client', NAV_IC.soon], ['Emails to upload', '#/upload', NAV_IC.upload], ['Emails to schedule', '#/sched', NAV_IC.soon], ['Dashboard', '#/dashboard', NAV_IC.dashboard], ['Performance', '#/performance', NAV_IC.dashboard], ['Brands, links & tools', '#/brands', NAV_IC.brands], ['Team', '#/team', NAV_IC.team]]
      .concat(S.profiles.filter((p) => p.active && p.role !== 'admin').map((p) => [p.name + "'s dashboard", '#/work/' + p.id, NAV_IC.mine])) : [['My dashboard', '#/work', NAV_IC.dashboard]])
    .concat(S.mine ? [['Personal Tasks', '#/personal', NAV_IC.lock], ['Agency toolkit', '#/personal/toolkit', NAV_IC.tool]] : []);
  let old = []; let oldFor = ''; let timer = null;
  const words = () => q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (text, w) => w.every((x) => text.includes(x));
  const row = (t) => ({ href: `#/all/t/${t.id}`, html: `${dot(t, false)}<span class="ft">${esc(t.title)}</span><span class="hint">${esc(brandOf(t.brand_id)?.name || '')}${t.archived ? ' · archived' : ''}</span>` });
  const draw = () => {
    const w = words(); const s = w.join(' ');
    const heads = []; const add = (label, items) => { if (items.length) heads.push(`<div class="fhead">${label}</div>` + items.map((x) => `<a href="${x.href}">${x.html}</a>`).join('')); };
    const known = w.length ? [...S.tasks.values()].filter((t) => hit((t.title + ' ' + (brandOf(t.brand_id)?.name || '')).toLowerCase(), w)).sort((a, b) => isDone(a) - isDone(b) || String(a.send_at || '9999').localeCompare(String(b.send_at || '9999'))) : [];
    add('Pages', pages.filter(([l]) => !w.length || hit(l.toLowerCase(), w)).slice(0, w.length ? 4 : 6).map(([l, href, ic]) => ({ href, html: `${ic}<span class="ft">${esc(l)}</span>` })));
    add('Brands', S.brands.filter((b) => !b.archived && (!w.length || hit(b.name.toLowerCase(), w))).slice(0, w.length ? 5 : 6).map((b) => ({ href: `#/brand/${b.id}`, html: `${brandLogo(b, 20)}<span class="ft">${esc(b.name)}</span>` })));
    add('Tasks', known.slice(0, 12).map(row));
    if (s && oldFor === s) add('Older and archived', old.filter((t) => !S.tasks.has(t.id)).slice(0, 8).map(row));
    if (S.mine && w.length) add('Personal Tasks', S.mineList.filter((t) => !t.archived && hit(t.title.toLowerCase(), w)).slice(0, 5).map((t) => ({ href: '#/personal/t/' + t.id, html: `${NAV_IC.lock}<span class="ft">${esc(t.title)}</span>` })));
    const box = document.getElementById('fres'); if (!box) return;
    box.innerHTML = heads.join('') || '<div class="muted-note">No matches</div>'; box.querySelector('a')?.classList.add('on');
  };
  const lookBack = async () => {   // tasks finished long ago are not kept in memory, so ask the database
    const w = words(); const s = w.join(' '); if (s.length < 3) return;
    let k = sb.from('tasks').select('id,title,brand_id,status,type,category,assignees,archived,send_at').order('send_at', { ascending: false, nullsFirst: false }).limit(20);
    for (const x of w) k = k.ilike('title', '%' + x.replace(/[\\%_]/g, '\\$&') + '%');
    const { data } = await k; if (words().join(' ') !== s) return;
    old = (data || []).filter(mineOnly); oldFor = s; draw();
  };
  q.addEventListener('input', () => { draw(); clearTimeout(timer); timer = setTimeout(lookBack, 250); });
  q.addEventListener('keydown', (e) => {
    const links = [...document.querySelectorAll('#fres a')]; const i = links.findIndex((a) => a.classList.contains('on'));
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && links.length) { e.preventDefault(); const n = (i + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length; links.forEach((a, k) => a.classList.toggle('on', k === n)); links[n].scrollIntoView({ block: 'nearest' }); }
    if (e.key === 'Enter' && links[i]) { e.preventDefault(); location.hash = links[i].getAttribute('href'); closeModal(); }
  });
  document.getElementById('fres').addEventListener('click', () => setTimeout(closeModal, 0));
  draw();
}

// ---- drag and drop (pointer based: works with mouse, trackpad and touch)
let drag = null;
// where would the card land? a calendar day, a status header/column, or above/below another task
function dropSpotAt(x, y, d) {
  const el = document.elementFromPoint(x, y); if (!el) return null;
  const day = el.closest('[data-drop-date]');
  if (day) return { date: day.dataset.dropDate, mark: day, cls: 'drop' };
  const box = el.closest('.col, .group'); if (!box || d.card.classList.contains('cchip')) return null;
  const origin = d.card.closest('.col, .group');
  const head = box.querySelector(':scope > [data-drop-status]');
  const status = box.dataset.col || head?.dataset.dropStatus || null;
  if (!status && box !== origin) {   // grouped by date: dropping on another day moves the send date
    const mark = box.querySelector(':scope > .group-head'); const key = new Date(mark?.dataset.toggle || '');
    return isNaN(key) ? null : { date: ymd(key), mark, cls: 'drop' };
  }
  let row = el.closest('.row[data-drag], .card[data-drag]');
  let before = false;
  if (row) { const r = row.getBoundingClientRect(); before = y < r.top + r.height / 2; }
  else if (box.dataset.col) {   // empty part of a column: slot in by height
    const cards = [...box.querySelectorAll('.card[data-drag]')];
    row = cards.find((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
    before = !!row; if (!row) row = cards[cards.length - 1];
  }
  if (row === d.card) return null;
  if (row) return { status, box, row, before, mark: row, cls: before ? 'ins-before' : 'ins-after' };
  return status && box !== origin ? { status, box, mark: box.dataset.col ? box : head, cls: 'drop' } : null;
}
function markSpot(d, spot) {
  d.spot?.mark.classList.remove('drop', 'ins-before', 'ins-after');
  d.spot?.box?.classList.remove('drop');
  d.spot = spot;
  if (!spot) return;
  spot.mark.classList.add(spot.cls);
  if (spot.box?.dataset.col && spot.box !== d.card.closest('.col')) spot.box.classList.add('drop');
}
// move something on a board and let the other cards slide into their new places
function slide(change) {
  const cards = [...document.querySelectorAll('.board .card:not(.slot)')];
  const was = new Map(cards.map((c) => [c, c.getBoundingClientRect()]));
  change();
  for (const c of cards) {
    const a = was.get(c); const b = c.getBoundingClientRect(); const dx = a.left - b.left; const dy = a.top - b.top;
    if (dx || dy) c.animate?.([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 160, easing: 'cubic-bezier(.2,.7,.2,1)' });
  }
}
// board cards: the card itself becomes the empty slot and travels to wherever it would be dropped
function moveSlot(d, x, y) {
  const col = document.elementFromPoint(x, y)?.closest('.board .col'); if (!col) return;
  const body = col.querySelector('.col-body');
  const cards = [...body.querySelectorAll(':scope > .card[data-drag]')].filter((c) => c !== d.card);
  const next = cards.find((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
  if (next?.getAnimations?.().length) return;   // still sliding: wait, so it never flickers back and forth
  const before = next || body.querySelector(':scope > .add-row');
  document.querySelectorAll('.col.over').forEach((c) => { if (c !== col) c.classList.remove('over'); });
  col.classList.add('over');
  if (d.card.parentElement === body && d.card.nextElementSibling === before) return;
  slide(() => body.insertBefore(d.card, before));
}
function hoverDrag(d, x, y) {
  if (d.slot) moveSlot(d, x, y); else markSpot(d, dropSpotAt(x, y, d));
}
// scroll the page while a card is held near its edge
function autoScroll() {
  if (!drag?.ghost) return;
  const c = document.querySelector('.content');
  if (c) {
    const r = c.getBoundingClientRect(); const edge = 60;
    const dy = drag.py < r.top + edge ? -12 : drag.py > r.bottom - edge ? 12 : 0;
    const dx = drag.px < r.left + edge ? -12 : drag.px > r.right - edge ? 12 : 0;
    if (dx || dy) { c.scrollBy(dx, dy); hoverDrag(drag, drag.px, drag.py); }
  }
  const body = document.elementFromPoint(drag.px, drag.py)?.closest('.col')?.querySelector('.col-body');
  if (body) {
    const r = body.getBoundingClientRect();
    const dy = drag.py < r.top + 44 ? -10 : drag.py > r.bottom - 44 ? 10 : 0;
    if (dy) { body.scrollTop += dy; hoverDrag(drag, drag.px, drag.py); }
  }
  requestAnimationFrame(autoScroll);
}
function startGhost(d) {
  const r = d.card.getBoundingClientRect();
  d.ghost = d.card.cloneNode(true);
  d.ghost.className += ' drag-ghost';
  d.ghost.style.width = r.width + 'px'; d.ghost.style.height = r.height + 'px';
  d.dx = d.x - r.left; d.dy = d.y - r.top;
  document.body.appendChild(d.ghost);
  d.slot = d.card.matches('.board .card');
  if (d.slot) d.origin = { body: d.card.parentElement, next: d.card.nextElementSibling };
  d.card.classList.add(d.slot ? 'slot' : 'dragging');
  document.body.classList.add('is-dragging');
  d.ghost.style.transform = `translate(${d.x - d.dx}px, ${d.y - d.dy}px) rotate(2.5deg)`;
  d.px = d.x; d.py = d.y;
  requestAnimationFrame(autoScroll);
}
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const card = e.target.closest('[data-drag]');
  if (!card || e.target.closest('button, a, input, select, textarea')) return;
  drag = { id: card.dataset.drag, card, x: e.clientX, y: e.clientY, ghost: null, spot: null, touch: e.pointerType === 'touch' };
  if (drag.touch) {   // phones: hold for a moment to pick a card up, so normal swipes still scroll
    const d = drag;
    d.timer = setTimeout(() => { if (drag === d && !d.ghost) { startGhost(d); navigator.vibrate?.(15); } }, 380);
  }
});
document.addEventListener('touchmove', (e) => { if (drag?.ghost) e.preventDefault(); }, { passive: false });
document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (e.pointerType === 'mouse' && e.buttons === 0) { endDrag(e, true); return; }
  if (!drag.ghost) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    if (drag.touch) { clearTimeout(drag.timer); drag = null; return; }   // a swipe before the hold: let the page scroll
    startGhost(drag);
  }
  drag.ghost.style.transform = `translate(${e.clientX - drag.dx}px, ${e.clientY - drag.dy}px) rotate(2.5deg)`;
  drag.px = e.clientX; drag.py = e.clientY;
  hoverDrag(drag, e.clientX, e.clientY);
});
function endDrag(e, cancel) {
  if (!drag) return;
  const d = drag; drag = null; clearTimeout(d.timer);
  if (renderLater) { renderLater = false; scheduleRender(); }
  if (!d.ghost) return;               // it was a click, not a drag
  d.ghost.remove(); d.card.classList.remove('dragging', 'slot'); document.body.classList.remove('is-dragging');
  document.querySelectorAll('.col.over').forEach((c) => c.classList.remove('over'));
  if (d.slot) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 50); dropSlot(d, cancel); return; }
  const spot = cancel ? null : dropSpotAt(e.clientX, e.clientY, d);
  markSpot(d, null);
  suppressClick = true; setTimeout(() => { suppressClick = false; }, 50);
  if (!spot) return;
  if (spot.date) { moveToDate(d.id, spot.date); return; }
  if (!spot.row) { setStatus(d.id, spot.status); return; }
  const ids = [...spot.box.querySelectorAll('.row[data-drag], .card[data-drag]')].map((n) => n.dataset.drag).filter((x) => x !== d.id);
  const at = ids.indexOf(spot.row.dataset.drag); if (at < 0) return;
  ids.splice(spot.before ? at : at + 1, 0, d.id);
  placeTask(d.id, spot.status, ids);
}
// a board card was let go: save where its slot ended up
function dropSlot(d, cancel) {
  const body = d.card.parentElement; const col = body?.closest('.col');
  const moved = !cancel && col && (body !== d.origin.body || d.card.nextElementSibling !== d.origin.next);
  const ids = moved ? [...body.querySelectorAll(':scope > .card[data-drag]')].map((n) => n.dataset.drag) : [];
  document.getElementById('content')._html = null;   // cards were moved by hand, so draw the board afresh
  if (moved) placeTask(d.id, col.dataset.col, ids);
  scheduleRender();
}
let suppressClick = false;
document.addEventListener('pointerup', (e) => endDrag(e, false));
document.addEventListener('pointercancel', (e) => endDrag(e, true));
document.addEventListener('click', (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, true);


// ---- the ⋯ menu on a list or column
function listMenu(btn, key) {
  document.querySelector('.popover')?.remove();
  const ids = S.groupIds?.get(key) || [];
  const done = S.statuses.some((x) => x.key === key && x.is_done);
  const hasOrder = arranged(ids.map((id) => getTask(id)).filter(Boolean));
  const allSel = ids.length > 0 && ids.every((id) => S.sel.has(id));
  const box = document.createElement('div'); box.className = 'popover'; box.dataset.key = key;
  box.innerHTML = [
    ids.length ? `<button data-act="selectList" data-id="${esc(key)}">${allSel ? 'Unselect all' : 'Select all tasks'}</button>` : '',
    hasOrder ? `<button data-act="sortList" data-id="${esc(key)}">Sort by date</button>` : '',
    isAdmin() && S.f.status !== 'archived' && (ids.length || done) ? `<button data-act="archiveList" data-id="${esc(key)}">Archive all tasks in this list</button>` : '',
  ].join('') || '<div class="pop-note">Nothing to do in an empty list.</div>';
  document.body.appendChild(box);
  const r = btn.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(r.right - 240, innerWidth - 248)) + 'px';
  box.style.top = (r.bottom + 6 + box.offsetHeight > innerHeight ? r.top - box.offsetHeight - 6 : r.bottom + 6) + 'px';
}
async function archiveList(key) {
  const status = S.statuses.find((x) => x.key === key);
  // a finished list should include tasks completed long ago, not only the recent ones on screen
  if (status?.is_done && !S.olderDoneLoaded) { await loadOlderDone(); render(); }
  const ids = status && (S.view === 'board' || S.group === 'status') && S.route.page !== 'today'
    ? visibleTasks().filter((t) => t.status === key).map((t) => t.id)
    : (S.groupIds?.get(key) || []);
  if (!ids.length) { toast('This list is empty.'); return; }
  if (!confirm(`Archive all ${ids.length} task${ids.length > 1 ? 's' : ''} in this list? You can restore them from the Archived tab.`)) return;
  await archiveTasks(ids);
}

// ---- manual order
// which tasks need a new position so that `ids` is the order on screen; usually only the moved one
function planOrder(ids, id) {
  const val = (x) => getTask(x)?.sort_order ?? null;
  const i = ids.indexOf(id);
  const prev = i > 0 ? val(ids[i - 1]) : null; const next = i + 1 < ids.length ? val(ids[i + 1]) : null;
  if (i === 0) return new Map([[id, next !== null ? next - 1000 : 1000]]);
  if (prev !== null && next === null) return new Map([[id, prev + 1000]]);
  if (prev !== null && next - prev > 1e-6) return new Map([[id, (prev + next) / 2]]);
  // first time this group is arranged: number everything down to the moved task
  const plan = new Map();
  ids.forEach((x, k) => { if (k <= i || val(x) !== null) plan.set(x, (k + 1) * 1000); });
  return plan;
}
// show the new order at once, then save it; anything that fails goes back where it was
async function saveOrder(patches) {
  const list = [...patches].filter(([id]) => S.tasks.has(id));
  const old = new Map(list.map(([id, p]) => [id, Object.fromEntries(Object.keys(p).map((k) => [k, S.tasks.get(id)[k] ?? null]))]));
  for (const [id, p] of list) S.tasks.set(id, { ...S.tasks.get(id), ...p });
  S.saving++; setSaved(); render();
  let error = null;
  for (let k = 0; k < list.length; k += 8) {
    const part = list.slice(k, k + 8);
    const res = error ? part.map(() => ({ error })) : await Promise.all(part.map(([id, p]) => sb.from('tasks').update(p).eq('id', id).select().maybeSingle()));
    res.forEach((r, i) => {
      const id = part[i][0];
      if (r.error || !r.data) { error = r.error || { message: 'This task no longer exists.' }; const cur = S.tasks.get(id); if (cur) S.tasks.set(id, { ...cur, ...old.get(id) }); }
    });
  }
  S.saving--; S.saveError = error ? errMsg(error) : '';
  setSaved(); render();
  if (error) toast('Not saved: ' + S.saveError, { error: true });
  return !error;
}
async function placeTask(id, status, ids) {
  const t = getTask(id); if (!t) return;
  const moved = !!status && status !== t.status;
  const why = moved ? blockedMove(t, status) : ''; if (why) { toast(why, { error: true }); return; }
  const patches = new Map([...planOrder(ids, id)].filter(([x, v]) => getTask(x) && getTask(x).sort_order !== v).map(([x, v]) => [x, { sort_order: v }]));
  if (moved) patches.set(id, { ...patches.get(id), status });
  if (!patches.size) return;
  const undo = new Map([...patches].map(([x, p]) => [x, Object.fromEntries(Object.keys(p).map((k) => [k, getTask(x)[k] ?? null]))]));
  if (await saveOrder(patches)) toast(moved ? `${cleanTitle(t).slice(0, 48)} → ${statusOf(status).label}` : 'Order saved', { undo: () => saveOrder(undo) });
}
async function sortByDate(ids) {
  const arranged = ids.filter((x) => (getTask(x)?.sort_order ?? null) !== null);
  const undo = new Map(arranged.map((x) => [x, { sort_order: getTask(x).sort_order }]));
  if (await saveOrder(new Map(arranged.map((x) => [x, { sort_order: null }])))) toast('Back to date order', { undo: () => saveOrder(undo) });
}
const arranged = (items) => items.some((t) => (t.sort_order ?? null) !== null);

// ---- admin: drag brands in the sidebar into any order (within Main or LTV Lab)
let bdrag = null;
function brandSpot(x, y) {
  const row = document.elementFromPoint(x, y)?.closest('#side .nav-row[data-bd]');
  if (!row || row.dataset.bd === bdrag.id || row.dataset.groupKey !== bdrag.group) return null;
  const r = row.getBoundingClientRect();
  return { row, id: row.dataset.bd, before: y < r.top + r.height / 2 };
}
function brandGhost(d) {
  const r = d.row.getBoundingClientRect();
  d.ghost = d.row.cloneNode(true); d.ghost.removeAttribute('data-bd');
  d.ghost.classList.add('drag-ghost'); d.ghost.style.width = r.width + 'px';
  d.dx = d.x - r.left; d.dy = d.y - r.top;
  document.body.appendChild(d.ghost);
  document.body.classList.add('is-dragging');
  d.ghost.style.transform = `translate(${d.x - d.dx}px, ${d.y - d.dy}px)`;
}
const markBrand = (spot) => {
  document.querySelectorAll('#side .ins-before, #side .ins-after').forEach((n) => n.classList.remove('ins-before', 'ins-after'));
  spot?.row.classList.add(spot.before ? 'ins-before' : 'ins-after');
};
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const row = e.target.closest('#side .nav-row[data-bd]');
  if (!row || e.target.closest('button, .notion-link')) return;
  const d = bdrag = { id: row.dataset.bd, group: row.dataset.groupKey, row, x: e.clientX, y: e.clientY, ghost: null, touch: e.pointerType === 'touch' };
  if (d.touch) d.timer = setTimeout(() => { if (bdrag === d && !d.ghost) { brandGhost(d); navigator.vibrate?.(15); } }, 380);
});
document.addEventListener('touchmove', (e) => { if (bdrag?.ghost) e.preventDefault(); }, { passive: false });
document.addEventListener('pointermove', (e) => {
  if (!bdrag) return;
  if (e.pointerType === 'mouse' && e.buttons === 0) { endBrandDrag(e, true); return; }
  if (!bdrag.ghost) {
    if (Math.hypot(e.clientX - bdrag.x, e.clientY - bdrag.y) < 6) return;
    if (bdrag.touch) { clearTimeout(bdrag.timer); bdrag = null; return; }   // a swipe: let the list scroll
    brandGhost(bdrag);
  }
  bdrag.ghost.style.transform = `translate(${e.clientX - bdrag.dx}px, ${e.clientY - bdrag.dy}px)`;
  const list = document.querySelector('.side-scroll');
  if (list) {
    const r = list.getBoundingClientRect();
    if (e.clientY < r.top + 36) list.scrollTop -= 12; else if (e.clientY > r.bottom - 36) list.scrollTop += 12;
  }
  markBrand(brandSpot(e.clientX, e.clientY));
});
function endBrandDrag(e, cancel) {
  if (!bdrag) return;
  const d = bdrag; clearTimeout(d.timer);
  const spot = d.ghost && !cancel ? brandSpot(e.clientX, e.clientY) : null;
  bdrag = null;
  if (renderLater) { renderLater = false; scheduleRender(); }
  if (!d.ghost) return;               // a normal click: open the brand
  d.ghost.remove(); document.body.classList.remove('is-dragging'); markBrand(null);
  suppressClick = true; setTimeout(() => { suppressClick = false; }, 50);
  if (spot) placeBrand(d.id, spot.id, spot.before);
}
document.addEventListener('pointerup', (e) => endBrandDrag(e, false));
document.addEventListener('pointercancel', (e) => endBrandDrag(e, true));
const byPosition = (a, b) => (a.position - b.position) || a.name.localeCompare(b.name);
async function saveBrandPositions(positions) {
  S.brands = S.brands.map((b) => (positions.has(b.id) ? { ...b, position: positions.get(b.id) } : b)).sort(byPosition);
  render();
  const res = await Promise.all([...positions].map(([id, position]) => sb.from('brands').update({ position }).eq('id', id).select().maybeSingle()));
  const bad = res.find((r) => r.error || !r.data);
  if (!bad) return true;
  toast('Order not saved: ' + errMsg(bad.error || { message: 'Please refresh and try again.' }), { error: true });
  const { data } = await sb.from('brands').select('*').order('position').order('name');
  if (data) S.brands = data;
  render(); return false;
}
async function placeBrand(id, targetId, before) {
  const moved = brandOf(id); if (!moved) return;
  const group = moved.brand_group || 'main';
  const ids = S.brands.filter((b) => !b.archived && (b.brand_group || 'main') === group).sort(byPosition).map((b) => b.id).filter((x) => x !== id);
  const at = ids.indexOf(targetId); if (at < 0) return;
  ids.splice(before ? at : at + 1, 0, id);
  const next = new Map(ids.map((x, i) => [x, i + 1]).filter(([x, i]) => brandOf(x).position !== i));
  if (!next.size) return;
  const old = new Map([...next.keys()].map((x) => [x, brandOf(x).position]));
  if (await saveBrandPositions(next)) toast(`${moved.name} moved`, { undo: () => saveBrandPositions(old) });
}

// ---- archived tasks, selection, quick add, calendar
const getTask = (id) => S.tasks.get(id) || S.archived.get(id);
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

let archivedLoading = null;
async function loadArchived() {
  if (archivedLoading) return archivedLoading;
  archivedLoading = (async () => {
  const rows = await fetchAll(() => sb.from('tasks').select('*').eq('archived', true).order('id'));
  S.archived = new Map(rows.filter(mineOnly).map((t) => [t.id, t]));
  S.archivedLoaded = true;
  })();
  try { await archivedLoading; } finally { archivedLoading = null; }
}

async function bulkPatch(ids, patch) {
  if (!ids.length) return true;
  for (let k = 0; k < ids.length; k += 100) {
    const { error } = await sb.from('tasks').update(patch).in('id', ids.slice(k, k + 100));
    if (error) { toast('Not saved: ' + errMsg(error), { error: true }); if (k) await loadAll().then(render); return false; }
  }
  for (const id of ids) {
    const t = getTask(id); if (!t) continue;
    const n = { ...t, ...patch };
    if (n.archived) { S.tasks.delete(id); S.archived.set(id, n); } else { S.archived.delete(id); S.tasks.set(id, n); }
  }
  render(); return true;
}
async function archiveTasks(ids) {
  if (await bulkPatch(ids, { archived: true })) {
    S.sel.clear(); render();
    toast(`${ids.length} task${ids.length > 1 ? 's' : ''} archived`, { undo: () => bulkPatch(ids, { archived: false }) });
  }
}
async function restoreTasks(ids) {
  if (await bulkPatch(ids, { archived: false })) toast(`${ids.length} task${ids.length > 1 ? 's' : ''} restored`);
}
async function deleteTasks(ids) {
  if (!confirm(`Delete ${ids.length} task${ids.length > 1 ? 's' : ''} for good? This cannot be undone. Archive keeps them instead.`)) return;
  const images = ids.map((id) => getTask(id)?.cover_path).filter(Boolean);
  const { error } = await sb.from('tasks').delete().in('id', ids);
  if (error) { toast(errMsg(error), { error: true }); return; }
  if (images.length) sb.storage.from('previews').remove(images);
  for (const id of ids) { S.tasks.delete(id); S.archived.delete(id); }
  S.sel.clear(); if (ids.includes(S.route.task)) closeTask(); render();
  toast(`${ids.length} task${ids.length > 1 ? 's' : ''} deleted`);
}
async function bulkStatus(all, status) {
  const ids = all.filter((id) => { const t = getTask(id); return t && !blockedMove(t, status); });
  const skipped = all.length - ids.length;
  if (!ids.length) { const t = getTask(all[0]); if (t) toast(blockedMove(t, status), { error: true }); return; }
  const before = new Map(ids.map((id) => [id, getTask(id)?.status])); if (S.wkAct) S.wkAct.at = 0;
  if (await bulkPatch(ids, { status, sort_order: null })) {
    S.sel.clear(); render();
    toast(`${ids.length} moved to ${statusOf(status).label}${skipped ? ` (${skipped} left where they were: that step is not for them)` : ''}`, { undo: async () => {
      const byOld = new Map(); for (const [id, s] of before) { if (!byOld.has(s)) byOld.set(s, []); byOld.get(s).push(id); }
      for (const [s, list] of byOld) await bulkPatch(list, { status: s });
    } });
  }
}
async function bulkAssign(ids, pid) {
  const rows = ids.map((id) => getTask(id)).filter(Boolean);
  let ok = true;
  for (const t of rows) {
    const assignees = pid === 'none' ? [] : [...new Set([...t.assignees, pid])];
    const { error } = isAdmin() ? await sb.from('tasks').update({ assignees }).eq('id', t.id) : await saveAssignees(t.id, assignees);
    if (error) { ok = false; toast(errMsg(error), { error: true }); break; }
    const n = { ...t, assignees };
    if (!mineOnly(n)) { S.tasks.delete(t.id); S.archived.delete(t.id); } else S.tasks.has(t.id) ? S.tasks.set(t.id, n) : S.archived.set(t.id, n);
  }
  if (ok) { S.sel.clear(); toast(pid === 'none' ? 'Unassigned' : `Assigned to ${pname(pid)}`); }
  render();
}
async function duplicateTask(id) {
  const t = getTask(id); if (!t) return;
  const flow = flowFor(t);
  const row = { brand_id: t.brand_id, title: t.title + ' (copy)', type: t.type, category: t.category, status: flow.find((s) => s.key !== COPY)?.key || flow[0]?.key || COPY,
    label_ids: t.label_ids || [],
    send_at: t.send_at, send_time_set: t.send_time_set, due_at: t.due_at, priority: t.priority, assignees: t.assignees,
    copy_doc_url: t.copy_doc_url, figma_url: t.figma_url, description: t.description };
  const { data, error } = await insertTask(row);
  if (error) { toast(errMsg(error), { error: true }); return; }
  if (!data) { toast('Duplicated'); return; }
  S.tasks.set(data.id, data); openTask(data.id); toast('Duplicated. Rename it and set the date.');
}

function bulkBar() {
  const el = document.getElementById('bulk'); if (!el) return;
  if (S.route.page === 'personal') { paint(el, ''); document.body.classList.remove('selecting'); return; }
  const ids = [...S.sel].filter((id) => getTask(id));
  if (!ids.length) { paint(el, ''); document.body.classList.remove('selecting'); return; }
  document.body.classList.add('selecting');
  const archivedView = S.f.status === 'archived';
  paint(el, `<div class="bulk"><b>${ids.length} selected</b>
    ${archivedView ? (isAdmin() ? '<button class="btn small" data-act="bulkRestore">Restore</button>' : '') : `
    <select class="ghost-select" data-bulk="status"><option value="">Move to…</option>${S.statuses.filter((s) => s.key !== COPY).map((s) => `<option value="${esc(s.key)}">${esc(s.label)}</option>`).join('')}</select>
    <select class="ghost-select" data-bulk="assign"><option value="">Assign…</option>${S.profiles.filter((p) => p.active).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}<option value="none">Nobody</option></select>
    ${isAdmin() ? '<button class="btn small" data-act="bulkArchive">Archive</button>' : ''}`}
    ${isAdmin() ? `<button class="btn small ghost danger" data-act="bulkDelete">Delete</button>` : ''}
    <button class="btn small ghost" data-act="bulkClear" title="Clear selection (Esc)">✕</button></div>`);
}

// quick add: "s:<status>" (a status group or column) or "d:<date>" (a date group or calendar day)
function qaddRow(ctx, label = 'Add task') {
  if (S.qadd !== ctx) return `<button class="add-row" data-qadd="${esc(ctx)}">+ ${label}</button>`;
  const needBrand = S.route.page !== 'brand' && !S.f.brand;
  const last = localStorage.getItem('pm.lastBrand') || '';
  return `<form class="qadd" data-qform="${esc(ctx)}"><input name="title" placeholder="Task name, then press Enter" autocomplete="off" data-keep="qadd" value="${esc(S.qaddDraft || '')}">
    ${needBrand ? `<select name="brand_id" class="ghost-select set" data-qbrand="1">${S.brands.filter((b) => !b.archived && (!S.f.bgroup || b.brand_group === S.f.bgroup)).map((b) => `<option value="${b.id}" ${b.id === last ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>` : ''}
    <button class="btn small primary" type="submit">Add</button><button class="btn small ghost" type="button" data-act="qaddCancel">Cancel</button></form>`;
}
async function quickAdd(form) {
  const ctx = form.dataset.qform; const fd = new FormData(form);
  const title = String(fd.get('title') || '').trim(); if (!title) return;
  const brand_id = S.route.page === 'brand' ? S.route.id : (S.f.brand || fd.get('brand_id'));
  if (!brand_id) { toast('Pick a brand first', { error: true }); return; }
  localStorage.setItem('pm.lastBrand', brand_id);
  const row = { brand_id, title, type: /plain[\s-]?text/i.test(title) ? 'plain_text' : /\bsms\b/i.test(title) ? 'sms' : 'design', status: COPY, assignees: [],
    category: /\bflows?\b/i.test(title) || S.f.type === 'k:flow' ? 'flow' : 'campaign' };
  if (TYPE_TAG[S.f.type]) row.type = S.f.type;
  if (ctx.startsWith('s:')) row.status = ctx.slice(2);
  if (row.status === COPY) row.status = flowFor(row).find((s) => s.key !== COPY)?.key || row.status;   // copy tasks come from the calendar sync, not the boards
  if (ctx.startsWith('d:')) {
    const k = ctx.slice(2);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(k) ? k : (!isNaN(Date.parse(k)) ? ymd(new Date(k)) : '');
    if (date) Object.assign(row, fromInputs(date, ''));
  }
  if (!typeOf(row.type).needs_design && statusOf(row.status).design_only) row.status = 'upload_to_klaviyo';
  const why = blockedMove(row, row.status); if (why) { toast(why, { error: true }); return; }
  if (S.route.page === 'mine') row.assignees = [S.me.id];
  else if (S.f.who && S.f.who !== 'none') row.assignees = [S.f.who];
  const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
  const { data, error } = await insertTask(row);
  btn.disabled = false;
  if (error) { toast(errMsg(error), { error: true }); return; }
  if (data) S.tasks.set(data.id, data);
  render();
  S.qaddDraft = '';
  const again = document.querySelector(`[data-qform="${CSS.escape(ctx)}"] input[name=title]`); if (again) { again.value = ''; again.focus(); }
  toast(`Added to ${brandOf(brand_id)?.name || 'brand'}`);
}

function calendarView(list) {
  const m0 = S.cal || (S.cal = new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const start = new Date(m0); start.setDate(1 - ((m0.getDay() + 6) % 7));
  const today = ymd(new Date());
  const byDay = new Map();
  let undated = 0;
  for (const t of list) { const d = sendDate(t); if (!d) { undated++; continue; } const k = ymd(d); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(t); }
  const days = [...Array(42)].map((_, i) => addDays(start, i));
  const weeks = days[35].getMonth() !== m0.getMonth() ? days.slice(0, 35) : days;
  return `<div class="cal-head"><button class="btn small ghost" data-cal="-1">‹</button><b>${esc(m0.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))}</b><button class="btn small ghost" data-cal="1">›</button><button class="btn small ghost" data-cal="0">Today</button>
      <span class="cal-note">${undated ? `${undated} task${undated > 1 ? 's' : ''} without a send date are not shown` : ''}</span></div>
    <div class="cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="cal-dow">${d}</div>`).join('')}
    ${weeks.map((d) => { const k = ymd(d); const items = (byDay.get(k) || []).sort((a, b) => sendDate(a) - sendDate(b));
      return `<div class="cday ${k === today ? 'today' : ''} ${d.getMonth() !== m0.getMonth() ? 'out' : ''}" data-drop-date="${k}">
        <div class="cnum"><span>${d.getDate()}</span><button class="cadd" data-qadd="d:${k}" title="Add a task on this day">+</button></div>
        ${S.qadd === 'd:' + k ? qaddRow('d:' + k) : ''}
        ${items.map((t) => `<div class="cchip ${isLate(t) ? 'is-late' : ''} ${TYPE_TAG[t.type] ? TYPE_TAG[t.type][1] : ''} ${t.category === 'flow' ? 'is-flow' : ''}" data-open="${t.id}" data-drag="${t.id}" title="${esc(cleanTitle(t))} · ${esc(brandOf(t.brand_id)?.name || '')}">${dot(t, false)}${S.route.page === 'brand' ? '' : brandLogo(brandOf(t.brand_id), 14)}<span>${esc(cleanTitle(t))}</span></div>`).join('')}
      </div>`; }).join('')}</div>`;
}
async function moveToDate(id, date) {
  const t = getTask(id); if (!t) return;
  let patch;
  if (t.send_at && t.send_time_set) { const o = new Date(t.send_at); patch = { send_at: new Date(`${date}T${pad(o.getHours())}:${pad(o.getMinutes())}`).toISOString(), send_time_set: true }; }
  else patch = fromInputs(date, '');
  const old = { send_at: t.send_at, send_time_set: t.send_time_set, sort_order: t.sort_order ?? null };
  patch.sort_order = null;   // on its new day it starts in time order
  if (await updateTask(id, patch)) toast(`${cleanTitle(t).slice(0, 40)} → ${fmtDay(new Date(date + 'T12:00'))}`, { undo: () => updateTask(id, old) });
}

const navOrder = (items) => {
  let saved = JSON.parse(localStorage.getItem('pm.navorder') || '[]');
  // an order dragged before "Emails to review" existed: put the four work queues under My tasks once
  if (saved.length && !saved.includes('review')) {
    const q = ['review', 'copy', 'client', 'sched']; saved = saved.filter((k) => !q.includes(k));
    const at = saved.indexOf('mine'); saved.splice(at < 0 ? 0 : at + 1, 0, ...q); localStorage.setItem('pm.navorder', JSON.stringify(saved));
  }
  // same for "Emails to upload": it goes just above Emails to schedule, keeping the rest of a dragged order
  if (saved.length && !saved.includes('upload')) {
    const at = saved.indexOf('sched'); saved.splice(at < 0 ? saved.length : at, 0, 'upload'); localStorage.setItem('pm.navorder', JSON.stringify(saved));
  }
  const rank = (k) => { const i = saved.indexOf(k); return i < 0 ? 999 : i; };
  return items.filter(([, h]) => h).map(([k, h], i) => [k, h, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[2] - b[2])
    .map(([k, h]) => h.replace('<div class="nav-row', `<div draggable="true" data-nk="${k}" class="nav-row`)).join('');
};
document.addEventListener('dragstart', (e) => { const r = e.target.closest?.('#topnav [data-nk]'); if (!r) return; S.navDrag = r.dataset.nk; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', S.navDrag); r.classList.add('dragging'); });
document.addEventListener('dragover', (e) => { if (!S.navDrag) return; const r = e.target.closest?.('#topnav [data-nk]'); if (!r) return; e.preventDefault(); document.querySelectorAll('#topnav .dropbefore,#topnav .dropafter').forEach((x) => x.classList.remove('dropbefore', 'dropafter')); const b = r.getBoundingClientRect(); r.classList.add(e.clientY < b.top + b.height / 2 ? 'dropbefore' : 'dropafter'); });
document.addEventListener('drop', (e) => { if (!S.navDrag) return; const r = e.target.closest?.('#topnav [data-nk]'); if (!r) return; e.preventDefault();
  const keys = [...document.querySelectorAll('#topnav [data-nk]')].map((x) => x.dataset.nk).filter((k) => k !== S.navDrag);
  const i = keys.indexOf(r.dataset.nk) + (r.classList.contains('dropafter') ? 1 : 0); keys.splice(i, 0, S.navDrag);
  localStorage.setItem('pm.navorder', JSON.stringify(keys)); S.navDrag = null; renderSide(); });
document.addEventListener('dragend', () => { S.navDrag = null; document.querySelectorAll('#topnav .dragging,.dropbefore,.dropafter').forEach((x) => x.classList.remove('dragging', 'dropbefore', 'dropafter')); });
// phones: the main places at the bottom of the screen, like an app
function renderTabbar() {
  const p = S.route.page;
  const link = (hash, label, icon, on) => `<a href="${hash}" class="${on ? 'on' : ''}" ${on ? 'aria-current="page"' : ''}>${icon}<span>${label}</span></a>`;
  const btn = (act, label, icon, cls = '') => `<button data-act="${act}" class="${cls}" aria-label="${label}">${icon}<span>${label}</span></button>`;
  paint(document.getElementById('tabbar'), (isAdmin() ? link('#/today', 'Due soon', NAV_IC.soon, p === 'today') : link('#/work', 'Dashboard', NAV_IC.dashboard, p === 'work'))
    + link('#/mine', 'My tasks', NAV_IC.mine, p === 'mine')
    + btn(p === 'personal' ? 'pnew' : 'newTask', 'New', svg('<path d="M8 3v10M3 8h10"/>'), 'tab-new')
    + btn('finder', 'Search', svg('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>'))
    + btn('menu', 'Menu', svg('<path d="M2.5 4.500h11M2.5 8h11M2.5 11.500h11"/>')));
}
function renderSide() {
  const r = S.route; const uid = S.me.id;
  const open = [...S.tasks.values()].filter((t) => t.status !== COPY && !isDone(t) && !brandOf(t.brand_id)?.archived);
  const count = (fn) => open.filter(fn).length || '';
  const nav = (hash, label, n, on, icon = '') => `<div class="nav-row ${on ? 'on' : ''}"><a class="nav-item" href="${hash}">${icon}<span class="name">${label}</span><span class="count">${n}</span></a></div>`;
  const brandRow = (b) => {
    const nu = safeUrl(b.notion_url);
    return `<div class="nav-row ${r.page === 'brand' && r.id === b.id ? 'on' : ''}" data-brand ${isAdmin() ? `data-bd="${b.id}" data-group-key="${esc(b.brand_group || 'main')}"` : ''}>
      <a class="nav-item" href="#/brand/${b.id}" draggable="false">${brandLogo(b, 18)}<span class="name">${esc(b.name)}</span><span class="count">${count((t) => t.brand_id === b.id)}</span></a>
      ${nu ? `<a class="notion-link" href="${esc(nu)}" target="_blank" rel="noopener" title="Open ${esc(b.name)} in Notion">${ICON.notion}</a>` : ''}
      ${isAdmin() ? `<button class="notion-link more" data-act="brandMenu" data-id="${b.id}" title="Brand options">⋯</button>` : ''}
    </div>`;
  };
  const shown = S.brands.filter((b) => !b.archived);
  const closedSec = new Set(JSON.parse(localStorage.getItem('pm.sec') || '[]'));
  const section = (key, label, items, extra = '') => items ? `<div class="nav-label" data-sec="${key}"><span class="sec-t"><span class="chev ${closedSec.has(key) ? 'shut' : ''}">▾</span>${label}</span>${extra}</div>
    ${closedSec.has(key) ? '' : `<nav>${items}</nav>`}` : '';
  const darkNow = document.documentElement.dataset.theme === 'dark';
  paint(document.getElementById('side'), `
    <div class="side-head"><span class="logo"><img src="logo.png" alt=""></span>${esc(APP_NAME)}<button class="kbd" data-act="finder" title="Search everything (⌘K). N adds a task, / searches the page">⌘K</button></div>
    <div class="side-scroll">
    <nav id="topnav">
      ${navOrder([
        ['today', isAdmin() ? nav('#/today', 'Due soon', count(needsNow), r.page === 'today', NAV_IC.soon) : ''],
        ['mine', nav('#/mine', 'My tasks', (isAdmin() ? myJobs().length : wkCount(uid)) || '', r.page === 'mine', NAV_IC.mine)],
        ['work', !isAdmin() ? nav('#/work', 'My dashboard', '', r.page === 'work', NAV_IC.dashboard) : ''],
        ['review', isAdmin() ? nav('#/review', 'Emails to review', toReview().length || '', r.page === 'review', NAV_IC.desk) : ''],
        ['copy', isAdmin() ? nav('#/copy', 'Copy needed', cpCount() || '', r.page === 'copy', NAV_IC.all) : ''],
        ['client', isAdmin() ? nav('#/client', 'Client review', withClient().length || '', r.page === 'client', NAV_IC.soon) : ''],
        ['upload', isAdmin() ? nav('#/upload', 'Emails to upload', toUpload().length || '', r.page === 'upload', NAV_IC.upload) : ''],
        ['sched', isAdmin() ? nav('#/sched', 'Emails to schedule', toSchedule().length || '', r.page === 'sched', NAV_IC.soon) : ''],
        ['all', nav('#/all', 'All tasks', open.length || '', r.page === 'all', NAV_IC.all)],
        ['personal', S.mine ? nav('#/personal', 'Personal Tasks', pcount() || '', r.page === 'personal', NAV_IC.lock) : '']
      ])}
    </nav>
    ${GROUPS.map(([k, label], i) => section(k, label, shown.filter((b) => (b.brand_group || 'main') === k).map(brandRow).join(''),
      i === 0 && isAdmin() ? '<button data-act="newBrand" title="Add brand">+</button>' : '')).join('')}
    ${section('tools', 'Tools', (dcShown() ? nav('#/check', 'Check design', '', r.page === 'check', NAV_IC.check) : '')
      + S.tools.filter((t) => !t.admin_only && !(dcOn() && /^email design check$/i.test(t.name))).map((t) => `<div class="nav-row"><a class="nav-item" href="${esc(safeUrl(t.url))}" target="_blank" rel="noopener" title="${esc(t.description || '')}">${toolIcon(t)}<span class="name">${esc(t.name)}</span><span class="count">↗</span></a></div>`).join(''))}
    ${isAdmin() ? section('designers', 'Designers', S.profiles.filter((p) => p.active && p.role !== 'admin').map((p) => nav('#/work/' + p.id, esc(p.name), wkCount(p.id) || '', r.page === 'work' && r.id === p.id, NAV_IC.mine)).join('')) : ''}
    ${isAdmin() ? section('admin', 'Only you (admin)', nav('#/dashboard', 'Dashboard', '', r.page === 'dashboard', NAV_IC.dashboard)
      + nav('#/performance', 'Performance', S.perf?.flags?.length || '', r.page === 'performance', NAV_IC.dashboard)
      + S.tools.filter((t) => t.admin_only).map((t) => `<div class="nav-row"><a class="nav-item" href="${esc(safeUrl(t.url))}" target="_blank" rel="noopener" title="${esc(t.description || '')}">${toolIcon(t)}<span class="name">${esc(t.name)}</span><span class="count">↗</span></a></div>`).join('')
      + nav('#/brands', 'Brands, links &amp; tools', '', r.page === 'brands', NAV_IC.brands)
      + nav('#/team', 'Team', S.profiles.filter((p) => !p.active).length ? `${S.profiles.filter((p) => !p.active).length} waiting` : '', r.page === 'team', NAV_IC.team)) : ''}
    </div>
    <div class="side-foot"><span class="av" style="margin:0">${esc(initials(S.me.name))}</span><span class="who" data-act="profile" title="Your profile">${esc(S.me.name)}</span>
      <button class="icon-btn" data-act="theme" title="${darkNow ? 'Light mode' : 'Dark mode'}">${darkNow ? ICON_SUN : ICON_MOON}</button>
      <button data-act="signout">Sign out</button></div>`);
}

function filterBar(showBrand) {
  const f = S.f; const r = S.route;
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`;
  const active = S.profiles.filter((p) => p.active);
  const doneSet = doneKeys();
  const tab = (v, l) => `<button data-f-tab="${v}" class="${(v === 'done' ? doneSet.has(f.status) : f.status === v) ? 'on' : ''}">${l}</button>`;
  return `<div class="toolbar">
    <label class="search">${ICON.search}<input placeholder="Search" value="${esc(f.q)}" data-f="q" data-keep="search"></label>
    ${r.page !== 'today' ? `<span class="tabs">${tab('open', 'Open')}${tab('done', 'Done')}${tab('all', 'All')}${isAdmin() ? tab('archived', 'Archived') : ''}</span><span class="sep"></span>` : ''}
    ${r.page !== 'mine' ? `<select class="ghost-select ${f.who ? 'set' : ''}" data-f="who">${opt('', 'Anyone', f.who)}${opt(S.me.id, 'Me', f.who)}${opt('none', 'Unassigned', f.who)}
      ${active.filter((p) => isAdmin() && p.id !== S.me.id).map((p) => opt(p.id, p.name, f.who)).join('')}</select>` : ''}
    ${showBrand && r.page !== 'mine' ? `<select class="ghost-select ${f.bgroup ? 'set' : ''}" data-f="bgroup">${opt('', 'All brand groups', f.bgroup)}${GROUPS.slice(0, 2).map(([k, l]) => opt(k, l, f.bgroup)).join('')}</select>` : ''}
    ${showBrand ? `<select class="ghost-select ${f.brand ? 'set' : ''}" data-f="brand">${opt('', 'All brands', f.brand)}${S.brands.filter((b) => !b.archived && (!f.bgroup || b.brand_group === f.bgroup)).map((b) => opt(b.id, b.name, f.brand)).join('')}</select>` : ''}
    <select class="ghost-select ${f.type ? 'set' : ''}" data-f="type">${opt('', 'All types', f.type)}${opt('k:campaign', 'Campaigns', f.type)}${opt('k:flow', 'Flows', f.type)}<option disabled>──────</option>${S.types.map((t) => opt(t.key, t.label, f.type)).join('')}</select>
    <span style="flex:1"></span>
    ${r.page !== 'today' && S.view !== 'calendar' ? `<span class="tabs">${['date', 'status'].map((g) => `<button data-group="${g}" class="${S.group === g ? 'on' : ''}">By ${g}</button>`).join('')}</span><span class="sep"></span>` : ''}
    <span class="tabs"> ${['list', 'board', 'calendar'].map((v) => `<button data-view="${v}" class="${S.view === v ? 'on' : ''}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</span>
  </div>`;
}

// Due soon: a greeting and numbers, each number is a button that filters the list below it. My tasks (designers): just what is left to design.
function hero(page) {
  const t0 = dayStart(new Date()); const t1 = addDays(t0, 1); const t2 = addDays(t0, 2);
  const hello = (late, line, more) => `<section class="hero ${late ? 'has-late' : ''}">
    <div class="hero-chip"><i></i>${esc(new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }))}</div>
    <h1>${esc((S.me.name || '').trim().split(/\s+/)[0] || 'Hello')},<br><em>${line}</em></h1>${more}</section>`;
  if (page === 'mine') {
    const list = [...S.tasks.values()].filter((t) => t.status === 'design_needed' && !t.archived && !brandOf(t.brand_id)?.archived && t.assignees.includes(S.me.id));
    const late = list.filter(isLate).length; const week = list.filter((t) => { const d = dueDate(t); return d && !isLate(t) && d <= addDays(t0, 7); }).length;
    const bits = [late ? `${late} overdue` : '', week ? `${week} due in the next 7 days` : ''].filter(Boolean).join(', ');
    return hello(late, list.length ? `${list.length} design${list.length > 1 ? 's' : ''} to finish.` : 'no designs to finish.', bits ? `<p class="hero-note">${bits}</p>` : '');
  }
  const open = [...S.tasks.values()].filter((t) => t.status !== COPY && !brandOf(t.brand_id)?.archived && needsNow(t));
  const between = (a, b) => open.filter((t) => { const d = sendDate(t); return d && d >= a && d < b; }).length;
  const late = open.filter(isLate).length;
  const tile = (key, label, n, hint, cls = '') => {
    const on = key === 'none-who' ? S.f.who === 'none' : S.f.when === key;
    return `<button class="stat ${n && cls ? cls : ''} ${on ? 'on' : ''}" data-tile="${key}" aria-pressed="${!!on}"><span class="stat-label">${label}</span><b>${n}</b><span class="stat-hint">${hint}</span></button>`;
  };
  return hello(late, !open.length ? 'you are all clear.' : `${open.length} task${open.length > 1 ? 's need' : ' needs'} attention.`, `<div class="stats">
      ${tile('overdue', 'Overdue', late, 'Past the due or send date', 'bad')}
      ${tile('today', 'Today', between(t0, t1), 'Sends today', 'warn')}
      ${tile('tomorrow', 'Tomorrow', between(t1, t2), 'Sends tomorrow')}
      ${tile('none-who', 'Unassigned', open.filter((t) => !t.assignees.length).length, 'Nobody on it')}
    </div>`);
}
// ---- My tasks for the admin: who has every open email right now. Each one is in exactly one place: with you, a designer, the client or LTV Lab.
const CHASE_DAYS = 2;   // a client who has not answered for this long comes back to you
const agencyOpen = () => [...S.tasks.values()].filter((t) => !isDone(t) && !t.archived && !brandOf(t.brand_id)?.archived);
const daysTo = (d) => (d ? Math.round((dayStart(d) - dayStart(new Date())) / 864e5) : null);
const daysAgo = (ts) => -daysTo(new Date(ts));
const agoText = (ts) => { const n = daysAgo(ts); return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`; };
function court(t) {
  const send = daysTo(sendDate(t)); const by = t.assignees.filter((x) => x !== S.me.id);
  if (withPartner(t)) return { who: 'ltv' };
  if (t.status === COPY) { if (!cpMain(t)) return { who: 'ltv' }; const d = daysTo(dueDate(t)); return d !== null && d > 7 ? { who: 'later' } : { who: 'you', key: 'copy' }; }
  if (isReviewable(t)) return { who: 'you', key: 'review' };
  if (t.status === CLIENT) {
    if (!t.client_asked_at) return { who: 'you', key: 'client' };
    const ago = daysAgo(t.client_asked_at);
    return ago >= CHASE_DAYS || (ago >= 1 && send !== null && send <= 1) ? { who: 'you', key: 'chase' } : { who: 'client' };
  }
  if (t.status === UPLOAD) return { who: 'you', key: 'upload' };
  if (t.status === READY) return { who: 'you', key: 'sched' };
  if (by.length) return { who: 'designer', id: by[0] };
  return { who: 'you', key: t.assignees.length ? 'own' : 'assign' };
}
const MT = ['review', 'client', 'chase', 'upload', 'sched', 'copy', 'assign', 'own'];   // your steps, in the order they come
const mtWhen = (t) => (sendDate(t)?.getTime() ?? 9e15);
function myQueue() {   // everything that waits for you now: the My tasks badge and the dashboard count use this too
  const g = {}; for (const t of agencyOpen()) { const c = court(t); if (c.who === 'you') (g[c.key] ||= []).push(t); }
  return MT.filter((k) => g[k]).map((key) => ({ key, list: g[key].sort((a, b) => mtWhen(a) - mtWhen(b)) }));
}
// since when each email has been waiting at its step
async function mtLoad() {
  const ids = myQueue().flatMap((q) => q.list.map((t) => t.id)).sort(); const k = ids.join();
  if (mtLoad.busy || (S.mtSince?.k === k && Date.now() - S.mtSince.at < 60000)) return;
  mtLoad.busy = true; const m = new Map();
  try {
    for (let i = 0; i < ids.length; i += 60) {
      const rows = await fetchAll(() => sb.from('activity').select('id,task_id,created_at').eq('kind', 'status').in('task_id', ids.slice(i, i + 60)).order('id'));
      for (const r of rows) if (!m.has(r.task_id) || m.get(r.task_id) < r.created_at) m.set(r.task_id, r.created_at);
    }
    S.mtSince = { k, at: Date.now(), m };
  } catch { S.mtSince = { k, at: Date.now(), m: S.mtSince?.m || m }; }
  finally { mtLoad.busy = false; }
  scheduleRender();
}
const clRemind = (t) => { const b = brandOf(t.brand_id); const d = typeOf(t.type).needs_design; const link = d ? t.figma_url : t.copy_doc_url; const s = sendDate(t);
  return `Hi ${b?.client_review_greeting || (b?.name || '') + ' team'}, a quick reminder about this email:\n\n${t.title}${link ? `\n${d ? 'Design (Figma)' : 'Copy'}: ${link}` : ''}\n\n${s ? `It is planned to go out on ${s.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}. ` : ''}Could you add your changes, or reply "approved" if it is good?`; };
const desRemind = (uid, list) => `Hi ${(pname(uid) || '').split(' ')[0]}, ${list.length > 1 ? 'these designs need' : 'this design needs'} to be finished:\n\n${list.map((t) => { const n = daysTo(dueDate(t)); const s = sendDate(t);
  return `${t.title}\n${[n === null ? '' : n < 0 ? `Was due ${fmtDay(dueDate(t))}` : n === 0 ? 'Due today' : `Due ${fmtDay(dueDate(t))}`, s ? `sends ${fmtDay(s)}` : ''].filter(Boolean).join(', ')}\n${taskLink(t.id)}`; }).join('\n\n')}\n\nWhen can you finish ${list.length > 1 ? 'them' : 'it'}? Tell me if anything is blocking you.`;
async function clientSent(id, text) {   // copies the message when there is one, and records that the client has the email now
  const ids = [].concat(id).filter(getTask); if (!ids.length) return; const was = new Map(ids.map((x) => [x, getTask(x).client_asked_at || null]));
  if (text) { try { await navigator.clipboard.writeText(text); } catch { prompt('Copy this:', text); } }
  const at = new Date().toISOString(); const ok = await Promise.all(ids.map((x) => updateTask(x, { client_asked_at: at })));
  if (ok.every(Boolean)) toast(text ? 'Message copied. Paste it to the client.' : 'Marked as sent. The client has it now.', { undo: () => was.forEach((v, x) => updateTask(x, { client_asked_at: v })) });
}
// one message for every email the same client has to look at
const clLinkOf = (t) => { const d = typeOf(t.type).needs_design; return [d ? 'Design (Figma)' : 'Copy', d ? t.figma_url : t.copy_doc_url]; };
function clBatch(list, remind) {
  if (list.length === 1) return remind ? clRemind(list[0]) : clMsg(list[0]);
  const b = brandOf(list[0].brand_id); const links = list.map(clLinkOf); const same = links.every(([l, u]) => u && u === links[0][1] && l === links[0][0]);
  const when = (t) => { const s = sendDate(t); return remind && s ? `\nPlanned for ${s.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}` : ''; };
  const body = list.map((t, i) => `${i + 1}. ${t.title}${!same && links[i][1] ? `\n${links[i][0]}: ${links[i][1]}` : ''}${when(t)}`).join(same && !remind ? '\n' : '\n\n') + (same ? `\n\n${links[0][0]}: ${links[0][1]}` : '');
  const where = links.every(([l]) => l === 'Copy') ? ' in the doc' : links.every(([l]) => l !== 'Copy') ? ' in Figma' : '';
  return `Hi ${b?.client_review_greeting || (b?.name || '') + ' team'}, ${remind ? 'a quick reminder about these' : 'these are ready for your review'}:\n\n${body}\n\n${remind ? 'Could you add your changes, or reply "approved" if they are good?' : `Please add any changes as comments${where}, or reply "approved" here when they are good. Once approved, we will move them forward to be scheduled.`}`;
}
// ---- My tasks is a short list of jobs, not of emails: three emails for one client are one message, so they are one job
const nudges = () => { try { return JSON.parse(localStorage.getItem('pm.nudged')) || {}; } catch { return {}; } };   // who you reminded today, on this device
const nudged = (uid) => { const [day, how] = String(nudges()[uid] || '').split(' '); return day === ymd(new Date()) ? how || 'sent' : ''; };   // 'sent', 'skip' or ''
const mtHot = (t) => { const d = daysTo(dueDate(t)); const s = daysTo(sendDate(t)); return isLate(t) || d === 0 || (s !== null && s <= 2); };
const mtByDue = (a, b) => (dueDate(a)?.getTime() ?? 9e15) - (dueDate(b)?.getTime() ?? 9e15);
function withDesigners() { const by = {}; for (const t of agencyOpen()) { const c = court(t); if (c.who === 'designer') (by[c.id] ||= []).push(t); } for (const l of Object.values(by)) l.sort(mtByDue); return by; }
function myJobs() {
  const jobs = []; const left = (l) => Math.min(...l.map((t) => daysTo(sendDate(t)) ?? 6));   // no send date: after anything that sends this week
  for (const { key, list } of myQueue()) {
    if (key !== 'client' && key !== 'chase') { for (const t of list) jobs.push({ id: `${key}:${t.id}`, key, list: [t], at: Math.min(left([t]), ['copy', 'assign', 'own'].includes(key) ? daysTo(dueDate(t)) ?? 9 : 9) }); continue; }
    const by = {}; for (const t of list) (by[t.brand_id + (key === 'client' && !clMsg(t) ? ':nolink' : '')] ||= []).push(t);
    for (const [k, l] of Object.entries(by)) jobs.push({ id: `${key}:${k}`, key, list: l, at: left(l), nolink: k.endsWith(':nolink') });
  }
  for (const [uid, all] of Object.entries(withDesigners())) { const late = all.filter(isLate); if (late.length && !nudged(uid)) jobs.push({ id: 'nudge:' + uid, key: 'nudge', uid, list: late, at: Math.min(1, left(late)) }); }
  return jobs.sort((a, b) => a.at - b.at);
}
const first1 = (uid) => (pname(uid) || 'your designer').split(' ')[0];
function jobSay(j) {   // the job in a few words, the way you would say it
  const n = j.list.length; const b = brandOf(j.list[0].brand_id)?.name || 'this brand'; const des = j.list.every((t) => typeOf(t.type).needs_design);
  return { client: `Send ${b} ${n > 1 ? `${n} ${des ? 'designs' : 'emails'}` : des ? 'the design' : 'the copy'}`, chase: `Remind ${b}`, review: `Check the ${b} ${des ? 'design' : 'copy'}`, upload: `Upload the ${b} ${des ? 'design' : 'email'}`, sched: `Schedule the ${b} email`,
    copy: `Write the ${b} copy`, assign: `Pick a designer for ${b}`, own: `Finish your ${b} design`, nudge: `Remind ${first1(j.uid)}` }[j.key];
}
function jobWhy(j) {
  const n = j.list.length; const asked = j.key === 'chase' ? Math.max(...j.list.map((t) => daysAgo(t.client_asked_at))) : 0;
  const since = Math.max(0, ...j.list.map((t) => { const at = S.mtSince?.m.get(t.id); return at ? daysAgo(at) : 0; }));
  const say = { client: j.nolink ? 'There is no link to show them yet. Open it and add one first.' : n > 1 ? `One message covers all ${n}. Copy it and paste it to them.` : 'Copy the message and paste it to them.',
    chase: `They have had ${n > 1 ? 'these' : 'this'} for ${asked} day${asked === 1 ? '' : 's'}. No answer yet.`, review: 'Approve it, or send it back with changes.', upload: 'Upload it as a draft, then mark it uploaded.', sched: 'Set the time in Klaviyo, then mark it scheduled.',
    copy: 'Paste the command into Claude and it starts writing.', assign: 'Nobody is on this yet.', own: 'This one is assigned to you.', nudge: `${n} design${n > 1 ? 's are' : ' is'} late. The reminder lists ${n > 1 ? 'them' : 'it'} and asks what is in the way.` }[j.key];
  return say + (j.key !== 'nudge' && j.key !== 'chase' && since >= 3 ? ` Waiting on you for ${since} days.` : '');
}
function jobWhen(j) {   // the only date worth showing is the one that hurts if it is missed
  if (j.key === 'nudge') return `<i class="late">${j.list.length} late</i>`;
  const s = Math.min(...j.list.map((t) => daysTo(sendDate(t)) ?? 999)); const t = j.list.find((x) => (daysTo(sendDate(x)) ?? 999) === s);
  if (['copy', 'assign', 'own'].includes(j.key)) { const d = daysTo(dueDate(j.list[0])); if (d !== null && d <= 0) return `<i class="${d < 0 ? 'late' : 'warn'}">${d < 0 ? `${-d} day${d === -1 ? '' : 's'} late` : 'Due today'}</i>`; }
  if (s === 999) return '';
  return `<i class="${s < 0 ? 'late' : s <= 2 ? 'warn' : ''}">${s < 0 ? 'Send date passed' : s === 0 ? 'Sends today' : s === 1 ? 'Sends tomorrow' : 'Sends ' + esc(fmtDay(sendDate(t)))}</i>`;
}
function jobActs(j) {
  const t = j.list[0]; const next = nextStatus(t); const fig = clientLink(t).replace('btn small', 'btn');
  const step = (label, cls = 'primary') => (next ? `<button class="btn ${cls}" data-act="setStatus" data-id="${t.id}" data-status="${esc(next)}" title="Moves it to ${esc(statusOf(next).label)}">${label}</button>` : '');
  const b = (act, label, cls = 'ghost') => `<button class="btn ${cls}" data-mt="${act}" data-id="${esc(j.id)}">${label}</button>`;
  if (j.key === 'client') return j.nolink ? b('open', 'Open', 'primary') + b('sent', 'Already sent') : b('ask', 'Copy message', 'primary') + b('sent', 'Already sent');
  if (j.key === 'chase') return b('remind', 'Copy reminder', 'primary') + (j.list.length === 1 ? step('Client approved', 'ghost') : '');
  if (j.key === 'nudge') return b('nudge', 'Copy reminder', 'primary') + b('nudgeskip', 'Not today');
  if (j.key === 'review') return step('Approve') + fig + `<button class="btn ghost" data-act="needsChanges" data-id="${t.id}" title="Sends it back to the designer">Needs changes</button>`;
  if (j.key === 'upload') return step('Mark uploaded') + fig;
  if (j.key === 'sched') { const kl = safeUrl(t.klaviyo_url); return (kl ? `<a class="btn primary" href="${esc(kl)}" target="_blank" rel="noopener">Open Klaviyo ↗</a>` : '') + `<button class="btn ${kl ? 'ghost' : 'primary'}" data-act="markScheduled" data-id="${t.id}">Mark scheduled</button>`; }
  if (j.key === 'copy') return b('cmd', 'Copy command', 'primary');
  return b('open', j.key === 'assign' ? 'Pick a designer' : 'Open', 'primary');
}
// one email inside an open job or an open person: its official name, and at most one small thing on the right
const mtLine = (t, right = '', brand) => `<div class="mj-line"><a href="#/mine/t/${t.id}">${brand ? brandLogo(brandOf(t.brand_id), 22) : ''}<span>${esc(cleanTitle(t))}</span></a>${right}</div>`;
const mtOk = (t) => { const next = nextStatus(t); return next ? `<button class="btn small" data-act="setStatus" data-id="${t.id}" data-status="${esc(next)}" title="The client said yes. Moves it to ${esc(statusOf(next).label)}">Mark approved</button>` : ''; };
const mtDue = (t) => { const d = daysTo(dueDate(t)); return d === null ? '' : `<i class="${isLate(t) ? 'late' : d <= 0 ? 'warn' : ''}">${d < 0 ? `${-d} day${d === -1 ? '' : 's'} late` : d === 0 ? 'Due today' : 'Due ' + esc(fmtDay(dueDate(t)))}</i>`; };
function todoPage() {
  const jobs = myJobs(); if (S.mtJob !== '' && !jobs.some((j) => j.id === S.mtJob)) S.mtJob = null;   // null: the first job is open, '': you closed it
  const openId = S.mtJob === '' ? '' : S.mtJob || jobs[0]?.id;
  const face = (uid) => `<span class="av">${esc(initials(pname(uid) || '?'))}</span>`;
  const row = (j) => { const on = j.id === openId; return `<section class="mj ${on ? 'on' : ''}"><button class="mj-head" data-mt="job" data-id="${esc(j.id)}" aria-expanded="${on}"><span class="mj-face">${j.key === 'nudge' ? face(j.uid) : brandLogo(brandOf(j.list[0].brand_id), 36)}</span><b>${esc(jobSay(j))}</b>${jobWhen(j)}</button>
    ${on ? `<div class="mj-body"><p>${esc(jobWhy(j))}</p><div class="mj-lines">${j.list.map((t) => mtLine(t, j.key === 'nudge' ? mtDue(t) : j.key === 'chase' && j.list.length > 1 ? mtOk(t) : '')).join('')}</div><div class="mj-acts">${jobActs(j)}</div></div>` : ''}</section>`; };
  // everyone else: one line each. Open a line to see the emails.
  const at = agencyOpen().map((t) => [t, court(t)]); const of = (who) => at.filter(([, c]) => c.who === who).map(([t]) => t);
  const who = (id, icon, name, n, state, inside, href) => { const on = S.mtWho === id; const head = `<span class="mj-face">${icon}</span><b>${esc(name)}</b><em>${n}</em>${state}`;
    return `<section class="mo ${on ? 'on' : ''}">${href ? `<a class="mj-head" href="${href}">${head}</a>` : `<button class="mj-head" data-mt="who" data-id="${esc(id)}" aria-expanded="${on}">${head}</button>`}${on && inside ? `<div class="mj-body">${inside}</div>` : ''}</section>`; };
  const ic = (svg) => `<span class="av mo-ic">${svg}</span>`; const by = withDesigners(); const lateN = (l) => l.filter(isLate).length; const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const people = Object.entries(by).sort((a, b) => lateN(b[1]) - lateN(a[1]) || b[1].length - a[1].length).map(([uid, l]) => {
    const late = lateN(l); const today = l.filter((t) => !isLate(t) && daysTo(dueDate(t)) === 0).length; const told = nudged(uid); const hot = l.some(mtHot);
    const state = late ? `<i>${late} late${told === 'sent' ? ', reminded today' : ''}</i>` : today ? `<i class="warn">${today} due today</i>` : '<i>On time</i>';
    return who('d:' + uid, face(uid), first1(uid), count(l.length, 'design'), state, `<div class="mj-lines">${l.map((t) => mtLine(t, mtDue(t), true)).join('')}</div><div class="mj-acts">${hot ? `<button class="btn" data-mt="nudge" data-id="nudge:${uid}">Copy reminder</button>` : ''}<a class="btn ghost" href="#/work/${uid}">Open ${esc(first1(uid))}'s page</a></div>`); }).join('');
  const wc = of('client').sort((a, b) => mtWhen(a) - mtWhen(b)); const soon = wc.length ? daysTo(sendDate(wc[0])) : null;
  const clients = wc.length ? who('clients', ic(NAV_IC.soon), 'Clients', count(wc.length, 'email'), soon === null ? '<i>Waiting for a yes</i>' : `<i class="${soon <= 1 ? 'warn' : ''}">Next sends ${soon <= 0 ? 'today' : soon === 1 ? 'tomorrow' : esc(fmtDay(sendDate(wc[0])))}</i>`,
    `<p>When a client says yes, mark it approved. No answer in ${CHASE_DAYS} days? It comes back to your list.</p><div class="mj-lines">${wc.map((t) => mtLine(t, mtOk(t), true)).join('')}</div>`) : '';
  const ltv = of('ltv'); const later = of('later').sort(mtByDue);
  const rest = people + clients + (ltv.length ? who('ltv', ic(NAV_IC.check), 'LTV Lab', count(ltv.length, 'design'), '<i>You approved them</i>', '', '#/all/s-design_completed~ltv') : '')
    + (later.length ? who('later', ic(NAV_IC.all), 'Copy for later', count(later.length, 'email'), `<i>First due ${esc(fmtDay(dueDate(later[0])))}</i>`, '', '#/copy') : '');
  const due = S.mine ? plists().now.filter((t) => pLate(t) || t.due_date === ymd(new Date())).length : 0;
  return `<div class="todo">${jobs.length ? `<div class="mj-list">${jobs.map(row).join('')}</div>` : `<p class="mj-clear">Nothing is waiting on you. ${rest && !Object.values(by).some(lateN) ? 'Everything below is moving without you.' : ''}</p>`}
    ${due ? `<a class="mj-own" href="#/personal">Also today: ${count(due, 'Personal Task')} ›</a>` : ''}
    ${rest ? `<h2>With others</h2><div class="mo-list">${rest}</div>` : ''}</div>`;
}
const mtTitle = () => { const n = myJobs().length; return n ? `${n === 1 ? 'One thing needs' : `${n} things need`} you` : "You're all clear"; };
document.addEventListener('click', async (e) => {
  if (S.route.page !== 'mine' || !isAdmin()) return;
  const el = e.target.closest('[data-mt]'); if (!el) return;
  e.preventDefault(); const a = el.dataset.mt; const id = el.dataset.id;
  if (a === 'job' || a === 'who') {
    const was = el.getAttribute('aria-expanded') === 'true'; if (a === 'job') S.mtJob = was ? '' : id; else S.mtWho = was ? '' : id;
    render(); const now = document.querySelector(`[data-mt="${a}"][data-id="${CSS.escape(id)}"]`); now?.focus({ preventScroll: true }); const body = now?.parentElement.querySelector('.mj-body'); if (body) { body.classList.add('pop'); body.style.pointerEvents = 'none'; setTimeout(() => { body.style.pointerEvents = ''; }, 350); } return;   // a double click must not press the button that just appeared
  }
  if (a === 'nudge' || a === 'nudgeskip') {
    const uid = id.slice(6); const list = (withDesigners()[uid] || []).filter(mtHot); if (!list.length) return;
    if (a === 'nudge') { const text = desRemind(uid, list); try { await navigator.clipboard.writeText(text); } catch { prompt('Copy this:', text); } }
    const keep = nudges(); const old = keep[uid]; localStorage.setItem('pm.nudged', JSON.stringify({ ...keep, [uid]: ymd(new Date()) + (a === 'nudge' ? ' sent' : ' skip') })); render();
    toast(a === 'nudge' ? `Reminder copied. Paste it to ${first1(uid)}.` : `${first1(uid)} is off your list until tomorrow.`, { undo: () => { localStorage.setItem('pm.nudged', JSON.stringify({ ...nudges(), [uid]: old })); render(); } }); return;
  }
  const j = myJobs().find((x) => x.id === id); if (!j) return; const t = j.list[0]; const ids = j.list.map((x) => x.id);
  if (a === 'open') openTask(t.id);
  else if (a === 'ask') await clientSent(ids, clBatch(j.list));
  else if (a === 'remind') await clientSent(ids, clBatch(j.list, true));
  else if (a === 'sent') await clientSent(ids);
  else if (a === 'cmd') { const c = `/write-email-copy ${brandOf(t.brand_id)?.name || ''} ${cpYmd(sendDate(t))}`; await copyText(c, 'Copied: ' + c); }
});
// ---- My tasks sections: Emails to schedule, Waiting for your review, Emails for client review
const QTZ = 'Asia/Qatar';
const toSchedule = () => [...S.tasks.values()].filter((t) => t.status === READY && !t.archived && !brandOf(t.brand_id)?.archived)
  .sort((a, b) => String(a.send_at || '9999').localeCompare(String(b.send_at || '9999')));
// red: send date passed or today, orange: tomorrow, otherwise normal. Days are Qatar days.
function schedUrgency(t) {
  const d = sendDate(t); if (!d) return { cls: '', label: 'No send date' };
  const ymd = (x) => x.toLocaleDateString('en-CA', { timeZone: QTZ });
  const day = t.send_time_set ? ymd(d) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const diff = Math.round((Date.parse(day) - Date.parse(ymd(new Date()))) / 864e5);
  return diff < 0 ? { cls: 'late', label: 'Overdue', n: 1 } : diff === 0 ? { cls: 'late', label: 'Today', n: 1 } : diff === 1 ? { cls: 'soon', label: 'Tomorrow', n: 1 } : { cls: '', label: `In ${diff} days` };
}
function schedSend(t) {
  const d = sendDate(t); if (!d) return '';
  if (!t.send_time_set) return fmtDay(d);
  return `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: QTZ })}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: QTZ })} Qatar`;
}
// what to send the client: the design for design emails, the copy doc for plain text and SMS
function clientLink(t) {
  const design = typeOf(t.type).needs_design;
  const url = safeUrl(design ? t.figma_url : t.copy_doc_url);
  return url ? `<a class="btn small" href="${esc(url)}" target="_blank" rel="noopener">${design ? 'Figma' : 'Copy doc'} ↗</a>` : '';
}
function pickTile(key) {
  if (key === 'none-who') S.f.who = S.f.who === 'none' ? '' : 'none';
  else S.f.when = S.f.when === key ? '' : key;
  S.sel.clear(); render();
}

let lastView = '';
function renderMain() {
  const r = S.route; const top = document.getElementById('top'); const content = document.getElementById('content');
  const menu = `<button class="btn small menu-btn" data-act="menu" aria-label="Menu">☰</button>`;
  // a soft entrance when you move to another page, not on every refresh
  const view = r.page + '/' + (r.page === 'personal' ? '' : r.id || '') + '/' + S.view;
  if (view !== lastView) {
    lastView = view; content.classList.remove('enter'); void content.offsetWidth; content.classList.add('enter');
    clearTimeout(renderMain.t); renderMain.t = setTimeout(() => content.classList.remove('enter'), 600);
  }
  if (r.page === 'personal') {
    if (!S.mine) { go('#/mine'); return; }
    renderPersonal(top, content, menu);
    return;
  }
  if (r.page === 'team') { paint(top, `<div class="topbar">${menu}<h2>Team</h2><span class="spacer"></span>${isAdmin() ? '<button class="btn primary" data-act="newPerson">Add person</button>' : ''}</div>`); paint(content, teamPage()); return; }
  if (r.page === 'brands') {
    paint(top, `<div class="topbar">${menu}<h2>Brands, links &amp; tools</h2><span class="spacer"></span>${isAdmin() ? '<button class="btn primary" data-act="newBrand">Add brand</button>' : ''}</div>`);
    paint(content, brandsPage()); return;
  }
  if (r.page === 'check') {
    if (!dcShown()) { go('#/mine'); return; }
    paint(top, `<div class="topbar">${menu}<h2>Check design</h2><span class="spacer"></span><span class="cp-sync">Find mistakes before you send it for review</span></div>`);
    paint(content, '<div id="dc" class="dc"></div>'); dcMount(); return;
  }
  if (r.page === 'client') {
    if (!isAdmin()) { go('#/mine'); return; }
    paint(top, `<div class="topbar">${menu}<h2>Client review</h2><span class="spacer"></span><span class="cp-sync">Copy the message, send it to the client, then mark it approved</span></div>`);
    wkLoad(); paint(content, copyPage('client')); return;
  }
  if (r.page === 'review') {
    if (!isAdmin()) { go('#/mine'); return; }
    paint(top, `<div class="topbar">${menu}<h2>Emails to review</h2><span class="spacer"></span><span class="tabs seg">${[['', 'All'], ['main', 'Main brands'], ['ltv', 'LTV Lab']].map(([k, l]) => `<button data-rgroup="${k}" class="${(S.reviewGroup || '') === k ? 'on' : ''}">${l}</button>`).join('')}</span></div>`);
    wkLoad(); paint(content, copyPage('review')); return;
  }
  if (r.page === 'upload') {
    if (!isAdmin()) { go('#/mine'); return; }
    paint(top, `<div class="topbar">${menu}<h2>Emails to upload</h2><span class="spacer"></span><span class="tabs seg">${[['', 'All'], ['main', 'Main brands'], ['ltv', 'LTV Lab']].map(([k, l]) => `<button data-rgroup="${k}" class="${(S.reviewGroup || '') === k ? 'on' : ''}">${l}</button>`).join('')}</span></div>`);
    wkLoad(); paint(content, copyPage('upload')); return;
  }
  if (r.page === 'sched') {
    if (!isAdmin()) { go('#/mine'); return; }
    paint(top, `<div class="topbar">${menu}<h2>Emails to schedule</h2><span class="spacer"></span><span class="cp-sync">Uploaded to Klaviyo, waiting for you to schedule</span></div>`);
    wkLoad(); paint(content, copyPage('sched')); return;
  }
  if (r.page === 'work') {
    const who = wkWho(); const p = S.profiles.find((x) => x.id === who);
    if (!isAdmin() && r.id && r.id !== S.me.id) { go('#/work'); return; }   // a designer only ever sees their own dashboard
    if (isAdmin() && !r.id) { const first = S.profiles.find((x) => x.active && x.role !== 'admin'); if (first) { go('#/work/' + first.id); return; } }
    paint(top, `<div class="topbar">${menu}<h2>${esc(isAdmin() ? (p?.name || 'Designer') + "'s dashboard" : 'My dashboard')}</h2><span class="spacer"></span>${isAdmin() ? `<button class="btn small primary" data-cp="link" title="Send this to ${esc(p?.name || 'them')}: it opens their own dashboard after they sign in">Copy link for ${esc(p?.name || 'designer')}</button>` : ''}<span class="cp-sync">${isAdmin() ? 'Only you and ' + esc(p?.name || 'them') + ' can see this' : 'Only you and your admin can see this'}</span></div>`);
    wkLoad(); paint(content, copyPage('work')); return;
  }
  if (r.page === 'copy') {
    if (!isAdmin()) { go('#/mine'); return; }
    if (S.cpSync === undefined) cpLoad();
    paint(top, `<div class="topbar">${menu}<h2>Copy needed</h2><span class="spacer"></span><span class="cp-sync">Last synced ${esc(cpSynced())}</span></div>`);
    paint(content, copyPage()); return;
  }
  if (r.page === 'performance') {
    if (!isAdmin()) { go('#/mine'); return; }
    if (!S.perf) perfLoad();
    paint(top, `<div class="topbar">${menu}<h2>Performance</h2><span class="spacer"></span><button class="btn small ghost" data-pf="settings">Red flag rules</button> <button class="btn small primary" data-pf="refresh" ${S.perfBusy ? 'disabled' : ''}>${S.perfBusy ? esc(S.perfBusy) : 'Refresh now'}</button></div>
      <div class="subline"><span>Klaviyo email numbers, read only. Pulled every day at 6 AM Qatar time. Only you can see this page.</span></div><div class="toolbar" style="padding-top:8px"></div>`);
    paint(content, perfPage()); return;
  }
  if (r.page === 'dashboard') {
    if (!isAdmin()) { go('#/mine'); return; }
    paint(top, `<div class="topbar">${menu}<h2>Dashboard</h2><span class="spacer"></span>
      <span class="tabs seg">${[['', 'All brands'], ['main', 'Main brands'], ['ltv', 'LTV Lab brands']].map(([k, l]) => `<button data-dash="${k}" class="${S.dashGroup === k ? 'on' : ''}">${l}</button>`).join('')}</span></div>
      <div class="subline"><span>Live numbers for ${S.dashGroup === 'ltv' ? 'LTV Lab brands only' : S.dashGroup === 'main' ? 'main brands only' : 'all brands'}. Only admins can see this page.</span></div><div class="toolbar" style="padding-top:8px"></div>`);
    paint(content, dashboardPage()); return;
  }
  if (r.page === 'mine' && isAdmin()) {
    paint(top, `<div class="topbar mt-top">${menu}<h2>${mtTitle()}</h2><span class="spacer"></span><button class="btn ghost" data-act="newTask" title="New task (N)">New task</button></div>`);
    paint(content, todoPage()); mtLoad(); return;
  }
  let title = 'Due soon'; let sub = '';
  if (r.page === 'all') title = S.f.when === 'week' ? 'Sending in the next 7 days' : !['open', 'all', 'archived'].includes(S.f.status) && !doneKeys().has(S.f.status) ? statusOf(S.f.status).label : 'All tasks';
  if (r.page === 'mine') title = 'My tasks';
  const withHero = r.page === 'today' || r.page === 'mine';
  if (r.page === 'brand') {
    const b = brandOf(r.id);
    if (!b) { paint(top, `<div class="topbar">${menu}<h2>Brand not found</h2></div>`); paint(content, ''); return; }
    title = b.name;
    const ext = (u, label, strong) => { const s = safeUrl(u); return s ? `<a class="ext ${strong ? 'strong' : ''}" href="${esc(s)}" target="_blank" rel="noopener">${strong ? ICON.notion : ''}${label} ↗</a>` : ''; };
    sub = `<span class="badge">${b.brand_group === 'ltv' ? 'LTV Lab' : b.brand_group === 'other' ? 'Other' : 'Main brand'}</span>${ext(b.notion_url, 'Notion brain', true) || '<span>No Notion link yet</span>'}${safeUrl(b.copy_dir_url) ? `<a class="ext strong" href="${esc(safeUrl(b.copy_dir_url))}" target="_blank" rel="noopener">${ICON.lines}Email copy directory ↗</a>` : ''}${ext(b.figma_url, 'Figma file')}${ext(b.website_url, 'Website')}${ext(b.klaviyo_url, 'Klaviyo')}${ext(b.calendar_url, 'Calendar')}
      <a href="#/brand/${b.id}" class="ext strong" data-act="copyBrandLink" data-id="${b.id}" title="Copy a link to this brand's tasks">${ICON_LINK}Copy link</a>
      ${isAdmin() ? `<a href="#" class="ext" data-act="brandMenu" data-id="${b.id}">Brand options</a>` : ''}`;
  }
  paint(top, `<div class="topbar ${withHero ? 'slim' : ''}">${menu}${r.page === 'brand' ? brandLogo(brandOf(r.id), 30) : ''}<h2>${esc(title)}</h2><span class="spacer"></span>
    <button class="btn primary" data-act="newTask" title="New task (N)">New task</button></div>${sub ? `<div class="subline">${sub}</div>` : ''}${withHero ? '' : filterBar(r.page !== 'brand')}`);
  // on the two home pages the greeting and filters scroll with the list
  const head = withHero ? hero(r.page) + filterBar(true) : '';
  if (S.f.status === 'archived' && !S.archivedLoaded) { paint(content, head + '<div class="empty">Loading archived tasks…</div>'); loadArchived().then(render).catch((e) => toast(errMsg(e), { error: true })); return; }
  const list = visibleTasks();
  const showOlder = !S.olderDoneLoaded && S.f.status !== 'open' && S.f.status !== 'archived' && r.page !== 'today';
  const older = showOlder ? `<div style="text-align:center;margin-top:24px"><button class="btn small ghost" data-act="older">Show tasks completed more than ${DONE_WINDOW_DAYS} days ago</button></div>` : '';
  const doneShown = doneKeys().has(S.f.status) ? list.filter(isDone) : [];
  const banner = S.f.status === 'archived'
    ? `<div class="banner">Archived tasks are hidden everywhere else. Open one to restore it, or select several and press Restore.</div>`
    : doneShown.length && isAdmin() ? `<div class="banner">${doneShown.length} done task${doneShown.length > 1 ? 's' : ''} shown. <button class="btn small" data-act="archiveDone">Archive all of them</button></div>` : '';
  if (S.view === 'calendar' && S.f.status !== 'archived') { paint(content, head + banner + calendarView(list)); return; }
  if (!list.length && hasFilters()) { paint(content, `${head}${banner}<div class="empty">No tasks match your filters.<br><br><button class="btn small" data-act="clearFilters">Clear filters</button></div>${older}`); return; }
  if (!list.length) { paint(content, `${head}${banner}<div class="empty">${r.page === 'today' ? 'Nothing overdue, due today or tomorrow.' : S.f.status === 'archived' ? 'Nothing archived.' : 'No tasks here.'}</div>${S.view === 'board' || S.f.status === 'archived' ? '' : `<div class="group">${qaddRow(S.group === 'status' ? 's:copy_needed' : 'd:none')}</div>`}${older}`); return; }
  paint(content, head + banner + (S.view === 'board' && S.f.status !== 'archived' ? boardView(list) : listView(list)) + older);
}

const collapsed = new Set(JSON.parse(localStorage.getItem('pm.collapsed') || '[]'));
function isClosed(key) {
  const k = S.route.page + ':' + key;
  if (collapsed.has(k)) return true;
  return key === '!late' && S.route.page === 'all' && !collapsed.has('open:' + k);
}
function toggleGroup(key) {
  const k = S.route.page + ':' + key;
  const closedNow = isClosed(key);
  collapsed.delete(k); collapsed.delete('open:' + k);
  if (!closedNow) collapsed.add(k); else if (key === '!late') collapsed.add('open:' + k);
  localStorage.setItem('pm.collapsed', JSON.stringify([...collapsed]));
  render();
}

function listView(list) {
  const showBrand = S.route.page !== 'brand';
  const byStatus = S.group === 'status' && S.route.page !== 'today';
  const arch = S.f.status === 'archived';
  S.groupIds = new Map();
  return groupTasks(list).map((g) => { S.groupIds.set(g.key, g.items.map((t) => t.id)); const allSel = g.items.every((t) => S.sel.has(t.id));
    return `<div class="group ${isClosed(g.key) ? 'closed' : ''}">
    <div class="group-head ${g.cls || ''}" data-toggle="${esc(g.key)}" ${byStatus && !arch ? `data-drop-status="${esc(g.key)}"` : ''}><span class="chev">▾</span>${esc(g.label)} <span class="n">${g.items.length}</span>
      <button class="list-more" data-act="listMenu" data-id="${esc(g.key)}" title="List options" aria-label="List options">⋯</button></div>
    <div class="rows">${g.items.map((t) => `<div class="row ${S.route.task === t.id ? 'sel' : ''} ${S.sel.has(t.id) ? 'picked' : ''}" data-open="${t.id}" ${arch ? '' : `data-drag="${t.id}"`}>
      <button class="pick" data-pick="${t.id}" aria-label="Select task"></button>
      ${dot(t, !arch)}
      <span class="title" title="${esc(t.title)}">${esc(cleanTitle(t))}${stepLine(t)}</span>
      ${linkBtn(t)}
      ${kind(t)}${flag(t.priority)}
      <span class="meta">
        ${showBrand ? `<span class="brand">${brandLogo(brandOf(t.brand_id), 16)}<span>${esc(brandOf(t.brand_id)?.name || '')}</span></span>` : ''}
        ${dueDate(t) ? `<span class="when due ${dueCls(t)}" title="Due date: the designer finishes by this day">Due ${esc(fmtDueDay(t))}</span><span class="sends" title="Send date">${sendDate(t) ? 'Sends ' + esc(fmtSend(t, true)) : ''}</span>`
          : `<span class="when ${sendLate(t) ? 'late' : ''}">${esc(fmtSend(t, true))}</span><span class="sends"></span>`}
        <span class="who">${avatars(t.assignees)}</span>
      </span>
    </div>`).join('')}${arch ? '' : qaddRow(byStatus ? 's:' + g.key : 'd:' + g.key)}</div></div>`; }).join('');
}

function boardView(list) {
  const doneSet = doneKeys();
  S.groupIds = new Map();
  const cols = [...S.statuses].sort((a, b) => a.position - b.position).filter((s) => s.key !== COPY)
    .filter((s) => S.f.status === 'all' || S.f.status === s.key || (S.f.status === 'open' && !s.is_done) || (doneSet.has(S.f.status) && s.is_done))
    .filter((s) => !s.brand_group || (S.route.page === 'brand' ? brandOf(S.route.id)?.brand_group === s.brand_group && (s.key !== CLIENT || brandOf(S.route.id)?.client_review) : list.some((t) => t.status === s.key) || S.f.bgroup === s.brand_group));
  return `<div class="board">${cols.map((s) => {
    const items = list.filter((t) => t.status === s.key);
    S.groupIds.set(s.key, items.map((t) => t.id));
    return `<div class="col" data-col="${esc(s.key)}"><div class="col-head"><span class="dot ${s.is_done ? 'full' : ''}" style="--c:${esc(s.color)}"></span>${esc(s.label)} <span class="n">${items.length}</span><button class="list-more" data-act="listMenu" data-id="${esc(s.key)}" title="List options" aria-label="List options">⋯</button></div>
      <div class="col-body">${items.map((t) => { const cover = coverUrl(t.cover_path); return `<div class="card ${S.route.task === t.id ? 'sel' : ''}" data-open="${t.id}" data-drag="${t.id}">
        ${t.cover_path ? `<div class="cover">${cover ? `<img src="${esc(cover)}" alt="Design preview" loading="lazy" draggable="false">` : ''}</div>` : ''}
        ${kind(t)}
        <div class="t">${flag(t.priority)} ${esc(cleanTitle(t))}</div>${stepLine(t)}
        ${S.route.page === 'brand' ? '' : `<span class="brand">${brandLogo(brandOf(t.brand_id), 14)}${esc(brandOf(t.brand_id)?.name || '')}</span>`}
        ${cardFoot(t)}${linkBtn(t)}</div>`; }).join('')}</div>
      ${qaddRow('s:' + s.key)}</div>`;
  }).join('')}</div>`;
}

// ---------------------------------------------------------------- drawer
// The two links a designer needs. The task's own field first, otherwise the one written in the description.
const tidyUrl = (u) => safeUrl(String(u || '').replace(/\\/g, '').replace(/[*)\].,;]+$/, ''));
const briefLinks = (t, re) => String(t.description || '').replace(/\\/g, '').split('\n').flatMap((line) => (line.match(re) || []).map((url) => ({ url, line })));
const copyLinkOf = (t) => tidyUrl(t.copy_doc_url || briefLinks(t, /https:\/\/docs\.google\.com\/document\/[^\s)\]<>"]+/g).filter((x) => /copy/i.test(x.line) && !/calendar|directory/i.test(x.line)).pop()?.url);
const figmaLinkOf = (t) => tidyUrl(t.figma_url || briefLinks(t, /https:\/\/(?:www\.)?figma\.com\/design\/[^\s)\]<>"]*node-id=[^\s)\]<>"]+/g)[0]?.url);
const ICON_PEN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M11 2.5l2.5 2.5-8 8H3v-2.500z"/><path d="M9.500 4l2.5 2.5"/></svg>';
// one of the two big buttons, with its own Edit button; editing happens right where the button was
function linkSlot(url, field, label, icon, ph) {
  if (S.editLink === field) {
    return `<form class="main-edit" data-linkform="${field}"><input class="input" name="url" data-keep="${field}" placeholder="${ph}" aria-label="${label} link" autocomplete="off" value="${esc(S.linkDraft ?? url)}">
      <button class="btn small primary" type="submit">Save</button><button class="btn small ghost" type="button" data-act="cancelLink">Cancel</button></form>`;
  }
  if (!url) return `<div class="main-slot"><button class="main-link missing" data-act="editLink" data-field-name="${field}">${icon}Add ${label} link</button></div>`;
  return `<div class="main-slot"><a class="main-link" href="${esc(url)}" target="_blank" rel="noopener">${icon}${label === 'Figma' ? 'Figma design' : label === 'Klaviyo' ? 'Klaviyo draft' : 'Copy doc'}<span>↗</span></a><button class="link-edit" data-act="editLink" data-field-name="${field}" title="Change the ${label} link" aria-label="Change the ${label} link">${ICON_PEN}Edit</button></div>`;
}
async function saveLink(field, value) {
  const id = S.route.task; const t = getTask(id); if (!t) return;
  const v = value.trim();
  if (!isUrlOrEmpty(v)) { toast('Links must start with https://', { error: true }); return; }
  const old = field === 'figma_url' ? figmaLinkOf(t) : field === 'copy_doc_url' ? copyLinkOf(t) : null;
  const patch = { [field]: v || null };
  // keep the description in step, so it never shows the old link
  const text = String(t.description || '');
  if (v && old && v !== old && text.includes(old)) patch.description = text.split(old).join(v);
  S.editLink = null; S.linkDraft = undefined;
  if (await updateTask(id, patch)) toast('Link saved');
  render();
}

function renderDrawer() {
  const el = document.getElementById('drawer');
  const id = S.route.task;
  if (!id) { paint(el, ''); el.dataset.task = ''; return; }
  if (S.route.page === 'personal') { renderPersonalTask(el); return; }
  const t = getTask(id);
  if (!t) {
    paint(el, `<div class="drawer-bg" data-act="closeTask"></div><div class="drawer"><div class="drawer-head"><span class="crumb"></span><button class="btn small ghost" data-act="closeTask">Close</button></div>
      <div class="drawer-body"><p class="empty">Loading…</p></div></div>`);
    fetchSingle(id);
    return;
  }
  const keepVals = {};
  if (el.dataset.task === id) el.querySelectorAll('[data-field]').forEach((x) => {
    if (x === document.activeElement || pending.has(id + ':' + x.dataset.field)) keepVals[x.dataset.field] = x.value;
  });
  const wasEditing = el.dataset.task === id && S.editDesc;
  if (el.dataset.task !== id) { S.editDesc = false; S.editLink = null; S.moreOpen = false; S.docOpen = false; }
  if (el.dataset.task !== id) { const fresh = !el.dataset.task; el.className = fresh ? 'opening' : ''; if (fresh) { clearTimeout(renderDrawer.t); renderDrawer.t = setTimeout(() => { el.className = ''; }, 450); } }
  if (el.dataset.task !== id) { el.innerHTML = ''; el._html = null; }
  el.dataset.task = id;
  const b = brandOf(t.brand_id); const next = nextStatus(t); const st = statusOf(t.status);
  const inp = toInputs(t);
  const team = S.profiles.filter((p) => p.active || t.assignees.includes(p.id));
  const qlink = (u, label, icon) => { const s = safeUrl(u); return s ? `<a class="qlink" href="${esc(s)}" target="_blank" rel="noopener">${icon || ''}${label}<span style="color:var(--faint)">↗</span></a>` : ''; };
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`;
  const copyUrl = copyLinkOf(t); const figmaUrl = figmaLinkOf(t);
  paint(el, `<div class="drawer-bg" data-act="closeTask"></div>
  <div class="drawer" role="dialog" aria-label="Task">
    <div class="drawer-head">
      <button class="status-btn" data-act="statusMenu" data-id="${t.id}">${dot(t, false)}${esc(st.label)} <span class="caret">▾</span></button>
      <span class="crumb"><a href="#/brand/${t.brand_id}">${esc(b?.name || 'No brand')}</a><span class="saved" id="saved"></span></span>
      <button class="btn small link-main" data-act="copyLink" data-id="${t.id}">${ICON_LINK}Copy link</button>
      <button class="btn small ghost x-more" data-act="taskMore" aria-label="More options" title="More options">⋯</button><button class="btn small ghost xm" data-act="dupTask" data-id="${t.id}">Duplicate</button>
      ${!isAdmin() ? '' : t.archived ? `<button class="btn small xm" data-act="restoreTask" data-id="${t.id}">Restore</button>` : `<button class="btn small ghost xm" data-act="archiveTask" data-id="${t.id}">Archive</button>`}
      ${isAdmin() ? `<button class="btn small ghost danger xm" data-act="deleteTask" data-id="${t.id}">Delete</button>` : ''}
      <button class="btn small ghost x-close" data-act="closeTask" aria-label="Close" title="Close">✕</button></div>
    <div class="drawer-cols">
    <div class="drawer-body t-main">
      ${t.archived ? `<div class="banner" style="margin:0 0 14px">This task is archived. ${isAdmin() ? 'Restore it to bring it back to the lists.' : 'Ask your admin if it should come back.'}</div>` : ''}
      <div class="name-row"><textarea class="title-top" rows="1" data-field="title" data-keep="title" maxlength="500" aria-label="Task name" title="Click to edit the name" spellcheck="false">${esc(t.title)}</textarea><button class="btn small copy-name" data-act="copyName" data-id="${t.id}" title="Copy the name">Copy name</button></div>
      <div class="fld-cap">Labels</div>
      <div class="tag-row">
        <select class="tag-pick ${TYPE_TAG[t.type]?.[1] || ''}" data-field="type" title="Type">${S.types.map((x) => opt(x.key, x.label, t.type)).join('')}</select>
        <select class="tag-pick ${t.category === 'flow' ? 'tag-flow' : ''}" data-field="category" title="Campaign or flow">${opt('campaign', 'Campaign', t.category || '')}${opt('flow', 'Flow', t.category || '')}${opt('', 'Not an email', t.category || '')}</select>
        ${labelsOf(t).map((l) => `<button class="tag label" style="--l:${safeColor(l.color)}" data-act="toggleTag" data-id="${l.id}" title="Remove this tag">${esc(l.name)} ✕</button>`).join('')}
        <button class="tag add" data-act="tagMenu">+ Tag</button>
      </div>

      <div class="next-row">
        ${next && !needsApproval(t, next) ? `<button class="btn primary small" data-act="setStatus" data-id="${t.id}" data-status="${esc(next)}">${t.status === CLIENT ? 'Client approved → ' + esc(statusOf(next).label) : isReviewable(t) ? 'Approve → ' + esc(statusOf(next).label) : 'Move to ' + esc(statusOf(next).label) + ' →'}</button>` : ''}
        ${isReviewable(t) || t.status === CLIENT ? (isAdmin() ? `<button class="btn small" data-act="needsChanges" data-id="${t.id}">Needs changes</button>` : `<span class="wait-note">${t.status === CLIENT ? 'Waiting for the client' : 'Waiting for review'}</span>`) : ''}
      </div>

      <div class="main-links">
        ${linkSlot(copyUrl, 'copy_doc_url', 'copy doc', ICON.lines, 'Paste the Google Doc link')}
        ${linkSlot(figmaUrl, 'figma_url', 'Figma', ICON.image, 'Paste the Figma link')}
        ${isAdmin() && (t.klaviyo_url || ['upload_to_klaviyo', READY].includes(t.status)) ? linkSlot(t.klaviyo_url || '', 'klaviyo_url', 'Klaviyo', ICON.ext, 'Paste the Klaviyo link') : ''}
      </div>

      <div class="fields">
        <div class="fld"><div class="fld-cap">Send date</div><span class="time-pair"><input type="date" data-field="send_date" value="${inp.date}"><input type="time" data-field="send_time" value="${inp.time}" ${inp.date ? '' : 'disabled'}></span></div>
        <div class="fld"><div class="fld-cap">Due date</div><span class="time-pair"><input type="date" data-field="due_date" class="due-input ${dueCls(t)}" value="${t.due_at ? toInputs({ send_at: t.due_at, send_time_set: false }).date : ''}"></span><span class="due-note">${dueNote(t)}</span></div>
      </div>
      <div class="fld wide"><div class="fld-cap">Members</div><div class="people">${team.map((p) => `<label class="${t.assignees.includes(p.id) ? 'on' : ''}"><input type="checkbox" data-assign="${p.id}" ${t.assignees.includes(p.id) ? 'checked' : ''}><span class="av">${esc(initials(p.name))}</span>${esc(p.name.split(' ')[0])}</label>`).join('')}</div></div>

      <div class="section-title"><i class="sico">${ICON.lines}</i>Description <button class="btn small ghost" data-act="toggleDesc">${wasEditing ? 'Done' : 'Edit'}</button></div>
      ${wasEditing
        ? `<textarea class="input" data-field="description" data-keep="desc" placeholder="Brief, subject lines, copy, notes for the designer…">${esc(t.description)}</textarea>`
        : `<div class="doc ${(t.description || '').length > 500 && !S.docOpen ? 'clamped' : ''}">${renderDoc(t.description)}</div>${(t.description || '').length > 500 ? `<button class="show-more" data-act="docMore">${S.docOpen ? '︿ Show less' : '﹀ Show more'}</button>` : ''}`}

      <div class="section-title"><i class="sico">${ICON.image}</i>Design preview <span class="head-actions"><button class="btn small ghost" data-act="pickCover">${t.cover_path ? 'Replace' : 'Add image'}</button>${t.cover_path ? `<button class="btn small ghost" data-act="removeCover" data-id="${t.id}">Remove</button>` : ''}</span><input type="file" id="coverFile" accept="image/*" hidden></div>
      ${t.cover_path ? `<div class="preview">${coverUrl(t.cover_path) ? `<a href="${esc(coverUrl(t.cover_path))}" target="_blank" rel="noopener" title="Open full size"><img src="${esc(coverUrl(t.cover_path))}" alt="Design preview"></a>` : '<span>Loading preview…</span>'}</div>` : ''}

      ${dcShown() && typeOf(t.type).needs_design && !t.archived ? dcTaskLine(t) : ''}

      <button class="more-toggle" data-act="moreDetails" aria-expanded="${S.moreOpen ? 'true' : 'false'}">${S.moreOpen ? '▾' : '▸'} More details</button>
      <div class="more-box" ${S.moreOpen ? '' : 'hidden'}>
        <div class="props">
          <div class="k">Priority</div><div class="v"><select data-field="priority">${opt('', 'None', t.priority || '')}${PRIORITIES.map((p) => opt(p[0], p[1], t.priority)).join('')}</select></div>
          <div class="k">Brand</div><div class="v"><select data-field="brand_id">${S.brands.filter((x) => !x.archived || x.id === t.brand_id).map((x) => opt(x.id, x.name, t.brand_id)).join('')}</select></div>
        </div>
        <div class="quick-links">${qlink(b?.figma_url, 'Brand Figma')}${qlink(b?.notion_url, 'Notion brain', ICON.notion)}${qlink(b?.copy_dir_url, 'Copy directory', ICON.lines)}${qlink(b?.klaviyo_url, 'Klaviyo')}</div>
      </div>
    </div>
    <aside class="t-side" id="extras"></aside>
    </div>
  </div>`);
  for (const [f, v] of Object.entries(keepVals)) { const x = el.querySelector(`[data-field="${f}"]`); if (x) x.value = v; }
  autoGrow(el.querySelector('.title-top'));
  renderDrawerExtras();
  setSaved();
}

const fetching = new Set();
async function fetchSingle(id) {
  if (fetching.has(id)) return; fetching.add(id);
  try { await fetchSingleNow(id); } finally { fetching.delete(id); }
}
async function fetchSingleNow(id) {
  const { data, error } = await sb.from('tasks').select('*').eq('id', id).maybeSingle();
  if (error) { toast(errMsg(error), { error: true }); return; }
  if (data && !mineOnly(data)) { if (S.route.task === id) { toast('That task belongs to someone else.', { error: true }); closeTask(); } }
  else if (data) { (data.archived ? S.archived : S.tasks).set(id, data); render(); }
  else if (S.route.task === id) { toast('That task was deleted or archived.', { error: true }); closeTask(); }
}

function renderDrawerExtras() {
  const box = document.getElementById('extras'); if (!box) return;
  const draft = S.cdraft || '';
  const actLine = (a) => {
    let what = a.kind;
    if (a.kind === 'created') what = 'created this task';
    if (a.kind === 'status') what = `moved it from ${statusOf(a.detail.from).label} to ${statusOf(a.detail.to).label}`;
    if (a.kind === 'assignees') what = `assigned ${(a.detail.to || []).map(pname).join(', ') || 'nobody'}`;
    if (a.kind === 'send_at') what = a.detail.to ? `set the send date to ${new Date(a.detail.to).toLocaleString()}` : 'removed the send date';
    return `<div class="act">${esc(a.actor ? pname(a.actor) : 'Automatic')} ${esc(what)} · ${esc(ago(a.created_at))}</div>`;
  };
  const ae = document.activeElement; const typing = ae && (ae.id === 'cbody' || ae.id === 'cedit') ? ae.id : ''; const caret = typing ? [ae.selectionStart, ae.selectionEnd] : null;
  const feed = [...S.comments.map((c) => ({ at: c.created_at, c })), ...(S.showActivity ? S.activity.map((x) => ({ at: x.created_at, x })) : [])]
    .sort((p, q) => String(q.at).localeCompare(String(p.at)));
  paint(box, `<div class="side-title"><b>${ICON.chat}Comments and activity</b><button class="btn small ghost" data-act="toggleActivity">${S.showActivity ? 'Hide history' : 'Show history'}</button></div>
    <form class="comment-form" id="cform"><textarea class="input" id="cbody" data-keep="cbody" placeholder="Write a comment, or paste a screenshot…" rows="2"></textarea>
      ${S.cfiles.length ? `<div class="pending">${S.cfiles.map((f, i) => `<span class="file">${ICON.clip}<span>${esc(f.name || 'screenshot.png')}</span><small>${fileSize(f.size)}</small><button type="button" data-act="unpickFile" data-id="${i}" title="Remove">✕</button></span>`).join('')}</div>` : ''}
      <div class="comment-actions"><button type="button" class="btn small ghost attach" data-act="pickFiles">${ICON.clip}Attach</button><input type="file" id="cfile" multiple hidden><button class="btn primary small" type="submit">Send</button></div></form>
    ${feed.map(({ c, x }) => c
      ? `<div class="comment"><span class="av tone" style="${avatarTone(cname(c))}">${esc(initials(cname(c)))}</span><div style="flex:1;min-width:0">
          <div class="by"><b>${esc(cname(c))}</b><span title="${esc(new Date(c.created_at).toLocaleString())}">${esc(ago(c.created_at))}${c.edited_at ? ' · edited' : ''}</span></div>
          ${S.editComment === c.id
            ? `<textarea class="input" id="cedit" data-keep="cedit" rows="3">${esc(S.editDraft)}</textarea>${attachmentsHtml((c.attachments || []).filter((f) => !S.editDropped.has(f.path)), true)}
               <div class="comment-actions start"><button class="btn small primary" data-act="saveComment" data-id="${c.id}">Save</button><button class="btn small ghost" data-act="cancelComment">Cancel</button></div>`
            : `${c.body ? `<div class="bubble body">${linkify(c.body)}</div>` : ''}${attachmentsHtml(c.attachments)}
               <div class="comment-links">${c.author === S.me.id ? `<button class="link-btn edit" data-act="editComment" data-id="${c.id}">Edit</button>` : ''}${c.author === S.me.id || isAdmin() ? `<button class="link-btn" data-act="delComment" data-id="${c.id}">Delete</button>` : ''}</div>`}</div></div>`
      : actLine(x)).join('') || '<div class="act">No comments yet.</div>'}`);
  const area = box.querySelector('#cbody'); if (area && area.value !== draft) area.value = draft;
  if (typing) { const c = document.getElementById(typing); if (c) { c.focus(); try { c.setSelectionRange(...caret); } catch {} } }
}
function linkify(text) {
  return esc(text).replace(/https?:\/\/[^\s<>()"']+/g, (u) => { const s = safeUrl(u.replace(/&amp;/g, '&')); return s ? `<a href="${esc(s)}" target="_blank" rel="noopener">${u}</a>` : u; });
}
function autoGrow(el) { if (!el) return; el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; }
function setSaved() {
  const el = document.getElementById('saved'); if (!el) return;
  el.className = 'saved' + (S.saveError ? ' err' : '');
  el.textContent = S.saving ? 'Saving…' : S.dirty.size ? 'Not saved yet, retrying…' : S.saveError ? 'Not saved' : 'All changes saved';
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
window.addEventListener('beforeunload', (e) => { if (pending.size || S.saving || S.dirty.size || ptimers.size) { flushPending(); pflush(); e.preventDefault(); e.returnValue = ''; } });

function saveField(id, field, value) {
  const t = getTask(id); if (!t) return;
  if (field === 'title') {
    const v = value.trim();
    if (!v) { toast('A task needs a title.', { error: true }); repaint(); return; }
    if (v !== t.title) updateTask(id, { title: v }, { noRender: true, keepLocal: true });
    return;
  }
  if (field === 'description' && value !== t.description) updateTask(id, { description: value }, { noRender: true, keepLocal: true });
}

// ---------------------------------------------------------------- admin pages
function teamPage() {
  if (!isAdmin()) return '<div class="empty">Admins only.</div>';
  const rows = [...S.profiles].sort((a, b) => (a.active === b.active ? a.name.localeCompare(b.name) : a.active ? 1 : -1));
  return `<div class="how"><b>How to give someone a login</b><ol>
      <li>Click <b>Add person</b> with their name and email (your 3 designers are already added).</li>
      <li>Open <a href="https://supabase.com/dashboard/project/iixbjrerqunuubtqvqod/auth/users" target="_blank" rel="noopener"><u>Supabase users</u></a>, press <b>Add user</b>, then <b>Create new user</b>. Use the same email, set a temporary password and keep <b>Auto Confirm User</b> ticked.</li>
      <li>Press <b>Copy invite</b> next to them, send it, and send the password in a separate message.</li>
      <li>They sign in, land on <b>My tasks</b> and change the password by clicking their name.</li></ol></div>
  <table class="table"><tr><th>Name</th><th>Email</th><th>Role</th><th>Access</th><th></th></tr>
  ${rows.map((p) => `<tr><td>${esc(p.name)}${p.id === S.me.id ? ' <span class="badge">you</span>' : ''}</td><td>${esc(p.email)}</td>
    <td><select class="input" data-role="${p.id}" style="width:auto">${['member', 'admin'].map((r) => `<option ${p.role === r ? 'selected' : ''} value="${r}">${r === 'admin' ? 'Admin' : 'Team member'}</option>`).join('')}</select></td>
    <td>${p.active ? (p.user_id ? '<span class="badge">Active</span>' : '<span class="badge">Not signed up yet</span>') : '<span class="badge warn">Waiting</span>'}</td>
    <td style="text-align:right;white-space:nowrap">${p.active
      ? (p.id === S.me.id ? '' : `<button class="btn small" data-act="toggleActive" data-id="${p.id}">Remove access</button>`)
      : `<button class="btn small primary" data-act="toggleActive" data-id="${p.id}">Approve</button>`}
      ${p.user_id ? `<button class="btn small ghost" data-act="resetPw" data-id="${p.id}">Set password</button>` : `<button class="btn small" data-act="copyInvite" data-id="${p.id}">Copy invite</button><button class="btn small ghost" data-act="editPerson" data-id="${p.id}">Edit</button>`}</td></tr>`).join('')}
  </table>`;
}

function brandsPage() {
  if (!isAdmin()) return '<div class="empty">Admins only.</div>';
  const cell = (u) => { const s = safeUrl(u); return s ? `<a class="u" href="${esc(s)}" target="_blank" rel="noopener">open ↗</a>` : '<span style="color:var(--faint)">—</span>'; };
  return `<table class="table"><tr><th>Brand</th><th>Group</th><th>Notion brain</th><th>Copy directory</th><th>Figma</th><th>Website</th><th>Klaviyo</th><th>Calendar</th><th>Open</th><th></th></tr>
  ${[...S.brands].sort((a, b) => (a.brand_group || '').localeCompare(b.brand_group || '') || a.name.localeCompare(b.name)).map((b) => `<tr style="${b.archived ? 'opacity:.5' : ''}"><td><a href="#/brand/${b.id}" style="display:inline-flex;gap:10px;align-items:center">${brandLogo(b, 22)}${esc(b.name)}</a>${b.archived ? ' <span class="badge">archived</span>' : ''}</td>
    <td style="color:var(--muted)">${b.brand_group === 'ltv' ? 'LTV Lab' : b.brand_group === 'other' ? 'Other' : 'Main'}</td>
    <td>${safeUrl(b.notion_url) ? cell(b.notion_url) : '<span class="badge warn">missing</span>'}</td><td>${cell(b.copy_dir_url)}</td><td>${cell(b.figma_url)}</td><td>${cell(b.website_url)}</td><td>${cell(b.klaviyo_url)}</td><td>${cell(b.calendar_url)}</td>
    <td>${[...S.tasks.values()].filter((t) => t.brand_id === b.id && t.status !== COPY && !isDone(t)).length}</td>
    <td style="text-align:right;white-space:nowrap"><button class="btn small ghost" data-act="editBrand" data-id="${b.id}">Edit</button><button class="btn small ghost" data-act="${b.archived ? 'unarchiveBrand' : 'archiveBrand'}" data-id="${b.id}">${b.archived ? 'Unarchive' : 'Archive'}</button><button class="btn small ghost danger" data-act="deleteBrand" data-id="${b.id}">Delete</button></td></tr>`).join('')}</table>${toolsBlock()}`;
}

// ---------------------------------------------------------------- design check
// The designer adds the copy and the design; the "design-check" function compares them and lists real errors only.
// Designers see it once the checker is switched on (its key is set in Supabase); admins see it as soon as the function exists.
const dcOn = () => localStorage.getItem('pm.dcon') === '1';
const dcShown = () => dcOn() || (isAdmin() && localStorage.getItem('pm.dcon') === '0');
async function dcPing() {
  const { data } = await sb.functions.invoke('design-check', { body: { ping: true } });
  if (!data || localStorage.getItem('pm.dcon') === (data.on ? '1' : '0')) return;
  localStorage.setItem('pm.dcon', data.on ? '1' : '0'); render();
}
const dcNew = (task) => ({ task: task || '', copy: '', files: [], products: [], busy: false, error: '', res: null, parts: [], done: new Set(), old: null, run: 0 });
const dcS = () => (S.dc ||= dcNew(''));
const DC_KIND = { missing: 'Missing', wrong_words: 'Wrong words', spelling: 'Spelling', fact: 'Wrong fact', product: 'Wrong product', image: 'Image', layout: 'Layout', brand: 'Wrong brand' };

async function dcLatest(id) {
  const { data, error } = await sb.from('design_checks').select('*').eq('task_id', id).order('created_at', { ascending: false }).limit(1);
  if (error) return null;
  S.dcLast ||= new Map(); const row = data[0] || null; const was = S.dcLast.get(id);
  S.dcLast.set(id, row); if ((was?.id || null) !== (row?.id || null)) scheduleRender();
  return row;
}
const dcWhen = (d) => { const x = new Date(d); return x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ', ' + x.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase(); };
function dcTaskLine(t) {
  const c = S.dcLast?.get(t.id); const n = c?.issues?.length || 0;
  return `<div class="dc-line"><span class="dc-dot ${c ? (n ? 'fix' : 'ok') : ''}"></span><span class="dc-line-t"><b>${c ? (n ? `${n} ${n === 1 ? 'issue' : 'issues'} found` : 'No issues found') : 'Design not checked yet'}</b>${c ? `<i>${esc(pname(c.checked_by))}, ${esc(dcWhen(c.created_at))}</i>` : ''}</span><a class="btn small" href="#/check/${t.id}">${c ? 'Open check' : 'Check design'}</a></div>`;
}

const dcTicks = (id) => { try { return new Set(JSON.parse(localStorage.getItem('pm.dcdone') || '{}')[id] || []); } catch { return new Set(); } };
function dcSaveTicks(id, set) {
  if (!id) return;
  let all = {}; try { all = JSON.parse(localStorage.getItem('pm.dcdone') || '{}'); } catch { /* start again */ }
  delete all[id]; all[id] = [...set]; const keys = Object.keys(all); for (const k of keys.slice(0, Math.max(0, keys.length - 40))) delete all[k];
  localStorage.setItem('pm.dcdone', JSON.stringify(all));
}

function dcMount() {
  const id = S.route.id || ''; const d = dcS();
  if (id && id !== d.task && !d.busy) {
    S.dc = { ...dcNew(id) };
    dcLatest(id).then((row) => { if (row && S.dc.task === id && !S.dc.res && !S.dc.busy) { S.dc.old = row; S.dc.res = row; S.dc.done = dcTicks(row.id); dcDraw(); } });
  }
  const box = document.getElementById('dc'); if (box && (!box.firstChild || S.dc !== d)) dcDraw();
}
function dcTaskOptions(d) {
  const list = [...S.tasks.values()].filter((t) => typeOf(t.type).needs_design && !isDone(t) && (t.id === d.task || t.assignees.includes(S.me.id) || isAdmin()) && (t.id === d.task || ['design_needed', 'internal_review', 'design_completed', CLIENT].includes(t.status)))
    .sort((a, b) => String(a.send_at || '9999').localeCompare(String(b.send_at || '9999')));
  return `<option value="">Choose the email</option>` + list.map((t) => `<option value="${t.id}" ${t.id === d.task ? 'selected' : ''}>${esc((brandOf(t.brand_id)?.name || '') + ' · ' + cleanTitle(t))}</option>`).join('');
}
function dcDraw() {
  const box = document.getElementById('dc'); if (!box) return;
  const d = dcS(); const t = getTask(d.task); const keep = document.activeElement?.id === 'dcCopy' ? document.activeElement.selectionStart : null;
  const thumbs = (list, kind) => list.map((f, i) => `<span class="dc-thumb"><img src="${f.url}" alt="${kind === 'files' ? 'Design' : 'Product photo'} ${i + 1}"><button type="button" data-dc="drop" data-kind="${kind}" data-i="${i}" aria-label="Remove picture ${i + 1}" ${d.busy ? 'disabled' : ''}>✕</button></span>`).join('');
  const small = d.files.some((f) => f.bmp.width < 700);
  const doc = t ? safeUrl(copyLinkOf(t)) : '';
  box.innerHTML = `
    <section class="dc-card">
      <label class="dc-lab" for="dcTask">Email <em>so the result is saved on its task</em></label>
      <select id="dcTask" class="input" ${d.busy ? 'disabled' : ''}>${dcTaskOptions(d)}</select>
      <div class="dc-two">
        <div class="dc-col">
          <div class="dc-lab">1. Design</div>
          <button type="button" class="dc-drop ${d.files.length ? 'has' : ''}" data-dc="pick" ${d.busy ? 'disabled' : ''}>${d.files.length ? `<span class="dc-thumbs">${thumbs(d.files, 'files').replace(/<button/g, '<i role="button" tabindex="0"').replace(/<\/button>/g, '</i>')}</span><small>Add another picture</small>` : `${NAV_IC.images}<b>Paste, drop or choose the PNG</b><small>In Figma: right-click the email frame, Copy as PNG, then paste here</small>`}</button>
          ${small ? '<p class="dc-hint warn">This picture is small, so tiny words may be missed. Export it from Figma at 2x.</p>' : ''}
        </div>
        <div class="dc-col">
          <div class="dc-lab">2. Copy ${doc ? `<a href="${esc(doc)}" target="_blank" rel="noopener">Open copy doc ↗</a>` : ''}</div>
          <textarea id="dcCopy" class="input" placeholder="Paste this email's copy from the Google Doc" ${d.busy ? 'disabled' : ''}></textarea>
        </div>
      </div>
      ${d.products.length ? `<div class="dc-prods"><span class="dc-lab">Real product photos</span><span class="dc-thumbs">${thumbs(d.products, 'products')}</span></div>` : ''}
      <input type="file" id="dcFile" accept="image/png,image/jpeg,image/webp" multiple hidden><input type="file" id="dcProd" accept="image/png,image/jpeg,image/webp" multiple hidden>
      <div class="dc-go"><button type="button" class="btn primary" data-dc="run" ${d.busy ? 'disabled' : ''}>${d.busy ? 'Checking…' : d.res && !d.old ? 'Check again' : 'Check design'}</button>
        ${d.products.length < 4 && !d.busy ? '<button type="button" class="btn ghost" data-dc="prod" title="Helps the check spot a wrong product, flavour or size">Add real product photo</button>' : ''}
        ${d.busy ? '<span class="dc-wait" role="status">Reading every word. This takes 1 to 3 minutes, so keep this page open.</span>' : ''}</div>
      ${d.error ? `<p class="dc-err" role="alert">${esc(d.error)}</p>` : ''}
    </section>
    <div id="dcRes" aria-live="polite">${d.res && !d.busy ? dcResult(d) : ''}</div>`;
  const ta = box.querySelector('#dcCopy'); ta.value = d.copy; if (keep !== null) { ta.focus(); ta.setSelectionRange(keep, keep); }
  dcCrops();
}
// mark only the words that differ, so a small change is easy to see
function dcDiff(text, other) {
  const a = text.split(/(\s+)/); const b = other.split(/(\s+)/); if (!other || text === other) return esc(text);
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const mid = a.slice(i, a.length - j).join(''); if (!mid.trim() || (!i && !j)) return esc(text);
  return `${esc(a.slice(0, i).join(''))}<mark>${esc(mid)}</mark>${esc(a.slice(a.length - j).join(''))}`;
}
function dcResult(d) {
  const list = d.res.issues || []; const n = list.length; const left = n - [...d.done].filter((i) => i < n).length; const no = d.res.could_not_check || [];
  const head = !n ? ['ok', 'No issues found', no.length ? 'Look at the points below yourself, then send it for review.' : 'Have one last look yourself, then send it for review.']
    : !left ? ['ok', 'All ticked off', 'Export the fixed design and check it one more time.'] : ['fix', `${left} ${left === 1 ? 'thing' : 'things'} to fix`, n === left ? 'Fix each one in Figma and tick it off.' : `${n - left} of ${n} done.`];
  return `<section class="dc-res"><header class="dc-head ${head[0]}"><span class="dc-dot ${head[0]}"></span><div><h3>${head[1]}</h3><p>${head[2]}</p></div>${d.old ? `<small>Checked ${esc(dcWhen(d.old.created_at))}</small>` : ''}</header>
    <ol class="dc-list">${list.map((x, i) => `<li class="${d.done.has(i) ? 'done' : ''}">
      <button type="button" class="dc-tick" role="checkbox" aria-checked="${d.done.has(i)}" aria-label="Fixed: ${esc(x.where)}" data-dc="tick" data-i="${i}"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.500 8.500l3 3 6-7"/></svg></button>
      <div class="dc-body"><div class="dc-where"><b>${i + 1}. ${esc(x.where)}</b><span class="dc-kind">${DC_KIND[x.kind] || 'Fix'}</span></div>
        <p class="dc-fix">${esc(x.fix || x.problem)}</p>
        ${x.now || x.should_be ? `<dl class="dc-words">${x.now ? `<dt>Now</dt><dd class="was"><span>${dcDiff(x.now, x.should_be)}</span></dd>` : ''}${x.should_be ? `<dt>${x.now ? 'Change to' : 'Add'}</dt><dd class="to"><span>${dcDiff(x.should_be, x.now)}</span><button type="button" class="dc-copy" data-dc="copy" data-i="${i}">Copy</button></dd>` : ''}</dl>` : x.fix ? `<p class="dc-why">${esc(x.problem)}</p>` : ''}
      </div>
      ${d.parts.length ? `<button type="button" class="dc-crop" data-dc="zoom" data-i="${i}" aria-label="See this spot bigger"><canvas data-crop="${i}"></canvas></button>` : ''}</li>`).join('')}</ol>
    ${no.length ? `<div class="dc-no"><b>Please check by eye</b><ul>${no.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></div>` : ''}</section>`;
}
// the spot in the design where the issue is
function dcSpot(x) {
  const p = dcS().parts[Math.min(dcS().parts.length, Math.max(1, x.part)) - 1]; if (!p) return null;
  const a = Math.min(x.top, x.bottom) / 1000; const b = Math.max(x.top, x.bottom) / 1000; const pad = p.bmp.width * 0.05; const min = p.bmp.width * 0.42;
  let y = p.y + a * p.h - pad; let h = (b - a) * p.h + pad * 2;
  if (h < min) { y -= (min - h) / 2; h = min; }
  h = Math.min(h, p.bmp.height); y = Math.max(0, Math.min(p.bmp.height - h, y));
  return { bmp: p.bmp, y, h };
}
function dcPaintSpot(cv, x, width) {
  const s = dcSpot(x); if (!s) return;
  cv.width = Math.min(width, s.bmp.width); cv.height = Math.round(s.h * cv.width / s.bmp.width);
  cv.getContext('2d').drawImage(s.bmp, 0, s.y, s.bmp.width, s.h, 0, 0, cv.width, cv.height);
}
function dcCrops() { const d = dcS(); document.querySelectorAll('#dcRes canvas[data-crop]').forEach((cv) => dcPaintSpot(cv, d.res.issues[+cv.dataset.crop], 480)); }

async function dcAdd(list, kind) {
  const d = dcS(); if (d.busy) return;
  const pics = [...list].filter((f) => f && /^image\/(png|jpe?g|webp)$/.test(f.type)); if (!pics.length) { d.error = 'That is not a picture. Use a PNG or JPG.'; dcDraw(); return; }
  d.error = '';
  for (const f of pics) {
    if (kind === 'products' && d.products.length >= 4) break;
    try { const bmp = await createImageBitmap(f); if (d.res && kind === 'files' && !d.fresh) { d.files.forEach((x) => URL.revokeObjectURL(x.url)); d.files = []; d.fresh = true; } d[kind].push({ bmp, url: URL.createObjectURL(f) }); }
    catch { d.error = 'This picture could not be opened. Export it again from Figma as PNG.'; }
  }
  if (S.dc === d) dcDraw();
}
const dcJpg = async (bmp, y, h, w) => {
  const c = document.createElement('canvas'); c.width = w; c.height = Math.max(1, Math.round(h * w / bmp.width));
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, y, bmp.width, h, 0, 0, c.width, c.height);
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.9)); if (!blob) throw new Error('This picture is too big to read. Export it again at 2x.');
  const url = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });
  return url.slice(url.indexOf(',') + 1);
};
// Long designs are cut into overlapping parts so small words stay sharp.
function dcParts(files) {
  for (let tall = 1.1; ; tall *= 1.25) {
    const out = [];
    for (const { bmp } of files) {
      const h = bmp.width * tall; const step = h - bmp.width * 0.12;
      for (let y = 0; ; y += step) { const hh = Math.min(h, bmp.height - y); out.push({ bmp, y, h: hh }); if (y + hh >= bmp.height - 1) break; }
    }
    if (out.length <= 24 || tall > 6) return out.slice(0, 24);
  }
}
async function dcRun() {
  const d = dcS(); if (d.busy) return;
  const say = (m) => { d.error = m; dcDraw(); };
  if (!d.files.length) return say('Add the design first.');
  if (d.copy.trim().length < 40) return say('Paste the copy first.');
  d.busy = true; d.error = ''; dcDraw();
  try {
    const parts = dcParts(d.files);
    const enc = []; for (const p of parts) enc.push(await dcJpg(p.bmp, p.y, p.h, Math.min(1000, p.bmp.width)));
    const prods = []; for (const p of d.products) prods.push(await dcJpg(p.bmp, 0, p.bmp.height, Math.min(800, p.bmp.width, Math.round(800 * p.bmp.width / p.bmp.height) || 1)));
    // a slow model hands over to the next one: { next } means call again from there
    let data; let step = {};
    for (let n = 0; n < 8; n++) {
      const r = await sb.functions.invoke('design-check', { body: { task_id: d.task || null, copy: d.copy, parts: enc, products: prods, ...step } });
      if (r.error) { let m = ''; try { m = (await r.error.context.json()).error; } catch { /* no answer */ } throw new Error(m || 'The check did not finish. Check your internet and try again.'); }
      if (r.data?.next === undefined) { data = r.data; break; }
      step = { from: r.data.next, limited: r.data.limited };
    }
    if (!Array.isArray(data?.issues)) throw new Error('The check did not finish. Press the button again.');
    d.res = data; d.parts = parts; d.done = new Set(); d.old = null; d.fresh = false;
    if (data.id && d.task) { S.dcLast ||= new Map(); S.dcLast.set(d.task, { id: data.id, task_id: d.task, checked_by: S.me.id, issues: data.issues, could_not_check: data.could_not_check, created_at: new Date().toISOString() }); }
  } catch (e) { d.error = errMsg(e); }
  d.busy = false; if (S.dc !== d) return;
  dcDraw(); if (!d.error) document.getElementById('dcRes')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
document.addEventListener('click', async (e) => {
  const a = e.target.closest?.('[data-dc]'); if (!a) return;
  const d = dcS(); const i = +a.dataset.i; const act = a.dataset.dc; e.preventDefault();
  if (act === 'pick') document.getElementById('dcFile')?.click();
  else if (act === 'prod') document.getElementById('dcProd')?.click();
  else if (act === 'drop') { if (d.busy) return; URL.revokeObjectURL(d[a.dataset.kind][i].url); d[a.dataset.kind].splice(i, 1); dcDraw(); }
  else if (act === 'run') dcRun();
  else if (act === 'tick') { d.done.has(i) ? d.done.delete(i) : d.done.add(i); dcSaveTicks(d.res.id, d.done); document.getElementById('dcRes').innerHTML = dcResult(d); dcCrops(); document.querySelector(`#dcRes [data-dc="tick"][data-i="${i}"]`)?.focus({ preventScroll: true }); }
  else if (act === 'copy') copyText(d.res.issues[i].should_be, 'Copied. Paste it in Figma.');
  else if (act === 'zoom') {
    const m = document.getElementById('modal'); const x = d.res.issues[i];
    m.innerHTML = `<div class="modal-bg" data-act="closeModal"><div class="modal dc-zoom"><h3>${i + 1}. ${esc(x.where)}</h3><canvas></canvas><div class="modal-actions"><button type="button" class="btn" data-act="closeModal">Close</button></div></div></div>`;
    m.querySelector('.modal-bg').addEventListener('mousedown', (ev) => { S.downOnBackdrop = ev.target === ev.currentTarget; });
    dcPaintSpot(m.querySelector('canvas'), x, 1200);
  }
});
document.addEventListener('keydown', (e) => { const a = e.target.closest?.('.dc-thumb i[role=button]'); if (a && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); a.click(); } });
document.addEventListener('input', (e) => { if (e.target.id === 'dcCopy') dcS().copy = e.target.value; });
document.addEventListener('change', (e) => {
  if (e.target.id === 'dcFile' || e.target.id === 'dcProd') { const f = [...e.target.files]; e.target.value = ''; dcAdd(f, e.target.id === 'dcFile' ? 'files' : 'products'); }
  if (e.target.id === 'dcTask') { const d = dcS(); d.task = e.target.value; d.old = null; if (d.res && !d.parts.length) d.res = null; go('#/check' + (d.task ? '/' + d.task : '')); dcDraw(); }
});
document.addEventListener('paste', (e) => {
  if (S.route.page !== 'check' || S.route.task) return;
  const files = [...(e.clipboardData?.files || [])].filter((f) => /^image\//.test(f.type));
  const html = e.clipboardData?.getData('text/html') || ''; const inCopy = e.target.id === 'dcCopy';
  if (files.length && !(inCopy && html && e.clipboardData.getData('text/plain').trim())) { e.preventDefault(); dcAdd(files, 'files'); return; }
  if (!inCopy || !html) return;
  // Google Docs: keep crossed-out words marked as removed, and keep table rows on their own lines
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const cut = [...doc.querySelectorAll('s, strike, del, [style*="line-through"]')].filter((n) => !n.parentElement?.closest('s, strike, del, [style*="line-through"]'));
  if (!cut.length) return;
  e.preventDefault();
  cut.forEach((n) => { if (n.textContent.trim()) n.replaceWith(`[REMOVED: ${n.textContent.trim()}]`); });
  doc.querySelectorAll('style, script').forEach((n) => n.remove());
  doc.querySelectorAll('br').forEach((n) => n.replaceWith('\n')); doc.querySelectorAll('td, th, p, li, tr, h1, h2, h3, h4').forEach((n) => n.append('\n'));
  const text = doc.body.textContent.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); const ta = e.target;
  ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end'); dcS().copy = ta.value;
});
document.addEventListener('drop', (e) => { if (S.route.page === 'check' && !S.route.task && e.dataTransfer?.files?.length) { e.preventDefault(); dcAdd(e.dataTransfer.files, 'files'); } });

// ---------------------------------------------------------------- modals
function modal(html, onSubmit) {
  const el = document.getElementById('modal');
  el.innerHTML = `<div class="modal-bg" data-act="closeModal"><form class="modal" id="mform" novalidate>${html}<div class="form-error" id="merr"></div>
    <div class="modal-actions"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn primary" type="submit">Save</button></div></form></div>`;
  const form = document.getElementById('mform');
  el.querySelector('.modal-bg').addEventListener('mousedown', (ev) => { S.downOnBackdrop = ev.target === ev.currentTarget; });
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
    <label class="field"><span>Title</span><input class="input" name="title" required placeholder="[DEC] 18 // CAMPAIGN // DESIGN // TOPIC // (SEND ON FRI, DEC 18 @ 8 AM GMT)"></label>
    <div class="grid2">
      <label class="field"><span>Kind</span><select class="input" name="category"><option value="campaign">Campaign</option><option value="flow">Flow</option><option value="">Not an email</option></select></label>
      <label class="field"><span>Type</span><select class="input" name="type">${S.types.map((t) => `<option value="${esc(t.key)}">${esc(t.label)}</option>`).join('')}</select></label>
      <label class="field"><span>Status</span><select class="input" name="status">${[...S.statuses].sort((x, y) => (x.key === COPY) - (y.key === COPY) || x.position - y.position).filter((s) => !s.is_done && (isAdmin() || s.key !== COPY)).map((s) => `<option value="${esc(s.key)}">${esc(s.label)}</option>`).join('')}</select></label>
      <label class="field"><span>Send date</span><input class="input" type="date" name="date"></label>
      <label class="field"><span>Send time (optional)</span><input class="input" type="time" name="time"></label>
    </div>
    <label class="field"><span>Assign to</span><select class="input" name="assignee"><option value="">Nobody yet</option>${active.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>`,
  async (fd) => {
    const title = String(fd.get('title') || '').trim();
    if (!fd.get('brand_id')) return 'Choose a brand.';
    if (!title) return 'Give the task a title.';
    const when = fromInputs(fd.get('date'), fd.get('time'));
    const row = { brand_id: fd.get('brand_id'), title, type: fd.get('type'), status: fd.get('status'), ...when, assignees: fd.get('assignee') ? [fd.get('assignee')] : [],
      category: fd.get('category') || null };
    if (!typeOf(row.type).needs_design && statusOf(row.status).design_only) row.status = 'upload_to_klaviyo';
    const why = blockedMove(row, row.status); if (why) return why;
    const { data, error } = await insertTask(row);
    if (error) throw error;
    if (data) { S.tasks.set(data.id, data); openTask(data.id); } else { render(); toast('Task created'); }
  });
}

function brandModal(id) {
  const b = id ? brandOf(id) : {};
  const f = (name, label, ph) => `<label class="field"><span>${label}</span><input class="input" name="${name}" value="${esc(b[name] || '')}" placeholder="${ph}"></label>`;
  modal(`<h3>${id ? 'Edit brand' : 'Add brand'}</h3>
    <label class="field"><span>Name</span><input class="input" name="name" required value="${esc(b.name || '')}"></label>
    <label class="field"><span>Group</span><select class="input" name="brand_group">${GROUPS.map(([k, l]) => `<option value="${k}" ${(b.brand_group || 'main') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    ${f('notion_url', 'Notion brain link', 'https://www.notion.so/…')}${f('copy_dir_url', 'Email copy directory link', 'https://www.notion.so/…')}${f('figma_url', 'Figma file', 'https://www.figma.com/…')}
    ${f('website_url', 'Website', 'https://…')}${f('logo_url', 'Logo image link (square works best)', 'https://…/logo.png')}
    ${f('klaviyo_url', 'Klaviyo account', 'https://www.klaviyo.com/…')}${f('calendar_url', 'Campaign calendar', 'https://docs.google.com/…')}
    <label class="field"><span>Notes for the team</span><textarea class="input" name="notes" style="min-height:70px">${esc(b.notes || '')}</textarea></label>
    <label style="display:flex;gap:8px;align-items:center;margin-bottom:8px"><input type="checkbox" name="client_review" ${b.client_review ? 'checked' : ''}> Client approves emails (adds a Client review step, main brands)</label>
    ${id ? `<label style="display:flex;gap:8px;align-items:center;margin-bottom:8px"><input type="checkbox" name="archived" ${b.archived ? 'checked' : ''}> Archived (hidden from the sidebar)</label>` : ''}`,
  async (fd) => {
    const row = { name: String(fd.get('name') || '').trim(), notes: String(fd.get('notes') || '').trim() || null };
    if (!row.name) return 'Name is required.';
    row.brand_group = fd.get('brand_group') || 'main';
    row.client_review = row.brand_group === 'main' && fd.get('client_review') === 'on';
    for (const k of ['notion_url', 'copy_dir_url', 'figma_url', 'website_url', 'logo_url', 'klaviyo_url', 'calendar_url']) {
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

// phones: Duplicate, Archive and Delete sit behind one ⋯ button
function taskMore(btn) {
  const open = document.querySelector('.popover'); open?.remove(); if (open?.classList.contains('more-pop')) return;
  const box = document.createElement('div'); box.className = 'popover more-pop';
  box.innerHTML = [...btn.parentElement.querySelectorAll('.xm')].map((b) => `<button data-act="${esc(b.dataset.act)}" data-id="${esc(b.dataset.id)}" class="${b.classList.contains('danger') ? 'is-danger' : ''}">${esc(b.textContent)}</button>`).join('');
  document.body.appendChild(box);
  const r = btn.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(r.right - box.offsetWidth, innerWidth - box.offsetWidth - 8)) + 'px'; box.style.top = r.bottom + 6 + 'px';
}
// status popover
function statusMenu(btn, id) {
  document.querySelector('.popover')?.remove();
  const t = getTask(id); if (!t) return;
  const next = nextStatus(t);
  const box = document.createElement('div');
  box.className = 'popover';
  box.innerHTML = flowFor(t).filter((s) => !needsApproval(t, s.key)).map((s) => `<button data-act="setStatus" data-id="${id}" data-status="${esc(s.key)}" class="${s.key === t.status ? 'cur' : ''}">
    <span class="dot ${s.is_done ? 'full' : ''}" style="--c:${esc(s.color)}"></span>${esc(s.label)}${s.key === next ? '<span class="hint">next</span>' : s.key === t.status ? '<span class="hint">now</span>' : ''}</button>`).join('');
  document.body.appendChild(box);
  const r = btn.getBoundingClientRect();
  box.style.left = Math.min(r.left, innerWidth - 230) + 'px';
  box.style.top = (r.bottom + 6 + box.offsetHeight > innerHeight ? r.top - box.offsetHeight - 6 : r.bottom + 6) + 'px';
}

// ---------------------------------------------------------------- events
document.addEventListener('click', async (e) => {
  const pop = document.querySelector('.popover');
  if (pop && !pop.contains(e.target) && !e.target.closest('[data-act="statusMenu"], [data-act="brandMenu"], [data-act="tagMenu"], [data-act="listMenu"], [data-act="pmenu"], [data-act="taskMore"]')) pop.remove();
  const a = e.target.closest('[data-act]');
  if (a) {
    const act = a.dataset.act; const id = a.dataset.id;
    if (a.closest('.more-pop')) a.closest('.more-pop').remove();
    if (act === 'closeModal' && a.classList.contains('modal-bg') && (e.target !== a || S.downOnBackdrop === false)) return; // clicks inside the modal
    e.preventDefault(); e.stopPropagation();
    try {
      if (/^(p(?!ickFiles|ickCover|rofile)|klink)/.test(act)) { await pact(act, id, a); }
      else if (act === 'statusMenu') statusMenu(a, id);
      else if (act === 'setStatus') { document.querySelector('.popover')?.remove(); await setStatus(id, a.dataset.status); }
      else if (act === 'newTask') newTaskModal();
      else if (act === 'taskMore') taskMore(a);
      else if (act === 'newBrand') brandModal(null);
      else if (act === 'editBrand') { document.querySelector('.popover')?.remove(); brandModal(id); }
      else if (act === 'closeModal') closeModal();
      else if (act === 'closeTask') closeTask();
      else if (act === 'profile') profileModal();
      else if (act === 'signout') { flushPending(); await sb.auth.signOut(); }
      else if (act === 'menu') { const open = document.getElementById('side').classList.toggle('open'); document.body.classList.toggle('side-open', open); }
      else if (act === 'older') { a.disabled = true; await loadOlderDone(); render(); }
      else if (act === 'copyLink') await copyTaskLink(id);
      else if (act === 'copyBrandLink') await copyLink(brandLink(id));
      else if (act === 'archiveTask') { closeTask(); await archiveTasks([id]); }
      else if (act === 'restoreTask') { await restoreTasks([id]); }
      else if (act === 'deleteTask') { await deleteTasks([id]); }
      else if (act === 'dupTask') { await duplicateTask(id); }
      else if (act === 'bulkArchive') { await archiveTasks([...S.sel]); }
      else if (act === 'bulkRestore') { const ids = [...S.sel]; S.sel.clear(); await restoreTasks(ids); }
      else if (act === 'bulkDelete') { await deleteTasks([...S.sel]); }
      else if (act === 'bulkClear') { S.sel.clear(); render(); }
      else if (act === 'archiveDone') { const ids = visibleTasks().filter(isDone).map((t) => t.id); if (ids.length && confirm(`Archive ${ids.length} done tasks? You can restore them from the Archived tab.`)) await archiveTasks(ids); }
      else if (act === 'clearFilters') { resetFilters(); render(); }
      else if (act === 'qaddCancel') { S.qadd = null; S.qaddDraft = ''; render(); }
      else if (act === 'listMenu') listMenu(a, id);
      else if (act === 'selectList') { document.querySelector('.popover')?.remove(); const ids = S.groupIds?.get(id) || []; const all = ids.every((x) => S.sel.has(x)); ids.forEach((x) => (all ? S.sel.delete(x) : S.sel.add(x))); render(); }
      else if (act === 'sortList') { document.querySelector('.popover')?.remove(); await sortByDate(S.groupIds?.get(id) || []); }
      else if (act === 'archiveList') { document.querySelector('.popover')?.remove(); await archiveList(id); }
      else if (act === 'tagMenu') tagMenu(a);
      else if (act === 'toggleTag') await toggleTag(S.route.task, id);
      else if (act === 'editTag') labelModal(id);
      else if (act === 'tagColor') { const box = a.closest('.tag-pop'); box.dataset.color = id; box.querySelectorAll('.swatches button').forEach((b) => b.classList.toggle('on', b === a)); }
      else if (act === 'deleteTag') {
        if (!confirm('Delete this tag from every task?')) return;
        const { error } = await sb.from('labels').delete().eq('id', id);
        if (error) throw error;
        closeModal(); await loadLabels(); render();
      }
      else if (act === 'pickFiles') { document.getElementById('cfile')?.click(); }
      else if (act === 'unpickFile') { S.cfiles.splice(Number(id), 1); renderDrawerExtras(); }
      else if (act === 'editComment') { const c = S.comments.find((x) => x.id === id); S.editComment = id; S.editDraft = c?.body || ''; S.editDropped = new Set(); renderDrawerExtras(); document.getElementById('cedit')?.focus(); }
      else if (act === 'cancelComment') { S.editComment = null; renderDrawerExtras(); }
      else if (act === 'saveComment') await saveComment(id);
      else if (act === 'dropAttachment') { S.editDropped.add(id); renderDrawerExtras(); }
      else if (act === 'pickCover') { document.getElementById('coverFile')?.click(); }
      else if (act === 'removeCover') { await removePreview(id); }
      else if (act === 'toggleActivity') { S.showActivity = !S.showActivity; localStorage.setItem('pm.activity', S.showActivity ? '1' : ''); renderDrawerExtras(); }
      else if (act === 'delComment') {
        if (!confirm('Delete this comment?')) return;
        const files = (S.comments.find((c) => c.id === id)?.attachments || []).map((f) => f.path);
        const { error } = await sb.from('comments').delete().eq('id', id);
        if (error) throw error;
        if (files.length) sb.storage.from('attachments').remove(files);
        loadTaskExtras(S.route.task);
      } else if (act === 'toggleActive') {
        const p = person(id);
        const { error } = await sb.from('profiles').update({ active: !p.active }).eq('id', id);
        if (error) throw error;
        await reloadProfiles(); render(); toast(p.active ? 'Access removed' : `${p.name} approved`);
      } else if (act === 'resetPw') resetPwModal(id);
      else if (act === 'newPerson') personModal(null);
      else if (act === 'editLink') { S.editLink = a.dataset.fieldName; S.linkDraft = undefined; render(); const x = document.querySelector('.main-edit input'); x?.focus(); x?.select(); }
      else if (act === 'cancelLink') { S.editLink = null; S.linkDraft = undefined; render(); }
      else if (act === 'markScheduled') { const t0 = getTask(id); if (t0 && await updateTask(id, { status: 'complete', scheduled_at: new Date().toISOString(), sort_order: null })) toast('Marked as scheduled.', { undo: () => updateTask(id, { status: READY, scheduled_at: null, sort_order: t0.sort_order ?? null }) }); }
      else if (act === 'needsChanges') { const back = typeOf(getTask(id)?.type).needs_design ? 'design_needed' : 'copy_needed'; if (await setStatus(id, back, { force: true })) { if (S.route.page === 'review') { openTask(id); await new Promise((ok) => setTimeout(ok, 250)); } document.querySelector('#extras textarea')?.focus(); toast('Write what to change in the comments.'); } }
      else if (act === 'copyName') { await navigator.clipboard.writeText((document.querySelector('.title-top')?.value || getTask(id)?.title || '').trim()); toast('Name copied.'); }
      else if (act === 'docMore') { S.docOpen = !S.docOpen; render(); }
      else if (act === 'moreDetails') { S.moreOpen = !S.moreOpen; render(); }
      else if (act === 'toggleDesc') { if (S.editDesc) flushPending(); S.editDesc = !S.editDesc; render(); if (S.editDesc) document.querySelector('[data-field="description"]')?.focus(); }
      else if (act === 'editPerson') personModal(id);
      else if (act === 'newTool') toolModal(null);
      else if (act === 'brandMenu') brandMenu(a, id);
      else if (act === 'archiveBrand') { document.querySelector('.popover')?.remove(); await setBrandArchived(id, true); }
      else if (act === 'unarchiveBrand') { document.querySelector('.popover')?.remove(); await setBrandArchived(id, false); }
      else if (act === 'deleteBrand') { document.querySelector('.popover')?.remove(); await deleteBrand(id); }
      else if (act === 'editTool') toolModal(id);
      else if (act === 'theme') toggleTheme();
      else if (act === 'finder') finder();
      else if (act === 'copyInvite') { await navigator.clipboard.writeText(inviteText(person(id))); toast('Invite copied. Paste it to them on Slack or WhatsApp.'); }
    } catch (ex) { toast(errMsg(ex), { error: true }); }
    return;
  }
  if (e.target.closest('a')) { closeSide(); return; }
  const pk = e.target.closest('[data-pick]');
  if (pk) { const id = pk.dataset.pick; S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id); render(); return; }
  const tl = e.target.closest('[data-tile]');
  if (tl) { pickTile(tl.dataset.tile); return; }
  const so = e.target.closest('[data-gsort]');
  if (so) { sortByDate(S.groupIds?.get(so.dataset.gsort) || []); return; }
  const gs = e.target.closest('[data-gsel]');
  if (gs) { const ids = S.groupIds?.get(gs.dataset.gsel) || []; const all = ids.every((id) => S.sel.has(id)); ids.forEach((id) => (all ? S.sel.delete(id) : S.sel.add(id))); render(); return; }
  const qa = e.target.closest('[data-qadd]');
  if (qa) { if (S.qadd !== qa.dataset.qadd) S.qaddDraft = ''; S.qadd = qa.dataset.qadd; render(); document.querySelector('.qadd input[name=title]')?.focus(); return; }
  const cl = e.target.closest('[data-cal]');
  if (cl) { const n = +cl.dataset.cal; const m = S.cal || new Date(); S.cal = n === 0 ? new Date(new Date().getFullYear(), new Date().getMonth(), 1) : new Date(m.getFullYear(), m.getMonth() + n, 1); render(); return; }
  const rg = e.target.closest('[data-rgroup]');
  if (rg) { S.reviewGroup = rg.dataset.rgroup; localStorage.setItem('pm.reviewGroup', S.reviewGroup); render(); return; }
  const dg = e.target.closest('[data-dash]');
  if (dg) { S.dashGroup = dg.dataset.dash; localStorage.setItem('pm.dashGroup2', S.dashGroup); render(); return; }
  const sec = e.target.closest('[data-sec]');
  if (sec) { const set = new Set(JSON.parse(localStorage.getItem('pm.sec') || '[]')); const k = sec.dataset.sec; set.has(k) ? set.delete(k) : set.add(k); localStorage.setItem('pm.sec', JSON.stringify([...set])); render(); return; }
  const row = e.target.closest('[data-open]');
  if (row && !e.target.closest('a:not([data-open])')) openTask(row.dataset.open);
  const tg = e.target.closest('[data-toggle]'); if (tg) { toggleGroup(tg.dataset.toggle); return; }
  const ft = e.target.closest('[data-f-tab]');
  if (ft) { const v = ft.dataset.fTab; S.f.status = v === 'done' ? ([...doneKeys()][0] || 'all') : v; S.sel.clear(); S.qadd = null; render(); return; }
  const g = e.target.closest('[data-group]'); if (g) { S.group = g.dataset.group; localStorage.setItem('pm.group', S.group); render(); }
  const v = e.target.closest('[data-view]'); if (v) { S.view = v.dataset.view; localStorage.setItem('pm.view', S.view); render(); }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.f === 'q') { S.f.q = el.value; scheduleRender(); return; }
  if (el.id === 'cbody') { S.cdraft = el.value; return; }
  if (el.closest?.('form[data-pform]')) { S.pdraft = el.value; return; }
  if (el.dataset.pfield) { if (/^(title|notes)$/.test(el.dataset.pfield)) ngrow(el); if (el.dataset.pfield === 'title' || el.dataset.pfield === 'notes') pfield(el, 800); return; }
  if (el.closest?.('.main-edit')) { S.linkDraft = el.value; return; }
  if (el.id === 'cedit') { S.editDraft = el.value; return; }
  if (el.closest?.('.qadd') && el.name === 'title') { S.qaddDraft = el.value; return; }
  const id = S.route.task; const field = el.dataset.field;
  if (!id || !field) return;
  if (field === 'title') { autoGrow(el); queueSave(id, 'title', el.value, 900); }
  if (field === 'description') queueSave(id, 'description', el.value);
});

document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.dataset.pfield) { pfield(el, el.dataset.pfield === 'due_date' ? 700 : 0); return; }
  if (el.dataset.f && el.dataset.f !== 'q') {
    S.f[el.dataset.f] = el.value; S.sel.clear();
    if (el.dataset.f === 'bgroup' && S.f.brand && brandOf(S.f.brand)?.brand_group !== el.value) S.f.brand = '';
    render(); return;
  }
  if (el.dataset.qbrand) { localStorage.setItem('pm.lastBrand', el.value); return; }
  if (el.dataset.bulk) {
    const v = el.value; const ids = [...S.sel]; el.value = '';
    if (v && el.dataset.bulk === 'status') await bulkStatus(ids, v);
    if (v && el.dataset.bulk === 'assign') await bulkAssign(ids, v);
    return;
  }
  if (el.dataset.role) {
    const { error } = await sb.from('profiles').update({ role: el.value }).eq('id', el.dataset.role);
    if (error) toast(errMsg(error), { error: true }); else toast('Role updated');
    await reloadProfiles().catch(() => {}); repaint(); return;
  }
  const id = S.route.task; if (!id) return;
  const t = getTask(id); if (!t) return;
  if (el.dataset.assign) {
    const set = new Set(t.assignees);
    el.checked ? set.add(el.dataset.assign) : set.delete(el.dataset.assign);
    await updateTask(id, { assignees: [...set] }); return;
  }
  const field = el.dataset.field;
  if (field === 'brand_id') await updateTask(id, { brand_id: el.value });
  if (field === 'priority') await updateTask(id, { priority: el.value || null });
  if (field === 'category') await updateTask(id, { category: el.value || null });
  if (field === 'due_date') { const v = el.value; saveSoon(id + ':due', () => { if (v && v.slice(0, 4) < '2000') return; updateTask(id, { due_at: v ? `${v}T12:00:00Z` : null }); }); }
  if (field === 'type') {
    const patch = { type: el.value };
    if (!typeOf(el.value).needs_design && statusOf(t.status).design_only) patch.status = 'upload_to_klaviyo';
    await updateTask(id, patch);
    if (patch.status) toast('No design needed, so it moved to Upload to Klaviyo');
  }
  if (field === 'send_date' || field === 'send_time') {
    const pair = el.closest('.time-pair');
    const d = pair.querySelector('[data-field="send_date"]').value; const tm = pair.querySelector('[data-field="send_time"]').value || '';
    saveSoon(id + ':send', () => { if (d && d.slice(0, 4) < '2000') return; updateTask(id, fromInputs(d, tm)); });   // under 2000 = half-typed year
  }
});
const dateSaves = new Map();
function saveSoon(key, run) { clearTimeout(dateSaves.get(key)); dateSaves.set(key, setTimeout(() => { dateSaves.delete(key); run(); }, 700)); }

document.addEventListener('focusout', (e) => {
  const f = e.target.dataset?.field; const id = S.route.task;
  if (!id || !f) return;
  const key = id + ':' + f;
  if (pending.has(key)) { const p = pending.get(key); clearTimeout(p.timer); pending.delete(key); saveField(p.id, p.field, p.value); }
});

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && S.loaded) { e.preventDefault(); finder(); return; }
  if (S.loaded && !e.metaKey && !e.ctrlKey && !e.altKey && !S.route.task && !document.getElementById('modal')?.innerHTML && !e.target.closest?.('input, textarea, select, [contenteditable]')) {
    if (e.key === 'n') { e.preventDefault(); S.route.page === 'personal' ? pact('pnew') : newTaskModal(); return; }
    if (e.key === '/') { e.preventDefault(); const x = document.querySelector('[data-keep="search"], [data-keep="cpfind"]'); if (x) x.focus(); else finder(); return; }
  }
  if (e.key === 'Enter' && e.target.classList?.contains('title-top')) { e.preventDefault(); e.target.blur(); return; }
  if (e.key === 'Escape') {
    if (e.target.closest?.('form[data-pform]')) { S.pdraft = ''; e.target.value = ''; e.target.blur(); return; }
    if (e.target.closest?.('.main-edit')) { S.editLink = null; S.linkDraft = undefined; render(); return; }
    if (e.target.matches?.('#cbody, .drawer textarea, .drawer input, .pl-new input')) { e.target.blur(); return; }
    if (document.querySelector('.popover')) document.querySelector('.popover').remove();
    else if (S.qadd) { S.qadd = null; render(); }
    else if (document.getElementById('modal')?.innerHTML) closeModal();
    else if (S.route.task) closeTask();
    else if (S.sel.size) { S.sel.clear(); render(); }
  }
  if (e.key === 'Enter' && e.target.dataset?.field === 'title') { e.preventDefault(); e.target.blur(); }
  if (e.key === 'Enter' && e.target.dataset?.pfield === 'title') { e.preventDefault(); editNote(0); }
});

document.addEventListener('submit', async (e) => {
  if (e.target.dataset.pform) {
    e.preventDefault();
    const input = e.target.elements.title; const title = input.value.trim(); if (!title) return;
    input.value = ''; S.pdraft = ''; addPersonal(title); input.focus(); return;
  }
  if (e.target.dataset.linkform) { e.preventDefault(); await saveLink(e.target.dataset.linkform, e.target.elements.url.value); return; }
  if (e.target.dataset.qform) { e.preventDefault(); await quickAdd(e.target); return; }
  if (e.target.id !== 'cform') return;
  e.preventDefault();
  const ta = document.getElementById('cbody'); const body = ta.value.trim();
  if ((!body && !S.cfiles.length) || S.sending) return;
  S.sending = true;
  const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
  const taskId = S.route.task; const files = [...S.cfiles]; const done = [];
  try {
    if (files.length) { toast('Uploading…'); await uploadAttachments(taskId, files, done); }
    const { error } = await sb.from('comments').insert({ task_id: taskId, body, author: S.me.id, attachments: done });
    if (error) throw error;
  } catch (ex) {
    if (done.length) sb.storage.from('attachments').remove(done.map((f) => f.path));
    toast('Comment not sent: ' + errMsg(ex), { error: true });
    S.sending = false; btn.disabled = false; return;
  }
  S.sending = false; btn.disabled = false;
  if (S.route.task !== taskId) return;
  ta.value = ''; S.cdraft = ''; S.cfiles = []; renderDrawerExtras(); loadTaskExtras(taskId);
});

// design preview: choose a file, paste a screenshot, or drop it onto the open task
document.addEventListener('change', (e) => {
  if (e.target.id === 'coverFile' && e.target.files[0]) { setPreview(S.route.task, e.target.files[0]); e.target.value = ''; }
});
document.addEventListener('paste', (e) => {
  if (!S.route.task || S.route.page === 'personal') return;
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length) return;
  if (e.target.closest?.('.t-side')) { e.preventDefault(); addCommentFiles(files); return; }
  const image = files.find((f) => /^image\//.test(f.type));
  if (image && !e.target.closest?.('input, textarea')) { e.preventDefault(); setPreview(S.route.task, image); }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'cfile') { const files = [...e.target.files]; e.target.value = ''; addCommentFiles(files); }
});
document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'newTag') return;
  e.preventDefault();
  const box = e.target.closest('.tag-pop'); const name = e.target.elements.name.value.trim(); if (!name) return;
  let label = S.labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
  if (!label) {
    const { data, error } = await sb.from('labels').insert({ name, color: box.dataset.color }).select().single();
    if (error) { toast(errMsg(error), { error: true }); return; }
    label = data; S.labels = [...S.labels, data].sort((a, b) => a.name.localeCompare(b.name));
  }
  e.target.elements.name.value = '';
  const t = getTask(S.route.task);
  if (t && !(t.label_ids || []).includes(label.id)) await toggleTag(t.id, label.id); else drawTagMenu();
});
document.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  const files = [...e.dataTransfer.files];
  if (!files.length || !S.route.task || S.route.page === 'personal') return;
  if (e.target.closest?.('.t-side')) addCommentFiles(files); else setPreview(S.route.task, files[0]);
});
document.addEventListener('keydown', (e) => {
  if (e.target.id === 'cbody' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); document.getElementById('cform').requestSubmit(); }
});

async function retryDirty() {
  for (const [id, patch] of [...S.dirty]) await updateTask(id, patch, { noRender: true, keepLocal: true });
}
setInterval(() => { if (S.dirty.size && navigator.onLine) retryDirty(); }, 15000);
window.addEventListener('online', () => { S.offline = false; retryDirty().then(() => refresh(true)); });
window.addEventListener('offline', () => { S.offline = true; render(); });
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (Date.now() - hiddenAt > 60000) refresh(true);   // back after a while: make sure nothing was missed
});
setInterval(() => { if (!document.hidden) refresh(false); }, 5 * 60000); // safety net next to live updates
setInterval(() => { if (!document.hidden && !document.activeElement?.dataset?.keep) scheduleRender(); }, 60000); // keep "today"/"overdue" fresh

// ---------------------------------------------------------------- app updates
// Everyone gets new versions without doing anything: compare the published version numbers with the ones running.
const RUNNING = {
  app: new URL(import.meta.url).searchParams.get('v') || '',
  css: new URL(document.querySelector('link[rel=stylesheet][href*="style.css"]')?.href || location.href).searchParams.get('v') || '',
};
let updateReady = false; let checkedAt = 0;
const busy = () => !!(S.dirty.size || S.saving || S.cdraft || S.pdraft || ptimers.size || S.cfiles.length || S.editComment || S.route.task || S.qadd
  || document.getElementById('modal')?.innerHTML || document.activeElement?.matches?.('input, textarea, select'));
async function checkForUpdate() {
  if (updateReady || !RUNNING.app || Date.now() - checkedAt < 60000) return;
  checkedAt = Date.now();
  try {
    const page = await (await fetch(`index.html?check=${Date.now()}`, { cache: 'no-store' })).text();
    const app = page.match(/app\.js\?v=(\d+)/)?.[1]; const css = page.match(/style\.css\?v=(\d+)/)?.[1];
    if (!app || !css || (app === RUNNING.app && css === RUNNING.css)) return;
  } catch { return; }   // offline: try again later
  updateReady = true;
  const bar = document.createElement('div'); bar.className = 'update-bar'; bar.setAttribute('role', 'status');
  bar.innerHTML = '<span>Alif PM has been updated.</span><button class="btn small primary">Refresh</button>';
  bar.querySelector('button').onclick = () => { flushPending(); setTimeout(() => location.reload(), 300); };
  document.body.appendChild(bar);
}
setInterval(checkForUpdate, 3 * 60000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { checkForUpdate(); return; }
  // updating while nobody is looking is safe only when nothing is half written
  if (updateReady && !busy()) location.reload();
});
window.addEventListener('focus', checkForUpdate);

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
    parseRoute(); preset(); lastTask = S.route.task; if (S.route.task) loadTaskExtras(S.route.task);
    subscribe();
    render(); dcPing().catch(() => {});
  } catch (e) {
    $app.innerHTML = `<div class="auth"><div class="auth-card"><h1>Could not load</h1><p>${esc(errMsg(e))}</p><button class="btn primary" onclick="location.reload()">Try again</button></div></div>`;
  } finally { booting = false; }
}

if (!configured) renderSetup();
else {
  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_IN' && !S.loaded) boot();
    if (event === 'SIGNED_OUT') { if (S.channel) sb.removeChannel(S.channel); S.channel = null; S.me = null; S.loaded = false; S.tasks = new Map(); S.archived = new Map(); S.archivedLoaded = false; S.olderDoneLoaded = false; S.comments = []; S.activity = []; S.wkAct = null; S.mine = false; S.mineList = []; S.myLinks = []; S.pdraft = ''; renderAuth(); }
  });
  boot();
}
