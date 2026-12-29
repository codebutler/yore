// Doom in a process of its own (engine.h):
//   doom <folder of WADs> <folder of its settings and saved games> <argument>…
//
// Its source is the one the browser's Doom is built from (vendor/doom), as it
// is. What of the system that asks for is here and beside this: the window it
// is in (screen.c), its sound (sound.c), the keyboard, the mouse and the
// controllers, and the one socket its match goes through, which the app holds.
//
// It hears, besides what every engine does: 0, the socket is open; 1, bytes
// that came through it; 2, it closed. It says: 0, the address to open one to;
// 1, bytes to send.
#include "config.h"

#include "d_event.h"
#include "doomkeys.h"
#include "doomtype.h"
#include "i_cdmus.h"
#include "i_endoom.h"
#include "i_input.h"
#include "i_joystick.h"
#include "i_sound.h"
#include "i_system.h"
#include "i_timer.h"
#include "i_video.h"
#include "m_argv.h"
#include "m_config.h"
#include "m_controls.h"
#include "m_misc.h"
#include "opl.h"

#include "emscripten.h"
#include "port.h"

#include "../engine.h"

#include <limits.h>
#include <stdio.h>
#include <unistd.h>

enum { HEAR_OPEN, HEAR_BYTES, HEAR_CLOSED };
enum { SAY_OPEN, SAY_BYTES };

void D_DoomMain(void);
extern boolean menuactive;

// ── The program ──────────────────────────────────────────────────────────

static char saves[PATH_MAX];
static void (*frame)(void);
static double began;
/// The app wants it to end; and it is at that.
static bool ending, quitting;
/// Nobody answers it any more: what it still waits for runs out at once.
static uint32_t hurried;

uint32_t SDL_GetTicks(void) { return (uint32_t)((engine_now() - began) * 1000) + hurried; }

char *SDL_GetPrefPath(const char *organisation, const char *program) {
  (void)organisation;
  (void)program;
  return strdup(saves);
}

/// Where it writes what it reads back at once, each song among it. It says /tmp
/// itself, where this may not write, and where another Doom's song would be.
char *M_TempFile(const char *name) { return M_StringJoin(saves, name, NULL); }

/// Ends as it does when it is told to in its menu: its settings are kept, and
/// the others in its match are told.
static void end(void) {
  if (!ending || quitting) return;
  quitting = true;
  I_Quit();
}

static void hear(void) {
  if (!engine_hear()) ending = true;
}

void emscripten_sleep(unsigned ms) {
  if (ending) {
    hurried += 50 + ms;
    end();
    return;
  }
  double until = engine_now() + ms / 1000.0;
  do {
    if (!engine_wait(until)) ending = true;
  } while (!ending && engine_now() < until);
  end();
}

void emscripten_set_main_loop(void (*each)(void), int rate, int forever) {
  (void)rate;
  (void)forever;
  frame = each;
}
void emscripten_cancel_main_loop(void) {}
void emscripten_force_exit(int code) { exit(code); }

// ── The keyboard and the mouse ───────────────────────────────────────────

#define EVENTS 256
static SDL_Event events[EVENTS];
static unsigned events_read, events_written;
static uint32_t modifiers;
static float mouse_x, mouse_y, moved_x, moved_y;

static void add_event(SDL_Event event) {
  if (events_written - events_read < EVENTS) events[events_written++ % EVENTS] = event;
}

int next_event(SDL_Event *event) {
  if (events_read == events_written) return 0;
  *event = events[events_read++ % EVENTS];
  return 1;
}

void mouse_place(float *x, float *y) {
  *x = mouse_x;
  *y = mouse_y;
}

int SDL_GetModState(void) { return modifiers & ENGINE_SHIFT ? KMOD_SHIFT : 0; }

uint32_t SDL_GetRelativeMouseState(int *x, int *y) {
  // The rest of a pixel is kept for the next time.
  int whole_x = (int)moved_x, whole_y = (int)moved_y;
  moved_x -= (float)whole_x;
  moved_y -= (float)whole_y;
  if (x) *x = whole_x;
  if (y) *y = whole_y;
  return 0;
}

static void on_key(bool down, bool again, uint32_t usage, uint32_t character, uint32_t held) {
  (void)again;
  modifiers = held;
  add_event((SDL_Event){
      .type = down ? SDL_KEYDOWN : SDL_KEYUP,
      .key.keysym = {.scancode = (int)usage, .sym = (int)character},
  });
}

