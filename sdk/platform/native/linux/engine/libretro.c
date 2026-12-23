// A game console: one libretro core, the system's own package, and one game.
//   libretro <core.so> <the game's file name> <folder of the consoles' own files>
// The game comes from the app as bytes, and so do battery saves and saved
// states, which it hands back the same way: the core opens no file but what
// some consoles need of their own (a disk drive's ROM).
#include <dlfcn.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "engine.h"
#include "libretro.h"

/// How often a battery save is looked at, in seconds.
#define SAVES_EVERY 5.0
/// The fastest sound an app takes.
#define FASTEST 192000

/// What the app says.
enum { HEAR_MEMORY, HEAR_GAME, HEAR_RESET, HEAR_KEEP_STATE, HEAR_STATE };
/// What it says: a battery save, and a state it was asked for.
enum { SAY_MEMORY, SAY_STATE };

#define CORE(result, name, ...) static result (*name##_)(__VA_ARGS__);
CORE(void, retro_set_environment, retro_environment_t)
CORE(void, retro_set_video_refresh, retro_video_refresh_t)
CORE(void, retro_set_audio_sample, retro_audio_sample_t)
CORE(void, retro_set_audio_sample_batch, retro_audio_sample_batch_t)
CORE(void, retro_set_input_poll, retro_input_poll_t)
CORE(void, retro_set_input_state, retro_input_state_t)
CORE(void, retro_init, void)
CORE(void, retro_deinit, void)
CORE(void, retro_get_system_av_info, struct retro_system_av_info *)
CORE(bool, retro_load_game, const struct retro_game_info *)
CORE(void, retro_unload_game, void)
CORE(void, retro_run, void)
CORE(void, retro_reset, void)
CORE(size_t, retro_serialize_size, void)
CORE(bool, retro_serialize, void *, size_t)
CORE(bool, retro_unserialize, const void *, size_t)
CORE(void *, retro_get_memory_data, unsigned)
CORE(size_t, retro_get_memory_size, unsigned)
#undef CORE

/// What a console remembers when it is off: a cartridge's battery, its clock.
static struct memory {
  unsigned id;
  uint8_t *copy;
  size_t size;
} memories[] = {{RETRO_MEMORY_SAVE_RAM, NULL, 0}, {RETRO_MEMORY_RTC, NULL, 0}};
#define MEMORIES (sizeof memories / sizeof *memories)

static const char *system_folder;
static char game_path[512], game_name[256], game_extension[32];
static uint8_t *game;
static size_t game_size;
static struct retro_game_info_ext about_game;

static enum retro_pixel_format format = RETRO_PIXEL_FORMAT_0RGB1555;
static struct retro_system_av_info av;
static bool running;

static int16_t *sound;
static size_t sound_frames, sound_room;

static void *copied(const uint8_t *bytes, size_t size) {
  void *copy = malloc(size ? size : 1);
  if (!copy) engine_fail("there is no memory for it");
  if (size) memcpy(copy, bytes, size);
  return copy;
}

// ── What the core asks ───────────────────────────────────────────────────

static void on_log(enum retro_log_level level, const char *text, ...) {
  if (level < RETRO_LOG_WARN) return;
  va_list values;
  va_start(values, text);
  vfprintf(stderr, text, values);
  va_end(values);
}

static bool on_environment(unsigned command, void *data) {
  switch (command) {
    case RETRO_ENVIRONMENT_GET_CAN_DUPE:
    case RETRO_ENVIRONMENT_GET_INPUT_BITMASKS:
      if (data) *(bool *)data = true;
      return true;
    case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: {
      enum retro_pixel_format wanted = *(const enum retro_pixel_format *)data;
      if (wanted > RETRO_PIXEL_FORMAT_RGB565) return false;
      format = wanted;
      return true;
    }
    case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
    case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
      *(const char **)data = system_folder;
      return true;
    case RETRO_ENVIRONMENT_GET_LOG_INTERFACE:
      ((struct retro_log_callback *)data)->log = on_log;
      return true;
    case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE:
      *(bool *)data = false;
      return true;
    case RETRO_ENVIRONMENT_GET_AUDIO_VIDEO_ENABLE:
      *(int *)data = RETRO_AV_ENABLE_VIDEO | RETRO_AV_ENABLE_AUDIO;
      return true;
    case RETRO_ENVIRONMENT_SET_GEOMETRY:
      av.geometry = *(const struct retro_game_geometry *)data;
      return true;
    case RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO:
      av = *(const struct retro_system_av_info *)data;
      return true;
    // Every game is in memory, also for a core that would open some itself.
    case RETRO_ENVIRONMENT_SET_CONTENT_INFO_OVERRIDE:
      return true;
    case RETRO_ENVIRONMENT_GET_GAME_INFO_EXT:
      if (!about_game.data) return false;
      *(const struct retro_game_info_ext **)data = &about_game;
      return true;
    default:
      return false;
  }
}

