// What Doom's source asks of a browser: a turn for each frame, and the one
// socket its match is behind. doom.c has it.
#pragma once
#include <stdint.h>

void emscripten_sleep(unsigned ms);
void emscripten_set_main_loop(void (*frame)(void), int rate, int forever);
void emscripten_cancel_main_loop(void);
void emscripten_force_exit(int code);

/// The window it is in has a key for that.
typedef struct { int isFullscreen; } EmscriptenFullscreenChangeEvent;
static inline int emscripten_get_fullscreen_status(EmscriptenFullscreenChangeEvent *status) {
  return status->isFullscreen = 1, 0;
}
static inline int emscripten_request_fullscreen(const char *target, int defer) { return (void)target, (void)defer, 0; }

typedef int EM_BOOL;
typedef int EMSCRIPTEN_WEBSOCKET_T;
typedef struct { const char *url; } EmscriptenWebSocketCreateAttributes;
typedef struct { int socket; } EmscriptenWebSocketOpenEvent;
typedef struct { int socket; } EmscriptenWebSocketErrorEvent;
typedef struct { int socket, wasClean, code; char reason[4]; } EmscriptenWebSocketCloseEvent;
typedef struct { int socket; uint8_t *data; uint32_t numBytes; int isText; } EmscriptenWebSocketMessageEvent;

void emscripten_websocket_init_create_attributes(EmscriptenWebSocketCreateAttributes *attributes);
EMSCRIPTEN_WEBSOCKET_T emscripten_websocket_new(EmscriptenWebSocketCreateAttributes *attributes);
int emscripten_websocket_get_ready_state(EMSCRIPTEN_WEBSOCKET_T socket, uint16_t *state);
int emscripten_websocket_send_binary(EMSCRIPTEN_WEBSOCKET_T socket, void *bytes, uint32_t size);
int emscripten_websocket_set_onopen_callback(EMSCRIPTEN_WEBSOCKET_T socket, void *data,
    EM_BOOL (*heard)(int, const EmscriptenWebSocketOpenEvent *, void *));
int emscripten_websocket_set_onclose_callback(EMSCRIPTEN_WEBSOCKET_T socket, void *data,
    EM_BOOL (*heard)(int, const EmscriptenWebSocketCloseEvent *, void *));
int emscripten_websocket_set_onerror_callback(EMSCRIPTEN_WEBSOCKET_T socket, void *data,
    EM_BOOL (*heard)(int, const EmscriptenWebSocketErrorEvent *, void *));
int emscripten_websocket_set_onmessage_callback(EMSCRIPTEN_WEBSOCKET_T socket, void *data,
    EM_BOOL (*heard)(int, const EmscriptenWebSocketMessageEvent *, void *));
