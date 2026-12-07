#pragma once
#include <pgmspace.h>

const char INDEX_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<meta name="apple-mobile-web-app-capable" content="yes">
<title>RC Sailboat Autopilot</title>
<style>
  :root {
    --bg: #F2F2F7;
    --card: #FFFFFF;
    --text: #000000;
    --subtext: #8E8E93;
    --sep: #C6C6C8;
    --blue: #007AFF;
    --green: #34C759;
    --red: #FF3B30;
    --amber: #FF9500;
    --cyan: #00C7BE;
    --purple: #AF52DE;
    --fill: rgba(120, 120, 128, 0.16);
    /* Garmin MFD High-Contrast Tokens */
    --g-bg: #0B1118;
    --g-card: #131C26;
    --g-border: #263545;
    --g-label: #8CA0B5;
    --g-text: #FFFFFF;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #000000;
      --card: #1C1C1E;
      --text: #FFFFFF;
      --subtext: #8E8E93;
      --sep: #38383A;
      --fill: rgba(120, 120, 128, 0.32);
    }
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    padding-bottom: 86px;
  }
  body.garmin-mode { background: var(--g-bg); color: var(--g-text); }

  /* Header */
  header {
    position: sticky; top: 0; z-index: 20;
    background: rgba(242, 242, 247, 0.88);
    backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
    padding: 14px 18px 10px;
    border-bottom: 0.5px solid var(--sep);
    display: flex; justify-content: space-between; align-items: center;
  }
  @media (prefers-color-scheme: dark) {
    header { background: rgba(28, 28, 30, 0.88); }
  }
  body.garmin-mode header {
    background: rgba(11, 17, 24, 0.92);
    border-bottom: 1px solid var(--g-border);
  }
  header h1 { margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -0.4px; }
  .header-right { display: flex; align-items: center; gap: 8px; }
  .status-pill {
    font-size: 11px; font-weight: 700; padding: 4px 10px;
    border-radius: 12px; background: var(--fill); color: var(--subtext);
    letter-spacing: 0.3px; text-transform: uppercase;
  }
  .status-pill.online { background: rgba(52, 199, 89, 0.2); color: var(--green); }

  main { max-width: 780px; margin: 0 auto; padding: 10px 14px; }
  .view { display: none; }
  .view.active { display: block; }

  /* ================= GARMIN DASHBOARD ================= */
  .alert-banner {
    display: none; background: rgba(255, 59, 48, 0.18); border: 1px solid var(--red);
    color: #FF6B63; padding: 8px 12px; border-radius: 8px; font-size: 13px;
    font-weight: 600; margin-bottom: 10px; text-align: center;
  }
  .alert-banner.show { display: block; }

  .mode-bar {
    display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px;
    background: var(--g-card); padding: 6px; border-radius: 10px;
    border: 1px solid var(--g-border); margin-bottom: 12px;
  }
  .mode-btn {
    border: none; background: transparent; color: var(--g-label);
    font-size: 12px; font-weight: 700; padding: 9px 4px; border-radius: 7px;
    cursor: pointer; letter-spacing: 0.4px;
  }
  .mode-btn.active { background: var(--blue); color: #FFF; }
  .mode-btn.train-active { background: var(--amber); color: #000; }

  .rose-card {
    background: var(--g-card); border: 1px solid var(--g-border);
    border-radius: 12px; padding: 12px; margin-bottom: 12px;
    display: flex; flex-direction: column; align-items: center;
  }
  .rose-top-strip {
    width: 100%; display: flex; justify-content: space-between;
    font-size: 12px; font-weight: 700; margin-bottom: 4px;
  }
  .tag-hdg { color: #FFF; }
  .tag-ctw { color: var(--cyan); }
  .rose-wrap { width: 100%; max-width: 300px; aspect-ratio: 1 / 1; position: relative; }
  .rose-wrap svg { width: 100%; height: 100%; display: block; }
  .rose-legend {
    width: 100%; display: flex; justify-content: space-around; flex-wrap: wrap; gap: 6px;
    font-size: 11px; font-weight: 700; margin-top: 6px; color: var(--g-label);
  }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px; }

  .g-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
  @media (min-width: 600px) { .g-grid { grid-template-columns: repeat(3, 1fr); } }
  .g-box {
    background: var(--g-card); border: 1px solid var(--g-border);
    border-radius: 10px; padding: 10px 12px;
    display: flex; flex-direction: column; justify-content: space-between;
  }
  .g-box-head {
    display: flex; justify-content: space-between; align-items: center;
    font-size: 11px; font-weight: 700; color: var(--g-label);
    letter-spacing: 0.6px; text-transform: uppercase;
  }
  .g-val {
    font-size: 28px; font-weight: 700; line-height: 1.15; margin-top: 4px;
    font-variant-numeric: tabular-nums; letter-spacing: -0.5px;
  }
  .g-unit { font-size: 12px; font-weight: 600; color: var(--g-label); margin-left: 3px; }
  .c-blue { color: #4DA3FF; }
  .c-amber { color: var(--amber); }
  .c-green { color: var(--green); }
  .c-cyan { color: var(--cyan); }

  /* ================= WAYPOINTS COURSE PLOTTER ================= */
  .map-card {
    background: var(--g-card); border: 1px solid var(--g-border);
    border-radius: 12px; overflow: hidden; margin-bottom: 10px; position: relative;
  }
  .map-toolbar {
    display: flex; justify-content: space-between; align-items: center;
    padding: 8px 12px; background: #0E1620; border-bottom: 1px solid var(--g-border);
    gap: 8px; flex-wrap: wrap;
  }
  .map-badge {
    font-size: 11px; font-weight: 700; color: var(--cyan);
    background: rgba(0, 199, 190, 0.14); padding: 4px 8px; border-radius: 6px;
  }
  .map-actions { display: flex; gap: 6px; }
  .mini-btn {
    border: 1px solid var(--g-border); background: var(--g-card); color: #FFF;
    font-size: 12px; font-weight: 600; padding: 6px 10px; border-radius: 7px; cursor: pointer;
  }
  .mini-btn.active { background: var(--blue); border-color: var(--blue); }
  .mini-btn.accent { background: rgba(52, 199, 89, 0.2); border-color: var(--green); color: var(--green); }
  .map-stage { width: 100%; height: 360px; position: relative; background: #09131C; }
  @media (min-height: 820px) { .map-stage { height: 430px; } }
  #gmapContainer, #offlinePlotter { position: absolute; inset: 0; width: 100%; height: 100%; }
  #gmapContainer { display: none; }
  .map-hint {
    position: absolute; bottom: 10px; left: 10px; right: 10px;
    background: rgba(11, 17, 24, 0.85); border: 1px solid var(--g-border);
    color: var(--g-label); font-size: 12px; padding: 7px 12px; border-radius: 8px;
    display: flex; justify-content: space-between; align-items: center; pointer-events: none;
  }
  .wp-leg-list { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 10px; }
  .wp-leg-card {
    background: var(--g-card); border: 1px solid var(--g-border);
    border-radius: 10px; padding: 10px; cursor: pointer; text-align: left; color: #FFF;
  }
  .wp-leg-card.selected { border-color: var(--cyan); background: rgba(0, 199, 190, 0.12); }
  .wp-leg-top { display: flex; justify-content: space-between; font-size: 12px; font-weight: 700; color: var(--g-label); }
  .wp-leg-card.selected .wp-leg-top { color: var(--cyan); }
  .wp-leg-dist { font-size: 20px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }
  .wp-leg-brg { font-size: 12px; color: var(--g-label); margin-top: 2px; }

  /* ================= POLAR DIAGRAM TAB ================= */
  .bin-bar {
    display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px;
    background: var(--g-card); padding: 6px; border-radius: 10px;
    border: 1px solid var(--g-border); margin-bottom: 10px;
  }
  .bin-btn {
    border: none; background: transparent; color: var(--g-label);
    font-size: 12px; font-weight: 700; padding: 8px 4px; border-radius: 7px; cursor: pointer;
  }
  .bin-btn.active { background: var(--blue); color: #FFF; }
  .polar-canvas-wrap {
    width: 100%; max-width: 360px; aspect-ratio: 1 / 1; position: relative; margin: 4px auto;
  }
  #polarCanvas { width: 100%; height: 100%; display: block; }

  /* ================= iOS SETTINGS ================= */
  .section-title {
    font-size: 13px; font-weight: 400; color: var(--subtext);
    text-transform: uppercase; margin: 20px 16px 6px; letter-spacing: 0.3px;
  }
  .section-footer {
    font-size: 12px; color: var(--subtext); margin: 6px 16px 0; line-height: 1.4;
  }
  .card { background: var(--card); border-radius: 12px; overflow: hidden; }
  .row {
    display: flex; align-items: center; justify-content: space-between;
    padding: 12px 16px; min-height: 48px; position: relative; gap: 12px;
  }
  .row:not(:last-child)::after {
    content: ""; position: absolute; left: 16px; right: 0; bottom: 0;
    height: 0.5px; background: var(--sep);
  }
  .row-label { font-size: 16px; flex-shrink: 0; }
  .row-sub { font-size: 12px; color: var(--subtext); display: block; margin-top: 2px; }
  input[type="text"], input[type="number"], select {
    border: none; background: transparent; color: var(--blue);
    font-size: 16px; text-align: right; font-family: inherit;
    outline: none; width: 100%; max-width: 220px;
  }
  select { direction: rtl; cursor: pointer; }
  .switch { position: relative; display: inline-block; width: 51px; height: 31px; flex-shrink: 0; }
  .switch input { opacity: 0; width: 0; height: 0; }
  .slider {
    position: absolute; cursor: pointer; inset: 0;
    background-color: var(--fill); transition: .25s; border-radius: 31px;
  }
  .slider:before {
    position: absolute; content: ""; height: 27px; width: 27px;
    left: 2px; bottom: 2px; background-color: #FFF;
    transition: .25s; border-radius: 50%; box-shadow: 0 2px 4px rgba(0,0,0,0.2);
  }
  input:checked + .slider { background-color: var(--green); }
input:checked + .slider:before { transform: translateX(20px); }
.wp-header {
display: flex; justify-content: space-between; align-items: center;
padding: 10px 16px; background: rgba(120,120,128,0.06);
border-bottom: 0.5px solid var(--sep);
}
.wp-title { font-weight: 600; font-size: 15px; }
.btn-gps {
background: rgba(0, 122, 255, 0.14); color: var(--blue);
border: none; border-radius: 8px; padding: 6px 12px;
font-size: 13px; font-weight: 600; cursor: pointer;
}
.wp-inputs { display: grid; grid-template-columns: 1fr 1fr; }
.wp-field { padding: 10px 16px; }
.wp-field:first-child { border-right: 0.5px solid var(--sep); }
.wp-field label { display: block; font-size: 11px; color: var(--subtext); margin-bottom: 4px; }
.wp-field input { text-align: left; max-width: 100%; font-variant-numeric: tabular-nums; }
.btn-row {
width: 100%; border: none; background: transparent;
padding: 14px 16px; font-size: 16px; font-weight: 500;
text-align: center; cursor: pointer; font-family: inherit;
}
.primary { color: var(--blue); font-weight: 600; }
.danger { color: var(--red); }
/* Bottom Tab Bar */
nav.tabbar {
position: fixed; bottom: 0; left: 0; right: 0; height: 74px;
background: rgba(242, 242, 247, 0.92);
backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
border-top: 0.5px solid var(--sep);
display: grid; grid-template-columns: repeat(4, 1fr);
padding-bottom: 14px; z-index: 30;
}
@media (prefers-color-scheme: dark) {
nav.tabbar { background: rgba(28, 28, 30, 0.92); }
}
body.garmin-mode nav.tabbar {
background: rgba(11, 17, 24, 0.95);
border-top: 1px solid var(--g-border);
}
.tab {
display: flex; flex-direction: column; align-items: center; justify-content: center;
color: var(--subtext); font-size: 10px; font-weight: 600; text-decoration: none; gap: 4px;
cursor: pointer; border: none; background: transparent;
}
.tab.active { color: var(--blue); }
.tab svg { width: 24px; height: 24px; fill: currentColor; }
.toast {
position: fixed; top: 70px; left: 50%; transform: translateX(-50%);
background: rgba(0,0,0,0.85); color: #fff; padding: 10px 18px;
border-radius: 20px; font-size: 14px; opacity: 0; pointer-events: none;
transition: opacity 0.25s; z-index: 99;
}
.toast.show { opacity: 1; }


Dashboard

WP 1
Offline

Saved
POLAR UNMAPPED CELL — HOLDING WIND ANGLE
MANUAL
HEADING
AUTO
TRAIN
HDG 000°
CTW 045°






AWD 035°
TWD 320°
CTW 045°

STWPADDLE
0.00kt


SOGGPS
0.00kt


VMG WPTARGET
0.00kt


AWSAPPARENT
0.0kt


TWSTRUE
0.0kt


HEEL / RMSIMU
0°/ 0.0°


LAYLINEDIST
0m


WP ETATIME
--:--


RUD / SHTPWM
1500 / 1500

LOCAL VECTOR CHART

Center Boat
Drop at Boat
Save Course






Tap map to move active Waypoint
GPS: Waiting…


WP 1ACTIVE
-- m
BRG ---°


WP 2CH6 MID
-- m
BRG ---°


WP 3CH6 HIGH
-- m
BRG ---°

ACTIVE LEGDIST
0m


BEARINGTRUE
000°


LAYLINEOFFSET
0m

ALL
2 m/s
4 m/s
6 m/s
8+ m/s
72 × 11 NVS POLAR
TRAINED: 0%





2 m/s
4 m/s
6 m/s
8+ m/s
LIVE

TARGET STWPOLAR
0.00kt


OPT SHEETTRIM
1500µs


BEST BEATUPWIND
42°


BEST RUNDOWNWIND
145°


AWS BINACTIVE
0m/s


AUTO TRAINACTION
Start Training

Wi-Fi & Client Maps Overlay


Access Point Name



Server IP Address



IP Subnet Mask




Google Maps API Key
Stored in phone browser for satellite overlay




When cellular data and a Google Maps key are present, the Waypoints tab overlays satellite imagery; otherwise it uses the offline vector chart.
Audio Telemetry & Call-Outs



Voice Call-Outs
Speak "Tack", "Gybe", and layline alerts
Speed Variometer Beeps
Tone pitch = STW, beep rate = VMG to waypoint
Waypoints


Waypoint 1 (CH6 Low)
Use Current GPS


LATITUDE (°)
LONGITUDE (°)
Waypoint 2 (CH6 Mid)
Use Current GPS


LATITUDE (°)
LONGITUDE (°)
Waypoint 3 (CH6 High)
Use Current GPS


LATITUDE (°)
LONGITUDE (°)
S.Bus Transmitter Mapping


Mode Switch (3-Pos)



Active Waypoint (3-Pos)



Record Waypoint (Momentary)



Polar Training (2-Pos)


Save All Settings to NVS
Data & System Reset

Reset Polar Diagram

Factory Reset All Settings

Dashboard



Waypoints



Polar



Settings

let liveGps = { lat: 59.2410, lon: 18.3050, hdg: 0, valid: false };
let liveState = { awd: 35, aws: 8.5, stw: 1.85, shtOut: 1450 };
let activeWpIdx = 0;
let selectedPolarBin = -1;
let audioCtx = null;
let lastCallout = "";
let trainingState = false;
// 72x11 Polar Matrix: polarMatrix[bin 0..10][angleIdx 0..71] = { spd, sheet }
let polarMatrix = Array.from({ length: 11 }, () =>
Array.from({ length: 72 }, () => ({ spd: 0, sheet: 1500 }))
);
// Client-side Google Maps state
let gmap = null;
let gmapReady = false;
let gmapBoatMarker = null;
let gmapWpMarkers = [];
let gmapCourseLine = null;
function switchTab(tab) {
document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
document.getElementById('view-' + tab).classList.add('active');
document.getElementById('tab-' + tab).classList.add('active');
const titles = { dashboard: 'Dashboard', waypoints: 'Waypoints', polar: 'Polar Diagram', settings: 'Settings' };
document.getElementById('pageTitle').textContent = titles[tab] || 'Dashboard';
document.body.classList.toggle('garmin-mode', tab !== 'settings');
if (tab === 'waypoints') {
renderPlotter();
if (gmap && window.google) google.maps.event.trigger(gmap, 'resize');
} else if (tab === 'polar') {
fetchPolarMatrix();
renderPolarChart();
}
}
document.querySelectorAll('.ch-select').forEach(sel => {
const def = sel.dataset.default;
for (let i = 1; i <= 16; i++) {
const opt = document.createElement('option');
opt.value = i;
opt.textContent = 'Channel ' + i;
if (String(i) === def) opt.selected = true;
sel.appendChild(opt);
}
});
function showToast(msg) {
const t = document.getElementById('toast');
t.textContent = msg;
t.classList.add('show');
setTimeout(() => t.classList.remove('show'), 2200);
}
function formatEta(sec) {
if (!sec || sec <= 0 || sec > 35999) return '--:--';
const m = Math.floor(sec / 60);
const s = Math.floor(sec % 60);
return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}
function padDeg(d) {
return String(Math.round(((d % 360) + 360) % 360)).padStart(3, '0') + '°';
}
/* ==================== POLAR DIAGRAM LOGIC ==================== */
function selectPolarBin(bin) {
selectedPolarBin = bin;
.forEach(b => {
document.getElementById('binBtn' + b).classList.toggle('active', b === bin);
});
renderPolarChart();
}
async function fetchPolarMatrix() {
try {
const res = await fetch('/api/polar');
if (!res.ok) return;
const d = await res.json();
if (d.bins) {
d.bins.forEach((row, bIdx) => {
if (bIdx < 11 && Array.isArray(row)) {
row.forEach((cell, aIdx) => {
if (aIdx < 72) polarMatrix[bIdx][aIdx] = { spd: cell[0] || 0, sheet: cell[1] || 1500 };
});
}
});
}
renderPolarChart();
} catch (e) {}
}
function renderPolarChart() {
const canvas = document.getElementById('polarCanvas');
if (!canvas) return;
const rect = canvas.parentElement.getBoundingClientRect();
const dpr = window.devicePixelRatio || 1;
canvas.width = rect.width * dpr;
canvas.height = rect.height * dpr;
const ctx = canvas.getContext('2d');
ctx.scale(dpr, dpr);
const w = rect.width, h = rect.height;
const cx = w / 2, cy = h / 2;
const maxR = Math.min(cx, cy) - 24;
ctx.clearRect(0, 0, w, h);
// Compute coverage & max speed for scaling
let trainedCount = 0;
let maxSpd = 2.5;
for (let b = 1; b <= 10; b++) {
for (let a = 0; a < 72; a++) {
const s = polarMatrix[b][a].spd;
if (s > 0.05) {
trainedCount++;
if (s > maxSpd) maxSpd = Math.ceil(s * 2) / 2;
}
}
}
const covPct = Math.round((trainedCount / (10 * 72)) * 100);
document.getElementById('polarCoverage').textContent = covPct + '%';
// Speed concentric rings (0.5 kt steps)
const ringStep = maxSpd <= 3.0 ? 0.5 : 1.0;
ctx.strokeStyle = '#1E2B38';
ctx.lineWidth = 1;
ctx.fillStyle = '#8CA0B5';
ctx.font = '600 10px -apple-system, sans-serif';
for (let spd = ringStep; spd <= maxSpd; spd += ringStep) {
const r = (spd / maxSpd) * maxR;
ctx.beginPath();
ctx.arc(cx, cy, r, 0, Math.PI * 2);
ctx.stroke();
ctx.fillText(spd.toFixed(1) + 'kt', cx + 4, cy - r + 10);
}
// Angle radial spokes every 30 deg
for (let deg = 0; deg < 360; deg += 30) {
const rad = (deg - 90) * Math.PI / 180;
ctx.beginPath();
ctx.moveTo(cx, cy);
ctx.lineTo(cx + Math.cos(rad) * maxR, cy + Math.sin(rad) * maxR);
ctx.stroke();
const tx = cx + Math.cos(rad) * (maxR + 13);
const ty = cy + Math.sin(rad) * (maxR + 13) + 3;
ctx.textAlign = 'center';
ctx.fillText(deg + '°', tx, ty);
}
ctx.textAlign = 'left';
// Draw curves for selected wind speed bins
const curves = [
{ bin: 2, color: '#4DA3FF' },
{ bin: 4, color: '#00C7BE' },
{ bin: 6, color: '#FF9500' },
{ bin: 8, color: '#AF52DE' }
];
curves.forEach(c => {
if (selectedPolarBin !== -1 && selectedPolarBin !== c.bin) return;
const row = polarMatrix[c.bin];
ctx.strokeStyle = c.color;
ctx.fillStyle = c.color + '22';
ctx.lineWidth = 2.2;
ctx.beginPath();
let started = false;
for (let i = 0; i <= 72; i++) {
const idx = i % 72;
const spd = row[idx].spd;
const rad = (idx * 5 - 90) * Math.PI / 180;
const r = Math.min(maxR, (spd / maxSpd) * maxR);
const px = cx + Math.cos(rad) * r;
const py = cy + Math.sin(rad) * r;
if (!started) { ctx.moveTo(px, py); started = true; }
else ctx.lineTo(px, py);
}
ctx.closePath();
ctx.fill();
ctx.stroke();
});
// Determine active wind speed bin (m/s) & compute optimal beat/run angles
const awsMs = (liveState.aws || 0) * 0.514444;
const curBin = Math.max(1, Math.min(10, Math.round(awsMs)));
document.getElementById('polCurBin').textContent = curBin;
const aIdx = Math.round(((liveState.awd || 0) % 360) / 5) % 72;
const targetCell = polarMatrix[curBin][aIdx];
document.getElementById('polTargetSpd').textContent = (targetCell.spd || 0).toFixed(2);
document.getElementById('polOptSheet').textContent = targetCell.sheet || 1500;
let bestUpVmg = -1, bestUpDeg = 42;
let bestDnVmg = -1, bestDnDeg = 145;
for (let i = 0; i < 72; i++) {
const deg = i * 5;
const awa = deg > 180 ? 360 - deg : deg;
const spd = polarMatrix[curBin][i].spd;
if (spd <= 0) continue;
const vmg = spd * Math.cos(awa * Math.PI / 180);
if (awa >= 15 && awa <= 80 && vmg > bestUpVmg) { bestUpVmg = vmg; bestUpDeg = awa; }
if (awa >= 100 && awa <= 175 && -vmg > bestDnVmg) { bestDnVmg = -vmg; bestDnDeg = awa; }
}
document.getElementById('polBestBeat').textContent = bestUpDeg + '°';
document.getElementById('polBestRun').textContent = bestDnDeg + '°';
// Plot live operating point (AWD, STW)
const liveRad = ((liveState.awd || 0) - 90) * Math.PI / 180;
const liveR = Math.min(maxR, ((liveState.stw || 0) / maxSpd) * maxR);
const lx = cx + Math.cos(liveRad) * liveR;
const ly = cy + Math.sin(liveRad) * liveR;
ctx.fillStyle = 'rgba(52, 199, 89, 0.28)';
ctx.beginPath(); ctx.arc(lx, ly, 11, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = '#34C759'; ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 2;
ctx.beginPath(); ctx.arc(lx, ly, 5.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
}
/* ==================== WAYPOINTS COURSE PLOTTER ==================== */
function getWaypoints() {
return.map(i => ({
lat: parseFloat(document.getElementById(wp${i}Lat).value) || 0,
lon: parseFloat(document.getElementById(wp${i}Lon).value) || 0
}));
}
function setWaypointCoord(idx, lat, lon) {
document.getElementById(wp${idx + 1}Lat).value = lat.toFixed(6);
document.getElementById(wp${idx + 1}Lon).value = lon.toFixed(6);
renderPlotter();
}
function calcNav(lat1, lon1, lat2, lon2) {
const R = 6371000;
const p1 = lat1 * Math.PI / 180, p2 = lat2 * Math.PI / 180;
const dp = (lat2 - lat1) * Math.PI / 180;
const dl = (lon2 - lon1) * Math.PI / 180;
const a = Math.sin(dp/2)**2 + Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)**2;
const dist = 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
const y = Math.sin(dl) * Math.cos(p2);
const x = Math.cos(p1)*Math.sin(p2) - Math.sin(p1)*Math.cos(p2)*Math.cos(dl);
const brg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
return { dist, brg };
}
async function selectActiveWp(idx) {
activeWpIdx = idx;
.forEach(i => {
document.getElementById('legCard' + i).classList.toggle('selected', i === idx);
document.getElementById('wpStatus' + i).textContent = (i === idx) ? 'ACTIVE' : ['CH6 LOW', 'CH6 MID', 'CH6 HIGH'][i];
});
document.getElementById('wpBadge').textContent = 'WP ' + (idx + 1);
document.getElementById('mapInstruction').textContent = Tap map to place Waypoint ${idx + 1};
renderPlotter();
try { await fetch('/api/active-wp?val=' + idx, { method: 'POST' }); } catch (e) {}
}
function snapActiveWpToBoat() {
if (!liveGps.valid) {
showToast('Waiting for valid GPS fix');
return;
}
setWaypointCoord(activeWpIdx, liveGps.lat, liveGps.lon);
showToast(Waypoint ${activeWpIdx + 1} moved to boat);
}
function centerOnBoat() {
if (gmapReady && gmap) {
gmap.panTo({ lat: liveGps.lat, lng: liveGps.lon });
gmap.setZoom(17);
}
renderPlotter();
}
function initClientGoogleMaps() {
const apiKey = (localStorage.getItem('gmaps_api_key') || '').trim();
if (!apiKey || window.google) return;
const s = document.createElement('script');
s.src = https://googleapis.com{encodeURIComponent(apiKey)}&callback=onGoogleMapsLoaded;
s.async = true;
s.onerror = () => {
document.getElementById('mapLayerBadge').textContent = 'OFFLINE VECTOR CHART';
};
document.head.appendChild(s);
}
window.onGoogleMapsLoaded = function() {
const center = { lat: liveGps.lat || 59.2412, lng: liveGps.lon || 18.3045 };
gmap = new google.maps.Map(document.getElementById('gmapContainer'), {
center, zoom: 17, mapTypeId: 'hybrid',
disableDefaultUI: true, zoomControl: true, tilt: 0
});
document.getElementById('gmapContainer').style.display = 'block';
document.getElementById('offlinePlotter').style.display = 'none';
document.getElementById('mapLayerBadge').textContent = 'GOOGLE MAPS SATELLITE';
gmapReady = true;
gmap.addListener('click', (e) => {
setWaypointCoord(activeWpIdx, e.latLng.lat(), e.latLng.lng());
showToast(WP ${activeWpIdx + 1} updated on map);
});
gmapBoatMarker = new google.maps.Marker({
position: center, map: gmap, title: 'RC Sailboat',
icon: {
path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
scale: 6, fillColor: '#34C759', fillOpacity: 1,
strokeColor: '#FFFFFF', strokeWeight: 2, rotation: 0
}
});
const wps = getWaypoints();
gmapWpMarkers = wps.map((wp, idx) => {
const m = new google.maps.Marker({
position: { lat: wp.lat || center.lat, lng: wp.lon || center.lng },
map: gmap, draggable: true,
label: { text: String(idx + 1), color: '#FFFFFF', fontWeight: 'bold' }
});
m.addListener('dragend', (ev) => {
setWaypointCoord(idx, ev.latLng.lat(), ev.latLng.lng());
});
return m;
});
gmapCourseLine = new google.maps.Polyline({
strokeColor: '#00C7BE', strokeOpacity: 0.9, strokeWeight: 3, map: gmap
});
renderPlotter();
};
function renderPlotter() {
const wps = getWaypoints();
const bLat = liveGps.lat || (wps.lat || 59.2412);
const bLon = liveGps.lon || (wps.lon || 18.3045);
wps.forEach((wp, i) => {
if (wp.lat !== 0 || wp.lon !== 0) {
const nav = calcNav(bLat, bLon, wp.lat, wp.lon);
document.getElementById('wpDist' + i).textContent = Math.round(nav.dist) + ' m';
document.getElementById('wpBrg' + i).textContent = 'BRG ' + padDeg(nav.brg);
if (i === activeWpIdx) {
document.getElementById('plotActiveDist').textContent = Math.round(nav.dist);
document.getElementById('plotActiveBrg').textContent = padDeg(nav.brg);
}
}
});
if (gmapReady && gmap) {
const boatPos = { lat: bLat, lng: bLon };
gmapBoatMarker.setPosition(boatPos);
const ic = gmapBoatMarker.getIcon();
ic.rotation = liveGps.hdg || 0;
gmapBoatMarker.setIcon(ic);
const path = [boatPos];
wps.forEach((wp, i) => {
if (wp.lat !== 0 || wp.lon !== 0) {
const pos = { lat: wp.lat, lng: wp.lon };
gmapWpMarkers[i].setPosition(pos);
gmapWpMarkers[i].setVisible(true);
path.push(pos);
} else {
gmapWpMarkers[i].setVisible(false);
}
});
gmapCourseLine.setPath(path);
return;
}
const canvas = document.getElementById('offlinePlotter');
const rect = canvas.parentElement.getBoundingClientRect();
canvas.width = rect.width * (window.devicePixelRatio || 1);
canvas.height = rect.height * (window.devicePixelRatio || 1);
const ctx = canvas.getContext('2d');
ctx.scale(window.devicePixelRatio || 1, window.devicePixelRatio || 1);
const w = rect.width, h = rect.height;
ctx.clearRect(0, 0, w, h);
const mPerDegLat = 111320;
const mPerDegLon = 111320 * Math.cos(bLat * Math.PI / 180);
const pts = [{ x: 0, y: 0 }];
wps.forEach(wp => {
if (wp.lat !== 0 || wp.lon !== 0) {
pts.push({ x: (wp.lon - bLon) * mPerDegLon, y: -(wp.lat - bLat) * mPerDegLat });
}
});
const maxSpan = Math.max(80, ...pts.map(p => Math.max(Math.abs(p.x), Math.abs(p.y)) * 1.45));
const scale = Math.min(w, h) / (2 * maxSpan);
const cx = w / 2, cy = h / 2;
ctx.strokeStyle = '#1D2C3B'; ctx.lineWidth = 1;
.forEach(r => {
const px = r * scale;
if (px > 25 && px < Math.max(w, h)) {
ctx.beginPath(); ctx.arc(cx, cy, px, 0, Math.PI * 2); ctx.stroke();
ctx.fillStyle = '#5C728A'; ctx.font = '10px sans-serif';
ctx.fillText(r + 'm', cx + 4, cy - px + 11);
}
});
ctx.strokeStyle = '#00C7BE'; ctx.lineWidth = 2; ctx.setLineDash();
ctx.beginPath(); ctx.moveTo(cx, cy);
wps.forEach(wp => {
if (wp.lat !== 0 || wp.lon !== 0) {
ctx.lineTo(cx + (wp.lon - bLon) * mPerDegLon * scale, cy - (wp.lat - bLat) * mPerDegLat * scale);
}
});
ctx.stroke(); ctx.setLineDash([]);
wps.forEach((wp, i) => {
if (wp.lat === 0 && wp.lon === 0) return;
const wx = cx + (wp.lon - bLon) * mPerDegLon * scale;
const wy = cy - (wp.lat - bLat) * mPerDegLat * scale;
ctx.fillStyle = (i === activeWpIdx) ? '#00C7BE' : '#FF9500';
ctx.beginPath(); ctx.arc(wx, wy, 10, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = '#000'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center';
ctx.fillText(String(i + 1), wx, wy + 4);
});
ctx.save();
ctx.translate(cx, cy);
ctx.rotate((liveGps.hdg || 0) * Math.PI / 180);
ctx.fillStyle = '#34C759'; ctx.strokeStyle = '#FFF'; ctx.lineWidth = 1.5;
ctx.beginPath(); ctx.moveTo(0, -12); ctx.lineTo(8, 10); ctx.lineTo(0, 6); ctx.lineTo(-8, 10); ctx.closePath();
ctx.fill(); ctx.stroke();
ctx.restore();
canvas.onclick = (ev) => {
const r = canvas.getBoundingClientRect();
const dx = (ev.clientX - r.left - cx) / scale;
const dy = -(ev.clientY - r.top - cy) / scale;
setWaypointCoord(activeWpIdx, bLat + dy / mPerDegLat, bLon + dx / mPerDegLon);
showToast(WP ${activeWpIdx + 1} updated on chart);
};
}
/* ==================== AUTOPILOT & AUDIO ==================== */
async function setMode(m) {
['btnManual', 'btnHeading', 'btnAuto'].forEach((id, idx) => {
document.getElementById(id).classList.toggle('active', idx === m);
});
try { await fetch('/api/mode?val=' + m, { method: 'POST' }); } catch (e) {}
}
async function toggleTrain() {
trainingState = !trainingState;
document.getElementById('btnTrain').classList.toggle('train-active', trainingState);
const pBtn = document.getElementById('polarTrainBtn');
if (pBtn) pBtn.textContent = trainingState ? 'Stop Training' : 'Start Training';
try { await fetch('/api/train?val=' + (trainingState ? 1 : 0), { method: 'POST' }); } catch (e) {}
}
function speakCallout(text) {
if (!document.getElementById('audioCallouts').checked) return;
if (!('speechSynthesis' in window) || text === lastCallout) return;
lastCallout = text;
const u = new SpeechSynthesisUtterance(text);
u.rate = 1.05;
window.speechSynthesis.speak(u);
}
function playVarioBeep(stwKts) {
if (!document.getElementById('audioVario').checked) return;
if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
if (audioCtx.state === 'suspended') audioCtx.resume();
const osc = audioCtx.createOscillator();
const gain = audioCtx.createGain();
osc.frequency.value = Math.max(250, Math.min(1400, 350 + stwKts * 80));
gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.08);
osc.connect(gain); gain.connect(audioCtx.destination);
osc.start(); osc.stop(audioCtx.currentTime + 0.085);
}
function updateDashboard(s) {
liveState = s;
const awd = s.awd || 0, twd = s.twd || 0, hdg = s.hdg || 0, ctw = s.ctw || 0;
const relCtw = (ctw - hdg + 360) % 360;
const relTwd = (twd - hdg + 360) % 360;
document.getElementById('valHdg').textContent = padDeg(hdg);
document.getElementById('valCtw').textContent = padDeg(ctw);
document.getElementById('legAwd').textContent = padDeg(awd);
document.getElementById('legTwd').textContent = padDeg(twd);
document.getElementById('legCtw').textContent = padDeg(ctw);
const awa = awd > 180 ? awd - 360 : awd;
document.getElementById('centerAwa').textContent = Math.round(awa) + '°';
document.getElementById('needleAwd').setAttribute('transform', rotate(${awd} 130 130));
document.getElementById('needleTwd').setAttribute('transform', rotate(${relTwd} 130 130));
document.getElementById('needleCtw').setAttribute('transform', rotate(${relCtw} 130 130));
document.getElementById('valStw').textContent = (s.stw || 0).toFixed(2);
document.getElementById('valSog').textContent = (s.sog || 0).toFixed(2);
document.getElementById('valVmg').textContent = (s.vmg || 0).toFixed(2);
document.getElementById('valAws').textContent = (s.aws || 0).toFixed(1);
document.getElementById('valTws').textContent = (s.tws || 0).toFixed(1);
document.getElementById('valHeel').textContent = Math.round(s.heel || 0) + '°';
document.getElementById('valRms').textContent = '/ ' + (s.waveRms || 0).toFixed(1) + '°';
document.getElementById('valLayline').textContent = Math.round(s.laylineDist || 0);
document.getElementById('plotLayline').textContent = Math.round(s.laylineDist || 0);
document.getElementById('valEta').textContent = formatEta(s.etaSec);
document.getElementById('valPwm').textContent = ${s.rudOut || 1500} / ${s.shtOut || 1500};
document.getElementById('wpBadge').textContent = 'WP ' + ((s.activeWp || 0) + 1);
document.getElementById('polarAlert').classList.toggle('show', !!s.polarUnmapped);
}
/* ==================== SETTINGS PERSISTENCE ==================== */
async function loadSettings() {
document.getElementById('gmapsKey').value = localStorage.getItem('gmaps_api_key') || '';
try {
const res = await fetch('/api/settings');
if (!res.ok) return;
const d = await res.json();
document.getElementById('apSsid').value = d.apSsid || 'RCSailboat_Telemetry';
document.getElementById('ipAddr').value = d.ipAddr || '192.168.4.1';
document.getElementById('subnet').value = d.subnet || '255.255.255.0';
document.getElementById('audioCallouts').checked = d.audioCallouts !== false;
document.getElementById('audioVario').checked = !!d.audioVario;
if (d.wp) {
.forEach(i => {
document.getElementById(wp${i}Lat).value = d.wp[i-1].lat.toFixed(6);
document.getElementById(wp${i}Lon).value = d.wp[i-1].lon.toFixed(6);
});
}
if (d.ch) {
document.getElementById('chMode').value = d.ch.mode || 5;
document.getElementById('chWpSel').value = d.ch.wpSel || 6;
document.getElementById('chWpRec').value = d.ch.wpRec || 7;
document.getElementById('chTrain').value = d.ch.train || 8;
}
renderPlotter();
} catch (e) {}
}
async function saveSettings() {
const keyVal = document.getElementById('gmapsKey').value.trim();
localStorage.setItem('gmaps_api_key', keyVal);
if (keyVal && !window.google) initClientGoogleMaps();
const payload = {
apSsid: document.getElementById('apSsid').value.trim(),
ipAddr: document.getElementById('ipAddr').value.trim(),
subnet: document.getElementById('subnet').value.trim(),
audioCallouts: document.getElementById('audioCallouts').checked,
audioVario: document.getElementById('audioVario').checked,
wp:.map(i => ({
lat: parseFloat(document.getElementById(wp${i}Lat).value) || 0,
lon: parseFloat(document.getElementById(wp${i}Lon).value) || 0
})),
ch: {
mode: parseInt(document.getElementById('chMode').value),
wpSel: parseInt(document.getElementById('chWpSel').value),
wpRec: parseInt(document.getElementById('chWpRec').value),
train: parseInt(document.getElementById('chTrain').value)
}
};
try {
const res = await fetch('/api/settings', {
method: 'POST',
headers: { 'Content-Type': 'application/json' },
body: JSON.stringify(payload)
});
showToast(res.ok ? 'Settings & Waypoints Saved' : 'Save Failed');
} catch (e) {
showToast('Offline — Saved Locally');
}
}
function captureGps(wpIndex) {
if (!liveGps.valid) {
showToast('Waiting for valid GPS fix');
return;
}
setWaypointCoord(wpIndex - 1, liveGps.lat, liveGps.lon);
showToast(Waypoint ${wpIndex} captured);
}
async function resetPolar() {
if (!confirm('Reset the entire 72x11 Polar Diagram in NVS flash?')) return;
await fetch('/api/reset-polar', { method: 'POST' });
polarMatrix = Array.from({ length: 11 }, () =>
Array.from({ length: 72 }, () => ({ spd: 0, sheet: 1500 }))
);
renderPolarChart();
showToast('Polar Diagram Cleared');
}
async function factoryReset() {
if (!confirm('Factory reset all Wi-Fi, Waypoint, Channel, and Polar data?')) return;
await fetch('/api/factory-reset', { method: 'POST' });
showToast('Factory Reset Complete');
setTimeout(() => location.reload(), 1000);
}
setInterval(async () => {
try {
const res = await fetch('/api/state');
if (!res.ok) return;
const s = await res.json();
const pill = document.getElementById('connStatus');
pill.textContent = 'Online';
pill.classList.add('online');
if (s.gpsValid) {
liveGps = { lat: s.lat, lon: s.lon, hdg: s.hdg || 0, valid: true };
document.getElementById('boatCoordLabel').textContent = ${s.lat.toFixed(5)}°, ${s.lon.toFixed(5)}°;
}
updateDashboard(s);
if (document.getElementById('view-waypoints').classList.contains('active')) {
renderPlotter();
}
if (document.getElementById('view-polar').classList.contains('active')) {
renderPolarChart();
}
if (s.callout) speakCallout(s.callout);
if (document.getElementById('audioVario').checked && s.stw !== undefined) {
playVarioBeep(s.stw);
}
} catch (e) {
const pill = document.getElementById('connStatus');
pill.textContent = 'Offline';
pill.classList.remove('online');
}
}, 500);
loadSettings();
initClientGoogleMaps();
renderPlotter();
renderPolarChart();



)rawliteral";