static void on_picture(const void *data, unsigned width, unsigned height, size_t pitch) {
  // The one before again.
  if (!data || data == RETRO_HW_FRAME_BUFFER_VALID) return;
  uint8_t *into = engine_picture(width, height);
  if (!into) return;
  for (unsigned y = 0; y < height; y++) {
    const uint8_t *row = (const uint8_t *)data + y * pitch;
    if (format == RETRO_PIXEL_FORMAT_XRGB8888) {
      const uint32_t *from = (const uint32_t *)row;
      for (unsigned x = 0; x < width; x++, into += 4) {
        into[0] = (uint8_t)(from[x] >> 16);
        into[1] = (uint8_t)(from[x] >> 8);
        into[2] = (uint8_t)from[x];
        into[3] = 255;
      }
      continue;
    }
    const uint16_t *from = (const uint16_t *)row;
    bool wide = format == RETRO_PIXEL_FORMAT_RGB565;
    for (unsigned x = 0; x < width; x++, into += 4) {
      unsigned red = from[x] >> (wide ? 11 : 10) & 31, blue = from[x] & 31;
      unsigned green = from[x] >> 5 & (wide ? 63 : 31);
      into[0] = (uint8_t)(red << 3 | red >> 2);
      into[1] = (uint8_t)(wide ? green << 2 | green >> 4 : green << 3 | green >> 2);
      into[2] = (uint8_t)(blue << 3 | blue >> 2);
      into[3] = 255;
    }
  }
  engine_show(av.geometry.aspect_ratio > 0 ? av.geometry.aspect_ratio : 0);
}

static size_t on_samples(const int16_t *samples, size_t frames) {
  if (sound_frames + frames > sound_room) {
    sound_room = (sound_frames + frames) * 2;
    sound = realloc(sound, sound_room * 2 * sizeof *sound);
    if (!sound) engine_fail("there is no memory for its sound");
  }
  memcpy(sound + sound_frames * 2, samples, frames * 2 * sizeof *samples);
  sound_frames += frames;
  return frames;
}

static void on_sample(int16_t left, int16_t right) { on_samples((const int16_t[]){left, right}, 1); }

static void on_poll(void) {}

