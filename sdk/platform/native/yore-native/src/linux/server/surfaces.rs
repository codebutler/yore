//! Client pictures: each surface's buffer as a GL texture, and a subsurface
//! tree as the layers the desktop draws.

use std::cell::RefCell;
use std::ffi::c_int;
use std::rc::Rc;

use smithay::backend::allocator::format::has_alpha;
use smithay::backend::renderer::utils::{CommitCounter, RendererSurfaceStateUserData, SurfaceView};
use smithay::desktop::utils::bbox_from_surface_tree;
use smithay::reexports::wayland_server::protocol::wl_buffer::WlBuffer;
use smithay::reexports::wayland_server::protocol::wl_shm::Format;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::{Buffer as BufferCoord, Logical, Point, Rectangle, Size};
use smithay::wayland::compositor::{
    RectangleKind, SurfaceAttributes, SurfaceData, TraversalAction, with_states,
    with_surface_tree_upward,
};
use smithay::wayland::dmabuf::get_dmabuf;
use smithay::wayland::shell::xdg::SurfaceCachedState;
use smithay::wayland::shm::{BufferData, with_buffer_contents};
use smithay::wayland::single_pixel_buffer::get_single_pixel_buffer;

use crate::linux::gl::{BGRA8, Picture, RGBA8};
use crate::skia::bridge::yore_skia_gl_reset_state;

use super::State;

/// One surface of a tree, as the desktop draws it.
pub struct Layer {
    picture: u32,
    opaque: bool,
    size: (c_int, c_int),
    /// The part of the picture shown, in its pixels.
    from: Rectangle<f64, BufferCoord>,
    to: Rectangle<i32, Logical>,
    /// The part of the picture that changed since it was last taken, in its
    /// pixels.
    news: Rectangle<i32, BufferCoord>,
}

impl Layer {
    pub const VALUES: usize = 16;

    pub fn values(&self) -> [f64; Self::VALUES] {
        [
            f64::from(self.picture),
            f64::from(u8::from(self.opaque)),
            f64::from(self.size.0),
            f64::from(self.size.1),
            self.from.loc.x,
            self.from.loc.y,
            self.from.size.w,
            self.from.size.h,
            f64::from(self.to.loc.x),
            f64::from(self.to.loc.y),
            f64::from(self.to.size.w),
            f64::from(self.to.size.h),
            f64::from(self.news.loc.x),
            f64::from(self.news.loc.y),
            f64::from(self.news.size.w),
            f64::from(self.news.size.h),
        ]
    }
}

/// A surface's uploaded buffer, kept with the surface.
#[derive(Default)]
struct Uploaded {
    picture: Option<Rc<Picture>>,
    number: u32,
    opaque: bool,
    commit: Option<CommitCounter>,
    /// What changed since the desktop last took it.
    news: Option<Rectangle<i32, BufferCoord>>,
}

impl Uploaded {
    /// `damage` changed; none: all of it.
    fn changed(
        &mut self,
        damage: Option<&[Rectangle<i32, BufferCoord>]>,
        size: (c_int, c_int),
    ) {
        let whole = Rectangle::from_size(size.into());
        let Some(damage) = damage else {
            self.news = Some(whole);
            return;
        };
        self.news = damage
            .iter()
            .filter_map(|rect| rect.intersection(whole))
            .chain(self.news)
            .reduce(Rectangle::merge);
    }
}

type UploadedCell = RefCell<Uploaded>;

/// The part of the tree that is the window: what its client says, within what
/// it drew; everything it drew when it says nothing.
pub fn geometry(surface: &WlSurface) -> Rectangle<i32, Logical> {
    let drawn = bbox_from_surface_tree(surface, (0, 0));
    let said = with_states(surface, |states| {
        states
            .cached_state
            .get::<SurfaceCachedState>()
            .current()
            .geometry
    });
    said.and_then(|said| said.intersection(drawn))
        .unwrap_or(drawn)
}

/// The whole of the root's own buffer, in logical pixels.
pub fn root_size(surface: &WlSurface) -> Option<(i32, i32)> {
    with_states(surface, |states| {
        view(states).map(|view| (view.dst.w, view.dst.h))
    })
}

