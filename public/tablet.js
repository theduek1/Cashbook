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

// Design wählt ein Admin pro Gruppe; gemerkt, damit beim Laden nichts umspringt
const setDesign = (d) => { if (d) document.documentElement.dataset.design = d; else delete document.documentElement.dataset.design; store.set('tabletDesign', d || ''); };
setDesign(store.get('tabletDesign'));

let data = null, texts = {}, screen = '', timer = null, busy = false, note = '', noteErr = false;
const t = (k, p = {}) => String(texts['tb_' + k] ?? '').replace(/\{(\w+)\}/g, (m, n) => p[n] ?? m);

async function api(method, path, body) {
  // Nach 15 Sekunden gilt der Server als nicht erreichbar
  const ctl = new AbortController(), h = setTimeout(() => ctl.abort(), 15000);
  const r = await fetch('/api/tablet' + path, { method, cache: 'no-store', signal: ctl.signal, headers: { 'X-Lang': LANG, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const d = await r.json().catch(() => null).finally(() => clearTimeout(h));
  if (d === null) throw new Error('net'); // Fehlerseite statt Antwort, z. B. vom vorgeschalteten Dienst
  if (d.texts) texts = d.texts;
  if (!r.ok) { const e = new Error(d.error || String(r.status)); e.status = r.status; throw e; }
  return d;
}
// ---- Einträge ohne Verbindung ----
// Bleiben am Tablet gespeichert und werden nachgeschickt. Die Kennung (key) sorgt dafür, dass nichts doppelt ankommt.
const isNet = (e) => !e.status || e.status >= 500;
const readList = (k) => { try { const l = JSON.parse(store.get(k) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
let queue = readList('tabletQueue'), lost = readList('tabletLost'), flushing = null;
const putQueue = () => { store.set('tabletQueue', JSON.stringify(queue)); store.set('tabletLost', JSON.stringify(lost)); };
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join(''));
const sent = new Map(); // key -> id, damit „Rückgängig“ auch nach dem Nachtragen geht
// Speichern: liefert { id } oder, ohne Verbindung, { key, queued: true }
async function submit(path, body, what) {
  const key = newKey();
  try { return { ...(await api('POST', path, { ...body, key })), key }; }
  catch (e) { if (!isNet(e) && e.status !== 429) throw e; queue.push({ key, path, body, what, at: Date.now() }); putQueue(); return { key, queued: true }; }
}
// Rückgängig. Liegt der Eintrag noch in der Warteliste, kann er trotzdem schon angekommen sein (nur die Antwort ging verloren):
// statt ihn nur zu streichen, wird die Rücknahme mit derselben Kennung nachgeschickt.
async function revoke(path, r) {
  if (flushing) await flushing;
  const x = queue.find((y) => y.key === r.key);
  if (x) { x.cancel = true; putQueue(); sync(); return; }
  await api('DELETE', path + '/' + (r.id || sent.get(r.key)));
}
function flush() {
  if (!flushing && queue.length) flushing = flushNow().finally(() => { flushing = null; });
  return flushing;
}
// Höchstens 30 pro Minute, damit neue Eingaben nicht an der Grenze des Servers (40 pro Minute) scheitern
let pause = 0;
async function flushNow() {
  let n = 0;
  if (Date.now() < pause) return 0;
  for (const x of [...queue]) {
    if (n >= 30) { pause = Date.now() + 60000; break; }
    if (x.cancel) {
      try { await api('DELETE', x.path + '/key/' + x.key); }
      catch (e) { if (e.status === 429) pause = Date.now() + 30000; if (!e.status || e.status === 401 || e.status === 429) break; if (e.status >= 500) continue; lost.push({ what: x.what, why: e.message, undo: true }); }
      queue = queue.filter((y) => y.key !== x.key); putQueue(); n++; continue;
    }
    try { const r = await api('POST', x.path, { ...x.body, key: x.key, late_ms: Math.max(0, Date.now() - x.at) }); sent.set(x.key, r.id); }
    catch (e) {
      if (e.status === 429) pause = Date.now() + 30000;
      if (!e.status || e.status === 401 || e.status === 429) break; // später weiter
      if (e.status >= 500) continue;
      lost.push({ what: x.what, why: e.message }); // vom Server abgelehnt, z. B. Person inzwischen entfernt
    }
    queue = queue.filter((y) => y.key !== x.key); putQueue(); n++;
  }
  return n;
}
const sync = async () => { if (!queue.length || !data) return; const n = await flush(); if (n && idle()) { try { await load(); if (noteErr) { note = ''; noteErr = false; } } catch {} if (idle()) home(); } };
const waiting = () => queue.filter((x) => !x.cancel).length;
const queueText = () => t(waiting() === 1 ? 'queue1' : 'queue', { n: waiting() });
const after = (ms, f) => { clearTimeout(timer); timer = setTimeout(f, ms); };
const balance = (c) => (c === undefined ? '' : `<div class="sub">${esc(c < 0 ? t('debt', { a: eur(-c) }) : t('balance', { a: eur(c) }))}</div>`);
const message = (m, err) => { note = m; noteErr = !!err; const el = $('#note'); if (el) { el.textContent = m; el.className = err ? 'err' : 'sub'; } };

// Nur auf der Startseite wird im Hintergrund neu gezeichnet, nie während jemand tippt
const idle = () => screen === 'who' || screen === 'table';
async function load() {
  const d = await api('GET', '');
  // Nach einem Update die neue Oberfläche holen, aber nur, wenn gerade niemand etwas auswählt
  if (data && d.version !== data.version && idle() && !(queue.length && !store.get('tabletQueue'))) return location.reload();
  data = d; document.title = d.club; setDesign(d.design);
}
// Startseite: mit Spielen die Tabelle, sonst die Namensauswahl für Getränke
const home = () => (data.games ? table() : who());
const footer = (extra = '') => `<footer><div class="grow"><div id="note" class="${noteErr ? 'err' : 'sub'}" role="status">${esc(note)}</div>${waiting() ? `<div class="sub" id="queue">${esc(queueText())}</div>` : ''}${lost.length ? `<div class="lost">${lost.map((x) => `<div class="err">${esc(t(x.undo ? 'lost_undo' : 'lost', x))}</div>`).join('')}</div>` : ''}</div>${lost.length ? `<button type="button" id="lostok">${esc(t('ok'))}</button>` : ''}${extra}</footer>`;
const fullBtn = () => (document.fullscreenEnabled && !document.fullscreenElement ? `<button type="button" id="full">${esc(t('full'))}</button>` : '');
const bindFull = () => { if ($('#lostok')) $('#lostok').onclick = () => { lost = []; putQueue(); home(); }; if ($('#full')) $('#full').onclick = () => document.documentElement.requestFullscreen().catch(() => {}); };
const names = (l) => l.join(' & ');
function dayText(at) {
  const d = new Date(at), n = new Date(), loc = { de: 'de-DE', en: 'en-GB', it: 'it-IT' }[LANG], day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 864e5);
  return diff === 0 ? t('today', { t: d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' }) }) : diff === 1 ? t('yesterday') : d.toLocaleDateString(loc, { day: '2-digit', month: '2-digit', year: 'numeric' });
}
// Gezeigte Kategorie: die zuletzt angetippte oder gespielte, nach einer Weile wieder die des letzten Spiels
let shown = null, shownAt = 0;
const showGroup = (id) => { shown = id; shownAt = Date.now(); };
const typeOf = (id) => data.games.types.find((x) => x.id === id);
const many = () => data.games.types.length > 4 || new Set(data.games.types.map((x) => x.group_id)).size > 1; // sonst reichen Knöpfe
function table() {
  clearTimeout(timer); screen = 'table';
  const G = data.games, pick = (id) => G.groups.find((x) => x.id === id);
  const g = (Date.now() - shownAt < 5 * 60000 && pick(shown)) || pick(G.group) || G.groups[0] || { table: [], recent: [], rounds: true };
  const top = $('.board') && $('.board').dataset.g === String(g.id) ? $('.board').scrollTop : 0;
  app.innerHTML = `<header class="wrap"><div><h1>${esc(data.club)}</h1><div class="sub">${esc(t('g_sub'))}</div></div>
      <div class="acts">${data.drinks ? `<button type="button" id="drk">${esc(t('g_drink'))}</button>` : ''}<button type="button" class="go" id="add">${esc(t('g_add'))}</button></div></header>
    ${G.groups.length > 1 ? `<div class="opts tabs"><div>${G.groups.map((x) => `<button type="button" data-g="${x.id}" aria-pressed="${x === g}">${esc(x.name)}</button>`).join('')}</div></div>` : ''}
    <div class="board" data-g="${g.id}"><div>${g.table.length ? `<table><thead><tr><th></th><th class="l">${esc(t('g_person'))}</th><th>${esc(t('g_n'))}</th><th>${esc(t('g_w'))}</th>${g.rounds ? `<th class="r">${esc(t('g_r'))}</th>` : ''}<th>${esc(t('g_p'))}</th></tr></thead><tbody>
      ${g.table.map((x, i) => `<tr><td>${i + 1}</td><td class="l">${esc(x.name)}</td><td>${x.n}</td><td>${x.w}</td>${g.rounds ? `<td class="r">${x.lf}:${x.la}</td>` : ''}<td>${x.pts}</td></tr>`).join('')}</tbody></table>` : `<p class="sub">${esc(t('g_none'))}</p>`}</div>
      <div>${g.recent.length ? `<div class="sub h">${esc(t('g_recent'))}</div>${g.recent.map((x) => x.kind !== 'side' ? `<div class="last m"><div>${x.kind === 'rank' ? [...x.a, ...x.b].map((n, i) => `<span class="${i ? '' : 'w'}">${i + 1}. ${esc(n)}</span>`).join(' ') : `<span class="w">${esc(names(x.a))}</span> <span>${esc(t('g_beat', { l: x.b.join(', ') }))}</span>`}</div><div class="sub">${esc(x.type)}, ${esc(dayText(x.at))}</div></div>` : `<div class="last"><div><span class="${x.la > x.lb ? 'w' : ''}">${esc(names(x.a))}</span><b>${x.la} : ${x.lb}</b><span class="${x.lb > x.la ? 'w' : ''}">${esc(names(x.b))}</span></div><div class="sub">${esc(x.type)}, ${esc(dayText(x.at))}</div></div>`).join('')}` : ''}</div></div>
    ${footer(fullBtn())}`;
  $('.board').scrollTop = top; bindFull();
  const on = $('.tabs [aria-pressed=true]'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' });
  $('#add').onclick = () => { note = ''; noteErr = false; if (!G.types.length) return message(t('g_notypes'), true);
    // Vorschlag: das zuletzt eingetragene Spiel, sonst das erste der gezeigten Kategorie
    const l = typeOf(lastType), ty = l && (l.group_id === g.id || !G.types.some((x) => x.group_id === g.id)) ? l : G.types.find((x) => x.group_id === g.id) || G.types[0];
    players({ type: ty.id, size: 1, a: [], b: [], o: [] }); };
  app.querySelectorAll('[data-g]').forEach((b) => { if (b.tagName === 'BUTTON') b.onclick = () => { showGroup(Number(b.dataset.g)); table(); }; });
  if ($('#drk')) $('#drk').onclick = () => { note = ''; noteErr = false; who(); };
}
let lastType = null;
const pName = (id) => (data.people.find((p) => p.id === id) || {}).name || '?';
const pSide = (ids) => names(ids.map(pName));
// Spiel wählen, nach Kategorien, mit Suche
function choose(m, q = '') {
  screen = 'choose'; after(60000, home);
  const norm = (x) => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');
  app.innerHTML = `<header><h1>${esc(t('g_choose'))}</h1><button type="button" id="back">${esc(t('back'))}</button></header>
    <input id="q" type="search" autocomplete="off" enterkeyhint="done" placeholder="${esc(t('g_find'))}" aria-label="${esc(t('g_find'))}"><div class="pick" id="list"></div>`;
  const fill = () => {
    const w = norm($('#q').value);
    $('#list').innerHTML = data.games.groups.map((c) => { const l = data.games.types.filter((x) => x.group_id === c.id && (!w || norm(c.name).includes(w) || norm(x.name).includes(w)));
      return l.length ? `<h2>${esc(c.name)}</h2><div class="pg">${l.map((x) => `<button type="button" data-ty="${x.id}" aria-pressed="${x.id === m.type}">${esc(x.name)}</button>`).join('')}</div>` : ''; }).join('') || `<p class="sub">${esc(t('g_nofind'))}</p>`;
    app.querySelectorAll('[data-ty]').forEach((b) => { b.onclick = () => players({ ...m, type: Number(b.dataset.ty) }); });
  };
  $('#q').value = q; fill(); $('#q').oninput = () => { after(60000, home); fill(); }; $('#back').onclick = () => players(m);
}
function players(m) {
  if (!typeOf(m.type)) return gone();
  const kind = typeOf(m.type).kind || 'side', solo = kind !== 'side';
  screen = 'players'; after(60000, home);
  const full = () => (solo ? m.o.length > 1 : m.a.length === m.size && m.b.length === m.size), chip = (k, v, on, l) => `<button type="button" data-${k}="${v}" aria-pressed="${on}">${esc(l)}</button>`;
  const top = $('.people') ? $('.people').scrollTop : 0;
  app.innerHTML = `<header><h1>${esc(t('g_who'))}</h1><div class="hb">${data.manage ? `<button type="button" id="edit">${esc(t('p_edit'))}</button>` : ''}<button type="button" id="back">${esc(t('cancel'))}</button></div></header>
    <div class="opts"><div>${many() ? `<button type="button" id="game" class="gm" aria-label="${esc(typeOf(m.type).name + ', ' + t('g_change'))}"><b>${esc(typeOf(m.type).name)}</b><span aria-hidden="true">▾</span></button>` : data.games.types.map((x) => chip('ty', x.id, x.id === m.type, x.name)).join('')}</div>${solo ? '' : `<div>${chip('sz', 1, m.size === 1, t('g_single'))}${chip('sz', 2, m.size === 2, t('g_team'))}</div>`}</div>
    <div class="grid people">${data.people.filter((p) => !p.hidden).map((p) => { const at = m.o.indexOf(p.id), s = solo ? (at >= 0 ? 'a' : '') : m.a.includes(p.id) ? 'a' : m.b.includes(p.id) ? 'b' : ''; return `<button type="button" data-p="${p.id}" data-i="${esc([...p.name][0])}" class="${s && 's' + s}" aria-pressed="${!!s}">${esc(p.name)}${s || p.guest ? `<small>${esc(solo && s ? (kind === 'rank' ? at + 1 + '.' : t('g_in')) : t(s === 'a' ? 'g_s1' : s ? 'g_s2' : 'p_guest'))}</small>` : ''}</button>`; }).join('')}${data.manage ? `<button type="button" class="new" id="new" data-i="+">${esc(t('p_add'))}</button>` : ''}</div>
    <footer class="big"><div class="sub fl">${esc(solo ? (kind === 'rank' && full() ? m.o.map((u, i) => `${i + 1}. ${pName(u)}`).join('  ') : t(kind === 'rank' ? 'g_hr' : 'g_hm')) : full() ? t('g_vs', { a: pSide(m.a), b: pSide(m.b) }) : t(m.a.length < m.size ? 'g_h1' : 'g_h2'))}</div><button type="button" class="go" id="next" ${full() ? '' : 'disabled'}>${esc(t(kind === 'rank' ? 'g_save' : 'g_next'))}</button></footer>`;
  $('.people').scrollTop = top;
  $('#back').onclick = home;
  if ($('#new')) $('#new').onclick = () => newPlayer(m);
  if ($('#edit')) $('#edit').onclick = () => { note = ''; noteErr = false; editPlayers(m); };
  $('#next').onclick = () => (kind === 'rank' ? saveOrder(m, m.o, $('#next')) : kind === 'one' ? winner(m) : result({ la: 0, lb: 0, x: {}, ...m }));
  if ($('#game')) $('#game').onclick = () => choose(m);
  app.querySelectorAll('[data-ty]').forEach((b) => { b.onclick = () => players({ ...m, type: Number(b.dataset.ty) }); });
  app.querySelectorAll('[data-sz]').forEach((b) => { b.onclick = () => { const z = Number(b.dataset.sz); players({ ...m, size: z, a: m.a.slice(0, z), b: m.b.slice(0, z) }); }; });
  app.querySelectorAll('[data-p]').forEach((el) => { el.onclick = () => {
    const id = Number(el.dataset.p);
    if (solo) return players({ ...m, o: m.o.includes(id) ? m.o.filter((x) => x !== id) : [...m.o, id] });
    const a = m.a.filter((x) => x !== id), b = m.b.filter((x) => x !== id);
    if (a.length === m.a.length && b.length === m.b.length) { if (a.length < m.size) a.push(id); else if (b.length < m.size) b.push(id); else return; }
    players({ ...m, a, b });
  }; });
}
// Ein Sieger: Mitspieler stehen fest, jetzt den Sieger antippen
function winner(m) {
  if (!typeOf(m.type)) return gone();
  screen = 'winner'; after(45 * 60000, home); // darf während des Spiels offen bleiben
  const w = m.o.includes(m.win) ? m.win : null;
  app.innerHTML = `<header><div><h1>${esc(t('g_whowon'))}</h1><div class="sub">${esc(typeOf(m.type).name)}</div></div><button type="button" id="back">${esc(t('back'))}</button></header>
    <div class="grid people">${m.o.map((u) => `<button type="button" data-w="${u}" data-i="${esc([...pName(u)][0])}" class="${u === w ? 'sa' : ''}" aria-pressed="${u === w}">${esc(pName(u))}${u === w ? `<small>${esc(t('g_won'))}</small>` : ''}</button>`).join('')}</div>
    <footer class="big"><div id="note" role="status">${esc(w === null ? '' : t('g_win', { name: pName(w) }))}</div><button type="button" class="go" id="save" ${w === null ? 'disabled' : ''}>${esc(t('g_save'))}</button></footer>`;
  $('#back').onclick = () => players(m);
  app.querySelectorAll('[data-w]').forEach((b) => { b.onclick = () => { winner({ ...m, win: Number(b.dataset.w) }); const n = $(`[data-w="${b.dataset.w}"]`); if (n) n.focus({ preventScroll: true }); }; });
  $('#save').onclick = () => saveOrder(m, [w, ...m.o.filter((u) => u !== w)], $('#save'));
}
// Das Spiel wurde inzwischen in der App entfernt
function gone() { note = t('g_gone'); noteErr = true; home(); }
async function saveOrder(m, order, btn) {
  if (busy) return;
  const type = typeOf(m.type); if (!type) return gone();
  busy = true; clearTimeout(timer); btn.disabled = true;
  const what = `${type.name}: ${order.map((u, i) => (type.kind === 'rank' || !i ? `${i + 1}. ` : '') + pName(u)).join(', ')}`;
  try { const r = await submit('/games', { type_id: m.type, order }, what); lastType = m.type; showGroup(type.group_id); saved({ ...m, order }, type, r, [order[0]]); }
  catch (e) { if (e.status === 401) locked(); else { btn.disabled = false; const el = $('#note') || $('footer .sub'); if (el) { el.textContent = e.message; el.className = 'err'; } after(60000, home); } }
  busy = false;
}
// Gast anlegen: er ist danach gleich ausgewählt, wenn noch ein Platz frei ist
function newPlayer(m) {
  screen = 'new'; note = ''; noteErr = false;
  const wait = () => after(90000, home); wait();
  app.innerHTML = `<header><h1>${esc(t('p_new'))}</h1><button type="button" id="back">${esc(t('cancel'))}</button></header>
    <form id="nf"><label for="nn" class="sub">${esc(t('p_name'))}</label><input id="nn" maxlength="40" autocomplete="off" autocapitalize="words" enterkeyhint="done" aria-describedby="note">
      <div class="sub">${esc(t('p_hint'))}</div><div id="note" class="err" role="alert"></div><div class="fb"><button class="go" id="ns">${esc(t('p_save'))}</button></div></form>`;
  $('#back').onclick = () => players(m); $('#nn').oninput = () => { wait(); message('', true); }; $('#nn').focus();
  $('#nf').onsubmit = async (e) => {
    e.preventDefault(); if (busy) return;
    const name = $('#nn').value.trim(); if (!name) return $('#nn').focus();
    busy = true; $('#ns').disabled = true;
    try {
      const { id } = await api('POST', '/people', { name }); await load().catch(() => {});
      if (!data.people.some((p) => p.id === id)) data.people.push({ id, name, guest: true, removable: true });
      const a = [...m.a], b = [...m.b], o = [...m.o]; if ((typeOf(m.type) || {}).kind !== 'side') o.push(id); else if (a.length < m.size) a.push(id); else if (b.length < m.size) b.push(id);
      players({ ...m, a, b, o });
    } catch (er) { if (er.status === 401) locked(); else { $('#ns').disabled = false; message(isNet(er) ? t('offline_try') : er.message, true); } }
    busy = false;
  };
}
function editPlayers(m) {
  screen = 'edit'; after(60000, home);
  const top = $('.people') ? $('.people').scrollTop : 0;
  app.innerHTML = `<header><h1>${esc(t('p_edit_t'))}</h1><button type="button" class="go" id="back">${esc(t('ok'))}</button></header>
    <div class="grid people edit">${data.people.map((p) => { const k = p.hidden ? 'show' : p.removable ? 'del' : 'hide'; return `<button type="button" data-e="${p.id}" data-k="${k}" data-i="${esc([...p.name][0])}" class="${p.hidden ? 'off' : ''}">${esc(p.name)}<small class="${k}">${esc(t('p_' + k))}</small></button>`; }).join('')}</div>
    <footer><div id="note" class="${noteErr ? 'err' : 'sub'}" role="status">${esc(note || t('p_info'))}</div></footer>`;
  $('.people').scrollTop = top;
  $('#back').onclick = () => { note = ''; noteErr = false; players(m); };
  app.querySelectorAll('[data-e]').forEach((el) => { el.onclick = async () => {
    if (busy) return; busy = true;
    const id = Number(el.dataset.e), k = el.dataset.k; note = ''; noteErr = false;
    try { await (k === 'del' ? api('DELETE', '/people/' + id) : api('PATCH', '/people/' + id, { hidden: k === 'hide' })); await load(); }
    catch (e) { if (e.status === 401) { busy = false; return locked(); } note = isNet(e) ? t('offline_try') : e.message; noteErr = true; }
    busy = false;
    const gone = (u) => { const p = data.people.find((x) => x.id === u); return !p || p.hidden; };
    if (screen === 'edit') editPlayers({ ...m, a: m.a.filter((u) => !gone(u)), b: m.b.filter((u) => !gone(u)), o: m.o.filter((u) => !gone(u)) });
  }; });
}
function result(m) {
  // Bleibt lange stehen, damit man während des Spiels nach jeder Runde mittippen kann
  screen = 'result'; after(45 * 60000, home);
  const type = data.games.types.find((x) => x.id === m.type) || { name: '', x01: false }, won = m.la > m.lb ? m.a : m.b, hi = Math.max(m.la, m.lb), lo = Math.min(m.la, m.lb), tie = m.la === m.lb, ok = !tie || (m.la > 0 && !type.x01);
  const stp = (attr, l, v, big) => `<div class="step ${big ? 'xl' : ''}"><button type="button" ${attr} data-d="-1" aria-label="${esc(t('g_less', { s: l }))}">−</button><output>${v}</output><button type="button" ${attr} data-d="1" class="${big ? 'c' : ''}" aria-label="${esc(t('g_more', { s: l }))}">+</button></div>`;
  app.innerHTML = `<header><div><h1>${esc(t('g_res'))}</h1><div class="sub">${esc(type.name)}</div></div><button type="button" id="back">${esc(t('back'))}</button></header>
    <div class="duel">${['a', 'b'].map((k) => `<div class="side ${k}"><div class="nm">${esc(pSide(m[k]))}</div>${stp(`data-s="l${k}"`, pSide(m[k]), m['l' + k], true)}
      <div class="ex">${type.x01 ? m[k].map((u) => `<div><span class="sub">${esc(t('g_180'))}${m[k].length > 1 ? ' ' + esc(pName(u)) : ''}</span>${stp(`data-x="${u}"`, t('g_180') + ' ' + pName(u), m.x[u] || 0)}</div>`).join('') : ''}</div></div>`).join('')}</div>
    <footer class="big"><div id="note" role="status">${esc(!tie ? t(won.length > 1 ? 'g_wins' : 'g_win', { name: pSide(won) }) + ' ' + hi + ':' + lo : ok ? t('g_draw') : t('g_tap'))}</div><button type="button" class="go" id="save" ${ok ? '' : 'disabled'}>${esc(t('g_save'))}</button></footer>`;
  const keep = (sel) => { const el = $(sel); if (el) el.focus({ preventScroll: true }); };
  const lim = (v) => Math.min(99, Math.max(0, v));
  $('#back').onclick = () => players(m);
  app.querySelectorAll('[data-s]').forEach((b) => { b.onclick = () => { const k = b.dataset.s; result({ ...m, [k]: lim(m[k] + Number(b.dataset.d)) }); keep(`[data-s="${k}"][data-d="${b.dataset.d}"]`); }; });
  app.querySelectorAll('[data-x]').forEach((b) => { b.onclick = () => { const u = b.dataset.x; result({ ...m, x: { ...m.x, [u]: lim((m.x[u] || 0) + Number(b.dataset.d)) } }); keep(`[data-x="${u}"][data-d="${b.dataset.d}"]`); }; });
  $('#save').onclick = async () => {
    if (busy) return; if (!typeOf(m.type)) return gone(); busy = true; clearTimeout(timer); $('#save').disabled = true;
    const extra = {}; if (type.x01) for (const u of [...m.a, ...m.b]) if (m.x[u]) extra[u] = { n180: m.x[u] };
    try { const r = await submit('/games', { type_id: m.type, a: m.a, b: m.b, la: m.la, lb: m.lb, extra }, `${pSide(m.a)} ${m.la}:${m.lb} ${pSide(m.b)}`); lastType = m.type; showGroup(type.group_id); saved(m, type, r, tie ? [] : won); }
    catch (e) { if (e.status === 401) locked(); else { $('#save').disabled = false; message(e.message, true); after(45 * 60000, home); } }
    busy = false;
  };
}
function saved(m, type, r, won) {
  screen = 'done';
  app.innerHTML = `<div class="mid"><div class="sub">${esc(t('g_saved', { type: type.name }))}</div>${m.order ? '' : `<div class="final">${m.la} : ${m.lb}</div>`}<h1 role="status">${esc(!won.length ? t('g_draw') : t(won.length > 1 ? 'g_wins' : 'g_win', { name: pSide(won) }))}</h1>${m.order ? `<div class="sub">${esc(type.kind === 'rank' ? m.order.map((u, i) => `${i + 1}. ${pName(u)}`).join('  ') : t('g_beat', { l: m.order.slice(1).map(pName).join(', ') }))}</div>` : ''}
    <div class="btns"><button type="button" id="undo">${esc(t('undo'))}</button><button type="button" id="ok">${esc(t('g_table'))}</button><button type="button" class="go" id="again">${esc(t('g_again'))}</button></div></div>
    <footer style="justify-content:center"><div id="note" class="sub" role="status">${esc(t(r.queued ? 'queued' : 'g_auto'))}</div></footer>`;
  const back = () => { home(); refresh(); };
  after(15000, back);
  $('#ok').onclick = back;
  $('#again').onclick = () => { load().catch(() => {}); if (!m.order) return result({ ...m, la: 0, lb: 0, x: {} }); const { order, win, ...n } = m; if (type.kind === 'one') winner(n); else players({ ...n, o: [] }); };
  $('#undo').onclick = async () => {
    if (busy) return; busy = true; clearTimeout(timer); app.querySelectorAll('button').forEach((x) => { x.disabled = true; });
    try { await revoke('/games', r); if (!m.order) result(m); else if (type.kind === 'one') winner(m); else players(m); }
    catch (e) { if (e.status === 401) locked(); else { app.querySelectorAll('button').forEach((x) => { x.disabled = false; }); message(isNet(e) ? t('offline_try') : e.message, true); after(8000, back); } }
    busy = false;
  };
}
function who() {
  clearTimeout(timer); screen = data.games ? 'pick' : 'who';
  if (data.games) after(30000, home);
  const top = $('.people') ? $('.people').scrollTop : 0;
  app.innerHTML = `<header><h1>${esc(t('who'))}</h1>${data.games ? `<button type="button" id="back">${esc(t('cancel'))}</button>` : `<div class="sub">${esc(data.club)}</div>`}</header>
    <div class="grid people">${data.people.filter((p) => !p.hidden && !p.guest).map((p) => `<button type="button" data-p="${p.id}" data-i="${esc([...p.name][0])}">${esc(p.name)}</button>`).join('')}</div>
    ${footer(data.games ? '' : fullBtn())}`;
  $('.people').scrollTop = top;
  app.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { note = ''; noteErr = false; drink(data.people.find((p) => p.id === Number(b.dataset.p))); }; });
  if ($('#back')) $('#back').onclick = home;
  bindFull();
}
// Doppeltipp: Der zweite Tipp trifft sonst schon den Knopf, der auf der nächsten Seite an derselben Stelle steht
let calmH = null;
const calm = () => { app.style.pointerEvents = 'none'; clearTimeout(calmH); calmH = setTimeout(() => { app.style.pointerEvents = ''; }, 600); };
function drink(p) {
  screen = 'drink'; calm();
  const types = [...data.types].sort((a, b) => (b.id === p.usual) - (a.id === p.usual));
  app.innerHTML = `<header><div><h1>${esc(t('what', { name: p.name }))}</h1>${balance(p.balance_cents)}</div><button type="button" id="back">${esc(t('back'))}</button></header>
    <div class="grid drinks">${types.map((x) => `<button type="button" data-t="${x.id}" class="${x.id === p.usual ? 'go' : ''}"><span class="p">${x.id === p.usual ? esc(t('usual')) : ''}</span><span><span class="n">${esc(x.name)}</span><br><span class="p">${esc(eur(x.amount_cents))}</span></span></button>`).join('') || `<p class="sub">${esc(t('empty'))}</p>`}</div>
    <footer><div id="note" class="sub" role="status">${esc(t('tap'))}</div></footer>`;
  $('#back').onclick = who;
  after(30000, home); // niemand tippt weiter: zurück zur Auswahl
  app.querySelectorAll('[data-t]').forEach((b) => { b.onclick = async () => {
    if (busy) return; busy = true; clearTimeout(timer); app.querySelectorAll('button').forEach((x) => { x.disabled = true; });
    try { done(p, data.types.find((x) => x.id === Number(b.dataset.t)), await submit('/entries', { person_id: p.id, type_id: Number(b.dataset.t) }, `${p.name}, ${data.types.find((x) => x.id === Number(b.dataset.t)).name}`)); }
    catch (e) {
      if (e.status === 401) locked();
      else { app.querySelectorAll('button').forEach((x) => { x.disabled = false; }); message(e.message, true); after(30000, home); }
    }
    busy = false;
  }; });
}
function done(p, type, r) {
  screen = 'done'; calm();
  app.innerHTML = `<div class="mid"><svg viewBox="0 0 112 112" fill="none" aria-hidden="true"><circle cx="56" cy="56" r="56" fill="var(--accent)"/><path d="M33 58l16 16 31-34" stroke="var(--on-accent)" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/></svg>
    <h1 role="status">${esc(t('done', { item: type.name, name: p.name }))}</h1>${balance(r.balance_cents)}
    <div class="btns"><button type="button" id="undo">${esc(t('undo'))}</button><button type="button" class="go" id="ok">${esc(t('ok'))}</button></div></div>
    <footer style="justify-content:center"><div id="note" class="sub" role="status">${esc(t(r.queued ? 'queued' : 'auto'))}</div></footer>`;
  const back = () => { home(); refresh(); };
  after(10000, back);
  $('#ok').onclick = back;
  $('#undo').onclick = async () => {
    if (busy) return; busy = true; clearTimeout(timer); $('#undo').disabled = true;
    try { await revoke('/entries', r); note = t('undone'); noteErr = false; back(); }
    catch (e) { if (e.status === 401) locked(); else { $('#undo').disabled = false; message(isNet(e) ? t('offline_try') : e.message, true); after(8000, back); } }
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
    catch (e) { if ($('#set')) $('#set').disabled = false; message(isNet(e) ? t('offline_try') : e.message, true); }
  };
}
// Im Hintergrund aktuell halten: neue Personen, Preise, Sperre
async function refresh() {
  if (!idle() && screen !== 'locked' && screen !== 'offline') return;
  try {
    if (data) await flush();
    const was = noteErr; await load(); if (was) { note = ''; noteErr = false; }
    if (idle() || screen === 'locked' || screen === 'offline') home();
  } catch (e) {
    if (e.status === 401) { if (idle() || screen === 'offline') locked(); }
    else if (idle()) message(t('offline'), true);
  }
}
async function start() {
  try { await load(); home(); sync(); }
  catch (e) {
    if (e.status === 401) return locked();
    screen = 'offline'; app.innerHTML = '<div class="mid"><p class="sub">…</p></div>'; setTimeout(() => { if (screen === 'offline') start(); }, 5000);
  }
}
// Bildschirm anlassen, solange die Seite sichtbar ist
const awake = async () => { try { if (navigator.wakeLock && document.visibilityState === 'visible') await navigator.wakeLock.request('screen'); } catch {} };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { awake(); refresh(); } });
document.addEventListener('click', awake, { once: true });
document.addEventListener('fullscreenchange', () => { if (idle()) home(); });
setInterval(refresh, 60000);
setInterval(sync, 15000);
window.addEventListener('online', sync);
awake();
if (link) api('GET', '').catch(() => {}).then(() => setup(link[2])); else start();
