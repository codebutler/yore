// Embedder shim for the Wren VM (compiled to WASM by build.sh). It exposes a
// small *persistent, multi-VM* API to JS:
//
//   wren_vm_new()                 -> int id   (a fresh, isolated VM)
//   wren_vm_interpret(id, source) -> int      (0 ok / 1 compile / 2 runtime)
//   wren_vm_free(id)              -> void
//   wren_vm_set_random_seed(id, seed) -> void (unseeded Random.new() follows seed)
//   wren_vm_replace_methods(id, target, source) -> int (WrenReplaceResult)
//   wren_vm_replace_detail()      -> const char* (what the last replace named)
//
// Modules other than "main" come from the embedder: `import "desktop" for VFS`
// asks JS for the module's source (host_load_module) the first time a VM
// imports it, so a module no program imports is never compiled.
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
// There are NO per-method C bindings. Every host call funnels through three
// generic foreign methods: `__Host.call(name, arg)` (UTF-8 strings both ways)
// and `__Host.callBin(name, bytes)` (raw byte buffers both ways — Wren
// Strings are length-counted so they carry arbitrary binary), both answered
// by the page and able to suspend the fiber, and `LocalHost_.local(id, …)`
// (typed argument slots, answered synchronously in the VM's own thread); the
// C side just forwards (vmId, name, arg) to JS and returns what JS hands back.
// RawHost_.encodeLists is a synchronous bulk encoder for generated bindings:
// it copies Wren string lists into one binary call buffer; RawHost_.json
// writes an argument's JSON text without running Wren code. Output
// and errors are forwarded the same way. The VM's integer id is stashed in
// its userData and passed on every callback so JS routes to the right VM's
// host (the callbacks sdk/wren/main.ts hands sdk/wren/wasm.ts). The nice-looking host
// APIs (Slide.*, etc.) are pure-Wren sugar a caller layers on top.

#include <emscripten.h>
#include <errno.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "wren.h"
#include "wren_vm.h"

// ── Host imports (plain wasm imports; sdk/wren/wasm.ts implements them) ───
// write/error are fire-and-forget. call and call_bin may suspend: build.sh
// lists them in ASYNCIFY_IMPORTS, so a host method may block the Wren fiber
// on a promise (a dialog, a sleep). call returns a freshly malloc'd UTF-8
// string the C side must free. No other import may suspend.
#define HOST_IMPORT(name) __attribute__((import_module("env"), import_name(#name)))
HOST_IMPORT(host_write) void host_write(int id, const char* text);
HOST_IMPORT(host_error) void host_error(int id, int type, const char* module, int line, const char* message, int context);
HOST_IMPORT(host_call) char* host_call(int id, const char* name, const char* arg, int context);
// Binary twin of host_call. Wren Strings carry arbitrary bytes, so the arg
// comes in as (ptr, len) and the result goes back through out-params: a
// malloc'd buffer + length the C side copies into the result slot and frees.
// The loader copies the arg bytes before it suspends: the Wren-owned buffer
// (and the heap view, under memory growth) is only stable until then.
HOST_IMPORT(host_call_bin) void host_call_bin(int id, const char* name, const uint8_t* arg, int argLen,
                                             uint8_t** outBuf, int* outLen, int context);

// While the debugger has a fiber stopped, code it runs on the stopped thread
// (an evaluation, a hot swap) is called from JavaScript inside the line hook.
// ASYNCIFY cannot suspend through that, so host calls then go synchronously:
// the worker posts the call and blocks until the page answers through shared
// memory (sdk/wren/debug-engine.ts).
HOST_IMPORT(host_call_sync) char* host_call_sync(int id, const char* name, const char* arg, int context);
HOST_IMPORT(host_call_bin_sync) void host_call_bin_sync(int id, const char* name, const uint8_t* arg,
                                                       int argLen, uint8_t** outBuf, int* outLen, int context);

// A module's source, or 0 when the embedder has no module by that name (Wren
// then aborts the import with "Could not load module"). Synchronous: the
// sources are registered with the VM before it runs anything.
HOST_IMPORT(host_load_module) char* host_load_module(int id, const char* name);

// An import's canonical module name (a `.wrench` library's absolute path), or
// 0 to keep the name as written. Wren frees the returned string with its
// allocator, which is this module's malloc.
HOST_IMPORT(host_resolve_module) char* host_resolve_module(int id, const char* importer, const char* name);

// The error the last host call failed with, or 0 (a malloc'd UTF-8 string).
// JavaScript keeps it beside the VM's host; asking is synchronous, so a
// failed call costs no second suspend.
HOST_IMPORT(host_take_error) char* host_take_error(int id);

// Nonzero while code runs nested inside a stop (see host_call_sync).
static int g_nested;

// A callback id tagged on a closure, captured before any host call can suspend.
static int call_context(WrenVM* vm) {
  return (int)(intptr_t)wrenGetCurrentFnUserData(vm);
}

// Defined with the debugger below: a host call returned to an armed program.
static void debug_after_host_call(int id);

// A host call that failed aborts the calling fiber with the host's message,
// as a runtime error at the call.
static void abort_if_failed(WrenVM* vm, int id) {
  char* error = host_take_error(id);
  if (!error) return;
  wrenSetSlotString(vm, 0, error);
  free(error);
  wrenAbortFiber(vm, 0);
}

// ── The one generic foreign method: __Host.call(name, arg) -> String ──────
static void fn_call(WrenVM* vm) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  const char* name = wrenGetSlotType(vm, 1) == WREN_TYPE_STRING ? wrenGetSlotString(vm, 1) : "";
  const char* arg = wrenGetSlotType(vm, 2) == WREN_TYPE_STRING ? wrenGetSlotString(vm, 2) : "";
  char* result = g_nested ? host_call_sync(id, name, arg, call_context(vm)) : host_call(id, name, arg, call_context(vm));
  wrenSetSlotString(vm, 0, result ? result : "");
  free(result);
  abort_if_failed(vm, id);
  if (!g_nested) debug_after_host_call(id);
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
  if (g_nested) host_call_bin_sync(id, name, (const uint8_t*)arg, argLen, &outBuf, &outLen, call_context(vm));
  else host_call_bin(id, name, (const uint8_t*)arg, argLen, &outBuf, &outLen, call_context(vm));
  wrenSetSlotBytes(vm, 0, outBuf ? (const char*)outBuf : "", (size_t)outLen);
  free(outBuf);
  abort_if_failed(vm, id);
  if (!g_nested) debug_after_host_call(id);
}

// Pack top-level List(of String) arguments without walking and stringifying
// every element in Wren. The generated binding passes a small JSON header,
// its string lists (null is allowed for an optional list), argument names for
// precise validation errors, and optional raw
// bytes. WLS1 is: magic, header length + header, each list's count and item
// byte lengths, concatenated UTF-8 text length + bytes, then raw bytes.
// The host knows the number and order of lists from the method descriptor.
static void write_u32(uint8_t** cursor, uint32_t value) {
  (*cursor)[0] = (uint8_t)value;
  (*cursor)[1] = (uint8_t)(value >> 8);
  (*cursor)[2] = (uint8_t)(value >> 16);
  (*cursor)[3] = (uint8_t)(value >> 24);
  *cursor += 4;
}

static void list_frame_error(WrenVM* vm, const char* message) {
  wrenSetSlotString(vm, 0, message);
  wrenAbortFiber(vm, 0);
}

static void fn_encode_lists(WrenVM* vm) {
  if (wrenGetSlotType(vm, 1) != WREN_TYPE_STRING ||
      wrenGetSlotType(vm, 2) != WREN_TYPE_STRING ||
      wrenGetSlotType(vm, 3) != WREN_TYPE_LIST ||
      wrenGetSlotType(vm, 4) != WREN_TYPE_LIST ||
      (wrenGetSlotType(vm, 5) != WREN_TYPE_STRING &&
       wrenGetSlotType(vm, 5) != WREN_TYPE_NULL)) {
    list_frame_error(vm, "wren bindings: invalid string-list arguments");
    return;
  }
  wrenEnsureSlots(vm, 9);
  int headerLen = 0, rawLen = 0;
  const char* header = wrenGetSlotBytes(vm, 2, &headerLen);
  const char* raw = wrenGetSlotType(vm, 5) == WREN_TYPE_STRING
    ? wrenGetSlotBytes(vm, 5, &rawLen) : "";
  const int lists = wrenGetListCount(vm, 3);
  if (wrenGetListCount(vm, 4) != lists) {
    list_frame_error(vm, "wren bindings: invalid string-list arguments");
    return;
  }
  uint64_t metadata = 8 + (uint64_t)headerLen;
  uint64_t textLen = 0;
  for (int i = 0; i < lists; i++) {
    wrenGetListElement(vm, 3, i, 6);
    metadata += 4;
    if (wrenGetSlotType(vm, 6) == WREN_TYPE_NULL) continue;
    if (wrenGetSlotType(vm, 6) != WREN_TYPE_LIST) {
      list_frame_error(vm, "wren bindings: expected a list of strings");
      return;
    }
    int count = wrenGetListCount(vm, 6);
    metadata += (uint64_t)count * 4;
    for (int j = 0; j < count; j++) {
      wrenGetListElement(vm, 6, j, 7);
      if (wrenGetSlotType(vm, 7) != WREN_TYPE_STRING) {
        wrenGetListElement(vm, 4, i, 8);
        if (wrenGetSlotType(vm, 8) != WREN_TYPE_STRING) {
          list_frame_error(vm, "wren bindings: invalid string-list arguments");
          return;
        }
        char message[512];
        snprintf(message, sizeof(message), "%s: arg \"%s\" expected list of string, got list",
            wrenGetSlotString(vm, 1), wrenGetSlotString(vm, 8));
        list_frame_error(vm, message);
        return;
      }
      int length = 0;
      wrenGetSlotBytes(vm, 7, &length);
      textLen += (uint64_t)length;
    }
  }
  uint64_t total = metadata + 4 + textLen + (uint64_t)rawLen;
  if (textLen > UINT32_MAX || total > INT32_MAX) {
    list_frame_error(vm, "wren bindings: string-list frame too large");
    return;
  }
  uint8_t* buffer = malloc((size_t)total);
  if (!buffer) {
    list_frame_error(vm, "wren bindings: out of memory for string-list frame");
    return;
  }
  uint8_t* cursor = buffer;
  memcpy(cursor, "WLS1", 4); cursor += 4;
  write_u32(&cursor, (uint32_t)headerLen);
  memcpy(cursor, header, (size_t)headerLen); cursor += headerLen;
  for (int i = 0; i < lists; i++) {
    wrenGetListElement(vm, 3, i, 6);
    if (wrenGetSlotType(vm, 6) == WREN_TYPE_NULL) {
      write_u32(&cursor, UINT32_MAX);
      continue;
    }
    int count = wrenGetListCount(vm, 6);
    write_u32(&cursor, (uint32_t)count);
    for (int j = 0; j < count; j++) {
      wrenGetListElement(vm, 6, j, 7);
      int length = 0;
      wrenGetSlotBytes(vm, 7, &length);
      write_u32(&cursor, (uint32_t)length);
    }
  }
  write_u32(&cursor, (uint32_t)textLen);
  for (int i = 0; i < lists; i++) {
    wrenGetListElement(vm, 3, i, 6);
    if (wrenGetSlotType(vm, 6) == WREN_TYPE_NULL) continue;
    int count = wrenGetListCount(vm, 6);
    for (int j = 0; j < count; j++) {
      wrenGetListElement(vm, 6, j, 7);
      int length = 0;
      const char* item = wrenGetSlotBytes(vm, 7, &length);
      memcpy(cursor, item, (size_t)length); cursor += length;
    }
  }
  memcpy(cursor, raw, (size_t)rawLen);
  wrenSetSlotBytes(vm, 0, (const char*)buffer, (size_t)total);
  free(buffer);
}

