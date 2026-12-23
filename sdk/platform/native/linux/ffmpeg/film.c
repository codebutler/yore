// Decodes the pictures of a film with the system's FFmpeg, in a thread of its
// own, a few ahead of the one that is due. Called from TypeScript (../film.ts),
// which never waits for the decoder, and by yore-media (apart.c). A film's sound
// is media.c's.
//
// Times are in seconds from where the film's sound begins, which is where
// media.c counts from, or from the first picture where there is no sound.
#include <errno.h>
#include <math.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/cpu.h>
#include <libavutil/display.h>
#include <libavutil/hwcontext.h>
#include <libavutil/opt.h>
#include <libswscale/swscale.h>

#include "calls.h"
#include "input.h"

#define AHEAD 4
#define MOST_THREADS 8
// Until somebody says how large it is shown.
#define FIRST_WIDTH 1920
#define FIRST_HEIGHT 1080
// Films, by the names of FFmpeg's demuxers: no playlist, which names others.
#define KINDS "mov,matroska,webm,ogg,avi,mpegts,mpeg,mpegvideo,flv,asf,h264,hevc,gif"
// From so many pixels on the graphics card decodes, where it may and can
// (VA-API). Smaller pictures take the processor less than fetching them would.
#define HARDWARE_PIXELS (1280 * 720)
// How far behind the clock, in seconds, it starts to leave pictures out: those
// no other is made from, and then all up to the next whole one.
#define LATE 0.25
#define VERY_LATE 2.0
// Of pictures whose time has passed, one in so many is shown.
#define SHOWN_ONE_IN 8
#define MOST_WIDTH 16384
// Further than any film goes: a time in one can be any number.
#define FAR_STAMP ((double)(INT64_MAX / 4))

enum state { FAILED = -1, OPENING = 0, READY = 1 };

struct picture {
  uint8_t *pixels; // RGBA
  size_t room;
  int width, height, stride;
  double at;
  int jumps; // Asked for before it was made.
};

struct yore_film {
  pthread_mutex_t lock;
  pthread_cond_t asked;
  pthread_cond_t made;

  // What is asked, under `lock`.
  atomic_int closing;
  int seeking;
  int jumps; // Asked for so far.
  double seek_to;
  double clock;
  int fit_width, fit_height, cover;

  // What is there, under `lock`.
  enum state state;
  char why[256];
  int width, height;
  double duration;
  int sound;
  struct picture ahead[AHEAD];
  int first, count;
  int answered; // How many jumps were asked for when it last made one.
  // The first picture there is, and the first after a jump, are due whatever
  // their time.
  int fresh;
  // It is the answer to a jump, which is shown before the next jump is made:
  // somebody who drags along the film sees where they are.
  int answer;
  int over;
  // The caller's, until its next `yore_film_take`.
  struct picture shown;

  // The thread's own.
  char *path;
  struct yore_input input;
  int hardware; // The graphics card may decode it.
  AVFormatContext *file;
  const AVCodec *kind;
  AVCodecContext *codec;
  AVPacket *packet;
  AVFrame *frame;
  AVFrame *last;
  AVFrame *fetched; // What the graphics card decoded, in our memory.
  struct SwsContext *scale;
  int scaled[6];
  uint8_t *turned;
  size_t turned_room;
  int stream;
  int turns; // Quarter turns, clockwise.
  double origin;
  // After a jump: pictures that end before this are not wanted. NAN: all are.
  double wanted;
  int draining;
  int waits_for_key;
  int left_out;
};

static int failed(struct yore_film *film, const char *what, int code) {
  char why[AV_ERROR_MAX_STRING_SIZE] = "";
  av_strerror(code, why, sizeof why);
  pthread_mutex_lock(&film->lock);
  snprintf(film->why, sizeof film->why, "%s: %s", what, why);
  film->state = FAILED;
  film->over = 1;
  pthread_cond_broadcast(&film->made);
  pthread_mutex_unlock(&film->lock);
  return -1;
}

