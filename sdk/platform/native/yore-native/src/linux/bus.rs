//! The open files that come with messages of a D-Bus (`SCM_RIGHTS`). Bun's
//! sockets drop them. So a bus is reached through a pair of sockets: two
//! threads pass the bytes on both ways as they are, and keep the files that
//! came with them. JavaScript reads how many belong to a message in its header,
//! and takes that many: a file is kept before the bytes it came with are
//! passed on. The other way it says with which byte of all it writes a file goes,
//! before it writes that byte.

use std::collections::{HashMap, VecDeque};
use std::ffi::c_int;
use std::io::{Read, Write};
use std::net::Shutdown;
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd, OwnedFd};
use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixStream};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::{mem, ptr, thread};

use crate::skia::bridge::{boundary, require};

type Files = Arc<Mutex<VecDeque<OwnedFd>>>;
/// Files that go out, each with a byte of all that is written.
type Leaving = Arc<Mutex<VecDeque<(u64, OwnedFd)>>>;

/// The files of each open bus that nobody has taken yet, and those that are
/// still to go.
static OPEN: LazyLock<Mutex<HashMap<c_int, (Files, Leaving)>>> = LazyLock::new(Mutex::default);
static LAST: AtomicI32 = AtomicI32::new(0);

const BYTES: usize = 64 * 1024;
/// As many files as the kernel sends at once (`SCM_MAX_FD`).
const MOST_FILES: usize = 253;
const STACK: usize = 128 * 1024;

/// Reads what there is, with its files; 0 at the end.
fn receive(from: &UnixStream, bytes: &mut [u8]) -> std::io::Result<(usize, Vec<OwnedFd>)> {
    // In words, for a `cmsghdr` starts on one.
    let mut control = [0u64; MOST_FILES / 2 + 8];
    let mut vector = libc::iovec {
        iov_base: bytes.as_mut_ptr().cast(),
        iov_len: bytes.len(),
    };
    let mut message: libc::msghdr = unsafe { mem::zeroed() };
    message.msg_iov = &raw mut vector;
    message.msg_iovlen = 1;
    message.msg_control = control.as_mut_ptr().cast();
    message.msg_controllen = mem::size_of_val(&control) as _;
    let count = loop {
        let count =
            unsafe { libc::recvmsg(from.as_raw_fd(), &raw mut message, libc::MSG_CMSG_CLOEXEC) };
        if count >= 0 {
            break count as usize;
        }
        let error = std::io::Error::last_os_error();
        if error.kind() != std::io::ErrorKind::Interrupted {
            return Err(error);
        }
    };
    let mut files = Vec::new();
    let mut header = unsafe { libc::CMSG_FIRSTHDR(&raw const message) };
    while !header.is_null() {
        let head = unsafe { ptr::read_unaligned(header) };
        if head.cmsg_level == libc::SOL_SOCKET && head.cmsg_type == libc::SCM_RIGHTS {
            let data = unsafe { libc::CMSG_DATA(header) }.cast::<c_int>();
            let size = head.cmsg_len as usize - unsafe { libc::CMSG_LEN(0) } as usize;
            for index in 0..size / mem::size_of::<c_int>() {
                let file = unsafe { ptr::read_unaligned(data.add(index)) };
                files.push(unsafe { OwnedFd::from_raw_fd(file) });
            }
        }
        header = unsafe { libc::CMSG_NXTHDR(&raw const message, header) };
    }
    if message.msg_flags & libc::MSG_CTRUNC != 0 {
        return Err(std::io::Error::other("not every file came"));
    }
    Ok((count, files))
}

fn from_bus(bus: &UnixStream, mut script: &UnixStream, kept: &Files) {
    let mut bytes = vec![0; BYTES];
    while let Ok((count, files)) = receive(bus, &mut bytes) {
        if count == 0 {
            return;
        }
        match kept.lock() {
            Ok(mut kept) => kept.extend(files),
            Err(_) => return,
        }
        if script.write_all(&bytes[..count]).is_err() {
            return;
        }
    }
}

