# Sailingio Web GUI — User & Operator Guide

The Sailingio Web GUI is a mobile- and desktop-friendly tactical sailing interface built for 1-meter RC sailboats (such as IOM, Marblehead, and DragonFlite 95). It connects either to live ESP32-C6 boat hardware or runs in standalone/server-synced **Simulator Mode** across five primary tabs.

## Quick-Start Guide: From Sign-Up to Racing

### 1. Create a Skipper Account & Verify E-Mail
1. Open the **Fleet** tab and locate **Card 1 — Skipper Account**.
2. Confirm the **Hub URL** matches your Sailingio server address and click **Save URL**.
3. Click **Create Account**, enter your **Username** (min 3 chars), **Display Alias**, **E-mail**, **Hometown** (click **Locate** to set your local timezone and coordinates), and **Password**, then click **Register**.
4. Check your e-mail for the **6-digit passcode**, switch to **Activate Code**, enter your e-mail and passcode, and click **Verify & Activate**.

### 2. Add & Configure Your Boat
1. Once logged in under **Card 1**, enter your boat's sail number or name (e.g., `SWE 42`) and click **+ Boat**.
2. Open the **Settings** tab to choose your **Boat Hull Color**, **Max Rudder Angle**, and simulation parameters (`Heel Rate`, `Weather Helm`, `Leeway`), then return to **Fleet -> Card 1** and click **Save Boat** to store them to your profile.

### 3. Join an Event (Accept an Invite or Request to Join)
- **Receiving & Accepting an Invite**:
  - Look at **Card 4 — Pending Invites & Join Approvals** (updates automatically every 3 seconds).
  - Click **Accept** on any incoming invitation (`Invited You`) to become an approved event member.
  - *Tip*: You can also preview event details first by selecting the invited event in **Card 2** and clicking **View Event**.
- **Creating a Join Request (Public Events)**:
  - In **Card 2 — Events, Match Races & Schools**, select an open listed event from the browse dropdown and click **Request Join**.
  - Once the event owner or admin approves your request, the event appears in **Card 3**.

### 4. Attend an Active Event
1. In **Fleet -> Card 3 — Active Event & VHF Voice**, select your approved event from the dropdown.
2. Review the **Event Telemetry & VHF Consent** dialog (showing shared telemetry fields, allowed sailing modes, and voice mode) and click **Approve & Enter Event**.
3. Switch to the **Waypoints** tab:
   - Before `T-05:00`, your boat waits in the **Pre-Start Holding Lobby** with a countdown clock.
   - At `T-05:00`, the horn sounds and boats enter the pre-start area to maneuver for the `T-00:00` start gun, then sail the course (`WP2 -> WP3 -> WP1 -> WP2 -> Finish`).

### 5. Steering & Sheet Trimming (Desktop & Mobile)
- **AUTO Mode**: Autonomous tactical sailing (upwind laylines, downwind gybes, mark rounding, and RRS right-of-way). You can temporarily nudge the rudder with `Left` / `Right` arrow keys (`<` / `>`) and release to resume autopilot.
- **HEADING Mode**: Autopilot holds your compass heading; steer target heading with `Left` / `Right` (`-10°`, `-1°`, `+1°`, `+10°` on touch) and trim sails manually.
- **MANUAL Mode**: Full manual control. Use `Left` / `Right` arrow keys to slew the rudder and `Up` / `Down` arrow keys to haul in or ease out the mainsheet/jib trim.
- **Mobile / Touch Controls**: Enable **Touch Helm & Sheet Controls** in **Settings -> Navigation** (on by default on touchscreens) to reveal the floating dual-thumb dock in `MANUAL` and `HEADING` modes.

### 6. Using the VHF Voice Service
1. Before racing, click **Sound Check** in **Fleet -> Card 3** to test your speaker chime, select your microphone, adjust **Microphone Gain Boost** (`1.0x–5.0x`), and test with **Record 3s Voice & Play Back**.
2. Once entered into an event with voice enabled (`PTT Only`, `Open Duplex`, or `Instructor Broadcast`), audio connects automatically (`Voice: Ready`).
3. Press and hold **HOLD TO TALK (VHF)** in **Card 3** (or **VHF PTT** on the **Waypoints** toolbar) while speaking, and release to listen.

