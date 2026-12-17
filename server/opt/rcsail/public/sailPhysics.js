export function createDefaultPolarBins() {
  return Array.from({ length: 11 }, (_, bIdx) =>
    Array.from({ length: 72 }, (__, aIdx) => {
      if (bIdx === 0) return [0, 1500];
      const deg = aIdx * 5, awa = deg > 180 ? 360 - deg : deg;
      if (awa < 30) return [0, 1500];
      const reach = Math.sin(((awa - 25) / 160) * Math.PI);
      const spd = +((bIdx * 0.48) * (0.45 + 0.65 * Math.max(0, reach))).toFixed(2);
      return [spd, Math.round(1120 + (awa / 180) * 760)];
    })
  );
}

export function calcNav(lat1, lon1, lat2, lon2) {
  const R = 6371000, p1 = lat1 * Math.PI / 180, p2 = lat2 * Math.PI / 180;
  const dp = (lat2 - lat1) * Math.PI / 180, dl = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  const dist = 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return { dist, brg: (Math.atan2(y, x) * 180 / Math.PI + 360) % 360 };
}

export function getCourseGeometry(wps) {
  if (!Array.isArray(wps) || wps.length < 3) return null;
  const [wp1, wp2, wp3] = wps;
  if ((!wp1.lat && !wp1.lon) || (!wp2.lat && !wp2.lon) || (!wp3.lat && !wp3.lon)) return null;
  const mLat = 111320, mLon = 111320 * Math.cos(wp1.lat * Math.PI / 180);
  const p1 = { x: 0, y: 0 };
  const p2 = { x: (wp2.lon - wp1.lon) * mLon, y: (wp2.lat - wp1.lat) * mLat };
  const p3 = { x: (wp3.lon - wp1.lon) * mLon, y: (wp3.lat - wp1.lat) * mLat };
  const unit = (a, b) => { const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1; return { x: dx / l, y: dy / l }; };
  const u12 = unit(p1, p2), u23 = unit(p2, p3), u31 = unit(p3, p1);
  const outsideSign = (u12.x * u23.y - u12.y * u23.x) >= 0 ? 1 : -1;
  const outN = (u) => outsideSign === 1 ? { x: u.y, y: -u.x } : { x: -u.y, y: u.x };
  const startOutDir = outN(u12);
  const outBis = (uIn, uOut) => {
    const bx = -uIn.x + uOut.x, by = -uIn.y + uOut.y, bl = Math.hypot(bx, by), nr = outN(uOut);
    if (bl < 1e-4) return nr;
    const ux = bx / bl, uy = by / bl;
    return (ux * nr.x + uy * nr.y) >= 0 ? { x: ux, y: uy } : { x: -ux, y: -uy };
  };
  return {
    wp1, wp2, wp3, p1, p2, p3, mLat, mLon, u12, u23, u31, outsideSign, startOutDir,
    bisWp2: outBis(u12, u23), bisWp3: outBis(u23, u31), bisWp1: outBis(u31, u12),
    leg1Brg: (Math.atan2(u12.x, u12.y) * 180 / Math.PI + 360) % 360
  };
}

export const REGATTA_SEQUENCE = [
  { wpIdx: 0, label: 'CROSS START LINE (WP1)' },
  { wpIdx: 1, label: 'ROUND WP2 (OUTSIDE)' },
  { wpIdx: 2, label: 'ROUND WP3 (OUTSIDE)' },
  { wpIdx: 0, label: 'ROUND WP1 (OUTSIDE)' },
  { wpIdx: 1, label: 'ROUND WP2 (OUTSIDE)' },
  { wpIdx: 0, label: 'CROSS FINISH LINE (WP1)' }
];

