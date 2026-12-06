Lambda Pro 1.1 – UNO R3 / Controlduino 01S01V00
Stand: 06.12.2026

Neu: Updates, Aufnahmeprüfung und VCDS

"Nach Updates suchen" prüft die zentrale Updatequelle für Windows, Android
und iOS. Windows lädt Setup oder portable EXE passend zur laufenden Variante;
Android lädt eine APK, iOS öffnet die Quelle in AltStore Classic.
Die Installation wird außerhalb einer laufenden Aufnahme gestartet.
Beim ersten Wechsel von 1.0 auf 1.1 die neue App einmal manuell installieren.

Im Messarchiv öffnet "Aufnahme prüfen" die ganze Aufnahme als Timeline.
Cursor ziehen, Schieberegler oder Pfeiltasten verwenden: Angezeigt werden
Originalmesspunkte samt gespeicherten Werten und AFR-Faktor. Lücken bleiben
sichtbar. VCDS-Werte am Cursor dürfen höchstens drei Sekunden zurückliegen.

Unter Windows kann eine laufende VCDS-CSV zusätzlich gelesen werden.
Bedienung und Zeitabgleich: docs/VCDS.txt. VCDS ist auf diesem PC noch nicht
installiert; der Dateizugriff wird mit eigenen Testdateien geprüft.

Fertige Windows-Anwendung (06.12.2026)

LambdaPro-1.1.0-Setup-x64.exe installiert die Windows-Anwendung.
LambdaPro-1.1.0-Portable-x64.exe startet ohne Installation. Beide Varianten
enthalten ihre App-Laufzeit und brauchen kein separat installiertes Node.js.
Vier Ansichten, Bluetooth-Geräteauswahl, USB-Empfang, Datenlogger und CSV.
Das Messarchiv bleibt bei einem Neustart erhalten; laufende Aufnahmen
werden beim normalen Schließen der EXE abgeschlossen und gesichert.
Ausgaben: artifacts/windows/. Anleitung: desktop/README.txt.
Die lokale Testversion ist nicht mit einem Windows-Codezertifikat signiert.

Entwicklungsstart unter Windows

Start-LambdaPro.cmd doppelt anklicken. Die App startet lokal unter
http://127.0.0.1:4173 und öffnet ein eigenes Edge-App-Fenster.
Der lokale Dienst ist ausschließlich auf diesem PC erreichbar.
Node.js und PowerShell 7 müssen installiert sein; auf diesem PC vorhanden.
Bei einem neu entpackten Projekt einmal npm ci ausführen.

Für den getesteten Aufbau: Shield versorgen, H7 bei USB offen lassen,
UNO per USB anschließen, in der App COM8 wählen und "USB am PC" anklicken.
Die genaue Anschlussanleitung steht in firmware/INTEGRATION.txt.
Andere Programme dürfen den COM-Port nicht gleichzeitig geöffnet halten.

Die App zeigt Lambda, berechnetes AFR, die O2-Anzeige und Spannungsanzeige
der vorhandenen Firmware sowie deren Zustand und Diagnose.
AFR = Lambda × einstellbarer AFR-Faktor; Vorgabe 14,70 für Benzin.
Diese Anzeige ersetzt keine unabhängige Kalibrierung der Sonde.

Aufzeichnen und exportieren

Eine Aufnahme kann erst bei aktuellen, gültigen Messwerten starten.
Aufnahme starten, später stoppen und im Messarchiv "CSV exportieren" wählen.
Messwerte und Sitzungsstatistik werden gemeinsam im lokalen Gerätespeicher
gesichert. Auch bei Neuladen bleiben bereits gespeicherte Werte verfügbar.
Unvollständige Aufnahmen werden im Archiv gekennzeichnet und können exportiert
werden. Geräte-/Browserdaten nicht löschen, bevor benötigte CSVs exportiert sind.

CSV: UTF-8 mit BOM, Semikolon, Dezimalkomma für deutsches Excel, UTC-Zeitstempel,
relative Millisekunden, Lambda, AFR, O2, Spannung, Status, Diagnose, Gültigkeit,
Datenquelle und AFR-Faktor. Der Faktor wird je Aufnahme eingefroren.
Demodaten tragen im Archiv, Dateinamen und CSV die Quelle Demo.

