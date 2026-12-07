#include <unity.h>
#include "Arduino.h"
#include "core/BoatState.h"
#include "core/NvsManager.h"
#include "logic/PidController.h"
#include "logic/SailingEngine.h"
#include "drivers/RcIoManager.h"
#include "driver/uart.h"
#include <cstring>
#include <cmath>

BoatState g_boatState;
SemaphoreHandle_t g_stateMutex = nullptr;

// Helper to pack 16 S.Bus channels into a 25-byte FrSky frame
static void buildSbusFrame(uint8_t out[25], const uint16_t ch[16], uint8_t flags = 0x00) {
    memset(out, 0, 25);
    out[0] = 0x0F;
    out[1]  = (uint8_t)(ch[0] & 0xFF);
    out[2]  = (uint8_t)(((ch[0] >> 8) & 0x07) | ((ch[1] << 3) & 0xF8));
    out[3]  = (uint8_t)(((ch[1] >> 5) & 0x3F) | ((ch[2] << 6) & 0xC0));
    out[4]  = (uint8_t)((ch[2] >> 2) & 0xFF);
    out[5]  = (uint8_t)(((ch[2] >> 10) & 0x01) | ((ch[3] << 1) & 0xFE));
    out[6]  = (uint8_t)(((ch[3] >> 7) & 0x0F) | ((ch[4] << 4) & 0xF0));
    out[7]  = (uint8_t)(((ch[4] >> 4) & 0x7F) | ((ch[5] << 7) & 0x80));
    out[8]  = (uint8_t)((ch[5] >> 1) & 0xFF);
    out[9]  = (uint8_t)(((ch[5] >> 9) & 0x03) | ((ch[6] << 2) & 0xFC));
    out[10] = (uint8_t)(((ch[6] >> 6) & 0x1F) | ((ch[7] << 5) & 0xE0));
    out[11] = (uint8_t)((ch[7] >> 3) & 0xFF);
    out[12] = (uint8_t)(ch[8] & 0xFF);
    out[13] = (uint8_t)(((ch[8] >> 8) & 0x07) | ((ch[9] << 3) & 0xF8));
    out[14] = (uint8_t)(((ch[9] >> 5) & 0x3F) | ((ch[10] << 6) & 0xC0));
    out[15] = (uint8_t)((ch[10] >> 2) & 0xFF);
    out[16] = (uint8_t)(((ch[10] >> 10) & 0x01) | ((ch[11] << 1) & 0xFE));
    out[17] = (uint8_t)(((ch[11] >> 7) & 0x0F) | ((ch[12] << 4) & 0xF0));
    out[18] = (uint8_t)(((ch[12] >> 4) & 0x7F) | ((ch[13] << 7) & 0x80));
    out[19] = (uint8_t)((ch[13] >> 1) & 0xFF);
    out[20] = (uint8_t)(((ch[13] >> 9) & 0x03) | ((ch[14] << 2) & 0xFC));
    out[21] = (uint8_t)(((ch[14] >> 6) & 0x1F) | ((ch[15] << 5) & 0xE0));
    out[22] = (uint8_t)((ch[15] >> 3) & 0xFF);
    out[23] = flags;
    out[24] = 0x00;
}

void setUp() {
    g_stateMutex = xSemaphoreCreateMutex();
    BoatState fresh;
    g_boatState = fresh;
    g_mockMillis = 1000;
    SailingEngine::begin();
}

void tearDown() {}

// 1. PID Wrap-around & Proportional Steering
void test_pid_wrap_around() {
    PidController pid;
    float out = pid.compute(-10.0f, 0.02f, 2.0f, 0.0f, 0.0f);
    TEST_ASSERT_FLOAT_WITHIN(0.01f, -20.0f, out);
}

// 2. Manual Mode Direct Passthrough
void test_manual_passthrough() {
    g_boatState.mode = SailMode::MANUAL;
    g_boatState.rudderInUs = 1320;
    g_boatState.sheetInUs = 1780;
    SailingEngine::update();
    TEST_ASSERT_EQUAL_UINT16(1320, g_boatState.rudderOutUs);
    TEST_ASSERT_EQUAL_UINT16(1780, g_boatState.sheetOutUs);
}

// 3. Heading Hold Lock & Slew
void test_heading_hold_lock() {
    g_boatState.mode = SailMode::HEADING;
    g_boatState.gpsCourseDeg = 120.0f;
    g_boatState.rudderInUs = 1500;
    SailingEngine::update();
    TEST_ASSERT_FLOAT_WITHIN(0.1f, 120.0f, g_boatState.targetHeadingDeg);
}

// 4. True Wind Vector Subtraction (TWS / TWD)
void test_true_wind_vector_subtraction() {
    g_boatState.gpsCourseDeg = 0.0f;        // Heading North
    g_boatState.gpsSogKts = 4.0f;           // Moving North at 4 kts
    g_boatState.apparentWindDirDeg = 0.0f;  // Apparent wind dead ahead
    g_boatState.apparentWindSpdKts = 10.0f; // 10 kts apparent
    SailingEngine::update();
    TEST_ASSERT_FLOAT_WITHIN(0.15f, 6.0f, g_boatState.trueWindSpdKts);
    TEST_ASSERT_FLOAT_WITHIN(1.0f, 0.0f, g_boatState.trueWindDirDeg);
}

// 5. Course to Waypoint & ETA Calculation
void test_ctw_and_eta() {
    g_boatState.gpsValid = true;
    g_boatState.gpsLat = 59.000000;
    g_boatState.gpsLon = 18.000000;
    g_boatState.gpsCourseDeg = 0.0f;
    g_boatState.gpsSogKts = 1.943844f; // 1.0 m/s
    g_boatState.waypoints[0] = { 59.001000, 18.000000, true }; // ~111.2 m North
    g_boatState.activeWaypointIdx = 0;

    SailingEngine::update();
    TEST_ASSERT_FLOAT_WITHIN(1.0f, 0.0f, g_boatState.courseToWpDeg);
    TEST_ASSERT_UINT32_WITHIN(3, 111, g_boatState.etaSeconds);
}

