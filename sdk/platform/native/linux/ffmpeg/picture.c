// Decodes one picture (PNG, JPEG, WebP, GIF, BMP) that lies in memory, and makes
// it no larger than it is shown. Called by yore-media (apart.c).
//
// A whole file is what these decoders take, so nothing looks for a format in it:
// its first bytes say which of the five it is, or it is none.
#include <errno.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <libavcodec/avcodec.h>
#include <libswscale/swscale.h>

#include "calls.h"

#define MOST_SIDE 4096
#define MOST_SHOWN 1024

static char last_error[256];

const char *yore_picture_error(void) { return last_error; }

static void failed(const char *what, int code) {
  char why[AV_ERROR_MAX_STRING_SIZE] = "";
  av_strerror(code, why, sizeof why);
  snprintf(last_error, sizeof last_error, "%s: %s", what, why);
}

static enum AVCodecID kind_of(const uint8_t *data, size_t bytes) {
  if (bytes < 16) return AV_CODEC_ID_NONE;
  if (!memcmp(data, "\x89PNG\r\n\x1a\n", 8)) return AV_CODEC_ID_PNG;
  if (!memcmp(data, "\xff\xd8\xff", 3)) return AV_CODEC_ID_MJPEG;
  if (!memcmp(data, "RIFF", 4) && !memcmp(data + 8, "WEBP", 4)) return AV_CODEC_ID_WEBP;
  if (!memcmp(data, "GIF8", 4)) return AV_CODEC_ID_GIF;
  if (!memcmp(data, "BM", 2)) return AV_CODEC_ID_BMP;
  return AV_CODEC_ID_NONE;
}

/// The first picture in it. An AVERROR when there is none, or a larger one than
/// is read: the decoder refuses that by its header, before it makes room.
static int decode(const uint8_t *data, size_t bytes, AVFrame *frame) {
  const AVCodec *kind = avcodec_find_decoder(kind_of(data, bytes));
  if (!kind) return AVERROR_DECODER_NOT_FOUND;
  AVCodecContext *codec = avcodec_alloc_context3(kind);
  AVPacket *packet = av_packet_alloc();
  int code = codec && packet ? av_new_packet(packet, (int)bytes) : AVERROR(ENOMEM);
  if (code >= 0) {
    memcpy(packet->data, data, bytes);
    packet->flags |= AV_PKT_FLAG_KEY;
    codec->thread_count = 1;
    codec->max_pixels = (int64_t)MOST_SIDE * MOST_SIDE;
    code = avcodec_open2(codec, kind, NULL);
  }
  if (code >= 0) code = avcodec_send_packet(codec, packet);
  if (code >= 0) code = avcodec_send_packet(codec, NULL);
  if (code >= 0) code = avcodec_receive_frame(codec, frame);
  av_packet_free(&packet);
  avcodec_free_context(&codec);
  if (code < 0) return code;
  int fits = frame->width >= 1 && frame->height >= 1 && frame->width <= MOST_SIDE &&
             frame->height <= MOST_SIDE;
  return fits ? 0 : AVERROR(ERANGE);
}

/// `frame` as RGBA, line after line, as large as it is.
static uint8_t *whole(const AVFrame *frame) {
  int width = frame->width, height = frame->height, stride = width * 4;
  struct SwsContext *scale = sws_getContext(width, height, frame->format, width, height,
                                            AV_PIX_FMT_RGBA, SWS_POINT, NULL, NULL, NULL);
  if (!scale) return NULL;
  int space =
      frame->colorspace == AVCOL_SPC_UNSPECIFIED ? AVCOL_SPC_SMPTE170M : (int)frame->colorspace;
  // Refused where a picture has no such colours.
  sws_setColorspaceDetails(scale, sws_getCoefficients(space),
                           frame->color_range == AVCOL_RANGE_JPEG,
                           sws_getCoefficients(SWS_CS_DEFAULT), 1, 0, 1 << 16, 1 << 16);
  // The scaler may write a little past the end of the last line.
  uint8_t *pixels = av_malloc((size_t)stride * (size_t)height + 64);
  uint8_t *planes[4] = {pixels};
  int strides[4] = {stride};
  if (pixels && sws_scale(scale, (const uint8_t *const *)frame->data, frame->linesize, 0, height,
                          planes, strides) < 0)
    av_freep(&pixels);
  sws_freeContext(scale);
  return pixels;
}