// ── RawHost_.json(value) -> String or null ────────────────────────────────
// A generated binding's argument as JSON text, written here instead of by
// the Wren JSON_ writer: that one builds the text with `+`, a new String per
// piece, and in a large program every collection then traces the whole heap
// (docs/superpowers/plans/2026-11-04-wren-wire-without-json.md). It writes
// what JSON_ writes for numbers, bools, null, strings, lists and maps with
// string keys; anything else (an instance, a non-string key, nesting past
// JSON_MAX_DEPTH) answers null and the binding falls back to JSON_. A list
// takes one scratch slot per level, a map two (wrenEnsureSlots).
#define JSON_MAX_DEPTH 64

typedef struct {
  char* bytes;
  int length;
  int capacity;
  bool failed;
} JsonOut;

static char* g_jsonBytes;
static int g_jsonCapacity;

// False when the text cannot grow (out of memory, or past 1 GiB): the
// writer then answers null and JSON_ writes it.
static bool json_reserve(JsonOut* o, int more) {
  if (o->failed) return false;
  if (more > (1 << 30) - o->length) return o->failed = true, false;
  if (o->length + more <= o->capacity) return true;
  int capacity = o->capacity ? o->capacity : 256;
  while (capacity < o->length + more) capacity = capacity > (1 << 29) ? (1 << 30) : capacity * 2;
  char* bytes = (char*)realloc(o->bytes, (size_t)capacity);
  if (!bytes) return o->failed = true, false;
  o->bytes = bytes;
  o->capacity = capacity;
  return true;
}

static void json_bytes(JsonOut* o, const char* bytes, int length) {
  if (!json_reserve(o, length)) return;
  memcpy(o->bytes + o->length, bytes, (size_t)length);
  o->length += length;
}

static void json_char(JsonOut* o, char c) {
  if (!json_reserve(o, 1)) return;
  o->bytes[o->length++] = c;
}

// JSON_ writes a number as Num.toString does ("%.14g"), and null for nan or
// infinity (JSON has neither). Integers below 1e14 are written directly:
// "%.14g" prints them as plain digits, and printf is the slow path here.
static void json_num(JsonOut* o, double value) {
  if (isnan(value) || isinf(value)) {
    json_bytes(o, "null", 4);
    return;
  }
  if (value == floor(value) && fabs(value) < 1e14 && !(value == 0 && signbit(value))) {
    char digits[24];
    int at = (int)sizeof digits;
    long long n = (long long)value;
    bool negative = n < 0;
    unsigned long long u = negative ? (unsigned long long)(-n) : (unsigned long long)n;
    do {
      digits[--at] = (char)('0' + u % 10);
      u /= 10;
    } while (u);
    if (negative) digits[--at] = '-';
    json_bytes(o, digits + at, (int)sizeof digits - at);
    return;
  }
  char buffer[40];
  int n = snprintf(buffer, sizeof buffer, "%.14g", value);
  json_bytes(o, buffer, n);
}

static void json_string(JsonOut* o, const char* bytes, int length) {
  json_char(o, '"');
  int start = 0;
  for (int i = 0; i < length; i++) {
    unsigned char c = (unsigned char)bytes[i];
    if (c >= 0x20 && c != '"' && c != '\\') continue;
    json_bytes(o, bytes + start, i - start);
    start = i + 1;
    switch (c) {
      case '"': json_bytes(o, "\\\"", 2); break;
      case '\\': json_bytes(o, "\\\\", 2); break;
      case '\b': json_bytes(o, "\\b", 2); break;
      case '\f': json_bytes(o, "\\f", 2); break;
      case '\n': json_bytes(o, "\\n", 2); break;
      case '\r': json_bytes(o, "\\r", 2); break;
      case '\t': json_bytes(o, "\\t", 2); break;
      default: {
        static const char hex[] = "0123456789ABCDEF";
        char escape[6] = {'\\', 'u', '0', '0', hex[c >> 4], hex[c & 15]};
        json_bytes(o, escape, 6);
      }
    }
  }
  json_bytes(o, bytes + start, length - start);
  json_char(o, '"');
}

static bool json_value(WrenVM* vm, JsonOut* o, int slot, int depth) {
  switch (wrenGetSlotType(vm, slot)) {
    case WREN_TYPE_NUM: json_num(o, wrenGetSlotDouble(vm, slot)); return true;
    case WREN_TYPE_BOOL:
      if (wrenGetSlotBool(vm, slot)) json_bytes(o, "true", 4);
      else json_bytes(o, "false", 5);
      return true;
    case WREN_TYPE_NULL: json_bytes(o, "null", 4); return true;
    case WREN_TYPE_STRING: {
      int length = 0;
      const char* bytes = wrenGetSlotBytes(vm, slot, &length);
      json_string(o, bytes, length);
      return true;
    }
    case WREN_TYPE_LIST: {
      if (depth >= JSON_MAX_DEPTH) return false;
      wrenEnsureSlots(vm, slot + 2);
      int count = wrenGetListCount(vm, slot);
      json_char(o, '[');
      for (int i = 0; i < count; i++) {
        if (i > 0) json_char(o, ',');
        wrenGetListElement(vm, slot, i, slot + 1);
        if (!json_value(vm, o, slot + 1, depth + 1)) return false;
      }
      json_char(o, ']');
      return true;
    }
    case WREN_TYPE_MAP: {
      if (depth >= JSON_MAX_DEPTH) return false;
      wrenEnsureSlots(vm, slot + 3);
      json_char(o, '{');
      for (int i = 0; wrenGetMapEntry(vm, slot, i, slot + 1, slot + 2); i++) {
        if (wrenGetSlotType(vm, slot + 1) != WREN_TYPE_STRING) return false;
        if (i > 0) json_char(o, ',');
        int length = 0;
        const char* key = wrenGetSlotBytes(vm, slot + 1, &length);
        json_string(o, key, length);
        json_char(o, ':');
        if (!json_value(vm, o, slot + 2, depth + 1)) return false;
      }
      json_char(o, '}');
      return true;
    }
    default: return false;
  }
}

// The buffer is kept for the next call (most arguments are small), unless a
// large one grew it past this.
#define JSON_KEEP_BYTES 65536

static void fn_json(WrenVM* vm) {
  JsonOut o = {g_jsonBytes, 0, g_jsonCapacity, false};
  bool ok = json_value(vm, &o, 1, 0) && !o.failed;
  if (ok) wrenSetSlotBytes(vm, 0, o.bytes ? o.bytes : "", (size_t)o.length);
  else wrenSetSlotNull(vm, 0);
  if (o.capacity > JSON_KEEP_BYTES) {
    free(o.bytes);
    o.bytes = NULL;
    o.capacity = 0;
  }
  g_jsonBytes = o.bytes;
  g_jsonCapacity = o.capacity;
}

// ── RawHost_.parse(text) -> value, or RawHost_ when it cannot ─────────────
// A host call's answer and a fired block's arguments, read here into Wren
// values (lists, maps, strings, numbers) instead of by the Wren JSON_ parser,
// which made a String per token and a Map per object in Wren code. It reads
// what JSON_ reads: surrogate pairs join, a lone surrogate is U+FFFD, numbers
// go through strtod like Num.fromString. Anything it refuses (malformed text,
// nesting past JSON_MAX_DEPTH) answers the RawHost_ class, and the binding
// lets JSON_ parse it, so a malformed answer fails with JSON_'s own message.
typedef struct {
  const char* at;
  const char* end;
  char* buf;
  int bufCap;
} JsonIn;

