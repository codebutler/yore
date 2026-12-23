//! One screen: a connector lit by a CRTC, the EGL surface its frames are
//! drawn on, and the frames the hardware has now and next.

use std::ffi::c_void;
use std::os::fd::AsRawFd;

use smithay::backend::allocator::Fourcc;
use smithay::backend::allocator::gbm::GbmBuffer;
use smithay::backend::drm::gbm::{GbmFramebuffer, framebuffer_from_bo};
use smithay::backend::drm::{
    DrmDevice, DrmDeviceFd, DrmError, DrmSurface, PlaneConfig, PlaneState,
};
use smithay::reexports::drm::control::{
    Device as ControlDevice, Mode, ModeTypeFlags, connector, crtc,
};
use smithay::reexports::gbm::{
    AsRaw, BufferObject, BufferObjectFlags, Device as GbmDevice, Surface as GbmSurface,
};
use smithay::utils::{Rectangle, Transform};

use crate::linux::gl::{self, Output, Region};

use super::egl::Egl;
use super::layout::{Choice, Place};
use super::trouble::{Trouble, pick};

/// What a connector says of the screen on it.
#[derive(Clone)]
pub struct Monitor {
    /// The connector's name (`eDP-1`), which is the screen's in the settings.
    pub name: String,
    pub make: String,
    pub model: String,
    pub millimetres: Option<(u32, u32)>,
    pub modes: Vec<Mode>,
}

/// A mode's rate in millihertz.
pub fn refresh(mode: &Mode) -> u32 {
    let (across, down) = (u64::from(mode.hsync().2), u64::from(mode.vsync().2));
    if across == 0 || down == 0 {
        return mode.vrefresh() * 1000;
    }
    let mut rate = u64::from(mode.clock()) * 1_000_000 / across;
    rate = (rate + down / 2) / down;
    let vscan = u64::from(mode.vscan().max(1));
    (rate / vscan) as u32
}

/// The maker's code and the product's name in a screen's EDID.
fn identity(edid: &[u8]) -> (String, String) {
    if edid.len() < 128 {
        return (String::new(), String::new());
    }
    let id = u16::from_be_bytes([edid[8], edid[9]]);
    let make: String = [id >> 10, id >> 5, id]
        .iter()
        .map(|letter| char::from(b'@' + (letter & 31) as u8))
        .collect();
    // Four descriptors of 18 bytes; 0xfc is the product's name.
    let model = edid[54..126]
        .chunks_exact(18)
        .find(|block| block[..4] == [0, 0, 0, 0xfc])
        .map(|block| String::from_utf8_lossy(&block[5..]).trim().to_string())
        .unwrap_or_default();
    (make, model)
}

fn edid(device: &DrmDeviceFd, connector: connector::Handle) -> Vec<u8> {
    let Ok(properties) = device.get_properties(connector) else {
        return Vec::new();
    };
    let (handles, values) = properties.as_props_and_values();
    for (&handle, &value) in handles.iter().zip(values) {
        if device
            .get_property(handle)
            .is_ok_and(|info| info.name() == c"EDID")
        {
            return device.get_property_blob(value).unwrap_or_default();
        }
    }
    Vec::new()
}

impl Monitor {
    pub fn read(device: &DrmDeviceFd, info: &connector::Info) -> Self {
        let (make, model) = identity(&edid(device, info.handle()));
        Self {
            name: format!("{}-{}", info.interface().as_str(), info.interface_id()),
            make,
            model,
            millimetres: info.size().filter(|&(w, h)| w > 0 && h > 0),
            modes: info.modes().to_vec(),
        }
    }

