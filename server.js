'use strict';
const express = require('express');
const Database = require('better-sqlite3');
const nodemailer = require('nodemailer');
const QRCode = require('qrcode');
const crypto = require('crypto');
const path = require('path');

const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const SECURE = BASE_URL.startsWith('https');
const APP_NAME = (process.env.APP_NAME || '').trim().slice(0, 40) || 'Gruppenkasse';
const ALLOWED_DOMAIN = (process.env.ALLOWED_DOMAIN || '').trim().toLowerCase();
// Anmeldung nur mit Einladung (Standard). Betreiber (ADMIN_EMAILS) dürfen sich immer anmelden und legen die erste Gruppee an.
const INVITE_ONLY = (process.env.INVITE_ONLY || 'true').trim().toLowerCase() !== 'false';
const OPERATORS = (process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
const isOperator = (email) => OPERATORS.includes(String(email).toLowerCase());
// Wer neue Gruppen anlegen darf: 'operators' (nur ADMIN_EMAILS) oder 'everyone'
const CLUB_CREATION = (process.env.CLUB_CREATION || (INVITE_ONLY ? 'operators' : 'everyone')).trim().toLowerCase();
const canCreateClub = (u) => CLUB_CREATION === 'everyone' || isOperator(u.email);

// Version kommt aus der Datei im Image; APP_VERSION in der Umgebung nur als Fallback (z. B. lokal)
const APP_VERSION = (() => { try { return require('fs').readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim(); } catch { return ''; } })().slice(0, 40) || (process.env.APP_VERSION || 'dev').slice(0, 40);
// Nur diesen Absendern (z. B. dem Cloudflare-Tunnel) wird die weitergereichte Client-Adresse geglaubt. Leer = allen.
const TRUSTED_PROXY = (process.env.TRUSTED_PROXY || '').split(',').map((s) => s.trim()).filter(Boolean);
// PROXY_HEADER legt fest, in welcher Kopfzeile der eigene Proxy die Client-Adresse mitschickt. Leer = Cloudflare, sonst x-forwarded-for.
const PROXY_HEADER = (process.env.PROXY_HEADER || '').trim().toLowerCase();
// Anmeldelinks: höchstens so viele pro Stunde und Absender-Adresse, und so viele Mails pro Tag insgesamt
const LOGIN_IP_LIMIT = Math.max(1, Number(process.env.LOGIN_IP_LIMIT) || 30);
const MAIL_DAILY_LIMIT = Math.max(1, Number(process.env.MAIL_DAILY_LIMIT) || 150);
// Bestätigungsmails für neue Adressen: pro Person und Tag sowie insgesamt pro Tag, getrennt von den Anmeldemails
const EMAIL_CHANGE_MAILS = 3, EMAIL_CHANGE_MAILS_ALL = 30;
// Wie oft eine Person ihre E-Mail-Adresse ändern darf: höchstens einmal in so vielen Tagen
const EMAIL_CHANGE_DAYS = Math.max(0, Number(process.env.EMAIL_CHANGE_DAYS ?? 10));
// Mailadressen erscheinen in Logs nur gekürzt
const maskMail = (e) => { const [l, d] = String(e).split('@'); return `${(l || '').slice(0, 2)}…@${d || ''}`; };
// Erhöhen, wenn sich die Datenbankstruktur ändert: Vor der Umstellung wird dann automatisch eine Sicherung angelegt.
const SCHEMA_VERSION = 19;

const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data.sqlite');
const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');


// ---------- Sprachen (Deutsch, Englisch, Italienisch) ----------
const LANGS = ['de', 'en', 'it'];
const MSG = {
  de: {
    e_tablet_people: 'Spieler lassen sich an diesem Tablet nicht verwalten.', e_tablet_name: '{name} gibt es schon.', e_tablet_guest: 'Entfernen geht nur bei Gästen ohne Spiele. Andere kannst du ausblenden.', e_tablet_guests: 'Es gibt schon 50 Gäste. Bitte zuerst welche entfernen oder ausblenden.',
    e_tablet: 'Dieses Tablet ist nicht eingerichtet oder wurde gesperrt.', e_tablet_code: 'Der Link ist abgelaufen oder wurde schon benutzt. Bitte in der Gruppe einen neuen erzeugen.', e_tablet_limit: 'Es sind schon 10 Tablets eingerichtet. Bitte zuerst eines sperren.', e_tablet_group: 'Der Tablet-Modus geht nur in Gruppen mit Getränken oder Spielen.', e_tablet_undo: 'Rückgängig geht nur kurz nach dem Eintragen.', e_tablet_fast: 'Zu viele Einträge in kurzer Zeit. Bitte kurz warten.',
    e_game_order: 'Tippe mindestens zwei Personen aus der Gruppe an, den Sieger zuerst.', e_game_payer: 'Wer zahlt die Getränke? Es muss jemand sein, der nicht gewonnen hat.', e_game_kind: 'Bitte eine Wertung wählen.', e_game_kind_used: 'Es gibt schon Ergebnisse, die Wertung lässt sich nicht mehr ändern. Lege dafür ein neues Spiel an.', e_game_group: 'Bitte eine Kategorie wählen.', e_game_name: '„{name}“ gibt es schon.', e_game_many: 'Mehr Spiele oder Kategorien sind nicht möglich.', e_game_used: 'Zu diesem Spiel gibt es Ergebnisse. Du kannst es ausblenden.', e_game_group_full: 'In dieser Kategorie sind noch Spiele. Verschiebe oder lösche sie zuerst.', game_round_m: '{type}: {drink}', e_game_type: 'Bitte einen Spieltyp wählen.', e_game_sides: 'Auf beiden Seiten muss mindestens eine Person aus der Gruppe stehen, niemand auf beiden.', e_game_score: 'Es braucht einen Sieger, mit 0 bis 99 Runden pro Seite.', e_game_extra: '180er oder Finish sind nicht möglich.', e_game_perm: 'Nur wer das Spiel eingetragen hat oder ein Administrator darf es löschen.', e_game_archived: 'Das Spiel gehört zu einem abgerechneten Zeitraum und kann nicht gelöscht werden.', e_game_entry: 'Dieser Eintrag gehört zu einem Spiel. Lösche dafür das Spiel.', e_game_settings: 'Punkte pro Sieg (1 bis 10) und Startgeld prüfen.', game_stake: 'Startgeld {type}', game_round: 'Verloren: {drink}',
    e_operator_only: 'Nur für Betreiber.', e_text_nf: 'Dieser Text ist nicht bekannt.', e_text_ph: '{lang}: Diese Platzhalter müssen genau so vorkommen: {ph}', e_text_noph: '{lang}: In diesem Text sind keine Platzhalter in geschweiften Klammern erlaubt.', e_text_long: '{lang}: Der Text ist zu lang (höchstens {n} Zeichen).', e_text_import: 'Die Datei enthält keine passenden Texte.',
    e_email: 'Bitte eine gültige E-Mail-Adresse eingeben.', e_domain: 'Nur Adressen @{d} sind erlaubt.',
    e_wait_link: 'Bitte warte kurz, bevor du einen neuen Link anforderst.', e_too_many: 'Zu viele Versuche. Bitte warte ein paar Minuten.',
    e_invite_login: 'Der Einladungscode ist ungültig. Bitte entferne ihn oder frage nach einem neuen Link.', e_mail_fail: 'Die E-Mail konnte nicht gesendet werden.',
    e_unauth: 'Nicht angemeldet.', e_json: 'JSON erforderlich.', e_name_empty: 'Name darf nicht leer sein.',
    e_no_create: 'Neue Gruppen legen nur Betreiber an. Tritt mit einem Einladungscode bei.', e_group_name: 'Bitte einen Gruppennamen eingeben.',
    e_invite_join: 'Der Einladungscode ist ungültig.', e_group_nf: 'Gruppe nicht gefunden.', e_admin_only: 'Nur für Administratoren.',
    e_group_name_empty: 'Der Gruppenname darf nicht leer sein.', e_terms_empty: 'Begriffe dürfen nicht leer sein.', e_nothing: 'Nichts zu ändern.',
    e_member_nf: 'Mitglied nicht gefunden.', e_one_admin: 'Es muss mindestens ein Administrator bleiben.', e_name_amount: 'Name und Betrag prüfen.',
    e_nf: 'Nicht gefunden.', e_person_type: 'Person oder Katalogeintrag ungültig.', e_self_only: 'Es darf jede Person nur eigene {items} eintragen.',
    e_qty: 'Die Anzahl muss zwischen 1 und 99 liegen.', e_archived: 'Archivierte Einträge können nicht gelöscht werden.', e_edit_archived: 'Archivierte Einträge können nicht geändert werden.', e_edit_perm: 'Nur die eintragende Person oder ein Administrator darf diesen Eintrag ändern.',
    e_del_perm: 'Nur der Vergebende oder ein Administrator darf löschen.', e_season_nf: 'Zeitraum nicht gefunden.',
    e_server: 'Da ist etwas schiefgelaufen. Bitte versuche es noch einmal.', e_backup_fail: 'Die Sicherung davor hat nicht geklappt, deshalb wurde nichts gelöscht. Bitte den Betreiber informieren.', e_open_balance: '{name} hat noch Guthaben, offene Beträge oder eine wartende Einzahlung. Bitte die App neu laden, dann lässt sich das vor dem Entfernen klären.',
    e_late: 'Alte Einträge (über 48 Stunden) kann nur noch ein Administrator ändern oder löschen.', e_changed: 'Der Betrag hat sich inzwischen geändert. Bitte nochmal ansehen.', e_not_former: 'Das geht nur bei Personen, die nicht mehr in der Gruppe sind.', cash_fixed: 'Differenz ausgebucht', cash_fix_note: 'Kassendifferenz',
    e_game_zero: 'Ein Unentschieden bitte mindestens als 1:1 eintragen.', e_game_tie_round: 'Bei einem Unentschieden zahlt niemand Getränke. Bitte ohne Getränke eintragen.', e_admin_pending: '{name} hat sich noch nicht angemeldet und kann deshalb kein Admin sein.',
    e_payout_max: 'So viel Guthaben ist nicht da. Höchstens das vorhandene Guthaben lässt sich auszahlen.',
    e_account_keep: 'Das Konto pro Person lässt sich nicht mehr ausschalten, weil es schon Einzahlungen gibt. Ohne Konten würden bezahlte Beträge wieder als offen gelten.',
    e_reopen_paid: 'In „{season}“ sind schon Personen als bezahlt markiert, das Geld steht in der Kasse. Setze diese Markierungen zuerst zurück, dann lässt sich die Abrechnung rückgängig machen.',
    e_guest_pay: '{name} ist Gast und zahlt nichts. Mach die Person unter „Gruppe“ zuerst zum Mitglied.',
    e_merge_game: 'Das geht noch nicht: „{name}“ und dein Konto haben im selben Spiel gespielt ({game}). Ist das Spiel falsch eingetragen, kann ein Admin es löschen, solange der Zeitraum nicht abgerechnet ist. Sonst sind es zwei verschiedene Personen.',
    e_merge_season: 'Das geht noch nicht: In „{season}“ ist nur eine der beiden Personen („{name}“ und dein Konto) als bezahlt markiert. Bitte einen Admin, das im Archiv zu klären.',
    e_account_open_paid: 'Im laufenden Zeitraum ist schon jemand als bezahlt markiert. Bitte zuerst abrechnen oder die Markierung im Archiv zurücksetzen.',
    e_account_both: 'In dieser Gruppe gibt es schon Einzahlungen und außerdem als bezahlt markierte Zeiträume. Damit nichts doppelt zählt: Setze zuerst im Archiv die Bezahlt-Markierungen zurück, dann lässt sich das Konto einschalten.',
    e_season_changed: 'Inzwischen wurde schon abgerechnet oder eine Abrechnung rückgängig gemacht. Bitte lade die App neu und sieh nach.',
    e_season_open: 'Als bezahlt markieren geht erst, wenn der Zeitraum abgerechnet ist.',
    e_no_entries: 'Für diese Person gibt es in diesem Zeitraum keine Einträge.', e_no_undo: 'Es gibt keine Abrechnung, die rückgängig gemacht werden kann.', e_reset_confirm: 'Der eingegebene Gruppenname stimmt nicht.', e_claim_invalid: 'Dieser persönliche Link ist ungültig oder wurde schon verwendet.', page_bad_claim: 'Dieser persönliche Link ist ungültig oder wurde schon verwendet. Bitte den Admin um einen neuen Link.',
    print_btn: 'Drucken', print_scan: 'Zum Beitreten mit dem Handy scannen', print_hint: 'Der Ausdruck enthält nur den Gruppennamen, den QR-Code und den Link.',
    e_email_many: 'Heute lassen sich keine weiteren Bestätigungsmails verschicken. Bitte versuche es morgen wieder.', e_email_same: 'Das ist bereits deine E-Mail-Adresse.', e_email_taken: 'Diese E-Mail-Adresse wird bereits von einem anderen Konto verwendet.',
    e_email_interval: 'Die E-Mail-Adresse kann nur alle {days} Tage geändert werden, wieder ab {date}.', e_email_operator: 'Die Adresse eines Betreibers ist in der Einstellung ADMIN_EMAILS festgelegt und kann hier nicht geändert werden.',
    email_mail_subject: '{app}: neue E-Mail-Adresse bestätigen', email_mail_text: 'Hallo,\n\nbitte bestätige deine neue E-Mail-Adresse für {app} mit diesem Link (24 Stunden gültig):\n\n{link}\n\nHast du das nicht angefordert, ignoriere diese Mail einfach.',
    email_old_subject: '{app}: deine E-Mail-Adresse wurde geändert', email_old_text: 'Hallo,\n\ndie E-Mail-Adresse deines Kontos bei {app} wurde gerade auf {masked} geändert. Ab sofort kommen Anmeldelinks an die neue Adresse.\n\nWarst du das nicht, wende dich bitte sofort an einen Admin deiner Gruppe.',
    email_page_title: 'E-Mail-Adresse bestätigen', email_page_btn: 'Neue E-Mail-Adresse bestätigen', email_page_done: 'Deine E-Mail-Adresse wurde geändert auf {email}.', email_page_bad: 'Dieser Bestätigungslink ist ungültig oder abgelaufen.', email_page_open: 'Zur App',
    e_amount: 'Bitte einen Betrag zwischen 0,01 € und 10.000 € eingeben.', e_deposit_done: 'Diese Einzahlung wurde bereits bearbeitet.', e_account_off: 'In dieser Gruppe gibt es keine Konten.',
    og_desc: 'Gemeinsame Kasse für Strafen, Kaffee und Getränke.', og_join: 'Einladung zur Gruppe „{group}“. Zum Beitreten öffnen.', og_claim: 'Persönlicher Link für {name} in „{group}“. Zum Anmelden öffnen.',
    e_cash_off: 'In dieser Gruppe ist das Kassenbuch nicht eingeschaltet.', e_cash_perm: 'Nur Admins und Kassiere dürfen das Kassenbuch bearbeiten.', e_cash_note: 'Bitte angeben, wofür die Ausgabe war.', e_date: 'Bitte ein gültiges Datum angeben, das nicht in der Zukunft liegt.',
    e_bad: 'Ungültige Anfrage.', e_mail_quota: 'Heute wurden schon sehr viele Anmeldelinks verschickt. Bitte versuche es morgen wieder oder wende dich an einen Admin.',
    e_delete_confirm: 'Bitte zur Bestätigung deine E-Mail-Adresse eingeben.', e_delete_admin: 'Du bist einziger Admin in „{group}“. Ernenne dort zuerst eine andere Person zum Admin.', deleted_name: 'Gelöschtes Konto',
    mail_subject: 'Dein Login-Link für {app}', mail_text: 'Hier anmelden (15 Minuten gültig):\n\n{link}\n\nWenn du das nicht warst, ignoriere diese Mail.',
    page_join: 'Du wurdest in diese Gruppe eingeladen.', page_join_note: 'Die Admins dieser Gruppe sehen dann deine E-Mail-Adresse.', page_join_btn: 'Anmelden und beitreten', page_nojoin_btn: 'Nur anmelden, nicht beitreten',
    page_title: 'Anmelden', page_btn: 'Jetzt anmelden', page_bad_link: 'Der Link ist ungültig oder abgelaufen.', page_new_link: 'Neuen Link anfordern',
    page_bad_invite: 'Diese Einladung ist ungültig oder abgelaufen. Bitte frage nach einem neuen Einladungslink.',
  },
  en: {
    e_tablet_people: 'Players can’t be managed on this tablet.', e_tablet_name: '{name} already exists.', e_tablet_guest: 'Only guests without games can be removed. You can hide the others.', e_tablet_guests: 'There are already 50 guests. Please remove or hide some first.',
    e_tablet: 'This tablet is not set up or has been blocked.', e_tablet_code: 'The link has expired or was already used. Please create a new one in the group.', e_tablet_limit: '10 tablets are already set up. Please block one first.', e_tablet_group: 'Tablet mode only works in groups with drinks or games.', e_tablet_undo: 'Undo only works shortly after adding.', e_tablet_fast: 'Too many entries in a short time. Please wait a moment.',
    e_game_order: 'Tap at least two people from the group, winner first.', e_game_payer: 'Who pays for the drinks? It must be someone who did not win.', e_game_kind: 'Please choose a scoring method.', e_game_kind_used: 'There are already results, so the scoring can no longer be changed. Add a new game instead.', e_game_group: 'Please choose a category.', e_game_name: '“{name}” already exists.', e_game_many: 'No more games or categories are possible.', e_game_used: 'This game has results. You can hide it.', e_game_group_full: 'This category still contains games. Move or delete them first.', game_round_m: '{type}: {drink}', e_game_type: 'Please choose a game type.', e_game_sides: 'Each side needs at least one person from the group, and nobody can be on both.', e_game_score: 'There must be a winner, with 0 to 99 rounds per side.', e_game_extra: 'These 180s or this finish are not possible.', e_game_perm: 'Only the person who recorded the game or an administrator can delete it.', e_game_archived: 'The game belongs to a settled period and cannot be deleted.', e_game_entry: 'This entry belongs to a game. Delete the game instead.', e_game_settings: 'Check points per win (1 to 10) and stake.', game_stake: 'Stake {type}', game_round: 'Lost: {drink}',
    e_operator_only: 'Operators only.', e_text_nf: 'This text is not known.', e_text_ph: '{lang}: These placeholders must appear exactly like this: {ph}', e_text_noph: '{lang}: Placeholders in curly brackets are not allowed in this text.', e_text_long: '{lang}: The text is too long ({n} characters at most).', e_text_import: 'The file contains no matching texts.',
    e_email: 'Please enter a valid email address.', e_domain: 'Only @{d} addresses are allowed.',
    e_wait_link: 'Please wait a moment before requesting a new link.', e_too_many: 'Too many attempts. Please wait a few minutes.',
    e_invite_login: 'The invitation code is invalid. Please remove it or ask for a new link.', e_mail_fail: 'The email could not be sent.',
    e_unauth: 'Not signed in.', e_json: 'JSON required.', e_name_empty: 'The name must not be empty.',
    e_no_create: 'Only operators can create new groups. Join with an invitation code.', e_group_name: 'Please enter a group name.',
    e_invite_join: 'The invitation code is invalid.', e_group_nf: 'Group not found.', e_admin_only: 'Administrators only.',
    e_group_name_empty: 'The group name must not be empty.', e_terms_empty: 'Terms must not be empty.', e_nothing: 'Nothing to change.',
    e_member_nf: 'Member not found.', e_one_admin: 'At least one administrator must remain.', e_name_amount: 'Please check the name and amount.',
    e_nf: 'Not found.', e_person_type: 'The person or catalog entry is invalid.', e_self_only: 'Everyone may only enter their own {items}.',
    e_qty: 'The quantity must be between 1 and 99.', e_archived: 'Archived entries cannot be deleted.', e_edit_archived: 'Archived entries cannot be changed.', e_edit_perm: 'Only the person who made the entry or an administrator can change it.',
    e_del_perm: 'Only the person who entered it or an administrator can delete it.', e_season_nf: 'Period not found.',
    e_server: 'Something went wrong. Please try again.', e_backup_fail: 'The backup beforehand failed, so nothing was deleted. Please inform the operator.', e_open_balance: '{name} still has credit, open amounts or a waiting deposit. Please reload the app to settle this before removing.',
    e_late: 'Entries older than 48 hours can only be changed or deleted by an administrator.', e_changed: 'The amount has changed in the meantime. Please take another look.', e_not_former: 'This is only possible for people who are no longer in the group.', cash_fixed: 'Difference written off', cash_fix_note: 'Cash difference',
    e_game_zero: 'Please enter a draw as at least 1:1.', e_game_tie_round: 'Nobody pays for drinks in a draw. Please record it without drinks.', e_admin_pending: '{name} has not signed in yet and therefore cannot be an admin.',
    e_payout_max: 'There isn’t that much credit. At most the existing credit can be paid out.',
    e_account_keep: 'The account per person can no longer be switched off because there are already deposits. Without accounts, paid amounts would count as open again.',
    e_reopen_paid: 'In “{season}” people are already marked as paid and the money is in the cash book. Reset these marks first, then the settlement can be undone.',
    e_guest_pay: '{name} is a guest and pays nothing. Make this person a member under “Group” first.',
    e_merge_game: 'Not possible yet: “{name}” and your account played in the same game ({game}). If the game was entered wrongly, an administrator can delete it as long as the period has not been settled. Otherwise these are two different people.',
    e_merge_season: 'Not possible yet: in “{season}” only one of the two (“{name}” and your account) is marked as paid. Please ask an administrator to sort this out in the archive.',
    e_account_open_paid: 'Someone is already marked as paid in the current period. Please settle first or reset the mark in the archive.',
    e_account_both: 'This group already has deposits and also periods marked as paid. To avoid counting anything twice, first reset the paid marks in the archive, then accounts can be switched on.',
    e_season_changed: 'Meanwhile the period has already been settled or a settlement was undone. Please reload the app and check.',
    e_season_open: 'Marking as paid is only possible once the period has been settled.',
    e_no_entries: 'This person has no entries in this period.', e_no_undo: 'There is no settlement that can be undone.', e_reset_confirm: 'The group name you entered does not match.', e_claim_invalid: 'This personal link is invalid or has already been used.', page_bad_claim: 'This personal link is invalid or has already been used. Please ask the admin for a new link.',
    print_btn: 'Print', print_scan: 'Scan with your phone to join', print_hint: 'The printout contains only the group name, the QR code and the link.',
    e_email_many: 'No more confirmation emails can be sent today. Please try again tomorrow.', e_email_same: 'That is already your email address.', e_email_taken: 'This email address is already used by another account.',
    e_email_interval: 'The email address can only be changed every {days} days, next from {date}.', e_email_operator: 'An operator address is set in ADMIN_EMAILS and cannot be changed here.',
    email_mail_subject: '{app}: confirm your new email address', email_mail_text: 'Hello,\n\nplease confirm your new email address for {app} with this link (valid for 24 hours):\n\n{link}\n\nIf you did not request this, simply ignore this email.',
    email_old_subject: '{app}: your email address was changed', email_old_text: 'Hello,\n\nthe email address of your {app} account was just changed to {masked}. Sign-in links will now go to the new address.\n\nIf this was not you, please contact an admin of your group immediately.',
    email_page_title: 'Confirm email address', email_page_btn: 'Confirm new email address', email_page_done: 'Your email address was changed to {email}.', email_page_bad: 'This confirmation link is invalid or has expired.', email_page_open: 'Open the app',
    e_amount: 'Please enter an amount between €0.01 and €10,000.', e_deposit_done: 'This deposit has already been handled.', e_account_off: 'This group has no accounts.',
    og_desc: 'A shared kitty for fines, coffee and drinks.', og_join: 'Invitation to the group “{group}”. Open to join.', og_claim: 'Personal link for {name} in “{group}”. Open to sign in.',
    e_cash_off: 'The cash book is not enabled in this group.', e_cash_perm: 'Only admins and treasurers may edit the cash book.', e_cash_note: 'Please state what the expense was for.', e_date: 'Please enter a valid date that is not in the future.',
    e_bad: 'Invalid request.', e_mail_quota: 'A great many sign-in links have already been sent today. Please try again tomorrow or contact an admin.',
    e_delete_confirm: 'Please enter your email address to confirm.', e_delete_admin: 'You are the only admin of “{group}”. Make someone else an admin there first.', deleted_name: 'Deleted account',
    mail_subject: 'Your sign-in link for {app}', mail_text: 'Sign in here (valid for 15 minutes):\n\n{link}\n\nIf this was not you, please ignore this email.',
    page_join: 'You have been invited to this group.', page_join_note: 'The admins of this group will then see your email address.', page_join_btn: 'Sign in and join', page_nojoin_btn: 'Only sign in, do not join',
    page_title: 'Sign in', page_btn: 'Sign in now', page_bad_link: 'The link is invalid or has expired.', page_new_link: 'Request a new link',
    page_bad_invite: 'This invitation is invalid or has expired. Please ask for a new invitation link.',
  },
  it: {
    e_tablet_people: 'Su questo tablet non si possono gestire i giocatori.', e_tablet_name: '{name} esiste già.', e_tablet_guest: 'Si possono rimuovere solo gli ospiti senza partite. Gli altri si possono nascondere.', e_tablet_guests: 'Ci sono già 50 ospiti. Rimuovine o nascondine prima alcuni.',
    e_tablet: 'Questo tablet non è configurato o è stato bloccato.', e_tablet_code: 'Il link è scaduto o è già stato usato. Creane uno nuovo nel gruppo.', e_tablet_limit: 'Ci sono già 10 tablet. Bloccane prima uno.', e_tablet_group: 'La modalità tablet funziona solo nei gruppi con bevande o partite.', e_tablet_undo: 'Si può annullare solo subito dopo l’inserimento.', e_tablet_fast: 'Troppe voci in poco tempo. Attendi un momento.',
    e_game_order: 'Tocca almeno due persone del gruppo, prima chi ha vinto.', e_game_payer: 'Chi paga le bevande? Deve essere qualcuno che non ha vinto.', e_game_kind: 'Scegli un tipo di punteggio.', e_game_kind_used: 'Ci sono già risultati, il punteggio non si può più cambiare. Aggiungi un nuovo gioco.', e_game_group: 'Scegli una categoria.', e_game_name: '«{name}» esiste già.', e_game_many: 'Non è possibile aggiungere altri giochi o categorie.', e_game_used: 'Questo gioco ha dei risultati. Puoi nasconderlo.', e_game_group_full: 'Questa categoria contiene ancora giochi. Spostali o eliminali prima.', game_round_m: '{type}: {drink}', e_game_type: 'Scegli un tipo di partita.', e_game_sides: 'Ogni lato deve avere almeno una persona del gruppo e nessuno può stare su entrambi.', e_game_score: 'Serve un vincitore, con 0–99 round per lato.', e_game_extra: 'Questi 180 o questa chiusura non sono possibili.', e_game_perm: 'Solo chi ha inserito la partita o un amministratore può eliminarla.', e_game_archived: 'La partita appartiene a un periodo già chiuso e non può essere eliminata.', e_game_entry: 'Questa voce appartiene a una partita. Elimina la partita.', e_game_settings: 'Controlla i punti per vittoria (da 1 a 10) e la quota.', game_stake: 'Quota {type}', game_round: 'Persa: {drink}',
    e_operator_only: 'Solo per i gestori.', e_text_nf: 'Questo testo non è conosciuto.', e_text_ph: '{lang}: Questi segnaposto devono comparire esattamente così: {ph}', e_text_noph: '{lang}: In questo testo non sono ammessi segnaposto tra parentesi graffe.', e_text_long: '{lang}: Il testo è troppo lungo (al massimo {n} caratteri).', e_text_import: 'Il file non contiene testi corrispondenti.',
    e_email: 'Inserisci un indirizzo e-mail valido.', e_domain: 'Sono consentiti solo indirizzi @{d}.',
    e_wait_link: 'Attendi un momento prima di richiedere un nuovo link.', e_too_many: 'Troppi tentativi. Attendi qualche minuto.',
    e_invite_login: 'Il codice d\u2019invito non è valido. Rimuovilo o chiedi un nuovo link.', e_mail_fail: 'Impossibile inviare l\u2019e-mail.',
    e_unauth: 'Accesso non effettuato.', e_json: 'JSON richiesto.', e_name_empty: 'Il nome non può essere vuoto.',
    e_no_create: 'Solo i gestori possono creare nuovi gruppi. Unisciti con un codice d\u2019invito.', e_group_name: 'Inserisci un nome per il gruppo.',
    e_invite_join: 'Il codice d\u2019invito non è valido.', e_group_nf: 'Gruppo non trovato.', e_admin_only: 'Solo per amministratori.',
    e_group_name_empty: 'Il nome del gruppo non può essere vuoto.', e_terms_empty: 'I termini non possono essere vuoti.', e_nothing: 'Niente da modificare.',
    e_member_nf: 'Membro non trovato.', e_one_admin: 'Deve rimanere almeno un amministratore.', e_name_amount: 'Controlla nome e importo.',
    e_nf: 'Non trovato.', e_person_type: 'Persona o voce del catalogo non valida.', e_self_only: 'Ognuno può registrare solo i propri {items}.',
    e_qty: 'La quantità deve essere compresa tra 1 e 99.', e_archived: 'Le voci archiviate non possono essere eliminate.', e_edit_archived: 'Le voci archiviate non possono essere modificate.', e_edit_perm: 'Solo chi ha inserito la voce o un amministratore può modificarla.',
    e_del_perm: 'Solo chi l\u2019ha inserita o un amministratore può eliminarla.', e_season_nf: 'Periodo non trovato.',
    e_server: 'Qualcosa è andato storto. Riprova.', e_backup_fail: 'Il backup preliminare non è riuscito, quindi non è stato eliminato nulla. Informa il gestore.', e_open_balance: '{name} ha ancora un credito, importi aperti o un versamento in attesa. Ricarica l’app per chiarirlo prima di rimuovere.',
    e_late: 'Le voci più vecchie di 48 ore possono essere modificate o eliminate solo da un amministratore.', e_changed: 'L’importo nel frattempo è cambiato. Ricontrolla.', e_not_former: 'È possibile solo per persone che non fanno più parte del gruppo.', cash_fixed: 'Differenza stornata', cash_fix_note: 'Differenza di cassa',
    e_game_zero: 'Inserisci un pareggio almeno come 1:1.', e_game_tie_round: 'In caso di pareggio nessuno paga le bevande. Registra la partita senza bevande.', e_admin_pending: '{name} non ha ancora effettuato l’accesso e quindi non può essere amministratore.',
    e_payout_max: 'Il credito non basta. Si può pagare al massimo il credito disponibile.',
    e_account_keep: 'Il conto per persona non si può più disattivare perché ci sono già dei versamenti. Senza conti, gli importi pagati risulterebbero di nuovo aperti.',
    e_reopen_paid: 'In «{season}» ci sono già persone segnate come pagate e il denaro è nel libro cassa. Annulla prima questi segni, poi si può annullare la chiusura.',
    e_guest_pay: '{name} è ospite e non paga nulla. Rendi prima la persona membro in «Gruppo».',
    e_merge_game: 'Non è ancora possibile: «{name}» e il tuo account hanno giocato nella stessa partita ({game}). Se la partita è sbagliata, un amministratore può eliminarla finché il periodo non è chiuso. Altrimenti sono due persone diverse.',
    e_merge_season: 'Non è ancora possibile: in «{season}» solo uno dei due («{name}» e il tuo account) è segnato come pagato. Chiedi a un amministratore di chiarirlo nell’archivio.',
    e_account_open_paid: 'Nel periodo in corso qualcuno è già segnato come pagato. Chiudi prima il periodo o annulla il segno nell’archivio.',
    e_account_both: 'Questo gruppo ha già versamenti e anche periodi segnati come pagati. Per non contare nulla due volte, annulla prima i segni di pagamento nell’archivio, poi si possono attivare i conti.',
    e_season_changed: 'Nel frattempo il periodo è già stato chiuso o una chiusura è stata annullata. Ricarica l’app e controlla.',
    e_season_open: 'Si può segnare come pagato solo dopo aver chiuso il periodo.',
    e_no_entries: 'Questa persona non ha voci in questo periodo.', e_no_undo: 'Non esiste alcun conteggio che possa essere annullato.', e_reset_confirm: 'Il nome del gruppo inserito non corrisponde.', e_claim_invalid: 'Questo link personale non è valido o è già stato usato.', page_bad_claim: 'Questo link personale non è valido o è già stato usato. Chiedi all’amministratore un nuovo link.',
    print_btn: 'Stampa', print_scan: 'Scansiona con il telefono per unirti', print_hint: 'La stampa contiene solo il nome del gruppo, il codice QR e il link.',
    e_email_many: 'Per oggi non si possono inviare altre e-mail di conferma. Riprova domani.', e_email_same: 'Questo è già il tuo indirizzo e-mail.', e_email_taken: 'Questo indirizzo e-mail è già usato da un altro account.',
    e_email_interval: 'L’indirizzo e-mail si può cambiare solo ogni {days} giorni, di nuovo dal {date}.', e_email_operator: 'L’indirizzo di un operatore è impostato in ADMIN_EMAILS e non può essere cambiato qui.',
    email_mail_subject: '{app}: conferma il nuovo indirizzo e-mail', email_mail_text: 'Ciao,\n\nconferma il tuo nuovo indirizzo e-mail per {app} con questo link (valido 24 ore):\n\n{link}\n\nSe non l’hai richiesto, ignora questa e-mail.',
    email_old_subject: '{app}: il tuo indirizzo e-mail è stato cambiato', email_old_text: 'Ciao,\n\nl’indirizzo e-mail del tuo account {app} è appena stato cambiato in {masked}. D’ora in poi i link di accesso arriveranno al nuovo indirizzo.\n\nSe non sei stato tu, contatta subito un amministratore del tuo gruppo.',
    email_page_title: 'Conferma indirizzo e-mail', email_page_btn: 'Conferma il nuovo indirizzo e-mail', email_page_done: 'Il tuo indirizzo e-mail è stato cambiato in {email}.', email_page_bad: 'Questo link di conferma non è valido o è scaduto.', email_page_open: 'Apri l’app',
    e_amount: 'Inserisci un importo tra 0,01 € e 10.000 €.', e_deposit_done: 'Questo versamento è già stato gestito.', e_account_off: 'Questo gruppo non ha conti.',
    og_desc: 'Cassa comune per multe, caffè e bevande.', og_join: 'Invito al gruppo «{group}». Apri per unirti.', og_claim: 'Link personale per {name} in «{group}». Apri per accedere.',
    e_cash_off: 'In questo gruppo il libro cassa non è attivo.', e_cash_perm: 'Solo amministratori e cassieri possono modificare il libro cassa.', e_cash_note: 'Indica per cosa è stata la spesa.', e_date: 'Inserisci una data valida, non futura.',
    e_bad: 'Richiesta non valida.', e_mail_quota: 'Oggi sono già stati inviati moltissimi link di accesso. Riprova domani o contatta un amministratore.',
    e_delete_confirm: 'Per confermare inserisci il tuo indirizzo e-mail.', e_delete_admin: 'Sei l’unico amministratore di «{group}». Nomina prima un altro amministratore.', deleted_name: 'Account eliminato',
    mail_subject: 'Il tuo link di accesso per {app}', mail_text: 'Accedi qui (valido per 15 minuti):\n\n{link}\n\nSe non sei stato tu, ignora questa e-mail.',
    page_join: 'Hai ricevuto un invito a questo gruppo.', page_join_note: 'Gli amministratori di questo gruppo vedranno poi il tuo indirizzo e-mail.', page_join_btn: 'Accedi e unisciti', page_nojoin_btn: 'Accedi soltanto, senza unirti',
    page_title: 'Accedi', page_btn: 'Accedi ora', page_bad_link: 'Il link non è valido o è scaduto.', page_new_link: 'Richiedi un nuovo link',
    page_bad_invite: 'Questo invito non è valido o è scaduto. Chiedi un nuovo link d\u2019invito.',
  },
};
// Sprache einer Anfrage: ?lang / Formularfeld lang / Header X-Lang / Accept-Language, sonst Deutsch
const langOf = (req) => {
  const q = (req.query && req.query.lang) || (req.body && req.body.lang) || req.headers['x-lang'];
  if (LANGS.includes(q)) return q;
  const al = String(req.headers['accept-language'] || '').slice(0, 2).toLowerCase();
  return LANGS.includes(al) ? al : 'de';
};
// Angepasste Texte aus der Datenbank (siehe „Texte pflegen“): { de: { 'srv.e_nf': '…' }, … }, ohne Eintrag gilt der Text im Code
let TEXT_OVR = { de: {}, en: {}, it: {} };
const msgName = (key) => (/^(mail_|email_mail_|email_old_)/.test(key) ? 'mail.' : 'srv.') + key;
const M = (req, key, p = {}) => String(TEXT_OVR[langOf(req)][msgName(key)] ?? (MSG[langOf(req)] || MSG.de)[key] ?? MSG.de[key] ?? key).replace(/\{(\w+)\}/g, (m, k) => (p[k] ?? m));

const hasTable = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const iso = () => new Date().toISOString();
// Jahreswechsel nach österreichischer Zeit; der Container selbst läuft in UTC
const TZ = 'Europe/Vienna';
const thisYear = () => Number(new Intl.DateTimeFormat('en', { timeZone: TZ, year: 'numeric' }).format(new Date()));
const yearStart = () => {
  const utc = Date.UTC(thisYear(), 0, 1);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(utc).map((x) => [x.type, Number(x.value)]));
  return new Date(utc - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - utc)).toISOString();
};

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

