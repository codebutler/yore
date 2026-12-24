// A WASM-4 console: one cartridge, on Wasmtime, in this process.
//
//   wasm4
//
// The cartridge comes as a message (HEAR_CARTRIDGE), its disk before it. A
// cartridge is a stranger's program. It is compiled to machine code that keeps
// to the memory it is given, one page of it; it has the console's own calls and
// no others, which look at every address it names; and the process itself, which
// has no files and no network, ends when a turn of it takes longer than anybody
// waits.
//
// What it draws and what it sounds like is the console's own code (wasm4's
// runtimes/native: framebuffer.c, apu.c). When it does it is as in
// sdk/platform/vendors/wasm4-runtime.ts, whose saved states it reads and which
// reads its: two players of a match may have one each.
#include "engine.h"

#include <errno.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <wasmtime.h>

#include "framebuffer.h"
// Its channels are its own, and are to fall silent with the cartridge. Its
// clock has the name of the system's.
#define time apu_time
#include "apu.c"
#undef time

enum { PAGE = 65536, DISK = 1024, FONT_SIZE = 8 };
enum { RATE = 44100, FRAMES = RATE / 60 };
/// No turn of a cartridge takes this long, seconds.
#define PATIENCE 10

enum { HEAR_DISK, HEAR_CARTRIDGE, HEAR_INPUT, HEAR_RESTART, HEAR_KEEP_STATE, HEAR_STATE, HEAR_NEW_DISK, HEAR_NETPLAY };
enum { SAY_DISK, SAY_STATE, SAY_TRACE, SAY_TROUBLE, SAY_RESTARTED };

/// Where things are in its memory.
enum { PALETTE = 0x04, DRAW_COLORS = 0x14, GAMEPADS = 0x16, MOUSE = 0x1a, FLAGS = 0x1f, NETPLAY = 0x20, PIXELS = 0xa0 };

static wasm_engine_t *engine;
static wasmtime_module_t *cartridge;
static wasmtime_store_t *store;
static wasmtime_instance_t instance;
static uint8_t *memory;
static bool playing;

static uint8_t disk[DISK];
static size_t disk_size;
static uint8_t netplay;
/// What is held, and what was pressed since the last turn, however shortly.
static struct input {
  uint8_t pads[4], buttons;
  int16_t x, y;
} held = {.x = 0x7fff, .y = 0x7fff}, pressed;

// ── Its time ─────────────────────────────────────────────────────────────

/// When the turn began that is on, in ms; 0: none is.
static _Atomic int64_t turn;

static int64_t clock_ms(void) { return (int64_t)(engine_now() * 1000) + 1; }

static void *watch(void *unused) {
  (void)unused;
  for (;;) {
    nanosleep(&(struct timespec){.tv_nsec = 250 * 1000 * 1000}, NULL);
    int64_t began = atomic_load(&turn);
    if (began && clock_ms() - began > PATIENCE * 1000) engine_fail("The cartridge no longer answers");
  }
}

// ── Trouble ──────────────────────────────────────────────────────────────

/// The cartridge plays no more; it can be started again.
static void trouble(const char *text, size_t size) {
  playing = false;
  engine_say(SAY_TROUBLE, text, size, NULL, 0);
}

/// True: it went well. Takes both.
static bool well(wasmtime_error_t *error, wasm_trap_t *trap) {
  if (!error && !trap) return true;
  wasm_byte_vec_t text;
  if (error) {
    wasmtime_error_message(error, &text);
    wasmtime_error_delete(error);
  } else {
    wasm_trap_message(trap, &text);
    wasm_trap_delete(trap);
  }
  // One line of it: the first, or the reason that stands below the places in
  // the cartridge where it happened.
  static const char REASON[] = "wasm trap: ";
  const char *line = text.data, *end = text.data + text.size;
  const char *reason = memmem(text.data, text.size, REASON, sizeof REASON - 1);
  if (reason) line = reason + sizeof REASON - 1;
  size_t size = 0;
  while (line + size < end && line[size] && line[size] != '\n') size++;
  trouble(line, size);
  wasm_byte_vec_delete(&text);
  return false;
}

static wasm_trap_t *out_of_bounds(void) { return wasmtime_trap_new_code(WASMTIME_TRAP_CODE_MEMORY_OUT_OF_BOUNDS); }

// ── The console's calls ──────────────────────────────────────────────────

/// What the cartridge gives a call: whole numbers, all of them.
#define NUMBER(at) (words[at].of.i32)
#define ADDRESS(at) ((uint32_t)words[at].of.i32)