static void json_skip(JsonIn* in) {
  while (in->at < in->end &&
         (*in->at == ' ' || *in->at == '\t' || *in->at == '\n' || *in->at == '\r'))
    in->at++;
}

static int json_hex4(const char* p) {
  int v = 0;
  for (int i = 0; i < 4; i++) {
    char c = p[i];
    v <<= 4;
    if (c >= '0' && c <= '9') v |= c - '0';
    else if (c >= 'a' && c <= 'f') v |= c - 'a' + 10;
    else if (c >= 'A' && c <= 'F') v |= c - 'A' + 10;
    else return -1;
  }
  return v;
}

static bool json_buf(JsonIn* in, int need) {
  // Match the writer's 1 GiB limit, before doubling a signed capacity.
  if (need < 0 || need > (1 << 30)) return false;
  if (need <= in->bufCap) return true;
  int cap = in->bufCap ? in->bufCap : 64;
  while (cap < need) cap = cap > (1 << 29) ? (1 << 30) : cap * 2;
  char* next = (char*)realloc(in->buf, (size_t)cap);
  if (!next) return false;
  in->buf = next;
  in->bufCap = cap;
  return true;
}

// A string after its opening quote, into in->buf; its length, or -1.
static int json_read_string(JsonIn* in) {
  int n = 0;
  while (in->at < in->end) {
    unsigned char c = (unsigned char)*in->at++;
    if (c == '"') return n;
    if (c < 0x20) return -1;
    if (!json_buf(in, n + 4)) return -1;
    if (c != '\\') {
      in->buf[n++] = (char)c;
      continue;
    }
    if (in->at >= in->end) return -1;
    char e = *in->at++;
    switch (e) {
      case '"': in->buf[n++] = '"'; break;
      case '\\': in->buf[n++] = '\\'; break;
      case '/': in->buf[n++] = '/'; break;
      case 'b': in->buf[n++] = '\b'; break;
      case 'f': in->buf[n++] = '\f'; break;
      case 'n': in->buf[n++] = '\n'; break;
      case 'r': in->buf[n++] = '\r'; break;
      case 't': in->buf[n++] = '\t'; break;
      case 'u': {
        if (in->end - in->at < 4) return -1;
        int unit = json_hex4(in->at);
        if (unit < 0) return -1;
        in->at += 4;
        if (unit >= 0xD800 && unit <= 0xDBFF && in->end - in->at >= 6 && in->at[0] == '\\' &&
            in->at[1] == 'u') {
          int low = json_hex4(in->at + 2);
          if (low >= 0xDC00 && low <= 0xDFFF) {
            unit = 0x10000 + (unit - 0xD800) * 0x400 + (low - 0xDC00);
            in->at += 6;
          }
        }
        if (unit >= 0xD800 && unit <= 0xDFFF) unit = 0xFFFD;
        if (unit < 0x80) in->buf[n++] = (char)unit;
        else if (unit < 0x800) {
          in->buf[n++] = (char)(0xC0 | (unit >> 6));
          in->buf[n++] = (char)(0x80 | (unit & 0x3F));
        } else if (unit < 0x10000) {
          in->buf[n++] = (char)(0xE0 | (unit >> 12));
          in->buf[n++] = (char)(0x80 | ((unit >> 6) & 0x3F));
          in->buf[n++] = (char)(0x80 | (unit & 0x3F));
        } else {
          in->buf[n++] = (char)(0xF0 | (unit >> 18));
          in->buf[n++] = (char)(0x80 | ((unit >> 12) & 0x3F));
          in->buf[n++] = (char)(0x80 | ((unit >> 6) & 0x3F));
          in->buf[n++] = (char)(0x80 | (unit & 0x3F));
        }
        break;
      }
      default: return -1;
    }
  }
  return -1;
}

// JSON's number grammar, then strtod.
static bool json_read_number(JsonIn* in, double* out) {
  const char* p = in->at;
  const char* start = p;
  if (p < in->end && *p == '-') p++;
  if (p >= in->end) return false;
  if (*p == '0') p++;
  else if (*p >= '1' && *p <= '9') {
    while (p < in->end && *p >= '0' && *p <= '9') p++;
  } else return false;
  if (p < in->end && *p == '.') {
    p++;
    if (p >= in->end || *p < '0' || *p > '9') return false;
    while (p < in->end && *p >= '0' && *p <= '9') p++;
  }
  if (p < in->end && (*p == 'e' || *p == 'E')) {
    p++;
    if (p < in->end && (*p == '+' || *p == '-')) p++;
    if (p >= in->end || *p < '0' || *p > '9') return false;
    while (p < in->end && *p >= '0' && *p <= '9') p++;
  }
  char digits[64];
  int length = (int)(p - start);
  if (length >= (int)sizeof digits) return false;
  memcpy(digits, start, (size_t)length);
  digits[length] = '\0';
  // Num.fromString rejects ERANGE, including underflow. Let JSON_ report
  // its existing error instead of silently accepting infinity or zero.
  errno = 0;
  *out = strtod(digits, NULL);
  if (errno == ERANGE) return false;
  in->at = p;
  return true;
}

static bool json_literal(JsonIn* in, const char* word) {
  size_t n = strlen(word);
  if ((size_t)(in->end - in->at) < n || memcmp(in->at, word, n) != 0) return false;
  in->at += n;
  return true;
}

static bool json_parse_value(WrenVM* vm, JsonIn* in, int slot, int depth) {
  json_skip(in);
  if (in->at >= in->end) return false;
  char c = *in->at;
  if (c == '{') {
    if (depth >= JSON_MAX_DEPTH) return false;
    in->at++;
    wrenEnsureSlots(vm, slot + 3);
    wrenSetSlotNewMap(vm, slot);
    json_skip(in);
    if (in->at < in->end && *in->at == '}') {
      in->at++;
      return true;
    }
    for (;;) {
      json_skip(in);
      if (in->at >= in->end || *in->at != '"') return false;
      in->at++;
      int n = json_read_string(in);
      if (n < 0) return false;
      wrenSetSlotBytes(vm, slot + 1, in->buf ? in->buf : "", (size_t)n);
      json_skip(in);
      if (in->at >= in->end || *in->at != ':') return false;
      in->at++;
      if (!json_parse_value(vm, in, slot + 2, depth + 1)) return false;
      wrenSetMapValue(vm, slot, slot + 1, slot + 2);
      json_skip(in);
      if (in->at < in->end && *in->at == ',') {
        in->at++;
        continue;
      }
      if (in->at < in->end && *in->at == '}') {
        in->at++;
        return true;
      }
      return false;
    }
  }
  if (c == '[') {
    if (depth >= JSON_MAX_DEPTH) return false;
    in->at++;
    wrenEnsureSlots(vm, slot + 2);
    wrenSetSlotNewList(vm, slot);
    json_skip(in);
    if (in->at < in->end && *in->at == ']') {
      in->at++;
      return true;
    }
    for (;;) {
      if (!json_parse_value(vm, in, slot + 1, depth + 1)) return false;
      wrenInsertInList(vm, slot, -1, slot + 1);
      json_skip(in);
      if (in->at < in->end && *in->at == ',') {
        in->at++;
        continue;
      }
      if (in->at < in->end && *in->at == ']') {
        in->at++;
        return true;
      }
      return false;
    }
  }
  if (c == '"') {
    in->at++;
    int n = json_read_string(in);
    if (n < 0) return false;
    wrenSetSlotBytes(vm, slot, in->buf ? in->buf : "", (size_t)n);
    return true;
  }
  if (c == 't') {
    if (!json_literal(in, "true")) return false;
    wrenSetSlotBool(vm, slot, true);
    return true;
  }
  if (c == 'f') {
    if (!json_literal(in, "false")) return false;
    wrenSetSlotBool(vm, slot, false);
    return true;
  }
  if (c == 'n') {
    if (!json_literal(in, "null")) return false;
    wrenSetSlotNull(vm, slot);
    return true;
  }
  double number;
  if (!json_read_number(in, &number)) return false;
  wrenSetSlotDouble(vm, slot, number);
  return true;
}

static void fn_parse(WrenVM* vm) {
  bool ok = false;
  if (wrenGetSlotType(vm, 1) == WREN_TYPE_STRING) {
    int length = 0;
    // A direct RawHost_.parse call may have no other reference to its
    // temporary argument. Containers reuse slot 1 as scratch, so keep the
    // source alive while allocations made by the parse can collect.
    WrenHandle* input = wrenGetSlotHandle(vm, 1);
    const char* text = wrenGetSlotBytes(vm, 1, &length);
    JsonIn in = {text, text + length, NULL, 0};
    ok = json_parse_value(vm, &in, 0, 0);
    if (ok) {
      json_skip(&in);
      ok = in.at == in.end;
    }
    free(in.buf);
    wrenReleaseHandle(vm, input);
  }
  if (!ok) wrenGetVariable(vm, "main", "RawHost_", 0);
}

// ── Worker-placed calls: LocalHost_.local(id, a, …) -> value ──────────────
// A module whose generated host adapter runs in the VM's own thread (a Wren
// program's drawing Painter, sdk/gui/drawing.ts) is answered synchronously
// here: no asyncify suspend, no JSON, no name string. Each argument slot is
// read by type into flat arrays the host decodes in one import call; the first is
// the member's numeric id (the generator assigns the table both sides use).
// A failure comes back as an error string and aborts the calling fiber.
#define LOCAL_MAX_ARGS 16  // Wren's own limit on a method's parameters
// One more than the slots: a post's frames ride after its arguments.
static uint8_t g_localTags[LOCAL_MAX_ARGS + 1];
static double g_localNums[LOCAL_MAX_ARGS + 1];
static const char* g_localStrs[LOCAL_MAX_ARGS + 1];
static int g_localLens[LOCAL_MAX_ARGS + 1];

