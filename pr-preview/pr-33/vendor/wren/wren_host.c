// Embedder shim that bridges the Wren VM's foreign-function interface to a
// JS host object (`globalThis.__wrenHost`, installed by js/wren/index.js).
//
// Compiled to WebAssembly by build.sh alongside the upstream Wren VM
// sources. The only export the app calls is `wren_run(const char* source)`;
// everything else is internal plumbing.
//
// Async note: `answer` and `wait` block the running Wren fiber until a JS
// promise resolves. That works because the whole module is built with
// Emscripten ASYNCIFY — EM_ASYNC_JS unwinds the C stack at the `await`,
// returns control to the browser event loop, then rewinds and resumes the
// fiber when the promise settles. The host serialises runs so only one
// suspended stack is ever live.

#include <emscripten.h>
#include <string.h>
#include "wren.h"

// ── Synchronous bridges (fire-and-forget / value-returning) ───────────────
EM_JS(void, host_goto,      (int index),              { globalThis.__wrenHost.goTo(index); });
EM_JS(int,  host_count,     (void),                   { return globalThis.__wrenHost.count(); });
EM_JS(int,  host_index,     (void),                   { return globalThis.__wrenHost.index(); });
EM_JS(void, host_beep,      (void),                   { globalThis.__wrenHost.beep(); });
EM_JS(void, host_open_url,  (const char* url),        { globalThis.__wrenHost.openUrl(UTF8ToString(url)); });
EM_JS(void, host_open_file, (const char* path),       { globalThis.__wrenHost.openFile(UTF8ToString(path)); });
EM_JS(void, host_write,     (const char* text),       { globalThis.__wrenHost.write(UTF8ToString(text)); });
EM_JS(void, host_error,     (int type, const char* module, int line, const char* message), {
  globalThis.__wrenHost.error(type, UTF8ToString(module), line, UTF8ToString(message));
});

// ── Asynchronous bridges (suspend the fiber until the promise resolves) ───
EM_ASYNC_JS(void, host_answer, (const char* message), { await globalThis.__wrenHost.answer(UTF8ToString(message)); });
EM_ASYNC_JS(void, host_wait,   (double seconds),      { await globalThis.__wrenHost.wait(seconds); });

// ── Foreign methods bound onto the "slide" module's `Slide` class ─────────
static void fn_goto(WrenVM* vm)     { host_goto((int)wrenGetSlotDouble(vm, 1)); }
static void fn_count(WrenVM* vm)    { wrenSetSlotDouble(vm, 0, (double)host_count()); }
static void fn_index(WrenVM* vm)    { wrenSetSlotDouble(vm, 0, (double)host_index()); }
static void fn_answer(WrenVM* vm)   { host_answer(wrenGetSlotString(vm, 1)); }
static void fn_beep(WrenVM* vm)     { (void)vm; host_beep(); }
static void fn_wait(WrenVM* vm)     { host_wait(wrenGetSlotDouble(vm, 1)); }
static void fn_open_url(WrenVM* vm) { host_open_url(wrenGetSlotString(vm, 1)); }
static void fn_open_file(WrenVM* vm){ host_open_file(wrenGetSlotString(vm, 1)); }

static WrenForeignMethodFn bindMethod(WrenVM* vm, const char* module,
    const char* className, bool isStatic, const char* signature) {
  (void)vm;
  if (strcmp(module, "slide") != 0 || strcmp(className, "Slide") != 0 || !isStatic) return NULL;
  if (strcmp(signature, "goTo(_)")     == 0) return fn_goto;
  if (strcmp(signature, "count")       == 0) return fn_count;
  if (strcmp(signature, "index")       == 0) return fn_index;
  if (strcmp(signature, "answer(_)")   == 0) return fn_answer;
  if (strcmp(signature, "beep()")      == 0) return fn_beep;
  if (strcmp(signature, "wait(_)")     == 0) return fn_wait;
  if (strcmp(signature, "openUrl(_)")  == 0) return fn_open_url;
  if (strcmp(signature, "openFile(_)") == 0) return fn_open_file;
  return NULL;
}

// The "slide" standard module. Foreign primitives are bound above; the rest
// are pure-Wren conveniences so button scripts read like HyperCard verbs
// (Slide.next, Slide.go(3), …). `go`/`current` are 1-based for authors;
// `goTo`/`index` are 0-based to match the host's card array.
static const char* slideModuleSource =
  "class Slide {\n"
  "  foreign static goTo(n)\n"
  "  foreign static count\n"
  "  foreign static index\n"
  "  foreign static answer(message)\n"
  "  foreign static beep()\n"
  "  foreign static wait(seconds)\n"
  "  foreign static openUrl(url)\n"
  "  foreign static openFile(path)\n"
  "\n"
  "  static current { index + 1 }\n"
  "  static go(n) { goTo(n - 1) }\n"
  "  static next() { goTo(index + 1) }\n"
  "  static previous() { goTo(index - 1) }\n"
  "  static prev() { previous() }\n"
  "  static first() { goTo(0) }\n"
  "  static last() { goTo(count - 1) }\n"
  "}\n";

static WrenLoadModuleResult loadModule(WrenVM* vm, const char* name) {
  (void)vm;
  WrenLoadModuleResult result = {0};
  if (strcmp(name, "slide") == 0) result.source = slideModuleSource;
  return result;  // source is a static literal; no onComplete free needed
}

static void writeFn(WrenVM* vm, const char* text) { (void)vm; host_write(text); }

static void errorFn(WrenVM* vm, WrenErrorType type, const char* module,
    int line, const char* message) {
  (void)vm;
  host_error((int)type, module ? module : "", line, message ? message : "");
}

// Compile and run [source] as the module "main" in a throwaway VM. Returns a
// WrenInterpretResult (0 = success, 1 = compile error, 2 = runtime error).
EMSCRIPTEN_KEEPALIVE
int wren_run(const char* source) {
  WrenConfiguration config;
  wrenInitConfiguration(&config);
  config.writeFn = writeFn;
  config.errorFn = errorFn;
  config.bindForeignMethodFn = bindMethod;
  config.loadModuleFn = loadModule;

  WrenVM* vm = wrenNewVM(&config);
  WrenInterpretResult result = wrenInterpret(vm, "main", source);
  wrenFreeVM(vm);
  return (int)result;
}