/// Sends some of `bytes`, with `file` beside the first of them.
fn send_with(to: &UnixStream, bytes: &[u8], file: &OwnedFd) -> std::io::Result<usize> {
    let mut control = [0u64; 4];
    let mut vector = libc::iovec {
        iov_base: bytes.as_ptr().cast_mut().cast(),
        iov_len: bytes.len(),
    };
    let size = mem::size_of::<c_int>() as u32;
    let mut message: libc::msghdr = unsafe { mem::zeroed() };
    message.msg_iov = &raw mut vector;
    message.msg_iovlen = 1;
    message.msg_control = control.as_mut_ptr().cast();
    message.msg_controllen = unsafe { libc::CMSG_SPACE(size) } as _;
    unsafe {
        let head = libc::CMSG_FIRSTHDR(&raw const message);
        (*head).cmsg_level = libc::SOL_SOCKET;
        (*head).cmsg_type = libc::SCM_RIGHTS;
        (*head).cmsg_len = libc::CMSG_LEN(size) as _;
        ptr::write_unaligned(libc::CMSG_DATA(head).cast::<c_int>(), file.as_raw_fd());
    }
    loop {
        let count =
            unsafe { libc::sendmsg(to.as_raw_fd(), &raw const message, libc::MSG_NOSIGNAL) };
        if count >= 0 {
            return Ok(count as usize);
        }
        let error = std::io::Error::last_os_error();
        if error.kind() != std::io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

/// Passes `bytes` on, each file with its own; `passed` came before them.
fn pass_on(
    mut bus: &UnixStream,
    mut bytes: &[u8],
    passed: &mut u64,
    leaving: &Leaving,
) -> std::io::Result<()> {
    while !bytes.is_empty() {
        let mut files = leaving
            .lock()
            .map_err(|error| std::io::Error::other(error.to_string()))?;
        let before = files.front().map(|(at, _)| at.saturating_sub(*passed));
        let file = if before == Some(0) {
            files.pop_front()
        } else {
            None
        };
        drop(files);
        let count = if let Some((_, file)) = file {
            send_with(bus, bytes, &file)?
        } else {
            let count = before.map_or(bytes.len(), |before| {
                usize::try_from(before).map_or(bytes.len(), |before| before.min(bytes.len()))
            });
            bus.write_all(&bytes[..count])?;
            count
        };
        *passed += count as u64;
        bytes = &bytes[count..];
    }
    Ok(())
}

fn to_bus(mut script: &UnixStream, bus: &UnixStream, leaving: &Leaving) {
    let mut bytes = vec![0; BYTES];
    let mut passed = 0;
    loop {
        match script.read(&mut bytes) {
            Ok(0) => return,
            Ok(count) if pass_on(bus, &bytes[..count], &mut passed, leaving).is_ok() => {}
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            _ => return,
        }
    }
}

/// Passes on between `bus` and a socket of a new pair, whose other end is
/// returned, until either side ends.
fn relay(bus: UnixStream) -> std::io::Result<(c_int, UnixStream)> {
    let (script, ours) = UnixStream::pair()?;
    let ends = Arc::new((bus, ours));
    let files = Files::default();
    let leaving = Leaving::default();
    let id = LAST.fetch_add(1, Ordering::Relaxed) + 1;
    if let Ok(mut open) = OPEN.lock() {
        open.insert(id, (Arc::clone(&files), Arc::clone(&leaving)));
    }
    let end = move |ends: &(UnixStream, UnixStream)| {
        let _ = ends.0.shutdown(Shutdown::Both);
        let _ = ends.1.shutdown(Shutdown::Both);
    };
    let reading = Arc::clone(&ends);
    thread::Builder::new()
        .name("yore-bus-in".into())
        .stack_size(STACK)
        .spawn(move || {
            from_bus(&reading.0, &reading.1, &files);
            end(&reading);
            // What nobody took is closed with it.
            if let Ok(mut open) = OPEN.lock() {
                open.remove(&id);
            }
        })?;
    thread::Builder::new()
        .name("yore-bus-out".into())
        .stack_size(STACK)
        .spawn(move || {
            to_bus(&ends.1, &ends.0, &leaving);
            end(&ends);
        })?;
    Ok((id, script))
}

fn take(id: c_int) -> Option<OwnedFd> {
    let files = Arc::clone(&OPEN.lock().ok()?.get(&id)?.0);
    files.lock().ok()?.pop_front()
}

fn give(id: c_int, file: OwnedFd, at: u64) -> Result<(), String> {
    let open = OPEN.lock().map_err(|error| error.to_string())?;
    let (_, leaving) = open.get(&id).ok_or("the bus is closed")?;
    let mut leaving = leaving.lock().map_err(|error| error.to_string())?;
    leaving.push_back((at, file));
    Ok(())
}

/// Connects to the bus at the socket `path` (UTF-8, `bytes` long; one that
/// starts with a NUL is only a name, with no file). Returns
/// its number for `ys_bus_take`, and in `socket` the end to speak to it by,
/// which is the caller's to close; 0 when it cannot.
///
/// # Safety
/// `path` is `bytes` long, and `socket` can be written.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_bus_open(path: *const u8, bytes: usize, socket: *mut c_int) -> c_int {
    boundary(0, || {
        require(!path.is_null() && !socket.is_null(), "no bus is named")?;
        let path = str::from_utf8(unsafe { std::slice::from_raw_parts(path, bytes) })
            .map_err(|error| error.to_string())?;
        let bus = match path.strip_prefix('\0') {
            Some(name) => SocketAddr::from_abstract_name(name)
                .and_then(|address| UnixStream::connect_addr(&address)),
            None => UnixStream::connect(path),
        }
        .map_err(|error| error.to_string())?;
        let (id, script) = relay(bus).map_err(|error| error.to_string())?;
        unsafe { socket.write(script.into_raw_fd()) };
        Ok(id)
    })
}

/// The next file that came over bus `id`, which is the caller's to close; -1
/// when there is none.
#[unsafe(no_mangle)]
pub extern "C" fn ys_bus_take(id: c_int) -> c_int {
    take(id).map_or(-1, IntoRawFd::into_raw_fd)
}

/// Sends `file` over bus `id` with byte `at` of all that is written to its
/// socket, which is not written yet. It is closed once it is sent, or when it
/// cannot be: then 0 is returned.
#[unsafe(no_mangle)]
pub extern "C" fn ys_bus_give(id: c_int, file: c_int, at: u64) -> c_int {
    boundary(0, || {
        require(file >= 0, "that is no open file")?;
        give(id, unsafe { OwnedFd::from_raw_fd(file) }, at)?;
        Ok(1)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;

    /// Sends `bytes` with `files` beside them.
    fn send(to: &UnixStream, bytes: &[u8], files: &[c_int]) {
        let mut control = [0u64; 16];
        let mut vector = libc::iovec {
            iov_base: bytes.as_ptr().cast_mut().cast(),
            iov_len: bytes.len(),
        };
        let mut message: libc::msghdr = unsafe { mem::zeroed() };
        message.msg_iov = &raw mut vector;
        message.msg_iovlen = 1;
        message.msg_control = control.as_mut_ptr().cast();
        let size = mem::size_of_val(files) as u32;
        message.msg_controllen = unsafe { libc::CMSG_SPACE(size) } as _;
        unsafe {
            let head = libc::CMSG_FIRSTHDR(&raw const message);
            (*head).cmsg_level = libc::SOL_SOCKET;
            (*head).cmsg_type = libc::SCM_RIGHTS;
            (*head).cmsg_len = libc::CMSG_LEN(size) as _;
            ptr::copy_nonoverlapping(
                files.as_ptr(),
                libc::CMSG_DATA(head).cast::<c_int>(),
                files.len(),
            );
            assert_eq!(
                libc::sendmsg(to.as_raw_fd(), &raw const message, 0),
                bytes.len() as isize
            );
        }
    }

    #[test]
    fn a_file_is_there_with_the_bytes_it_came_with() {
        let (bus, theirs) = UnixStream::pair().unwrap();
        let (id, mut script) = relay(theirs).unwrap();
        let mut got = [0; 5];
        for round in 0..3u8 {
            let mut pipe = [0; 2];
            assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
            let mut written = unsafe { File::from_raw_fd(pipe[1]) };
            written.write_all(&[round]).unwrap();
            send(&bus, b"hello", &[pipe[0], pipe[0]]);
            unsafe { libc::close(pipe[0]) };
            script.read_exact(&mut got).unwrap();
            assert_eq!(&got, b"hello");
            let (first, second) = (take(id).unwrap(), take(id).unwrap());
            assert!(take(id).is_none());
            drop(second);
            let mut said = [9];
            File::from(first).read_exact(&mut said).unwrap();
            assert_eq!(said, [round]);
        }
        // The other way without one there are only bytes.
        script.write_all(b"world").unwrap();
        (&bus).read_exact(&mut got).unwrap();
        assert_eq!(&got, b"world");
        // Closed here, it ends there, and what was not taken goes.
        drop(script);
        assert_eq!((&bus).read(&mut got).unwrap(), 0);
    }

    #[test]
    fn a_file_goes_with_the_byte_it_is_said_to_go_with() {
        let (bus, theirs) = UnixStream::pair().unwrap();
        let (id, mut script) = relay(theirs).unwrap();
        let mut pipe = [0; 2];
        assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
        let mut written = unsafe { File::from_raw_fd(pipe[1]) };
        give(id, unsafe { OwnedFd::from_raw_fd(pipe[0]) }, 5).unwrap();
        script.write_all(b"helloworld").unwrap();
        let mut bytes = [0; 5];
        let (count, files) = receive(&bus, &mut bytes).unwrap();
        assert_eq!((&bytes[..count], files.len()), (&b"hello"[..], 0));
        let (count, mut files) = receive(&bus, &mut bytes).unwrap();
        assert_eq!((&bytes[..count], files.len()), (&b"world"[..], 1));
        written.write_all(b"!").unwrap();
        let mut said = [0];
        File::from(files.remove(0)).read_exact(&mut said).unwrap();
        assert_eq!(&said, b"!");
    }

    #[test]
    fn the_end_of_the_bus_is_the_end_of_the_script_s() {
        let (bus, theirs) = UnixStream::pair().unwrap();
        let (id, mut script) = relay(theirs).unwrap();
        drop(bus);
        assert_eq!(script.read(&mut [0; 4]).unwrap(), 0);
        for _ in 0..200 {
            if !OPEN.lock().unwrap().contains_key(&id) {
                return;
            }
            thread::sleep(std::time::Duration::from_millis(5));
        }
        panic!("the bus is still open");
    }
}