    /// The mode the user chose, or the screen's own. When the hardware `refused`
    /// some, one it did not: the one the screen had `before`, or its own.
    pub fn mode(&self, choice: &Choice, before: Option<&Mode>, refused: &[Mode]) -> Option<Mode> {
        let chosen = || {
            let (width, height) = (choice.width?, choice.height?);
            self.modes
                .iter()
                .filter(|mode| {
                    (u32::from(mode.size().0), u32::from(mode.size().1)) == (width, height)
                })
                .min_by_key(|mode| match choice.refresh {
                    Some(wanted) => refresh(mode).abs_diff(wanted),
                    None => u32::MAX - refresh(mode),
                })
        };
        // The kernel's command line (`video=`) before the screen.
        let own = |wanted: ModeTypeFlags| {
            self.modes
                .iter()
                .find(|mode| mode.mode_type().contains(wanted))
        };
        let wanted = [
            chosen(),
            before.filter(|mode| !refused.is_empty() && self.modes.contains(mode)),
            own(ModeTypeFlags::USERDEF),
            own(ModeTypeFlags::PREFERRED),
            self.modes.first(),
        ];
        pick(wanted.map(Option::<&Mode>::copied), refused)
    }
}

/// Whether the hardware refuses a mode with `error`. A session that has lost
/// the screens to another is refused everything, and hears of it later.
fn is_of_mode(error: &DrmError, device: &DrmDeviceFd) -> bool {
    let of_mode = match error {
        DrmError::TestFailed(_) | DrmError::ModeNotSuitable(_) => true,
        DrmError::Access(error) => matches!(
            error.source.raw_os_error(),
            Some(libc::EINVAL | libc::ENOSPC | libc::ERANGE)
        ),
        _ => false,
    };
    of_mode && is_master(device)
}

/// Whether the screens are this session's, as libdrm's `drmIsMaster` asks: only
/// their master is told that the magic number is wrong.
fn is_master(device: &DrmDeviceFd) -> bool {
    // `DRM_IOCTL_AUTH_MAGIC`, of a `struct drm_auth`.
    const AUTH_MAGIC: u32 = 0x4004_6411;
    let magic = 0_u32;
    let answer = unsafe { libc::ioctl(device.as_raw_fd(), AUTH_MAGIC as _, &raw const magic) };
    answer == 0 || std::io::Error::last_os_error().raw_os_error() != Some(libc::EACCES)
}

/// A picture the hardware shows, or is about to: the framebuffer goes before
/// the buffer it is of.
struct Frame {
    _framebuffer: GbmFramebuffer,
    _buffer: GbmBuffer,
}

/// The EGL surface goes before the GBM one it is on.
struct Target {
    egl: *const Egl,
    surface: *mut c_void,
    native: GbmSurface<()>,
}

impl Drop for Target {
    fn drop(&mut self) {
        // Safety: the display drops its screens before its EGL.
        unsafe { (*self.egl).destroy_surface(self.surface) };
    }
}

/// The cursor as DRM wants it: premultiplied BGRA rows.
pub struct Cursor {
    pub pixels: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub hotspot: (i32, i32),
    /// Another picture has another number.
    pub revision: u32,
}

pub struct Screen {
    pub monitor: Monitor,
    pub connector: connector::Handle,
    pub crtc: crtc::Handle,
    pub mode: Mode,
    pub place: Place,
    // Held in the order they are let go: frames, the target, then the CRTC.
    front: Option<Frame>,
    next: Option<Frame>,
    target: Target,
    surface: DrmSurface,
    device: DrmDeviceFd,
    /// A frame is on its way to the screen.
    pub pending: bool,
    pub trouble: Trouble,
    /// The last frame was refused for the mode it was in.
    pub mode_refused: bool,
    cursor: Option<BufferObject<()>>,
    cursor_revision: u32,
}

impl Screen {
    #[allow(clippy::too_many_arguments)]
    pub fn light(
        drm: &mut DrmDevice,
        gbm: &GbmDevice<DrmDeviceFd>,
        egl: &Egl,
        monitor: Monitor,
        connector: connector::Handle,
        crtc: crtc::Handle,
        mode: Mode,
        place: Place,
    ) -> Result<Self, String> {
        let surface = drm
            .create_surface(crtc, mode, &[connector])
            .map_err(|error| format!("{}: {error}", monitor.name))?;
        let (width, height) = mode.size();
        let format = Fourcc::try_from(egl.format).map_err(|error| error.to_string())?;
        let native = gbm
            .create_surface::<()>(
                u32::from(width),
                u32::from(height),
                format,
                BufferObjectFlags::SCANOUT | BufferObjectFlags::RENDERING,
            )
            .map_err(|error| format!("{}: no buffers: {error}", monitor.name))?;
        let target = Target {
            egl,
            // Safety: `Target` drops the EGL surface before `native`.
            surface: unsafe { egl.create_surface(native.as_raw_mut().cast()) }?,
            native,
        };
        Ok(Self {
            monitor,
            connector,
            crtc,
            mode,
            place,
            front: None,
            next: None,
            target,
            surface,
            device: drm.device_fd().clone(),
            pending: false,
            trouble: Trouble::default(),
            mode_refused: false,
            cursor: None,
            cursor_revision: 0,
        })
    }