// Eine Datenbank aus der Ein-Gruppen-Version wird beim Start in eine erste Gruppe überführt.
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
    .run(clubId, name || `Strafenjahr ${thisYear()}`, first).lastInsertRowid;
  db.prepare('UPDATE penalties SET season_id = ? WHERE club_id = ? AND season_id IS NULL').run(sid, clubId);
}

if (legacy) {
  db.transaction(() => {
    const clubId = db.prepare('INSERT INTO clubs (name, invite_code, created_at) VALUES (?, ?, ?)')
      .run(process.env.LEGACY_CLUB_NAME || 'Meine Gruppe', newCode(), iso()).lastInsertRowid;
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
// Personen, die ein Admin eingetragen hat und die sich noch nicht angemeldet haben (pending), mit persönlichem Anmeldelink (claim_code)
addCol('users', 'pending', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'claim_code', 'TEXT');
// Anzeigename pro Gruppe (vom Admin gesetzt); ohne Eintrag gilt der Name des Kontos
addCol('memberships', 'display_name', 'TEXT');
// Art für den Ein-Tipp-Knopf (+1), pro Person und Gruppe
addCol('memberships', 'quick_type_id', 'INTEGER');
// Standard-Art der Gruppe für den Ein-Tipp-Knopf (Admin legt sie im Katalog fest)
addCol('clubs', 'default_type_id', 'INTEGER');
// Angemeldete Geräte: Zeitpunkt der Anmeldung, letzte Nutzung und Gerätebeschreibung
addCol('sessions', 'created_at', 'INTEGER');
addCol('sessions', 'last_seen', 'INTEGER');
addCol('sessions', 'device', 'TEXT');
addCol('sessions', 'mode', 'TEXT'); // 'app' (installiert geöffnet) oder 'browser', Stand der letzten Nutzung
// E-Mail-Adresse ändern: Zeitpunkt der letzten Änderung (Sperrfrist) und offene Bestätigungen an die neue Adresse
addCol('users', 'email_changed_at', 'INTEGER');
// Selbst zuordnen: Wer über den allgemeinen Einladungslink neu beitritt, darf sich einmal einer vom Admin angelegten,
// noch nicht angemeldeten Person der Gruppe zuordnen (claim_open). claimed_from merkt sich, dass das geschehen ist.
addCol('clubs', 'self_claim', 'INTEGER NOT NULL DEFAULT 1');
addCol('memberships', 'claim_open', 'INTEGER NOT NULL DEFAULT 0');
addCol('memberships', 'claimed_from', 'TEXT');
// Konto pro Person (account_mode = 1): statt Abrechnungszeiträumen hat jede Person einen Kontostand
// = bestätigte Einzahlungen minus offene Einträge (Einträge aus Zeiträumen, die als bezahlt markiert sind, zählen nicht).
const hadAccountMode = cols('clubs').includes('account_mode');
addCol('clubs', 'account_mode', 'INTEGER NOT NULL DEFAULT 0');
// Übernahme aus einer Zwischenfassung (billing_mode = 'account'): diese Gruppen bleiben im Konto-Modus
if (!hadAccountMode && cols('clubs').includes('billing_mode')) db.exec("UPDATE clubs SET account_mode = 1 WHERE billing_mode = 'account'");
db.exec(`CREATE TABLE IF NOT EXISTS deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',      -- pending | confirmed | rejected
  created_by INTEGER, created_at TEXT NOT NULL,
  decided_by INTEGER, decided_at TEXT)`);
db.exec('CREATE INDEX IF NOT EXISTS deposits_club_user ON deposits (club_id, user_id)');
// Falls die Tabelle aus der Zwischenfassung stammt, fehlt decided_by (dort: decided_by_name); stornierte Einzahlungen zählen nicht
addCol('deposits', 'decided_by', 'INTEGER');
// Kassenbuch (pro Gruppe zuschaltbar): Kassenstand = Anfangsbestand + Einnahmen seit Start - Ausgaben.
// Einnahmen kommen automatisch (bestätigte Einzahlungen bzw. als bezahlt markierte Zeiträume), Ausgaben,
// Anfangsbestand und Kassensturz erfassen Admins oder Kassiere (Rolle pro Gruppe).
addCol('clubs', 'cashbook', 'INTEGER NOT NULL DEFAULT 0');
addCol('clubs', 'cashbook_since', 'TEXT');
addCol('memberships', 'is_treasurer', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE TABLE IF NOT EXISTS cash_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                 -- expense | opening | count
  amount_cents INTEGER NOT NULL,      -- Ausgabe/Anfangsbestand: Betrag; Kassensturz: gezähltes Bargeld
  expected_cents INTEGER,             -- Kassensturz: Soll-Bestand zum Zeitpunkt der Zählung
  note TEXT, entry_date TEXT NOT NULL,
  created_by INTEGER, created_at TEXT NOT NULL)`);
db.exec('CREATE INDEX IF NOT EXISTS cash_entries_club ON cash_entries (club_id)');
db.exec(`CREATE TABLE IF NOT EXISTS email_changes (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  new_email TEXT NOT NULL, expires_at INTEGER NOT NULL)`);
addCol('email_changes', 'sid_hash', 'TEXT'); // Gerät, das die Änderung angefordert hat: es bleibt danach angemeldet
// Kennungen aus der App: kam die Antwort auf eine Buchung nicht an, bekommt der zweite Versuch dieselbe Antwort statt einer zweiten Buchung
db.exec(`CREATE TABLE IF NOT EXISTS request_keys (
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, key TEXT NOT NULL,
  path TEXT NOT NULL, answer TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (club_id, user_id, key))`);
addCol('login_tokens', 'claim_code', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_claim_code ON users(claim_code)');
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
// Spiele (Darten): pro Gruppe einschaltbar. Buchungen eines Spiels (Startgeld, Getränke) stehen in penalties mit game_id.
addCol('clubs', 'games', 'INTEGER NOT NULL DEFAULT 0');
addCol('clubs', 'win_points', 'INTEGER NOT NULL DEFAULT 2');
addCol('clubs', 'stake_cents', 'INTEGER NOT NULL DEFAULT 50');
addCol('penalty_types', 'kind', 'TEXT'); // 'drink' | 'fine', nur für Gruppen mit Spielen
addCol('penalties', 'game_id', 'INTEGER');
db.exec(`
CREATE TABLE IF NOT EXISTS game_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  name TEXT NOT NULL, x01 INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  type_id INTEGER, type_name TEXT NOT NULL,
  score_a INTEGER NOT NULL, score_b INTEGER NOT NULL,
  stake_cents INTEGER NOT NULL DEFAULT 0, round_name TEXT,
  created_by INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS game_players (
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  club_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  side TEXT NOT NULL, n180 INTEGER NOT NULL DEFAULT 0, finish INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (game_id, user_id));
CREATE INDEX IF NOT EXISTS games_club ON games (club_id, id);
CREATE INDEX IF NOT EXISTS game_players_club ON game_players (club_id);
CREATE INDEX IF NOT EXISTS penalties_game ON penalties (game_id) WHERE game_id IS NOT NULL;
`);
// Tablets: ein Gerät neben der Maschine, das nur eintragen darf. Link und Gerätekennung liegen nur als Prüfsumme in der Datenbank.
addCol('clubs', 'tablet_balance', 'INTEGER NOT NULL DEFAULT 0');
addCol('penalties', 'tablet_id', 'INTEGER');
db.exec(`
CREATE TABLE IF NOT EXISTS tablets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  code_hash TEXT, code_expires INTEGER,
  token_hash TEXT, device TEXT,
  created_at TEXT NOT NULL, last_seen INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS tablets_token ON tablets (token_hash) WHERE token_hash IS NOT NULL;
`);
// Gruppen mit Spielen: am Tablet Spiele, Getränke nur mit Schalter. Wer dort schon ein Tablet für Getränke nutzt, behält sie.
if (!db.prepare('PRAGMA table_info(clubs)').all().some((c) => c.name === 'tablet_drinks')) {
  addCol('clubs', 'tablet_drinks', 'INTEGER NOT NULL DEFAULT 0');
  db.prepare('UPDATE clubs SET tablet_drinks = 1 WHERE games = 1 AND id IN (SELECT club_id FROM tablets WHERE token_hash IS NOT NULL)').run();
}
addCol('games', 'tablet_id', 'INTEGER');
// Design: '' = Standard; pro Person für die App, pro Gruppe für die Tablets
const DESIGNS = ['', 'violet', 'green'];
addCol('users', 'design', "TEXT NOT NULL DEFAULT ''");
addCol('clubs', 'tablet_design', "TEXT NOT NULL DEFAULT ''");
// Spieler am Tablet verwalten: Gäste zahlen nichts, ausgeblendete Personen fehlen nur in der Auswahl am Tablet
addCol('clubs', 'tablet_people', 'INTEGER NOT NULL DEFAULT 0');
addCol('memberships', 'guest', 'INTEGER NOT NULL DEFAULT 0');
addCol('memberships', 'tablet_hidden', 'INTEGER NOT NULL DEFAULT 0');
// Kasse nach dem Umschalten auf Konten: früher bezahlte Zeiträume zählen weiter mit (nur Gruppen, die ab dieser Version umschalten)
addCol('clubs', 'cash_both', 'INTEGER NOT NULL DEFAULT 0');
// Kennung vom Tablet: wird ein Eintrag nach einem Verbindungsabbruch nochmal geschickt, entsteht kein zweiter
for (const x of ['games', 'penalties']) {
  addCol(x, 'client_key', 'TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${x}_client_key ON ${x} (tablet_id, client_key) WHERE client_key IS NOT NULL`);
}
// Kategorien (Dart, Gesellschaftsspiele …) und Wertung eines Spiels:
//   side = zwei Seiten mit gewonnenen Runden, one = ein Sieger, rank = Reihenfolge (1., 2., 3. …)
// Bei one und rank steht der Sieger auf Seite a und alle anderen auf Seite b, Ergebnis 1:0. So stimmen Siege und Tabelle
// überall gleich, auch wenn man auf eine ältere Version zurückgeht.
db.exec(`CREATE TABLE IF NOT EXISTS game_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'games', pos INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS game_groups_club ON game_groups (club_id);`);
addCol('game_types', 'group_id', 'INTEGER');
addCol('game_types', 'kind', "TEXT NOT NULL DEFAULT 'side'");
addCol('game_types', 'pos', 'INTEGER NOT NULL DEFAULT 0');
addCol('games', 'kind', "TEXT NOT NULL DEFAULT 'side'");
addCol('games', 'payer_id', 'INTEGER'); // wer bei one und rank die Getränke zahlt
addCol('game_players', 'place', 'INTEGER NOT NULL DEFAULT 0'); // nur bei rank
const GAME_KINDS = ['side', 'one', 'rank'], GAME_ICONS = ['target', 'die', 'cards', 'ball', 'games'];
const GAME_KITS = {
  dart: { icon: 'target', de: ['Dart'], en: ['Darts'], it: ['Freccette'], types: { all: [['501', 'side', 1], ['301', 'side', 1], ['Cricket', 'side']] } },
  board: { icon: 'die', de: ['Gesellschaftsspiele'], en: ['Board games'], it: ['Giochi di società'], types: {
    de: [['Uno', 'one'], ['Skip-Bo', 'one'], ['Mensch ärgere dich nicht', 'rank'], ['Kniffel', 'rank']],
    en: [['Uno', 'one'], ['Skip-Bo', 'one'], ['Ludo', 'rank'], ['Yahtzee', 'rank']],
    it: [['Uno', 'one'], ['Skip-Bo', 'one'], ['Non t’arrabbiare', 'rank'], ['Yahtzee', 'rank']] } },
  cards: { icon: 'cards', de: ['Kartenspiele'], en: ['Card games'], it: ['Giochi di carte'], types: {
    de: [['Schnapsen', 'side'], ['Watten', 'side'], ['Rummy', 'one']],
    en: [['Rummy', 'one'], ['Bridge', 'side'], ['Hearts', 'rank']],
    it: [['Briscola', 'side'], ['Scopa', 'side'], ['Ramino', 'one']] } },
};
const nextPos = (table, cid) => db.prepare(`SELECT COALESCE(MAX(pos), 0) + 1 n FROM ${table} WHERE club_id = ?`).get(cid).n;
const addGroup = (cid, name, icon) => Number(db.prepare('INSERT INTO game_groups (club_id, name, icon, pos) VALUES (?, ?, ?, ?)').run(cid, name, icon, nextPos('game_groups', cid)).lastInsertRowid);
const addGameType = (cid, gid, name, kind, x01) => Number(db.prepare('INSERT INTO game_types (club_id, name, x01, kind, group_id, pos) VALUES (?, ?, ?, ?, ?, ?)').run(cid, name, x01 ? 1 : 0, kind, gid, nextPos('game_types', cid)).lastInsertRowid);
const lc = (x) => String(x).toLowerCase();
const typeNamed = (cid, name, not = 0) => db.prepare('SELECT id, name FROM game_types WHERE club_id = ?').all(cid).find((x) => x.id !== not && lc(x.name) === lc(name));
const groupNamed = (cid, name, not = 0) => db.prepare('SELECT id, name FROM game_groups WHERE club_id = ?').all(cid).find((x) => x.id !== not && lc(x.name) === lc(name));
// Fertige Kategorie mit Spielen; was es schon gibt, bleibt, wie es ist
const kitNew = (cid, kit, lang) => { const k = GAME_KITS[kit]; return (k.types.all || k.types[lang] || k.types.de).filter(([n]) => !typeNamed(cid, n)); };
function addGameKit(cid, kit, lang) {
  const k = GAME_KITS[kit], name = (k[lang] || k.de)[0], fresh = kitNew(cid, kit, lang), g = groupNamed(cid, name), gid = g ? g.id : addGroup(cid, name, k.icon);
  for (const [n, kind, x] of fresh) addGameType(cid, gid, n, kind, x);
  return name;
}
const defaultGameTypes = (cid, lang) => {
  if (db.prepare('SELECT 1 FROM game_types WHERE club_id = ?').get(cid)) return;
  for (const kit of ['dart', 'board', 'cards']) addGameKit(cid, kit, lang);
};
// Spieltypen ohne Kategorie (aus älteren Versionen) gehören zu Dart. Läuft bei jedem Start, auch nach einem Rückweg.
db.transaction(() => {
  for (const { club_id: cid } of db.prepare('SELECT DISTINCT club_id FROM game_types WHERE group_id IS NULL').all()) {
    const g = db.prepare("SELECT id FROM game_groups WHERE club_id = ? AND icon = 'target' ORDER BY pos, id").get(cid) || groupNamed(cid, 'Dart'), gid = g ? g.id : addGroup(cid, 'Dart', 'target');
    db.prepare('UPDATE game_types SET group_id = ?, pos = id WHERE club_id = ? AND group_id IS NULL').run(gid, cid);
  }
})();
// Einträge einer Person gehen auf ein anderes Konto über: auch ihre Spiele
// Frühere Namen einer Person, damit beim Löschen des Kontos auch sie aus dem Protokoll verschwinden. club_id 0 = Kontoname
db.exec('CREATE TABLE IF NOT EXISTS old_names (user_id INTEGER NOT NULL, club_id INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, PRIMARY KEY (user_id, club_id, name))');
// Vor dem Umbenennen, Verlassen und Zusammenführen aufrufen; to: Konto, zu dem die Person ab jetzt gehört
const rememberNames = (uid, to = uid) => {
  db.prepare('INSERT OR IGNORE INTO old_names SELECT ?, 0, name FROM users WHERE id = ?').run(to, uid);
  db.prepare('INSERT OR IGNORE INTO old_names SELECT ?, m.club_id, COALESCE(m.display_name, u.name) FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.user_id = ?').run(to, uid);
  if (to !== uid) { db.prepare('INSERT OR IGNORE INTO old_names SELECT ?, club_id, name FROM old_names WHERE user_id = ?').run(to, uid); db.prepare('DELETE FROM old_names WHERE user_id = ?').run(uid); }
};
const moveGames = (from, to) => {
  rememberNames(from, to);
  db.prepare('UPDATE games SET created_by = ? WHERE created_by = ?').run(to, from);
  db.prepare('UPDATE games SET payer_id = ? WHERE payer_id = ?').run(to, from);
  db.prepare('UPDATE OR IGNORE game_players SET user_id = ? WHERE user_id = ?').run(to, from);
  db.prepare('DELETE FROM game_players WHERE user_id = ?').run(from);
};
// Darf eine angelegte Person mit einem Konto zusammengeführt werden? Liefert { key, … } mit dem Hindernis oder null.
// Sonst fehlte einem gemeinsamen Spiel danach eine Seite, oder offene Beträge gälten als bezahlt.
function mergeConflict(from, to) {
  const name = (db.prepare('SELECT name FROM users WHERE id = ?').get(from) || {}).name || '';
  const g = db.prepare('SELECT g.* FROM game_players a JOIN game_players b ON b.game_id = a.game_id AND b.user_id = ? JOIN games g ON g.id = a.game_id WHERE a.user_id = ? ORDER BY g.id LIMIT 1').get(to, from);
  if (g) return { key: 'e_merge_game', name, game: `${g.type_name}${g.kind === 'side' ? ` ${g.score_a}:${g.score_b}` : ''}, ${new Date(g.created_at).toLocaleDateString('de-AT', { timeZone: TZ })}` };
  const s = db.prepare(`SELECT s.name, (SELECT COUNT(*) FROM penalties p WHERE p.season_id = s.id AND p.receiver_id = @from) pf, (SELECT COUNT(*) FROM penalties p WHERE p.season_id = s.id AND p.receiver_id = @to) pt,
      (SELECT COUNT(*) FROM season_payments x WHERE x.season_id = s.id AND x.user_id = @from) bf, (SELECT COUNT(*) FROM season_payments x WHERE x.season_id = s.id AND x.user_id = @to) bt
    FROM seasons s WHERE s.id IN (SELECT season_id FROM penalties WHERE receiver_id = @from UNION SELECT season_id FROM season_payments WHERE user_id = @from) ORDER BY s.id`)
    .all({ from, to }).find((x) => (x.pf || x.bf) && (x.pt || x.bt) && !!x.bf !== !!x.bt);
  return s ? { key: 'e_merge_season', name, season: s.name } : null;
}
// Texte pflegen: nur Abweichungen vom Text im Code. *_base = Text im Code zum Zeitpunkt der Änderung.
db.exec(`
CREATE TABLE IF NOT EXISTS texts (
  name TEXT PRIMARY KEY,
  de TEXT, en TEXT, it TEXT,
  de_base TEXT, en_base TEXT, it_base TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS text_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL, actor_name TEXT NOT NULL,
  name TEXT NOT NULL, lang TEXT NOT NULL,
  old_text TEXT NOT NULL, new_text TEXT NOT NULL
);
`);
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

// Startwerte für neue Gruppen. Begriffe und Katalog lassen sich später ändern.
const PRESETS = {
  strafe: {
    de: { item: 'Strafe', items: 'Strafen', period: 'Strafenjahr', season: 'Strafenjahr', types: [['Feitel vergessen', 80], ['Verloren', 500]] },
    en: { item: 'Fine', items: 'Fines', period: 'Fine year', season: 'Fine year', types: [['Forgot pocketknife', 80], ['Lost', 500]] },
    it: { item: 'Multa', items: 'Multe', period: 'Anno delle multe', season: 'Anno delle multe', types: [['Coltellino dimenticato', 80], ['Perso', 500]] },
  },
  dart: {
    accountMode: 1, games: 1,
    de: { item: 'Eintrag', items: 'Einträge', period: 'Saison', season: 'Saison', types: [['Bier 0,3 l', 250, 'drink'], ['Bier 0,5 l', 380, 'drink'], ['Mineralwasser', 180, 'drink'], ['Bouncer', 20, 'fine'], ['Unter 26 geworfen', 50, 'fine']] },
    en: { item: 'Entry', items: 'Entries', period: 'Season', season: 'Season', types: [['Beer 0.3 l', 250, 'drink'], ['Beer 0.5 l', 380, 'drink'], ['Mineral water', 180, 'drink'], ['Bouncer', 20, 'fine'], ['Scored under 26', 50, 'fine']] },
    it: { item: 'Voce', items: 'Voci', period: 'Stagione', season: 'Stagione', types: [['Birra 0,3 l', 250, 'drink'], ['Birra 0,5 l', 380, 'drink'], ['Acqua minerale', 180, 'drink'], ['Bouncer', 20, 'fine'], ['Meno di 26 punti', 50, 'fine']] },
  },
  kaffee: {
    selfOnly: 1, accountMode: 1,
    de: { item: 'Getränk', items: 'Getränke', period: 'Abrechnungszeitraum', season: 'Kaffeekasse', types: [['Kaffee', 50], ['Espresso', 50], ['Cappuccino', 80], ['Milchkaffee', 80]] },
    en: { item: 'Drink', items: 'Drinks', period: 'Billing period', season: 'Coffee fund', types: [['Coffee', 50], ['Espresso', 50], ['Cappuccino', 80], ['Latte', 80]] },
    it: { item: 'Bevanda', items: 'Bevande', period: 'Periodo di conteggio', season: 'Cassa del caffè', types: [['Caffè', 50], ['Espresso', 50], ['Cappuccino', 80], ['Caffelatte', 80]] },
  },
};

function createClub(name, userId, presetKey, lang) {
  const set = PRESETS[presetKey] || PRESETS.strafe;
  const pr = { ...(set[lang] || set.de), selfOnly: set.selfOnly || 0, accountMode: set.accountMode || 0 };
  return db.transaction(() => {
    const id = db.prepare('INSERT INTO clubs (name, invite_code, created_at, term_item, term_items, term_period, self_only, account_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(name, newCode(), iso(), pr.item, pr.items, pr.period, pr.selfOnly || 0, pr.accountMode).lastInsertRowid;
    db.prepare('INSERT INTO memberships (club_id, user_id, is_admin, joined_at) VALUES (?, ?, 1, ?)').run(id, userId, iso());
    const ins = db.prepare('INSERT INTO penalty_types (club_id, name, amount_cents, kind) VALUES (?, ?, ?, ?)');
    for (const [n, c, kind] of pr.types) ins.run(id, n, c, kind || null);
    if (set.games) { db.prepare('UPDATE clubs SET games = 1, cashbook = 1, cashbook_since = ? WHERE id = ?').run(iso(), id); defaultGameTypes(Number(id), lang); }
    ensureOpenSeason(id, `${pr.season} ${thisYear()}`);
    return Number(id);
  })();
}

const mailer = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      // Mit Zugangsdaten nur verschlüsselt senden. Kann der Mailserver das nicht (eigenes Netz), hilft SMTP_TLS=off
      requireTLS: !!process.env.SMTP_USER && process.env.SMTP_TLS !== 'off',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
  : null;
// Beim Start die Verbindung zum Mailserver prüfen und das Ergebnis ins Log schreiben (hilft bei „es kommt keine Mail“)
if (mailer) {
  mailer.verify()
    .then(() => console.log(`[Mail] Verbindung zu ${process.env.SMTP_HOST}:${process.env.SMTP_PORT || 587} OK, Absender ${process.env.MAIL_FROM || process.env.SMTP_USER || '(fehlt)'}`))
    .catch((e) => console.error(`[Mail] Verbindung zu ${process.env.SMTP_HOST}:${process.env.SMTP_PORT || 587} fehlgeschlagen: ${e.message}`));
} else {
  console.warn('[Mail] SMTP_HOST ist leer: es werden keine Mails verschickt, Anmeldelinks stehen nur im Log ([DEV]).');
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rnd = () => crypto.randomBytes(32).toString('base64url');
const now = () => Date.now();
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (v, n) => String(v || '').trim().slice(0, n);

const app = express();
app.disable('x-powered-by');
// Kleine Anfragen überall; nur „Texte pflegen“ darf größere senden (Import) und liest sie erst nach der Rechteprüfung
const smallJson = express.json({ limit: '10kb' });
app.use((req, res, next) => (req.path.startsWith('/api/texts') ? next() : smallJson(req, res, next)));
app.use(express.urlencoded({ extended: false, limit: '10kb' }));
// Objekte, die sich nicht in Text umwandeln lassen ({"toString":1}), gleich ablehnen: kein echter Aufruf enthält so etwas
const badKeys = (v, depth = 0) => !!v && typeof v === 'object' && (depth > 20 || Object.keys(v).some((k) => k === 'toString' || k === 'valueOf' || k === '__proto__' || badKeys(v[k], depth + 1)));
app.use((req, res, next) => (badKeys(req.body) || badKeys(req.query) ? res.status(400).json({ error: M(req, 'e_bad') }) : next()));
// Express 4 fängt Fehler in async-Funktionen nicht ab, sie würden den ganzen Server beenden
const wrap = (fn) => (req, res, next) => { Promise.resolve().then(() => fn(req, res, next)).catch(next); };
process.on('unhandledRejection', (e) => console.error('[Fehler] Nicht abgefangen:', (e && e.stack) || e));
// Content-Security-Policy: nur eigene Skripte; das eingebettete Skript der Oberfläche ist per Prüfsumme freigegeben
const INLINE_SCRIPT_HASHES = (() => {
  try {
    const html = require('fs').readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
    return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
  } catch { return []; }
})();
const CSP = [
  "default-src 'self'", `script-src 'self' ${INLINE_SCRIPT_HASHES.join(' ')}`.trim(), "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:", "connect-src 'self'", "manifest-src 'self'", "worker-src 'self'",
  "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
].join('; ');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': CSP, 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    ...(SECURE ? { 'Strict-Transport-Security': 'max-age=15552000' } : {}),
  });
  next();
});

