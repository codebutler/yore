#include "input.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <libavutil/mem.h>

#define IO_BYTES (64 * 1024)

static int read_bytes(void *of, uint8_t *into, int room) {
  struct yore_input *input = of;
  if (input->stop && atomic_load(input->stop)) return AVERROR_EXIT;
  int64_t left = input->bytes - input->at;
  if (left <= 0) return AVERROR_EOF;
  ssize_t count = left < room ? (ssize_t)left : room;
  if (input->data) {
    memcpy(into, input->data + input->at, (size_t)count);
  } else {
    do count = pread(input->file, into, (size_t)count, input->at);
    while (count < 0 && errno == EINTR);
    if (count < 0) return AVERROR(errno);
    if (count == 0) return AVERROR_EOF; // It is shorter than it was.
  }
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

int yore_input_open(struct yore_input *input, const uint8_t *data, size_t bytes, const char *path) {
  input->file = -1;
  if (path) {
    input->file = open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK);
    struct stat info;
    if (input->file < 0 || fstat(input->file, &info) < 0) return AVERROR(errno);
    if (!S_ISREG(info.st_mode)) return AVERROR(EINVAL);
    input->bytes = info.st_size;
    return 0;
  }
  input->data = malloc(bytes ? bytes : 1);
  if (!input->data) return AVERROR(ENOMEM);
  memcpy(input->data, data, bytes);
  input->bytes = (int64_t)bytes;
  return 0;
}

int yore_input_give(struct yore_input *input, AVFormatContext *file) {
  uint8_t *buffer = av_malloc(IO_BYTES);
  if (!buffer) return AVERROR(ENOMEM);
  input->io = avio_alloc_context(buffer, IO_BYTES, 0, input, read_bytes, NULL, seek_bytes);
  if (!input->io) {
    av_free(buffer);
    return AVERROR(ENOMEM);
  }
  file->pb = input->io;
  file->flags |= AVFMT_FLAG_CUSTOM_IO;
  file->protocol_whitelist = av_strdup("none");
  return file->protocol_whitelist ? 0 : AVERROR(ENOMEM);
}

void yore_input_close(struct yore_input *input) {
  if (input->io) av_freep(&input->io->buffer);
  avio_context_free(&input->io);
  free(input->data);
  input->data = NULL;
  if (input->file >= 0) close(input->file);
  input->file = -1;
}
