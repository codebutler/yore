// Files an app drags out of its window. SDL takes drops but starts no drag,
// so this keeps a seat of its own on SDL's connection: the press that began
// the drag names it to the compositor. Its events come in their own queue,
// read when SDL reads the connection, on the main thread.

#include <pthread.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <atomic>
#include <string>
#include <thread>

#include <wayland-client.h>

namespace {

constexpr char kFiles[] = "text/uri-list";
/// Says the files come from Yore, whose apps move what they are given. Only
/// Yore's desktop keeps other programs from saying so (`server/drag.rs`).
constexpr char kOwn[] = "application/x-yore-files";

struct Drags {
  wl_display* display = nullptr;
  wl_event_queue* queue = nullptr;
  wl_seat* seat = nullptr;
  wl_pointer* pointer = nullptr;
  wl_data_device_manager* manager = nullptr;
  wl_data_device* device = nullptr;
  wl_data_source* source = nullptr;
  /// The source is being dragged now: not yet let go.
  bool dragging = false;
  wl_data_offer* offer = nullptr;
  /// Whether what an offer holds comes from Yore, and whether what is over
  /// a window now (or was dropped there last) does.
  bool offered = false;
  bool own = false;
  uint32_t pressed = 0;
  std::string list;
} drags;

/// How many programs are being told now, a thread each. One that asks and
/// never reads has no more than these.
std::atomic<int> sending = 0;
constexpr int kMostSending = 32;

void send(int descriptor, const std::string& list) {
  if (sending.fetch_add(1) >= kMostSending) {
    sending.fetch_sub(1);
    close(descriptor);
    return;
  }
  // A program may be slow to read, or go away meanwhile.
  std::thread([descriptor, list] {
    sigset_t broken;
    sigemptyset(&broken);
    sigaddset(&broken, SIGPIPE);
    pthread_sigmask(SIG_BLOCK, &broken, nullptr);
    size_t sent = 0;
    while (sent < list.size()) {
      const ssize_t part = write(descriptor, list.data() + sent, list.size() - sent);
      if (part <= 0) break;
      sent += static_cast<size_t>(part);
    }
    close(descriptor);
    sending.fetch_sub(1);
  }).detach();
}

void drop_source() {
  if (drags.source) wl_data_source_destroy(drags.source);
  drags.source = nullptr;
  drags.dragging = false;
}

void drop_offer() {
  if (drags.offer) wl_data_offer_destroy(drags.offer);
  drags.offer = nullptr;
}

const wl_data_source_listener kSource = {
    .target = [](void*, wl_data_source*, const char*) {},
    .send =
        [](void*, wl_data_source*, const char* mime, int32_t descriptor) {
          send(descriptor, strcmp(mime, kFiles) == 0 ? drags.list : std::string());
        },
    .cancelled =
        [](void*, wl_data_source* source) {
          if (source == drags.source) drop_source();
        },
    .dnd_drop_performed =
        [](void*, wl_data_source* source) {
          if (source == drags.source) drags.dragging = false;
        },
    .dnd_finished =
        [](void*, wl_data_source* source) {
          if (source == drags.source) drop_source();
        },
    .action = [](void*, wl_data_source*, uint32_t) {},
};

const wl_data_offer_listener kOffer = {
    .offer =
        [](void*, wl_data_offer*, const char* mime) {
          if (strcmp(mime, kOwn) == 0) drags.offered = true;
        },
    .source_actions = [](void*, wl_data_offer*, uint32_t) {},
    .action = [](void*, wl_data_offer*, uint32_t) {},
};

const wl_data_device_listener kDevice = {
    .data_offer =
        [](void*, wl_data_device*, wl_data_offer* offer) {
          drop_offer();
          drags.offer = offer;
          drags.offered = false;
          wl_data_offer_add_listener(offer, &kOffer, nullptr);
        },
    .enter = [](void*, wl_data_device*, uint32_t, wl_surface*, wl_fixed_t, wl_fixed_t,
                wl_data_offer* offer) {
          const char* desktop = getenv("XDG_CURRENT_DESKTOP");
          const bool kept = desktop && strcmp(desktop, "Yore") == 0;
          drags.own = offer && drags.offered && (kept || drags.dragging);
        },
    // SDL answers the drop; this one only lets go of its half.
    .leave =
        [](void*, wl_data_device*) {
          drop_offer();
          drags.own = false;
        },
    .motion = [](void*, wl_data_device*, uint32_t, wl_fixed_t, wl_fixed_t) {},
    .drop = [](void*, wl_data_device*) {},
    // What is copied is SDL's.
    .selection = [](void*, wl_data_device*, wl_data_offer*) { drop_offer(); },
};

const wl_pointer_listener kPointer = {
    .enter = [](void*, wl_pointer*, uint32_t, wl_surface*, wl_fixed_t, wl_fixed_t) {},
    .leave = [](void*, wl_pointer*, uint32_t, wl_surface*) {},
    .motion = [](void*, wl_pointer*, uint32_t, wl_fixed_t, wl_fixed_t) {},
    .button =
        [](void*, wl_pointer*, uint32_t serial, uint32_t, uint32_t, uint32_t state) {
          drags.pressed = state == WL_POINTER_BUTTON_STATE_PRESSED ? serial : 0;
        },
    .axis = [](void*, wl_pointer*, uint32_t, uint32_t, wl_fixed_t) {},
};

const wl_registry_listener kRegistry = {
    .global =
        [](void*, wl_registry* registry, uint32_t name, const char* interface, uint32_t version) {
          // Version 1 of a pointer has only the events heard above.
          if (!drags.seat && strcmp(interface, wl_seat_interface.name) == 0)
            drags.seat = static_cast<wl_seat*>(
                wl_registry_bind(registry, name, &wl_seat_interface, 1));
          if (!drags.manager && version >= 3 &&
              strcmp(interface, wl_data_device_manager_interface.name) == 0)
            drags.manager = static_cast<wl_data_device_manager*>(
                wl_registry_bind(registry, name, &wl_data_device_manager_interface, 3));
        },
    .global_remove = [](void*, wl_registry*, uint32_t) {},
};

}  // namespace