---


## 1. Dashboard Tab

> **Purpose:** Your primary shore-side instrument console for monitoring real-time wind, boat speed, heel, compass rose vectors, and switching between Manual, Heading, Auto, and Polar Training modes at a glance.

![Dashboard View](images/01-dashboard.png)

- **Sailing Mode Bar**:
  - **MANUAL**: Direct rudder and sheet trim control.
  - **HEADING**: Compass autopilot holds your selected target heading while you trim the sheet.
  - **AUTO**: Autonomous tactical sailing (upwind beating on optimal VMG laylines, downwind gybing, pre-start timing, mark rounding, and RRS collision avoidance).
  - **TRAIN**: Toggles live polar table learning while sailing.
  - *Note*: If an active Fleet Hub event restricts the **Sail Mode** (`Manual` or `Heading`), higher modes are automatically disabled.
- **Compass & Wind Rose**: Displays **Heading (`HDG`)**, **Course to Waypoint (`CTW`)**, **Apparent Wind Angle (`AWA`)**, and color-coded needles for **AWD**, **TWD**, **CTW**, and **Sea Current Drift**.
- **Telemetry Grid**: Live readouts for **STW**, **SOG**, **VMG WP**, **AWS**, **TWS**, **Heel / Wave RMS**, **Layline Distance**, **Waypoint ETA**, **Rudder Angle / Sheet %**, and **Current Set / Speed**.

## 2. Waypoints Tab (Chart Plotter & Race Control)

> **Purpose:** Your tactical race chart and live regatta control center—used to place or inspect course marks, track start countdowns, monitor laylines and AIS traffic, hail RRS protests, and follow live race standings.

![Waypoints Chart Plotter](images/02-waypoints.png)

- **Pre-Start Holding Lobby, WP 1 Venue Photo & Race Clock Bar**: Before `T-05:00`, boats wait in the pre-start lobby (featuring the J-Class *Endeavour* backdrop and an automatic upper-right geotagged landmark/harbor photo card sourced near `WP 1` via Wikimedia Commons / Wikipedia GeoSearch, with optional Google Places fallback). At `T-05:00`, boats release into the pre-start maneuvering area with automated acoustic starting horns (`5m`, `4m`, `1m`, `30s`, `10s–1s`, and `Start`).
- **Interactive Chart & Tactical Overlays**: Tap or drag `WP 1`–`WP 3` (when not locked by an event). Displays 60s wake trail, heading line, 1-min `COG/SOG` vector, 10-min drift vector, port/starboard laylines with 1-min wind-shift cones, the **Race Ship** start/finish line, mark-rounding bisectors, peer fleet boats, and live Baltic **AIS** targets with `CPA/TCPA` banners.
- **Top-Right Map HUDs**: **True Wind (1M)**, **Rudder** deflection bar, **Sheet Trim** bar vs. polar optimal %, and **Boat Attitude** (top-down boom/sail + stern heel).
- **PROTEST Button & Automatic RRS Umpire (Left Edge)**: Shown during **Fleet Race** and **Match Race** events. Evaluates nearby boats within `8 m` using **RRS / Appendix E (1m RC scale)**, displays the **Umpire Ruling Banner**, speaks the full ruling aloud when Voice Call-Outs are enabled, and applies **+2 penalty points** (Fleet Race) or requires a **360° penalty turn** before finishing (Match Race).

