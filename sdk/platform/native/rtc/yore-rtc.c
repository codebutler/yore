// The native host's WebRTC: libdatachannel's C API, with its callbacks turned
// into a queue the JavaScript thread drains (sdk/platform/native/rtc/ffi.ts).
//
// libdatachannel calls back from its own threads, and every string or buffer
// it hands a callback lives only for that call. Bun's FFI runs JavaScript on
// one thread, so each callback here copies what it was given into an event
// and appends it to a mutex-guarded queue; JavaScript polls `yrtc_next_size`
// and takes events in order with `yrtc_take`. Everything else (descriptions,
// candidates, sending) is libdatachannel's own thread-safe API, called
// directly from JavaScript through this library's exports.
//
// Nothing here knows about Trystero or Yore: it is the event half of a
// browser-shaped RTCPeerConnection (peer-connection.ts is the other half).

#include <rtc/rtc.h>

#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum {
  YRTC_LOCAL_DESCRIPTION = 1, // id = pc; a = type, b = sdp
  YRTC_LOCAL_CANDIDATE = 2,   // id = pc; a = candidate, b = mid
  YRTC_STATE = 3,             // id = pc; arg = rtcState
  YRTC_ICE_STATE = 4,         // id = pc; arg = rtcIceState
  YRTC_GATHERING_STATE = 5,   // id = pc; arg = rtcGatheringState
  YRTC_SIGNALING_STATE = 6,   // id = pc; arg = rtcSignalingState
  YRTC_DATA_CHANNEL = 7,      // id = pc; arg = dc; a = label
  YRTC_OPEN = 8,              // id = dc
  YRTC_CLOSED = 9,            // id = dc
  YRTC_ERROR = 10,            // id = dc; a = message
  YRTC_MESSAGE = 11,          // id = dc; arg = 1 binary, 0 text; a = bytes
  YRTC_BUFFERED_LOW = 12,     // id = dc
};

typedef struct Event {
  struct Event *next;
  int32_t kind;
  int32_t id;
  int32_t arg;
  uint32_t length_a;
  uint32_t length_b;
  // length_a bytes, then length_b bytes.
  uint8_t bytes[];
} Event;

static pthread_mutex_t queue_lock = PTHREAD_MUTEX_INITIALIZER;
static Event *queue_head = NULL;
static Event *queue_tail = NULL;

static void push(int32_t kind, int32_t id, int32_t arg, const void *a, uint32_t length_a,
                 const void *b, uint32_t length_b) {
  Event *event = malloc(sizeof(Event) + length_a + length_b);
  if (!event) abort();
  event->next = NULL;
  event->kind = kind;
  event->id = id;
  event->arg = arg;
  event->length_a = length_a;
  event->length_b = length_b;
  if (length_a) memcpy(event->bytes, a, length_a);
  if (length_b) memcpy(event->bytes + length_a, b, length_b);
  pthread_mutex_lock(&queue_lock);
  if (queue_tail)
    queue_tail->next = event;
  else
    queue_head = event;
  queue_tail = event;
  pthread_mutex_unlock(&queue_lock);
}

static uint32_t length_of(const char *text) { return text ? (uint32_t)strlen(text) : 0; }

static void RTC_API on_description(int pc, const char *sdp, const char *type, void *ptr) {
  (void)ptr;
  push(YRTC_LOCAL_DESCRIPTION, pc, 0, type, length_of(type), sdp, length_of(sdp));
}

static void RTC_API on_candidate(int pc, const char *candidate, const char *mid, void *ptr) {
  (void)ptr;
  push(YRTC_LOCAL_CANDIDATE, pc, 0, candidate, length_of(candidate), mid, length_of(mid));
}

static void RTC_API on_state(int pc, rtcState state, void *ptr) {
  (void)ptr;
  push(YRTC_STATE, pc, (int32_t)state, NULL, 0, NULL, 0);
}

static void RTC_API on_ice_state(int pc, rtcIceState state, void *ptr) {
  (void)ptr;
  push(YRTC_ICE_STATE, pc, (int32_t)state, NULL, 0, NULL, 0);
}

static void RTC_API on_gathering(int pc, rtcGatheringState state, void *ptr) {
  (void)ptr;
  push(YRTC_GATHERING_STATE, pc, (int32_t)state, NULL, 0, NULL, 0);
}

static void RTC_API on_signaling(int pc, rtcSignalingState state, void *ptr) {
  (void)ptr;
  push(YRTC_SIGNALING_STATE, pc, (int32_t)state, NULL, 0, NULL, 0);
}

static void RTC_API on_open(int dc, void *ptr) {
  (void)ptr;
  push(YRTC_OPEN, dc, 0, NULL, 0, NULL, 0);
}

static void RTC_API on_closed(int dc, void *ptr) {
  (void)ptr;
  push(YRTC_CLOSED, dc, 0, NULL, 0, NULL, 0);
}

