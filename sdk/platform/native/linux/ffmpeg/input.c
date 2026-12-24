#include "input.h"

#include <errno.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

#include <libavutil/dict.h>
#include <libavutil/mem.h>

#define IO_BYTES (64 * 1024)
#define MOST_PIXELS (8192 * 4352)

static int read_bytes(void *of, uint8_t *into, int room) {
  struct yore_input *input = of;
  int64_t left = input->bytes - input->at;
  if (left <= 0) return AVERROR_EOF;
  ssize_t count = left < room ? (ssize_t)left : room;
  do count = pread(input->file, into, (size_t)count, input->at);
  while (count < 0 && errno == EINTR);
  if (count < 0) return AVERROR(errno);
  if (count == 0) return AVERROR_EOF; // It is shorter than it was.
  input->at += count;
  return (int)count;
}

static int64_t seek_bytes(void *of, int64_t to, int whence) {
  struct yore_input *input = of;
  if (whence == AVSEEK_SIZE) return input->bytes;
  whence &= ~AVSEEK_FORCE;
  if (whence == SEEK_CUR) to += input->at;
  else if (whence == SEEK_END) to += input->bytes;
  else if (whence != SEEK_SET) return AVERROR(EINVAL);
  if (to < 0 || to > input->bytes) return AVERROR(EINVAL);
  return input->at = to;
}

int yore_input_take(struct yore_input *input, int file) {
  input->file = file;
  struct stat info;
  if (fstat(file, &info) < 0) return AVERROR(errno);
  if (!S_ISREG(info.st_mode)) return AVERROR(EINVAL);
  input->bytes = info.st_size;
  return 0;
}

AVDictionary *yore_input_limits(void) {
  AVDictionary *limits = NULL;
  av_dict_set_int(&limits, "max_pixels", MOST_PIXELS, 0);
  return limits;
}

int yore_input_look(AVFormatContext *file) {
  // It may find more streams as it goes; its answers are for these.
  unsigned count = file->nb_streams;
  AVDictionary **limits = av_calloc((size_t)count + 1, sizeof *limits);
  if (!limits) return AVERROR(ENOMEM);
  for (unsigned index = 0; index < count; index++) limits[index] = yore_input_limits();
  int code = avformat_find_stream_info(file, limits);
  for (unsigned index = 0; index < count; index++) av_dict_free(&limits[index]);
  av_free(limits);
  return code;
}

int yore_input_give(struct yore_input *input, AVFormatContext *file) {
  uint8_t *buffer = av_malloc(IO_BYTES);
  if (!buffer) return AVERROR(ENOMEM);
  file->pb = avio_alloc_context(buffer, IO_BYTES, 0, input, read_bytes, NULL, seek_bytes);
  if (!file->pb) return AVERROR(ENOMEM);
  file->flags |= AVFMT_FLAG_CUSTOM_IO;
  file->protocol_whitelist = av_strdup("none");
  return file->protocol_whitelist ? 0 : AVERROR(ENOMEM);
}
