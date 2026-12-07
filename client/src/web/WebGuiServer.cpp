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

// ==================== JSON PARSING HELPERS ====================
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
    if (pos >= (int)body.length()) return false;
    out = atoi(body.c_str() + pos);
    return true;
}

static bool extractJsonFloat(const String& body, const char* key, float& out) {
    String pattern = String("\"") + key + "\"";
    int idx = body.indexOf(pattern);
    if (idx < 0) return false;
    int colon = body.indexOf(':', idx + pattern.length());
    if (colon < 0) return false;
    int pos = colon + 1;
    while (pos < (int)body.length() && (body[pos] == ' ' || body[pos] == '\t')) pos++;
    if (pos >= (int)body.length()) return false;
    out = (float)atof(body.c_str() + pos);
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

// Helper to read integer 'val' from either URL query (?val=X) or JSON body ({"val":X})
static bool parsePostedIntVal(int& outVal) {
    if (server.hasArg("val")) {
        outVal = server.arg("val").toInt();
        return true;
    }
    if (server.hasArg("plain")) {
        return extractJsonInt(server.arg("plain"), "val", outVal);
    }
    return false;
}

// ==================== HTTP ROUTE HANDLERS ====================
static void handleRoot() {
    server.sendHeader("Content-Encoding", "gzip");
    server.sendHeader("Cache-Control", "max-age=86400");
    server.send_P(200, "text/html", (const char*)index_html_gz, index_html_gz_len);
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

    float displayHdg = (snap.boatHeadingDeg > 0.01f || snap.simEnabled)
        ? snap.boatHeadingDeg
        : snap.gpsCourseDeg;

    char json[1024];
    snprintf(json, sizeof(json),
        "{"
        "\"mode\":%u,"
        "\"train\":%s,"
        "\"simEnabled\":%s,"
        "\"activeWp\":%u,"
        "\"awd\":%.2f,"
        "\"aws\":%.2f,"
        "\"twd\":%.2f,"
        "\"tws\":%.2f,"
        "\"stw\":%.2f,"
        "\"sog\":%.2f,"
        "\"hdg\":%.2f,"
        "\"cog\":%.2f,"
        "\"ctw\":%.2f,"
        "\"driftSpd\":%.2f,"
        "\"driftHdg\":%.1f,"
        "\"vmg\":%.2f,"
        "\"heel\":%.1f,"
        "\"waveRms\":%.1f,"
        "\"laylineDist\":%.1f,"
        "\"beatAngle\":%.1f,"
        "\"gybeAngle\":%.1f,"
        "\"stbdBeatGround\":%.1f,"
        "\"portBeatGround\":%.1f,"
        "\"stbdGybeGround\":%.1f,"
        "\"portGybeGround\":%.1f,"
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
        snap.simEnabled ? "true" : "false",
        snap.activeWaypointIdx,
        snap.apparentWindDirDeg,
        snap.apparentWindSpdKts,
        snap.trueWindDirDeg,
        snap.trueWindSpdKts,
        snap.boatSpeedStwKts,
        snap.gpsSogKts,
        displayHdg,
        snap.gpsCourseDeg,
        snap.courseToWpDeg,
        snap.driftSpdKts,
        snap.driftHdgDeg,
        snap.vmgToWpKts,
        snap.steadyHeelDeg,
        snap.waveRmsDeg,
        snap.distanceToLaylineM,
        snap.beatAngleDeg,
        snap.gybeAngleDeg,
        snap.stbdBeatGroundDeg,
        snap.portBeatGroundDeg,
        snap.stbdGybeGroundDeg,
        snap.portGybeGroundDeg,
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

    char json[896];
    snprintf(json, sizeof(json),
        "{"
        "\"apSsid\":\"%s\","
        "\"ipAddr\":\"%s\","
        "\"subnet\":\"%s\","
        "\"audioCallouts\":%s,"
        "\"audioVario\":%s,"
        "\"aisEnabled\":%s,"
        "\"maxRudderDeg\":%u,"
        "\"windUnit\":%u,"
        "\"simEnabled\":%s,"
        "\"simTwd\":%.1f,"
        "\"simTws\":%.1f,"
        "\"simHeelRate\":%.2f,"
        "\"simDriftSpd\":%.2f,"
        "\"simDriftHdg\":%.1f,"
        "\"simWeatherHelm\":%.2f,"
        "\"simLeewayK\":%.1f,"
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
        snap.aisEnabled ? "true" : "false",
        snap.maxRudderDeg,
        snap.windUnit,
        snap.simEnabled ? "true" : "false",
        snap.simTwdDeg,
        snap.simTwsKts,
        snap.simHeelRate,
        snap.simDriftSpdKts,
        snap.simDriftHdgDeg,
        snap.simWeatherHelm,
        snap.simLeewayK,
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
        extractJsonBool(body, "aisEnabled", g_boatState.aisEnabled);
        extractJsonBool(body, "simEnabled", g_boatState.simEnabled);

        int intVal = 0;
        if (extractJsonInt(body, "maxRudderDeg", intVal) && intVal >= 15 && intVal <= 60) {
            g_boatState.maxRudderDeg = (uint8_t)intVal;
        }
        if (extractJsonInt(body, "windUnit", intVal) && intVal >= 0 && intVal <= 2) {
            g_boatState.windUnit = (uint8_t)intVal;
        }

extractJsonFloat(body, "simTwd", g_boatState.simTwdDeg);
extractJsonFloat(body, "simTws", g_boatState.simTwsKts);
extractJsonFloat(body, "simHeelRate", g_boatState.simHeelRate);
extractJsonFloat(body, "simDriftSpd", g_boatState.simDriftSpdKts);
extractJsonFloat(body, "simDriftHdg", g_boatState.simDriftHdgDeg);
extractJsonFloat(body, "simWeatherHelm", g_boatState.simWeatherHelm);
extractJsonFloat(body, "simLeewayK", g_boatState.simLeewayK);
extractWaypointsArray(body, g_boatState.waypoints);
int chVal = 0;
if (extractJsonInt(body, "mode", chVal) && chVal >= 1 && chVal <= 16) g_boatState.chMode = (uint8_t)chVal;
if (extractJsonInt(body, "wpSel", chVal) && chVal >= 1 && chVal <= 16) g_boatState.chWpSel = (uint8_t)chVal;
if (extractJsonInt(body, "wpRec", chVal) && chVal >= 1 && chVal <= 16) g_boatState.chWpRec = (uint8_t)chVal;
if (extractJsonInt(body, "train", chVal) && chVal >= 1 && chVal <= 16) g_boatState.chTrain = (uint8_t)chVal;
NvsManager::saveSettings(g_boatState);
xSemaphoreGive(g_stateMutex);
}
server.send(200, "application/json", "{"ok":true}");
if (networkChanged) {
delay(400);
ESP.restart();
}
}
static void handlePostSim() {
if (!server.hasArg("plain")) {
server.send(400, "application/json", "{"ok":false}");
return;
}
String body = server.arg("plain");
if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(15)) == pdTRUE) {
extractJsonBool(body, "simEnabled", g_boatState.simEnabled);
extractJsonFloat(body, "twd", g_boatState.simTwdDeg);
extractJsonFloat(body, "tws", g_boatState.simTwsKts);
extractJsonFloat(body, "heelRate", g_boatState.simHeelRate);
extractJsonFloat(body, "driftSpd", g_boatState.simDriftSpdKts);
extractJsonFloat(body, "driftHdg", g_boatState.simDriftHdgDeg);
extractJsonFloat(body, "weatherHelm", g_boatState.simWeatherHelm);
extractJsonFloat(body, "leewayK", g_boatState.simLeewayK);
xSemaphoreGive(g_stateMutex);
}
server.send(200, "application/json", "{"ok":true}");
}
static void handleGetPolar() {
server.setContentLength(CONTENT_LENGTH_UNKNOWN);
server.send(200, "application/json", "{"bins":[");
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
int v = -1;
if (parsePostedIntVal(v) && v >= 0 && v <= 2) {
if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(15)) == pdTRUE) {
g_boatState.webModeOverride = true;
g_boatState.webModeValue = static_cast(v);
g_boatState.mode = g_boatState.webModeValue;
xSemaphoreGive(g_stateMutex);
}
server.send(200, "application/json", "{"ok":true}");
return;
}
server.send(400, "application/json", "{"ok":false,"error":"invalid_mode"}");
}
static void handlePostTrain() {
int v = -1;
if (parsePostedIntVal(v)) {
bool en = (v != 0);
if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(15)) == pdTRUE) {
g_boatState.webTrainOverride = true;
g_boatState.webTrainValue = en;
g_boatState.trainingActive = en;
xSemaphoreGive(g_stateMutex);
}
server.send(200, "application/json", "{"ok":true}");
return;
}
server.send(400, "application/json", "{"ok":false,"error":"invalid_train"}");
}
static void handlePostActiveWp() {
int idx = -1;
if (parsePostedIntVal(idx) && idx >= 0 && idx <= 2) {
if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(15)) == pdTRUE) {
g_boatState.activeWaypointIdx = static_cast<uint8_t>(idx);
NvsManager::saveSettings(g_boatState);
xSemaphoreGive(g_stateMutex);
}
server.send(200, "application/json", "{"ok":true}");
return;
}
server.send(400, "application/json", "{"ok":false,"error":"invalid_wp"}");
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
// ==================== SERVER INITIALIZATION ====================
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
server.on("/api/sim", HTTP_POST, handlePostSim);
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