// test/mocks/Wire.h
#pragma once
#include <cstdint>

inline uint16_t _mockHwAs5600Raw = 0;

class TwoWire {
public:
    void begin(int, int, uint32_t) {}
    void beginTransmission(uint8_t) {}
    void write(uint8_t) {}
    uint8_t endTransmission(bool = true) { return 0; }
    uint8_t requestFrom(uint8_t, uint8_t) { _readIdx = 0; return 2; }
    int available() { return 2 - _readIdx; }
    int read() {
        if (_readIdx++ == 0) return (_mockHwAs5600Raw >> 8) & 0x0F;
        return _mockHwAs5600Raw & 0xFF;
    }
private:
    int _readIdx = 0;
};

inline TwoWire Wire;
