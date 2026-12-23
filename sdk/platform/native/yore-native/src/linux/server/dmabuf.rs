//! Pictures clients draw with the GPU: a buffer of theirs is a texture of
//! ours, with nothing copied.

use std::collections::HashMap;
use std::os::fd::AsRawFd;
use std::os::unix::fs::MetadataExt;
use std::rc::Rc;

use smithay::backend::allocator::dmabuf::{Dmabuf, WeakDmabuf};
use smithay::backend::allocator::Buffer;
use smithay::reexports::wayland_server::DisplayHandle;
use smithay::wayland::dmabuf::{
    DmabufFeedbackBuilder, DmabufGlobal, DmabufHandler, DmabufState, ImportNotifier,
};

use crate::linux::gl::Picture;
use crate::linux::shared::{Calls, Plane};

use super::State;

/// Clients' GPU buffers, and the textures they are while they live.
pub struct GpuBuffers {
    pub state: DmabufState,
    #[allow(dead_code)]
    global: DmabufGlobal,
    calls: Calls,
    pictures: HashMap<WeakDmabuf, Rc<Picture>>,
}

impl GpuBuffers {
    /// An error where the desktop's own drawing takes none: clients then draw
    /// in shared memory.
    pub fn start(display: &DisplayHandle) -> Result<Self, &'static str> {
        let calls = Calls::load().ok_or("EGL shares no images")?;
        let formats = calls
            .formats()
            .ok_or("EGL takes no buffers of other programs")?;
        // A software renderer has no device of its own: the card's then.
        let device = calls
            .device_file()
            .and_then(|path| std::fs::metadata(path).ok())
            .map(|node| node.rdev())
            .or_else(crate::linux::display::device)
            .ok_or("no device to name")?;
        let feedback = DmabufFeedbackBuilder::new(device, formats)
            .build()
            .map_err(|_| "no memory for the table of formats")?;
        let mut state = DmabufState::new();
        let global = state.create_global_with_default_feedback::<State>(display, &feedback);
        Ok(Self {
            state,
            global,
            calls,
            pictures: HashMap::new(),
        })
    }

    pub fn picture(&mut self, buffer: &Dmabuf) -> Result<Rc<Picture>, String> {
        let key = buffer.weak();
        if let Some(picture) = self.pictures.get(&key) {
            return Ok(picture.clone());
        }
        if buffer.y_inverted() {
            return Err("a buffer drawn upside down".into());
        }
        let planes: Vec<Plane> = buffer
            .handles()
            .zip(buffer.offsets())
            .zip(buffer.strides())
            .map(|((handle, offset), pitch)| Plane {
                descriptor: handle.as_raw_fd(),
                offset,
                pitch,
            })
            .collect();
        let size = buffer.size();
        let picture = Rc::new(
            self.calls
                .import(size.w, size.h, buffer.format(), &planes)?,
        );
        self.pictures.insert(key, picture.clone());
        Ok(picture)
    }
}

impl State {
    /// Lets go of the textures of buffers whose programs let go of them, or are
    /// gone: a game's are hundreds of megabytes.
    pub(super) fn look_after_gpu_buffers(&mut self) {
        let Some(buffers) = &mut self.gpu_buffers else {
            return;
        };
        let before = buffers.pictures.len();
        buffers.pictures.retain(|buffer, _| !buffer.is_gone());
        if buffers.pictures.len() != before {
            self.drew_beside_skia();
        }
    }
}

impl DmabufHandler for State {
    fn dmabuf_state(&mut self) -> &mut DmabufState {
        &mut self
            .gpu_buffers
            .as_mut()
            .expect("the protocol is offered only with this")
            .state
    }

    fn dmabuf_imported(&mut self, _: &DmabufGlobal, buffer: Dmabuf, notifier: ImportNotifier) {
        let taken =
            self.gpu_buffers
                .as_mut()
                .is_some_and(|buffers| match buffers.picture(&buffer) {
                    Ok(_) => true,
                    Err(error) => {
                        eprintln!("[wayland] a client's GPU buffer was not taken: {error}");
                        false
                    }
                });
        self.drew_beside_skia();
        if taken {
            let _ = notifier.successful::<State>();
        } else {
            notifier.failed();
        }
    }
}

smithay::delegate_dmabuf!(State);