/// How the camera was held, and whether the picture is mirrored.
struct held {
  int sideways;             // Its rows are shown as columns.
  int from_right, from_end; // What is shown at the left, or at the top, comes last in it.
};

static struct held held_of(const AVFrame *frame) {
  struct held held = {0};
  const AVFrameSideData *side = av_frame_get_side_data(frame, AV_FRAME_DATA_DISPLAYMATRIX);
  if (!side || side->size < 9 * sizeof(int32_t)) return held;
  // Across is a * column + c * row, and down is b * column + d * row.
  int32_t matrix[9];
  memcpy(matrix, side->data, sizeof matrix);
  int64_t a = matrix[0], b = matrix[1], c = matrix[3], d = matrix[4];
  held.sideways = llabs(b) > llabs(a);
  held.from_right = (held.sideways ? c : a) < 0;
  held.from_end = (held.sideways ? b : d) < 0;
  return held;
}

/// Turns `from` as it was held and makes it smaller: each pixel is the mean of
/// those it stands for, by how much of each is seen.
static uint8_t *smaller(const uint8_t *from, int wide, int high, struct held held, int size,
                        int *width, int *height) {
  int across = held.sideways ? high : wide, down = held.sideways ? wide : high;
  double by = fmin(1, (double)size / (across > down ? across : down));
  *width = (int)fmax(1, (double)lround(across * by));
  *height = (int)fmax(1, (double)lround(down * by));
  size_t count = (size_t)*width * (size_t)*height;
  // Red, green, blue, how much is seen, and of how many.
  uint64_t *sums = calloc(count * 5, sizeof *sums);
  uint8_t *pixels = malloc(count * 4);
  if (!sums || !pixels) {
    free(sums);
    free(pixels);
    return NULL;
  }
  for (int row = 0; row < high; row++) {
    for (int column = 0; column < wide; column++, from += 4) {
      int x = held.sideways ? row : column, y = held.sideways ? column : row;
      if (held.from_right) x = across - 1 - x;
      if (held.from_end) y = down - 1 - y;
      int64_t into = (int64_t)y * *height / down * *width + (int64_t)x * *width / across;
      uint64_t *sum = sums + into * 5;
      for (int part = 0; part < 3; part++) sum[part] += (uint64_t)from[part] * from[3];
      sum[3] += from[3];
      sum[4]++;
    }
  }
  for (size_t at = 0; at < count; at++) {
    const uint64_t *sum = sums + at * 5;
    uint64_t seen = sum[3], of = sum[4];
    uint8_t *pixel = pixels + at * 4;
    for (int part = 0; part < 3; part++)
      pixel[part] = seen ? (uint8_t)((sum[part] + seen / 2) / seen) : 0;
    pixel[3] = of ? (uint8_t)((seen + of / 2) / of) : 0;
  }
  free(sums);
  return pixels;
}

uint8_t *yore_picture(const uint8_t *data, size_t bytes, int size, int *width, int *height) {
  av_log_set_level(AV_LOG_QUIET);
  if (size < 1) size = 1;
  if (size > MOST_SHOWN) size = MOST_SHOWN;
  uint8_t *pixels = NULL;
  AVFrame *frame = av_frame_alloc();
  int code = frame ? decode(data, bytes, frame) : AVERROR(ENOMEM);
  if (code < 0) {
    failed("Read the picture", code);
  } else {
    uint8_t *all = whole(frame);
    if (all)
      pixels = smaller(all, frame->width, frame->height, held_of(frame), size, width, height);
    av_free(all);
    if (!pixels) failed("Show the picture", AVERROR(ENOMEM));
  }
  av_frame_free(&frame);
  return pixels;
}
