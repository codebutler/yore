// The desktop's end of libei: a program that may use the desktop
// (`ConnectToEIS`) gets one end of a connection, and moves a pointer, a
// keyboard and a touch screen of its own over it. Each connection has a thread
// here, which passes on what the program does over a socket that the desktop
// reads, in the desktop's own turn. Over the same socket the desktop says what
// the program has (`struct setup`), as often as that changes; closing it is the
// end of the program's connection too.
//
// Nothing is decided here. A program can do no more with this than send what is
// in `struct said`.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <unistd.h>

#include <libeis.h>

#define EXPORT __attribute__((visibility("default")))

/// The portal's bits.
enum { KEYBOARD = 1, POINTER = 2, TOUCH = 4 };
#define DEVICES 4
#define MOST_REGIONS 64
#define MOST_KEYMAP (16u << 20)

/// What the program does, as eis.ts reads it.
enum kind { MOVE = 1, MOVE_TO, BUTTON, SCROLL, WHEEL, KEY, FINGER, FINGER_UP, LET_GO };
struct said {
  uint32_t kind, number;
  double x, y;
};

struct region {
  uint32_t x, y, width, height;
};

/// What the desktop says first, and again when it changes. Behind it come the
/// regions, and the keymap as text.
struct setup {
  /// What the user allowed.
  uint32_t allowed;
  /// 0 while nothing it does counts: then it has no device at all.
  uint32_t on;
  /// Which of the keymap's layouts is in use.
  uint32_t layout;
  uint32_t regions;
  uint32_t keymap;
};

struct connection {
  struct eis *eis;
  struct eis_client *client;
  struct eis_seat *seat;
  /// Our end of the desktop's socket.
  int desktop;
  /// The capabilities the program asked for.
  uint32_t bound;
  struct setup setup;
  struct region regions[MOST_REGIONS];
  char *keymap;
  struct eis_device *devices[DEVICES];
};

static const enum eis_device_capability CAPABILITIES[] = {
    EIS_DEVICE_CAP_POINTER, EIS_DEVICE_CAP_POINTER_ABSOLUTE, EIS_DEVICE_CAP_BUTTON,
    EIS_DEVICE_CAP_SCROLL,  EIS_DEVICE_CAP_KEYBOARD,         EIS_DEVICE_CAP_TOUCH,
};
#define EACH(name, list) for (size_t name = 0; name < sizeof(list) / sizeof(*(list)); name++)

static bool read_all(int from, void *into, size_t size) {
  for (char *at = into; size;) {
    ssize_t count = recv(from, at, size, 0);
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) return false;
    at += count;
    size -= (size_t)count;
  }
  return true;
}

/// False once the desktop reads no more.
static bool say(struct connection *c, struct said said) {
  const char *at = (const char *)&said;
  for (size_t left = sizeof said; left;) {
    ssize_t count = send(c->desktop, at, left, MSG_NOSIGNAL);
    if (count < 0 && errno == EINTR) continue;
    if (count < 0) return false;
    at += count;
    left -= (size_t)count;
  }
  return true;
}

static bool read_setup(struct connection *c) {
  if (!read_all(c->desktop, &c->setup, sizeof c->setup)) return false;
  if (c->setup.regions > MOST_REGIONS || c->setup.keymap > MOST_KEYMAP) return false;
  if (!read_all(c->desktop, c->regions, c->setup.regions * sizeof *c->regions)) return false;
  free(c->keymap);
  // It ends in a NUL, as a Wayland program is sent it.
  c->keymap = calloc(1, (size_t)c->setup.keymap + 1);
  return c->keymap && read_all(c->desktop, c->keymap, c->setup.keymap);
}

static struct eis_device *new_device(struct connection *c, const char *name, uint32_t wanted) {
  struct eis_device *device = eis_seat_new_device(c->seat);
  eis_device_configure_name(device, name);
  EACH(i, CAPABILITIES)
  if (wanted & c->bound & CAPABILITIES[i]) eis_device_configure_capability(device, CAPABILITIES[i]);
  return device;
}

static void add_regions(struct connection *c, struct eis_device *device) {
  for (uint32_t i = 0; i < c->setup.regions; i++) {
    struct eis_region *region = eis_device_new_region(device);
    eis_region_set_offset(region, c->regions[i].x, c->regions[i].y);
    eis_region_set_size(region, c->regions[i].width, c->regions[i].height);
    eis_region_add(region);
    eis_region_unref(region);
  }
}