static void RTC_API on_error(int dc, const char *message, void *ptr) {
  (void)ptr;
  push(YRTC_ERROR, dc, 0, message, length_of(message), NULL, 0);
}

static void RTC_API on_message(int dc, const char *message, int size, void *ptr) {
  (void)ptr;
  // A negative size is a text message, NUL-terminated.
  if (size < 0)
    push(YRTC_MESSAGE, dc, 0, message, length_of(message), NULL, 0);
  else
    push(YRTC_MESSAGE, dc, 1, message, (uint32_t)size, NULL, 0);
}

static void RTC_API on_buffered_low(int dc, void *ptr) {
  (void)ptr;
  push(YRTC_BUFFERED_LOW, dc, 0, NULL, 0, NULL, 0);
}

// Channel callbacks are set before the channel is reported, so nothing it
// says between its creation and JavaScript's first look is lost.
static void watch_channel(int dc) {
  rtcSetOpenCallback(dc, on_open);
  rtcSetClosedCallback(dc, on_closed);
  rtcSetErrorCallback(dc, on_error);
  rtcSetMessageCallback(dc, on_message);
  rtcSetBufferedAmountLowCallback(dc, on_buffered_low);
}

static void RTC_API on_data_channel(int pc, int dc, void *ptr) {
  (void)ptr;
  watch_channel(dc);
  char label[256];
  int length = rtcGetDataChannelLabel(dc, label, sizeof label);
  push(YRTC_DATA_CHANNEL, pc, dc, label, length > 0 ? (uint32_t)length - 1 : 0, NULL, 0);
}

/** A peer connection that negotiates only when told to (as a browser's does
 *  under perfect negotiation), with every event queued. `ice_servers` is
 *  newline-separated libdatachannel server URLs. Returns the id, or < 0. */
int yrtc_peer_connection(const char *ice_servers, int max_message_size) {
  const char *servers[32];
  int count = 0;
  char *copy = ice_servers ? strdup(ice_servers) : NULL;
  for (char *line = copy ? strtok(copy, "\n") : NULL; line && count < 32;
       line = strtok(NULL, "\n"))
    if (*line) servers[count++] = line;
  rtcConfiguration config;
  memset(&config, 0, sizeof config);
  config.iceServers = servers;
  config.iceServersCount = count;
  config.disableAutoNegotiation = true;
  config.maxMessageSize = max_message_size;
  int pc = rtcCreatePeerConnection(&config);
  free(copy);
  if (pc < 0) return pc;
  rtcSetLocalDescriptionCallback(pc, on_description);
  rtcSetLocalCandidateCallback(pc, on_candidate);
  rtcSetStateChangeCallback(pc, on_state);
  rtcSetIceStateChangeCallback(pc, on_ice_state);
  rtcSetGatheringStateChangeCallback(pc, on_gathering);
  rtcSetSignalingStateChangeCallback(pc, on_signaling);
  rtcSetDataChannelCallback(pc, on_data_channel);
  return pc;
}

/** A reliable, ordered data channel with every event queued. */
int yrtc_data_channel(int pc, const char *label) {
  int dc = rtcCreateDataChannel(pc, label);
  if (dc >= 0) watch_channel(dc);
  return dc;
}

/** The size `yrtc_take` needs for the next event, or 0 when there is none. */
int32_t yrtc_next_size(void) {
  pthread_mutex_lock(&queue_lock);
  int32_t size = queue_head
                     ? (int32_t)(20 + queue_head->length_a + queue_head->length_b)
                     : 0;
  pthread_mutex_unlock(&queue_lock);
  return size;
}

/** Writes the next event into `out` and removes it: kind, id, arg, the two
 *  lengths (little-endian 32-bit), then the bytes. Returns its size, 0 when
 *  the queue is empty, or the negated size needed when `capacity` is short. */
int32_t yrtc_take(uint8_t *out, int32_t capacity) {
  pthread_mutex_lock(&queue_lock);
  Event *event = queue_head;
  if (!event) {
    pthread_mutex_unlock(&queue_lock);
    return 0;
  }
  int32_t size = (int32_t)(20 + event->length_a + event->length_b);
  if (size > capacity) {
    pthread_mutex_unlock(&queue_lock);
    return -size;
  }
  queue_head = event->next;
  if (!queue_head) queue_tail = NULL;
  pthread_mutex_unlock(&queue_lock);
  int32_t header[5] = {event->kind, event->id, event->arg, (int32_t)event->length_a,
                       (int32_t)event->length_b};
  memcpy(out, header, sizeof header);
  memcpy(out + 20, event->bytes, event->length_a + event->length_b);
  free(event);
  return size;
}

/** libdatachannel's log, at `level` (rtcLogLevel), to stderr. */
void yrtc_log(int level) { rtcInitLogger((rtcLogLevel)level, NULL); }