```mermaid
sequenceDiagram
  participant Skipper as Protesting Skipper
  participant Umpire as Auto RRS / App. E Umpire
  participant Fleet as Peer Boat / Scoreboard

  Skipper->>Umpire: Tap PROTEST (<= 8m hail zone)
  Umpire->>Umpire: Check Rules 10, 11, 12, 13, 18.2 (4m), 21.1
  alt Infringement Found
    Umpire-->>Skipper: Red Banner + Spoken Rule & Motivation
    Umpire->>Fleet: Broadcast UMPIRE_RULING
    Fleet->>Fleet: Fleet: +2 pts penalty | Match Race: 360° Turn Required
  else No Breach
    Umpire-->>Skipper: Green Flag Banner + Spoken Dismissal
  end
```

### Mobile Dual-Thumb Helm & Sheet Controls

![Mobile Touch Helm Controls](images/03-touch-helm.png)

When **Touch Helm & Sheet Controls** is enabled in **Settings** (on by default on mobile/tablet touchscreens) and sailing in `MANUAL` or `HEADING` mode, a floating dual-thumb dock appears above the tab bar for simultaneous left-thumb sheet trim (`IN` / `OUT`) and right-thumb rudder (`PORT` / `0°` / `STBD`) or heading nudges (`-10°`, `-1°`, `+1°`, `+10°`).

## 3. Fleet Tab (Fleet Hub & Events)

> **Purpose:** The social and regatta management hub where you manage your skipper account and boats, create or join Fleet Races, Match-Race Cups, and Sail Schools, communicate over VHF voice, and view multi-heat series scoreboards.

![Fleet Hub Overview](images/06-fleet-hub.png)

1. **Card 1 — Skipper Account**: Configure the Fleet Hub server URL, sign in, register (with hometown geolocation and 6-digit email OTP verification), recover credentials, or manage/delete your account. Create and select **Boats** with saved hull colors and physics configs.
2. **Card 2 — Events, Match Races & Schools**:
   - **Browse, Join, Invite & Participants**: Join listed events, invite skippers by username/alias/email, and inspect the **Participants** roster or **Match-Race Cup** bracket.

![Create Event Modal](images/07-create-event.png)

   - **Create / Edit / View Event (10 Numbered Cards & Central Course Waypoints)**:
     - **1. Event Name & Format**: Title, 360-character description, and format (`Fleet Event`, `Match Race` with cup bracket settings, or `Sail School`).
     - **2. Event Environment & Visibility**: `Real-World` or `Simulated` (with optional **One-Type Boats** polar/physics sync) and `Listed` or `Private` visibility.
     - **3. Place of Event (Real-World)**: Venue lookup and draggable mini-map pin.
     - **4. Event Course Waypoints (`Copy waypoints`)**: Centrally stores `WP 1`–`WP 3` in the database and syncs them to all participants and AI bots when the event starts. On **Create**, the active Waypoints tab coordinates are pre-filled and saved automatically even if `Copy waypoints` is not pressed; on **Edit**, existing event waypoints are preserved unless you press **Copy waypoints** (to pull updated marks from the Waypoints tab) or edit the coordinate inputs directly; in **View** mode, the `Copy waypoints` button is hidden and coordinates are read-only.
     - **5–10. Schedule, Wind/Current, Telemetry, Voice, Sail Mode & Bots**: Date/time/duration and recurrence (**Continuous** `-5m` rollover, `2–10` presets, or `2–99` custom count), simulated wind & sea current, exposed telemetry fields, **Voice Service Mode**, **Sail Mode** (`Auto`, `Heading`, `Manual`), and **Sailing Bots** (`0–5` AI skippers in Auto mode for Fleet Races, excluded from scoreboards).
3. **Card 3 — Active Event & VHF Voice**: Select an approved event and approve the **Telemetry & VHF Consent** prompt to start live telemetry and LiveKit audio. Includes **Sound Check** (chime, mic selector, `1.0x–5.0x` gain, input meter, and 3s echo playback) and **HOLD TO TALK (VHF)**.
4. **Match-Race Cup Tournament Card**: Shows RRS edition, umpire mode, sign-up deadline, group pools, QF, SF, and Final bracket with 1-on-1 spectator isolation.
5. **Card 4 — Pending Invites & Join Approvals**: Accept/decline incoming invites and join requests, or delete outgoing invites.
6. **Card 5 — Live Event Telemetry & Standings**: Live table of online boats (including AI bots) showing `SOG`, `HDG`, `TWS`, `VMG`, and active waypoint.
7. **Card 6 — Boat Series & Regatta Scoreboard**: RRS Low-Point standings across heats (1 discard at 4+ heats) or weighted rankings across all events.

