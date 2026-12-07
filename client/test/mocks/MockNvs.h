#include "core/BoatState.h"
#include "core/NvsManager.h"

BoatState StateManager::_state;
SemaphoreHandle_t StateManager::_mutex = nullptr;

int g_nvsWaypointsSaveCount = 0;
int g_nvsPidsSaveCount = 0;
int g_nvsPolarSaveCount = 0;

void NvsManager::loadAll() {}
void NvsManager::saveWaypoints() { g_nvsWaypointsSaveCount++; }
void NvsManager::savePids() { g_nvsPidsSaveCount++; }
void NvsManager::savePolarTable() { g_nvsPolarSaveCount++; }
