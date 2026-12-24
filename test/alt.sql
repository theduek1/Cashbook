-- Prüfstück: Datenbank einer älteren Version (Schema 12) mit erfundenen Daten. Damit wird getestet, dass ein Update nichts verändert.
PRAGMA user_version = 12;
BEGIN TRANSACTION;
CREATE TABLE audit_log (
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
INSERT INTO "audit_log" VALUES(1,1,'2026-12-24T10:11:07.349Z','settings','Chef',NULL,NULL,NULL,NULL,NULL,NULL,'{"cashbook":[0,1],"cashbook_since":[null,"2026-12-24T10:11:07.349Z"]}');
INSERT INTO "audit_log" VALUES(2,1,'2026-12-24T10:11:07.355Z','add','Chef','Chef','Chef','Feitel vergessen',1,80,NULL,NULL);
INSERT INTO "audit_log" VALUES(3,1,'2026-12-24T10:11:07.357Z','add','Anna','Anna','Anna','Verloren',2,1000,NULL,NULL);
INSERT INTO "audit_log" VALUES(4,1,'2026-12-24T10:11:07.360Z','add','Ben','Ben','Ben','Feitel vergessen',1,80,NULL,NULL);
INSERT INTO "audit_log" VALUES(5,1,'2026-12-24T10:11:07.362Z','add','Anna','Anna','Anna','Verloren',2,1000,NULL,NULL);
INSERT INTO "audit_log" VALUES(6,1,'2026-12-24T10:11:07.367Z','close','Chef',NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "audit_log" VALUES(7,1,'2026-12-24T10:11:07.369Z','pay','Chef','Anna',NULL,NULL,NULL,2000,NULL,'Strafenjahr 2026');
INSERT INTO "audit_log" VALUES(8,1,'2026-12-24T10:11:07.371Z','add','Chef','Ben','Chef','Feitel vergessen',1,80,NULL,NULL);
INSERT INTO "audit_log" VALUES(9,1,'2026-12-24T10:11:07.374Z','cash_opening','Chef',NULL,NULL,NULL,NULL,5000,NULL,NULL);
INSERT INTO "audit_log" VALUES(10,1,'2026-12-24T10:11:07.376Z','person_add','Chef','Karl',NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "audit_log" VALUES(11,2,'2026-12-24T10:11:07.390Z','settings','Chef',NULL,NULL,NULL,NULL,NULL,NULL,'{"cashbook":[0,1],"cashbook_since":[null,"2026-12-24T10:11:07.390Z"]}');
INSERT INTO "audit_log" VALUES(12,2,'2026-12-24T10:11:07.393Z','add','Chef','Chef','Chef','Cappuccino',1,80,NULL,NULL);
INSERT INTO "audit_log" VALUES(13,2,'2026-12-24T10:11:07.396Z','add','Anna','Anna','Anna','Espresso',2,100,NULL,NULL);
INSERT INTO "audit_log" VALUES(14,2,'2026-12-24T10:11:07.401Z','add','Ben','Ben','Ben','Kaffee',1,50,NULL,NULL);
INSERT INTO "audit_log" VALUES(15,2,'2026-12-24T10:11:07.408Z','add','Anna','Anna','Anna','Milchkaffee',2,160,NULL,NULL);
INSERT INTO "audit_log" VALUES(16,2,'2026-12-24T10:11:07.417Z','deposit_add','Chef','Anna',NULL,NULL,NULL,2000,NULL,NULL);
INSERT INTO "audit_log" VALUES(17,2,'2026-12-24T10:11:07.420Z','cash_opening','Chef',NULL,NULL,NULL,NULL,5000,NULL,NULL);
INSERT INTO "audit_log" VALUES(18,2,'2026-12-24T10:11:07.422Z','person_add','Chef','Karl',NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "audit_log" VALUES(19,3,'2026-12-24T10:11:07.435Z','add','Chef','Chef','Chef','Bier 0,3 l',1,250,NULL,NULL);
INSERT INTO "audit_log" VALUES(20,3,'2026-12-24T10:11:07.437Z','add','Anna','Anna','Anna','Bier 0,5 l',2,760,NULL,NULL);
INSERT INTO "audit_log" VALUES(21,3,'2026-12-24T10:11:07.439Z','add','Ben','Ben','Ben','Bouncer',1,20,NULL,NULL);
INSERT INTO "audit_log" VALUES(22,3,'2026-12-24T10:11:07.441Z','add','Anna','Anna','Anna','Mineralwasser',2,360,NULL,NULL);
INSERT INTO "audit_log" VALUES(23,3,'2026-12-24T10:11:07.443Z','deposit_add','Chef','Anna',NULL,NULL,NULL,2000,NULL,NULL);
INSERT INTO "audit_log" VALUES(24,3,'2026-12-24T10:11:07.445Z','cash_opening','Chef',NULL,NULL,NULL,NULL,5000,NULL,NULL);
INSERT INTO "audit_log" VALUES(25,3,'2026-12-24T10:11:07.446Z','person_add','Chef','Karl',NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "audit_log" VALUES(26,3,'2026-12-24T10:11:07.451Z','game_add','Chef',NULL,NULL,NULL,NULL,NULL,NULL,'501: Chef 3:1 Anna');
CREATE TABLE cash_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                 -- expense | opening | count
  amount_cents INTEGER NOT NULL,      -- Ausgabe/Anfangsbestand: Betrag; Kassensturz: gezähltes Bargeld
  expected_cents INTEGER,             -- Kassensturz: Soll-Bestand zum Zeitpunkt der Zählung
  note TEXT, entry_date TEXT NOT NULL,
  created_by INTEGER, created_at TEXT NOT NULL);
INSERT INTO "cash_entries" VALUES(1,1,'opening',5000,NULL,NULL,'2026-12-24',1,'2026-12-24T10:11:07.374Z');
INSERT INTO "cash_entries" VALUES(2,2,'opening',5000,NULL,NULL,'2026-12-24',1,'2026-12-24T10:11:07.420Z');
INSERT INTO "cash_entries" VALUES(3,3,'opening',5000,NULL,NULL,'2026-12-24',1,'2026-12-24T10:11:07.445Z');
CREATE TABLE clubs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  term_item TEXT NOT NULL DEFAULT 'Strafe',
  term_items TEXT NOT NULL DEFAULT 'Strafen',
  term_period TEXT NOT NULL DEFAULT 'Strafenjahr'
, self_only INTEGER NOT NULL DEFAULT 0, default_type_id INTEGER, self_claim INTEGER NOT NULL DEFAULT 1, account_mode INTEGER NOT NULL DEFAULT 0, cashbook INTEGER NOT NULL DEFAULT 0, cashbook_since TEXT, games INTEGER NOT NULL DEFAULT 0, win_points INTEGER NOT NULL DEFAULT 2, stake_cents INTEGER NOT NULL DEFAULT 50, tablet_balance INTEGER NOT NULL DEFAULT 0);
INSERT INTO "clubs" VALUES(1,'Strafe','pbYwfDdI','2026-12-24T10:11:07.329Z','Strafe','Strafen','Strafenjahr',0,NULL,1,0,1,'2026-12-24T10:11:07.349Z',0,2,50,0);
INSERT INTO "clubs" VALUES(2,'Kaffee','zhXOQA4-','2026-12-24T10:11:07.378Z','Getränk','Getränke','Abrechnungszeitraum',1,NULL,1,1,1,'2026-12-24T10:11:07.390Z',0,2,50,0);
INSERT INTO "clubs" VALUES(3,'Dart','EvGtk0U7','2026-12-24T10:11:07.424Z','Eintrag','Einträge','Saison',0,NULL,1,1,1,'2026-12-24T10:11:07.424Z',1,2,50,0);
CREATE TABLE deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',      -- pending | confirmed | rejected
  created_by INTEGER, created_at TEXT NOT NULL,
  decided_by INTEGER, decided_at TEXT);
INSERT INTO "deposits" VALUES(1,2,2,2000,NULL,'confirmed',1,'2026-12-24T10:11:07.417Z',1,'2026-12-24T10:11:07.417Z');
INSERT INTO "deposits" VALUES(2,3,2,2000,NULL,'confirmed',1,'2026-12-24T10:11:07.443Z',1,'2026-12-24T10:11:07.443Z');
CREATE TABLE email_changes (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  new_email TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE game_players (
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  club_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  side TEXT NOT NULL, n180 INTEGER NOT NULL DEFAULT 0, finish INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (game_id, user_id));
INSERT INTO "game_players" VALUES(1,3,1,'a',0,0);
INSERT INTO "game_players" VALUES(1,3,2,'b',0,0);
CREATE TABLE game_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  name TEXT NOT NULL, x01 INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
INSERT INTO "game_types" VALUES(1,3,'501',1,1);
INSERT INTO "game_types" VALUES(2,3,'301',1,1);
INSERT INTO "game_types" VALUES(3,3,'Cricket',0,1);
CREATE TABLE games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  type_id INTEGER, type_name TEXT NOT NULL,
  score_a INTEGER NOT NULL, score_b INTEGER NOT NULL,
  stake_cents INTEGER NOT NULL DEFAULT 0, round_name TEXT,
  created_by INTEGER NOT NULL, created_at TEXT NOT NULL);
INSERT INTO "games" VALUES(1,3,1,'501',3,1,50,NULL,1,'2026-12-24T10:11:07.450Z');
CREATE TABLE login_tokens (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires_at INTEGER NOT NULL, invite_code TEXT, claim_code TEXT);
CREATE TABLE memberships (
  club_id INTEGER NOT NULL REFERENCES clubs(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  is_admin INTEGER NOT NULL DEFAULT 0,
  joined_at TEXT NOT NULL, display_name TEXT, quick_type_id INTEGER, claim_open INTEGER NOT NULL DEFAULT 0, claimed_from TEXT, is_treasurer INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (club_id, user_id)
);
INSERT INTO "memberships" VALUES(1,1,1,'2026-12-24T10:11:07.334Z',NULL,NULL,0,NULL,0);
INSERT INTO "memberships" VALUES(1,2,0,'2026-12-24T10:11:07.344Z',NULL,NULL,1,NULL,0);
INSERT INTO "memberships" VALUES(1,3,0,'2026-12-24T10:11:07.346Z',NULL,NULL,1,NULL,0);
INSERT INTO "memberships" VALUES(1,4,0,'2026-12-24T10:11:07.376Z',NULL,NULL,0,NULL,0);
INSERT INTO "memberships" VALUES(2,1,1,'2026-12-24T10:11:07.378Z',NULL,NULL,0,NULL,0);
INSERT INTO "memberships" VALUES(2,2,0,'2026-12-24T10:11:07.386Z',NULL,NULL,1,NULL,0);
INSERT INTO "memberships" VALUES(2,3,0,'2026-12-24T10:11:07.388Z',NULL,NULL,1,NULL,0);
INSERT INTO "memberships" VALUES(2,5,0,'2026-12-24T10:11:07.422Z',NULL,NULL,0,NULL,0);
INSERT INTO "memberships" VALUES(3,1,1,'2026-12-24T10:11:07.424Z',NULL,NULL,0,NULL,0);
INSERT INTO "memberships" VALUES(3,2,0,'2026-12-24T10:11:07.428Z',NULL,NULL,1,NULL,0);
INSERT INTO "memberships" VALUES(3,3,0,'2026-12-24T10:11:07.430Z',NULL,NULL,1,NULL,0);
INSERT INTO "memberships" VALUES(3,6,0,'2026-12-24T10:11:07.446Z',NULL,NULL,0,NULL,0);
CREATE TABLE penalties (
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
, game_id INTEGER, tablet_id INTEGER);
INSERT INTO "penalties" VALUES(1,1,1,1,1,1,'Feitel vergessen',80,1,NULL,'2026-12-24T10:11:07.355Z',NULL,NULL);
INSERT INTO "penalties" VALUES(2,1,1,2,2,2,'Verloren',1000,2,NULL,'2026-12-24T10:11:07.357Z',NULL,NULL);
INSERT INTO "penalties" VALUES(3,1,1,3,3,1,'Feitel vergessen',80,1,NULL,'2026-12-24T10:11:07.360Z',NULL,NULL);
INSERT INTO "penalties" VALUES(4,1,1,2,2,2,'Verloren',1000,2,NULL,'2026-12-24T10:11:07.362Z',NULL,NULL);
INSERT INTO "penalties" VALUES(5,1,2,3,1,1,'Feitel vergessen',80,1,NULL,'2026-12-24T10:11:07.371Z',NULL,NULL);
INSERT INTO "penalties" VALUES(6,2,3,1,1,5,'Cappuccino',80,1,NULL,'2026-12-24T10:11:07.393Z',NULL,NULL);
INSERT INTO "penalties" VALUES(7,2,3,2,2,4,'Espresso',100,2,NULL,'2026-12-24T10:11:07.395Z',NULL,NULL);
INSERT INTO "penalties" VALUES(8,2,3,3,3,3,'Kaffee',50,1,NULL,'2026-12-24T10:11:07.401Z',NULL,NULL);
INSERT INTO "penalties" VALUES(9,2,3,2,2,6,'Milchkaffee',160,2,NULL,'2026-12-24T10:11:07.407Z',NULL,NULL);
INSERT INTO "penalties" VALUES(10,3,4,1,1,7,'Bier 0,3 l',250,1,NULL,'2026-12-24T10:11:07.435Z',NULL,NULL);
INSERT INTO "penalties" VALUES(11,3,4,2,2,8,'Bier 0,5 l',760,2,NULL,'2026-12-24T10:11:07.437Z',NULL,NULL);
INSERT INTO "penalties" VALUES(12,3,4,3,3,10,'Bouncer',20,1,NULL,'2026-12-24T10:11:07.439Z',NULL,NULL);
INSERT INTO "penalties" VALUES(13,3,4,2,2,9,'Mineralwasser',360,2,NULL,'2026-12-24T10:11:07.441Z',NULL,NULL);
INSERT INTO "penalties" VALUES(14,3,4,1,1,NULL,'Startgeld 501',50,1,NULL,'2026-12-24T10:11:07.450Z',1,NULL);
INSERT INTO "penalties" VALUES(15,3,4,2,1,NULL,'Startgeld 501',50,1,NULL,'2026-12-24T10:11:07.450Z',1,NULL);
CREATE TABLE penalty_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id),
  name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  active INTEGER NOT NULL DEFAULT 1
, kind TEXT);
INSERT INTO "penalty_types" VALUES(1,1,'Feitel vergessen',80,1,NULL);
INSERT INTO "penalty_types" VALUES(2,1,'Verloren',500,1,NULL);
INSERT INTO "penalty_types" VALUES(3,2,'Kaffee',50,1,NULL);
INSERT INTO "penalty_types" VALUES(4,2,'Espresso',50,1,NULL);
INSERT INTO "penalty_types" VALUES(5,2,'Cappuccino',80,1,NULL);
INSERT INTO "penalty_types" VALUES(6,2,'Milchkaffee',80,1,NULL);
INSERT INTO "penalty_types" VALUES(7,3,'Bier 0,3 l',250,1,'drink');
INSERT INTO "penalty_types" VALUES(8,3,'Bier 0,5 l',380,1,'drink');
INSERT INTO "penalty_types" VALUES(9,3,'Mineralwasser',180,1,'drink');
INSERT INTO "penalty_types" VALUES(10,3,'Bouncer',20,1,'fine');
INSERT INTO "penalty_types" VALUES(11,3,'Unter 26 geworfen',50,1,'fine');
CREATE TABLE season_payments (
  season_id INTEGER NOT NULL REFERENCES seasons(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  paid_at TEXT NOT NULL,
  PRIMARY KEY (season_id, user_id)
);
INSERT INTO "season_payments" VALUES(1,2,'2026-12-24T10:11:07.369Z');
CREATE TABLE seasons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id),
  name TEXT NOT NULL,
  started_at TEXT NOT NULL,
  closed_at TEXT,
  name_before_close TEXT
);
INSERT INTO "seasons" VALUES(1,1,'Strafenjahr 2026','2026-12-24T10:11:07.334Z','2026-12-24T10:11:07.366Z','Strafenjahr 2026');
INSERT INTO "seasons" VALUES(2,1,'Neu','2026-12-24T10:11:07.366Z',NULL,NULL);
INSERT INTO "seasons" VALUES(3,2,'Kaffeekasse 2026','2026-12-24T10:11:07.379Z',NULL,NULL);
INSERT INTO "seasons" VALUES(4,3,'Saison 2026','2026-12-24T10:11:07.425Z',NULL,NULL);
CREATE TABLE sessions (id_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL, created_at INTEGER, last_seen INTEGER, device TEXT, mode TEXT);
INSERT INTO "sessions" VALUES('f59ac0828b9a32293b348e398a0efd342b1e4377a687f3a9055ee2871dff35e4',1,4102444800000,NULL,1798107067328,NULL,NULL);
INSERT INTO "sessions" VALUES('55579b557896d0ce1764c47fed644f9b35f58bad620674af23f356d80ed0c503',2,4102444800000,NULL,1798107067344,NULL,NULL);
INSERT INTO "sessions" VALUES('6700869c8ff7480e34a70a708b028700dbaa3a033b5652b903afe89f49a31456',3,4102444800000,NULL,1798107067346,NULL,NULL);
CREATE TABLE tablets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  code_hash TEXT, code_expires INTEGER,
  token_hash TEXT, device TEXT,
  created_at TEXT NOT NULL, last_seen INTEGER);
