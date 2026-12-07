#include "WebGuiServer.h"
#include "WebAssets.h"
#include "../core/BoatState.h"
#include "../core/NvsManager.h"
#include <WiFi.h>
#include <WebServer.h>
#include <cstring>
#include <cstdlib>

static WebServer server(80);
static const char* AP_PASS = "sailing123";

// Lightweight JSON extraction helpers (no external library dependency)
static bool extractJsonString(const String& body, const char* key, char* out, size_t maxLen) {
    String pattern = String("\"") + key + "\"";
    int idx = body.indexOf(pattern);
    if (idx < 0) return false;
    int colon = body.indexOf(':', idx + pattern.length());
    if (colon < 0) return false;
    int q1 = body.indexOf('"', colon + 1);
    if (q1 < 0) return false;
    int q2 = body.indexOf('"', q1 + 1);
    if (q2 < 0) return false;
    String val = body.substring(q1 + 1, q2);
    strncpy(out, val.c_str(), maxLen - 1);
    out[maxLen - 1] = '\0';
    return true;
}

static bool extractJsonBool(const String& body, const char* key, bool& out) {
    String pattern = String("\"") + key + "\"";
    int idx = body.indexOf(pattern);
    if (idx < 0) return false;
    int colon = body.indexOf(':', idx + pattern.length());
    if (colon < 0) return false;
    String tail = body.substring(colon + 1, colon + 12);
    tail.trim();
    if (tail.startsWith("true")) { out = true; return true; }
    if (tail.startsWith("false")) { out = false; return true; }
    return false;
}

static bool extractJsonInt(const String& body, const char* key, int& out) {
    String pattern = String("\"") + key + "\"";
    int idx = body.indexOf(pattern);
    if (idx < 0) return false;
    int colon = body.indexOf(':', idx + pattern.length());
    if (colon < 0) return false;
    int pos = colon + 1;
    while (pos < (int)body.length() && (body[pos] == ' ' || body[pos] == '\t')) pos++;
    out = atoi(body.c_str() + pos);
    return true;
}

static void extractWaypointsArray(const String& body, Waypoint wps[3]) {
    int wpIdx = body.indexOf("\"wp\"");
    if (wpIdx < 0) return;
    int searchFrom = wpIdx;
    for (int i = 0; i < 3; i++) {
        int latKey = body.indexOf("\"lat\"", searchFrom);
        if (latKey < 0) break;
        int latColon = body.indexOf(':', latKey);
        double lat = atof(body.c_str() + latColon + 1);

        int lonKey = body.indexOf("\"lon\"", latColon);
        if (lonKey < 0) break;
        int lonColon = body.indexOf(':', lonKey);
        double lon = atof(body.c_str() + lonColon + 1);

        wps[i].lat = lat;
        wps[i].lon = lon;
        wps[i].valid = (lat != 0.0 || lon != 0.0);
        searchFrom = lonColon + 1;
    }
}

static void handleRoot() {
    server.send_P(200, "text/html", INDEX_HTML);
}

static void handleGetState() {
    BoatState snap;
    char calloutBuf[24] = {0};

    if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(10)) == pdTRUE) {
        snap = g_boatState;
        if (g_boatState.pendingCallout[0] != '\0') {
            strncpy(calloutBuf, g_boatState.pendingCallout, sizeof(calloutBuf) - 1);
            g_boatState.pendingCallout[0] = '\0';
        }
        xSemaphoreGive(g_stateMutex);
    }

    char json[640];
    snprintf(json, sizeof(json),
        "{"
        "\"mode\":%u,"
        "\"train\":%s,"
        "\"activeWp\":%u,"
        "\"awd\":%.2f,"
        "\"aws\":%.2f,"
        "\"twd\":%.2f,"
        "\"tws\":%.2f,"
        "\"stw\":%.2f,"
        "\"sog\":%.2f,"
        "\"hdg\":%.2f,"
        "\"ctw\":%.2f,"
        "\"vmg\":%.2f,"
        "\"heel\":%.1f,"
        "\"waveRms\":%.1f,"
        "\"laylineDist\":%.1f,"
        "\"etaSec\":%lu,"
        "\"polarUnmapped\":%s,"
        "\"gpsValid\":%s,"
        "\"lat\":%.6f,"
        "\"lon\":%.6f,"
        "\"rudOut\":%u,"
        "\"shtOut\":%u,"
        "\"callout\":\"%s\""
        "}",
        static_cast<uint8_t>(snap.mode),
        snap.trainingActive ? "true" : "false",
        snap.activeWaypointIdx,
        snap.apparentWindDirDeg,
        snap.apparentWindSpdKts,
        snap.trueWindDirDeg,
        snap.trueWindSpdKts,
        snap.boatSpeedStwKts,
        snap.gpsSogKts,
        snap.gpsCourseDeg,
        snap.courseToWpDeg,
        snap.vmgToWpKts,
        snap.steadyHeelDeg,
        snap.waveRmsDeg,
        snap.distanceToLaylineM,
        (unsigned long)snap.etaSeconds,
        snap.polarUnmappedAlert ? "true" : "false",
        snap.gpsValid ? "true" : "false",
        snap.gpsLat,
        snap.gpsLon,
        snap.rudderOutUs,
        snap.sheetOutUs,
        calloutBuf
    );

    server.send(200, "application/json", json);
}