Bei Fehlern werden Lambda/AFR ausgeblendet und als ungültig aufgezeichnet.
Nach mehr als drei Sekunden ohne Daten wird eine Datenlücke markiert.
Ein Verbindungsabbruch beendet und sichert die Aufnahme; danach manuell
neu verbinden. Das Diagramm verbindet Daten nicht über solche Lücken.

Vordergrundbetrieb: Beim Wechsel in den Hintergrund endet die Aufnahme.
Für eine laufende Messung die App sichtbar lassen und den Bildschirm nicht
sperren. Keine zugesicherte Hintergrundaufzeichnung.

Das Schließen des App-Fensters gibt den USB-Empfang wieder frei.
Stop-LambdaPro.cmd beendet zusätzlich den lokalen Dienst.
Das eigene Edge-Profil mit Messarchiv liegt im Ordner .app-profile.

Bluetooth

"Bluetooth verbinden" verwendet das HM10-BLE-Profil FFE0 / FFE1.
Die vollständigen UUIDs sind unter Bluetooth-Einstellungen änderbar.
Die App empfängt die Textausgabe der derzeit installierten LCD-Firmware.
Die HM10-UART-Verbindung muss auf 9600 Baud und den richtigen Shield-Pins liegen.
Weitere Einzelheiten, noch offene Hardwareprüfung und Herstellerquellen:
firmware/INTEGRATION.txt.
Es werden keine Heizungs-/Kalibrierkommandos oder AT-Kommandos gesendet.

Android und iPhone

Die Ordner android/ und ios/ enthalten native Capacitor-Projekte mit BLE,
App-Lifecycle, lokalem Speicher und nativem CSV-Teilen. Vor dem nativen Build
werden die Webdateien neu gebaut und mit Capacitor synchronisiert.
Auf Android/iOS ist für BLE die native App vorgesehen. iPhone-Safari bietet
hier keinen Ersatz für die native Bluetooth-Anbindung.
Der aktuelle Android-Buildstand steht in nativeBuildstatus.txt. Das lokale
Buildskript tools/build-android.ps1 legt SDK und Cache getrennt vom Quellcode
an; diese gehören nicht in das öffentliche Repository.
Der iOS-Gerätebuild wurde im freigegebenen öffentlichen GitHub-Repository
DerSchonWieder303/LambdaTester erfolgreich auf einem macOS-Runner kompiliert:
https://github.com/DerSchonWieder303/LambdaTester/actions/runs/47571348901
Es liegen eine geprüfte unsignierte ARM64-IPA und ein Xcode-Gerätearchiv vor.
Der Modus unsigned hat keine Simulator-App gebaut. Die IPA muss vor einer
iPhone-Installation signiert werden; AltStore Classic/AltServer kann dafür
die eigene Apple-ID verwenden. Installation und iPhone-BLE-Test stehen aus.
Öffentliche AltStore-Classic-Quelle für Lambda Pro:
https://raw.githubusercontent.com/DerSchonWieder303/LambdaTester/main/altstore/source.json
Diese URL in AltStore Classic unter Sources als Quelle hinzufügen und dort
Lambda Pro installieren. AltStore Classic selbst benötigt iOS ab 17.4.
Die Quelle enthält die genaue Bluetooth-Berechtigung der IPA. Messdaten
und Screenshots gehören nicht zur Quelle. Die persönliche Apple-Signierung
bleibt erforderlich; diese Quelle veröffentlicht Lambda Pro nicht in PAL.
Direkter IPA-Download:
https://github.com/DerSchonWieder303/LambdaTester/releases/download/v1.0.0-ios/LambdaPro-iOS-1.0.0.ipa
Es wurde nichts auf TestFlight oder in den App Store hochgeladen.
Anleitung: ios/ALTSTORE.txt, ios/BUILDING.txt und tools/build-ios.sh.
Buildanleitung und überprüfter Gesamtstand: nativeBuildstatus.txt.

Firmwarestand

