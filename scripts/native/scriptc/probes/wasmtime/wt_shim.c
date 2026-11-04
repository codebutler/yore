// Fixed-signature C shim over Wasmtime's C API for a scriptc program.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wasmtime.h>

typedef int32_t (*import_cb)(int32_t index, int32_t arg, void *ctx);

typedef struct {
  wasmtime_store_t *store;
  wasmtime_instance_t instance;
  wasmtime_memory_t memory;
  int has_memory;
} wt_inst;

static wasm_engine_t *engine;
static wt_inst instances[16];
static _Atomic int32_t instance_count;
static wasmtime_sharedmemory_t *shared_memory;
#include <pthread.h>
static pthread_mutex_t engine_lock = PTHREAD_MUTEX_INITIALIZER;
static char last_error[1024];
// The callback for imports is call-scoped: installed by wt_call for its duration.
static __thread import_cb current_cb;
static __thread void *current_ctx;

static void set_error(const char *what, wasmtime_error_t *err, wasm_trap_t *trap) {
  wasm_name_t msg = {0};
  if (err) wasmtime_error_message(err, &msg);
  else if (trap) wasm_trap_message(trap, &msg);
  snprintf(last_error, sizeof last_error, "%s: %.*s", what, (int)msg.size, msg.data ? msg.data : "");
  if (msg.data) wasm_byte_vec_delete(&msg);
  if (err) wasmtime_error_delete(err);
  if (trap) wasm_trap_delete(trap);
}

int32_t wt_error_len(void) { return (int32_t)strlen(last_error); }
void wt_error_copy(uint8_t *out, size_t len) { memcpy(out, last_error, len < sizeof last_error ? len : sizeof last_error); }

static wasm_trap_t *host_import(void *env, wasmtime_caller_t *caller, const wasmtime_val_t *args, size_t nargs,
                                wasmtime_val_t *results, size_t nresults) {
  (void)caller; (void)nargs; (void)nresults;
  int32_t value = current_cb((int32_t)(intptr_t)env, args[0].of.i32, current_ctx);
  results[0].kind = WASMTIME_I32;
  results[0].of.i32 = value;
  return NULL;
}

int32_t wt_load_wat(const uint8_t *wat, size_t wat_len) {
  pthread_mutex_lock(&engine_lock);
  if (!engine) {
    wasm_config_t *config = wasm_config_new();
    wasmtime_config_wasm_threads_set(config, true);
    wasmtime_config_shared_memory_set(config, true);
    wasmtime_config_wasm_simd_set(config, true);
    engine = wasm_engine_new_with_config(config);
  }
  pthread_mutex_unlock(&engine_lock);
  wasm_byte_vec_t bytes;
  wasmtime_error_t *err = wasmtime_wat2wasm((const char *)wat, wat_len, &bytes);
  if (err) { set_error("wat2wasm", err, NULL); return -1; }
  wasmtime_module_t *module = NULL;
  err = wasmtime_module_new(engine, (const uint8_t *)bytes.data, bytes.size, &module);
  wasm_byte_vec_delete(&bytes);
  if (err) { set_error("compile", err, NULL); return -1; }
  int32_t slot = instance_count++;
  wt_inst *inst = &instances[slot];
  inst->store = wasmtime_store_new(engine, NULL, NULL);
  wasmtime_context_t *context = wasmtime_store_context(inst->store);
  wasmtime_linker_t *linker = wasmtime_linker_new(engine);
  // Every function import is (i32) -> i32, routed to the call-scoped callback by its index.
  wasm_importtype_vec_t imports;
  wasmtime_module_imports(module, &imports);
  for (size_t i = 0; i < imports.size; i++) {
    const wasm_name_t *mod = wasm_importtype_module(imports.data[i]);
    const wasm_name_t *name = wasm_importtype_name(imports.data[i]);
    const wasm_externtype_t *type = wasm_importtype_type(imports.data[i]);
    const wasm_memorytype_t *mt = wasm_externtype_as_memorytype_const(type);
    if (mt) {
      // A shared memory import: one wasmtime_sharedmemory_t for the whole process.
      pthread_mutex_lock(&engine_lock);
      if (!shared_memory) {
        err = wasmtime_sharedmemory_new(engine, mt, &shared_memory);
        if (err) { pthread_mutex_unlock(&engine_lock); set_error("shared memory", err, NULL); return -1; }
      }
      pthread_mutex_unlock(&engine_lock);
      wasmtime_extern_t ext;
      ext.kind = WASMTIME_EXTERN_SHAREDMEMORY;
      ext.of.sharedmemory = wasmtime_sharedmemory_clone(shared_memory);
      err = wasmtime_linker_define(linker, wasmtime_store_context(inst->store), mod->data, mod->size, name->data, name->size, &ext);
      if (err) { set_error("define memory", err, NULL); return -1; }
      continue;
    }
    const wasm_functype_t *ft = wasm_externtype_as_functype_const(type);
    if (!ft) continue;
    err = wasmtime_linker_define_func(linker, mod->data, mod->size, name->data, name->size, ft, host_import,
                                      (void *)(intptr_t)i, NULL);
    if (err) { set_error("define", err, NULL); return -1; }
  }
  wasm_importtype_vec_delete(&imports);
  wasm_trap_t *trap = NULL;
  err = wasmtime_linker_instantiate(linker, context, module, &inst->instance, &trap);
  wasmtime_linker_delete(linker);
  wasmtime_module_delete(module);
  if (err || trap) { set_error("instantiate", err, trap); return -1; }
  wasmtime_extern_t item;
  inst->has_memory = wasmtime_instance_export_get(context, &inst->instance, "memory", 6, &item) &&
                     item.kind == WASMTIME_EXTERN_MEMORY;
  if (inst->has_memory) inst->memory = item.of.memory;
  return slot;
}

int32_t wt_call(int32_t handle, const uint8_t *name, size_t name_len, int32_t arg, import_cb cb, void *ctx) {
  wt_inst *inst = &instances[handle];
  wasmtime_context_t *context = wasmtime_store_context(inst->store);
  wasmtime_extern_t item;
  if (!wasmtime_instance_export_get(context, &inst->instance, (const char *)name, name_len, &item) ||
      item.kind != WASMTIME_EXTERN_FUNC) {
    snprintf(last_error, sizeof last_error, "no export %.*s", (int)name_len, name);
    return INT32_MIN;
  }
  import_cb saved_cb = current_cb;
  void *saved_ctx = current_ctx;
  current_cb = cb;
  current_ctx = ctx;
  wasmtime_val_t args[1] = {{.kind = WASMTIME_I32, .of.i32 = arg}};
  wasmtime_val_t results[1];
  wasm_trap_t *trap = NULL;
  wasmtime_error_t *err = wasmtime_func_call(context, &item.of.func, args, 1, results, 1, &trap);
  current_cb = saved_cb;
  current_ctx = saved_ctx;
  if (err || trap) { set_error("call", err, trap); return INT32_MIN; }
  return results[0].of.i32;
}

void *wt_memory_data(int32_t handle) {
  wt_inst *inst = &instances[handle];
  return wasmtime_memory_data(wasmtime_store_context(inst->store), &inst->memory);
}
uint64_t wt_memory_size(int32_t handle) {
  wt_inst *inst = &instances[handle];
  return (uint64_t)wasmtime_memory_data_size(wasmtime_store_context(inst->store), &inst->memory);
}

void *wt_shared_data(void) { return shared_memory ? wasmtime_sharedmemory_data(shared_memory) : NULL; }