CREATE TABLE text_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL, actor_name TEXT NOT NULL,
  name TEXT NOT NULL, lang TEXT NOT NULL,
  old_text TEXT NOT NULL, new_text TEXT NOT NULL
);
CREATE TABLE texts (
  name TEXT PRIMARY KEY,
  de TEXT, en TEXT, it TEXT,
  de_base TEXT, en_base TEXT, it_base TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
, pending INTEGER NOT NULL DEFAULT 0, claim_code TEXT, email_changed_at INTEGER);
INSERT INTO "users" VALUES(1,'chef@x.at','Chef','2026-01-01T10:00:00.000Z',0,NULL,NULL);
INSERT INTO "users" VALUES(2,'anna@x.at','Anna','2026-01-01T10:00:00.000Z',0,NULL,NULL);
INSERT INTO "users" VALUES(3,'ben@x.at','Ben','2026-01-01T10:00:00.000Z',0,NULL,NULL);
INSERT INTO "users" VALUES(4,'person-4d93cc81e9a2@platzhalter.invalid','Karl','2026-12-24T10:11:07.376Z',1,'7m_73bXAaYN8nxwA',NULL);
INSERT INTO "users" VALUES(5,'person-6f3f7d9ad45d@platzhalter.invalid','Karl','2026-12-24T10:11:07.422Z',1,'AqU3EOO4YiPNKmWx',NULL);
INSERT INTO "users" VALUES(6,'person-720ab0ee40a1@platzhalter.invalid','Karl','2026-12-24T10:11:07.446Z',1,'SkkgeTOc_42jiber',NULL);
CREATE INDEX deposits_club_user ON deposits (club_id, user_id);
CREATE INDEX cash_entries_club ON cash_entries (club_id);
CREATE UNIQUE INDEX users_claim_code ON users(claim_code);
CREATE INDEX idx_audit_club ON audit_log(club_id, id);
CREATE INDEX games_club ON games (club_id, id);
CREATE INDEX game_players_club ON game_players (club_id);
CREATE INDEX penalties_game ON penalties (game_id) WHERE game_id IS NOT NULL;
CREATE UNIQUE INDEX tablets_token ON tablets (token_hash) WHERE token_hash IS NOT NULL;
CREATE UNIQUE INDEX one_open_season ON seasons(club_id) WHERE closed_at IS NULL;
CREATE INDEX idx_pen_season ON penalties(season_id);
CREATE INDEX idx_pen_club ON penalties(club_id);
CREATE INDEX idx_types_club ON penalty_types(club_id);
COMMIT;