static bool inside(uint32_t address, int64_t size) { return size >= 0 && (int64_t)address + size <= PAGE; }

/// Far outside the picture is as good as further: what is added to it still
/// is a number.
static int near(int64_t at) { return at < -100000 ? -100000 : at > 100000 ? 100000 : (int)at; }
static int length_of(int at, int size) { return near((int64_t)at + size) - near(at); }

/// Draws a picture out of its memory, if all of what is seen of it is in there.
static bool draw(uint32_t address, int x, int y, int width, int height, int from_x, int from_y, int stride, int flags) {
  const bool turned = flags & 8;
  const int64_t left = turned ? y : x, top = turned ? x : y;
  const int64_t across0 = left < 0 ? -left : 0, down0 = top < 0 ? -top : 0;
  const int64_t across1 = left + width > 160 ? 160 - left : width, down1 = top + height > 160 ? 160 - top : height;
  if (across0 >= across1 || down0 >= down1) return true;
  const bool flip_x = !!(flags & 2) != turned, flip_y = flags & 4;
  const int64_t xs[] = {flip_x ? width - across1 : across0, flip_x ? width - across0 - 1 : across1 - 1};
  const int64_t ys[] = {flip_y ? height - down1 : down0, flip_y ? height - down0 - 1 : down1 - 1};
  for (int at = 0; at < 4; at++) {
    int64_t row = from_y + ys[at / 2], column = from_x + xs[at % 2];
    // Neither product nor sum is larger than it can be for a byte of a page.
    if (row > PAGE * 8 || row < -PAGE * 8 || column > PAGE * 8 || column < -PAGE * 8) return false;
    int64_t pixel = row * stride + column;
    if (pixel < 0 || pixel > PAGE * 8 || !inside(address, (pixel >> (flags & 1 ? 2 : 3)) + 1)) return false;
  }
  w4_framebufferBlit(memory + address, x, y, width, height, from_x, from_y, stride, flags & 1, flags & 2, flip_y, turned);
  return true;
}

typedef wasm_trap_t *call(void *, wasmtime_caller_t *, const wasmtime_val_t *, size_t, wasmtime_val_t *, size_t);
#define CALL(name)                                                                                           \
  static wasm_trap_t *name(void *unused, wasmtime_caller_t *caller, const wasmtime_val_t *words, size_t count, \
                           wasmtime_val_t *answer, size_t answers) {                                         \
    (void)unused, (void)caller, (void)count, (void)answer, (void)answers;
#define DONE   \
  return NULL; \
  }

CALL(on_blit)
  if (!draw(ADDRESS(0), NUMBER(1), NUMBER(2), NUMBER(3), NUMBER(4), 0, 0, NUMBER(3), NUMBER(5))) return out_of_bounds();
DONE
CALL(on_blit_sub)
  if (!draw(ADDRESS(0), NUMBER(1), NUMBER(2), NUMBER(3), NUMBER(4), NUMBER(5), NUMBER(6), NUMBER(7), NUMBER(8)))
    return out_of_bounds();
DONE
CALL(on_line) w4_framebufferLine(NUMBER(0), NUMBER(1), NUMBER(2), NUMBER(3)); DONE
CALL(on_hline) w4_framebufferHLine(near(NUMBER(0)), NUMBER(1), length_of(NUMBER(0), NUMBER(2))); DONE
CALL(on_vline) w4_framebufferVLine(NUMBER(0), near(NUMBER(1)), length_of(NUMBER(1), NUMBER(2))); DONE
CALL(on_oval) w4_framebufferOval(NUMBER(0), NUMBER(1), NUMBER(2), NUMBER(3)); DONE
CALL(on_rect)
  w4_framebufferRect(near(NUMBER(0)), near(NUMBER(1)), length_of(NUMBER(0), NUMBER(2)), length_of(NUMBER(1), NUMBER(3)));
DONE

/// How long the text at `address` is, at most to the end of its memory.
static size_t text_length(uint32_t address) {
  return address < PAGE ? strnlen((const char *)memory + address, PAGE - address) : 0;
}

CALL(on_text)
  if (!inside(ADDRESS(0), 0)) return out_of_bounds();
  w4_framebufferTextUtf8(memory + ADDRESS(0), (int)text_length(ADDRESS(0)), NUMBER(1), NUMBER(2));
DONE
CALL(on_text_utf8)
  if (!inside(ADDRESS(0), NUMBER(1))) return out_of_bounds();
  w4_framebufferTextUtf8(memory + ADDRESS(0), NUMBER(1), NUMBER(2), NUMBER(3));
