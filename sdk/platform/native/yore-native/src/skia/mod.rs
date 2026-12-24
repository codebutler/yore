//! Native Skia host/platform modules in Rust (`feature = "skia"`).
//!
//! Replaces:
//! - `sdk/platform/native/skia/metal.mm` (`metal.rs`, `gpu_time.rs`, `sdl.rs`)
//! - `sdk/platform/native/skia/camera.mm` (`camera.rs`, `camera_macos.rs`)
//! - `sdk/platform/native/skia/paragraph-jobs.cc` (`paragraph_jobs.rs`)
//! - `sdk/platform/native/webgl/skia-image.mm` (`webgl_image.rs`)

#[cfg(any(feature = "skia", test))]
pub(crate) mod closed_popup;
pub mod gpu_time;
pub mod input_queue;
pub mod pad_wake;
pub mod sdl;

#[cfg(all(feature = "skia", any(target_os = "macos", target_os = "linux")))]
pub mod camera;
#[cfg(all(feature = "skia", target_os = "macos"))]
pub mod camera_macos;
#[cfg(all(feature = "skia", target_vendor = "apple"))]
pub mod metal;
#[cfg(all(feature = "skia", target_vendor = "apple"))]
pub mod native_loop;
#[cfg(feature = "skia")]
pub mod paragraph_jobs;
#[cfg(feature = "skia")]
pub mod sdl_clipboard;
#[cfg(all(feature = "skia", feature = "webgl", target_os = "macos"))]
pub mod webgl_image;

#[cfg(feature = "skia")]
pub(crate) mod bridge {
    use std::ffi::{CString, c_char, c_int, c_void};
    use std::panic::{AssertUnwindSafe, catch_unwind};

    #[cfg(target_vendor = "apple")]
    use objc2::rc::autoreleasepool;

    /// Objective-C's autorelease pool on Apple systems; nothing elsewhere.
    #[cfg(not(target_vendor = "apple"))]
    fn autoreleasepool<R>(f: impl FnOnce(()) -> R) -> R {
        f(())
    }

    #[cfg(target_vendor = "apple")]
    pub const TAG_METAL_APP: u32 = 1;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub const TAG_CAMERA: u32 = 2;
    pub const TAG_TEXT_JOB: u32 = 3;