static void add_keymap(struct connection *c, struct eis_device *device) {
  if (!c->setup.keymap) return;
  size_t size = (size_t)c->setup.keymap + 1;
  int file = memfd_create("yore-keymap", MFD_CLOEXEC | MFD_ALLOW_SEALING);
  if (file < 0) return;
  size_t written = 0;
  while (written < size) {
    ssize_t count = write(file, c->keymap + written, size - written);
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) break;
    written += (size_t)count;
  }
  struct eis_keymap *keymap = NULL;
  if (written == size && !fcntl(file, F_ADD_SEALS, F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_WRITE))
    keymap = eis_device_new_keymap(device, EIS_KEYMAP_TYPE_XKB, file, size);
  if (keymap) {
    eis_keymap_add(keymap);
    eis_keymap_unref(keymap);
  }
  close(file);
}

/// Takes a device away. Nobody hears any more that what is held on it goes up,
/// so whoever takes one away says LET_GO, which is behind all that it did.
static bool remove_device(struct eis_device **device) {
  if (!*device) return false;
  eis_device_remove(*device);
  *device = eis_device_unref(*device);
  return true;
}

/// Gives the program its devices as they are now. One whose keys were let go,
/// or whose places are others now, is a new one to it, as libei wants that.
/// False once the desktop reads no more.
static bool set_devices(struct connection *c) {
  bool had = false;
  EACH(i, c->devices) had |= remove_device(&c->devices[i]);
  if (had && !say(c, (struct said){LET_GO, 0, 0, 0})) return false;
  if (!c->seat || !c->setup.on) return true;
  uint32_t allowed = c->setup.allowed;
  if (allowed & POINTER) {
    uint32_t both = EIS_DEVICE_CAP_BUTTON | EIS_DEVICE_CAP_SCROLL;
    if (c->bound & EIS_DEVICE_CAP_POINTER)
      c->devices[0] = new_device(c, "Yore pointer", EIS_DEVICE_CAP_POINTER | both);
    if (c->bound & EIS_DEVICE_CAP_POINTER_ABSOLUTE) {
      c->devices[1] = new_device(c, "Yore screens", EIS_DEVICE_CAP_POINTER_ABSOLUTE | both);
      add_regions(c, c->devices[1]);
    }
  }
  if (allowed & KEYBOARD && c->bound & EIS_DEVICE_CAP_KEYBOARD) {
    c->devices[2] = new_device(c, "Yore keyboard", EIS_DEVICE_CAP_KEYBOARD);
    add_keymap(c, c->devices[2]);
  }
  if (allowed & TOUCH && c->bound & EIS_DEVICE_CAP_TOUCH) {
    c->devices[3] = new_device(c, "Yore touch screen", EIS_DEVICE_CAP_TOUCH);
    add_regions(c, c->devices[3]);
  }
  EACH(i, c->devices) {
    if (!c->devices[i]) continue;
    eis_device_add(c->devices[i]);
    eis_device_resume(c->devices[i]);
  }
  if (c->devices[2])
    eis_device_keyboard_send_xkb_modifiers(c->devices[2], 0, 0, 0, c->setup.layout);
  return true;
}

/// The program is there: false for one that does not send, but wants to hear.
static bool greet(struct connection *c, struct eis_client *client) {
  if (c->client || !eis_client_is_sender(client)) return false;
  c->client = eis_client_ref(client);
  eis_client_connect(client);
  c->seat = eis_client_new_seat(client, "yore");
  uint32_t allowed = c->setup.allowed;
  if (allowed & POINTER) {
    eis_seat_configure_capability(c->seat, EIS_DEVICE_CAP_POINTER);
    eis_seat_configure_capability(c->seat, EIS_DEVICE_CAP_POINTER_ABSOLUTE);
    eis_seat_configure_capability(c->seat, EIS_DEVICE_CAP_BUTTON);
    eis_seat_configure_capability(c->seat, EIS_DEVICE_CAP_SCROLL);
  }
  if (allowed & KEYBOARD) eis_seat_configure_capability(c->seat, EIS_DEVICE_CAP_KEYBOARD);
  if (allowed & TOUCH) eis_seat_configure_capability(c->seat, EIS_DEVICE_CAP_TOUCH);
  eis_seat_add(c->seat);
  return true;
}