extern "C" {

/// Follows the seat of SDL's connection. Without one, nothing is dragged out.
void yore_wayland_drags_start(wl_display* display) {
  if (drags.queue) return;
  drags.display = display;
  drags.queue = wl_display_create_queue(display);
  auto* wrapped = static_cast<wl_display*>(wl_proxy_create_wrapper(display));
  if (!drags.queue || !wrapped) return;
  wl_proxy_set_queue(reinterpret_cast<wl_proxy*>(wrapped), drags.queue);
  wl_registry* registry = wl_display_get_registry(wrapped);
  wl_proxy_wrapper_destroy(wrapped);
  wl_registry_add_listener(registry, &kRegistry, nullptr);
  wl_display_roundtrip_queue(display, drags.queue);
  if (!drags.seat || !drags.manager) return;
  drags.pointer = wl_seat_get_pointer(drags.seat);
  wl_pointer_add_listener(drags.pointer, &kPointer, nullptr);
  drags.device = wl_data_device_manager_get_data_device(drags.manager, drags.seat);
  wl_data_device_add_listener(drags.device, &kDevice, nullptr);
  wl_display_flush(display);
}

/// Hears what SDL's last read brought.
void yore_wayland_drags_pump() {
  if (drags.device) wl_display_dispatch_queue_pending(drags.display, drags.queue);
}

/// Whether what is over a window, or was dropped there last, is Yore's.
int yore_wayland_drags_own() { return drags.own ? 1 : 0; }

/// Drags files, as a list of URIs, out of `origin`: 0 when no button is held.
int yore_wayland_drags_begin(wl_surface* origin, const char* list, size_t bytes) {
  yore_wayland_drags_pump();
  if (!drags.device || !drags.pressed) return 0;
  drop_source();
  drags.list.assign(list, bytes);
  drags.source = wl_data_device_manager_create_data_source(drags.manager);
  wl_data_source_add_listener(drags.source, &kSource, nullptr);
  wl_data_source_offer(drags.source, kFiles);
  wl_data_source_offer(drags.source, kOwn);
  wl_data_source_set_actions(drags.source, WL_DATA_DEVICE_MANAGER_DND_ACTION_COPY |
                                               WL_DATA_DEVICE_MANAGER_DND_ACTION_MOVE);
  wl_data_device_start_drag(drags.device, drags.source, origin, nullptr, drags.pressed);
  drags.pressed = 0;
  drags.dragging = true;
  wl_display_flush(drags.display);
  return 1;
}

}
