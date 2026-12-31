'use strict';
// Prüft den Server: Rechte, Geld, Anmeldung, Tablet, Update einer alten Datenbank. Start mit: npm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { start, sha } = require('./helfer');
const eq = assert.equal;

// Test mit eigenem Server und den Personen chef, hans, eva
const mit = (name, fn, opt) => test(name, async () => {
  const s = await start(opt);
  try { const ids = opt && opt.sql ? {} : Object.fromEntries(['chef', 'hans', 'eva'].map((n) => [n, s.user(n)])); await fn(s, ids); eq(s.alive(), true, 'Server läuft noch'); assert.ok(!s.log().includes('[Fehler]'), s.log()); }
  finally { await s.stop(); }
});
const saldo = async (s, C, id) => (await s.api('chef', 'GET', C + '/users')).d.find((u) => u.id === id).balance_cents;
const kasse = async (s, C) => (await s.api('chef', 'GET', C + '/cash')).d.balance_cents;

mit('Kaputte Anfragen beenden den Server nicht', async (s) => {
  const x = { toString: 1 };
  for (const [p, b] of [['/api/login', { email: x }], ['/auth/email', { token: x }], ['/auth/verify', { token: x }], ['/api/login', '{kaputt'], ['/api/login', '['.repeat(4000) + ']'.repeat(4000)]]) eq((await s.api('', 'POST', p, b)).s, 400, p);
  eq((await s.api('chef', 'POST', '/api/me/email', { email: x })).s, 400);
});

mit('Rechte: Gruppen getrennt, Verwaltung nur für Admins', async (s, { hans }) => {
  const C = await s.club('strafe', ['hans']);
  for (const p of ['', '/users', '/penalties', '/log', '/seasons', '/stats']) { eq((await s.api('eva', 'GET', C + p)).s, 404, 'fremd ' + p); eq((await s.api('', 'GET', C + p)).s, 401, 'unangemeldet ' + p); }
  for (const [m, p] of [['PATCH', ''], ['POST', '/reset'], ['DELETE', ''], ['POST', '/people'], ['POST', '/tablets'], ['POST', '/invite'], ['PUT', `/users/${hans}/admin`], ['POST', '/seasons/close'], ['POST', '/penalty-types']]) eq((await s.api('hans', m, C + p, {})).s, 403, m + ' ' + p);
  eq((await s.api('hans', 'GET', C)).d.invite_code, undefined);
  assert.ok((await s.api('hans', 'GET', C + '/users')).d.every((u) => !('email' in u)));
});

mit('Konto: Einträge, Einzahlung, Auszahlung, Kasse', async (s, { hans }) => {
  const C = await s.club('kaffee', ['hans'], { cashbook: true }), ty = (await s.api('chef', 'GET', C + '/penalty-types')).d[0];
  await s.api('hans', 'POST', C + '/penalties', { receiver_id: hans, type_id: ty.id, quantity: 2 });
  const p = await s.api('hans', 'POST', C + '/deposits', { amount_cents: 1000 });
  eq(p.d.status, 'pending'); eq(await saldo(s, C, hans), -2 * ty.amount_cents); eq(await kasse(s, C), 0);
  eq((await s.api('hans', 'POST', `${C}/deposits/${p.d.id}/confirm`)).s, 403);
  eq((await s.api('chef', 'POST', `${C}/deposits/${p.d.id}/confirm`)).s, 200); eq((await s.api('chef', 'POST', `${C}/deposits/${p.d.id}/confirm`)).s, 400);
  const rest = 1000 - 2 * ty.amount_cents;
  eq(await saldo(s, C, hans), rest); eq(await kasse(s, C), 1000);
  eq((await s.api('hans', 'POST', `${C}/accounts/${hans}/payout`, { amount_cents: 1 })).s, 403);
  for (const a of [rest + 1, 0, -5, null, 'abc']) eq((await s.api('chef', 'POST', `${C}/accounts/${hans}/payout`, { amount_cents: a })).s, 400, String(a));
  const w = await s.api('hans', 'DELETE', `${C}/users/${hans}`); eq(w.s, 409); eq(w.d.balance_cents, rest);
  eq((await s.api('chef', 'POST', `${C}/accounts/${hans}/payout`, { amount_cents: rest })).s, 200);
  eq(await saldo(s, C, hans), 0); eq(await kasse(s, C), 1000 - rest); eq((await s.api('hans', 'DELETE', `${C}/users/${hans}`)).s, 200);
});

mit('Zeitraum: abrechnen, bezahlt, rückgängig, umschalten', async (s, { hans }) => {
  const C = await s.club('strafe', ['hans'], { cashbook: true }), ty = (await s.api('chef', 'GET', C + '/penalty-types')).d[0], id = (await s.api('chef', 'GET', C + '/seasons')).d[0].id;
  await s.api('chef', 'POST', C + '/penalties', { receiver_id: hans, type_id: ty.id });
  eq((await s.api('chef', 'PUT', `${C}/seasons/${id}/payments/${hans}`, { paid: true })).s, 400, 'laufend');
  await s.api('chef', 'POST', C + '/seasons/close', {}); eq((await s.api('chef', 'PUT', `${C}/seasons/${id}/payments/${hans}`, { paid: true })).s, 200);
  eq(await kasse(s, C), ty.amount_cents); eq((await s.api('chef', 'POST', C + '/seasons/reopen')).s, 409);
  eq((await s.api('chef', 'PATCH', C, { account_mode: true })).s, 200); eq(await kasse(s, C), ty.amount_cents); eq(await saldo(s, C, hans), 0);
  await s.api('chef', 'POST', C + '/deposits', { user_id: hans, amount_cents: 500 }); eq((await s.api('chef', 'PATCH', C, { account_mode: false })).s, 400); eq(await kasse(s, C), ty.amount_cents + 500);
});

mit('Kassenbuch: Anfangsbestand ersetzt, Kassensturz braucht einen Betrag', async (s) => {
  const C = await s.club('kaffee', [], { cashbook: true });
  for (const a of [10000, 12000]) await s.api('chef', 'POST', C + '/cash', { kind: 'opening', amount_cents: a });
  await s.api('chef', 'POST', C + '/cash', { kind: 'expense', amount_cents: 500, note: 'Bohnen' }); eq(await kasse(s, C), 11500);
  eq((await s.api('chef', 'POST', C + '/cash', { kind: 'count', amount_cents: null })).s, 400);
});

mit('Spiele: Einsatz und Runde, Gäste zahlen nichts', async (s, { chef, hans, eva }) => {
  const C = await s.club('dart', ['hans', 'eva']), g = (await s.api('chef', 'GET', C + '/games')).d.types[0].id, dr = (await s.api('chef', 'GET', C + '/penalty-types')).d.find((x) => x.kind === 'drink');
  const tom = (await s.api('hans', 'POST', C + '/guests', { name: 'Tom' })).d.id; eq((await s.api('hans', 'POST', C + '/guests', { name: 'tom' })).s, 400);
  const id = (await s.api('chef', 'POST', C + '/games', { type_id: g, a: [chef, hans], b: [eva, tom], la: 3, lb: 1, stake: true, round_type_id: dr.id })).d.id;
  const rows = s.db.prepare('SELECT receiver_id r, amount_cents c FROM penalties WHERE game_id = ?').all(id);
  eq(rows.length, 4); assert.ok(rows.every((x) => x.r !== tom)); eq((await s.api('chef', 'POST', C + '/penalties', { receiver_id: tom, type_id: dr.id })).s, 400);
  eq((await s.api('hans', 'DELETE', `${C}/games/${id}`)).s, 403); eq((await s.api('chef', 'DELETE', `${C}/games/${id}`)).s, 200); eq(s.db.prepare('SELECT COUNT(*) n FROM penalties').get().n, 0);
});

