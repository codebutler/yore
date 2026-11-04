//! Yore's native layer for scriptc builds: Wasmtime behind a C ABI.
//!
//! The functions keep the shape of the probe's original C shim so the
//! TypeScript bindings do not change: instances are small integer handles,
//! wasm imports reach a call-scoped TypeScript callback by import index, and
//! memory is exposed as a raw pointer the caller wraps in a borrowed view.

pub mod wasm;

use std::cell::Cell;
use std::ffi::c_void;
use std::sync::{Mutex, OnceLock};
use wasmtime::{
    Config, Engine, Extern, Func, Instance, Linker, Memory, Module, SharedMemory, Store, Val,
};

type ImportCallback = extern "C" fn(index: i32, arg: i32, ctx: *mut c_void) -> i32;

struct Slot {
    store: Store<()>,
    instance: Instance,
    memory: Option<Memory>,
}

// Each instance is used only by the thread that created it, as in the browser.
struct Slots(Vec<Option<Slot>>);
unsafe impl Send for Slots {}

static ENGINE: OnceLock<Engine> = OnceLock::new();
static SHARED: Mutex<Option<SharedMemory>> = Mutex::new(None);
static SLOTS: Mutex<Slots> = Mutex::new(Slots(Vec::new()));
static LAST_ERROR: Mutex<String> = Mutex::new(String::new());

thread_local! {
    static CURRENT: Cell<(Option<ImportCallback>, *mut c_void)> = const { Cell::new((None, std::ptr::null_mut())) };
}

fn engine() -> &'static Engine {
    ENGINE.get_or_init(|| {
        let mut config = Config::new();
        config.wasm_threads(true).shared_memory(true).wasm_simd(true);
        Engine::new(&config).expect("wasmtime engine")
    })
}

fn fail(what: &str, error: impl std::fmt::Display) -> i32 {
    *LAST_ERROR.lock().unwrap() = format!("{what}: {error}");
    -1
}

/// Compiles wasm text and instantiates it; returns a handle or -1.
#[unsafe(no_mangle)]
pub extern "C" fn wt_load_wat(wat: *const u8, wat_len: usize) -> i32 {
    let text = unsafe { std::slice::from_raw_parts(wat, wat_len) };
    let module = match Module::new(engine(), text) {
        Ok(m) => m,
        Err(e) => return fail("compile", e),
    };
    let mut store = Store::new(engine(), ());
    let mut linker: Linker<()> = Linker::new(engine());
    for (index, import) in module.imports().enumerate() {
        if let Some(memory_type) = import.ty().memory() {
            let mut shared = SHARED.lock().unwrap();
            if shared.is_none() {
                match SharedMemory::new(engine(), memory_type.clone()) {
                    Ok(m) => *shared = Some(m),
                    Err(e) => return fail("shared memory", e),
                }
            }
            let memory = shared.as_ref().unwrap().clone();
            if let Err(e) = linker.define(&store, import.module(), import.name(), memory) {
                return fail("define memory", e);
            }
            continue;
        }
        let Some(func_type) = import.ty().func().cloned() else { continue };
        let index = index as i32;
        let func = Func::new(&mut store, func_type, move |_caller, params, results| {
            let (callback, ctx) = CURRENT.with(|c| c.get());
            let arg = params.first().and_then(Val::i32).unwrap_or(0);
            let value = callback.map(|f| f(index, arg, ctx)).unwrap_or(-1);
            results[0] = Val::I32(value);
            Ok(())
        });
        if let Err(e) = linker.define(&store, import.module(), import.name(), func) {
            return fail("define", e);
        }
    }
    let instance = match linker.instantiate(&mut store, &module) {
        Ok(i) => i,
        Err(e) => return fail("instantiate", e),
    };
    let memory = instance.get_memory(&mut store, "memory");
    let mut slots = SLOTS.lock().unwrap();
    slots.0.push(Some(Slot { store, instance, memory }));
    (slots.0.len() - 1) as i32
}

