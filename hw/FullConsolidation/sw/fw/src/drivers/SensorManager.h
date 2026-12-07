#pragma once
#include <Arduino.h>

class SensorManager {
public:
    static void init();
    static void update100Hz(); // Called deterministically at 100 Hz
private:
    static uint16_t readAs5600Hw();
    static uint16_t readAs5600Sw();
};
