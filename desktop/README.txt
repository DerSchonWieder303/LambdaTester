Lambda Pro für Windows – Version 1.1.0

Setup: LambdaPro-1.1.0-Setup-x64.exe installiert die App für deinen Benutzer
und kann Verknüpfungen auf Desktop und im Startmenü anlegen.
Portable: LambdaPro-1.1.0-Portable-x64.exe startet ohne Installation.
Beide Varianten enthalten die benötigte App-Laufzeit. Node.js und ein
separater Browser müssen auf dem Ziel-PC nicht installiert werden.
Zielsystem: Windows 10/11, 64 Bit.

Start und Verbindung

1. Lambda Pro öffnen. Zum Kennenlernen Demo ausprobieren wählen.
2. Für den UNO den passenden COM-Anschluss auswählen und USB am PC anklicken.
   Ein eventuell erforderlicher USB-Treiber des Arduino muss vorhanden sein.
3. Für HM-10 BLE Bluetooth verbinden anklicken und dein O2_SHIELD auswählen.
   Windows-Bluetooth muss eingeschaltet sein. Vorherige Verbindungen zum
   Shield am Handy oder in anderen Programmen vorher trennen.
4. Digital, Rundinstrument, Diagramm oder Kompakt wählen. Bei aktuellen,
   gültigen Daten Aufzeichnung starten. Danach stoppen und CSV exportieren.

Messungen werden im Windows-Benutzerprofil gespeichert und bleiben nach
einem Neustart erhalten. Setup und portable Version verwenden dasselbe
Messarchiv. Das bisherige Archiv des separat gestarteten Browserfensters
bleibt separat; benötigte Messungen dort als CSV exportieren.
Während einer Aufnahme die App sichtbar lassen. Beim Schließen wird der
USB-Empfang beendet. Die EXE enthält keine Firmware zum Flashen des UNO.

Im Messarchiv "Aufnahme prüfen" wählen und den Cursor entlang der Timeline
bewegen. Die Updateprüfung oben lädt die passende neue Windows-Datei.
Für Drehzahl und weitere VCDS-Messwerte dieselbe laufende CSV auswählen,
vor der Aufnahme die Zeit synchronisieren und danach gemeinsam aufnehmen.
VCDS kann Zeilen verzögert schreiben; der Zeitabgleich ist eine Näherung.
Weitere Einzelheiten: docs/VCDS.txt im Quellprojekt.

Diese lokale Testversion ist nicht mit einem Windows-Codezertifikat signiert.

Aus dem Quellcode bauen

Voraussetzung für den Build: Windows x64, Node ab 22.12 und npm.
  npm ci
  npm run build:windows
Ausgaben: artifacts/windows/
Die Paketstufe enthält ausschließlich Desktopcode, gebaute Webdateien,
USB-Server/Worker, Icon und ws. SDKs, Signierschlüssel, Diagnoseaufnahmen
und gespeicherte Messdaten werden nicht eingepackt.
Automatischer Desktoptest: npm run test:windows
Packaged-Test: node tests/windows-smoke.mjs "artifacts/windows/win-unpacked/Lambda Pro.exe"
