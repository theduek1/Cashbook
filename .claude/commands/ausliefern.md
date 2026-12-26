---
description: Geprüfte Änderungen auf main hochladen und den Bau abwarten
---
Liefere die aktuellen Änderungen aus, wie in `CLAUDE.md` unter „Vor dem Hochladen“ und „Ausliefern“ beschrieben:

1. `git fetch` und mit `origin/main` vergleichen. Gibt es dort Neues, anhalten und nachfragen.
2. `public/changelog.json` und bei Bedarf `README.md` ergänzen.
3. `npm test`. Schlägt etwas fehl, nicht hochladen.
4. Prüfen, dass keine Geheimnisse und keine echten Daten dabei sind.
5. Commit mit kurzer deutscher Nachricht, Push auf `main`, dann den Lauf unter „Actions“ abwarten.

Melde Version, Neuerungen, was am NAS zu tun ist und die vorige Version für den Rückweg.
