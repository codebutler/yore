// Doom's sound: what it has of SDL_mixer, mixed on a thread of its own and
// given to the app a hundredth of a second at a time. The music, an OPL chip
// its own code plays, is added after the effects.
#include "SDL.h"

#include "../engine.h"

#include <pthread.h>
#include <time.h>

#define CHANNELS 32
/// How often it is mixed, seconds; and the longest it makes up for, when the
/// computer had other things to do.
#define SLICE 0.01
#define LATE 0.1

static struct {
  const uint8_t *at;
  uint32_t left;
  uint8_t volume[2];
} channels[CHANNELS];
static int rate;
static void (*post_mix)(void *data, uint8_t *into, int bytes);
static void *post_mix_data;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_t thread;
static bool open;

static int16_t clipped(int32_t value) {
  return (int16_t)(value > INT16_MAX ? INT16_MAX : value < INT16_MIN ? INT16_MIN : value);
}

static void *mix(void *unused) {
  (void)unused;
  static int16_t sound[2 * 192000 / 10];
  static int32_t sum[2 * 192000 / 10];
  double played = engine_now();
  for (;;) {
    nanosleep(&(struct timespec){.tv_nsec = (long)(SLICE * 1e9)}, NULL);
    double now = engine_now();
    if (now - played > LATE || engine_paused()) played = now - SLICE;
    size_t frames = (size_t)((now - played) * rate);
    pthread_mutex_lock(&lock);
    if (!open) break;
    memset(sum, 0, frames * 2 * sizeof *sum);
    if (!engine_paused())
      for (int each = 0; each < CHANNELS; each++) {
        size_t count = channels[each].left / 4 < frames ? channels[each].left / 4 : frames;
        for (size_t at = 0; at < count * 2; at++) {
          int16_t sample;
          memcpy(&sample, channels[each].at + at * 2, 2);
          sum[at] += sample * channels[each].volume[at & 1] / 255;
        }
        channels[each].at += count * 4;
        channels[each].left = count < frames ? 0 : channels[each].left - (uint32_t)count * 4;
      }
    void (*then)(void *, uint8_t *, int) = post_mix;
    void *data = post_mix_data;
    pthread_mutex_unlock(&lock);
    played += (double)frames / rate;
    if (engine_paused()) continue;
    for (size_t at = 0; at < frames * 2; at++) sound[at] = clipped(sum[at]);
    if (then) then(data, (uint8_t *)sound, (int)(frames * 4));
    engine_play((uint32_t)rate, 2, sound, frames);
  }
  pthread_mutex_unlock(&lock);
  return NULL;
}

int Mix_OpenAudioDevice(int wanted, uint16_t format, int count, int slice, const char *device, int changes) {
  (void)format, (void)count, (void)slice, (void)device, (void)changes;
  if (open) return 0;
  rate = wanted < 8000 ? 8000 : wanted > 192000 ? 192000 : wanted;
  open = true;
  if (!pthread_create(&thread, NULL, mix, NULL)) return 0;
  open = false;
  return -1;
}

void Mix_CloseAudio(void) {
  pthread_mutex_lock(&lock);
  bool was = open;
  open = false;
  pthread_mutex_unlock(&lock);
  // Whatever it was playing is freed after this.
  if (was) pthread_join(thread, NULL);
}

int Mix_QuerySpec(int *has_rate, uint16_t *format, int *count) {
  if (!open) return 0;
  *has_rate = rate;
  *format = AUDIO_S16SYS;
  *count = 2;
  return 1;
}

int Mix_PlayChannel(int channel, Mix_Chunk *chunk, int loops) {
  (void)loops;
  pthread_mutex_lock(&lock);
  channels[channel].at = chunk->abuf;
  channels[channel].left = chunk->alen;
  pthread_mutex_unlock(&lock);
  return channel;
}
int Mix_HaltChannel(int channel) {
  pthread_mutex_lock(&lock);
  channels[channel].left = 0;
  pthread_mutex_unlock(&lock);
  return 0;
}
int Mix_Playing(int channel) {
  pthread_mutex_lock(&lock);
  int plays = channels[channel].left > 0;
  pthread_mutex_unlock(&lock);
  return plays;
}
int Mix_SetPanning(int channel, uint8_t left, uint8_t right) {
  pthread_mutex_lock(&lock);
  channels[channel].volume[0] = left;
  channels[channel].volume[1] = right;
  pthread_mutex_unlock(&lock);
  return 1;
}
void Mix_SetPostMix(void (*mixes)(void *data, uint8_t *into, int bytes), void *data) {
  pthread_mutex_lock(&lock);
  post_mix = mixes;
  post_mix_data = data;
  pthread_mutex_unlock(&lock);
}

void SDL_MixAudioFormat(uint8_t *into, const uint8_t *from, uint16_t format, uint32_t bytes, int volume) {
  (void)format;
  int16_t *to = (int16_t *)into;
  const int16_t *with = (const int16_t *)from;
  for (uint32_t at = 0; at < bytes / 2; at++) to[at] = clipped(to[at] + with[at] * volume / SDL_MIX_MAXVOLUME);
}

// ── Threads ──────────────────────────────────────────────────────────────

struct SDL_mutex { pthread_mutex_t it; };
struct SDL_cond { pthread_cond_t it; };

SDL_mutex *SDL_CreateMutex(void) {
  SDL_mutex *mutex = malloc(sizeof *mutex);
  // SDL's may be locked again by who has it.
  pthread_mutexattr_t again;
  pthread_mutexattr_init(&again);
  pthread_mutexattr_settype(&again, PTHREAD_MUTEX_RECURSIVE);
  pthread_mutex_init(&mutex->it, &again);
  return mutex;
}
void SDL_DestroyMutex(SDL_mutex *mutex) {
  pthread_mutex_destroy(&mutex->it);
  free(mutex);
}
int SDL_LockMutex(SDL_mutex *mutex) { return pthread_mutex_lock(&mutex->it); }
int SDL_UnlockMutex(SDL_mutex *mutex) { return pthread_mutex_unlock(&mutex->it); }
SDL_cond *SDL_CreateCond(void) {
  SDL_cond *condition = malloc(sizeof *condition);
  pthread_cond_init(&condition->it, NULL);
  return condition;
}
void SDL_DestroyCond(SDL_cond *condition) {
  pthread_cond_destroy(&condition->it);
  free(condition);
}
int SDL_CondWait(SDL_cond *condition, SDL_mutex *mutex) { return pthread_cond_wait(&condition->it, &mutex->it); }
int SDL_CondSignal(SDL_cond *condition) { return pthread_cond_signal(&condition->it); }
