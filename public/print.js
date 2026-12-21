// Druckseite der Einladung: Knopf „Drucken“ und Druckdialog beim Öffnen (eigene Datei wegen Content-Security-Policy)
document.getElementById('pr').addEventListener('click', () => window.print());
window.addEventListener('load', () => setTimeout(() => window.print(), 400));