mit('Spiele mit einem Sieger und mit Reihenfolge', async (s, { chef, hans, eva }) => {
  const C = await s.club('dart', ['hans', 'eva']), g = (await s.api('chef', 'GET', C + '/games')).d, T = (n) => g.types.find((x) => x.name === n).id, dr = (await s.api('chef', 'GET', C + '/penalty-types')).d.find((x) => x.kind === 'drink');
  eq(g.groups.length, 3); const add = (b) => s.api('hans', 'POST', C + '/games', b), last = () => s.db.prepare('SELECT receiver_id r, amount_cents c FROM penalties ORDER BY id DESC').all();
  for (const o of [[], [chef], [chef, chef], [chef, 999], 'x', null, [chef, '2']]) eq((await add({ type_id: T('Uno'), order: o })).s, 400, JSON.stringify(o));
  for (const p of [undefined, eva, 999]) eq((await add({ type_id: T('Uno'), order: [eva, chef, hans], round_type_id: dr.id, payer: p })).s, 400, 'Zahler ' + p);
  eq(last().length, 0); eq(s.db.prepare('SELECT COUNT(*) n FROM games').get().n, 0);
  await add({ type_id: T('Uno'), order: [eva, chef, hans], round_type_id: dr.id, payer: chef }); assert.deepEqual(last(), [{ r: chef, c: dr.amount_cents }]);
  const r = await add({ type_id: T('Kniffel'), order: [hans, eva, chef], round_type_id: dr.id, round_all: true, stake: true }); eq(last().length, 5); assert.deepEqual(last()[0], { r: chef, c: 2 * dr.amount_cents });
  const tom = (await s.api('hans', 'POST', C + '/guests', { name: 'Tom' })).d.id; await add({ type_id: T('Kniffel'), order: [hans, eva, tom], round_type_id: dr.id }); eq(last().length, 5, 'Gast zahlt nichts');
  const l = (await s.api('eva', 'GET', C + '/games')).d.list; assert.deepEqual([...l[1].a, ...l[1].b], [hans, eva, chef]); eq(l[1].kind, 'rank'); eq(l[1].payer, chef);
  eq((await s.api('hans', 'DELETE', `${C}/games/${r.d.id}`)).s, 200); eq(last().length, 1);
});

mit('Spiele verwalten: anlegen, ändern, entfernen', async (s, { chef, hans }) => {
  const C = await s.club('dart', ['hans']), D = await s.club('dart'), G = async (c = C) => (await s.api('chef', 'GET', c + '/games')).d, A = (m, p, b) => s.api('chef', m, C + p, b);
  let g = await G(); const uno = g.types.find((x) => x.name === 'Uno'), fremd = (await G(D)).groups[0].id;
  for (const [m, p] of [['POST', '/game-types'], ['PUT', '/game-types/' + uno.id], ['DELETE', '/game-types/' + uno.id], ['POST', '/game-groups'], ['PUT', '/game-groups/' + g.groups[0].id], ['DELETE', '/game-groups/' + g.groups[0].id]]) eq((await s.api('hans', m, C + p, {})).s, 403, m + p);
  for (const b of [{ name: '' }, { name: 'uno' }, { name: 'X', kind: 'x' }, { name: 'X', group_id: fremd }, { name: 'X', group_id: null }]) eq((await A('POST', '/game-types', b)).s, 400, JSON.stringify(b));
  const id = (await A('POST', '/game-types', { name: 'Skat', kind: 'one', group_id: g.groups[2].id })).d.id;
  eq((await A('PUT', '/game-types/' + id, { name: 'Skat 2', kind: 'rank', group_id: g.groups[1].id })).s, 200); g = await G(); assert.deepEqual((({ name, kind, group_id, active }) => ({ name, kind, group_id, active }))(g.types.find((x) => x.id === id)), { name: 'Skat 2', kind: 'rank', group_id: g.groups[1].id, active: true });
  await A('POST', '/games', { type_id: id, order: [chef, hans] }); eq((await A('PUT', '/game-types/' + id, { kind: 'one' })).s, 400, 'Wertung bleibt'); eq((await A('DELETE', '/game-types/' + id)).s, 400, 'hat Ergebnisse');
  await A('PUT', '/game-types/' + id, { name: 'Skat 3', active: false }); g = await G(); eq(g.list[0].type_name, 'Skat 3'); eq((await A('POST', '/games', { type_id: id, order: [chef, hans] })).s, 400, 'ausgeblendet');
  eq((await A('DELETE', '/game-types/' + uno.id)).s, 200); eq((await A('DELETE', '/game-groups/' + g.groups[0].id)).s, 400, 'nicht leer');
  const k = (await A('POST', '/game-groups', { name: 'Outdoor', icon: '<x>' })).d.id; eq((await A('POST', '/game-groups', { name: 'outdoor' })).s, 400); await A('PUT', '/game-groups/' + k, { up: true }); g = await G(); eq(g.groups[2].id, k); eq(g.groups[2].icon, 'games'); eq((await A('DELETE', '/game-groups/' + k)).s, 200);
  eq((await s.api('chef', 'PUT', `${D}/game-types/${id}`, { name: 'Y' })).s, 404, 'andere Gruppe');
});

mit('Anmeldung: Einladung, falscher Code, persönlicher Link, Sitzung verlängert sich', async (s) => {
  const C = await s.club('kaffee'), code = (await s.api('chef', 'GET', C)).d.invite_code, L = (b) => s.api('', 'POST', '/api/login', b);
  eq((await L({ email: 'neu@x.at', invite: 'falsch' })).s, 400); eq((await L({ email: 'neu@x.at', invite: code })).s, 200, 'gleich nochmal'); eq((await L({ email: 'neu@x.at', invite: code })).s, 429);
  // Unbekannte Adressen verhalten sich wie bekannte
  eq((await L({ email: 'fremd@x.at' })).s, 200); eq((await L({ email: 'fremd@x.at' })).s, 429); eq(s.db.prepare("SELECT COUNT(*) n FROM login_tokens WHERE email = 'fremd@x.at'").get().n, 0);
  const token = /token=([\w-]+)/.exec(s.log())[1];
  const seite = await s.api('', 'GET', '/auth/verify?token=' + token); eq(seite.s, 200); eq(s.db.prepare('SELECT COUNT(*) n FROM login_tokens').get().n, 1, 'Öffnen verbraucht nichts');
  const v = await s.api('', 'POST', '/auth/verify', { token }), sid = /sid=([^;]+)/.exec(v.h.get('set-cookie'))[1]; eq(v.s, 303); eq((await s.api(sid, 'GET', '/api/me')).d.clubs.length, 1);
  eq((await s.api(sid, 'GET', '/api/me')).h.get('set-cookie'), null, 'frisch: keine Verlängerung');
  s.db.prepare('UPDATE sessions SET expires_at = ? WHERE id_hash = ?').run(Date.now() + 5 * 86400000, sha(sid));
  assert.match((await s.api(sid, 'GET', '/api/me')).h.get('set-cookie'), /Max-Age=2592000/); assert.ok(s.db.prepare('SELECT expires_at e FROM sessions WHERE id_hash = ?').get(sha(sid)).e > Date.now() + 29 * 86400000);
  assert.match((await s.api(sid, 'POST', '/api/logout')).h.get('set-cookie'), /Max-Age=0/); eq((await s.api(sid, 'GET', '/api/me')).s, 401);
});