/// False when it is over.
static bool hear(struct connection *c, struct eis_event *e) {
  // What it did with a device that is gone since.
  struct eis_device *device = eis_event_get_device(e);
  bool has = !device;
  EACH(i, c->devices) has |= c->devices[i] == device;
  if (!has) return true;
  switch (eis_event_get_type(e)) {
  case EIS_EVENT_CLIENT_CONNECT:
    return greet(c, eis_event_get_client(e));
  case EIS_EVENT_CLIENT_DISCONNECT:
    return false;
  case EIS_EVENT_SEAT_BIND: {
    uint32_t bound = 0;
    EACH(i, CAPABILITIES)
    if (eis_event_seat_has_capability(e, CAPABILITIES[i])) bound |= CAPABILITIES[i];
    if (bound == c->bound) return true;
    c->bound = bound;
    return set_devices(c);
  }
  case EIS_EVENT_DEVICE_CLOSED:
    EACH(i, c->devices) if (c->devices[i] == device) remove_device(&c->devices[i]);
    return say(c, (struct said){LET_GO, 0, 0, 0});
  case EIS_EVENT_POINTER_MOTION:
    return say(c, (struct said){MOVE, 0, eis_event_pointer_get_dx(e), eis_event_pointer_get_dy(e)});
  case EIS_EVENT_POINTER_MOTION_ABSOLUTE:
    return say(c, (struct said){MOVE_TO, 0, eis_event_pointer_get_absolute_x(e),
                                eis_event_pointer_get_absolute_y(e)});
  case EIS_EVENT_BUTTON_BUTTON:
    return say(c, (struct said){BUTTON, eis_event_button_get_button(e),
                                eis_event_button_get_is_press(e), 0});
  case EIS_EVENT_SCROLL_DELTA:
    return say(c, (struct said){SCROLL, 0, eis_event_scroll_get_dx(e), eis_event_scroll_get_dy(e)});
  case EIS_EVENT_SCROLL_DISCRETE:
    // A click of a wheel is 120.
    return say(c, (struct said){WHEEL, 0, eis_event_scroll_get_discrete_dx(e) / 120.0,
                                eis_event_scroll_get_discrete_dy(e) / 120.0});
  case EIS_EVENT_KEYBOARD_KEY:
    return say(c, (struct said){KEY, eis_event_keyboard_get_key(e),
                                eis_event_keyboard_get_key_is_press(e), 0});
  case EIS_EVENT_TOUCH_DOWN:
  case EIS_EVENT_TOUCH_MOTION:
    return say(c, (struct said){FINGER, eis_event_touch_get_id(e), eis_event_touch_get_x(e),
                                eis_event_touch_get_y(e)});
  case EIS_EVENT_TOUCH_UP:
    return say(c, (struct said){FINGER_UP, eis_event_touch_get_id(e), 0, 0});
  default:
    return true;
  }
}

static bool hear_all(struct connection *c) {
  eis_dispatch(c->eis);
  bool goes_on = true;
  for (struct eis_event *e; (e = eis_get_event(c->eis));) {
    if (goes_on) goes_on = hear(c, e);
    eis_event_unref(e);
  }
  return goes_on;
}

static void end(struct connection *c) {
  EACH(i, c->devices) if (c->devices[i]) eis_device_unref(c->devices[i]);
  if (c->client) eis_client_disconnect(c->client);
  if (c->seat) eis_seat_unref(c->seat);
  if (c->client) eis_client_unref(c->client);
  if (c->eis) eis_unref(c->eis);
  if (c->desktop >= 0) close(c->desktop);
  free(c->keymap);
  free(c);
}

static void *run(void *data) {
  struct connection *c = data;
  struct pollfd wait[] = {{.fd = eis_get_fd(c->eis), .events = POLLIN},
                          {.fd = c->desktop, .events = POLLIN}};
  bool goes_on = read_setup(c);
  while (goes_on) {
    if (poll(wait, 2, -1) < 0) {
      if (errno != EINTR) break;
      continue;
    }
    // The desktop's word first: what was sent before it no longer counts.
    if (wait[1].revents) {
      goes_on = read_setup(c) && set_devices(c);
    }
    if (goes_on && wait[0].revents) goes_on = hear_all(c);
  }
  end(c);
  return NULL;
}

/// Makes a connection for one program: `ends[0]` is the program's, and `ends[1]`
/// the desktop's, both the caller's to close. Returns 0, or an errno.
EXPORT int yore_eis_open(int32_t *ends) {
  struct connection *c = calloc(1, sizeof *c);
  if (!c) return ENOMEM;
  int desktop[2] = {-1, -1}, program = -1, failed = 0;
  c->desktop = -1;
  c->eis = eis_new(NULL);
  if (!c->eis) failed = ENOMEM;
  if (!failed) {
    eis_log_set_priority(c->eis, EIS_LOG_PRIORITY_WARNING);
    failed = -eis_setup_backend_fd(c->eis);
  }
  if (!failed) {
    program = eis_backend_fd_add_client(c->eis);
    if (program < 0) failed = -program;
  }
  if (!failed && socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, desktop)) failed = errno;
  if (!failed) {
    c->desktop = desktop[0];
    // The runtime's signals are for its own threads.
    sigset_t all, before;
    sigfillset(&all);
    pthread_sigmask(SIG_SETMASK, &all, &before);
    pthread_t thread;
    failed = pthread_create(&thread, NULL, run, c);
    pthread_sigmask(SIG_SETMASK, &before, NULL);
    if (!failed) {
      pthread_detach(thread);
      ends[0] = program;
      ends[1] = desktop[1];
      return 0;
    }
  }
  if (program >= 0) close(program);
  if (desktop[1] >= 0) close(desktop[1]);
  end(c);
  return failed;
}
