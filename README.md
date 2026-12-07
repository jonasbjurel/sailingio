# ⛵ Sailingio — Smart Telemetry, Autonomous Autopilot & Fleet Regatta Platform for RC Sailboats

[![Platform](https://img.shields.io/badge/MCU-ESP32--C6%20RISC--V-blue?logo=espressif)](https://www.espressif.com/)
[![Framework](https://img.shields.io/badge/Framework-PlatformIO%20%7C%20FreeRTOS-orange?logo=platformio)](https://platformio.org/)
[![Telemetry](https://img.shields.io/badge/RC%20Link-FrSky%20S.Bus%20%26%20S.Port%20(12--Slot)-red)](#frsky-sport-12-slot-telemetry-map-physical-id-0x1b)
[![Web UI](https://img.shields.io/badge/Web%20GUI-Zero--Dependency%20PWA-00a8e8?logo=html5)](#mobile--desktop-user-interface-5-views)
[![Backend](https://img.shields.io/badge/Fleet%20Hub-Node.js%20%7C%20PostgreSQL%20%7C%20LiveKit-2496ed?logo=docker)](#multi-user-fleet-regatta--voice-server)
[![Tests](https://img.shields.io/badge/Native%20Unit%20Tests-19%20Passing%20(Unity)-brightgreen)](#1-firmware-build--native-unit-tests-platformio)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)



**Sailingio** is an open-source marine instrumentation suite, self-learning autonomous autopilot, and multi-user regatta platform built for radio-controlled (RC) racing yachts—including one-design classes such as the **DragonForce 65 (DF65)**, **DragonFlite 95 (DF95)**, **IOM (International One Metre)**, and custom 650–1000 mm hulls.

Powered by a single-core **Waveshare ESP32-C6-Zero** microcontroller inside the hull, custom 3D-printed contactless marine sensors, a zero-dependency mobile chartplotter web app stored in flash, OpenTX/EdgeTX Lua gauges, and an optional self-hosted **Fleet & Regatta Hub**, Sailingio brings America's Cup-style telemetry, automated polar speed profiling, acoustic coaching, and connected club racing to the shoreline.

---

## 📋 Table of Contents
1. [Project Purpose & Vision](#-project-purpose--vision)
2. [Key Use Cases](#-key-use-cases)
3. [Repository Structure](#-repository-structure)
4. [End-to-End System Architecture](#-end-to-end-system-architecture)
5. [Hardware, PCB & Custom Marine Sensors](#-hardware-pcb--custom-marine-sensors)
6. [ESP32-C6 Firmware Architecture](#-esp32-c6-firmware-architecture)
7. [OpenTX / EdgeTX Telemetry & Lua Scripts](#-opentx--edgetx-telemetry--lua-scripts)
8. [Mobile & Desktop User Interface (5 Views)](#-mobile--desktop-user-interface-5-views)
9. [Multi-User Fleet, Regatta & Voice Server](#-multi-user-fleet-regatta--voice-server)
10. [Quick Start & Deployment](#-quick-start--deployment)
11. [Contributing](#-contributing)
12. [License](#-license)

---

## 🎯 Project Purpose & Vision

In RC sailboat racing, skippers stand dozens of meters away on the shoreline, forced to judge wind shifts, hull heel, leeway, and boat speed purely by eye. **Sailingio** bridges that gap by miniaturizing a complete marine instrument suite and intelligent sailing autopilot onto a postage-stamp-sized (`23.5 × 18 mm`) RISC-V controller:

* **True Wind & Hydrodynamic Awareness:** Fuses contactless masthead wind sensors, a flush underwater micro paddlewheel, a 6-axis IMU, and S.Port GPS to separate apparent wind from true meteorological wind and water current drift.
* **Self-Learning Polar Brain:** Automatically sails contra-tack test runs to map your boat's exact speed profile across wind angles and wind speeds into a persistent `72 × 11 × 2` polar diagram.
* **Heads-Up Acoustic Coaching:** Combines spoken voice call-outs (`"Tack"`, `"Gybe"`, `"Polar unmapped"`) with a pitch-modulated speed variometer so you can trim sails by ear without looking down at a screen.
* **Connected Club Racing & Sail School:** Bridges local boats to a central server for live fleet tracking, synchronized simulation regattas, automated Match-Race Cup brackets, and WebRTC marine VHF push-to-talk audio.

---

## 🧭 Key Use Cases

* **Shoreline Sail-Trim Coaching (`MANUAL` Mode):** Listen to the live acoustic speed variometer on your smartphone while sailing manually—hearing immediately when a jib-slot, mast-rake, or vang adjustment adds a tenth of a knot.
* **Tactical Fleet Racing Assistant (`HEADING` / `MANUAL`):** View live Apparent Wind Angle (AWA), True Wind Direction (TWD) shifts, Velocity Made Good (VMG), and Distance to Layline directly on your FrSky OpenTX/EdgeTX radio screen or phone.
* **Automated Boat Performance Profiling (`TRAIN` Mode):** Put the boat in `AUTO` + `TRAIN` mode on a quiet lake; it systematically sails 5° wind-angle steps, hill-climbs sail sheet trim every 10 seconds, executes 180° contra-tacks to cancel lake current, and builds a custom 360° Polar Diagram.
* **Autonomous Buoy & Waypoint Navigation (`AUTO` Mode):** Drop up to 3 virtual marks on a satellite/vector chart (or mark them live with transmitter switch `CH7`) and let the autopilot pick the highest-VMG tack/gybe, trim sheets automatically, and round marks.
* **Hardware-in-the-Loop (HIL) & Standalone Simulation:** Test sailing physics, wind shifts, and match-race tactics directly in a desktop/mobile browser (`SIM MODE`) or on the bench driving real servos (`ESP32 SIM`).
* **Multi-User Regattas, Match Races & Sail Schools:** Host real-world GPS fleet sails or strict one-design simulated regattas with live leaderboards, Baltic AIS collision alerts, and role-based VHF voice comms.

---

## 📂 Repository Structure

```text
sailingio/
├── firmware/                                # PlatformIO / FreeRTOS Integrated Autopilot Firmware
│   ├── platformio.ini                       # Target (esp32c6) & host unit test (native) environments
│   ├── src/
│   │   ├── main.cpp                         # FreeRTOS task spawning, NVS boot load & WebServer hook
│   │   ├── core/
│   │   │   ├── BoatState.h                  # Mutex-protected shared telemetry & state hub
│   │   │   └── NvsManager.h/.cpp            # ESP32 NVS flash persistence (72x11x2 polar, PID, WPs)
│   │   ├── drivers/
│   │   │   ├── SensorManager.h/.cpp         # 100 Hz MPU6050 IMU, HW/SW I2C AS5600 wind, Hall STW ISR
│   │   │   └── RcIoManager.h/.cpp           # 500 Hz S.Bus RX, S.Port GPS sniffer & 12-slot TX, LEDC PWM
│   │   ├── logic/
│   │   │   ├── PidController.h              # Shortest-path angular wrap-around discrete PID
│   │   │   └── SailingEngine.h/.cpp         # Pure C++ TWS/TWD math, IDW polar lookup, trainer & routing
│   │   └── web/
│   │       ├── WebGuiServer.h/.cpp          # Async HTTP REST endpoints (/api/*) & SoftAP manager
│   │       └── WebAssets.h                  # Gzipped PROGMEM single-file HTML5/JS/CSS marine UI
│   └── test/                                # Native PC Unity Unit Test Suite (19 automated tests)
│       ├── mocks/                           # Host mocks (Arduino.h, Wire.h, SoftWire.h, FreeRTOS, NVS)
│       ├── test_sailing_engine.cpp          # 8 tests: PID wrap, modes, polar IDW, trainer, TWS/TWD, ETA
│       ├── test_sensor_manager.cpp          # 5 tests: wind vane, 4096 rollover, Hall debounce, IMU RMS
│       └── test_rc_io_manager.cpp           # 6 tests: S.Bus decode, S.Port 0x7D unstuffing & 0x1B CRC
├── standalone-sensors/                      # Standalone Single-Sensor Arduino Sketches (ESP32-C3/C6)
│   ├── HeelWaveSensor_SPort.ino             # Standalone MPU6050 Heel (0x0400) & Wave RMS (0x0410) node
│   ├── DualWindSensor_SPort.ino             # Standalone Dual AS5600 Wind Vane & Anemometer node
│   └── SpeedThroughWater_SPort.ino          # Standalone A3144 Paddlewheel STW node
├── hardware/                                # Mechanical FreeCAD Macros & KiCad PCB Design
│   ├── cad/
│   │   ├── SmoothFlushPaddlewheel.py        # FreeCAD macro: Paddlewheel, Housing, O-Ring Plug & Template
│   │   ├── StackedWindSensor_Complete.py    # FreeCAD macro: 8 parametric parts (11 printed pieces) for wind pod
│   │   └── RC_Sailboat_Hub_Enclosure.py     # FreeCAD macro: Tongue-and-groove splash-proof controller box
│   └── pcb/
│       └── rc_sailboat_esp32c6.kicad_sch    # KiCad 8 schematic & 65.0 x 50.0 mm 2-layer carrier layout
├── opentx-lua/                              # FrSky OpenTX / EdgeTX Transmitter Lua Scripts & Widgets
│   ├── SCRIPTS/TELEMETRY/
│   │   ├── stwspeed.lua                     # Monochrome 128x64: Live STW speed (kts), trip NM, peak & avg
│   │   ├── sail.lua                         # Monochrome 128x64: Tilting hull horizon, heel & wave-chop bar
│   │   └── wind.lua                         # Monochrome 128x64: Rotating wind arrow, hull & STBD/PORT badge
│   └── WIDGETS/SailGauge/
│       └── main.lua                         # Color 480x272 widget (TX16S / Horus) for heel & wave intensity
├── server/                                  # Self-Hosted Multi-User Fleet & Regatta Hub (Docker)
│   ├── docker-compose.yml                   # Orchestrates Caddy, Node.js API/WS, PostgreSQL & LiveKit
│   ├── .env.example                         # Environment template (domain/LAN TLS, SMTP, JWT, LiveKit)
│   ├── Caddyfile                            # Automatic Let's Encrypt / internal LAN TLS & CORS proxy
│   ├── livekit.yaml                         # LiveKit WebRTC SFU ports (7881/TCP, 50000-50100/UDP)
│   ├── db/
│   │   └── init.sql                         # PostgreSQL 16 schema (users, boats, groups, events, RSVPs)
│   └── backend/
│       ├── Dockerfile                       # Multi-stage Node.js 20/22 Alpine production image
│       ├── package.json                     # Fastify, ws, pg, jose, livekit-server-sdk
│       └── src/
│           ├── index.ts                     # Server entrypoint & graceful shutdown
│           ├── config.ts                    # Zod-validated environment configuration loader
│           ├── db.ts                        # PostgreSQL connection pool & query helper
│           ├── auth.ts                      # Argon2id password hashing, 6-digit email OTP & JWT auth
│           ├── routes/
│           │   ├── authRoutes.ts            # /api/auth/register, /verify-otp, /login, /me
│           │   ├── fleetRoutes.ts           # /api/fleets, /boats, /events CRUD & membership
│           │   └── voiceRoutes.ts           # /api/voice/token LiveKit room token generator
│           ├── ws/
│           │   └── hub.ts                   # 1-2 Hz privacy-filtered WebSocket telemetry relay
│           └── sim/
│               └── regattaEngine.ts         # 1 Hz synchronized wind/gust engine & Match-Race brackets
└── docs/                                    # Engineering Reports, Schematics & Build Guides
```

---

## 🔗 End-to-End System Architecture

Sailingio connects five cooperating layers—from underwater and masthead sensors to the ESP32-C6 brain, FrSky radio link, skipper smartphone/PWA, and optional cloud/LAN Fleet Hub:

```text
+-----------------------------------------------------------------------------------+
|                        YOUR PUBLIC / LAN REGATTA SERVER                           |
|  [Caddy Reverse Proxy :443] ---> [Node.js / Fastify API + WebSocket Fleet Hub]    |
|                              |-> [PostgreSQL 16 (Users, Fleets, Events, Results)]  |
|                              |-> [LiveKit WebRTC SFU (VHF Push-to-Talk Audio)]     |
+-----------------------------------------+-----------------------------------------+
                                          ^
                                          | HTTPS REST / WSS (1-2 Hz) / WebRTC UDP
                                          v
+-----------------------------------------------------------------------------------+
|                      SKIPPER SMARTPHONE / TABLET / PC (PWA)                       |
|  - 5-Tab Marine MFD: [Dashboard] [Waypoints] [Fleet] [Polar] [Settings]           |
|  - Web Speech Voice Call-Outs ("Tack", "Gybe") & Web Audio Speed Variometer       |
|  - Offline Local Vector Chart + Online Esri/OpenSeaMap/Google Maps & AIS Overlay  |
|  - Acts as Wi-Fi Bridge between Local ESP32-C6 Boat and Central Fleet Hub         |
+-----------------------------------------+-----------------------------------------+
                                          ^
                                          | Local Wi-Fi 6 SoftAP / STA (192.168.4.1)
                                          v
+-----------------------------------------------------------------------------------+
|                  ONBOARD CONTROLLER: WAVESHARE ESP32-C6-ZERO                      |
|  [SensorTask 100Hz]  [RcIoTask 500Hz]  [SailingTask 50Hz]  [WebGuiTask Async]     |
+--------+---------------------+-----------------------+-------------------+--------+
         |                     |                       |                   |
         v                     v                       v                   v
 [Onboard Sensors]     [FrSky Receiver]       [FrSky S.Port Bus]    [Boat Actuators]
 - MPU6050 IMU (I2C)   - S.Bus RX (100k Inv)  - GPS Sniffer (0x0800) - Rudder Servo
 - Dual AS5600 Wind      16 RC Channels       - 12-Slot Telemetry    - Sail Sheet Winch
 - Hall STW Paddle       (CH5-CH8 Switches)     ID 0x1B -> OpenTX      (50 Hz LEDC PWM)
```

### How Everything Connects Together
1. **Sensors $
$\rightarrow$ ESP32-C6:** The ESP32-C6 fuses IMU motion (100 Hz), dual magnetic wind encoders (HW + SW I2C), paddlewheel Hall pulses (interrupt), and S.Port GPS packets into a thread-safe `BoatState` struct.
2. **Transmitter $\leftrightarrow$ Receiver $\leftrightarrow$ ESP32-C6:** Your FrSky receiver feeds 16 S.Bus channels into UART0 (`GPIO 2`) for manual sticks and mode/waypoint switches (`CH5–CH8`). Simultaneously, UART1 (`GPIO 16/17`) sniffs S.Port GPS frames and broadcasts 12 live sailing telemetry parameters (ID `0x1B`) back to your OpenTX/EdgeTX radio display and SD logs. Physical transmitter inputs always override smartphone web commands for instant safety recovery.
3. **ESP32-C6 $\leftrightarrow$ Mobile Phone / Browser:** The ESP32-C6 hosts a Wi-Fi Access Point (`RCSailboat_Telemetry` at `192.168.4.1`) or joins a shared lakeside hotspot, serving the compressed single-file HTML5 app directly from flash memory and streaming JSON telemetry at 2–4 Hz.
4. **Mobile Phone $\leftrightarrow$ Fleet Server (Optional):** When participating in a group sail, sail school, or regatta, the skipper's browser bridges local boat telemetry over HTTPS/WSS to the central Fleet Hub and connects to LiveKit for VHF voice communication.

---

## 🛠️ Hardware, PCB & Custom Marine Sensors

Everything inside the hull converges on a compact **65.0 mm × 50.0 mm**, 2-layer FR-4 carrier PCB (`rc_sailboat_esp32c6.kicad_sch`) housed inside a splash-resistant tongue-and-groove PETG/ASA enclosure (`RC_Sailboat_Hub_Enclosure.py`). A regulated **5V BEC** powers the system through a **470 µF 16V** bulk capacitor (`C1`) along the bottom board edge to absorb sail-winch current spikes without browning out the 3.3 V sensor rail.

### Master Wiring Netlist & GPIO Pinout (Waveshare ESP32-C6-Zero)

| Designator | Subsystem / Header | ESP32-C6 Pin | Electrical & Protocol Specification |
| :---: | :--- | :--- | :--- |
| **`U1`** | Waveshare ESP32-C6-Zero | `5V`, `GND`, `3V3` | 160 MHz RISC-V MCU; onboard LDO supplies +3.3 V sensor rail; ceramic antenna keep-out on left PCB edge. |
| **`J1`, `C1`** | 5V BEC Input & Bulk Filter | `5V (VBUS)` / `GND` | Regulated 5V BEC + `470 µF / 16 V` low-ESR electrolytic reservoir across +5 V and GND. |
| **`J2`** | MPU6050 6-Axis IMU (`0x68`) | `GPIO 6` (`SDA`), `GPIO 7` (`SCL`) | Hardware I2C (`100 kHz`), `4.7 kΩ` pull-ups (`R1`, `R2`) to 3V3. |
| **`J3`** | Bottom AS5600 Wind Vane (`0x36`) | `GPIO 6` (`SDA`), `GPIO 7` (`SCL`) | Hardware I2C (`100 kHz`), `DIR` tied to `GND`. |
| **`J4`** | Top AS5600 Anemometer (`0x36`) | `GPIO 4` (`SDA`), `GPIO 5` (`SCL`) | Bit-banged Software I2C (`4.7 kΩ` pull-ups `R3`, `R4`) to prevent `0x36` address collision. |
| **`J5`** | A3144 Hall Speed Sensor | `GPIO 3` (`STW_HALL_PULSE`) | Falling-edge hardware interrupt (`2 ms` debounce), `10 kΩ` pull-up (`R5`) to 3V3 (`0.03015 m/pulse`). |
| **`J6`** | FrSky RC Receiver | `GPIO 2` (`SBUS_RX`), `GPIO 10/11` | `UART0` at 100 kbps `8E2` (native RX inverted) + `GPIO 10/11` direct PWM capture. |
| **`J6`, `J7`** | FrSky S.Port Bus & GPS | `GPIO 16` (`TX`), `GPIO 17` (`RX`) | `UART1` at 57.6 kbps (native RX/TX inverted); `1 kΩ` series resistor (`R6`) on `GPIO 16` prevents bus contention. |
| **`J8`, `J9`** | Rudder & Sail Sheet Servos | `GPIO 18` (`RUD`), `GPIO 19` (`SHT`) | 50 Hz (`20 ms`), 16-bit LEDC PWM (`1000–2000 µs`); servo power drawn directly from +5 V BEC rail. |

### Custom 3D-Printed Marine Sensor Subsystems

1. **Flush Micro Paddlewheel (`SmoothFlushPaddlewheel.py` — ~7 g printed in ABS/PETG):**
   * **Hydrodynamic Design:** 19.2 mm OD 6-blade wheel (`3.6 mm` width) mounted flush along the hull centerline `5–10 cm` forward of the keel fin, with lower blades protruding just `~2.4 mm` beneath the hull for minimal drag.
   * **Zero Hull Wiring Penetrations:** Two `2 × 1 mm` neodymium disc magnets sealed inside the wheel trigger a dry **A3144 Hall-effect switch** seated inside a watertight dome above the hull floor.
   * **Tool-Free O-Ring Service Plug:** A slotted `AxleServicePlug` (`3 × 1 mm` silicone O-ring) lets you withdraw the `1.0 × 8.8 mm` stainless steel axle and wheel from inside the boat in seconds to clear weeds without ungluing the housing. Includes a `1:1` `HullCutoutTemplate` with centerline V-notches.

2. **Contactless Masthead Dual Wind Sensor (`StackedWindSensor_Complete.py` — ~43–45 g total):**
   * **Anti-Crosstalk Stacked Pod:** Mounted forward and angled `+15°` above the masthead on a `125 mm × 4.0 mm` carbon crane boom (`35 mm` pod OD), stacking two square **AS5600** encoders back-to-back across a `22 mm` center wall (`~32 mm` magnet separation).
   * **Light-Air Sensitivity (`< 3 kt`):** Both `2.0 mm` vertical shafts spin on solvent-degreased **MR52ZZ** (`2 × 5 × 2.5 mm`) miniature ball bearings with `6 × 2.5 mm` diametrically magnetized discs positioned `1.0–1.5 mm` from the conformal-coated AS5600 ICs.
   * **Top Anemometer & Bottom Wind Vane:** Top 3-cup rotor (`20 mm` hemispherical cups on `36 mm` carbon arms, `42.4 mm` sweep radius, `2.80` cup factor) measures Apparent Wind Speed; bottom counterweighted yacht-sail vane (`110 mm` boom, `32 × 34 mm` curved fin) measures Apparent Wind Direction (`0–359.99°`).

3. **Hull Attitude & Wave-Chop IMU (`GY-521 / MPU6050` — ~3 g):**
   * **Center-of-Gravity Mounting:** Conformal-coated and heat-shrunk MPU6050 mounted flat near the keel trunk with its X-axis aligned to the bow.
   * **Dual-Metric Filtering:** Automatically zeroes out up to `±15°` of shore-stand tilt during a 200-sample startup calibration, then runs a `100 Hz` complementary filter (`98%` gyro / `2%` accel), a low-pass filter (`α = 0.004`) for steady wind **Heel Angle**, and a 100-sample (`1 s`) rolling RMS window for **Wave-Rocking Intensity**.

### FrSky S.Port 12-Slot Telemetry Map (Physical ID `0x1B`)

| Slot | AppID | OpenTX / EdgeTX Sensor | Parameter | Scaling & Operational Notes |
| :---: | :---: | :--- | :--- | :--- |
| **0** | `0x0400` | `Tmp1` | Steady Heel Angle | Degrees (`°`), low-pass filtered (`α = 0.004`) |
| **1** | `0x0410` | `Tmp2` | Wave Rocking RMS | Degrees (`°`), 1-second rolling window |
| **2** | `0x0840` | `Hdg` | Apparent Wind Direction (AWD) | `0.01°` (`0–359.99°` relative to bow) |
| **3** | `0x0A00` | `ASpd` | Apparent Wind Speed (AWS) | `0.1 kts` |
| **4** | `0x0500` | `RPM` | Speed Through Water (STW) | `kts × 100` (paddlewheel Hall sensor) |
| **5** | `0x0600` | `Fuel` | Speed to Waypoint (VMG) | `kts × 100` |
| **6** | `0x0100` | `Alt` | Distance to Layline | `0.01 m` perpendicular cross-track distance |
| **7** | `0x0210` | `VFAS` | Polar Tracking Loss | `0` = Polar mapped OK, `100` = Unmapped cell alert |
| **8** | `0x0A10` | `ASpd` (Virtual 2) | True Wind Speed (TWS) | `0.1 kts` (GPS SOG vector subtraction) |
| **9** | `0x0850` | `Hdg` (Virtual 2) | True Wind Direction (TWD) | `0.01°` (`0–359.99°` true/magnetic north) |
| **10** | `0x0860` | `Hdg` (Virtual 3) | Course to Waypoint (CTW) | `0.01°` great-circle bearing to active waypoint |
| **11** | `0x0610` | `Fuel` (Virtual 2) | Waypoint ETA | Remaining seconds (`uint32`; `0` if `VMG ≤ 0.05 m/s`) |

---

## ⚙️ ESP32-C6 Firmware Architecture

Because the ESP32-C6 runs on a **single-core 160 MHz RISC-V** CPU, blocking operations like Wi-Fi packet handling or NVS flash writes must never stall real-time steering. The firmware isolates responsibilities into four deterministic FreeRTOS tasks communicating through a mutex-protected `BoatState` snapshot hub:

| FreeRTOS Task | Rate | Priority | Core Responsibilities |
| :--- | :--- | :--- | :--- |
| **`SensorTask`** | `100 Hz` (Deterministic) | **Priority 4** (Highest) | Polls MPU6050 IMU & dual AS5600 wind encoders, runs complementary (`98% gyro / 2% accel`) & RMS wave filters, and computes paddlewheel STW. |
| **`RcIoTask`** | `~500 Hz` (2 ms cycle) | **Priority 3** | Unpacks 25-byte S.Bus frames, sniffs S.Port GPS packets (`0x7D` unstuffing), serves 12-slot `0x1B` telemetry polls, and drives 50 Hz LEDC servo PWM. |
| **`SailingTask`** | `50 Hz` (Deterministic) | **Priority 2** | Evaluates `MANUAL / HEADING / AUTO / TRAIN` FSM, computes True Wind vectors, runs shortest-path PID loops, interpolates the `72 × 11` polar table, and handles obstacle avoidance. |
| **`WebGuiTask`** | Event-Driven | **Priority 1** (Lowest) | Serves the Gzipped PROGMEM web interface and JSON REST/WebSocket endpoints without interrupting control loops. |

* **Hardware-Agnostic Sailing Engine:** `SailingEngine.cpp` contains zero hardware API calls, enabling **19 automated native Unity unit tests** (`pio test -e native`) on a host PC using lightweight mocks.
* **Polar Neighborhood Interpolation & Flash Wear Protection:** Queries the `72 × 11 × 2` NVS array using Inverse-Distance Weighted (IDW) interpolation across a `±15°` wind angle and `±3 m/s` wind speed window. During training, flash writes occur only once per completed leg (`0.1–10.0 cables`) to protect flash endurance.

---

## 📻 OpenTX / EdgeTX Telemetry & Lua Scripts

Even without a smartphone in hand, your FrSky OpenTX (`2.3+`) or EdgeTX (`2.8+`) transmitter acts as a complete two-way telemetry console and SD-card CSV data logger:

* **`stwspeed.lua` (Monochrome `128×64`):** Integrates live STW (`kts`) into cumulative Trip Distance (`NM`), tracks Peak and Average moving speed, and renders a scaled `0–6 kt` speed bar (`[ENT Long]` resets trip stats).
* **`sail.lua` & `SailGauge/main.lua` (`128×64` Monochrome & `480×272` Color Widget):** Renders a live rotating vector sailboat silhouette against a dotted waterline, displays `PORT` / `STBD` heel angle, tracks session peak heel, and draws a wave-rocking intensity bar.
* **`wind.lua` (Monochrome `128×64`):** Draws a compass ring with a centered hull silhouette, rotating apparent wind arrow, `STBD` / `PORT` / `HEAD` / `RUN` tack badge, and live AWS readout.
* **Physical Transmitter Switches (Default S.Bus Mapping):**
  * **`CH5` (3-Pos):** `MANUAL` (Bottom) / `HEADING` (Middle) / `AUTO` (Top).
  * **`CH6` (3-Pos):** Active Waypoint Selector (`WP1` / `WP2` / `WP3`).
  * **`CH7` (Momentary):** Saves current GPS position into the active waypoint slot in NVS flash.
  * **`CH8` (2-Pos):** Toggles Automated Contra-Tack Polar Training when in `AUTO` mode.

---

## 📱 Mobile & Desktop User Interface (5 Views)

Served directly from ESP32-C6 flash (`http://192.168.4.1`) or hosted as a Progressive Web App (PWA), the interface uses a glare-free **Garmin Marine Dark Theme** for live sailing and an **iOS Grouped Inset Theme** for configuration:

1. **Dashboard (Marine MFD):**
   * Head-up SVG Wind Rose displaying Boat Heading, Apparent Wind (`AWD`), True Wind (`TWD`), Waypoint Bearing bug (`CTW`), Sea Drift vector, and shaded Port/Starboard layline cones.
   * Live telemetry tiles (`STW`, `SOG`, `VMG WP`, `AWS`, `TWS`, `Heel / Wave RMS`, `Layline Distance`, `WP ETA`, `Rudder / Sheet`, `Drift`) and one-tap `MANUAL / HEADING / AUTO / TRAIN` mode controls.
2. **Waypoints (Tactical Chartplotter & HUDs):**
   * Dual map engine: online **Esri / Google Maps + OpenSeaMap** nautical charts or an offline HTML5 canvas **Local Vector Chart** with metric range rings.
   * Plots live GPS breadcrumbs, 1-minute COG/SOG vectors, 10-minute drift vectors, wind-shift uncertainty cones, **live Baltic AIS ship traffic with CPA/TCPA collision warnings**, and peer fleet boats.
   * Right-side 4-part HUD stack: *True Wind (1m)*, *Rudder Angle*, *Sheet Trim Efficiency*, and *Boat Attitude / Luffing Indicator*.
3. **Polar Diagram (360° Performance Curve):**
   * Visualizes learned speed envelopes across wind bins (`ALL`, `2`, `4`, `6`, `8+ m/s`), plots your real-time `(AWA, STW)` operating dot, and displays NVS table coverage (`%`), optimal upwind beat angle, and optimal downwind gybe angle.
4. **Fleet Hub & Events (Multi-User Regattas & VHF):**
   * Passwordless email OTP registration, multi-boat hangar management, public/private group discovery, and bi-directional invites.
   * Supports **Casual Fleet Sails**, **Sail School** (full trim/luffing coaching telemetry), and **Match-Race Cup** tournaments (automatic seeding into Group A/B round-robins, Quarter-Finals, Semi-Finals, and Final under RRS rules).
   * Built-in **Marine VHF Voice Bar** supporting *Push-to-Talk (PTT)*, *Open Duplex*, or *Instructor Broadcast* modes.
5. **Settings (System, Physics & Transmitter Setup):**
   * Configure Wi-Fi SoftAP SSID/IP, Fleet Hub URL, S.Bus channel mappings (`CH1–CH16`), manual/GPS waypoints (`WP1–WP3`), audio voice/variometer toggles, and simulation physics parameters (*Heel Rate*, *Weather Helm Gain*, *Leeway Factor K*, *Sea Drift*).

---

## 🌐 Multi-User Fleet, Regatta & Voice Server

For clubs and regatta organizers, the optional self-hosted backend runs as a 4-container **Docker Compose** stack on any Linux x86_64 or ARM64 host (including Raspberry Pi 4/5):

| Container / Service | Technology | Role |
| :--- | :--- | :--- |
| **`caddy`** | Caddy 2 (Alpine) | Automatic TLS certificates (Let's Encrypt ACME or internal LAN Root CA), CORS enforcement, and reverse proxying for `/api/*`, `/ws`, and `/rtc*`. |
| **`api`** | Node.js 20/22 + TypeScript + Fastify + `ws` | REST API, Argon2id + 6-digit Email OTP auth, privacy-filtered WebSocket telemetry relay (`1–2 Hz`), 1 Hz synchronized weather/gust simulator, and Match-Race bracket engine. |
| **`postgres`** | PostgreSQL 16 (Alpine) | Persistent storage for users, profiles, boat hangars, sailing groups, JSONB weather/lock rules, calendars, RSVPs, and race standings. |
| **`livekit`** | LiveKit Server (Go SFU) | Ultra-low-latency WebRTC Opus audio rooms for fleet VHF push-to-talk and sail-school coaching. |

---

## 🚀 Quick Start & Deployment

### 1. Firmware Build & Native Unit Tests (PlatformIO)
```bash
cd firmware

# Run all 19 native PC unit tests (SailingEngine, SensorManager, RcIoManager)
pio test -e native

# Compile and flash firmware to Waveshare ESP32-C6-Zero
pio run -e esp32c6 -t upload

# Monitor serial boot output at 115,200 baud
pio device monitor -b 115200
```

### 2. Generating 3D-Printable Sensor STLs (FreeCAD)
1. Open FreeCAD and create a new empty document (`Ctrl+N`).
2. Open **Macro $
ightarrow$ Macros...**, load any of the three macros in `hardware/cad/` (`SmoothFlushPaddlewheel.py`, `StackedWindSensor_Complete.py`, or `RC_Sailboat_Hub_Enclosure.py`), and click **Execute**.
3. Export each generated part to `.stl` and slice in **ASA or PETG** (`0.12–0.16 mm` layer height; avoid PLA due to hull/masthead sun heat).

### 3. Standalone Browser Simulator (Zero Hardware Needed)
Open `index.html` directly in Chrome, Safari, or Edge on any phone or PC to launch **`SIM MODE`**, complete with a live sailing physics engine, keyboard arrow steering, synthetic wind/gust controls, and crossing AIS vessels.

### 4. Self-Hosted Fleet & Regatta Server (Docker Compose)
```bash
# Deploy to /opt/rcsail on any Linux server or Raspberry Pi
cd /opt/rcsail/server
cp .env.example .env   # Configure SITE_ADDRESS, JWT_SECRET, DB & LiveKit keys

# Start Caddy, API/WebSocket Hub, PostgreSQL, and LiveKit SFU
docker compose up -d --build

# Verify running services and database schema
docker compose ps
docker compose exec postgres psql -U rcsail -d rcsail -c "\dt"
```

---

## 🤝 Contributing

Contributions from RC sailors, embedded developers, CAD designers, and web engineers are warmly welcome! Whether you are adapting the 3D-printed sensors to a new hull class, tuning PID/polar algorithms, or adding new OpenTX Lua gauges:

1. **Fork the repository** and create a feature branch (`git checkout -b feature/my-improvement`).
2. **Verify firmware changes natively:** Run `pio test -e native` inside `firmware/` and ensure all 19+ Unity unit tests pass before submitting. If adding new navigation math or protocol parsing, include corresponding mock tests in `firmware/test/`.
3. **Keep core logic hardware-agnostic:** Place sailing math and state transitions in `firmware/src/logic/` without direct Arduino/ESP-IDF calls so host unit tests continue running cleanly.
4. **Open a Pull Request** with a clear description of your changes, test results, and on-the-water notes if applicable.

---

## 📄 License

This project is open-source software licensed under the **Apache 2** — see the `LICENSE` file for full details.
