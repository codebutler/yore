//! `ext_image_copy_capture_v1`: a program's session with one screen, which
//! tells it the buffers to give and copies a picture into each. The pictures
//! are those of `capture.rs`.
//!
//! What can be captured is the screen (`ext_output_image_capture_source_v1`).
//! A single window cannot be named here: the portal shares one.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use smithay::reexports::wayland_protocols::ext::image_capture_source::v1::server::{
    ext_image_capture_source_v1::{self, ExtImageCaptureSourceV1},
    ext_output_image_capture_source_manager_v1::{self, ExtOutputImageCaptureSourceManagerV1},
};
use smithay::reexports::wayland_protocols::ext::image_copy_capture::v1::server::{
    ext_image_copy_capture_cursor_session_v1::{self, ExtImageCopyCaptureCursorSessionV1},
    ext_image_copy_capture_frame_v1::{self, ExtImageCopyCaptureFrameV1},
    ext_image_copy_capture_manager_v1::{self, ExtImageCopyCaptureManagerV1, Options},
    ext_image_copy_capture_session_v1::{self, ExtImageCopyCaptureSessionV1},
};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_buffer::WlBuffer;
use smithay::reexports::wayland_server::protocol::wl_shm::Format;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource, WEnum, Weak,
};

use super::capture::Asker;
use super::{State, unsandboxed};

pub use ext_image_copy_capture_frame_v1::FailureReason as Failure;

/// The sessions that are told of the screen's size.
#[derive(Default)]
pub struct Sessions(Vec<ExtImageCopyCaptureSessionV1>);

pub struct Session {
    pointer: bool,
    /// Over from the start: of the pointer alone, which is never offered.
    stopped: bool,
    /// Whether it had a picture: only the first is taken at once.
    had: AtomicBool,
    frame: Mutex<Option<Weak<ExtImageCopyCaptureFrameV1>>>,
}

pub struct Frame {
    session: ExtImageCopyCaptureSessionV1,
    buffer: Mutex<Option<WlBuffer>>,
    asked: AtomicBool,
}

impl Sessions {
    pub(super) fn offer(display: &DisplayHandle) {
        display.create_global::<State, ExtOutputImageCaptureSourceManagerV1, _>(1, ());
        display.create_global::<State, ExtImageCopyCaptureManagerV1, _>(1, ());
    }
}

/// `frame` is about to be ready.
pub(super) fn had_picture(frame: &ExtImageCopyCaptureFrameV1) {
    if let Some(session) = frame
        .data::<Frame>()
        .and_then(|frame| frame.session.data::<Session>())
    {
        session.had.store(true, Ordering::Relaxed);
    }
}

impl State {
    /// Tells the sessions the screen's size.
    pub(super) fn capture_sizes(&self) {
        for session in &self.captures.sessions.0 {
            self.capture_size(session);
        }
    }

    fn capture_size(&self, session: &ExtImageCopyCaptureSessionV1) {
        let size = self.screen_area().size;
        session.buffer_size(size.w as u32, size.h as u32);
        session.shm_format(Format::Xrgb8888);
        session.done();
    }
}

fn new_session(pointer: bool, stopped: bool) -> Session {
    Session {
        pointer,
        stopped,
        had: AtomicBool::new(false),
        frame: Mutex::new(None),
    }
}

impl GlobalDispatch<ExtOutputImageCaptureSourceManagerV1, ()> for State {
    fn bind(
        _: &mut Self,
        _: &DisplayHandle,
        _: &Client,
        resource: New<ExtOutputImageCaptureSourceManagerV1>,
        (): &(),
        init: &mut DataInit<'_, Self>,
    ) {
        init.init(resource, ());
    }

    fn can_view(client: Client, (): &()) -> bool {
        unsandboxed(&client)
    }
}

impl Dispatch<ExtOutputImageCaptureSourceManagerV1, ()> for State {
    fn request(
        _: &mut Self,
        _: &Client,
        _: &ExtOutputImageCaptureSourceManagerV1,
        request: ext_output_image_capture_source_manager_v1::Request,
        (): &(),
        _: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        // There is one output: every source is it.
        if let ext_output_image_capture_source_manager_v1::Request::CreateSource {
            source, ..
        } = request
        {
            init.init(source, ());
        }
    }
}

impl Dispatch<ExtImageCaptureSourceV1, ()> for State {
    fn request(
        _: &mut Self,
        _: &Client,
        _: &ExtImageCaptureSourceV1,
        _: ext_image_capture_source_v1::Request,
        (): &(),
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
    }
}

impl GlobalDispatch<ExtImageCopyCaptureManagerV1, ()> for State {
    fn bind(
        _: &mut Self,
        _: &DisplayHandle,
        _: &Client,
        resource: New<ExtImageCopyCaptureManagerV1>,
        (): &(),
        init: &mut DataInit<'_, Self>,
    ) {
        init.init(resource, ());
    }

