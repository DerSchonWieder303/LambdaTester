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

See [the German guide](README.txt) and [hardware integration notes](firmware/INTEGRATION.txt). This repository contains no replacement sensor/heater firmware, measurement recordings, SDK caches or signing keys. Recordings run in the foreground and remain on the device.
