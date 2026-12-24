'use strict';
// Startet die App auf einem freien Port mit eigener, leerer Datenbank. Jeder Test bekommt seinen eigenen Server.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });

async function start({ sql, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kasse-')), file = path.join(dir, 'data.sqlite'), port = await freePort(), url = `http://localhost:${port}`;
  if (sql) { const d = new Database(file); d.pragma('foreign_keys = OFF'); d.exec(sql); d.close(); }
  const log = [];
  const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: port, BASE_URL: url, DB_FILE: file, ADMIN_EMAILS: 'chef@x.at', SMTP_HOST: '', ...env } });
  child.stdout.on('data', (x) => log.push(String(x))); child.stderr.on('data', (x) => log.push(String(x)));
  const up = async () => { for (let i = 0; i < 100; i++) { try { if ((await fetch(url + '/api/config')).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); } throw new Error('Server startet nicht:\n' + log.join('')); };
  await up();
  const db = new Database(file);
  const srv = {
    url, db, dir, log: () => log.join(''), alive: () => child.exitCode === null,
    // Aufruf als Person (Name = Teil vor dem @); liefert { s: Status, d: Antwort }
    async api(who, method, p, body, headers = {}) {
      const r = await fetch(url + p, { method, redirect: 'manual', headers: { ...(who ? { cookie: 'sid=' + who } : {}), 'Content-Type': 'application/json', 'X-Lang': 'de', ...headers }, body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body || {}) });
      const t = await r.text(); let d = t; try { d = JSON.parse(t); } catch {}
      return { s: r.status, d, h: r.headers };
    },
    user(name) {
      const id = Number(db.prepare('INSERT INTO users (email, name, created_at) VALUES (?, ?, ?)').run(name + '@x.at', name[0].toUpperCase() + name.slice(1), new Date().toISOString()).lastInsertRowid);
      db.prepare('INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)').run(crypto.createHash('sha256').update(name).digest('hex'), id, Date.now() + 86400000);
      return id;
    },
    // Gruppe anlegen (Admin: chef), alle anderen treten bei; liefert Adresse der Gruppe
    async club(preset, members = [], settings) {
      const c = (await srv.api('chef', 'POST', '/api/clubs', { name: 'Gruppe ' + preset, preset })).d.id, C = `/api/clubs/${c}`;
      const code = (await srv.api('chef', 'GET', C)).d.invite_code;
      for (const m of members) await srv.api(m, 'POST', '/api/join', { code });
      if (settings) await srv.api('chef', 'PATCH', C, settings);
      return C;
    },
    async stop() { db.close(); const gone = new Promise((r) => child.once('exit', r)); child.kill(); await gone; fs.rmSync(dir, { recursive: true, force: true }); },
  };
  return srv;
}
module.exports = { start, sha: (s) => crypto.createHash('sha256').update(s).digest('hex') };