export function getOptimalPolarAngles(polarBins, windSpeedKts, twdDeg, driftSpdKts, driftHdgDeg, curStwKts, hGain = 3.2, kLee = 8.0) {
  const binIdx = Math.max(1, Math.min(10, Math.round(windSpeedKts * 0.514444)));
  const row = polarBins[binIdx];
  let bestUpVmg = -1, bestUpTwa = 42, bestUpSpd = 2.2, bestDnVmg = -1, bestDnTwa = 145, bestDnSpd = 2.2;
  if (row) {
    for (let i = 0; i < 72; i++) {
      const deg = i * 5, awa = deg > 180 ? 360 - deg : deg, spd = row[i]?.[0] || 0;
      if (spd <= 0.05) continue;
      const awaRad = awa * Math.PI / 180, twsEst = Math.max(0.5, windSpeedKts);
      const twaRad = Math.atan2(twsEst * Math.sin(awaRad), Math.max(0.01, twsEst * Math.cos(awaRad) - spd));
      const twa = Math.round(twaRad * 180 / Math.PI), vmg = spd * Math.cos(twaRad);
      if (twa >= 25 && twa <= 85 && vmg > bestUpVmg) { bestUpVmg = vmg; bestUpTwa = twa; bestUpSpd = spd; }
      if (twa >= 105 && twa <= 175 && -vmg > bestDnVmg) { bestDnVmg = -vmg; bestDnTwa = twa; bestDnSpd = spd; }
    }
  }
  const twd = twdDeg ?? 320, dRad = (driftHdgDeg ?? 90) * Math.PI / 180;
  const vDriftN = (driftSpdKts ?? 0) * Math.cos(dRad), vDriftE = (driftSpdKts ?? 0) * Math.sin(dRad);
  const trackOff = (twaDeg, polarSpd, side) => {
    const spdKts = (curStwKts && curStwKts > 0.5) ? curStwKts : polarSpd;
    const hdgDeg = (twd + side * twaDeg + 360) % 360;
    const estHeel = spdKts * hGain * Math.sin(twaDeg * Math.PI / 180);
    const effSpd = Math.max(0.65, spdKts);
    const lee = Math.min(25, kLee * (estHeel / (effSpd * effSpd)));
    const wRad = ((hdgDeg + side * lee + 360) % 360) * Math.PI / 180;
    const cog = (Math.atan2(spdKts * Math.sin(wRad) + vDriftE, spdKts * Math.cos(wRad) + vDriftN) * 180 / Math.PI + 360) % 360;
    return Math.max(15, Math.min(175, side * (((cog - twd + 540) % 360) - 180)));
  };
  return {
    beatAngle: bestUpTwa, gybeAngle: bestDnTwa,
    portTackBeatGround: trackOff(bestUpTwa, bestUpSpd, 1), stbdTackBeatGround: trackOff(bestUpTwa, bestUpSpd, -1),
    portTackGybeGround: trackOff(bestDnTwa, bestDnSpd, 1), stbdTackGybeGround: trackOff(bestDnTwa, bestDnSpd, -1)
  };
}

export function solveBotHeadingForCog(desiredCogDeg, liveTwd, stwKts, heelDeg, kLee, driftSpd, driftDir) {
  const vW = Math.max(0.65, Number(stwKts) || 2.0);
  const dSpd = Number(driftSpd) || 0;
  const dRad = (Number(driftDir) || 0) * Math.PI / 180;
  const aimRad = desiredCogDeg * Math.PI / 180;
  const vCross = dSpd * Math.sin(dRad - aimRad);
  const sinCorr = Math.max(-0.85, Math.min(0.85, -vCross / vW));
  const waterTrackDeg = (desiredCogDeg + (Math.asin(sinCorr) * 180 / Math.PI) + 360) % 360;
  const relW = ((waterTrackDeg - liveTwd + 540) % 360) - 180;
  const sideSign = relW >= 0 ? 1 : -1;
  const leeMag = Math.min(25, (Number(kLee) || 0.12) * (Math.abs(Number(heelDeg) || 0) / (vW * vW)));
  return (waterTrackDeg - sideSign * leeMag + 360) % 360;
}

