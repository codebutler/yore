#pragma once
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** One finished drawing-buffer picture owned by `yore-native` (`webgl.rs`).
 * The texture is written by ANGLE's command queue; `event` reaches `value`
 * once that work has executed, so a consumer on another queue waits on the
 * GPU, never the CPU. `texture` and `event` are borrowed Metal objects kept
 * alive until `yw_frame_release(handle)` is called. */
typedef struct YoreWebGLFrame {
  void *handle;
  void *texture;
  void *event;
  uint64_t value;
  uint8_t opaque;
} YoreWebGLFrame;

const char *yw_error(void);
/** Take the surface's newest published frame into `*out`.
 * Returns 1 when a frame was written (caller owns `out->handle`), 0 when
 * nothing new arrived since the last take, or -1 on error (see `yw_error()`). */
int32_t yw_surface_take_frame(uint32_t surface, YoreWebGLFrame *out);
void yw_frame_release(void *handle);

#ifdef __cplusplus
}
#endif
