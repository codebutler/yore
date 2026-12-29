// The open file a film or a sound is decoded from, read as it is needed.
#pragma once
#include <stdint.h>

#include <libavformat/avformat.h>

struct yore_input {
  int file;
  int64_t bytes;
  int64_t at;
};

/// Takes a file that is open. An AVERROR when it is no ordinary one.
int yore_input_take(struct yore_input *input, int file);
/// The dictionary a decoder is opened with: pictures of no more than 8K. The
/// size in a file is the first thing it can lie about.
AVDictionary *yore_input_limits(void);
/// `avformat_find_stream_info`, which decodes a little of everything, within
/// those limits.
int yore_input_look(AVFormatContext *file);
/// Has `file` read `input` and nothing else: a playlist in it must open neither
/// files nor addresses.
int yore_input_give(struct yore_input *input, AVFormatContext *file);