/// Calls export `name` with one i32 while `callback` answers the module's imports.
#[unsafe(no_mangle)]
pub extern "C" fn wt_call(
    handle: i32,
    name: *const u8,
    name_len: usize,
    arg: i32,
    callback: ImportCallback,
    ctx: *mut c_void,
) -> i32 {
    let name = std::str::from_utf8(unsafe { std::slice::from_raw_parts(name, name_len) }).unwrap_or("");
    // Take the slot out while it runs: an import may re-enter wt_call on another handle.
    let mut slot = match SLOTS.lock().unwrap().0.get_mut(handle as usize).and_then(Option::take) {
        Some(s) => s,
        None => return reentrant_call(handle, name, arg, callback, ctx),
    };
    let result = call_in(&mut slot, name, arg, callback, ctx);
    SLOTS.lock().unwrap().0[handle as usize] = Some(slot);
    result
}

// A re-entrant call on an instance that is already running (wasm → import →
// the same instance's export): reuse the running slot through a thread-local.
thread_local! {
    static RUNNING: Cell<*mut Slot> = const { Cell::new(std::ptr::null_mut()) };
}

fn call_in(slot: &mut Slot, name: &str, arg: i32, callback: ImportCallback, ctx: *mut c_void) -> i32 {
    let previous = CURRENT.with(|c| c.replace((Some(callback), ctx)));
    let previous_running = RUNNING.with(|r| r.replace(slot as *mut Slot));
    let func = match slot.instance.get_func(&mut slot.store, name) {
        Some(f) => f,
        None => {
            CURRENT.with(|c| c.set(previous));
            RUNNING.with(|r| r.set(previous_running));
            fail("call", format!("no export {name}"));
            return i32::MIN;
        }
    };
    let mut results = [Val::I32(0)];
    let outcome = func.call(&mut slot.store, &[Val::I32(arg)], &mut results);
    CURRENT.with(|c| c.set(previous));
    RUNNING.with(|r| r.set(previous_running));
    match outcome {
        Ok(()) => results[0].i32().unwrap_or(i32::MIN),
        Err(e) => {
            fail("call", e);
            i32::MIN
        }
    }
}

fn reentrant_call(handle: i32, name: &str, arg: i32, callback: ImportCallback, ctx: *mut c_void) -> i32 {
    let running = RUNNING.with(|r| r.get());
    if running.is_null() {
        fail("call", format!("no instance {handle}"));
        return i32::MIN;
    }
    // Safety: the running slot belongs to this thread and is suspended in an import.
    call_in(unsafe { &mut *running }, name, arg, callback, ctx)
}

fn with_memory<T>(handle: i32, f: impl FnOnce(&mut Slot, Memory) -> T, default: T) -> T {
    let mut slots = SLOTS.lock().unwrap();
    match slots.0.get_mut(handle as usize).and_then(Option::as_mut) {
        Some(slot) => match slot.memory {
            Some(memory) => f(slot, memory),
            None => default,
        },
        None => {
            let running = RUNNING.with(|r| r.get());
            if running.is_null() {
                return default;
            }
            let slot = unsafe { &mut *running };
            match slot.memory {
                Some(memory) => f(slot, memory),
                None => default,
            }
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wt_memory_data(handle: i32) -> *mut u8 {
    with_memory(handle, |slot, memory| memory.data_ptr(&slot.store), std::ptr::null_mut())
}

#[unsafe(no_mangle)]
pub extern "C" fn wt_memory_size(handle: i32) -> u64 {
    with_memory(handle, |slot, memory| memory.data_size(&slot.store) as u64, 0)
}

#[unsafe(no_mangle)]
pub extern "C" fn wt_shared_data() -> *mut u8 {
    match SHARED.lock().unwrap().as_ref() {
        Some(m) => m.data().as_ptr() as *mut u8,
        None => std::ptr::null_mut(),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wt_error_len() -> i32 {
    LAST_ERROR.lock().unwrap().len() as i32
}

#[unsafe(no_mangle)]
pub extern "C" fn wt_error_copy(out: *mut u8, len: usize) {
    let error = LAST_ERROR.lock().unwrap();
    let n = len.min(error.len());
    unsafe { std::ptr::copy_nonoverlapping(error.as_ptr(), out, n) };
}

// Keep the probe linking `Extern` happy when unused.
#[allow(dead_code)]
fn _unused(_e: Extern) {}
