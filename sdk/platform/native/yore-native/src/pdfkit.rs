//! macOS PDFKit C-ABI shim exported for the native PDF worker.
//!
//! Replaces `sdk/platform/native/pdfkit/bridge.mm` with the exact same `yp_*`
//! exports (`sdk/platform/native/pdfkit/worker.ts`).

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::{LazyLock, Mutex};

use block2::StackBlock;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, Bool};
use objc2::{Encode, Encoding, RefEncode, class, msg_send};
use serde::Serialize;

const PDF_DISPLAY_BOX_MEDIA_BOX: isize = 0;
const NS_UTF8_STRING_ENCODING: usize = 4;
const NS_STRING_ENUMERATION_BY_COMPOSED_CHARACTER_SEQUENCES: usize = 2;
const NS_NOT_FOUND: isize = isize::MAX;
const CG_IMAGE_ALPHA_PREMULTIPLIED_LAST: u32 = 1;
const CG_BITMAP_BYTE_ORDER_32_BIG: u32 = 4 << 12;
const MAX_RASTER_PIXELS: f64 = 16_000_000.0;

#[repr(C)]
#[derive(Copy, Clone, Debug, Default)]
struct NSPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Default)]
struct NSSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Default)]
struct NSRect {
    origin: NSPoint,
    size: NSSize,
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Default)]
struct NSRange {
    location: usize,
    length: usize,
}

unsafe impl Encode for NSPoint {
    const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}

unsafe impl RefEncode for NSPoint {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
}

unsafe impl Encode for NSSize {
    const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}

unsafe impl RefEncode for NSSize {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
}

unsafe impl Encode for NSRect {
    const ENCODING: Encoding = Encoding::Struct("CGRect", &[NSPoint::ENCODING, NSSize::ENCODING]);
}

unsafe impl RefEncode for NSRect {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
}

unsafe impl Encode for NSRange {
    const ENCODING: Encoding = Encoding::Struct("_NSRange", &[usize::ENCODING, usize::ENCODING]);
}

unsafe impl RefEncode for NSRange {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
}

#[repr(C)]
struct CGContext {
    _private: [u8; 0],
}

unsafe impl RefEncode for CGContext {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGContext", &[]));
}

#[link(name = "PDFKit", kind = "framework")]
unsafe extern "C" {}

#[link(name = "Foundation", kind = "framework")]
unsafe extern "C" {}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: *mut c_void,
        bitmap_info: u32,
    ) -> *mut CGContext;
    fn CGContextScaleCTM(c: *mut CGContext, sx: f64, sy: f64);
    fn CGContextRelease(c: *mut CGContext);
}

struct SendObject(Retained<AnyObject>);
// PDFDocument handles are stored in a mutex-guarded registry and accessed via
// worker calls, matching bridge.mm's NSMutableDictionary store.
unsafe impl Send for SendObject {}

struct DocumentRegistry {
    next_id: u32,
    documents: HashMap<u32, SendObject>,
}

static REGISTRY: LazyLock<Mutex<DocumentRegistry>> = LazyLock::new(|| {
    Mutex::new(DocumentRegistry {
        next_id: 1,
        documents: HashMap::new(),
    })
});

#[derive(Serialize)]
struct OutlineEntry {
    title: String,
    page: Option<isize>,
    children: Vec<OutlineEntry>,
}

#[derive(Serialize)]
struct TextRun {
    text: String,
    left: f64,
    top: f64,
    width: f64,
    height: f64,
    edges: Vec<f64>,
    eol: bool,
}

fn ns_is_empty_rect(r: NSRect) -> bool {
    r.size.width <= 0.0 || r.size.height <= 0.0
}

fn ns_union_rect(a: NSRect, b: NSRect) -> NSRect {
    if ns_is_empty_rect(a) {
        return b;
    }
    if ns_is_empty_rect(b) {
        return a;
    }
    let min_x = a.origin.x.min(b.origin.x);
    let min_y = a.origin.y.min(b.origin.y);
    let max_x = (a.origin.x + a.size.width).max(b.origin.x + b.size.width);
    let max_y = (a.origin.y + a.size.height).max(b.origin.y + b.size.height);
    NSRect {
        origin: NSPoint { x: min_x, y: min_y },
        size: NSSize {
            width: max_x - min_x,
            height: max_y - min_y,
        },
    }
}

