#pragma once
#include <Arduino.h>

class RcIoManager {
public:
    static void begin();
    static void update();
    static void writeServos(uint16_t rudderUs, uint16_t sheetUs);
};