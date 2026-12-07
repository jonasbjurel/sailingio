#include "RcIoManager.h"
#include "../core/BoatState.h"
#include "../core/NvsManager.h"
#include <driver/uart.h>
#include <driver/gpio.h>
#include <cmath>
#include <cstdlib>

// ==================== HARDWARE PINOUT ====================
static constexpr int PIN_SBUS_RX   = 2;   // UART0 RX (Hardware Inverted)
static constexpr int PIN_SPORT_TX  = 16;  // UART1 TX via 1k resistor (Hardware Inverted)
static constexpr int PIN_SPORT_RX  = 17;  // UART1 RX direct (Hardware Inverted)
static constexpr int PIN_RUD_IN    = 10;  // Servo PWM Input
static constexpr int PIN_SHT_IN    = 11;  // Servo PWM Input
static constexpr int PIN_RUD_OUT   = 18;  // 50 Hz LEDC Output
static constexpr int PIN_SHT_OUT   = 19;  // 50 Hz LEDC Output

static constexpr int LEDC_CH_RUD   = 0;
static constexpr int LEDC_CH_SHT   = 1;
static constexpr int LEDC_FREQ_HZ  = 50;
static constexpr int LEDC_RES_BITS = 16;  // 20,000 us period -> 65536 ticks

// ==================== PWM CAPTURE ISRs ====================
static volatile uint32_t s_rudRiseUs = 0;
static volatile uint16_t s_rudPulseUs = 1500;
static volatile uint32_t s_shtRiseUs = 0;
static volatile uint16_t s_shtPulseUs = 1500;

static void IRAM_ATTR isrRudderPwm() {
    uint32_t now = micros();
    if (gpio_get_level((gpio_num_t)PIN_RUD_IN)) {
        s_rudRiseUs = now;
    } else if (s_rudRiseUs != 0) {
        uint32_t width = now - s_rudRiseUs;
        if (width >= 800 && width <= 2200) {
            s_rudPulseUs = (uint16_t)width;
        }
    }
}

static void IRAM_ATTR isrSheetPwm() {
    uint32_t now = micros();
    if (gpio_get_level((gpio_num_t)PIN_SHT_IN)) {
        s_shtRiseUs = now;
    } else if (s_shtRiseUs != 0) {
        uint32_t width = now - s_shtRiseUs;
        if (width >= 800 && width <= 2200) {
            s_shtPulseUs = (uint16_t)width;
        }
    }
}

// ==================== FRSKY S.BUS DECODER ====================
static uint8_t s_sbusBuf;
static uint8_t s_sbusIdx = 0;
static uint32_t s_lastSbusByteMs = 0;

static void decodeSbusFrame(const uint8_t* frame, BoatState& state) {
    if (frame != 0x0F || frame != 0x00) return;

    state.sbusChannels  = ((frame | (frame << 8)) & 0x07FF);
    state.sbusChannels  = (((frame >> 3) | (frame << 5)) & 0x07FF);
    state.sbusChannels  = (((frame >> 6) | (frame << 2) | (frame << 10)) & 0x07FF);
    state.sbusChannels  = (((frame >> 1) | (frame << 7)) & 0x07FF);
    state.sbusChannels  = (((frame >> 4) | (frame << 4)) & 0x07FF);
    state.sbusChannels  = (((frame >> 7) | (frame << 1) | (frame << 9)) & 0x07FF);
    state.sbusChannels  = (((frame >> 2) | (frame << 6)) & 0x07FF);
    state.sbusChannels  = (((frame >> 5) | (frame << 3)) & 0x07FF);
    state.sbusChannels  = ((frame | (frame << 8)) & 0x07FF);
    state.sbusChannels  = (((frame >> 3) | (frame << 5)) & 0x07FF);
    state.sbusChannels = (((frame >> 6) | (frame << 2) | (frame << 10)) & 0x07FF);
    state.sbusChannels = (((frame >> 1) | (frame << 7)) & 0x07FF);
    state.sbusChannels = (((frame >> 4) | (frame << 4)) & 0x07FF);
    state.sbusChannels = (((frame >> 7) | (frame << 1) | (frame << 9)) & 0x07FF);
    state.sbusChannels = (((frame >> 2) | (frame << 6)) & 0x07FF);
    state.sbusChannels = (((frame >> 5) | (frame << 3)) & 0x07FF);

    uint8_t flags = frame;
    state.sbusFailsafe = ((flags & 0x08) != 0) || ((flags & 0x04) != 0);
}

