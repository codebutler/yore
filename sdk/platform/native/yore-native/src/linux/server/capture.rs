//! Pictures of the screen for programs outside any sandbox (grim,
//! wf-recorder), and the older protocol they are asked for with,
//! `zwlr_screencopy_v1`; the newer one is in `capture_session.rs`. The desktop
//! takes them; here they are only asked for and handed over. A sandboxed
//! program goes through the portal, which asks the user.

use std::collections::HashMap;

use smithay::reexports::wayland_protocols::ext::image_copy_capture::v1::server::ext_image_copy_capture_frame_v1::ExtImageCopyCaptureFrameV1;
use smithay::reexports::wayland_protocols_wlr::screencopy::v1::server::{
    zwlr_screencopy_frame_v1::{self, Flags, ZwlrScreencopyFrameV1},
    zwlr_screencopy_manager_v1::{self, ZwlrScreencopyManagerV1},
};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_buffer::WlBuffer;
use smithay::reexports::wayland_server::protocol::wl_output::Transform;
use smithay::reexports::wayland_server::protocol::wl_shm::Format;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource,
};
use smithay::utils::{Physical, Rectangle, Size};
use smithay::wayland::shm::{with_buffer_contents, with_buffer_contents_mut};

use super::capture_session::{Failure, Sessions};
use super::{Kind, State, unsandboxed};

/// A picture a program asked for.
pub struct Asked {
    /// The part of the screen, in its pixels.
    area: Rectangle<i32, Physical>,
    pointer: bool,
}

/// Who waits for a picture.
#[derive(PartialEq)]
pub(super) enum Asker {
    Screencopy {
        frame: ZwlrScreencopyFrameV1,
        damage: bool,
    },
    Session(ExtImageCopyCaptureFrameV1),
}

struct Waiting {
    asker: Asker,
    buffer: WlBuffer,
    area: Rectangle<i32, Physical>,
}

/// Seconds (their high and low halves) and nanoseconds of the monotonic clock.
fn now() -> (u32, u32, u32) {
    let mut now = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &raw mut now) };
    let seconds = now.tv_sec as u64;
    ((seconds >> 32) as u32, seconds as u32, now.tv_nsec as u32)
}

/// Whether `buffer` is one a picture of `size` can be copied into.
pub(super) fn fits(buffer: &WlBuffer, size: Size<i32, Physical>) -> bool {
    with_buffer_contents(buffer, |_, length, data| {
        data.format == Format::Xrgb8888
            && (data.width, data.height) == (size.w, size.h)
            && super::surfaces::covered(length, data).is_ok()
    })
    .unwrap_or(false)
}

#[derive(Default)]
pub struct Captures {
    waiting: HashMap<u32, Waiting>,
    next: u32,
    pub(super) sessions: Sessions,
}

impl Captures {
    pub fn start(display: &DisplayHandle) -> Self {
        display.create_global::<State, ZwlrScreencopyManagerV1, _>(3, ());
        Sessions::offer(display);
        Self::default()
    }

    /// `asker` is gone.
    pub(super) fn forget(&mut self, asker: &Asker) {
        self.waiting.retain(|_, waiting| waiting.asker != *asker);
    }
}

/// Copies RGBA `pixels` into `buffer`, whose rows are BGRX.
fn fill(buffer: &WlBuffer, pixels: &[u8]) -> Result<(), String> {
    with_buffer_contents_mut(buffer, |memory, length, data| {
        let start = super::surfaces::covered(length, data)?;
        let row = data.width as usize * 4;
        if pixels.len() != row * data.height as usize {
            return Err("a picture of another size".to_string());
        }
        for (index, from) in pixels.chunks_exact(row).enumerate() {
            // The pool is the client's too, so it is only written through a
            // pointer; `covered` has every row inside it.
            let mut to = unsafe { memory.add(start + index * data.stride as usize) };
            for pixel in from.chunks_exact(4) {
                unsafe {
                    to.cast::<[u8; 4]>()
                        .write_unaligned([pixel[2], pixel[1], pixel[0], 255]);
                    to = to.add(4);
                }
            }
        }
        Ok(())
    })
    .map_err(|error| error.to_string())?
}

impl State {
    /// The whole screen, in its pixels.
    pub(super) fn screen_area(&self) -> Rectangle<i32, Physical> {
        Rectangle::from_size(
            self.output
                .current_mode()
                .map(|mode| mode.size)
                .unwrap_or_default(),
        )
    }

    /// Has the desktop take a picture of `area` for `asker`; `changed`: once
    /// something in it has changed.
    pub(super) fn capture(
        &mut self,
        asker: Asker,
        buffer: WlBuffer,
        area: Rectangle<i32, Physical>,
        pointer: bool,
        changed: bool,
    ) {
        let captures = &mut self.captures;
        captures.next = captures.next.wrapping_add(1).max(1);
        let id = captures.next;
        captures.waiting.insert(
            id,
            Waiting {
                asker,
                buffer,
                area,
            },
        );
        let flag = |on: bool| f64::from(u8::from(on));
        let Rectangle { loc, size } = area;
        self.emit(
            Kind::Capture,
            id,
            &[
                f64::from(loc.x),
                f64::from(loc.y),
                f64::from(size.w),
                f64::from(size.h),
                flag(pointer),
                flag(changed),
            ],
            &[],
        );
    }