    fn can_view(client: Client, (): &()) -> bool {
        unsandboxed(&client)
    }
}

impl Dispatch<ExtImageCopyCaptureManagerV1, ()> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        manager: &ExtImageCopyCaptureManagerV1,
        request: ext_image_copy_capture_manager_v1::Request,
        (): &(),
        _: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        match request {
            ext_image_copy_capture_manager_v1::Request::CreateSession {
                session, options, ..
            } => {
                let WEnum::Value(options) = options else {
                    manager.post_error(
                        ext_image_copy_capture_manager_v1::Error::InvalidOption,
                        "an unknown option",
                    );
                    return;
                };
                let pointer = options.contains(Options::PaintCursors);
                let session = init.init(session, new_session(pointer, false));
                state.capture_size(&session);
                state.captures.sessions.0.push(session);
            }
            ext_image_copy_capture_manager_v1::Request::CreatePointerCursorSession {
                session,
                ..
            } => {
                init.init(session, AtomicBool::new(false));
            }
            _ => {}
        }
    }
}

/// The pointer's own pictures: it is never said to enter, and its session is
/// over at once. A program has it painted into the screen's instead.
impl Dispatch<ExtImageCopyCaptureCursorSessionV1, AtomicBool> for State {
    fn request(
        _: &mut Self,
        _: &Client,
        cursor: &ExtImageCopyCaptureCursorSessionV1,
        request: ext_image_copy_capture_cursor_session_v1::Request,
        asked: &AtomicBool,
        _: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        if let ext_image_copy_capture_cursor_session_v1::Request::GetCaptureSession { session } =
            request
        {
            let session = init.init(session, new_session(false, true));
            if asked.swap(true, Ordering::Relaxed) {
                cursor.post_error(
                    ext_image_copy_capture_cursor_session_v1::Error::DuplicateSession,
                    "the cursor has its session",
                );
                return;
            }
            session.stopped();
        }
    }
}

impl Dispatch<ExtImageCopyCaptureSessionV1, Session> for State {
    fn request(
        _: &mut Self,
        _: &Client,
        resource: &ExtImageCopyCaptureSessionV1,
        request: ext_image_copy_capture_session_v1::Request,
        session: &Session,
        _: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        if let ext_image_copy_capture_session_v1::Request::CreateFrame { frame } = request {
            let frame = init.init(
                frame,
                Frame {
                    session: resource.clone(),
                    buffer: Mutex::new(None),
                    asked: AtomicBool::new(false),
                },
            );
            let mut last = session.frame.lock().unwrap();
            if last.as_ref().is_some_and(|last| last.upgrade().is_ok()) {
                resource.post_error(
                    ext_image_copy_capture_session_v1::Error::DuplicateFrame,
                    "the session has a frame",
                );
                return;
            }
            *last = Some(frame.downgrade());
        }
    }

    fn destroyed(
        state: &mut Self,
        _: ClientId,
        session: &ExtImageCopyCaptureSessionV1,
        _: &Session,
    ) {
        state.captures.sessions.0.retain(|each| each != session);
    }
}

impl Dispatch<ExtImageCopyCaptureFrameV1, Frame> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        resource: &ExtImageCopyCaptureFrameV1,
        request: ext_image_copy_capture_frame_v1::Request,
        frame: &Frame,
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        use ext_image_copy_capture_frame_v1::{Error, Request};
        if matches!(request, Request::Destroy) {
            return;
        }
        if frame.asked.load(Ordering::Relaxed) {
            resource.post_error(Error::AlreadyCaptured, "the frame was captured");
            return;
        }
        match request {
            Request::AttachBuffer { buffer } => *frame.buffer.lock().unwrap() = Some(buffer),
            // All of it is copied each time, whatever part is stale.
            Request::DamageBuffer {
                x,
                y,
                width,
                height,
            } => {
                if x < 0 || y < 0 || width <= 0 || height <= 0 {
                    resource.post_error(Error::InvalidBufferDamage, "no part of a buffer");
                }
            }
            Request::Capture => {
                let Some(buffer) = frame.buffer.lock().unwrap().clone() else {
                    resource.post_error(Error::NoBuffer, "the frame has no buffer");
                    return;
                };
                frame.asked.store(true, Ordering::Relaxed);
                let Some(session) = frame.session.data::<Session>() else {
                    return;
                };
                let area = state.screen_area();
                if session.stopped {
                    resource.failed(Failure::Stopped);
                } else if !super::capture::fits(&buffer, area.size) {
                    resource.failed(Failure::BufferConstraints);
                } else {
                    let changed = session.had.load(Ordering::Relaxed);
                    let asker = Asker::Session(resource.clone());
                    state.capture(asker, buffer, area, session.pointer, changed);
                }
            }
            _ => {}
        }
    }

    fn destroyed(state: &mut Self, _: ClientId, frame: &ExtImageCopyCaptureFrameV1, _: &Frame) {
        state.captures.forget(&Asker::Session(frame.clone()));
    }
}