DONE
CALL(on_text_utf16)
  if (!inside(ADDRESS(0), NUMBER(1)) || ADDRESS(0) % 2) return out_of_bounds();
  w4_framebufferTextUtf16((const uint16_t *)(const void *)(memory + ADDRESS(0)), NUMBER(1) & ~1, NUMBER(2), NUMBER(3));
DONE
CALL(on_tone) w4_apuTone(NUMBER(0), NUMBER(1), NUMBER(2), NUMBER(3)); DONE

static void keep_disk(const uint8_t *bytes, size_t size) {
  memset(disk, 0, sizeof disk);
  memcpy(disk, bytes, size);
  disk_size = size;
  engine_say(SAY_DISK, disk, disk_size, NULL, 0);
}

static size_t part_of_disk(int32_t size, size_t most) { return size < 0 ? 0 : (size_t)size < most ? (size_t)size : most; }

CALL(on_diskr)
  size_t size = part_of_disk(NUMBER(1), disk_size);
  if (!inside(ADDRESS(0), (int64_t)size)) return out_of_bounds();
  memcpy(memory + ADDRESS(0), disk, size);
  answer[0] = (wasmtime_val_t){.kind = WASMTIME_I32, .of.i32 = (int32_t)size};
DONE
CALL(on_diskw)
  size_t size = part_of_disk(NUMBER(1), DISK);
  if (!inside(ADDRESS(0), (int64_t)size)) return out_of_bounds();
  keep_disk(memory + ADDRESS(0), size);
  answer[0] = (wasmtime_val_t){.kind = WASMTIME_I32, .of.i32 = (int32_t)size};
DONE

/// `wide`: it is UTF-16.
static void say_trace(bool wide, const void *text, size_t size) { engine_say(SAY_TRACE, &(uint8_t){wide}, 1, text, size); }

CALL(on_trace)
  if (!inside(ADDRESS(0), 0)) return out_of_bounds();
  say_trace(false, memory + ADDRESS(0), text_length(ADDRESS(0)));
DONE
CALL(on_trace_utf8)
  if (!inside(ADDRESS(0), NUMBER(1))) return out_of_bounds();
  say_trace(false, memory + ADDRESS(0), (size_t)NUMBER(1));
DONE
CALL(on_trace_utf16)
  if (!inside(ADDRESS(0), NUMBER(1))) return out_of_bounds();
  say_trace(true, memory + ADDRESS(0), (size_t)NUMBER(1));
DONE

/// Writes what `format` and the numbers at `next` make; false: they are not all
/// in its memory.
static bool write_format(FILE *into, uint32_t format, uint32_t next) {
  for (; format < PAGE && memory[format]; format++) {
    if (memory[format] != '%') {
      fputc(memory[format], into);
      continue;
    }
    if (!inside(++format, 1)) return false;
    const char what = (char)memory[format];
    if (!what) return true;
    if (what != 'c' && what != 'd' && what != 'x' && what != 's' && what != 'f') {
      if (what != '%') fputc('%', into);
      fputc(what, into);
      continue;
    }
    const uint32_t size = what == 'f' ? 8 : 4;
    if (!inside(next, size)) return false;
    int32_t whole;
    double real = 0;
    memcpy(&whole, memory + next, sizeof whole);
    if (what == 'f') memcpy(&real, memory + next, sizeof real);
    next += size;
    if (what == 'c') fputc(whole, into);
    else if (what == 'd') fprintf(into, "%d", whole);
    else if (what == 'x') fprintf(into, "%x", (unsigned)whole);
    else if (what == 'f') fprintf(into, "%.17g", real);
    else if (!inside((uint32_t)whole, 0)) return false;
    else fwrite(memory + (uint32_t)whole, 1, text_length((uint32_t)whole), into);
  }
  return true;
}

CALL(on_tracef)
  char *text = NULL;
  size_t size = 0;
  FILE *into = open_memstream(&text, &size);
  if (!into) engine_fail("%s", strerror(errno));
  bool whole = write_format(into, ADDRESS(0), ADDRESS(1));
  fclose(into);
  if (whole) say_trace(false, text, size);
  free(text);
  if (!whole) return out_of_bounds();
DONE

