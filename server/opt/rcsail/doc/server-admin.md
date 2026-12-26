# Server Deployment and Administration Manual

## 1. High-Level Architectural Context

**MySailingio** is a real-time RC sailboat telemetry, autonomous autopilot, tactical chartplotting, and multi-user regatta platform. Skippers connect via a web browser (desktop, tablet, or smartphone) using either an integrated browser physics simulator or a physical ESP32-C6 telemetry bridge onboard an RC sailboat.

### Core Server Components

| Component | Container / Technology | Role & Responsibilities |
| :--- | :--- | :--- |
| **Reverse Proxy & TLS Edge** | `caddy` (`caddy:2-alpine`) | Terminates HTTPS (`443/tcp`) and HTTP (`80/tcp`), automatically provisions and renews Let's Encrypt or internal self-signed certificates, serves the static frontend SPA (`public/`), and routes `/api/*`, `/ws*`, and `/rtc*`. |
| **Application & Telemetry Hub** | `api` (Node.js 22 + TypeScript + Express + `ws`) | Handles skipper authentication (Argon2id + 6-digit email OTP + JWT), event/regatta lifecycle, AI sailing bots, simulated weather/current physics, RRS/Appendix E automatic umpire rulings, live WebSocket fleet telemetry (`1 Hz`), and transactional SMTP emails (`nodemailer`). |
| **Relational Database** | `postgres` (`postgres:16-alpine`) | Stores verified users, skipper profiles/timezones, boat hardware configs, sailing events/courses/waypoints, invitations, match-race brackets, and RRS Low-Point race results in a persistent Docker volume (`pgdata`). |
| **Real-Time VHF Voice SFU** | `livekit` (`livekit/livekit-server`) | WebRTC Selective Forwarding Unit providing low-latency Push-To-Talk (PTT), Open Duplex fleet audio, and Instructor Broadcast channels (`7880/tcp`, `7881/tcp`, `7882/udp`, `3478/udp`, `50000–60000/udp`). |
| **Client Web App (SPA)** | Browser (`public/index.html`) | Single-page tactical dashboard, Leaflet/OpenSeaMap/Esri chartplotter, polar performance profiler, Fleet Hub, and Playwright headless Chromium E2E test target. |

### Component Interaction & Network Flow Schematic

```text
+-----------------------------------------------------------------------+

|                       Skipper Browser / Mobile                        |
|  - Tactical Chartplotter (Leaflet + OpenSeaMap) & Polar Profiler      |
|  - Dual-Thumb Touch Controls / Keyboard / ESP32-C6 Serial/Wi-Fi       |
+-------------------+-----------------------+---------------------------+

                    | HTTPS (443)           | WSS (/ws & /rtc) + WebRTC
                    v                       v
+-----------------------------------------------------------------------+

|                     Caddy Reverse Proxy (Edge)                        |
|  - Ports 80/tcp & 443/tcp (Auto Let's Encrypt ACME or Internal TLS)   |
|  - /*       -> Static SPA (/srv/public)                               |
|  - /api/*   -> api:3000 (REST API)                                    |
|  - /ws*     -> api:3000 (Live Fleet Telemetry & Race Clock Sync)      |
|  - /rtc*    -> livekit:7880 (WebRTC Signaling)                        |
+---------+-----------------------------+-------------------------------+

          |                             |
          v                             v
+-----------------------------+   +-------------------------------------+

|   Node.js API & WS Hub      |   |   LiveKit WebRTC SFU (livekit)      |
|   (api:3000)                |   |   - TCP 7881 / UDP 7882, 3478       |
|   - Auth, OTP, JWT          |   |   - UDP 50000-60000 (Media RTP)     |
|   - Fleet Sync & AI Bots    |   |   - PTT / Open Duplex / Broadcast   |
|   - Auto RRS Umpire         |   +-------------------------------------+
|   - Mailer (SMTP / CID)     |
+----+-------------------+----+

     | SQL (5432)        | Outbound SMTP (465/587)
     v                   v
+-------------------+   +-----------------------------------------------+

| PostgreSQL 16     |   | External SMTP Relay (e.g., One.com, SES)      |
| (postgres:5432)   |   | - 6-Digit OTP, Password Reset, Invites,       |
| - Volume: pgdata  |   |   Join Requests, 1h Reminders & Alert Emails  |
+-------------------+   +-----------------------------------------------+
```

## 2. Server Installation & Deployment Profiles

### Bootstrap Download & Initial Installation

