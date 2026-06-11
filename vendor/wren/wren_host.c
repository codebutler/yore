// Embedder shim for the Wren VM (compiled to WASM by build.sh). It exposes a
// small *persistent, multi-VM* API to JS:
//
//   wren_vm_new()                 -> int id   (a fresh, isolated VM)
//   wren_vm_interpret(id, source) -> int      (0 ok / 1 compile / 2 runtime)
//   wren_vm_free(id)              -> void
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
#include <stdint.h>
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

EMSCRIPTEN_KEEPALIVE
void wren_vm_free(int id) {
  if (id < 0 || id >= MAX_VMS || g_vms[id] == NULL) return;
  wrenFreeVM(g_vms[id]);
  g_vms[id] = NULL;
}
