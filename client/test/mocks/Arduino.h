#pragma once
#include <cstdint>
#include <cmath>
#include <cstring>
#include <cstdio>
#include <string>
#include <algorithm>

#define INPUT 0
#define OUTPUT 1
#define INPUT_PULLUP 2
#define CHANGE 1
#define RISING 2
#define FALLING 3
#define IRAM_ATTR

inline uint32_t g_mockMillis = 0;
inline uint32_t g_mockMicros = 0;

inline uint32_t millis() { return g_mockMillis; }
inline uint32_t micros() { return g_mockMicros; }
inline void delay(uint32_t ms) { g_mockMillis += ms; g_mockMicros += ms * 1000UL; }
inline void delayMicroseconds(uint32_t us) { g_mockMicros += us; }

template <typename T, typename L, typename H>
inline T constrain(T val, L low, H high) {
    if (val < (T)low) return (T)low;
    if (val > (T)high) return (T)high;
    return val;
}

inline void pinMode(uint8_t, uint8_t) {}
inline int digitalRead(uint8_t) { return 0; }
inline void digitalWrite(uint8_t, uint8_t) {}
inline uint8_t digitalPinToInterrupt(uint8_t pin) { return pin; }
inline void attachInterrupt(uint8_t, void (*)(), int) {}
inline void ledcSetup(uint8_t, double, uint8_t) {}
inline void ledcAttachPin(uint8_t, uint8_t) {}
inline void ledcWrite(uint8_t, uint32_t) {}

class String {
public:
    std::string s;
    String() = default;
    String(const char* c) : s(c ? c : "") {}
    String(const std::string& str) : s(str) {}
    const char* c_str() const { return s.c_str(); }
    size_t length() const { return s.length(); }
    int indexOf(char c, size_t from = 0) const {
        size_t pos = s.find(c, from);
        return (pos == std::string::npos) ? -1 : (int)pos;
    }
    int indexOf(const String& sub, size_t from = 0) const {
        size_t pos = s.find(sub.s, from);
        return (pos == std::string::npos) ? -1 : (int)pos;
    }
    String substring(size_t left, size_t right) const {
        if (left >= s.size()) return String("");
        return String(s.substr(left, right - left));
    }
    void trim() {
        size_t b = s.find_first_not_of(" \t\r\n");
        if (b == std::string::npos) { s.clear(); return; }
        size_t e = s.find_last_not_of(" \t\r\n");
        s = s.substr(b, e - b + 1);
    }
    bool startsWith(const char* prefix) const { return s.rfind(prefix, 0) == 0; }
    char operator[](size_t i) const { return s[i]; }
    String& operator+=(const char* rhs) { if (rhs) s += rhs; return *this; }
    String& operator+=(const String& rhs) { s += rhs.s; return *this; }
    friend String operator+(const String& a, const char* b) { return String(a.s + (b ? b : "")); }
    friend String operator+(const String& a, const String& b) { return String(a.s + b.s); }
    int toInt() const { return std::atoi(s.c_str()); }
};

struct MockEsp {
    void restart() {}
};
inline MockEsp ESP;

struct MockSerial {
    void begin(unsigned long) {}
    void println(const char*) {}
    void print(const char*) {}
};
inline MockSerial Serial;