static int16_t on_input(unsigned port, unsigned device, unsigned index, unsigned id) {
  static const uint8_t buttons[] = {
      [RETRO_DEVICE_ID_JOYPAD_B] = ENGINE_PAD_SOUTH,       [RETRO_DEVICE_ID_JOYPAD_Y] = ENGINE_PAD_WEST,
      [RETRO_DEVICE_ID_JOYPAD_SELECT] = ENGINE_PAD_SELECT, [RETRO_DEVICE_ID_JOYPAD_START] = ENGINE_PAD_START,
      [RETRO_DEVICE_ID_JOYPAD_UP] = ENGINE_PAD_UP,         [RETRO_DEVICE_ID_JOYPAD_DOWN] = ENGINE_PAD_DOWN,
      [RETRO_DEVICE_ID_JOYPAD_LEFT] = ENGINE_PAD_LEFT,     [RETRO_DEVICE_ID_JOYPAD_RIGHT] = ENGINE_PAD_RIGHT,
      [RETRO_DEVICE_ID_JOYPAD_A] = ENGINE_PAD_EAST,        [RETRO_DEVICE_ID_JOYPAD_X] = ENGINE_PAD_NORTH,
      [RETRO_DEVICE_ID_JOYPAD_L] = ENGINE_PAD_L1,          [RETRO_DEVICE_ID_JOYPAD_R] = ENGINE_PAD_R1,
      [RETRO_DEVICE_ID_JOYPAD_L2] = ENGINE_PAD_L2,         [RETRO_DEVICE_ID_JOYPAD_R2] = ENGINE_PAD_R2,
      [RETRO_DEVICE_ID_JOYPAD_L3] = ENGINE_PAD_L3,         [RETRO_DEVICE_ID_JOYPAD_R3] = ENGINE_PAD_R3,
  };
  (void)index;
  if (port >= ENGINE_PADS || (device & RETRO_DEVICE_MASK) != RETRO_DEVICE_JOYPAD) return 0;
  const struct engine_pad *pad = &engine_pads()[port];
  // The consoles here had no sticks: the left one is their cross as well.
  uint32_t held = pad->buttons;
  if (pad->axes[0] < -16000) held |= 1u << ENGINE_PAD_LEFT;
  if (pad->axes[0] > 16000) held |= 1u << ENGINE_PAD_RIGHT;
  if (pad->axes[1] < -16000) held |= 1u << ENGINE_PAD_UP;
  if (pad->axes[1] > 16000) held |= 1u << ENGINE_PAD_DOWN;
  if (id < sizeof buttons) return held >> buttons[id] & 1;
  if (id != RETRO_DEVICE_ID_JOYPAD_MASK) return 0;
  uint16_t all = 0;
  for (unsigned each = 0; each < sizeof buttons; each++) all |= (uint16_t)((held >> buttons[each] & 1) << each);
  return (int16_t)all;
}

// ── What the app says ────────────────────────────────────────────────────

/// Hands over what the console would remember, where that has changed.
static void keep_memories(void) {
  for (uint32_t which = 0; which < MEMORIES; which++) {
    struct memory *kept = &memories[which];
    const uint8_t *now = retro_get_memory_data_(kept->id);
    size_t size = retro_get_memory_size_(kept->id);
    if (!now || !size || (kept->copy && kept->size == size && !memcmp(kept->copy, now, size))) continue;
    // A new game has written nothing yet.
    bool untouched = !kept->copy;
    for (size_t at = 1; untouched && at < size; at++) untouched = now[at] == now[0];
    if (untouched) continue;
    free(kept->copy);
    kept->copy = copied(now, size);
    kept->size = size;
    engine_say(SAY_MEMORY, &which, sizeof which, now, size);
  }
}

static void keep_state(uint32_t slot) {
  size_t size = retro_serialize_size_();
  uint8_t *state = calloc(1, size ? size : 1);
  if (state && size && retro_serialize_(state, size)) engine_say(SAY_STATE, &slot, sizeof slot, state, size);
  else fprintf(stderr, "the core could not save its state\n");
  free(state);
}

static void on_told(uint32_t kind, const uint8_t *bytes, size_t size) {
  uint32_t word = 0;
  if (size >= sizeof word) memcpy(&word, bytes, sizeof word);
  if (!running) {
    if (kind == HEAR_MEMORY && size >= sizeof word && word < MEMORIES) {
      free(memories[word].copy);
      memories[word].size = size - sizeof word;
      memories[word].copy = copied(bytes + sizeof word, size - sizeof word);
    } else if (kind == HEAR_GAME && !game) {
      game = copied(bytes, size);
      game_size = size;
    }
    return;
  }
  if (kind == HEAR_RESET) retro_reset_();
  else if (kind == HEAR_KEEP_STATE) keep_state(word);
  else if (kind == HEAR_STATE && !retro_unserialize_(bytes, size))
    fprintf(stderr, "the core did not take the saved state\n");
}

// ── The console ──────────────────────────────────────────────────────────

