'use strict';
// Sichert die SQLite-Datenbank regelmäßig (konsistent per SQLite-Backup-API) und behält die neuesten Sicherungen.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const DB_FILE = process.env.DB_FILE || '/data/data.sqlite';
const DIR = process.env.BACKUP_DIR || '/backups';
// Unsinnige Werte (0, negativ, Text) würden alle Sicherungen löschen oder ununterbrochen sichern: dann gilt der Standard. Zu große werden begrenzt.
const num = (v, min, max, def) => { const n = Number(v); return v !== undefined && v !== '' && n >= min ? Math.min(n, max) : def; };
const KEEP = Math.floor(num(process.env.BACKUP_KEEP, 1, 1000, 14));
const EVERY_H = num(process.env.BACKUP_INTERVAL_HOURS, 0.25, 500, 24);

async function backup() {
  if (!fs.existsSync(DB_FILE)) return console.log('[backup] Datenbank noch nicht vorhanden, übersprungen.');
  fs.mkdirSync(DIR, { recursive: true });
  const name = `data-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`;
  const db = new Database(DB_FILE, { fileMustExist: true });
  try { await db.backup(path.join(DIR, name)); } finally { db.close(); }
  const files = fs.readdirSync(DIR).filter((f) => /^data-.*\.sqlite$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - KEEP))) fs.unlinkSync(path.join(DIR, f));
  console.log(`[backup] ${name} gespeichert, ${Math.min(files.length, KEEP)} Sicherungen vorhanden.`);
}

const safe = () => backup().catch((e) => console.error('[backup] Fehler:', e.message));
setTimeout(safe, 60 * 1000);
setInterval(safe, EVERY_H * 3600 * 1000);
console.log(`[backup] läuft: alle ${EVERY_H} h, behält ${KEEP} Sicherungen in ${DIR}`);
