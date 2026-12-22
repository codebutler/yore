// Decodes the sound of a file held in memory, with the system's FFmpeg:
// whatever that knows (MP3, AAC, Vorbis, Opus, FLAC, WAV, …) becomes floats,
// interleaved, at the file's own rate. libyore-media.so, called from
// TypeScript (audio/decoder-linux.ts), on one thread at a time.
#include <errno.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/opt.h>
#include <libswresample/swresample.h>

#define EXPORT __attribute__((visibility("default")))
#define IO_BYTES (64 * 1024)
#define MAX_CHANNELS 8

struct yore_media {
  uint8_t *data;
  int64_t bytes;
  int64_t at;

  AVFormatContext *file;
  AVIOContext *io;
  AVCodecContext *codec;
  SwrContext *convert;
  AVPacket *packet;
  AVFrame *frame;
  int stream;
  int rate;
  int channels;

  // Decoded and not read yet, `ready` frames from `start` on.
  float *samples;
  int room;
  int start;
  int ready;
  // After a jump: frames before this one are not wanted. -1: all are.
  int64_t wanted;
  int draining;
  int over;
};

static _Thread_local char last_error[256];

static int failed(const char *what, int code) {
  char why[AV_ERROR_MAX_STRING_SIZE] = "";
  av_strerror(code, why, sizeof why);
  snprintf(last_error, sizeof last_error, "%s: %s", what, why);
  return -1;
}

static int read_bytes(void *of, uint8_t *into, int room) {
  struct yore_media *media = of;
  int64_t left = media->bytes - media->at;
  if (left <= 0) return AVERROR_EOF;
  int count = left < room ? (int)left : room;
  memcpy(into, media->data + media->at, (size_t)count);
  media->at += count;
  return count;
}

static int64_t seek_bytes(void *of, int64_t to, int whence) {
  struct yore_media *media = of;
  if (whence == AVSEEK_SIZE) return media->bytes;
  whence &= ~AVSEEK_FORCE;
  if (whence == SEEK_CUR) to += media->at;
  else if (whence == SEEK_END) to += media->bytes;
  else if (whence != SEEK_SET) return AVERROR(EINVAL);
  if (to < 0 || to > media->bytes) return AVERROR(EINVAL);
  return media->at = to;
}

EXPORT const char *yore_media_error(void) { return last_error; }

EXPORT void yore_media_close(struct yore_media *media) {
  if (!media) return;
  swr_free(&media->convert);
  avcodec_free_context(&media->codec);
  av_packet_free(&media->packet);
  av_frame_free(&media->frame);
  avformat_close_input(&media->file);
  if (media->io) av_freep(&media->io->buffer);
  avio_context_free(&media->io);
  free(media->samples);
  free(media->data);
  free(media);
}

static int open_file(struct yore_media *media) {
  uint8_t *buffer = av_malloc(IO_BYTES);
  media->io = buffer ? avio_alloc_context(buffer, IO_BYTES, 0, media, read_bytes, NULL, seek_bytes)
                     : NULL;
  media->file = avformat_alloc_context();
  media->packet = av_packet_alloc();
  media->frame = av_frame_alloc();
  if (!media->io) av_free(buffer);
  if (!media->io || !media->file || !media->packet || !media->frame)
    return failed("Open the sound", AVERROR(ENOMEM));
  media->file->pb = media->io;
  // Only these bytes: a playlist in them must not open files or addresses.
  media->file->flags |= AVFMT_FLAG_CUSTOM_IO;
  media->file->protocol_whitelist = av_strdup("none");
  int code = avformat_open_input(&media->file, NULL, NULL, NULL);
  if (code < 0) return failed("Not a sound file", code);
  code = avformat_find_stream_info(media->file, NULL);
  if (code < 0) return failed("Read the sound's format", code);
  const AVCodec *codec = NULL;
  media->stream = av_find_best_stream(media->file, AVMEDIA_TYPE_AUDIO, -1, -1, &codec, 0);
  if (media->stream < 0) return failed("There is no sound in it", media->stream);
  // Its cover picture and its video are not read.
  for (unsigned index = 0; index < media->file->nb_streams; index++)
    if ((int)index != media->stream) media->file->streams[index]->discard = AVDISCARD_ALL;
  media->codec = avcodec_alloc_context3(codec);
  if (!media->codec) return failed("Open the sound", AVERROR(ENOMEM));
  AVStream *stream = media->file->streams[media->stream];
  code = avcodec_parameters_to_context(media->codec, stream->codecpar);
  if (code >= 0) {
    media->codec->pkt_timebase = stream->time_base;
    code = avcodec_open2(media->codec, codec, NULL);
  }
  if (code < 0) return failed("Open the sound's decoder", code);
  media->rate = media->codec->sample_rate;
  media->channels = media->codec->ch_layout.nb_channels;
  if (media->rate < 4000 || media->rate > 192000 || media->channels < 1 ||
      media->channels > MAX_CHANNELS)
    return failed("Unsupported audio format", AVERROR(ENOSYS));
  return 0;
}

