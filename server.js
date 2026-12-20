'use strict';
const express = require('express');
const Database = require('better-sqlite3');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const path = require('path');

const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const SECURE = BASE_URL.startsWith('https');
const APP_NAME = (process.env.APP_NAME || '').trim().slice(0, 40) || 'Gruppenkasse';
const ALLOWED_DOMAIN = (process.env.ALLOWED_DOMAIN || '').trim().toLowerCase();
// Anmeldung nur mit Einladung (Standard). Betreiber (ADMIN_EMAILS) dürfen sich immer anmelden und legen die ersten Vereine an.
const INVITE_ONLY = (process.env.INVITE_ONLY || 'true').trim().toLowerCase() !== 'false';
const OPERATORS = (process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
const isOperator = (email) => OPERATORS.includes(String(email).toLowerCase());
// Wer neue Vereine anlegen darf: 'operators' (nur ADMIN_EMAILS) oder 'everyone'
const CLUB_CREATION = (process.env.CLUB_CREATION || (INVITE_ONLY ? 'operators' : 'everyone')).trim().toLowerCase();
const canCreateClub = (u) => CLUB_CREATION === 'everyone' || isOperator(u.email);

const APP_VERSION = (process.env.APP_VERSION || 'dev').slice(0, 40);
// Erhöhen, wenn sich die Datenbankstruktur ändert: Vor der Umstellung wird dann automatisch eine Sicherung angelegt.
const SCHEMA_VERSION = 1;

const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data.sqlite');
const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const hasTable = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const iso = () => new Date().toISOString();

// Vor einer Strukturänderung: Sicherung neben der Datenbank (Ordner pre-update, die letzten 5 bleiben erhalten)
if (hasTable('users') && db.pragma('user_version', { simple: true }) < SCHEMA_VERSION) {
  try {
    const dir = process.env.PRE_UPDATE_DIR || path.join(path.dirname(path.resolve(DB_FILE)), 'pre-update');
    require('fs').mkdirSync(dir, { recursive: true });
    const name = `vor-update-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`;
    db.prepare('VACUUM INTO ?').run(path.join(dir, name));
    const old = require('fs').readdirSync(dir).filter((f) => /^vor-update-.*\.sqlite$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - 5))) require('fs').unlinkSync(path.join(dir, f));
    console.log(`[Update] Sicherung vor der Datenbankumstellung: ${path.join(dir, name)}`);
  } catch (e) { console.error('[Update] Sicherung vor der Umstellung fehlgeschlagen:', e.message); }
}