// 6. Polar Unmapped Alert & Callout
void test_polar_unmapped_callout() {
    g_boatState.mode = SailMode::AUTO;
    g_boatState.trainingActive = false;
    g_boatState.apparentWindDirDeg = 45.0f;
    g_boatState.apparentWindSpdKts = 8.0f;

    SailingEngine::update();
    TEST_ASSERT_TRUE(g_boatState.polarUnmappedAlert);
    TEST_ASSERT_EQUAL_STRING("Polar unmapped", g_boatState.pendingCallout);
}

// 7. Autonomous Tack Callout on Upwind Layline Switch
void test_callout_tack_on_layline_switch() {
    g_boatState.mode = SailMode::AUTO;
    g_boatState.trainingActive = false;
    g_boatState.gpsValid = true;
    g_boatState.gpsLat = 59.000000;
    g_boatState.gpsLon = 18.000000;
    g_boatState.gpsCourseDeg = 315.0f;
    g_boatState.apparentWindDirDeg = 315.0f; // Currently on port tack (-45 AWA)
    g_boatState.apparentWindSpdKts = 7.775f; // ~4.0 m/s -> bin 4

    // Waypoint is NE (045 deg), True Wind is North (000 deg) -> Starboard tack (heading 045, AWA +45 -> idx 9) wins
    g_boatState.waypoints[0] = { 59.001000, 18.001500, true };
    g_boatState.activeWaypointIdx = 0;

    // Populate Starboard close-hauled cell (+45 deg -> idx 9, bin 4) and Port cell (-45 deg -> idx 63, bin 4)
    g_boatState.polar[9][4]  = { 3.5f, 1350 };
    g_boatState.polar[63][4] = { 3.5f, 1350 };

    SailingEngine::update();
    TEST_ASSERT_FALSE(g_boatState.polarUnmappedAlert);
    TEST_ASSERT_EQUAL_STRING("Tack", g_boatState.pendingCallout);
}

// 8. Obstacle Avoidance Release Downwind Triggers "Gybe" Callout
void test_callout_gybe_on_obstacle_recovery() {
    g_boatState.mode = SailMode::AUTO;
    g_boatState.trainingActive = false;
    g_boatState.apparentWindDirDeg = 140.0f; // Starboard broad reach / run (> 90 deg)
    g_boatState.apparentWindSpdKts = 7.775f; // bin 4
    g_boatState.polar[28][4] = { 3.2f, 1800 }; // +140 deg
    g_boatState.polar[44][4] = { 3.2f, 1800 }; // -140 deg

    // Step 1: Deflect rudder > 50 us to engage manual obstacle avoidance
    g_boatState.rudderInUs = 1650;
    SailingEngine::update();

    // Step 2: Release rudder without crossing the wind -> automatic gybe
    g_boatState.rudderInUs = 1500;
    g_mockMillis += 20;
    SailingEngine::update();

    TEST_ASSERT_EQUAL_STRING("Gybe", g_boatState.pendingCallout);
}

// 9. Dynamic S.Bus Channel Mapping (Custom Channels 10, 11, 12, 13)
void test_dynamic_sbus_channel_mapping() {
    g_boatState.chMode  = 10; // index 9
    g_boatState.chWpSel = 11; // index 10
    g_boatState.chWpRec = 12; // index 11
    g_boatState.chTrain = 13; // index 12

    g_boatState.gpsValid = true;
    g_boatState.gpsLat = 59.241500;
    g_boatState.gpsLon = 18.304800;

    uint16_t ch[16];
    for (int i = 0; i < 16; i++) ch[i] = 1000;

    ch[9]  = 1700; // CH10 High -> AUTO
    ch[10] = 1700; // CH11 High -> Waypoint 3 (index 2)
    ch[11] = 1800; // CH12 High -> Momentary Record Waypoint
    ch[12] = 1700; // CH13 High -> Polar Training ON

    uint8_t frame[25];
    buildSbusFrame(frame, ch, 0x00);

    // Inject frame into mock UART0 RX queue and run RcIoManager::update()
    uart_mock_push_rx(UART_NUM_0, frame, 25);
    RcIoManager::update();

    TEST_ASSERT_EQUAL(SailMode::AUTO, g_boatState.mode);
    TEST_ASSERT_EQUAL_UINT8(2, g_boatState.activeWaypointIdx);
    TEST_ASSERT_TRUE(g_boatState.trainingActive);
    TEST_ASSERT_TRUE(g_boatState.waypoints[2].valid);
    TEST_ASSERT_FLOAT_WITHIN(0.0001f, 59.241500f, (float)g_boatState.waypoints[2].lat);
    TEST_ASSERT_EQUAL_STRING("Waypoint saved", g_boatState.pendingCallout);
}

int main(int argc, char** argv) {
    UNITY_BEGIN();
    RUN_TEST(test_pid_wrap_around);
    RUN_TEST(test_manual_passthrough);
    RUN_TEST(test_heading_hold_lock);
    RUN_TEST(test_true_wind_vector_subtraction);
    RUN_TEST(test_ctw_and_eta);
    RUN_TEST(test_polar_unmapped_callout);
    RUN_TEST(test_callout_tack_on_layline_switch);
    RUN_TEST(test_callout_gybe_on_obstacle_recovery);
    RUN_TEST(test_dynamic_sbus_channel_mapping);
    return UNITY_END();
}