    pub fn vrr(&self) -> bool {
        self.surface.vrr_enabled()
    }

    pub fn use_vrr(&self, on: bool) {
        if on != self.vrr()
            && let Err(error) = self.surface.use_vrr(on)
        {
            eprintln!("[display] {}: variable refresh: {error}", self.monitor.name);
        }
    }

    /// Draws this screen's part of the desktop's picture, `scale` pixels to a
    /// logical one, and sends it to the hardware.
    pub fn show(&mut self, egl: &Egl, picture: &Output, scale: f64) -> Result<(), String> {
        egl.make_current(Some(self.target.surface))?;
        let pixels = |value: i32| (f64::from(value) * scale).round() as i32;
        let (width, height) = self.mode.size();
        let (width, height) = (i32::from(width), i32::from(height));
        let place = &self.place;
        // Drawn at this screen's own scale it is shown pixel for pixel.
        let (part_width, part_height) = if place.scale == scale {
            (width, height)
        } else {
            (pixels(place.width), pixels(place.height))
        };
        picture.blit_region(Region {
            x: pixels(place.x),
            y: pixels(place.y),
            width: part_width,
            height: part_height,
            to: (width, height),
        })?;
        // A software renderer's buffer is copied as it is at the flip, with no
        // fence to wait on: a frame still being drawn would show torn.
        if gl::is_software() {
            gl::finish()?;
        }
        egl.swap(self.target.surface)?;
        // Safety: the surface was swapped just now, on this thread.
        let front = unsafe { self.target.native.lock_front_buffer() }
            .map_err(|error| format!("{}: no frame: {error}", self.monitor.name))?;
        let buffer = GbmBuffer::from_bo(front, false);
        let framebuffer = framebuffer_from_bo(&self.device, &buffer, true)
            .map_err(|error| format!("{}: {error}", self.monitor.name))?;
        let plane = PlaneState {
            handle: self.surface.plane(),
            config: Some(PlaneConfig {
                src: Rectangle::from_size((f64::from(width), f64::from(height)).into()),
                dst: Rectangle::from_size((width, height).into()),
                transform: Transform::Normal,
                alpha: 1.0,
                damage_clips: None,
                fb: *framebuffer.as_ref(),
                fence: None,
            }),
        };
        let sent = if self.surface.commit_pending() {
            self.surface.commit([plane].into_iter(), true)
        } else {
            self.surface.page_flip([plane].into_iter(), true)
        };
        self.mode_refused = sent
            .as_ref()
            .is_err_and(|error| is_of_mode(error, &self.device));
        sent.map_err(|error| format!("{}: {error}", self.monitor.name))?;
        self.next = Some(Frame {
            _framebuffer: framebuffer,
            _buffer: buffer,
        });
        self.pending = true;
        Ok(())
    }

    /// The hardware shows the frame it was sent.
    pub fn shown(&mut self) {
        if let Some(next) = self.next.take() {
            self.front = Some(next);
        }
        self.pending = false;
    }

    /// The seat came back: what the CRTC was left with is another's.
    pub fn reset(&mut self) {
        self.next = None;
        self.pending = false;
        self.trouble.forget();
        self.cursor_revision = 0;
        if let Err(error) = self.surface.reset_state() {
            eprintln!("[display] {}: {error}", self.monitor.name);
        }
    }