export function stepAutoSailboat(bot, env) {
  const { wps, startTimeMs, durationMins, peers, nowMs = Date.now() } = env;
  const geo = getCourseGeometry(wps);
  const polarBins = env.polarBins || bot.polarBins;
  const hGain = env.heelRate ?? 3.2, kLee = env.leewayK ?? 8.0, whGain = env.weatherHelm ?? 0.18;
  const maxRudScale = (env.maxRudderDeg ?? 35) / 35;
  const dSpd = env.driftSpd ?? 0.3, dHdg = env.driftHdg ?? 90;
  const liveTwd = env.twd ?? 315, liveTws = Math.max(1.0, env.tws ?? 8.0);
  const endMs = startTimeMs + durationMins * 60000, secToStart = (startTimeMs - nowMs) / 1000;

  if (geo && !bot.spawned) {
    const latM = 2.0 + ((bot.index * 3.7) % 16.0), setM = 22.0 + ((bot.index * 5.3) % 26.0);
    const sx = geo.p1.x + geo.startOutDir.x * latM - geo.u12.x * setM;
    const sy = geo.p1.y + geo.startOutDir.y * latM - geo.u12.y * setM;
    bot.lat = +(geo.wp1.lat + sy / geo.mLat).toFixed(6);
    bot.lon = +(geo.wp1.lon + sx / geo.mLon).toFixed(6);
    bot.hdg = Math.round(geo.leg1Brg); bot.targetHdg = bot.hdg; bot.spawned = true;
  }
  if (secToStart > 300 || nowMs >= endMs) {
    bot.stw = 0; bot.sog = 0; bot.vmg = 0; bot.heel = 0; return bot;
  }

  const rs = bot.regatta;
  rs.active = nowMs >= startTimeMs && nowMs < endMs;
  if (geo) {
    const bx = (bot.lon - geo.wp1.lon) * geo.mLon, by = (bot.lat - geo.wp1.lat) * geo.mLat;
    const along = (bx - geo.p1.x) * geo.u12.x + (by - geo.p1.y) * geo.u12.y;
    const out = (bx - geo.p1.x) * geo.startOutDir.x + (by - geo.p1.y) * geo.startOutDir.y;
    if (secToStart > 0 && along > 0.5 && out >= -8 && out <= 28 && !bot.ocs) {
      bot.ocs = true; rs.ocsCount = (rs.ocsCount || 0) + 1; bot.finalCommitted = false;
    } else if (along < -2.5 && out >= 1.5 && out <= 18.5 && bot.ocs) {
      bot.ocs = false; rs.prevSideSign = along;
    }
    if (rs.active && !rs.finished) {
      const elSec = Math.floor((nowMs - startTimeMs) / 1000);
      if (rs.legIndex === 0 || rs.legIndex === 5) {
        const cStart = (!bot.ocs && rs.legIndex === 0 && rs.prevSideSign !== null && rs.prevSideSign < 0 && along >= 0 && out >= 1.5 && out <= 18.5);
        const cFin = (rs.legIndex === 5 && rs.prevSideSign !== null && rs.prevSideSign > 0 && along <= 0 && out >= 1.5 && out <= 18.5);
        rs.prevSideSign = along;
        if (cStart) { rs.legIndex = 1; rs.prevSideSign = null; bot.activeWp = 1; }
        else if (cFin) { rs.finished = true; rs.finishTimeSec = elSec; }
      } else {
        let mXY = geo.p2, bis = geo.bisWp2;
        if (rs.legIndex === 2) { mXY = geo.p3; bis = geo.bisWp3; }
        else if (rs.legIndex === 3) { mXY = geo.p1; bis = geo.bisWp1; }
        const dx = bx - mXY.x, dy = by - mXY.y, outB = dx * bis.x + dy * bis.y;
        const sideB = dx * (-bis.y * geo.outsideSign) + dy * (bis.x * geo.outsideSign);
        if (outB >= 3.0 && outB < 80 && rs.prevSideSign !== null && rs.prevSideSign < 0 && sideB >= 0) {
          rs.legIndex += 1; rs.prevSideSign = null; rs.roundingStage2 = false;
          bot.activeWp = REGATTA_SEQUENCE[rs.legIndex]?.wpIdx ?? 0;
        } else { rs.prevSideSign = sideB; }
      }
    }
  }

  const polarOpt = getOptimalPolarAngles(polarBins, liveTws, liveTwd, dSpd, dHdg, bot.stw, hGain, kLee);
  const { beatAngle, gybeAngle, portTackBeatGround: stbdBeatG, stbdTackBeatGround: portBeatG, portTackGybeGround: stbdGybeG, stbdTackGybeGround: portGybeG } = polarOpt;
  const wp = wps?.[bot.activeWp] || wps?.[0] || { lat: bot.lat, lon: bot.lon };
  const nav = calcNav(bot.lat, bot.lon, wp.lat, wp.lon);
  let forceDownwindTurn = false, desiredHdg = nav.brg;

  if (geo) {
    const bx = (bot.lon - geo.wp1.lon) * geo.mLon, by = (bot.lat - geo.wp1.lat) * geo.mLat;
    const along = (bx - geo.p1.x) * geo.u12.x + (by - geo.p1.y) * geo.u12.y;
    const out = (bx - geo.p1.x) * geo.startOutDir.x + (by - geo.p1.y) * geo.startOutDir.y;
    if ((secToStart > 0 && secToStart <= 300) || (secToStart <= 0 && rs.legIndex === 0 && !rs.finished)) {
      const stbdH = (liveTwd + beatAngle + 360) % 360, portH = (liveTwd - beatAngle + 360) % 360;
      const stbdLat = Math.sin(stbdH * Math.PI / 180) * geo.startOutDir.x + Math.cos(stbdH * Math.PI / 180) * geo.startOutDir.y;
      const setupOut = stbdLat >= 0 ? -4.0 : 24.0;
      const aimX = geo.p1.x + geo.startOutDir.x * 10.0, aimY = geo.p1.y + geo.startOutDir.y * 10.0;
      const effSpd = Math.max(0.75, Math.min(1.3, (bot.sog || 1.8) * 0.514444));
      const dBrg = (Math.atan2(aimX - bx, aimY - by) * 180 / Math.PI + 360) % 360;
      const isUp = Math.abs(((dBrg - liveTwd + 540) % 360) - 180) < beatAngle + 8;
      const dAim = Math.hypot(aimX - bx, aimY - by);
      const burnSec = ((isUp ? dAim / Math.max(0.5, Math.cos(beatAngle * Math.PI / 180)) : dAim) / effSpd) + 28.0;
      let tx = aimX - geo.u12.x * 48, ty = aimY - geo.u12.y * 48, isFinal = false;
      if (bot.ocs) {
        forceDownwindTurn = true;
        tx = (along > -4 && out < 26) ? (geo.p1.x + geo.startOutDir.x * 32 + geo.u12.x * Math.max(2, along)) : (geo.p1.x + geo.startOutDir.x * 16 - geo.u12.x * 24);
        ty = (along > -4 && out < 26) ? (geo.p1.y + geo.startOutDir.y * 32 + geo.u12.y * Math.max(2, along)) : (geo.p1.y + geo.startOutDir.y * 16 - geo.u12.y * 24);
      } else if (along > 1.0 && rs.legIndex === 0) {
        bot.finalCommitted = false; forceDownwindTurn = true; tx = geo.p1.x + geo.startOutDir.x * 10 - geo.u12.x * 18; ty = geo.p1.y + geo.startOutDir.y * 10 - geo.u12.y * 18;
      } else if (bot.finalCommitted || (secToStart <= 0 && !bot.ocs) || (secToStart <= burnSec && along <= -5.0)) {
        bot.finalCommitted = true; isFinal = true; tx = aimX + geo.u12.x * 22; ty = aimY + geo.u12.y * 22;
      } else if (along > -26.0) {
        forceDownwindTurn = true; tx = geo.p1.x + geo.startOutDir.x * setupOut - geo.u12.x * 58; ty = geo.p1.y + geo.startOutDir.y * setupOut - geo.u12.y * 58;
      } else {
        forceDownwindTurn = true; tx = geo.p1.x + geo.startOutDir.x * setupOut - geo.u12.x * 44; ty = geo.p1.y + geo.startOutDir.y * setupOut - geo.u12.y * 44;
      }
      const rawBrg = (Math.atan2(tx - bx, ty - by) * 180 / Math.PI + 360) % 360;
      desiredHdg = solveBotHeadingForCog(rawBrg, liveTwd, bot.stw || 2.0, bot.heel || 0, kLee, dSpd, dHdg);
      const relT = ((rawBrg - liveTwd + 540) % 360) - 180;
      if (isFinal && Math.abs(relT) < beatAngle + 5) {
        const portLat = Math.sin(portH * Math.PI / 180) * geo.startOutDir.x + Math.cos(portH * Math.PI / 180) * geo.startOutDir.y;
        const curH = bot.finalTack === 1 ? stbdH : portH;
        const curLat = bot.finalTack === 1 ? stbdLat : portLat;
        const curCross = Math.abs(Math.sin(curH * Math.PI / 180) * geo.u12.x + Math.cos(curH * Math.PI / 180) * geo.u12.y);
        const timeToCross = Math.abs(along) / Math.max(0.25, curCross);
        const projectedOut = out + curLat * timeToCross;
        const nearLine = Math.abs(along) < 30.0;
        const nowB = Date.now();
        if ((nowB - (bot.lastFinalTackMs || 0)) > 4500 &&
            ((out > 14.5 && curLat > 0) || (out < 5.5 && curLat < 0) ||
             (nearLine && ((projectedOut > 16.5 && curLat > 0) || (projectedOut < 3.5 && curLat < 0))))) {
          bot.finalTack = bot.finalTack === 1 ? -1 : 1;
          bot.lastFinalTackMs = nowB;
        }
        desiredHdg = bot.finalTack === 1 ? stbdH : portH;
      }
      else if (Math.abs(relT) < beatAngle + 4) desiredHdg = bot.lastTackSide === 1 ? stbdH : portH;
    } else if (rs.active && !rs.finished && rs.legIndex >= 1) {
      const safeOut = Math.max(4.5, Math.min(15.5, out));
      let aimX = geo.p1.x + geo.startOutDir.x * safeOut - geo.u12.x * 8, aimY = geo.p1.y + geo.startOutDir.y * safeOut - geo.u12.y * 8;
      if (rs.legIndex < 5) {
        let mXY = geo.p2, bis = geo.bisWp2, uIn = geo.u12, uOut = geo.u23;
        if (rs.legIndex === 2) { mXY = geo.p3; bis = geo.bisWp3; uIn = geo.u23; uOut = geo.u31; }
        else if (rs.legIndex === 3) { mXY = geo.p1; bis = geo.bisWp1; uIn = geo.u31; uOut = geo.u12; }
        const dxM = bx - mXY.x, dyM = by - mXY.y;
        const alongIn = dxM * uIn.x + dyM * uIn.y;
        const outBis = dxM * bis.x + dyM * bis.y;
        const gnxM = -bis.y * geo.outsideSign, gnyM = bis.x * geo.outsideSign;
        const sideBis = dxM * gnxM + dyM * gnyM;
        const rDist = Math.hypot(dxM, dyM);
        if (sideBis > 2.5) {
          aimX = mXY.x + bis.x * 7.5 - uIn.x * 6.0;
          aimY = mXY.y + bis.y * 7.5 - uIn.y * 6.0;
        } else if (alongIn < -2.0 || (sideBis > 0 && outBis < 3.5)) {
          aimX = mXY.x + bis.x * 7.5 - uIn.x * 4.5;
          aimY = mXY.y + bis.y * 7.5 - uIn.y * 4.5;
        } else if (sideBis < 1.5) {
          aimX = mXY.x + bis.x * 7.5 + gnxM * 2.5;
          aimY = mXY.y + bis.y * 7.5 + gnyM * 2.5;
        } else {
          aimX = mXY.x + bis.x * 6.5 + uOut.x * 14.0;
          aimY = mXY.y + bis.y * 6.5 + uOut.y * 14.0;
        }
        if (rDist > 0.1 && rDist < 4.5) {
          const rx = dxM / rDist, ry = dyM / rDist;
          const tx = -ry * geo.outsideSign, ty = rx * geo.outsideSign;
          aimX = mXY.x + rx * 5.5 + tx * 4.0;
          aimY = mXY.y + ry * 5.5 + ty * 4.0;
        }
      }
      const bAim = (Math.atan2(aimX - bx, aimY - by) * 180 / Math.PI + 360) % 360;
      const relW = ((bAim - liveTwd + 540) % 360) - 180;
      if (Math.abs(relW) < beatAngle) {
        if (bot.lastTackSide === 1 && relW < -beatAngle * 0.96) bot.lastTackSide = -1;
        else if (bot.lastTackSide === -1 && relW > beatAngle * 0.96) bot.lastTackSide = 1;
        desiredHdg = (liveTwd + bot.lastTackSide * beatAngle + 360) % 360;
      } else if (Math.abs(relW) > gybeAngle) {
        const nowG = Date.now();
        if ((nowG - (bot.lastGybeMs || 0)) > 6000) {
          if (bot.lastTackSide === 1 && relW < 0 && relW > -gybeAngle) { bot.lastTackSide = -1; bot.lastGybeMs = nowG; }
          else if (bot.lastTackSide === -1 && relW > 0 && relW < gybeAngle) { bot.lastTackSide = 1; bot.lastGybeMs = nowG; }
        }
        desiredHdg = (liveTwd + bot.lastTackSide * gybeAngle + 360) % 360;
      } else {
        bot.lastTackSide = relW >= 0 ? 1 : -1;
        desiredHdg = solveBotHeadingForCog(bAim, liveTwd, bot.stw || 2.0, bot.heel || 0, kLee, dSpd, dHdg);
      }
    }
    const iStbd = (((desiredHdg - liveTwd + 540) % 360) - 180) <= 0;
    for (const p of (peers || [])) {
      if (!p.lat || !p.lon || p.id === bot.id) continue;
      const px = (p.lon - geo.wp1.lon) * geo.mLon, py = (p.lat - geo.wp1.lat) * geo.mLat;
      const dM = Math.hypot(px - bx, py - by);
      if (dM > 4.5 || dM < 0.3) continue;
      const bP = (Math.atan2(px - bx, py - by) * 180 / Math.PI + 360) % 360;
      const rP = Math.abs(((bP - desiredHdg + 540) % 360) - 180);
      if (rP > 110) continue;
      const myRel = ((desiredHdg - liveTwd + 540) % 360) - 180;
      const pStbd = ((((p.hdg || 0) - liveTwd + 540) % 360) - 180) <= 0;
      const wX = Math.sin(liveTwd * Math.PI / 180), wY = Math.cos(liveTwd * Math.PI / 180);
      const isOppOrOcs = bot.ocs || (!iStbd && pStbd);
      const isTacking = Math.abs(myRel) < 22 && Math.abs(myRel) > 2;
      const isSameGiveWay = (iStbd === pStbd) && ((bx * wX + by * wY) > (px * wX + py * wY) || rP < 38);
      if ((isOppOrOcs && dM <= 4.5) || ((isTacking || isSameGiveWay) && dM <= 3.5)) {
        desiredHdg = (bP + 165) % 360;
        const evR = ((desiredHdg - liveTwd + 540) % 360) - 180;
        if (Math.abs(evR) < beatAngle) desiredHdg = (liveTwd + (evR >= 0 ? beatAngle : -beatAngle) + 360) % 360;
        break;
      }
    }
  } else {
    const relW = ((nav.brg - liveTwd + 540) % 360) - 180;
    if (relW > -portBeatG && relW < stbdBeatG) {
      if (bot.lastTackSide === 1 && relW < -portBeatG * 0.96) bot.lastTackSide = -1;
      else if (bot.lastTackSide === -1 && relW > stbdBeatG * 0.96) bot.lastTackSide = 1;
      desiredHdg = (liveTwd + bot.lastTackSide * beatAngle + 360) % 360;
    } else if (relW < -portGybeG || relW > stbdGybeG) {
      if (bot.lastTackSide === 1 && relW < -portGybeG) bot.lastTackSide = -1;
      else if (bot.lastTackSide === -1 && relW > stbdGybeG) bot.lastTackSide = 1;
      desiredHdg = (liveTwd + bot.lastTackSide * gybeAngle + 360) % 360;
    } else { bot.lastTackSide = relW >= 0 ? 1 : -1; desiredHdg = (nav.brg - groundOffset(nav.brg, liveTwd, bot.heel || 0, bot.stw || 2.0, driftSpd, driftDir, leewayK) + 360) % 360; }
  }

  bot.targetHdg = desiredHdg;
  const whRate = (bot.heel || 0) * whGain;
  let hdgErr = ((bot.targetHdg - bot.hdg + 540) % 360) - 180;
  if (forceDownwindTurn) {
    const curW = ((bot.hdg - liveTwd + 540) % 360) - 180, tgtW = ((bot.targetHdg - liveTwd + 540) % 360) - 180;
    if (curW * tgtW < 0 && Math.abs(curW) > 25) hdgErr = curW > 0 ? Math.abs(hdgErr) : -Math.abs(hdgErr);
  }
  if (Math.abs(hdgErr) > 18) bot.rudTrimIntegral = 0;
  bot.rudTrimIntegral = Math.max(-280, Math.min(280, (bot.rudTrimIntegral || 0) + hdgErr * 2.5));
  bot.rudOut = Math.max(1000, Math.min(2000, Math.round(1500 + (-whRate / 6.5) * 500 + hdgErr * 22 + bot.rudTrimIntegral)));
  bot.hdg = (bot.hdg + ((bot.rudOut - 1500) / 500) * 6.5 * maxRudScale + whRate + 360) % 360;

  const twaSigned = ((liveTwd - bot.hdg + 540) % 360) - 180, twaRad = twaSigned * Math.PI / 180;
  const wx = liveTws * Math.cos(twaRad) + bot.stw, wy = liveTws * Math.sin(twaRad);
  const aws = Math.hypot(wx, wy), awd = (Math.atan2(wy, wx) * 180 / Math.PI + 360) % 360;
  const cell = polarBins[Math.max(1, Math.min(10, Math.round(aws * 0.514444)))]?.[Math.round(awd / 5) % 72] || [0, 1500];
  bot.shtOut = Math.round((bot.shtOut || cell[1]) + (cell[1] - (bot.shtOut || cell[1])) * 0.25);
  bot.stw += ((cell[0] > 0.2 ? cell[0] : 0.6) - bot.stw) * 0.16;
  bot.heel = (twaSigned >= 0 ? 1 : -1) * (bot.stw * hGain * Math.sin(Math.abs(twaRad)));
  const effStw = Math.max(0.65, bot.stw || 0.65);
  const leeway = Math.max(-25, Math.min(25, -kLee * (bot.heel / (effStw * effStw))));
  const wRad = ((bot.hdg + leeway + 360) % 360) * Math.PI / 180, dRad = dHdg * Math.PI / 180;
  const vN = bot.stw * Math.cos(wRad) + dSpd * Math.cos(dRad), vE = bot.stw * Math.sin(wRad) + dSpd * Math.sin(dRad);
  bot.sog = Math.hypot(vN, vE); bot.cog = (Math.atan2(vE, vN) * 180 / Math.PI + 360) % 360;
  const mps = bot.sog * 0.514444, cRad = bot.cog * Math.PI / 180;
  bot.lat = +(bot.lat + (Math.cos(cRad) * mps * 0.25) / 111320).toFixed(6);
  bot.lon = +(bot.lon + (Math.sin(cRad) * mps * 0.25) / (111320 * Math.cos(bot.lat * Math.PI / 180))).toFixed(6);
  bot.aws = +aws.toFixed(2); bot.awa = +awd.toFixed(2); bot.twd = +liveTwd.toFixed(2); bot.tws = +liveTws.toFixed(2);
  bot.vmg = +(bot.sog * Math.cos((nav.brg - bot.cog) * Math.PI / 180)).toFixed(2);
  return bot;
}
