#include <stdint.h>
#include <string.h>

struct face {
  const char *path;
  const uint8_t *data;
  size_t size;
};
#include "faces.inc"

// A zero-length destination queries the required size. The caller owns its copy.
int32_t calc_read_font(const uint8_t *path, size_t length, uint8_t *dest, size_t capacity) {
  for (size_t i = 0; i < sizeof faces / sizeof faces[0]; i++) {
    const struct face *face = &faces[i];
    if (strlen(face->path) != length || memcmp(face->path, path, length) != 0) continue;
    if (capacity) {
      if (capacity != face->size) return -1;
      memcpy(dest, face->data, capacity);
    }
    return (int32_t)face->size;
  }
  return -1;
}