1. **Ensure `curl` is installed** (on minimal CentOS / RHEL / Rocky / AlmaLinux images where `wget` and `curl` may be omitted):
   ```bash
   # On CentOS / RHEL / Rocky / AlmaLinux:
   sudo dnf install -y curl

   # On Debian / Ubuntu:
   sudo apt-get update && sudo apt-get install -y curl
   ```
2. **Download the `mysailingio` bootstrap script** onto your target Linux host (using the raw script URL for `server/opt/rcsail/server/mysailingio` from your repository):
   ```bash
   curl -fsSL <RAW_MYSAILINGIO_URL> -o mysailingio
   chmod +x mysailingio
   ```
3. **Run the initial installation** as `root` (or via `sudo`), selecting the target version:
   ```bash
   sudo ./mysailingio --install --version stable
   ```
   During `--install`, `mysailingio` installs OS packages and Docker Engine, configures the host firewall, creates the dedicated unprivileged `sailingio` system user (with `docker` group access), clones only `server/opt/rcsail/` into `/opt/rcsail`, links `/usr/local/bin/mysailingio`, runs the interactive configuration wizard, installs the headless Playwright test bench, and launches all containers under the `sailingio` user.

### Target Version Selection (`--version`)

| Flag Value | Git Target Resolved | Intended Use |
| :--- | :--- | :--- |
| `--version stable` *(default)* | Tip of `release` branch (`--depth 1`) | Recommended for production servers running vetted releases. |
| `--version experimental` | Tip of `experimental` branch (`--depth 1`) | Staging servers testing pre-release features. |
| `--version dev` | Tip of `main` branch (`--depth 1`) | Active development servers tracking the latest commits on `main`. |
| `--version <commit-sha>` | Exact short or full commit ID (`git checkout --detach <sha>`) | Pinned deployments or deterministic rollbacks to a known commit. |

> **Partial Repository Sync:** `mysailingio` clones into a temporary directory and uses `rsync --delete` to copy **only** `server/opt/rcsail/` into `/opt/rcsail/` while preserving `.env`, `.deployed_ref`, `.deployed_repo`, `node_modules/`, and `dist/`. No `.git` metadata is stored in `/opt/rcsail`.

### Local Test Profile vs. Production Profile

| Attribute | Option `1`: Production Setup | Option `2`: Local Test Setup |
| :--- | :--- | :--- |
| **Server Address (`SITE_ADDRESS`)** | Public FQDN (e.g., `sailingrace.io`) with DNS `A` record pointing to the host. | Private LAN IPv4 address (e.g., `192.168.0.97`, auto-detected via `hostname -I`). |
| **TLS Certificate Provider** | **Let's Encrypt** automated ACME (`tls <admin-email>`). | **Caddy Internal CA** self-signed certificate (`tls internal`). |
| **Browser Trust Behavior** | Trusted out-of-the-box on all browsers and mobile devices with zero warnings. | Requires accepting a self-signed certificate warning on first visit. |
| **LiveKit WebRTC (`node_ip`)** | Bound to the server's public IPv4 address for internet WebRTC media routing. | Bound to the local LAN IPv4 address for local network audio. |

### Production Certificate Flow, SMTP Integration & Supervision

* **Automated Let's Encrypt Certificates & Rollover:** Caddy automatically completes an HTTP-01 ACME challenge over `80/tcp` when started with a public `SITE_ADDRESS` and valid admin email (any real, monitored email address; avoid `noreply@` or `@example.com`). Certificates and account keys persist in the `caddy_data` Docker volume (`/data`) and renew automatically ~30 days before expiry with zero downtime.
* **Outbound SMTP Mail Integration:** Configuring SMTP during the wizard writes `SMTP_HOST`, `SMTP_PORT` (`465` or `587`), `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` into `/opt/rcsail/.env`. All transactional emails embed the J-Class *Endeavour* header banner via inline MIME CID (`cid:endeavour-banner`), while `@test.local` addresses bypass SMTP and log to `/app/dev-mails.log`.
* **Automated 24/7 Supervision (`--supervise`):** `mysailingio --supervise start --mailto <email>` runs a background worker as `sailingio` that executes `--test` periodically and sends an incident alert email if consecutive failures reach `--consecutive <N>`.

## 3. Supported Linux Distributions & Platform Handling

`mysailingio` inspects `/etc/os-release` (`ID` and `ID_LIKE`) to adapt package installation, Docker Engine setup, firewall configuration, and Playwright browser dependencies across Linux distributions:

