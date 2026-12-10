//! macOS AppKit + PDFKit printing peer.
//!
//! Replaces `sdk/platform/native/skia/print.{h,mm}`.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{CString, c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::sync::LazyLock;

use objc2::rc::{Retained, Weak, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
use objc2::{RefEncode, class, msg_send, sel};

use super::{
    NSPrintJobSavingURL, NSPrintSaveJob, NSRange, NSRect, NSSize, ffi_guard, nsdata, nsstring,
    nsurl_file_path, utf8_from_raw,
};

const PDF_DISPLAY_BOX_MEDIA_BOX: isize = 0;
const NS_PAPER_ORIENTATION_PORTRAIT: isize = 0;
const NS_PAPER_ORIENTATION_LANDSCAPE: isize = 1;
const NS_PRINTING_PAGINATION_MODE_CLIP: usize = 2;

#[repr(C)]
struct CGContext {
    _private: [u8; 0],
}

unsafe impl RefEncode for CGContext {
    const ENCODING_REF: objc2::Encoding =
        objc2::Encoding::Pointer(&objc2::Encoding::Struct("CGContext", &[]));
}

#[link(name = "PDFKit", kind = "framework")]
unsafe extern "C" {}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGContextSaveGState(c: *mut CGContext);
    fn CGContextRestoreGState(c: *mut CGContext);
    fn CGContextClipToRect(c: *mut CGContext, rect: NSRect);
    fn CGContextTranslateCTM(c: *mut CGContext, tx: f64, ty: f64);
    fn CGContextScaleCTM(c: *mut CGContext, sx: f64, sy: f64);
}

struct PrintViewData {
    document: Retained<AnyObject>,
    paper: NSSize,
    imageable: NSRect,
}

static PRINT_VIEW_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YorePrintView", class!(NSView))
        .expect("YorePrintView class registration");
    builder.add_ivar::<*mut c_void>(c"_yore_data");
    unsafe {
        builder.add_method(
            sel!(isFlipped),
            print_view_is_flipped as extern "C" fn(*const AnyObject, Sel) -> Bool,
        );
        builder.add_method(
            sel!(knowsPageRange:),
            print_view_knows_page_range
                as extern "C" fn(*const AnyObject, Sel, *mut NSRange) -> Bool,
        );
        builder.add_method(
            sel!(rectForPage:),
            print_view_rect_for_page as extern "C" fn(*const AnyObject, Sel, isize) -> NSRect,
        );
        builder.add_method(
            sel!(drawRect:),
            print_view_draw_rect as extern "C" fn(*const AnyObject, Sel, NSRect),
        );
        builder.add_method(
            sel!(dealloc),
            print_view_dealloc as extern "C" fn(*mut AnyObject, Sel),
        );
    }
    builder.register()
});

unsafe fn print_view_data(obj: *const AnyObject) -> Option<&'static PrintViewData> {
    if obj.is_null() {
        return None;
    }
    let ivar = (*PRINT_VIEW_CLASS).instance_variable(c"_yore_data")?;
    let ptr: *mut c_void = unsafe { *ivar.load::<*mut c_void>(&*obj) };
    if ptr.is_null() {
        None
    } else {
        Some(unsafe { &*ptr.cast::<PrintViewData>() })
    }
}

extern "C" fn print_view_is_flipped(_this: *const AnyObject, _cmd: Sel) -> Bool {
    Bool::YES
}

extern "C" fn print_view_knows_page_range(
    this: *const AnyObject,
    _cmd: Sel,
    range: *mut NSRange,
) -> Bool {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if let Some(data) = print_view_data(this)
            && !range.is_null()
        {
            let count: usize = msg_send![&*data.document, pageCount];
            *range = NSRange::new(1, count);
        }
    }));
    Bool::YES
}

extern "C" fn print_view_rect_for_page(this: *const AnyObject, _cmd: Sel, number: isize) -> NSRect {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(data) = print_view_data(this) else {
            return NSRect::ZERO;
        };
        let index = (number - 1).max(0) as f64;
        NSRect::new(
            0.0,
            index * data.imageable.size.height,
            data.imageable.size.width,
            data.imageable.size.height,
        )
    }))
    .unwrap_or(NSRect::ZERO)
}

