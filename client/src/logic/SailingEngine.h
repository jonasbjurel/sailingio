#pragma once
#include <Arduino.h>

class SailingEngine {
public:
    static void begin();
    static void update(); // Called deterministically at 50 Hz
};
