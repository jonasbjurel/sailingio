#pragma once
#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <cstring>

enum class SailMode : uint8_t {
    MANUAL = 0,
    HEADING = 1,
    AUTO = 2
};

struct Waypoint {
    double lat = 0.0;
    double lon = 0.0;
    bool valid = false;
};

struct PolarCell {
    float maxSpeedKts = 0.0f;
    uint16_t optSheetUs = 1500;
};

struct BoatState {
    // IMU (MPU6050)
    float rollDeg = 0.0f;
    float pitchDeg = 0.0f;
    float steadyHeelDeg = 0.0f;
    float waveRmsDeg = 0.0f;

    // Wind (Dual AS5600)
    float apparentWindDirDeg = 0.0f; // 0-359.99 deg
    float apparentWindSpdKts = 0.0f;
    float trueWindDirDeg = 0.0f;
    float trueWindSpdKts = 0.0f;

    // Hydrodynamics (Hall Paddlewheel & Drift Estimation)
    float boatSpeedStwKts = 0.0f;
    float estimatedLeewayDeg = 0.0f;
    float driftSpdKts = 0.0f;
    float driftHdgDeg = 90.0f;

    // GPS (Sniffed from FrSky S.Port or Virtual Sim)
    bool gpsValid = false;
    double gpsLat = 0.0;
    double gpsLon = 0.0;
    float gpsAltM = 0.0f;
    float gpsSogKts = 0.0f;
    float gpsCourseDeg = 0.0f; // True Course Over Ground (COG)
    float boatHeadingDeg = 0.0f; // Compass/IMU Heading (HDG)

    // Navigation & Polar
    SailMode mode = SailMode::MANUAL;
    bool webModeOverride = false;
    SailMode webModeValue = SailMode::MANUAL;

    bool trainingActive = false;
    bool webTrainOverride = false;
    bool webTrainValue = false;

    uint8_t activeWaypointIdx = 0; // 0, 1, 2
    Waypoint waypoints[3];
    float vmgToWpKts = 0.0f;
    float distanceToLaylineM = 0.0f;
    float courseToWpDeg = 0.0f;
    uint32_t etaSeconds = 0;
    bool polarUnmappedAlert = false;

    // Asymmetric Drift + Leeway Ground Layline Bounds
    float beatAngleDeg = 42.0f;
    float gybeAngleDeg = 145.0f;
    float stbdBeatGroundDeg = 42.0f;
    float portBeatGroundDeg = 42.0f;
    float stbdGybeGroundDeg = 145.0f;
    float portGybeGroundDeg = 145.0f;

    // Control & PID
    float targetHeadingDeg = 0.0f;
    float kp = 2.0f;
    float ki = 0.05f;
    float kd = 0.5f;

    // RC & Servos
    uint16_t sbusChannels[16] = {0};
    bool sbusFailsafe = true;
    uint16_t rudderInUs = 1500;
    uint16_t sheetInUs = 1500;
    uint16_t rudderOutUs = 1500;
    uint16_t sheetOutUs = 1500;

    // Dynamic S.Bus Channel Assignments (1-based: 1..16)
    uint8_t chMode = 5;
    uint8_t chWpSel = 6;
    uint8_t chWpRec = 7;
    uint8_t chTrain = 8;

    // Boat & UI Display Preferences (Persisted in NVS)
    uint8_t maxRudderDeg = 35;
    uint8_t windUnit = 0; // 0 = kt, 1 = m/s, 2 = Beaufort
    bool aisEnabled = true;

    // Hardware-in-the-Loop Simulation Parameters
    bool simEnabled = false;
    float simTwdDeg = 320.0f;
    float simTwsKts = 11.5f;
    float simHeelRate = 3.2f;
    float simDriftSpdKts = 0.5f;
    float simDriftHdgDeg = 90.0f;
    float simWeatherHelm = 0.18f;
    float simLeewayK = 8.0f;

    // Wi-Fi Access Point & Network Settings
    char apSsid[32] = "RCSailboat_Telemetry";
    char ipAddr[16] = "192.168.4.1";
    char subnet[16] = "255.255.255.0";

    // Client Audio Telemetry Preferences
    bool audioCallouts = true;
    bool audioVario = false;

    // Transient Voice Callout Buffer
    char pendingCallout[24] = {0};
    uint32_t calloutTimestampMs = 0;

    // 72 bearings (5 deg steps) x 11 wind speed bins (0-10 m/s)
    PolarCell polar[72][11];

    void triggerCallout(const char* text) {
        if (!text) return;
        strncpy(pendingCallout, text, sizeof(pendingCallout) - 1);
        pendingCallout[sizeof(pendingCallout) - 1] = '\0';
        calloutTimestampMs = millis();
    }
};

extern BoatState g_boatState;
extern SemaphoreHandle_t g_stateMutex;
