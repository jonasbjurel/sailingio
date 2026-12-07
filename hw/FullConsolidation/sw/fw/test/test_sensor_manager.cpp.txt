#include <unity.h>
#include "Arduino.h"
#include "Wire.h"
#include "SoftWire.h"
#include "MPU6050.h"
#include "core/BoatState.h"
#include "drivers/SensorManager.h"

// Include implementations directly for native test compilation
#include "../test/mocks/MockNvs.cpp"
#include "../src/drivers/SensorManager.cpp"

void setUp() {
    setMockTimeUs(100000); // Start at 100 ms
    _mockAx = 0; _mockAy = 0; _mockAz = 16384;
    _mockGx = 0; _mockGy = 0; _mockGz = 0;
    _mockHwAs5600Raw = 0;
    _mockSwAs5600Raw = 0;

    // Reset static filter states inside SensorManager.cpp
    compRollDeg = 0.0f;
    steadyHeelDeg = 0.0f;
    memset(waveSqBuffer, 0, sizeof(waveSqBuffer));
    waveBufIdx = 0;
    hallPulseCount = 0;
    lastPulseMicros = 0;

    StateManager::init();
    StateManager::update([](BoatState& s) {
        s = BoatState{};
    });
    SensorManager::init();
}

void tearDown() {}

// --- Test 1: Bottom AS5600 Wind Vane Angle Conversion ---
void test_wind_vane_angle_conversion() {
    // 0 ticks -> 0.0 deg
    _mockHwAs5600Raw = 0;
    SensorManager::update100Hz();
    TEST_ASSERT_FLOAT_WITHIN(0.05f, 0.0f, StateManager::getSnapshot().awdDeg);

    // 1024 ticks (quarter turn) -> 90.0 deg
    _mockHwAs5600Raw = 1024;
    SensorManager::update100Hz();
    TEST_ASSERT_FLOAT_WITHIN(0.05f, 90.0f, StateManager::getSnapshot().awdDeg);

    // 3072 ticks (three-quarter turn) -> 270.0 deg
    _mockHwAs5600Raw = 3072;
    SensorManager::update100Hz();
    TEST_ASSERT_FLOAT_WITHIN(0.05f, 270.0f, StateManager::getSnapshot().awdDeg);
}

// --- Test 2: Top AS5600 3-Cup Anemometer & 4096 Rollover ---
void test_anemometer_wind_speed_and_rollover() {
    // Start at 4000 ticks, advance 200 ticks across 4096 boundary to 104 ticks in 0.10 s
    // 200 / 4096 rev in 0.1 s = 0.48828125 rev/s
    // Tip speed = 0.48828125 * 2 * PI * 0.0424 m = 0.13008 m/s
    // AWS = 0.13008 * 2.80 (cup factor) = 0.3642 m/s (0.708 kts)
    lastCupAngle = 4000;
    lastWindMicros = micros();
    _mockSwAs5600Raw = 104;

    // Run 10 ticks at 100 Hz (100 ms total) to trigger anemometer calculation
    for (int i = 0; i < 10; i++) {
        advanceMockTimeUs(10000);
        SensorManager::update100Hz();
    }

    BoatState snap = StateManager::getSnapshot();
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 0.364f, snap.awsMps);
    TEST_ASSERT_FLOAT_WITHIN(0.02f, 0.708f, snap.awsKts);
}

// --- Test 3: Paddlewheel STW Conversion & 2ms Debounce ---
void test_paddlewheel_stw_and_debounce() {
    // Trigger 10 valid pulses spaced 10 ms apart (> 2 ms debounce)
    // Plus 1 noise bounce 500 us after a pulse (must be ignored by debounce)
    for (int p = 0; p < 10; p++) {
        advanceMockTimeUs(10000);
        triggerMockHallPulse();
        if (p == 0) {
            advanceMockTimeUs(500); // Noise bounce 0.5 ms later
            triggerMockHallPulse();
        }
    }

    // Advance remaining time to reach 25 ticks (250 ms STW window)
    // 10 pulses * 0.03015 m/pulse = 0.3015 m in 0.25 s = 1.206 m/s = 2.344 kts
    for (int i = 0; i < 25; i++) {
        advanceMockTimeUs(10000);
        SensorManager::update100Hz();
    }

    BoatState snap = StateManager::getSnapshot();
    TEST_ASSERT_FLOAT_WITHIN(0.02f, 2.344f, snap.stwKts);
}

// --- Test 4: IMU Complementary Filter & Steady Heel Convergence ---
void test_imu_steady_heel_convergence() {
    // Simulate constant 30 deg starboard heel on accelerometer (ay = sin(30), az = cos(30))
    _mockAy = (int16_t)(16384.0f * sinf(30.0f * DEG_TO_RAD));
    _mockAz = (int16_t)(16384.0f * cosf(30.0f * DEG_TO_RAD));
    _mockGx = 0;

    // Run for 10 seconds (1000 samples at 100 Hz)
    // Complementary filter converges in <1s; steady heel (alpha=0.004, tau=2.5s) reaches >98%
    for (int i = 0; i < 1000; i++) {
        advanceMockTimeUs(10000);
        SensorManager::update100Hz();
    }

    BoatState snap = StateManager::getSnapshot();
    TEST_ASSERT_FLOAT_WITHIN(0.8f, 30.0f, snap.heelAngleDeg);
    TEST_ASSERT_FLOAT_WITHIN(0.5f, 0.0f, snap.waveRmsDeg); // Calm water -> near-zero wave RMS
}

// --- Test 5: 1-Second Rolling RMS Wave Rocking ---
void test_imu_wave_rocking_rms() {
    // Boat upright on average (0 deg steady heel), oscillating +-10 deg via gyro at 1 Hz
    // For a sine wave of amplitude A = 10 deg, theoretical RMS = A / sqrt(2) = 7.071 deg
    for (int i = 0; i < 200; i++) { // 2 full cycles (2.0 seconds)
        float t = i * 0.01f;
        float angleDeg = 10.0f * sinf(2.0f * PI * 1.0f * t);
        float rateDegPerSec = 10.0f * 2.0f * PI * 1.0f * cosf(2.0f * PI * 1.0f * t);

        _mockAy = (int16_t)(16384.0f * sinf(angleDeg * DEG_TO_RAD));
        _mockAz = (int16_t)(16384.0f * cosf(angleDeg * DEG_TO_RAD));
        _mockGx = (int16_t)(rateDegPerSec * 131.0f);

        advanceMockTimeUs(10000);
        SensorManager::update100Hz();
    }

    BoatState snap = StateManager::getSnapshot();
    TEST_ASSERT_FLOAT_WITHIN(0.5f, 0.0f, snap.heelAngleDeg);
    TEST_ASSERT_FLOAT_WITHIN(0.3f, 7.07f, snap.waveRmsDeg);
}

int main(int argc, char** argv) {
    UNITY_BEGIN();
    RUN_TEST(test_wind_vane_angle_conversion);
    RUN_TEST(test_anemometer_wind_speed_and_rollover);
    RUN_TEST(test_paddlewheel_stw_and_debounce);
    RUN_TEST(test_imu_steady_heel_convergence);
    RUN_TEST(test_imu_wave_rocking_rms);
    return UNITY_END();
}