// Eine Datenbank aus der Ein-Verein-Version wird beim Start in einen ersten Verein überführt.
const legacy = hasTable('users') && !hasTable('clubs');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_tokens (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (id_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS clubs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  term_item TEXT NOT NULL DEFAULT 'Strafe',
  term_items TEXT NOT NULL DEFAULT 'Strafen',
  term_period TEXT NOT NULL DEFAULT 'Strafenjahr'
);
CREATE TABLE IF NOT EXISTS memberships (
  club_id INTEGER NOT NULL REFERENCES clubs(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  is_admin INTEGER NOT NULL DEFAULT 0,
  joined_at TEXT NOT NULL,
  PRIMARY KEY (club_id, user_id)
);
CREATE TABLE IF NOT EXISTS penalty_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id),
  name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS seasons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id),
  name TEXT NOT NULL,
  started_at TEXT NOT NULL,
  closed_at TEXT,
  name_before_close TEXT
);
CREATE TABLE IF NOT EXISTS penalties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id),
  season_id INTEGER REFERENCES seasons(id),
  receiver_id INTEGER NOT NULL REFERENCES users(id),
  giver_id INTEGER NOT NULL REFERENCES users(id),
  type_id INTEGER REFERENCES penalty_types(id),
  type_name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  location TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS season_payments (
  season_id INTEGER NOT NULL REFERENCES seasons(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  paid_at TEXT NOT NULL,
  PRIMARY KEY (season_id, user_id)
);
`);

const newCode = () => {
  for (;;) {
    const c = crypto.randomBytes(6).toString('base64url');
    if (!db.prepare('SELECT 1 FROM clubs WHERE invite_code = ?').get(c)) return c;
  }
};

function ensureOpenSeason(clubId, name) {
  if (db.prepare('SELECT 1 FROM seasons WHERE club_id = ? AND closed_at IS NULL').get(clubId)) return;
  const first = db.prepare('SELECT MIN(created_at) m FROM penalties WHERE club_id = ? AND season_id IS NULL').get(clubId).m || iso();
  const sid = db.prepare('INSERT INTO seasons (club_id, name, started_at) VALUES (?, ?, ?)')
    .run(clubId, name || `Strafenjahr ${new Date().getFullYear()}`, first).lastInsertRowid;
  db.prepare('UPDATE penalties SET season_id = ? WHERE club_id = ? AND season_id IS NULL').run(sid, clubId);
}

if (legacy) {
  db.transaction(() => {
    const clubId = db.prepare('INSERT INTO clubs (name, invite_code, created_at) VALUES (?, ?, ?)')
      .run(process.env.LEGACY_CLUB_NAME || 'Mein Verein', newCode(), iso()).lastInsertRowid;
    const adminCol = cols('users').includes('is_admin') ? 'is_admin' : '0';
    db.prepare(`INSERT INTO memberships (club_id, user_id, is_admin, joined_at) SELECT ?, id, ${adminCol}, created_at FROM users`).run(clubId);
    for (const t of ['penalty_types', 'seasons', 'penalties']) {
      if (!cols(t).includes('club_id')) db.exec(`ALTER TABLE ${t} ADD COLUMN club_id INTEGER REFERENCES clubs(id)`);
      db.prepare(`UPDATE ${t} SET club_id = ?`).run(clubId);
    }
    if (!cols('penalties').includes('season_id')) db.exec('ALTER TABLE penalties ADD COLUMN season_id INTEGER REFERENCES seasons(id)');
    if (!cols('seasons').includes('name_before_close')) db.exec('ALTER TABLE seasons ADD COLUMN name_before_close TEXT');
    db.exec('DROP INDEX IF EXISTS one_open_season');
    ensureOpenSeason(clubId);
  })();
}
// Spalten, die spätere Versionen ergänzt haben
const addCol = (t, c, def) => { if (!cols(t).includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
addCol('clubs', 'term_item', "TEXT NOT NULL DEFAULT 'Strafe'");
addCol('clubs', 'term_items', "TEXT NOT NULL DEFAULT 'Strafen'");
addCol('clubs', 'term_period', "TEXT NOT NULL DEFAULT 'Strafenjahr'");
addCol('penalties', 'quantity', 'INTEGER NOT NULL DEFAULT 1');
addCol('login_tokens', 'invite_code', 'TEXT');
addCol('clubs', 'self_only', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  receiver_name TEXT,
  giver_name TEXT,
  type_name TEXT,
  quantity INTEGER,
  amount_cents INTEGER,
  location TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_club ON audit_log(club_id, id);
`);
// Bestehende Einträge einmalig ins Protokoll übernehmen (Löschungen aus der Zeit davor sind nicht bekannt)
if (!db.prepare('SELECT 1 FROM audit_log LIMIT 1').get()) {
  db.exec(`INSERT INTO audit_log (club_id, at, action, actor_name, receiver_name, giver_name, type_name, quantity, amount_cents, location)
           SELECT p.club_id, p.created_at, 'add', g.name, r.name, g.name, p.type_name, p.quantity, p.amount_cents, p.location
           FROM penalties p JOIN users r ON r.id = p.receiver_id JOIN users g ON g.id = p.giver_id ORDER BY p.created_at, p.id`);
}
db.pragma(`user_version = ${SCHEMA_VERSION}`);
const logEvent = (clubId, action, actorName, f = {}) =>
  db.prepare(`INSERT INTO audit_log (club_id, at, action, actor_name, receiver_name, giver_name, type_name, quantity, amount_cents, location, detail)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(clubId, iso(), action, actorName, f.receiver_name || null, f.giver_name || null, f.type_name || null, f.quantity ?? null, f.amount_cents ?? null, f.location || null, f.detail || null);
db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS one_open_season ON seasons(club_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_pen_season ON penalties(season_id);
CREATE INDEX IF NOT EXISTS idx_pen_club ON penalties(club_id);
CREATE INDEX IF NOT EXISTS idx_types_club ON penalty_types(club_id);
`);

const currentSeason = (clubId) => db.prepare('SELECT * FROM seasons WHERE club_id = ? AND closed_at IS NULL').get(clubId);