app.get('/api/config', (req, res) => res.json({ appName: APP_NAME, inviteOnly: INVITE_ONLY, version: APP_VERSION, texts: uiTexts(), paths: true }));

// ---------- Anmeldung ----------
const lastMail = new Map();
const joinFails = new Map();
const inviteFails = new Map();
const loginIps = new Map();
const mailDay = { day: '', n: 0, warned: false };
const changeDay = { day: '', n: 0, by: new Map() };
// Zähler gegen zu viele Versuche regelmäßig aufräumen, damit der Speicher nicht wächst
setInterval(() => {
  const t = now();
  for (const [k, v] of lastMail) if (t - v > 60 * 1000) lastMail.delete(k);
  for (const m of [inviteFails, loginIps, joinFails]) for (const [k, v] of m) if (t - v.t > 60 * 60 * 1000) m.delete(k);
}, 10 * 60 * 1000).unref();
// Absender einer Anfrage. Die Angaben von Cloudflare/Proxy (cf-connecting-ip, x-forwarded-for) gelten nur,
// wenn die Anfrage von TRUSTED_PROXY kommt; sonst ließen sie sich bei direktem Zugriff im Heimnetz fälschen.
const peerAddr = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
let proxyHint = false;
const clientIp = (req) => {
  const peer = peerAddr(req);
  const cf = PROXY_HEADER && PROXY_HEADER !== 'cf-connecting-ip' ? '' : String(req.headers['cf-connecting-ip'] || '').trim();
  const other = PROXY_HEADER === 'cf-connecting-ip' ? '' : String(req.headers[PROXY_HEADER || 'x-forwarded-for'] || '');
  const list = other.split(',').map((x) => x.trim().replace(/^::ffff:/, '')).filter(Boolean);
  // Von hinten gelesen: vorne kann der Besucher selbst etwas eintragen, der eigene Proxy hängt hinten an
  if (TRUSTED_PROXY.length) return (TRUSTED_PROXY.includes(peer) && (cf || list.findLast((x) => !TRUSTED_PROXY.includes(x)))) || peer;
  const fwd = cf || list[0];
  if (fwd && !proxyHint) {
    proxyHint = true;
    console.log(`[Hinweis] Weitergeleitete Anfragen kommen von ${peer}. Zum Absichern TRUSTED_PROXY=${peer} in die .env eintragen.`);
  }
  return fwd || peer;
};

// Name der Person und Gruppe zu einem persönlichen Link (für die Anmeldeseite)
app.get('/api/claim/:code', (req, res) => {
  const ip = clientIp(req);
  const f = inviteFails.get(ip) || { n: 0, t: now() };
  if (now() - f.t > 10 * 60 * 1000) { f.n = 0; f.t = now(); }
  if (f.n >= 10) return res.status(429).json({ error: M(req, 'e_too_many') });
  const r = db.prepare(`SELECT COALESCE(m.display_name, u.name) AS name, c.name AS club FROM users u JOIN memberships m ON m.user_id = u.id JOIN clubs c ON c.id = m.club_id
    WHERE u.claim_code = ? AND u.pending = 1 ORDER BY m.joined_at LIMIT 1`).get(clean(req.params.code, 200));
  if (!r) { f.n++; inviteFails.set(ip, f); return res.status(404).json({ error: M(req, 'e_claim_invalid') }); }
  res.json({ name: r.name, group: r.club });
});

// Gruppenname zu einem allgemeinen Einladungscode (für die Anmeldeseite); steht auch in der Vorschau des Links
app.get('/api/invite/:code', (req, res) => {
  const ip = clientIp(req);
  const f = inviteFails.get(ip) || { n: 0, t: now() };
  if (now() - f.t > 10 * 60 * 1000) { f.n = 0; f.t = now(); }
  if (f.n >= 10) return res.status(429).json({ error: M(req, 'e_too_many') });
  const c = db.prepare('SELECT name FROM clubs WHERE invite_code = ?').get(clean(req.params.code, 200));
  if (!c) { f.n++; inviteFails.set(ip, f); return res.status(404).json({ error: M(req, 'e_invite_login') }); }
  res.json({ group: c.name });
});

app.post('/api/login', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200)
    return res.status(400).json({ error: M(req, 'e_email') });
  // Platzhalter- und gelöschte Konten (.invalid) können sich nicht anmelden
  if (email.endsWith('.invalid')) return res.status(400).json({ error: M(req, 'e_email') });
  if (ALLOWED_DOMAIN && !email.endsWith('@' + ALLOWED_DOMAIN))
    return res.status(403).json({ error: M(req, 'e_domain', { d: ALLOWED_DOMAIN }) });
  // Begrenzung pro Absender-Adresse (verhindert Mail-Bombing und Spam über die Anmeldeseite)
  const lip = clientIp(req);
  const lf = loginIps.get(lip) || { n: 0, t: now() };
  if (now() - lf.t > 60 * 60 * 1000) { lf.n = 0; lf.t = now(); }
  if (lf.n >= LOGIN_IP_LIMIT) return res.status(429).json({ error: M(req, 'e_too_many') });
  lf.n++; loginIps.set(lip, lf);
  if (now() - (lastMail.get(email) || 0) < 30000)
    return res.status(429).json({ error: M(req, 'e_wait_link') });

  // Einladung (Code eines Gruppen): ein ungültiger Code wird immer abgelehnt, egal ob die Adresse bekannt ist
  let invite = clean(req.body.invite, 200);
  if (invite.includes('join=')) invite = invite.split('join=').pop().trim();
  let inviteOk = false;
  if (invite) {
    const ip = clientIp(req);
    const f = inviteFails.get(ip) || { n: 0, t: now() };
    if (now() - f.t > 10 * 60 * 1000) { f.n = 0; f.t = now(); }
    if (f.n >= 10) return res.status(429).json({ error: M(req, 'e_too_many') });
    if (!db.prepare('SELECT 1 FROM clubs WHERE invite_code = ?').get(invite)) {
      f.n++; inviteFails.set(ip, f);
      return res.status(400).json({ error: M(req, 'e_invite_login'), bad_invite: true });
    }
    inviteOk = true;
  }
  // Persönlicher Link einer vom Admin eingetragenen Person: gilt wie eine Einladung und verknüpft die Adresse mit dieser Person
  let claim = clean(req.body.claim, 200);
  if (claim.includes('claim=')) claim = claim.split('claim=').pop().trim();
  if (claim) {
    const ip = clientIp(req);
    const f = inviteFails.get(ip) || { n: 0, t: now() };
    if (now() - f.t > 10 * 60 * 1000) { f.n = 0; f.t = now(); }
    if (f.n >= 10) return res.status(429).json({ error: M(req, 'e_too_many') });
    if (!db.prepare('SELECT 1 FROM users WHERE claim_code = ? AND pending = 1').get(claim)) {
      f.n++; inviteFails.set(ip, f);
      return res.status(400).json({ error: M(req, 'e_claim_invalid') });
    }
    inviteOk = true;
  }
  // Erst ab hier sperren: ein falscher Einladungscode soll den nächsten Versuch nicht aufhalten. Gilt auch für unbekannte
  // Adressen, sonst ließe sich daran erkennen, wer registriert ist.
  lastMail.set(email, now());
  // Tagesgrenze für alle Anmeldemails zusammen (schützt das Kontingent beim Mail-Dienst); Betreiber sind ausgenommen.
  // Geprüft, bevor nach der Adresse gesucht wird: bekannte und unbekannte Adressen bekommen dieselbe Antwort.
  const today = new Date().toISOString().slice(0, 10);
  if (mailDay.day !== today) Object.assign(mailDay, { day: today, n: 0, warned: false });
  if (mailDay.n >= MAIL_DAILY_LIMIT && !isOperator(email)) {
    if (!mailDay.warned) { mailDay.warned = true; console.warn(`[Login] Tagesgrenze von ${MAIL_DAILY_LIMIT} Anmeldemails erreicht (MAIL_DAILY_LIMIT).`); }
    return res.status(429).json({ error: M(req, 'e_mail_quota') });
  }
  // Zuerst antworten, dann suchen und senden: Dauer und Inhalt der Antwort verraten nicht, wer registriert ist.
  // Auch ein Fehler beim Mailversand steht deshalb nur im Log.
  res.json({ ok: true });
  setImmediate(() => sendLogin(req, email, invite, claim, inviteOk).catch((e) => console.error('[Login] Mailversand fehlgeschlagen:', e.message)));
}));
async function sendLogin(req, email, invite, claim, inviteOk) {
  const known = !!db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);
  if (INVITE_ONLY && !known && !inviteOk && !isOperator(email)) {
    // Unbekannte Adresse ohne Einladung: keine Mail
    console.log(`[Login] ohne Einladung abgelehnt: ${maskMail(email)}`);
    return;
  }
  mailDay.n++;
  const token = rnd();
  db.prepare('DELETE FROM login_tokens WHERE expires_at < ?').run(now());
  db.prepare('INSERT INTO login_tokens (token_hash, email, expires_at, invite_code, claim_code) VALUES (?, ?, ?, ?, ?)')
    .run(sha(token), email, now() + 15 * 60 * 1000, invite || null, claim || null);
  const link = `${BASE_URL}/auth/verify?token=${token}&lang=${langOf(req)}`;
  if (mailer) {
    await mailer.sendMail({
      from: process.env.MAIL_FROM || process.env.SMTP_USER,
      to: email,
      subject: M(req, 'mail_subject', { app: APP_NAME }),
      text: M(req, 'mail_text', { link }),
    });
  } else {
    console.log(`\n[DEV] Login-Link für ${maskMail(email)}:\n${link}\n`);
  }
}

// Angemeldet bleiben: 30 Tage ab der letzten Nutzung
const SESSION_DAYS = 30;
const setSid = (res, sid) => res.set('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 24 * 3600}${SECURE ? '; Secure' : ''}`);
// Seiten rund um den Anmelde-Link: gleiche Farben wie die App, im Design des Kontos, zu dem der Link gehört
const AUTH_COLORS = { // [Hintergrund, Karte, Text, Nebentext, Linie, Akzent, Schrift auf Akzent]
  '': [['#f1f4f0', '#fff', '#17261e', '#5d6e64', '#d9e0da', '#1d6b49', '#fff'], ['#121a15', '#1a251e', '#e6efe8', '#93a69a', '#2b3a31', '#4fb383', '#0c1a12']],
  violet: [['#f4f1ec', '#fff', '#211e1b', '#665f57', '#e2dcd3', '#6a4bcf', '#fff'], ['#1a1917', '#2b2826', '#f5f1ea', '#b8b0a6', '#45403c', '#a78bfa', '#17131f']],
  green: [['#f4f1ec', '#fff', '#211e1b', '#665f57', '#e2dcd3', '#1d6b49', '#fff'], ['#1a1917', '#2b2826', '#f5f1ea', '#b8b0a6', '#45403c', '#5cc795', '#0d1f16']],
};
const authPage = (req, email, body, title = 'page_title', head = APP_NAME) => {
  const u = email && db.prepare('SELECT design FROM users WHERE email = ?').get(email);
  const d = u && AUTH_COLORS[u.design] ? u.design : '';
  const vars = (c) => ['bg', 'card', 'ink', 'mute', 'line', 'accent', 'on'].map((k, i) => `--${k}:${c[i]}`).join(';');
  return `<!doctype html><html lang="${langOf(req)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>${esc(M(req, title))}</title><link rel="icon" href="/favicon.png"><style>:root{${vars(AUTH_COLORS[d][0])}}@media (prefers-color-scheme:dark){:root{${vars(AUTH_COLORS[d][1])}}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:20px 16px;background:var(--bg);color:var(--ink);font:17px/1.5 system-ui,sans-serif}
main{width:100%;max-width:380px;background:var(--card);text-align:center;${d ? 'border-radius:28px;padding:32px 22px 22px' : 'border:1px solid var(--line);border-radius:12px;padding:28px 20px 20px'}}
h1{font-size:${d ? 30 : 26}px;line-height:1.2;letter-spacing:-.02em;margin:0 0 22px;overflow-wrap:anywhere}p{margin:0 0 20px;color:var(--mute);overflow-wrap:anywhere}
.b{display:block;width:100%;border:0;cursor:pointer;font:600 18px/1.3 system-ui,sans-serif;padding:15px 20px;text-decoration:none;background:var(--accent);color:var(--on);border-radius:${d ? 99 : 6}px}.b:focus-visible{outline:3px solid var(--ink);outline-offset:3px}
.s{font-size:15px}.b2{margin-top:10px;background:transparent;color:var(--ink);font-size:16px;border:1px solid var(--line)}</style></head>
<body><main><h1>${esc(head)}</h1>${body}</main></body></html>`;
};
const authError = (req, res, status, key, email) => res.status(status).type('html')
  .send(authPage(req, email, `<p>${esc(M(req, key))}</p>${key === 'page_bad_link' ? `<a class="b" href="/">${esc(M(req, 'page_new_link'))}</a>` : ''}`));

// Gruppen, in die ein Anmelde-Link führt (Einladung oder persönlicher Link) und in denen das Konto noch nicht ist
const joinTargets = (row, user) => db.prepare(`SELECT c.id, c.name FROM clubs c WHERE (c.invite_code = @invite
    OR c.id IN (SELECT m.club_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.claim_code = @claim AND u.pending = 1))
  AND NOT EXISTS (SELECT 1 FROM memberships x WHERE x.club_id = c.id AND x.user_id = @uid) ORDER BY c.name COLLATE NOCASE`).all({ invite: row.invite_code, claim: row.claim_code, uid: user ? user.id : 0 });
// Bestätigungsseite (verhindert, dass Mail-Scanner den Link verbrauchen); hier wird nur gelesen, eingelöst wird erst per Knopf
app.get('/auth/verify', (req, res) => {
  const row = db.prepare('SELECT * FROM login_tokens WHERE token_hash = ?').get(sha(String(req.query.token || '')));
  // Führt der Link in eine Gruppe, steht sie als Überschrift da: den Link kann auch jemand anderes für diese Adresse angefordert haben
  const user = row && db.prepare('SELECT id FROM users WHERE email = ?').get(row.email), groups = row && row.expires_at >= now() ? joinTargets(row, user) : [];
  res.type('html').send(authPage(req, row && row.email, `<form method="post" action="/auth/verify">
<input type="hidden" name="token" value="${esc(req.query.token || '')}"><input type="hidden" name="lang" value="${langOf(req)}">
${groups.length ? `<p>${esc(M(req, 'page_join'))}</p><p class="s">${esc(M(req, 'page_join_note'))}</p>` : ''}
<button class="b">${esc(M(req, groups.length ? 'page_join_btn' : 'page_btn'))}</button>${groups.length && user ? `<button class="b b2" name="nojoin" value="1">${esc(M(req, 'page_nojoin_btn'))}</button>` : ''}</form>`, 'page_title', groups.map((g) => g.name).join(', ') || APP_NAME));
});

// Anmeldung nur über die eigene Bestätigungsseite (verhindert, dass eine fremde Seite jemanden in ein anderes Konto einloggt)
const crossSite = (req) => {
  if (req.headers['sec-fetch-site'] === 'cross-site') return true;
  const o = req.headers.origin;
  if (!o) return false;
  try { const u = new URL(o); return u.host !== req.headers.host && u.origin !== new URL(BASE_URL).origin; } catch { return true; }
};
app.post('/auth/verify', (req, res) => {
  if (crossSite(req))
    return authError(req, res, 403, 'page_bad_link');
  const row = db.prepare('SELECT * FROM login_tokens WHERE token_hash = ?').get(sha(String(req.body.token || '')));
  // Link schon eingelöst (z. B. Seite zweimal abgeschickt, Zurück, neu geladen), dieser Browser ist aber bereits angemeldet:
  // direkt in die App statt „Link abgelaufen“
  if (!row && hasSession(req)) return res.redirect(303, `/?lang=${langOf(req)}`);
  if (!row || row.expires_at < now()) {
    return authError(req, res, 400, 'page_bad_link', row && row.email);
  }
  // „Nur anmelden, nicht beitreten“: Einladung und persönlicher Link bleiben ungenutzt
  const nojoin = req.body.nojoin === '1';
  if (nojoin) row.invite_code = row.claim_code = null;
  // Lässt sich die Person nicht mit dem Konto zusammenführen, bleibt der Link gültig, bis ein Admin das Hindernis beseitigt hat
  {
    const p = row.claim_code && db.prepare('SELECT id FROM users WHERE claim_code = ? AND pending = 1').get(row.claim_code), u = p && db.prepare('SELECT id FROM users WHERE email = ?').get(row.email);
    const c = u && u.id !== p.id && mergeConflict(p.id, u.id);
    // „/?claim=“ vergisst den persönlichen Link, damit die normale Anmeldung wieder geht
    if (c) return res.status(409).type('html').send(authPage(req, row.email, `<p>${esc(M(req, c.key, c))}</p><a class="b" href="/?claim=">${esc(M(req, 'page_new_link'))}</a>`));
  }
  db.prepare('DELETE FROM login_tokens WHERE token_hash = ?').run(row.token_hash);
  // Der Code wird beim Einlösen erneut geprüft: wurde er inzwischen erneuert, ist die Einladung ungültig
  const inviteClub = row.invite_code ? db.prepare('SELECT id FROM clubs WHERE invite_code = ?').get(row.invite_code) : null;
  let user = db.prepare('SELECT * FROM users WHERE email = ?').get(row.email);
  const placeholder = row.claim_code ? db.prepare('SELECT * FROM users WHERE claim_code = ? AND pending = 1').get(row.claim_code) : null;
  if (row.claim_code && !placeholder)
    return authError(req, res, 403, 'page_bad_claim', row.email);
  const joining = joinTargets(row, user);
  if (placeholder) {
    db.transaction(() => {
      db.prepare('UPDATE memberships SET guest = 0, tablet_hidden = 0 WHERE user_id = ?').run(placeholder.id); // wer sich anmeldet, ist kein Gast mehr
      if (!user) {
        // Neue Adresse: die eingetragene Person wird zum echten Konto (Name und Einträge bleiben)
        db.prepare('UPDATE users SET email = ?, pending = 0, claim_code = NULL WHERE id = ?').run(row.email, placeholder.id);
      } else if (user.id !== placeholder.id) {
        // Adresse gehört schon zu einem Konto: Einträge und Mitgliedschaften der Person werden diesem Konto zugeordnet
        db.prepare('UPDATE penalties SET receiver_id = ? WHERE receiver_id = ?').run(user.id, placeholder.id);
        db.prepare('UPDATE penalties SET giver_id = ? WHERE giver_id = ?').run(user.id, placeholder.id);
        db.prepare('UPDATE deposits SET user_id = ? WHERE user_id = ?').run(user.id, placeholder.id);
        moveGames(placeholder.id, user.id);
        db.prepare('UPDATE OR IGNORE season_payments SET user_id = ? WHERE user_id = ?').run(user.id, placeholder.id);
        db.prepare('DELETE FROM season_payments WHERE user_id = ?').run(placeholder.id);
        db.prepare('UPDATE OR IGNORE memberships SET user_id = ? WHERE user_id = ?').run(user.id, placeholder.id);
        db.prepare('DELETE FROM memberships WHERE user_id = ?').run(placeholder.id);
        db.prepare('DELETE FROM users WHERE id = ?').run(placeholder.id);
      }
    })();
    user = db.prepare('SELECT * FROM users WHERE email = ?').get(row.email);
  }
  if (!user) {
    if (INVITE_ONLY && !inviteClub && !isOperator(row.email))
      return authError(req, res, 403, 'page_bad_invite', row.email);
    const info = db.prepare('INSERT INTO users (email, name, created_at) VALUES (?, ?, ?)')
      .run(row.email, row.email.split('@')[0].slice(0, 40), iso());
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  }
  if (inviteClub)
    db.prepare('INSERT OR IGNORE INTO memberships (club_id, user_id, is_admin, joined_at, claim_open) VALUES (?, ?, 0, ?, ?)').run(inviteClub.id, user.id, iso(), placeholder ? 0 : 1);
  for (const g of joining) logEvent(g.id, 'member_join', mName(g.id, user.id));
  const sid = rnd();
  const maxAge = SESSION_DAYS * 24 * 3600;
  db.prepare('INSERT INTO sessions (id_hash, user_id, expires_at, created_at, last_seen, device) VALUES (?, ?, ?, ?, ?, ?)')
    .run(sha(sid), user.id, now() + maxAge * 1000, now(), now(), deviceOf(req));
  setSid(res, sid);
  res.redirect(303, `/?lang=${langOf(req)}${nojoin ? '&join=' : ''}`); // „join=“ vergisst die Einladung auch im Browser
});

// Kurze Gerätebeschreibung aus dem User-Agent, z. B. „Chrome · Android“ (es wird nur diese Beschreibung gespeichert)
const deviceOf = (req) => {
  const ua = String(req.headers['user-agent'] || '');
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [br, os].filter(Boolean).join(' · ') || null;
};
// Abgelaufene Anmeldungen und Anmeldelinks regelmäßig löschen
const purgeExpired = () => {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  db.prepare('DELETE FROM login_tokens WHERE expires_at < ?').run(now());
  db.prepare('DELETE FROM request_keys WHERE at < ?').run(now() - 86400000);
};
purgeExpired();
setInterval(purgeExpired, 60 * 60 * 1000).unref();

// Hat diese Anfrage eine gültige Anmeldung? (ohne sie zu verlängern oder zu verändern)
const hasSession = (req) => {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  return !!(m && db.prepare('SELECT 1 FROM sessions WHERE id_hash = ? AND expires_at > ?').get(sha(m[1]), now()));
};

function auth(req, res, next) {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  if (m) {
    const row = db.prepare('SELECT u.*, s.expires_at AS sess_until FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ?').get(sha(m[1]), now());
    if (row) {
      req.user = row; req.sid = m[1];
      // letzte Nutzung höchstens alle 10 Minuten speichern
      db.prepare('UPDATE sessions SET last_seen = ? WHERE id_hash = ? AND (last_seen IS NULL OR last_seen < ?)').run(now(), sha(m[1]), now() - 10 * 60 * 1000);
      // Einmal am Tag verlängern, wer die App nutzt, bleibt so angemeldet
      if (row.sess_until < now() + (SESSION_DAYS - 1) * 86400000) {
        db.prepare('UPDATE sessions SET expires_at = ? WHERE id_hash = ?').run(now() + SESSION_DAYS * 86400000, sha(m[1]));
        setSid(res, m[1]);
      }
      const mode = req.headers['x-mode'];
      if (mode === 'app' || mode === 'browser') db.prepare('UPDATE sessions SET mode = ? WHERE id_hash = ? AND mode IS NOT ?').run(mode, sha(m[1]), mode);
      return next();
    }
  }
  res.status(401).json({ error: M(req, 'e_unauth') });
}
// CSRF-Schutz zusätzlich zu SameSite: Schreibzugriffe nur als JSON
const jsonOnly = (req, res, next) => (req.is('application/json') ? next() : res.status(415).json({ error: M(req, 'e_json') }));

// ---------- Konto ----------
function meInfo(u) {
  const clubs = db.prepare(`
    SELECT c.id, c.name, m.is_admin FROM memberships m JOIN clubs c ON c.id = m.club_id
    WHERE m.user_id = ? ORDER BY c.name COLLATE NOCASE`).all(u.id).map((c) => ({ id: c.id, name: c.name, is_admin: !!c.is_admin }));
  const ec = db.prepare('SELECT email_changed_at FROM users WHERE id = ?').get(u.id);
  const next = ec && ec.email_changed_at ? ec.email_changed_at + EMAIL_CHANGE_DAYS * 86400000 : 0;
  const pend = db.prepare('SELECT new_email FROM email_changes WHERE user_id = ? AND expires_at > ?').get(u.id, now());
  return { id: u.id, name: u.name, email: u.email, can_create_club: canCreateClub(u), clubs,
    email_change_days: EMAIL_CHANGE_DAYS, email_next_change: next > now() ? new Date(next).toISOString() : null,
    email_pending: pend ? pend.new_email : null, email_locked: isOperator(u.email), is_operator: isOperator(u.email), design: u.design || '' };
}
app.get('/api/me', auth, (req, res) => res.json(meInfo(req.user)));

app.patch('/api/me', auth, jsonOnly, (req, res) => {
  if (DESIGNS.includes(req.body.design)) {
    db.prepare('UPDATE users SET design = ? WHERE id = ?').run(req.body.design, req.user.id);
    if (req.body.name === undefined) return res.json({ ok: true });
  }
  const name = clean(req.body.name, 40);
  if (!name) return res.status(400).json({ error: M(req, 'e_name_empty') });
  rememberNames(req.user.id);
  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.user.id);
  res.json({ ok: true });
});