/// Opens a copy of `data`; NULL when it is no sound (`yore_media_error`).
EXPORT struct yore_media *yore_media_open(const uint8_t *data, size_t bytes) {
  av_log_set_level(AV_LOG_QUIET);
  struct yore_media *media = calloc(1, sizeof *media);
  if (!media) return NULL;
  media->wanted = -1;
  media->bytes = (int64_t)bytes;
  media->data = malloc(bytes ? bytes : 1);
  if (!media->data) {
    failed("Open the sound", AVERROR(ENOMEM));
  } else {
    memcpy(media->data, data, bytes);
    if (open_file(media) == 0) return media;
  }
  yore_media_close(media);
  return NULL;
}

/// Its rate, its channels and how many seconds it lasts (0: nobody knows).
EXPORT void yore_media_format(const struct yore_media *media, double *out) {
  const AVStream *stream = media->file->streams[media->stream];
  double duration = 0;
  if (stream->duration != AV_NOPTS_VALUE)
    duration = (double)stream->duration * av_q2d(stream->time_base);
  else if (media->file->duration != AV_NOPTS_VALUE)
    duration = (double)media->file->duration / AV_TIME_BASE;
  out[0] = media->rate;
  out[1] = media->channels;
  out[2] = duration > 0 && isfinite(duration) ? duration : 0;
}

/// Makes room for `frames` more, what is waiting moved to the front.
static int make_room(struct yore_media *media, int frames) {
  size_t frame_bytes = sizeof(float) * (size_t)media->channels;
  if (media->start && media->ready)
    memmove(media->samples, media->samples + (size_t)media->start * (size_t)media->channels,
            (size_t)media->ready * frame_bytes);
  media->start = 0;
  if (media->ready + frames <= media->room) return 0;
  int room = media->ready + frames;
  float *grown = realloc(media->samples, (size_t)room * frame_bytes);
  if (!grown) return failed("Decode the sound", AVERROR(ENOMEM));
  media->samples = grown;
  media->room = room;
  return 0;
}

