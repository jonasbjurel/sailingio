#include "SensorManager.h"
#include "../core/BoatState.h"
#include <Wire.h>
#include <SoftWire.h>
#include <MPU6050.h>
#include <cmath>
#include <algorithm>

// Pin Definitions
constexpr uint8_t PIN_HW_SDA = 6;
constexpr uint8_t PIN_HW_SCL = 7;
constexpr uint8_t PIN_SW_SDA = 4;
constexpr uint8_t PIN_SW_SCL = 5;
constexpr uint8_t PIN_HALL_STW = 3;

constexpr uint8_t AS5600_ADDR = 0x36;
constexpr uint8_t AS5600_RAW_ANGLE_REG = 0x0C;

// Physical Constants
constexpr float METERS_PER_PULSE = 0.03015f;
constexpr float MPS_TO_KNOTS = 1.943844f;
constexpr float KNOTS_TO_MPS = 0.514444f;
constexpr float CUP_RADIUS_M = 0.0424f;
constexpr float CUP_FACTOR = 2.80f;

static MPU6050 mpu(0x68);
static SoftWire swWire(PIN_SW_SDA, PIN_SW_SCL);
static uint8_t swTxBuf[16];
static uint8_t swRxBuf[16];

static volatile uint32_t hallPulseCount = 0;
static volatile uint32_t lastPulseMicros = 0;

static float compRollDeg = 0.0f;
static float steadyHeelDeg = 0.0f;
static float waveSqBuffer[100] = {0.0f};
static uint8_t waveBufIdx = 0;

static uint16_t lastCupAngle = 0;
static uint32_t lastWindMicros = 0;

// Hardware-in-the-Loop Virtual Boat State
static bool s_simInitialized = false;
static double s_simLat = 59.286644;
static double s_simLon = 18.928414;
static float s_simHdgDeg = 0.0f;
static float s_simStwKts = 2.0f;
static float s_simTimeSec = 0.0f;

static float wrap360(float deg) {
    float r = std::fmod(deg, 360.0f);
    return (r < 0.0f) ? (r + 360.0f) : r;
}

static float wrap180(float deg) {
    float r = std::fmod(deg + 180.0f, 360.0f);
    if (r < 0.0f) r += 360.0f;
    return r - 180.0f;
}

void IRAM_ATTR onHallPulse() {
    uint32_t now = micros();
    if (now - lastPulseMicros > 2000) {
        hallPulseCount++;
        lastPulseMicros = now;
    }
}

void SensorManager::begin() {
    Wire.begin(PIN_HW_SDA, PIN_HW_SCL, 100000);
    mpu.initialize();

    swWire.setTxBuffer(swTxBuf, sizeof(swTxBuf));
    swWire.setRxBuffer(swRxBuf, sizeof(swRxBuf));
    swWire.setDelay_us(5);
    swWire.begin();

    lastCupAngle = readAs5600Sw();
    lastWindMicros = micros();

    pinMode(PIN_HALL_STW, INPUT);
    attachInterrupt(digitalPinToInterrupt(PIN_HALL_STW), onHallPulse, FALLING);
}

uint16_t SensorManager::readAs5600Hw() {
    Wire.beginTransmission(AS5600_ADDR);
    Wire.write(AS5600_RAW_ANGLE_REG);
    if (Wire.endTransmission(false) != 0) return 0;
    Wire.requestFrom(AS5600_ADDR, (uint8_t)2);
    if (Wire.available() < 2) return 0;
    uint16_t high = Wire.read();
    uint16_t low = Wire.read();
    return ((high & 0x0F) << 8) | low;
}

uint16_t SensorManager::readAs5600Sw() {
    swWire.beginTransmission(AS5600_ADDR);
    swWire.write(AS5600_RAW_ANGLE_REG);
    if (swWire.endTransmission(false) != 0) return lastCupAngle;
    swWire.requestFrom(AS5600_ADDR, (uint8_t)2);
    if (swWire.available() < 2) return lastCupAngle;
    uint16_t high = swWire.read();
    uint16_t low = swWire.read();
    return ((high & 0x0F) << 8) | low;
}

