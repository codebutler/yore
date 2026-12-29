// When a window's last picture was shown. A swap that waits for no display
// answers at once, so without this an app draws as fast as its loop turns: for
// a window nobody sees, for a screen that is off, and faster than a desktop
// that shows it less often. SDL asks for these answers only around a swap that
// waits. They arrive when SDL reads the connection, on the main thread.

#include <stdint.h>

#include <wayland-client.h>

namespace {

struct Frame {
  wl_callback* callback;
};

const wl_callback_listener kShown = {
    .done =
        [](void* data, wl_callback* callback, uint32_t) {
          static_cast<Frame*>(data)->callback = nullptr;
          wl_callback_destroy(callback);
        },
};

}  // namespace

extern "C" {

/// Asks when the picture `surface` commits next is shown. The answer is ended
/// with `yore_wayland_frame_end`, before the connection.
void* yore_wayland_frame_ask(wl_surface* surface) {
  auto* frame = new Frame{wl_surface_frame(surface)};
  if (frame->callback) wl_callback_add_listener(frame->callback, &kShown, frame);
  return frame;
}

int yore_wayland_frame_shown(const void* frame) {
  return static_cast<const Frame*>(frame)->callback ? 0 : 1;
}

void yore_wayland_frame_end(void* data) {
  auto* frame = static_cast<Frame*>(data);
  if (frame->callback) wl_callback_destroy(frame->callback);
  delete frame;
}

}