// Tags in: 0 number, 1 string (text, or a copy of its bytes for a slot the
// member declares binary), 2 bool, 3 null, 4 anything else.
// Returns the result's tag (0 number, 1 string, 2 bool, 3 null, 5 error,
// 6 a module to load first); a number or bool lands in *num, a string, error
// or module name in *str/*len (malloc'd).
HOST_IMPORT(host_call_local) int host_call_local(int id, int argc, const uint8_t* tags, const double* nums,
                                                 const char** strs, const int* lens, double* num,
                                                 char** str, int* len, int context);

// A one-way host call (`Host.post(name, arg)`, sdk/wren/host-source.ts's
// POST) carries where it was made: the page applies it later and reports a
// failure as the caller's runtime error, with these frames as its stack
// trace. They are read here, inside the foreign call, which the interpreter
// enters with its frame stored ("let the foreign method walk the stack from
// the current line"). Innermost first: "module\x1fline\x1ffunction\x1e".
#define POST_NAME "__wren.post"
// A generated post whose arguments are positional typed slots (host-source.ts's
// POST_ARGS): its frames ride after the last of them.
#define POST_ARGS_NAME "__wren.postArgs"
#define POST_FRAMES 8
static char g_postFrames[POST_FRAMES * 256];

// How many bytes of `s` fit in `max` without splitting a UTF-8 character.
static int utf8_prefix(const char* s, int max) {
  int n = (int)strlen(s);
  if (n <= max) return n;
  while (max > 0 && ((unsigned char)s[max] & 0xC0) == 0x80) max--;
  return max;
}

// Written by hand: every post carries its frames, and snprintf was a tenth
// of a Repeater row's time.
static int post_frames(WrenVM* vm) {
  int at = 0;
  int count = wrenGetStackFrameCount(vm);
  for (int i = 0; i < count && i < POST_FRAMES; i++) {
    WrenStackFrame f;
    if (!wrenGetStackFrame(vm, i, &f)) break;
    const char* module = f.module ? f.module : "";
    const char* function = f.function ? f.function : "";
    int moduleLength = utf8_prefix(module, 100);
    int functionLength = utf8_prefix(function, 100);
    // The line's digits, last first.
    char digits[12];
    int digitCount = 0;
    bool negative = f.line < 0;
    unsigned int line = negative ? 0u - (unsigned int)f.line : (unsigned int)f.line;
    do {
      digits[digitCount++] = (char)('0' + line % 10);
      line /= 10;
    } while (line);
    int n = moduleLength + 1 + negative + digitCount + 1 + functionLength + 1;
    if (at + n > (int)sizeof g_postFrames) break;
    char* out = g_postFrames + at;
    memcpy(out, module, (size_t)moduleLength);
    out += moduleLength;
    *out++ = '\x1f';
    if (negative) *out++ = '-';
    while (digitCount) *out++ = digits[--digitCount];
    *out++ = '\x1f';
    memcpy(out, function, (size_t)functionLength);
    out += functionLength;
    *out++ = '\x1e';
    at += n;
  }
  return at;
}

// The bridge's own posts (`__wren.block`, `__wren.flush`, …) never fail as a
// program's call does: they carry no frames.
static bool post_is_control(const char* name, int len) {
  return len >= 7 && memcmp(name, "__wren.", 7) == 0;
}

// Reads the argument slots into the flat arrays and makes the call. The
// string pointers are into the Wren strings in the slots, so this runs again
// after anything that may have suspended the fiber.
static int local_once(WrenVM* vm, int id, double* num, char** str, int* len) {
  int argc = wrenGetSlotCount(vm) - 1;
  if (argc > LOCAL_MAX_ARGS) argc = LOCAL_MAX_ARGS;
  for (int i = 0; i < argc; i++) {
    int slot = i + 1;
    switch (wrenGetSlotType(vm, slot)) {
      case WREN_TYPE_NUM:
        g_localTags[i] = 0;
        g_localNums[i] = wrenGetSlotDouble(vm, slot);
        break;
      case WREN_TYPE_STRING:
        g_localTags[i] = 1;
        g_localStrs[i] = wrenGetSlotBytes(vm, slot, &g_localLens[i]);
        break;
      case WREN_TYPE_BOOL:
        g_localTags[i] = 2;
        g_localNums[i] = wrenGetSlotBool(vm, slot) ? 1 : 0;
        break;
      case WREN_TYPE_NULL:
        g_localTags[i] = 3;
        break;
      default:
        g_localTags[i] = 4;
        break;
    }
  }
  // A post's frames ride as one more string slot (POST_NAME above).
  bool post = argc == 3 && g_localTags[0] == 1 &&
              g_localLens[0] == (int)(sizeof POST_NAME - 1) &&
              memcmp(g_localStrs[0], POST_NAME, sizeof POST_NAME - 1) == 0 &&
              g_localTags[1] == 1 && !post_is_control(g_localStrs[1], g_localLens[1]);
  bool postArgs = argc >= 2 && g_localTags[0] == 1 &&
                  g_localLens[0] == (int)(sizeof POST_ARGS_NAME - 1) &&
                  memcmp(g_localStrs[0], POST_ARGS_NAME, sizeof POST_ARGS_NAME - 1) == 0;
  if (post || postArgs) {
    g_localTags[argc] = 1;
    g_localLens[argc] = post_frames(vm);
    g_localStrs[argc] = g_postFrames;
    argc++;
  }
  *num = 0;
  *str = NULL;
  *len = 0;
  return host_call_local(id, argc, g_localTags, g_localNums, g_localStrs, g_localLens, num, str,
                         len, call_context(vm));
}

static void fn_local(WrenVM* vm) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  double num = 0;
  char* str = NULL;
  int len = 0;
  int tag = local_once(vm, id, &num, &str, &len);
  if (tag == 6) {
    // The member's module loads on its first call: load it the way any host
    // call waits (the fiber suspends), then call again. Code the debugger
    // runs inside a stop cannot suspend, so there it is an error.
    char* failed = NULL;
    if (!g_nested) {
      failed = host_call(id, "__local.load", str ? str : "", call_context(vm));
      if (failed && !failed[0]) {
        free(failed);
        failed = NULL;
        free(str);
        tag = local_once(vm, id, &num, &str, &len);
      }
    }
    if (tag == 6) {
      char message[512];
      if (failed) snprintf(message, sizeof message, "%s", failed);
      else
        snprintf(message, sizeof message,
                 g_nested ? "%s is not loaded yet: run the program past its first use of it first."
                          : "%s was loaded but still does not answer.",
                 str ? str : "");
      free(failed);
      free(str);
      len = (int)strlen(message);
      str = (char*)malloc((size_t)len + 1);
      memcpy(str, message, (size_t)len + 1);
      tag = 5;
    }
  }
  switch (tag) {
    case 0: wrenSetSlotDouble(vm, 0, num); break;
    case 1: wrenSetSlotBytes(vm, 0, str ? str : "", (size_t)len); break;
    case 2: wrenSetSlotBool(vm, 0, num != 0); break;
    case 5:
      wrenSetSlotBytes(vm, 0, str ? str : "", (size_t)len);
      wrenAbortFiber(vm, 0);
      break;
    default: wrenSetSlotNull(vm, 0); break;
  }
  free(str);
}

// "local(_)" … "local(_,…16…)": every arity binds the one function.
static bool isLocalSignature(const char* signature) {
  if (strncmp(signature, "local(_", 7) != 0) return false;
  int count = 1;
  const char* p = signature + 7;
  while (*p == ',' && p[1] == '_') {
    count++;
    p += 2;
  }
  return p[0] == ')' && p[1] == '\0' && count <= LOCAL_MAX_ARGS;
}

// ── LocalRef_: a worker-placed object's lifetime follows the Wren object ──
// `LocalRef_.new(id)` holds the id of an object the VM's own thread made (a
// Path being built). When the Wren object that holds it is collected, the
// finalizer tells that thread to drop the object: scripts never free
// anything, and nothing leaks while the VM lives. A finalizer cannot touch
// the VM, so it carries the VM id itself.
typedef struct {
  int vm;
  double id;
} LocalRef;

HOST_IMPORT(host_local_release) void host_local_release(int vm, double id);

static void localRefAllocate(WrenVM* vm) {
  LocalRef* ref = (LocalRef*)wrenSetSlotNewForeign(vm, 0, 0, sizeof(LocalRef));
  ref->vm = (int)(intptr_t)wrenGetUserData(vm);
  ref->id = wrenGetSlotType(vm, 1) == WREN_TYPE_NUM ? wrenGetSlotDouble(vm, 1) : -1;
}

static void localRefFinalize(void* data) {
  LocalRef* ref = (LocalRef*)data;
  if (ref->id >= 0) host_local_release(ref->vm, ref->id);
}

static WrenForeignClassMethods bindForeignClass(WrenVM* vm, const char* module,
                                                const char* className) {
  (void)vm;
  (void)module;
  WrenForeignClassMethods methods = {NULL, NULL};
  if (strcmp(className, "LocalRef_") == 0) {
    methods.allocate = localRefAllocate;
    methods.finalize = localRefFinalize;
  }
  return methods;
}

static void fn_tag_context(WrenVM* vm) {
  if (wrenGetSlotType(vm, 2) != WREN_TYPE_NUM) {
    wrenSetSlotString(vm, 0, "Expected a callback function and numeric context id.");
    wrenAbortFiber(vm, 0);
    return;
  }
  double id = wrenGetSlotDouble(vm, 2);
  if (id < 1 || id > INT32_MAX || id != floor(id)) {
    wrenSetSlotString(vm, 0, "Invalid callback context id.");
    wrenAbortFiber(vm, 0);
    return;
  }
  if (!wrenSetFnUserData(vm, 1, (void*)(intptr_t)(int)id)) {
    wrenSetSlotString(vm, 0, "Expected a callback function and numeric context id.");
    wrenAbortFiber(vm, 0);
    return;
  }
  wrenSetSlotNull(vm, 0);
}