/// How far past the left, top, right and bottom of its window (`geometry`)
/// the root takes the pointer: its input region, within its `buffer`.
pub fn reach(
    surface: &WlSurface,
    geometry: Rectangle<i32, Logical>,
    buffer: (i32, i32),
) -> [i32; 4] {
    let whole = Rectangle::from_size(buffer.into());
    let region = with_states(surface, |states| {
        let mut cached = states.cached_state.get::<SurfaceAttributes>();
        cached.current().input_region.as_ref().map(|region| {
            region
                .rects
                .iter()
                .filter(|(kind, _)| matches!(kind, RectangleKind::Add))
                .map(|(_, rect)| *rect)
                .reduce(Rectangle::merge)
                .unwrap_or_default()
        })
    });
    // One that names no region takes it everywhere.
    past(
        geometry,
        region.map_or(Some(whole), |region| region.intersection(whole)),
    )
}

fn past(window: Rectangle<i32, Logical>, region: Option<Rectangle<i32, Logical>>) -> [i32; 4] {
    let Some(region) = region else {
        return [0; 4];
    };
    let (end, last) = (region.loc + region.size, window.loc + window.size);
    [
        window.loc.x - region.loc.x,
        window.loc.y - region.loc.y,
        end.x - last.x,
        end.y - last.y,
    ]
    .map(|side| side.max(0))
}

fn view(states: &SurfaceData) -> Option<SurfaceView> {
    states
        .data_map
        .get::<RendererSurfaceStateUserData>()
        .and_then(|data| data.lock().ok().and_then(|data| data.view()))
}

/// Walks the tree from the lowest surface to the highest, each with its place
/// relative to the root.
fn walk(surface: &WlSurface, mut each: impl FnMut(&SurfaceData, Point<i32, Logical>, SurfaceView)) {
    with_surface_tree_upward(
        surface,
        Point::<i32, Logical>::default(),
        |_, states, at| match view(states) {
            Some(view) => TraversalAction::DoChildren(*at + view.offset),
            None => TraversalAction::SkipChildren,
        },
        |_, states, at| {
            if let Some(view) = view(states) {
                each(states, *at + view.offset, view);
            }
        },
        |_, _, _| true,
    );
}

/// Whether `regions`, where a client says its surface is opaque, is all of it.
/// Its picture may have alpha there all the same (a game that blends its water
/// writes it), which is not to be seen through.
fn covers(regions: &[Rectangle<i32, Logical>], size: Size<i32, Logical>) -> bool {
    Rectangle::from_size(size)
        .subtract_rects(regions.iter().copied())
        .is_empty()
}

/// Uploads every buffer of the tree that changed since it was last uploaded.
pub fn upload(surface: &WlSurface, state: &mut State) {
    let mut uploaded = false;
    walk(surface, |states, _, _| match upload_one(states, state) {
        Ok(changed) => uploaded |= changed,
        Err(error) => eprintln!("[wayland] a client picture was not shown: {error}"),
    });
    if uploaded {
        unsafe { yore_skia_gl_reset_state(state.skia) };
    }
}

/// The number the desktop asks for `picture` by.
fn number(picture: &Rc<Picture>, state: &mut State) -> u32 {
    let number = state.next_picture;
    state.next_picture = state.next_picture.wrapping_add(1).max(1);
    state
        .pictures
        .retain(|_, picture| picture.strong_count() > 0);
    state.pictures.insert(number, Rc::downgrade(picture));
    number
}

