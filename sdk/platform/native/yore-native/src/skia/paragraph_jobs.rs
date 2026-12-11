//! Asynchronous Skia Paragraph layout jobs in Rust.
//!
//! Replaces `sdk/platform/native/skia/paragraph-jobs.cc`: owns worker-thread
//! spawning, per-thread job budget (`JOB_COUNT < 4`), atomic readiness,
//! error propagation, and awaited-release validation while delegating the
//! isolated Skia C++ `ParagraphBuilder`/`Paragraph` calls to `bindings.cc`.

use std::cell::Cell;
use std::ffi::{CStr, c_char, c_int, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use super::bridge::{
    TAG_TEXT_JOB, boundary, last_error_already_set, require, yore_skia_builder_destroy_raw,
    yore_skia_builder_isolate, yore_skia_builder_take_raw, yore_skia_foreign_get,
    yore_skia_foreign_put, yore_skia_handle_erase, yore_skia_paragraph_destroy_raw,
    yore_skia_paragraph_put_raw, yore_skia_paragraph_run_job,
};

thread_local! {
    static JOB_COUNT: Cell<usize> = const { Cell::new(0) };
}

struct SendRawBuilder(*mut c_void);
unsafe impl Send for SendRawBuilder {}

impl Drop for SendRawBuilder {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { yore_skia_builder_destroy_raw(self.0) };
            self.0 = std::ptr::null_mut();
        }
    }
}

struct SendRawParagraph(*mut c_void);
unsafe impl Send for SendRawParagraph {}

impl SendRawParagraph {
    fn into_raw(mut self) -> *mut c_void {
        let p = self.0;
        self.0 = std::ptr::null_mut();
        p
    }
}

impl Drop for SendRawParagraph {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { yore_skia_paragraph_destroy_raw(self.0) };
            self.0 = std::ptr::null_mut();
        }
    }
}

struct JobState {
    ready: AtomicBool,
    outcome: Mutex<Option<Result<SendRawParagraph, String>>>,
}

struct TextJob {
    worker: Option<JoinHandle<()>>,
    state: Arc<JobState>,
}

impl Drop for TextJob {
    fn drop(&mut self) {
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
        JOB_COUNT.with(|c| c.set(c.get().saturating_sub(1)));
    }
}

unsafe extern "C" fn validate_text_job_release(ptr: *mut c_void) -> *const c_char {
    if ptr.is_null() {
        return std::ptr::null();
    }
    let job = unsafe { &*ptr.cast::<TextJob>() };
    if job.state.ready.load(Ordering::Acquire) {
        std::ptr::null()
    } else {
        c"paragraph job must be awaited before release".as_ptr()
    }
}

unsafe extern "C" fn drop_text_job(ptr: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !ptr.is_null() {
            unsafe { drop(Box::from_raw(ptr.cast::<TextJob>())) };
        }
    }));
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_builder_async_prepare(h: u32) -> c_int {
    match catch_unwind(AssertUnwindSafe(|| unsafe { yore_skia_builder_isolate(h) })) {
        Ok(v) => v,
        Err(_) => {
            super::bridge::set_error("native exception");
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_builder_layout_job(h: u32, width: f32, mode: c_int) -> u32 {
    boundary(0, || {
        require(
            width.is_finite() && width >= 0.0 && (0..=2).contains(&mode),
            "invalid paragraph job layout",
        )?;
        let count = JOB_COUNT.with(Cell::get);
        require(count < 4, "native paragraph job budget exceeded")?;

        let raw_builder = unsafe { yore_skia_builder_take_raw(h) };
        if raw_builder.is_null() {
            return Err(last_error_already_set());
        }
        let mut owned_builder = SendRawBuilder(raw_builder);

        let state = Arc::new(JobState {
            ready: AtomicBool::new(false),
            outcome: Mutex::new(None),
        });
        JOB_COUNT.with(|c| c.set(c.get() + 1));
        let job_box = Box::new(TextJob {
            worker: None,
            state: Arc::clone(&state),
        });
        let job_ptr = Box::into_raw(job_box);
        let handle = unsafe {
            yore_skia_foreign_put(
                TAG_TEXT_JOB,
                job_ptr.cast::<c_void>(),
                Some(drop_text_job),
                Some(validate_text_job_release),
            )
        };
        if handle == 0 {
            return Err(last_error_already_set());
        }

        // Transfer builder ownership into the worker thread.
        let worker_builder = SendRawBuilder(owned_builder.0);
        owned_builder.0 = std::ptr::null_mut();
        let worker_state = Arc::clone(&state);

        match std::thread::Builder::new().spawn(move || {
            let mut b = worker_builder;
            let raw = b.0;
            b.0 = std::ptr::null_mut();
            let mut err_buf = [0 as c_char; 512];
            let para = unsafe {
                yore_skia_paragraph_run_job(raw, width, mode, err_buf.as_mut_ptr(), err_buf.len())
            };
            let result = if !para.is_null() {
                Ok(SendRawParagraph(para))
            } else {
                let msg = unsafe { CStr::from_ptr(err_buf.as_ptr()) }
                    .to_string_lossy()
                    .into_owned();
                Err(if msg.is_empty() {
                    "paragraph build failed".to_string()
                } else {
                    msg
                })
            };
            *worker_state
                .outcome
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(result);
            worker_state.ready.store(true, Ordering::Release);
        }) {
            Ok(join_handle) => {
                unsafe { (*job_ptr).worker = Some(join_handle) };
                Ok(handle)
            }
            Err(err) => {
                unsafe { yore_skia_handle_erase(handle) };
                Err(format!("paragraph job thread failed: {err}"))
            }
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_paragraph_job_ready(h: u32) -> c_int {
    boundary(-1, || {
        let ptr = unsafe { yore_skia_foreign_get(h, TAG_TEXT_JOB) };
        if ptr.is_null() {
            return Err(last_error_already_set());
        }
        let job = unsafe { &*ptr.cast::<TextJob>() };
        Ok(if job.state.ready.load(Ordering::Acquire) {
            1
        } else {
            0
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_paragraph_job_take(h: u32) -> u32 {
    boundary(0, || {
        let ptr = unsafe { yore_skia_foreign_get(h, TAG_TEXT_JOB) };
        if ptr.is_null() {
            return Err(last_error_already_set());
        }
        let job = unsafe { &*ptr.cast::<TextJob>() };
        require(
            job.state.ready.load(Ordering::Acquire),
            "paragraph job is not ready",
        )?;
        let mut guard = job.state.outcome.lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_ref() {
            Some(Err(msg)) => Err(msg.clone()),
            None => Err("paragraph job result already adopted".to_string()),
            Some(Ok(_)) => {
                let Some(Ok(paragraph)) = guard.take() else {
                    unreachable!();
                };
                drop(guard);
                let handle = unsafe { yore_skia_paragraph_put_raw(paragraph.into_raw()) };
                if handle == 0 {
                    Err(last_error_already_set())
                } else {
                    Ok(handle)
                }
            }
        }
    })
}
