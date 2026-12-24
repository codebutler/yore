// Files an app drags out of its window, and those dropped on it. SDL starts
// no drag, so this keeps a seat of its own on SDL's connection: the press that
// began the drag names it to the compositor. Its events come in their own
// queue, read when SDL reads the connection, on the main thread.
//
// SDL tells of a drop, but seldom rightly of its files. It asks for them only
// then, holds the main thread, and gives up after 14 ms: a program that is busy
// is too late, and a drag from one window of this program to another always is,
// since the thread that waits is the one that would answer. (It also reads the
// text a program gives beside its files.) So they are asked for here, as soon as
// the drag comes over a window, and nothing waits for the answer.

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/eventfd.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <deque>
#include <memory>
#include <string>
#include <thread>

#include <wayland-client.h>

namespace {

constexpr char kFiles[] = "text/uri-list";
/// Says the files come from Yore, whose apps move what they are given. Only
/// Yore's desktop keeps other programs from saying so (`server/drag.rs`).
constexpr char kOwn[] = "application/x-yore-files";
/// A sandboxed program's files, by names of the portal's (SDL asks it).
constexpr char kPortal[] = "application/vnd.portal.filetransfer";

/// What SDL also takes, as text (`Wayland_GetTextMimeTypes`).
constexpr const char* kTexts[] = {"text/plain;charset=utf-8", "text/plain", "TEXT", "UTF8_STRING",
                                  "STRING"};

/// `yore_wayland_drop_state`.
constexpr int kWaiting = 0, kTold = 1, kNever = 2;

/// The files of a drag over a window.
struct Told {
  std::atomic<int> state = kWaiting;
  /// Whole once `state` is kTold.
  std::string list;
  bool own = false;
  bool portal = false;
};

/// A drag that is no longer over a window of this program: files let go there
/// (`told`), or gone on, or no files. There is one for each time that SDL says
/// so, and in that order, so the two are the same drag.
struct Ended {
  const wl_surface* surface;
  std::shared_ptr<Told> told;
};

/// SDL says of each that it ended, and no drag passes more windows in a turn.
constexpr size_t kMostEnded = 64;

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
  /// What the offer has: text, files, Yore's own, a portal's.
  bool text = false;
  bool files = false;
  bool offered = false;
  bool portal = false;
  /// The files over a window now.
  std::shared_ptr<Told> over;
  /// Whether a drag is over one, of files or not, and whether SDL takes it.
  bool is_over = false;
  bool is_taken = false;
  /// The window SDL names when it ends: of what SDL does not take, still the
  /// one before.
  const wl_surface* under = nullptr;
  /// Those whose end SDL has not told of yet.
  std::deque<Ended> ended;
  /// Readable once an answer came (an eventfd).
  int wake = -1;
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

/// The same for how many are being asked, each no longer than this. A program
/// may only just be writing what it gives.
std::atomic<int> asking = 0;
constexpr int kMostAsking = 16;
constexpr std::chrono::seconds kPatience{10};
constexpr size_t kMostListed = 16 << 20;

/// Reads the list to its end; false when that did not come.
bool read_list(int from, std::string& list) {
  const auto until = std::chrono::steady_clock::now() + kPatience;
  char part[4096];
  for (;;) {
    const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(
        until - std::chrono::steady_clock::now());
    if (left.count() <= 0) return false;
    pollfd ready{from, POLLIN, 0};
    const int count = poll(&ready, 1, static_cast<int>(left.count()));
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) return false;
    const ssize_t length = read(from, part, sizeof(part));
    if (length < 0 && errno == EINTR) continue;
    if (length == 0) return true;
    if (length < 0 || list.size() + static_cast<size_t>(length) > kMostListed) return false;
    list.append(part, static_cast<size_t>(length));
  }
}

void ask(wl_data_offer* offer, const std::shared_ptr<Told>& told) {
  int ends[2];
  if (asking.load() >= kMostAsking || pipe2(ends, O_CLOEXEC) != 0) {
    told->state = kNever;
    return;
  }
  wl_data_offer_receive(offer, kFiles, ends[1]);
  wl_display_flush(drags.display);
  close(ends[1]);
  asking.fetch_add(1);
  std::thread([from = ends[0], told, wake = drags.wake] {
    const bool whole = read_list(from, told->list);
    close(from);
    told->state = whole ? kTold : kNever;
    asking.fetch_sub(1);
    const uint64_t one = 1;
    [[maybe_unused]] const ssize_t woken = write(wake, &one, sizeof(one));
  }).detach();
}