fn upload_one(states: &SurfaceData, state: &mut State) -> Result<bool, String> {
    states
        .data_map
        .insert_if_missing(|| UploadedCell::new(Uploaded::default()));
    let (Some(cell), Some(data)) = (
        states.data_map.get::<UploadedCell>(),
        states.data_map.get::<RendererSurfaceStateUserData>(),
    ) else {
        return Ok(false);
    };
    let mut kept = cell.borrow_mut();
    let data = data.lock().map_err(|error| error.to_string())?;
    let Some(buffer) = data.buffer() else {
        return Ok(false);
    };
    let commit = data.current_commit();
    if kept.commit == Some(commit) {
        return Ok(false);
    }
    let damage = data.damage_since(kept.commit);
    let regions = data.opaque_regions().unwrap_or_default();
    let said = data.view().is_some_and(|view| covers(regions, view.dst));
    let buffer: &WlBuffer = buffer;
    if let Ok(shared) = get_dmabuf(buffer) {
        let buffers = state.gpu_buffers.as_mut().ok_or("no GPU buffers here")?;
        let picture = buffers.picture(shared)?;
        let opaque = said || !has_alpha(smithay::backend::allocator::Buffer::format(shared).code);
        let size = (picture.width, picture.height);
        let same = kept.commit.is_some()
            && kept.opaque == opaque
            && kept
                .picture
                .as_ref()
                .is_some_and(|held| (held.width, held.height) == size);
        kept.changed(same.then_some(&damage[..]), size);
        if !kept
            .picture
            .as_ref()
            .is_some_and(|held| Rc::ptr_eq(held, &picture))
        {
            kept.number = number(&picture, state);
            kept.picture = Some(picture);
        }
        kept.opaque = opaque;
        kept.commit = Some(commit);
        return Ok(true);
    }
    let (width, height, format, opaque, pixel) = describe(buffer)?;
    let opaque = opaque || said;
    let mut whole = opaque != kept.opaque || pixel.is_some();
    if kept.picture.as_ref().is_none_or(|picture| {
        (picture.width, picture.height, picture.format) != (width, height, format)
    }) {
        whole = true;
        let picture = Rc::new(Picture::new(width, height, format)?);
        kept.number = number(&picture, state);
        kept.picture = Some(picture);
    }
    kept.opaque = opaque;
    kept.commit = Some(commit);
    let Some(picture) = kept.picture.clone() else {
        return Ok(false);
    };
    kept.changed((!whole).then_some(&damage[..]), (width, height));
    let all = [(0, 0, width, height)];
    let rects: Vec<_> = if whole {
        all.to_vec()
    } else {
        let bounds = Rectangle::from_size((width, height).into());
        damage
            .iter()
            .filter_map(|rect| rect.intersection(bounds))
            .map(|rect| (rect.loc.x, rect.loc.y, rect.size.w, rect.size.h))
            .collect()
    };
    if let Some(pixel) = pixel {
        unsafe { picture.upload(pixel.as_ptr().cast(), 4, &all) }?;
        return Ok(true);
    }
    with_buffer_contents(buffer, |memory, length, data| {
        let start = covered(length, data)?;
        unsafe { picture.upload(memory.add(start).cast(), data.stride, &rects) }
    })
    .map_err(|error| error.to_string())??;
    if opaque {
        picture.fill_alpha(&rects)?;
    }
    Ok(true)
}

/// Where the buffer starts in its pool, once its rows are known to fit there.
pub(super) fn covered(length: usize, data: BufferData) -> Result<usize, String> {
    let numbers = [data.offset, data.stride, data.width, data.height]
        .map(|number| usize::try_from(number).ok());
    let [Some(offset), Some(stride), Some(width), Some(height)] = numbers else {
        return Err("a negative buffer size".into());
    };
    let end = stride
        .checked_mul(height.saturating_sub(1))
        .and_then(|bytes| bytes.checked_add(width * 4))
        .and_then(|bytes| bytes.checked_add(offset));
    if stride % 4 != 0 || stride < width * 4 || end.is_none_or(|end| end > length) {
        return Err("a buffer outside its memory".into());
    }
    Ok(offset)
}

type Described = (c_int, c_int, u32, bool, Option<[u8; 4]>);

fn describe(buffer: &WlBuffer) -> Result<Described, String> {
    if let Ok(pixel) = get_single_pixel_buffer(buffer) {
        return Ok((1, 1, RGBA8, !pixel.has_alpha(), Some(pixel.rgba8888())));
    }
    with_buffer_contents(buffer, |_, _, data| {
        let (format, opaque) = match data.format {
            Format::Argb8888 => (BGRA8, false),
            Format::Xrgb8888 => (BGRA8, true),
            Format::Abgr8888 => (RGBA8, false),
            Format::Xbgr8888 => (RGBA8, true),
            other => return Err(format!("unsupported buffer format {other:?}")),
        };
        Ok((data.width, data.height, format, opaque, None))
    })
    .map_err(|_| "not a buffer this desktop can read".to_string())?
}

/// The desktop has the pictures of the tree: what changes from here on is news.
pub fn taken(surface: &WlSurface) {
    walk(surface, |states, _, _| {
        if let Some(kept) = states.data_map.get::<UploadedCell>() {
            kept.borrow_mut().news = None;
        }
    });
}