static void handleGetSettings() {
    BoatState snap;
    if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(10)) == pdTRUE) {
        snap = g_boatState;
        xSemaphoreGive(g_stateMutex);
    }

    char json[512];
    snprintf(json, sizeof(json),
        "{"
        "\"apSsid\":\"%s\","
        "\"ipAddr\":\"%s\","
        "\"subnet\":\"%s\","
        "\"audioCallouts\":%s,"
        "\"audioVario\":%s,"
        "\"wp\":["
          "{\"lat\":%.6f,\"lon\":%.6f},"
          "{\"lat\":%.6f,\"lon\":%.6f},"
          "{\"lat\":%.6f,\"lon\":%.6f}"
        "],"
        "\"ch\":{\"mode\":%u,\"wpSel\":%u,\"wpRec\":%u,\"train\":%u}"
        "}",
        snap.apSsid,
        snap.ipAddr,
        snap.subnet,
        snap.audioCallouts ? "true" : "false",
        snap.audioVario ? "true" : "false",
        snap.waypoints[0].lat, snap.waypoints[0].lon,
        snap.waypoints[1].lat, snap.waypoints[1].lon,
        snap.waypoints[2].lat, snap.waypoints[2].lon,
        snap.chMode, snap.chWpSel, snap.chWpRec, snap.chTrain
    );

    server.send(200, "application/json", json);
}

static void handlePostSettings() {
    if (!server.hasArg("plain")) {
        server.send(400, "application/json", "{\"ok\":false}");
        return;
    }

    String body = server.arg("plain");
    bool networkChanged = false;

    if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(20)) == pdTRUE) {
        char newSsid[32] = {0};
        char newIp[16] = {0};
        char newSub[16] = {0};

        if (extractJsonString(body, "apSsid", newSsid, sizeof(newSsid)) && strlen(newSsid) > 0) {
            if (strcmp(g_boatState.apSsid, newSsid) != 0) networkChanged = true;
            strncpy(g_boatState.apSsid, newSsid, sizeof(g_boatState.apSsid));
        }
        if (extractJsonString(body, "ipAddr", newIp, sizeof(newIp)) && strlen(newIp) >= 7) {
            if (strcmp(g_boatState.ipAddr, newIp) != 0) networkChanged = true;
            strncpy(g_boatState.ipAddr, newIp, sizeof(g_boatState.ipAddr));
        }
        if (extractJsonString(body, "subnet", newSub, sizeof(newSub)) && strlen(newSub) >= 7) {
            if (strcmp(g_boatState.subnet, newSub) != 0) networkChanged = true;
            strncpy(g_boatState.subnet, newSub, sizeof(g_boatState.subnet));
        }

        extractJsonBool(body, "audioCallouts", g_boatState.audioCallouts);
        extractJsonBool(body, "audioVario", g_boatState.audioVario);
        extractWaypointsArray(body, g_boatState.waypoints);

        int chVal = 0;
        if (extractJsonInt(body, "mode", chVal) && chVal >= 1 && chVal <= 16) g_boatState.chMode = (uint8_t)chVal;
        if (extractJsonInt(body, "wpSel", chVal) && chVal >= 1 && chVal <= 16) g_boatState.chWpSel = (uint8_t)chVal;
        if (extractJsonInt(body, "wpRec", chVal) && chVal >= 1 && chVal <= 16) g_boatState.chWpRec = (uint8_t)chVal;
        if (extractJsonInt(body, "train", chVal) && chVal >= 1 && chVal <= 16) g_boatState.chTrain = (uint8_t)chVal;

        NvsManager::saveSettings(g_boatState);
        xSemaphoreGive(g_stateMutex);
    }

    server.send(200, "application/json", "{\"ok\":true}");

    if (networkChanged) {
        delay(400);
        ESP.restart();
    }
}

