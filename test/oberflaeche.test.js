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
      await g.click(`[data-acc="${hans}"]`); await g.click('#depbtn'); await g.fill('#da', 'abc'); await g.click('#dok'); assert.ok(await g.innerText('#dce')); await g.fill('#da', '1.000,50'); await g.click('#dok'); await g.waitForFunction(() => !document.querySelector('dialog[open]'));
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
    assert.deepEqual(errors, []);
  } finally { await b.close(); await s.stop(); }
});