static void fn_report_errors(WrenVM* vm) {
  wrenSetFiberReportsErrors(vm, 1, true);
  wrenSetSlotNull(vm, 0);
}

// ── Mirror reflection foreigns (std/mirror) ───────────────────────────────
// Bound only on `Mirror_` inside module "std/mirror". Reads VM structures
// (ObjClass, ObjFiber, ObjInstance, ObjModule) directly in C so Wren scripts
// get full class, method, field and fiber introspection with zero host calls.

static bool mirror_require_class(WrenVM* vm, int slot, ObjClass** out) {
  Value v = vm->apiStack[slot];
  if (!IS_CLASS(v)) {
    wrenSetSlotString(vm, 0, "Expected a Class.");
    wrenAbortFiber(vm, 0);
    return false;
  }
  *out = AS_CLASS(v);
  return true;
}

static bool mirror_require_fiber(WrenVM* vm, int slot, ObjFiber** out) {
  Value v = vm->apiStack[slot];
  if (!IS_FIBER(v)) {
    wrenSetSlotString(vm, 0, "Expected a Fiber.");
    wrenAbortFiber(vm, 0);
    return false;
  }
  *out = AS_FIBER(v);
  return true;
}

static void fn_mirror_class_methods(WrenVM* vm) {
  ObjClass* cls = NULL;
  if (!mirror_require_class(vm, 1, &cls)) return;
  bool isStatic = wrenGetSlotType(vm, 2) == WREN_TYPE_BOOL && wrenGetSlotBool(vm, 2);
  bool ownOnly = wrenGetSlotType(vm, 3) == WREN_TYPE_BOOL && wrenGetSlotBool(vm, 3);

  wrenEnsureSlots(vm, 6);
  wrenSetSlotNewList(vm, 0);

  ObjClass* target = isStatic ? cls->obj.classObj : cls;
  ObjClass* parent = target->superclass;
  int count = target->methods.count;

  for (int sym = 0; sym < count; sym++) {
    // Re-read from rooted slot 1 on every iteration.
    cls = AS_CLASS(vm->apiStack[1]);
    target = isStatic ? cls->obj.classObj : cls;
    parent = target->superclass;
    Method* m = &target->methods.data[sym];
    if (m->type == METHOD_NONE) continue;
    if (ownOnly && parent != NULL && sym < parent->methods.count &&
        memcmp(m, &parent->methods.data[sym], sizeof(Method)) == 0) {
      continue;
    }
    if (sym >= vm->methodNames.count) continue;
    ObjString* sig = vm->methodNames.data[sym];
    bool isForeign = m->type != METHOD_BLOCK;
    ObjString* modName = NULL;
    int line = -1;
    if (m->type == METHOD_BLOCK && m->as.closure != NULL && m->as.closure->fn != NULL) {
      ObjFn* fn = m->as.closure->fn;
      if (fn->module != NULL) modName = fn->module->name;
      if (fn->debug != NULL && fn->debug->sourceLines.count > 0) {
        line = fn->debug->sourceLines.data[0];
      }
    }

    wrenSetSlotNewList(vm, 4);
    wrenSetSlotBytes(vm, 5, sig->value, sig->length);
    wrenInsertInList(vm, 4, -1, 5);
    wrenSetSlotBool(vm, 5, isForeign);
    wrenInsertInList(vm, 4, -1, 5);
    if (modName != NULL) wrenSetSlotBytes(vm, 5, modName->value, modName->length);
    else wrenSetSlotNull(vm, 5);
    wrenInsertInList(vm, 4, -1, 5);
    if (line >= 0) wrenSetSlotDouble(vm, 5, (double)line);
    else wrenSetSlotNull(vm, 5);
    wrenInsertInList(vm, 4, -1, 5);

    wrenInsertInList(vm, 0, -1, 4);
  }
}

static void fn_mirror_has_method(WrenVM* vm) {
  ObjClass* cls = NULL;
  if (!mirror_require_class(vm, 1, &cls)) return;
  bool isStatic = wrenGetSlotType(vm, 2) == WREN_TYPE_BOOL && wrenGetSlotBool(vm, 2);
  if (wrenGetSlotType(vm, 3) != WREN_TYPE_STRING) {
    wrenSetSlotString(vm, 0, "Method signature must be a String.");
    wrenAbortFiber(vm, 0);
    return;
  }
  int sigLen = 0;
  const char* sig = wrenGetSlotBytes(vm, 3, &sigLen);
  int sym = wrenSymbolTableFind(&vm->methodNames, sig, (size_t)sigLen);
  ObjClass* target = isStatic ? cls->obj.classObj : cls;
  bool found = sym >= 0 && sym < target->methods.count &&
               target->methods.data[sym].type != METHOD_NONE;
  wrenSetSlotBool(vm, 0, found);
}

static void append_field_names(WrenVM* vm, int listSlot, int tmpSlot, ObjString* names) {
  if (names == NULL || names->length == 0) return;
  const char* p = names->value;
  const char* end = p + names->length;
  while (p < end) {
    while (p < end && *p == ' ') p++;
    const char* start = p;
    while (p < end && *p != ' ') p++;
    if (p > start) {
      wrenSetSlotBytes(vm, tmpSlot, start, (size_t)(p - start));
      wrenInsertInList(vm, listSlot, -1, tmpSlot);
    }
  }
}

static void fn_mirror_class_fields(WrenVM* vm) {
  ObjClass* cls = NULL;
  if (!mirror_require_class(vm, 1, &cls)) return;
  bool ownOnly = wrenGetSlotType(vm, 2) == WREN_TYPE_BOOL && wrenGetSlotBool(vm, 2);

  wrenEnsureSlots(vm, 4);
  wrenSetSlotNewList(vm, 0);
  if (ownOnly) {
    append_field_names(vm, 0, 3, AS_CLASS(vm->apiStack[1])->fieldNames);
    return;
  }

  // Count ancestor depth so inherited fields appear first, without holding raw
  // ObjClass* pointers across allocations.
  int depth = 0;
  for (ObjClass* c = AS_CLASS(vm->apiStack[1]); c != NULL; c = c->superclass) depth++;
  for (int target = depth - 1; target >= 0; target--) {
    ObjClass* c = AS_CLASS(vm->apiStack[1]);
    for (int step = 0; step < target && c != NULL; step++) c = c->superclass;
    if (c != NULL && c->numFields >= 0) append_field_names(vm, 0, 3, c->fieldNames);
  }
}

static void fn_mirror_class_field_count(WrenVM* vm) {
  ObjClass* cls = NULL;
  if (!mirror_require_class(vm, 1, &cls)) return;
  wrenSetSlotDouble(vm, 0, (double)(cls->numFields < 0 ? 0 : cls->numFields));
}

static void fn_mirror_class_is_foreign(WrenVM* vm) {
  ObjClass* cls = NULL;
  if (!mirror_require_class(vm, 1, &cls)) return;
  wrenSetSlotBool(vm, 0, cls->numFields < 0);
}

static void fn_mirror_object_fields(WrenVM* vm) {
  wrenEnsureSlots(vm, 4);
  wrenSetSlotNewMap(vm, 0);
  int count = wrenGetInstanceFieldCount(vm, 1);
  for (int i = 0; i < count; i++) {
    const char* name = wrenGetInstanceField(vm, 1, i, 3);
    if (name == NULL) continue;
    wrenSetSlotString(vm, 2, name);
    wrenSetMapValue(vm, 0, 2, 3);
  }
}

static void fn_mirror_fiber_state(WrenVM* vm) {
  ObjFiber* fiber = NULL;
  if (!mirror_require_fiber(vm, 1, &fiber)) return;
  const char* state;
  if (!IS_NULL(fiber->error)) state = "aborted";
  else if (fiber->numFrames == 0) state = "done";
  else if (fiber == vm->fiber) state = "running";
  else if (fiber->state == FIBER_TRY) state = "try";
  else if (fiber->state == FIBER_ROOT) state = "root";
  else state = "other";
  wrenSetSlotString(vm, 0, state);
}

static void fn_mirror_fiber_caller(WrenVM* vm) {
  ObjFiber* fiber = NULL;
  if (!mirror_require_fiber(vm, 1, &fiber)) return;
  if (fiber->caller == NULL) wrenSetSlotNull(vm, 0);
  else vm->apiStack[0] = OBJ_VAL(fiber->caller);
}