static void handleGetPolar() {
    server.setContentLength(CONTENT_LENGTH_UNKNOWN);
    server.send(200, "application/json", "{\"bins\":[");

    for (int b = 0; b < 11; b++) {
        String row = "[";
        if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(10)) == pdTRUE) {
            for (int a = 0; a < 72; a++) {
                char cell[28];
                snprintf(cell, sizeof(cell), "[%.2f,%u]%s",
                    g_boatState.polar[a][b].maxSpeedKts,
                    g_boatState.polar[a][b].optSheetUs,
                    (a < 71) ? "," : "");
                row += cell;
            }
            xSemaphoreGive(g_stateMutex);
        }
        row += (b < 10) ? "]," : "]";
        server.sendContent(row);
    }

    server.sendContent("]}");
}

static void handlePostMode() {
    if (server.hasArg("val")) {
        int v = server.arg("val").toInt();
        if (v >= 0 && v <= 2 && xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(10)) == pdTRUE) {
            g_boatState.webModeOverride = true;
            g_boatState.webModeValue = static_cast<SailMode>(v);
            g_boatState.mode = g_boatState.webModeValue;
            xSemaphoreGive(g_stateMutex);
        }
    }
    server.send(200, "application/json", "{\"ok\":true}");
}

static void handlePostTrain() {
    if (server.hasArg("val")) {
        bool en = (server.arg("val").toInt() != 0);
        if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(10)) == pdTRUE) {
            g_boatState.webTrainOverride = true;
            g_boatState.webTrainValue = en;
            g_boatState.trainingActive = en;
            xSemaphoreGive(g_stateMutex);
        }
    }
    server.send(200, "application/json", "{\"ok\":true}");
}

static void handlePostActiveWp() {
    if (server.hasArg("val")) {
        int idx = server.arg("val").toInt();
        if (idx >= 0 && idx <= 2 && xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(10)) == pdTRUE) {
            g_boatState.activeWaypointIdx = (uint8_t)idx;
            xSemaphoreGive(g_stateMutex);
        }
    }
    server.send(200, "application/json", "{\"ok\":true}");
}

static void handleResetPolar() {
    if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(20)) == pdTRUE) {
        NvsManager::resetPolar(g_boatState);
xSemaphoreGive(g_stateMutex);
}
server.send(200, "application/json", "{"ok":true}");
}
static void handleFactoryReset() {
if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(20)) == pdTRUE) {
NvsManager::factoryReset(g_boatState);
xSemaphoreGive(g_stateMutex);
}
server.send(200, "application/json", "{"ok":true}");
delay(400);
ESP.restart();
}
void WebGuiServer::begin() {
char ssid[32] = "RCSailboat_Telemetry";
char ipStr[16] = "192.168.4.1";
char subStr[16] = "255.255.255.0";
if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(20)) == pdTRUE) {
strncpy(ssid, g_boatState.apSsid, sizeof(ssid));
strncpy(ipStr, g_boatState.ipAddr, sizeof(ipStr));
strncpy(subStr, g_boatState.subnet, sizeof(subStr));
xSemaphoreGive(g_stateMutex);
}
IPAddress localIp, gateway, subnet;
if (!localIp.fromString(ipStr)) localIp = IPAddress(192, 168, 4, 1);
if (!subnet.fromString(subStr)) subnet = IPAddress(255, 255, 255, 0);
gateway = localIp;
WiFi.mode(WIFI_AP);
WiFi.softAPConfig(localIp, gateway, subnet);
WiFi.softAP(ssid, AP_PASS);
server.on("/", HTTP_GET, handleRoot);
server.on("/api/state", HTTP_GET, handleGetState);
server.on("/api/settings", HTTP_GET, handleGetSettings);
server.on("/api/settings", HTTP_POST, handlePostSettings);
server.on("/api/polar", HTTP_GET, handleGetPolar);
server.on("/api/mode", HTTP_POST, handlePostMode);
server.on("/api/train", HTTP_POST, handlePostTrain);
server.on("/api/active-wp", HTTP_POST, handlePostActiveWp);
server.on("/api/reset-polar", HTTP_POST, handleResetPolar);
server.on("/api/factory-reset", HTTP_POST, handleFactoryReset);
server.begin();
}
void WebGuiServer::handleClient() {
server.handleClient();
}