// Startwerte für neue Vereine. Begriffe und Katalog lassen sich später ändern.
const PRESETS = {
  strafe: { item: 'Strafe', items: 'Strafen', period: 'Strafenjahr', season: 'Strafenjahr',
            types: [['Feitel vergessen', 80], ['Verloren', 500]] },
  kaffee: { selfOnly: 1, item: 'Getränk', items: 'Getränke', period: 'Abrechnungszeitraum', season: 'Kaffeekasse',
            types: [['Kaffee', 50], ['Espresso', 50], ['Cappuccino', 80], ['Milchkaffee', 80]] },
};

function createClub(name, userId, presetKey) {
  const pr = PRESETS[presetKey] || PRESETS.strafe;
  return db.transaction(() => {
    const id = db.prepare('INSERT INTO clubs (name, invite_code, created_at, term_item, term_items, term_period, self_only) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(name, newCode(), iso(), pr.item, pr.items, pr.period, pr.selfOnly || 0).lastInsertRowid;
    db.prepare('INSERT INTO memberships (club_id, user_id, is_admin, joined_at) VALUES (?, ?, 1, ?)').run(id, userId, iso());
    const ins = db.prepare('INSERT INTO penalty_types (club_id, name, amount_cents) VALUES (?, ?, ?)');
    for (const [n, c] of pr.types) ins.run(id, n, c);
    ensureOpenSeason(id, `${pr.season} ${new Date().getFullYear()}`);
    return Number(id);
  })();
}

const mailer = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
  : null;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rnd = () => crypto.randomBytes(32).toString('base64url');
const now = () => Date.now();
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (v, n) => String(v || '').trim().slice(0, n);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: false, limit: '10kb' }));
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  next();
});

app.get('/api/config', (req, res) => res.json({ appName: APP_NAME, inviteOnly: INVITE_ONLY, version: APP_VERSION }));

// ---------- Anmeldung ----------
const lastMail = new Map();
const inviteFails = new Map();
const clientIp = (req) => String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0] || req.ip || '').trim();

app.post('/api/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200)
    return res.status(400).json({ error: 'Bitte eine gültige E-Mail-Adresse eingeben.' });
  if (ALLOWED_DOMAIN && !email.endsWith('@' + ALLOWED_DOMAIN))
    return res.status(403).json({ error: `Nur Adressen @${ALLOWED_DOMAIN} sind erlaubt.` });
  if (now() - (lastMail.get(email) || 0) < 30000)
    return res.status(429).json({ error: 'Bitte warte kurz, bevor du einen neuen Link anforderst.' });
  lastMail.set(email, now());

  // Einladung (Code eines Vereins): ein ungültiger Code wird immer abgelehnt, egal ob die Adresse bekannt ist
  let invite = clean(req.body.invite, 200);
  if (invite.includes('join=')) invite = invite.split('join=').pop().trim();
  let inviteOk = false;
  if (invite) {
    const ip = clientIp(req);
    const f = inviteFails.get(ip) || { n: 0, t: now() };
    if (now() - f.t > 10 * 60 * 1000) { f.n = 0; f.t = now(); }
    if (f.n >= 10) return res.status(429).json({ error: 'Zu viele Versuche. Bitte warte ein paar Minuten.' });
    if (!db.prepare('SELECT 1 FROM clubs WHERE invite_code = ?').get(invite)) {
      f.n++; inviteFails.set(ip, f);
      return res.status(400).json({ error: 'Der Einladungscode ist ungültig. Bitte entferne ihn oder frage nach einem neuen Link.' });
    }
    inviteOk = true;
  }
  const known = !!db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);
  if (INVITE_ONLY && !known && !inviteOk && !isOperator(email)) {
    // Unbekannte Adresse ohne Einladung: keine Mail. Die Antwort gleicht absichtlich der bei Erfolg,
    // damit sich nicht herausfinden lässt, wer registriert ist.
    console.log(`[Login] ohne Einladung abgelehnt: ${email}`);
    return res.json({ ok: true });
  }

  const token = rnd();
  db.prepare('DELETE FROM login_tokens WHERE expires_at < ?').run(now());
  db.prepare('INSERT INTO login_tokens (token_hash, email, expires_at, invite_code) VALUES (?, ?, ?, ?)')
    .run(sha(token), email, now() + 15 * 60 * 1000, inviteOk ? invite : null);
  const link = `${BASE_URL}/auth/verify?token=${token}`;
  try {
    if (mailer) {
      await mailer.sendMail({
        from: process.env.MAIL_FROM || process.env.SMTP_USER,
        to: email,
        subject: `Dein Login-Link für ${APP_NAME}`,
        text: `Hier anmelden (15 Minuten gültig):\n\n${link}\n\nWenn du das nicht warst, ignoriere diese Mail.`,
      });
    } else {
      console.log(`\n[DEV] Login-Link für ${email}:\n${link}\n`);
    }
  } catch (e) {
    console.error('Mailversand fehlgeschlagen:', e.message);
    return res.status(500).json({ error: 'Die E-Mail konnte nicht gesendet werden.' });
  }
  res.json({ ok: true });
});