static void applyDynamicSwitchMapping(BoatState& state) {
    auto getChRaw = [&](uint8_t chNum) -> uint16_t {
        uint8_t idx = (chNum >= 1 && chNum <= 16) ? (chNum - 1) : 4;
        return state.sbusChannels[idx];
    };

    // 1. 3-Position Mode Switch (Default CH5)
    static uint16_t lastModeRaw = 0;
    uint16_t modeRaw = getChRaw(state.chMode);
    if (!state.sbusFailsafe && modeRaw > 100) {
        if (lastModeRaw != 0 && std::abs((int)modeRaw - (int)lastModeRaw) > 150) {
            state.webModeOverride = false; // Physical switch moved -> reclaim control
        }
        lastModeRaw = modeRaw;
        if (!state.webModeOverride) {
            if (modeRaw < 650) {
                state.mode = SailMode::MANUAL;
            } else if (modeRaw < 1350) {
                state.mode = SailMode::HEADING;
            } else {
                state.mode = SailMode::AUTO;
            }
        }
    }

    // 2. 3-Position Active Waypoint Switch (Default CH6)
    static uint16_t lastWpSelRaw = 0;
    uint16_t wpSelRaw = getChRaw(state.chWpSel);
    if (!state.sbusFailsafe && wpSelRaw > 100) {
        if (lastWpSelRaw == 0 || std::abs((int)wpSelRaw - (int)lastWpSelRaw) > 150) {
            if (wpSelRaw < 650) {
                state.activeWaypointIdx = 0;
            } else if (wpSelRaw < 1350) {
                state.activeWaypointIdx = 1;
            } else {
                state.activeWaypointIdx = 2;
            }
        }
        lastWpSelRaw = wpSelRaw;
    }

    // 3. Momentary Record Waypoint Switch (Default CH7)
    static bool prevRecHigh = false;
    uint16_t wpRecRaw = getChRaw(state.chWpRec);
    bool recHigh = (!state.sbusFailsafe && wpRecRaw > 1500);
    if (recHigh && !prevRecHigh && state.gpsValid) {
        uint8_t idx = state.activeWaypointIdx;
        state.waypoints[idx].lat = state.gpsLat;
        state.waypoints[idx].lon = state.gpsLon;
        state.waypoints[idx].valid = true;
        NvsManager::saveWaypoints(state);
        state.triggerCallout("Waypoint saved");
    }
    prevRecHigh = recHigh;

    // 4. 2-Position Polar Training Switch (Default CH8)
    static uint16_t lastTrainRaw = 0;
    uint16_t trainRaw = getChRaw(state.chTrain);
    if (!state.sbusFailsafe && trainRaw > 100) {
        if (lastTrainRaw != 0 && std::abs((int)trainRaw - (int)lastTrainRaw) > 150) {
            state.webTrainOverride = false;
        }
        lastTrainRaw = trainRaw;
        if (!state.webTrainOverride) {
            state.trainingActive = (trainRaw > 1350);
        }
    }
}

// ==================== FRSKY S.PORT SNIFFER & 12-SLOT TELEMETRY ====================
static constexpr uint8_t SPORT_START_STOP = 0x7E;
static constexpr uint8_t SPORT_BYTESTUFF  = 0x7D;
static constexpr uint8_t SPORT_STUFF_MASK = 0x20;
static constexpr uint8_t SPORT_DATA_FRAME = 0x10;
static constexpr uint8_t SPORT_PHYS_ID_1B = 0x1B; // Sensor ID 28 (0x1B)

static uint8_t s_sportRxBuf;
static uint8_t s_sportRxLen = 0;
static bool s_sportUnstuffNext = false;
static uint8_t s_sportSlot = 0;

