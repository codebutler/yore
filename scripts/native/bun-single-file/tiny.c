// A tiny static library for the single-file probe: one integer function,
// one string function and one table read, so a call proves the code and its
// data both came from the executable's own image.
#include <stdint.h>
__attribute__((visibility("default"))) int32_t bs_tiny_add(int32_t a, int32_t b) { return a + b; }
static const char hello[] = "hello from a statically linked library";
__attribute__((visibility("default"))) const char *bs_tiny_hello(void) { return hello; }
static const uint32_t table[4] = {0xdeadbeef, 0x01020304, 0xcafef00d, 42};
__attribute__((visibility("default"))) uint32_t bs_tiny_table(uint32_t i) { return table[i & 3]; }
// Never exported or referenced: dead-stripping must drop it.
__attribute__((visibility("default"))) uint32_t bs_tiny_unused(void) { return 7; }
