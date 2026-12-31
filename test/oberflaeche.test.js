'use strict';
// Klickt die wichtigsten Wege im echten Browser durch. Braucht Chrome und playwright-core (npm i --no-save playwright-core), sonst übersprungen.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helfer');
let chromium = null; try { ({ chromium } = require('playwright-core')); } catch {}
const eq = assert.equal;

test('Oberfläche', { skip: chromium ? false : 'playwright-core fehlt', timeout: 240000 }, async (t) => {
  const s = await start(), b = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }), args: ['--no-sandbox'] });
  try {
    const chef = s.user('chef'), hans = s.user('hans'), C = { kaffee: await s.club('kaffee', ['hans'], { cashbook: true }), strafe: await s.club('strafe', ['hans']), dart: await s.club('dart', ['hans'], { tablet_drinks: true, tablet_people: true }) };
    const count = (x) => s.db.prepare(`SELECT COUNT(*) n FROM ${x}`).get().n, errors = [];
    const open = async (who, design, { w = 390, locale = 'de', dark = false } = {}) => {
      await s.api(who, 'PATCH', '/api/me', { design });
      const c = await b.newContext({ locale, viewport: { width: w, height: 844 }, colorScheme: dark ? 'dark' : 'light', serviceWorkers: 'block' });
      if (who) await c.addCookies([{ name: 'sid', value: who, url: s.url }]);
      const g = await c.newPage(); g.on('pageerror', (e) => errors.push(String(e))); g.on('console', (m) => { if (m.type() === 'error' && /Content Security|Uncaught/.test(m.text())) errors.push(m.text()); }); return g;
    };
    const go = async (g, x) => { await g.goto(`${s.url}/g/${C[x].split('/').pop()}/`); await g.waitForSelector('[data-tab]'); };

    for (const [design, who, o] of [['', 'chef', {}], ['violet', 'chef', { dark: true }], ['green', 'hans', { locale: 'it', w: 320 }], ['', 'hans', { locale: 'en', w: 1200 }]]) await t.test(`Alle Bereiche, ${design || 'Standard'}, ${who}, ${o.locale || 'de'}`, async () => {
      const g = await open(who, design, o);
      for (const x in C) {
        await go(g, x);
        const nav = design ? '.mnav' : 'nav', tabs = await g.$$eval(`${nav} [data-tab]`, (e) => e.map((y) => y.dataset.tab));
        if (design) { await g.click('.mnav [data-tab=more]'); tabs.push(...await g.$$eval('#view [data-tab]', (e) => e.map((y) => y.dataset.tab))); }
        for (const tab of tabs) {
          if (!await g.$(`${nav} [data-tab=${tab}]`)) await g.click('.mnav [data-tab=more]');
          await g.click(`[data-tab=${tab}]`); await g.waitForTimeout(250);
          eq(await g.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${x} ${tab}: zu breit`); assert.ok((await g.innerText('#view')).length > 5, `${x} ${tab}: leer`); eq(await g.$('#view .err'), null, `${x} ${tab}: Fehler`);
        }
      }
      await g.context().close();
    });
    for (const design of ['', 'violet']) await t.test(`Eintragen und Einzahlen, ${design || 'Standard'}`, async () => {
      const g = await open('chef', design); await go(g, 'kaffee');
      const n = count('penalties'); await g.dblclick('[data-quick]'); await g.waitForSelector('#undoBtn'); await g.waitForTimeout(300); eq(count('penalties'), n + 1, 'Doppeltipp'); await g.click('#undoBtn'); await g.waitForTimeout(500); eq(count('penalties'), n, 'rückgängig');
      const dep = count('deposits'); await g.click(`[data-acc="${hans}"]`); await g.click('#depbtn'); await g.fill('#da', 'abc'); await g.click('#dok'); assert.ok(await g.innerText('#dce')); await g.fill('#da', '1.000,50'); await g.click('#dok'); await g.waitForFunction(() => /ungewöhnlich viel/.test(document.querySelector('#dce').textContent)); eq(count('deposits'), dep, 'Rückfrage bei hohem Betrag'); await g.click('#dok'); await g.waitForFunction(() => !document.querySelector('dialog[open]'));
      eq(s.db.prepare('SELECT amount_cents c FROM deposits ORDER BY id DESC').get().c, 100050);
      await g.route('**/deposits', (r) => r.abort()); await g.click(`[data-acc="${hans}"]`); await g.click('#depbtn'); await g.fill('#da', '5'); await g.click('#dok'); await g.waitForFunction(() => document.querySelector('#dce').textContent); eq(await g.inputValue('#da'), '5', 'Eingabe bleibt');
      await g.context().close();
    });
    for (const design of ['', 'green']) await t.test(`Gruppe anlegen: Zurück, ${design || 'Standard'}`, async () => {
      const g = await open('chef', design); await go(g, 'kaffee'); const url = g.url(), da = () => g.waitForSelector('#wb', { state: 'detached', timeout: 1000 });
      await g.selectOption('#clubsel', 'new'); await g.waitForSelector('#wb'); eq(await g.$('[data-texts]'), null);
      await g.route('**/api/**', () => {}); await g.click('#wb'); await da(); await g.waitForSelector('[data-tab]'); eq(g.url(), url, 'auch ohne Antwort vom Server'); await g.unroute('**/api/**');
      await g.selectOption('#clubsel', 'new'); await g.waitForSelector('#wb'); await g.goBack(); await da(); await g.waitForSelector('[data-tab]'); eq(g.url(), url, 'Zurück-Taste'); await g.waitForTimeout(200); eq(g.url(), url);
      await g.context().close();
    });
    await t.test('Leere Einträge nennen den richtigen Bereich', async () => {
      for (const [design, x, name] of [['green', 'dart', 'Getränke'], ['', 'dart', 'Getränke'], ['green', 'strafe', 'Übersicht'], ['', 'strafe', 'Rangliste']]) { const g = await open('chef', design); await go(g, x); await g.click('[data-tab=log]'); assert.match(await g.innerText('#view'), new RegExp(`„${name}“`)); eq(await g.locator(`${design ? '.mnav' : 'nav'} [data-tab=board]`).innerText(), name); eq((await g.locator(`${design ? '.mnav' : 'nav'} [data-tab=log]`).innerText()) === 'Verlauf', x === 'dart'); await g.context().close(); }
    });
    for (const [design, w] of [['', 320], ['violet', 390]]) await t.test(`Einladungslink fragt nach, ${design || 'Standard'}`, async () => {
      s.user('gast' + w); const code = (await s.api('chef', 'GET', C.strafe)).d.invite_code, g = await open('gast' + w, design, { w }), da = () => g.waitForFunction(() => !document.querySelector('dialog[open]'));
      const n = count('memberships'); await g.goto(`${s.url}/?join=${code}`); await g.waitForSelector('dialog[open]'); assert.match(await g.innerText('dialog'), /Gruppe strafe/); eq(await g.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await g.click('#dc'); await da(); eq(count('memberships'), n, 'Abbrechen'); await g.reload(); await g.waitForSelector('#jf'); eq(await g.$('dialog[open]'), null, 'fragt nicht erneut');
      await g.goto(`${s.url}/?join=${code}`); await g.waitForSelector('dialog[open]'); await g.click('#dok'); await da(); await g.waitForSelector('[data-tab]'); eq(count('memberships'), n + 1);
      await g.goto(`${s.url}/?join=${code}`); await g.waitForSelector('[data-tab]'); eq(await g.$('dialog[open]'), null, 'schon Mitglied');
      // „Nur anmelden“ kommt mit leerem join zurück: die gemerkte Einladung ist weg
      await g.evaluate(() => LS.set('pendingJoin', 'x')); await g.goto(`${s.url}/?lang=de&join=`); await g.waitForSelector('[data-tab]'); eq(await g.evaluate(() => LS.get('pendingJoin')), null); await g.context().close();
    });
    await t.test('Persönlicher Link und Einladung: Anmeldeseite trägt den Gruppennamen', async () => {
      const lang = 'Lang'.repeat(15); await s.api('chef', 'PATCH', C.strafe, { name: lang }); const { claim_code } = (await s.api('chef', 'POST', C.strafe + '/people', { name: 'Pia' })).d;
      const c = await b.newContext({ locale: 'de', viewport: { width: 320, height: 700 }, serviceWorkers: 'block' }), g = await c.newPage(); await g.goto(`${s.url}/?claim=${claim_code}`); await g.waitForSelector('#lf');
      eq(await g.innerText('h1'), lang); eq(await g.title(), lang); eq(await g.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await g.goto(`${s.url}/?claim=`); await g.waitForSelector('#ic'); eq(await g.innerText('h1'), 'Gruppenkasse'); eq(await g.title(), 'Gruppenkasse');
      const code = (await s.api('chef', 'GET', C.strafe)).d.invite_code; await g.goto(`${s.url}/?join=${code}`); await g.waitForSelector('#lf'); eq(await g.innerText('h1'), lang); eq(await g.$('#ic'), null);
      await g.goto(`${s.url}/?join=falsch`); await g.waitForSelector('#ic'); eq(await g.innerText('h1'), 'Gruppenkasse'); assert.match(await g.innerText('#le'), /ungültig/); eq(await g.evaluate(() => LS.get('pendingJoin')), null); await c.close(); await s.api('chef', 'PATCH', C.strafe, { name: 'Gruppe strafe' });
    });
    await t.test('Antwort geht verloren: zweiter Versuch bucht nicht doppelt', async () => {
      const g = await open('chef', ''), da = () => g.waitForFunction(() => !document.querySelector('dialog[open]')); await go(g, 'kaffee'); let weg = 1;
      const verlust = (r) => (r.request().method() === 'POST' && weg-- > 0 ? r.fetch().then(() => r.abort()) : r.continue()); await g.route('**/deposits', verlust); await g.route('**/penalties', verlust);
      let n = count('deposits'); await g.click(`[data-acc="${hans}"]`); await g.click('#depbtn'); await g.fill('#da', '7'); await g.click('#dok'); await g.waitForFunction(() => document.querySelector('#dce').textContent); eq(count('deposits'), n + 1);
      await g.click('#dok'); await da(); await g.waitForFunction(() => /nicht doppelt/.test(document.querySelector('#toast').textContent)); eq(count('deposits'), n + 1);
      await g.click(`[data-acc="${hans}"]`); await g.click('#depbtn'); await g.fill('#da', '7'); await g.click('#dok'); await da(); eq(count('deposits'), n + 2, 'gewollt nochmal');
      // Ein-Tipp: nach dem Auffrischen ist der nächste Tipp ein neuer Eintrag
      n = count('penalties'); weg = 1; await g.click('[data-quick]'); await g.waitForFunction(() => /Verbindung/.test(document.querySelector('#toast').textContent)); eq(count('penalties'), n + 1); await g.waitForTimeout(20); await g.evaluate(() => refreshAll()); await g.click('[data-quick]'); await g.waitForSelector('#undoBtn'); eq(count('penalties'), n + 2);
      // Langes Auffrischen: der Hinweis steht trotzdem in der Meldung mit „Rückgängig“
      weg = 1; await g.click('[data-quick]'); await g.waitForFunction(() => /Verbindung/.test(document.querySelector('#toast').textContent)); await g.route('**/api/me', async (r) => { await new Promise((x) => setTimeout(x, 2300)); r.continue(); });
      await g.click('[data-quick]'); await g.waitForSelector('#undoBtn'); assert.match(await g.innerText('#toast'), /nicht doppelt/); eq(count('penalties'), n + 3); await g.unroute('**/api/me');
      // Fenster lange offen und dazwischen eine fremde Fehlerseite: immer noch derselbe Vorgang
      n = count('deposits'); weg = 1; await g.click(`[data-acc="${hans}"]`); await g.click('#depbtn'); await g.fill('#da', '8'); await g.click('#dok'); await g.waitForFunction(() => document.querySelector('#dce').textContent); await g.evaluate(() => { const d = Date.now; Date.now = () => d() + 660000; });
      const fremd = (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 403, contentType: 'text/html', body: '<p>gesperrt' }) : r.continue()); await g.route('**/deposits', fremd); await g.click('#dok'); await g.waitForFunction(() => !document.querySelector('#dok').disabled); await g.unroute('**/deposits', fremd);
      await g.click('#dok'); await da(); eq(count('deposits'), n + 1);
      await g.context().close();
    });
    await t.test('Kassenbuch: gesehen, gelöscht und neu erfasst wird gebucht', async () => {
      const g = await open('chef', ''); await go(g, 'kaffee'); await g.click('[data-tab=cash]'); await g.waitForSelector('#view .sum'); const n = count('cash_entries'), b = { kind: 'expense', amount_cents: 500, note: 'Milch' };
      await g.route('**/cash', (r) => (r.request().method() === 'POST' ? r.fetch().then(() => r.abort()) : r.continue())); await g.evaluate((x) => capi('POST', '/cash', x).catch(() => {}), b); await g.unroute('**/cash'); eq(count('cash_entries'), n + 1);
      await g.waitForTimeout(20); await g.evaluate(() => viewCash()); await g.waitForSelector('text=Milch'); eq(await g.evaluate(async (x) => (await capi('POST', '/cash', x)).repeated, b), undefined); eq(count('cash_entries'), n + 2);
      await g.context().close();
    });
    for (const [design, w] of [['', 320], ['green', 390]]) await t.test(`Entfernen und Link erneuern, ${design || 'Standard'}`, async () => {
      const x = 'weg' + w, id = s.user(x), alt = (await s.api('chef', 'GET', C.strafe)).d.invite_code; await s.api(x, 'POST', '/api/join', { code: alt }); const ty = (await s.api('chef', 'GET', C.strafe + '/penalty-types')).d[0].id; await s.api('chef', 'POST', C.strafe + '/penalties', { receiver_id: id, type_id: ty });
      const g = await open('chef', design, { w }); await go(g, 'strafe'); if (design) await g.click('.mnav [data-tab=more]'); await g.click('[data-tab=club]'); await g.click(`[data-rm="${id}"]`); eq(await g.evaluate(() => { const d = document.querySelector('dialog'); return d.scrollWidth > d.clientWidth; }), false);
      assert.ok(await g.evaluate(() => document.querySelector('#rmn').offsetWidth) >= 12, 'Kästchen sichtbar'); await g.check('#rmn'); await g.click('#dok'); await g.waitForFunction(() => !document.querySelector('#rmn') && document.querySelector('dialog[open]')); await g.click('#dok'); await g.waitForFunction(() => !document.querySelector('dialog[open]')); await g.waitForFunction(() => /neue Einladungslink/.test(document.querySelector('#toast').textContent));
      assert.notEqual((await s.api('chef', 'GET', C.strafe)).d.invite_code, alt); await g.context().close();
    });
    await t.test('Tippfehler in der Adresse: Einladung bleibt', async () => {
      const code = (await s.api('chef', 'GET', C.strafe)).d.invite_code, g = await open('', undefined); await g.goto(`${s.url}/?join=${code}`); await g.waitForSelector('#lf'); let n = 0; g.on('request', (r) => { if (r.url().endsWith('/api/login')) n++; });
      await g.fill('#em', 'pia@x'); await g.click('#lf button'); await g.waitForFunction(() => document.querySelector('#le').textContent); eq(await g.innerText('h1'), 'Gruppe strafe'); eq(await g.inputValue('#em'), 'pia@x'); eq(await g.$('#ic'), null);
      await g.fill('#em', 'pia@x.at'); await g.dblclick('#lf button'); await g.waitForFunction(() => !document.querySelector('#lf')); eq(n, 2, 'Doppeltipp'); await g.waitForTimeout(300); assert.match(s.log(), /pi…@x\.at:\s+\S*token=/); await g.context().close();
    });
    for (const design of ['', 'green']) await t.test(`Zurück-Taste, ${design || 'Standard'}`, async () => {
      const g = await open('chef', design), tab = () => g.evaluate(() => state.tab), auf = () => g.evaluate(() => document.querySelector('#dlg').open), zurueck = async () => { await g.goBack(); await g.waitForTimeout(250); };
      await g.goto(s.url + '/api/config'); await go(g, 'dart'); const zu = async (k) => { if (design && !await g.$(`.mnav [data-tab=${k}]`)) await g.click('.mnav [data-tab=more]'); await g.click(`[data-tab=${k}]`); };
      await zu('games'); await g.click('#gadd'); eq(await auf(), true); await zurueck(); eq(await auf(), false); eq(await tab(), 'games'); await zurueck(); eq(await tab(), 'board');
      // Fenster selbst geschlossen: der übrige Eintrag kostet keinen zusätzlichen Druck
      await zu('games'); await g.click('#gadd'); await g.click('#dc'); await zurueck(); eq(await tab(), 'board');
      await zu('audit'); await zurueck(); eq(await tab(), design ? 'more' : 'board'); if (design) { await zurueck(); eq(await tab(), 'board'); }
      await zurueck(); assert.match(g.url(), /api\/config$/, 'dann hinaus'); await g.context().close();
    });
    await t.test('Neues von anderen Geräten, Suche und Schalter', async () => {
      const g = await open('chef', ''); await go(g, 'kaffee'); await s.api('hans', 'POST', C.kaffee + '/deposits', { amount_cents: 1234 }); const weg = await g.$('#pendbtn');
      await g.click('[data-tab=log]'); await g.fill('#q', 'hans'); await g.click('[data-tab=board]'); eq(await g.inputValue('#q'), ''); if (!weg) await g.waitForSelector('#pendbtn'); await g.waitForFunction(() => state.users.some((u) => u.waiting_cents >= 1234));
      await go(g, 'dart'); await g.click('[data-tab=games]'); await g.waitForSelector('#gbody *'); const d = (await s.api('chef', 'GET', C.dart + '/games')).d, ty = d.types.find((x) => x.name === 'Uno').id; const vor = await g.evaluate(() => state.games.list.length);
      const id = (await s.api('hans', 'POST', C.dart + '/games', { type_id: ty, order: [chef, hans] })).d.id; assert.ok(id); await g.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await g.waitForFunction((x) => state.games.list.length === x + 1, vor); await s.api('hans', 'DELETE', `${C.dart}/games/${id}`);
      await go(g, 'strafe'); await g.click('[data-tab=club]'); const an = async () => (await s.api('chef', 'GET', C.strafe)).d.self_claim, alt = !!await an(); await g.click('#scl'); await g.waitForFunction(() => /Gespeichert/.test(document.querySelector('#toast').textContent)); eq(!!await an(), !alt); await g.click('[data-tab=board]'); await g.click('[data-tab=club]'); eq(await g.isChecked('#scl'), !alt); await g.click('#scl'); await g.waitForTimeout(300); eq(!!await an(), alt);
      await g.context().close();
    });
    await t.test('Rückkehr in die App: nichts doppelt, nichts veraltet, kein Sprung', async () => {
      const g = await open('chef', ''), da = () => g.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))), warten = () => g.waitForTimeout(500), sum = () => g.evaluate(() => state.shown === snap()); await go(g, 'kaffee');
      // Antwort verloren, Fokus im Suchfeld, Rückkehr: die Liste ist noch alt, der zweite Tipp also derselbe Vorgang
      let weg = 1; await g.route('**/penalties', (r) => (r.request().method() === 'POST' && weg-- > 0 ? r.fetch().then(() => r.abort()) : r.continue())); const n = count('penalties'); await g.click('[data-quick]'); await g.waitForFunction(() => /Verbindung/.test(document.querySelector('#toast').textContent)); eq(count('penalties'), n + 1);
      await g.focus('#q'); await da(); await warten(); eq(await sum(), false); await g.evaluate(() => document.querySelector('[data-quick]').click()); await g.waitForSelector('#undoBtn'); eq(count('penalties'), n + 1);
      await g.focus('#q'); await s.api('hans', 'POST', C.kaffee + '/deposits', { amount_cents: 76 }); await da(); await warten(); eq(await sum(), false); await g.evaluate(() => document.activeElement.blur()); await g.waitForTimeout(700); eq(await sum(), true, 'nach dem Verlassen des Felds');
      // Bei offenem Fenster Neues geladen: nach dem Schließen steht es da
      await g.evaluate(() => document.activeElement.blur()); await g.click(`[data-acc="${hans}"]`); await s.api('hans', 'POST', C.kaffee + '/deposits', { amount_cents: 77 }); await da(); await warten(); await g.keyboard.press('Escape'); await warten(); eq(await sum(), true);
      // Protokoll bleibt beim Zurückkehren an der Stelle, auch mit Neuem
      for (let i = 0; i < 25; i++) await s.api('chef', 'POST', C.kaffee + '/cash', { kind: 'expense', amount_cents: 5, note: 'Zeile' + i });
      for (const k of ['audit', 'cash']) { await g.click(`[data-tab=${k}]`); await warten(); await g.evaluate(() => scrollTo(0, 500)); await da(); await warten(); eq(await g.evaluate(() => scrollY), 500, k); await s.api('hans', 'POST', C.kaffee + '/deposits', { amount_cents: 78 }); await da(); await warten(); eq(await g.evaluate(() => scrollY), 500, k + ' mit Neuem'); }
      // Schalter: ein später Fehler setzt auch das neu gezeichnete Kästchen zurück
      await g.evaluate(() => scrollTo(0, 0)); await g.click('[data-tab=club]'); await warten(); const vor = await g.isChecked('#scl'), so = await g.isChecked('#gms'); let hold = 1; await g.route(`**${C.kaffee}`, async (r) => { if (r.request().method() === 'PATCH' && hold-- > 0) { await new Promise((x) => setTimeout(x, 700)); return r.abort(); } return r.continue(); });
      await g.click('#scl'); await g.click('#gms'); await g.waitForTimeout(1200); eq(await g.isChecked('#scl'), vor); eq(await g.isChecked('#gms'), !so); await g.click('#gms'); await warten(); await g.context().close();
    });
    await t.test('Adresse passt nach „Zurück“ zur Gruppe', async () => {
      const g = await open('chef', ''); await go(g, 'kaffee'); await g.click('[data-tab=audit]'); await g.selectOption('#clubsel', C.dart.split('/').pop()); await g.waitForFunction((x) => state.club.id === x, Number(C.dart.split('/').pop())); await g.waitForTimeout(200);
      await g.evaluate(() => { history.back = () => {}; }); await g.goBack(); await g.waitForTimeout(200); assert.ok(g.url().endsWith(`/g/${C.dart.split('/').pop()}/`), g.url()); await g.context().close();
    });
    await t.test('Tablet: Doppeltipp auf den Namen bucht nichts', async () => {
      const g = await open('', undefined, { w: 800 }); await g.goto((await s.api('chef', 'POST', C.kaffee + '/tablets')).d.link); await g.click('#set'); const n = count('penalties'), k = g.locator(`[data-p="${hans}"]`); await k.waitFor(); const x = await k.boundingBox(), p = [x.x + x.width / 2, x.y + x.height / 2];
      await g.mouse.click(...p); await g.waitForTimeout(250); await g.mouse.click(...p); await g.waitForTimeout(300); eq(count('penalties'), n); await g.locator('[data-t]').first().click(); await g.click('#undo'); await g.waitForSelector(`[data-p="${hans}"]`); eq(count('penalties'), n); await g.context().close();
    });
    await t.test('Spiel mit Gast', async () => {
      const g = await open('chef', ''); await go(g, 'dart'); await g.click('[data-tab=games]'); await g.click('#gadd'); await g.click('[data-ag=b]'); await g.fill('#ggn', 'Tom'); await g.click('#gga'); await g.waitForFunction(() => document.querySelectorAll('[data-s=b][aria-pressed=true]').length === 1);
      await g.click('[data-st=a][data-d="1"]'); await g.click('#dok'); await g.waitForFunction(() => /Tom/.test(document.querySelector('#view').innerText)); eq(count('games'), 1); await g.context().close();
    });
    await t.test('Uno eintragen, Spiel anlegen und entfernen', async () => {
      const g = await open('chef', 'green'), zu = () => g.waitForFunction(() => !document.querySelector('dialog[open]')); await go(g, 'dart'); await g.click('.mnav [data-tab=games]'); const n = count('games');
      await g.click('#gadd'); await g.click('#gpk .pkb'); await g.fill('#gpk input', 'uno'); await g.click('#gpk .pko'); await g.click(`[data-s=m][data-u="${hans}"]`); await g.click(`#gwin [data-v="${hans}"]`); await g.click('#dok'); await zu(); eq(count('games'), n + 1);
      await g.click('.mnav [data-tab=more]'); await g.click('[data-tab=gadmin]'); await g.click('[data-gnew] >> nth=1'); await g.click('[data-idea=Skat]'); await g.click('#dok'); await zu(); await g.waitForSelector('text=Skat'); const id = s.db.prepare("SELECT id FROM game_types WHERE name = 'Skat'").get().id;
      await g.click(`[data-grm="${id}"]`); await g.click('#dok'); await zu(); await g.waitForSelector(`[data-grm="${id}"]`, { state: 'detached' }); eq(s.db.prepare('SELECT COUNT(*) n FROM game_types WHERE id = ?').get(id).n, 0); await g.context().close();
    });
    await t.test('Tablet: Spiel ohne Verbindung wird nachgetragen', async () => {
      const g = await (await b.newContext({ locale: 'de', viewport: { width: 1180, height: 760 } })).newPage(); g.on('pageerror', (e) => errors.push(String(e)));
      await g.goto((await s.api('chef', 'POST', C.dart + '/tablets')).d.link); await g.click('#set'); await g.waitForSelector('#add'); const n = count('games');
      await g.route('**/api/**', (r) => r.abort()); await g.click('#add'); await g.click('#game'); await g.click('[data-ty]:has-text("501")'); await g.click(`[data-p="${chef}"]`); await g.click(`[data-p="${hans}"]`); await g.click('#next'); await g.click('[data-s=la][data-d="1"]'); await g.click('#save'); await g.click('#ok'); await g.waitForSelector('#queue'); eq(count('games'), n);
      await g.unroute('**/api/**'); await g.evaluate(() => window.dispatchEvent(new Event('online'))); await g.waitForFunction(() => !document.querySelector('#queue')); eq(count('games'), n + 1);
      // Revanche mit einem inzwischen entfernten Spiel darf das Tablet nicht blockieren
      const uno = s.db.prepare("SELECT id FROM game_types WHERE name = 'Uno'").get().id, wahl = async (x) => { await g.click('#add'); await g.click('#game'); await g.click(`[data-ty]:has-text("${x}")`); await g.click(`[data-p="${chef}"]`); await g.click(`[data-p="${hans}"]`); await g.click('#next'); };
      await wahl('Uno'); await g.click(`[data-w="${hans}"]`); await g.click('#save'); await g.waitForSelector('#again'); await s.api('chef', 'PUT', `${C.dart}/game-types/${uno}`, { active: false });
      await g.click('#again'); await g.waitForTimeout(400); await g.click(`[data-w="${hans}"]`); await g.waitForSelector('#add'); await wahl('Kniffel'); await g.waitForSelector('#undo'); eq(count('games'), n + 3); await g.context().close();
    });
    for (const design of ['', 'violet']) await t.test(`Ehemalige, Kassendifferenz, leeres Spieljahr, ${design || 'Standard'}`, async () => {
      const ulf = 'ulf' + (design || 's'), id = s.user(ulf); await s.api(ulf, 'POST', '/api/join', { code: (await s.api('chef', 'GET', C.kaffee)).d.invite_code }); await s.api('chef', 'POST', C.kaffee + '/deposits', { user_id: id, amount_cents: 700 }); await s.api('chef', 'DELETE', `${C.kaffee}/users/${id}`, { force: true });
      const g = await open('chef', design, { w: 320 }), da = () => g.waitForFunction(() => !document.querySelector('dialog[open]')), breit = async (x) => eq(await g.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.querySelector('#dlg').scrollWidth > document.querySelector('#dlg').clientWidth), false, x + ': zu breit'); await go(g, 'kaffee');
      await g.click('#formbtn'); await g.waitForSelector(`[data-fo="${id}"]`); await breit('Ehemalige'); await g.locator(`[data-fo="${id}"]`).first().click(); await g.waitForSelector('#wobtn'); await breit('Konto'); await g.click('#wobtn'); await g.waitForSelector('text=Betrag ausbuchen?'); await g.click('#dok'); await da();
      await g.waitForSelector('#formbtn', { state: 'detached' }); eq(s.db.prepare("SELECT amount_cents c FROM deposits WHERE user_id = ? AND status = 'writeoff'").get(id).c, -700);
      const soll = (await s.api('chef', 'GET', C.kaffee + '/cash')).d.balance_cents; await g.click('[data-tab=cash]'); await g.click('#ccnt'); eq(await g.isVisible('#cfx'), false); await g.fill('#ca', ((soll + 250) / 100).toFixed(2).replace('.', ',')); assert.match(await g.innerText('#cfd'), /2,50/); await g.check('#cfc'); await g.click('#dok'); await da(); eq((await s.api('chef', 'GET', C.kaffee + '/cash')).d.balance_cents, soll + 250);
      await g.click('#cinc'); await g.fill('#ca', '3'); await g.fill('#cn', 'Spende'); await g.click('#dok'); await da(); eq((await s.api('chef', 'GET', C.kaffee + '/cash')).d.balance_cents, soll + 550); await breit('Kassenbuch');
      // Alle Spiele aus früheren Jahren: Hinweis mit Knopf statt leerer Tabelle
      const at = s.db.prepare('SELECT id, created_at FROM games').all(); s.db.exec("UPDATE games SET created_at = '2020-05-01T10:00:00.000Z'"); await go(g, 'dart'); await g.click('[data-tab=games]'); await g.click('#gallt'); await g.waitForSelector('#gbody table, #gbody .row'); eq(await g.inputValue('#gfz'), 'all');
      for (const x of at) s.db.prepare('UPDATE games SET created_at = ? WHERE id = ?').run(x.created_at, x.id); await g.context().close();
    });
    for (const design of ['', 'green']) await t.test(`Spiele: tippen, Unentschieden, Revanche, Rückgängig, Personenfilter, ${design || 'Standard'}`, async () => {
      const g = await open('chef', design, { w: 320 }), da = () => g.waitForFunction(() => !document.querySelector('dialog[open]')), letztes = () => s.db.prepare('SELECT * FROM games ORDER BY id DESC').get(), breit = async (x) => eq(await g.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.querySelector('#dlg').scrollWidth > document.querySelector('#dlg').clientWidth), false, x + ': zu breit');
      const gr = s.db.prepare('SELECT id FROM game_groups WHERE club_id = ?').get(C.dart.split('/').pop()).id; if (!design) await s.api('chef', 'POST', C.dart + '/game-types', { name: 'Schach', kind: 'side', group_id: gr });
      await go(g, 'dart'); await g.click('[data-tab=games]'); await g.click('#gadd'); await g.click('#gpk .pkb'); await g.fill('#gpk input', 'schach'); await g.click('#gpk .pko'); await g.click(`[data-s=b][data-u="${hans}"]`);
      await g.click('#dok'); assert.match(await g.innerText('#gerr'), /1:1/); const vor = count('games'); await g.fill('#go_a', '20'); await g.press('#go_a', 'Enter'); eq(await g.evaluate(() => document.activeElement.id), 'go_b'); eq(count('games'), vor, 'Enter speichert nicht'); await g.click('#go_a'); await g.evaluate(() => document.querySelector('[data-st=a][data-d="1"]').click()); eq(await g.inputValue('#go_a'), '21', 'Knopf ohne Fokuswechsel'); await g.fill('#go_b', '19'); await breit('Spiel'); assert.match(await g.innerText('#gres'), /21:19/); await g.fill('#go_b', '21'); assert.match(await g.innerText('#gres'), /Unentschieden/); await g.click('#dok'); await da();
      let x = letztes(); eq(x.score_a, 21); eq(x.score_b, 21); const n = count('games'); await g.click('#moreBtn'); await g.waitForSelector('#go_a'); eq(await g.getAttribute(`[data-s=b][data-u="${hans}"]`, 'aria-pressed'), 'true'); await g.fill('#go_a', '2'); await g.click('#dok'); await da(); eq(count('games'), n + 1); x = letztes(); eq(x.type_name, 'Schach'); eq(x.score_b, 0);
      await g.click('#undoBtn'); await g.waitForTimeout(500); eq(count('games'), n, 'Rückgängig'); await breit('Tabelle'); eq(await g.isVisible('#gfp'), false); await g.click('[data-gv=list]'); await g.selectOption('#gfp', String(hans)); await breit('Liste');
      const ins = s.db.prepare("INSERT INTO games (club_id, type_id, type_name, score_a, score_b, created_by, created_at) VALUES (?, ?, 'Schach', 1, 0, ?, ?)"), pl = s.db.prepare('INSERT INTO game_players (game_id, club_id, user_id, side) VALUES (?, ?, ?, ?)'), cid = C.dart.split('/').pop(), neu = [];
      for (let i = 0; i < 60; i++) { const id = ins.run(cid, x.type_id, chef, new Date().toISOString()).lastInsertRowid; pl.run(id, cid, chef, 'a'); pl.run(id, cid, hans, 'b'); neu.push(id); }
      await g.reload(); await g.waitForSelector('[data-tab]'); await g.click('[data-tab=games]'); await g.click('[data-gv=list]'); eq(await g.locator('#gbody > .row').count(), 50); await g.click('#gmo'); assert.ok(await g.locator('#gbody > .row').count() >= 60);
      for (const id of neu) s.db.prepare('DELETE FROM games WHERE id = ?').run(id); await g.context().close();
    });
    await t.test('Neue Gruppe: nächste Schritte, mehrere Namen, doppelte Namen, Rückfragen', async () => {
      const N = (await s.api('chef', 'POST', '/api/clubs', { name: 'Neu', preset: 'kaffee' })).d.id; C.neu = '/api/clubs/' + N; const g = await open('chef', '', { w: 320 }), da = () => g.waitForFunction(() => !document.querySelector('dialog[open]')), leute = () => s.db.prepare('SELECT COUNT(*) n FROM memberships WHERE club_id = ?').get(N).n;
      await go(g, 'neu'); await g.waitForSelector('#start'); assert.match(await g.innerText('#owe'), /ausgeglichen/); await g.click('#start [data-tab=club]'); await g.click('#apm'); await g.fill('#mn', 'Ada\nBert\n\nada'); await g.click('#dok'); await g.waitForFunction(() => /ada/.test(document.querySelector('#dce').textContent)); await g.fill('#mn', 'Ada\nBert\n'); await g.click('#dok'); await da(); eq(leute(), 3);
      await g.waitForSelector('text=Bert'); await g.fill('#apn', 'bert'); await g.click('#apf button'); await g.waitForSelector('dialog[open]'); await g.click('#dc'); eq(leute(), 3); await g.click('#apf button'); await g.click('#dok'); await g.waitForTimeout(500); eq(leute(), 4);
      eq(await g.evaluate(() => document.documentElement.scrollWidth > innerWidth), false); await go(g, 'neu'); eq(await g.$('#start'), null);
      // Entfernen bei abgebrochener Verbindung: klare Meldung, zweiter Versuch geht
      const id = s.db.prepare('SELECT u.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.club_id = ? AND u.name = ?').get(N, 'Ada').id; await g.click('[data-tab=club]'); await g.route(`**/users/${id}`, async (r) => { await r.fetch(); await r.abort(); }); await g.click(`[data-rm="${id}"]`); await g.click('#dok'); await g.waitForFunction(() => /Ada schon entfernt/.test(document.querySelector('#dce').textContent)); await g.unroute(`**/users/${id}`); await g.click('#dok'); await da(); assert.match(await g.innerText('#toast'), /nicht mehr in der Gruppe/); eq(leute(), 3);
      await g.click('#meb'); await g.click('#meout'); await g.waitForSelector('dialog[open]'); await g.click('#dc'); await da(); assert.ok(await g.$('[data-tab]')); await g.context().close();
    });
    await t.test('Neuer Name wird einmal erfragt, Einladungscode fragt nach, Mailseite führt zurück', async () => {
      s.user('mia'); s.db.prepare("UPDATE users SET name = 'mia' WHERE email = 'mia@x.at'").run(); const code = (await s.api('chef', 'GET', C.strafe)).d.invite_code, g = await open('mia', ''), da = () => g.waitForFunction(() => !document.querySelector('dialog[open]'));
      await g.goto(s.url); await g.fill('#jc', code); await g.click('#jf button'); await g.waitForSelector('dialog[open]'); assert.match(await g.innerText('dialog'), /Gruppe strafe/); await g.click('#dok'); await g.waitForSelector('#nn, #nopick'); if (await g.$('#nopick')) await g.click('#nopick'); await g.waitForSelector('#nn');
      await g.fill('#nn', 'Hans'); await g.click('#dok'); assert.match(await g.innerText('#dce'), /gibt es in dieser Gruppe schon/); await g.fill('#nn', 'Mia'); await g.click('#dok'); await da(); eq(s.db.prepare("SELECT name FROM users WHERE email = 'mia@x.at'").get().name, 'Mia'); await g.reload(); await g.waitForSelector('[data-tab]'); await g.waitForTimeout(300); eq(await g.$('dialog[open]'), null);
      await g.click('#meb'); await g.click('#meout'); await g.click('#dok'); await g.waitForSelector('#lf'); await g.fill('#em', 'hans@x.at'); await g.click('#lf button'); await g.waitForSelector('#mother'); assert.match(await g.innerText('#app'), /Spam/); await g.click('#mother'); await g.waitForSelector('#lf'); eq(await g.inputValue('#em'), 'hans@x.at'); await g.context().close();
    });
    await t.test('Mehrere Personen: Gruppenwechsel während des Speicherns, Namensfrage nach abgelehnter Einladung', async () => {
      const g = await open('chef', ''), da = () => g.waitForFunction(() => !document.querySelector('dialog[open]')); await go(g, 'strafe'); await g.click('[data-tab=club]'); await g.click('#apm'); await g.fill('#mn', 'Quax\nQuax2\nQuax3'); const mem = (x) => s.db.prepare("SELECT COUNT(*) n FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.club_id = ? AND u.name LIKE 'Quax%'").get(C[x].split('/').pop()).n;
      await g.route('**/people', async (r) => { await new Promise((f) => setTimeout(f, 500)); await r.continue(); }); await g.click('#dok'); await g.evaluate((id) => { document.querySelector('#dlg').close(); const e = document.querySelector('#clubsel'); e.value = id; e.onchange({ target: e }); }, C.kaffee.split('/').pop()); await g.waitForTimeout(2200); eq(mem('kaffee'), 0); eq(mem('strafe'), 1); await g.context().close();
      const m = s.user('uwe'); s.db.prepare("UPDATE users SET name = 'uwe' WHERE id = ?").run(m); await s.api('uwe', 'POST', '/api/join', { code: (await s.api('chef', 'GET', C.kaffee)).d.invite_code }); await s.api('uwe', 'POST', C.kaffee + '/self-claim', { none: true });
      const h = await open('uwe', ''); await h.goto(`${s.url}/?join=${(await s.api('chef', 'GET', C.strafe)).d.invite_code}`); await h.waitForSelector('dialog[open]'); eq(await h.$('#nn'), null); await h.click('#dc'); await h.reload(); await h.waitForSelector('#nn'); await h.context().close();
    });
    await t.test('Kopfbereich in Standard: am Handy klein, am Computer wie bisher', async () => {
      for (const w of [320, 390, 1200]) {
        const g = await open('chef', '', { w }), klein = w < 480; await go(g, 'dart'); eq(await g.isVisible('#meb'), klein); eq(await g.isVisible('#logout'), !klein); eq(await g.isVisible('.who'), !klein);
        if (klein) {
          assert.ok(await g.evaluate(() => document.querySelector('nav.top').getBoundingClientRect().bottom) < 130, 'Kopfbereich zu hoch'); await g.click('[data-tab=club]'); await g.waitForTimeout(200);
          assert.ok(await g.evaluate(() => { const n = document.querySelector('nav.top').getBoundingClientRect(), a = document.querySelector('nav.top [aria-selected=true]').getBoundingClientRect(); return a.left >= n.left && a.right <= n.right + 1; }), 'gewählter Reiter sichtbar');
          await g.click('#meb'); await g.click('#meacc'); await g.waitForSelector('#nn'); await g.click('#dc'); await g.click('#meb'); await g.selectOption('#melang', 'en'); await g.waitForFunction(() => /Drinks|Games/.test(document.querySelector('nav.top').textContent) && !document.querySelector('dialog[open]'));
        }
        await g.selectOption('#clubsel', C.kaffee.split('/').pop()); await g.waitForFunction((x) => location.pathname.includes(`/g/${x}`), C.kaffee.split('/').pop()); await g.context().close();
      }
    });
    assert.deepEqual(errors, []);
  } finally { await b.close(); await s.stop(); }
});