static uint8_t calcSportCrc(const uint8_t* data, size_t len) {
    uint16_t crc = 0;
    for (size_t i = 0; i < len; i++) {
        crc += data[i];
        crc += crc >> 8;
        crc &= 0x00FF;
    }
    return (uint8_t)(0xFF - crc);
}

static void sendSportByteStuffed(uint8_t b) {
    if (b == SPORT_START_STOP || b == SPORT_BYTESTUFF) {
        uint8_t esc = { SPORT_BYTESTUFF, (uint8_t)(b ^ SPORT_STUFF_MASK) };
        uart_write_bytes(UART_NUM_1, (const char*)esc, 2);
    } else {
        uart_write_bytes(UART_NUM_1, (const char*)&b, 1);
    }
}

static void sendSportPacket(uint16_t appId, uint32_t value) {
    uint8_t pkt;
    pkt = SPORT_DATA_FRAME;
    pkt = (uint8_t)(appId & 0xFF);
    pkt = (uint8_t)((appId >> 8) & 0xFF);
    pkt = (uint8_t)(value & 0xFF);
    pkt = (uint8_t)((value >> 8) & 0xFF);
    pkt = (uint8_t)((value >> 16) & 0xFF);
    pkt = (uint8_t)((value >> 24) & 0xFF);
    pkt = calcSportCrc(pkt, 7);

    for (int i = 0; i < 8; i++) {
        sendSportByteStuffed(pkt[i]);
    }
}

static void parseSniffedSportFrame(const uint8_t* frame, size_t len, BoatState& state) {
    // Expected unstuffed frame: [PhysID, PrimID(0x10), AppID_L, AppID_H, D0, D1, D2, D3, CRC]
    if (state.simEnabled) return;
    if (len < 9) return;
    if (frame != SPORT_DATA_FRAME) return;
    if (calcSportCrc(&frame, 7) != frame) return;

    uint16_t appId = (uint16_t)frame | ((uint16_t)frame << 8);
    uint32_t rawVal = (uint32_t)frame
                    | ((uint32_t)frame << 8)
                    | ((uint32_t)frame << 16)
                    | ((uint32_t)frame << 24);

    if (appId == 0x0800) {
        // FrSky GPS Lat/Lon: bit 31 = 1 -> Lon, 0 -> Lat; bit 30 = 1 -> South/West
        bool isLon = (rawVal & 0x80000000UL) != 0;
        bool isNeg = (rawVal & 0x40000000UL) != 0;
        uint32_t mag = rawVal & 0x3FFFFFFFUL;
        double deg = (double)mag / 600000.0;
        if (isNeg) deg = -deg;
        if (isLon) {
            state.gpsLon = deg;
        } else {
            state.gpsLat = deg;
        }
        state.gpsValid = (state.gpsLat != 0.0 || state.gpsLon != 0.0);
    } else if (appId == 0x0820) {
        state.gpsAltM = (int32_t)rawVal / 100.0f;
    } else if (appId == 0x0830) {
        // FrSky GPS Speed in 0.001 kts
        state.gpsSogKts = rawVal / 1000.0f;
    } else if (appId == 0x0840) {
        // FrSky GPS Course in 0.01 deg
        state.gpsCourseDeg = (rawVal % 36000) / 100.0f;
    }
}

