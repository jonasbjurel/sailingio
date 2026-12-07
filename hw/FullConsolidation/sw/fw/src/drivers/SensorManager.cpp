#include "SensorManager.h"
#include "../core/BoatState.h"
#include <Wire.h>
#include <SoftWire.h>
#include <MPU6050.h>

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
constexpr float CUP_RADIUS_M = 0.0424f; // 42.4 mm
constexpr float CUP_FACTOR = 2.80f;

static MPU6050 mpu(0x68);
static SoftWire swWire(PIN_SW_SDA, PIN_SW_SCL);
static uint8_t swTxBuf[16];
static uint8_t swRxBuf[16];

// Hall sensor interrupt counters
static volatile uint32_t hallPulseCount = 0;
static volatile uint32_t lastPulseMicros = 0;

// Filter states
static float compRollDeg = 0.0f;
static float steadyHeelDeg = 0.0f;
static float waveSqBuffer[100] = {0.0f};
static uint8_t waveBufIdx = 0;

// Anemometer RPM tracking
static uint16_t lastCupAngle = 0;
static uint32_t lastWindMicros = 0;

void IRAM_ATTR onHallPulse() {
    uint32_t now = micros();
    if (now - lastPulseMicros > 2000) { // 2 ms debounce
        hallPulseCount++;
        lastPulseMicros = now;
    }
}

void SensorManager::init() {
    // Hardware I2C (100 kHz)
    Wire.begin(PIN_HW_SDA, PIN_HW_SCL, 100000);
    mpu.initialize();

    // Software I2C for Top AS5600
    swWire.setTxBuffer(swTxBuf, sizeof(swTxBuf));
    swWire.setRxBuffer(swRxBuf, sizeof(swRxBuf));
    swWire.setDelay_us(5);
    swWire.begin();

    lastCupAngle = readAs5600Sw();
    lastWindMicros = micros();

    // Boat Speed Hall Sensor
    pinMode(PIN_HALL_STW, INPUT); // External 10k pull-up to 3V3 installed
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

void SensorManager::update100Hz() {
    constexpr float dt = 0.01f; // 100 Hz

    // 1. IMU Heel & 1-second Rolling RMS Wave Rocking
    int16_t ax, ay, az, gx, gy, gz;
    mpu.getMotion6(&ax, &ay, &az, &gx, &gy, &gz);

    float accelRoll = atan2f((float)ay, (float)az) * RAD_TO_DEG;
    float gyroRateX = (float)gx / 131.0f; // +-250 deg/s scale

    // Complementary filter: 98% gyro, 2% accel
    compRollDeg = 0.98f * (compRollDeg + gyroRateX * dt) + 0.02f * accelRoll;

    // Low-pass steady heel filter (alpha = 0.004)
    steadyHeelDeg = (1.0f - 0.004f) * steadyHeelDeg + 0.004f * compRollDeg;

    // Wave rocking AC component & 1-second rolling RMS
    float waveDeviation = compRollDeg - steadyHeelDeg;
    waveSqBuffer[waveBufIdx] = waveDeviation * waveDeviation;
    waveBufIdx = (waveBufIdx + 1) % 100;

    float sumSq = 0.0f;
    for (int i = 0; i < 100; i++) sumSq += waveSqBuffer[i];
    float waveRms = sqrtf(sumSq / 100.0f);

    // 2. Bottom AS5600 Wind Vane (0 - 359.99 deg)
    uint16_t vaneRaw = readAs5600Hw();
    float awd = (vaneRaw * 360.0f) / 4096.0f;

    // 3. Top AS5600 3-Cup Anemometer (computed every 100 ms / 10 Hz for clean delta)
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

    // 4. Speed Through Water (computed every 250 ms / 4 Hz)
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

    // Publish to Shared State
    StateManager::update([&](BoatState& s) {
        s.heelAngleDeg = steadyHeelDeg;
        s.waveRmsDeg = waveRms;
        s.awdDeg = awd;
        s.awsMps = awsMps;
        s.awsKts = awsMps * MPS_TO_KNOTS;
        s.stwKts = stwKts;
    });
}
