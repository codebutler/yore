// Embedder shim for the Wren VM (compiled to WASM by build.sh). It exposes a
// small *persistent, multi-VM* API to JS:
//
//   wren_vm_new()                 -> int id   (a fresh, isolated VM)
//   wren_vm_interpret(id, source) -> int      (0 ok / 1 compile / 2 runtime)
//   wren_vm_free(id)              -> void
//   wren_vm_replace_methods(id, target, source) -> int (WrenReplaceResult)
//   wren_vm_replace_detail()      -> const char* (what the last replace named)
//
// plus a debugger surface (wren_debug_*) over the fork's line hook and a
// watchdog (wren_watchdog_*) over its interrupt hook, at the end of this file.
//
// Each VM is an independent WrenVM with its own modules, variables and heap
// objects, so VMs never share state. Interpreting more source into the same
// VM reuses its "main" module, so a `var` from one interpret is visible to
// the next — that's how a caller runs a page's blocks one at a time while
// they share scope.
//
// There are NO per-method C bindings. Every host call funnels through two
// generic foreign methods: `__Host.call(name, arg)` (UTF-8 strings both ways)
// and `__Host.callBin(name, bytes)` (raw byte buffers both ways — Wren
// Strings are length-counted so they carry arbitrary binary); the C side
// just forwards (vmId, name, arg) to JS and returns what JS hands back. Output
// and errors are forwarded the same way. The VM's integer id is stashed in
// its userData and passed on every callback so JS routes to the right VM's
// host (globalThis.__wrenHosts in js/wren/index.js). The nice-looking host
// APIs (Slide.*, etc.) are pure-Wren sugar a caller layers on top.

#include <emscripten.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "wren.h"

// ── JS bridges (their bodies are JavaScript, compiled in by Emscripten) ───
// write/error are fire-and-forget. call is async (EM_ASYNC_JS) so a host
// method may block the Wren fiber on a promise (a dialog, a sleep); it
// returns a freshly malloc'd UTF-8 string the C side must free.
EM_JS(void, host_write, (int id, const char* text), {
  globalThis.__wrenHosts.write(id, UTF8ToString(text));
});
EM_JS(void, host_error, (int id, int type, const char* module, int line, const char* message), {
  globalThis.__wrenHosts.error(id, type, UTF8ToString(module), line, UTF8ToString(message));
});
EM_ASYNC_JS(char*, host_call, (int id, const char* name, const char* arg), {
  const result = await globalThis.__wrenHosts.call(id, UTF8ToString(name), UTF8ToString(arg));
  return stringToNewUTF8(result == null ? "" : String(result));
});
// Binary twin of host_call. Wren Strings carry arbitrary bytes, so the arg
// comes in as (ptr, len) and the result goes back through out-params: a
// malloc'd buffer + length the C side copies into the result slot and frees.
// JS receives/returns Uint8Array — no UTF-8 transcode, no base64.
EM_ASYNC_JS(void, host_call_bin, (int id, const char* name, const uint8_t* arg, int argLen,
                                  uint8_t** outBuf, int* outLen), {
  // Copy the arg bytes BEFORE the await — the Wren-owned buffer (and the
  // heap view, under ALLOW_MEMORY_GROWTH) is only stable until the fiber
  // suspends.
  const argBytes = HEAPU8.slice(arg, arg + argLen);
  const result = await globalThis.__wrenHosts.callBin(id, UTF8ToString(name), argBytes);
  const bytes = result == null ? new Uint8Array(0) : result;
  const buf = _malloc(bytes.length || 1);
  HEAPU8.set(bytes, buf);
  HEAPU32[outBuf >> 2] = buf;
  HEAP32[outLen >> 2] = bytes.length;
});

