#pragma once

#include <Arduino.h>
#include "core/BoatState.h"

class RcIoManager {
public:
    void begin(StateManager& stateMgr);
    void update(StateManager& stateMgr);

private:
    void parseSbus(StateManager& stateMgr);
    void parseSportAndRespond(StateManager& stateMgr);
    void processSportFrame(const uint8_t* frame, StateManager& stateMgr);
    void sendNextTelemetrySlot(const BoatState& state);
    void updateServoOutputs(const BoatState& state);

    uint8_t sbusBuf_[25] = {0};
    uint8_t sbusIdx_ = 0;

    enum class SportRxState : uint8_t {
        WAIT_START,
        WAIT_PHYS_ID,
        READ_FRAME
    };
    SportRxState sportState_ = SportRxState::WAIT_START;
    uint8_t sportPhysId_ = 0;
    uint8_t sportFrame_[8] = {0};
    uint8_t sportIdx_ = 0;
    bool sportStuffed_ = false;
    uint8_t txSlot_ = 0; // 0..11 (12-slot round-robin)
}