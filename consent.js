// The screen shown when Claude or Grok asks to connect. Only an admin can allow it.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
const card = document.getElementById('card');
const id = new URLSearchParams(location.search).get('authorization_id');
const KNOWN = ['claude.ai', 'claude.com', 'grok.com', 'x.ai', 'cursor.com', 'cursor.sh', 'localhost', '127.0.0.1'];

const pref = localStorage.getItem('pm.theme') || 'system';
document.documentElement.dataset.theme = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';

// text is always set with textContent: the app name comes from whoever is asking
function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}
const show = (...kids) => card.replaceChildren(...kids);
const message = (title, body) => show(el('h1', { textContent: title }), el('p', { textContent: body }));

function signIn(error = '') {
  const email = el('input', { className: 'input', type: 'email', required: true, autocomplete: 'email' });
  const password = el('input', { className: 'input', type: 'password', required: true, autocomplete: 'current-password' });
  const err = el('div', { className: 'form-error', textContent: error });
  const form = el('form', {},
    el('h1', { textContent: 'Alif PM' }), el('p', { textContent: 'Sign in as an admin to connect an AI tool.' }),
    el('label', { className: 'field' }, el('span', { textContent: 'Email' }), email),
    el('label', { className: 'field' }, el('span', { textContent: 'Password' }), password),
    err, el('button', { className: 'btn primary', type: 'submit', textContent: 'Sign in' }));
  form.onsubmit = async (e) => {
    e.preventDefault(); err.textContent = '';
    const r = await sb.auth.signInWithPassword({ email: email.value.trim().toLowerCase(), password: password.value });
    if (r.error) err.textContent = 'Wrong email or password.'; else start();
  };
  show(form);
}

async function start() {
  if (!id) return message('Nothing to connect', 'Start from Claude or Grok: add Alif PM as a connector there.');
  const { data: s } = await sb.auth.getSession();
  if (!s.session) return signIn();
  const admin = await sb.rpc('is_admin');
  if (admin.error) return message('Something went wrong', admin.error.message);
  if (admin.data !== true) {
    await sb.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
    const out = el('button', { className: 'btn', textContent: 'Sign out and use another account' });
    out.onclick = async () => { await sb.auth.signOut({ scope: 'local' }); location.reload(); };
    return show(el('h1', { textContent: 'Admins only' }), el('p', { textContent: 'Only an Alif PM admin can connect Claude or Grok. Your tasks in Alif PM work as usual.' }), out);
  }
  const { data, error } = await sb.auth.oauth.getAuthorizationDetails(id);
  if (error || !data) return message('This request has expired', 'Go back to Claude or Grok and press Connect again.');
  if (!data.authorization_id) { location.replace(data.redirect_url); return; }   // already allowed before

  let host = '';
  try { const u = new URL(data.redirect_uri); if (u.protocol === 'https:' || u.protocol === 'http:') host = u.hostname; else host = u.protocol; } catch {}
  const known = KNOWN.some((k) => host === k || host.endsWith('.' + k));
  const allow = el('button', { className: 'btn primary', textContent: 'Allow', disabled: !known });
  const deny = el('button', { className: 'btn', textContent: 'Cancel', style: 'width:100%;margin-top:8px' });
  const warn = el('div', {});
  if (!known) {
    const box = el('input', { type: 'checkbox' });
    box.onchange = () => { allow.disabled = !box.checked; };
    warn.append(el('div', { className: 'form-error', textContent: 'This is not an address we recognise. Cancel unless you just started this yourself.' }),
      el('label', { style: 'display:flex;gap:8px;margin-bottom:12px;font-size:13px' }, box, el('span', { textContent: 'I started this and trust ' + (host || 'this app') })));
  }
  const decide = async (yes) => {
    allow.disabled = deny.disabled = true;
    const r = await (yes ? sb.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true }) : sb.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true }));
    if (r.error) return message('Could not finish', r.error.message);
    location.replace(r.data.redirect_url);
  };
  allow.onclick = () => decide(true); deny.onclick = () => decide(false);
  show(el('h1', { textContent: 'Connect ' + (data.client?.name || 'an app') + '?' }),
    el('p', { textContent: 'It will be able to see, create, change and delete tasks (including your Personal board) and add comments, as you. It cannot delete brands or manage people.' }),
    el('p', { textContent: 'You will be sent back to: ' + (host || 'unknown') }), warn, allow, deny);
}
start();