/// The tree's layers, lowest first, relative to its window geometry.
pub fn layers(surface: &WlSurface, state: &mut State) -> Vec<Layer> {
    upload(surface, state);
    let origin = geometry(surface).loc;
    let mut out = Vec::new();
    walk(surface, |states, at, view| {
        let Some(kept) = states.data_map.get::<UploadedCell>().map(RefCell::borrow) else {
            return;
        };
        let Some(picture) = &kept.picture else {
            return;
        };
        let scale = states
            .data_map
            .get::<RendererSurfaceStateUserData>()
            .and_then(|data| data.lock().ok().map(|data| data.buffer_scale()))
            .unwrap_or(1);
        out.push(Layer {
            picture: kept.number,
            opaque: kept.opaque,
            size: (picture.width, picture.height),
            from: Rectangle::new(
                (
                    view.src.loc.x * f64::from(scale),
                    view.src.loc.y * f64::from(scale),
                )
                    .into(),
                (
                    view.src.size.w * f64::from(scale),
                    view.src.size.h * f64::from(scale),
                )
                    .into(),
            ),
            to: Rectangle::new(at - origin, view.dst),
            news: kept.news.unwrap_or_default(),
        });
    });
    out
}

const LARGEST_CURSOR: i32 = 1024;

/// A cursor surface's picture as straight RGBA, for the display's own cursor.
pub fn cursor_pixels(surface: &WlSurface) -> Option<(i32, i32, Vec<u8>)> {
    with_states(surface, |states| {
        let data = states.data_map.get::<RendererSurfaceStateUserData>()?;
        let data = data.lock().ok()?;
        let buffer: &WlBuffer = data.buffer()?;
        with_buffer_contents(buffer, |memory, length, data| {
            let start = covered(length, data).ok()?;
            let swap = matches!(data.format, Format::Argb8888 | Format::Xrgb8888);
            let opaque = matches!(data.format, Format::Xrgb8888 | Format::Xbgr8888);
            if !swap && !matches!(data.format, Format::Abgr8888 | Format::Xbgr8888) {
                return None;
            }
            // No display takes a larger one, and it is copied out whole.
            if data.width.max(data.height) > LARGEST_CURSOR {
                return None;
            }
            let mut out = Vec::with_capacity((data.width * data.height * 4) as usize);
            for y in 0..data.height {
                for x in 0..data.width {
                    let at = start + (y * data.stride + x * 4) as usize;
                    let mut pixel = [0u8; 4];
                    unsafe {
                        std::ptr::copy_nonoverlapping(memory.add(at), pixel.as_mut_ptr(), 4);
                    }
                    if swap {
                        pixel.swap(0, 2);
                    }
                    if opaque {
                        pixel[3] = 255;
                    }
                    let alpha = u32::from(pixel[3]);
                    if alpha != 0 && alpha != 255 {
                        for channel in &mut pixel[..3] {
                            *channel =
                                ((u32::from(*channel) * 255 + alpha / 2) / alpha).min(255) as u8;
                        }
                    }
                    out.extend_from_slice(&pixel);
                }
            }
            Some((data.width, data.height, out))
        })
        .ok()?
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_is_reached_by_as_much_of_its_shadow_as_takes_the_pointer() {
        let rect = |x, y, w, h| Rectangle::new((x, y).into(), (w, h).into());
        let window = rect(26, 23, 1280, 810);
        assert_eq!(past(window, Some(rect(16, 13, 1300, 830))), [10; 4]);
        assert_eq!(past(window, Some(rect(0, 0, 1332, 862))), [26, 23, 26, 29]);
        // Less than its window, or nothing at all.
        assert_eq!(past(window, Some(rect(30, 30, 10, 10))), [0; 4]);
        assert_eq!(past(window, None), [0; 4]);
    }

    #[test]
    fn a_surface_is_opaque_when_its_client_says_so_of_all_of_it() {
        let rect = |x, y, w, h| Rectangle::new((x, y).into(), (w, h).into());
        let size = (640, 400).into();
        assert!(covers(&[rect(0, 0, 640, 400)], size));
        assert!(covers(
            &[rect(0, 0, 640, 100), rect(0, 100, 640, 300)],
            size
        ));
        // Rounded corners, or nothing said.
        assert!(!covers(&[rect(0, 8, 640, 392), rect(8, 0, 624, 8)], size));
        assert!(!covers(&[], size));
    }
}
