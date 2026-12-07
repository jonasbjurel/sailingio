#pragma once
#include <Arduino.h>
#include "../core/BoatState.h"

class PidController {
public:
    float compute(float errorDeg, const PidParams& p, float dt) {
        // Wrap shortest angular error to [-180, 180]
        while (errorDeg > 180.0f) errorDeg -= 360.0f;
        while (errorDeg < -180.0f) errorDeg += 360.0f;

        _integral = constrain(_integral + errorDeg * dt, -100.0f, 100.0f);
        float derivative = (errorDeg - _prevError) / dt;
        _prevError = errorDeg;

        return (p.kp * errorDeg) + (p.ki * _integral) + (p.kd * derivative);
    }

    void reset() {
        _integral = 0.0f;
        _prevError = 0.0f;
    }

private:
    float _integral = 0.0f;
    float _prevError = 0.0f;
};