static void load_core(const char *path) {
  void *core = dlopen(path, RTLD_NOW | RTLD_LOCAL);
  if (!core) engine_fail("%s", dlerror());
#define FIND(name) \
  if (!(*(void **)&name##_ = dlsym(core, #name))) engine_fail("%s is no console: it has no " #name, path)
  FIND(retro_set_environment);
  FIND(retro_set_video_refresh);
  FIND(retro_set_audio_sample);
  FIND(retro_set_audio_sample_batch);
  FIND(retro_set_input_poll);
  FIND(retro_set_input_state);
  FIND(retro_init);
  FIND(retro_deinit);
  FIND(retro_get_system_av_info);
  FIND(retro_load_game);
  FIND(retro_unload_game);
  FIND(retro_run);
  FIND(retro_reset);
  FIND(retro_serialize_size);
  FIND(retro_serialize);
  FIND(retro_unserialize);
  FIND(retro_get_memory_data);
  FIND(retro_get_memory_size);
#undef FIND
}

/// A game has a path only for its name: nothing is there.
static void name_game(const char *name) {
  snprintf(game_path, sizeof game_path, "/game/%s", name);
  const char *dot = strrchr(name, '.');
  snprintf(game_name, sizeof game_name, "%.*s", dot ? (int)(dot - name) : (int)strlen(name), name);
  snprintf(game_extension, sizeof game_extension, "%s", dot ? dot + 1 : "");
}

static void start_game(void) {
  about_game = (struct retro_game_info_ext){
      .full_path = game_path,
      .dir = "/game",
      .name = game_name,
      .ext = game_extension,
      .meta = "",
      .data = game,
      .size = game_size,
      .persistent_data = true,
  };
  const struct retro_game_info info = {.path = game_path, .data = game, .size = game_size, .meta = ""};
  if (!retro_load_game_(&info)) engine_fail("the console does not take this game");
  retro_get_system_av_info_(&av);
  if (!(av.timing.fps >= 1 && av.timing.fps <= 1000)) engine_fail("the console has no speed");
  for (uint32_t which = 0; which < MEMORIES; which++) {
    struct memory *kept = &memories[which];
    void *own = retro_get_memory_data_(kept->id);
    size_t size = retro_get_memory_size_(kept->id);
    if (own && kept->copy) memcpy(own, kept->copy, size < kept->size ? size : kept->size);
  }
}

static void play_sound(void) {
  double rate = av.timing.sample_rate;
  if (rate < 4000) return;
  // Faster than anybody hears: neighbors become one.
  size_t together = (size_t)ceil(rate / FASTEST);
  if (together > 1) {
    sound_frames /= together;
    for (size_t at = 0; at < sound_frames * 2; at++) {
      int sum = 0;
      for (size_t each = 0; each < together; each++) sum += sound[(at / 2 * together + each) * 2 + at % 2];
      sound[at] = (int16_t)(sum / (int)together);
    }
  }
  engine_play((uint32_t)lround(rate / (double)together), 2, sound, sound_frames);
}

int main(int count, char **words) {
  if (count != 4) return 2;
  system_folder = words[3];
  name_game(words[2]);
  load_core(words[1]);
  engine_shut_in(system_folder, NULL);
  engine_open(&(struct engine_ears){.own = on_told});
  retro_set_environment_(on_environment);
  retro_init_();
  retro_set_video_refresh_(on_picture);
  retro_set_audio_sample_(on_sample);
  retro_set_audio_sample_batch_(on_samples);
  retro_set_input_poll_(on_poll);
  retro_set_input_state_(on_input);
  while (!game)
    if (!engine_wait(engine_now() + 60)) return 0;
  start_game();
  running = true;
  engine_ready();

  double next = engine_now(), look = next + SAVES_EVERY;
  while (engine_wait(engine_paused() ? engine_now() + 60 : next)) {
    double now = engine_now();
    if (engine_paused()) {
      next = now;
      continue;
    }
    // Something was said: it is not time yet.
    if (now < next) continue;
    sound_frames = 0;
    retro_run_();
    play_sound();
    next += 1 / av.timing.fps;
    // It was held up: it goes on from here, and does not hurry after itself.
    if (now - next > 0.1) next = now;
    if (now >= look) {
      keep_memories();
      look = now + SAVES_EVERY;
    }
  }
  keep_memories();
  retro_unload_game_();
  retro_deinit_();
  return 0;
}
