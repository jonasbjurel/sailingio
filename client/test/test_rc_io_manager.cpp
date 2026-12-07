#include <unity.h>
#include <vector>
#include "Arduino.h"
#include "core/BoatState.h"
#include "drivers/RcIoManager.h"
#include "drivers/RcIoManager.cpp"

static StateManager stateMgr;
static RcIoManager rcIo;

static uint8_t helperCalcCrc(const uint8_t* pkt, size_t len) {
    uint16_t sum = 0;
    for (size_t i = 0; i < len; ++i) {
        sum += pkt[i];
        sum += sum >> 8;
        sum &= 0x00FF;
    }
    return static_cast<uint8_t>(0xFF - sum);
}

static void injectSportPacket(uint8_t physId, uint16_t appId, uint32_t value) {
    uint8_t pkt[8];
    pkt[0] = 0x10;
    pkt[1] = static_cast<uint8_t>(appId & 0xFF);
    pkt[2] = static_cast<uint8_t>((appId >> 8) & 0xFF);
    pkt[3] = static_cast<uint8_t>(value & 0xFF);
    pkt[4] = static_cast<uint8_t>((value >> 8) & 0xFF);
    pkt[5] = static_cast<uint8_t>((value >> 16) & 0xFF);
    pkt[6] = static_cast<uint8_t>((value >> 24) & 0xFF);
    pkt[7] = helperCalcCrc(pkt, 7);

    Serial1.injectRx(0x7E);
    Serial1.injectRx(physId);
    for (int i = 0; i < 8; ++i) {
        if (pkt[i] == 0x7E || pkt[i] == 0x7D) {
            Serial1.injectRx(0x7D);
            Serial1.injectRx(pkt[i] ^ 0x20);
        } else {
            Serial1.injectRx(pkt[i]);
        }
    }
}

void setUp() {
    mockResetTime();
    Serial0.clear();
    Serial1.clear();
    stateMgr = StateManager();
    rcIo.begin(stateMgr);
}

void tearDown() {}

// 1. FrSky S.Bus 25-Byte Frame Unpacking & Failsafe Flag Extraction
void test_sbus_frame_unpacking() {
    uint8_t frame[25] = {0};
    frame[0] = 0x0F;
    uint16_t ch0 = 172;
    uint16_t ch1 = 1811;
    frame[1] = ch0 & 0xFF;
    frame[2] = ((ch0 >> 8) & 0x07) | ((ch1 & 0x1F) << 3);
    frame[3] = (ch1 >> 5) & 0x3F;
    frame[23] = 0x00;
    frame[24] = 0x00;

    for (int i = 0; i < 25; ++i) {
        Serial0.injectRx(frame[i]);
    }
    rcIo.update(stateMgr);

    BoatState snap = stateMgr.getSnapshot();
    TEST_ASSERT_FALSE(snap.sbusFailsafe);
    TEST_ASSERT_EQUAL_UINT16(1000, snap.sbusChannels[0]);
    TEST_ASSERT_EQUAL_UINT16(2000, snap.sbusChannels[1]);

    frame[23] = (1 << 3);
    for (int i = 0; i < 25; ++i) {
        Serial0.injectRx(frame[i]);
    }
    rcIo.update(stateMgr);
    snap = stateMgr.getSnapshot();
    TEST_ASSERT_TRUE(snap.sbusFailsafe);
}

// 2. FrSky S.Port Passive GPS Sniffer (Lat/Lon, Alt, Speed, Course)
void test_sport_gps_sniffer() {
    injectSportPacket(0x04, 0x0800, 36000000UL);
    injectSportPacket(0x04, 0x0800, 0xC0000000UL | 11100000UL);
    injectSportPacket(0x04, 0x0820, 1250);
    injectSportPacket(0x04, 0x0830, 5250);
    injectSportPacket(0x04, 0x0840, 18550);

    rcIo.update(stateMgr);
    BoatState snap = stateMgr.getSnapshot();

    TEST_ASSERT_TRUE(snap.gpsValid);
    TEST_ASSERT_FLOAT_WITHIN(0.0001f, 60.0f, static_cast<float>(snap.gpsLat));
    TEST_ASSERT_FLOAT_WITHIN(0.0001f, -18.5f, static_cast<float>(snap.gpsLon));
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 12.50f, snap.gpsAltM);
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 5.250f, snap.gpsSogKts);
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 185.50f, snap.gpsCourseDeg);
}