/// What was over a window was let go there, or went on. (Of what it does not
/// take, SDL says only the latter.)
void end_over(bool let_go) {
  if (drags.is_over && drags.under && (!let_go || drags.is_taken)) {
    if (drags.ended.size() >= kMostEnded) drags.ended.pop_front();
    drags.ended.push_back({drags.under, let_go ? drags.over : nullptr});
  }
  drags.over.reset();
  drags.is_over = false;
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
          if (strcmp(mime, kFiles) == 0) drags.files = true;
          if (strcmp(mime, kOwn) == 0) drags.offered = true;
          if (strcmp(mime, kPortal) == 0) drags.portal = true;
          for (const char* text : kTexts)
            if (strcmp(mime, text) == 0) drags.text = true;
        },
    .source_actions = [](void*, wl_data_offer*, uint32_t) {},
    .action = [](void*, wl_data_offer*, uint32_t) {},
};

const wl_data_device_listener kDevice = {
    .data_offer =
        [](void*, wl_data_device*, wl_data_offer* offer) {
          drop_offer();
          drags.offer = offer;
          drags.text = drags.files = drags.offered = drags.portal = false;
          wl_data_offer_add_listener(offer, &kOffer, nullptr);
        },
    .enter =
        [](void*, wl_data_device*, uint32_t, wl_surface* surface, wl_fixed_t, wl_fixed_t,
           wl_data_offer* offer) {
          end_over(false);
          drags.is_over = offer && offer == drags.offer;
          // (One that was closed meanwhile is no surface.)
          if (!surface || !drags.is_over) {
            drags.under = nullptr;
            return;
          }
          drags.is_taken = drags.files || drags.portal || drags.text;
          if (drags.is_taken) drags.under = surface;
          if (!drags.files) return;
          const char* desktop = getenv("XDG_CURRENT_DESKTOP");
          const bool kept = desktop && strcmp(desktop, "Yore") == 0;
          auto told = std::make_shared<Told>();
          told->own = drags.offered && (kept || drags.dragging);
          told->portal = drags.portal;
          drags.over = told;
          if (drags.offered && drags.dragging) {
            told->list = drags.list;
            told->state = kTold;
          } else {
            ask(offer, told);
          }
        },
    // SDL answers the drop; this one only lets go of its half.
    .leave =
        [](void*, wl_data_device*) {
          end_over(false);
          drop_offer();
        },
    .motion = [](void*, wl_data_device*, uint32_t, wl_fixed_t, wl_fixed_t) {},
    .drop = [](void*, wl_data_device*) { end_over(true); },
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
  drags.wake = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
  drags.pointer = wl_seat_get_pointer(drags.seat);
  wl_pointer_add_listener(drags.pointer, &kPointer, nullptr);
  drags.device = wl_data_device_manager_get_data_device(drags.manager, drags.seat);
  wl_data_device_add_listener(drags.device, &kDevice, nullptr);
  wl_display_flush(display);
}

/// Hears what SDL's last read brought.
void yore_wayland_drags_pump() {
  if (!drags.device) return;
  uint64_t answers;
  [[maybe_unused]] const ssize_t heard = read(drags.wake, &answers, sizeof(answers));
  wl_display_dispatch_queue_pending(drags.display, drags.queue);
}

/// Readable when a list came; -1 without a seat.
int yore_wayland_drags_descriptor() { return drags.wake; }

/// The window of `surface` closes: nothing that was let go on it is another's,
/// which may get the same address.
void yore_wayland_drags_forget(const wl_surface* surface) {
  if (drags.under == surface) {
    drags.over.reset();
    drags.under = nullptr;
  }
  std::erase_if(drags.ended, [surface](const Ended& each) { return each.surface == surface; });
}

/// What came of the first drag that ended over `surface`: 2 with the `drop` of
/// files it was (the caller's to end), 1 when it went on or was of no files, 0
/// when it did not end yet (SDL heard first), -1 when there is none. To be asked
/// as SDL says of each that it ended, and in that order.
int yore_wayland_drop_take(const wl_surface* surface, void** drop) {
  for (auto at = drags.ended.begin(); at != drags.ended.end(); ++at) {
    if (at->surface != surface) continue;
    const std::shared_ptr<Told> told = std::move(at->told);
    drags.ended.erase(at);
    if (!told) return 1;
    *drop = new std::shared_ptr<Told>(told);
    return 2;
  }
  return drags.is_over && drags.under == surface ? 0 : -1;
}

/// 0 while its list is waited for, 1 once `list` is all of it, 2 when it will
/// not come. `own`: the files are Yore's; `portal`: they have other names there.
int yore_wayland_drop_state(const void* drop, const char** list, size_t* bytes, int* own,
                            int* portal) {
  const Told& told = **static_cast<const std::shared_ptr<Told>*>(drop);
  const int state = told.state;
  *own = told.own ? 1 : 0;
  *portal = told.portal ? 1 : 0;
  *list = state == kTold ? told.list.data() : nullptr;
  *bytes = state == kTold ? told.list.size() : 0;
  return state;
}

void yore_wayland_drop_end(void* drop) { delete static_cast<std::shared_ptr<Told>*>(drop); }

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
