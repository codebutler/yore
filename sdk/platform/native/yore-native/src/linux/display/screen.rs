//! One screen: a connector lit by a CRTC, the EGL surface its frames are
//! drawn on, and the frames the hardware has now and next.

use std::ffi::{CStr, c_void};
use std::os::fd::AsRawFd;

use smithay::backend::allocator::Fourcc;
use smithay::backend::allocator::gbm::GbmBuffer;
use smithay::backend::drm::gbm::{GbmFramebuffer, framebuffer_from_bo};
use smithay::backend::drm::{
    DrmDevice, DrmDeviceFd, DrmError, DrmSurface, PlaneConfig, PlaneState,
};
use smithay::reexports::drm::control::{
    Device as ControlDevice, Mode, ModeTypeFlags, PlaneType, ResourceHandle, connector, crtc,
    property,
};
use smithay::reexports::gbm::{
    AsRaw, BufferObject, BufferObjectFlags, Device as GbmDevice, Surface as GbmSurface,
};
use smithay::utils::{Rectangle, Transform};

use crate::linux::gl::{self, Output, Region};

use super::egl::Egl;
use super::layout::{Choice, Place};
use super::pointer::{Area, Cursor, Painter, touches};
use super::trouble::{Trouble, pick};
use super::turn::Turn;

/// What a connector says of the screen on it.
#[derive(Clone)]
pub struct Monitor {
    /// The connector's name (`eDP-1`), which is the screen's in the settings.
    pub name: String,
    pub make: String,
    pub model: String,
    pub millimetres: Option<(u32, u32)>,
    pub modes: Vec<Mode>,
    /// How its picture has to be turned to stand upright where the panel is
    /// mounted on its side.
    pub mounted: Turn,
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

/// A property of a connector or a plane by its name, and its value.
fn property(
    device: &DrmDeviceFd,
    of: impl ResourceHandle,
    name: &CStr,
) -> Option<(property::Info, property::RawValue)> {
    let properties = device.get_properties(of).ok()?;
    let (handles, values) = properties.as_props_and_values();
    handles.iter().zip(values).find_map(|(&handle, &value)| {
        let info = device.get_property(handle).ok()?;
        (info.name() == name).then_some((info, value))
    })
}

fn edid(device: &DrmDeviceFd, connector: connector::Handle) -> Vec<u8> {
    property(device, connector, c"EDID")
        .and_then(|(_, blob)| device.get_property_blob(blob).ok())
        .unwrap_or_default()
}

fn mounted(device: &DrmDeviceFd, connector: connector::Handle) -> Turn {
    let up = property(device, connector, c"panel orientation").and_then(|(info, value)| match info
        .value_type()
        .convert_value(value)
    {
        property::Value::Enum(side) => side?.name().to_str().ok().map(Turn::mounted),
        _ => None,
    });
    up.unwrap_or_default()
}

impl Monitor {
    /// Whether it is a part of the computer.
    pub fn is_built_in(&self) -> bool {
        ["eDP-", "LVDS-", "DSI-", "DPI-"]
            .iter()
            .any(|kind| self.name.starts_with(kind))
    }