### Event & Regatta Lifecycle

Once you enter an active event in **Card 3**, the race progresses automatically through the pre-start lobby, starting sequence, course legs, and (for continuous series) automatic rollover:

```mermaid
flowchart TD
  Start([Join Event]) --> Lobby[Holding Lobby Before T-05:00]
  Lobby -->|T-05:00 Horn| PreStart[Pre-Start Maneuvering Area]
  PreStart -->|T-00:00 Start Gun| Racing[Course: WP2 -> WP3 -> WP1 -> WP2 -> Finish]
  Racing -->|Continuous Event| PreStart
  Racing -->|Duration Ends| Done([Event Ended])
```

## 4. Polar Tab

> **Purpose:** The boat's aerodynamic and hydrodynamic performance profiler, allowing you to inspect target speeds and optimal sheet trim angles across wind bins and train the polar curve while sailing.

![Polar Diagram](images/04-polar.png)

- **Wind Speed Bin Filter**: View `ALL` curves or isolate `2`, `4`, `6`, or `8+ m/s` apparent wind bins.
- **Polar Canvas & Metrics**: Plots target boat speed (`kt`) across `0°–360°` apparent wind angles with a live green dot for current `AWD`/`STW`, trained coverage (`%`), **Target STW**, **Optimal Sheet %**, **Best Beat/Run Angles**, and **Start/Stop Training**.

## 5. Settings Tab

> **Purpose:** The vessel, physics, and system configuration screen for tuning hull behavior (heel, weather helm, leeway, sea drift), enabling mobile touch controls, mapping RC channels, and configuring network settings.

![Settings View](images/05-settings.png)

- **Navigation**: Wind speed units (`kt`, `m/s`, `Bft`), **Voice Call-Outs**, **Speed Variometer Beeps**, **AIS Traffic Overlay**, **Touch Helm & Sheet Controls**, and `WP 1`–`WP 3` coordinates.
- **Boat Settings**: Hull color, max rudder deflection (`15°–60°`), and RC channel mappings (`Mode`, `Waypoint Select`, `Record Waypoint`, `Polar Training`).
- **Simulation, Network & System**: Hardware-in-the-loop toggle, **Heel Rate**, **Sea Drift**, **Weather Helm**, **Leeway Factor**, Wi-Fi/API settings, **Reset Polar**, **Factory Reset**, and **Save & Apply Settings**.


## 6. Racing Rules of Sailing (RRS & Appendix E — 1-Meter RC Scale)

> **Purpose:** Reference guide for the World Sailing Racing Rules of Sailing (RRS 2025–2028) and **Appendix E (Radio Sailing Racing Rules)** enforced by both the **AUTO-mode collision avoidance** engine and the **Automatic RRS Umpire** (`PROTEST` button).

All tactical distances in Sailingio are calibrated to a **1.0-meter RC sailboat hull length (`1 L = 1.0 m`)** (such as IOM, Marblehead, or DragonFlite 95).

### Right-of-Way & Tactical Distance Thresholds

- **Protest Hailing Zone (`8.0 m` / `8 Boat Lengths`)**:
  - Maximum visual hailing distance from the protesting boat on the pond/shore. Boats beyond `8.0 m` are outside the umpire's active incident window.
- **RRS Rule 10 — Opposite Tacks (`4.0 m` / `4 Boat Lengths`)**:
  - When boats are on opposite tacks, a **Port-tack boat** (wind coming over the port bow) must keep clear of a **Starboard-tack boat** (wind coming over the starboard bow) within `4.0 m`.
- **RRS Rule 11 — Same Tack, Overlapped (`3.0 m` / `3 Boat Lengths`)**:
  - When boats are on the same tack and overlapped, the **Windward boat** (closer to the true wind) must keep clear of the **Leeward boat** within `3.0 m`.
