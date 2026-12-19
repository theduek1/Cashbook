# Gruppenkasse

Node.js + SQLite. Anmeldung per Login-Link an die E-Mail-Adresse. Mehrere Vereine möglich.

## Docker (empfohlen)
Enthalten: die App, Caddy als HTTPS-Proxy mit automatischem Zertifikat, tägliche Datenbank-Sicherung und optional ein Test-Mailserver.
```
cp .env.example .env     # DOMAIN, BASE_URL, APP_NAME und SMTP eintragen
docker compose up -d --build
```
- **Mit eigener Domain:** `DOMAIN=kasse.example.de` und `BASE_URL=https://kasse.example.de` setzen. Die Domain muss auf den Server zeigen, Port 80 und 443 müssen erreichbar sein. Caddy holt das Zertifikat selbst.
- **Lokal testen:** `DOMAIN=http://localhost`, `BASE_URL=http://localhost`, dann `docker compose --profile test up -d --build` und in `.env` `SMTP_HOST=mailpit`, `SMTP_PORT=1025` setzen. Login-Mails erscheinen auf http://localhost:8025. Ohne SMTP stehen die Links in `docker compose logs app`.
- **Daten:** Die Datenbank liegt im Volume `data`, Sicherungen im Volume `backups` (täglich, die letzten 14). Sicherungen anzeigen: `docker compose run --rm --entrypoint ls backup /backups`.
- **Wiederherstellen:** `docker compose stop app backup`, dann eine Sicherung als `/data/data.sqlite` zurückkopieren (z. B. `docker compose run --rm --entrypoint sh backup -c "cp /backups/DATEI.sqlite /data/data.sqlite && rm -f /data/data.sqlite-wal /data/data.sqlite-shm"`), danach `docker compose up -d`.
- **Update:** neue Dateien einspielen, `docker compose up -d --build`.

## Start ohne Docker
```
npm install
cp .env.example .env      # APP_NAME, SMTP und BASE_URL eintragen
export $(grep -v '^#' .env | xargs)
npm start
```
Ohne `SMTP_HOST` wird der Login-Link in der Konsole ausgegeben (zum Testen).

## Benennung und Begriffe
- `APP_NAME` legt den Namen der Anwendung fest (Titel, Login-Seite, Mail). Standard ist „Gruppenkasse", setze zum Beispiel `APP_NAME=Kaffeekasse` oder `APP_NAME=Strafenkasse`.
- Jeder Verein hat einen eigenen Namen und eigene Begriffe: Einzahl, Mehrzahl und Bezeichnung des Abrechnungszeitraums (z. B. Strafe/Strafen/Strafenjahr oder Getränk/Getränke/Abrechnungszeitraum). Admins ändern sie im Tab „Verein". Alle Beschriftungen der Oberfläche richten sich danach.
- Beim Anlegen eines Vereins gibt es zwei Vorlagen: **Strafenkasse** (Feitel vergessen 0,80 €, Verloren 5,00 €) und **Kaffeekasse** (Kaffee, Espresso, Cappuccino, Milchkaffee). Katalog und Begriffe lassen sich danach frei ändern. Die Kaffeekasse eignet sich zum Beispiel für eine Büro- oder Vereinsküche.

## Vereine
- Jeder angemeldete Benutzer kann einen Verein anlegen und wird dessen Admin.
- Beitritt per Einladungslink oder Code (Tab „Verein", nur für Admins sichtbar). „Neuen Code erzeugen" macht alte Links ungültig.
- Eine Person kann in mehreren Vereinen Mitglied sein und oben zwischen ihnen wechseln. Jeder Verein hat eigene Mitglieder, Admins, Katalog, Einträge und Abrechnungszeiträume. Vereine sehen einander nicht.
- Admins ernennen weitere Admins oder entziehen die Rolle und entfernen Mitglieder. Jedes Mitglied kann den Verein selbst verlassen. Es bleibt immer mindestens ein Admin. Bereits eingetragene Einträge bleiben beim Entfernen bestehen.

## Einträge
- Alle Mitglieder sehen sich gegenseitig mit der Summe im laufenden Zeitraum.
- Jedes Mitglied kann für jedes andere (und für sich selbst) einen Eintrag aus dem Katalog machen, mit Anzahl (1 bis 99) und optionalem Ort. Der Zeitstempel wird automatisch gesetzt. Löschen darf, wer den Eintrag gemacht hat, oder ein Admin.
- Admins pflegen den Katalog (Name/Betrag ändern, ausblenden). Name und Betrag werden beim Eintrag festgehalten, spätere Änderungen betreffen alte Einträge nicht.

## Abrechnung und Archiv
Admins rechnen im Tab „Archiv" den laufenden Zeitraum ab. Er wird mit Start und Ende archiviert, ein neuer beginnt mit leerer Rangliste. Archivierte Einträge sind schreibgeschützt.
- **Bezahlt:** In der Detailansicht eines Zeitraums markieren Admins pro Person „Bezahlt" (mit Datum) oder setzen es zurück. Alle sehen den Status und den noch offenen Betrag, die Liste zeigt z. B. „3 von 5 bezahlt".
- **Rückgängig:** „Letzte Abrechnung rückgängig" öffnet den zuletzt archivierten Zeitraum wieder (mit seinem Namen vor der Abrechnung), Einträge des inzwischen begonnenen Zeitraums wandern dorthin. Bezahlt-Markierungen der beiden betroffenen Zeiträume werden dabei zurückgesetzt, weil sich die Beträge ändern.

## Hinweise
- Datenbank: Datei `data.sqlite` (Pfad über `DB_FILE`), regelmäßig sichern.
- Ältere Datenbanken (Ein-Verein-Version oder Mehrvereinsversion ohne Begriffe, Anzahl und Bezahlt) werden beim Start automatisch migriert, vorhandene Daten bleiben erhalten. Eine Ein-Verein-Datenbank wird dabei in einen ersten Verein überführt (Name über `LEGACY_CLUB_NAME`, bisherige Admins bleiben Admins).
- Für den Betrieb HTTPS davorschalten (z. B. Caddy/nginx) und `BASE_URL` mit `https://` setzen.
- `ALLOWED_DOMAIN` beschränkt die Registrierung auf eine E-Mail-Domain.
