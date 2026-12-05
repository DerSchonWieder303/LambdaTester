"""Read-only HM-10 scan/GATT/notification diagnostic; never sends UART commands."""
from __future__ import annotations

import asyncio
import importlib.metadata
import json
from pathlib import Path
import re
import sys
from datetime import datetime, timezone

# A console application's WinRT calls need an MTA, not a GUI/STA apartment.
sys.coinit_flags = 0
from bleak import BleakClient, BleakScanner

SERVICE = "0000ffe0-0000-1000-8000-00805f9b34fb"
CHARACTERISTIC = "0000ffe1-0000-1000-8000-00805f9b34fb"
NAME = re.compile(r"HM[\s_-]?Soft|HM[\s_-]?10|Controlduino|Lambda|(?:^|[\s_-])O2(?:$|[\s_-])", re.I)
OUTPUT = Path(__file__).resolve().parents[1] / "artifacts"


def utc() -> str:
    return datetime.now(timezone.utc).isoformat()


async def adapter_capabilities() -> dict:
    result: dict = {"backend": "WinRT" if sys.platform == "win32" else sys.platform}
    if sys.platform != "win32":
        return result
    try:
        from winrt.windows.devices.bluetooth import BluetoothAdapter
        adapter = await asyncio.wait_for(BluetoothAdapter.get_default_async(), 8)
        if adapter is None:
            return {**result, "available": False}
        result["available"] = True
        for field in ("is_low_energy_supported", "is_classic_supported", "is_central_role_supported", "is_peripheral_role_supported"):
            result[field] = bool(getattr(adapter, field))
    except Exception as error:
        result["capability_query_error"] = f"{type(error).__name__}: {error}"
    return result


async def diagnose() -> dict:
    report: dict = {
        "started_utc": utc(), "bleak_version": importlib.metadata.version("bleak"),
        "python_version": sys.version.split()[0], "scan_seconds": 15, "notify_limit_seconds": 20,
        "scan_status": "not_started", "connection_status": "not_attempted", "candidates": [],
        "services": [], "notify_bytes": 0, "notify_chunks": 0, "characteristic_writes": 0,
        "raw_log": str(OUTPUT / "BLE-Rohdaten.log"),
    }
    raw = bytearray()
    lengths: set[int] = set()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    try:
        report["adapter"] = await adapter_capabilities()
        print("Adapter:", json.dumps(report["adapter"], ensure_ascii=True), flush=True)
        report["scan_status"] = "scanning"
        print("BLE scan: 15 seconds; only possible Lambda/HM-10 devices will be reported.", flush=True)
        discovered = await asyncio.wait_for(BleakScanner.discover(timeout=15, return_adv=True), 25)
        report["scan_status"] = "completed"
        report["advertising_devices_seen"] = len(discovered)
        candidates = []
        for device, advertisement in discovered.values():
            name = advertisement.local_name or device.name or ""
            uuids = [uuid.lower() for uuid in advertisement.service_uuids]
            by_name = bool(NAME.search(name))
            if not by_name and SERVICE not in uuids:
                continue  # Do not log unrelated devices' names, addresses or advertisements.
            detail = {"name": name, "address": device.address, "advertised_service_uuids": uuids,
                      "rssi": advertisement.rssi, "matching_name": by_name, "matching_service": SERVICE in uuids}
            report["candidates"].append(detail)
            candidates.append((device, detail))
        print("Matching candidates:", json.dumps(report["candidates"], ensure_ascii=True), flush=True)
        if len(candidates) != 1:
            report["connection_status"] = "no_candidate" if not candidates else "ambiguous_multiple_candidates"
            return report
        device, detail = candidates[0]
        if not detail["matching_name"]:
            report["connection_status"] = "ambiguous_service_only_candidate"
            return report
        report["selected_device"] = detail
        disconnected = asyncio.Event()
        report["connection_status"] = "connecting"
        async with BleakClient(device, disconnected_callback=lambda _client: disconnected.set(), timeout=20) as client:
            report["connection_status"] = "connected"
            report["mtu"] = client.mtu_size
            for service in client.services:
                report["services"].append({
                    "uuid": service.uuid,
                    "characteristics": [{"uuid": char.uuid, "handle": char.handle, "properties": list(char.properties),
                                         "descriptors": [{"uuid": desc.uuid, "handle": desc.handle} for desc in char.descriptors]}
                                        for char in service.characteristics],
                })
            characteristic = client.services.get_characteristic(CHARACTERISTIC)
            if characteristic is None or "notify" not in characteristic.properties:
                report["connection_status"] = "ffe1_notify_unavailable"
                return report

            def notified(_sender, data: bytearray) -> None:
                report["notify_bytes"] += len(data)
                report["notify_chunks"] += 1
                lengths.add(len(data))
                remaining = 1024 * 1024 - len(raw)
                if remaining > 0:
                    raw.extend(data[:remaining])
                if len(data) > remaining:
                    report["raw_log_truncated"] = True

            await client.start_notify(characteristic, notified)
            report["notification_started_utc"] = utc()
            print("Connected; receiving FFE1 notifications for up to 20 seconds. No UART writes.", flush=True)
            try:
                await asyncio.wait_for(disconnected.wait(), 20)
                report["connection_status"] = "disconnected_during_notify"
            except asyncio.TimeoutError:
                report["connection_status"] = "notify_completed"
            finally:
                if client.is_connected:
                    await client.stop_notify(characteristic)
    except Exception as error:
        report["error"] = f"{type(error).__name__}: {error}"
        if report["scan_status"] == "scanning":
            report["scan_status"] = "failed"
        else:
            report["connection_status"] = "failed"
    finally:
        report["finished_utc"] = utc()
        report["notification_chunk_lengths"] = sorted(lengths)
        report["raw_log_bytes"] = len(raw)
        report["text_telemetry_lines"] = len(re.findall(rb"VBattery\[V\]:[^\r\n]*StateTx:", raw))
        (OUTPUT / "BLE-Rohdaten.log").write_bytes(raw)
        (OUTPUT / "BLE-diagnosis.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print("Result:", json.dumps({key: report.get(key) for key in ("scan_status", "connection_status", "notify_bytes", "notify_chunks", "text_telemetry_lines", "error")}, ensure_ascii=True), flush=True)
    return report


if __name__ == "__main__":
    asyncio.run(diagnose())