    /// The desktop took picture `id`; none when it could not, or may not.
    pub(super) fn captured(&mut self, id: u32, pixels: Option<&[u8]>) {
        let Some(Waiting {
            asker,
            buffer,
            area,
        }) = self.captures.waiting.remove(&id)
        else {
            return;
        };
        let copied =
            buffer.is_alive() && pixels.is_some_and(|pixels| fill(&buffer, pixels).is_ok());
        let (width, height) = (area.size.w, area.size.h);
        let (high, low, nanoseconds) = now();
        match asker {
            Asker::Screencopy { frame, .. } if !copied => frame.failed(),
            Asker::Screencopy { frame, damage } => {
                frame.flags(Flags::empty());
                if damage {
                    frame.damage(0, 0, width as u32, height as u32);
                }
                frame.ready(high, low, nanoseconds);
            }
            // The screen took another size while it waited.
            Asker::Session(frame) if area != self.screen_area() => {
                frame.failed(Failure::BufferConstraints);
            }
            Asker::Session(frame) if !copied => frame.failed(Failure::Unknown),
            Asker::Session(frame) => {
                frame.transform(Transform::Normal);
                frame.damage(0, 0, width, height);
                frame.presentation_time(high, low, nanoseconds);
                super::capture_session::had_picture(&frame);
                frame.ready();
            }
        }
    }
}

impl GlobalDispatch<ZwlrScreencopyManagerV1, ()> for State {
    fn bind(
        _: &mut Self,
        _: &DisplayHandle,
        _: &Client,
        resource: New<ZwlrScreencopyManagerV1>,
        (): &(),
        init: &mut DataInit<'_, Self>,
    ) {
        init.init(resource, ());
    }

    fn can_view(client: Client, (): &()) -> bool {
        unsandboxed(&client)
    }
}

impl Dispatch<ZwlrScreencopyManagerV1, ()> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &ZwlrScreencopyManagerV1,
        request: zwlr_screencopy_manager_v1::Request,
        (): &(),
        _: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        let whole = state.screen_area();
        let (frame, pointer, area) = match request {
            zwlr_screencopy_manager_v1::Request::CaptureOutput {
                frame,
                overlay_cursor,
                ..
            } => (frame, overlay_cursor, whole),
            zwlr_screencopy_manager_v1::Request::CaptureOutputRegion {
                frame,
                overlay_cursor,
                x,
                y,
                width,
                height,
                ..
            } => {
                let scale = state.output.current_scale().fractional_scale();
                let edge = |at: i32| (f64::from(at) * scale).round() as i32;
                let (right, bottom) = (x.saturating_add(width), y.saturating_add(height));
                let part = Rectangle::<i32, Physical>::from_extremities(
                    (edge(x), edge(y)),
                    (edge(right.max(x)), edge(bottom.max(y))),
                );
                let area = part.intersection(whole).unwrap_or_default();
                (frame, overlay_cursor, area)
            }
            _ => return,
        };
        let frame = init.init(
            frame,
            Asked {
                area,
                pointer: pointer != 0,
            },
        );
        if area.is_empty() {
            frame.failed();
            return;
        }
        let (width, height) = (area.size.w as u32, area.size.h as u32);
        frame.buffer(Format::Xrgb8888, width, height, width * 4);
        if frame.version() >= 3 {
            frame.buffer_done();
        }
    }
}

impl Dispatch<ZwlrScreencopyFrameV1, Asked> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        frame: &ZwlrScreencopyFrameV1,
        request: zwlr_screencopy_frame_v1::Request,
        asked: &Asked,
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        let (buffer, damage) = match request {
            zwlr_screencopy_frame_v1::Request::Copy { buffer } => (buffer, false),
            zwlr_screencopy_frame_v1::Request::CopyWithDamage { buffer } => (buffer, true),
            _ => return,
        };
        if state.captures.waiting.values().any(
            |waiting| matches!(&waiting.asker, Asker::Screencopy { frame: other, .. } if other == frame),
        ) {
            frame.post_error(
                zwlr_screencopy_frame_v1::Error::AlreadyUsed,
                "the frame has its buffer",
            );
            return;
        }
        if !fits(&buffer, asked.area.size) {
            frame.post_error(
                zwlr_screencopy_frame_v1::Error::InvalidBuffer,
                "not the buffer that was asked for",
            );
            return;
        }
        let asker = Asker::Screencopy {
            frame: frame.clone(),
            damage,
        };
        state.capture(asker, buffer, asked.area, asked.pointer, damage);
    }

    fn destroyed(state: &mut Self, _: ClientId, frame: &ZwlrScreencopyFrameV1, _: &Asked) {
        for damage in [false, true] {
            let frame = frame.clone();
            state.captures.forget(&Asker::Screencopy { frame, damage });
        }
    }
}