// Bestätigungsseite (verhindert, dass Mail-Scanner den Link verbrauchen)
app.get('/auth/verify', (req, res) => {
  res.type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Anmelden</title><body style="font-family:system-ui;max-width:360px;margin:20vh auto;padding:0 16px;text-align:center">
<h2>${esc(APP_NAME)}</h2><form method="post" action="/auth/verify">
<input type="hidden" name="token" value="${esc(req.query.token || '')}">
<button style="font-size:18px;padding:12px 24px">Jetzt anmelden</button></form>`);
});

app.post('/auth/verify', (req, res) => {
  const row = db.prepare('SELECT * FROM login_tokens WHERE token_hash = ?').get(sha(String(req.body.token || '')));
  if (!row || row.expires_at < now()) {
    return res.status(400).type('html').send('<meta charset="utf-8"><p style="font-family:system-ui;margin:20vh auto;max-width:360px">Der Link ist ungültig oder abgelaufen. <a href="/">Neuen Link anfordern</a></p>');
  }
  db.prepare('DELETE FROM login_tokens WHERE token_hash = ?').run(row.token_hash);
  // Der Code wird beim Einlösen erneut geprüft: wurde er inzwischen erneuert, ist die Einladung ungültig
  const inviteClub = row.invite_code ? db.prepare('SELECT id FROM clubs WHERE invite_code = ?').get(row.invite_code) : null;
  let user = db.prepare('SELECT * FROM users WHERE email = ?').get(row.email);
  if (!user) {
    if (INVITE_ONLY && !inviteClub && !isOperator(row.email))
      return res.status(403).type('html').send('<meta charset="utf-8"><p style="font-family:system-ui;margin:20vh auto;max-width:360px">Diese Einladung ist ungültig oder abgelaufen. Bitte frage nach einem neuen Einladungslink.</p>');
    const info = db.prepare('INSERT INTO users (email, name, created_at) VALUES (?, ?, ?)')
      .run(row.email, row.email.split('@')[0].slice(0, 40), iso());
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  }
  if (inviteClub)
    db.prepare('INSERT OR IGNORE INTO memberships (club_id, user_id, is_admin, joined_at) VALUES (?, ?, 0, ?)').run(inviteClub.id, user.id, iso());
  const sid = rnd();
  const maxAge = 30 * 24 * 3600;
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha(sid), user.id, now() + maxAge * 1000);
  res.set('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${SECURE ? '; Secure' : ''}`);
  res.redirect(303, '/');
});

function auth(req, res, next) {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  if (m) {
    const row = db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ?').get(sha(m[1]), now());
    if (row) { req.user = row; req.sid = m[1]; return next(); }
  }
  res.status(401).json({ error: 'Nicht angemeldet.' });
}
// CSRF-Schutz zusätzlich zu SameSite: Schreibzugriffe nur als JSON
const jsonOnly = (req, res, next) => (req.is('application/json') ? next() : res.status(415).json({ error: 'JSON erforderlich.' }));

// ---------- Konto ----------
function meInfo(u) {
  const clubs = db.prepare(`
    SELECT c.id, c.name, m.is_admin FROM memberships m JOIN clubs c ON c.id = m.club_id
    WHERE m.user_id = ? ORDER BY c.name COLLATE NOCASE`).all(u.id).map((c) => ({ id: c.id, name: c.name, is_admin: !!c.is_admin }));
  return { id: u.id, name: u.name, email: u.email, can_create_club: canCreateClub(u), clubs };
}
app.get('/api/me', auth, (req, res) => res.json(meInfo(req.user)));

app.patch('/api/me', auth, jsonOnly, (req, res) => {
  const name = clean(req.body.name, 40);
  if (!name) return res.status(400).json({ error: 'Name darf nicht leer sein.' });
  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.user.id);
  res.json({ ok: true });
});

