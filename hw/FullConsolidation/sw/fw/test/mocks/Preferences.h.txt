#pragma once
#include "Arduino.h"
#include <map>
#include <string>
#include <vector>
#include <cstring>

class Preferences {
private:
    std::string ns;
    static std::map<std::string, std::string>& strStore() {
        static std::map<std::string, std::string> s;
        return s;
    }
    static std::map<std::string, double>& dblStore() {
        static std::map<std::string, double> s;
        return s;
    }
    static std::map<std::string, std::vector<uint8_t>>& blobStore() {
        static std::map<std::string, std::vector<uint8_t>> s;
        return s;
    }
    std::string k(const char* key) const { return ns + ":" + key; }

public:
    bool begin(const char* name, bool readOnly = false) {
        (void)readOnly;
        ns = name ? name : "";
        return true;
    }
    void end() {}
    void clear() {
        strStore().clear();
        dblStore().clear();
        blobStore().clear();
    }

    String getString(const char* key, const char* def = "") {
        auto it = strStore().find(k(key));
        return (it != strStore().end()) ? String(it->second.c_str()) : String(def);
    }
    size_t putString(const char* key, const char* val) {
        strStore()[k(key)] = val ? val : "";
        return strlen(val ? val : "");
    }

    bool getBool(const char* key, bool def = false) {
        auto it = dblStore().find(k(key));
        return (it != dblStore().end()) ? (it->second != 0.0) : def;
    }
    size_t putBool(const char* key, bool val) {
        dblStore()[k(key)] = val ? 1.0 : 0.0;
        return 1;
    }

    uint8_t getUChar(const char* key, uint8_t def = 0) {
        auto it = dblStore().find(k(key));
        return (it != dblStore().end()) ? (uint8_t)it->second : def;
    }
    size_t putUChar(const char* key, uint8_t val) {
        dblStore()[k(key)] = (double)val;
        return 1;
    }

    float getFloat(const char* key, float def = 0.0f) {
        auto it = dblStore().find(k(key));
        return (it != dblStore().end()) ? (float)it->second : def;
    }
    size_t putFloat(const char* key, float val) {
        dblStore()[k(key)] = (double)val;
        return sizeof(float);
    }

    double getDouble(const char* key, double def = 0.0) {
        auto it = dblStore().find(k(key));
        return (it != dblStore().end()) ? it->second : def;
    }
    size_t putDouble(const char* key, double val) {
        dblStore()[k(key)] = val;
        return sizeof(double);
    }

    size_t getBytesLength(const char* key) {
        auto it = blobStore().find(k(key));
        return (it != blobStore().end()) ? it->second.size() : 0;
    }
    size_t getBytes(const char* key, void* buf, size_t maxLen) {
        auto it = blobStore().find(k(key));
        if (it == blobStore().end()) return 0;
        size_t n = (maxLen < it->second.size()) ? maxLen : it->second.size();
        memcpy(buf, it->second.data(), n);
        return n;
    }
    size_t putBytes(const char* key, const void* data, size_t len) {
        const uint8_t* p = static_cast<const uint8_t*>(data);
        blobStore()[k(key)] = std::vector<uint8_t>(p, p + len);
        return len;
    }
};