// ── The one generic foreign method: __Host.call(name, arg) -> String ──────
static void fn_call(WrenVM* vm) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  const char* name = wrenGetSlotType(vm, 1) == WREN_TYPE_STRING ? wrenGetSlotString(vm, 1) : "";
  const char* arg = wrenGetSlotType(vm, 2) == WREN_TYPE_STRING ? wrenGetSlotString(vm, 2) : "";
  char* result = host_call(id, name, arg);
  wrenSetSlotString(vm, 0, result ? result : "");
  free(result);
}

// ── The binary foreign method: __Host.callBin(name, bytes) -> String ──────
// Same shape as fn_call; both arg and result are Wren Strings used as raw
// byte buffers (Wren Strings are length-counted, not NUL-terminated).
static void fn_call_bin(WrenVM* vm) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  const char* name = wrenGetSlotType(vm, 1) == WREN_TYPE_STRING ? wrenGetSlotString(vm, 1) : "";
  const char* arg = "";
  int argLen = 0;
  if (wrenGetSlotType(vm, 2) == WREN_TYPE_STRING) arg = wrenGetSlotBytes(vm, 2, &argLen);
  uint8_t* outBuf = NULL;
  int outLen = 0;
  host_call_bin(id, name, (const uint8_t*)arg, argLen, &outBuf, &outLen);
  wrenSetSlotBytes(vm, 0, outBuf ? (const char*)outBuf : "", (size_t)outLen);
  free(outBuf);
}

static WrenForeignMethodFn bindMethod(WrenVM* vm, const char* module,
    const char* className, bool isStatic, const char* signature) {
  (void)vm;
  (void)module;
  (void)className;
  if (isStatic && strcmp(signature, "call(_,_)") == 0) return fn_call;
  if (isStatic && strcmp(signature, "callBin(_,_)") == 0) return fn_call_bin;
  return NULL;
}

static void writeFn(WrenVM* vm, const char* text) {
  host_write((int)(intptr_t)wrenGetUserData(vm), text);
}

static void errorFn(WrenVM* vm, WrenErrorType type, const char* module,
    int line, const char* message) {
  host_error((int)(intptr_t)wrenGetUserData(vm), (int)type,
      module ? module : "", line, message ? message : "");
}

// ── Persistent, isolated VM table ─────────────────────────────────────────
// Slot index == the id handed to JS and stashed in the VM's userData. Each
// slot holds an independent WrenVM; freeing a slot makes the id reusable.
#define MAX_VMS 256
static WrenVM* g_vms[MAX_VMS];

EMSCRIPTEN_KEEPALIVE
int wren_vm_new(void) {
  for (int id = 0; id < MAX_VMS; id++) {
    if (g_vms[id] == NULL) {
      WrenConfiguration config;
      wrenInitConfiguration(&config);
      config.writeFn = writeFn;
      config.errorFn = errorFn;
      config.bindForeignMethodFn = bindMethod;
      WrenVM* vm = wrenNewVM(&config);
      wrenSetUserData(vm, (void*)(intptr_t)id);
      g_vms[id] = vm;
      return id;
    }
  }
  return -1; // table full
}

EMSCRIPTEN_KEEPALIVE
int wren_vm_interpret(int id, const char* source) {
  if (id < 0 || id >= MAX_VMS || g_vms[id] == NULL) return (int)WREN_RESULT_RUNTIME_ERROR;
  return (int)wrenInterpret(g_vms[id], "main", source);
}

// Edit and continue: replace class [target]'s methods in "main" with those of
// class [source] (the fork's wrenReplaceMethods). Callers run it between
// interprets, never under a suspended stack. The detail — the field or method
// signature that differed — is copied out so it survives the next VM call.
static char g_replace_detail[256];

EMSCRIPTEN_KEEPALIVE
int wren_vm_replace_methods(int id, const char* target, const char* source) {
  g_replace_detail[0] = '\0';
  if (id < 0 || id >= MAX_VMS || g_vms[id] == NULL) return (int)WREN_REPLACE_NOT_FOUND;
  const char* detail = NULL;
  WrenReplaceResult result = wrenReplaceMethods(g_vms[id], "main", target, source, &detail);
  if (detail != NULL) snprintf(g_replace_detail, sizeof(g_replace_detail), "%s", detail);
  return (int)result;
}

