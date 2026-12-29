// What Doom's source asks of SDL and SDL_mixer, and no more of them: doom.c
// has it, on engine.h. Its keys are numbered as SDL's are, by USB usage.
#pragma once
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef int8_t Sint8;
typedef int16_t Sint16;
typedef uint8_t Uint8;
typedef uint16_t Uint16;
typedef uint32_t Uint32;

// ── Numbers: both machines Yore is for are little-endian ─────────────────
#define SDL_LIL_ENDIAN 1234
#define SDL_BIG_ENDIAN 4321
#define SDL_BYTEORDER SDL_LIL_ENDIAN
#define SDL_SwapLE16(x) ((uint16_t)(x))
#define SDL_SwapLE32(x) ((uint32_t)(x))
#define SDL_SwapBE16(x) __builtin_bswap16((uint16_t)(x))
#define SDL_SwapBE32(x) __builtin_bswap32((uint32_t)(x))
#define SDL_free free
#define SDL_qsort qsort

// ── The program ──────────────────────────────────────────────────────────
#define SDL_INIT_TIMER 1u
#define SDL_INIT_AUDIO 16u
#define SDL_HINT_WINDOWS_DISABLE_THREAD_NAMING ""
#define SDL_MESSAGEBOX_ERROR 16u
static inline int SDL_Init(uint32_t what) { return (void)what, 0; }
static inline void SDL_QuitSubSystem(uint32_t what) { (void)what; }
static inline void SDL_Quit(void) {}
static inline int SDL_SetHint(const char *name, const char *value) { return (void)name, (void)value, 0; }
static inline int SDL_ShowSimpleMessageBox(uint32_t kind, const char *title, const char *text, void *window) {
  return (void)kind, (void)title, (void)text, (void)window, 0;
}
uint32_t SDL_GetTicks(void);
/// The folder its settings and saved games are in.
char *SDL_GetPrefPath(const char *organisation, const char *program);

// ── Threads ──────────────────────────────────────────────────────────────
typedef struct SDL_mutex SDL_mutex;
typedef struct SDL_cond SDL_cond;
SDL_mutex *SDL_CreateMutex(void);
void SDL_DestroyMutex(SDL_mutex *mutex);
int SDL_LockMutex(SDL_mutex *mutex);
int SDL_UnlockMutex(SDL_mutex *mutex);
SDL_cond *SDL_CreateCond(void);
void SDL_DestroyCond(SDL_cond *condition);
int SDL_CondWait(SDL_cond *condition, SDL_mutex *mutex);
int SDL_CondSignal(SDL_cond *condition);

// ── The keyboard and the mouse ───────────────────────────────────────────
enum {
  SDL_SCANCODE_LCTRL = 224,
  SDL_SCANCODE_LSHIFT = 225,
  SDL_SCANCODE_LALT = 226,
  SDL_SCANCODE_RCTRL = 228,
  SDL_SCANCODE_RSHIFT = 229,
  SDL_SCANCODE_RALT = 230,
};
enum { SDLK_BACKSPACE = 8, SDLK_RETURN = 13 };
enum { KMOD_SHIFT = 3 };
enum { SDL_BUTTON_LEFT = 1, SDL_BUTTON_MIDDLE, SDL_BUTTON_RIGHT };
enum { SDL_FIRSTEVENT, SDL_KEYDOWN, SDL_KEYUP, SDL_TEXTINPUT, SDL_MOUSEMOTION, SDL_MOUSEBUTTONDOWN,
       SDL_MOUSEBUTTONUP, SDL_MOUSEWHEEL, SDL_LASTEVENT };
enum { SDL_PEEKEVENT };

typedef struct { int scancode, sym; } SDL_Keysym;
typedef struct { int y; } SDL_MouseWheelEvent;
typedef struct {
  int type;
  struct { SDL_Keysym keysym; } key;
  struct { unsigned button; } button;
  struct { char text[8]; } text;
  SDL_MouseWheelEvent wheel;
} SDL_Event;

int SDL_GetModState(void);
/// How far the mouse went since it was last asked.
uint32_t SDL_GetRelativeMouseState(int *x, int *y);
/// Only for a keyboard of another layout, which Doom is not told of.
static inline int SDL_PeepEvents(SDL_Event *events, int count, int what, int first, int last) {
  return (void)events, (void)count, (void)what, (void)first, (void)last, 0;
}
static inline void SDL_StartTextInput(void) {}
static inline void SDL_StopTextInput(void) {}

// ── Sound: 16 bits, two channels ─────────────────────────────────────────
#define AUDIO_U8 0x0008
#define AUDIO_S16SYS 0x8010
#define SDL_MIX_MAXVOLUME 128
#define MIX_MAX_VOLUME 128
#define SDL_AUDIO_ALLOW_FREQUENCY_CHANGE 1
typedef struct { int len, len_mult; uint8_t *buf; } SDL_AudioCVT;
/// Never: Doom has a way of its own for what cannot be converted.
static inline int SDL_BuildAudioCVT(SDL_AudioCVT *convert, int from, int from_channels, int from_rate, int to,
                                    int to_channels, int to_rate) {
  return (void)convert, (void)from, (void)from_channels, (void)from_rate, (void)to, (void)to_channels,
         (void)to_rate, 0;
}
static inline int SDL_ConvertAudio(SDL_AudioCVT *convert) { return (void)convert, -1; }
static inline void SDL_PauseAudio(int paused) { (void)paused; }
void SDL_MixAudioFormat(uint8_t *into, const uint8_t *from, uint16_t format, uint32_t bytes, int volume);

typedef struct { int allocated; uint8_t *abuf; uint32_t alen; uint8_t volume; } Mix_Chunk;
int Mix_OpenAudioDevice(int rate, uint16_t format, int channels, int slice, const char *device, int changes);
void Mix_CloseAudio(void);
int Mix_QuerySpec(int *rate, uint16_t *format, int *channels);
static inline const char *Mix_GetError(void) { return "there is no thread for it"; }
static inline int Mix_AllocateChannels(int count) { return count; }
int Mix_PlayChannel(int channel, Mix_Chunk *chunk, int loops);
int Mix_HaltChannel(int channel);
int Mix_Playing(int channel);
int Mix_SetPanning(int channel, uint8_t left, uint8_t right);
void Mix_SetPostMix(void (*mix)(void *data, uint8_t *into, int bytes), void *data);
static inline void Mix_HookMusic(void (*mix)(void *, uint8_t *, int), void *data) { (void)mix, (void)data; }