static void fn_mirror_fiber_frames(WrenVM* vm) {
  ObjFiber* fiber = NULL;
  if (!mirror_require_fiber(vm, 1, &fiber)) return;

  wrenEnsureSlots(vm, 5);
  wrenSetSlotNewList(vm, 0);
  int count = fiber->numFrames;
  for (int i = count - 1; i >= 0; i--) {
    fiber = AS_FIBER(vm->apiStack[1]);
    if (i >= fiber->numFrames) continue;
    CallFrame* frame = &fiber->frames[i];
    ObjFn* fn = frame->closure->fn;
    ObjString* modName = fn->module != NULL ? fn->module->name : NULL;
    const char* fnName = (fn->debug != NULL && fn->debug->name != NULL) ? fn->debug->name : "";
    int line = -1;
    if (fn->debug != NULL && fn->debug->sourceLines.count > 0) {
      int instr = (int)(frame->ip - fn->code.data) - 1;
      if (instr < 0) instr = 0;
      if (instr >= fn->debug->sourceLines.count) instr = fn->debug->sourceLines.count - 1;
      line = fn->debug->sourceLines.data[instr];
    }

    wrenSetSlotNewMap(vm, 2);
    wrenSetSlotString(vm, 3, "module");
    if (modName != NULL) wrenSetSlotBytes(vm, 4, modName->value, modName->length);
    else wrenSetSlotString(vm, 4, "");
    wrenSetMapValue(vm, 2, 3, 4);

    wrenSetSlotString(vm, 3, "function");
    wrenSetSlotString(vm, 4, fnName);
    wrenSetMapValue(vm, 2, 3, 4);

    wrenSetSlotString(vm, 3, "line");
    if (line >= 0) wrenSetSlotDouble(vm, 4, (double)line);
    else wrenSetSlotNull(vm, 4);
    wrenSetMapValue(vm, 2, 3, 4);

    wrenInsertInList(vm, 0, -1, 2);
  }
}

static void fn_mirror_module_variables(WrenVM* vm) {
  if (wrenGetSlotType(vm, 1) != WREN_TYPE_STRING) {
    wrenSetSlotString(vm, 0, "Module name must be a String.");
    wrenAbortFiber(vm, 0);
    return;
  }
  const char* modName = wrenGetSlotString(vm, 1);
  if (!wrenHasModule(vm, modName)) {
    wrenSetSlotNull(vm, 0);
    return;
  }
  // Copy module name out before allocations could interact with slots.
  size_t len = strlen(modName);
  char* copy = (char*)malloc(len + 1);
  if (!copy) {
    wrenSetSlotNull(vm, 0);
    return;
  }
  memcpy(copy, modName, len + 1);

  wrenEnsureSlots(vm, 4);
  wrenSetSlotNewMap(vm, 0);
  int count = wrenGetModuleVariableCount(vm, copy);
  for (int i = 0; i < count; i++) {
    const char* name = wrenGetModuleVariableAt(vm, copy, i, 3);
    if (name == NULL) continue;
    wrenSetSlotString(vm, 2, name);
    wrenSetMapValue(vm, 0, 2, 3);
  }
  free(copy);
}

static WrenForeignMethodFn bindMethod(WrenVM* vm, const char* module,
    const char* className, bool isStatic, const char* signature) {
  (void)vm;
  if (isStatic && strcmp(signature, "call(_,_)") == 0) return fn_call;
  if (isStatic && strcmp(signature, "callBin(_,_)") == 0) return fn_call_bin;
  if (isStatic && strcmp(className, "RawHost_") == 0 &&
      strcmp(signature, "encodeLists(_,_,_,_,_)") == 0) return fn_encode_lists;
  if (isStatic && strcmp(className, "RawHost_") == 0 && strcmp(signature, "json(_)") == 0)
    return fn_json;
  if (isStatic && strcmp(className, "RawHost_") == 0 && strcmp(signature, "parse(_)") == 0)
    return fn_parse;
  if (isStatic && strcmp(className, "LocalHost_") == 0 && isLocalSignature(signature))
    return fn_local;
  if (isStatic && strcmp(className, "Callbacks_") == 0 &&
      strcmp(signature, "reportErrors_(_)") == 0) return fn_report_errors;
  if (isStatic && strcmp(className, "Callbacks_") == 0 &&
      strcmp(signature, "tagContext_(_,_)") == 0) return fn_tag_context;
  if (isStatic && module != NULL && strcmp(module, "std/mirror") == 0 &&
      strcmp(className, "Mirror_") == 0) {
    if (strcmp(signature, "classMethods_(_,_,_)") == 0) return fn_mirror_class_methods;
    if (strcmp(signature, "hasMethod_(_,_,_)") == 0) return fn_mirror_has_method;
    if (strcmp(signature, "classFields_(_,_)") == 0) return fn_mirror_class_fields;
    if (strcmp(signature, "classFieldCount_(_)") == 0) return fn_mirror_class_field_count;
    if (strcmp(signature, "classIsForeign_(_)") == 0) return fn_mirror_class_is_foreign;
    if (strcmp(signature, "objectFields_(_)") == 0) return fn_mirror_object_fields;
    if (strcmp(signature, "fiberState_(_)") == 0) return fn_mirror_fiber_state;
    if (strcmp(signature, "fiberCaller_(_)") == 0) return fn_mirror_fiber_caller;
    if (strcmp(signature, "fiberFrames_(_)") == 0) return fn_mirror_fiber_frames;
    if (strcmp(signature, "moduleVariables_(_)") == 0) return fn_mirror_module_variables;
  }
  return NULL;
}

static void loadModuleComplete(WrenVM* vm, const char* name, WrenLoadModuleResult result) {
  (void)vm;
  (void)name;
  free((void*)result.source);
}

static WrenLoadModuleResult loadModuleFn(WrenVM* vm, const char* name) {
  WrenLoadModuleResult result = {0};
  result.source = host_load_module((int)(intptr_t)wrenGetUserData(vm), name);
  if (result.source != NULL) result.onComplete = loadModuleComplete;
  return result;
}

// The host canonicalizes an import (a relative `.wrench` path against the
// importing file); returning `name` itself keeps it unchanged. The VM frees a
// returned string through its reallocateFn, which this shim leaves as the
// default (realloc/free), so the loader's malloc matches it.
static const char* resolveModuleFn(WrenVM* vm, const char* importer, const char* name) {
  char* resolved = host_resolve_module((int)(intptr_t)wrenGetUserData(vm), importer, name);
  return resolved != NULL ? resolved : name;
}

static void writeFn(WrenVM* vm, const char* text) {
  host_write((int)(intptr_t)wrenGetUserData(vm), text);
}

#define MAX_VMS 256
// Must match WATCHDOG_MESSAGE in sdk/wren/debug-protocol.ts.
#define WATCHDOG_MESSAGE "Ended: the script was not responding."
static bool g_ending[MAX_VMS];
static bool g_watchdog_reported[MAX_VMS];
static bool g_drop_trace[MAX_VMS];
static int g_error_context[MAX_VMS];
static void contextErrorHook(WrenVM* vm, const char* message);

static void errorFn(WrenVM* vm, WrenErrorType type, const char* module,
    int line, const char* message) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  const char* text = message ? message : "";
  if (type == WREN_ERROR_RUNTIME) {
    bool watchdog = g_ending[id] && strcmp(text, WATCHDOG_MESSAGE) == 0;
    g_drop_trace[id] = watchdog && g_watchdog_reported[id];
    if (watchdog) g_watchdog_reported[id] = true;
    if (g_drop_trace[id]) return;
  } else if (type == WREN_ERROR_STACK_TRACE && g_drop_trace[id]) {
    return;
  }
  host_error(id, (int)type, module ? module : "", line, text,
             type == WREN_ERROR_COMPILE ? 0 : g_error_context[id]);
}

// ── Persistent, isolated VM table ─────────────────────────────────────────
// Slot index == the id handed to JS and stashed in the VM's userData. Each
// slot holds an independent WrenVM; freeing a slot makes the id reusable.
static WrenVM* g_vms[MAX_VMS];

// [checkAnnotations]: the fork's run-time type checks (WrenConfiguration
// .checkAnnotations), for a debug run that asks for them.
EMSCRIPTEN_KEEPALIVE
int wren_vm_new(int checkAnnotations) {
  for (int id = 0; id < MAX_VMS; id++) {
    if (g_vms[id] == NULL) {
      WrenConfiguration config;
      wrenInitConfiguration(&config);
      config.checkAnnotations = checkAnnotations != 0;
      config.writeFn = writeFn;
      config.errorFn = errorFn;
      config.bindForeignMethodFn = bindMethod;
      config.bindForeignClassFn = bindForeignClass;
      config.loadModuleFn = loadModuleFn;
      config.resolveModuleFn = resolveModuleFn;
      WrenVM* vm = wrenNewVM(&config);
      wrenSetUserData(vm, (void*)(intptr_t)id);
      g_ending[id] = false;
      g_watchdog_reported[id] = false;
      g_drop_trace[id] = false;
      g_error_context[id] = 0;
      wrenSetErrorHook(vm, contextErrorHook);
      g_vms[id] = vm;
      return id;
    }
  }
  return -1; // table full
}

// Makes an unseeded `Random.new()` in VM [id] deterministic (the fork's
// wrenSetRandomSeed): a test run seeds its VMs so a program that draws random
// numbers draws the same ones every run. Call it before the program runs.
EMSCRIPTEN_KEEPALIVE
void wren_vm_set_random_seed(int id, unsigned int seed) {
  if (id < 0 || id >= MAX_VMS || g_vms[id] == NULL) return;
  wrenSetRandomSeed(g_vms[id], seed);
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

// ── Watchdog (sdk/wren/watchdog.ts) ───────────────────────────────────────
// The page decides when a program has run too long and asks to end it; the VM
// only has to notice. The fork's interrupt hook runs every WATCHDOG_INTERVAL
// loop iterations and calls, in the plain loop and the debugger's hooked one,
// so even `while (true) {}` reaches it. host_watchdog_poll reads the page's
// request from shared memory; on one, the running fiber is aborted with
// WATCHDOG_MESSAGE. The request stays up until the next interpret starts, and
// while it is up every check aborts: a fiber that caught the abort
// (Fiber.try) is aborted at its own next loop iteration or call, and so on
// out to the root fiber, however the script nests them.
HOST_IMPORT(host_watchdog_poll) int host_watchdog_poll(int id);

#define WATCHDOG_INTERVAL 4096
static bool g_watchdog_on[MAX_VMS];

// The debugger's half of the interrupt hook, and whether it needs one (below).
static void debugInterrupt(WrenVM* vm, int id);
static bool debugWantsInterrupt(int id);

// One interrupt hook per VM serves both the watchdog and the debugger.
static void vmInterrupt(WrenVM* vm) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  if (g_watchdog_on[id]) {
    if (host_watchdog_poll(id)) {
      // Check at every loop iteration and call until the interpret is over.
      if (!g_ending[id]) wrenSetInterruptHook(vm, vmInterrupt, 1);
      g_ending[id] = true;
      wrenEnsureSlots(vm, 1);
      wrenSetSlotString(vm, 0, WATCHDOG_MESSAGE);
      wrenAbortFiber(vm, 0);
      return;
    }
    if (g_ending[id]) wrenSetInterruptHook(vm, vmInterrupt, WATCHDOG_INTERVAL);
    g_ending[id] = false;
    g_watchdog_reported[id] = false;
    g_drop_trace[id] = false;
  }
  debugInterrupt(vm, id);
}