// Eigene E-Mail-Adresse ändern: Bestätigungslink an die neue Adresse, höchstens einmal in EMAIL_CHANGE_DAYS Tagen.
// Erst nach der Bestätigung wird umgestellt; die alte Adresse bekommt eine Benachrichtigung.
const emailCheck = (req, user, email) => {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200 || email.endsWith('.invalid')) return M(req, 'e_email');
  if (ALLOWED_DOMAIN && !email.endsWith('@' + ALLOWED_DOMAIN)) return M(req, 'e_domain', { d: ALLOWED_DOMAIN });
  if (email === user.email.toLowerCase()) return M(req, 'e_email_same');
  if (isOperator(user.email)) return M(req, 'e_email_operator');
  const u = db.prepare('SELECT email_changed_at FROM users WHERE id = ?').get(user.id);
  const next = (u.email_changed_at || 0) + EMAIL_CHANGE_DAYS * 86400000;
  if (u.email_changed_at && next > now())
    return M(req, 'e_email_interval', { days: EMAIL_CHANGE_DAYS, date: new Date(next).toLocaleDateString(langOf(req) === 'en' ? 'en-GB' : langOf(req) + '-' + langOf(req).toUpperCase()) });
  if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(email, user.id)) return M(req, 'e_email_taken');
  return null;
};
app.post('/api/me/email', auth, jsonOnly, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const err = emailCheck(req, req.user, email);
  if (err) return res.status(400).json({ error: err });
  if (now() - (lastMail.get(email) || 0) < 30000) return res.status(429).json({ error: M(req, 'e_wait_link') });
  const today = new Date().toISOString().slice(0, 10);
  // Eigener Zähler: Adressänderungen dürfen das Kontingent für Anmeldelinks nicht aufbrauchen
  if (changeDay.day !== today) Object.assign(changeDay, { day: today, n: 0, by: new Map() });
  const mine = changeDay.by.get(req.user.id) || 0;
  if (mine >= EMAIL_CHANGE_MAILS || changeDay.n >= EMAIL_CHANGE_MAILS_ALL) return res.status(429).json({ error: M(req, 'e_email_many') });
  lastMail.set(email, now()); changeDay.n++; changeDay.by.set(req.user.id, mine + 1);
  const token = rnd();
  db.prepare('DELETE FROM email_changes WHERE user_id = ? OR expires_at < ?').run(req.user.id, now());
  db.prepare('INSERT INTO email_changes (token_hash, user_id, new_email, expires_at, sid_hash) VALUES (?, ?, ?, ?, ?)').run(sha(token), req.user.id, email, now() + 24 * 3600 * 1000, sha(req.sid));
  const link = `${BASE_URL}/auth/email?token=${token}&lang=${langOf(req)}`;
  try {
    if (mailer) await mailer.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: email,
      subject: M(req, 'email_mail_subject', { app: APP_NAME }), text: M(req, 'email_mail_text', { app: APP_NAME, link }) });
    else console.log(`\n[DEV] Bestätigung neue Adresse ${maskMail(email)}:\n${link}\n`);
  } catch (e) {
    console.error('Mailversand fehlgeschlagen:', e.message);
    db.prepare('DELETE FROM email_changes WHERE user_id = ?').run(req.user.id);
    return res.status(500).json({ error: M(req, 'e_mail_fail') });
  }
  res.json({ ok: true });
}));
const emailPage = (req, email, body) => authPage(req, email, body, 'email_page_title');
const emailNote = (req, email, text) => emailPage(req, email, `<p>${esc(text)}</p><a class="b" href="/">${esc(M(req, 'email_page_open'))}</a>`);
// Bestätigungsseite (GET verändert nichts, damit Mail-Scanner den Link nicht verbrauchen)
app.get('/auth/email', (req, res) => {
  const row = db.prepare('SELECT u.email FROM email_changes e JOIN users u ON u.id = e.user_id WHERE e.token_hash = ?').get(sha(String(req.query.token || '')));
  res.type('html').send(emailPage(req, row && row.email, `<form method="post" action="/auth/email">
<input type="hidden" name="token" value="${esc(req.query.token || '')}"><input type="hidden" name="lang" value="${langOf(req)}">
<button class="b">${esc(M(req, 'email_page_btn'))}</button></form>`));
});
app.post('/auth/email', wrap(async (req, res) => {
  const bad = () => res.status(400).type('html').send(emailNote(req, null, M(req, 'email_page_bad')));
  if (crossSite(req)) return bad();
  const row = db.prepare('SELECT * FROM email_changes WHERE token_hash = ?').get(sha(String(req.body.token || '')));
  if (!row || row.expires_at < now()) return bad();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  const err = user && emailCheck(req, user, row.new_email);
  if (!user || err) {
    db.prepare('DELETE FROM email_changes WHERE token_hash = ?').run(row.token_hash);
    return res.status(400).type('html').send(emailNote(req, user && user.email, err || M(req, 'email_page_bad')));
  }
  const old = user.email;
  db.transaction(() => {
    db.prepare('UPDATE users SET email = ?, email_changed_at = ? WHERE id = ?').run(row.new_email, now(), user.id);
    db.prepare('DELETE FROM email_changes WHERE user_id = ?').run(user.id);
    // Alle anderen Geräte abmelden; angemeldet bleiben das Gerät, das die Änderung angefordert hat, und das, das sie bestätigt
    const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash != ? AND id_hash != ?').run(user.id, row.sid_hash || '', m ? sha(m[1]) : '');
    db.prepare('DELETE FROM login_tokens WHERE email = ?').run(old);
    for (const m of db.prepare('SELECT club_id FROM memberships WHERE user_id = ?').all(user.id))
      logEvent(m.club_id, 'email_change', mName(m.club_id, user.id));
  })();
  console.log(`[Konto] E-Mail geändert: Nutzer ${user.id}, ${maskMail(old)} -> ${maskMail(row.new_email)}`);
  if (mailer) mailer.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: old,
    subject: M(req, 'email_old_subject', { app: APP_NAME }), text: M(req, 'email_old_text', { app: APP_NAME, masked: maskMail(row.new_email) }) })
    .catch((e) => console.error('Benachrichtigung an alte Adresse fehlgeschlagen:', e.message));
  res.type('html').send(emailNote(req, row.new_email, M(req, 'email_page_done', { email: row.new_email })));
}));

// Eigenes Konto löschen (Datenschutz): Mailadresse und Name werden entfernt, Mitgliedschaften und Sitzungen gelöscht.
// Einträge bleiben für die Abrechnung der Gruppen erhalten, erscheinen aber als „Gelöschtes Konto“.
// Gruppen, in denen die Person Mitglied ist oder Spuren hinterlassen hat
const clubsOf = (uid) => db.prepare(`SELECT club_id c FROM memberships WHERE user_id = @u UNION SELECT club_id FROM penalties WHERE receiver_id = @u OR giver_id = @u
  UNION SELECT club_id FROM deposits WHERE user_id = @u OR created_by = @u UNION SELECT club_id FROM game_players WHERE user_id = @u
  UNION SELECT club_id FROM old_names WHERE user_id = @u AND club_id != 0`).all({ u: uid }).map((x) => x.c);