| Distribution Family | Detected `ID` / `ID_LIKE` | Package Manager | Docker & Compose Installation | Firewall Backend | Playwright Chromium Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Debian & Ubuntu** *(Ubuntu 22.04/24.04/26.04, Debian 12+, Raspberry Pi OS)* | `debian`, `ubuntu`, `raspbian`, `linuxmint` | `apt-get` | `docker.io` + `docker-compose-v2` (with `docker-compose-plugin` fallback) | `ufw` (`22`, `80`, `443`, `7880:7882/tcp`, `3478/udp`, `50000:60000/udp`) | `chromium-browser` + `npx playwright-core install-deps chromium` |
| **RHEL & Fedora** *(Fedora, Rocky Linux, AlmaLinux, CentOS Stream)* | `rhel`, `fedora`, `centos`, `rocky`, `almalinux` | `dnf` or `yum` | Docker CE repo (`docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-compose-plugin`) | `firewalld` (`firewall-cmd --permanent` + `--reload`) | AppStream runtime libraries (`alsa-lib`, `atk`, `at-spi2-atk`, `cups-libs`, `gtk3`, `libdrm`, `libXcomposite`, `libXdamage`, `libXrandr`, `libXScrnSaver`, `libxkbcommon`, `mesa-libgbm`, `nss`, `pango`) + optional EPEL `chromium` |
| **Arch Linux** *(Arch, Manjaro, EndeavourOS)* | `arch`, `manjaro` | `pacman` | `docker` + `docker-compose` | `ufw` (`22`, `80`, `443`, `7880:7882/tcp`, `3478/udp`, `50000:60000/udp`) | `chromium` Arch package |

### Privilege Separation Model

* **Root-Only Operations (`--install`, `--uninstall`):** Only initial OS package/firewall provisioning, `sailingio` user creation, and full removal execute as `root`.
* **Automatic Privilege Drop (`drop_to_service_user`):** All other commands (`--update`, `--start`, `--stop`, `--restart`, `--reconfigure`, `--backup`, `--restore`, `--status`, `--logs`, `--test`, `--supervise`, and user/event administration) automatically drop privileges to the `sailingio` user via `exec sudo -u sailingio -H` if invoked via `sudo`.

---

## 4. `mysailingio` CLI Administration Reference

Installed at `/opt/rcsail/server/mysailingio` and symlinked to `/usr/local/bin/mysailingio`.

### Deployment & Lifecycle Commands