EMSCRIPTEN_KEEPALIVE
const char* wren_vm_replace_detail(void) {
  return g_replace_detail;
}

static void debug_reset(int id);

EMSCRIPTEN_KEEPALIVE
void wren_vm_free(int id) {
  if (id < 0 || id >= MAX_VMS || g_vms[id] == NULL) return;
  wrenFreeVM(g_vms[id]);
  g_vms[id] = NULL;
  debug_reset(id);
}

// ── Watchdog (js/wren/watchdog.ts) ───────────────────────────────────────
// The page decides when a program has run too long and asks to end it; the VM
// only has to notice. The fork's interrupt hook runs every WATCHDOG_INTERVAL
// loop iterations and calls, in the plain loop and the debugger's hooked one,
// so even `while (true) {}` reaches it. host_watchdog_poll reads the page's
// request from shared memory; on one, the running fiber is aborted with
// WATCHDOG_MESSAGE. The request stays up until the next interpret starts, and
// while it is up every check aborts: a fiber that caught the abort
// (Fiber.try) is aborted at its own next loop iteration or call, and so on
// out to the root fiber, however the script nests them.
EM_JS(int, host_watchdog_poll, (int id), {
  return globalThis.__wrenHosts.watchdogPoll(id);
});

#define WATCHDOG_INTERVAL 4096
static bool g_ending[MAX_VMS];
// Must match WATCHDOG_MESSAGE in js/wren/debug-protocol.ts.
#define WATCHDOG_MESSAGE "Ended: the script was not responding."

static void watchdogInterrupt(WrenVM* vm) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  if (!host_watchdog_poll(id)) {
    if (g_ending[id]) wrenSetInterruptHook(vm, watchdogInterrupt, WATCHDOG_INTERVAL);
    g_ending[id] = false;
    return;
  }
  // Check at every loop iteration and call until the interpret is over.
  if (!g_ending[id]) wrenSetInterruptHook(vm, watchdogInterrupt, 1);
  g_ending[id] = true;
  wrenEnsureSlots(vm, 1);
  wrenSetSlotString(vm, 0, WATCHDOG_MESSAGE);
  wrenAbortFiber(vm, 0);
}

// Called once per VM that has a watchdog. VMs without one never call out.
EMSCRIPTEN_KEEPALIVE
void wren_watchdog_enable(int id) {
  if (id < 0 || id >= MAX_VMS || g_vms[id] == NULL) return;
  g_ending[id] = false;
  wrenSetInterruptHook(g_vms[id], watchdogInterrupt, WATCHDOG_INTERVAL);
}

// ── Debugging (js/wren/debug-engine.ts) ───────────────────────────────────
// The fork's line hook drives breakpoints and stepping. Only the caller's own
// source can stop: lines of module "main" past `offset`, the bootstrap's line
// count (see js/wren/source-lines.ts). Library and core lines run through.
//
// A stop calls host_debug_pause, which blocks this thread until the debugger
// resumes it and returns how. While it blocks, JS reads the stack through the
// wren_debug_frame_* / wren_debug_variable* exports below. Pause requests and
// breakpoint edits arrive through host_debug_poll, every POLL_LINES lines.
EM_JS(int, host_debug_poll, (int id), {
  return globalThis.__wrenHosts.debugPoll(id);
});
EM_JS(int, host_debug_pause, (int id, int reason, int line), {
  return globalThis.__wrenHosts.debugPause(id, reason, line);
});

#define POLL_LINES 1024
enum { STOP_BREAKPOINT = 1, STOP_STEP = 2, STOP_PAUSE = 3 };
enum { RESUME_CONTINUE = 1, RESUME_STEP_INTO = 2, RESUME_STEP_OVER = 3, RESUME_STEP_OUT = 4 };