// Name (auch frühere) im Protokoll einer Gruppe durch „Gelöschtes Konto“ ersetzen. Heißt dort noch jemand so, bleibt der Name stehen.
function forgetName(cid, uid, to) {
  const rows = db.prepare('SELECT * FROM audit_log WHERE club_id = ? ORDER BY id DESC').all(cid), names = new Set([mName(cid, uid), db.prepare('SELECT name FROM users WHERE id = ?').get(uid).name,
    ...db.prepare('SELECT name FROM old_names WHERE user_id = ? AND club_id IN (0, ?)').all(uid, cid).map((x) => x.name)]);
  for (const x of rows) if (x.action === 'rename' && names.has(x.receiver_name) && x.detail) names.add(x.detail);
  const others = db.prepare('SELECT DISTINCT user_id u FROM memberships WHERE club_id = @c UNION SELECT receiver_id FROM penalties WHERE club_id = @c UNION SELECT user_id FROM deposits WHERE club_id = @c UNION SELECT user_id FROM game_players WHERE club_id = @c').all({ c: cid }).filter((x) => x.u !== uid);
  for (const o of others) names.delete(mName(cid, o.u));
  if (!names.size) return;
  // In Spieltexten stehen Namen nur zwischen festen Trennzeichen, so wird „Hans“ nicht in „Hans Peter“ ersetzt
  const re = new RegExp(`(?<=^|: |& |, |\\d\\. |\\d:\\d+ )(${[...names].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?=$| & |, | \\d+:\\d+( |$))`, 'g');
  const one = (v) => (names.has(v) ? to : v), up = db.prepare('UPDATE audit_log SET actor_name = ?, receiver_name = ?, giver_name = ?, detail = ?, location = ? WHERE id = ?');
  for (const x of rows) {
    const n = { ...x, actor_name: one(x.actor_name), receiver_name: one(x.receiver_name), giver_name: one(x.giver_name) };
    if (['rename', 'unclaim', 'self_claim'].includes(x.action)) n.detail = one(x.detail);
    if (x.action === 'game_add' || x.action === 'game_delete') {
      n.detail = x.detail && x.detail.replace(re, to);
      try { if (x.location) n.location = JSON.stringify(JSON.parse(x.location).map(([a, c]) => [one(a), c])); } catch {}
    }
    if (['actor_name', 'receiver_name', 'giver_name', 'detail', 'location'].some((k) => n[k] !== x[k])) up.run(n.actor_name, n.receiver_name, n.giver_name, n.detail, n.location, x.id);
  }
}
app.delete('/api/me', auth, jsonOnly, (req, res) => {
  if (String(req.body.confirm || '').trim().toLowerCase() !== req.user.email.toLowerCase())
    return res.status(400).json({ error: M(req, 'e_delete_confirm') });
  const sole = db.prepare(`SELECT c.name FROM memberships m JOIN clubs c ON c.id = m.club_id WHERE m.user_id = ? AND m.is_admin = 1
    AND NOT EXISTS (SELECT 1 FROM memberships o WHERE o.club_id = m.club_id AND o.is_admin = 1 AND o.user_id != m.user_id)
    AND EXISTS (SELECT 1 FROM memberships o WHERE o.club_id = m.club_id AND o.user_id != m.user_id)`).get(req.user.id);
  if (sole) return res.status(400).json({ error: M(req, 'e_delete_admin', { group: sole.name }) });
  const uid = req.user.id, email = req.user.email;
  db.transaction(() => {
    const open = new Map(clubsOf(uid).map((cid) => [cid, openMoney(cid, uid)]));
    for (const m of db.prepare('SELECT club_id FROM memberships WHERE user_id = ?').all(uid)) {
      const o = openMoney(m.club_id, uid);
      logEvent(m.club_id, 'account_delete', mName(m.club_id, uid), { ...(o.balance_cents ? { amount_cents: o.balance_cents } : {}), ...(o.waiting_cents ? { detail: String(o.waiting_cents) } : {}) });
    }
    // Namen aus dem Protokoll nehmen. Ist noch Geld offen, bleibt er in dieser Gruppe stehen, sonst wüsste niemand mehr, um wen es geht
    for (const [cid, o] of open) if (!o.balance_cents && !o.waiting_cents) forgetName(cid, uid, M(req, 'deleted_name'));
    db.prepare('DELETE FROM memberships WHERE user_id = ?').run(uid);
    db.prepare('DELETE FROM old_names WHERE user_id = ?').run(uid);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
    db.prepare('DELETE FROM login_tokens WHERE email = ?').run(email);
    db.prepare('DELETE FROM email_changes WHERE user_id = ?').run(uid);
    db.prepare('UPDATE users SET email = ?, name = ?, pending = 0, claim_code = NULL WHERE id = ?')
      .run(`geloescht-${crypto.randomBytes(8).toString('hex')}@geloescht.invalid`, M(req, 'deleted_name'), uid);
  })();
  console.log(`[Konto] gelöscht: Nutzer ${uid}`);
  res.set('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// Angemeldete Geräte der eigenen Person; die ID ist ein Teil des gespeicherten Prüfwerts und taugt nicht zum Anmelden
const sessId = (h) => h.slice(0, 16);
app.get('/api/sessions', auth, (req, res) => {
  const cur = sha(req.sid);
  res.json(db.prepare('SELECT id_hash, created_at, last_seen, device, mode FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY (id_hash = ?) DESC, COALESCE(last_seen, 0) DESC')
    .all(req.user.id, now(), cur).map((s) => ({
      id: sessId(s.id_hash), current: s.id_hash === cur, device: s.device,
      mode: s.mode || null, created_at: s.created_at ? new Date(s.created_at).toISOString() : null, last_seen: s.last_seen ? new Date(s.last_seen).toISOString() : null,
    })));
});
// Ein Gerät abmelden ({ id }) oder alle anderen ({ others: true })
app.post('/api/sessions/revoke', auth, jsonOnly, (req, res) => {
  const cur = sha(req.sid);
  if (req.body.others === true) {
    const r = db.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash != ?').run(req.user.id, cur);
    return res.json({ ok: true, count: r.changes });
  }
  const id = String(req.body.id || '');
  if (!/^[0-9a-f]{16}$/.test(id)) return res.status(400).json({ error: M(req, 'e_bad') });
  const s = db.prepare('SELECT id_hash FROM sessions WHERE user_id = ? AND substr(id_hash, 1, 16) = ?').get(req.user.id, id);
  if (!s) return res.status(404).json({ error: M(req, 'e_nf') });
  db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(s.id_hash);
  if (s.id_hash === cur) res.set('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true, count: 1 });
});

app.post('/api/logout', auth, jsonOnly, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha(req.sid));
  res.set('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// ---------- Gruppen anlegen / beitreten ----------
app.post('/api/clubs', auth, jsonOnly, (req, res) => {
  if (!canCreateClub(req.user)) return res.status(403).json({ error: M(req, 'e_no_create') });
  const name = clean(req.body.name, 60);
  if (!name) return res.status(400).json({ error: M(req, 'e_group_name') });
  res.json({ id: createClub(name, req.user.id, req.body.preset, langOf(req)) });
});

app.post('/api/join', auth, jsonOnly, (req, res) => {
  const f = joinFails.get(req.user.id) || { n: 0, t: now() };
  if (now() - f.t > 10 * 60 * 1000) { f.n = 0; f.t = now(); }
  if (f.n >= 10) return res.status(429).json({ error: M(req, 'e_too_many') });
  const club = db.prepare('SELECT * FROM clubs WHERE invite_code = ?').get(clean(req.body.code, 40));
  if (!club) { f.n++; joinFails.set(req.user.id, f); return res.status(404).json({ error: M(req, 'e_invite_join') }); }
  // Vorab nachsehen, wohin der Code führt (für die Rückfrage), ohne beizutreten
  if (req.body.check === true) return res.json({ club_id: club.id, club_name: club.name, member: !!db.prepare('SELECT 1 FROM memberships WHERE club_id = ? AND user_id = ?').get(club.id, req.user.id) });
  if (db.prepare('INSERT OR IGNORE INTO memberships (club_id, user_id, is_admin, joined_at, claim_open) VALUES (?, ?, 0, ?, 1)').run(club.id, req.user.id, iso()).changes)
    logEvent(club.id, 'member_join', mName(club.id, req.user.id));
  res.json({ club_id: club.id, club_name: club.name });
});

// ---------- Gruppenbereich ----------
const club = express.Router({ mergeParams: true });
app.use('/api/clubs/:cid', auth, (req, res, next) => {
  const m = db.prepare(`SELECT c.id, c.name, c.invite_code, c.term_item, c.term_items, c.term_period, c.self_only, c.self_claim, c.account_mode, c.cashbook, c.cashbook_since, c.games, c.win_points, c.stake_cents, c.tablet_balance, c.tablet_drinks, c.tablet_design, c.tablet_people, c.default_type_id, m.is_admin, m.is_treasurer, m.quick_type_id, m.claim_open FROM clubs c JOIN memberships m ON m.club_id = c.id
                        WHERE c.id = ? AND m.user_id = ?`).get(Number(req.params.cid), req.user.id);
  if (!m) return res.status(404).json({ error: M(req, 'e_group_nf') });
  req.club = m;
  next();
}, club);
// Buchungen mit Kennung (X-Key): dieselbe Kennung bucht kein zweites Mal, sondern liefert die erste Antwort mit repeated: true.
// Nur für Wege, die ohne Warten antworten: so liegt zwischen Buchen und Merken nichts dazwischen.
const KEYED = /^\/(penalties|deposits|cash|games|accounts\/\d+\/(payout|writeoff)|seasons\/(close|reopen))$/;
club.use((req, res, next) => {
  const key = req.headers['x-key'], id = [req.club.id, req.user.id, key];
  if (req.method !== 'POST' || !key || !KEYED.test(req.path)) return next();
  if (!/^[\w-]{16,40}$/.test(key)) return res.status(400).json({ error: M(req, 'e_bad') });
  const old = db.prepare('SELECT path, answer FROM request_keys WHERE club_id = ? AND user_id = ? AND key = ?').get(...id);
  if (old) return old.path === req.path ? res.json({ ...JSON.parse(old.answer), repeated: true }) : res.status(400).json({ error: M(req, 'e_bad') });
  const json = res.json.bind(res);
  res.json = (d) => {
    if (res.statusCode < 300) try { db.prepare('INSERT INTO request_keys (club_id, user_id, key, path, answer, at) VALUES (?, ?, ?, ?, ?, ?)').run(...id, req.path, JSON.stringify(d), now()); }
      catch (e) { console.error('[Kennung] nicht gemerkt:', e.message); } // gebucht ist trotzdem
    return json(d);
  };
  next();
});
const adminOnly = (req, res, next) => (req.club.is_admin ? next() : res.status(403).json({ error: M(req, 'e_admin_only') }));
const otherAdmins = (cid, exceptUser) =>
  db.prepare('SELECT COUNT(*) c FROM memberships WHERE club_id = ? AND is_admin = 1 AND user_id != ?').get(cid, exceptUser).c;

// Noch nicht angemeldete Personen, denen sich die angemeldete Person zuordnen darf (leer = keine Auswahl anzeigen).
// Ist nichts (mehr) zur Auswahl, wird die offene Auswahl geschlossen.
// Gäste gehören nicht in die Frage „Wer bist du?“, sonst würden Mitglieder wegen jedes Gasts gefragt
const claimable = (req) => {
  if (!req.club.claim_open) return [];
  const list = req.club.self_claim ? db.prepare(`SELECT u.id, COALESCE(m.display_name, u.name) AS name FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.club_id = ? AND u.pending = 1 AND m.guest = 0 ORDER BY 2 COLLATE NOCASE`).all(req.club.id) : [];
  if (!list.length) db.prepare('UPDATE memberships SET claim_open = 0 WHERE club_id = ? AND user_id = ?').run(req.club.id, req.user.id);
  return list;
};
// Auswahl treffen: { person_id } = „das bin ich“ (Einträge und Name der Person gehen auf das eigene Konto über),
// { none: true } = „ich bin nicht in der Liste“. Gilt sofort; das Protokoll hält es fest, Admins können es zurücksetzen.
club.post('/self-claim', jsonOnly, (req, res) => {
  const list = claimable(req);
  if (req.body.none === true || !list.length) {
    db.prepare('UPDATE memberships SET claim_open = 0 WHERE club_id = ? AND user_id = ?').run(req.club.id, req.user.id);
    return res.json({ ok: true });
  }
  const p = list.find((x) => x.id === Number(req.body.person_id));
  if (!p) return res.status(400).json({ error: M(req, 'e_nf') });
  const uid = req.user.id, cid = req.club.id;
  // Nur Personen, die ausschließlich in dieser Gruppe angelegt sind, damit keine fremden Gruppendaten übernommen werden
  if (db.prepare('SELECT COUNT(*) n FROM memberships WHERE user_id = ?').get(p.id).n !== 1) return res.status(400).json({ error: M(req, 'e_nf') });
  const conflict = mergeConflict(p.id, uid);
  if (conflict) return res.status(409).json({ error: M(req, conflict.key, { ...conflict, name: p.name }) });
  db.transaction(() => {
    db.prepare('UPDATE penalties SET receiver_id = ? WHERE receiver_id = ?').run(uid, p.id);
    db.prepare('UPDATE penalties SET giver_id = ? WHERE giver_id = ?').run(uid, p.id);
    db.prepare('UPDATE deposits SET user_id = ? WHERE user_id = ?').run(uid, p.id);
    moveGames(p.id, uid);
    db.prepare('UPDATE OR IGNORE season_payments SET user_id = ? WHERE user_id = ?').run(uid, p.id);
    db.prepare('DELETE FROM season_payments WHERE user_id = ?').run(p.id);
    const pm = db.prepare('SELECT is_admin FROM memberships WHERE club_id = ? AND user_id = ?').get(cid, p.id);
    db.prepare('DELETE FROM memberships WHERE user_id = ?').run(p.id);
    // Hat das Konto noch den automatischen Namen (Teil der Mailadresse), wird der angelegte Name zum Kontonamen
    const auto = req.user.name === req.user.email.split('@')[0].slice(0, 40);
    rememberNames(uid);
    if (auto) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(p.name, uid);
    db.prepare('UPDATE memberships SET claim_open = 0, claimed_from = ?, display_name = ?, is_admin = MAX(is_admin, ?) WHERE club_id = ? AND user_id = ?')
      .run(p.name, auto || p.name === req.user.name ? null : p.name, pm ? pm.is_admin : 0, cid, uid);
    db.prepare('DELETE FROM users WHERE id = ?').run(p.id);
    logEvent(cid, 'self_claim', req.user.name, { receiver_name: p.name });
  })();
  res.json({ ok: true });
});
// Admin: Zuordnung zurücksetzen. Das Konto wird wieder zur „noch nicht angemeldeten“ Person mit ihren Einträgen,
// die falsch zugeordnete Anmeldung wird gelöscht. Nur für Konten, die ausschließlich in dieser Gruppe sind.
const unclaimable = (cid, uid) => {
  const m = db.prepare('SELECT claimed_from FROM memberships WHERE club_id = ? AND user_id = ?').get(cid, uid);
  const u = db.prepare('SELECT email, pending FROM users WHERE id = ?').get(uid);
  return !!(m && m.claimed_from && u && !u.pending && !isOperator(u.email)
    && db.prepare('SELECT COUNT(*) n FROM memberships WHERE user_id = ?').get(uid).n === 1);
};
club.post('/people/:id/unclaim', adminOnly, jsonOnly, (req, res) => {
  const uid = Number(req.params.id), cid = req.club.id;
  if (uid === req.user.id || !unclaimable(cid, uid)) return res.status(400).json({ error: M(req, 'e_bad') });
  const m = db.prepare('SELECT claimed_from, is_admin FROM memberships WHERE club_id = ? AND user_id = ?').get(cid, uid);
  if (m.is_admin && otherAdmins(cid, uid) === 0) return res.status(400).json({ error: M(req, 'e_one_admin') });
  const u = db.prepare('SELECT email FROM users WHERE id = ?').get(uid);
  const actor = mName(cid, req.user.id), wrong = maskMail(u.email);
  db.transaction(() => {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
    db.prepare('DELETE FROM login_tokens WHERE email = ?').run(u.email);
    db.prepare('DELETE FROM email_changes WHERE user_id = ?').run(uid);
    db.prepare('UPDATE users SET email = ?, name = ?, pending = 1, claim_code = ?, email_changed_at = NULL WHERE id = ?')
      .run(`person-${crypto.randomBytes(8).toString('hex')}@platzhalter.invalid`, m.claimed_from, newClaim(), uid);
    db.prepare('UPDATE memberships SET display_name = NULL, claimed_from = NULL, claim_open = 0, is_admin = 0, quick_type_id = NULL WHERE club_id = ? AND user_id = ?').run(cid, uid);
    logEvent(cid, 'unclaim', actor, { receiver_name: m.claimed_from, detail: wrong });
  })();
  res.json({ ok: true });
});

club.get('/', (req, res) => res.json({
  id: req.club.id, name: req.club.name,
  term_item: req.club.term_item, term_items: req.club.term_items, term_period: req.club.term_period,
  self_only: !!req.club.self_only,
  default_type_id: req.club.default_type_id || null,
  quick_type_id: req.club.quick_type_id || req.club.default_type_id || null,
  usual: !!req.club.quick_type_id, // aus den eigenen Einträgen gelernt, nicht bloß die Vorgabe der Gruppe
  self_claim: !!req.club.self_claim,
  account_mode: !!req.club.account_mode,
  cashbook: !!req.club.cashbook,
  games: !!req.club.games, win_points: req.club.win_points, stake_cents: req.club.stake_cents,
  tablet_ok: tabletOk(req.club), tablet_balance: !!req.club.tablet_balance, tablet_drinks: !!req.club.tablet_drinks, tablet_design: req.club.tablet_design, tablet_people: !!req.club.tablet_people,
  is_treasurer: !!req.club.is_treasurer,
  ...(req.club.account_mode && req.club.is_admin ? { deposits_pending: db.prepare("SELECT COUNT(*) n FROM deposits WHERE club_id = ? AND status = 'pending'").get(req.club.id).n, former_open: formerOpen(req.club.id).length } : {}),
  claimable: claimable(req),
  ...(req.club.is_admin ? { invite_code: req.club.invite_code } : {}),
}));

// Standard-Art für den Ein-Tipp-Knopf der Gruppe festlegen (null = keine, dann die erste im Katalog)
club.put('/default-type', adminOnly, jsonOnly, (req, res) => {
  let id = null;
  if (req.body.type_id !== null && req.body.type_id !== undefined) {
    const ty = db.prepare('SELECT id FROM penalty_types WHERE id = ? AND club_id = ? AND active = 1').get(Number(req.body.type_id), req.club.id);
    if (!ty) return res.status(400).json({ error: M(req, 'e_person_type') });
    id = ty.id;
  }
  db.prepare('UPDATE clubs SET default_type_id = ? WHERE id = ?').run(id, req.club.id);
  logEvent(req.club.id, 'type_default', mName(req.club.id, req.user.id), { type_name: id ? db.prepare('SELECT name FROM penalty_types WHERE id = ?').get(id).name : null });
  res.json({ ok: true, default_type_id: id });
});

// Gruppenname und Begriffe (Mehrzahl, Zeitraum) ändern; es müssen nur die geänderten Felder gesendet werden
club.patch('/', adminOnly, jsonOnly, (req, res) => {
  const b = req.body, up = {};
  if ('name' in b) {
    const n = clean(b.name, 60);
    if (!n) return res.status(400).json({ error: M(req, 'e_group_name_empty') });
    up.name = n;
  }
  for (const k of ['term_item', 'term_items', 'term_period']) {
    if (!(k in b)) continue;
    const v = clean(b[k], 30);
    if (!v) return res.status(400).json({ error: M(req, 'e_terms_empty') });
    up[k] = v;
  }
  if ('self_only' in b) up.self_only = b.self_only ? 1 : 0;
  if ('self_claim' in b) up.self_claim = b.self_claim ? 1 : 0;
  if ('account_mode' in b) up.account_mode = b.account_mode ? 1 : 0;
  if ('cashbook' in b) {
    up.cashbook = b.cashbook ? 1 : 0;
    // Start des Kassenbuchs beim ersten Einschalten: Einnahmen zählen ab hier
    if (up.cashbook && !db.prepare('SELECT cashbook_since FROM clubs WHERE id = ?').get(req.club.id).cashbook_since) up.cashbook_since = iso();
  }
  if ('games' in b) up.games = b.games ? 1 : 0;
  if ('tablet_balance' in b) up.tablet_balance = b.tablet_balance ? 1 : 0;
  if ('tablet_drinks' in b) up.tablet_drinks = b.tablet_drinks ? 1 : 0;
  if ('tablet_people' in b) up.tablet_people = b.tablet_people ? 1 : 0;
  if (DESIGNS.includes(b.tablet_design)) up.tablet_design = b.tablet_design;
  for (const [k, min, max] of [['win_points', 1, 10], ['stake_cents', 0, 100000]]) {
    if (!(k in b)) continue;
    if (!Number.isInteger(b[k]) || b[k] < min || b[k] > max) return res.status(400).json({ error: M(req, 'e_game_settings') });
    up[k] = b[k];
  }
  const keys = Object.keys(up);
  if (!keys.length) return res.status(400).json({ error: M(req, 'e_nothing') });
  if (up.account_mode === 0 && req.club.account_mode && db.prepare("SELECT 1 FROM deposits WHERE club_id = ? AND status IN ('confirmed', 'pending', 'writeoff')").get(req.club.id))
    return res.status(400).json({ error: M(req, 'e_account_keep') });
  // Eine Markierung im laufenden Zeitraum würde sonst auch alle künftigen Einträge dieser Person verdecken
  if (up.account_mode && !req.club.account_mode && db.prepare('SELECT 1 FROM season_payments WHERE season_id = ?').get(currentSeason(req.club.id).id))
    return res.status(400).json({ error: M(req, 'e_account_open_paid') });
  // Frühere Konto-Zeit: Einzahlungen und Bezahlt-Markierungen können dasselbe Geld meinen
  if (up.account_mode && !req.club.account_mode && db.prepare("SELECT 1 FROM deposits WHERE club_id = ? AND status = 'confirmed'").get(req.club.id)
    && db.prepare('SELECT 1 FROM season_payments sp JOIN seasons s ON s.id = sp.season_id WHERE s.club_id = ?').get(req.club.id))
    return res.status(400).json({ error: M(req, 'e_account_both') });
  const before = db.prepare('SELECT name, term_item, term_items, term_period, self_only, self_claim, account_mode, cashbook, games, win_points, stake_cents, tablet_balance, tablet_drinks, tablet_design, tablet_people FROM clubs WHERE id = ?').get(req.club.id);
  db.prepare(`UPDATE clubs SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).run(...keys.map((k) => up[k]), req.club.id);
  // Beim Umschalten auf Konten bleibt das Geld aus bezahlten Zeiträumen in der Kasse
  if (up.account_mode && !before.account_mode) db.prepare('UPDATE clubs SET cash_both = 1 WHERE id = ?').run(req.club.id);
  if (up.games && !before.games) {
    defaultGameTypes(req.club.id, langOf(req));
    // Ein Tablet, das hier bisher Getränke eingetragen hat, soll das weiter können
    if (before.self_only && db.prepare('SELECT 1 FROM tablets WHERE club_id = ? AND token_hash IS NOT NULL').get(req.club.id)) db.prepare('UPDATE clubs SET tablet_drinks = 1 WHERE id = ?').run(req.club.id);
    // Bestehender Katalog: in Gruppen, in denen jede Person selbst einträgt, sind es Getränke, sonst Strafen (im Katalog änderbar)
    db.prepare('UPDATE penalty_types SET kind = ? WHERE club_id = ? AND kind IS NULL').run(before.self_only ? 'drink' : 'fine', req.club.id);
  }
  const changed = {};
  for (const k of keys) if (before[k] !== up[k]) changed[k] = [before[k], up[k]];
  if (Object.keys(changed).length) logEvent(req.club.id, 'settings', mName(req.club.id, req.user.id), { detail: JSON.stringify(changed) });
  res.json({ ok: true });
});

const renewInvite = (req) => {
  const code = newCode();
  db.prepare('UPDATE clubs SET invite_code = ? WHERE id = ?').run(code, req.club.id);
  logEvent(req.club.id, 'invite_new', mName(req.club.id, req.user.id));
  return code;
};
club.post('/invite', adminOnly, jsonOnly, (req, res) => res.json({ invite_code: renewInvite(req) }));

// Mitglieder
club.get('/users', (req, res) => {
  const rows = db.prepare(`
    SELECT u.id, COALESCE(m.display_name, u.name) AS name, u.email, u.pending, u.claim_code, m.is_admin, m.is_treasurer, m.guest, m.tablet_hidden,
           COALESCE(SUM(p.amount_cents), 0) AS total_cents, COALESCE(SUM(p.quantity), 0) AS count
    FROM memberships m JOIN users u ON u.id = m.user_id
    LEFT JOIN penalties p ON p.receiver_id = u.id AND p.club_id = m.club_id AND p.season_id = ?
    WHERE m.club_id = ? GROUP BY u.id ORDER BY total_cents DESC, COALESCE(m.display_name, u.name) COLLATE NOCASE`)
    .all(currentSeason(req.club.id).id, req.club.id);
  const acc = req.club.account_mode ? accounts(req.club.id) : null;
  res.json(rows.map((r) => ({
    id: r.id, name: r.name, is_admin: !!r.is_admin, is_treasurer: !!r.is_treasurer, pending: !!r.pending, total_cents: r.total_cents, count: r.count, ...(r.guest && r.pending ? { guest: true, ...(r.tablet_hidden ? { hidden: true } : {}) } : {}),
    ...(acc ? acc.get(r.id) || { balance_cents: 0, open_cents: 0, deposit_cents: 0, waiting_cents: 0, open_count: 0 } : {}),
    ...(req.club.is_admin ? { email: r.pending ? null : r.email, ...(r.pending ? { claim_code: r.claim_code } : {}),
      ...(!r.pending && unclaimable(req.club.id, r.id) ? { claimed_from: db.prepare('SELECT claimed_from FROM memberships WHERE club_id = ? AND user_id = ?').get(req.club.id, r.id).claimed_from } : {}) } : {}),
  })));
});

// ---- Konten (Gruppen mit account_mode) ----
// Offene Einträge = Einträge, deren Zeitraum für die Person nicht als bezahlt markiert ist
const OPEN_PEN = `FROM penalties p WHERE p.club_id = ? AND NOT EXISTS
  (SELECT 1 FROM season_payments sp WHERE sp.season_id = p.season_id AND sp.user_id = p.receiver_id)`;
function accounts(cid) {
  const m = new Map();
  const get = (id) => m.get(id) || m.set(id, { balance_cents: 0, open_cents: 0, deposit_cents: 0, waiting_cents: 0 }).get(id);
  for (const r of db.prepare(`SELECT p.receiver_id id, SUM(p.amount_cents) c ${OPEN_PEN} GROUP BY p.receiver_id`).all(cid)) get(r.id).open_cents = r.c;
  for (const r of db.prepare(`SELECT user_id id, status, SUM(amount_cents) c FROM deposits WHERE club_id = ? AND status IN ('confirmed','pending','writeoff') GROUP BY user_id, status`).all(cid))
    get(r.id)[r.status === 'pending' ? 'waiting_cents' : 'deposit_cents'] += r.c; // writeoff: ausgebucht, ohne dass Geld geflossen ist
  for (const a of m.values()) a.balance_cents = a.deposit_cents - a.open_cents;
  // Anzahl offener Stück: Einzahlungen decken die ältesten Einträge zuerst, Stück für Stück; der Rest ist offen
  const credit = new Map([...m].map(([id, a]) => [id, a.deposit_cents]));
  for (const p of db.prepare(`SELECT p.receiver_id id, p.quantity q, p.amount_cents c ${OPEN_PEN} ORDER BY p.created_at, p.id`).all(cid)) {
    const a = get(p.id); a.open_count = a.open_count || 0;
    const q = Math.max(1, p.q), unit = p.c / q;
    for (let i = 0; i < q; i++) {
      const left = credit.get(p.id) || 0;
      if (left >= unit - 1e-9) credit.set(p.id, left - unit); else { credit.set(p.id, 0); a.open_count++; }
    }
  }
  for (const a of m.values()) a.open_count = a.open_count || 0;
  return m;
}
// Was zwischen Person und Gruppe noch offen ist: Guthaben positiv, Schulden negativ, dazu noch nicht bestätigte Einzahlungen
function openMoney(cid, uid) {
  if (db.prepare('SELECT account_mode a FROM clubs WHERE id = ?').get(cid).a) { const a = accounts(cid).get(uid); return { balance_cents: a ? a.balance_cents : 0, waiting_cents: a ? a.waiting_cents : 0 }; }
  return { balance_cents: 0 - db.prepare(`SELECT COALESCE(SUM(p.amount_cents), 0) c ${OPEN_PEN} AND p.receiver_id = ?`).get(cid, uid).c, waiting_cents: 0 };
}
const accountOnly = (req, res, next) => req.club.account_mode ? next() : res.status(400).json({ error: M(req, 'e_account_off') });
const centsOf = (v) => { const c = Math.round(Number(v)); return Number.isInteger(c) && c >= 1 && c <= 1000000 ? c : null; };
const depRow = (d) => ({ id: d.id, user_id: d.user_id, amount_cents: d.amount_cents, note: d.note, status: d.status,
  created_at: d.created_at, created_by_name: d.created_by_name, decided_at: d.decided_at, decided_by_name: d.decided_by_name });
const DEP_SELECT = `SELECT d.*, COALESCE(mc.display_name, uc.name) created_by_name, COALESCE(md.display_name, ud.name) decided_by_name
  FROM deposits d LEFT JOIN users uc ON uc.id = d.created_by LEFT JOIN memberships mc ON mc.club_id = d.club_id AND mc.user_id = d.created_by
  LEFT JOIN users ud ON ud.id = d.decided_by LEFT JOIN memberships md ON md.club_id = d.club_id AND md.user_id = d.decided_by`;

// Entfernte Personen, deren Konto nicht ausgeglichen ist
const isMember = (cid, uid) => !!db.prepare('SELECT 1 FROM memberships WHERE club_id = ? AND user_id = ?').get(cid, uid);
const formerOpen = (cid) => {
  const here = new Set(db.prepare('SELECT user_id FROM memberships WHERE club_id = ?').all(cid).map((m) => m.user_id));
  return [...accounts(cid)].filter(([id, a]) => !here.has(id) && (a.balance_cents || a.waiting_cents)).map(([id, a]) => ({ id, name: mName(cid, id), balance_cents: a.balance_cents, waiting_cents: a.waiting_cents }))
    .sort((a, b) => a.name.localeCompare(b.name));
};
// Admins erreichen auch die Konten entfernter Personen, alle anderen nur die der Mitglieder
const hasAccount = (req, uid) => isMember(req.club.id, uid) || (!!req.club.is_admin && accounts(req.club.id).has(uid));
club.get('/accounts/former', accountOnly, adminOnly, (req, res) => res.json(formerOpen(req.club.id)));
// Verlauf eines Kontos: offene Einträge und Einzahlungen, neueste zuerst
club.get('/accounts/:uid', accountOnly, (req, res) => {
  const uid = Number(req.params.uid), cid = req.club.id;
  if (!hasAccount(req, uid)) return res.status(404).json({ error: M(req, 'e_member_nf') });
  const pens = db.prepare(`SELECT p.id, p.created_at, p.type_name, p.quantity, p.amount_cents, p.giver_id, p.tablet_id ${OPEN_PEN} AND p.receiver_id = ? ORDER BY p.created_at DESC, p.id DESC`).all(cid, uid)
    .map(({ giver_id, tablet_id, ...p }) => ({ ...p, ...(tablet_id ? { tablet: true } : giver_id !== uid ? { by: mName(cid, giver_id) } : {}) }));
  const deps = db.prepare(`${DEP_SELECT} WHERE d.club_id = ? AND d.user_id = ? ORDER BY d.created_at DESC, d.id DESC`).all(cid, uid).map(depRow);
  res.json({ ...(accounts(cid).get(uid) || { balance_cents: 0, open_cents: 0, deposit_cents: 0, waiting_cents: 0, open_count: 0 }), name: mName(cid, uid), ...(isMember(cid, uid) ? {} : { former: true }), entries: pens, deposits: deps });
});
// Offene Einzahlungsmeldungen der Gruppe (für Admins)
club.get('/deposits/pending', accountOnly, adminOnly, (req, res) => {
  res.json(db.prepare(`${DEP_SELECT.replace('SELECT d.*,', 'SELECT d.*, COALESCE(mu.display_name, uu.name) user_name,')}
    LEFT JOIN users uu ON uu.id = d.user_id LEFT JOIN memberships mu ON mu.club_id = d.club_id AND mu.user_id = d.user_id
    WHERE d.club_id = ? AND d.status = 'pending' ORDER BY d.created_at`).all(req.club.id).map((d) => ({ ...depRow(d), user_name: d.user_name })));
});
// Einzahlung: Admins buchen für jede Person sofort (bestätigt), alle anderen melden für sich selbst (wartet auf Bestätigung)
club.post('/deposits', accountOnly, jsonOnly, (req, res) => {
  const cents = centsOf(req.body.amount_cents);
  if (!cents) return res.status(400).json({ error: M(req, 'e_amount') });
  const admin = !!req.club.is_admin;
  const uid = admin && req.body.user_id ? Number(req.body.user_id) : req.user.id;
  if (!hasAccount(req, uid)) return res.status(404).json({ error: M(req, 'e_member_nf') });
  const note = clean(req.body.note, 80) || null, t = iso();
  const info = db.prepare('INSERT INTO deposits (club_id, user_id, amount_cents, note, status, created_by, created_at, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(req.club.id, uid, cents, note, admin ? 'confirmed' : 'pending', req.user.id, t, admin ? req.user.id : null, admin ? t : null);
  logEvent(req.club.id, admin ? 'deposit_add' : 'deposit_report', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, uid), amount_cents: cents, detail: note });
  res.json({ ok: true, id: info.lastInsertRowid, status: admin ? 'confirmed' : 'pending' });
});
// Guthaben auszahlen (nur Admins, höchstens das vorhandene Guthaben): gespeichert als Einzahlung mit negativem Betrag
club.post('/accounts/:uid/payout', accountOnly, adminOnly, jsonOnly, (req, res) => {
  const uid = Number(req.params.uid), cents = centsOf(req.body.amount_cents), t = iso();
  if (!cents) return res.status(400).json({ error: M(req, 'e_amount') });
  if (!hasAccount(req, uid)) return res.status(404).json({ error: M(req, 'e_member_nf') });
  if (cents > (accounts(req.club.id).get(uid) || { balance_cents: 0 }).balance_cents) return res.status(400).json({ error: M(req, 'e_payout_max') });
  const note = clean(req.body.note, 80) || null;
  const info = db.prepare("INSERT INTO deposits (club_id, user_id, amount_cents, note, status, created_by, created_at, decided_by, decided_at) VALUES (?, ?, ?, ?, 'confirmed', ?, ?, ?, ?)")
    .run(req.club.id, uid, -cents, note, req.user.id, t, req.user.id, t);
  logEvent(req.club.id, 'payout_add', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, uid), amount_cents: cents, detail: note });
  res.json({ ok: true, id: info.lastInsertRowid });
});
// Offenen Betrag einer entfernten Person ausbuchen: ihr Konto steht danach auf null, der Kassenstand ändert sich nicht.
// Eigener Status, damit das Kassenbuch (nur 'confirmed') ihn nicht als Geld zählt.
club.post('/accounts/:uid/writeoff', accountOnly, adminOnly, jsonOnly, (req, res) => {
  const uid = Number(req.params.uid), cid = req.club.id, t = iso(), a = accounts(cid).get(uid);
  if (isMember(cid, uid)) return res.status(400).json({ error: M(req, 'e_not_former') });
  if (!a) return res.status(404).json({ error: M(req, 'e_member_nf') });
  if (!a.balance_cents || req.body.balance_cents !== a.balance_cents) return res.status(400).json({ error: M(req, 'e_changed') });
  db.prepare("INSERT INTO deposits (club_id, user_id, amount_cents, note, status, created_by, created_at, decided_by, decided_at) VALUES (?, ?, ?, NULL, 'writeoff', ?, ?, ?, ?)")
    .run(cid, uid, -a.balance_cents, req.user.id, t, req.user.id, t);
  logEvent(cid, 'writeoff_add', mName(cid, req.user.id), { receiver_name: mName(cid, uid), amount_cents: a.balance_cents });
  res.json({ ok: true });
});
// Admin: gemeldete Einzahlung bestätigen oder ablehnen
club.post('/deposits/:id/:decision(confirm|reject)', accountOnly, adminOnly, jsonOnly, (req, res) => {
  const d = db.prepare('SELECT * FROM deposits WHERE id = ? AND club_id = ?').get(Number(req.params.id), req.club.id);
  if (!d) return res.status(404).json({ error: M(req, 'e_nf') });
  if (d.status !== 'pending') return res.status(400).json({ error: M(req, 'e_deposit_done') });
  const ok = req.params.decision === 'confirm';
  db.prepare('UPDATE deposits SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(ok ? 'confirmed' : 'rejected', req.user.id, iso(), d.id);
  logEvent(req.club.id, ok ? 'deposit_confirm' : 'deposit_reject', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, d.user_id), amount_cents: d.amount_cents });
  res.json({ ok: true });
});
// Löschen: eigene offene Meldung zurückziehen, oder als Admin eine Einzahlung entfernen (Korrektur)
club.delete('/deposits/:id', accountOnly, jsonOnly, (req, res) => {
  const d = db.prepare('SELECT * FROM deposits WHERE id = ? AND club_id = ?').get(Number(req.params.id), req.club.id);
  if (!d) return res.status(404).json({ error: M(req, 'e_nf') });
  if (!req.club.is_admin && !(d.status === 'pending' && d.created_by === req.user.id)) return res.status(403).json({ error: M(req, 'e_admin_only') });
  db.prepare('DELETE FROM deposits WHERE id = ?').run(d.id);
  logEvent(req.club.id, d.status === 'writeoff' ? 'writeoff_delete' : d.amount_cents < 0 ? 'payout_delete' : 'deposit_delete', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, d.user_id), amount_cents: Math.abs(d.amount_cents), detail: d.status });
  res.json({ ok: true });
});

// ---- Kassenbuch ----
const cashOnly = (req, res, next) => req.club.cashbook ? next() : res.status(400).json({ error: M(req, 'e_cash_off') });
const cashEdit = (req, res, next) => req.club.is_admin || req.club.is_treasurer ? next() : res.status(403).json({ error: M(req, 'e_cash_perm') });
function cashState(cid) {
  const c = db.prepare('SELECT account_mode, cashbook_since, cash_both FROM clubs WHERE id = ?').get(cid);
  const since = c.cashbook_since || '1970-01-01';
  // Einzahlungen mit negativem Betrag sind Auszahlungen von Guthaben.
  // Einnahmen: bestätigte Einzahlungen (Konto-Modus) bzw. als bezahlt markierte Zeiträume (Zeitraum-Modus), jeweils ab Start
  const deposits = c.account_mode
    ? db.prepare(`SELECT d.id, 'deposit' kind, d.amount_cents, COALESCE(d.decided_at, d.created_at) at, COALESCE(m.display_name, u.name) who, d.note
        FROM deposits d JOIN users u ON u.id = d.user_id LEFT JOIN memberships m ON m.club_id = d.club_id AND m.user_id = d.user_id
        WHERE d.club_id = ? AND d.status = 'confirmed' AND COALESCE(d.decided_at, d.created_at) >= ?`).all(cid, since)
    : [];
  const payments = !c.account_mode || c.cash_both
    ? db.prepare(`SELECT sp.season_id * 1000000 + sp.user_id id, 'payment' kind, (SELECT COALESCE(SUM(p.amount_cents), 0) FROM penalties p WHERE p.season_id = sp.season_id AND p.receiver_id = sp.user_id) amount_cents,
        sp.paid_at at, COALESCE(m.display_name, u.name) who, s.name note
        FROM season_payments sp JOIN seasons s ON s.id = sp.season_id JOIN users u ON u.id = sp.user_id
        LEFT JOIN memberships m ON m.club_id = s.club_id AND m.user_id = sp.user_id WHERE s.club_id = ? AND sp.paid_at >= ?`).all(cid, since)
    : [];
  const income = [...deposits.filter((d) => d.amount_cents >= 0), ...payments];
  const payouts = deposits.filter((d) => d.amount_cents < 0).map((d) => ({ ...d, kind: 'payout', amount_cents: -d.amount_cents }));
  const manual = db.prepare(`SELECT e.*, COALESCE(m.display_name, u.name) who FROM cash_entries e LEFT JOIN users u ON u.id = e.created_by
    LEFT JOIN memberships m ON m.club_id = e.club_id AND m.user_id = e.created_by WHERE e.club_id = ?`).all(cid);
  const sum = (a) => a.reduce((x, y) => x + y.amount_cents, 0);
  // Einnahmen von Hand (z. B. Spenden) sind Ausgaben mit negativem Betrag: so stimmt der Kassenstand auch mit der vorigen Version
  for (const e of manual) if (e.kind === 'expense' && e.amount_cents < 0) { e.kind = 'income'; e.amount_cents = -e.amount_cents; }
  const opening = sum(manual.filter((e) => e.kind === 'opening')), expenses = sum(manual.filter((e) => e.kind === 'expense')) + sum(payouts), inc = sum(income) + sum(manual.filter((e) => e.kind === 'income'));
  const consumed = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) c FROM penalties WHERE club_id = ? AND created_at >= ?').get(cid, since).c;
  const counts = manual.filter((e) => e.kind === 'count').sort((a, b) => b.created_at.localeCompare(a.created_at));
  const entries = [
    ...[...income, ...payouts].map((i) => ({ id: null, kind: i.kind, amount_cents: i.amount_cents, date: i.at, who: i.who, note: i.note })),
    ...manual.map((e) => ({ id: e.id, kind: e.kind, amount_cents: e.amount_cents, expected_cents: e.expected_cents, date: e.entry_date, at: e.created_at, who: e.who, note: e.note })),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.at || '').localeCompare(String(a.at || '')));
  return { since: c.cashbook_since, balance_cents: opening + inc - expenses, opening_cents: opening, income_cents: inc, expense_cents: expenses, payout_cents: sum(payouts),
    consumed_cents: consumed, last_count: counts[0] ? { counted_cents: counts[0].amount_cents, expected_cents: counts[0].expected_cents, date: counts[0].entry_date, who: counts[0].who, note: counts[0].note } : null,
    entries: entries.slice(0, 300) };
}
club.get('/cash', cashOnly, (req, res) => res.json(cashState(req.club.id)));
// Ausgabe, Anfangsbestand oder Kassensturz erfassen
club.post('/cash', cashOnly, cashEdit, jsonOnly, (req, res) => {
  const kind = ['expense', 'income', 'opening', 'count'].includes(req.body.kind) ? req.body.kind : null;
  if (!kind) return res.status(400).json({ error: M(req, 'e_bad') });
  const c = typeof req.body.amount_cents === 'number' ? Math.round(req.body.amount_cents) : NaN; // fehlender Betrag ist nicht 0
  if (!(Number.isInteger(c) && c >= (kind === 'expense' || kind === 'income' ? 1 : 0) && c <= 10000000)) return res.status(400).json({ error: M(req, 'e_amount') });
  const note = clean(req.body.note, 80) || null;
  if ((kind === 'expense' || kind === 'income') && !note) return res.status(400).json({ error: M(req, 'e_cash_note') });
  const date = String(req.body.date || '').slice(0, 10) || iso().slice(0, 10);
  // Nur Tage, die es gibt (nicht 31.02.), und keine künftigen
  const real = /^20\d{2}-\d{2}-\d{2}$/.test(date) && !isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
  if (!real || date > new Date().toLocaleDateString('sv-SE', { timeZone: TZ })) return res.status(400).json({ error: M(req, 'e_date') });
  const expected = kind === 'count' ? cashState(req.club.id).balance_cents : null;
  // Hat inzwischen jemand gebucht, stimmt die angezeigte Differenz nicht mehr
  if (kind === 'count' && req.body.fix === true && req.body.expected_cents !== undefined && req.body.expected_cents !== expected) return res.status(409).json({ error: M(req, 'e_changed'), expected_cents: expected });
  // Es gibt nur einen Anfangsbestand: ein neuer ersetzt den bisherigen
  if (kind === 'opening') for (const e of db.prepare("SELECT * FROM cash_entries WHERE club_id = ? AND kind = 'opening'").all(req.club.id)) {
    db.prepare('DELETE FROM cash_entries WHERE id = ?').run(e.id);
    logEvent(req.club.id, 'cash_delete', mName(req.club.id, req.user.id), { amount_cents: e.amount_cents, detail: JSON.stringify({ kind: e.kind, note: e.note }) });
  }
  const ins = db.prepare('INSERT INTO cash_entries (club_id, kind, amount_cents, expected_cents, note, entry_date, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const me = mName(req.club.id, req.user.id), diff = kind === 'count' ? c - expected : 0, fix = diff !== 0 && req.body.fix === true;
  const id = db.transaction(() => {
    const nr = ins.run(req.club.id, kind === 'income' ? 'expense' : kind, kind === 'income' ? -c : c, expected, fix ? M(req, 'cash_fixed') : note, date, req.user.id, iso()).lastInsertRowid;
    logEvent(req.club.id, 'cash_' + kind, me, { amount_cents: c, detail: kind === 'count' ? JSON.stringify({ expected }) : note });
    // Differenz ausbuchen: eine Buchung über den Unterschied, danach stimmt das Soll mit dem gezählten Geld überein
    if (fix) {
      ins.run(req.club.id, 'expense', -diff, null, M(req, 'cash_fix_note'), date, req.user.id, iso());
      logEvent(req.club.id, diff > 0 ? 'cash_income' : 'cash_expense', me, { amount_cents: Math.abs(diff), detail: M(req, 'cash_fix_note') });
    }
    return nr;
  })();
  res.json({ ok: true, id, ...(kind === 'count' ? { expected_cents: expected, diff_cents: diff, ...(fix ? { fixed: true } : {}) } : {}) });
});
club.delete('/cash/:id', cashOnly, cashEdit, jsonOnly, (req, res) => {
  const e = db.prepare('SELECT * FROM cash_entries WHERE id = ? AND club_id = ?').get(Number(req.params.id), req.club.id);
  if (!e) return res.status(404).json({ error: M(req, 'e_nf') });
  db.prepare('DELETE FROM cash_entries WHERE id = ?').run(e.id);
  logEvent(req.club.id, 'cash_delete', mName(req.club.id, req.user.id), { amount_cents: Math.abs(e.amount_cents), detail: JSON.stringify({ kind: e.amount_cents < 0 ? 'income' : e.kind, note: e.note }) });
  res.json({ ok: true });
});
// Rolle Kassier vergeben oder entziehen (nur Admins)
club.put('/users/:id/treasurer', adminOnly, jsonOnly, (req, res) => {
  const id = Number(req.params.id), make = req.body.is_treasurer ? 1 : 0;
  if (!db.prepare('SELECT 1 FROM memberships WHERE club_id = ? AND user_id = ?').get(req.club.id, id)) return res.status(404).json({ error: M(req, 'e_member_nf') });
  db.prepare('UPDATE memberships SET is_treasurer = ? WHERE club_id = ? AND user_id = ?').run(make, req.club.id, id);
  logEvent(req.club.id, make ? 'treasurer_on' : 'treasurer_off', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, id) });
  res.json({ ok: true });
});

club.put('/users/:id/admin', adminOnly, jsonOnly, (req, res) => {
  const id = Number(req.params.id), make = req.body.is_admin ? 1 : 0;
  const m = db.prepare('SELECT 1 FROM memberships WHERE club_id = ? AND user_id = ?').get(req.club.id, id);
  if (!m) return res.status(404).json({ error: M(req, 'e_member_nf') });
  if (make && db.prepare('SELECT pending FROM users WHERE id = ?').get(id).pending) return res.status(400).json({ error: M(req, 'e_admin_pending', { name: mName(req.club.id, id) }) });
  if (!make && otherAdmins(req.club.id, id) === 0) return res.status(400).json({ error: M(req, 'e_one_admin') });
  db.prepare('UPDATE memberships SET is_admin = ? WHERE club_id = ? AND user_id = ?').run(make, req.club.id, id);
  logEvent(req.club.id, make ? 'admin_on' : 'admin_off', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, id) });
  res.json({ ok: true });
});

// Entfernen (Admin) oder Verlassen (jedes Mitglied für sich selbst). Eingetragene Strafen bleiben bestehen.
club.delete('/users/:id', jsonOnly, (req, res) => {
  const id = Number(req.params.id);
  if (id !== req.user.id && !req.club.is_admin) return res.status(403).json({ error: M(req, 'e_admin_only') });
  const m = db.prepare('SELECT is_admin FROM memberships WHERE club_id = ? AND user_id = ?').get(req.club.id, id);
  if (!m) return res.status(404).json({ error: M(req, 'e_member_nf') });
  if (m.is_admin && otherAdmins(req.club.id, id) === 0) return res.status(400).json({ error: M(req, 'e_one_admin') });
  // Offenes Geld nicht stillschweigend verschwinden lassen: erst nach ausdrücklicher Bestätigung, der Betrag steht dann im Protokoll
  const open = openMoney(req.club.id, id);
  if ((open.balance_cents || open.waiting_cents) && req.body.force !== true) return res.status(409).json({ error: M(req, 'e_open_balance', { name: mName(req.club.id, id) }), ...open });
  logEvent(req.club.id, id === req.user.id ? 'member_leave' : 'member_remove', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, id), ...(open.balance_cents ? { amount_cents: open.balance_cents } : {}), ...(open.waiting_cents ? { detail: String(open.waiting_cents) } : {}) });
  rememberNames(id);
  db.prepare('DELETE FROM memberships WHERE club_id = ? AND user_id = ?').run(req.club.id, id);
  // Eine nicht angemeldete Person ohne weitere Mitgliedschaft: der persönliche Link wird ungültig
  const u = db.prepare('SELECT pending FROM users WHERE id = ?').get(id);
  if (u && u.pending && !db.prepare('SELECT 1 FROM memberships WHERE user_id = ?').get(id)) {
    db.prepare('UPDATE users SET claim_code = NULL WHERE id = ?').run(id);
  }
  // Auf Wunsch gleich einen neuen Einladungscode, damit die Person nicht mit dem alten zurückkommt
  const renew = req.body.new_invite === true && !!req.club.is_admin && id !== req.user.id;
  if (renew) renewInvite(req);
  res.json({ ok: true, ...(renew ? { new_invite: true } : {}) });
});

// Personen ohne Anmeldung: Admin trägt eine Person nur mit Namen ein. Sie bekommt einen persönlichen Anmeldelink
// (/?claim=CODE); wer ihn einlöst, wird mit dieser Person verknüpft.
const newClaim = () => crypto.randomBytes(12).toString('base64url');
const pendingMember = (cid, id) => db.prepare(`SELECT u.* FROM memberships m JOIN users u ON u.id = m.user_id
  WHERE m.club_id = ? AND u.id = ? AND u.pending = 1`).get(cid, id);
club.post('/people', adminOnly, jsonOnly, (req, res) => {
  const name = clean(req.body.name, 40);
  if (!name) return res.status(400).json({ error: M(req, 'e_name_empty') });
  const code = newClaim();
  const id = db.transaction(() => {
    const info = db.prepare('INSERT INTO users (email, name, created_at, pending, claim_code) VALUES (?, ?, ?, 1, ?)')
      .run(`person-${crypto.randomBytes(6).toString('hex')}@platzhalter.invalid`, name, iso(), code);
    db.prepare('INSERT INTO memberships (club_id, user_id, is_admin, joined_at, guest) VALUES (?, ?, 0, ?, ?)').run(req.club.id, info.lastInsertRowid, iso(), req.club.games && req.body.guest === true ? 1 : 0);
    return info.lastInsertRowid;
  })();
  logEvent(req.club.id, 'person_add', mName(req.club.id, req.user.id), { receiver_name: name });
  res.json({ id, claim_code: code });
});
// Admin ändert den Namen eines Mitglieds, nur für diese Gruppe
club.patch('/people/:id', adminOnly, jsonOnly, (req, res) => {
  const u = db.prepare('SELECT u.* FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.club_id = ? AND u.id = ?').get(req.club.id, Number(req.params.id));
  if (!u) return res.status(404).json({ error: M(req, 'e_member_nf') });
  // Gast oder normales Mitglied (zahlt Einsätze und Runden mit); Gast geht nur, solange die Person nicht angemeldet ist
  if (typeof req.body.guest === 'boolean') {
    const g = req.body.guest && u.pending && req.club.games ? 1 : 0;
    db.prepare('UPDATE memberships SET guest = ?, tablet_hidden = 0 WHERE club_id = ? AND user_id = ?').run(g, req.club.id, u.id);
    if (req.body.name === undefined) return res.json({ ok: true });
  }
  const name = clean(req.body.name, 40);
  if (!name) return res.status(400).json({ error: M(req, 'e_name_empty') });
  // gilt nur in dieser Gruppe; entspricht der Name dem Kontonamen, wird der Gruppenname wieder aufgehoben
  const oldName = mName(req.club.id, u.id);
  rememberNames(u.id);
  db.prepare('UPDATE memberships SET display_name = ? WHERE club_id = ? AND user_id = ?').run(name === u.name ? null : name, req.club.id, u.id);
  if (oldName !== name) logEvent(req.club.id, 'rename', mName(req.club.id, req.user.id), { receiver_name: name, detail: oldName });
  res.json({ ok: true });
});
club.post('/people/:id/claim', adminOnly, jsonOnly, (req, res) => {
  const u = pendingMember(req.club.id, Number(req.params.id));
  if (!u) return res.status(404).json({ error: M(req, 'e_member_nf') });
  const code = newClaim();
  db.prepare('UPDATE users SET claim_code = ? WHERE id = ?').run(code, u.id);
  logEvent(req.club.id, 'claim_new', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, u.id) });
  res.json({ claim_code: code });
});

// Strafenkatalog
const kindOf = (k) => (k === 'drink' || k === 'fine' ? k : null);
const parseType = (b) => {
  const name = clean(b.name, 60), cents = Number(b.amount_cents);
  return name && Number.isInteger(cents) && cents >= 0 && cents <= 1000000 ? { name, cents } : null;
};
club.get('/penalty-types', (req, res) => {
  const all = req.club.is_admin && req.query.all === '1';
  res.json(db.prepare(`SELECT id, name, amount_cents, active${req.club.games ? ", COALESCE(kind, 'fine') AS kind" : ''} FROM penalty_types WHERE club_id = ? ${all ? '' : 'AND active = 1'} ORDER BY name COLLATE NOCASE`).all(req.club.id));
});
club.post('/penalty-types', adminOnly, jsonOnly, (req, res) => {
  const t = parseType(req.body);
  if (!t) return res.status(400).json({ error: M(req, 'e_name_amount') });
  db.prepare('INSERT INTO penalty_types (club_id, name, amount_cents, kind) VALUES (?, ?, ?, ?)').run(req.club.id, t.name, t.cents, kindOf(req.body.kind));
  logEvent(req.club.id, 'type_add', mName(req.club.id, req.user.id), { type_name: t.name, amount_cents: t.cents });
  res.json({ ok: true });
});
club.put('/penalty-types/:id', adminOnly, jsonOnly, (req, res) => {
  const t = parseType(req.body);
  if (!t) return res.status(400).json({ error: M(req, 'e_name_amount') });
  const old = db.prepare('SELECT * FROM penalty_types WHERE id = ? AND club_id = ?').get(Number(req.params.id), req.club.id);
  if (!old) return res.status(404).json({ error: M(req, 'e_nf') });
  const active = req.body.active === false ? 0 : 1;
  db.prepare('UPDATE penalty_types SET name = ?, amount_cents = ?, active = ?, kind = ? WHERE id = ?').run(t.name, t.cents, active, kindOf(req.body.kind) || old.kind, old.id);
  const actor = mName(req.club.id, req.user.id);
  if (old.name !== t.name || old.amount_cents !== t.cents)
    logEvent(req.club.id, 'type_edit', actor, { type_name: t.name, amount_cents: t.cents, detail: JSON.stringify({ n: old.name, c: old.amount_cents }) });
  if (old.active !== active) logEvent(req.club.id, active ? 'type_show' : 'type_hide', actor, { type_name: t.name });
  res.json({ ok: true });
});

// Name einer Person in einer Gruppe (Anzeigename der Gruppe, sonst Kontoname)
const mName = (cid, uid) => (db.prepare('SELECT COALESCE(m.display_name, u.name) AS n FROM users u LEFT JOIN memberships m ON m.user_id = u.id AND m.club_id = ? WHERE u.id = ?').get(cid, uid) || {}).n || 'Unbekannt';

// Strafen
const PEN_SELECT = `
  SELECT p.id, p.type_id, p.type_name, p.amount_cents, p.quantity, p.location, p.created_at, p.game_id,
         p.receiver_id, COALESCE(mr.display_name, r.name) AS receiver_name, p.giver_id, COALESCE(mg.display_name, g.name) AS giver_name
  FROM penalties p JOIN users r ON r.id = p.receiver_id JOIN users g ON g.id = p.giver_id
  LEFT JOIN memberships mr ON mr.club_id = p.club_id AND mr.user_id = p.receiver_id
  LEFT JOIN memberships mg ON mg.club_id = p.club_id AND mg.user_id = p.giver_id`;

// Die neuesten Einträge; mit ?limit= mehr davon („Ältere laden“)
const listLimit = (req, step) => Math.min(20 * step, Math.max(step, Math.round(Number(req.query.limit)) || 0));
club.get('/penalties', (req, res) => {
  res.json(db.prepare(`${PEN_SELECT} WHERE p.club_id = ? AND p.season_id = ? ORDER BY p.created_at DESC, p.id DESC LIMIT ?`)
    .all(req.club.id, currentSeason(req.club.id).id, listLimit(req, 1000)));
});

function learnQuick(cid, uid, typeId) {
  const m = db.prepare('SELECT m.quick_type_id q, c.default_type_id d FROM memberships m JOIN clubs c ON c.id = m.club_id WHERE m.club_id = ? AND m.user_id = ?').get(cid, uid) || {};
  const cur = m.q || m.d || (db.prepare('SELECT id FROM penalty_types WHERE club_id = ? AND active = 1 ORDER BY name COLLATE NOCASE LIMIT 1').get(cid) || {}).id;
  const last = db.prepare('SELECT type_id FROM penalties WHERE club_id = ? AND receiver_id = ? AND type_id IS NOT NULL ORDER BY id DESC LIMIT 4').all(cid, uid);
  if (last.length === 4 && last.every((x) => x.type_id === typeId) && typeId !== cur)
    db.prepare('UPDATE memberships SET quick_type_id = ? WHERE club_id = ? AND user_id = ?').run(typeId, cid, uid);
}
club.post('/penalties', jsonOnly, (req, res) => {
  const receiver = db.prepare('SELECT user_id FROM memberships WHERE club_id = ? AND user_id = ?').get(req.club.id, Number(req.body.receiver_id));
  const type = db.prepare('SELECT * FROM penalty_types WHERE id = ? AND club_id = ? AND active = 1').get(Number(req.body.type_id), req.club.id);
  if (!receiver || !type) return res.status(400).json({ error: M(req, 'e_person_type') });
  if (isGuest(req.club.id, receiver.user_id)) return res.status(400).json({ error: M(req, 'e_guest_pay', { name: mName(req.club.id, receiver.user_id) }) });
  const recvPending = !!db.prepare('SELECT 1 FROM users WHERE id = ? AND pending = 1').get(receiver.user_id);
  if (req.club.self_only && receiver.user_id !== req.user.id && !(recvPending && req.club.is_admin))
    return res.status(403).json({ error: M(req, 'e_self_only', { items: req.club.term_items }) });
  const qty = req.body.quantity === undefined ? 1 : Number(req.body.quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) return res.status(400).json({ error: M(req, 'e_qty') });
  const location = clean(req.body.location, 100) || null;
  // Name und Betrag werden als Momentaufnahme gespeichert, spätere Katalogänderungen verändern alte Einträge nicht.
  const ins = db.prepare(`INSERT INTO penalties (club_id, season_id, receiver_id, giver_id, type_id, type_name, amount_cents, quantity, location, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.club.id, currentSeason(req.club.id).id, receiver.user_id, req.user.id, type.id, type.name, type.amount_cents * qty, qty, location, iso());
  logEvent(req.club.id, 'add', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, receiver.user_id), giver_name: mName(req.club.id, req.user.id), type_name: type.name, quantity: qty, amount_cents: type.amount_cents * qty, location });

  // Ein-Tipp-Art lernen: wählt die Person mehr als 3× hintereinander eine andere Art als die bisherige, wird diese ihre neue Ein-Tipp-Art
  if (req.club.self_only && receiver.user_id === req.user.id) learnQuick(req.club.id, req.user.id, type.id);
  res.json({ ok: true, id: ins.lastInsertRowid });
});

// Eintrag ändern (Art, Anzahl, Ort): nur im laufenden Zeitraum, nur durch die eintragende Person oder einen Admin
// Beim Konto pro Person wären alte Einträge ein Weg zu Guthaben: Mitglieder ändern und löschen nur 48 Stunden lang, danach nur Admins
const tooLate = (req, at) => !!req.club.account_mode && !req.club.is_admin && now() - Date.parse(at) > 48 * 3600 * 1000;
club.put('/penalties/:id', jsonOnly, (req, res) => {
  const p = db.prepare('SELECT * FROM penalties WHERE id = ? AND club_id = ?').get(Number(req.params.id), req.club.id);
  if (!p) return res.status(404).json({ error: M(req, 'e_nf') });
  if (p.season_id !== currentSeason(req.club.id).id) return res.status(403).json({ error: M(req, 'e_edit_archived') });
  if (p.game_id) return res.status(400).json({ error: M(req, 'e_game_entry') });
  if (p.giver_id !== req.user.id && !req.club.is_admin) return res.status(403).json({ error: M(req, 'e_edit_perm') });
  if (tooLate(req, p.created_at)) return res.status(403).json({ error: M(req, 'e_late') });
  const qty = req.body.quantity === undefined ? p.quantity : Number(req.body.quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) return res.status(400).json({ error: M(req, 'e_qty') });
  const location = req.body.location === undefined ? p.location : (clean(req.body.location, 100) || null);
  let typeId = p.type_id, typeName = p.type_name, unit = p.amount_cents / p.quantity;
  if (req.body.type_id !== undefined && Number(req.body.type_id) !== p.type_id) {
    const type = db.prepare('SELECT * FROM penalty_types WHERE id = ? AND club_id = ? AND active = 1').get(Number(req.body.type_id), req.club.id);
    if (!type) return res.status(400).json({ error: M(req, 'e_person_type') });
    typeId = type.id; typeName = type.name; unit = type.amount_cents;
  }
  const amount = Math.round(unit * qty);
  db.prepare('UPDATE penalties SET type_id = ?, type_name = ?, quantity = ?, amount_cents = ?, location = ? WHERE id = ?').run(typeId, typeName, qty, amount, location, p.id);
  logEvent(req.club.id, 'edit', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, p.receiver_id), giver_name: mName(req.club.id, p.giver_id),
    type_name: typeName, quantity: qty, amount_cents: amount, location, detail: JSON.stringify({ n: p.type_name, q: p.quantity, c: p.amount_cents, l: p.location }) });
  res.json({ ok: true });
});

club.delete('/penalties/:id', jsonOnly, (req, res) => {
  const p = db.prepare('SELECT * FROM penalties WHERE id = ? AND club_id = ?').get(Number(req.params.id), req.club.id);
  if (!p) return res.status(404).json({ error: M(req, 'e_nf') });
  if (p.season_id !== currentSeason(req.club.id).id)
    return res.status(403).json({ error: M(req, 'e_archived') });
  if (p.game_id) return res.status(400).json({ error: M(req, 'e_game_entry') });
  if (p.giver_id !== req.user.id && !req.club.is_admin)
    return res.status(403).json({ error: M(req, 'e_del_perm') });
  if (tooLate(req, p.created_at)) return res.status(403).json({ error: M(req, 'e_late') });
  db.prepare('DELETE FROM penalties WHERE id = ?').run(p.id);
  logEvent(req.club.id, 'delete', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, p.receiver_id), giver_name: mName(req.club.id, p.giver_id), type_name: p.type_name, quantity: p.quantity, amount_cents: p.amount_cents, location: p.location });
  res.json({ ok: true });
});