mit('Tablet: nur eigene Rechte, nichts doppelt, Rückgängig', async (s, { hans, chef }) => {
  const C = await s.club('kaffee', ['hans']), code = (await s.api('chef', 'POST', C + '/tablets')).d.link.split('.').pop();
  const a = await s.api('', 'POST', '/api/tablet/activate', { code }), cookie = a.h.get('set-cookie').split(';')[0]; eq((await s.api('', 'POST', '/api/tablet/activate', { code })).s, 400);
  const T = (m, p, b) => s.api('', m, '/api/tablet' + p, b, { cookie }), d = (await T('GET', '')).d; assert.ok(!JSON.stringify(d).includes('@'));
  eq((await s.api('', 'GET', C, null, { cookie })).s, 401);
  const e = { person_id: hans, type_id: d.types[0].id, key: 'schluessel-1' }, r = await T('POST', '/entries', e); eq((await T('POST', '/entries', e)).d.id, r.d.id); eq(s.db.prepare('SELECT COUNT(*) n FROM penalties').get().n, 1);
  eq((await T('DELETE', '/entries/key/schluessel-1')).s, 200); eq(s.db.prepare('SELECT COUNT(*) n FROM penalties').get().n, 0);
  eq((await T('POST', '/people', { name: 'X' })).s, 403); eq((await T('POST', '/games', {})).s, 404);
});

mit('Listen: Standardlänge und „Ältere laden“', async (s, { hans }) => {
  const C = await s.club('kaffee', ['hans']), cid = Number(C.split('/').pop()), sid = s.db.prepare('SELECT id FROM seasons WHERE club_id = ?').get(cid).id;
  const ins = s.db.prepare("INSERT INTO penalties (club_id, season_id, receiver_id, giver_id, type_name, amount_cents, created_at) VALUES (?, ?, ?, ?, 'K', 50, ?)");
  s.db.transaction(() => { for (let i = 0; i < 1500; i++) ins.run(cid, sid, hans, hans, new Date(1.7e12 + i * 1000).toISOString()); })();
  eq((await s.api('hans', 'GET', C + '/penalties')).d.length, 1000); eq((await s.api('hans', 'GET', C + '/penalties?limit=2000')).d.length, 1500); eq((await s.api('hans', 'GET', C + '/penalties?limit=x')).d.length, 1000);
});

test('Gruppe leeren nur mit Sicherung', async () => {
  const s = await start();
  try {
    s.user('chef'); const C = await s.club('strafe'); fs.writeFileSync(path.join(s.dir, 'pre-update'), 'x');
    eq((await s.api('chef', 'POST', C + '/reset', { confirm: 'Gruppe strafe' })).s, 500); eq((await s.api('chef', 'DELETE', C, { confirm: 'Gruppe strafe' })).s, 500); eq((await s.api('chef', 'GET', C)).s, 200);
    fs.rmSync(path.join(s.dir, 'pre-update')); eq((await s.api('chef', 'POST', C + '/reset', { confirm: 'falsch' })).s, 400); eq((await s.api('chef', 'DELETE', C, { confirm: 'Gruppe strafe' })).s, 200);
    eq(fs.readdirSync(path.join(s.dir, 'pre-update')).length, 1);
  } finally { await s.stop(); }
});

mit('Update einer alten Datenbank verändert keine Daten', async (s) => {
  const Database = require('better-sqlite3'), alt = new Database(':memory:'); alt.pragma('foreign_keys = OFF'); alt.exec(fs.readFileSync(path.join(__dirname, 'alt.sql'), 'utf8'));
  for (const { name } of alt.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
    const cols = alt.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name).join(', ');
    assert.deepEqual(s.db.prepare(`SELECT ${cols} FROM ${name}`).all(), alt.prepare(`SELECT ${cols} FROM ${name}`).all(), name);
  }
  eq(s.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); eq(fs.readdirSync(path.join(s.dir, 'pre-update')).length, 1, 'Sicherung vor dem Update');
  // Alte Spieltypen landen in „Dart“, fertige Kategorien lassen sich dazuholen
  const dc = s.db.prepare('SELECT id FROM clubs WHERE games = 1').get().id, g = (await s.api('chef', 'GET', `/api/clubs/${dc}/games`)).d; assert.deepEqual(g.groups.map((x) => x.name), ['Dart']); assert.ok(g.types.every((x) => x.group_id === g.groups[0].id && x.kind === 'side')); eq(g.list[0].kind, 'side');
  eq(g.kits.length, 2); eq((await s.api('chef', 'POST', `/api/clubs/${dc}/game-groups`, { kit: 'board' })).s, 200); eq((await s.api('chef', 'GET', `/api/clubs/${dc}/games`)).d.groups.length, 2);
  const clubs = (await s.api('chef', 'GET', '/api/me')).d.clubs; eq(clubs.length, 3);
  for (const c of clubs) for (const p of ['', '/users', '/penalties', '/seasons', '/cash', '/log', '/stats']) eq((await s.api('anna', 'GET', `/api/clubs/${c.id}${p}`)).s, 200, c.name + p);
}, { sql: fs.readFileSync(path.join(__dirname, 'alt.sql'), 'utf8') });

test('Sicherung: Werte aus der .env, unsinnige werden ersetzt', async () => {
  for (const [keep, h, want] of [['30', '12', 'alle 12 h, behält 30 '], ['0', '-1', 'alle 24 h, behält 14 '], ['', 'x', 'alle 24 h, behält 14 '], ['5.7', '0', 'alle 24 h, behält 5 '], ['5000', '720', 'alle 500 h, behält 1000 ']]) {
    const c = require('node:child_process').spawn(process.execPath, [path.join(__dirname, '../backup.js')], { env: { ...process.env, BACKUP_KEEP: keep, BACKUP_INTERVAL_HOURS: h, DB_FILE: '/gibt/es/nicht' } });
    const out = await new Promise((r) => c.stdout.once('data', (x) => r(String(x)))); c.kill(); assert.ok(out.includes(want), out);
  }
});