typedef struct {
  bool enabled;
  int offset;           // bootstrap lines; user line = line - offset
  int globalsFrom;      // first "main" module variable the caller declared
  unsigned char* breakpoints; // indexed by user line
  int breakpointCap;
  int step;             // 0, or the RESUME_STEP_* being carried out
  int stepDepth;        // frame count when the step started
  bool pauseRequested;
  int poll;             // lines until the next host_debug_poll
} Debug;
static Debug g_debug[MAX_VMS];

static void debug_reset(int id) {
  free(g_debug[id].breakpoints);
  memset(&g_debug[id], 0, sizeof(Debug));
}

static void debugLineHook(WrenVM* vm, const char* module, int line) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  Debug* d = &g_debug[id];
  if (--d->poll <= 0) {
    d->poll = POLL_LINES;
    if (host_debug_poll(id)) d->pauseRequested = true;
  }
  if (module == NULL || strcmp(module, "main") != 0 || line <= d->offset) return;
  int userLine = line - d->offset;

  int reason = 0;
  if (d->pauseRequested) {
    reason = STOP_PAUSE;
  } else if (userLine < d->breakpointCap && d->breakpoints[userLine]) {
    reason = STOP_BREAKPOINT;
  } else if (d->step == RESUME_STEP_INTO) {
    reason = STOP_STEP;
  } else if (d->step == RESUME_STEP_OVER || d->step == RESUME_STEP_OUT) {
    int depth = wrenGetStackFrameCount(vm);
    if (depth < d->stepDepth || (d->step == RESUME_STEP_OVER && depth == d->stepDepth)) {
      reason = STOP_STEP;
    }
  }
  if (reason == 0) return;

  d->pauseRequested = false;
  int action = host_debug_pause(id, reason, line);
  d->step = action == RESUME_CONTINUE ? 0 : action;
  d->stepDepth = wrenGetStackFrameCount(vm);
  d->poll = POLL_LINES;
}

static bool debug_vm(int id) {
  return id >= 0 && id < MAX_VMS && g_vms[id] != NULL && g_debug[id].enabled;
}

// Called once, after the bootstrap: everything declared from here on is the
// caller's.
EMSCRIPTEN_KEEPALIVE
void wren_debug_enable(int id, int offset) {
  if (id < 0 || id >= MAX_VMS || g_vms[id] == NULL) return;
  debug_reset(id);
  g_debug[id].enabled = true;
  g_debug[id].offset = offset;
  g_debug[id].globalsFrom = wrenGetModuleVariableCount(g_vms[id], "main");
}

// The active interpret's compiled lines start just past `offset`. Earlier
// interprets share module "main" but occupy lower lines; raising the offset
// before each debugged interpret keeps their closures from matching this
// run's breakpoints or steps. Breakpoints and globalsFrom stay put.
EMSCRIPTEN_KEEPALIVE
void wren_debug_set_offset(int id, int offset) {
  if (!debug_vm(id) || offset < 0) return;
  g_debug[id].offset = offset;
}

// Arms the hook around one interpret. Unarmed interprets (REPL lines, library
// dispatch) run with no hook installed at all.
EMSCRIPTEN_KEEPALIVE
void wren_debug_arm(int id, int armed) {
  if (!debug_vm(id)) return;
  Debug* d = &g_debug[id];
  d->step = 0;
  d->pauseRequested = false;
  d->poll = 0; // poll before the first line, so a pause lands on it
  wrenSetLineHook(g_vms[id], armed ? debugLineHook : NULL);
}

EMSCRIPTEN_KEEPALIVE
void wren_debug_clear_breakpoints(int id) {
  if (!debug_vm(id) || g_debug[id].breakpoints == NULL) return;
  memset(g_debug[id].breakpoints, 0, (size_t)g_debug[id].breakpointCap);
}

