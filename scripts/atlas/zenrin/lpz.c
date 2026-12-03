/* Zenrin LPZ bitstream. The caller supplies the declared output capacity. */
#include <stddef.h>
#include <stdint.h>
#include <string.h>

int zenrin_lpz(const uint8_t *src, size_t bytes, uint8_t *dst, size_t size) {
    uint8_t window[2048] = {0};
    memset(window, 0x20, 2031);
    size_t write = 2031, at = 0, out = 0;
    uint32_t bits = 0;
    unsigned available = 0;
    while (out < size) {
        while (available < 16 && at < bytes) {
            bits = (bits << 8) | src[at++];
            available += 8;
        }
        if (!available) return 1;
        unsigned literal = (bits >> (available - 1)) & 1;
        unsigned width = literal ? 9 : 16;
        if (available < width) return 2;
        available -= width;
        unsigned token = bits >> available;
        unsigned index = (token >> 4) & 2047;
        unsigned count = literal ? 1 : (token & 15) + 2;
        if (count > size - out) return 3;
        for (unsigned i = 0; i < count; ++i) {
            uint8_t c = literal ? (uint8_t)token : window[(index + i) & 2047];
            dst[out++] = c;
            window[write] = c;
            write = (write + 1) & 2047;
        }
    }
    return at != bytes || available >= 8 || (bits & ((1u << available) - 1));
}

struct reverse_bits {
    const uint8_t *src;
    size_t remaining;
    uint32_t buffer;
    unsigned count;
};

static int read_bits(struct reverse_bits *bits, unsigned width) {
    while (bits->count < width) {
        if (!bits->remaining) return -1;
        bits->buffer = (bits->buffer << 8) | bits->src[--bits->remaining];
        bits->count += 8;
    }
    bits->count -= width;
    return (bits->buffer >> bits->count) & ((1u << width) - 1);
}

/* CRILAYLA emits bytes in reverse order after a 256-byte literal prefix. */
int zenrin_layla(const uint8_t *src, size_t bytes, uint8_t *dst, size_t size) {
    struct reverse_bits bits = {src, bytes, 0, 0};
    size_t pos = size;
    while (pos) {
        int flag = read_bits(&bits, 1);
        if (flag < 0) return 1;
        if (flag == 0) {
            int literal = read_bits(&bits, 8);
            if (literal < 0) return 2;
            dst[--pos] = (uint8_t)literal;
        } else {
            int index = read_bits(&bits, 13);
            if (index < 0 || (size_t)index + 3 > size - pos) return 3;
            size_t length = 3;
            const unsigned widths[] = {2, 3, 5, 8};
            for (unsigned i = 0;;) {
                unsigned width = widths[i];
                int extra = read_bits(&bits, width);
                if (extra < 0) return 4;
                length += (unsigned)extra;
                if (length > pos) return 5;
                if ((unsigned)extra != (1u << width) - 1) break;
                if (i < 3) ++i;
            }
            while (length--) {
                --pos;
                dst[pos] = dst[pos + index + 3];
            }
        }
    }
    return 0;
}