fn copy_bytes(data: &[u8], out: *mut u8, capacity: usize) -> i32 {
    let Ok(length) = i32::try_from(data.len()) else {
        return -1;
    };
    if capacity >= data.len() && !out.is_null() && !data.is_empty() {
        unsafe { std::ptr::copy_nonoverlapping(data.as_ptr(), out, data.len()) };
    }
    length
}

unsafe fn nsstring_to_bytes(value: *mut AnyObject) -> Option<Vec<u8>> {
    if value.is_null() {
        return Some(Vec::new());
    }
    let data: *mut AnyObject =
        unsafe { msg_send![value, dataUsingEncoding: NS_UTF8_STRING_ENCODING] };
    if data.is_null() {
        return None;
    }
    let length: usize = unsafe { msg_send![data, length] };
    if length == 0 {
        return Some(Vec::new());
    }
    let bytes: *const c_void = unsafe { msg_send![data, bytes] };
    if bytes.is_null() {
        return None;
    }
    Some(unsafe { std::slice::from_raw_parts(bytes.cast::<u8>(), length) }.to_vec())
}

unsafe fn nsstring_to_string(value: *mut AnyObject) -> Option<String> {
    if value.is_null() {
        return None;
    }
    let bytes = unsafe { nsstring_to_bytes(value) }?;
    String::from_utf8(bytes).ok()
}

fn get_document(id: u32) -> Option<Retained<AnyObject>> {
    let registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
    registry.documents.get(&id).map(|doc| doc.0.clone())
}

unsafe fn get_page(doc: &AnyObject, index: i32) -> Option<Retained<AnyObject>> {
    if index < 0 {
        return None;
    }
    let count: usize = unsafe { msg_send![doc, pageCount] };
    let idx = index as usize;
    if idx >= count {
        return None;
    }
    let raw: *mut AnyObject = unsafe { msg_send![doc, pageAtIndex: idx] };
    unsafe { Retained::retain(raw) }
}

unsafe fn outline_children(parent: &AnyObject, doc: &AnyObject) -> Vec<OutlineEntry> {
    let count: isize = unsafe { msg_send![parent, numberOfChildren] };
    let mut entries = Vec::with_capacity(count.max(0) as usize);
    let goto_cls = class!(PDFActionGoTo);
    for i in 0..count {
        let child: *mut AnyObject = unsafe { msg_send![parent, childAtIndex: i as usize] };
        if child.is_null() {
            continue;
        }
        let mut destination: *mut AnyObject = unsafe { msg_send![child, destination] };
        if destination.is_null() {
            let action: *mut AnyObject = unsafe { msg_send![child, action] };
            if !action.is_null() {
                let is_goto: Bool = unsafe { msg_send![action, isKindOfClass: goto_cls] };
                if is_goto.as_bool() {
                    destination = unsafe { msg_send![action, destination] };
                }
            }
        }
        let page = if !destination.is_null() {
            let page_obj: *mut AnyObject = unsafe { msg_send![destination, page] };
            if !page_obj.is_null() {
                let index: isize = unsafe { msg_send![doc, indexForPage: page_obj] };
                if index == NS_NOT_FOUND {
                    None
                } else {
                    Some(index)
                }
            } else {
                None
            }
        } else {
            None
        };
        let label: *mut AnyObject = unsafe { msg_send![child, label] };
        let title = unsafe { nsstring_to_string(label) }.unwrap_or_else(|| "Untitled".to_string());
        let children = unsafe { outline_children(&*child, doc) };
        entries.push(OutlineEntry {
            title,
            page,
            children,
        });
    }
    entries
}