    unsafe extern "C" {
        #[cfg(target_vendor = "apple")]
        fn pthread_main_np() -> c_int;

        pub fn yore_skia_clear_error();
        pub fn yore_skia_set_error(msg: *const c_char);
        pub fn yore_skia_bytes_put(data: *const u8, len: usize, fail_msg: *const c_char) -> u32;
        pub fn yore_skia_foreign_put(
            tag: u32,
            ptr: *mut c_void,
            drop_fn: Option<unsafe extern "C" fn(*mut c_void)>,
            validate_release_fn: Option<unsafe extern "C" fn(*mut c_void) -> *const c_char>,
        ) -> u32;
        pub fn yore_skia_foreign_get(h: u32, expected_tag: u32) -> *mut c_void;
        pub fn yore_skia_handle_erase(h: u32) -> c_int;

        pub fn yore_skia_host_put(
            rust_host: *mut c_void,
            drop_fn: Option<unsafe extern "C" fn(*mut c_void)>,
            gr_ctx: *mut c_void,
            gpu_device_id: u64,
            flush_fn: Option<unsafe extern "C" fn(*mut c_void, *mut c_void)>,
        ) -> u32;
        pub fn yore_skia_host_get(h: u32) -> *mut c_void;
        pub fn yore_skia_host_use_count(h: u32) -> usize;
        #[cfg(target_vendor = "apple")]
        pub fn yore_skia_host_detach_ctx(h: u32);

        #[cfg(target_vendor = "apple")]
        /// Starts warming Metal's cache with the stored programs and the
        /// seed (the bytes of a program file, copied), on threads of its
        /// own; once per process (`WarmJob`, bindings.cc).
        pub fn yore_skia_mtl_programs_warm(
            mtl_device: *const c_void,
            program_cache_path: *const c_char,
            seed: *const c_void,
            seed_size: usize,
        );
        #[cfg(target_vendor = "apple")]
        pub fn yore_skia_mtl_context_create(
            mtl_device: *const c_void,
            mtl_queue: *const c_void,
            program_cache_path: *const c_char,
        ) -> *mut c_void;
        /// Precompiles stored GPU programs for `budget_ms`; returns how many
        /// are left (`ProgramCache`, bindings.cc).
        #[cfg(target_vendor = "apple")]
        pub fn yore_skia_mtl_context_precompile(raw_ctx: *mut c_void, budget_ms: f64) -> c_int;
        pub fn yore_skia_gpu_context_destroy(raw_ctx: *mut c_void);
        #[cfg(target_vendor = "apple")]
        pub fn yore_skia_gpu_context_flush_sync(raw_ctx: *mut c_void);
        pub fn yore_skia_gpu_context_flush_surface(raw_ctx: *mut c_void, raw_surface: *mut c_void);
        pub fn yore_skia_gpu_context_abandoned(raw_ctx: *mut c_void) -> c_int;
        pub fn yore_skia_gpu_context_abandon(raw_ctx: *mut c_void);

        #[cfg(target_vendor = "apple")]
        pub fn yore_skia_mtl_wrap_texture(
            raw_ctx: *mut c_void,
            mtl_texture: *const c_void,
            width: c_int,
            height: c_int,
        ) -> *mut c_void;
        #[cfg(target_vendor = "apple")]
        pub fn yore_skia_mtl_wrap_drawable(
            raw_ctx: *mut c_void,
            mtl_texture: *const c_void,
            width: c_int,
            height: c_int,
        ) -> *mut c_void;
        pub fn yore_skia_surface_unref(raw_surface: *mut c_void);

        pub fn yore_skia_surface_put(
            host_h: u32,
            raw_surface: *mut c_void,
            is_frame: c_int,
            frame_ctx: *mut c_void,
            on_end: Option<unsafe extern "C" fn(*mut c_void)>,
            on_drop: Option<unsafe extern "C" fn(*mut c_void)>,
        ) -> u32;
        pub fn yore_skia_surface_is_live(
            surface_h: u32,
            expected_raw_surface: *const c_void,
        ) -> c_int;
        pub fn yore_skia_surface_end_if_present(surface_h: u32);
        pub fn yore_skia_frame_inspect(
            frame_h: u32,
            out_frame_ctx: *mut *mut c_void,
            out_sk_surface: *mut *mut c_void,
            out_ended: *mut c_int,
            out_presented: *mut c_int,
        ) -> c_int;
        pub fn yore_skia_frame_set_presented(frame_h: u32);

        pub fn yore_skia_canvas_read_raw(
            h: u32,
            x: c_int,
            y: c_int,
            w: c_int,
            ht: c_int,
            pixels: *mut u8,
            length: usize,
            alpha: c_int,
        ) -> c_int;

        pub fn yore_skia_builder_isolate(h: u32) -> c_int;
        pub fn yore_skia_builder_take_raw(h: u32) -> *mut c_void;
        pub fn yore_skia_builder_destroy_raw(raw_builder: *mut c_void);
        pub fn yore_skia_paragraph_run_job(
            raw_builder: *mut c_void,
            width: f32,
            mode: c_int,
            err_buf: *mut c_char,
            err_cap: usize,
        ) -> *mut c_void;
        pub fn yore_skia_paragraph_put_raw(raw_paragraph: *mut c_void) -> u32;
        pub fn yore_skia_paragraph_destroy_raw(raw_paragraph: *mut c_void);

        #[cfg(target_os = "linux")]
        pub fn yore_skia_gl_context_create() -> *mut c_void;
        #[cfg(target_os = "linux")]
        pub fn yore_skia_gl_reset_state(raw_ctx: *mut c_void);
        #[cfg(target_os = "linux")]
        pub fn yore_skia_gl_wrap_texture(
            raw_ctx: *mut c_void,
            texture: u32,
            width: c_int,
            height: c_int,
        ) -> *mut c_void;
        #[cfg(target_os = "linux")]
        pub fn yore_skia_borrow_gl_texture(
            host_h: u32,
            texture: u32,
            target: u32,
            format: u32,
            width: c_int,
            height: c_int,
            opaque: c_int,
            bottom_up: c_int,
            release_fn: Option<unsafe extern "C" fn(*mut c_void)>,
            release_ctx: *mut c_void,
        ) -> u32;

        #[cfg(all(feature = "webgl", target_vendor = "apple"))]
        pub fn yore_skia_borrow_metal_texture(
            host_h: u32,
            mtl_texture: *const c_void,
            width: c_int,
            height: c_int,
            retained_mtl_event: *const c_void,
            event_value: u64,
            opaque: c_int,
            release_fn: Option<unsafe extern "C" fn(*mut c_void)>,
            release_ctx: *mut c_void,
            ownership_transferred: *mut c_int,
        ) -> u32;
    }