| Command | Description |
| :--- | :--- |
| `sudo mysailingio --install [--version <ref>] [--repo <url>]` | Full OS setup, firewall rules, `sailingio` user creation, repo sync to `/opt/rcsail`, interactive `.env`/`Caddyfile` wizard, Playwright setup, and container build. |
| `sudo mysailingio --update [--version <ref>] [--repo <url>]` | Creates a pre-update backup, syncs the target branch/commit to `/opt/rcsail`, updates `livekit.yaml`, refreshes Playwright dependencies, and rebuilds containers (`docker compose up -d --build`). |
| `sudo mysailingio --reconfigure` | Re-runs the interactive wizard to switch between Local and Production (Let's Encrypt) modes, rotate secrets, or update SMTP credentials. |
| `sudo mysailingio --status` | Displays the deployed short commit SHA (`.deployed_ref`), supervision daemon state/PID, and `docker compose ps` container health. |
| `sudo mysailingio --start [service]` | Starts all services (or a single service: `caddy`, `api`, `livekit`, `postgres`). |
| `sudo mysailingio --stop [service]` | Stops all services or a specific service. |
| `sudo mysailingio --restart [service]` | Restarts all services or a specific service. |
| `sudo mysailingio --logs [service]` | Tails live logs (`docker compose logs -f --tail=100`) for all or one service. |

### Backup, Restore & Reset Commands

| Command | Description |
| :--- | :--- |
| `sudo mysailingio --backup` | Creates a timestamped code archive (`rcsail_code_<ts>.tar.gz`) and PostgreSQL dump (`rcsail_db_<ts>.sql`) in `/var/backups/mysailingio`. |
| `sudo mysailingio --restore [<timestamp\|path>]` | Interactively or directly restores a PostgreSQL dump (and optionally matching code archive) after creating a safety backup. |
| `sudo mysailingio --reset` | Factory-resets the PostgreSQL database (`DROP DATABASE` + re-init `db/init.sql`) after taking a backup and requiring `RESET` confirmation. |
| `sudo mysailingio --uninstall` | Stops containers, removes `/opt/rcsail`, `/usr/local/bin/mysailingio`, and optionally `/var/backups/mysailingio` and the `sailingio` user. |

### Testing, Supervision & Skipper/Event Administration

| Command | Description |
| :--- | :--- |
| `sudo mysailingio --test` | Executes the 30-test headless Chromium Playwright & API E2E suite against the live stack (using isolated `@test.local` accounts and automatic database cleanup). |
| `sudo mysailingio --supervise start --mailto <email> [--consecutive N] [--interval M]` | Starts background health supervision running `--test` every `M` minutes and emailing `<email>` after `N` consecutive failures. |
| `sudo mysailingio --supervise stop` | Stops the background supervision worker and removes its PID file. |

| `sudo mysailingio --kpi start [--interval S]` | Starts background KPI time-series sampling every `S` seconds (default: `60`) into PostgreSQL (`cpu_load`, `free_mem_mb`, `free_disk_mb`, `logged_in_users`, `active_events`, `active_bots`). |
| `sudo mysailingio --kpi stop` | Stops the background KPI time-series collector and removes its PID file. |
| `sudo mysailingio --get-kpi <csv\|highCPU\|lowMEM\|max-users\|max-events\|max-bots> [--file <name>]` | Exports all KPI samples to CSV (with timestamps) when `csv` is given, or prints the timestamped row matching the peak/trough criterion. |
| `sudo mysailingio --list-users` | Lists all registered skippers (`id`, `email`, `alias`, boat count, creation date). |
| `sudo mysailingio --list-events` | Lists all sailing events (`id`, `name`, `type`, `mode`, `owner`, member count, UTC start time). |
| `sudo mysailingio --delete-user [<email\|alias\|uuid>]` | Permanently deletes a user and cascades to their boats/events after `DELETE` confirmation. |
| `sudo mysailingio --delete-event [<name\|uuid>]` | Permanently deletes an event and its race results after `DELETE` confirmation. |
| `sudo mysailingio --send-referral <email>` | Sends a beginner-friendly platform invitation email with step-by-step onboarding and steering instructions. |
| `sudo mysailingio --send-invite --event <name\|uuid> (--mail <email> \| --user <id>)` | Invites a registered or unregistered skipper to an event using the exact same backend flow as the Fleet Hub GUI. |
| `sudo mysailingio --send-join-request --event <name\|uuid> (--user <id> \| --mail <email>)` | Submits a pending join request on behalf of a skipper and notifies the event owner. |
| `sudo mysailingio --event-reminder --event <name\|uuid> [--user <id> \| --mail <email>]` | Sends an immediate localized race reminder stating the exact time remaining until start (defaults to all event members if no user/mail is specified). |


## GitHub Bug Reporting Configuration

Both `mysailingio --install` and `mysailingio --reconfigure` prompt for GitHub bug reporting and persist these variables in `/opt/rcsail/.env`:

- **@GHTHUB_BUG_TOKEN@**: Fine-grained GitHub personal access token scoped to the target repository with **Issues: Read and write** permission only.
- **`GITHUB_BUG_REPO`**: Target repository in `owner/repo` format (default: `jonasbjurel/sailingio`).
- **`GITHUB_ADMIN_EMAIL`
*: Recipient e-mail address for new bug report notifications (defaults: `SUPERVISE_MAILTO`).

Addresses ending in `@test.local` bypass the live GitHub API and SMTP, returning `dryRun: true` and logging to `/tmp/test-mails.log` inside the `api` container.

> **Hostname note:** Set `SITE_ADDRESS` to a bare hostname (such as `sailingrace.io`) without `https://`.

## Verification & Routing Notes



- `sudo mysailingio --test` runs 33 tests (Tests 1-31 functional/security, Test 32 internal KPI check, Test 33 `@test.local` bug-report dry-run) plus the PID-aware CLI KPI check.

- Set `LIVEKIT_URL=wss://<bare-hostname>/rtc`. Because Caddy `handle_path /rtc*` strips `/rtc`, signal validation sits at `/rtc/rtc/validate`.

- Bug-report attachments (`POST /api/bugs`) filter entries to `[buttonPressedAt - 30s, buttonPressedAt]` tagged with `dir` (`tx_own`, `tx_own_local`, `rx_peer`, `rx_server`) and cap serialized JSON at `58000` characters to fit inside the global `100kb` JSON body limit.
