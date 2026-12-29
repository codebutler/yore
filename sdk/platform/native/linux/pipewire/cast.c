// One PipeWire stream per picture the desktop shares: a video source that
// recorders, browsers and calls read. PipeWire has a thread of its own; every
// call here comes from the desktop's, and takes the loop's lock.
//
// The bytes are RGBx, one frame at a time, pushed when something changed: the
// stream drives itself, at whatever rate that is.
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <pipewire/pipewire.h>
#include <spa/param/video/format-utils.h>
#include <spa/pod/builder.h>

#define EXPORT __attribute__((visibility("default")))
#define MOST_BUFFERS 8

struct cast {
  struct pw_thread_loop *loop;
  struct pw_context *context;
  struct pw_core *core;
  struct pw_stream *stream;
  struct spa_hook stream_listener;
  uint32_t width, height; // asked for
  uint32_t max_fps;
  struct spa_video_info_raw format; // agreed on
  uint64_t frames;
  int state; // 0 connecting, 1 waiting for a reader, 2 read now, -1 over
  char error[256];
};

static char last_error[256];

static int32_t stride_of(uint32_t width) { return (int32_t)(width * 4); }

static const struct spa_pod *formats(struct cast *c, struct spa_pod_builder *b) {
  return spa_pod_builder_add_object(
      b, SPA_TYPE_OBJECT_Format, SPA_PARAM_EnumFormat,
      SPA_FORMAT_mediaType, SPA_POD_Id(SPA_MEDIA_TYPE_video),
      SPA_FORMAT_mediaSubtype, SPA_POD_Id(SPA_MEDIA_SUBTYPE_raw),
      SPA_FORMAT_VIDEO_format,
      SPA_POD_CHOICE_ENUM_Id(3, SPA_VIDEO_FORMAT_RGBx, SPA_VIDEO_FORMAT_RGBx, SPA_VIDEO_FORMAT_RGBA),
      SPA_FORMAT_VIDEO_size, SPA_POD_Rectangle(&SPA_RECTANGLE(c->width, c->height)),
      SPA_FORMAT_VIDEO_framerate, SPA_POD_Fraction(&SPA_FRACTION(0, 1)),
      SPA_FORMAT_VIDEO_maxFramerate,
      SPA_POD_CHOICE_RANGE_Fraction(&SPA_FRACTION(c->max_fps, 1), &SPA_FRACTION(1, 1),
                                    &SPA_FRACTION(c->max_fps, 1)));
}

static void on_state(void *data, enum pw_stream_state old, enum pw_stream_state state,
                     const char *error) {
  struct cast *c = data;
  (void)old;
  if (state == PW_STREAM_STATE_ERROR) {
    snprintf(c->error, sizeof c->error, "%s", error ? error : "the stream failed");
    c->state = -1;
  } else if (state == PW_STREAM_STATE_UNCONNECTED) {
    // PipeWire went away, or was started again.
    if (c->state > 0) c->state = -1;
  } else if (state == PW_STREAM_STATE_STREAMING) {
    c->state = 2;
  } else if (state == PW_STREAM_STATE_PAUSED) {
    c->state = 1;
  }
}

static void on_param(void *data, uint32_t id, const struct spa_pod *param) {
  struct cast *c = data;
  if (!param || id != SPA_PARAM_Format) return;
  if (spa_format_video_raw_parse(param, &c->format) < 0) return;
  uint8_t room[1024];
  struct spa_pod_builder b = SPA_POD_BUILDER_INIT(room, sizeof room);
  int32_t stride = stride_of(c->format.size.width);
  const struct spa_pod *params[2];
  params[0] = spa_pod_builder_add_object(
      &b, SPA_TYPE_OBJECT_ParamBuffers, SPA_PARAM_Buffers,
      SPA_PARAM_BUFFERS_buffers, SPA_POD_CHOICE_RANGE_Int(4, 2, MOST_BUFFERS),
      SPA_PARAM_BUFFERS_blocks, SPA_POD_Int(1),
      SPA_PARAM_BUFFERS_size, SPA_POD_Int(stride * (int32_t)c->format.size.height),
      SPA_PARAM_BUFFERS_stride, SPA_POD_Int(stride),
      SPA_PARAM_BUFFERS_dataType, SPA_POD_CHOICE_FLAGS_Int(1 << SPA_DATA_MemFd));
  params[1] = spa_pod_builder_add_object(
      &b, SPA_TYPE_OBJECT_ParamMeta, SPA_PARAM_Meta,
      SPA_PARAM_META_type, SPA_POD_Id(SPA_META_Header),
      SPA_PARAM_META_size, SPA_POD_Int(sizeof(struct spa_meta_header)));
  pw_stream_update_params(c->stream, params, 2);
}

static const struct pw_stream_events events = {
    PW_VERSION_STREAM_EVENTS,
    .state_changed = on_state,
    .param_changed = on_param,
};

static void destroy(struct cast *c) {
  if (c->loop) pw_thread_loop_stop(c->loop);
  if (c->stream) pw_stream_destroy(c->stream);
  if (c->core) pw_core_disconnect(c->core);
  if (c->context) pw_context_destroy(c->context);
  if (c->loop) pw_thread_loop_destroy(c->loop);
  free(c);
}