EMSCRIPTEN_KEEPALIVE
void wren_debug_add_breakpoint(int id, int userLine) {
  if (!debug_vm(id) || userLine <= 0) return;
  Debug* d = &g_debug[id];
  if (userLine >= d->breakpointCap) {
    int cap = d->breakpointCap ? d->breakpointCap : 64;
    while (cap <= userLine) cap *= 2;
    unsigned char* grown = realloc(d->breakpoints, (size_t)cap);
    if (grown == NULL) return;
    memset(grown + d->breakpointCap, 0, (size_t)(cap - d->breakpointCap));
    d->breakpoints = grown;
    d->breakpointCap = cap;
  }
  d->breakpoints[userLine] = 1;
}

// The frame and variable reads below are only valid inside host_debug_pause.
EMSCRIPTEN_KEEPALIVE
int wren_debug_frame_count(int id) {
  return debug_vm(id) ? wrenGetStackFrameCount(g_vms[id]) : 0;
}

EMSCRIPTEN_KEEPALIVE
int wren_debug_frame_line(int id, int frame) {
  WrenStackFrame f;
  return debug_vm(id) && wrenGetStackFrame(g_vms[id], frame, &f) ? f.line : -1;
}

// "" for the core module.
EMSCRIPTEN_KEEPALIVE
const char* wren_debug_frame_module(int id, int frame) {
  WrenStackFrame f;
  if (!debug_vm(id) || !wrenGetStackFrame(g_vms[id], frame, &f)) return "";
  return f.module ? f.module : "";
}

EMSCRIPTEN_KEEPALIVE
const char* wren_debug_frame_function(int id, int frame) {
  WrenStackFrame f;
  if (!debug_vm(id) || !wrenGetStackFrame(g_vms[id], frame, &f)) return "";
  return f.function ? f.function : "";
}

// ── Value display ─────────────────────────────────────────────────────────
// Reads never run Wren code (no toString): a debugger must not execute the
// program it has stopped. Lists show their first elements, one level deep.
#define DISPLAY_MAX 1024
#define LIST_SHOWN 20
#define STRING_SHOWN 200

typedef struct {
  char* at;
  char* end;
} Out;

static void out_str(Out* o, const char* text) {
  while (*text && o->at < o->end) *o->at++ = *text++;
}

static void out_fmt(Out* o, const char* format, double value) {
  char buffer[40];
  snprintf(buffer, sizeof(buffer), format, value);
  out_str(o, buffer);
}

// Mirrors Wren's own Num.toString.
static void out_num(Out* o, double value) {
  if (isnan(value)) out_str(o, "nan");
  else if (isinf(value)) out_str(o, value > 0 ? "infinity" : "-infinity");
  else out_fmt(o, "%.14g", value);
}

static void out_quoted(Out* o, WrenVM* vm, int slot) {
  int length = 0;
  const char* bytes = wrenGetSlotBytes(vm, slot, &length);
  out_str(o, "\"");
  for (int i = 0; i < length && i < STRING_SHOWN; i++) {
    char c = bytes[i];
    if (c == '"') out_str(o, "\\\"");
    else if (c == '\\') out_str(o, "\\\\");
    else if (c == '\n') out_str(o, "\\n");
    else if (c == '\t') out_str(o, "\\t");
    else if (c == '\0') out_str(o, "\\0");
    else if (o->at < o->end) *o->at++ = c;
  }
  if (length > STRING_SHOWN) out_str(o, "…");
  out_str(o, "\"");
}

// A class's own class is its metaclass, "<Name> metaclass".
static bool is_class_name(const char* className, size_t* nameLength) {
  const char* suffix = " metaclass";
  size_t length = strlen(className), suffixLength = strlen(suffix);
  if (length <= suffixLength || strcmp(className + length - suffixLength, suffix) != 0) return false;
  *nameLength = length - suffixLength;
  return true;
}