app.post('/api/logout', auth, jsonOnly, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha(req.sid));
  res.set('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// ---------- Vereine anlegen / beitreten ----------
app.post('/api/clubs', auth, jsonOnly, (req, res) => {
  if (!canCreateClub(req.user)) return res.status(403).json({ error: 'Neue Vereine legen nur Betreiber an. Tritt mit einem Einladungscode bei.' });
  const name = clean(req.body.name, 60);
  if (!name) return res.status(400).json({ error: 'Bitte einen Vereinsnamen eingeben.' });
  res.json({ id: createClub(name, req.user.id, req.body.preset) });
});

const joinFails = new Map();
app.post('/api/join', auth, jsonOnly, (req, res) => {
  const f = joinFails.get(req.user.id) || { n: 0, t: now() };
  if (now() - f.t > 10 * 60 * 1000) { f.n = 0; f.t = now(); }
  if (f.n >= 10) return res.status(429).json({ error: 'Zu viele Versuche. Bitte warte ein paar Minuten.' });
  const club = db.prepare('SELECT * FROM clubs WHERE invite_code = ?').get(clean(req.body.code, 40));
  if (!club) { f.n++; joinFails.set(req.user.id, f); return res.status(404).json({ error: 'Der Einladungscode ist ungültig.' }); }
  db.prepare('INSERT OR IGNORE INTO memberships (club_id, user_id, is_admin, joined_at) VALUES (?, ?, 0, ?)').run(club.id, req.user.id, iso());
  res.json({ club_id: club.id, club_name: club.name });
});

// ---------- Vereinsbereich ----------
const club = express.Router({ mergeParams: true });
app.use('/api/clubs/:cid', auth, (req, res, next) => {
  const m = db.prepare(`SELECT c.id, c.name, c.invite_code, c.term_item, c.term_items, c.term_period, c.self_only, m.is_admin FROM clubs c JOIN memberships m ON m.club_id = c.id
                        WHERE c.id = ? AND m.user_id = ?`).get(Number(req.params.cid), req.user.id);
  if (!m) return res.status(404).json({ error: 'Verein nicht gefunden.' });
  req.club = m;
  next();
}, club);
const adminOnly = (req, res, next) => (req.club.is_admin ? next() : res.status(403).json({ error: 'Nur für Administratoren.' }));
const otherAdmins = (cid, exceptUser) =>
  db.prepare('SELECT COUNT(*) c FROM memberships WHERE club_id = ? AND is_admin = 1 AND user_id != ?').get(cid, exceptUser).c;

club.get('/', (req, res) => res.json({
  id: req.club.id, name: req.club.name,
  term_item: req.club.term_item, term_items: req.club.term_items, term_period: req.club.term_period,
  self_only: !!req.club.self_only,
  ...(req.club.is_admin ? { invite_code: req.club.invite_code } : {}),
}));

// Vereinsname und Begriffe (Mehrzahl, Zeitraum) ändern; es müssen nur die geänderten Felder gesendet werden
club.patch('/', adminOnly, jsonOnly, (req, res) => {
  const b = req.body, up = {};
  if ('name' in b) {
    const n = clean(b.name, 60);
    if (!n) return res.status(400).json({ error: 'Der Vereinsname darf nicht leer sein.' });
    up.name = n;
  }
  for (const k of ['term_item', 'term_items', 'term_period']) {
    if (!(k in b)) continue;
    const v = clean(b[k], 30);
    if (!v) return res.status(400).json({ error: 'Begriffe dürfen nicht leer sein.' });
    up[k] = v;
  }
  if ('self_only' in b) up.self_only = b.self_only ? 1 : 0;
  const keys = Object.keys(up);
  if (!keys.length) return res.status(400).json({ error: 'Nichts zu ändern.' });
  db.prepare(`UPDATE clubs SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).run(...keys.map((k) => up[k]), req.club.id);
  res.json({ ok: true });
});

club.post('/invite', adminOnly, jsonOnly, (req, res) => {
  const code = newCode();
  db.prepare('UPDATE clubs SET invite_code = ? WHERE id = ?').run(code, req.club.id);
  res.json({ invite_code: code });
});

// Mitglieder
club.get('/users', (req, res) => {
  const rows = db.prepare(`
    SELECT u.id, u.name, u.email, m.is_admin,
           COALESCE(SUM(p.amount_cents), 0) AS total_cents, COALESCE(SUM(p.quantity), 0) AS count
    FROM memberships m JOIN users u ON u.id = m.user_id
    LEFT JOIN penalties p ON p.receiver_id = u.id AND p.club_id = m.club_id AND p.season_id = ?
    WHERE m.club_id = ? GROUP BY u.id ORDER BY total_cents DESC, u.name COLLATE NOCASE`)
    .all(currentSeason(req.club.id).id, req.club.id);
  res.json(rows.map((r) => ({
    id: r.id, name: r.name, is_admin: !!r.is_admin, total_cents: r.total_cents, count: r.count,
    ...(req.club.is_admin ? { email: r.email } : {}),
  })));
});

club.put('/users/:id/admin', adminOnly, jsonOnly, (req, res) => {
  const id = Number(req.params.id), make = req.body.is_admin ? 1 : 0;
  const m = db.prepare('SELECT 1 FROM memberships WHERE club_id = ? AND user_id = ?').get(req.club.id, id);
  if (!m) return res.status(404).json({ error: 'Mitglied nicht gefunden.' });
  if (!make && otherAdmins(req.club.id, id) === 0) return res.status(400).json({ error: 'Es muss mindestens ein Administrator bleiben.' });
  db.prepare('UPDATE memberships SET is_admin = ? WHERE club_id = ? AND user_id = ?').run(make, req.club.id, id);
  res.json({ ok: true });
});

// Entfernen (Admin) oder Verlassen (jedes Mitglied für sich selbst). Eingetragene Strafen bleiben bestehen.
club.delete('/users/:id', jsonOnly, (req, res) => {
  const id = Number(req.params.id);
  if (id !== req.user.id && !req.club.is_admin) return res.status(403).json({ error: 'Nur für Administratoren.' });
  const m = db.prepare('SELECT is_admin FROM memberships WHERE club_id = ? AND user_id = ?').get(req.club.id, id);
  if (!m) return res.status(404).json({ error: 'Mitglied nicht gefunden.' });
  if (m.is_admin && otherAdmins(req.club.id, id) === 0) return res.status(400).json({ error: 'Es muss mindestens ein Administrator bleiben.' });
  db.prepare('DELETE FROM memberships WHERE club_id = ? AND user_id = ?').run(req.club.id, id);
  res.json({ ok: true });
});

// Strafenkatalog
const parseType = (b) => {
  const name = clean(b.name, 60), cents = Number(b.amount_cents);
  return name && Number.isInteger(cents) && cents >= 0 && cents <= 1000000 ? { name, cents } : null;
};
club.get('/penalty-types', (req, res) => {
  const all = req.club.is_admin && req.query.all === '1';
  res.json(db.prepare(`SELECT id, name, amount_cents, active FROM penalty_types WHERE club_id = ? ${all ? '' : 'AND active = 1'} ORDER BY name COLLATE NOCASE`).all(req.club.id));
});
club.post('/penalty-types', adminOnly, jsonOnly, (req, res) => {
  const t = parseType(req.body);
  if (!t) return res.status(400).json({ error: 'Name und Betrag prüfen.' });
  db.prepare('INSERT INTO penalty_types (club_id, name, amount_cents) VALUES (?, ?, ?)').run(req.club.id, t.name, t.cents);
  res.json({ ok: true });
});
club.put('/penalty-types/:id', adminOnly, jsonOnly, (req, res) => {
  const t = parseType(req.body);
  if (!t) return res.status(400).json({ error: 'Name und Betrag prüfen.' });
  const r = db.prepare('UPDATE penalty_types SET name = ?, amount_cents = ?, active = ? WHERE id = ? AND club_id = ?')
    .run(t.name, t.cents, req.body.active === false ? 0 : 1, Number(req.params.id), req.club.id);
  r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Nicht gefunden.' });
});

const userName = (id) => (db.prepare('SELECT name FROM users WHERE id = ?').get(id) || {}).name || 'Unbekannt';

// Strafen
const PEN_SELECT = `
  SELECT p.id, p.type_name, p.amount_cents, p.quantity, p.location, p.created_at,
         p.receiver_id, r.name AS receiver_name, p.giver_id, g.name AS giver_name
  FROM penalties p JOIN users r ON r.id = p.receiver_id JOIN users g ON g.id = p.giver_id`;

club.get('/penalties', (req, res) => {
  res.json(db.prepare(`${PEN_SELECT} WHERE p.club_id = ? AND p.season_id = ? ORDER BY p.created_at DESC, p.id DESC LIMIT 1000`)
    .all(req.club.id, currentSeason(req.club.id).id));
});

club.post('/penalties', jsonOnly, (req, res) => {
  const receiver = db.prepare('SELECT user_id FROM memberships WHERE club_id = ? AND user_id = ?').get(req.club.id, Number(req.body.receiver_id));
  const type = db.prepare('SELECT * FROM penalty_types WHERE id = ? AND club_id = ? AND active = 1').get(Number(req.body.type_id), req.club.id);
  if (!receiver || !type) return res.status(400).json({ error: 'Person oder Katalogeintrag ungültig.' });
  if (req.club.self_only && receiver.user_id !== req.user.id)
    return res.status(403).json({ error: `In diesem Verein darf jede Person nur eigene ${req.club.term_items} eintragen.` });
  const qty = req.body.quantity === undefined ? 1 : Number(req.body.quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) return res.status(400).json({ error: 'Die Anzahl muss zwischen 1 und 99 liegen.' });
  const location = clean(req.body.location, 100) || null;
  // Name und Betrag werden als Momentaufnahme gespeichert, spätere Katalogänderungen verändern alte Einträge nicht.
  db.prepare(`INSERT INTO penalties (club_id, season_id, receiver_id, giver_id, type_id, type_name, amount_cents, quantity, location, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.club.id, currentSeason(req.club.id).id, receiver.user_id, req.user.id, type.id, type.name, type.amount_cents * qty, qty, location, iso());
  logEvent(req.club.id, 'add', req.user.name, { receiver_name: userName(receiver.user_id), giver_name: req.user.name, type_name: type.name, quantity: qty, amount_cents: type.amount_cents * qty, location });
  res.json({ ok: true });
});

club.delete('/penalties/:id', jsonOnly, (req, res) => {
  const p = db.prepare('SELECT * FROM penalties WHERE id = ? AND club_id = ?').get(Number(req.params.id), req.club.id);
  if (!p) return res.status(404).json({ error: 'Nicht gefunden.' });
  if (p.season_id !== currentSeason(req.club.id).id)
    return res.status(403).json({ error: 'Archivierte Einträge können nicht gelöscht werden.' });
  if (p.giver_id !== req.user.id && !req.club.is_admin)
    return res.status(403).json({ error: 'Nur der Vergebende oder ein Administrator darf löschen.' });
  db.prepare('DELETE FROM penalties WHERE id = ?').run(p.id);
  logEvent(req.club.id, 'delete', req.user.name, { receiver_name: userName(p.receiver_id), giver_name: userName(p.giver_id), type_name: p.type_name, quantity: p.quantity, amount_cents: p.amount_cents, location: p.location });
  res.json({ ok: true });
});

// Protokoll: wer hat wann was eingetragen, gelöscht oder abgerechnet (für alle Mitglieder sichtbar)
club.get('/log', (req, res) => {
  res.json(db.prepare('SELECT * FROM audit_log WHERE club_id = ? ORDER BY id DESC LIMIT 500').all(req.club.id));
});

// Strafenjahre
club.get('/seasons', (req, res) => {
  res.json(db.prepare(`
    SELECT s.id, s.name, s.started_at, s.closed_at, COALESCE(SUM(p.amount_cents), 0) AS total_cents, COALESCE(SUM(p.quantity), 0) AS count,
           COUNT(DISTINCT p.receiver_id) AS people,
           (SELECT COUNT(*) FROM season_payments sp WHERE sp.season_id = s.id
              AND sp.user_id IN (SELECT receiver_id FROM penalties WHERE season_id = s.id)) AS paid
    FROM seasons s LEFT JOIN penalties p ON p.season_id = s.id
    WHERE s.club_id = ? GROUP BY s.id ORDER BY s.id DESC`).all(req.club.id));
});

club.get('/seasons/:id', (req, res) => {
  const season = db.prepare('SELECT id, name, started_at, closed_at FROM seasons WHERE id = ? AND club_id = ?').get(Number(req.params.id), req.club.id);
  if (!season) return res.status(404).json({ error: 'Strafenjahr nicht gefunden.' });
  const users = db.prepare(`
    SELECT u.id, u.name, SUM(p.amount_cents) AS total_cents, COALESCE(SUM(p.quantity), 0) AS count, sp.paid_at
    FROM penalties p JOIN users u ON u.id = p.receiver_id
    LEFT JOIN season_payments sp ON sp.season_id = p.season_id AND sp.user_id = u.id
    WHERE p.season_id = ? GROUP BY u.id ORDER BY total_cents DESC, u.name COLLATE NOCASE`).all(season.id);
  const penalties = db.prepare(`${PEN_SELECT} WHERE p.season_id = ? ORDER BY p.created_at DESC, p.id DESC`).all(season.id);
  res.json({ season, users, penalties });
});

// Bezahlt-Markierung je Person und Zeitraum (nur Admins)
club.put('/seasons/:id/payments/:uid', adminOnly, jsonOnly, (req, res) => {
  const sid = Number(req.params.id), uid = Number(req.params.uid);
  const season = db.prepare('SELECT id FROM seasons WHERE id = ? AND club_id = ?').get(sid, req.club.id);
  if (!season) return res.status(404).json({ error: 'Zeitraum nicht gefunden.' });
  if (!db.prepare('SELECT 1 FROM penalties WHERE season_id = ? AND receiver_id = ?').get(sid, uid))
    return res.status(404).json({ error: 'Für diese Person gibt es in diesem Zeitraum keine Einträge.' });
  if (req.body.paid) db.prepare('INSERT OR REPLACE INTO season_payments (season_id, user_id, paid_at) VALUES (?, ?, ?)').run(sid, uid, iso());
  else db.prepare('DELETE FROM season_payments WHERE season_id = ? AND user_id = ?').run(sid, uid);
  res.json({ ok: true });
});

// Abrechnen: aktuellen Zeitraum abschließen (Zeitscheibe von started_at bis closed_at) und neues beginnen
club.post('/seasons/close', adminOnly, jsonOnly, (req, res) => {
  const ts = iso();
  db.transaction(() => {
    const cur = currentSeason(req.club.id);
    db.prepare('UPDATE seasons SET name_before_close = name, name = ?, closed_at = ? WHERE id = ?').run(clean(req.body.closed_name, 60) || cur.name, ts, cur.id);
    db.prepare('INSERT INTO seasons (club_id, name, started_at) VALUES (?, ?, ?)')
      .run(req.club.id, clean(req.body.new_name, 60) || `${req.club.term_period} ${new Date().getFullYear() + 1}`, ts);
  })();
  logEvent(req.club.id, 'close', req.user.name, { detail: clean(req.body.closed_name, 60) || null });
  res.json({ ok: true });
});

// Rückgängig: letzte Abrechnung zurücknehmen. Das letzte archivierte Jahr wird wieder laufend,
// Strafen des aktuellen Jahres werden übernommen, der Name vor der Abrechnung wird wiederhergestellt.
club.post('/seasons/reopen', adminOnly, jsonOnly, (req, res) => {
  const cur = currentSeason(req.club.id);
  const last = db.prepare('SELECT * FROM seasons WHERE club_id = ? AND closed_at IS NOT NULL ORDER BY id DESC LIMIT 1').get(req.club.id);
  if (!last) return res.status(400).json({ error: 'Es gibt keine Abrechnung, die rückgängig gemacht werden kann.' });
  db.transaction(() => {
    db.prepare('UPDATE penalties SET season_id = ? WHERE season_id = ?').run(last.id, cur.id);
    // Beträge ändern sich durch das Zusammenführen, daher werden Bezahlt-Markierungen beider Zeiträume zurückgesetzt
    db.prepare('DELETE FROM season_payments WHERE season_id IN (?, ?)').run(last.id, cur.id);
    db.prepare('DELETE FROM seasons WHERE id = ?').run(cur.id);
    db.prepare('UPDATE seasons SET name = COALESCE(name_before_close, name), name_before_close = NULL, closed_at = NULL WHERE id = ?').run(last.id);
  })();
  logEvent(req.club.id, 'reopen', req.user.name, { detail: last.name });
  res.json({ ok: true });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Nicht gefunden.' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => res.status(err.status || 400).json({ error: 'Ungültige Anfrage.' }));
if (INVITE_ONLY && !OPERATORS.length && db.prepare('SELECT COUNT(*) c FROM users').get().c === 0)
  console.warn('[Hinweis] INVITE_ONLY ist aktiv und ADMIN_EMAILS ist leer: Ohne Einladung kann sich niemand erstmals anmelden. Trage ADMIN_EMAILS=deine@adresse.de in die .env ein.');
app.listen(PORT, () => console.log(`${APP_NAME} ${APP_VERSION} läuft auf ${BASE_URL}`));
