// test/mocks/SoftWire.h
#pragma once
#include <cstdint>

inline uint16_t _mockSwAs5600Raw = 0;

class SoftWire {
public:
    SoftWire(uint8_t, uint8_t) {}
    void setTxBuffer(void*, uint8_t) {}
    void setRxBuffer(void*, uint8_t) {}
    void setDelay_us(uint8_t) {}
    void begin() {}
    void beginTransmission(uint8_t) {}
    void write(uint8_t) {}
    uint8_t endTransmission(bool = true) { return 0; }
    uint8_t requestFrom(uint8_t, uint8_t) { _readIdx = 0; return 2; }
    int available() { return 2 - _readIdx; }
    int read() {
        if (_readIdx++ == 0) return (_mockSwAs5600Raw >> 8) & 0x0F;
        return _mockSwAs5600Raw & 0xFF;
    }
private:
    int _readIdx = 0;
};