/// Status 1 asks for a password; 2 means the file is invalid. A second status
/// 1 after a supplied password lets the caller ask again with retry=true.
///
/// # Safety
/// `bytes` must point to `length` readable bytes, `password` (when `has_password != 0`)
/// to `password_length` readable bytes, and `status` to a writable `i32`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yp_open(
    bytes: *const u8,
    length: usize,
    password: *const u8,
    password_length: usize,
    has_password: i32,
    status: *mut i32,
) -> u32 {
    std::panic::catch_unwind(|| {
        autoreleasepool(|_| {
            if !status.is_null() {
                unsafe { *status = 2 };
            }
            if bytes.is_null() || length == 0 || status.is_null() {
                return 0;
            }
            let data: *mut AnyObject = unsafe {
                msg_send![class!(NSData), dataWithBytes: bytes.cast::<c_void>(), length: length]
            };
            if data.is_null() {
                return 0;
            }
            let alloc: *mut AnyObject = unsafe { msg_send![class!(PDFDocument), alloc] };
            let raw_doc: *mut AnyObject = unsafe { msg_send![alloc, initWithData: data] };
            let Some(doc) = (unsafe { Retained::from_raw(raw_doc) }) else {
                return 0;
            };
            let locked: Bool = unsafe { msg_send![&*doc, isLocked] };
            if locked.as_bool() {
                if has_password == 0 {
                    unsafe { *status = 1 };
                    return 0;
                }
                let pw_ptr = if password.is_null() {
                    std::ptr::NonNull::<u8>::dangling().as_ptr()
                } else {
                    password
                };
                let pw_alloc: *mut AnyObject = unsafe { msg_send![class!(NSString), alloc] };
                let raw_given: *mut AnyObject = unsafe {
                    msg_send![
                        pw_alloc,
                        initWithBytes: pw_ptr.cast::<c_void>(),
                        length: password_length,
                        encoding: NS_UTF8_STRING_ENCODING
                    ]
                };
                let Some(given) = (unsafe { Retained::from_raw(raw_given) }) else {
                    unsafe { *status = 1 };
                    return 0;
                };
                let unlocked: Bool = unsafe { msg_send![&*doc, unlockWithPassword: &*given] };
                if !unlocked.as_bool() {
                    unsafe { *status = 1 };
                    return 0;
                }
            }
            let count: usize = unsafe { msg_send![&*doc, pageCount] };
            if count == 0 {
                return 0;
            }
            let mut registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            let mut id = registry.next_id;
            registry.next_id = registry.next_id.wrapping_add(1);
            if id == 0 {
                id = registry.next_id;
                registry.next_id = registry.next_id.wrapping_add(1);
            }
            registry.documents.insert(id, SendObject(doc));
            unsafe { *status = 0 };
            id
        })
    })
    .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn yp_page_count(id: u32) -> i32 {
    std::panic::catch_unwind(|| {
        autoreleasepool(|_| {
            let Some(doc) = get_document(id) else {
                return -1;
            };
            let count: usize = unsafe { msg_send![&*doc, pageCount] };
            count as i32
        })
    })
    .unwrap_or(-1)
}

/// # Safety
/// If non-null, `width_height` must point to 2 writable `f64` values.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yp_page_size(id: u32, index: i32, width_height: *mut f64) -> i32 {
    std::panic::catch_unwind(|| {
        autoreleasepool(|_| {
            if width_height.is_null() {
                return 0;
            }
            let Some(doc) = get_document(id) else {
                return 0;
            };
            let Some(page) = (unsafe { get_page(&doc, index) }) else {
                return 0;
            };
            let bounds: NSRect =
                unsafe { msg_send![&*page, boundsForBox: PDF_DISPLAY_BOX_MEDIA_BOX] };
            unsafe {
                *width_height = bounds.size.width;
                *width_height.add(1) = bounds.size.height;
            }
            1
        })
    })
    .unwrap_or(0)
}

/// # Safety
/// If non-null, `out` must be valid for writes of `capacity` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yp_page_text(id: u32, index: i32, out: *mut u8, capacity: usize) -> i32 {
    std::panic::catch_unwind(|| {
        autoreleasepool(|_| {
            let Some(doc) = get_document(id) else {
                return -1;
            };
            let Some(page) = (unsafe { get_page(&doc, index) }) else {
                return -1;
            };
            let raw_string: *mut AnyObject = unsafe { msg_send![&*page, string] };
            let Some(bytes) = (unsafe { nsstring_to_bytes(raw_string) }) else {
                return -1;
            };
            copy_bytes(&bytes, out, capacity)
        })
    })
    .unwrap_or(-1)
}

/// # Safety
/// If non-null, `out` must be valid for writes of `capacity` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yp_outline(id: u32, out: *mut u8, capacity: usize) -> i32 {
    std::panic::catch_unwind(|| {
        autoreleasepool(|_| {
            let Some(doc) = get_document(id) else {
                return -1;
            };
            let root: *mut AnyObject = unsafe { msg_send![&*doc, outlineRoot] };
            let entries = if root.is_null() {
                Vec::new()
            } else {
                unsafe { outline_children(&*root, &doc) }
            };
            let Ok(encoded) = serde_json::to_vec(&entries) else {
                return -1;
            };
            copy_bytes(&encoded, out, capacity)
        })
    })
    .unwrap_or(-1)
}