static void stepVirtualSensors100Hz(BoatState& s, float dt) {
    if (!s_simInitialized) {
        s_simLat = (s.waypoints[0].valid && s.waypoints[0].lat != 0.0) ? s.waypoints[0].lat : 59.286644;
        s_simLon = (s.waypoints[0].valid && s.waypoints[0].lon != 0.0) ? s.waypoints[0].lon : 18.928414;
        s_simHdgDeg = 0.0f;
        s_simStwKts = 2.2f;
        s_simInitialized = true;
    }

    s_simTimeSec += dt;
    float liveTwd = wrap360(s.simTwdDeg + std::sin(s_simTimeSec * 0.18f) * 5.0f);
    float liveTws = std::max(1.0f, s.simTwsKts + std::sin(s_simTimeSec * 0.27f) * 0.8f);

    // Rudder output from SailingEngine / RC transmitter sticks (1000..2000 us)
    float rudNorm = ((float)s.rudderOutUs - 1500.0f) / 500.0f;
    float rudderRateDegPerSec = rudNorm * 26.0f;
    float weatherHelmRate = -s.steadyHeelDeg * s.simWeatherHelm * 4.0f;
    s_simHdgDeg = wrap360(s_simHdgDeg + (rudderRateDegPerSec + weatherHelmRate) * dt);

    // Apparent Wind Vector from True Wind & Virtual Boat Velocity
    float twaSigned = wrap180(liveTwd - s_simHdgDeg);
    float twaRad = twaSigned * DEG_TO_RAD;
    float wx = liveTws * std::cos(twaRad) + s_simStwKts;
    float wy = liveTws * std::sin(twaRad);
    float awsKts = std::hypot(wx, wy);
    float awdDeg = wrap360(std::atan2(wy, wx) * RAD_TO_DEG);

    // Lookup Polar Speed & Optimal Sheet (or synthetic fallback if polar is empty)
    int binIdx = std::max(1, std::min(10, (int)std::lround(awsKts * KNOTS_TO_MPS)));
    int angIdx = ((int)std::lround(awdDeg / 5.0f)) % 72;
    float polarSpd = s.polar[angIdx][binIdx].maxSpeedKts;
    uint16_t optSheet = s.polar[angIdx][binIdx].optSheetUs;

    if (polarSpd <= 0.1f) {
        float absAwa = std::fabs(wrap180(awdDeg));
        float shape = (absAwa < 22.0f) ? 0.15f : std::sin(std::min(155.0f, absAwa) * DEG_TO_RAD);
        polarSpd = std::max(0.4f, liveTws * 0.34f * shape);
        optSheet = (uint16_t)constrain((int)(1050 + (absAwa / 170.0f) * 900.0f), 1000, 2000);
    }

    float trimErrNorm = std::min(1.0f, std::fabs((float)s.sheetOutUs - (float)optSheet) / 500.0f);
    float trimEfficiency = 1.0f - 0.55f * trimErrNorm;
    float targetStw = polarSpd * trimEfficiency;
    s_simStwKts += (targetStw - s_simStwKts) * (1.0f - std::exp(-dt * 1.2f));

    // Aerodynamic Heel & Wave Roll
    float sideWindComp = std::sin(std::fabs(twaRad));
    float aeroHeel = (twaSigned >= 0.0f ? 1.0f : -1.0f) * (s_simStwKts * s.simHeelRate * sideWindComp);
    float waveRoll = std::sin(s_simTimeSec * 2.4f) * 0.6f;
    s.steadyHeelDeg = aeroHeel + waveRoll;
    s.rollDeg = s.steadyHeelDeg;
    s.waveRmsDeg = 0.3f + std::fabs(std::sin(s_simTimeSec * 0.9f)) * 0.35f;

    // Hydrodynamic Leeway (leeward slip away from wind)
    float effStw = std::max(0.65f, s_simStwKts);
    float rawLeeway = -s.simLeewayK * (aeroHeel / (effStw * effStw));
    float leewayDeg = std::max(-25.0f, std::min(25.0f, rawLeeway));
    s.estimatedLeewayDeg = leewayDeg;

    // Combine Water Track Velocity + Sea Drift Vector -> True GPS SOG & COG
    float waterTrackRad = wrap360(s_simHdgDeg + leewayDeg) * DEG_TO_RAD;
    float driftRad = s.simDriftHdgDeg * DEG_TO_RAD;
    float vGndN = s_simStwKts * std::cos(waterTrackRad) + s.simDriftSpdKts * std::cos(driftRad);
    float vGndE = s_simStwKts * std::sin(waterTrackRad) + s.simDriftSpdKts * std::sin(driftRad);

    float sogKts = std::hypot(vGndN, vGndE);
    float cogDeg = wrap360(std::atan2(vGndE, vGndN) * RAD_TO_DEG);

    float mps = sogKts * KNOTS_TO_MPS;
    float cRad = cogDeg * DEG_TO_RAD;
    s_simLat += (std::cos(cRad) * mps * dt) / 111320.0;
    s_simLon += (std::sin(cRad) * mps * dt) / (111320.0 * std::cos(s_simLat * DEG_TO_RAD));

    s.apparentWindDirDeg = awdDeg;
    s.apparentWindSpdKts = awsKts;
    s.boatSpeedStwKts = s_simStwKts;
    s.boatHeadingDeg = s_simHdgDeg;
    s.gpsValid = true;
    s.gpsLat = s_simLat;
    s.gpsLon = s_simLon;
    s.gpsSogKts = sogKts;
    s.gpsCourseDeg = cogDeg;
}