static void on_pointer(int what, int button, float x, float y, float dx, float dy) {
  // The web's buttons are left, middle, right; and so are SDL's, from 1.
  mouse_x = x;
  mouse_y = y;
  moved_x += dx;
  moved_y += dy;
  add_event((SDL_Event){
      .type = what == ENGINE_POINTER_DOWN ? SDL_MOUSEBUTTONDOWN
              : what == ENGINE_POINTER_UP ? SDL_MOUSEBUTTONUP
                                          : SDL_MOUSEMOTION,
      .button.button = (unsigned)button + 1,
  });
}

static void on_wheel(float dx, float dy) {
  (void)dx;
  if (dy) add_event((SDL_Event){.type = SDL_MOUSEWHEEL, .wheel.y = dy < 0 ? 1 : -1});
}

extern void I_HandleKeyboardEvent(SDL_Event *event);
extern void I_HandleMouseEvent(SDL_Event *event);

void I_StartFrame(void) {}

void I_StartTic(void) {
  hear();
  end();
  if (!I_VideoBuffer) return;
  for (SDL_Event event; next_event(&event);) {
    if (event.type == SDL_KEYDOWN || event.type == SDL_KEYUP) I_HandleKeyboardEvent(&event);
    else if (event.type != SDL_MOUSEMOTION && usemouse) I_HandleMouseEvent(&event);
  }
  if (usemouse) I_ReadMouse();
  if (joywait < (unsigned)I_GetTime()) I_UpdateJoystick();
}

// ── The controllers ──────────────────────────────────────────────────────

/// The buttons of the one Doom knows, as bits.
enum { JOY_FIRE, JOY_STRAFE, JOY_SPEED, JOY_USE, JOY_BEFORE, JOY_NEXT, JOY_MENU, JOY_MAP };

void I_BindJoystickVariables(void) {}
void I_ShutdownJoystick(void) {}

/// After its settings are read: which of a pad's buttons is what, is said here.
void I_InitJoystick(void) {
  joybfire = JOY_FIRE;
  joybstrafe = JOY_STRAFE;
  joybspeed = JOY_SPEED;
  joybuse = JOY_USE;
  joybstrafeleft = joybstraferight = joybjump = -1;
  joybprevweapon = JOY_BEFORE;
  joybnextweapon = JOY_NEXT;
  joybmenu = JOY_MENU;
  joybautomap = JOY_MAP;
}

static int way(int value) { return value < -12000 ? -1 : value > 12000 ? 1 : 0; }

void I_UpdateJoystick(void) {
  static bool was_here;
  uint32_t held = 0;
  int left_x = 0, left_y = 0, right_x = 0;
  bool here = false;
  for (int each = 0; each < ENGINE_PADS; each++) {
    const struct engine_pad *pad = &engine_pads()[each];
    if (!pad->here) continue;
    here = true;
    held |= pad->buttons;
    if (!left_x) left_x = way(pad->axes[0]);
    if (!left_y) left_y = way(pad->axes[1]);
    if (!right_x) right_x = way(pad->axes[2]);
  }
  // One that is gone lets go of what it held.
  if (!here && !was_here) return;
  was_here = here;
#define HELD(button) (held >> ENGINE_PAD_##button & 1)
  int cross_x = HELD(RIGHT) - HELD(LEFT), cross_y = HELD(DOWN) - HELD(UP);
  uint32_t buttons = HELD(L2) << JOY_SPEED | HELD(L1) << JOY_BEFORE | HELD(R1) << JOY_NEXT |
                     HELD(START) << JOY_MENU | HELD(SELECT) << JOY_MAP;
  // In its menu the lower button chooses and the right one goes back.
  if (menuactive) buttons |= HELD(SOUTH) << JOY_FIRE | HELD(EAST) << JOY_USE;
  else buttons |= (HELD(R2) | HELD(WEST)) << JOY_FIRE | HELD(SOUTH) << JOY_USE;
  int turn = right_x ? right_x : cross_x;
  D_PostEvent(&(event_t){
      .type = ev_joystick,
      .data1 = (int)buttons,
      .data2 = menuactive && left_x ? left_x : turn,
      .data3 = left_y ? left_y : cross_y,
      .data4 = menuactive ? 0 : left_x,
  });
}

// ── The socket ───────────────────────────────────────────────────────────