extern "C" fn print_view_draw_rect(this: *const AnyObject, _cmd: Sel, dirty: NSRect) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(data) = print_view_data(this) else {
            return;
        };
        let gfx_ctx: *mut AnyObject = msg_send![class!(NSGraphicsContext), currentContext];
        if gfx_ctx.is_null() {
            return;
        }
        let context: *mut CGContext = msg_send![gfx_ctx, CGContext];
        if context.is_null() {
            return;
        }
        let left = data.imageable.min_x();
        let top = data.paper.height - data.imageable.max_y();
        let page_count: usize = msg_send![&*data.document, pageCount];
        for index in 0..page_count {
            let slot = NSRect::new(
                0.0,
                (index as f64) * data.imageable.size.height,
                data.imageable.size.width,
                data.imageable.size.height,
            );
            if !slot.intersects(dirty) {
                continue;
            }
            CGContextSaveGState(context);
            CGContextClipToRect(context, slot);
            CGContextTranslateCTM(
                context,
                slot.min_x() - left,
                slot.min_y() - top + data.paper.height,
            );
            CGContextScaleCTM(context, 1.0, -1.0);
            let page: *mut AnyObject = msg_send![&*data.document, pageAtIndex: index];
            if !page.is_null() {
                let _: () =
                    msg_send![page, drawWithBox: PDF_DISPLAY_BOX_MEDIA_BOX, toContext: context];
            }
            CGContextRestoreGState(context);
        }
    }));
}

extern "C" fn print_view_dealloc(this: *mut AnyObject, _cmd: Sel) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if let Some(ivar) = (*PRINT_VIEW_CLASS).instance_variable(c"_yore_data") {
            let slot: *mut *mut c_void = ivar.load_ptr::<*mut c_void>(&*this);
            let ptr = *slot;
            if !ptr.is_null() {
                *slot = ptr::null_mut();
                drop(Box::from_raw(ptr.cast::<PrintViewData>()));
            }
        }
        let _: () = msg_send![super(&*this, class!(NSView)), dealloc];
    }));
}

unsafe fn create_print_view(
    document: Retained<AnyObject>,
    info: &AnyObject,
) -> Retained<AnyObject> {
    let imageable: NSRect = unsafe { msg_send![info, imageablePageBounds] };
    let paper: NSSize = unsafe { msg_send![info, paperSize] };
    let page_count: usize = unsafe { msg_send![&*document, pageCount] };
    let frame = NSRect::new(
        0.0,
        0.0,
        imageable.size.width,
        imageable.size.height * (page_count as f64),
    );
    let alloc: *mut AnyObject = unsafe { msg_send![*PRINT_VIEW_CLASS, alloc] };
    let view_raw: *mut AnyObject = unsafe { msg_send![alloc, initWithFrame: frame] };
    assert!(!view_raw.is_null(), "YorePrintView allocation failed");
    let view = unsafe { Retained::from_raw(view_raw).expect("non-null YorePrintView") };
    let boxed = Box::into_raw(Box::new(PrintViewData {
        document,
        paper,
        imageable,
    }))
    .cast::<c_void>();
    if let Some(ivar) = (*PRINT_VIEW_CLASS).instance_variable(c"_yore_data") {
        unsafe { *ivar.load_ptr::<*mut c_void>(&view) = boxed };
    }
    view
}

static PRINT_DELEGATE_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YorePrintDelegate", class!(NSObject))
        .expect("YorePrintDelegate class registration");
    builder.add_ivar::<u32>(c"_yore_handle");
    unsafe {
        builder.add_method(
            sel!(printOperationDidRun:success:contextInfo:),
            print_delegate_did_run
                as extern "C" fn(*const AnyObject, Sel, *mut AnyObject, Bool, *mut c_void),
        );
    }
    builder.register()
});

extern "C" fn print_delegate_did_run(
    this: *const AnyObject,
    _cmd: Sel,
    _operation: *mut AnyObject,
    success: Bool,
    _context_info: *mut c_void,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(ivar) = (*PRINT_DELEGATE_CLASS).instance_variable(c"_yore_handle") else {
            return;
        };
        let handle = *ivar.load::<u32>(&*this);
        PEERS.with(|peers| {
            if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
                peer.pending = false;
                peer.completed = success.as_bool();
            }
        });
    }));
}

unsafe fn create_print_delegate(handle: u32) -> Retained<AnyObject> {
    let raw: *mut AnyObject = unsafe { msg_send![*PRINT_DELEGATE_CLASS, new] };
    assert!(!raw.is_null(), "YorePrintDelegate allocation failed");
    let delegate = unsafe { Retained::from_raw(raw).expect("non-null YorePrintDelegate") };
    if let Some(ivar) = (*PRINT_DELEGATE_CLASS).instance_variable(c"_yore_handle") {
        unsafe { *ivar.load_ptr::<u32>(&delegate) = handle };
    }
    delegate
}

