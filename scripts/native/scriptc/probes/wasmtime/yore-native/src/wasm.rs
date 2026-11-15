//! The WebAssembly JavaScript API's engine, over Wasmtime, behind a C ABI.
//!
//! Object model:
//! - Modules and shared memories are process-wide (ids in global tables), so a
//!   module or shared memory posted to another thread names the same object.
//! - Everything bound to a store (instances, functions, memories, tables,
//!   globals) lives in the calling thread's store; their ids are per thread, as
//!   in a browser, where only modules and shared memories cross threads.
//! - Values cross through a per-thread scratch buffer of 8-byte slots the
//!   caller views directly: i32/f32 in the low bits, i64 and f64 whole,
//!   references as ids (-1 for null). No per-call lookup, lock or allocation.
//! - Imports call one retained per-thread host handler with the host function
//!   id. A handler that fails returns nonzero; the wasm call then traps, and the
//!   caller rethrows its own pending error.
//! - A host function may call back into wasm: nested calls run on the store of
//!   the import that is running (`Caller`), tracked per thread.

use std::cell::{Cell, RefCell, UnsafeCell};
use std::ffi::c_void;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::Duration;
use wasmtime::{
    AsContextMut, Caller, Config, Engine, Extern, ExternType, Func, FuncType, Global, GlobalType,
    Instance, Memory, MemoryType, Module, Mutability, Ref, RefType, SharedMemory, Store,
    StoreContextMut, Table, TableType, Tag, TagType, Val, ValRaw, ValType, WaitResult,
};

// ── value encoding ──────────────────────────────────────────────────────────
pub const T_I32: u8 = 0;
pub const T_I64: u8 = 1;
pub const T_F32: u8 = 2;
pub const T_F64: u8 = 3;
pub const T_V128: u8 = 4;
pub const T_FUNCREF: u8 = 5;
pub const T_EXTERNREF: u8 = 6;

fn code_of(t: &ValType) -> u8 {
    match t {
        ValType::I32 => T_I32,
        ValType::I64 => T_I64,
        ValType::F32 => T_F32,
        ValType::F64 => T_F64,
        ValType::V128 => T_V128,
        ValType::Ref(r) if r.heap_type().is_func() => T_FUNCREF,
        ValType::Ref(_) => T_EXTERNREF,
    }
}

fn type_of(code: u8) -> ValType {
    match code {
        T_I32 => ValType::I32,
        T_I64 => ValType::I64,
        T_F32 => ValType::F32,
        T_F64 => ValType::F64,
        T_V128 => ValType::V128,
        T_FUNCREF => ValType::FUNCREF,
        _ => ValType::EXTERNREF,
    }
}

/// Slots in each thread's scratch buffer: enough for the import and export
/// tables of a large module (a kernel exports hundreds of symbols).
pub const SCRATCH_SLOTS: usize = 65536;

// ── process-wide state ──────────────────────────────────────────────────────
static ENGINE: OnceLock<Engine> = OnceLock::new();
static MODULES: RwLock<Vec<Arc<Module>>> = RwLock::new(Vec::new());
static SHARED: RwLock<Vec<SharedMemory>> = RwLock::new(Vec::new());
thread_local! {
    // Per thread: the error text (and describe/signature JSON) a call leaves
    // for its caller. A process-wide slot let one thread's trap message
    // overwrite another thread's describe result before it was read.
    static LAST_ERROR: RefCell<String> = const { RefCell::new(String::new()) };
}

