#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Last thread-local error message from any `yore_macos_*` / peer call.
// Always returns a valid NUL-terminated UTF-8 string (empty when no error).
const char *yore_macos_last_error(void);

// ---------------------------------------------------------------------------
// Printing (replaces sdk/platform/native/skia/print.{h,mm})
// ---------------------------------------------------------------------------
uint32_t yore_print_create(void *ns_window);
int yore_print_pdf(uint32_t handle, const uint8_t *pdf, size_t pdf_len,
                   const uint8_t *title, size_t title_len, int landscape,
                   const uint8_t *destination, size_t destination_len);
int yore_print_pending(uint32_t handle);
int yore_print_completed(uint32_t handle);
const char *yore_print_failure(uint32_t handle);
void yore_print_detach(uint32_t handle);

// ---------------------------------------------------------------------------
// File panels & Trash (replaces sdk/platform/native/macos/file-panels.{h,mm})
// ---------------------------------------------------------------------------
// Starts a panel for the JSON request (`ns_window` NULL for free-standing).
// Returns 1 when started, 0 on failure (check `yore_file_panels_failure`).
int yore_file_panels_open(const uint8_t *json, size_t json_len, void *ns_window);
// 0 showing, 1 picked, 2 cancelled, -2 idle.
int yore_file_panels_state(void);
// Writes NUL-terminated JSON `{"paths":[...]}` into `out`.
// Returns 1 on success, 3 if `cap` is too small (writes required size into `*needed`),
// or -1 on error (check `yore_macos_last_error`).
int yore_file_panels_paths_json(uint8_t *out, size_t cap, uint32_t *needed);
void yore_file_panels_cancel(void);
void yore_file_panels_finish(void);
const char *yore_file_panels_failure(void);
// Moves UTF-8 `path` to Trash; writes UTF-8 trashed path (no NUL) into `out`
// and returns its byte length, or -1 on error (check `yore_macos_last_error`).
int yore_file_panels_trash(const uint8_t *path, size_t path_len, uint8_t *out,
                           size_t cap);

// ---------------------------------------------------------------------------
// Menu bar (replaces sdk/platform/native/macos/menu-bar.{h,mm})
// ---------------------------------------------------------------------------
typedef void (*YoreMenuCommandCallback)(const uint8_t *command, size_t len,
                                        void *ctx);
typedef void (*YoreMenuKeyTakenCallback)(uint16_t key_code,
                                         uint64_t modifier_flags, void *ctx);

void yore_menu_bar_set_callbacks(YoreMenuCommandCallback on_command,
                                 void *command_ctx,
                                 YoreMenuKeyTakenCallback on_key_taken,
                                 void *key_ctx);
// Applies JSON description to NSApp's main menu.
// Returns 1 on success, 0 on failure (check `yore_macos_last_error`).
int yore_menu_bar_apply(const uint8_t *json, size_t json_len);
// Writes NUL-terminated JSON snapshot into `out`.
// Returns 1 on success, 3 if `cap` is too small (writes required size into `*needed`),
// or -1 on error.
int yore_menu_bar_snapshot(uint8_t *out, size_t cap, uint32_t *needed);
// Parses JSON array of indices and activates the menu item.
// Returns 1 if performed, 0 if missing/disabled, -1 on invalid JSON/input.
int yore_menu_bar_perform_path(const uint8_t *json, size_t json_len);

// ---------------------------------------------------------------------------
// Outbound file drag (replaces sdk/platform/native/skia/file-drag.{h,mm})
// ---------------------------------------------------------------------------
uint32_t yore_file_drag_create(void *ns_view);
// Returns 1 if drag started, 0 if refused, -1 on invalid input (check `yore_macos_last_error`).
int yore_file_drag_begin_file(uint32_t handle, const uint8_t *name,
                              size_t name_len, const uint8_t *bytes,
                              size_t bytes_len);
// Returns 1 if drag started, 0 if refused, -1 on invalid metadata/span (check `yore_macos_last_error`).
int yore_file_drag_begin_entries(uint32_t handle, const uint8_t *metadata_json,
                                 size_t metadata_len, const uint8_t *bytes,
                                 size_t bytes_len);
int yore_file_drag_pending(uint32_t handle);
const char *yore_file_drag_failure(uint32_t handle);
void yore_file_drag_detach(uint32_t handle);

// ---------------------------------------------------------------------------
// Inbound file drop (replaces sdk/platform/native/skia/file-receive.{h,mm})
// ---------------------------------------------------------------------------
typedef void (*YoreDropEmitCallback)(int kind, double x, double y,
                                     uint64_t token, const uint8_t *text,
                                     size_t text_len, void *ctx);

uint32_t yore_file_receive_create(void *ns_content_view,
                                  YoreDropEmitCallback emit, void *ctx);
void yore_file_receive_detach(uint32_t handle);

// ---------------------------------------------------------------------------
// Text accessibility (replaces sdk/platform/native/skia/text-accessibility.{h,mm})
// ---------------------------------------------------------------------------
typedef void (*YoreTextAxActionCallback)(uint64_t token, uint64_t revision,
                                         int kind, size_t start, size_t length,
                                         const uint8_t *text, size_t text_len,
                                         void *ctx);
typedef int (*YoreTextAxGeometryCallback)(double kind, double token,
                                          double revision, double first,
                                          double second, double *result4,
                                          void *ctx);

uint32_t yore_text_ax_create(void *ns_view, YoreTextAxActionCallback action,
                             void *ctx);
// Empty json_len (0) clears. Returns 1 on success, -1 on error (check `yore_macos_last_error`).
int yore_text_ax_update_json(uint32_t handle, const uint8_t *json,
                             size_t json_len);
void yore_text_ax_clear(uint32_t handle);
// NULL query clears geometry & hit callbacks. Returns 1 on success, -1 on error.
int yore_text_ax_set_geometry(uint32_t handle, YoreTextAxGeometryCallback query,
                              void *ctx);
void yore_text_ax_detach(uint32_t handle);

// ---------------------------------------------------------------------------
// Accessibility tree (replaces sdk/platform/native/skia/accessibility-tree.{h,mm})
// ---------------------------------------------------------------------------
typedef void (*YoreAxTreeActionCallback)(int kind, uint64_t root,
                                         uint64_t widget, void *ctx);
typedef int (*YoreAxTreeFrameCallback)(double root, double widget,
                                       double *out_rect4, void *ctx);

uint32_t yore_ax_tree_create(void *ns_view, uint32_t text_ax_handle,
                             YoreAxTreeActionCallback action, void *ctx);
// Empty json_len (0) clears. Returns 1 on success, -1 on error (check `yore_macos_last_error`).
int yore_ax_tree_apply_json(uint32_t handle, const uint8_t *json,
                            size_t json_len);
void yore_ax_tree_set_frame(uint32_t handle, YoreAxTreeFrameCallback query,
                            void *ctx);
void yore_ax_tree_clear(uint32_t handle);
void yore_ax_tree_detach(uint32_t handle);

#ifdef __cplusplus
}
#endif
