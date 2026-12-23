// Tablet-Modus: Name antippen, Getränk antippen, fertig. Texte kommen vom Server (Namen tb_* unter „Texte pflegen“).
'use strict';
const app = document.getElementById('app');
const $ = (s) => app.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

// Einrichtungslink: /tablet#<sprache>.<code>; der Code verschwindet sofort aus der Adresse
const link = /^#(de|en|it)\.([\w-]{20,})$/.exec(location.hash);
if (link) { store.set('tabletLang', link[1]); history.replaceState(null, '', '/tablet'); }
const nav = (navigator.language || 'de').slice(0, 2);
const LANG = store.get('tabletLang') || (['de', 'en', 'it'].includes(nav) ? nav : 'de');
document.documentElement.lang = LANG;
const eur = (c) => new Intl.NumberFormat({ de: 'de-DE', en: 'en-IE', it: 'it-IT' }[LANG], { style: 'currency', currency: 'EUR' }).format(c / 100);

let data = null, texts = {}, screen = '', timer = null, busy = false, note = '', noteErr = false;
const t = (k, p = {}) => String(texts['tb_' + k] ?? '').replace(/\{(\w+)\}/g, (m, n) => p[n] ?? m);

async function api(method, path, body) {
  const r = await fetch('/api/tablet' + path, { method, cache: 'no-store', headers: { 'X-Lang': LANG, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const d = await r.json().catch(() => ({}));
  if (d.texts) texts = d.texts;
  if (!r.ok) { const e = new Error(d.error || String(r.status)); e.status = r.status; throw e; }
  return d;
}
const after = (ms, f) => { clearTimeout(timer); timer = setTimeout(f, ms); };
const balance = (c) => (c === undefined ? '' : `<div class="sub">${esc(c < 0 ? t('debt', { a: eur(-c) }) : t('balance', { a: eur(c) }))}</div>`);
const message = (m, err) => { note = m; noteErr = !!err; const el = $('#note'); if (el) { el.textContent = m; el.className = err ? 'err' : 'sub'; } };

async function load() {
  const d = await api('GET', '');
  // Nach einem Update die neue Oberfläche holen, aber nur, wenn gerade niemand etwas auswählt
  if (data && d.version !== data.version && screen === 'who') return location.reload();
  data = d; document.title = d.club;
}
function who() {
  clearTimeout(timer); screen = 'who';
  const top = $('.people') ? $('.people').scrollTop : 0;
  app.innerHTML = `<header><h1>${esc(t('who'))}</h1><div class="sub">${esc(data.club)}</div></header>
    <div class="grid people">${data.people.map((p) => `<button type="button" data-p="${p.id}">${esc(p.name)}</button>`).join('')}</div>
    <footer><div id="note" class="${noteErr ? 'err' : 'sub'}" role="status">${esc(note)}</div>${document.fullscreenEnabled && !document.fullscreenElement ? `<button type="button" id="full">${esc(t('full'))}</button>` : ''}</footer>`;
  $('.people').scrollTop = top;
  app.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { note = ''; noteErr = false; drink(data.people.find((p) => p.id === Number(b.dataset.p))); }; });
  if ($('#full')) $('#full').onclick = () => document.documentElement.requestFullscreen().catch(() => {});
}
function drink(p) {
  screen = 'drink';
  const types = [...data.types].sort((a, b) => (b.id === p.usual) - (a.id === p.usual));
  app.innerHTML = `<header><div><h1>${esc(t('what', { name: p.name }))}</h1>${balance(p.balance_cents)}</div><button type="button" id="back">${esc(t('back'))}</button></header>
    <div class="grid drinks">${types.map((x) => `<button type="button" data-t="${x.id}" class="${x.id === p.usual ? 'go' : ''}"><span class="p">${x.id === p.usual ? esc(t('usual')) : ''}</span><span><span class="n">${esc(x.name)}</span><br><span class="p">${esc(eur(x.amount_cents))}</span></span></button>`).join('') || `<p class="sub">${esc(t('empty'))}</p>`}</div>
    <footer><div id="note" class="sub" role="status">${esc(t('tap'))}</div></footer>`;
  $('#back').onclick = who;
  after(30000, who); // niemand tippt weiter: zurück zur Auswahl
  app.querySelectorAll('[data-t]').forEach((b) => { b.onclick = async () => {
    if (busy) return; busy = true; clearTimeout(timer); app.querySelectorAll('button').forEach((x) => { x.disabled = true; });
    try { done(p, data.types.find((x) => x.id === Number(b.dataset.t)), await api('POST', '/entries', { person_id: p.id, type_id: Number(b.dataset.t) })); }
    catch (e) {
      if (e.status === 401) locked();
      else { app.querySelectorAll('button').forEach((x) => { x.disabled = false; }); message(e.status ? e.message : t('offline'), true); after(30000, who); }
    }
    busy = false;
  }; });
}
function done(p, type, r) {
  screen = 'done';
  app.innerHTML = `<div class="mid"><svg viewBox="0 0 112 112" fill="none" aria-hidden="true"><circle cx="56" cy="56" r="56" fill="var(--accent)"/><path d="M33 58l16 16 31-34" stroke="var(--on-accent)" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/></svg>
    <h1 role="status">${esc(t('done', { item: type.name, name: p.name }))}</h1>${balance(r.balance_cents)}
    <div class="btns"><button type="button" id="undo">${esc(t('undo'))}</button><button type="button" class="go" id="ok">${esc(t('ok'))}</button></div></div>
    <footer style="justify-content:center"><div id="note" class="sub">${esc(t('auto'))}</div></footer>`;
  const home = () => { who(); refresh(); };
  after(5000, home);
  $('#ok').onclick = home;
  $('#undo').onclick = async () => {
    if (busy) return; busy = true; clearTimeout(timer); $('#undo').disabled = true;
    try { await api('DELETE', '/entries/' + r.id); note = t('undone'); noteErr = false; home(); }
    catch (e) { if (e.status === 401) locked(); else { $('#undo').disabled = false; message(e.status ? e.message : t('offline'), true); after(8000, home); } }
    busy = false;
  };
}
function locked() {
  clearTimeout(timer); screen = 'locked'; data = null;
  app.innerHTML = `<div class="mid"><p style="max-width:34em">${esc(t('locked'))}</p></div>`;
}
function setup(code) {
  screen = 'setup';
  app.innerHTML = `<div class="mid"><h1>${esc(t('setup'))}</h1><p class="sub" style="max-width:34em;margin:0">${esc(t('setup_text'))}</p><div class="btns"><button type="button" class="go" id="set">${esc(t('setup_btn'))}</button></div><div id="note" role="alert"></div></div>`;
  $('#set').onclick = async () => {
    $('#set').disabled = true;
    try { await api('POST', '/activate', { code }); await start(); }
    catch (e) { if ($('#set')) $('#set').disabled = false; message(e.status ? e.message : t('offline'), true); }
  };
}
// Im Hintergrund aktuell halten: neue Personen, Preise, Sperre
async function refresh() {
  if (screen !== 'who' && screen !== 'locked' && screen !== 'offline') return;
  try {
    const was = noteErr; await load(); if (was) { note = ''; noteErr = false; }
    if (screen !== 'drink' && screen !== 'done') who();
  } catch (e) {
    if (e.status === 401) { if (screen === 'who' || screen === 'offline') locked(); }
    else if (screen === 'who') message(t('offline'), true);
  }
}
async function start() {
  try { await load(); who(); }
  catch (e) {
    if (e.status === 401) return locked();
    screen = 'offline'; app.innerHTML = '<div class="mid"><p class="sub">…</p></div>'; setTimeout(() => { if (screen === 'offline') start(); }, 5000);
  }
}
// Bildschirm anlassen, solange die Seite sichtbar ist
const awake = async () => { try { if (navigator.wakeLock && document.visibilityState === 'visible') await navigator.wakeLock.request('screen'); } catch {} };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { awake(); refresh(); } });
document.addEventListener('click', awake, { once: true });
document.addEventListener('fullscreenchange', () => { if (screen === 'who') who(); });
setInterval(refresh, 60000);
awake();
if (link) api('GET', '').catch(() => {}).then(() => setup(link[2])); else start();