static const struct {
  const char *name;
  call *call;
  int takes;
  bool answers;
} calls[] = {
    {"blit", on_blit, 6, false},          {"blitSub", on_blit_sub, 9, false},
    {"line", on_line, 4, false},          {"hline", on_hline, 3, false},
    {"vline", on_vline, 3, false},        {"oval", on_oval, 4, false},
    {"rect", on_rect, 4, false},          {"text", on_text, 3, false},
    {"textUtf8", on_text_utf8, 4, false}, {"textUtf16", on_text_utf16, 4, false},
    {"tone", on_tone, 4, false},          {"diskr", on_diskr, 2, true},
    {"diskw", on_diskw, 2, true},         {"trace", on_trace, 1, false},
    {"traceUtf8", on_trace_utf8, 2, false}, {"traceUtf16", on_trace_utf16, 2, false},
    {"tracef", on_tracef, 2, false},
};

static wasm_functype_t *type_of(int takes, bool answers) {
  wasm_valtype_t *each[9];
  for (int at = 0; at < takes; at++) each[at] = wasm_valtype_new_i32();
  wasm_valtype_t *answer = answers ? wasm_valtype_new_i32() : NULL;
  wasm_valtype_vec_t in, out;
  wasm_valtype_vec_new(&in, (size_t)takes, each);
  wasm_valtype_vec_new(&out, answers, &answer);
  return wasm_functype_new(&in, &out);
}

// ── The cartridge ────────────────────────────────────────────────────────

/// Calls what it exports as `name`, if it does and that takes nothing; false:
/// it failed.
static bool call_it(const char *name) {
  wasmtime_context_t *context = wasmtime_store_context(store);
  wasmtime_extern_t found;
  if (!wasmtime_instance_export_get(context, &instance, name, strlen(name), &found)) return true;
  if (found.kind != WASMTIME_EXTERN_FUNC) {
    wasmtime_extern_delete(&found);
    return true;
  }
  wasm_functype_t *type = wasmtime_func_type(context, &found.of.func);
  const size_t answers = wasm_functype_results(type)->size;
  wasm_functype_delete(type);
  // Nobody reads what it answers.
  wasmtime_val_t *answer = calloc(answers + 1, sizeof *answer);
  if (!answer) engine_fail("%s", strerror(errno));
  wasm_trap_t *trap = NULL;
  wasmtime_error_t *error = wasmtime_func_call(context, &found.of.func, NULL, 0, answer, answers, &trap);
  free(answer);
  return well(error, trap);
}

/// The memory it has, all of it nothing but the console's own part.
static void clear_console(void) {
  const uint32_t colors[] = {0xe0f8cf, 0x86c06c, 0x306850, 0x071821};
  memcpy(memory + PALETTE, colors, sizeof colors);
  memcpy(memory + DRAW_COLORS, &(uint16_t){0x1203}, 2);
  memset(memory + GAMEPADS, 0, 4);
  memcpy(memory + MOUSE, (int16_t[]){0x7fff, 0x7fff}, 4);
  memset(memory + MOUSE + 4, 0, 2);
  memory[NETPLAY] = netplay;
  w4_framebufferInit(memory + DRAW_COLORS, memory + PIXELS);
  w4_framebufferClear();
}

static void silence(void) {
  memset(channels, 0, sizeof channels);
  w4_apuInit();
}

/// Starts the cartridge from its beginning, in memory of its own.
static bool begin(void) {
  playing = false;
  silence();
  if (store) wasmtime_store_delete(store);
  store = wasmtime_store_new(engine, NULL, NULL);
  wasmtime_store_limiter(store, PAGE, 100000, 1, 4, 2);
  wasmtime_context_t *context = wasmtime_store_context(store);

  wasm_memorytype_t *page = NULL;
  wasmtime_extern_t own = {.kind = WASMTIME_EXTERN_MEMORY};
  wasmtime_error_t *error = wasmtime_memorytype_new(1, true, 1, false, false, 16, &page);
  if (!error) error = wasmtime_memory_new(context, page, &own.of.memory);
  if (page) wasm_memorytype_delete(page);
  if (!well(error, NULL)) return false;
  memory = wasmtime_memory_data(context, &own.of.memory);

  wasmtime_linker_t *linker = wasmtime_linker_new(engine);
  error = wasmtime_linker_define(linker, context, "env", 3, "memory", 6, &own);
  for (size_t at = 0; !error && at < sizeof calls / sizeof *calls; at++) {
    wasm_functype_t *type = type_of(calls[at].takes, calls[at].answers);
    error = wasmtime_linker_define_func(linker, "env", 3, calls[at].name, strlen(calls[at].name), type, calls[at].call,
                                        NULL, NULL);
    wasm_functype_delete(type);
  }
  wasm_trap_t *trap = NULL;
  // It may draw as it is made.
  w4_framebufferInit(memory + DRAW_COLORS, memory + PIXELS);
  if (!error) error = wasmtime_linker_instantiate(linker, context, cartridge, &instance, &trap);
  wasmtime_linker_delete(linker);
  if (!well(error, trap) || !call_it("_start") || !call_it("_initialize")) return false;
  clear_console();
  return playing = call_it("start");
}

