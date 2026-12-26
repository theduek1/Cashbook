---
description: Änderungen gründlich prüfen, ohne etwas hochzuladen
---
Prüfe die aktuellen Änderungen gegenüber `origin/main`:

1. `git fetch`, dann `git status` und `git diff origin/main` ansehen.
2. `npm test` mit Browser-Test (falls nötig vorher `npm install --no-save playwright-core`).
3. Die geänderten Stellen im Browser durchgehen: Standard und Modern, hell und dunkel, 320 und 390 px, als Admin und als Mitglied.
4. Einen unabhängigen Agenten die Änderung prüfen lassen. Er arbeitet auf einer Kopie, mit eigenen Ports, und beendet nur Prozesse, die er selbst gestartet hat.

Melde auf Deutsch, was gefunden wurde, nach Schwere sortiert. Nichts hochladen.
