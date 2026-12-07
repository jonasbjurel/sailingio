#include "NvsManager.h"
#include <Preferences.h>
#include <cstring>

static Preferences prefs;
static const char* NVS_NS = "sailboat";

void NvsManager::begin() {
    prefs.begin(NVS_NS, false);
    prefs.end();
}

void NvsManager::loadAll(BoatState& state) {
    if (!prefs.begin(NVS_NS, true)) return;

    String ssid = prefs.getString("apSsid", "RCSailboat_Telemetry");
    String ip = prefs.getString("ipAddr", "192.168.4.1");
    String sub = prefs.getString("subnet", "255.255.255.0");
    strncpy(state.apSsid, ssid.c_str(), sizeof(state.apSsid) - 1);
    strncpy(state.ipAddr, ip.c_str(), sizeof(state.ipAddr) - 1);
    strncpy(state.subnet, sub.c_str(), sizeof(state.subnet) - 1);

    state.audioCallouts = prefs.getBool("audCall", true);
    state.audioVario = prefs.getBool("audVario", false);
    state.aisEnabled = prefs.getBool("aisEn", true);
    state.maxRudderDeg = prefs.getUChar("maxRud", 35);
    state.windUnit = prefs.getUChar("wUnit", 0);

    state.chMode = prefs.getUChar("chMode", 5);
    state.chWpSel = prefs.getUChar("chWpSel", 6);
    state.chWpRec = prefs.getUChar("chWpRec", 7);
    state.chTrain = prefs.getUChar("chTrain", 8);

    state.kp = prefs.getFloat("kp", 2.0f);
    state.ki = prefs.getFloat("ki", 0.05f);
    state.kd = prefs.getFloat("kd", 0.5f);

    state.simHeelRate = prefs.getFloat("sHeel", 3.2f);
    state.simDriftSpdKts = prefs.getFloat("sDrSpd", 0.5f);
    state.simDriftHdgDeg = prefs.getFloat("sDrHdg", 90.0f);
    state.simWeatherHelm = prefs.getFloat("sWHelm", 0.18f);
    state.simLeewayK = prefs.getFloat("sLeeK", 8.0f);

    // Default Sandon-Korso waypoints if none stored yet
    const double defLat[3] = { 59.286644, 59.289705, 59.288025 };
    const double defLon[3] = { 18.928414, 18.927315, 18.923264 };

    for (int i = 0; i < 3; i++) {
        char kLat[12], kLon[12], kVal[12];
        snprintf(kLat, sizeof(kLat), "wp%d_lat", i);
        snprintf(kLon, sizeof(kLon), "wp%d_lon", i);
        snprintf(kVal, sizeof(kVal), "wp%d_val", i);
        state.waypoints[i].lat = prefs.getDouble(kLat, defLat[i]);
        state.waypoints[i].lon = prefs.getDouble(kLon, defLon[i]);
        state.waypoints[i].valid = prefs.getBool(kVal, true);
    }

    size_t expectedBytes = sizeof(state.polar);
    if (prefs.getBytesLength("polar") == expectedBytes) {
        prefs.getBytes("polar", state.polar, expectedBytes);
    }

    prefs.end();
}

void NvsManager::saveSettings(const BoatState& state) {
    if (!prefs.begin(NVS_NS, false)) return;

    prefs.putString("apSsid", state.apSsid);
    prefs.putString("ipAddr", state.ipAddr);
    prefs.putString("subnet", state.subnet);

    prefs.putBool("audCall", state.audioCallouts);
    prefs.putBool("audVario", state.audioVario);
    prefs.putBool("aisEn", state.aisEnabled);
    prefs.putUChar("maxRud", state.maxRudderDeg);
    prefs.putUChar("wUnit", state.windUnit);

    prefs.putUChar("chMode", state.chMode);
    prefs.putUChar("chWpSel", state.chWpSel);
    prefs.putUChar("chWpRec", state.chWpRec);
    prefs.putUChar("chTrain", state.chTrain);

    prefs.putFloat("kp", state.kp);
    prefs.putFloat("ki", state.ki);
    prefs.putFloat("kd", state.kd);

    prefs.putFloat("sHeel", state.simHeelRate);
    prefs.putFloat("sDrSpd", state.simDriftSpdKts);
    prefs.putFloat("sDrHdg", state.simDriftHdgDeg);
    prefs.putFloat("sWHelm", state.simWeatherHelm);
    prefs.putFloat("sLeeK", state.simLeewayK);

    prefs.end();
    saveWaypoints(state);
}

void NvsManager::saveWaypoints(const BoatState& state) {
    if (!prefs.begin(NVS_NS, false)) return;
    for (int i = 0; i < 3; i++) {
        char kLat[12], kLon[12], kVal[12];
        snprintf(kLat, sizeof(kLat), "wp%d_lat", i);
        snprintf(kLon, sizeof(kLon), "wp%d_lon", i);
        snprintf(kVal, sizeof(kVal), "wp%d_val", i);
        prefs.putDouble(kLat, state.waypoints[i].lat);
        prefs.putDouble(kLon, state.waypoints[i].lon);
        prefs.putBool(kVal, state.waypoints[i].valid);
    }
    prefs.end();
}

void NvsManager::savePolar(const BoatState& state) {
    if (!prefs.begin(NVS_NS, false)) return;
    prefs.putBytes("polar", state.polar, sizeof(state.polar));
    prefs.end();
}

void NvsManager::resetPolar(BoatState& state) {
    for (int a = 0; a < 72; a++) {
        for (int b = 0; b < 11; b++) {
            state.polar[a][b].maxSpeedKts = 0.0f;
            state.polar[a][b].optSheetUs = 1500;
        }
    }
    savePolar(state);
}

void NvsManager::factoryReset(BoatState& state) {
    if (prefs.begin(NVS_NS, false)) {
        prefs.clear();
        prefs.end();
    }
    BoatState defaults;
    state = defaults;
    saveSettings(state);
    savePolar(state);
}
