# Cashbook: Anleitung für Claude Code

Web-App für Gruppenkassen (Strafen, Kaffee, Getränke, Spiele). Ein Node-Server mit SQLite, ausgeliefert als Docker-Image auf ein NAS. Was die App kann, steht in `README.md`.

## Zusammenarbeit
- Antworten auf Deutsch, kurz, ohne Fachbegriffe, wo es geht.
- **Nichts Bestehendes kaputt machen.** Die App ist produktiv in Benutzung. Nur ändern, was verlangt wurde, Weiteres vorschlagen.
- Größere Änderungen an der Oberfläche zuerst als Entwurf zeigen.
- **Das Repo ist öffentlich.** Nie Passwörter, Schlüssel, echte Namen, E-Mail-Adressen, interne IP-Adressen oder echte Daten einchecken. Testdaten sind erfunden (`@x.at`). `.env` nicht lesen und nicht ausgeben; Zugangsdaten trägt der Betreiber selbst ein.

## Aufbau
| Datei | Inhalt |
|---|---|
| `server.js` | Express-Server, Datenbank samt Migration, Anmeldung, alle Routen, Servertexte (`MSG`) |
| `public/index.html` | ganze Oberfläche: CSS, Texte (`I18N`), JavaScript. Kein Framework, kein Build-Schritt |
| `public/tablet.html`, `tablet.js` | Tablet-Modus mit eigenem Cookie und Warteliste für Zeiten ohne Netz |
| `public/changelog.json` | Änderungsverlauf in der App |
| `backup.js` | Sicherungsdienst (zweiter Container, gleiches Image) |
| `test/` | automatische Tests, `alt.sql` ist eine alte Datenbank mit erfundenen Daten |
| `.github/workflows/docker.yml` | Tests, Probestart, dann Image nach ghcr.io |

## Befehle
```
npm ci
npm install --no-save playwright-core            # nur für den Test im Browser, sonst wird er übersprungen
npm test                                         # CHROME=<Pfad>, falls Chrome nicht gefunden wird
PORT=3000 BASE_URL=http://localhost:3000 DB_FILE=./data.sqlite ADMIN_EMAILS=ich@example.com npm start
```
Ohne `SMTP_HOST` steht der Anmelde-Link in der Konsole. `test/helfer.js` startet Server mit leerer Datenbank, `db`, `user()` und `club()` helfen beim Nachstellen von Fehlern.

## Regeln im Code
**Datenbank**
- Nur ergänzen (`addCol`, `CREATE TABLE IF NOT EXISTS`), nie Spalten löschen oder umdeuten. Die vorige Version muss mit der neuen Datenbank weiterlaufen, das ist der Rückweg.
- Bei jeder Änderung am Aufbau `SCHEMA_VERSION` erhöhen. Dann legt der Server vor dem Update selbst eine Sicherung in `pre-update/` an.
- Einnahmen von Hand stehen in `cash_entries` als Ausgabe mit negativem Betrag, Ausbuchungen in `deposits` mit `status = 'writeoff'` (zählen fürs Konto, nicht für die Kasse). So rechnet auch die vorige Version den Kassenstand richtig.
- Beträge sind ganze Cent. Zeitzone ist `Europe/Vienna`.

**Server**
- Alles zu einer Gruppe läuft über den Router `club` und ist damit auf Mitglieder beschränkt. Verwaltung zusätzlich mit `adminOnly`, schreibende Routen mit `jsonOnly`.
- Asynchrone Handler in `wrap()`. Eingaben prüfen: Falsches ergibt 400 mit Text aus `MSG`, nie 500.
- Unbekannte E-Mail-Adressen müssen sich bei der Anmeldung genau wie bekannte verhalten.
- Der Anmelde-Link wird erst mit dem Klick auf „Jetzt anmelden“ eingelöst. Das bleibt so, weil Mailprogramme Links vorab öffnen.

**Texte**
- Jeder Text in Deutsch, Englisch und Italienisch mit gleichen Platzhaltern: Oberfläche in `I18N`, Server in `MSG`, Tablet mit Vorsilbe `tb_`. Keine geraden Apostrophe in den Texten. Ein Test prüft das.
- Betreiber können Texte in der App überschreiben, Schlüssel deshalb nicht ohne Grund umbenennen.

**Oberfläche**
- Zwei Darstellungen: „Standard“ (kein `data-design`) und „Modern“ (`violet`, `green`). Änderungen an der einen dürfen die andere nicht verändern. Beide prüfen, hell und dunkel, ab 320 px Breite.
- Alles aus Daten mit `esc()` ausgeben. Fenster mit `openDialog()`, Speichern darin mit `dact()`, sonst `act()`.
- Skripte sind über einen Hash in der CSP erlaubt: nach Änderungen an `index.html` den Server neu starten.
- Nach jedem Warten auf den Server prüfen, ob noch dieselbe Gruppe und derselbe Bereich offen sind (`load()` liefert sonst `false`).

**Spiele**
- `game_types.kind`: `side` (zwei Seiten), `one` (ein Sieger), `rank` (Reihenfolge). Bei `one` und `rank` steht der Sieger auf Seite a, alle anderen auf Seite b, Ergebnis 1:0.
- Gäste zahlen nie. Unentschieden nur bei `side` ohne `x01`, mindestens 1:1: halbe Punkte (abgerundet), niemand zahlt Getränke.

## Vor dem Hochladen
1. `git fetch` und vergleichen. Haben andere etwas hochgeladen, zuerst Bescheid geben.
2. Neues Verhalten in `test/` abdecken, dann `npm test`. Bei größeren Änderungen zusätzlich von einem unabhängigen Agenten prüfen lassen.
3. `public/changelog.json`: Der oberste Eintrag hat `"v": ""` und gehört zur Version, die gerade entsteht. Beim nächsten Mal dort die ausgelieferte Version eintragen und einen neuen Eintrag mit `"v": ""` darüber setzen (de, en, it).
4. `README.md` anpassen, wenn sich etwas für Betreiber ändert.

## Ausliefern
- Ein Push auf `main` startet Tests und Bau. Watchtower holt das Image nachts um 4:00 Uhr aufs NAS. **Ein Push ist also eine Auslieferung** und braucht einen Auftrag.
- Versionen heißen `JJJJ.MM.TT-<7 Zeichen vom Commit>`.
- Änderungen ohne Wirkung auf die App (nur Anleitung) mit `[skip ci]` in der Commit-Nachricht.
- Zurück zur vorigen Version: in der `.env` am NAS `APP_IMAGE=ghcr.io/theduek1/cashbook:<Version>` eintragen und neu bereitstellen.
- `docker-compose.yml` und `.env` liegen am NAS als eigene Kopie. Ändert sich die Compose-Datei, muss der Betreiber sie dort selbst austauschen: ausdrücklich dazusagen.
- Am Ende melden: Version, was neu ist, was zu tun ist, Rückweg.

## Bekannte, bewusst offene Punkte
- Ist die Tagesgrenze für Anmeldemails erreicht, bekommen Betreiber trotzdem ihren Link. Nur in diesem Fall sind ihre Adressen an der Antwort erkennbar.
- Vom Tablet nachgetragene Getränke zählen zum Preis beim Nachtragen.
- Wird das Tablet mit einer anderen Gruppe verbunden, geht eine noch wartende Rücknahme verloren.
