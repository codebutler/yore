//! What was let go on a window: the files' paths, from the list a program
//! gives of them (`text/uri-list`), and the wait for that list
//! (`client-drag.cc`).

use std::ffi::{c_char, c_int, c_void};
use std::{ptr, slice};

// client-drag.cc
unsafe extern "C" {
    fn yore_wayland_drop_take(surface: *const c_void, drop: *mut *mut c_void) -> c_int;
    fn yore_wayland_drop_state(
        drop: *const c_void,
        list: *mut *const c_char,
        bytes: *mut usize,
        own: *mut c_int,
        portal: *mut c_int,
    ) -> c_int;
    fn yore_wayland_drop_end(drop: *mut c_void);
}

/// What came of a drop.
pub enum Answer {
    /// Its list has not come yet.
    Waiting,
    /// No files were let go: the drag left, or was of something else.
    Nothing,
    /// The program did not say in time which files.
    Never,
    /// `own`: Yore dragged them. `portal`: a sandboxed program may have, whose
    /// names for them are not this computer's.
    Files {
        paths: Vec<Vec<u8>>,
        own: bool,
        portal: bool,
    },
}

/// SDL said that the drag over a surface is over.
pub struct Dropped {
    surface: *const c_void,
    drop: *mut c_void,
}

impl Dropped {
    pub fn on(surface: *const c_void) -> Self {
        Self {
            surface,
            drop: ptr::null_mut(),
        }
    }

    pub fn answer(&mut self) -> Answer {
        if self.drop.is_null() {
            match unsafe { yore_wayland_drop_take(self.surface, &mut self.drop) } {
                2 => {}
                // SDL heard of the end first.
                0 => return Answer::Waiting,
                _ => return Answer::Nothing,
            }
        }
        let (mut list, mut bytes) = (ptr::null(), 0);
        let (mut own, mut portal) = (0, 0);
        let state = unsafe {
            yore_wayland_drop_state(self.drop, &mut list, &mut bytes, &mut own, &mut portal)
        };
        match state {
            0 => Answer::Waiting,
            // Safety: it is whole, and the drop's as long as that is held.
            1 => Answer::Files {
                paths: paths_in(unsafe { slice::from_raw_parts(list.cast(), bytes) }),
                own: own != 0,
                portal: portal != 0,
            },
            _ => Answer::Never,
        }
    }
}

impl Drop for Dropped {
    fn drop(&mut self) {
        if !self.drop.is_null() {
            unsafe { yore_wayland_drop_end(self.drop) };
        }
    }
}

/// The files on this computer that a list of addresses names.
fn paths_in(list: &[u8]) -> Vec<Vec<u8>> {
    let here = std::fs::read("/proc/sys/kernel/hostname").unwrap_or_default();
    list.split(|byte| matches!(byte, b'\r' | b'\n' | 0))
        .filter_map(|line| path_of(line, here.trim_ascii()))
        .collect()
}

fn path_of(address: &[u8], here: &[u8]) -> Option<Vec<u8>> {
    let (scheme, rest) = address.trim_ascii().split_at_checked(5)?;
    if !scheme.eq_ignore_ascii_case(b"file:") {
        return None;
    }
    // `file:/path` is one too.
    let path = match rest.strip_prefix(b"//") {
        None => rest,
        Some(rest) => {
            let (host, path) = rest.split_at(rest.iter().position(|byte| *byte == b'/')?);
            let is_here = host.is_empty()
                || host.eq_ignore_ascii_case(b"localhost")
                || host.eq_ignore_ascii_case(here);
            is_here.then_some(path)?
        }
    };
    let path = decoded(path);
    (path.starts_with(b"/") && !path.contains(&0)).then_some(path)
}

fn decoded(text: &[u8]) -> Vec<u8> {
    let digit = |at: usize| text.get(at).and_then(|byte| (*byte as char).to_digit(16));
    let mut out = Vec::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        match (text[at], digit(at + 1), digit(at + 2)) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                at += 3;
            }
            (byte, ..) => {
                out.push(byte);
                at += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_names_this_computers_files() {
        let path = |address: &str| path_of(address.as_bytes(), b"desk");
        let is = |path: &str| Some(path.as_bytes().to_vec());
        assert_eq!(path("file:///home/a/one"), is("/home/a/one"));
        assert_eq!(path("file:/home/a/one"), is("/home/a/one"));
        assert_eq!(path("FILE://localhost/a"), is("/a"));
        assert_eq!(path("file://Desk/a"), is("/a"));
        assert_eq!(path("file:///a%20b%2525"), is("/a b%25"));
        assert_eq!(path("file:///100%"), is("/100%"));
        assert_eq!(path("file:///a%FF"), Some(b"/a\xff".to_vec()));
        for other in [
            "",
            "# a remark",
            "https://example.com/a",
            "file://server/a",
            "file://",
            "file:a",
            "file:///a%00b",
        ] {
            assert_eq!(path(other), None, "{other}");
        }
        assert_eq!(
            paths_in(b"# two\r\nfile:///a\r\n\r\nhttp://b/\r\nfile:///c\n"),
            [b"/a".to_vec(), b"/c".to_vec()]
        );
    }
}
