#include "SailingEngine.h"
#include "PidController.h"
#include "../core/BoatState.h"
#include "../core/NvsManager.h"
#include <cmath>
#include <algorithm>

static constexpr float DEG_TO_RAD = 0.017453292519943295f;
static constexpr float RAD_TO_DEG = 57.29577951308232f;
static constexpr float KTS_TO_MS  = 0.51444444f;
static constexpr float MS_TO_KTS  = 1.94384449f;
static constexpr float CABLE_TO_M = 185.2f;

static PidController s_headingPid;
static PidController s_awaPid;

static SailMode s_prevMode = SailMode::MANUAL;
static bool s_prevTraining = false;
static float s_lockedHeadingDeg = 0.0f;

static float s_trainTargetAwaDeg = -45.0f;
static float s_trainLegDistM = 0.0f;
static double s_trainStartLat = 0.0;
static double s_trainStartLon = 0.0;
static uint32_t s_trainStepMs = 0;
static uint32_t s_trainSampleCount = 0;
static float s_trainSpeedSumKts = 0.0f;
static float s_trainBestSpeedKts = 0.0f;
static uint16_t s_trainBestSheetUs = 1500;
static int s_trainHillDir = 1;
static bool s_trainContraLeg = false;

static float s_autoTargetAwaDeg = 45.0f;
static bool s_avoidingObstacle = false;
static float s_preAvoidAwaDeg = 45.0f;
static bool s_prevPolarAlert = false;

static float wrap360(float deg) {
    float r = std::fmod(deg, 360.0f);
    return (r < 0.0f) ? (r + 360.0f) : r;
}

static float wrap180(float deg) {
    float r = std::fmod(deg + 180.0f, 360.0f);
    if (r < 0.0f) r += 360.0f;
    return r - 180.0f;
}

static double haversineMeters(double lat1, double lon1, double lat2, double lon2) {
    const double R = 6371000.0;
    double p1 = lat1 * DEG_TO_RAD;
    double p2 = lat2 * DEG_TO_RAD;
    double dp = (lat2 - lat1) * DEG_TO_RAD;
    double dl = (lon2 - lon1) * DEG_TO_RAD;
    double a = std::sin(dp * 0.5) * std::sin(dp * 0.5) +
               std::cos(p1) * std::cos(p2) * std::sin(dl * 0.5) * std::sin(dl * 0.5);
    return 2.0 * R * std::atan2(std::sqrt(a), std::sqrt(1.0 - a));
}

static float bearingDegrees(double lat1, double lon1, double lat2, double lon2) {
    double p1 = lat1 * DEG_TO_RAD;
    double p2 = lat2 * DEG_TO_RAD;
    double dl = (lon2 - lon1) * DEG_TO_RAD;
    double y = std::sin(dl) * std::cos(p2);
    double x = std::cos(p1) * std::sin(p2) - std::sin(p1) * std::cos(p2) * std::cos(dl);
    return wrap360((float)(std::atan2(y, x) * RAD_TO_DEG));
}

static void computeTrueWindAndDrift(BoatState& s) {
    float cogRad = s.gpsCourseDeg * DEG_TO_RAD;
    float awdTrueRad = wrap360(s.gpsCourseDeg + s.apparentWindDirDeg) * DEG_TO_RAD;

    // True Wind vector from GPS SOG & COG
    float awN = s.apparentWindSpdKts * std::cos(awdTrueRad);
    float awE = s.apparentWindSpdKts * std::sin(awdTrueRad);
    float gndN = s.gpsSogKts * std::cos(cogRad);
    float gndE = s.gpsSogKts * std::sin(cogRad);

    float twN = awN - gndN;
    float twE = awE - gndE;
    s.trueWindSpdKts = std::hypot(twN, twE);
    s.trueWindDirDeg = wrap360(std::atan2(twE, twN) * RAD_TO_DEG);

    if (s.simEnabled) {
        s.driftSpdKts = s.simDriftSpdKts;
        s.driftHdgDeg = s.simDriftHdgDeg;
    } else {
        // Real Sailing: Estimate leeway from steady heel & STW, then solve real Sea Drift = V_gps - V_water
        s.boatHeadingDeg = s.gpsCourseDeg;
        float effStw = std::max(0.65f, s.boatSpeedStwKts);
        float rawLeeway = -s.simLeewayK * (s.steadyHeelDeg / (effStw * effStw));
        s.estimatedLeewayDeg = std::max(-25.0f, std::min(25.0f, rawLeeway));

        float waterTrackRad = wrap360(s.boatHeadingDeg + s.estimatedLeewayDeg) * DEG_TO_RAD;
        float wtrN = s.boatSpeedStwKts * std::cos(waterTrackRad);
        float wtrE = s.boatSpeedStwKts * std::sin(waterTrackRad);

        float dN = gndN - wtrN;
        float dE = gndE - wtrE;
        float instDriftSpd = std::hypot(dN, dE);
        float instDriftHdg = wrap360(std::atan2(dE, dN) * RAD_TO_DEG);

        // Smooth real sea drift estimate (alpha = 0.04 at 50 Hz)
        s.driftSpdKts = 0.96f * s.driftSpdKts + 0.04f * instDriftSpd;
        float hdgDiff = wrap180(instDriftHdg - s.driftHdgDeg);
        s.driftHdgDeg = wrap360(s.driftHdgDeg + 0.04f * hdgDiff);
    }
}