// 3. S.Port 0x7D Byte-Unstuffing Verification
void test_sport_byte_unstuffing() {
    injectSportPacket(0x04, 0x0820, 0x0000007E);
    rcIo.update(stateMgr);

    BoatState snap = stateMgr.getSnapshot();
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 1.26f, snap.gpsAltM);
}

// 4. S.Port Physical ID 0x1B 12-Slot Round-Robin Telemetry Transmitter + CRC
void test_sport_12_slot_round_robin_telemetry() {
    stateMgr.update([](BoatState& s) {
        s.steadyHeelDeg = 12.0f;
        s.waveRmsDeg = 4.0f;
        s.awdDeg = 45.50f;
        s.awsKts = 11.2f;
        s.stwKts = 4.35f;
        s.mode = SailMode::HEADING;
        s.vmgToWpKts = 3.80f;
        s.distToLaylineM = 25.00f;
        s.polarTrackingLoss = 0;
        s.twsKts = 8.4f;
        s.twdDeg = 215.75f;
        s.courseToWpDeg = 142.30f;
        s.etaToWpSec = 420;
    });

    const uint16_t expectedAppIds[12] = {
        0x0400, 0x0410, 0x0840, 0x0A00, 0x0500, 0x0600,
        0x0100, 0x0210, 0x0A10, 0x0850, 0x0860, 0x0610
    };
    const uint32_t expectedVals[12] = {
        12, 4, 4550, 112, 435, 380,
        2500, 0, 84, 21575, 14230, 420
    };

    for (int slot = 0; slot < 12; ++slot) {
        Serial1.clear();
        Serial1.injectRx(0x7E);
        Serial1.injectRx(0x1B);
        rcIo.update(stateMgr);

        std::vector<uint8_t> raw;
        bool stuff = false;
        while (Serial1.txAvailable() > 0) {
            uint8_t b = Serial1.readTx();
            if (b == 0x7D) {
                stuff = true;
                continue;
            }
            if (stuff) {
                b ^= 0x20;
                stuff = false;
            }
            raw.push_back(b);
        }

        TEST_ASSERT_EQUAL_UINT32(8, raw.size());
        TEST_ASSERT_EQUAL_HEX8(0x10, raw[0]);

        uint16_t appId = static_cast<uint16_t>(raw[1]) | (static_cast<uint16_t>(raw[2]) << 8);
        uint32_t val = static_cast<uint32_t>(raw[3]) |
                       (static_cast<uint32_t>(raw[4]) << 8) |
                       (static_cast<uint32_t>(raw[5]) << 16) |
                       (static_cast<uint32_t>(raw[6]) << 24);
        uint8_t crc = raw[7];

        TEST_ASSERT_EQUAL_HEX16(expectedAppIds[slot], appId);
        TEST_ASSERT_EQUAL_UINT32(expectedVals[slot], val);
        TEST_ASSERT_EQUAL_HEX8(helperCalcCrc(raw.data(), 7), crc);
    }
}

// 5. Servo PWM Input Capture & 16-Bit LEDC Duty-Cycle Generation
void test_servo_pwm_capture_and_ledc() {
    mockSetDigitalPin(10, HIGH);
    mockTriggerPinInterrupt(10);
    mockAdvanceMicros(1600);
    mockSetDigitalPin(10, LOW);
    mockTriggerPinInterrupt(10);

    mockSetDigitalPin(11, HIGH);
    mockTriggerPinInterrupt(11);
    mockAdvanceMicros(1250);
    mockSetDigitalPin(11, LOW);
    mockTriggerPinInterrupt(11);

    stateMgr.update([](BoatState& s) {
        s.outRudderUs = 1750;
        s.outSheetUs = 1100;
    });

    rcIo.update(stateMgr);
    BoatState snap = stateMgr.getSnapshot();

    TEST_ASSERT_EQUAL_UINT16(1600, snap.rxRudderUs);
    TEST_ASSERT_EQUAL_UINT16(1250, snap.rxSheetUs);

    uint32_t expectedRudDuty = (1750UL * 65535UL) / 20000UL;
    uint32_t expectedShtDuty = (1100UL * 65535UL) / 20000UL;
    TEST_ASSERT_EQUAL_UINT32(expectedRudDuty, mockGetLedcDuty(18));
    TEST_ASSERT_EQUAL_UINT32(expectedShtDuty, mockGetLedcDuty(19));
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_sbus_frame_unpacking);
    RUN_TEST(test_sport_gps_sniffer);
    RUN_TEST(test_sport_byte_unstuffing);
    RUN_TEST(test_sport_12_slot_round_robin_telemetry);
    RUN_TEST(test_servo_pwm_capture_and_ledc);
    return UNITY_END();
}