void SensorManager::update() {
    constexpr float dt = 0.01f; // 100 Hz

    bool simActive = false;
    if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(5)) == pdTRUE) {
        simActive = g_boatState.simEnabled;
        if (simActive) {
            stepVirtualSensors100Hz(g_boatState, dt);
        } else {
            s_simInitialized = false;
        }
        xSemaphoreGive(g_stateMutex);
    }

    if (simActive) return;

    // ================= REAL HARDWARE SENSORS =================
    int16_t ax, ay, az, gx, gy, gz;
    mpu.getMotion6(&ax, &ay, &az, &gx, &gy, &gz);

    float accelRoll = atan2f((float)ay, (float)az) * RAD_TO_DEG;
    float gyroRateX = (float)gx / 131.0f;

    compRollDeg = 0.98f * (compRollDeg + gyroRateX * dt) + 0.02f * accelRoll;
    steadyHeelDeg = (1.0f - 0.004f) * steadyHeelDeg + 0.004f * compRollDeg;

    float waveDeviation = compRollDeg - steadyHeelDeg;
    waveSqBuffer[waveBufIdx] = waveDeviation * waveDeviation;
    waveBufIdx = (waveBufIdx + 1) % 100;

    float sumSq = 0.0f;
    for (int i = 0; i < 100; i++) sumSq += waveSqBuffer[i];
    float waveRms = sqrtf(sumSq / 100.0f);

    uint16_t vaneRaw = readAs5600Hw();
    float awd = (vaneRaw * 360.0f) / 4096.0f;

    static uint8_t windDivider = 0;
    static float awsMps = 0.0f;
    if (++windDivider >= 10) {
        windDivider = 0;
        uint32_t now = micros();
        uint16_t cupRaw = readAs5600Sw();
        int32_t deltaTicks = (int32_t)cupRaw - (int32_t)lastCupAngle;
        if (deltaTicks < -2048) deltaTicks += 4096;
        else if (deltaTicks > 2048) deltaTicks -= 4096;

        float elapsedSec = (now - lastWindMicros) * 1e-6f;
        if (elapsedSec > 0.0f) {
            float revPerSec = fabsf((float)deltaTicks / 4096.0f) / elapsedSec;
            float tipSpeedMps = revPerSec * 2.0f * PI * CUP_RADIUS_M;
            awsMps = tipSpeedMps * CUP_FACTOR;
        }
        lastCupAngle = cupRaw;
        lastWindMicros = now;
    }

    static uint8_t stwDivider = 0;
    static float stwKts = 0.0f;
    if (++stwDivider >= 25) {
        stwDivider = 0;
        noInterrupts();
        uint32_t pulses = hallPulseCount;
        hallPulseCount = 0;
        interrupts();

        float distM = pulses * METERS_PER_PULSE;
        float speedMps = distM / 0.25f;
        stwKts = speedMps * MPS_TO_KNOTS;
    }

    if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(5)) == pdTRUE) {
        g_boatState.rollDeg = compRollDeg;
        g_boatState.steadyHeelDeg = steadyHeelDeg;
        g_boatState.waveRmsDeg = waveRms;
        g_boatState.apparentWindDirDeg = awd;
        g_boatState.apparentWindSpdKts = awsMps * MPS_TO_KNOTS;
        g_boatState.boatSpeedStwKts = stwKts;
        xSemaphoreGive(g_stateMutex);
    }
}