static bool lookupPolarCell(const BoatState& s, float queryAwdDeg, float awsMs, float& outSpdKts, uint16_t& outSheetUs) {
    int centerA = (int)std::lround(wrap360(queryAwdDeg) / 5.0f) % 72;
    int centerB = std::max(0, std::min(10, (int)std::lround(awsMs)));

    float weightSum = 0.0f;
    float spdSum = 0.0f;
    float sheetSum = 0.0f;

    for (int da = -3; da <= 3; da++) {
        int aIdx = (centerA + da + 72) % 72;
        for (int db = -3; db <= 3; db++) {
            int bIdx = centerB + db;
            if (bIdx < 0 || bIdx > 10) continue;

            const PolarCell& cell = s.polar[aIdx][bIdx];
            if (cell.maxSpeedKts <= 0.05f) continue;

            float distSq = (float)(da * da + db * db);
            float w = 1.0f / (1.0f + distSq);
            weightSum += w;
            spdSum += w * cell.maxSpeedKts;
            sheetSum += w * (float)cell.optSheetUs;
        }
    }

    if (weightSum <= 0.0f) return false;
    outSpdKts = spdSum / weightSum;
    outSheetUs = (uint16_t)std::lround(sheetSum / weightSum);
    return true;
}

static void updateGroundLaylinesAndNav(BoatState& s) {
    // 1. Compute asymmetric Port & Starboard ground laylines including leeway & sea drift
    float bestUpVmg = -1.0f, bestUpTwa = 42.0f, bestUpSpd = std::max(1.5f, s.boatSpeedStwKts);
    float bestDnVmg = -1.0f, bestDnTwa = 145.0f, bestDnSpd = std::max(1.5f, s.boatSpeedStwKts);

    int binIdx = std::max(1, std::min(10, (int)std::lround(s.apparentWindSpdKts * KTS_TO_MS)));
    for (int i = 0; i < 72; i++) {
        float deg = i * 5.0f;
        float awa = (deg > 180.0f) ? (360.0f - deg) : deg;
        float spd = s.polar[i][binIdx].maxSpeedKts;
        if (spd <= 0.05f) continue;

        float awaRad = awa * DEG_TO_RAD;
        float twsEst = std::max(0.5f, s.trueWindSpdKts);
        float twaRad = std::atan2(twsEst * std::sin(awaRad), std::max(0.01f, twsEst * std::cos(awaRad) - spd));
        float twa = twaRad * RAD_TO_DEG;
        float vmg = spd * std::cos(twaRad);

        if (twa >= 25.0f && twa <= 85.0f && vmg > bestUpVmg) {
            bestUpVmg = vmg; bestUpTwa = twa; bestUpSpd = spd;
        }
        if (twa >= 105.0f && twa <= 175.0f && -vmg > bestDnVmg) {
            bestDnVmg = -vmg; bestDnTwa = twa; bestDnSpd = spd;
        }
    }

    float dRad = s.driftHdgDeg * DEG_TO_RAD;
    float vDriftN = s.driftSpdKts * std::cos(dRad);
    float vDriftE = s.driftSpdKts * std::sin(dRad);

    auto calcGroundOffset = [&](float twaDeg, float spdKts, float side) -> float {
        float hdgDeg = wrap360(s.trueWindDirDeg + side * twaDeg);
        float estHeel = spdKts * s.simHeelRate * std::sin(twaDeg * DEG_TO_RAD);
        float effSpd = std::max(0.65f, spdKts);
        float leeMag = std::min(25.0f, s.simLeewayK * (estHeel / (effSpd * effSpd)));
        float waterRad = wrap360(hdgDeg + side * leeMag) * DEG_TO_RAD;

        float vGndN = spdKts * std::cos(waterRad) + vDriftN;
        float vGndE = spdKts * std::sin(waterRad) + vDriftE;
        float cogDeg = wrap360(std::atan2(vGndE, vGndN) * RAD_TO_DEG);
        float relCog = wrap180(cogDeg - s.trueWindDirDeg);
        return std::max(15.0f, std::min(175.0f, side * relCog));
    };

    s.beatAngleDeg = bestUpTwa;
    s.gybeAngleDeg = bestDnTwa;
    s.stbdBeatGroundDeg = calcGroundOffset(bestUpTwa, bestUpSpd, 1.0f);
    s.portBeatGroundDeg = calcGroundOffset(bestUpTwa, bestUpSpd, -1.0f);
    s.stbdGybeGroundDeg = calcGroundOffset(bestDnTwa, bestDnSpd, 1.0f);
    s.portGybeGroundDeg = calcGroundOffset(bestDnTwa, bestDnSpd, -1.0f);

    // 2. Waypoint bearing, VMG, layline offset & ETA
    const Waypoint& wp = s.waypoints[s.activeWaypointIdx];
    if (!s.gpsValid || !wp.valid) {
        s.courseToWpDeg = 0.0f;
        s.vmgToWpKts = 0.0f;
        s.distanceToLaylineM = 0.0f;
        s.etaSeconds = 0;
        return;
    }

    float distM = (float)haversineMeters(s.gpsLat, s.gpsLon, wp.lat, wp.lon);
    s.courseToWpDeg = bearingDegrees(s.gpsLat, s.gpsLon, wp.lat, wp.lon);

    float angleOffWpRad = wrap180(s.courseToWpDeg - s.gpsCourseDeg) * DEG_TO_RAD;
    float stwVmgKts = s.boatSpeedStwKts * std::cos(angleOffWpRad);
    float sogVmgKts = s.gpsSogKts * std::cos(angleOffWpRad);

    s.vmgToWpKts = (s.mode == SailMode::AUTO) ? 0.0f : stwVmgKts;

    float relWindToWp = wrap180(s.courseToWpDeg - s.trueWindDirDeg);
    if (relWindToWp > -s.portBeatGroundDeg && relWindToWp < s.stbdBeatGroundDeg) {
        float activeGround = (relWindToWp >= 0.0f) ? s.stbdBeatGroundDeg : s.portBeatGroundDeg;
        float angleToLay = std::max(0.0f, activeGround - std::fabs(relWindToWp));
        s.distanceToLaylineM = distM * std::sin(angleToLay * DEG_TO_RAD);
    } else {
        s.distanceToLaylineM = 0.0f;
    }

    float sogVmgMs = sogVmgKts * KTS_TO_MS;
    s.etaSeconds = (sogVmgMs > 0.05f) ? (uint32_t)std::lround(distM / sogVmgMs) : 0;
}

