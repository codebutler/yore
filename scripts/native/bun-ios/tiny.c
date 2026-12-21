// A C function linked statically into the iOS Bun template and reached from bun:ffi
// through dlopen(process.execPath).
#include <stdint.h>
__attribute__((visibility("default"), used)) int32_t bi_probe_add(int32_t a, int32_t b) { return a + b; }
__attribute__((visibility("default"), used)) const char *bi_probe_hello(void) { return "hello from a statically linked C function"; }
