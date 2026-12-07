#pragma once
#include <Arduino.h>

class SensorManager {
public:
    static void begin();
    static void update(); // Called deterministically at 100 Hz
private:
    static uint16_t readAs5600Hw();
    static uint16_t readAs5600Sw();
};
