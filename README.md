# Cashbook

Node.js + SQLite. Anmeldung per Login-Link an die E-Mail-Adresse. Mehrere Gruppen möglich. Oberfläche und E-Mails in Deutsch, Englisch und Italienisch (Umschalter oben bzw. auf der Anmeldeseite).

## Docker (empfohlen)
Enthalten: die App mit SQLite-Datenbank, eine tägliche Datenbank-Sicherung und optional ein Test-Mailserver. Ein eigener HTTPS-Proxy ist nicht dabei: Die App lauscht auf `APP_PORT` (Standard 3010) per HTTP. HTTPS übernimmt, was davor sitzt, zum Beispiel ein Cloudflare-Tunnel oder ein Reverse-Proxy wie Caddy oder nginx.
```
cp .env.example .env     # BASE_URL, APP_NAME und SMTP eintragen
docker compose up -d --build
```
- **Erreichbar:** auf `http://<Server>:3010`. Beim Cloudflare-Tunnel zeigt das Ziel auf diese Adresse. `BASE_URL` ist die öffentliche Adresse mit `https://`, sie steckt in der Login-Mail und entscheidet, ob das Sitzungs-Cookie „Secure" ist.
- **Anderen Port:** `APP_PORT` in der `.env` ändern.
- **Lokal testen:** `BASE_URL=http://localhost:3010`, dann `docker compose --profile test up -d --build` und in `.env` `SMTP_HOST=mailpit`, `SMTP_PORT=1025` setzen. Login-Mails erscheinen auf http://localhost:8025. Ohne SMTP stehen die Links in `docker compose logs app`.
- **Daten:** Die Datenbank liegt im Volume `data`, Sicherungen im Volume `backups` (täglich, die letzten 14; änderbar mit `BACKUP_INTERVAL_HOURS` und `BACKUP_KEEP` in der `.env`, danach `docker compose up -d`). Neustarts legen keine zusätzlichen Sicherungen an, und jede wird geprüft, bevor eine alte gelöscht wird. Sicherungen anzeigen: `docker compose run --rm --entrypoint ls backup /backups`.
- **Wiederherstellen:** `docker compose stop app backup`, dann eine Sicherung als `/data/data.sqlite` zurückkopieren (z. B. `docker compose run --rm --entrypoint sh backup -c "cp /backups/DATEI.sqlite /data/data.sqlite && rm -f /data/data.sqlite-wal /data/data.sqlite-shm"`), danach `docker compose up -d`.
- **Update:** siehe Abschnitt „Updates" unten.
- **Mailversand schlägt fehl** und das Log zeigt `lookup … [::1]:53 … connection refused`: Der Container findet keinen DNS-Server (häufig auf NAS-Systemen). Die Compose-Datei setzt deshalb `DNS_SERVER` (Standard 9.9.9.9). Bei Bedarf in der `.env` ändern und `docker compose up -d --force-recreate` ausführen.
- **Ohne eigenes HTTPS** läuft die Verbindung zwischen Proxy und App unverschlüsselt. Das ist im Heimnetz üblich. Wer Cloudflare nutzt, beachte, dass Cloudflare den Datenverkehr bei sich entschlüsselt.

## Updates
Ablauf: Änderungen landen auf GitHub (Zweig `main`). Dort baut eine Aktion (`.github/workflows/docker.yml`) automatisch das fertige Image und legt es in die GitHub Container Registry (`ghcr.io/theduek1/cashbook`, Tags `latest` und eine Version wie `2026.12.20-ab12cd3`). Vorher laufen die Tests aus `test/`, und das Image wird einmal probeweise gestartet. Schlägt etwas fehl, wird nichts veröffentlicht. Das NAS baut nichts selbst, es lädt nur das Image.