    /// Turns the screen dark; the next frame lights it again. The hardware
    /// still says so when it has the frame sent last.
    pub fn darken(&mut self) {
        if let Err(error) = self.surface.clear() {
            eprintln!("[display] {}: {error}", self.monitor.name);
        }
    }

    /// The screen may be drawn on again: a frame from before it was dark, if it
    /// was never heard of, is not waited for.
    pub fn wake(&mut self) {
        self.next = None;
        self.pending = false;
        self.trouble.forget();
    }

    /// Puts the cursor plane where the pointer is, or takes it away.
    pub fn point(
        &mut self,
        gbm: &GbmDevice<DrmDeviceFd>,
        limits: (u32, u32),
        cursor: Option<&Cursor>,
        (x, y): (f64, f64),
    ) -> Result<(), String> {
        let place = &self.place;
        let near = 128.0;
        let cursor = cursor.filter(|_| {
            x > f64::from(place.x) - near
                && y > f64::from(place.y) - near
                && x < f64::from(place.x + place.width) + near
                && y < f64::from(place.y + place.height) + near
        });
        let Some(cursor) = cursor else {
            if self.cursor.take().is_some() || self.cursor_revision != 0 {
                self.cursor_revision = 0;
                #[allow(deprecated)]
                let _ = self
                    .device
                    .set_cursor2(self.crtc, None::<&BufferObject<()>>, (0, 0));
            }
            return Ok(());
        };
        let times = (place.scale.round() as u32).max(1);
        let hotspot = (
            cursor.hotspot.0 * times as i32,
            cursor.hotspot.1 * times as i32,
        );
        if self.cursor_revision != cursor.revision {
            let buffer = cursor_buffer(gbm, limits, cursor, times)
                .map_err(|error| format!("cursor: {error}"))?;
            #[allow(deprecated)]
            self.device
                .set_cursor2(self.crtc, Some(&buffer), hotspot)
                .or_else(|_| self.device.set_cursor(self.crtc, Some(&buffer)))
                .map_err(|error| format!("cursor: {error}"))?;
            self.cursor = Some(buffer);
            self.cursor_revision = cursor.revision;
        }
        let at = |value: f64, from: i32, hot: i32| {
            ((value - f64::from(from)) * place.scale).round() as i32 - hot
        };
        #[allow(deprecated)]
        self.device
            .move_cursor(
                self.crtc,
                (at(x, place.x, hotspot.0), at(y, place.y, hotspot.1)),
            )
            .map_err(|error| format!("cursor: {error}"))
    }
}

/// The cursor's picture, each pixel `times` as large, in the top left of a
/// buffer of the one size the hardware takes.
fn cursor_buffer(
    gbm: &GbmDevice<DrmDeviceFd>,
    (width, height): (u32, u32),
    cursor: &Cursor,
    times: u32,
) -> std::io::Result<BufferObject<()>> {
    let mut buffer = gbm.create_buffer_object::<()>(
        width,
        height,
        Fourcc::Argb8888,
        BufferObjectFlags::CURSOR | BufferObjectFlags::WRITE,
    )?;
    let stride = buffer.stride() as usize;
    let mut rows = vec![0; stride * height as usize];
    for y in 0..(cursor.height * times).min(height) {
        for x in 0..(cursor.width * times).min(width) {
            let from = ((y / times * cursor.width + x / times) * 4) as usize;
            let to = y as usize * stride + x as usize * 4;
            rows[to..to + 4].copy_from_slice(&cursor.pixels[from..from + 4]);
        }
    }
    buffer.write(&rows)?;
    Ok(buffer)
}

#[cfg(test)]
mod tests {
    use super::identity;

    #[test]
    fn a_screen_is_named_by_its_edid() {
        let mut edid = vec![0; 128];
        // "RHT": three five-bit letters.
        edid[8..10].copy_from_slice(&[0x49, 0x14]);
        edid[72..76].copy_from_slice(&[0, 0, 0, 0xfc]);
        edid[77..90].copy_from_slice(b"QEMU Monitor\n");
        assert_eq!(
            identity(&edid),
            ("RHT".to_string(), "QEMU Monitor".to_string())
        );
        assert_eq!(identity(&[]), (String::new(), String::new()));
    }
}