// Protokoll: wer hat wann was eingetragen, gelöscht oder abgerechnet (für alle Mitglieder sichtbar)
// ---------- Tablets verwalten (Admins) ----------
// Nur für Gruppen mit Getränken: jede Person trägt selbst ein, oder Spiele sind an (dann nur die Getränke im Katalog)
const tabletOk = (c) => !!(c.self_only || c.games);
club.get('/tablets', adminOnly, (req, res) => res.json(db.prepare('SELECT id, device, created_at, last_seen, code_expires, token_hash FROM tablets WHERE club_id = ? AND (token_hash IS NOT NULL OR code_expires > ?) ORDER BY id').all(req.club.id, now())
  .map((x) => ({ id: x.id, device: x.device, created_at: x.created_at, last_seen: x.last_seen ? new Date(x.last_seen).toISOString() : null, active: !!x.token_hash, expires_at: x.token_hash ? null : new Date(x.code_expires).toISOString() }))));
club.post('/tablets', adminOnly, jsonOnly, wrap(async (req, res) => {
  if (!tabletOk(req.club)) return res.status(400).json({ error: M(req, 'e_tablet_group') });
  db.prepare('DELETE FROM tablets WHERE token_hash IS NULL AND code_expires <= ?').run(now());
  if (db.prepare('SELECT COUNT(*) n FROM tablets WHERE club_id = ?').get(req.club.id).n >= 10) return res.status(400).json({ error: M(req, 'e_tablet_limit') });
  const code = crypto.randomBytes(24).toString('base64url');
  // Der Code steht hinter dem #: so gelangt er weder in Server- noch in Proxy-Logs
  const link = `${BASE_URL}/tablet#${langOf(req)}.${code}`;
  const qr = await QRCode.toString(link, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#000000', light: '#ffffff' } });
  db.prepare('INSERT INTO tablets (club_id, code_hash, code_expires, created_at) VALUES (?, ?, ?, ?)').run(req.club.id, sha(code), now() + 24 * 3600 * 1000, iso());
  logEvent(req.club.id, 'tablet_add', mName(req.club.id, req.user.id));
  res.json({ link, qr });
}));
club.delete('/tablets/:id', adminOnly, jsonOnly, (req, res) => {
  if (!db.prepare('DELETE FROM tablets WHERE id = ? AND club_id = ?').run(Number(req.params.id), req.club.id).changes) return res.status(404).json({ error: M(req, 'e_nf') });
  logEvent(req.club.id, 'tablet_remove', mName(req.club.id, req.user.id));
  res.json({ ok: true });
});

// ---------- Spiele ----------
const gamesOnly = (req, res, next) => (req.club.games ? next() : res.status(404).json({ error: M(req, 'e_nf') }));
// Mit drei Darts und Doppel-Aus nicht erreichbar
const NO_FINISH = [159, 162, 163, 165, 166, 168, 169];
const gameGroups = (cid) => db.prepare('SELECT id, name, icon FROM game_groups WHERE club_id = ? ORDER BY pos, id').all(cid);
const gameTypes = (cid) => db.prepare(`SELECT t.id, t.name, t.x01, t.active, t.kind, t.group_id FROM game_types t LEFT JOIN game_groups g ON g.id = t.group_id
  WHERE t.club_id = ? ORDER BY g.pos, g.id, t.pos, t.id`).all(cid).map((x) => ({ ...x, x01: !!x.x01, active: !!x.active }));
const typeUsed = (cid, id) => !!db.prepare('SELECT 1 FROM games WHERE club_id = ? AND type_id = ? LIMIT 1').get(cid, id);
club.get('/games', gamesOnly, (req, res) => {
  const cid = req.club.id, names = {}, players = new Map(), title = new Map(gameTypes(cid).map((x) => [x.id, x.name]));
  for (const p of db.prepare('SELECT * FROM game_players WHERE club_id = ? ORDER BY place, rowid').all(cid)) {
    if (!players.has(p.game_id)) players.set(p.game_id, []);
    players.get(p.game_id).push(p);
    if (!(p.user_id in names)) names[p.user_id] = mName(cid, p.user_id);
  }
  const used = new Set(db.prepare('SELECT DISTINCT type_id FROM games WHERE club_id = ?').all(cid).map((x) => x.type_id)), groups = gameGroups(cid);
  res.json({
    names, groups,
    types: gameTypes(cid).map((x) => ({ ...x, used: used.has(x.id) })),
    // Fertige Kategorien, die noch fehlen (für die Pflegeseite)
    ...(req.club.is_admin ? { kits: Object.entries(GAME_KITS).filter(([key, k]) => kitNew(cid, key, langOf(req)).length && !groups.some((g) => LANGS.some((l) => lc(k[l][0]) === lc(g.name)))).map(([key, k]) => {
      const l = langOf(req); return { key, name: (k[l] || k.de)[0], games: kitNew(cid, key, l).map((x) => x[0]).join(', ') };
    }) } : {}),
    list: db.prepare('SELECT * FROM games WHERE club_id = ? ORDER BY id DESC').all(cid).map((g) => {
      const ps = players.get(g.id) || [];
      return { id: g.id, type_id: g.type_id, type_name: title.get(g.type_id) || g.type_name, kind: g.kind, payer: ps.some((p) => p.user_id === g.payer_id) ? g.payer_id : undefined, at: g.created_at, la: g.score_a, lb: g.score_b, stake_cents: g.stake_cents, round: g.round_name, by: g.created_by,
        a: ps.filter((p) => p.side === 'a').map((p) => p.user_id), b: ps.filter((p) => p.side === 'b').map((p) => p.user_id),
        extra: Object.fromEntries(ps.filter((p) => p.n180 || p.finish).map((p) => [p.user_id, { n180: p.n180, fin: p.finish }])) };
    }),
  });
});
const isGuest = (cid, uid) => !!db.prepare('SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.club_id = ? AND m.user_id = ? AND m.guest = 1 AND u.pending = 1').get(cid, uid);
// Text fürs Protokoll
const gameText = (cid, name, a, b, la, lb, kind = 'side') => kind !== 'side' ? `${name}: ${[...a, ...b].map((u, i) => (kind === 'rank' || !i ? `${i + 1}. ` : '') + mName(cid, u)).join(', ')}` : `${name}: ${a.map((u) => mName(cid, u)).join(' & ')} ${la}:${lb} ${b.map((u) => mName(cid, u)).join(' & ')}`;
// Prüft ein Ergebnis; gilt für App und Tablet gleich. Liefert { error } oder { type, A, B, la, lb, all, extra }
function parseGame(cid, b) {
  const bad = (k) => ({ error: k });
  const type = db.prepare('SELECT * FROM game_types WHERE id = ? AND club_id = ? AND active = 1').get(Number(b.type_id), cid);
  if (!type) return bad('e_game_type');
  const member = db.prepare('SELECT 1 FROM memberships WHERE club_id = ? AND user_id = ?');
  // Mehrere Mitspieler: order nennt alle, der Sieger zuerst
  if (type.kind !== 'side') {
    const o = Array.isArray(b.order) ? b.order : [];
    if (o.length < 2 || o.length > 40 || new Set(o).size !== o.length || !o.every((u) => Number.isInteger(u) && member.get(cid, u))) return bad('e_game_order');
    return { type, A: [o[0]], B: o.slice(1), la: 1, lb: 0, all: o, extra: {} };
  }
  const A = Array.isArray(b.a) ? b.a : [], B = Array.isArray(b.b) ? b.b : [], all = [...A, ...B];
  if (!A.length || !B.length || all.length > 40 || new Set(all).size !== all.length || !all.every((u) => Number.isInteger(u) && member.get(cid, u))) return bad('e_game_sides');
  const ok = (n) => Number.isInteger(n) && n >= 0 && n <= 99;
  if (!ok(b.la) || !ok(b.lb) || (b.la === b.lb && type.x01)) return bad('e_game_score');
  // Unentschieden geht außer beim Darten. 0:0 nicht, das ist fast immer ein vergessenes Ergebnis
  if (b.la === b.lb && !b.la) return bad('e_game_zero');
  const extra = {};
  if (type.x01) for (const u of all) {
    const x = (b.extra && typeof b.extra === 'object' && b.extra[u]) || {}, n180 = x.n180 || 0, fin = x.fin || 0;
    if (!ok(n180) || !Number.isInteger(fin) || (fin && (fin < 2 || fin > 170 || NO_FINISH.includes(fin)))) return bad('e_game_extra');
    extra[u] = { n180, fin };
  }
  return { type, A, B, la: b.la, lb: b.lb, all, extra };
}
// Wer durch ein Spiel wie viel zahlt, fürs Protokoll: Summe und (im Feld location) die Aufteilung
const gameMoney = (cid, gid) => {
  const l = db.prepare('SELECT receiver_id u, SUM(amount_cents) c FROM penalties WHERE game_id = ? GROUP BY receiver_id ORDER BY MIN(id)').all(gid).filter((x) => x.c);
  return l.length ? { amount_cents: l.reduce((s, x) => s + x.c, 0), location: JSON.stringify(l.map((x) => [mName(cid, x.u), x.c])) } : {};
};
function insertGame(cid, { type, A, la, lb, all, extra }, { stake = 0, round = null, payer = null, by, tablet = null, at }) {
  const gid = Number(db.prepare('INSERT INTO games (club_id, type_id, type_name, score_a, score_b, stake_cents, round_name, created_by, created_at, tablet_id, kind, payer_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(cid, type.id, type.name, la, lb, stake, round, by, at, tablet, type.kind, payer).lastInsertRowid);
  const ip = db.prepare('INSERT INTO game_players (game_id, club_id, user_id, side, n180, finish, place) VALUES (?, ?, ?, ?, ?, ?, ?)');
  all.forEach((u, i) => ip.run(gid, cid, u, A.includes(u) ? 'a' : 'b', (extra[u] || {}).n180 || 0, (extra[u] || {}).fin || 0, type.kind === 'rank' ? i + 1 : 0));
  return gid;
}
function removeGame(g, actor) {
  const side = (x) => db.prepare('SELECT user_id FROM game_players WHERE game_id = ? AND side = ? ORDER BY place, rowid').all(g.id, x).map((p) => p.user_id);
  db.transaction(() => {
    logEvent(g.club_id, 'game_delete', actor, { detail: gameText(g.club_id, g.type_name, side('a'), side('b'), g.score_a, g.score_b, g.kind), ...gameMoney(g.club_id, g.id) });
    db.prepare('DELETE FROM penalties WHERE game_id = ?').run(g.id);
    db.prepare('DELETE FROM games WHERE id = ?').run(g.id);
  })();
}
// Gast anlegen, gleich für App und Tablet. Liefert { id } oder { error }
function addGuest(cid, raw, actor) {
  const name = clean(raw, 40);
  if (!name) return { error: 'e_name_empty' };
  const same = db.prepare('SELECT user_id AS id, tablet_hidden AS hidden FROM memberships WHERE club_id = ?').all(cid).find((x) => mName(cid, x.id).toLowerCase() === name.toLowerCase());
  if (same && !same.hidden) return { error: 'e_tablet_name', name };
  // Gleicher Name, nur ausgeblendet: wieder einblenden statt doppelt anlegen
  if (same) { db.prepare('UPDATE memberships SET tablet_hidden = 0 WHERE club_id = ? AND user_id = ?').run(cid, same.id); return { id: same.id, name: mName(cid, same.id) }; }
  if (db.prepare('SELECT COUNT(*) n FROM memberships WHERE club_id = ? AND guest = 1 AND tablet_hidden = 0').get(cid).n >= 50) return { error: 'e_tablet_guests' };
  const id = db.transaction(() => {
    const uid = Number(db.prepare('INSERT INTO users (email, name, created_at, pending, claim_code) VALUES (?, ?, ?, 1, ?)').run(`person-${crypto.randomBytes(6).toString('hex')}@platzhalter.invalid`, name, iso(), newClaim()).lastInsertRowid);
    db.prepare('INSERT INTO memberships (club_id, user_id, is_admin, joined_at, guest) VALUES (?, ?, 0, ?, 1)').run(cid, uid, iso());
    return uid;
  })();
  logEvent(cid, 'person_add', actor, { receiver_name: name });
  return { id, name };
}
// Jedes Mitglied darf beim Eintragen eines Spiels einen Gast anlegen
club.post('/guests', gamesOnly, jsonOnly, (req, res) => {
  const r = addGuest(req.club.id, req.body.name, mName(req.club.id, req.user.id));
  if (r.error) return res.status(400).json({ error: M(req, r.error, r) });
  res.json(r);
});
club.post('/games', gamesOnly, jsonOnly, (req, res) => {
  const cid = req.club.id, b = req.body, bad = (k) => res.status(400).json({ error: M(req, k) });
  const g = parseGame(cid, b);
  if (g.error) return bad(g.error);
  const { type, A, B, la, lb, all } = g;
  let drink = null;
  if (b.round_type_id) {
    drink = db.prepare("SELECT * FROM penalty_types WHERE id = ? AND club_id = ? AND active = 1 AND kind = 'drink'").get(Number(b.round_type_id), cid);
    if (!drink) return bad('e_person_type');
    if (la === lb) return bad('e_game_tie_round');
  }
  const stake = b.stake === true ? req.club.stake_cents : 0, at = iso(), sid = currentSeason(cid).id;
  const win = la > lb ? A : B;
  // Zwei Seiten: die Verlierer zahlen. Reihenfolge: der Letzte. Ein Sieger: wer angetippt wurde. Gäste zahlen nie.
  let lose = la > lb ? B : A, n = win.length;
  if (type.kind !== 'side') {
    const payer = type.kind === 'rank' ? all.at(-1) : b.payer;
    if (drink && !B.includes(payer)) return bad('e_game_payer');
    lose = [payer]; n = b.round_all === true ? all.length - 1 : 1;
    if (drink && isGuest(cid, payer)) drink = null;
  }
  const id = db.transaction(() => {
    const gid = insertGame(cid, g, { stake, round: drink ? (type.kind === 'side' ? '' : n + '× ') + drink.name : null, payer: drink && type.kind !== 'side' ? lose[0] : null, by: req.user.id, at });
    const book = db.prepare(`INSERT INTO penalties (club_id, season_id, receiver_id, giver_id, type_id, type_name, amount_cents, quantity, created_at, game_id)
      VALUES (?, ?, ?, ?, NULL, ?, ?, 1, ?, ?)`);
    // Gäste zahlen weder Einsatz noch Runde
    const guest = (u) => isGuest(cid, u);
    if (stake) for (const u of all) if (!guest(u)) book.run(cid, sid, u, req.user.id, M(req, 'game_stake', { type: type.name }), stake, at, gid);
    // Verlierer zahlen je ein Getränk pro Gewinner, auf den Cent genau aufgeteilt
    if (drink) {
      const total = drink.amount_cents * n, name = M(req, type.kind === 'side' ? 'game_round' : 'game_round_m', { type: type.name, drink: (n > 1 ? n + '× ' : '') + drink.name });
      lose.forEach((u, i) => !guest(u) && book.run(cid, sid, u, req.user.id, name, Math.floor(total / lose.length) + (i < total % lose.length ? 1 : 0), at, gid));
    }
    logEvent(cid, 'game_add', mName(cid, req.user.id), { detail: gameText(cid, type.name, A, B, la, lb, type.kind), ...gameMoney(cid, gid) });
    return gid;
  })();
  res.json({ ok: true, id });
});
// Auch bei ausgeschalteten Spielen: sonst ließen sich deren Buchungen nicht mehr entfernen
club.delete('/games/:id', jsonOnly, (req, res) => {
  const cid = req.club.id, g = db.prepare('SELECT * FROM games WHERE id = ? AND club_id = ?').get(Number(req.params.id), cid);
  if (!g) return res.status(404).json({ error: M(req, 'e_nf') });
  if (g.created_by !== req.user.id && !req.club.is_admin) return res.status(403).json({ error: M(req, 'e_game_perm') });
  if (tooLate(req, g.created_at) && db.prepare('SELECT 1 FROM penalties WHERE game_id = ?').get(g.id)) return res.status(403).json({ error: M(req, 'e_late') });
  if (db.prepare('SELECT 1 FROM penalties WHERE game_id = ? AND season_id != ?').get(g.id, currentSeason(cid).id)) return res.status(400).json({ error: M(req, 'e_game_archived') });
  removeGame(g, mName(cid, req.user.id));
  res.json({ ok: true });
});
// Pflege durch Admins: Kategorien und Spiele. Gelöscht wird nur, was keine Ergebnisse hat, alles andere lässt sich ausblenden.
const gameAdmin = [gamesOnly, adminOnly, jsonOnly];
const swapUp = (table, list, id) => db.transaction(() => {
  const i = list.indexOf(id); if (i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]];
  list.forEach((x, n) => db.prepare(`UPDATE ${table} SET pos = ? WHERE id = ?`).run(n + 1, x));
})();
const ownGroup = (cid, id) => db.prepare('SELECT * FROM game_groups WHERE id = ? AND club_id = ?').get(Number(id) || 0, cid);
const gameLog = (req, action, name) => logEvent(req.club.id, action, mName(req.club.id, req.user.id), { type_name: name });
club.post('/game-groups', ...gameAdmin, (req, res) => {
  const cid = req.club.id, bad = (k, p) => res.status(400).json({ error: M(req, k, p) });
  if (gameGroups(cid).length >= 30) return bad('e_game_many');
  if (Object.hasOwn(GAME_KITS, String(req.body.kit))) {
    const more = kitNew(cid, String(req.body.kit), langOf(req)).length;
    if (!more) return res.json({ ok: true });
    if (gameTypes(cid).length + more > 200) return bad('e_game_many');
    const name = db.transaction(() => addGameKit(cid, String(req.body.kit), langOf(req)))();
    gameLog(req, 'game_group_add', name); return res.json({ ok: true });
  }
  const name = clean(req.body.name, 40);
  if (!name) return bad('e_name_empty');
  if (groupNamed(cid, name)) return bad('e_game_name', { name });
  const id = addGroup(cid, name, GAME_ICONS.includes(req.body.icon) ? req.body.icon : 'games');
  gameLog(req, 'game_group_add', name);
  res.json({ ok: true, id });
});
club.put('/game-groups/:id', ...gameAdmin, (req, res) => {
  const cid = req.club.id, g = ownGroup(cid, req.params.id);
  if (!g) return res.status(404).json({ error: M(req, 'e_nf') });
  if (req.body.up === true) { swapUp('game_groups', gameGroups(cid).map((x) => x.id), g.id); return res.json({ ok: true }); }
  const name = 'name' in req.body ? clean(req.body.name, 40) : g.name, icon = GAME_ICONS.includes(req.body.icon) ? req.body.icon : g.icon;
  if (!name) return res.status(400).json({ error: M(req, 'e_name_empty') });
  if (groupNamed(cid, name, g.id)) return res.status(400).json({ error: M(req, 'e_game_name', { name }) });
  db.prepare('UPDATE game_groups SET name = ?, icon = ? WHERE id = ?').run(name, icon, g.id);
  if (name !== g.name) gameLog(req, 'game_group_edit', `${g.name} → ${name}`);
  res.json({ ok: true });
});
club.delete('/game-groups/:id', ...gameAdmin, (req, res) => {
  const cid = req.club.id, g = ownGroup(cid, req.params.id);
  if (!g) return res.status(404).json({ error: M(req, 'e_nf') });
  if (db.prepare('SELECT 1 FROM game_types WHERE group_id = ?').get(g.id)) return res.status(400).json({ error: M(req, 'e_game_group_full') });
  db.prepare('DELETE FROM game_groups WHERE id = ?').run(g.id);
  gameLog(req, 'game_group_delete', g.name);
  res.json({ ok: true });
});
club.post('/game-types', ...gameAdmin, (req, res) => {
  const cid = req.club.id, name = clean(req.body.name, 40), bad = (k, p) => res.status(400).json({ error: M(req, k, p) });
  if (!name) return bad('e_name_empty');
  const same = typeNamed(cid, name); if (same) return bad('e_game_name', { name: same.name });
  if (gameTypes(cid).length >= 200) return bad('e_game_many');
  const kind = req.body.kind === undefined ? 'side' : req.body.kind, first = gameGroups(cid)[0];
  if (!GAME_KINDS.includes(kind)) return bad('e_game_kind');
  const g = req.body.group_id === undefined ? first || { id: addGroup(cid, 'Dart', 'target') } : ownGroup(cid, req.body.group_id);
  if (!g) return bad('e_game_group');
  const id = addGameType(cid, g.id, name, kind, kind === 'side' && req.body.x01 === true);
  gameLog(req, 'game_type_add', name);
  res.json({ ok: true, id });
});
club.put('/game-types/:id', ...gameAdmin, (req, res) => {
  const cid = req.club.id, b = req.body, bad = (k, p) => res.status(400).json({ error: M(req, k, p) });
  const g = db.prepare('SELECT * FROM game_types WHERE id = ? AND club_id = ?').get(Number(req.params.id), cid);
  if (!g) return res.status(404).json({ error: M(req, 'e_nf') });
  if (b.up === true) { swapUp('game_types', db.prepare('SELECT id FROM game_types WHERE club_id = ? AND group_id = ? ORDER BY pos, id').all(cid, g.group_id).map((x) => x.id), g.id); return res.json({ ok: true }); }
  const name = 'name' in b ? clean(b.name, 40) : g.name, kind = 'kind' in b ? b.kind : g.kind;
  if (!name) return bad('e_name_empty');
  const same = name !== g.name && typeNamed(cid, name, g.id); if (same) return bad('e_game_name', { name: same.name });
  if (!GAME_KINDS.includes(kind)) return bad('e_game_kind');
  // Mit anderer Wertung wären die bisherigen Ergebnisse falsch
  if (kind !== g.kind && typeUsed(cid, g.id)) return bad('e_game_kind_used');
  const gr = 'group_id' in b ? ownGroup(cid, b.group_id) : { id: g.group_id };
  if (!gr) return bad('e_game_group');
  const active = 'active' in b ? (b.active === false ? 0 : 1) : g.active, x01 = kind !== 'side' ? 0 : 'x01' in b ? (b.x01 === true ? 1 : 0) : g.x01;
  db.prepare('UPDATE game_types SET name = ?, kind = ?, group_id = ?, x01 = ?, active = ?, pos = ? WHERE id = ?').run(name, kind, gr.id, x01, active, gr.id === g.group_id ? g.pos : nextPos('game_types', cid), g.id);
  if (active !== g.active) gameLog(req, active ? 'game_type_show' : 'game_type_hide', name);
  if (name !== g.name || kind !== g.kind || gr.id !== g.group_id || x01 !== g.x01) gameLog(req, 'game_type_edit', name !== g.name ? `${g.name} → ${name}` : name);
  res.json({ ok: true });
});
club.delete('/game-types/:id', ...gameAdmin, (req, res) => {
  const cid = req.club.id, g = db.prepare('SELECT * FROM game_types WHERE id = ? AND club_id = ?').get(Number(req.params.id), cid);
  if (!g) return res.status(404).json({ error: M(req, 'e_nf') });
  if (typeUsed(cid, g.id)) return res.status(400).json({ error: M(req, 'e_game_used') });
  db.prepare('DELETE FROM game_types WHERE id = ?').run(g.id);
  gameLog(req, 'game_type_delete', g.name);
  res.json({ ok: true });
});

club.get('/log', (req, res) => {
  res.json(db.prepare('SELECT * FROM audit_log WHERE club_id = ? ORDER BY id DESC LIMIT ?').all(req.club.id, listLimit(req, 500)));
});

// Strafenjahre
// Statistik: wer hat wie viele Einträge vergeben, aufgeteilt nach Katalog-Arten.
// ?season=<id> für einen Zeitraum der Gruppe, ?season=all für alle; ohne Angabe der laufende Zeitraum.
club.get('/stats', (req, res) => {
  let sid = null;
  if (req.query.season !== 'all') {
    const s = req.query.season ? db.prepare('SELECT id FROM seasons WHERE id = ? AND club_id = ?').get(Number(req.query.season), req.club.id) : currentSeason(req.club.id);
    if (!s) return res.status(404).json({ error: M(req, 'e_nf') });
    sid = s.id;
  }
  const rows = db.prepare(`
    SELECT p.giver_id AS id, COALESCE(m.display_name, u.name) AS name, COALESCE(pt.name, p.type_name) AS type_name,
           SUM(p.quantity) AS count, SUM(p.amount_cents) AS amount_cents
    FROM penalties p JOIN users u ON u.id = p.giver_id
    LEFT JOIN memberships m ON m.club_id = p.club_id AND m.user_id = p.giver_id
    LEFT JOIN penalty_types pt ON pt.id = p.type_id
    WHERE p.club_id = ? AND (? IS NULL OR p.season_id = ?) AND p.game_id IS NULL
    GROUP BY p.giver_id, COALESCE(pt.name, p.type_name)`).all(req.club.id, sid, sid);
  const by = new Map();
  for (const r of rows) {
    const g = by.get(r.id) || { id: r.id, name: r.name, count: 0, amount_cents: 0, types: [] };
    g.count += r.count; g.amount_cents += r.amount_cents;
    g.types.push({ name: r.type_name, count: r.count, amount_cents: r.amount_cents });
    by.set(r.id, g);
  }
  const givers = [...by.values()].sort((a, b) => b.count - a.count || b.amount_cents - a.amount_cents || a.name.localeCompare(b.name));
  for (const g of givers) g.types.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  res.json({ season_id: sid, givers });
});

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
  if (!season) return res.status(404).json({ error: M(req, 'e_season_nf') });
  const users = db.prepare(`
    SELECT u.id, COALESCE(mm.display_name, u.name) AS name, SUM(p.amount_cents) AS total_cents, COALESCE(SUM(p.quantity), 0) AS count, sp.paid_at
    FROM penalties p JOIN users u ON u.id = p.receiver_id
    LEFT JOIN memberships mm ON mm.club_id = p.club_id AND mm.user_id = u.id
    LEFT JOIN season_payments sp ON sp.season_id = p.season_id AND sp.user_id = u.id
    WHERE p.season_id = ? GROUP BY u.id ORDER BY total_cents DESC, COALESCE(mm.display_name, u.name) COLLATE NOCASE`).all(season.id);
  const penalties = db.prepare(`${PEN_SELECT} WHERE p.season_id = ? ORDER BY p.created_at DESC, p.id DESC`).all(season.id);
  res.json({ season, users, penalties });
});

