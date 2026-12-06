# Lambda Pro

Bluetooth display and local data logger for the Arduino UNO R3 with the Controlduino 01S01V00 Lambda Shield.

The app receives the existing LCD firmware's diagnostic text stream through HM-10 BLE (FFE0 / FFE1). It offers digital, gauge, chart and compact views, local recordings and CSV export. The Windows companion also supports read-only USB reception.

Version 1.1 adds a recording timeline with an original-sample cursor, a shared
update feed for Windows/Android/iOS, and a Windows VCDS CSV tail for RPM and
other numeric measuring values. Align the CSV clock before recording; buffered
VCDS output makes this an approximate alignment. See [VCDS instructions](docs/VCDS.txt)
and [release preparation](docs/UPDATES.txt). Vehicle testing with VCDS is pending.

```sh
npm ci
npm run build
npm test
npm start
```

Windows desktop installers and a portable EXE are built in `artifacts/windows/`.
They include their own runtime, four display modes, local recordings, CSV export,
a Bluetooth device chooser and the USB bridge. See [Windows instructions](desktop/README.txt).
To rebuild on Windows with Node 22.12 or newer, run `npm ci` and `npm run build:windows`.
The EXEs are unsigned; no measurements, SDK caches or signing keys are packaged.

Native projects are in `android/` and `ios/`. The manual GitHub Actions workflow builds iOS archives without Apple signing; an unsigned IPA cannot be installed on a normal iPhone until it is signed. See [iOS build instructions](ios/BUILDING.txt).

The iOS 1.1.0 / build 2 ARM64 device archive and IPA compiled successfully in [workflow #3](https://github.com/DerSchonWieder303/LambdaTester/actions/runs/47638200894) on December 6, 2026. All 162 workflow tests passed. The IPA was checked against its bundle metadata, privacy manifests and byte-identical web assets.

Add the [Lambda Pro source](https://raw.githubusercontent.com/DerSchonWieder303/LambdaTester/main/altstore/source.json) in **AltStore Classic** to download the [iPhone IPA](https://github.com/DerSchonWieder303/LambdaTester/releases/download/v1.1.0/LambdaPro-iOS-1.1.0.ipa). The source lists the IPA's exact Bluetooth privacy description and no additional entitlements. Classic signs the app using your own Apple ID; device installation and an actual iPhone BLE test are still pending. This is a Classic source, not a notarized AltStore PAL app. Classic itself requires iOS 17.4 or later even though the app binary supports iOS 14. See [AltStore Classic installation](ios/ALTSTORE.txt).

See [the German guide](README.txt) and [hardware integration notes](firmware/INTEGRATION.txt). This repository contains no replacement sensor/heater firmware, measurement recordings, SDK caches or signing keys. Recordings run in the foreground and remain on the device.
