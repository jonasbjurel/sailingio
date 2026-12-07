// test/mocks/freertos/FreeRTOS.h
#pragma once
#include <cstdint>

using SemaphoreHandle_t = void*;
using TickType_t = uint32_t;
#define pdTRUE 1
#define pdMS_TO_TICKS(ms) (ms)