static struct cast *failed(struct cast *c, const char *what) {
  snprintf(last_error, sizeof last_error, "%s: %s", what, strerror(errno));
  destroy(c);
  return NULL;
}

/// Opens a stream of pictures `width` by `height`. NULL when there is no
/// PipeWire to take it (`yore_cast_error`).
EXPORT struct cast *yore_cast_open(uint32_t width, uint32_t height, uint32_t max_fps) {
  struct cast *c = calloc(1, sizeof *c);
  if (!c) return NULL;
  c->width = width;
  c->height = height;
  c->max_fps = max_fps ? max_fps : 30;
  // Counted: only the first call does anything.
  pw_init(NULL, NULL);
  c->loop = pw_thread_loop_new("yore-cast", NULL);
  if (!c->loop) return failed(c, "PipeWire's thread");
  c->context = pw_context_new(pw_thread_loop_get_loop(c->loop), NULL, 0);
  if (!c->context) return failed(c, "PipeWire's context");
  c->core = pw_context_connect(c->context, NULL, 0);
  if (!c->core) return failed(c, "PipeWire does not answer");
  c->stream = pw_stream_new(c->core, "yore-screen",
                            pw_properties_new(PW_KEY_MEDIA_CLASS, "Video/Source",
                                              PW_KEY_NODE_DESCRIPTION, "Yore's screen", NULL));
  if (!c->stream) return failed(c, "PipeWire's stream");
  pw_stream_add_listener(c->stream, &c->stream_listener, &events, c);
  uint8_t room[1024];
  struct spa_pod_builder b = SPA_POD_BUILDER_INIT(room, sizeof room);
  const struct spa_pod *params[1] = {formats(c, &b)};
  if (pw_stream_connect(c->stream, PW_DIRECTION_OUTPUT, PW_ID_ANY,
                        PW_STREAM_FLAG_DRIVER | PW_STREAM_FLAG_MAP_BUFFERS, params, 1) < 0)
    return failed(c, "PipeWire refused the stream");
  if (pw_thread_loop_start(c->loop) < 0) return failed(c, "PipeWire's thread");
  return c;
}

EXPORT const char *yore_cast_error(struct cast *c) { return c ? c->error : last_error; }

EXPORT int yore_cast_state(struct cast *c) {
  pw_thread_loop_lock(c->loop);
  int state = c->state;
  pw_thread_loop_unlock(c->loop);
  return state;
}

/// The stream's node, by which readers are given it; -1 until it has one.
EXPORT int64_t yore_cast_node(struct cast *c) {
  pw_thread_loop_lock(c->loop);
  uint32_t id = pw_stream_get_node_id(c->stream);
  pw_thread_loop_unlock(c->loop);
  return id == SPA_ID_INVALID ? -1 : (int64_t)id;
}

/// The pictures are another size from now on: readers agree on it anew, and
/// ones of the old size are dropped until they have.
EXPORT void yore_cast_resize(struct cast *c, uint32_t width, uint32_t height) {
  pw_thread_loop_lock(c->loop);
  if (c->width != width || c->height != height) {
    c->width = width;
    c->height = height;
    uint8_t room[1024];
    struct spa_pod_builder b = SPA_POD_BUILDER_INIT(room, sizeof room);
    const struct spa_pod *params[1] = {formats(c, &b)};
    pw_stream_update_params(c->stream, params, 1);
  }
  pw_thread_loop_unlock(c->loop);
}

/// Shows readers a picture: `length` bytes of RGBx, tightly packed. 1 when it
/// went out, 0 when nobody reads or no buffer is free.
EXPORT int yore_cast_push(struct cast *c, const uint8_t *pixels, uint32_t length, uint32_t width,
                          uint32_t height) {
  int sent = 0;
  pw_thread_loop_lock(c->loop);
  int32_t row = stride_of(width);
  if (c->state == 2 && c->format.size.width == width && c->format.size.height == height &&
      (uint64_t)length >= (uint64_t)row * height) {
    struct pw_buffer *buffer = pw_stream_dequeue_buffer(c->stream);
    if (buffer) {
      struct spa_data *data = &buffer->buffer->datas[0];
      uint32_t bytes = (uint32_t)row * height;
      int fits = data->data && data->maxsize >= bytes;
      if (fits) memcpy(data->data, pixels, bytes);
      data->chunk->offset = 0;
      data->chunk->stride = row;
      data->chunk->size = fits ? bytes : 0;
      data->chunk->flags = fits ? SPA_CHUNK_FLAG_NONE : SPA_CHUNK_FLAG_CORRUPTED;
      struct spa_meta_header *header =
          spa_buffer_find_meta_data(buffer->buffer, SPA_META_Header, sizeof *header);
      if (header) {
        struct timespec now;
        clock_gettime(CLOCK_MONOTONIC, &now);
        header->pts = SPA_TIMESPEC_TO_NSEC(&now);
        header->flags = 0;
        header->seq = c->frames;
        header->dts_offset = 0;
      }
      c->frames++;
      pw_stream_queue_buffer(c->stream, buffer);
      sent = fits;
    }
  }
  pw_thread_loop_unlock(c->loop);
  return sent;
}

EXPORT void yore_cast_close(struct cast *c) { destroy(c); }