fn engine() -> &'static Engine {
    ENGINE.get_or_init(|| {
        let mut config = Config::new();
        config
            .wasm_threads(true)
            .shared_memory(true)
            .wasm_simd(true)
            .wasm_bulk_memory(true)
            .wasm_multi_value(true)
            .wasm_exceptions(true);
        // YW_PERFMAP=1 writes /tmp/perf-<pid>.map so a native profiler's
        // JIT addresses can be resolved to wasm function names.
        if std::env::var_os("YW_PERFMAP").is_some() {
            config.profiler(wasmtime::ProfilingStrategy::PerfMap);
        }
        // Compiled code is cached on disk, keyed by the module bytes and
        // the engine's settings, so a second launch skips compilation.
        // YW_CACHE_DIR picks the directory; YW_CACHE=0 turns it off.
        if std::env::var("YW_CACHE").as_deref() != Ok("0") {
            if let Some(dir) = cache_directory() {
                let mut cache_config = wasmtime::CacheConfig::new();
                cache_config.with_directory(dir);
                match wasmtime::Cache::new(cache_config) {
                    Ok(cache) => {
                        config.cache(Some(cache));
                    }
                    // Not the error slot: no call is failing, and a caller
                    // reading it later would see a stale message.
                    Err(error) => eprintln!("wasm code cache disabled: {error}"),
                }
            }
        }
        Engine::new(&config).expect("wasmtime engine")
    })
}

fn cache_directory() -> Option<std::path::PathBuf> {
    if let Some(dir) = std::env::var_os("YW_CACHE_DIR") {
        return Some(dir.into());
    }
    let home = std::env::var_os("HOME")?;
    let mut dir = std::path::PathBuf::from(home);
    if cfg!(target_os = "macos") {
        dir.push("Library/Caches");
    } else {
        dir.push(".cache");
    }
    dir.push("yore-wasm");
    Some(dir)
}