// Bezahlt-Markierung je Person und Zeitraum (nur Admins)
club.put('/seasons/:id/payments/:uid', adminOnly, jsonOnly, (req, res) => {
  const sid = Number(req.params.id), uid = Number(req.params.uid);
  const season = db.prepare('SELECT id, closed_at FROM seasons WHERE id = ? AND club_id = ?').get(sid, req.club.id);
  if (!season) return res.status(404).json({ error: M(req, 'e_season_nf') });
  // Im laufenden Zeitraum kämen später noch Einträge dazu, die dann fälschlich als bezahlt gälten
  if (req.body.paid && !season.closed_at) return res.status(400).json({ error: M(req, 'e_season_open') });
  if (!db.prepare('SELECT 1 FROM penalties WHERE season_id = ? AND receiver_id = ?').get(sid, uid))
    return res.status(404).json({ error: M(req, 'e_no_entries') });
  const was = !!db.prepare('SELECT 1 FROM season_payments WHERE season_id = ? AND user_id = ?').get(sid, uid);
  if (req.body.paid) db.prepare('INSERT OR REPLACE INTO season_payments (season_id, user_id, paid_at) VALUES (?, ?, ?)').run(sid, uid, iso());
  else db.prepare('DELETE FROM season_payments WHERE season_id = ? AND user_id = ?').run(sid, uid);
  if (was !== !!req.body.paid) {
    const sum = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) c FROM penalties WHERE season_id = ? AND receiver_id = ?').get(sid, uid).c;
    const sname = db.prepare('SELECT name FROM seasons WHERE id = ?').get(sid).name;
    logEvent(req.club.id, req.body.paid ? 'pay' : 'unpay', mName(req.club.id, req.user.id), { receiver_name: mName(req.club.id, uid), amount_cents: sum, detail: sname });
  }
  res.json({ ok: true });
});

// Abrechnen: aktuellen Zeitraum abschließen (Zeitscheibe von started_at bis closed_at) und neues beginnen
// season_id: der Zeitraum, den die Person vor sich hatte. Hat inzwischen jemand anderes abgerechnet, passiert nichts.
const sameSeason = (req, res, next) => (req.body.season_id === undefined || req.body.season_id === currentSeason(req.club.id).id ? next() : res.status(409).json({ error: M(req, 'e_season_changed') }));
club.post('/seasons/close', adminOnly, jsonOnly, sameSeason, (req, res) => {
  const ts = iso();
  db.transaction(() => {
    const cur = currentSeason(req.club.id);
    db.prepare('UPDATE seasons SET name_before_close = name, name = ?, closed_at = ? WHERE id = ?').run(clean(req.body.closed_name, 60) || cur.name, ts, cur.id);
    db.prepare('INSERT INTO seasons (club_id, name, started_at) VALUES (?, ?, ?)')
      .run(req.club.id, clean(req.body.new_name, 60) || `${req.club.term_period} ${thisYear() + 1}`, ts);
  })();
  logEvent(req.club.id, 'close', mName(req.club.id, req.user.id), { detail: clean(req.body.closed_name, 60) || null });
  res.json({ ok: true });
});

// Sicherung der ganzen Datenbank vor dem Leeren oder Löschen einer Gruppe (die letzten 5 je Gruppe, zusammen höchstens 40). Ohne Sicherung wird nichts gelöscht.
function safetyCopy(kind, label, cid) {
  const prefix = `${kind}-g${cid}`;
  try {
    const fs = require('fs');
    const dir = process.env.PRE_UPDATE_DIR || path.join(path.dirname(path.resolve(DB_FILE)), 'pre-update');
    fs.mkdirSync(dir, { recursive: true });
    db.prepare('VACUUM INTO ?').run(path.join(dir, `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`));
    try {
      // Sortiert wird nach dem Zeitpunkt am Ende des Namens; ältere Dateien ohne Gruppennummer zählen nur für die Obergrenze
      const at = (f) => f.slice(-31), list = (p) => fs.readdirSync(dir).filter((f) => p.test(f) && f.endsWith('.sqlite')).sort((a, b) => at(a).localeCompare(at(b)));
      for (const [p, keep] of [[new RegExp(`^${prefix}-`), 5], [/^vor-(leeren|loeschen)-/, 40]]) { const l = list(p); for (const f of l.slice(0, Math.max(0, l.length - keep))) fs.unlinkSync(path.join(dir, f)); }
    } catch (e) { console.error(`[${label}] Alte Sicherungen nicht aufgeräumt:`, e.message); }
    return true;
  } catch (e) { console.error(`[${label}] Sicherung fehlgeschlagen, nichts gelöscht:`, e.message); return false; }
}
// Gruppe komplett leeren: alle Einträge, Abrechnungen/Archiv und das Protokoll werden gelöscht.
// Mitglieder, Katalog, Begriffe und Einstellungen bleiben. Zur Sicherheit: Gruppenname bestätigen + automatische Sicherung.
club.post('/reset', adminOnly, jsonOnly, (req, res) => {
  const norm = (x) => String(x || '').trim().toLowerCase();
  if (norm(req.body.confirm) !== norm(req.club.name)) return res.status(400).json({ error: M(req, 'e_reset_confirm') });
  if (!safetyCopy('vor-leeren', 'Leeren', req.club.id)) return res.status(500).json({ error: M(req, 'e_backup_fail') });
  const cid = req.club.id;
  db.transaction(() => {
    const cur = currentSeason(cid);
    db.prepare('DELETE FROM season_payments WHERE season_id IN (SELECT id FROM seasons WHERE club_id = ?)').run(cid);
    db.prepare('DELETE FROM penalties WHERE club_id = ?').run(cid);
    db.prepare('DELETE FROM deposits WHERE club_id = ?').run(cid);
    db.prepare('DELETE FROM cash_entries WHERE club_id = ?').run(cid);
    db.prepare('DELETE FROM games WHERE club_id = ?').run(cid); // Mitspielende hängen daran (CASCADE)
    db.prepare('DELETE FROM seasons WHERE club_id = ? AND id != ?').run(cid, cur.id);
    db.prepare('UPDATE seasons SET started_at = ? WHERE id = ?').run(iso(), cur.id);
    db.prepare('DELETE FROM audit_log WHERE club_id = ?').run(cid);
    db.prepare('DELETE FROM request_keys WHERE club_id = ?').run(cid);
  })();
  logEvent(cid, 'reset', mName(cid, req.user.id));
  res.json({ ok: true });
});

// Gruppe komplett löschen (nur Admins, Bestätigung mit dem Gruppennamen). Vorher Sicherung der ganzen Datenbank.
// Entfernt alle Daten der Gruppe; Konten der Mitglieder bleiben, nur nicht angemeldete Personen ausschließlich dieser Gruppe werden gelöscht.
club.delete('/', adminOnly, jsonOnly, (req, res) => {
  const norm = (x) => String(x || '').trim().toLowerCase();
  if (norm(req.body.confirm) !== norm(req.club.name)) return res.status(400).json({ error: M(req, 'e_reset_confirm') });
  if (!safetyCopy('vor-loeschen', 'Löschen', req.club.id)) return res.status(500).json({ error: M(req, 'e_backup_fail') });
  const cid = req.club.id, name = req.club.name;
  // Alle Tabellen mit club_id (außer clubs), Einträge zuerst, Zeiträume und Katalog zuletzt (Fremdschlüssel)
  const order = ['season_payments', 'penalties', 'deposits', 'audit_log', 'memberships'];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((x) => x.name)
    .filter((t) => t !== 'clubs' && cols(t).includes('club_id'))
    .sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || (a === 'seasons') - (b === 'seasons'));
  const orphans = db.prepare(`SELECT u.id FROM users u JOIN memberships m ON m.user_id = u.id AND m.club_id = ?
    WHERE u.pending = 1 AND NOT EXISTS (SELECT 1 FROM memberships o WHERE o.user_id = u.id AND o.club_id != ?)`).all(cid, cid).map((x) => x.id);
  db.transaction(() => {
    db.prepare('DELETE FROM season_payments WHERE season_id IN (SELECT id FROM seasons WHERE club_id = ?)').run(cid);
    db.prepare('UPDATE clubs SET default_type_id = NULL WHERE id = ?').run(cid);
    for (const t of tables) db.prepare(`DELETE FROM ${t} WHERE club_id = ?`).run(cid);
    db.prepare('DELETE FROM clubs WHERE id = ?').run(cid);
    for (const id of orphans) db.prepare('DELETE FROM users WHERE id = ? AND pending = 1').run(id);
  })();
  console.log(`[Gruppe] gelöscht: ${cid} „${name}“ von Nutzer ${req.user.id} (${orphans.length} nicht angemeldete Personen entfernt)`);
  res.json({ ok: true });
});

// Rückgängig: letzte Abrechnung zurücknehmen. Das letzte archivierte Jahr wird wieder laufend,
// Strafen des aktuellen Jahres werden übernommen, der Name vor der Abrechnung wird wiederhergestellt.
club.post('/seasons/reopen', adminOnly, jsonOnly, sameSeason, (req, res) => {
  const cur = currentSeason(req.club.id);
  const last = db.prepare('SELECT * FROM seasons WHERE club_id = ? AND closed_at IS NOT NULL ORDER BY id DESC LIMIT 1').get(req.club.id);
  if (!last) return res.status(400).json({ error: M(req, 'e_no_undo') });
  // Mit Kassenbuch: bezahlte Beträge stehen in der Kasse und dürfen nicht nebenbei verschwinden
  if (req.club.cashbook && db.prepare(`SELECT 1 FROM season_payments sp WHERE sp.season_id IN (?, ?) AND EXISTS (SELECT 1 FROM penalties p WHERE p.season_id = sp.season_id AND p.receiver_id = sp.user_id AND p.amount_cents > 0)`).get(last.id, cur.id))
    return res.status(409).json({ error: M(req, 'e_reopen_paid', { season: last.name }) });
  db.transaction(() => {
    db.prepare('UPDATE penalties SET season_id = ? WHERE season_id = ?').run(last.id, cur.id);
    // Beträge ändern sich durch das Zusammenführen, daher werden Bezahlt-Markierungen beider Zeiträume zurückgesetzt
    db.prepare('DELETE FROM season_payments WHERE season_id IN (?, ?)').run(last.id, cur.id);
    db.prepare('DELETE FROM seasons WHERE id = ?').run(cur.id);
    db.prepare('UPDATE seasons SET name = COALESCE(name_before_close, name), name_before_close = NULL, closed_at = NULL WHERE id = ?').run(last.id);
  })();
  logEvent(req.club.id, 'reopen', mName(req.club.id, req.user.id), { detail: last.name });
  res.json({ ok: true });
});

// ---------- Tablet-Modus: eigenes Cookie, kein Benutzerkonto; sieht nur Namen und Getränke der eigenen Gruppe ----------
const tabletTexts = (req) => { const l = langOf(req); return Object.fromEntries([...TEXT_DEF.keys()].filter((n) => n.startsWith('ui.tb_')).map((n) => [n.slice(3), TEXT_OVR[l][n] ?? TEXT_DEF.get(n)[l]])); };
const setTabletCookie = (res, token) => res.set('Set-Cookie', `tablet=${token}; HttpOnly; SameSite=Strict; Path=/api/tablet; Max-Age=${365 * 24 * 3600}${SECURE ? '; Secure' : ''}`);
const tablet = express.Router();
app.use('/api/tablet', tablet);
tablet.post('/activate', jsonOnly, (req, res) => {
  const row = db.prepare('SELECT * FROM tablets WHERE code_hash = ? AND token_hash IS NULL AND code_expires > ?').get(sha(String(req.body.code || '')), now());
  if (!row) return res.status(400).json({ error: M(req, 'e_tablet_code') });
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('UPDATE tablets SET token_hash = ?, code_hash = NULL, code_expires = NULL, device = ?, last_seen = ? WHERE id = ?').run(sha(token), deviceOf(req), now(), row.id);
  setTabletCookie(res, token);
  res.json({ ok: true });
});
tablet.use((req, res, next) => {
  const m = /(?:^|;\s*)tablet=([^;]+)/.exec(req.headers.cookie || '');
  const row = m && db.prepare('SELECT * FROM tablets WHERE token_hash = ?').get(sha(m[1]));
  const c = row && db.prepare('SELECT * FROM clubs WHERE id = ?').get(row.club_id);
  if (!c || !tabletOk(c)) return res.status(401).json({ error: M(req, 'e_tablet'), texts: tabletTexts(req) });
  req.tablet = row; req.club = c; req.tabletToken = m[1];
  if ((row.last_seen || 0) < now() - 10 * 60 * 1000) db.prepare('UPDATE tablets SET last_seen = ? WHERE id = ?').run(now(), row.id);
  next();
});
const tabletTypes = (c) => (c.games && !c.tablet_drinks ? [] : db.prepare(`SELECT id, name, amount_cents FROM penalty_types WHERE club_id = ? AND active = 1 ${c.games ? "AND kind = 'drink'" : ''} ORDER BY name COLLATE NOCASE`).all(c.id));
// Tabelle des laufenden Jahres je Kategorie, gleich gerechnet und sortiert wie in der App, dazu die letzten Spiele
function tabletGames(c) {
  const from = yearStart(), types = gameTypes(c.id), groupOf = new Map(types.map((x) => [x.id, x.group_id])), title = new Map(types.map((x) => [x.id, x.name]));
  const st = new Map(), rounds = new Map(); // Kategorie -> Person -> Werte; Runden gibt es nur, wenn alle Spiele zwei Seiten haben
  for (const p of db.prepare('SELECT p.user_id, p.side, g.type_id, g.kind, g.score_a, g.score_b FROM game_players p JOIN games g ON g.id = p.game_id WHERE p.club_id = ? AND g.created_at >= ?').all(c.id, from)) {
    const gid = groupOf.get(p.type_id), G = st.get(gid) || st.set(gid, new Map()).get(gid);
    const x = G.get(p.user_id) || G.set(p.user_id, { n: 0, w: 0, d: 0, lf: 0, la: 0 }).get(p.user_id), [f, a] = p.side === 'a' ? [p.score_a, p.score_b] : [p.score_b, p.score_a];
    x.n++; x.w += f > a ? 1 : 0; x.d += f === a ? 1 : 0;
    if (p.kind === 'side') { x.lf += f; x.la += a; }
    rounds.set(gid, rounds.get(gid) !== false && p.kind === 'side');
  }
  const last = db.prepare('SELECT g.* FROM games g JOIN game_types t ON t.id = g.type_id WHERE g.club_id = ? AND t.group_id = ? ORDER BY g.id DESC LIMIT 5');
  const ps = db.prepare('SELECT user_id FROM game_players WHERE game_id = ? AND side = ? ORDER BY place, rowid');
  const q = (x) => Math.round(x.w / x.n * 100), latest = db.prepare('SELECT type_id FROM games WHERE club_id = ? ORDER BY id DESC LIMIT 1').get(c.id);
  return {
    types: types.filter((x) => x.active).map(({ active, ...x }) => x),
    group: latest ? groupOf.get(latest.type_id) : undefined,
    groups: gameGroups(c.id).filter((g) => types.some((x) => x.group_id === g.id && (x.active || st.has(g.id)))).map((g) => ({
      id: g.id, name: g.name, rounds: rounds.get(g.id) !== false,
      table: [...(st.get(g.id) || [])].map(([id, x]) => ({ name: mName(c.id, id), ...x, pts: x.w * c.win_points + x.d * Math.floor(c.win_points / 2) })).sort((a, b) => b.pts - a.pts || q(b) - q(a) || (b.lf - b.la) - (a.lf - a.la)),
      recent: last.all(c.id, g.id).map((x) => ({ type: title.get(x.type_id) || x.type_name, kind: x.kind, at: x.created_at, a: ps.all(x.id, 'a').map((p) => mName(c.id, p.user_id)), b: ps.all(x.id, 'b').map((p) => mName(c.id, p.user_id)), la: x.score_a, lb: x.score_b })),
    })),
  };
}
const tabletManage = (c) => !!(c.games && c.tablet_people);
// Ein Gast ohne jede Spur darf ganz gelöscht werden, sonst würden Tabelle und Beträge nicht mehr stimmen
const guestUnused = (cid, uid) => isGuest(cid, uid) && !db.prepare('SELECT 1 FROM game_players WHERE user_id = ?').get(uid) && !db.prepare('SELECT 1 FROM penalties WHERE receiver_id = ? OR giver_id = ?').get(uid, uid)
  && !db.prepare('SELECT 1 FROM deposits WHERE user_id = ?').get(uid) && db.prepare('SELECT COUNT(*) n FROM memberships WHERE user_id = ?').get(uid).n === 1;