static void load(const uint8_t *bytes, size_t size) {
  if (cartridge) return;
  // The app has looked at how large it is.
  if (well(wasmtime_module_new(engine, bytes, size, &cartridge), NULL) && begin()) engine_ready();
}

static uint32_t to_color(size_t at) {
  uint32_t color;
  memcpy(&color, memory + PALETTE + at * 4, 4);
  return 0xff000000u | (color & 0xff) << 16 | (color & 0xff00) | (color >> 16 & 0xff);
}

static void show(void) {
  uint32_t *picture = (uint32_t *)(void *)engine_picture(160, 160);
  if (!picture) return;
  const uint32_t colors[] = {to_color(0), to_color(1), to_color(2), to_color(3)};
  const uint8_t *pixels = memory + PIXELS;
  for (size_t at = 0; at < 160 * 160; at++) picture[at] = colors[pixels[at / 4] >> (at % 4 * 2) & 3];
  engine_show(0);
}

static bool sounds(void) {
  for (size_t at = 0; at < 4; at++)
    if (apu_time < channels[at].releaseTime || ticks == channels[at].endTick) return true;
  return false;
}

static void update(void) {
  for (size_t at = 0; at < 4; at++) memory[GAMEPADS + at] = held.pads[at] | pressed.pads[at];
  memcpy(memory + MOUSE, (int16_t[]){held.x, held.y}, 4);
  memory[MOUSE + 4] = held.buttons | pressed.buttons;
  pressed = (struct input){0};
  if (!(memory[FLAGS] & 1)) w4_framebufferClear();
  if (!call_it("update")) return;
  w4_apuTick();
  static int16_t sound[FRAMES * 2];
  const bool heard = sounds();
  w4_apuWriteSamples(sound, FRAMES);
  if (heard) engine_play(RATE, 2, sound, FRAMES);
  show();
}

// ── Saved states ─────────────────────────────────────────────────────────
// Its page, the length of its disk (two bytes) and the disk, then each of its
// variables: what it is (0 i32, 1 i64, 2 f32, 3 f64), eight bytes of it, the
// length of its name (four bytes) and that. The app has every variable
// exported (wasm4-state.ts).

static const wasmtime_valkind_t kinds[] = {WASMTIME_I32, WASMTIME_I64, WASMTIME_F32, WASMTIME_F64};

static void keep_state(void) {
  char *bytes = NULL;
  size_t size = 0;
  FILE *into = open_memstream(&bytes, &size);
  if (!into) engine_fail("%s", strerror(errno));
  fwrite(memory, 1, PAGE, into);
  fwrite(&(uint16_t){(uint16_t)disk_size}, 2, 1, into);
  fwrite(disk, 1, disk_size, into);
  wasmtime_context_t *context = wasmtime_store_context(store);
  char *name;
  size_t length;
  wasmtime_extern_t found;
  for (size_t at = 0; wasmtime_instance_export_nth(context, &instance, at, &name, &length, &found); at++) {
    if (found.kind == WASMTIME_EXTERN_GLOBAL) {
      wasmtime_val_t value;
      wasmtime_global_get(context, &found.of.global, &value);
      for (uint8_t kind = 0; kind < sizeof kinds; kind++) {
        if (kinds[kind] != value.kind) continue;
        uint8_t raw[8] = {0};
        memcpy(raw, &value.of, kind % 2 ? 8 : 4);
        fputc(kind, into);
        fwrite(raw, 1, 8, into);
        fwrite(&(uint32_t){(uint32_t)length}, 4, 1, into);
        fwrite(name, 1, length, into);
      }
      wasmtime_val_unroot(&value);
    }
    wasmtime_extern_delete(&found);
  }
  fclose(into);
  engine_say(SAY_STATE, bytes, size, NULL, 0);
  free(bytes);
}

