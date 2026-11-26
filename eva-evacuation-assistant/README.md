# E.V.A — Evacuation Vigilance Assistant

Web command center and hardware integration suite for multi-board fire, earthquake, occupancy, and muster tracking.

## Hardware Architecture
- **Arduino Uno**: Flame detection (`D2` / `A0`), Manual Buzzer push button (`D3`), Active Buzzer (`D8`), Automated Speaker trigger (`D9`).
- **ESP32 Wi-Fi Module**: 4x IR occupancy sensors for **Office Rooms 1–4** (`GPIO 32, 33, 34, 35`) + **2x RFID MFRC522 Readers** (`SS1=5`, `SS2=15`) at the **Safe Assembly Area**.
- **Arduino Nano**: Earthquake / seismic vibration detection (`D2` / `A0`).

## Running Locally
1. Run `powershell -ExecutionPolicy Bypass -File start-eva-server.ps1` and open `http://localhost:8080/` in Chrome or Edge (recommended for Web Serial USB support), **or** open `index.html` directly.
2. Use **Simulation Mode** to test Fire, Earthquake, IR Room entry/exit, 2x RFID Safe Assembly check-ins, Manual Buzzer, and Automated Speaker Voice-Over.
3. Switch to **Live Hardware** to connect Arduino Uno & Arduino Nano via USB Serial and poll your ESP32 Wi-Fi endpoint (`/status`).