// Installs the interrupt hook when the watchdog or an armed debugger needs it.
// VMs with neither never call out.
static void install_interrupt(int id) {
  bool on = g_watchdog_on[id] || debugWantsInterrupt(id);
  wrenSetInterruptHook(g_vms[id], on ? vmInterrupt : NULL, WATCHDOG_INTERVAL);
}

// Called once per VM that has a watchdog.
EMSCRIPTEN_KEEPALIVE
void wren_watchdog_enable(int id) {
  if (id < 0 || id >= MAX_VMS || g_vms[id] == NULL) return;
  g_ending[id] = false;
  g_watchdog_reported[id] = false;
  g_drop_trace[id] = false;
  g_watchdog_on[id] = true;
  install_interrupt(id);
}

// ── Debugging (sdk/wren/debug-engine.ts) ───────────────────────────────────
// The fork's line hook drives breakpoints and stepping. Only the caller's own
// source can stop: lines of module "main" past `offset`, the bootstrap's line
// count (see sdk/wren/source-lines.ts). Library and core lines run through.
//
// A stop calls host_debug_pause, which blocks this thread until the debugger
// resumes it and returns how. While it blocks, JS reads the stack through the
// wren_debug_frame_* / wren_debug_variable* exports below. Pause requests and
// breakpoint edits arrive through host_debug_poll, every POLL_LINES lines.
HOST_IMPORT(host_debug_poll) int host_debug_poll(int id);
HOST_IMPORT(host_debug_pause) int host_debug_pause(int id, int reason, int line, int context);

#define POLL_LINES 1024
enum { STOP_BREAKPOINT = 1, STOP_STEP = 2, STOP_PAUSE = 3, STOP_ERROR = 4 };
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
  bool stopOnErrors;    // stop on runtime errors nothing catches
  bool armed;           // inside an interpret the caller asked to debug
  bool lineHook;        // the line hook is installed
  int breakpointCount;
  int poll;             // lines until the next host_debug_poll
  char error[512];      // the message of an error stop
  WrenHandle* results[64]; // evaluation results a debugger may expand
  int resultCount;
} Debug;
static Debug g_debug[MAX_VMS];

static void debug_release_results(int id) {
  Debug* d = &g_debug[id];
  for (int i = 0; i < d->resultCount; i++) {
    if (g_vms[id] != NULL) wrenReleaseHandle(g_vms[id], d->results[i]);
  }
  d->resultCount = 0;
}

static void debug_reset(int id) {
  debug_release_results(id);
  free(g_debug[id].breakpoints);
  memset(&g_debug[id], 0, sizeof(Debug));
}

static void debugLineHook(WrenVM* vm, const char* module, int line);

// The line hook costs a program 60-90% on loops and calls, so an armed
// interpret runs without it until something needs it: a breakpoint, a step, a
// Break, a stop on an error. Installing or removing it mid-run moves the fork's
// interpreter between its plain and hooked loops at the current instruction.
static void set_line_hook(int id, bool on) {
  Debug* d = &g_debug[id];
  if (d->lineHook == on) return;
  d->lineHook = on;
  wrenSetLineHook(g_vms[id], on ? debugLineHook : NULL);
}

// Nothing to stop for: no breakpoint, no step, no Break pending.
static bool debug_idle(Debug* d) {
  return !d->pauseRequested && d->step == 0 && d->breakpointCount == 0;
}

static bool debugWantsInterrupt(int id) {
  return id >= 0 && id < MAX_VMS && g_debug[id].enabled && g_debug[id].armed;
}

// While an armed interpret runs unhooked, the interrupt hook (every
// WATCHDOG_INTERVAL loop iterations and calls) looks for a Break or a new
// breakpoint, and installs the line hook when one arrives.
static void debugInterrupt(WrenVM* vm, int id) {
  (void)vm;
  if (!debugWantsInterrupt(id)) return;
  Debug* d = &g_debug[id];
  if (d->lineHook) return;
  if (host_debug_poll(id)) d->pauseRequested = true;
  if (debug_idle(d)) return;
  d->poll = POLL_LINES;
  set_line_hook(id, true);
}

// A host call can park the program for as long as the page likes (a Dialog,
// Timers.sleep, a test driving another program). A Break or a breakpoint
// edit made meanwhile is read here, as the call returns, so it lands on the
// program's next line instead of whenever the next poll comes round.
static void debug_after_host_call(int id) {
  if (!debugWantsInterrupt(id)) return;
  Debug* d = &g_debug[id];
  // Deliberately polls even when the line hook is already installed (unlike
  // debugInterrupt): an installed hook only polls every POLL_LINES lines, so
  // without this a pause made during the call would still land late.
  if (host_debug_poll(id)) d->pauseRequested = true;
  if (debug_idle(d)) return;
  d->poll = POLL_LINES;
  set_line_hook(id, true);
}

static void debugLineHook(WrenVM* vm, const char* module, int line) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  Debug* d = &g_debug[id];
  if (--d->poll <= 0) {
    d->poll = POLL_LINES;
    if (host_debug_poll(id)) d->pauseRequested = true;
    // The last breakpoint went, or a Continue left nothing to stop for.
    if (debug_idle(d)) {
      set_line_hook(id, false);
      return;
    }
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
  int action = host_debug_pause(id, reason, line, call_context(vm));
  d->step = action == RESUME_CONTINUE ? 0 : action;
  d->stepDepth = wrenGetStackFrameCount(vm);
  d->poll = POLL_LINES;
  if (debug_idle(d)) set_line_hook(id, false);
}

static bool debug_vm(int id) {
  return id >= 0 && id < MAX_VMS && g_vms[id] != NULL && g_debug[id].enabled;
}

// The line of the innermost frame of the caller's own source, or 0 when the
// stack has none (an error inside embedder glue or library code alone).
static int user_line(WrenVM* vm, Debug* d) {
  int count = wrenGetStackFrameCount(vm);
  for (int i = 0; i < count; i++) {
    WrenStackFrame f;
    if (!wrenGetStackFrame(vm, i, &f)) break;
    if (f.module != NULL && strcmp(f.module, "main") == 0 && f.line > d->offset) return f.line;
  }
  return 0;
}

// A runtime error nothing will catch: stop on it before the stack unwinds, if
// the caller's source is on the stack. An End (the watchdog's abort) is not a
// bug in the program and never stops. Resuming lets the error unwind, unless
// the debugger moved the frame (wren_debug_set_line), which discards it.
static void debugErrorHook(WrenVM* vm, const char* message) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  Debug* d = &g_debug[id];
  if (g_ending[id] || strcmp(message, WATCHDOG_MESSAGE) == 0) return;
  int line = user_line(vm, d);
  if (line == 0) return;
  snprintf(d->error, sizeof(d->error), "%s", message);
  d->pauseRequested = false;
  int action = host_debug_pause(id, STOP_ERROR, line, call_context(vm));
  d->step = action == RESUME_CONTINUE ? 0 : action;
  d->stepDepth = wrenGetStackFrameCount(vm);
  d->poll = POLL_LINES;
  // Debug, then a step: the step needs the line hook.
  set_line_hook(id, !debug_idle(d));
}

