#pragma once
#include <Arduino.h>
#include "../core/BoatState.h"

class SailingEngine {
public:
    static void init();
    static void update50Hz(); // Called deterministically at 50 Hz
private:
    static float wrap360(float deg);
    static float angleDiff(float a, float b);
    static double haversineMeters(double lat1, double lon1, double lat2, double lon2);
    static float bearingDeg(double lat1, double lon1, double lat2, double lon2);
    static bool lookupPolar(const BoatState& s, float twaDeg, float twsMps, float& outSpeedKts, uint16_t& outSheetUs);
};
