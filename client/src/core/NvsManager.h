#pragma once
#include "BoatState.h"

class NvsManager {
public:
    static void begin();
    static void loadAll(BoatState& state);
    static void saveSettings(const BoatState& state);
    static void saveWaypoints(const BoatState& state);
    static void savePolar(const BoatState& state);
    static void resetPolar(BoatState& state);
    static void factoryReset(BoatState& state);
};
