#pragma once
#include <cstdint>
#include <cstddef>
#include <cstring>
#include <vector>
#include <deque>
#include <algorithm>

typedef int uart_port_t;
#define UART_NUM_0 0
#define UART_NUM_1 1
#define UART_NUM_2 2

#define UART_PIN_NO_CHANGE (-1)

typedef enum {
    UART_DATA_5_BITS = 0,
    UART_DATA_6_BITS = 1,
    UART_DATA_7_BITS = 2,
    UART_DATA_8_BITS = 3
} uart_word_length_t;

typedef enum {
    UART_PARITY_DISABLE = 0,
    UART_PARITY_EVEN    = 2,
    UART_PARITY_ODD     = 3
} uart_parity_t;

typedef enum {
    UART_STOP_BITS_1   = 1,
    UART_STOP_BITS_1_5 = 2,
    UART_STOP_BITS_2   = 3
} uart_stop_bits_t;

typedef enum {
    UART_HW_FLOWCTRL_DISABLE = 0,
    UART_HW_FLOWCTRL_RTS     = 1,
    UART_HW_FLOWCTRL_CTS     = 2,
    UART_HW_FLOWCTRL_CTS_RTS = 3
} uart_hw_flowcontrol_t;

typedef enum {
    UART_SCLK_DEFAULT = 0
} uart_sclk_t;

#define UART_SIGNAL_INV_DISABLE 0
#define UART_SIGNAL_RXD_INV     (1 << 1)
#define UART_SIGNAL_TXD_INV     (1 << 4)

struct uart_config_t {
    int baud_rate;
    uart_word_length_t data_bits;
    uart_parity_t parity;
    uart_stop_bits_t stop_bits;
    uart_hw_flowcontrol_t flow_ctrl;
    uint8_t rx_flow_ctrl_thresh;
    uart_sclk_t source_clk;
};

struct MockUartPort {
    std::deque<uint8_t> rxQueue;
    std::vector<uint8_t> txBuffer;
    uint32_t inverseMask = 0;
};

inline MockUartPort& uart_mock_port(uart_port_t port) {
    static MockUartPort ports;
    int idx = (port >= 0 && port < 3) ? port : 0;
    return ports[idx];
}

// Test helper: reset RX/TX buffers before a test case
inline void uart_mock_reset(uart_port_t port) {
    auto& p = uart_mock_port(port);
    p.rxQueue.clear();
    p.txBuffer.clear();
}

// Test helper: inject simulated RX bytes (e.g. S.Bus frame or S.Port poll)
inline void uart_mock_push_rx(uart_port_t port, const uint8_t* data, size_t len) {
    auto& p = uart_mock_port(port);
    for (size_t i = 0; i < len; i++) {
        p.rxQueue.push_back(data[i]);
    }
}

// Test helper: inspect bytes transmitted by firmware (e.g. S.Port 0x1B replies)
inline const std::vector<uint8_t>& uart_mock_get_tx(uart_port_t port) {
    return uart_mock_port(port).txBuffer;
}

inline int uart_driver_install(uart_port_t, int, int, int, void*, int) { return 0; }
inline int uart_param_config(uart_port_t, const uart_config_t*) { return 0; }
inline int uart_set_pin(uart_port_t, int, int, int, int) { return 0; }

inline int uart_set_line_inverse(uart_port_t port, uint32_t inverse_mask) {
    uart_mock_port(port).inverseMask = inverse_mask;
    return 0;
}

inline int uart_read_bytes(uart_port_t port, void* buf, uint32_t length, uint32_t) {
    auto& q = uart_mock_port(port).rxQueue;
    uint8_t* out = static_cast<uint8_t*>(buf);
    int count = 0;
    while (!q.empty() && (uint32_t)count < length) {
        out[count++] = q.front();
        q.pop_front();
    }
    return count;
}

inline int uart_write_bytes(uart_port_t port, const void* src, size_t size) {
    auto& tx = uart_mock_port(port).txBuffer;
    const uint8_t* in = static_cast<const uint8_t*>(src);
    tx.insert(tx.end(), in, in + size);
    return (int)size;
}

inline int uart_flush_input(uart_port_t port) {
    uart_mock_port(port).rxQueue.clear();
    return 0;
}