const tabletBalance = (c, uid) => (c.tablet_balance && c.account_mode ? (accounts(c.id).get(uid) || { balance_cents: 0 }).balance_cents : undefined);
tablet.get('/', (req, res) => {
  const c = req.club, types = tabletTypes(c), ids = new Set(types.map((x) => x.id)), acc = c.tablet_balance && c.account_mode ? accounts(c.id) : null;
  const last = db.prepare('SELECT type_id FROM penalties WHERE club_id = ? AND receiver_id = ? AND type_id IS NOT NULL ORDER BY id DESC LIMIT 30');
  setTabletCookie(res, req.tabletToken);
  res.json({
    club: c.name, design: c.tablet_design, version: APP_VERSION, texts: tabletTexts(req), types, ...(c.games ? { games: tabletGames(c), drinks: !!c.tablet_drinks, ...(c.tablet_people ? { manage: true } : {}) } : {}),
    // Ausgeblendete: nur im Verwalten-Modus mitschicken; ist er aus, erscheinen Mitglieder wieder, ausgeblendete Gäste nicht
    people: db.prepare('SELECT m.user_id, m.guest AND u.pending AS guest, m.tablet_hidden AS hidden FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.club_id = ?').all(c.id)
      .filter((x) => tabletManage(c) || !(x.guest && x.hidden)).map(({ user_id: id, guest, hidden }) => {
      // Übliches Getränk: das häufigste der letzten 30
      const n = new Map(); for (const x of last.all(c.id, id)) if (ids.has(x.type_id)) n.set(x.type_id, (n.get(x.type_id) || 0) + 1);
      const usual = [...n].sort((a, b) => b[1] - a[1])[0];
      return { id, name: mName(c.id, id), ...(guest ? { guest: true, ...(tabletManage(c) && guestUnused(c.id, id) ? { removable: true } : {}) } : {}), ...(hidden && tabletManage(c) ? { hidden: true } : {}), usual: usual ? usual[0] : null, ...(acc ? { balance_cents: (acc.get(id) || { balance_cents: 0 }).balance_cents } : {}) };
    }).sort((a, b) => a.name.localeCompare(b.name)),
  });
});
const tabletRate = new Map(); // Tablet -> Zeitpunkte der letzten Minute
const tooFast = (id) => {
  const t = (tabletRate.get(id) || []).filter((x) => x > now() - 60000);
  if (t.length >= 40) return true;
  tabletRate.set(id, [...t, now()]); return false;
};
// Spieler am Tablet verwalten: Gäste anlegen und löschen, alle anderen nur ausblenden
const manageOnly = (req, res, next) => (!tabletManage(req.club) ? res.status(403).json({ error: M(req, 'e_tablet_people') }) : tooFast(req.tablet.id) ? res.status(429).json({ error: M(req, 'e_tablet_fast') }) : next());
tablet.post('/people', jsonOnly, manageOnly, (req, res) => {
  const r = addGuest(req.club.id, req.body.name, 'Tablet');
  if (r.error) return res.status(400).json({ error: M(req, r.error, r) });
  res.json(r);
});
tablet.patch('/people/:id', jsonOnly, manageOnly, (req, res) => {
  if (!db.prepare('UPDATE memberships SET tablet_hidden = ? WHERE club_id = ? AND user_id = ?').run(req.body.hidden === true ? 1 : 0, req.club.id, Number(req.params.id)).changes) return res.status(404).json({ error: M(req, 'e_member_nf') });
  res.json({ ok: true });
});
tablet.delete('/people/:id', jsonOnly, manageOnly, (req, res) => {
  const cid = req.club.id, uid = Number(req.params.id);
  if (!guestUnused(cid, uid) || !db.prepare('SELECT 1 FROM memberships WHERE club_id = ? AND user_id = ?').get(cid, uid)) return res.status(400).json({ error: M(req, 'e_tablet_guest') });
  db.transaction(() => {
    logEvent(cid, 'member_remove', 'Tablet', { receiver_name: mName(cid, uid) });
    db.prepare('DELETE FROM season_payments WHERE user_id = ?').run(uid);
    db.prepare('DELETE FROM memberships WHERE club_id = ? AND user_id = ?').run(cid, uid);
    db.prepare('DELETE FROM users WHERE id = ? AND pending = 1').run(uid);
  })();
  res.json({ ok: true });
});
// War die Verbindung weg, schickt das Tablet später nach: key verhindert Doppeltes, late_ms ist die Verspätung
const tabletKey = (req) => (/^[\w-]{8,40}$/.test(String(req.body.key || '')) ? String(req.body.key) : null);
const tabletAt = (req) => new Date(now() - Math.min(7 * 864e5, Math.max(0, Math.round(Number(req.body.late_ms)) || 0))).toISOString();
// Pro Gruppe gesucht, nicht pro Tablet: ein neu verbundenes Tablet schickt seine Warteliste mit denselben Kennungen
const knownKey = (table, req, key) => key && db.prepare(`SELECT id FROM ${table} WHERE club_id = ? AND client_key = ?`).get(req.club.id, key);
// Spiele am Tablet: nur das Ergebnis, ohne Buchungen. Löschen können danach nur Admins (oder das Tablet selbst 2 Minuten lang).
tablet.post('/games', jsonOnly, (req, res) => {
  const cid = req.club.id;
  if (!req.club.games) return res.status(404).json({ error: M(req, 'e_nf') });
  const key = tabletKey(req), seen = knownKey('games', req, key);
  if (seen) return res.json({ ok: true, id: seen.id });
  const { type_id, a, b, la, lb, extra, order } = req.body, g = parseGame(cid, { type_id, a, b, la, lb, extra, order });
  if (g.error) return res.status(400).json({ error: M(req, g.error) });
  if (tooFast(req.tablet.id)) return res.status(429).json({ error: M(req, 'e_tablet_fast') });
  const id = db.transaction(() => {
    logEvent(cid, 'game_add', 'Tablet', { detail: gameText(cid, g.type.name, g.A, g.B, g.la, g.lb, g.type.kind) });
    const gid = insertGame(cid, g, { by: 0, tablet: req.tablet.id, at: tabletAt(req) });
    if (key) db.prepare('UPDATE games SET client_key = ? WHERE id = ?').run(key, gid);
    return gid;
  })();
  res.json({ ok: true, id });
});
tablet.delete('/games/:id', jsonOnly, (req, res) => {
  const g = db.prepare('SELECT * FROM games WHERE id = ? AND club_id = ? AND tablet_id = ?').get(Number(req.params.id), req.club.id, req.tablet.id);
  if (!g || Date.parse(g.created_at) < now() - 2 * 60 * 1000) return res.status(400).json({ error: M(req, 'e_tablet_undo') });
  removeGame(g, 'Tablet');
  res.json({ ok: true });
});
tablet.post('/entries', jsonOnly, (req, res) => {
  const key = tabletKey(req), seen = knownKey('penalties', req, key);
  if (seen) return res.json({ ok: true, id: seen.id, balance_cents: tabletBalance(req.club, Number(req.body.person_id)) });
  const c = req.club, uid = Number(req.body.person_id), type = tabletTypes(c).find((x) => x.id === Number(req.body.type_id));
  if (!type || isGuest(c.id, uid) || !db.prepare('SELECT 1 FROM memberships WHERE club_id = ? AND user_id = ?').get(c.id, uid)) return res.status(400).json({ error: M(req, 'e_person_type') });
  if (tooFast(req.tablet.id)) return res.status(429).json({ error: M(req, 'e_tablet_fast') });
  // Zählt als eigener Eintrag der Person, damit sie ihn in ihrer App selbst löschen kann
  const season = currentSeason(c.id), late = tabletAt(req), at = late < season.started_at ? iso() : late; // nie vor Beginn des laufenden Zeitraums
  const id = db.prepare(`INSERT INTO penalties (club_id, season_id, receiver_id, giver_id, type_id, type_name, amount_cents, quantity, created_at, tablet_id, client_key) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`)
    .run(c.id, season.id, uid, uid, type.id, type.name, type.amount_cents, at, req.tablet.id, key).lastInsertRowid;
  const n = mName(c.id, uid);
  logEvent(c.id, 'add', n, { receiver_name: n, giver_name: n, type_name: type.name, quantity: 1, amount_cents: type.amount_cents, detail: 'tablet' });
  if (c.self_only) learnQuick(c.id, uid, type.id);
  res.json({ ok: true, id: Number(id), balance_cents: tabletBalance(c, uid) });
});
tablet.delete('/entries/:id', jsonOnly, (req, res) => {
  const p = db.prepare('SELECT * FROM penalties WHERE id = ? AND club_id = ? AND tablet_id = ?').get(Number(req.params.id), req.club.id, req.tablet.id);
  if (!p || Date.parse(p.created_at) < now() - 2 * 60 * 1000 || p.season_id !== currentSeason(req.club.id).id) return res.status(400).json({ error: M(req, 'e_tablet_undo') });
  db.prepare('DELETE FROM penalties WHERE id = ?').run(p.id);
  const n = mName(req.club.id, p.receiver_id);
  logEvent(req.club.id, 'delete', n, { receiver_name: n, giver_name: n, type_name: p.type_name, quantity: p.quantity, amount_cents: p.amount_cents, detail: 'tablet' });
  res.json({ ok: true });
});
// Zurückgenommen, bevor klar war, ob der Eintrag angekommen ist: anhand der Kennung löschen. Gibt es ihn nicht, ist auch gut.
tablet.delete('/games/key/:key', jsonOnly, (req, res) => {
  const x = knownKey('games', req, req.params.key), g = x && db.prepare('SELECT * FROM games WHERE id = ?').get(x.id);
  if (g && db.prepare('SELECT 1 FROM penalties WHERE game_id = ? AND season_id != ?').get(g.id, currentSeason(req.club.id).id)) return res.status(400).json({ error: M(req, 'e_tablet_undo') });
  if (g) removeGame(g, 'Tablet');
  res.json({ ok: true });
});
tablet.delete('/entries/key/:key', jsonOnly, (req, res) => {
  const x = knownKey('penalties', req, req.params.key), p = x && db.prepare('SELECT * FROM penalties WHERE id = ?').get(x.id);
  if (p && p.season_id !== currentSeason(req.club.id).id) return res.status(400).json({ error: M(req, 'e_tablet_undo') });
  if (p) {
    db.prepare('DELETE FROM penalties WHERE id = ?').run(p.id);
    const n = mName(req.club.id, p.receiver_id);
    logEvent(req.club.id, 'delete', n, { receiver_name: n, giver_name: n, type_name: p.type_name, quantity: p.quantity, amount_cents: p.amount_cents, detail: 'tablet' });
  }
  res.json({ ok: true });
});
// Das Skript bekommt eine Prüfsumme in die Adresse: Zwischenspeicher (Browser, Cloudflare) liefern nach einem Update sonst noch das alte
const TABLET_HTML = (() => {
  const f = (n) => require('fs').readFileSync(path.join(__dirname, 'public', n), 'utf8');
  return f('tablet.html').replace('src="/tablet.js"', `src="/tablet.js?v=${sha(f('tablet.js')).slice(0, 12)}"`);
})();
app.get(['/tablet', '/tablet.html'], (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(TABLET_HTML));

// ---------- Texte pflegen (nur Betreiber) ----------
// Alle Texte mit eindeutigem Namen: ui.* (Oberfläche, aus index.html), srv.* (Servermeldungen), mail.* (E-Mails)
const TEXT_MAX = 6000;
const TEXT_DEF = (() => {
  const def = new Map();
  try {
    const html = require('fs').readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
    const m = /\/\*I18N\*\/\s*const I18N = ([\s\S]*?);\s*\/\*END-I18N\*\//.exec(html);
    const ui = require('vm').runInNewContext(`(${m[1]})`, {}, { timeout: 1000 });
    for (const k of Object.keys(ui.de)) def.set('ui.' + k, Object.fromEntries(LANGS.map((l) => [l, String(ui[l][k] ?? ui.de[k])])));
  } catch (e) { console.error('[Texte] Texte der Oberfläche konnten nicht gelesen werden:', e.message); }
  for (const k of Object.keys(MSG.de)) def.set(msgName(k), Object.fromEntries(LANGS.map((l) => [l, String(MSG[l][k] ?? MSG.de[k])])));
  return def;
})();
const placeholders = (s) => [...new Set(String(s).match(/\{\w+\}/g) || [])].sort();
const samePh = (a, b) => placeholders(a).join() === placeholders(b).join();
// Zeilenumbrüche nur dort, wo der Originaltext welche hat; keine Steuerzeichen
const cleanText = (v, def) => {
  const s = String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ');
  return (def.includes('\n') ? s : s.replace(/\s*\n\s*/g, ' ')).trim();
};
// Passt eine Anpassung nach einem Update nicht mehr zu den Platzhaltern des Codes, gilt der Text aus dem Code
function loadTexts() {
  const o = { de: {}, en: {}, it: {} };
  for (const row of db.prepare('SELECT * FROM texts').all()) {
    const def = TEXT_DEF.get(row.name);
    if (def) for (const l of LANGS) if (row[l] != null && samePh(row[l], def[l])) o[l][row.name] = row[l];
  }
  TEXT_OVR = o;
}
loadTexts();
const uiTexts = () => Object.fromEntries(LANGS.map((l) => [l, Object.fromEntries(Object.entries(TEXT_OVR[l])
  .filter(([n]) => n.startsWith('ui.')).map(([n, v]) => [n.slice(3), v]))]));
// Prüft eine Eingabe. Leer oder gleich dem Original = Anpassung entfernen (null)
function checkText(req, name, lang, value) {
  const def = TEXT_DEF.get(name)[lang], v = cleanText(value, def), L = lang.toUpperCase();
  if (!v || v === def) return { value: null };
  if (v.length > TEXT_MAX) return { error: M(req, 'e_text_long', { lang: L, n: TEXT_MAX }) };
  if (!samePh(v, def)) {
    const ph = placeholders(def);
    return { error: ph.length ? M(req, 'e_text_ph', { lang: L, ph: ph.join(', ') }) : M(req, 'e_text_noph', { lang: L }) };
  }
  return { value: v };
}
// changes: [{ name, lang, value|null }]
const saveTexts = db.transaction((actor, changes) => {
  for (const { name, lang, value } of changes) {
    const def = TEXT_DEF.get(name)[lang];
    const row = db.prepare('SELECT * FROM texts WHERE name = ?').get(name);
    const before = row && row[lang] != null ? row[lang] : def;
    db.prepare('INSERT OR IGNORE INTO texts (name, updated_at) VALUES (?, ?)').run(name, iso());
    db.prepare(`UPDATE texts SET ${lang} = ?, ${lang}_base = ?, updated_at = ? WHERE name = ?`).run(value, value == null ? null : def, iso(), name);
    if (before !== (value ?? def))
      db.prepare('INSERT INTO text_log (at, actor_name, name, lang, old_text, new_text) VALUES (?, ?, ?, ?, ?, ?)').run(iso(), actor, name, lang, before, value ?? def);
  }
  db.prepare('DELETE FROM texts WHERE de IS NULL AND en IS NULL AND it IS NULL').run();
});
const operatorOnly = (req, res, next) => (isOperator(req.user.email) ? next() : res.status(403).json({ error: M(req, 'e_operator_only') }));
const texts = express.Router();
texts.use(auth, operatorOnly, express.json({ limit: '1mb' }));
app.use('/api/texts', texts);
texts.get('/', (req, res) => {
  const rows = new Map(db.prepare('SELECT * FROM texts').all().map((r) => [r.name, r]));
  res.json([...TEXT_DEF].map(([name, def]) => {
    const r = rows.get(name) || {}, own = {}, stale = {};
    for (const l of LANGS) {
      if (r[l] == null) continue;
      own[l] = r[l];
      if (r[`${l}_base`] !== def[l]) stale[l] = samePh(r[l], def[l]) ? 'changed' : 'unused';
    }
    return { name, def, own, stale };
  }));
});
texts.get('/log', (req, res) => res.json(db.prepare('SELECT at, actor_name, name, lang, old_text, new_text FROM text_log ORDER BY id DESC LIMIT 200').all()));
texts.put('/item/:name', jsonOnly, (req, res) => {
  const name = req.params.name, values = req.body.values || {};
  if (!TEXT_DEF.has(name)) return res.status(404).json({ error: M(req, 'e_text_nf') });
  const changes = [];
  for (const l of LANGS) {
    if (typeof values[l] !== 'string') continue;
    const c = checkText(req, name, l, values[l]);
    if (c.error) return res.status(400).json({ error: c.error });
    changes.push({ name, lang: l, value: c.value });
  }
  if (!changes.length) return res.status(400).json({ error: M(req, 'e_nothing') });
  saveTexts(req.user.name, changes);
  loadTexts();
  res.json({ ok: true });
});
// Import: zuerst Vorschau (apply: false), dann übernehmen. Leere Felder und fehlende Spalten bleiben unverändert.
texts.post('/import', jsonOnly, (req, res) => {
  const rows = Array.isArray(req.body.rows) ? req.body.rows.slice(0, 5000) : [];
  const own = new Map(db.prepare('SELECT * FROM texts').all().map((r) => [r.name, r]));
  const changes = new Map(), errors = [];
  let known = 0, unknown = 0;
  for (const r of rows) {
    const name = String((r && r.name) || '').trim();
    if (!name) continue;
    if (!TEXT_DEF.has(name)) { unknown++; continue; }
    known++;
    for (const l of LANGS) {
      if (typeof r[l] !== 'string' || !r[l].trim()) continue;
      const def = TEXT_DEF.get(name)[l], cur = (own.get(name) || {})[l] ?? def;
      if (cleanText(r[l], def) === cur) continue;
      const c = checkText(req, name, l, r[l]);
      if (c.error) errors.push({ name, lang: l, error: c.error });
      else changes.set(`${name}|${l}`, { name, lang: l, value: c.value, old_text: cur, new_text: c.value ?? def });
    }
  }
  if (!known) return res.status(400).json({ error: M(req, 'e_text_import') });
  const list = [...changes.values()];
  if (req.body.apply === true && list.length) { saveTexts(req.user.name, list); loadTexts(); }
  res.json({ applied: req.body.apply === true, count: list.length, unknown, errors, changes: list.map(({ value, ...c }) => c) });
});

app.use('/api', (req, res) => res.status(404).json({ error: M(req, 'e_nf') }));
// Web-App-Manifest (Installation auf Startbildschirm/Desktop); Name aus APP_NAME
// Mit ?n=<Gruppenname>&c=<Gruppen-ID> heißt die installierte App wie die gewählte Gruppe und startet direkt dort
// Druckseite für die Einladung: Gruppenname, darunter der QR-Code mit dem Einladungslink (nur für Admins der Gruppe)
app.get('/print/invite/:cid', wrap(async (req, res) => {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  const s = m && db.prepare('SELECT user_id FROM sessions WHERE id_hash = ? AND expires_at > ?').get(sha(m[1]), now());
  if (!s) return res.redirect(302, '/');
  const c = db.prepare(`SELECT c.name, c.invite_code FROM clubs c JOIN memberships ms ON ms.club_id = c.id
    WHERE c.id = ? AND ms.user_id = ? AND ms.is_admin = 1`).get(Number(req.params.cid), s.user_id);
  if (!c) return res.status(404).type('html').send(`<meta charset="utf-8"><p>${esc(M(req, 'e_nf'))}</p>`);
  const link = `${BASE_URL}/?join=${encodeURIComponent(c.invite_code)}`;
  const svg = await QRCode.toString(link, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#000000', light: '#ffffff' } });
  res.set('Cache-Control', 'no-store').type('html').send(`<!DOCTYPE html><html lang="${langOf(req)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(c.name)}</title><link rel="icon" href="/favicon.png">
<style>
  @page { size: A4; margin: 20mm; }
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 24px; text-align: center; color: #000; background: #fff; }
  h1 { font-size: 34pt; margin: 10mm 0 8mm; overflow-wrap: anywhere; }
  .qr svg { width: min(130mm, 85vw); height: auto; display: block; margin: 0 auto; }
  .scan { font-size: 15pt; margin: 6mm 0 2mm; }
  .link { font-size: 10pt; color: #444; overflow-wrap: anywhere; }
  .screen { margin-top: 28px; font-size: 14px; color: #555; }
  .screen button { font: inherit; font-size: 16px; padding: 10px 22px; border-radius: 8px; border: 0; background: #1d6b49; color: #fff; cursor: pointer; }
  @media print { .screen { display: none; } body { padding: 0; } }
</style></head><body>
<h1>${esc(c.name)}</h1>
<div class="qr">${svg}</div>
<p class="scan">${esc(M(req, 'print_scan'))}</p>
<p class="link">${esc(link)}</p>
<div class="screen"><button id="pr" type="button">${esc(M(req, 'print_btn'))}</button><p>${esc(M(req, 'print_hint'))}</p></div>
<script src="/print.js"></script>
</body></html>`);
}));

app.get('/manifest.webmanifest', (req, res) => {
  const gn = typeof req.query.n === 'string' ? req.query.n.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) : '';
  const gid = /^\d{1,9}$/.test(String(req.query.c || '')) ? String(req.query.c) : '';
  const nm = gn || APP_NAME;
  // Farbe der Android-Leisten: im modernen Design der Hintergrund der App (?t=dark|light), sonst das Grün
  const bar = req.query.t === 'dark' ? '#1a1917' : req.query.t === 'light' ? '#f4f1ec' : '';
  res.type('application/manifest+json').json({
    name: nm, short_name: nm.slice(0, 12), start_url: gn && gid ? `/g/${gid}/` : '/',
    // Eigener Adressbereich (scope) je Gruppe: sonst hält Chrome nach der ersten installierten Gruppe alle anderen für installiert.
    // Die id bleibt wie früher, damit bereits installierte Apps aktualisiert und nicht verdoppelt werden.
    id: gn && gid ? '/?c=' + gid : '/', scope: gn && gid ? `/g/${gid}/` : '/', display: 'standalone',
    background_color: bar || '#f1f4f0', theme_color: bar || '#1d6b49',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
    ]
  });
});
app.get('/sw.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('application/javascript').sendFile(path.join(__dirname, 'public', 'sw.js')); });
// Startseite mit Vorschau-Angaben für Messenger (WhatsApp, Signal, Telegram …): Bei Einladungslinks (?join=)
// und persönlichen Links (?claim=) stehen Gruppenname und Hinweis im Titel, sonst der App-Name.
// Nur der <head> ändert sich; das Skript bleibt gleich, damit seine Prüfsumme in der Content-Security-Policy gilt.
const INDEX_HTML = require('fs').readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
app.get(/^\/g\/\d{1,9}$/, (req, res) => res.redirect(302, req.path + '/'));
app.get(['/', '/index.html', /^\/g\/\d{1,9}\/$/], (req, res) => {
  let title = APP_NAME, desc = M(req, 'og_desc');
  const join = typeof req.query.join === 'string' ? clean(req.query.join, 40) : '';
  const claim = typeof req.query.claim === 'string' ? clean(req.query.claim, 200) : '';
  if (join) {
    const c = db.prepare('SELECT name FROM clubs WHERE invite_code = ?').get(join);
    if (c) { title = c.name; desc = M(req, 'og_join', { group: c.name }); }
  } else if (claim) {
    const c = db.prepare(`SELECT COALESCE(m.display_name, u.name) AS name, c.name AS club FROM users u JOIN memberships m ON m.user_id = u.id
      JOIN clubs c ON c.id = m.club_id WHERE u.claim_code = ? AND u.pending = 1 ORDER BY m.joined_at LIMIT 1`).get(claim);
    if (c) { title = c.club; desc = M(req, 'og_claim', { name: c.name, group: c.club }); }
  }
  const url = BASE_URL + req.originalUrl;
  const meta = `<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(APP_NAME)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}"><meta property="og:image" content="${esc(BASE_URL)}/icon-512.png">
<meta property="og:image:width" content="512"><meta property="og:image:height" content="512">
<meta name="twitter:card" content="summary">`;
  res.set('Cache-Control', 'no-cache').type('html').send(INDEX_HTML.replace(/<title>[^<]*<\/title>/, () => meta));
});
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  // Fehlerhafte Anfragen (z. B. kaputtes JSON) sind kein Serverfehler
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: M(req, 'e_bad') });
  // Ohne Anfragewerte ins Log: Adressen können Anmeldecodes enthalten
  console.error(`[Fehler] ${iso()} ${req.method} ${req.originalUrl.split('?')[0].replace(/(\/api\/(claim|invite)\/).*/, '$1…')}:`, err.stack || err);
  res.status(500).json({ error: M(req, 'e_server') });
});
if (!SECURE && !/\/\/(localhost|127\.0\.0\.1)(:|$)/.test(BASE_URL))
  console.warn(`[Hinweis] BASE_URL (${BASE_URL}) beginnt nicht mit https://. Für den Betrieb im Internet BASE_URL=https://… setzen, sonst fehlt dem Anmelde-Cookie der Secure-Schutz.`);
if (SECURE && !TRUSTED_PROXY.length)
  console.warn('[Hinweis] TRUSTED_PROXY ist leer: Wer die App direkt erreicht, kann seine Absenderadresse fälschen und die Grenzen für Anmeldeversuche umgehen. Die passende Adresse steht beim ersten weitergeleiteten Aufruf hier im Log.');
if (INVITE_ONLY && !OPERATORS.length && db.prepare('SELECT COUNT(*) c FROM users').get().c === 0)
  console.warn('[Hinweis] INVITE_ONLY ist aktiv und ADMIN_EMAILS ist leer: Ohne Einladung kann sich niemand erstmals anmelden. Trage ADMIN_EMAILS=deine@adresse.de in die .env ein.');
app.listen(PORT, () => console.log(`${APP_NAME} ${APP_VERSION} läuft auf ${BASE_URL}`));