static void respondSportSlot(BoatState& state) {
    uint16_t appId = 0x0400;
    uint32_t val = 0;

    switch (s_sportSlot) {
        case 0: // 0x0400 (Tmp1): Steady Heel Angle (deg)
            appId = 0x0400;
            val = (uint32_t)((int32_t)std::lround(state.steadyHeelDeg));
            break;
        case 1: // 0x0410 (Tmp2): Wave Rocking RMS (deg)
            appId = 0x0410;
            val = (uint32_t)((int32_t)std::lround(state.waveRmsDeg));
            break;
        case 2: // 0x0840 (Hdg): Apparent Wind Direction (0.01 deg)
            appId = 0x0840;
            val = (uint32_t)std::lround(state.apparentWindDirDeg * 100.0f);
            break;
        case 3: // 0x0A00 (ASpd): Apparent Wind Speed (0.1 kts)
            appId = 0x0A00;
            val = (uint32_t)std::lround(state.apparentWindSpdKts * 10.0f);
            break;
        case 4: // 0x0500 (RPM): Boat Speed STW (kts * 100)
            appId = 0x0500;
            val = (uint32_t)std::lround(state.boatSpeedStwKts * 100.0f);
            break;
        case 5: // 0x0600 (Fuel): Speed to WP / VMG (kts * 100, active in MANUAL & HEADING; 0 in AUTO)
appId = 0x0600;
val = (state.mode == SailMode::AUTO)
? 0
: (uint32_t)std::max(0L, std::lround(state.vmgToWpKts * 100.0f));
break;
case 6: // 0x0100 (Alt): Distance to Layline (0.01 m, cm)
appId = 0x0100;
val = (uint32_t)std::max(0L, std::lround(state.distanceToLaylineM * 100.0f));
break;
case 7: // 0x0210 (VFAS): Polar Tracking Loss (0 = OK, 100 = Unmapped alert)
appId = 0x0210;
val = state.polarUnmappedAlert ? 100 : 0;
break;
case 8: // 0x0A10 (ASpd Virtual 2): True Wind Speed (0.1 kts)
appId = 0x0A10;
val = (uint32_t)std::lround(state.trueWindSpdKts * 10.0f);
break;
case 9: // 0x0850 (Hdg Virtual 2): True Wind Direction (0.01 deg)
appId = 0x0850;
val = (uint32_t)std::lround(state.trueWindDirDeg * 100.0f);
break;
case 10: // 0x0860 (Hdg Virtual 3): Course to Waypoint (0.01 deg)
appId = 0x0860;
val = (uint32_t)std::lround(state.courseToWpDeg * 100.0f);
break;
case 11: // 0x0610 (Fuel Virtual 2): Estimated Time of Arrival (seconds)
appId = 0x0610;
val = state.etaSeconds;
break;
}
sendSportPacket(appId, val);
s_sportSlot = (s_sportSlot + 1) % 12;
}
// ==================== PUBLIC LIFECYCLE ====================
void RcIoManager::begin() {
// 1. UART0: FrSky S.Bus (100,000 baud, 8E2, Inverted RX on GPIO 2)
uart_config_t sbusCfg = {};
sbusCfg.baud_rate = 100000;
sbusCfg.data_bits = UART_DATA_8_BITS;
sbusCfg.parity    = UART_PARITY_EVEN;
sbusCfg.stop_bits = UART_STOP_BITS_2;
sbusCfg.flow_ctrl = UART_HW_FLOWCTRL_DISABLE;
sbusCfg.source_clk = UART_SCLK_DEFAULT;
uart_driver_install(UART_NUM_0, 256, 0, 0, nullptr, 0);
uart_param_config(UART_NUM_0, &sbusCfg);
uart_set_pin(UART_NUM_0, UART_PIN_NO_CHANGE, PIN_SBUS_RX, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE);
uart_set_line_inverse(UART_NUM_0, UART_SIGNAL_RXD_INV);
// 2. UART1: FrSky S.Port (57,600 baud, 8N1, Inverted RX & TX on GPIO 17 / GPIO 16)
uart_config_t sportCfg = {};
sportCfg.baud_rate = 57600;
sportCfg.data_bits = UART_DATA_8_BITS;
sportCfg.parity    = UART_PARITY_DISABLE;
sportCfg.stop_bits = UART_STOP_BITS_1;
sportCfg.flow_ctrl = UART_HW_FLOWCTRL_DISABLE;
sportCfg.source_clk = UART_SCLK_DEFAULT;
uart_driver_install(UART_NUM_1, 256, 256, 0, nullptr, 0);
uart_param_config(UART_NUM_1, &sportCfg);
uart_set_pin(UART_NUM_1, PIN_SPORT_TX, PIN_SPORT_RX, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE);
uart_set_line_inverse(UART_NUM_1, UART_SIGNAL_RXD_INV | UART_SIGNAL_TXD_INV);
// 3. Servo PWM Capture Inputs (GPIO 10 & GPIO 11)
pinMode(PIN_RUD_IN, INPUT);
pinMode(PIN_SHT_IN, INPUT);
attachInterrupt(digitalPinToInterrupt(PIN_RUD_IN), isrRudderPwm, CHANGE);
attachInterrupt(digitalPinToInterrupt(PIN_SHT_IN), isrSheetPwm, CHANGE);
// 4. Servo 50 Hz 16-bit LEDC Outputs (GPIO 18 & GPIO 19)
ledcSetup(LEDC_CH_RUD, LEDC_FREQ_HZ, LEDC_RES_BITS);
ledcAttachPin(PIN_RUD_OUT, LEDC_CH_RUD);
ledcSetup(LEDC_CH_SHT, LEDC_FREQ_HZ, LEDC_RES_BITS);
ledcAttachPin(PIN_SHT_OUT, LEDC_CH_SHT);
writeServos(1500, 1500);
}
void RcIoManager::writeServos(uint16_t rudderUs, uint16_t sheetUs) {
rudderUs = constrain(rudderUs, 900, 2100);
sheetUs  = constrain(sheetUs, 900, 2100);
uint32_t rudDuty = ((uint32_t)rudderUs * 65535UL) / 20000UL;
uint32_t shtDuty = ((uint32_t)sheetUs  * 65535UL) / 20000UL;
ledcWrite(LEDC_CH_RUD, rudDuty);
ledcWrite(LEDC_CH_SHT, shtDuty);
}
void RcIoManager::update() {
uint8_t sbusBytes;
int sbusRead = uart_read_bytes(UART_NUM_0, sbusBytes, sizeof(sbusBytes), 0);
uint8_t sportBytes;
int sportRead = uart_read_bytes(UART_NUM_1, sportBytes, sizeof(sportBytes), 0);
uint16_t rudOut = 1500;
uint16_t shtOut = 1500;
if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(5)) == pdTRUE) {
// Capture incoming RC servo pulses
g_boatState.rudderInUs = s_rudPulseUs;
g_boatState.sheetInUs  = s_shtPulseUs;
// Process S.Bus stream
uint32_t nowMs = millis();
if (sbusRead > 0) {
if (nowMs - s_lastSbusByteMs > 4) {
s_sbusIdx = 0; // Inter-frame gap synchronization
}
s_lastSbusByteMs = nowMs;
for (int i = 0; i < sbusRead; i++) {
uint8_t b = sbusBytes[i];
if (s_sbusIdx == 0 && b != 0x0F) continue;
s_sbusBuf[s_sbusIdx++] = b;
if (s_sbusIdx == 25) {
decodeSbusFrame(s_sbusBuf, g_boatState);
applyDynamicSwitchMapping(g_boatState);
s_sbusIdx = 0;
}
}
}
// Process S.Port polling & passive GPS sniffing
for (int i = 0; i < sportRead; i++) {
uint8_t b = sportBytes[i];
if (b == SPORT_START_STOP) {
if (s_sportRxLen >= 9) {
parseSniffedSportFrame(s_sportRxBuf, s_sportRxLen, g_boatState);
}
s_sportRxLen = 0;
s_sportUnstuffNext = false;
continue;
}
if (s_sportUnstuffNext) {
b ^= SPORT_STUFF_MASK;
s_sportUnstuffNext = false;
} else if (b == SPORT_BYTESTUFF) {
s_sportUnstuffNext = true;
continue;
}
if (s_sportRxLen < sizeof(s_sportRxBuf)) {
s_sportRxBuf[s_sportRxLen++] = b;
}
// Physical ID poll immediately following 0x7E
if (s_sportRxLen == 1 && b == SPORT_PHYS_ID_1B) {
respondSportSlot(g_boatState);
s_sportRxLen = 0;
}
}
rudOut = g_boatState.rudderOutUs;
shtOut = g_boatState.sheetOutUs;
xSemaphoreGive(g_stateMutex);
}
writeServos(rudOut, shtOut);
}