mit('Kennung: derselbe Vorgang bucht nur einmal', async (s, { chef, hans }) => {
  const C = await s.club('kaffee', ['hans'], { cashbook: true }), D = await s.club('dart', ['hans']), n = (t) => s.db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, ty = (await s.api('chef', 'GET', C + '/penalty-types')).d[0].id;
  const gt = (await s.api('chef', 'GET', D + '/games')).d.types.find((x) => x.name === 'Uno').id; let i = 0;
  for (const [p, b, t] of [[C + '/deposits', { user_id: hans, amount_cents: 500 }, 'deposits'], [C + `/accounts/${hans}/payout`, { amount_cents: 100 }, 'deposits'], [C + '/penalties', { receiver_id: chef, type_id: ty }, 'penalties'], [C + '/cash', { kind: 'expense', amount_cents: 5, note: 'x' }, 'cash_entries'], [D + '/games', { type_id: gt, order: [chef, hans] }, 'games'], [C + '/seasons/close', {}, 'seasons']]) {
    const h = { 'X-Key': 'schluessel-0000' + ++i }, vor = n(t), r = await Promise.all([1, 2, 3].map(() => s.api('chef', 'POST', p, b, h)));
    assert.deepEqual(r.map((x) => x.s), [200, 200, 200], p); eq(n(t), vor + 1, p); eq(r.filter((x) => x.d.repeated).length, 2, p); eq(new Set(r.map((x) => x.d.id)).size, 1, p);
    await s.api('chef', 'POST', p, b); eq(n(t), vor + 2, p + ' ohne Kennung wie bisher');
  }
  const h = { 'X-Key': 'schluessel-00001' }, vor = n('deposits');
  eq((await s.api('hans', 'POST', C + '/deposits', { amount_cents: 500 }, h)).d.repeated, undefined, 'Kennung gilt pro Person'); eq(n('deposits'), vor + 1);
  eq((await s.api('chef', 'POST', C + '/cash', {}, h)).s, 400, 'anderer Weg'); eq((await s.api('chef', 'POST', C + '/cash', {}, { 'X-Key': 'kurz' })).s, 400);
  // Fehler werden nicht gemerkt: berichtigt geht es mit derselben Kennung
  const f = { 'X-Key': 'schluessel-fehler' }; eq((await s.api('chef', 'POST', C + '/deposits', { amount_cents: 0 }, f)).s, 400); eq((await s.api('chef', 'POST', C + '/deposits', { amount_cents: 5 }, f)).s, 200);
  eq((await s.api('chef', 'DELETE', C, { confirm: 'Gruppe kaffee' })).s, 200);
});
mit('Kassenbuch: nur echte, vergangene Tage', async (s) => {
  const C = await s.club('strafe', [], { cashbook: true }), heute = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Vienna' }), b = { kind: 'expense', amount_cents: 5, note: 'x' };
  for (const [date, want] of [['2026-02-31', 400], ['2099-01-01', 400], ['1900-01-01', 400], ['2024-02-29', 200], [heute, 200], [undefined, 200]]) eq((await s.api('chef', 'POST', C + '/cash', { ...b, date })).s, want, String(date));
});
mit('Abrechnen: zwei Admins gleichzeitig zählen einmal', async (s) => {
  const C = await s.club('strafe'), id = (await s.api('chef', 'GET', C + '/seasons')).d[0].id, n = () => s.db.prepare('SELECT COUNT(*) n FROM seasons').get().n;
  eq((await s.api('chef', 'POST', C + '/seasons/close', { season_id: id })).s, 200); eq((await s.api('chef', 'POST', C + '/seasons/close', { season_id: id })).s, 409); eq(n(), 2);
  eq((await s.api('chef', 'POST', C + '/seasons/reopen', { season_id: id })).s, 409); eq(n(), 2); eq((await s.api('chef', 'POST', C + '/seasons/reopen', {})).s, 200, 'alte Oberfläche'); eq(n(), 1);
});
mit('Entfernen mit neuem Einladungslink', async (s, { chef, hans, eva }) => {
  const C = await s.club('strafe', ['hans', 'eva']), code = async () => (await s.api('chef', 'GET', C)).d.invite_code, alt = await code();
  eq((await s.api('hans', 'DELETE', `${C}/users/${hans}`, { new_invite: true })).s, 200); eq(await code(), alt, 'wer selbst geht, ändert nichts'); eq((await s.api('hans', 'POST', '/api/join', { code: alt })).s, 200);
  await s.api('chef', 'DELETE', `${C}/users/${eva}`); eq(await code(), alt, 'ohne Häkchen');
  eq((await s.api('chef', 'DELETE', `${C}/users/${hans}`, { new_invite: true })).d.new_invite, true); assert.notEqual(await code(), alt); eq((await s.api('hans', 'POST', '/api/join', { code: alt })).s, 404);
});
mit('E-Mail geändert: andere Geräte abgemeldet', async (s, { hans }) => {
  for (const x of ['tablet', 'mailapp']) s.db.prepare('INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha(x), hans, Date.now() + 40 * 86400000);
  eq((await s.api('hans', 'POST', '/api/me/email', { email: 'neu@x.at' })).s, 200); await warte(() => /auth\/email\?token=/.test(s.log()), 'Link'); const token = /auth\/email\?token=([\w-]+)/.exec(s.log())[1];
  eq((await s.api('mailapp', 'POST', '/auth/email', { token })).s, 200); for (const [x, want] of [['hans', 200], ['mailapp', 200], ['tablet', 401], ['eva', 200]]) eq((await s.api(x, 'GET', '/api/me')).s, want, x);
});

test('Sicherung: Neustarts verdrängen nichts, kaputte zählen nicht', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sicherung-')), out = path.join(dir, 'b'), file = path.join(dir, 'data.sqlite'), D = require('better-sqlite3');
  const name = (h) => `data-${new Date(Date.now() - h * 36e5).toISOString().replace(/[:.]/g, '-')}.sqlite`, ls = () => fs.readdirSync(out).sort();
  const lauf = () => { const r = require('node:child_process').spawnSync(process.execPath, ['-e', 'require(process.argv[1]).tick()', path.join(__dirname, '../backup.js')], { encoding: 'utf8', env: { ...process.env, DB_FILE: file, BACKUP_DIR: out, BACKUP_KEEP: '3', BACKUP_INTERVAL_HOURS: '24' } }); eq(r.status, 0, r.stderr); return r.stderr; };
  try {
    let d = new D(file); d.pragma('journal_mode = WAL'); d.exec('CREATE TABLE x (a); INSERT INTO x VALUES (7)'); d.close(); fs.mkdirSync(out);
    lauf(); eq(ls().length, 1, 'erste sofort'); d = new D(path.join(out, ls()[0]), { readonly: true }); eq(d.prepare('SELECT a FROM x').get().a, 7); d.close();
    for (const f of ls()) fs.unlinkSync(path.join(out, f));
    const alt = [73, 49, 2].map(name); for (const f of alt) fs.writeFileSync(path.join(out, f), 'alt');
    lauf(); lauf(); assert.deepEqual(ls(), alt, 'Neustarts ändern nichts');
    fs.unlinkSync(path.join(out, alt[2])); const neu = name(25); fs.writeFileSync(path.join(out, neu), 'alt'); fs.writeFileSync(path.join(out, name(1) + '.teil'), 'Abbruch');
    lauf(); eq(ls().length, 3); assert.deepEqual(ls().slice(0, 2), [alt[1], neu], 'fällig: älteste weg, Rest eines Abbruchs weg');
    // Kaputte Datenbank: Meldung im Log, alte Sicherungen bleiben
    fs.unlinkSync(path.join(out, ls()[2])); const vorher = ls(); fs.writeFileSync(file, 'kaputt'.repeat(2000)); assert.match(lauf(), /\[backup\] Fehler/); assert.deepEqual(ls().filter((f) => !f.endsWith('.teil')), vorher);
    fs.unlinkSync(path.join(out, neu)); fs.unlinkSync(file); d = new D(file); d.exec('CREATE TABLE x (a)'); d.close(); fs.writeFileSync(path.join(out, name(-48)), 'alt'); lauf(); eq(ls().length, 3, 'Stand aus der Zukunft hält nichts auf');
    const stand = ls(); lauf(); assert.deepEqual(ls(), stand, 'und löst keine Sicherung nach der anderen aus');
    for (const f of ls()) fs.unlinkSync(path.join(out, f)); for (const h of [-48, -49, -50]) fs.writeFileSync(path.join(out, name(h)), 'alt'); lauf(); eq(ls().filter((f) => f < name(0)).length, 1, 'neue Sicherung bleibt');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Texte: alle Sprachen vollständig, gleiche Platzhalter, Änderungsverlauf gültig', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), m = /\/\*I18N\*\/\s*const I18N = ([\s\S]*?);\s*\/\*END-I18N\*\//.exec(html), t = require('node:vm').runInNewContext(`(${m[1]})`);
  const ph = (x) => [...new Set(String(x).match(/\{\w+\}/g) || [])].sort().join();
  for (const l of ['en', 'it']) { assert.deepEqual(Object.keys(t[l]).sort(), Object.keys(t.de).sort(), l); for (const k in t.de) eq(ph(t[l][k]), ph(t.de[k]), l + ' ' + k); }
  const ch = JSON.parse(fs.readFileSync(path.join(__dirname, '../public/changelog.json'), 'utf8')); eq(ch[0].v, ''); ch.forEach((x, i) => { assert.ok(!i || x.v, 'Version fehlt'); for (const l of ['de', 'en', 'it']) assert.ok(x[l].length, l); });
});

// Mailserver, der jede Mail erst nach delay ms annimmt oder ablehnt (fail)
const postamt = async ({ delay = 0, fail = false } = {}) => {
  const mails = [], srv = require('node:net').createServer((c) => {
    let buf = '', data = false; c.on('error', () => {}); c.write('220 x\r\n');
    c.on('data', (d) => { buf += d; for (;;) {
      const end = data ? '\r\n.\r\n' : '\r\n', i = buf.indexOf(end); if (i < 0) return;
      const l = buf.slice(0, i); buf = buf.slice(i + end.length);
      if (data) { data = false; mails.push(l); setTimeout(() => c.write(fail ? '554 nein\r\n' : '250 ok\r\n'), delay); } else if (l === 'DATA') { data = true; c.write('354 los\r\n'); } else if (l === 'STARTTLS') c.write('502 nein\r\n'); else if (l === 'QUIT') c.end('221 x\r\n'); else c.write('250 ok\r\n');
    } });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { mails, env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(srv.address().port), SMTP_USER: '', MAIL_FROM: 'kasse@x.at' }, stop: () => srv.close() };
};
const warte = async (f, was) => { for (let i = 0; i < 100; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(was); };
const anmelden = (s, email, h) => s.api('', 'POST', '/api/login', { email }, h);

for (const fail of [false, true]) test(`Anmeldung verrät nicht, wer registriert ist${fail ? ' (Mailversand fällt aus)' : ''}`, async () => {
  const p = await postamt({ delay: 1500, fail }), s = await start({ env: p.env });
  try {
    s.user('hans');
    for (const m of ['hans@x.at', 'fremd@x.at']) { const t = Date.now(), r = await anmelden(s, m); eq(r.s, 200, m); assert.deepEqual(r.d, { ok: true }); assert.ok(Date.now() - t < 1000, m + ' wartet auf den Mailserver'); }
    await warte(() => p.mails.length === 1, 'Mail kommt an'); assert.match(p.mails[0], /To: hans@x\.at/);
    if (fail) await warte(() => s.log().includes('[Login] Mailversand fehlgeschlagen'), 'Fehler steht im Log');
    for (const m of ['hans@x.at', 'fremd@x.at']) eq((await anmelden(s, m)).s, 429, m + ' gleich nochmal');
    eq(s.alive(), true);
  } finally { await s.stop(); p.stop(); }
});
mit('Tagesgrenze: gleiche Antwort für alle, Betreiber kommen durch, Adressänderungen zählen getrennt', async (s) => {
  const neu = (who, x) => s.api(who, 'POST', '/api/me/email', { email: x + '@x.at' });
  for (const x of ['a1', 'a2', 'a3']) eq((await neu('eva', x)).s, 200, x);
  const r = await neu('eva', 'a4'); eq(r.s, 429); assert.match(r.d.error, /morgen/); eq((await neu('hans', 'b1')).s, 200, 'andere Person');
  eq((await anmelden(s, 'hans@x.at')).s, 200, 'Kontingent der Anmeldung unberührt'); await warte(() => s.log().includes('[DEV] Login-Link'), 'Link');
  eq((await anmelden(s, 'eva@x.at')).s, 429); eq((await anmelden(s, 'fremd@x.at')).s, 429); eq((await anmelden(s, 'chef@x.at')).s, 200);
}, { env: { MAIL_DAILY_LIMIT: '1' } });
for (const [name, env, headers, codes] of [
  ['Cloudflare: Besucher getrennt', {}, (i) => ({ 'cf-connecting-ip': '5.5.5.' + i }), [200, 200, 200]],
  ['Proxy hängt an, Besucher fälscht vorne', {}, (i) => ({ 'x-forwarded-for': `5.5.5.${i}, 9.9.9.9` }), [200, 200, 429]],
  ['eigene Proxys in der Kette zählen nicht', { TRUSTED_PROXY: '127.0.0.1,::1,10.0.0.2' }, (i) => ({ 'x-forwarded-for': `5.5.5.${i}, 10.0.0.2` }), [200, 200, 200]],
  ['PROXY_HEADER: fremde Kopfzeile zählt nicht', { PROXY_HEADER: 'x-forwarded-for' }, (i) => ({ 'cf-connecting-ip': '5.5.5.' + i, 'x-forwarded-for': '9.9.9.9' }), [200, 200, 429]],
  ['nicht vertrauter Absender', { TRUSTED_PROXY: '10.0.0.1' }, (i) => ({ 'cf-connecting-ip': '5.5.5.' + i }), [200, 200, 429]],
]) mit('Absenderadresse: ' + name, async (s) => {
  const got = []; for (let i = 0; i < 3; i++) got.push((await anmelden(s, `z${i}@x.at`, headers(i))).s); assert.deepEqual(got, codes);
}, { env: { TRUSTED_PROXY: '127.0.0.1,::1', LOGIN_IP_LIMIT: '2', ...env } });

mit('Einladung: Gruppe steht vor dem Beitritt da, auch nur anmelden geht', async (s, { hans }) => {
  const C = await s.club('strafe'), cid = Number(C.split('/').pop()), code = (await s.api('chef', 'GET', C)).d.invite_code;
  const links = () => [...s.log().matchAll(/token=([\w-]+)/g)].map((x) => x[1]);
  const link = async (b) => { const n = links().length; eq((await s.api('', 'POST', '/api/login', b)).s, 200); await warte(() => links().length > n, 'Link'); return links().at(-1); };
  const seite = async (t) => (await s.api('', 'GET', '/auth/verify?token=' + t)).d, ein = (t, b) => s.api('', 'POST', '/auth/verify', { token: t, ...b });
  const drin = (id) => !!s.db.prepare('SELECT 1 FROM memberships WHERE club_id = ? AND user_id = ?').get(cid, id), beitritte = () => s.db.prepare("SELECT actor_name n FROM audit_log WHERE club_id = ? AND action = 'member_join' ORDER BY id").all(cid).map((x) => x.n);
  // Bekanntes Konto: Gruppe und beide Knöpfe; nur anmelden führt nicht in die Gruppe
  let tok = await link({ email: 'hans@x.at', invite: code }), h = await seite(tok); assert.match(h, /<h1>Gruppe strafe<\/h1>/); assert.match(h, /name="nojoin"/);
  let r = await ein(tok, { nojoin: '1' }); eq(r.s, 303); assert.match(r.h.get('location'), /&join=$/); assert.match(r.h.get('set-cookie'), /sid=/); eq(drin(hans), false); assert.deepEqual(beitritte(), []);
  // Neues Konto: kein „nur anmelden“, und wer es trotzdem schickt, bekommt kein Konto
  tok = await link({ email: 'neu@x.at', invite: code }); h = await seite(tok); assert.match(h, /Gruppe strafe/); assert.doesNotMatch(h, /nojoin/); eq((await ein(tok, { nojoin: '1' })).s, 403); eq(s.db.prepare("SELECT 1 FROM users WHERE email = 'neu@x.at'").get(), undefined);
  tok = await link({ email: 'neu2@x.at', invite: code }); eq((await ein(tok)).s, 303); assert.deepEqual(beitritte(), ['neu2']);
  // Persönlicher Link für ein fremdes Konto: ebenso
  const p = (await s.api('chef', 'POST', C + '/people', { name: 'Pia' })).d; tok = await link({ email: 'eva@x.at', claim: p.claim_code }); assert.match(await seite(tok), /Gruppe strafe[\s\S]*nojoin/);
  eq((await ein(tok, { nojoin: '1' })).s, 303); eq(s.db.prepare('SELECT pending p FROM users WHERE id = ?').get(p.id).p, 1, 'Person bleibt, wie sie ist');
  tok = await link({ email: 'pia@x.at', claim: p.claim_code }); eq((await ein(tok)).s, 303); eq(drin(p.id), true); assert.deepEqual(beitritte(), ['neu2', 'Pia']);
  // Angemeldet: nachsehen tritt nicht bei
  r = await s.api('hans', 'POST', '/api/join', { code, check: true }); assert.deepEqual(r.d, { club_id: cid, club_name: 'Gruppe strafe', member: false }); eq(drin(hans), false);
  await s.api('hans', 'POST', '/api/join', { code }); await s.api('hans', 'POST', '/api/join', { code }); eq(drin(hans), true); assert.deepEqual(beitritte(), ['neu2', 'Pia', 'Hans'], 'nur einmal im Protokoll');
  eq((await s.api('hans', 'POST', '/api/join', { code, check: true })).d.member, true);
  // Für Mitglieder bleibt die Seite wie bisher
  tok = await link({ email: 'chef@x.at', invite: code }); h = await seite(tok); assert.doesNotMatch(h, /nojoin|Gruppe strafe/); assert.match(h, /<h1>Gruppenkasse<\/h1>/);
  // Gruppenname für die Anmeldeseite, mit Sperre gegen Durchprobieren
  assert.deepEqual((await s.api('', 'GET', '/api/invite/' + code)).d, { group: 'Gruppe strafe' }); for (let i = 0; i < 10; i++) eq((await s.api('', 'GET', '/api/invite/falsch')).s, 404); eq((await s.api('', 'GET', '/api/invite/' + code)).s, 429); assert.match(h, /Jetzt anmelden/);
});

mit('Konto pro Person: Mitglieder ändern und löschen nur 48 Stunden lang', async (s, { hans }) => {
  const K = await s.club('kaffee', ['hans']), F = await s.club('strafe', ['hans']), alt = (h) => new Date(Date.now() - h * 36e5).toISOString();
  const neu = async (C) => { const ty = (await s.api('chef', 'GET', C + '/penalty-types')).d[0].id; return (await s.api('hans', 'POST', C + '/penalties', { receiver_id: hans, receiver_ids: [hans], type_id: ty })).s === 200 && s.db.prepare('SELECT MAX(id) i FROM penalties').get().i; };
  const vor = (id, h) => s.db.prepare('UPDATE penalties SET created_at = ? WHERE id = ?').run(alt(h), id);
  let id = await neu(K); vor(id, 49); const r = await s.api('hans', 'DELETE', `${K}/penalties/${id}`); eq(r.s, 403); assert.match(r.d.error, /48 Stunden/); eq((await s.api('hans', 'PUT', `${K}/penalties/${id}`, { quantity: 2 })).s, 403);
  eq((await s.api('chef', 'PUT', `${K}/penalties/${id}`, { quantity: 2 })).s, 200); eq((await s.api('chef', 'DELETE', `${K}/penalties/${id}`)).s, 200);
  id = await neu(K); vor(id, 47); eq((await s.api('hans', 'DELETE', `${K}/penalties/${id}`)).s, 200);
  id = await neu(F); vor(id, 500); eq((await s.api('hans', 'DELETE', `${F}/penalties/${id}`)).s, 200, 'ohne Konto wie bisher');
  // Spiele mit Geld ebenso, Spiele ohne Geld nicht
  const D = await s.club('dart', ['hans'], { account_mode: true }), ty = (await s.api('hans', 'GET', D + '/games')).d.types[0].id, chef = s.db.prepare("SELECT id FROM users WHERE email = 'chef@x.at'").get().id;
  for (const [stake, want] of [[true, 403], [false, 200]]) { const g = (await s.api('hans', 'POST', D + '/games', { type_id: ty, a: [hans], b: [chef], la: 1, lb: 0, stake })).d.id; s.db.prepare('UPDATE games SET created_at = ? WHERE id = ?').run(alt(49), g); eq((await s.api('hans', 'DELETE', `${D}/games/${g}`)).s, want); }
});

mit('Ehemalige mit offenem Betrag: sehen, auszahlen, ausbuchen', async (s, { hans, eva }) => {
  const C = await s.club('kaffee', ['hans', 'eva'], { cashbook: true }), ty = (await s.api('chef', 'GET', C + '/penalty-types')).d.find((x) => x.amount_cents > 0), former = async () => (await s.api('chef', 'GET', C + '/accounts/former')).d;
  await s.api('hans', 'POST', C + '/penalties', { receiver_id: hans, receiver_ids: [hans], type_id: ty.id, quantity: 2 }); await s.api('chef', 'POST', C + '/deposits', { user_id: eva, amount_cents: 500 }); const debt = -2 * ty.amount_cents;
  assert.deepEqual(await former(), []);
  for (const u of [hans, eva]) eq((await s.api('chef', 'DELETE', `${C}/users/${u}`, { force: true })).s, 200);
  assert.deepEqual((await former()).map((x) => [x.name, x.balance_cents]), [['Eva', 500], ['Hans', debt]]); eq((await s.api('chef', 'GET', C)).d.former_open, 2);
  eq((await s.api('chef', 'GET', `${C}/accounts/${hans}`)).d.former, true); const k = await kasse(s, C); eq(k, 500);
  // Ausbuchen: nur Admins, nur Entfernte, nur der angezeigte Betrag, Kassenstand bleibt
  await s.api('hans', 'POST', '/api/join', { code: (await s.api('chef', 'GET', C)).d.invite_code });
  for (const p of ['/accounts/former', `/accounts/${eva}`]) assert.ok([403, 404].includes((await s.api('hans', 'GET', C + p)).s), p);
  eq((await s.api('hans', 'POST', `${C}/accounts/${eva}/writeoff`, { balance_cents: 500 })).s, 403); eq((await s.api('chef', 'POST', `${C}/accounts/${hans}/writeoff`, { balance_cents: debt })).s, 400, 'wieder Mitglied');
  eq((await s.api('chef', 'DELETE', `${C}/users/${hans}`, { force: true })).s, 200);
  eq((await s.api('chef', 'POST', `${C}/accounts/${hans}/writeoff`, { balance_cents: debt - 1 })).s, 400); eq((await s.api('chef', 'POST', `${C}/accounts/${hans}/writeoff`, { balance_cents: debt })).s, 200); eq((await s.api('chef', 'POST', `${C}/accounts/${hans}/writeoff`, { balance_cents: debt })).s, 400, 'nicht zweimal');
  eq(await kasse(s, C), k); eq((await s.api('chef', 'POST', `${C}/accounts/${eva}/payout`, { amount_cents: 500 })).s, 200); eq(await kasse(s, C), 0); assert.deepEqual(await former(), []);
  // Ausbuchung löschen stellt den Betrag wieder her
  const w = (await s.api('chef', 'GET', `${C}/accounts/${hans}`)).d.deposits.find((x) => x.status === 'writeoff'); eq((await s.api('chef', 'DELETE', `${C}/deposits/${w.id}`)).s, 200); eq((await former())[0].balance_cents, debt);
  assert.deepEqual((await s.api('chef', 'GET', C + '/log')).d.slice(0, 1).map((x) => x.action), ['writeoff_delete']); eq((await s.api('chef', 'GET', C + '/accounts/99999')).s, 404); eq((await s.api('chef', 'POST', C + '/accounts/99999/writeoff', { balance_cents: 1 })).s, 404);
});

mit('Kassenbuch: Einnahme und Differenz ausbuchen', async (s, { hans }) => {
  const C = await s.club('kaffee', ['hans'], { cashbook: true }), post = (b) => s.api('chef', 'POST', C + '/cash', b), letzte = async () => (await s.api('chef', 'GET', C + '/cash')).d;
  eq((await post({ kind: 'income', amount_cents: 1000 })).s, 400, 'ohne Angabe woher'); eq((await post({ kind: 'income', amount_cents: 0, note: 'x' })).s, 400); eq((await s.api('hans', 'POST', C + '/cash', { kind: 'income', amount_cents: 1000, note: 'x' })).s, 403);
  const id = (await post({ kind: 'income', amount_cents: 1000, note: 'Spende' })).d.id; let c = await letzte(); eq(c.balance_cents, 1000); eq(c.income_cents, 1000); eq(c.expense_cents, 0); assert.deepEqual([c.entries[0].kind, c.entries[0].amount_cents, c.entries[0].note], ['income', 1000, 'Spende']);
  // Auch die vorige Version rechnet damit richtig: gespeichert als Ausgabe mit negativem Betrag
  assert.deepEqual(s.db.prepare('SELECT kind, amount_cents FROM cash_entries WHERE id = ?').get(id), { kind: 'expense', amount_cents: -1000 });
  for (const [n, d] of [[900, -100], [950, 50]]) { const r = (await post({ kind: 'count', amount_cents: n, fix: true })).d; eq(r.diff_cents, d); eq(r.fixed, true); c = await letzte(); eq(c.balance_cents, n); eq(c.last_count.counted_cents, n); assert.ok(c.last_count.note); }
  eq((await post({ kind: 'count', amount_cents: 1, fix: true, expected_cents: 940 })).s, 409, 'angezeigtes Soll veraltet'); eq((await letzte()).entries.length, c.entries.length);
  const n = c.entries.length; await post({ kind: 'count', amount_cents: 950, fix: true }); eq((await letzte()).entries.length, n + 1, 'stimmt: keine Ausbuchung'); await post({ kind: 'count', amount_cents: 1 }); eq((await letzte()).balance_cents, 950, 'ohne Haken bleibt der Stand');
  eq((await s.api('chef', 'DELETE', `${C}/cash/${id}`)).s, 200); eq((await letzte()).balance_cents, -50); const l = (await s.api('chef', 'GET', C + '/log')).d[0]; eq(l.amount_cents, 1000); eq(JSON.parse(l.detail).kind, 'income');
});

mit('Wer hat eingetragen, wer zahlt beim Spiel', async (s, { chef, hans }) => {
  const C = await s.club('dart', ['hans'], { account_mode: true, stake_cents: 50 }), g = (await s.api('chef', 'GET', C + '/games')).d.types[0].id;
  const id = (await s.api('chef', 'POST', C + '/games', { type_id: g, a: [chef], b: [hans], la: 2, lb: 1, stake: true })).d.id, e = (await s.api('hans', 'GET', `${C}/accounts/${hans}`)).d.entries[0]; eq(e.by, 'Chef'); eq((await s.api('hans', 'GET', `${C}/accounts/${chef}`)).d.entries[0].by, undefined, 'selbst eingetragen');
  await s.api('chef', 'DELETE', `${C}/games/${id}`); const l = (await s.api('hans', 'GET', C + '/log')).d;
  for (const a of ['game_add', 'game_delete']) { const x = l.find((y) => y.action === a); eq(x.amount_cents, 100, a); assert.deepEqual(JSON.parse(x.location), [['Chef', 50], ['Hans', 50]]); }
});

mit('Sicherungen vor dem Leeren zählen je Gruppe', async (s) => {
  const A = await s.club('strafe'), B = await s.club('kaffee'), dir = path.join(s.dir, 'pre-update'), nr = (C) => C.split('/').pop(), l = (C) => fs.readdirSync(dir).filter((f) => f.startsWith(`vor-leeren-g${nr(C)}-`));
  eq((await s.api('chef', 'POST', B + '/reset', { confirm: 'Gruppe kaffee' })).s, 200); const [b] = l(B);
  for (let i = 0; i < 7; i++) eq((await s.api('chef', 'POST', A + '/reset', { confirm: 'Gruppe strafe' })).s, 200);
  eq(l(A).length, 5); assert.deepEqual(l(B), [b]);
  // Obergrenze über alle Gruppen: die ältesten gehen zuerst, auch die ohne Gruppennummer
  for (let i = 10; i < 50; i++) fs.writeFileSync(path.join(dir, `vor-leeren-2020-01-01T00-00-${i}-000Z.sqlite`), ''); fs.writeFileSync(path.join(dir, 'fremd.sqlite'), '');
  await s.api('chef', 'POST', B + '/reset', { confirm: 'Gruppe kaffee' }); const all = fs.readdirSync(dir); eq(all.filter((f) => f.startsWith('vor-')).length, 40); eq(l(A).length, 5); eq(l(B).length, 2); assert.ok(all.includes('fremd.sqlite'));
});

mit('Unentschieden: halbe Punkte, keine Getränke, nicht beim Darten', async (s, { chef, hans }) => {
  const C = await s.club('dart', ['hans']), G = (await s.api('chef', 'GET', C + '/games')).d, dart = G.types[0].id; await s.api('chef', 'POST', C + '/game-types', { name: 'Schach', kind: 'side', group_id: G.groups[0].id });
  const schach = s.db.prepare("SELECT id FROM game_types WHERE name = 'Schach'").get().id, drink = (await s.api('chef', 'GET', C + '/penalty-types')).d.find((x) => x.kind === 'drink').id, spiel = (b) => s.api('chef', 'POST', C + '/games', { type_id: schach, a: [chef], b: [hans], la: 1, lb: 1, ...b });
  eq((await spiel({ type_id: dart })).s, 400); eq((await spiel({ la: 0, lb: 0 })).s, 400, '0:0 ist ein vergessenes Ergebnis'); eq((await spiel({ round_type_id: drink })).s, 400); eq((await spiel({ stake: true })).s, 200);
  eq(s.db.prepare('SELECT COUNT(*) n FROM penalties').get().n, 2, 'Einsatz zahlen beide');
  const T = (await s.api('chef', 'POST', C + '/tablets')).d.link.split('#')[1].split('.')[1], r = await s.api('', 'POST', '/api/tablet/pair', { code: T }); if (r.s === 200) { const d = (await s.api('', 'GET', '/api/tablet', undefined, { cookie: r.h.get('set-cookie').split(';')[0] })).d; if (d.games) assert.deepEqual(d.games.groups[0].table.map((x) => [x.w, x.pts]), [[0, 1], [0, 1]]); }
});

mit('Spielbuchungen lassen sich auch bei ausgeschalteten Spielen löschen', async (s, { chef, hans }) => {
  const C = await s.club('dart', ['hans']), ty = (await s.api('chef', 'GET', C + '/games')).d.types[0].id, id = (await s.api('chef', 'POST', C + '/games', { type_id: ty, a: [chef], b: [hans], la: 1, lb: 0, stake: true })).d.id;
  await s.api('chef', 'PATCH', C, { games: false }); eq((await s.api('chef', 'GET', C + '/games')).s, 404); eq((await s.api('hans', 'DELETE', `${C}/games/${id}`)).s, 403); eq((await s.api('chef', 'DELETE', `${C}/games/${id}`)).s, 200); eq(s.db.prepare('SELECT COUNT(*) n FROM penalties').get().n, 0);
});

mit('Admin wird nur, wer angemeldet ist', async (s, { hans }) => {
  const C = await s.club('strafe', ['hans']), id = (await s.api('chef', 'POST', C + '/people', { name: 'Pia' })).d.id, r = await s.api('chef', 'PUT', `${C}/users/${id}/admin`, { is_admin: true }); eq(r.s, 400); assert.match(r.d.error, /Pia/); eq((await s.api('chef', 'PUT', `${C}/users/${hans}/admin`, { is_admin: true })).s, 200);
});

mit('Konto löschen nimmt den Namen aus dem Protokoll', async (s, { hans, eva, chef }) => {
  const C = await s.club('dart', ['hans', 'eva'], { account_mode: true }), D = await s.club('strafe', ['hans']), ty = (await s.api('chef', 'GET', C + '/games')).d.types[0].id;
  await s.api('chef', 'PATCH', `${C}/people/${eva}`, { name: 'Hans Peter' }); await s.api('chef', 'PATCH', `${C}/people/${hans}`, { name: 'Hansi' }); await s.api('chef', 'PATCH', `${C}/people/${hans}`, { name: 'Hans' });
  await s.api('chef', 'POST', C + '/games', { type_id: ty, a: [chef, hans], b: [eva], la: 3, lb: 1, stake: true }); await s.api('chef', 'POST', C + '/games', { type_id: ty, a: [eva], b: [hans], la: 3, lb: 1 });
  const g = s.db.prepare('SELECT MIN(id) i FROM games').get().i; await s.api('chef', 'DELETE', `${C}/games/${g}`);
  const F = (await s.api('chef', 'GET', D + '/penalty-types')).d[0].id; await s.api('hans', 'POST', D + '/penalties', { receiver_id: hans, type_id: F });
  eq((await s.api('hans', 'DELETE', '/api/me', { confirm: 'hans@x.at' })).s, 200);
  const zeilen = (X) => s.db.prepare('SELECT * FROM audit_log WHERE club_id = ?').all(X.split('/').pop()), t = JSON.stringify(zeilen(C)); assert.ok(!/Hansi|Hans(?! Peter)/.test(t), t); assert.ok(t.includes('Hans Peter') && t.includes('Chef & Gelöschtes Konto 3:1 Hans Peter') && t.includes('Hans Peter 3:1 Gelöschtes Konto'), t);
  assert.ok(JSON.stringify(zeilen(D)).includes('"Hans"'), 'offener Betrag: Name bleibt');
  // Eigene Umbenennung, „Das bin ich“ und eine schon verlassene Gruppe
  const ida = s.user('ida'), E = await s.club('strafe', ['ida']), V = await s.club('kaffee', ['ida']); await s.api('ida', 'PATCH', '/api/me', { name: 'Idefix' }); await s.api('chef', 'PATCH', `${V}/people/${ida}`, { name: 'Igel' }); eq((await s.api('ida', 'DELETE', `${V}/users/${ida}`)).s, 200);
  const W = await s.club('strafe'), pia = (await s.api('chef', 'POST', W + '/people', { name: 'Iris' })).d.id; await s.api('ida', 'POST', '/api/join', { code: (await s.api('chef', 'GET', W)).d.invite_code }); eq((await s.api('ida', 'POST', W + '/self-claim', { person_id: pia })).s, 200);
  eq((await s.api('ida', 'DELETE', '/api/me', { confirm: 'ida@x.at' })).s, 200); for (const X of [E, V, W]) assert.ok(!/Ida|Idefix|Igel|Iris/.test(JSON.stringify(zeilen(X))), JSON.stringify(zeilen(X))); eq(s.db.prepare('SELECT COUNT(*) n FROM old_names WHERE user_id = ?').get(ida).n, 0);
});

for (const [user, off, ok] of [['x', false, false], ['x', true, true], ['', false, true]]) test(`Mailversand ${user ? 'mit' : 'ohne'} Zugangsdaten${off ? ', SMTP_TLS=off' : ''}: ${ok ? 'sendet' : 'nur verschlüsselt'}`, async () => {
  // Der Testserver kann keine Verschlüsselung
  const p = await postamt(), s = await start({ env: { ...p.env, SMTP_USER: user, SMTP_PASS: user, ...(off ? { SMTP_TLS: 'off' } : {}) } });
  try { s.user('hans'); eq((await anmelden(s, 'hans@x.at')).s, 200); if (ok && !user) await warte(() => p.mails.length, 'keine Mail'); else if (!ok) { await warte(() => /STARTTLS|TLS/i.test(s.log()), s.log()); eq(p.mails.length, 0); } else { await new Promise((r) => setTimeout(r, 500)); assert.ok(!/STARTTLS/i.test(s.log()), s.log()); } }
  finally { await s.stop(); p.stop(); }
});