static void restore_state(const uint8_t *bytes, size_t size) {
  uint16_t kept = 0;
  if (size >= PAGE + 2) memcpy(&kept, bytes + PAGE, 2);
  if (size < (size_t)PAGE + 2 + kept || kept > DISK) return;
  memcpy(memory, bytes, PAGE);
  // Which player this is, is not the other's to say.
  memory[NETPLAY] = netplay;
  keep_disk(bytes + PAGE + 2, kept);
  silence();
  wasmtime_context_t *context = wasmtime_store_context(store);
  for (size_t at = (size_t)PAGE + 2 + kept; size - at >= 13;) {
    uint32_t length;
    memcpy(&length, bytes + at + 9, 4);
    if (bytes[at] >= sizeof kinds || length > size - at - 13) return;
    wasmtime_extern_t found;
    if (wasmtime_instance_export_get(context, &instance, (const char *)bytes + at + 13, length, &found)) {
      if (found.kind == WASMTIME_EXTERN_GLOBAL) {
        wasmtime_val_t value = {.kind = kinds[bytes[at]]};
        memcpy(&value.of, bytes + at + 1, bytes[at] % 2 ? 8 : 4);
        // One that is constant is in the state too, and stays as it is.
        wasmtime_error_t *error = wasmtime_global_set(context, &found.of.global, &value);
        if (error) wasmtime_error_delete(error);
      }
      wasmtime_extern_delete(&found);
    }
    at += 13 + length;
  }
}

// ── The app ──────────────────────────────────────────────────────────────

static void on_told(uint32_t kind, const uint8_t *bytes, size_t size) {
  switch (kind) {
    case HEAR_DISK:
      disk_size = size < DISK ? size : DISK;
      memcpy(disk, bytes, disk_size);
      break;
    case HEAR_CARTRIDGE:
      load(bytes, size);
      break;
    case HEAR_INPUT: {
      if (size < 9) return;
      struct input now = {.buttons = bytes[8]};
      memcpy(now.pads, bytes, 4);
      memcpy(&now.x, bytes + 4, 2);
      memcpy(&now.y, bytes + 6, 2);
      for (size_t at = 0; at < 4; at++) pressed.pads[at] |= now.pads[at] & ~held.pads[at];
      pressed.buttons |= now.buttons & ~held.buttons;
      held = now;
      break;
    }
    case HEAR_NEW_DISK:
      if (size > DISK) return;
      keep_disk(bytes, size);
      // A cartridge reads its disk as it begins.
      __attribute__((fallthrough));
    case HEAR_RESTART:
      if (cartridge && begin()) engine_say(SAY_RESTARTED, NULL, 0, NULL, 0);
      break;
    case HEAR_KEEP_STATE:
      if (playing) keep_state();
      else engine_say(SAY_STATE, NULL, 0, NULL, 0);
      break;
    case HEAR_STATE:
      if (playing) restore_state(bytes, size);
      break;
    case HEAR_NETPLAY:
      netplay = size ? bytes[0] : 0;
      if (playing) memory[NETPLAY] = netplay;
      break;
    default:
      break;
  }
}

/// What is told is part of a turn: a cartridge begins in it.
static void on_told_in_time(uint32_t kind, const uint8_t *bytes, size_t size) {
  atomic_store(&turn, clock_ms());
  on_told(kind, bytes, size);
  atomic_store(&turn, 0);
}

int main(void) {
  wasm_config_t *config = wasm_config_new();
  // One at a time, and nothing a console of 2021 has not.
  wasmtime_config_parallel_compilation_set(config, false);
  wasmtime_config_wasm_threads_set(config, false);
  wasmtime_config_shared_memory_set(config, false);
  wasmtime_config_wasm_memory64_set(config, false);
  wasmtime_config_max_wasm_stack_set(config, 512 * 1024);
  engine = wasm_engine_new_with_config(config);
  if (!engine) engine_fail("Wasmtime does not run on this computer");
  engine_shut_in(NULL, NULL);
  engine_open(&(struct engine_ears){.own = on_told_in_time});
  pthread_t watcher;
  if (pthread_create(&watcher, NULL, watch, NULL)) engine_fail("%s", strerror(errno));

  double next = engine_now();
  while (engine_wait(engine_paused() || !playing ? engine_now() + 60 : next)) {
    double now = engine_now();
    if (engine_paused() || !playing) {
      next = now;
      continue;
    }
    if (now < next) continue;
    atomic_store(&turn, clock_ms());
    update();
    atomic_store(&turn, 0);
    next += 1.0 / 60;
    // It was held up: it goes on from here, and does not hurry after itself.
    if (now - next > 0.1) next = now;
  }
  return 0;
}
