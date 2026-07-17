// Minimal wasm C-ABI shim over the `stuffit` crate (benletchford/stuffit-rs).
//
// Exposes a flat, JS-friendly interface with scalar getters (no struct
// marshalling) plus a bump allocator so the JS worker can hand raw archive
// bytes across the wasm boundary. Fork bytes are decompressed on demand and
// returned as a *borrowed* pointer into a one-slot cache on the handle — the
// caller must copy them out before the next `sit_fork`/`sit_close` call.
//
// Panics are turned into aborts (see Cargo.toml `panic = "abort"`); every
// entry point still guards with an explicit null/bounds check so a malformed
// archive fails as a null return + error string, not a trap.

use std::mem;
use std::ptr;
use std::sync::atomic::{AtomicPtr, AtomicUsize, Ordering};

use stuffit::SitArchive;

// Length of the most recent `sit_fork` result.
static OUT_LEN: AtomicUsize = AtomicUsize::new(0);
// Last error message (UTF-8), leaked and swapped atomically.
static ERR_PTR: AtomicPtr<u8> = AtomicPtr::new(ptr::null_mut());
static ERR_LEN: AtomicUsize = AtomicUsize::new(0);

fn set_error(msg: &str) {
    let prev = ERR_PTR.swap(ptr::null_mut(), Ordering::SeqCst);
    let prev_len = ERR_LEN.swap(0, Ordering::SeqCst);
    if !prev.is_null() {
        unsafe { drop(Vec::from_raw_parts(prev, prev_len, prev_len)) };
    }
    let mut boxed = msg.as_bytes().to_vec().into_boxed_slice();
    let len = boxed.len();
    let p = boxed.as_mut_ptr();
    mem::forget(boxed);
    ERR_PTR.store(p, Ordering::SeqCst);
    ERR_LEN.store(len, Ordering::SeqCst);
}

pub struct Handle {
    archive: SitArchive,
    // One-slot decompression cache: extraction reads an entry's data fork
    // then its resource fork, so caching a single entry bounds memory to one
    // file's forks while avoiding a double decompress.
    cache_index: isize,
    cache_data: Vec<u8>,
    cache_rsrc: Vec<u8>,
}

/// Allocate `len` bytes of wasm memory for the JS side to write into.
#[no_mangle]
pub extern "C" fn sit_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let p = buf.as_mut_ptr();
    mem::forget(buf);
    p
}

/// Free a buffer previously returned by `sit_alloc` (JS tracks the length).
#[no_mangle]
pub extern "C" fn sit_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe { drop(Vec::from_raw_parts(ptr, 0, len.max(1))) };
}

/// Parse an archive. Returns a handle pointer, or null on failure (see
/// `sit_error_ptr`). Ownership of the input buffer stays with the caller.
#[no_mangle]
pub extern "C" fn sit_open(ptr: *const u8, len: usize) -> *mut Handle {
    if ptr.is_null() {
        set_error("null input");
        return ptr::null_mut();
    }
    let data = unsafe { std::slice::from_raw_parts(ptr, len) };
    match SitArchive::parse(data) {
        Ok(archive) => Box::into_raw(Box::new(Handle {
            archive,
            cache_index: -1,
            cache_data: Vec::new(),
            cache_rsrc: Vec::new(),
        })),
        Err(e) => {
            set_error(&e.to_string());
            ptr::null_mut()
        }
    }
}

/// Free a handle and all borrowed name/fork pointers derived from it.
#[no_mangle]
pub extern "C" fn sit_close(h: *mut Handle) {
    if !h.is_null() {
        unsafe { drop(Box::from_raw(h)) };
    }
}

fn handle<'a>(h: *const Handle) -> Option<&'a Handle> {
    if h.is_null() {
        None
    } else {
        Some(unsafe { &*h })
    }
}

fn entry<'a>(h: *const Handle, i: usize) -> Option<&'a stuffit::SitEntry> {
    handle(h).and_then(|hh| hh.archive.entries.get(i))
}

#[no_mangle]
pub extern "C" fn sit_count(h: *const Handle) -> usize {
    handle(h).map_or(0, |hh| hh.archive.entries.len())
}

#[no_mangle]
pub extern "C" fn sit_is_folder(h: *const Handle, i: usize) -> u32 {
    entry(h, i).map_or(0, |e| u32::from(e.is_folder))
}

fn ostype_to_u32(b: [u8; 4]) -> u32 {
    u32::from_be_bytes(b)
}

#[no_mangle]
pub extern "C" fn sit_type(h: *const Handle, i: usize) -> u32 {
    entry(h, i).map_or(0, |e| ostype_to_u32(e.file_type))
}

#[no_mangle]
pub extern "C" fn sit_creator(h: *const Handle, i: usize) -> u32 {
    entry(h, i).map_or(0, |e| ostype_to_u32(e.creator))
}

#[no_mangle]
pub extern "C" fn sit_flags(h: *const Handle, i: usize) -> u32 {
    entry(h, i).map_or(0, |e| u32::from(e.finder_flags))
}

/// Modification date in classic Mac epoch seconds (0 = unset).
#[no_mangle]
pub extern "C" fn sit_mtime(h: *const Handle, i: usize) -> u32 {
    entry(h, i).map_or(0, |e| e.modification_date)
}

#[no_mangle]
pub extern "C" fn sit_data_ulen(h: *const Handle, i: usize) -> u32 {
    entry(h, i).map_or(0, |e| e.data_ulen)
}

#[no_mangle]
pub extern "C" fn sit_rsrc_ulen(h: *const Handle, i: usize) -> u32 {
    entry(h, i).map_or(0, |e| e.rsrc_ulen)
}

#[no_mangle]
pub extern "C" fn sit_name_ptr(h: *const Handle, i: usize) -> *const u8 {
    entry(h, i).map_or(ptr::null(), |e| e.name.as_ptr())
}

#[no_mangle]
pub extern "C" fn sit_name_len(h: *const Handle, i: usize) -> usize {
    entry(h, i).map_or(0, |e| e.name.len())
}

/// Decompress fork `fork` (0 = data, 1 = resource) of entry `i`. Returns a
/// pointer into the handle's cache (valid until the next `sit_fork`/
/// `sit_close`), with the length available via `sit_out_len`. Null on error.
#[no_mangle]
pub extern "C" fn sit_fork(h: *mut Handle, i: usize, fork: u32) -> *const u8 {
    OUT_LEN.store(0, Ordering::SeqCst);
    if h.is_null() {
        set_error("null handle");
        return ptr::null();
    }
    let hh = unsafe { &mut *h };
    if i >= hh.archive.entries.len() {
        set_error("entry index out of range");
        return ptr::null();
    }
    if hh.cache_index != i as isize {
        match hh.archive.entries[i].decompressed_forks() {
            Ok((data, rsrc)) => {
                hh.cache_data = data;
                hh.cache_rsrc = rsrc;
                hh.cache_index = i as isize;
            }
            Err(e) => {
                set_error(&e.to_string());
                return ptr::null();
            }
        }
    }
    let buf = if fork == 0 { &hh.cache_data } else { &hh.cache_rsrc };
    OUT_LEN.store(buf.len(), Ordering::SeqCst);
    buf.as_ptr()
}

#[no_mangle]
pub extern "C" fn sit_out_len() -> usize {
    OUT_LEN.load(Ordering::SeqCst)
}

#[no_mangle]
pub extern "C" fn sit_error_ptr() -> *const u8 {
    ERR_PTR.load(Ordering::SeqCst)
}

#[no_mangle]
pub extern "C" fn sit_error_len() -> usize {
    ERR_LEN.load(Ordering::SeqCst)
}
