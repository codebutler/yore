// An engine (a console, a game, a player) in a process of its own, beside the
// window of the app that started it (process.ts). What it is told comes in on
// its standard input and what it says goes out on its standard output, each
// message a kind and a length, two little-endian words, and its bytes. What it
// prints goes to its log, wherever it prints it. Its
// pictures are in memory both have (descriptor 3): three of them, each the
// engine's to draw in until it is shown and again once the app has taken it.
// It ends when its input does, so never outlives its app.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define ENGINE_PADS 4
#define ENGINE_PAD_AXES 6
/// The first kind of message that is an engine's own, either way.
#define ENGINE_OWN 100

/// The buttons of a pad, as bits, in the order of the web's standard gamepad.
enum {
  ENGINE_PAD_SOUTH,
  ENGINE_PAD_EAST,
  ENGINE_PAD_WEST,
  ENGINE_PAD_NORTH,
  ENGINE_PAD_L1,
  ENGINE_PAD_R1,
  ENGINE_PAD_L2,
  ENGINE_PAD_R2,
  ENGINE_PAD_SELECT,
  ENGINE_PAD_START,
  ENGINE_PAD_L3,
  ENGINE_PAD_R3,
  ENGINE_PAD_UP,
  ENGINE_PAD_DOWN,
  ENGINE_PAD_LEFT,
  ENGINE_PAD_RIGHT,
};

enum { ENGINE_SHIFT = 1, ENGINE_CONTROL = 2, ENGINE_ALT = 4, ENGINE_META = 8 };
enum { ENGINE_POINTER_MOVE, ENGINE_POINTER_DOWN, ENGINE_POINTER_UP };

struct engine_pad {
  bool here;
  uint32_t buttons;
  /// -32767 to 32767; the web's four, then the two triggers.
  int16_t axes[ENGINE_PAD_AXES];
};

/// What the app tells it, on the thread that asks (`engine_hear`). A handler
/// that is not there is not told.
struct engine_ears {
  /// A key, by its USB usage number (page 7). `character`: what it types, 0 for
  /// nothing.
  void (*key)(bool down, bool again, uint32_t usage, uint32_t character, uint32_t modifiers);
  /// `x`, `y`: in the picture, from 0 to 1. `dx`, `dy`: how far the hand moved.
  void (*pointer)(int what, int button, float x, float y, float dx, float dy);
  void (*wheel)(float dx, float dy);
  /// The size the app shows it at, in the screen's pixels.
  void (*size)(uint32_t width, uint32_t height);
  void (*paused)(bool paused);
  /// One of the engine's own; `kind` is less ENGINE_OWN.
  void (*own)(uint32_t kind, const uint8_t *bytes, size_t size);
};

/// Shuts the process in for good, before anything a stranger made is given to
/// it: no network, no other programs, and no files but those below `readable`,
/// to read, and below `writable`, its own (either null: none). What it needs is
/// loaded before. It ends, saying why, where that cannot be done: one with a
/// folder of its own needs a kernel with Landlock (ABI 3, Linux 6.2), and one
/// that only reads goes without its files on a kernel that has none. Threads
/// that run already are shut in too; with some, Landlock has to be ABI 8 (Linux
/// 7.0) for the same. Better than `writable` is to hand the app what is to be
/// kept. Before `engine_open`, whose thread is shut in with it.
void engine_shut_in(const char *readable, const char *writable);

/// Begins to listen.
void engine_open(const struct engine_ears *ears);

/// Hears what was said since. False once the app wants it to end.
bool engine_hear(void);
/// As `engine_hear`, but waits until there is something, or `until`
/// (`engine_now`).
bool engine_wait(double until);
bool engine_paused(void);
const struct engine_pad *engine_pads(void);

/// Seconds, on a clock nobody sets.
double engine_now(void);

/// Memory to draw the next picture in, `width` × `height` of RGBA with nothing
/// between the rows, or null: the app has not taken the ones before, or it is
/// larger than there is room for.
uint8_t *engine_picture(uint32_t width, uint32_t height);
/// Shows what was drawn in it. `aspect`: how wide it is for its height, where
/// its pixels are not square; 0 where they are.
void engine_show(float aspect);

/// Plays `frames` of `channels` beside one another.
void engine_play(uint32_t rate, uint32_t channels, const int16_t *samples, size_t frames);

/// It runs: said once.
void engine_ready(void);
/// Says one of the engine's own messages, in one or two parts.
void engine_say(uint32_t kind, const void *bytes, size_t size, const void *more, size_t more_size);
/// Ends the process, telling the user why.
_Noreturn void engine_fail(const char *format, ...) __attribute__((format(printf, 1, 2)));