Die auf dem UNO vorhandene Original-Firmware bleibt unverändert und steuert
Sonde, Heizung und LCD. Die App verarbeitet ihre nachgewiesene Diagnoseausgabe.
Dieses Paket enthält keine neue flashbare Sonden-Firmware. Für einen Umbau
der Original-Firmware fehlen PLSE_4.2.ino / PLSE_3.3.ino einschließlich
zugehöriger Herstellerbibliotheken. Das ausgelesene HEX ist ein Backup,
kein bearbeitbarer Originalquellcode. Das lokale Bylund-Beispiel hat eine
abweichende Pinbelegung und ist kein Ersatz.
Backup und frühere Diagnose: benachbarter Ordner LambdaProDebug.

Validierung

- TypeScript-Prüfung und Produktions-Build erfolgreich.
- 45 Parser-, CSV-, Transport- und Speichertests bestanden.
- 6 Server-/USB-Protokolltests bestanden.
- 5 Browsertests bestanden: Demo/CSV, Mobilansicht, veraltete Werte,
  Neuladen während Aufnahme und Verbindungsabbruch mit Datenlücke.
- Reeller Test mit angeschlossenem UNO COM8: Live-Anzeige und Aufnahme
  über die neue App, danach CSV-Export mit 17 Datensätzen erfolgreich.
  Diagnose No failure, Diagnosis OK; beobachtet 11,81 V und Lambda ca.2,53.
- Desktop- und Mobilansicht als Bilder visuell geprüft.
- Realer BLE-Test nach Jumperkorrektur: O2_SHIELD, FFE0/FFE1 und Notify mit
  MTU23 bestätigt. In 20 Sekunden 6864 Bytes in396Paketen empfangen, darin
  66 vollständig gültige Messzeilen, 0 verworfen. Ganze Daten und20Byte-
  Fragmente liefern identische Parserergebnisse. Anzeige12,12–12,13V.
- Anschließend kompletter App-Test über echtes Web-Bluetooth erfolgreich:
  O2_SHIELD ausgewählt, Livewerte, Aufnahme und CSV mit17Datensätzen.
  Keine JavaScript-Fehler, keine simulierte Bluetooth-Hardware verwendet.
- Keine bekannten Produktionsabhängigkeitsprobleme laut npm audit --omit=dev
  beim Entwicklungsstand vom 05.12.2026.

Prüfartefakte lokal unter artifacts/: UNO-COM8-Messung.csv,
UNO-COM8-Rohdaten.log, UNO-live-result.json, desktop-live.png,
mobile-preview.png. Der Quellcode-Export enthält keine Browserprofildaten.
BLE-Prüfbericht: artifacts/BLE-diagnosis.json. Der BLE-Diagnosetest benutzt
tools/ble-diagnostic.py und die projektlokale Python-Umgebung unter
tools/.ble-venv; diese Umgebung wird nicht mit archiviert. Reproduzierbar mit
Python3.11 und tools/requirements-ble.txt. Die BLE-Verbindung wurde nach dem
Test geschlossen, ohne Heizungs- oder Kalibrierbefehle zu senden.
Weitere BLE-Prüfartefakte: BLE-parser-result.json, BLE-ui-result.json,
BLE-O2-SHIELD-Messung.csv, BLE-Rohdaten.log und desktop-ble-live.png.

Entwicklung

npm ci
npm run build
npm test
npm start
npx playwright test
npx cap sync

Die Browsertests verwenden den installierten Microsoft Edge und erwarten
den gestarteten Dienst auf Port4173. Der Hardwaretest ist absichtlich
separat: node tests/live-uno.mjs öffnet COM8 und speichert eine echte Aufnahme.
Vorher andere serielle Programme schließen.
node tests/live-ble.mjs prüft die tatsächliche Bluetooth-Verbindung zur
bekannten O2_SHIELD. Andere BLE-Verbindungen zu diesem Modul vorher schließen.

Projektaufteilung: src/core/telemetry.ts (Protokoll/CSV), src/storage.ts
(atomarer Messspeicher), src/transports.ts (USB/BLE/Demo), src/App.tsx (UI),
server/ (lokaler USB-Empfang). Tests unter tests/.