    pub fn read(device: &DrmDeviceFd, info: &connector::Info) -> Self {
        let (make, model) = identity(&edid(device, info.handle()));
        Self {
            name: format!("{}-{}", info.interface().as_str(), info.interface_id()),
            make,
            model,
            millimetres: info.size().filter(|&(w, h)| w > 0 && h > 0),
            modes: info.modes().to_vec(),
            mounted: mounted(device, info.handle()),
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

/// The CRTC that lights a connector now, whoever had it do so.
pub fn lit_by(device: &DrmDeviceFd, info: &connector::Info) -> Option<crtc::Handle> {
    device.get_encoder(info.current_encoder()?).ok()?.crtc()
}

/// A plane that shows a buffer now, whoever put it there.
struct Shown<P, C> {
    plane: P,
    crtc: Option<C>,
    /// A `PlaneType`.
    kind: u64,
}

/// Whether one of the planes `shown` lies over a picture that is `drawn`, each
/// on its CRTC with its plane. A chip may have several primary planes for one
/// CRTC, and another program may have used one the desktop does not.
fn lies_over<P: PartialEq, C: PartialEq>(shown: &[Shown<P, C>], drawn: &[(C, P)]) -> bool {
    shown.iter().any(|each| {
        if each.kind == PlaneType::Primary as u64 {
            return drawn
                .iter()
                .any(|(crtc, plane)| each.crtc.as_ref() == Some(crtc) && each.plane != *plane);
        }
        each.kind == PlaneType::Overlay as u64
    })
}

/// Whether something another program left lies over the picture of one of the
/// `screens`.
pub fn is_covered(device: &DrmDeviceFd, screens: &[Screen]) -> bool {
    let shown: Vec<_> = device
        .plane_handles()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|plane| {
            let info = device.get_plane(plane).ok()?;
            info.framebuffer()?;
            let (_, kind) = property(device, plane, c"type")?;
            Some(Shown {
                plane,
                crtc: info.crtc(),
                kind,
            })
        })
        .collect();
    let drawn: Vec<_> = screens
        .iter()
        .map(|screen| (screen.crtc, screen.surface.plane()))
        .collect();
    lies_over(&shown, &drawn)
}

/// Whether every screen that is `lit` is to go on as it is. The hardware refuses
/// a frame for one while another is still on its CRTC.
pub fn goes_on<T: PartialEq>(lit: &[T], wanted: &[T]) -> bool {
    lit.iter().all(|each| wanted.contains(each))
}

/// A picture the hardware shows, or is about to: the framebuffer goes before
/// the buffer it is of.
struct Frame {
    framebuffer: GbmFramebuffer,
    _buffer: GbmBuffer,
}

impl Frame {
    /// Leaves the picture on the screen when the framebuffer goes, which would
    /// turn the screen off else.
    fn stay(&self, device: &DrmDeviceFd) -> std::io::Result<()> {
        // `DRM_IOCTL_MODE_CLOSEFB` (Linux 6.8), of a `struct drm_mode_closefb`.
        const CLOSE_FB: u32 = 0xC008_64D0;
        let number = u32::from(*self.framebuffer.as_ref());
        let mut close = [number, 0_u32];
        let answer = unsafe { libc::ioctl(device.as_raw_fd(), CLOSE_FB as _, &raw mut close) };
        if answer == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }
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

/// What a flip brings to a screen: the pointer somewhere else over the same
/// picture, or another picture.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum News {
    Pointer,
    Picture,
}

/// The flip on its way to a screen, and what the one after it has to bring.
#[derive(Default)]
pub struct Flips {
    sent: Option<News>,
    owed: Option<News>,
}

impl Flips {
    pub fn owe(&mut self, news: News) {
        self.owed = self.owed.max(Some(news));
    }

    /// Whether there is something to send, and the screen can take it.
    pub fn is_due(&self) -> bool {
        self.sent.is_none() && self.owed.is_some()
    }

    fn send(&mut self) {
        self.sent = self.owed.take();
    }

    fn land(&mut self) {
        self.sent = None;
    }

    /// Whether one is on its way.
    pub fn is_sent(&self) -> bool {
        self.sent.is_some()
    }

    /// Whether a picture has yet to reach the screen: the desktop draws no
    /// other until it has. A pointer on its way holds nothing up.
    pub fn has_picture(&self) -> bool {
        self.sent.max(self.owed) == Some(News::Picture)
    }
}

/// The plane's cursor may be another program's.
const UNKNOWN: u32 = u32::MAX;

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
    pub flips: Flips,
    pub trouble: Trouble,
    /// It has had no frame since it was dark, or showed another's.
    pub is_new: bool,
    /// The last frame was refused for the mode it was in.
    pub mode_refused: bool,
    /// The cursor on the hardware's plane, and its number (0: none).
    cursor: Option<BufferObject<()>>,
    cursor_revision: u32,
    /// The pointer as it is drawn in the last picture sent: its place and its
    /// number.
    drawn: Option<(Area, u32)>,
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
            flips: Flips::default(),
            trouble: Trouble::default(),
            is_new: true,
            mode_refused: false,
            cursor: None,
            cursor_revision: UNKNOWN,
            drawn: None,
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

    /// The screen is somewhere else in the desktop, or shows it otherwise.
    pub fn put(&mut self, place: Place) {
        if self.place != place {
            self.cursor_revision = UNKNOWN;
            self.place = place;
        }
    }

    pub fn is_turned(&self) -> bool {
        self.place.turn != Turn::default()
    }

    /// The size of its picture as it is seen: upright.
    fn upright(&self) -> (i32, i32) {
        self.place.turn.size(self.pixels())
    }

    fn pixels(&self) -> (i32, i32) {
        let (width, height) = self.mode.size();
        (i32::from(width), i32::from(height))
    }

    /// The pointer that belongs in this screen's picture.
    fn pointer(&self, cursor: Option<&Cursor>, at: (f64, f64)) -> Option<(Area, u32)> {
        cursor
            .map(|cursor| (cursor.area(&self.place, at), cursor.revision))
            .filter(|(area, _)| touches(*area, self.upright()))
    }

    /// Has the next picture drawn with `cursor` in it, or with none.
    pub fn draw_pointer(&mut self, cursor: Option<&Cursor>, at: (f64, f64)) {
        if self.pointer(cursor, at) != self.drawn {
            self.flips.owe(News::Pointer);
        }
    }

    /// Draws this screen's part of the desktop's picture, `scale` pixels to a
    /// logical one, with the pointer over it if there is one to draw, and
    /// sends it to the hardware. A screen that is turned needs the painter.
    pub fn show(
        &mut self,
        egl: &Egl,
        picture: &Output,
        scale: f64,
        painter: Option<&Painter>,
        pointer: Option<(&Cursor, (f64, f64))>,
    ) -> Result<(), String> {
        self.flips.send();
        let sent = self.send(egl, picture, scale, painter, pointer);
        if sent.is_err() {
            self.flips.land();
        }
        sent
    }

    fn send(
        &mut self,
        egl: &Egl,
        picture: &Output,
        scale: f64,
        painter: Option<&Painter>,
        pointer: Option<(&Cursor, (f64, f64))>,
    ) -> Result<(), String> {
        egl.make_current(Some(self.target.surface))?;
        let pixels = |value: i32| (f64::from(value) * scale).round() as i32;
        let (width, height) = self.upright();
        let place = &self.place;
        // Drawn at this screen's own scale it is shown pixel for pixel.
        let (part_width, part_height) = if place.scale == scale {
            (width, height)
        } else {
            (pixels(place.width), pixels(place.height))
        };
        let part = Region {
            x: pixels(place.x),
            y: pixels(place.y),
            width: part_width,
            height: part_height,
            to: (width, height),
        };
        let turn = place.turn;
        if turn == Turn::default() {
            picture.blit_region(part)?;
        } else {
            gl::draw_on_surface()?;
            painter
                .ok_or("nothing can turn the picture")?
                .fill(picture, part, turn)?;
        }
        self.drawn = pointer
            .filter(|_| painter.is_some())
            .and_then(|(cursor, at)| self.pointer(Some(cursor), at));
        if let (Some(painter), Some((area, _))) = (painter, self.drawn) {
            painter.draw(area, (width, height), turn)?;
        }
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
        let (width, height) = self.pixels();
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
        let sent = if self.is_new || self.surface.commit_pending() {
            self.surface.commit([plane].into_iter(), true)
        } else {
            self.surface.page_flip([plane].into_iter(), true)
        };
        self.mode_refused = sent
            .as_ref()
            .is_err_and(|error| is_of_mode(error, &self.device));
        sent.map_err(|error| format!("{}: {error}", self.monitor.name))?;
        self.is_new = false;
        self.next = Some(Frame {
            framebuffer,
            _buffer: buffer,
        });
        Ok(())
    }

    /// The hardware shows the frame it was sent.
    pub fn shown(&mut self) {
        if let Some(next) = self.next.take() {
            self.front = Some(next);
        }
        self.flips.land();
    }

    /// The seat came back: what the CRTC was left with is another's.
    pub fn reset(&mut self) {
        self.next = None;
        self.flips = Flips::default();
        self.trouble.forget();
        self.is_new = true;
        self.cursor_revision = UNKNOWN;
        if let Err(error) = self.surface.reset_state() {
            eprintln!("[display] {}: {error}", self.monitor.name);
        }
    }

    /// Its picture stays when the screen is let go. On a kernel that knows no
    /// such thing it does while the device is `held` open, if nobody takes the
    /// framebuffer away.
    pub fn stay(&mut self, held: bool) {
        for frame in self.front.take().into_iter().chain(self.next.take()) {
            match frame.stay(&self.device) {
                Ok(()) => {}
                Err(_) if held => std::mem::forget(frame),
                Err(error) => {
                    eprintln!("[display] {}: its picture goes: {error}", self.monitor.name);
                }
            }
        }
    }

    /// Turns the screen dark; the next frame lights it again. The hardware
    /// still says so when it has the frame sent last. A pointer that moves
    /// meanwhile waits for that frame.
    pub fn darken(&mut self) {
        self.is_new = true;
        if let Err(error) = self.surface.clear() {
            eprintln!("[display] {}: {error}", self.monitor.name);
        }
    }

    /// The screen may be drawn on again: a frame from before it was dark, if it
    /// was never heard of, is not waited for.
    pub fn wake(&mut self) {
        self.is_new = true;
        self.next = None;
        self.flips = Flips::default();
        self.cursor_revision = UNKNOWN;
        self.trouble.forget();
    }

    /// Puts the cursor plane where the pointer is, or takes it away. It waits
    /// for the first frame: a screen that is dark may refuse it.
    pub fn point(
        &mut self,
        gbm: &GbmDevice<DrmDeviceFd>,
        limits: (u32, u32),
        cursor: Option<&Cursor>,
        (x, y): (f64, f64),
    ) -> Result<(), String> {
        if self.is_new {
            return Ok(());
        }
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
        if self.cursor_revision != cursor.revision {
            let turned = cursor.turned(place.turn);
            let times = Cursor::times(place.scale);
            let hotspot = (
                turned.hotspot.0 * times as i32,
                turned.hotspot.1 * times as i32,
            );
            let buffer = cursor_buffer(gbm, limits, &turned, times)
                .map_err(|error| format!("cursor: {error}"))?;
            #[allow(deprecated)]
            self.device
                .set_cursor2(self.crtc, Some(&buffer), hotspot)
                .or_else(|_| self.device.set_cursor(self.crtc, Some(&buffer)))
                .map_err(|error| format!("cursor: {error}"))?;
            self.cursor = Some(buffer);
            self.cursor_revision = cursor.revision;
        }
        let (left, top, ..) = place.turn.area(cursor.area(place, (x, y)), self.upright());
        #[allow(deprecated)]
        self.device
            .move_cursor(self.crtc, (left, top))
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
    use super::{Flips, News, PlaneType, Shown, goes_on, identity, lies_over};

    #[test]
    fn a_screen_that_another_lit_goes_on_only_as_it_is() {
        // Connectors, and the CRTCs that light them.
        let wanted = [(1, 10), (2, 11)];
        assert!(goes_on(&[], &wanted));
        assert!(goes_on(&[(2, 11)], &wanted));
        assert!(goes_on(&[(2, 11), (1, 10)], &wanted));
        // It is to be lit by another, is to be dark, or shares one.
        assert!(!goes_on(&[(1, 11)], &wanted));
        assert!(!goes_on(&[(1, 10), (3, 12)], &wanted));
        assert!(!goes_on(&[(1, 10), (3, 10)], &wanted));
    }

    #[test]
    fn what_another_program_left_on_a_plane_covers_a_picture() {
        // A chip whose primary planes, 1 to 4, each fit both of its CRTCs.
        let on = |plane, crtc, kind: PlaneType| Shown {
            plane,
            crtc: Some(crtc),
            kind: kind as u64,
        };
        let drawn = [(10, 1), (11, 2)];
        assert!(!lies_over(&[], &drawn));
        // The planes the desktop draws with: its first frame takes their place.
        assert!(!lies_over(
            &[on(1, 10, PlaneType::Primary), on(2, 11, PlaneType::Primary)],
            &drawn
        ));
        assert!(lies_over(&[on(3, 10, PlaneType::Primary)], &drawn));
        assert!(lies_over(
            &[on(1, 11, PlaneType::Primary), on(2, 10, PlaneType::Primary)],
            &drawn
        ));
        // On a CRTC that lights none of the desktop's screens.
        assert!(!lies_over(&[on(3, 12, PlaneType::Primary)], &drawn));
        assert!(lies_over(&[on(5, 10, PlaneType::Overlay)], &drawn));
        assert!(!lies_over(&[on(6, 10, PlaneType::Cursor)], &drawn));
    }

    #[test]
    fn a_pointer_on_its_way_holds_no_picture_up() {
        let mut flips = Flips::default();
        flips.owe(News::Pointer);
        assert!(flips.is_due());
        flips.send();
        assert!(!flips.is_due() && !flips.has_picture());
        // A picture drawn meanwhile is the next one sent, and a pointer that
        // moves then goes with it.
        flips.owe(News::Picture);
        flips.owe(News::Pointer);
        assert!(!flips.is_due() && flips.has_picture());
        flips.land();
        assert!(flips.is_due() && flips.has_picture());
        flips.send();
        assert!(flips.has_picture());
        flips.land();
        assert!(!flips.is_due() && !flips.has_picture());
    }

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