**Einmalig einrichten**
1. Nach dem ersten Lauf der Aktion (Reiter „Actions" im Repository) erscheint das Paket unter „Packages". Wenn das Repository privat ist, ist das Paket ebenfalls privat. Zwei Möglichkeiten:
   - **Paket öffentlich stellen** (Paket öffnen, Package settings, Change visibility). Das Image enthält nur den Programmcode, keine Zugangsdaten oder Daten. Am einfachsten für NAS-Oberflächen.
   - **Privat lassen** und das NAS anmelden: In GitHub ein Token (classic) mit dem Recht `read:packages` anlegen, dann `docker login ghcr.io -u <GitHub-Name>` mit dem Token als Passwort, oder in der Docker-Oberfläche des NAS unter „Registry" ghcr.io mit diesem Token eintragen.
2. In der `.env` bleibt alles, wie es ist. Die `docker-compose.yml` nutzt automatisch das Image `ghcr.io/theduek1/cashbook:latest` (änderbar mit `APP_IMAGE`).

**Jedes Update**
```
docker compose pull
docker compose up -d
```
Über eine NAS-Oberfläche: Projekt bearbeiten bzw. neu bereitstellen und dabei „neuestes Image laden" (Pull) wählen. Das Image muss nicht mehr von Hand gelöscht werden. Daten und Einstellungen bleiben erhalten (Volumes `data`, `backups`, Datei `.env`).

- **Welche Version läuft?** Unten in der App steht „Version 2026.12.20-ab12cd3". Sie muss zur Version der letzten Aktion auf GitHub passen. Steht dort „dev", wurde selbst gebaut.
- **Automatische Sicherung vor Umstellungen:** Ändert sich die Datenbankstruktur, legt die App beim Start vor der Umstellung eine Kopie im Volume `data` unter `pre-update/` an (die letzten 5). Zusätzlich läuft weiterhin die tägliche Sicherung.
- **Zurück zur vorigen Version:** In der `.env` `APP_IMAGE=ghcr.io/theduek1/cashbook:<frühere Version>` eintragen, `docker compose up -d`. Bei einer Strukturänderung zusätzlich die Datenbank aus `pre-update/` bzw. `backups` zurückspielen.
- **Ohne Registry selbst bauen:** `docker compose build && docker compose up -d`. Dann zeigt die App die Version „dev".


**Automatisch:** Der Dienst `watchtower` im Compose prüft jede Nacht um 04:00 Uhr (Zeitzone Europe/Vienna), ob es ein neueres Image gibt, und startet `app` und `backup` damit neu. Vor einem Datenbank-Update wird automatisch gesichert. Zeitpunkt ändern: `WATCHTOWER_SCHEDULE` (Cron mit Sekunden, z. B. `0 0 3 * * *`). Nicht gewünscht: den Dienst `watchtower` aus der Compose-Datei löschen.

## Start ohne Docker
```
npm install
cp .env.example .env      # APP_NAME, SMTP und BASE_URL eintragen
export $(grep -v '^#' .env | xargs)
npm start
```
Ohne `SMTP_HOST` wird der Login-Link in der Konsole ausgegeben (zum Testen). Mit `SMTP_USER` werden Mails nur verschlüsselt verschickt. Kann ein eigener Mailserver das nicht, `SMTP_TLS=off` in die `.env` eintragen.

## Tests
```
npm install
npm install --no-save playwright-core     # nur für den Test im Browser, sonst wird er übersprungen
npm test
```
Geprüft werden Rechte, Geldlogik, Anmeldung, Tablet, das Update einer alten Datenbank (`test/alt.sql`, erfundene Daten), die Texte aller Sprachen und die wichtigsten Wege im Browser. Jeder Test startet die App mit eigener, leerer Datenbank. Ein anderer Browser als Google Chrome lässt sich mit `CHROME=<Pfad>` angeben.

## Benennung und Begriffe
- `APP_NAME` legt den Namen der Anwendung fest (Titel, Login-Seite, Mail). Standard ist „Gruppenkasse", setze zum Beispiel `APP_NAME=Kaffeekasse` oder `APP_NAME=Strafenkasse`.
- Jede Gruppe hat einen eigenen Namen und eigene Begriffe: Einzahl, Mehrzahl und Bezeichnung des Abrechnungszeitraums (z. B. Strafe/Strafen/Strafenjahr oder Getränk/Getränke/Abrechnungszeitraum). Admins ändern sie im Tab „Gruppe". Alle Beschriftungen der Oberfläche richten sich danach.
- Beim Anlegen einer Gruppe gibt es drei Vorlagen: **Spiele** (siehe unten), **Strafenkasse** (Feitel vergessen 0,80 €, Verloren 5,00 €) und **Kaffeekasse** (Kaffee, Espresso, Cappuccino, Milchkaffee). Katalog und Begriffe lassen sich danach frei ändern. Die Kaffeekasse eignet sich zum Beispiel für eine Büro- oder Gruppenküche.

## Gruppen
- Jeder angemeldete Benutzer kann eine Gruppe anlegen und wird dessen Admin.
- Beitritt per Einladungslink oder Code (Tab „Gruppe", nur für Admins sichtbar). „Neuen Code erzeugen" macht alte Links ungültig. Dasselbe geht beim Entfernen einer Person mit einem Häkchen, sonst könnte sie mit dem alten Link wieder beitreten. Vor dem Beitritt über einen Link zeigt die App den Gruppennamen und den Hinweis, dass die Admins dann die E-Mail-Adresse sehen. Wer schon ein Konto hat, kann sich auch nur anmelden, ohne beizutreten.
- Eine Person kann in mehreren Gruppenn Mitglied sein und oben zwischen ihnen wechseln. Jede Gruppe hat eigene Mitglieder, Admins, Katalog, Einträge und Abrechnungszeiträume. Gruppen sehen einander nicht.
- Admins ernennen weitere Admins oder entziehen die Rolle und entfernen Mitglieder. Jedes Mitglied kann den Gruppe selbst verlassen. Es bleibt immer mindestens ein Admin. Bereits eingetragene Einträge bleiben beim Entfernen bestehen.

## Einträge
- Alle Mitglieder sehen sich gegenseitig mit der Summe im laufenden Zeitraum.
- Jedes Mitglied kann für jedes andere (und für sich selbst) einen Eintrag aus dem Katalog machen, mit Anzahl (1 bis 99) und optionalem Ort. Der Zeitstempel wird automatisch gesetzt. Löschen darf, wer den Eintrag gemacht hat, oder ein Admin.
- **Protokoll:** Der Tab „Protokoll" zeigt für alle Mitglieder, wer wann welchen Eintrag angelegt oder gelöscht hat, außerdem Abrechnungen und deren Rückgängigmachung (letzte 500 Vorgänge, auch gelöschte Einträge). Beim ersten Start nach dem Update werden vorhandene Einträge übernommen, frühere Löschungen sind nicht bekannt.
- **Nur eigene Einträge:** Mit der Einstellung „Jede Person trägt nur ihre eigenen Einträge ein" (Tab „Gruppe", Admin) kann niemand Einträge für andere anlegen. Der Server prüft das, nicht nur die Oberfläche. Die Kaffeekasse-Vorlage schaltet das automatisch ein. Bereits bestehende Gruppen behalten ihre bisherige Einstellung und lassen sich umstellen.
- Admins pflegen den Katalog (Name/Betrag ändern, ausblenden). Name und Betrag werden beim Eintrag festgehalten, spätere Änderungen betreffen alte Einträge nicht.

## Abrechnung und Archiv
Admins rechnen im Tab „Archiv" den laufenden Zeitraum ab. Er wird mit Start und Ende archiviert, ein neuer beginnt mit leerer Rangliste. Archivierte Einträge sind schreibgeschützt.
- **Bezahlt:** In der Detailansicht eines abgerechneten Zeitraums (im laufenden noch nicht, sonst gälten spätere Einträge als bezahlt) markieren Admins pro Person „Bezahlt" (mit Datum) oder setzen es zurück. Alle sehen den Status und den noch offenen Betrag, die Liste zeigt z. B. „3 von 5 bezahlt".
- **Rückgängig:** „Letzte Abrechnung rückgängig" öffnet den zuletzt archivierten Zeitraum wieder (mit seinem Namen vor der Abrechnung), Einträge des inzwischen begonnenen Zeitraums wandern dorthin. Bezahlt-Markierungen der beiden betroffenen Zeiträume werden dabei zurückgesetzt, weil sich die Beträge ändern.

## Hinweise
- Datenbank: Datei `data.sqlite` (Pfad über `DB_FILE`), regelmäßig sichern.
- Ältere Datenbanken (Ein-Gruppen-Version oder Mehrgruppenversion ohne Begriffe, Anzahl und Bezahlt) werden beim Start automatisch migriert, vorhandene Daten bleiben erhalten. Eine Ein-Gruppen-Datenbank wird dabei in eine erste Gruppe überführt (Name über `LEGACY_CLUB_NAME`, bisherige Admins bleiben Admins).
- Für den Betrieb HTTPS davorschalten (z. B. Caddy/nginx) und `BASE_URL` mit `https://` setzen.
- **Anmeldung nur mit Einladung:** Mit `INVITE_ONLY=true` (Standard) bekommt eine unbekannte E-Mail-Adresse nur dann einen Login-Link, wenn sie dabei einen gültigen Einladungscode oder -link einer Gruppe angibt. Ohne Einladung wird keine Mail verschickt, die Antwort sieht aber gleich aus, damit niemand erfährt, wer registriert ist. Bereits registrierte Personen melden sich wie bisher nur mit ihrer Adresse an. Wird der Code einer Gruppe erneuert, sind ältere Einladungen sofort ungültig.
- `ADMIN_EMAILS` (kommagetrennt) nennt die Betreiber. Sie dürfen sich ohne Einladung anmelden und neue Gruppen anlegen. Trage dort deine Adresse ein.
- `CLUB_CREATION=everyone` erlaubt allen angemeldeten Personen, Gruppen anzulegen. Standard bei Einladungspflicht ist `operators`.
- `INVITE_ONLY=false` stellt das alte Verhalten wieder her: jede Adresse kann sich selbst registrieren.
- `ALLOWED_DOMAIN` beschränkt die Registrierung zusätzlich auf eine E-Mail-Domain.

## Als App installieren
Die Seite ist eine installierbare Web-App (Manifest, Icon, Service Worker) und braucht https, zum Beispiel über Cloudflare.
- iPhone/iPad (Safari): Teilen → „Zum Home-Bildschirm“.
- Android (Chrome): Menü ⋮ → „App installieren“.
- PC/Mac (Chrome/Edge): Installieren-Symbol in der Adressleiste.
In Chrome und Edge erscheint in der Gruppe ein Knopf „Als App installieren“, auf iPhone und iPad eine kurze Anleitung. Wer die Seite schon als App öffnet, sieht nichts; „Nicht mehr anzeigen“ gilt für diese Gruppe auf diesem Gerät. Jede Gruppe hat eine eigene Adresse (`/g/ID/`) und lässt sich einzeln installieren. Im Browser lässt sich auf dem iPhone nicht erkennen, ob die App installiert ist. Unter „Angemeldete Geräte“ steht, ob ein Gerät zuletzt die App oder den Browser genutzt hat.
Der App-Name kommt aus `APP_NAME`. Offline wird nur die zuletzt geladene Oberfläche angezeigt, Daten gibt es nur online.

## Gruppe löschen
In der Gefahrenzone (Reiter „Gruppe“, nur Admins) löscht „Gruppe löschen“ die ganze Gruppe: Einträge, Katalog, Zeiträume, Konten und Einzahlungen, Einladung, Protokoll und Mitgliedschaften. Zur Bestätigung muss der Gruppenname eingegeben werden. Vorher entsteht automatisch eine Sicherung der Datenbank (`pre-update/vor-loeschen-*.sqlite`, die letzten fünf bleiben). Die Konten der Mitglieder bleiben bestehen; nicht angemeldete Personen, die nur in dieser Gruppe waren, werden mit gelöscht.

## Gruppe leeren
Admins finden im Tab „Gruppe“ unter „Gefahrenzone“ die Funktion „Gruppe leeren“. Sie löscht alle Einträge, das Archiv mit den Bezahlt-Markierungen und das Protokoll. Mitglieder, Katalog, Begriffe und Einstellungen bleiben. Klappt die Sicherung davor nicht, wird nichts gelöscht (gilt auch für „Gruppe löschen“). Zur Bestätigung muss der Gruppenname eingegeben werden. Vorher wird automatisch eine Sicherung der Datenbank im Ordner `pre-update` neben der Datenbank angelegt (`vor-leeren-….sqlite`, die letzten 5 bleiben).

## Personen ohne Anmeldung
Admins können im Tab „Gruppe“ unter „Person ohne Anmeldung hinzufügen“ eine Person nur mit Namen eintragen. Für sie lassen sich sofort Einträge erfassen, auch in Gruppen mit „nur eigene Einträge“. Jede Person bekommt einen persönlichen Link (`/?claim=…`), den der Admin kopiert oder teilt. Wer ihn öffnet, gibt seine E-Mail-Adresse ein, bekommt den Login-Link und ist danach mit dem Namen und allen Einträgen verknüpft. Der Link gilt nur einmal und umgeht die Einladungspflicht nur für diese Person. Hat die Adresse schon ein Konto, werden die Einträge diesem Konto zugeordnet. „Neuer Link“ macht den alten ungültig.

## Darstellung
Die Oberfläche passt sich Handy, Tablet und Desktop an (Tabs und Zeilen brechen um, nichts wird abgeschnitten).

## Suche und Reihenfolge
In der Rangliste und in der Liste der Einträge gibt es oben ein Feld „Nach Namen filtern“ (ohne Beachtung von Groß-/Kleinschreibung und Akzenten; in der Liste wird nach Empfänger und Eintragendem gesucht). In Gruppen mit „nur eigene Einträge“, zum Beispiel Kaffee, steht die angemeldete Person in der Rangliste immer ganz oben.

## Namen ändern
Admins können im Tab „Gruppe“ bei jedem Mitglied „Name ändern“ wählen. Der neue Name gilt nur in dieser Gruppe (Rangliste, Liste, Archiv, Protokoll); in anderen Gruppen und im Konto der Person bleibt der bisherige Name. Wird wieder der Kontoname eingegeben, entfällt der Gruppenname. Jede Person kann ihren eigenen Kontonamen oben unter „Name ändern“ selbst anpassen. Im Protokoll bleiben ältere Einträge mit dem Namen von damals stehen.

## Sortierung und Anzahl
Die Rangliste lässt sich nach Betrag, Vorname oder Nachname sortieren (Auswahl neben dem Filterfeld, wird im Browser gemerkt). Als Vorname gilt das erste, als Nachname das letzte Wort des Namens. In Gruppen mit „nur eigene Einträge“ bleibt die angemeldete Person immer oben. Dieselbe Auswahl gibt es über der Mitgliederliste im Tab „Gruppe“. Über der Rangliste und im Tab „Gruppe“ steht, wie viele Personen es gibt und wie viele davon angemeldet sind (Personen, die ein Admin nur mit Namen eingetragen hat, zählen als noch nicht angemeldet).

## Ein-Tipp-Eintrag und Einträge ändern
- In Gruppen mit „nur eigene Einträge“ (z. B. Kaffee) gibt es in der Rangliste bei der eigenen Zeile den Knopf „+1 <Getränk>“. Ein Tipp trägt einen Eintrag ein, danach erscheint sieben Sekunden lang „Rückgängig“. Welches Getränk gilt, legen Admins im Katalog mit „Als Standard“ fest (★ Standard), sonst gilt die erste Art im Katalog. Wählt eine Person mehr als dreimal hintereinander eine andere Art, wird diese für sie automatisch zur Ein-Tipp-Art; die übrigen Personen behalten den Standard.
- In der Liste der Einträge können die eintragende Person und Admins mit „Ändern“ Art, Anzahl und Ort nachträglich anpassen (nur im laufenden Zeitraum, archivierte Einträge bleiben unverändert). Bei gleicher Art bleibt der ursprüngliche Einzelpreis, bei einer anderen Art gilt der aktuelle Katalogpreis. Das Protokoll zeigt „vorher“ und „jetzt“.

## Gruppenname als Titel und App-Name
Oben steht der Name der gewählten Gruppe statt des App-Namens; dasselbe gilt für den Browser-Tab. Wer die Seite als App installiert, bekommt die Gruppe als App-Namen und startet direkt in ihr. Wer mehrere Gruppen hat, installiert sie einzeln: Gruppe wählen, dann installieren. Eine schon installierte App behält ihren bisherigen Namen, bis sie neu installiert wird. Gewechselt wird über die Auswahl „Gruppe wechseln …“ unter dem Titel.

## Sicherheit und Datenschutz
- **Anmeldelinks begrenzt:** höchstens `LOGIN_IP_LIMIT` Anforderungen pro Stunde und Besucheradresse (Standard 30) und höchstens `MAIL_DAILY_LIMIT` Mails pro Tag insgesamt (Standard 150). Betreiber aus `ADMIN_EMAILS` bekommen ihren Link immer. Bestätigungsmails für eine neue E-Mail-Adresse zählen getrennt: höchstens 3 pro Person und 30 insgesamt am Tag.
- **Keine Auskunft über Adressen:** Die Anmeldung antwortet sofort und für bekannte und unbekannte Adressen gleich. Klappt der Mailversand nicht, steht das deshalb nur im Log der App (`[Login] Mailversand fehlgeschlagen`), nicht auf der Anmeldeseite.
- **Proxy-Vertrauen:** Mit `TRUSTED_PROXY=<Adresse>` glaubt die App die von Cloudflare weitergereichte Besucheradresse nur, wenn die Anfrage vom Tunnel kommt. Die richtige Adresse steht beim ersten Aufruf als `[Hinweis] Weitergeleitete Anfragen kommen von …` im Log. Zusätzlich sollte der Port (Standard 3010) in der Firewall des NAS nur für das Gerät mit dem Tunnel offen sein. Ohne Cloudflare, also hinter nginx, Caddy oder dem Proxy des NAS, gehört zusätzlich `PROXY_HEADER=x-forwarded-for` in die `.env`; stehen mehrere Proxys hintereinander, alle ihre Adressen mit Komma in `TRUSTED_PROXY` eintragen.
- **Browser-Schutz:** Content-Security-Policy (nur eigene Skripte), HSTS bei `https://`-BASE_URL, Permissions-Policy. Die Bestätigung der Anmeldung wird nur von der eigenen Seite angenommen.
- **Protokoll:** Zusätzlich zu Einträgen und Abrechnungen werden Bezahlt-Markierungen, Katalogänderungen, Standard-Getränk, Admin-Rechte, hinzugefügte, umbenannte, beigetretene, entfernte und ausgetretene Personen, neue Einladungs- und persönliche Links, geänderte Gruppeneinstellungen und gelöschte Konten protokolliert.
- **Datenschutz:** Ein Hinweis „Datenschutz“ steht auf der Anmeldeseite und unten in der App. Dort kann jede Person ihr Konto löschen: Mailadresse und Name werden entfernt, Mitgliedschaften und Anmeldungen gelöscht, die Einträge bleiben für die Abrechnung als „Gelöschtes Konto“. Auch im Protokoll wird der Name ersetzt, frühere Namen dann, wenn die Umbenennung im Protokoll steht oder nach diesem Update passiert ist. Ausnahmen: In dieser Gruppe ist noch ein Betrag offen, oder dort heißt noch jemand genauso. Wer einziger Admin einer Gruppe mit weiteren Mitgliedern ist, muss vorher jemand anderen zum Admin machen. Mailadressen erscheinen in Logs nur gekürzt.
- **Angemeldete Geräte:** Unten in der App unter „Angemeldete Geräte“ sieht jede Person, wo sie angemeldet ist (Browser und System, angemeldet am, zuletzt aktiv), und kann einzelne oder alle anderen Geräte abmelden, etwa bei einem verlorenen Handy. Eine Anmeldung gilt 30 Tage ab der letzten Nutzung, wer die App benutzt, bleibt angemeldet; abgelaufene Anmeldungen und Anmeldelinks werden stündlich gelöscht. Gespeichert wird nur eine kurze Beschreibung wie „Chrome · Android“, nicht die vollständige Browserkennung.

## Statistik
In Gruppen ohne „nur eigene Einträge“ (also Strafenkassen) gibt es den Reiter „Statistik“: eine Rangliste, wer die meisten Einträge vergeben hat, mit Anzahl und Betrag, sortiert nach Anzahl. Unter jeder Person steht die Aufteilung nach Katalog-Arten, z. B. „Zu spät gekommen 3× (6,00 €) · Verloren 1× (5,00 €)“. Der Zeitraum ist wählbar: laufendes Strafenjahr, jedes archivierte Jahr oder gesamt. Sichtbar für alle Mitglieder der Gruppe.

## Vorschau beim Teilen von Links
Wird ein Einladungslink (`/?join=…`) oder ein persönlicher Link (`/?claim=…`) in WhatsApp, Signal, Telegram o. Ä. geteilt, zeigt die Vorschau den Gruppennamen und einen kurzen Hinweis („Einladung zur Gruppe … Zum Beitreten öffnen.“). Andere Links zeigen den App-Namen. Messenger speichern Vorschauen eine Weile zwischen; ein schon früher geteilter Link kann noch die alte Vorschau zeigen.

## Einladung als QR-Code drucken
Admins finden im Reiter „Gruppe“ unter dem Einladungslink den Knopf „QR-Code drucken“. Er öffnet eine Druckseite (A4) mit dem Gruppennamen, darunter dem QR-Code, einem kurzen Hinweis zum Scannen und dem Link in kleiner Schrift; der Druckdialog öffnet sich automatisch. Der QR-Code wird auf dem Server erzeugt (Paket `qrcode`), es wird kein fremder Dienst verwendet. Der Link beruht auf `BASE_URL`. Wird der Einladungscode erneuert, ist ein alter Ausdruck ungültig.

## E-Mail-Adresse ändern
Über „Name & E-Mail“ oben (am Handy in „Standard“ hinter dem Knopf mit dem eigenen Namen) kann jede Person ihre E-Mail-Adresse ändern. Sie bekommt einen Bestätigungslink an die neue Adresse (24 Stunden gültig); erst nach der Bestätigung wird umgestellt. Andere Geräte werden dabei abgemeldet. Die alte Adresse erhält eine Benachrichtigung, das Protokoll der Gruppen einen Eintrag (ohne Adressen). Danach ist die nächste Änderung erst nach `EMAIL_CHANGE_DAYS` Tagen möglich (Standard 10). Eine Adresse, die schon ein anderes Konto nutzt, wird abgelehnt. Betreiber-Adressen aus `ADMIN_EMAILS` können nur in der `.env` geändert werden.

## Selbst zuordnen beim Beitritt
Admins können Personen anlegen und Einträge für sie machen, bevor diese sich anmelden. Wer danach über den allgemeinen Einladungslink oder QR-Code beitritt, sieht nach der Bestätigung der Mailadresse einmalig „Wer bist du?“ mit den noch nicht angemeldeten Personen dieser Gruppe und „Ich bin nicht in der Liste“. Die Wahl gilt sofort: Einträge, Bezahlt-Markierungen und Name der Person gehen auf das eigene Konto über; das Protokoll hält sie fest. Das gilt für neue und für schon registrierte Adressen, sobald sie einer Gruppe neu beitreten. Danach ist keine weitere Wahl möglich.

Eine falsche Zuordnung setzt ein Admin im Reiter „Gruppe“ mit „Zuordnung zurücksetzen“ zurück: Die Person ist dann wieder „noch nicht angemeldet“ mit allen Einträgen und einem neuen persönlichen Link, die falsche Anmeldung wird gelöscht. Das geht für Konten, die nur in dieser Gruppe sind; sonst bleibt „Entfernen“. Ein Schalter pro Gruppe („Neue Mitglieder dürfen sich … selbst zuordnen“, Standard an) schaltet die Auswahl ab. Persönliche Links pro Person funktionieren weiterhin.

## Konto pro Person (Guthaben und Schulden)
Statt nach Zeiträumen kann eine Gruppe pro Person als Konto abrechnen (Reiter „Gruppe“: „Abrechnung als Konto pro Person“; neue Kaffeegruppen haben es automatisch). Der Kontostand ist: bestätigte Einzahlungen minus offene Einträge. Er darf ins Minus gehen; zahlt jemand mehr ein als offen ist, bleibt der Rest als Guthaben (17 € offen, 20 € eingezahlt = 3 € Guthaben).

- Die Rangliste zeigt pro Person den Stand (Guthaben grün, offen rot), sortiert nach dem höchsten offenen Betrag. Ein Tipp auf eine Person öffnet ihr Konto mit Verlauf.
- Mitglieder melden eine Einzahlung selbst („Einzahlung melden“); sie zählt erst nach Bestätigung durch einen Admin. Admins sehen offene Meldungen oben in der Rangliste und bestätigen oder lehnen sie ab. Admins können Einzahlungen für jede Person auch direkt erfassen (zählt sofort) und als Korrektur löschen.
- Abrechnungszeitraum, Archiv und Bezahlt-Markierungen entfallen in diesem Modus. Beim Umstellen einer bestehenden Gruppe zählen der laufende Zeitraum und alle früheren, nicht als bezahlt markierten Zeiträume als offen.
- Meldungen, Bestätigungen, Ablehnungen, direkte Einzahlungen und Löschungen stehen im Protokoll.

## Kassenbuch und Rolle Kassier
Pro Gruppe zuschaltbar (Reiter „Gruppe“: „Kassenbuch“). Der neue Reiter „Kasse“ ist für alle Mitglieder sichtbar und zeigt den Kassenstand = Anfangsbestand + Einnahmen − Ausgaben.

- Einnahmen kommen automatisch ab dem Einschalten: in Gruppen mit Konto pro Person die bestätigten Einzahlungen, sonst die als bezahlt markierten Zeiträume.
- Einnahmen von Hand (z. B. Spenden), Ausgaben (Betrag, wofür, Datum), Anfangsbestand und Kassensturz (gezähltes Bargeld, die App zeigt die Differenz zum Soll und bucht sie auf Wunsch aus) erfassen Admins und Kassiere. Buchungen lassen sich löschen; alles steht im Protokoll.
- Bei Getränkegruppen zeigt die Kasse zusätzlich, zu wie viel Prozent die eingetragenen Getränke die Ausgaben decken.
- Die Rolle „Kassier“ vergeben Admins im Reiter „Gruppe“ (nur bei eingeschaltetem Kassenbuch). Kassiere dürfen das Kassenbuch bearbeiten, aber die Gruppe nicht verwalten.

## Texte pflegen
Betreiber (`ADMIN_EMAILS`) finden ganz unten auf der Seite den Punkt „Texte pflegen“. Dort steht jeder Text der App in einer Zeile: eindeutiger Name, daneben Deutsch, Englisch und Italienisch. Änderungen gelten für alle Gruppen, bei anderen ab dem nächsten Laden der Seite.
- Namen beginnen mit `ui.` (Oberfläche), `srv.` (Servermeldungen) oder `mail.` (E-Mails).
- In der Datenbank (Tabelle `texts`) stehen nur Abweichungen. Ein leeres Feld stellt den Originaltext wieder her.
- Platzhalter wie `{link}` müssen erhalten bleiben, sonst wird nicht gespeichert. HTML wird nur als Text angezeigt.
- Ändert ein Update einen Originaltext, den du angepasst hast, erscheint er im Filter „Original inzwischen geändert“.
- Export und Import als CSV: Vor dem Übernehmen zeigt die App alle Änderungen. Leere Felder bleiben beim Import unverändert. In Excel als „CSV UTF-8“ speichern, sonst gehen Zeichen wie ★ verloren.
- Der Verlauf zeigt die letzten 200 Änderungen mit Name, Zeit, altem und neuem Text.

## Spiele
Die Vorlage „Spiele“ legt eine Gruppe mit Spielen, Getränken, Strafen, Konto pro Person und Kassenbuch an, mit den Kategorien Dart, Gesellschaftsspiele und Kartenspiele. In bestehenden Gruppen ist der Reiter „Spiele“ aus; Admins schalten ihn unter „Gruppe“ mit „Spiele erfassen“ ein.
- Jedes Mitglied trägt Ergebnisse ein. Das Spiel wählt man in einem Feld mit Suche, die Wertung hängt am Spiel (`game_types.kind`): **zwei Seiten** (`side`, Einzel oder Team mit gewonnenen Runden, bei Dart freiwillig 180er und höchstes Finish), **ein Sieger** (`one`) oder **Reihenfolge** (`rank`). Löschen dürfen die eintragende Person und Admins. Unentschieden gibt es bei zwei Seiten außer beim Dart: beide bekommen die halben Punkte (abgerundet), Getränke zahlt niemand.
- **Spiele verwalten** (nur Admins, unter „Mehr“, im Katalog und bei den Spielen): Kategorien und Spiele anlegen, ändern, sortieren und entfernen. Spiele mit Ergebnissen werden beim Entfernen nur ausgeblendet, ihre Wertung lässt sich nicht mehr ändern. Fehlen die fertigen Kategorien, stehen sie dort zum Hinzufügen.
- Beim Update kommen bisherige Spieltypen in die Kategorie „Dart“, Ergebnisse und Buchungen bleiben unverändert. Bei „ein Sieger“ und „Reihenfolge“ steht der Sieger auf Seite a und alle anderen auf Seite b (1:0). Deshalb kann auch eine ältere Version die Datenbank weiter lesen.
- Mehrere Mitspieler: Getränke zahlt der Letzte oder, bei einem Sieger, die angetippte Person, entweder eines für den Sieger oder eine Runde für alle.
- Startgeld und „Verlierer zahlt Getränke“ werden als Einträge gebucht. Pro Gewinner zahlt die Verliererseite ein Getränk. Wird das Spiel gelöscht, verschwinden auch die Buchungen; einzeln lassen sie sich nicht ändern. Gehört das Spiel zu einem abgerechneten Zeitraum, kann es nicht gelöscht werden.
- Tabelle, Bestwerte und direkter Vergleich lassen sich nach Spiel, Kategorie und Zeitraum filtern. Über mehrere Kategorien zusammen zählt die Tabelle nur Siege. Punkte pro Sieg und Startgeld stehen unter „Gruppe“.
- Beim Einschalten in einer bestehenden Gruppe gilt der Katalog als Getränke, wenn jede Person nur selbst einträgt, sonst als Strafen. Die Art lässt sich pro Katalogeintrag ändern.

## Änderungsverlauf
Ein Tipp auf die Version unten auf der Seite zeigt, was sich je Build geändert hat. Die Einträge stehen in `public/changelog.json`, neueste zuerst, auf Deutsch, Englisch und Italienisch.
Bei jeder Änderung: dem bisher obersten Eintrag seine Version geben (z. B. `2026.12.22-2cde86d`, steht in der App oder bei den Images) und darüber einen neuen Eintrag mit leerem `"v": ""` anlegen. Der Eintrag ohne Version zeigt automatisch die laufende Version.

## Tablet-Modus
Für ein Gerät neben der Maschine: Name antippen, Getränk antippen, fertig. Verfügbar in Gruppen, in denen jede Person selbst einträgt, und in Gruppen mit Spielen.
- Gruppen mit Spielen: Das Tablet zeigt je Kategorie die Tabelle des laufenden Jahres und nimmt Ergebnisse aller drei Wertungen auf (Spiel, Mitspieler, Ergebnis, bei Dart 180er), ohne Startgeld und Finish. Im Protokoll steht „Tablet“. Rückgängig geht 2 Minuten lang, danach löschen nur Admins. Getränke erscheinen nur mit dem Schalter „Getränke am Tablet anbieten“.
- Einrichten: Admin öffnet „Gruppe“ → „Tablet hinzufügen“ und scannt den Code mit dem Tablet. Der Link gilt 24 Stunden und für ein Gerät, höchstens 10 Tablets pro Gruppe.
- Das Tablet hat kein Benutzerkonto. Es sieht nur Namen, Getränke und Preise der Gruppe, darf eintragen und den eigenen Eintrag bis zu 2 Minuten lang zurücknehmen. Einträge zählen als eigene Einträge der Person und stehen im Protokoll mit „über Tablet“.
- Guthaben und Schulden sind am Tablet aus und lassen sich pro Gruppe einschalten (nur mit Konto pro Person).
- „Sperren“ beendet den Zugang sofort. Eine PIN gibt es nicht: Wer am Tablet steht, kann für jede Person eintragen.

## Design
Jede Person wählt unter „Name & E-Mail“ zwischen „Standard“, „Modern Lila“ und „Modern Grün“; die Wahl gilt auf allen Geräten. Für die Tablets einer Gruppe wählt ein Admin unter „Gruppe“ → „Tablet“. Hell oder dunkel richtet sich immer nach dem Gerät.
Technisch: `users.design` und `clubs.tablet_design`, in der Oberfläche `data-design` am `<html>`-Element. Alle Stile für „Modern“ beginnen mit `[data-design]`, der eigene Rahmen steht in `modernFrame()`.

### Gäste und Spieler am Tablet
In der App legt jedes Mitglied beim Eintragen eines Spiels mit „+ Gast“ einen Gast an, Admins auch unter „Gruppe“. Mit „Spieler am Tablet verwalten“ (anfangs aus) lassen sich am Tablet Gäste anlegen und Personen ausblenden. Gäste (`memberships.guest`) zahlen weder Einsatz noch Runde und erscheinen nicht bei den Getränken. Ein Gast ohne Spiele wird ganz gelöscht, sonst nur ausgeblendet (`memberships.tablet_hidden`). Meldet sich ein Gast über seinen persönlichen Link an, wird er normales Mitglied.

## Geld klären, Verbindung und Nachtragen
- **48 Stunden:** In Gruppen mit Konto pro Person ändern und löschen Mitglieder eigene Einträge (und Spiele mit Geld) nur 48 Stunden lang, danach nur noch Admins.
- **Ehemalige mit offenem Betrag:** Hat eine entfernte Person noch Guthaben oder Schulden, sehen Admins das in der Übersicht. Sie können einzahlen, auszahlen oder ausbuchen. Ausbuchen gleicht das Konto aus, der Kassenstand bleibt gleich.
- **Auszahlung:** In Gruppen mit Konto pro Person zahlt ein Admin Guthaben im Konto der Person aus (höchstens das vorhandene). Gespeichert wird eine Einzahlung mit negativem Betrag, im Kassenbuch steht sie als Ausgabe.
- **Entfernen oder verlassen:** Ist noch Geld offen oder wartet eine Einzahlung, fragt die App nach. Der Betrag steht danach im Protokoll.
- **Konto pro Person ausschalten** geht nicht mehr, sobald es Einzahlungen gibt. Beim Einschalten bleibt das Geld aus bezahlten Zeiträumen in der Kasse. Gibt es dann noch Bezahlt-Markierungen, sehen Admins weiter das Archiv, um sie zurückzusetzen.
- **Sicherung vor „Gruppe leeren“ und „Gruppe löschen“:** unter `pre-update/`, die letzten 5 je Gruppe, zusammen höchstens 40.
- **Abrechnung rückgängig** geht mit Kassenbuch erst, wenn die Bezahlt-Markierungen zurückgesetzt sind.
- **Zusammenführen** einer angelegten Person mit einem bestehenden Konto wird abgelehnt, wenn beide im selben Spiel vorkommen oder in einem Zeitraum nur eine Seite bezahlt ist.
- **Tablet ohne Verbindung:** Spiele und Getränke bleiben am Tablet gespeichert und werden mit der ursprünglichen Zeit nachgetragen (`client_key` verhindert Doppeltes). Wurde inzwischen abgerechnet, zählen nachgetragene Getränke zum neuen Zeitraum. Es gilt der Preis zum Zeitpunkt des Nachtragens. Seite neu laden geht nur mit Verbindung, die Warteliste bleibt dabei erhalten.