enum { CONNECTING, OPEN, CLOSED = 3 };
static uint16_t socket_state = CONNECTING;
static EM_BOOL (*on_socket_open)(int, const EmscriptenWebSocketOpenEvent *, void *);
static EM_BOOL (*on_socket_close)(int, const EmscriptenWebSocketCloseEvent *, void *);
static EM_BOOL (*on_socket_bytes)(int, const EmscriptenWebSocketMessageEvent *, void *);

void emscripten_websocket_init_create_attributes(EmscriptenWebSocketCreateAttributes *attributes) {
  *attributes = (EmscriptenWebSocketCreateAttributes){0};
}
int emscripten_websocket_new(EmscriptenWebSocketCreateAttributes *attributes) {
  socket_state = CONNECTING;
  engine_say(SAY_OPEN, attributes->url, strlen(attributes->url), NULL, 0);
  return 1;
}
int emscripten_websocket_get_ready_state(int socket, uint16_t *state) { return (void)socket, *state = socket_state, 0; }
int emscripten_websocket_send_binary(int socket, void *bytes, uint32_t size) {
  (void)socket;
  if (socket_state != OPEN) return -1;
  engine_say(SAY_BYTES, bytes, size, NULL, 0);
  return 0;
}
int emscripten_websocket_set_onopen_callback(int socket, void *data,
    EM_BOOL (*heard)(int, const EmscriptenWebSocketOpenEvent *, void *)) {
  return (void)socket, (void)data, on_socket_open = heard, 0;
}
int emscripten_websocket_set_onclose_callback(int socket, void *data,
    EM_BOOL (*heard)(int, const EmscriptenWebSocketCloseEvent *, void *)) {
  return (void)socket, (void)data, on_socket_close = heard, 0;
}
int emscripten_websocket_set_onerror_callback(int socket, void *data,
    EM_BOOL (*heard)(int, const EmscriptenWebSocketErrorEvent *, void *)) {
  return (void)socket, (void)data, (void)heard, 0;
}
int emscripten_websocket_set_onmessage_callback(int socket, void *data,
    EM_BOOL (*heard)(int, const EmscriptenWebSocketMessageEvent *, void *)) {
  return (void)socket, (void)data, on_socket_bytes = heard, 0;
}

static void on_told(uint32_t kind, const uint8_t *bytes, size_t size) {
  if (kind == HEAR_OPEN) {
    socket_state = OPEN;
    if (on_socket_open) on_socket_open(0, &(EmscriptenWebSocketOpenEvent){.socket = 1}, NULL);
  } else if (kind == HEAR_BYTES && size >= 4 && on_socket_bytes) {
    // Each begins with whom it is from.
    on_socket_bytes(0, &(EmscriptenWebSocketMessageEvent){.socket = 1, .data = (uint8_t *)bytes,
                                                          .numBytes = (uint32_t)size}, NULL);
  } else if (kind == HEAR_CLOSED) {
    socket_state = CLOSED;
    if (on_socket_close) on_socket_close(0, &(EmscriptenWebSocketCloseEvent){.socket = 1, .wasClean = 1}, NULL);
  }
}

// ── What it does without ─────────────────────────────────────────────────

/// No page of text as it ends: its window goes with it.
void I_Endoom(byte *page) { (void)page; }
void I_InitTimidityConfig(void) {}
char *music_pack_path = "";
char *timidity_cfg_path = "";

/// The PC's own speaker, MIDI of the system's, and recordings instead of it.
static boolean no_sound(boolean prefix) { return (void)prefix, false; }
static boolean no_music(void) { return false; }
sound_module_t sound_pcsound_module = {.Init = no_sound};
music_module_t music_sdl_module = {.Init = no_music};
music_module_t music_pack_module = {.Init = no_music};

// ── ──────────────────────────────────────────────────────────────────────

int main(int count, char **words) {
  if (count < 3) return 2;
  began = engine_now();
  char *folder = realpath(words[2], NULL);
  if (!folder || snprintf(saves, sizeof saves, "%s/", folder) >= (int)sizeof saves)
    engine_fail("Its folder of saved games is not there");
  if (chdir(words[1])) engine_fail("Its folder of WADs is not there");
  engine_shut_in(".", folder);
  engine_open(&(struct engine_ears){
      .key = on_key, .pointer = on_pointer, .wheel = on_wheel, .size = show_size, .own = on_told});
  myargc = count - 2;
  myargv = words + 2;
  // It asks whether its settings lie beside the program, and wants a place.
  M_SetExeDir();
  D_DoomMain();
  while (frame) {
    if (engine_paused()) emscripten_sleep(100);
    else frame();
  }
  return 0;
}