/// Turns the decoded frame into floats, without what a jump goes past.
static int keep(struct yore_media *media) {
  AVFrame *frame = media->frame;
  // The converter is made for what the decoder gives, which can change.
  AVChannelLayout layout;
  av_channel_layout_default(&layout, media->channels);
  if (frame->ch_layout.nb_channels == media->channels)
    av_channel_layout_copy(&layout, &frame->ch_layout);
  int code = swr_alloc_set_opts2(&media->convert, &layout, AV_SAMPLE_FMT_FLT, media->rate,
                                 &frame->ch_layout, frame->format, frame->sample_rate, 0, NULL);
  av_channel_layout_uninit(&layout);
  if (code >= 0) code = swr_init(media->convert);
  if (code < 0) return failed("Convert the sound", code);
  int most = swr_get_out_samples(media->convert, frame->nb_samples);
  if (most < 0) return failed("Convert the sound", most);
  if (make_room(media, most) < 0) return -1;
  uint8_t *to = (uint8_t *)(media->samples + (size_t)media->ready * (size_t)media->channels);
  int made = swr_convert(media->convert, &to, most, (const uint8_t *const *)frame->extended_data,
                         frame->nb_samples);
  if (made < 0) return failed("Convert the sound", made);
  if (media->wanted >= 0) {
    AVStream *stream = media->file->streams[media->stream];
    int64_t first = stream->start_time == AV_NOPTS_VALUE ? 0 : stream->start_time;
    int64_t pts = frame->best_effort_timestamp;
    int64_t at = pts == AV_NOPTS_VALUE
                     ? media->wanted
                     : av_rescale_q(pts - first, stream->time_base, (AVRational){1, media->rate});
    int64_t past = media->wanted - at;
    if (past >= made) return 0;
    if (past > 0) {
      made -= (int)past;
      memmove(to, to + (size_t)past * sizeof(float) * (size_t)media->channels,
              (size_t)made * sizeof(float) * (size_t)media->channels);
    }
    media->wanted = -1;
  }
  media->ready += made;
  return 0;
}

/// Decodes until something is ready, or it is over.
static int decode(struct yore_media *media) {
  while (!media->ready && !media->over) {
    int code = avcodec_receive_frame(media->codec, media->frame);
    if (code == 0) {
      code = keep(media);
      av_frame_unref(media->frame);
      if (code < 0) return -1;
      continue;
    }
    if (code == AVERROR_EOF) {
      media->over = 1;
      break;
    }
    if (code != AVERROR(EAGAIN)) {
      // A damaged piece: the next one may be whole.
      if (code == AVERROR_INVALIDDATA && !media->draining) continue;
      return failed("Decode the sound", code);
    }
    code = av_read_frame(media->file, media->packet);
    if (code < 0) {
      // Its end, or a cut-off file: what the decoder still holds comes out.
      media->draining = 1;
      avcodec_send_packet(media->codec, NULL);
      continue;
    }
    if (media->packet->stream_index == media->stream) {
      code = avcodec_send_packet(media->codec, media->packet);
      if (code == AVERROR(ENOMEM)) {
        av_packet_unref(media->packet);
        return failed("Decode the sound", code);
      }
    }
    av_packet_unref(media->packet);
  }
  return 0;
}

/// Reads up to `frames` frames into `out`; how many, 0 at the end, -1 when
/// it cannot.
EXPORT int yore_media_read(struct yore_media *media, float *out, int frames) {
  int done = 0;
  while (done < frames) {
    if (!media->ready && decode(media) < 0) return -1;
    if (!media->ready) break;
    int count = media->ready < frames - done ? media->ready : frames - done;
    size_t channels = (size_t)media->channels;
    memcpy(out + (size_t)done * channels, media->samples + (size_t)media->start * channels,
           (size_t)count * channels * sizeof(float));
    media->start += count;
    media->ready -= count;
    done += count;
  }
  return done;
}

/// Goes on from `seconds`. -1 when it cannot.
EXPORT int yore_media_seek(struct yore_media *media, double seconds) {
  AVStream *stream = media->file->streams[media->stream];
  int64_t wanted = (int64_t)(seconds * media->rate);
  int64_t first = stream->start_time == AV_NOPTS_VALUE ? 0 : stream->start_time;
  int64_t to = first + av_rescale_q(wanted, (AVRational){1, media->rate}, stream->time_base);
  int code = av_seek_frame(media->file, media->stream, to, AVSEEK_FLAG_BACKWARD);
  if (code < 0) return failed("Jump in the sound", code);
  avcodec_flush_buffers(media->codec);
  media->ready = media->start = 0;
  media->wanted = wanted;
  media->draining = media->over = 0;
  return 0;
}
