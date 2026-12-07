#include <Arduino.h>
#include "core/BoatState.h"
#include "core/NvsManager.h"
#include "drivers/SensorManager.h"
#include "drivers/RcIoManager.h"
#include "logic/SailingEngine.h"
#include "web/WebGuiServer.h"

BoatState g_boatState;
SemaphoreHandle_t g_stateMutex = nullptr;

static void SensorTask(void* pvParameters) {
    TickType_t xLastWakeTime = xTaskGetTickCount();
    const TickType_t xFrequency = pdMS_TO_TICKS(10); // 100 Hz
    for (;;) {
        SensorManager::update();
        vTaskDelayUntil(&xLastWakeTime, xFrequency);
    }
}

static void RcIoTask(void* pvParameters) {
    TickType_t xLastWakeTime = xTaskGetTickCount();
    const TickType_t xFrequency = pdMS_TO_TICKS(2); // ~500 Hz
    for (;;) {
        RcIoManager::update();
        vTaskDelayUntil(&xLastWakeTime, xFrequency);
    }
}

static void SailingTask(void* pvParameters) {
    TickType_t xLastWakeTime = xTaskGetTickCount();
    const TickType_t xFrequency = pdMS_TO_TICKS(20); // 50 Hz
    for (;;) {
        SailingEngine::update();
        vTaskDelayUntil(&xLastWakeTime, xFrequency);
    }
}

static void WebGuiTask(void* pvParameters) {
    for (;;) {
        WebGuiServer::handleClient();
        vTaskDelay(pdMS_TO_TICKS(5));
    }
}

void setup() {
    Serial.begin(115200);
    g_stateMutex = xSemaphoreCreateMutex();

    NvsManager::begin();
    NvsManager::loadAll(g_boatState);

    SensorManager::begin();
    RcIoManager::begin();
    SailingEngine::begin();
    WebGuiServer::begin();

    xTaskCreate(SensorTask,  "SensorTask",  4096, nullptr, 4, nullptr);
    xTaskCreate(RcIoTask,    "RcIoTask",    4096, nullptr, 3, nullptr);
    xTaskCreate(SailingTask, "SailingTask", 4096, nullptr, 2, nullptr);
    xTaskCreate(WebGuiTask,  "WebGuiTask",  6144, nullptr, 1, nullptr);
}

void loop() {
    vTaskDelay(pdMS_TO_TICKS(1000));
}