static void runPolarTraining(BoatState& s, float dtSec, uint32_t nowMs) {
    float curSignedAwa = wrap180(s.apparentWindDirDeg);

    if (!s_prevTraining) {
        float absAwa = std::max(15.0f, std::fabs(curSignedAwa));
        float snapped = std::round(absAwa / 5.0f) * 5.0f;
        s_trainTargetAwaDeg = -snapped;
        s_trainContraLeg = false;
        s_trainStartLat = s.gpsLat;
        s_trainStartLon = s.gpsLon;
        s_trainLegDistM = 1.0f * CABLE_TO_M;
        s_trainStepMs = nowMs;
        s_trainSampleCount = 0;
        s_trainSpeedSumKts = 0.0f;
        s_trainBestSpeedKts = 0.0f;
        s_trainBestSheetUs = s.sheetInUs;
        s_trainHillDir = 1;
        s.triggerCallout("Training started");
    }

    float awaError = wrap180(s_trainTargetAwaDeg - curSignedAwa);
    float rudCmd = s_awaPid.compute(awaError, dtSec, s.kp, s.ki, s.kd);
    s.rudderOutUs = (uint16_t)constrain(1500 + (int)std::lround(rudCmd), 1000, 2000);
    s.sheetOutUs = s_trainBestSheetUs;
s_trainSpeedSumKts += s.boatSpeedStwKts;
s_trainSampleCount++;
if (nowMs - s_trainStepMs >= 10000) {
float avgSpd = (s_trainSampleCount > 0) ? (s_trainSpeedSumKts / (float)s_trainSampleCount) : 0.0f;
if (avgSpd >= s_trainBestSpeedKts) {
s_trainBestSpeedKts = avgSpd;
s_trainBestSheetUs = s.sheetOutUs;
} else {
s_trainHillDir = -s_trainHillDir;
}
int nextSheet = (int)s_trainBestSheetUs + s_trainHillDir * 25;
s_trainBestSheetUs = (uint16_t)constrain(nextSheet, 1000, 2000);
s_trainStepMs = nowMs;
s_trainSpeedSumKts = 0.0f;
s_trainSampleCount = 0;
}
double sailedM = s.gpsValid ? haversineMeters(s_trainStartLat, s_trainStartLon, s.gpsLat, s.gpsLon) : 0.0;
if (sailedM >= s_trainLegDistM) {
int aIdx = ((int)std::lround(wrap360(s_trainTargetAwaDeg) / 5.0f)) % 72;
int bIdx = std::max(0, std::min(10, (int)std::lround(s.apparentWindSpdKts * KTS_TO_MS)));
if (s_trainBestSpeedKts > s.polar[aIdx][bIdx].maxSpeedKts) {
s.polar[aIdx][bIdx].maxSpeedKts = s_trainBestSpeedKts;
s.polar[aIdx][bIdx].optSheetUs = s_trainBestSheetUs;
NvsManager::savePolar(s);
}
if (!s_trainContraLeg) {
bool isUpwind = (std::fabs(s_trainTargetAwaDeg) < 90.0f);
s_trainTargetAwaDeg = -s_trainTargetAwaDeg;
s_trainContraLeg = true;
s.triggerCallout(isUpwind ? "Tack" : "Gybe");
} else {
float nextAbs = std::fabs(s_trainTargetAwaDeg) + 5.0f;
if (nextAbs > 175.0f) nextAbs = 15.0f;
s_trainTargetAwaDeg = -nextAbs;
s_trainContraLeg = false;
s.triggerCallout("Next angle");
}
s_trainStartLat = s.gpsLat;
s_trainStartLon = s.gpsLon;
s_trainBestSpeedKts = 0.0f;
s_trainStepMs = nowMs;
s_trainSpeedSumKts = 0.0f;
s_trainSampleCount = 0;
}
}
static void runAutonomousSailing(BoatState& s, float dtSec) {
float curSignedAwa = wrap180(s.apparentWindDirDeg);
// 1. Auto-advance waypoint when within 12 m
const Waypoint& wp = s.waypoints[s.activeWaypointIdx];
if (s.gpsValid && wp.valid) {
double distM = haversineMeters(s.gpsLat, s.gpsLon, wp.lat, wp.lon);
if (distM < 12.0) {
s.activeWaypointIdx = (s.activeWaypointIdx + 1) % 3;
s.triggerCallout("Waypoint reached");
}
}
// 2. Temporary Manual Obstacle Avoidance (Rudder stick deflection > 50 us)
int rudDeflect = (int)s.rudderInUs - 1500;
if (std::abs(rudDeflect) > 50) {
if (!s_avoidingObstacle) {
s_avoidingObstacle = true;
s_preAvoidAwaDeg = curSignedAwa;
}
s.rudderOutUs = s.rudderInUs;
s.sheetOutUs = s.sheetInUs;
return;
} else if (s_avoidingObstacle) {
s_avoidingObstacle = false;
bool sameSide = ((s_preAvoidAwaDeg < 0.0f && curSignedAwa < 0.0f) ||
(s_preAvoidAwaDeg >= 0.0f && curSignedAwa >= 0.0f));
if (sameSide) {
bool isUpwind = (std::fabs(curSignedAwa) < 90.0f);
s_autoTargetAwaDeg = -s_preAvoidAwaDeg;
s.triggerCallout(isUpwind ? "Tack" : "Gybe");
}
}
// 3. Consult Polar Diagram for highest-VMG tack/gybe toward waypoint (with drift & leeway)
float awsMs = s.apparentWindSpdKts * KTS_TO_MS;
float bestVmg = -999.0f;
float bestAwa = s_autoTargetAwaDeg;
uint16_t bestSheet = 1500;
bool foundAnyCell = false;
for (int deg = 15; deg <= 175; deg += 5) {
for (int sign : {-1, 1}) {
float candSignedAwa = (float)(sign * deg);
float candAwd = wrap360(candSignedAwa);
float predSpd = 0.0f;
uint16_t predSheet = 1500;
if (!lookupPolarCell(s, candAwd, awsMs, predSpd, predSheet)) continue;
foundAnyCell = true;
float candHdg = wrap360(s.trueWindDirDeg - candSignedAwa);
float estHeel = predSpd * s.simHeelRate * std::sin((float)deg * DEG_TO_RAD);
float effSpd = std::max(0.65f, predSpd);
float leeMag = std::min(25.0f, s.simLeewayK * (estHeel / (effSpd * effSpd)));
float waterRad = wrap360(candHdg + (sign < 0 ? leeMag : -leeMag)) * DEG_TO_RAD;
float dRad = s.driftHdgDeg * DEG_TO_RAD;
float vGndN = predSpd * std::cos(waterRad) + s.driftSpdKts * std::cos(dRad);
float vGndE = predSpd * std::sin(waterRad) + s.driftSpdKts * std::sin(dRad);
float candCog = wrap360(std::atan2(vGndE, vGndN) * RAD_TO_DEG);
float candSog = std::hypot(vGndN, vGndE);
float angleToWpRad = wrap180(s.courseToWpDeg - candCog) * DEG_TO_RAD;
float candVmg = candSog * std::cos(angleToWpRad);
bool sameTack = ((candSignedAwa < 0.0f && curSignedAwa < 0.0f) ||
(candSignedAwa >= 0.0f && curSignedAwa >= 0.0f));
if (sameTack && s.distanceToLaylineM > 8.0f) {
candVmg += 0.15f;
}
if (candVmg > bestVmg) {
bestVmg = candVmg;
bestAwa = candSignedAwa;
bestSheet = predSheet;
}
}
}
if (!foundAnyCell) {
s.polarUnmappedAlert = true;
if (!s_prevPolarAlert) s.triggerCallout("Polar unmapped");
s_prevPolarAlert = true;
bestAwa = s_autoTargetAwaDeg;
bestSheet = s.sheetInUs;
} else {
s.polarUnmappedAlert = false;
s_prevPolarAlert = false;
bool wasPort = (s_autoTargetAwaDeg < 0.0f);
bool nowPort = (bestAwa < 0.0f);
if (wasPort != nowPort) {
bool isUpwind = (std::fabs(bestAwa) < 90.0f);
s.triggerCallout(isUpwind ? "Tack" : "Gybe");
}
s_autoTargetAwaDeg = bestAwa;
}
float awaError = wrap180(bestAwa - curSignedAwa);
float rudCmd = s_awaPid.compute(awaError, dtSec, s.kp, s.ki, s.kd);
s.rudderOutUs = (uint16_t)constrain(1500 + (int)std::lround(rudCmd), 1000, 2000);
s.sheetOutUs = bestSheet;
}
void SailingEngine::begin() {
s_headingPid.reset();
s_awaPid.reset();
s_prevMode = SailMode::MANUAL;
s_prevTraining = false;
}
void SailingEngine::update() {
static uint32_t s_lastMs = 0;
uint32_t nowMs = millis();
float dtSec = (s_lastMs == 0) ? 0.02f : ((nowMs - s_lastMs) * 0.001f);
if (dtSec <= 0.0f || dtSec > 0.5f) dtSec = 0.02f;
s_lastMs = nowMs;
if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(10)) == pdTRUE) {
computeTrueWindAndDrift(g_boatState);
updateGroundLaylinesAndNav(g_boatState);
if (g_boatState.mode == SailMode::MANUAL) {
g_boatState.polarUnmappedAlert = false;
g_boatState.rudderOutUs = g_boatState.rudderInUs;
g_boatState.sheetOutUs  = g_boatState.sheetInUs;
} else if (g_boatState.mode == SailMode::HEADING) {
g_boatState.polarUnmappedAlert = false;
if (s_prevMode != SailMode::HEADING) {
s_lockedHeadingDeg = g_boatState.boatHeadingDeg;
s_headingPid.reset();
}
int stickDelta = (int)g_boatState.rudderInUs - 1500;
if (std::abs(stickDelta) > 25) {
float slewRateDegPerSec = (stickDelta / 500.0f) * 45.0f;
s_lockedHeadingDeg = wrap360(s_lockedHeadingDeg + slewRateDegPerSec * dtSec);
}
g_boatState.targetHeadingDeg = s_lockedHeadingDeg;
float hdgErr = wrap180(s_lockedHeadingDeg - g_boatState.boatHeadingDeg);
float rudCmd = s_headingPid.compute(hdgErr, dtSec, g_boatState.kp, g_boatState.ki, g_boatState.kd);
g_boatState.rudderOutUs = (uint16_t)constrain(1500 + (int)std::lround(rudCmd), 1000, 2000);
g_boatState.sheetOutUs  = g_boatState.sheetInUs;
} else if (g_boatState.mode == SailMode::AUTO) {
if (g_boatState.trainingActive) {
runPolarTraining(g_boatState, dtSec, nowMs);
} else {
runAutonomousSailing(g_boatState, dtSec);
}
}
s_prevMode = g_boatState.mode;
s_prevTraining = g_boatState.trainingActive;
xSemaphoreGive(g_stateMutex);
}
}