    pub fn set_error(msg: impl AsRef<str>) {
        let cleaned = msg.as_ref().replace('\0', " ");
        if let Ok(cstr) = CString::new(cleaned) {
            unsafe { yore_skia_set_error(cstr.as_ptr()) };
        } else {
            unsafe { yore_skia_set_error(c"native error".as_ptr()) };
        }
    }

    pub fn last_error_already_set() -> String {
        // Sentinel: empty Err tells `boundary` that `yore_skia_set_error` was
        // already populated by a C++ bridge call, so do not overwrite it.
        String::new()
    }

    #[inline]
    pub fn require(cond: bool, msg: impl Into<String>) -> Result<(), String> {
        if cond { Ok(()) } else { Err(msg.into()) }
    }

    pub fn main_thread() -> Result<(), String> {
        #[cfg(target_vendor = "apple")]
        let main = unsafe { pthread_main_np() != 0 };
        #[cfg(not(target_vendor = "apple"))]
        let main = unsafe { libc::gettid() == libc::getpid() };
        if main {
            Ok(())
        } else {
            Err("Skia/SDL handle requires OS main thread".to_string())
        }
    }

    pub fn boundary<R: Copy, F: FnOnce() -> Result<R, String>>(failed: R, f: F) -> R {
        match catch_unwind(AssertUnwindSafe(|| {
            unsafe { yore_skia_clear_error() };
            match f() {
                Ok(v) => v,
                Err(msg) => {
                    if !msg.is_empty() {
                        set_error(&msg);
                    }
                    failed
                }
            }
        })) {
            Ok(v) => v,
            Err(_) => {
                set_error("native exception");
                failed
            }
        }
    }

    pub fn main_boundary<R: Copy, F: FnOnce() -> Result<R, String>>(failed: R, f: F) -> R {
        boundary(failed, || {
            main_thread()?;
            f()
        })
    }

    #[cfg(target_vendor = "apple")]
    pub fn main_autorelease<R: Copy, F: FnOnce() -> Result<R, String>>(failed: R, f: F) -> R {
        main_boundary(failed, || autoreleasepool(|_| f()))
    }

    /// Reads pixels from a Skia canvas inside an Objective-C autoreleasepool
    /// so GPU readback staging buffers do not accumulate across FFI calls.
    #[unsafe(no_mangle)]
    pub extern "C" fn ys_canvas_read(
        h: u32,
        x: c_int,
        y: c_int,
        w: c_int,
        ht: c_int,
        pixels: *mut u8,
        length: usize,
        alpha: c_int,
    ) -> c_int {
        match catch_unwind(AssertUnwindSafe(|| {
            autoreleasepool(|_| unsafe {
                yore_skia_canvas_read_raw(h, x, y, w, ht, pixels, length, alpha)
            })
        })) {
            Ok(v) => v,
            Err(_) => {
                set_error("native exception");
                -1
            }
        }
    }
}