/// # Safety
/// If non-null, `out` must be valid for writes of `capacity` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yp_text_runs(id: u32, index: i32, out: *mut u8, capacity: usize) -> i32 {
    std::panic::catch_unwind(|| {
        autoreleasepool(|_| {
            let Some(doc) = get_document(id) else {
                return -1;
            };
            let Some(page) = (unsafe { get_page(&doc, index) }) else {
                return -1;
            };
            let raw_content: *mut AnyObject = unsafe { msg_send![&*page, string] };
            if raw_content.is_null() {
                return copy_bytes(b"[]", out, capacity);
            }
            let bounds: NSRect =
                unsafe { msg_send![&*page, boundsForBox: PDF_DISPLAY_BOX_MEDIA_BOX] };
            let page_height = bounds.size.height;
            let content_len: usize = unsafe { msg_send![raw_content, length] };
            let runs = RefCell::new(Vec::<TextRun>::new());
            let page_ref: &AnyObject = &page;
            let block = StackBlock::new(
                |substring: *mut AnyObject,
                 range: NSRange,
                 _enclosing: NSRange,
                 _stop: *mut Bool| {
                    let text = unsafe { nsstring_to_string(substring) }.unwrap_or_default();
                    let text_utf16_len: usize = if substring.is_null() {
                        0
                    } else {
                        unsafe { msg_send![substring, length] }
                    };
                    let mut rect = NSRect::default();
                    for i in range.location..(range.location + range.length) {
                        let ch_box: NSRect =
                            unsafe { msg_send![page_ref, characterBoundsAtIndex: i] };
                        rect = ns_union_rect(rect, ch_box);
                    }
                    let width = rect.size.width;
                    let mut edges = Vec::with_capacity(text_utf16_len + 1);
                    edges.push(0.0);
                    for i in 1..=text_utf16_len {
                        edges.push(width * (i as f64) / (text_utf16_len as f64));
                    }
                    let eol = text == "\n" || text == "\r";
                    runs.borrow_mut().push(TextRun {
                        text,
                        left: rect.origin.x,
                        top: page_height - (rect.origin.y + rect.size.height),
                        width,
                        height: rect.size.height,
                        edges,
                        eol,
                    });
                },
            );
            let full_range = NSRange {
                location: 0,
                length: content_len,
            };
            let _: () = unsafe {
                msg_send![
                    raw_content,
                    enumerateSubstringsInRange: full_range,
                    options: NS_STRING_ENUMERATION_BY_COMPOSED_CHARACTER_SEQUENCES,
                    usingBlock: &*block
                ]
            };
            let Ok(encoded) = serde_json::to_vec(&*runs.borrow()) else {
                return -1;
            };
            copy_bytes(&encoded, out, capacity)
        })
    })
    .unwrap_or(-1)
}

/// # Safety
/// If non-null, `out` must be valid for writes of `capacity` bytes and `width_height`
/// must point to 2 writable `u32` values.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yp_raster(
    id: u32,
    index: i32,
    scale: f64,
    out: *mut u8,
    capacity: usize,
    width_height: *mut u32,
) -> i32 {
    std::panic::catch_unwind(|| {
        autoreleasepool(|_| {
            if width_height.is_null() || !scale.is_finite() || scale <= 0.0 {
                return -1;
            }
            let Some(doc) = get_document(id) else {
                return -1;
            };
            let Some(page) = (unsafe { get_page(&doc, index) }) else {
                return -1;
            };
            let bounds: NSRect =
                unsafe { msg_send![&*page, boundsForBox: PDF_DISPLAY_BOX_MEDIA_BOX] };
            let width = (bounds.size.width * scale).ceil();
            let height = (bounds.size.height * scale).ceil();
            if width < 1.0 || height < 1.0 || width * height > MAX_RASTER_PIXELS {
                return -1;
            }
            let w = width as u32;
            let h = height as u32;
            unsafe {
                *width_height = w;
                *width_height.add(1) = h;
            }
            let length = (w as usize) * (h as usize) * 4;
            let Ok(length_i32) = i32::try_from(length) else {
                return -1;
            };
            if out.is_null() || capacity < length {
                return length_i32;
            }
            let color = unsafe { CGColorSpaceCreateDeviceRGB() };
            let context = unsafe {
                CGBitmapContextCreate(
                    out.cast::<c_void>(),
                    w as usize,
                    h as usize,
                    8,
                    (w as usize) * 4,
                    color,
                    CG_IMAGE_ALPHA_PREMULTIPLIED_LAST | CG_BITMAP_BYTE_ORDER_32_BIG,
                )
            };
            unsafe { CGColorSpaceRelease(color) };
            if context.is_null() {
                return -1;
            }
            let pixels = unsafe { std::slice::from_raw_parts_mut(out, length) };
            pixels.fill(0);
            unsafe {
                CGContextScaleCTM(context, scale, scale);
                let _: () = msg_send![
                    &*page,
                    drawWithBox: PDF_DISPLAY_BOX_MEDIA_BOX,
                    toContext: context
                ];
                CGContextRelease(context);
            }
            // The shared canvas contract stores straight RGBA, not CoreGraphics'
            // premultiplied bytes. Convert in place, preserving transparent pixels.
            for px in pixels.as_chunks_mut::<4>().0 {
                let alpha = px[3];
                if alpha > 0 && alpha < 255 {
                    let a = f64::from(alpha);
                    for channel in &mut px[0..3] {
                        let straight = (f64::from(*channel) * 255.0 / a).round() as i32;
                        *channel = straight.clamp(0, 255) as u8;
                    }
                }
            }
            length_i32
        })
    })
    .unwrap_or(-1)
}