static double seconds(int64_t at, AVRational base) { return (double)at * av_q2d(base); }

static double first_of(const AVStream *stream) {
  return stream->start_time == AV_NOPTS_VALUE ? 0 : seconds(stream->start_time, stream->time_base);
}

/// How the camera was held.
static int quarter_turns(const AVCodecParameters *format) {
  const AVPacketSideData *matrix = av_packet_side_data_get(
      format->coded_side_data, format->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
  if (!matrix || matrix->size < 9 * sizeof(int32_t)) return 0;
  double angle = av_display_rotation_get((const int32_t *)(const void *)matrix->data);
  if (isnan(angle)) return 0;
  return (((int)lround(-angle / 90) % 4) + 4) % 4;
}

/// Opens the decoder. FFmpeg takes the graphics card by itself where one is
/// given, and the processor for what that cannot decode.
static int open_codec(struct yore_film *film) {
  AVStream *stream = film->file->streams[film->stream];
  avcodec_free_context(&film->codec);
  film->codec = avcodec_alloc_context3(film->kind);
  if (!film->codec) return AVERROR(ENOMEM);
  int code = avcodec_parameters_to_context(film->codec, stream->codecpar);
  if (code < 0) return code;
  int processors = av_cpu_count();
  film->codec->thread_count = processors < MOST_THREADS ? processors : MOST_THREADS;
  film->codec->pkt_timebase = stream->time_base;
  if ((int64_t)film->codec->width * film->codec->height < HARDWARE_PIXELS) film->hardware = 0;
  if (film->hardware && av_hwdevice_ctx_create(&film->codec->hw_device_ctx,
                                               AV_HWDEVICE_TYPE_VAAPI, NULL, NULL, 0) < 0)
    film->hardware = 0;
  // Two are kept here while the decoder goes on.
  if (film->hardware) film->codec->extra_hw_frames = 2;
  AVDictionary *limits = yore_input_limits();
  code = avcodec_open2(film->codec, film->kind, &limits);
  av_dict_free(&limits);
  if (code >= 0 || !film->hardware) return code;
  film->hardware = 0;
  return open_codec(film);
}

static int open_film(struct yore_film *film) {
  int code = 0;
  if (film->path) code = yore_input_open(&film->input, NULL, 0, film->path);
  else if (film->input.file >= 0) code = yore_input_take(&film->input, film->input.file);
  if (code < 0) return failed(film, "Open the film", code);
  film->file = avformat_alloc_context();
  film->packet = av_packet_alloc();
  film->frame = av_frame_alloc();
  film->last = av_frame_alloc();
  film->fetched = av_frame_alloc();
  if (!film->file || !film->packet || !film->frame || !film->last || !film->fetched)
    return failed(film, "Open the film", AVERROR(ENOMEM));
  code = yore_input_give(&film->input, film->file);
  if (code < 0) return failed(film, "Open the film", code);
  film->file->format_whitelist = av_strdup(KINDS);
  if (!film->file->format_whitelist) return failed(film, "Open the film", AVERROR(ENOMEM));
  code = avformat_open_input(&film->file, NULL, NULL, NULL);
  if (code < 0) return failed(film, "Not a film", code);
  code = yore_input_look(film->file);
  if (code < 0) return failed(film, "Read the film's format", code);
  film->stream = av_find_best_stream(film->file, AVMEDIA_TYPE_VIDEO, -1, -1, &film->kind, 0);
  if (film->stream < 0) return failed(film, "There is no picture in it", film->stream);
  // The one media.c plays.
  int sound = av_find_best_stream(film->file, AVMEDIA_TYPE_AUDIO, -1, -1, NULL, 0);
  for (unsigned index = 0; index < film->file->nb_streams; index++)
    if ((int)index != film->stream) film->file->streams[index]->discard = AVDISCARD_ALL;

  AVStream *stream = film->file->streams[film->stream];
  code = open_codec(film);
  if (code < 0) return failed(film, "Open the film's decoder", code);
  int width = film->codec->width, height = film->codec->height;
  if (width < 1 || height < 1) return failed(film, "Read the film's size", AVERROR_INVALIDDATA);

  // A pixel need not be square. One that would make a line of it is a mistake.
  AVRational shape = av_guess_sample_aspect_ratio(film->file, stream, NULL);
  double wide = shape.num > 0 && shape.den > 0 ? width * av_q2d(shape) : width;
  if (wide >= 1 && wide <= MOST_WIDTH) width = (int)lround(wide);
  film->turns = quarter_turns(stream->codecpar);
  film->origin = first_of(sound >= 0 ? film->file->streams[sound] : stream);
  double duration = 0;
  if (film->file->duration != AV_NOPTS_VALUE)
    duration = (double)film->file->duration / AV_TIME_BASE;
  else if (stream->duration != AV_NOPTS_VALUE)
    duration = seconds(stream->duration, stream->time_base);

  pthread_mutex_lock(&film->lock);
  film->width = film->turns % 2 ? height : width;
  film->height = film->turns % 2 ? width : height;
  film->duration = duration > 0 && isfinite(duration) ? duration : 0;
  film->sound = sound >= 0;
  film->state = READY;
  pthread_cond_broadcast(&film->made);
  pthread_mutex_unlock(&film->lock);
  return 0;
}

/// Room for `height` lines of `width` pixels, each beginning where the
/// processor likes it.
static int make_room(uint8_t **pixels, size_t *room, int width, int height, int *stride) {
  *stride = FFALIGN(width * 4, 64);
  // The scaler may write a little past the end of a line.
  size_t wanted = (size_t)*stride * (size_t)height + 64;
  if (wanted <= *room) return 0;
  av_freep(pixels);
  *room = 0;
  *pixels = av_malloc(wanted);
  if (!*pixels) return AVERROR(ENOMEM);
  *room = wanted;
  return 0;
}

/// Turns `from` clockwise into `to`, whose size is that of the turned picture.
static void turn(const uint8_t *from, int stride, struct picture *to, int turns) {
  int width = to->width, height = to->height;
  for (int y = 0; y < height; y++) {
    uint8_t *line = to->pixels + (size_t)y * (size_t)to->stride;
    for (int x = 0; x < width; x++) {
      int row = turns == 1 ? width - 1 - x : turns == 3 ? x : height - 1 - y;
      int column = turns == 1 ? y : turns == 3 ? height - 1 - y : width - 1 - x;
      memcpy(line + (size_t)x * 4, from + (size_t)row * (size_t)stride + (size_t)column * 4, 4);
    }
  }
}

/// The scaler for `frame`, made again when what it is made for changes.
static int prepare_scale(struct yore_film *film, const AVFrame *frame, int width, int height) {
  int space = frame->colorspace;
  // Where nothing says so, large pictures are taken to be in HD's colours.
  if (space == AVCOL_SPC_UNSPECIFIED)
    space = frame->height >= 720 ? AVCOL_SPC_BT709 : AVCOL_SPC_SMPTE170M;
  int full = frame->color_range == AVCOL_RANGE_JPEG;
  int key[6] = {frame->width, frame->height, frame->format, width, height, space * 2 + full};
  if (film->scale && !memcmp(key, film->scaled, sizeof key)) return 0;
  sws_freeContext(film->scale);
  film->scale = sws_getContext(frame->width, frame->height, frame->format, width, height,
                               AV_PIX_FMT_RGBA, SWS_BILINEAR, NULL, NULL, NULL);
  if (!film->scale) return AVERROR(EINVAL);
  // Refused where a picture has no such colours (a GIF's).
  sws_setColorspaceDetails(film->scale, sws_getCoefficients(space), full,
                           sws_getCoefficients(SWS_CS_DEFAULT), 1, 0, 1 << 16, 1 << 16);
  memcpy(film->scaled, key, sizeof key);
  return 0;
}

/// Makes `frame` the next picture ahead, as large as it is shown and no larger
/// than it is.
static int keep(struct yore_film *film, const AVFrame *frame, double at, int jumped) {
  pthread_mutex_lock(&film->lock);
  double across = (double)film->fit_width / film->width;
  double down = (double)film->fit_height / film->height;
  double by = film->cover ? fmax(across, down) : fmin(across, down);
  struct picture *slot = &film->ahead[(film->first + film->count) % AHEAD];
  pthread_mutex_unlock(&film->lock);
  if (by > 1) by = 1;
  slot->width = (int)fmax(1, (double)lround(film->width * by));
  slot->height = (int)fmax(1, (double)lround(film->height * by));
  slot->at = at;
  int code = make_room(&slot->pixels, &slot->room, slot->width, slot->height, &slot->stride);
  int width = film->turns % 2 ? slot->height : slot->width;
  int height = film->turns % 2 ? slot->width : slot->height;
  uint8_t *into = slot->pixels;
  int stride = slot->stride;
  if (code >= 0 && film->turns) {
    code = make_room(&film->turned, &film->turned_room, width, height, &stride);
    into = film->turned;
  }
  if (code >= 0) code = prepare_scale(film, frame, width, height);
  if (code >= 0) {
    uint8_t *planes[4] = {into};
    int strides[4] = {stride};
    code = sws_scale(film->scale, (const uint8_t *const *)frame->data, frame->linesize, 0,
                     frame->height, planes, strides);
  }
  if (code < 0) return failed(film, "Show the film", code);
  if (film->turns) turn(film->turned, stride, slot, film->turns);

  pthread_mutex_lock(&film->lock);
  // Asked elsewhere meanwhile: only the answer to a jump is worth a look.
  if (!film->seeking || jumped) {
    if (jumped) film->fresh = film->answer = 1;
    slot->jumps = film->answered;
    film->count++;
    pthread_cond_broadcast(&film->made);
  }
  pthread_mutex_unlock(&film->lock);
  return 0;
}

static void jump(struct yore_film *film, double to);

/// `keep`, of a picture that may be on the graphics card. Where it cannot be
/// had from there, the processor decodes the film from this picture on.
static int fetch_and_keep(struct yore_film *film, const AVFrame *frame, double at, int jumped) {
  if (!frame->hw_frames_ctx) return keep(film, frame, at, jumped);
  av_frame_unref(film->fetched);
  int code = av_hwframe_transfer_data(film->fetched, frame, 0);
  if (code >= 0) code = av_frame_copy_props(film->fetched, frame);
  if (code >= 0) return keep(film, film->fetched, at, jumped);
  film->hardware = 0;
  code = open_codec(film);
  if (code < 0) return failed(film, "Open the film's decoder", code);
  jump(film, at);
  return 0;
}

static double time_of(const struct yore_film *film, int64_t stamp, double otherwise) {
  if (stamp == AV_NOPTS_VALUE) return otherwise;
  return seconds(stamp, film->file->streams[film->stream]->time_base) - film->origin;
}

static double length_of(const struct yore_film *film, const AVFrame *frame) {
  const AVStream *stream = film->file->streams[film->stream];
  if (frame->duration > 0) return seconds(frame->duration, stream->time_base);
  AVRational rate = stream->avg_frame_rate;
  return rate.num > 0 && rate.den > 0 ? av_q2d(av_inv_q(rate)) : 0.04;
}

/// What of the coming packets is decoded: less where the clock is ahead, or a
/// jump goes past them.
static void choose(struct yore_film *film, const AVPacket *packet, double clock) {
  double at = time_of(film, packet->pts != AV_NOPTS_VALUE ? packet->pts : packet->dts, NAN);
  if (isnan(at)) return;
  int jumps = !isnan(film->wanted);
  double late = (jumps ? film->wanted : clock) - at;
  if (film->waits_for_key && (packet->flags & AV_PKT_FLAG_KEY) && late < VERY_LATE)
    film->waits_for_key = 0;
  else if (!jumps && late > VERY_LATE) film->waits_for_key = 1;
  film->codec->skip_frame = film->waits_for_key ? AVDISCARD_NONKEY
                            : late > LATE       ? AVDISCARD_NONREF
                                                : AVDISCARD_DEFAULT;
}

/// Decodes until one more picture is ahead, or the film is over.
static int decode(struct yore_film *film) {
  while (!atomic_load(&film->closing)) {
    int code = avcodec_receive_frame(film->codec, film->frame);
    pthread_mutex_lock(&film->lock);
    double clock = film->clock;
    pthread_mutex_unlock(&film->lock);
    int jumped = !isnan(film->wanted);
    if (code == 0) {
      double at = time_of(film, film->frame->best_effort_timestamp, jumped ? film->wanted : clock);
      double length = length_of(film, film->frame);
      if (jumped && at + length <= film->wanted) {
        // It may turn out to be the last there is.
        av_frame_unref(film->last);
        av_frame_move_ref(film->last, film->frame);
        continue;
      }
      if (!jumped && at + length < clock - 0.02 && ++film->left_out < SHOWN_ONE_IN) {
        av_frame_unref(film->frame);
        continue;
      }
      film->left_out = 0;
      film->wanted = NAN;
      av_frame_unref(film->last);
      code = fetch_and_keep(film, film->frame, at, jumped);
      av_frame_unref(film->frame);
      return code;
    }
    if (code == AVERROR_EOF || (code < 0 && film->draining)) {
      film->wanted = NAN;
      if (jumped && film->last->buf[0]) {
        // A jump to the end, or past it.
        code = fetch_and_keep(film, film->last,
                              time_of(film, film->last->best_effort_timestamp, 0), 1);
        av_frame_unref(film->last);
        // Decoded again, by the processor.
        if (code < 0 || !isnan(film->wanted)) return code;
      }
      pthread_mutex_lock(&film->lock);
      film->over = 1;
      pthread_cond_broadcast(&film->made);
      pthread_mutex_unlock(&film->lock);
      return 0;
    }
    // A damaged piece: the next one may be whole.
    if (code == AVERROR_INVALIDDATA) continue;
    if (code != AVERROR(EAGAIN)) return failed(film, "Decode the film", code);
    code = av_read_frame(film->file, film->packet);
    if (code < 0) {
      // Its end, or a cut-off file: what the decoder still holds comes out.
      film->draining = 1;
      avcodec_send_packet(film->codec, NULL);
      continue;
    }
    if (film->packet->stream_index == film->stream) {
      choose(film, film->packet, clock);
      code = avcodec_send_packet(film->codec, film->packet);
    }
    av_packet_unref(film->packet);
    if (code == AVERROR(ENOMEM)) return failed(film, "Decode the film", code);
  }
  return 0;
}

static void jump(struct yore_film *film, double to) {
  AVStream *stream = film->file->streams[film->stream];
  double stamps = floor((to + film->origin) / av_q2d(stream->time_base));
  int64_t stamp = isnan(stamps) ? 0 : (int64_t)fmax(-FAR_STAMP, fmin(FAR_STAMP, stamps));
  // One that cannot be jumped in goes on from where it is.
  int code = av_seek_frame(film->file, film->stream, stamp, AVSEEK_FLAG_BACKWARD);
  if (code < 0) av_seek_frame(film->file, film->stream, stamp, 0);
  avcodec_flush_buffers(film->codec);
  av_frame_unref(film->last);
  film->wanted = to;
  film->draining = 0;
  film->waits_for_key = 0;
}

static void free_film(struct yore_film *film) {
  sws_freeContext(film->scale);
  avcodec_free_context(&film->codec);
  av_packet_free(&film->packet);
  av_frame_free(&film->frame);
  av_frame_free(&film->last);
  av_frame_free(&film->fetched);
  avformat_close_input(&film->file);
  yore_input_close(&film->input);
  for (int index = 0; index < AHEAD; index++) av_free(film->ahead[index].pixels);
  av_free(film->shown.pixels);
  av_free(film->turned);
  free(film->path);
  pthread_cond_destroy(&film->asked);
  pthread_cond_destroy(&film->made);
  pthread_mutex_destroy(&film->lock);
  free(film);
}

static void *run(void *of) {
  struct yore_film *film = of;
  int code = open_film(film);
  pthread_mutex_lock(&film->lock);
  while (!atomic_load(&film->closing)) {
    int full = film->over || film->count == AHEAD;
    if (code < 0 || (film->seeking ? film->answer && film->count : full)) {
      pthread_cond_wait(&film->asked, &film->lock);
      continue;
    }
    int seeking = film->seeking;
    double to = film->seek_to;
    if (seeking) {
      film->seeking = 0;
      film->answered = film->jumps;
      film->over = 0;
      film->first = (film->first + film->count) % AHEAD;
      film->count = 0;
      // Nothing before the answer is due.
      film->fresh = 0;
    }
    pthread_mutex_unlock(&film->lock);
    if (seeking) jump(film, to);
    code = decode(film);
    pthread_mutex_lock(&film->lock);
  }
  pthread_mutex_unlock(&film->lock);
  free_film(film);
  return NULL;
}

/// Begins to open a copy of `data`, or the file at `path` when that is given;
/// `yore_film_state` says when it is open. Null: no memory, or no thread.
/// `file`: one that is open, where there are neither data nor a path.
static struct yore_film *begin(const uint8_t *data, size_t bytes, const char *path, int file,
                               int hardware) {
  av_log_set_level(AV_LOG_QUIET);
  struct yore_film *film = calloc(1, sizeof *film);
  if (!film) return NULL;
  pthread_mutex_init(&film->lock, NULL);
  pthread_condattr_t steady;
  pthread_condattr_init(&steady);
  pthread_condattr_setclock(&steady, CLOCK_MONOTONIC);
  pthread_cond_init(&film->asked, NULL);
  pthread_cond_init(&film->made, &steady);
  pthread_condattr_destroy(&steady);
  film->fit_width = FIRST_WIDTH;
  film->fit_height = FIRST_HEIGHT;
  film->hardware = hardware;
  film->fresh = 1;
  film->left_out = SHOWN_ONE_IN;
  film->wanted = NAN;
  film->input.stop = &film->closing;
  film->input.file = file;
  if (path) film->path = strdup(path);
  int ready = path ? film->path != NULL
                   : file >= 0 || yore_input_open(&film->input, data, bytes, NULL) >= 0;
  pthread_t thread;
  pthread_attr_t alone;
  pthread_attr_init(&alone);
  // It ends itself: whoever closes a film does not wait for its decoder.
  pthread_attr_setdetachstate(&alone, PTHREAD_CREATE_DETACHED);
  ready = ready && pthread_create(&thread, &alone, run, film) == 0;
  pthread_attr_destroy(&alone);
  if (ready) return film;
  free_film(film);
  return NULL;
}

struct yore_film *yore_film_open(const uint8_t *data, size_t bytes, int hardware) {
  return begin(data, bytes, NULL, -1, hardware);
}

struct yore_film *yore_film_open_file(const char *path, int hardware) {
  return begin(NULL, 0, path, -1, hardware);
}

struct yore_film *yore_film_open_fd(int file, int hardware) {
  return begin(NULL, 0, NULL, file, hardware);
}

void yore_film_close(struct yore_film *film) {
  pthread_mutex_lock(&film->lock);
  atomic_store(&film->closing, 1);
  pthread_cond_broadcast(&film->asked);
  pthread_mutex_unlock(&film->lock);
}

int yore_film_state(struct yore_film *film, double *out) {
  pthread_mutex_lock(&film->lock);
  int state = film->state;
  out[0] = film->width;
  out[1] = film->height;
  out[2] = film->duration;
  out[3] = film->sound;
  out[4] = film->over && !film->count && !film->seeking;
  pthread_mutex_unlock(&film->lock);
  return state;
}

const char *yore_film_error(const struct yore_film *film) { return film->why; }

const uint8_t *yore_film_take(struct yore_film *film, double clock, double *out) {
  const uint8_t *pixels = NULL;
  pthread_mutex_lock(&film->lock);
  if (!film->seeking) film->clock = clock;
  while (film->count && (film->fresh || (!film->seeking && film->ahead[film->first].at <= clock))) {
    struct picture taken = film->ahead[film->first];
    film->ahead[film->first] = film->shown;
    film->shown = taken;
    film->first = (film->first + 1) % AHEAD;
    film->count--;
    film->fresh = film->answer = 0;
    pixels = taken.pixels;
  }
  out[0] = film->shown.width;
  out[1] = film->shown.height;
  out[2] = film->shown.stride;
  out[3] = film->shown.at;
  out[4] = film->count ? film->ahead[film->first].at : -1;
  if (film->count < AHEAD) pthread_cond_broadcast(&film->asked);
  pthread_mutex_unlock(&film->lock);
  return pixels;
}

void yore_film_seek(struct yore_film *film, double to) {
  pthread_mutex_lock(&film->lock);
  film->seeking = 1;
  film->jumps++;
  film->seek_to = to;
  film->clock = to;
  pthread_cond_broadcast(&film->asked);
  pthread_mutex_unlock(&film->lock);
}

void yore_film_fit(struct yore_film *film, int width, int height, int cover) {
  pthread_mutex_lock(&film->lock);
  film->fit_width = width < 1 ? 1 : width;
  film->fit_height = height < 1 ? 1 : height;
  film->cover = cover;
  pthread_mutex_unlock(&film->lock);
}

void yore_film_clock(struct yore_film *film, double clock) {
  pthread_mutex_lock(&film->lock);
  if (!film->seeking && !isnan(clock)) film->clock = clock;
  pthread_mutex_unlock(&film->lock);
}

int yore_film_next(struct yore_film *film, int ms, const uint8_t **pixels, double *out) {
  struct timespec until;
  clock_gettime(CLOCK_MONOTONIC, &until);
  until.tv_sec += ms / 1000;
  until.tv_nsec += (long)(ms % 1000) * 1000000;
  if (until.tv_nsec >= 1000000000) {
    until.tv_sec++;
    until.tv_nsec -= 1000000000;
  }
  pthread_mutex_lock(&film->lock);
  int late = 0;
  while (!late && film->state != FAILED && !film->count && (film->seeking || !film->over))
    late = pthread_cond_timedwait(&film->made, &film->lock, &until) == ETIMEDOUT;
  int there = 0;
  if (film->state == FAILED) {
    there = -1;
  } else if (film->count) {
    there = 1;
    struct picture taken = film->ahead[film->first];
    film->ahead[film->first] = film->shown;
    film->shown = taken;
    film->first = (film->first + 1) % AHEAD;
    film->count--;
    *pixels = taken.pixels;
    out[0] = taken.width;
    out[1] = taken.height;
    out[2] = taken.stride;
    out[3] = taken.at;
    out[4] = film->fresh;
    out[5] = taken.jumps;
    film->fresh = film->answer = 0;
    pthread_cond_broadcast(&film->asked);
  } else if (film->over && !film->seeking) {
    there = 2;
    out[5] = film->answered;
  }
  pthread_mutex_unlock(&film->lock);
  return there;
}
