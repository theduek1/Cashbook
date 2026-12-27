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

// Zeitpunkt aus dem Dateinamen (data-2026-01-31T03-00-00-000Z.sqlite)
const timeOf = (f) => Date.parse(f.slice(5, -7).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z$/, 'T$1:$2:$3.$4Z'));
// Fertige Sicherungen, älteste zuerst; unfertige heißen .teil und zählen nicht mit. Stände mit Datum in der Zukunft (Uhr war
// verstellt) oder unlesbarem Datum stehen ganz vorne: sie gelten nicht als neueste und fallen zuerst weg.
const list = () => {
  const now = Date.now(), at = (f) => { const x = timeOf(f); return x <= now ? x : 0; };
  try { return fs.readdirSync(DIR).filter((f) => /^data-.*\.sqlite$/.test(f)).sort((a, b) => at(a) - at(b) || (a < b ? -1 : 1)); } catch { return []; }
};
// Fällig erst, wenn die neueste Sicherung alt genug ist: sonst würde jeder Neustart eine zusätzliche anlegen und eine alte verdrängen
const due = () => { const f = list().at(-1), age = f ? Date.now() - timeOf(f) : NaN; return !(age >= 0 && age < EVERY_H * 3600 * 1000 - 60 * 1000); };

async function backup() {
  if (!fs.existsSync(DB_FILE)) return console.log('[backup] Datenbank noch nicht vorhanden, übersprungen.');
  fs.mkdirSync(DIR, { recursive: true });
  for (const f of fs.readdirSync(DIR)) if (/^data-.*\.sqlite\.teil/.test(f)) fs.unlinkSync(path.join(DIR, f)); // Reste eines Abbruchs
  const name = `data-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`, part = path.join(DIR, name + '.teil');
  const db = new Database(DB_FILE, { fileMustExist: true });
  try { await db.backup(part); } finally { db.close(); }
  // Erst prüfen, dann den endgültigen Namen geben und alte löschen: eine kaputte Sicherung verdrängt keine gute
  const copy = new Database(part, { fileMustExist: true });
  let ok; try { ok = copy.pragma('quick_check', { simple: true }); } finally { copy.close(); }
  if (ok !== 'ok') throw new Error(`Sicherung ist fehlerhaft und wurde verworfen (${ok})`);
  fs.renameSync(part, path.join(DIR, name));
  const files = list();
  for (const f of files.slice(0, Math.max(0, files.length - KEEP))) fs.unlinkSync(path.join(DIR, f));
  console.log(`[backup] ${name} gespeichert, ${Math.min(files.length, KEEP)} Sicherungen vorhanden.`);
}

let busy = false;
const tick = async () => {
  if (busy) return; busy = true;
  try { if (due()) await backup(); } catch (e) { console.error('[backup] Fehler:', e.message); } finally { busy = false; }
};
if (require.main === module) {
  // Kurz nach dem Start und dann alle 5 Minuten nachsehen, ob eine Sicherung fällig ist; nach einem Fehler gibt es so bald einen neuen Versuch
  setTimeout(tick, 60 * 1000);
  setInterval(tick, 5 * 60 * 1000);
  console.log(`[backup] läuft: alle ${EVERY_H} h, behält ${KEEP} Sicherungen in ${DIR}`);
}
module.exports = { tick };
