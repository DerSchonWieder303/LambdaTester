# Lambda Pro

Bluetooth display and local data logger for the Arduino UNO R3 with the Controlduino 01S01V00 Lambda Shield.

The app receives the existing LCD firmware's diagnostic text stream through HM-10 BLE (FFE0 / FFE1). It offers digital, gauge, chart and compact views, local recordings and CSV export. The Windows companion also supports read-only USB reception.

```sh
npm ci
npm run build
npm test
npm start
```

Native projects are in `android/` and `ios/`. The manual GitHub Actions workflow builds iOS archives without Apple signing; an unsigned IPA cannot be installed on a normal iPhone until it is signed. See [iOS build instructions](ios/BUILDING.txt).

The iOS ARM64 device archive and IPA compiled successfully in [build #2](https://github.com/DerSchonWieder303/LambdaTester/actions/runs/47571348901) on December 5, 2026. All 51 workflow tests passed. The IPA was checked against its bundle metadata, privacy manifest and web assets.

Add the [Lambda Pro source](https://raw.githubusercontent.com/DerSchonWieder303/LambdaTester/main/altstore/source.json) in **AltStore Classic** to download the [iPhone IPA](https://github.com/DerSchonWieder303/LambdaTester/releases/download/v1.0.0-ios/LambdaPro-iOS-1.0.0.ipa). The source lists the IPA's exact Bluetooth privacy description and no additional entitlements. Classic signs the app using your own Apple ID; device installation and an actual iPhone BLE test are still pending. This is a Classic source, not a notarized AltStore PAL app. Classic itself requires iOS 17.4 or later even though the app binary supports iOS 14. See [AltStore Classic installation](ios/ALTSTORE.txt).

See [the German guide](README.txt) and [hardware integration notes](firmware/INTEGRATION.txt). This repository contains no replacement sensor/heater firmware, measurement recordings, SDK caches or signing keys. Recordings run in the foreground and remain on the device.