struct PrintPeer {
    window: Option<Weak<AnyObject>>,
    delegate: Retained<AnyObject>,
    pending: bool,
    completed: bool,
    failure: Option<CString>,
}

thread_local! {
    static NEXT_PRINT_HANDLE: RefCell<u32> = const { RefCell::new(1) };
    static PEERS: RefCell<HashMap<u32, PrintPeer>> = RefCell::new(HashMap::new());
}

fn set_peer_failure(peer: &mut PrintPeer, message: &str) {
    let cleaned = message.replace('\0', " ");
    peer.failure = CString::new(cleaned).ok();
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_print_create(ns_window: *mut c_void) -> u32 {
    ffi_guard(0, || {
        autoreleasepool(|_| unsafe {
            let window = if ns_window.is_null() {
                None
            } else {
                Some(Weak::new(&*ns_window.cast::<AnyObject>()))
            };
            let handle = NEXT_PRINT_HANDLE.with(|next| {
                let mut guard = next.borrow_mut();
                let h = *guard;
                *guard = guard.wrapping_add(1).max(1);
                h
            });
            let delegate = create_print_delegate(handle);
            PEERS.with(|peers| {
                peers.borrow_mut().insert(
                    handle,
                    PrintPeer {
                        window,
                        delegate,
                        pending: false,
                        completed: false,
                        failure: None,
                    },
                );
            });
            handle
        })
    })
}

/// # Safety
/// `pdf`, `title`, and `destination` must be valid for their respective byte lengths (or null if length is 0).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_print_pdf(
    handle: u32,
    pdf: *const u8,
    pdf_len: usize,
    title: *const u8,
    title_len: usize,
    landscape: i32,
    destination: *const u8,
    destination_len: usize,
) -> i32 {
    ffi_guard(0, || {
        autoreleasepool(|_| unsafe {
            let Some(title_str) = utf8_from_raw(title, title_len) else {
                PEERS.with(|peers| {
                    if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
                        set_peer_failure(peer, "invalid print title");
                    }
                });
                return 0;
            };
            let Some(dest_str) = utf8_from_raw(destination, destination_len) else {
                PEERS.with(|peers| {
                    if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
                        set_peer_failure(peer, "invalid print destination");
                    }
                });
                return 0;
            };
            let pdf_bytes = if pdf.is_null() || pdf_len == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(pdf, pdf_len)
            };

            let (window_opt, delegate) = {
                let mut result = None;
                PEERS.with(|peers| {
                    let mut map = peers.borrow_mut();
                    let Some(peer) = map.get_mut(&handle) else {
                        return;
                    };
                    peer.failure = None;
                    peer.completed = false;
                    if peer.pending {
                        set_peer_failure(peer, "a print is already in progress");
                        return;
                    }
                    let window = peer.window.as_ref().and_then(|w| w.load());
                    result = Some((window, peer.delegate.clone()));
                });
                match result {
                    Some(v) => v,
                    None => return 0,
                }
            };

            let data = nsdata(pdf_bytes);
            let doc_alloc: *mut AnyObject = msg_send![class!(PDFDocument), alloc];
            let doc_raw: *mut AnyObject = msg_send![doc_alloc, initWithData: &*data];
            let document = Retained::from_raw(doc_raw);
            let page_count: usize = match &document {
                Some(doc) => msg_send![&**doc, pageCount],
                None => 0,
            };
            let Some(document) = document.filter(|_| page_count > 0) else {
                PEERS.with(|peers| {
                    if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
                        set_peer_failure(peer, "the print document is not a readable PDF");
                    }
                });
                return 0;
            };

            let shared_info: *mut AnyObject = msg_send![class!(NSPrintInfo), sharedPrintInfo];
            let info_raw: *mut AnyObject = msg_send![shared_info, copy];
            let Some(info) = Retained::from_raw(info_raw) else {
                PEERS.with(|peers| {
                    if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
                        set_peer_failure(peer, "the print operation could not be made");
                    }
                });
                return 0;
            };

            let first_page: *mut AnyObject = msg_send![&*document, pageAtIndex: 0usize];
            let page_bounds: NSRect =
                msg_send![first_page, boundsForBox: PDF_DISPLAY_BOX_MEDIA_BOX];
            let page = page_bounds.size;
            let portrait = NSSize {
                width: page.width.min(page.height),
                height: page.width.max(page.height),
            };
            let _: () = msg_send![&*info, setPaperSize: portrait];
            let orientation = if landscape != 0 {
                NS_PAPER_ORIENTATION_LANDSCAPE
            } else {
                NS_PAPER_ORIENTATION_PORTRAIT
            };
            let _: () = msg_send![&*info, setOrientation: orientation];
            let _: () = msg_send![&*info, setHorizontallyCentered: Bool::NO];
            let _: () = msg_send![&*info, setVerticallyCentered: Bool::NO];
            let _: () =
                msg_send![&*info, setHorizontalPagination: NS_PRINTING_PAGINATION_MODE_CLIP];
            let _: () = msg_send![&*info, setVerticalPagination: NS_PRINTING_PAGINATION_MODE_CLIP];

            if !dest_str.is_empty() {
                let _: () = msg_send![&*info, setJobDisposition: NSPrintSaveJob];
                let dict: *mut AnyObject = msg_send![&*info, dictionary];
                let url = nsurl_file_path(dest_str, false);
                let _: () = msg_send![dict, setObject: &*url, forKey: NSPrintJobSavingURL];
            }

            let imageable: NSRect = msg_send![&*info, imageablePageBounds];
            let paper_size: NSSize = msg_send![&*info, paperSize];
            let _: () = msg_send![&*info, setLeftMargin: imageable.min_x()];
            let _: () = msg_send![&*info, setBottomMargin: imageable.min_y()];
            let _: () = msg_send![&*info, setRightMargin: paper_size.width - imageable.max_x()];
            let _: () = msg_send![&*info, setTopMargin: paper_size.height - imageable.max_y()];

            let view = create_print_view(document, &info);
            let op_raw: *mut AnyObject = msg_send![
                class!(NSPrintOperation),
                printOperationWithView: &*view,
                printInfo: &*info
            ];
            let Some(operation) = Retained::retain(op_raw) else {
                PEERS.with(|peers| {
                    if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
                        set_peer_failure(peer, "the print operation could not be made");
                    }
                });
                return 0;
            };

            if !title_str.is_empty() {
                let ns_title = nsstring(title_str);
                let _: () = msg_send![&*operation, setJobTitle: &*ns_title];
            } else {
                let _: () = msg_send![&*operation, setJobTitle: ptr::null_mut::<AnyObject>()];
            }

            if !dest_str.is_empty() || window_opt.is_none() {
                let _: () =
                    msg_send![&*operation, setShowsPrintPanel: Bool::new(dest_str.is_empty())];
                let _: () = msg_send![&*operation, setShowsProgressPanel: Bool::NO];
                let ok: Bool = msg_send![&*operation, runOperation];
                PEERS.with(|peers| {
                    if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
                        peer.completed = ok.as_bool();
                        if !ok.as_bool() && !dest_str.is_empty() {
                            set_peer_failure(peer, "the print job failed");
                        }
                    }
                });
                return 1;
            }

            PEERS.with(|peers| {
                if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
                    peer.pending = true;
                }
            });
            let window = window_opt.expect("checked window_opt.is_some()");
            let _: () = msg_send![
                &*operation,
                runOperationModalForWindow: &*window,
                delegate: &*delegate,
                didRunSelector: sel!(printOperationDidRun:success:contextInfo:),
                contextInfo: ptr::null_mut::<c_void>()
            ];
            1
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_print_pending(handle: u32) -> i32 {
    ffi_guard(0, || {
        PEERS.with(|peers| {
            peers
                .borrow()
                .get(&handle)
                .map_or(0, |p| i32::from(p.pending))
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_print_completed(handle: u32) -> i32 {
    ffi_guard(0, || {
        PEERS.with(|peers| {
            peers
                .borrow()
                .get(&handle)
                .map_or(0, |p| i32::from(p.completed))
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_print_failure(handle: u32) -> *const c_char {
    ffi_guard(ptr::null(), || {
        PEERS.with(|peers| {
            peers
                .borrow()
                .get(&handle)
                .and_then(|p| p.failure.as_ref())
                .map_or(ptr::null(), |s| s.as_ptr())
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_print_detach(handle: u32) {
    ffi_guard((), || {
        PEERS.with(|peers| {
            peers.borrow_mut().remove(&handle);
        });
    });
}
