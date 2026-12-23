// What a file is decoded from: a copy of its bytes, or the file itself, read as
// it is needed. A film is larger than anybody wants in memory.
#pragma once
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>

#include <libavformat/avformat.h>

struct yore_input {
  uint8_t *data; // Null: it is `file` that is read.
  int file;
  int64_t bytes;
  int64_t at;
  AVIOContext *io;
  // Nothing more is read once this is set. May be null.
  const atomic_int *stop;
};

/// Opens a copy of `data`, or the file at `path` when that is given. An
/// AVERROR when it cannot; `yore_input_close` either way.
int yore_input_open(struct yore_input *input, const uint8_t *data, size_t bytes, const char *path);
/// The same of a file that is open, which becomes the input's.
int yore_input_take(struct yore_input *input, int file);
/// The dictionary a decoder is opened with: pictures of no more than 8K. The
/// size in a file is the first thing it can lie about.
AVDictionary *yore_input_limits(void);
/// `avformat_find_stream_info`, which decodes a little of everything, within
/// those limits.
int yore_input_look(AVFormatContext *file);
void yore_input_close(struct yore_input *input);
/// Has `file` read `input` and nothing else: a playlist in it must open neither
/// files nor addresses.
int yore_input_give(struct yore_input *input, AVFormatContext *file);