fn set_error(message: impl std::fmt::Display) {
    let text = message.to_string();
    LAST_ERROR.with(|e| *e.borrow_mut() = text);
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_error_len() -> i32 {
    LAST_ERROR.with(|e| e.borrow().len() as i32)
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_error_copy(out: *mut u8, len: usize) {
    LAST_ERROR.with(|e| {
        let error = e.borrow();
        let n = len.min(error.len());
        unsafe { std::ptr::copy_nonoverlapping(error.as_ptr(), out, n) };
    });
}

// ── per-thread state ────────────────────────────────────────────────────────
type HostHandler = extern "C" fn(host_id: i32, ctx: *mut c_void) -> i32;

#[derive(Clone)]
struct FuncEntry {
    func: Func,
    params: Vec<u8>,
    results: Vec<u8>,
    /// Every parameter and result is a number, so a call can pass the scratch
    /// slots as raw values (`Func::call_unchecked`): no `Val` vectors, and no
    /// second type check of arguments the caller already wrote by type.
    numeric: bool,
}

fn all_numeric(codes: &[u8]) -> bool {
    codes.iter().all(|c| matches!(*c, T_I32 | T_I64 | T_F32 | T_F64))
}

struct ThreadState {
    store: Store<()>,
    funcs: Vec<FuncEntry>,
    memories: Vec<Memory>,
    tables: Vec<Table>,
    globals: Vec<(Global, u8)>,
    tags: Vec<Tag>,
    instances: Vec<Instance>,
    func_ids: std::collections::HashMap<usize, i64>,
    scratch: Box<[u64]>,
    handler: Option<(HostHandler, *mut c_void)>,
}

thread_local! {
    static STATE: UnsafeCell<Option<ThreadState>> = const { UnsafeCell::new(None) };
    // The store of the import currently running on this thread, if any.
    static CURRENT_CALLER: Cell<*mut c_void> = const { Cell::new(std::ptr::null_mut()) };
}

/// The thread's state. Callers never hold the reference across a call that
/// can re-enter (a wasm call), and nested calls go through `CURRENT_CALLER`.
fn state() -> &'static mut ThreadState {
    STATE.with(|s| unsafe {
        let slot = &mut *s.get();
        if slot.is_none() {
            *slot = Some(ThreadState {
                store: Store::new(engine(), ()),
                funcs: Vec::new(),
                memories: Vec::new(),
                tables: Vec::new(),
                globals: Vec::new(),
                tags: Vec::new(),
                instances: Vec::new(),
                func_ids: std::collections::HashMap::new(),
                scratch: vec![0u64; SCRATCH_SLOTS].into_boxed_slice(),
                handler: None,
            });
        }
        &mut *(slot.as_mut().unwrap() as *mut ThreadState)
    })
}

/// Runs `f` on the active store: the running import's caller, or the thread's store.
fn with_store<R>(f: impl FnOnce(StoreContextMut<'_, ()>) -> R) -> R {
    let caller = CURRENT_CALLER.with(|c| c.get());
    if caller.is_null() {
        f(state().store.as_context_mut())
    } else {
        let caller = unsafe { &mut *(caller as *mut Caller<'_, ()>) };
        f(caller.as_context_mut())
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_scratch() -> *mut u64 {
    state().scratch.as_mut_ptr()
}

/// Registers the thread's handler for every host function (format 4, retained).
#[unsafe(no_mangle)]
pub extern "C" fn yw_set_host_handler(handler: HostHandler, ctx: *mut c_void) {
    state().handler = Some((handler, ctx));
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_clear_host_handler(_handler: HostHandler, _ctx: *mut c_void) {
    state().handler = None;
}

// ── values ⇄ scratch ────────────────────────────────────────────────────────
fn read_val(code: u8, raw: u64, ctx: &mut StoreContextMut<'_, ()>) -> Val {
    match code {
        T_I32 => Val::I32(raw as u32 as i32),
        T_I64 => Val::I64(raw as i64),
        T_F32 => Val::F32(raw as u32),
        T_F64 => Val::F64(raw),
        T_FUNCREF => {
            let id = raw as i64;
            if id < 0 {
                Val::FuncRef(None)
            } else {
                let _ = ctx;
                Val::FuncRef(state().funcs.get(id as usize).map(|e| e.func))
            }
        }
        _ => Val::ExternRef(None),
    }
}

fn func_id(func: Func, ctx: &mut StoreContextMut<'_, ()>) -> i64 {
    // A function this thread has already seen keeps its id: its raw pointer
    // identifies it within the store.
    let key = func.to_raw(&mut *ctx) as usize;
    let st = state();
    if let Some(id) = st.func_ids.get(&key) {
        return *id;
    }
    let ty = func.ty(&*ctx);
    let params: Vec<u8> = ty.params().map(|t| code_of(&t)).collect();
    let results: Vec<u8> = ty.results().map(|t| code_of(&t)).collect();
    let numeric = all_numeric(&params) && all_numeric(&results);
    st.funcs.push(FuncEntry { func, params, results, numeric });
    let id = (st.funcs.len() - 1) as i64;
    st.func_ids.insert(key, id);
    id
}

fn write_val(val: &Val, ctx: &mut StoreContextMut<'_, ()>) -> u64 {
    match val {
        Val::I32(v) => *v as u32 as u64,
        Val::I64(v) => *v as u64,
        Val::F32(v) => *v as u64,
        Val::F64(v) => *v,
        Val::FuncRef(Some(f)) => func_id(*f, ctx) as u64,
        Val::FuncRef(None) => -1i64 as u64,
        _ => -1i64 as u64,
    }
}

// ── modules ─────────────────────────────────────────────────────────────────
/// Compiles wasm bytes (or text); returns a process-wide module id or -1.
#[unsafe(no_mangle)]
pub extern "C" fn yw_module_compile(bytes: *const u8, len: usize) -> i32 {
    let bytes = unsafe { std::slice::from_raw_parts(bytes, len) };
    match Module::new(engine(), bytes) {
        Ok(module) => {
            let mut modules = MODULES.write().unwrap();
            modules.push(Arc::new(module));
            (modules.len() - 1) as i32
        }
        Err(e) => {
            set_error(format!("{e:#}"));
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_validate(bytes: *const u8, len: usize) -> i32 {
    let bytes = unsafe { std::slice::from_raw_parts(bytes, len) };
    Module::validate(engine(), bytes).is_ok() as i32
}

fn module(id: i32) -> Option<Arc<Module>> {
    MODULES.read().unwrap().get(id as usize).cloned()
}

fn describe_type(ty: &ExternType) -> String {
    match ty {
        ExternType::Func(f) => format!(
            "{{\"kind\":\"function\",\"params\":[{}],\"results\":[{}]}}",
            f.params().map(|t| code_of(&t).to_string()).collect::<Vec<_>>().join(","),
            f.results().map(|t| code_of(&t).to_string()).collect::<Vec<_>>().join(",")
        ),
        ExternType::Memory(m) => format!(
            "{{\"kind\":\"memory\",\"minimum\":{},\"maximum\":{},\"shared\":{}}}",
            m.minimum(),
            m.maximum().map(|v| v.to_string()).unwrap_or("null".into()),
            m.is_shared()
        ),
        ExternType::Table(t) => format!(
            "{{\"kind\":\"table\",\"element\":{},\"minimum\":{},\"maximum\":{}}}",
            if t.element().heap_type().is_func() { T_FUNCREF } else { T_EXTERNREF },
            t.minimum(),
            t.maximum().map(|v| v.to_string()).unwrap_or("null".into())
        ),
        ExternType::Global(g) => format!(
            "{{\"kind\":\"global\",\"value\":{},\"mutable\":{}}}",
            code_of(g.content()),
            g.mutability() == Mutability::Var
        ),
        ExternType::Tag(t) => format!(
            "{{\"kind\":\"tag\",\"params\":[{}]}}",
            t.ty().params().map(|v| code_of(&v).to_string()).collect::<Vec<_>>().join(",")
        ),
    }
}

fn json_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The module's imports and exports as JSON, left in the error slot (read with
/// yw_error_len/copy). Returns 0, or -1 for an unknown module.
#[unsafe(no_mangle)]
pub extern "C" fn yw_module_describe(id: i32) -> i32 {
    let Some(m) = module(id) else { return -1 };
    let imports: Vec<String> = m
        .imports()
        .map(|i| {
            format!(
                "{{\"module\":{},\"name\":{},\"type\":{}}}",
                json_string(i.module()),
                json_string(i.name()),
                describe_type(&i.ty())
            )
        })
        .collect();
    let exports: Vec<String> = m
        .exports()
        .map(|e| format!("{{\"name\":{},\"type\":{}}}", json_string(e.name()), describe_type(&e.ty())))
        .collect();
    set_error(format!("{{\"imports\":[{}],\"exports\":[{}]}}", imports.join(","), exports.join(",")));
    0
}

// ── host functions ──────────────────────────────────────────────────────────
/// Makes a host function of the given type that calls the thread's handler with
/// `host_id`. Types come from the scratch buffer: params then results, one
/// code per slot. Returns a per-thread function id.
#[unsafe(no_mangle)]
pub extern "C" fn yw_func_new_host(host_id: i32, nparams: i32, nresults: i32) -> i32 {
    let st = state();
    let codes: Vec<u8> = st.scratch[..(nparams + nresults) as usize].iter().map(|v| *v as u8).collect();
    let params: Vec<u8> = codes[..nparams as usize].to_vec();
    let results: Vec<u8> = codes[nparams as usize..].to_vec();
    let ty = FuncType::new(engine(), params.iter().map(|c| type_of(*c)), results.iter().map(|c| type_of(*c)));
    let (pc, rc) = (params.clone(), results.clone());
    let func = with_store(|mut ctx| {
        Func::new(&mut ctx, ty, move |mut caller: Caller<'_, ()>, args, out| {
            // Arguments into scratch, run the handler, results out of scratch.
            {
                let mut ctx = caller.as_context_mut();
                for (i, a) in args.iter().enumerate() {
                    let raw = write_val(a, &mut ctx);
                    state().scratch[i] = raw;
                }
            }
            let Some((handler, hctx)) = state().handler else {
                return Err(wasmtime::Error::msg("no host handler on this thread"));
            };
            let previous = CURRENT_CALLER.with(|c| c.replace(&mut caller as *mut Caller<'_, ()> as *mut c_void));
            let status = handler(host_id, hctx);
            CURRENT_CALLER.with(|c| c.set(previous));
            // 1 = completed. 2 = the JS threw (its error is pending on the
            // JS side). Anything else is a call that never finished, such
            // as a worker terminated while the host function ran.
            match status {
                1 => {}
                2 => return Err(wasmtime::Error::msg("host function threw")),
                _ => return Err(wasmtime::Error::msg("host function did not complete")),
            }
            let mut ctx = caller.as_context_mut();
            for (i, code) in rc.iter().enumerate() {
                let raw = state().scratch[i];
                out[i] = read_val(*code, raw, &mut ctx);
            }
            let _ = &pc;
            Ok(())
        })
    });
    let key = with_store(|mut ctx| func.to_raw(&mut ctx) as usize);
    let numeric = all_numeric(&params) && all_numeric(&results);
    st.funcs.push(FuncEntry { func, params, results, numeric });
    let id = (st.funcs.len() - 1) as i32;
    st.func_ids.insert(key, id as i64);
    id
}

/// Calls function `id` with its arguments in scratch; results replace them.
/// Returns 0, or 1 after a trap (message in the error slot).
#[unsafe(no_mangle)]
pub extern "C" fn yw_func_call(id: i32) -> i32 {
    let Some(entry) = state().funcs.get(id as usize) else {
        set_error(format!("unknown function {id}"));
        return 1;
    };
    if entry.numeric {
        let (func, np, nr) = (entry.func, entry.params.len(), entry.results.len());
        return call_numeric(func, np, nr);
    }
    let entry = entry.clone();
    with_store(|mut ctx| {
        let args: Vec<Val> = entry
            .params
            .iter()
            .enumerate()
            .map(|(i, c)| read_val(*c, state().scratch[i], &mut ctx))
            .collect();
        let mut results = vec![Val::I32(0); entry.results.len()];
        match entry.func.call(&mut ctx, &args, &mut results) {
            Ok(()) => {
                for (i, r) in results.iter().enumerate() {
                    let raw = write_val(r, &mut ctx);
                    state().scratch[i] = raw;
                }
                0
            }
            Err(e) => {
                set_error(format!("{e:#}"));
                1
            }
        }
    })
}

/// `yw_func_call` for a signature of numbers only. A scratch slot holds an
/// i32 or f32 zero-extended and an i64 or f64 as its bits, which is the
/// little-endian `ValRaw` of each, so the slots are copied into raw values,
/// called without re-checking their types (the entry's own types wrote them),
/// and copied back.
fn call_numeric(func: Func, nparams: usize, nresults: usize) -> i32 {
    // A nested call (a host function calling an export) gets its own buffer:
    // the outer one is read by Wasmtime on entry and written again on return.
    let mut raw: [ValRaw; 16] = [ValRaw::u64(0); 16];
    let mut heap: Vec<ValRaw>;
    let n = nparams.max(nresults);
    let buf: &mut [ValRaw] = if n <= raw.len() {
        &mut raw[..n]
    } else {
        heap = vec![ValRaw::u64(0); n];
        &mut heap[..]
    };
    {
        let scratch = &state().scratch;
        for i in 0..nparams {
            buf[i] = ValRaw::u64(scratch[i]);
        }
    }
    let result = with_store(|ctx| unsafe { func.call_unchecked(ctx, buf as *mut [ValRaw]) });
    match result {
        Ok(()) => {
            let scratch = &mut state().scratch;
            for i in 0..nresults {
                scratch[i] = buf[i].get_u64();
            }
            0
        }
        Err(e) => {
            set_error(format!("{e:#}"));
            1
        }
    }
}

/// The function's signature into scratch (params then results); returns the
/// parameter count, with the result count in the high 16 bits.
#[unsafe(no_mangle)]
pub extern "C" fn yw_func_signature(id: i32) -> i32 {
    let st = state();
    let Some(e) = st.funcs.get(id as usize) else { return -1 };
    let (p, r) = (e.params.clone(), e.results.clone());
    for (i, c) in p.iter().chain(r.iter()).enumerate() {
        st.scratch[i] = *c as u64;
    }
    (p.len() as i32) | ((r.len() as i32) << 16)
}

// ── memories ────────────────────────────────────────────────────────────────
/// Memory ids: non-negative are this thread's memories, negative are shared
/// memories (-1 - index), which every thread can name.
#[unsafe(no_mangle)]
pub extern "C" fn yw_memory_new(initial: u32, maximum: i32, shared: i32) -> i32 {
    let max = if maximum < 0 { None } else { Some(maximum as u32) };
    if shared != 0 {
        let ty = MemoryType::shared(initial, max.unwrap_or(65536));
        match SharedMemory::new(engine(), ty) {
            Ok(m) => {
                let mut all = SHARED.write().unwrap();
                all.push(m);
                -(all.len() as i32)
            }
            Err(e) => {
                set_error(format!("{e:#}"));
                i32::MIN
            }
        }
    } else {
        match with_store(|mut ctx| Memory::new(&mut ctx, MemoryType::new(initial, max))) {
            Ok(m) => {
                let st = state();
                st.memories.push(m);
                (st.memories.len() - 1) as i32
            }
            Err(e) => {
                set_error(format!("{e:#}"));
                i32::MIN
            }
        }
    }
}

fn shared(id: i32) -> Option<SharedMemory> {
    SHARED.read().unwrap().get((-id - 1) as usize).cloned()
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_memory_data(id: i32) -> *mut u8 {
    if id < 0 {
        return shared(id).map(|m| m.data().as_ptr() as *mut u8).unwrap_or(std::ptr::null_mut());
    }
    let Some(m) = state().memories.get(id as usize).copied() else { return std::ptr::null_mut() };
    with_store(|ctx| m.data_ptr(&ctx))
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_memory_size(id: i32) -> u64 {
    if id < 0 {
        return shared(id).map(|m| m.data_size() as u64).unwrap_or(0);
    }
    let Some(m) = state().memories.get(id as usize).copied() else { return 0 };
    with_store(|ctx| m.data_size(&ctx) as u64)
}

/// Grows by `delta` pages; returns the previous page count or -1.
#[unsafe(no_mangle)]
pub extern "C" fn yw_memory_grow(id: i32, delta: u32) -> i64 {
    if id < 0 {
        return match shared(id).map(|m| m.grow(delta as u64)) {
            Some(Ok(previous)) => previous as i64,
            Some(Err(e)) => {
                set_error(format!("{e:#}"));
                -1
            }
            None => -1,
        };
    }
    let Some(m) = state().memories.get(id as usize).copied() else { return -1 };
    with_store(|mut ctx| match m.grow(&mut ctx, delta as u64) {
        Ok(previous) => previous as i64,
        Err(e) => {
            set_error(format!("{e:#}"));
            -1
        }
    })
}

/// Atomics.notify on a shared memory, through Wasmtime's own wait queue (so it
/// wakes waiters in wasm too). Returns the number woken.
#[unsafe(no_mangle)]
pub extern "C" fn yw_memory_notify(id: i32, address: u64, count: u32) -> i32 {
    match shared(id).map(|m| m.atomic_notify(address, count)) {
        Some(Ok(n)) => n as i32,
        _ => 0,
    }
}

/// Atomics.wait on a shared memory: 0 ok, 1 not-equal, 2 timed-out, -1 error.
/// `timeout_ns` < 0 waits forever.
#[unsafe(no_mangle)]
pub extern "C" fn yw_memory_wait32(id: i32, address: u64, expected: i32, timeout_ns: i64) -> i32 {
    let timeout = if timeout_ns < 0 { None } else { Some(Duration::from_nanos(timeout_ns as u64)) };
    match shared(id).map(|m| m.atomic_wait32(address, expected as u32, timeout)) {
        Some(Ok(WaitResult::Ok)) => 0,
        Some(Ok(WaitResult::Mismatch)) => 1,
        Some(Ok(WaitResult::TimedOut)) => 2,
        Some(Err(e)) => {
            set_error(format!("{e:#}"));
            -1
        }
        None => -1,
    }
}

// ── tables ──────────────────────────────────────────────────────────────────
#[unsafe(no_mangle)]
pub extern "C" fn yw_table_new(element: u8, initial: u32, maximum: i32) -> i32 {
    let max = if maximum < 0 { None } else { Some(maximum as u32) };
    let ref_type = if element == T_FUNCREF { RefType::FUNCREF } else { RefType::EXTERNREF };
    let init = if element == T_FUNCREF { Ref::Func(None) } else { Ref::Extern(None) };
    match with_store(|mut ctx| Table::new(&mut ctx, TableType::new(ref_type, initial, max), init)) {
        Ok(t) => {
            let st = state();
            st.tables.push(t);
            (st.tables.len() - 1) as i32
        }
        Err(e) => {
            set_error(format!("{e:#}"));
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_table_size(id: i32) -> u64 {
    let Some(t) = state().tables.get(id as usize).copied() else { return 0 };
    with_store(|ctx| t.size(&ctx))
}

/// The function id at `index`, -1 for null, -2 out of bounds.
#[unsafe(no_mangle)]
pub extern "C" fn yw_table_get(id: i32, index: u64) -> i64 {
    let Some(t) = state().tables.get(id as usize).copied() else { return -2 };
    with_store(|mut ctx| match t.get(&mut ctx, index) {
        Some(Ref::Func(Some(f))) => func_id(f, &mut ctx),
        Some(_) => -1,
        None => -2,
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_table_set(id: i32, index: u64, func: i64) -> i32 {
    let Some(t) = state().tables.get(id as usize).copied() else { return -1 };
    let value = if func < 0 { None } else { state().funcs.get(func as usize).map(|e| e.func) };
    with_store(|mut ctx| match t.set(&mut ctx, index, Ref::Func(value)) {
        Ok(()) => 0,
        Err(e) => {
            set_error(format!("{e:#}"));
            -1
        }
    })
}

/// Grows by `delta` (new slots get function `init`, -1 null); returns the old size or -1.
#[unsafe(no_mangle)]
pub extern "C" fn yw_table_grow(id: i32, delta: u64, init: i64) -> i64 {
    let Some(t) = state().tables.get(id as usize).copied() else { return -1 };
    let value = if init < 0 { None } else { state().funcs.get(init as usize).map(|e| e.func) };
    with_store(|mut ctx| match t.grow(&mut ctx, delta, Ref::Func(value)) {
        Ok(previous) => previous as i64,
        Err(e) => {
            set_error(format!("{e:#}"));
            -1
        }
    })
}

// ── globals ─────────────────────────────────────────────────────────────────
/// A global of type `code`, initialised from scratch slot 0.
#[unsafe(no_mangle)]
pub extern "C" fn yw_global_new(code: u8, mutable: i32) -> i32 {
    let mutability = if mutable != 0 { Mutability::Var } else { Mutability::Const };
    let result = with_store(|mut ctx| {
        let value = read_val(code, state().scratch[0], &mut ctx);
        Global::new(&mut ctx, GlobalType::new(type_of(code), mutability), value)
    });
    match result {
        Ok(g) => {
            let st = state();
            st.globals.push((g, code));
            (st.globals.len() - 1) as i32
        }
        Err(e) => {
            set_error(format!("{e:#}"));
            -1
        }
    }
}

/// The global's value into scratch slot 0; returns its type code.
#[unsafe(no_mangle)]
pub extern "C" fn yw_global_get(id: i32) -> i32 {
    let Some((g, code)) = state().globals.get(id as usize).copied() else { return -1 };
    with_store(|mut ctx| {
        let v = g.get(&mut ctx);
        state().scratch[0] = write_val(&v, &mut ctx);
    });
    code as i32
}

/// Sets the global from scratch slot 0.
#[unsafe(no_mangle)]
pub extern "C" fn yw_global_set(id: i32) -> i32 {
    let Some((g, code)) = state().globals.get(id as usize).copied() else { return -1 };
    with_store(|mut ctx| {
        let v = read_val(code, state().scratch[0], &mut ctx);
        match g.set(&mut ctx, v) {
            Ok(()) => 0,
            Err(e) => {
                set_error(format!("{e:#}"));
                -1
            }
        }
    })
}

// ── tags ────────────────────────────────────────────────────────────────────
/// A tag whose parameter types are in scratch (one code per slot).
#[unsafe(no_mangle)]
pub extern "C" fn yw_tag_new(nparams: i32) -> i32 {
    let codes: Vec<u8> = state().scratch[..nparams as usize].iter().map(|v| *v as u8).collect();
    let ty = TagType::new(FuncType::new(engine(), codes.iter().map(|c| type_of(*c)), []));
    match with_store(|mut ctx| Tag::new(&mut ctx, &ty)) {
        Ok(t) => {
            let st = state();
            st.tags.push(t);
            (st.tags.len() - 1) as i32
        }
        Err(e) => {
            set_error(format!("{e:#}"));
            -1
        }
    }
}

// ── instances ───────────────────────────────────────────────────────────────
pub const K_FUNC: u64 = 0;
pub const K_MEMORY: u64 = 1;
pub const K_TABLE: u64 = 2;
pub const K_GLOBAL: u64 = 3;
pub const K_TAG: u64 = 4;

/// Instantiates module `module_id`. Imports come from scratch as (kind, id)
/// pairs in the module's import order. On success the exports replace them, as
/// (kind, id) pairs in export order, and the instance id is returned; -1 on
/// failure (message in the error slot).
#[unsafe(no_mangle)]
pub extern "C" fn yw_instantiate(module_id: i32) -> i32 {
    let Some(m) = module(module_id) else {
        set_error(format!("unknown module {module_id}"));
        return -1;
    };
    let count = m.imports().len();
    let pairs: Vec<(u64, i64)> = (0..count)
        .map(|i| (state().scratch[2 * i], state().scratch[2 * i + 1] as i64))
        .collect();
    let mut externs: Vec<Extern> = Vec::with_capacity(count);
    for (kind, id) in pairs {
        let st = state();
        let ext = match kind {
            K_FUNC => st.funcs.get(id as usize).map(|e| Extern::Func(e.func)),
            K_MEMORY if id < 0 => shared(id as i32).map(Extern::SharedMemory),
            K_MEMORY => st.memories.get(id as usize).copied().map(Extern::Memory),
            K_TABLE => st.tables.get(id as usize).copied().map(Extern::Table),
            K_GLOBAL => st.globals.get(id as usize).map(|(g, _)| Extern::Global(*g)),
            K_TAG => st.tags.get(id as usize).copied().map(Extern::Tag),
            _ => None,
        };
        match ext {
            Some(e) => externs.push(e),
            None => {
                set_error(format!("import {} ({kind}, {id}) does not exist", externs.len()));
                return -1;
            }
        }
    }
    let instance = match with_store(|mut ctx| Instance::new(&mut ctx, &m, &externs)) {
        Ok(i) => i,
        Err(e) => {
            set_error(format!("{e:#}"));
            return -1;
        }
    };
    let names: Vec<String> = m.exports().map(|e| e.name().to_string()).collect();
    for (i, name) in names.iter().enumerate() {
        let ext = with_store(|mut ctx| instance.get_export(&mut ctx, name));
        let (kind, id): (u64, i64) = match ext {
            Some(Extern::Func(f)) => (K_FUNC, with_store(|mut ctx| func_id(f, &mut ctx))),
            Some(Extern::Memory(mem)) => {
                let st = state();
                st.memories.push(mem);
                (K_MEMORY, (st.memories.len() - 1) as i64)
            }
            Some(Extern::SharedMemory(mem)) => {
                let mut all = SHARED.write().unwrap();
                all.push(mem);
                (K_MEMORY, -(all.len() as i64))
            }
            Some(Extern::Table(t)) => {
                let st = state();
                st.tables.push(t);
                (K_TABLE, (st.tables.len() - 1) as i64)
            }
            Some(Extern::Global(g)) => {
                let code = with_store(|ctx| code_of(g.ty(&ctx).content()));
                let st = state();
                st.globals.push((g, code));
                (K_GLOBAL, (st.globals.len() - 1) as i64)
            }
            Some(Extern::Tag(t)) => {
                let st = state();
                st.tags.push(t);
                (K_TAG, (st.tags.len() - 1) as i64)
            }
            _ => (9, -1),
        };
        state().scratch[2 * i] = kind;
        state().scratch[2 * i + 1] = id as u64;
    }
    let st = state();
    st.instances.push(instance);
    (st.instances.len() - 1) as i32
}

#[cfg(test)]
#[path = "wasm_call_tests.rs"]
mod call_tests;