// Capture before unwind: errorFn may run after the caller fibers are unlinked.
static void contextErrorHook(WrenVM* vm, const char* message) {
  int id = (int)(intptr_t)wrenGetUserData(vm);
  int context = call_context(vm);
  Debug* d = &g_debug[id];
  if (d->enabled && d->armed && d->stopOnErrors) debugErrorHook(vm, message);
  // A debugger evaluation can itself report an error while stopped. Restore
  // the original failure's context before its own report reaches the host.
  g_error_context[id] = context;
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

// Arms the debugger around one interpret. Unarmed interprets (REPL lines,
// library dispatch) run with no hook installed at all. An armed one stops on
// errors, and installs the line hook only while there is something to stop
// for (set_line_hook). `stepInto` arms it as a Step Into already under way:
// the first line of the caller's source stops (Step Into from design). A
// pause request cannot do that — none is read until the interrupt hook runs,
// thousands of instructions in.
EMSCRIPTEN_KEEPALIVE
void wren_debug_arm(int id, int armed, int stepInto) {
  if (!debug_vm(id)) return;
  Debug* d = &g_debug[id];
  d->armed = armed != 0;
  d->step = d->armed && stepInto ? RESUME_STEP_INTO : 0;
  d->pauseRequested = false;
  d->poll = 0; // poll before the first hooked line, so a pause lands on it
  set_line_hook(id, d->armed && !debug_idle(d));
  // The context capture hook remains installed even without debugger stops.
  install_interrupt(id);
}

// Whether a runtime error nothing catches stops the program (at its line,
// with the stack intact) instead of ending the interpret at once.
EMSCRIPTEN_KEEPALIVE
void wren_debug_stop_on_errors(int id, int on) {
  if (debug_vm(id)) g_debug[id].stopOnErrors = on != 0;
}

EMSCRIPTEN_KEEPALIVE
void wren_debug_clear_breakpoints(int id) {
  if (!debug_vm(id) || g_debug[id].breakpoints == NULL) return;
  memset(g_debug[id].breakpoints, 0, (size_t)g_debug[id].breakpointCap);
  g_debug[id].breakpointCount = 0;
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
  if (!d->breakpoints[userLine]) d->breakpointCount++;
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

// How many children a debugger can expand the value in [slot] into: list
// items, map entries or instance fields.
static int child_count(WrenVM* vm, int slot) {
  switch (wrenGetSlotType(vm, slot)) {
    case WREN_TYPE_LIST: return wrenGetListCount(vm, slot);
    case WREN_TYPE_MAP: return wrenGetMapCount(vm, slot);
    case WREN_TYPE_UNKNOWN: return wrenGetInstanceFieldCount(vm, slot);
    default: return 0;
  }
}

// Writes "name\0type\0value\0children\0" for the variable in slot 0.
static const char* describe(WrenVM* vm, const char* name) {
  Out o = {g_display, g_display + DISPLAY_MAX - 24};
  out_str(&o, name);
  *o.at++ = '\0';
  const char* className = wrenGetSlotClassName(vm, 0);
  size_t nameLength;
  out_str(&o, is_class_name(className, &nameLength) ? "Class" : className);
  *o.at++ = '\0';
  o.end = g_display + DISPLAY_MAX - 24;
  out_value(&o, vm, 0, 0);
  *o.at++ = '\0';
  snprintf(o.at, 20, "%d", child_count(vm, 0));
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

// ── While stopped: evaluate, move, swap, expand ──────────────────────────
// Everything below runs on the stopped thread, from JS inside
// host_debug_pause (sdk/wren/debug-engine.ts services the debugger's
// commands there). Code it runs is nested: host calls go synchronously
// (host_call_sync), and a budget ends code that never returns, because the
// page's watchdog does not run while the program is stopped.
#define NESTED_CHECKS 4096 // interrupt checks: about 16M loop iterations and calls
#define NESTED_MESSAGE "Stopped: the code ran too long."
static int g_nested_checks;

static void nestedInterrupt(WrenVM* vm) {
  if (++g_nested_checks < NESTED_CHECKS) return;
  wrenEnsureSlots(vm, 1);
  wrenSetSlotString(vm, 0, NESTED_MESSAGE);
  wrenAbortFiber(vm, 0);
}

static void nested_begin(int id) {
  g_nested++;
  g_nested_checks = 0;
  wrenSetInterruptHook(g_vms[id], nestedInterrupt, WATCHDOG_INTERVAL);
}

static void nested_end(int id) {
  g_nested--;
  install_interrupt(id);
}

EMSCRIPTEN_KEEPALIVE
const char* wren_debug_error(int id) {
  return debug_vm(id) ? g_debug[id].error : "";
}

// Set next statement: move the innermost frame to [userLine]. Returns a
// WrenSetLineResult.
EMSCRIPTEN_KEEPALIVE
int wren_debug_set_line(int id, int userLine) {
  if (!debug_vm(id)) return (int)WREN_SET_LINE_NOT_STOPPED;
  return (int)wrenSetFrameLine(g_vms[id], userLine + g_debug[id].offset);
}

// Top-level code while stopped (a hot swap's replacement class).
EMSCRIPTEN_KEEPALIVE
int wren_debug_interpret(int id, const char* source) {
  if (!debug_vm(id)) return (int)WREN_RESULT_RUNTIME_ERROR;
  nested_begin(id);
  int result = (int)wrenInterpretInHook(g_vms[id], "main", source);
  nested_end(id);
  return result;
}

// Evaluates [source] in frame [frame]. Writes
// "result\0type\0value\0children\0handle\0": result is 0 (ok), 1 (compile
// error) or 2 (runtime error), where value is the error; handle is the index
// a debugger passes to wren_debug_children to expand the value, or -1.
EMSCRIPTEN_KEEPALIVE
const char* wren_debug_evaluate(int id, int frame, const char* source, int isExpression) {
  static char out[DISPLAY_MAX + 64];
  if (!debug_vm(id)) return "2\0Null\0\"not stopped\"\0000\0-1\0";
  WrenVM* vm = g_vms[id];
  Debug* d = &g_debug[id];
  wrenEnsureSlots(vm, 3);
  for (int slot = 0; slot < 3; slot++) wrenSetSlotNull(vm, slot);
  nested_begin(id);
  int result = (int)wrenEvaluateInFrame(vm, frame, source, isExpression != 0, 0);
  nested_end(id);

  int handle = -1;
  if (result == 0 && d->resultCount < (int)(sizeof(d->results) / sizeof(d->results[0])) &&
      child_count(vm, 0) > 0) {
    handle = d->resultCount;
    d->results[d->resultCount++] = wrenGetSlotHandle(vm, 0);
  }
  // describe() writes "name\0type\0value\0children\0"; the name is the result.
  char code[4];
  snprintf(code, sizeof(code), "%d", result);
  const char* text = describe(vm, code);
  size_t length = 0;
  for (int field = 0; field < 4; field++) length += strlen(text + length) + 1;
  memcpy(out, text, length);
  snprintf(out + length, sizeof(out) - length, "%d", handle);
  return out;
}

// Drops the evaluation results the debugger could expand. Called on resume.
EMSCRIPTEN_KEEPALIVE
void wren_debug_release_results(int id) {
  if (debug_vm(id)) debug_release_results(id);
}

#define CHILDREN_MAX 200
#define CHILD_SHOWN 240
static char g_children[CHILDREN_MAX * (CHILD_SHOWN + 160)];

// Puts the value a debugger names into slot 0: a root, then child indexes.
// Roots: kind 0 = frame [a]'s variable [b]; 1 = the caller's top-level
// variable [b]; 2 = evaluation result [b].
static bool resolve(WrenVM* vm, Debug* d, int kind, int a, int b, const char* path) {
  wrenEnsureSlots(vm, 4);
  for (int slot = 0; slot < 4; slot++) wrenSetSlotNull(vm, slot);
  if (kind == 0) {
    if (wrenGetFrameVariable(vm, a, b, 0) == NULL) return false;
  } else if (kind == 1) {
    if (wrenGetModuleVariableAt(vm, "main", d->globalsFrom + b, 0) == NULL) return false;
  } else if (kind == 2) {
    if (b < 0 || b >= d->resultCount) return false;
    wrenSetSlotHandle(vm, 0, d->results[b]);
  } else {
    return false;
  }
  // The path is child indexes separated by commas ("" = the root itself).
  for (const char* at = path; *at != '\0';) {
    char* end;
    long index = strtol(at, &end, 10);
    if (end == at || index < 0 || index >= child_count(vm, 0)) return false;
    at = *end == ',' ? end + 1 : end;
    switch (wrenGetSlotType(vm, 0)) {
      case WREN_TYPE_LIST: wrenGetListElement(vm, 0, (int)index, 0); break;
      case WREN_TYPE_MAP: wrenGetMapEntry(vm, 0, (int)index, 1, 0); break;
      default: wrenGetInstanceField(vm, 0, (int)index, 0); break;
    }
  }
  return true;
}

static int g_children_count;

// Lists the children of a value (see resolve): list items, map entries or
// instance fields, "name\0type\0value\0children\0" each, at most
// CHILDREN_MAX. wren_debug_children_count says how many were written.
EMSCRIPTEN_KEEPALIVE
const char* wren_debug_children(int id, int kind, int a, int b, const char* path) {
  g_children_count = 0;
  g_children[0] = '\0';
  if (!debug_vm(id)) return g_children;
  WrenVM* vm = g_vms[id];
  if (!resolve(vm, &g_debug[id], kind, a, b, path)) return g_children;

  int count = child_count(vm, 0);
  WrenType type = wrenGetSlotType(vm, 0);
  Out o = {g_children, g_children + sizeof(g_children) - 1};
  for (int i = 0; i < count && i < CHILDREN_MAX; i++) {
    char name[160];
    if (type == WREN_TYPE_LIST) {
      wrenGetListElement(vm, 0, i, 2);
      snprintf(name, sizeof(name), "[%d]", i);
    } else if (type == WREN_TYPE_MAP) {
      wrenGetMapEntry(vm, 0, i, 1, 2);
      Out key = {name, name + sizeof(name) - 1};
      out_value(&key, vm, 1, 1);
      *key.at = '\0';
    } else {
      const char* field = wrenGetInstanceField(vm, 0, i, 2);
      snprintf(name, sizeof(name), "%s", field ? field : "?");
    }
    char value[CHILD_SHOWN + 1];
    Out v = {value, value + CHILD_SHOWN};
    out_value(&v, vm, 2, 0);
    *v.at = '\0';
    const char* className = wrenGetSlotClassName(vm, 2);
    size_t nameLength;
    char typeName[128];
    if (is_class_name(className, &nameLength)) snprintf(typeName, sizeof(typeName), "Class");
    else snprintf(typeName, sizeof(typeName), "%s", className);
    char children[16];
    snprintf(children, sizeof(children), "%d", child_count(vm, 2));
    const char* fields[4] = {name, typeName, value, children};
    for (int f = 0; f < 4; f++) {
      if (o.at + strlen(fields[f]) + 1 >= o.end) return g_children;
      out_str(&o, fields[f]);
      *o.at++ = '\0';
    }
    g_children_count++;
  }
  return g_children;
}

EMSCRIPTEN_KEEPALIVE
int wren_debug_children_count(void) {
  return g_children_count;
}