#[unsafe(no_mangle)]
pub extern "C" fn yp_close(id: u32) -> i32 {
    std::panic::catch_unwind(|| {
        autoreleasepool(|_| {
            let mut registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            i32::from(registry.documents.remove(&id).is_some())
        })
    })
    .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn read_bytes(mut f: impl FnMut(*mut u8, usize) -> i32) -> Vec<u8> {
        let len = f(std::ptr::null_mut(), 0);
        assert!(len >= 0, "expected non-negative length, got {len}");
        let mut buf = vec![0u8; len as usize];
        let written = f(buf.as_mut_ptr(), buf.len());
        assert_eq!(written, len);
        buf
    }

    #[test]
    fn pdfkit_opens_extracts_rasterizes_and_closes_welcome_pdf() {
        let pdf_path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../documents/welcome.pdf");
        let bytes = std::fs::read(&pdf_path).expect("welcome.pdf should exist");

        let mut status = -1i32;
        let id = unsafe {
            yp_open(
                bytes.as_ptr(),
                bytes.len(),
                std::ptr::null(),
                0,
                0,
                &mut status,
            )
        };
        assert_eq!(status, 0);
        assert_ne!(id, 0);

        assert_eq!(yp_page_count(id), 2);
        let mut size = [0.0f64; 2];
        assert_eq!(unsafe { yp_page_size(id, 0, size.as_mut_ptr()) }, 1);
        assert_eq!(size, [612.0, 792.0]);

        let text =
            String::from_utf8(read_bytes(|p, n| unsafe { yp_page_text(id, 0, p, n) })).unwrap();
        assert!(text.contains("Welcome to Viewer"));

        let runs_json = read_bytes(|p, n| unsafe { yp_text_runs(id, 0, p, n) });
        let runs: serde_json::Value = serde_json::from_slice(&runs_json).unwrap();
        let arr = runs.as_array().unwrap();
        let joined: String = arr.iter().map(|r| r["text"].as_str().unwrap()).collect();
        assert_eq!(joined, text);
        assert!(arr.iter().any(|r| {
            r["width"].as_f64().unwrap() > 0.0 && r["height"].as_f64().unwrap() > 0.0
        }));

        let outline_json = read_bytes(|p, n| unsafe { yp_outline(id, p, n) });
        let outline: serde_json::Value = serde_json::from_slice(&outline_json).unwrap();
        assert!(outline.is_array());

        let mut wh = [0u32; 2];
        let raster_len =
            unsafe { yp_raster(id, 0, 0.25, std::ptr::null_mut(), 0, wh.as_mut_ptr()) };
        assert_eq!(wh, [153, 198]);
        assert_eq!(raster_len, 153 * 198 * 4);
        let mut pixels = vec![0u8; raster_len as usize];
        assert_eq!(
            unsafe {
                yp_raster(
                    id,
                    0,
                    0.25,
                    pixels.as_mut_ptr(),
                    pixels.len(),
                    wh.as_mut_ptr(),
                )
            },
            raster_len
        );
        assert!(pixels.iter().any(|&v| v != 0));

        assert_eq!(yp_close(id), 1);
        assert_eq!(yp_close(id), 0);
        assert_eq!(yp_page_count(id), -1);

        // Invalid input returns status 2 and id 0.
        let mut bad_status = -1i32;
        assert_eq!(
            unsafe { yp_open(std::ptr::null(), 0, std::ptr::null(), 0, 0, &mut bad_status) },
            0
        );
        assert_eq!(bad_status, 2);
    }
}
