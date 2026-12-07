#pragma once
#include <cstdint>

inline int16_t _mockAx = 0, _mockAy = 0, _mockAz = 16384;
inline int16_t _mockGx = 0, _mockGy = 0, _mockGz = 0;

class MPU6050 {
public:
    MPU6050(uint8_t = 0x68) {}
    void initialize() {}
    void getMotion6(int16_t* ax, int16_t* ay, int16_t* az, int16_t* gx, int16_t* gy, int16_t* gz) {
        *ax = _mockAx; *ay = _mockAy; *az = _mockAz;
        *gx = _mockGx; *gy = _mockGy; *gz = _mockGz;
    }
};