- **RRS Rule 12 — Same Tack, Not Overlapped (`3.0 m` / `3 Boat Lengths`)**:
  - When boats are on the same tack and not overlapped, the boat **clear astern** must keep clear of the boat **clear ahead** within `3.0 m`.
- **RRS Rule 13 — While Tacking (`3.0 m` / `3 Boat Lengths`)**:
  - After a boat passes head-to-wind, she must keep clear of other boats until she is on a close-hauled course (`within 22° of true wind` inside `3.0 m`).
- **RRS Rule 18.2 (Appendix E) — Mark-Room Zone (`4.0 m` / `4 Boat Lengths`)**:
  - Under **Appendix E**, the zone around a course mark is **4 hull lengths (`4.0 m`)** for radio-controlled boats (compared to 3 lengths for full-size yachts). An outside boat must give mark-room to an inside overlapped boat within `3.5 m` separation inside the `4.0 m` mark zone.
- **RRS Rule 21.1 — Returning After Over Early / OCS (`4.0 m` / `4 Boat Lengths`)**:
  - A boat sailing toward the pre-start side of the starting line to clear an **OCS (On Course Side)** premature start must keep clear of all boats that are not returning (`within 4.0 m`).

### Penalties & Umpire Rulings

- **Fleet Race (`casual`)**:
  - Each accepted protest adds **+2.0 penalty points** to the penalized boat's heat score in the Series Scoreboard and displays a `+2 PTS PENALTY` badge on the live Regatta Standings.
- **Match Race (`match_race`)**:
  - An accepted protest assigns a **360° Penalty Turn** (one tack and one gybe in the same direction). The boat cannot legally cross the finish line until the full `360°` heading rotation is completed and cleared by the umpire.
- **Dismissal (Green Flag)**:
  - If no rule breach occurred within the `8.0 m` hailing zone—or if the protesting boat itself was the give-way boat—the umpire dismisses the protest with a green-flag banner and spoken motivation.

---

## System & GUI Architecture

```mermaid
flowchart LR
  subgraph Client["Browser / Mobile Web GUI"]
    DB["Dashboard Tab"]
    WP["Waypoints & Umpire Tab"]
    FH["Fleet Hub Tab"]
    PL["Polar Tab"]
    ST["Settings & Touch Helm"]
  end

  subgraph Stack["Raspberry Pi / Docker Stack"]
    CD["Caddy Reverse Proxy"]
    API["Express + WebSocket Hub"]
    BOT["Server Bot Fleet (0-5 Auto)"]
    PG[("PostgreSQL")]
    LK["LiveKit VHF SFU"]
  end

  Client <-->|HTTPS / WSS| CD
  CD -->|/api/* & /ws| API
  CD -->|/rtc*| LK
  API <--> PG
  API <--> BOT
```

## Reporting a Bug

When signed in to Fleet Hub, a **Report Bug** button appears next to **? Help** in the top bar.

1. Click **Report Bug** to open the bug report dialog.
2. Enter a **Bug Title**, **Description**, and **How to Reproduce**.
3. Click **Submit Bug Report**. The server files a GitHub issue with the following details attached automatically:
   - Your skipper username and e-mail address
   - UTC timestamp of the report
   - Browser type and version
   - Current WebSocket connection status
   - The last 30 seconds of telemetry data
4. Both you and the repository administrator receive an e-mail notification once the report is submitted.

> **Session note:** If your session expires or is revoked (for example, after changing your password on another device), the app automatically signs you out on the next request so you can log in again cleanly.

> **Telemetry attachment scope:** Clicking **Report Bug** freezes the preceding 30 seconds (UTC `windowStart .. windowEnd`) of own telemetry (`tx_own`, including private/unshared fields, plus 1 Hz `tx_own_local` state), peer boat telemetry (`rx_peer`), and server environment frames such as wind, gusts, and sea current (`rx_server`).