static void out_value(Out* o, WrenVM* vm, int slot, int depth) {
  switch (wrenGetSlotType(vm, slot)) {
    case WREN_TYPE_NUM: out_num(o, wrenGetSlotDouble(vm, slot)); return;
    case WREN_TYPE_BOOL: out_str(o, wrenGetSlotBool(vm, slot) ? "true" : "false"); return;
    case WREN_TYPE_NULL: out_str(o, "null"); return;
    case WREN_TYPE_STRING: out_quoted(o, vm, slot); return;
    case WREN_TYPE_MAP: {
      int count = wrenGetMapCount(vm, slot);
      out_fmt(o, count == 1 ? "{%g entry}" : "{%g entries}", (double)count);
      return;
    }
    case WREN_TYPE_LIST: {
      int count = wrenGetListCount(vm, slot);
      if (depth > 0) {
        out_fmt(o, "[%g items]", (double)count);
        return;
      }
      out_str(o, "[");
      for (int i = 0; i < count && i < LIST_SHOWN; i++) {
        if (i > 0) out_str(o, ", ");
        wrenGetListElement(vm, slot, i, slot + 1);
        out_value(o, vm, slot + 1, depth + 1);
      }
      if (count > LIST_SHOWN) out_str(o, ", …");
      out_str(o, "]");
      return;
    }
    default: {
      const char* className = wrenGetSlotClassName(vm, slot);
      size_t nameLength;
      if (is_class_name(className, &nameLength)) {
        char name[128];
        snprintf(name, sizeof(name), "%.*s", (int)nameLength, className);
        out_str(o, name);
      } else if (strcmp(className, "Fn") == 0 || strcmp(className, "Fiber") == 0 ||
                 strcmp(className, "Range") == 0) {
        out_str(o, className);
      } else {
        out_str(o, "instance of ");
        out_str(o, className);
      }
      return;
    }
  }
}

static char g_display[DISPLAY_MAX];

// Writes "name\0type\0value\0" for the variable in slot 0.
static const char* describe(WrenVM* vm, const char* name) {
  Out o = {g_display, g_display + DISPLAY_MAX - 4};
  out_str(&o, name);
  *o.at++ = '\0';
  const char* className = wrenGetSlotClassName(vm, 0);
  size_t nameLength;
  out_str(&o, is_class_name(className, &nameLength) ? "Class" : className);
  *o.at++ = '\0';
  o.end = g_display + DISPLAY_MAX - 1;
  out_value(&o, vm, 0, 0);
  *o.at = '\0';
  return g_display;
}

// Frame -1 lists the "main" module variables the caller declared.
EMSCRIPTEN_KEEPALIVE
int wren_debug_variable_count(int id, int frame) {
  if (!debug_vm(id)) return 0;
  if (frame >= 0) return wrenGetFrameVariableCount(g_vms[id], frame);
  int count = wrenGetModuleVariableCount(g_vms[id], "main");
  return count > g_debug[id].globalsFrom ? count - g_debug[id].globalsFrom : 0;
}

EMSCRIPTEN_KEEPALIVE
const char* wren_debug_variable(int id, int frame, int index) {
  if (!debug_vm(id)) return NULL;
  WrenVM* vm = g_vms[id];
  // Slot 0 holds the variable; list display borrows the slots after it.
  // Fresh slots sit above the running frame's stack top and may still hold
  // dead values; clear them before the module lookup below can allocate and
  // let the GC trace them.
  wrenEnsureSlots(vm, 3);
  for (int slot = 0; slot < 3; slot++) wrenSetSlotNull(vm, slot);
  const char* name = frame >= 0
      ? wrenGetFrameVariable(vm, frame, index, 0)
      : wrenGetModuleVariableAt(vm, "main", g_debug[id].globalsFrom + index, 0);
  return name == NULL ? NULL : describe(vm, name);
}
