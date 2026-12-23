//! X11 programs. Their sockets are here from the start; the program that
//! speaks for them, `xwayland-satellite`, is started when the first one
//! connects, and shows each X11 window as an ordinary Wayland window.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::UnixListener;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use smithay::reexports::calloop::channel::{Event as Message, Sender, channel};
use smithay::reexports::calloop::generic::Generic;
use smithay::reexports::calloop::{
    Interest, LoopHandle, Mode as Trigger, PostAction, RegistrationToken,
};

use super::State;

const PROGRAM: &str = "xwayland-satellite";
const FOLDER: &str = "/tmp/.X11-unix";
/// One that ends sooner than this is not started again at once.
const SETTLED: Duration = Duration::from_secs(5);

/// An X11 display's number, its lock file and its sockets.
pub struct X11 {
    pub number: u32,
    /// The process that speaks for X11 programs: the one all their windows are
    /// of. 0 while there is none.
    pub speaker: u32,
    lock: PathBuf,
    socket: PathBuf,
    listeners: Vec<UnixListener>,
    /// The abstract name, held so that no other program takes it.
    _held: OwnedFd,
    /// What tells of a first program, while nothing speaks for them.
    waiting: Vec<RegistrationToken>,
    wayland: String,
    ended: Sender<()>,
}

fn installed() -> bool {
    std::env::var_os("PATH")
        .is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join(PROGRAM).is_file()))
}

/// Takes display `number`: false when another server has it.
fn take_lock(path: &Path) -> std::io::Result<bool> {
    for _ in 0..2 {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o444)
            .open(path)
        {
            Ok(mut file) => {
                write!(file, "{:>10}\n", std::process::id())?;
                return Ok(true);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let owner = fs::read_to_string(path)
                    .ok()
                    .and_then(|text| text.trim().parse::<i32>().ok());
                let Some(owner) = owner.filter(|pid| *pid > 0) else {
                    return Ok(false);
                };
                let gone = unsafe { libc::kill(owner, 0) } != 0
                    && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH);
                // Left by a server that ended without letting go of it.
                if !gone || fs::remove_file(path).is_err() {
                    return Ok(false);
                }
            }
            Err(error) => return Err(error),
        }
    }
    Ok(false)
}

fn listen(number: u32) -> std::io::Result<(PathBuf, Vec<UnixListener>, OwnedFd)> {
    if !Path::new(FOLDER).exists() {
        fs::create_dir(FOLDER)?;
        fs::set_permissions(FOLDER, fs::Permissions::from_mode(0o1777))?;
    }
    // Another user's folder, or one where anybody replaces a socket, is no
    // place for ours.
    let folder = fs::symlink_metadata(FOLDER)?;
    let ours = folder.uid() == 0 || folder.uid() == unsafe { libc::getuid() };
    if !folder.is_dir() || !ours || folder.mode() & 0o022 != 0 && folder.mode() & 0o1000 == 0 {
        return Err(std::io::Error::other(format!(
            "{FOLDER} is not safe to use"
        )));
    }
    let path = Path::new(FOLDER).join(format!("X{number}"));
    if path.exists() {
        fs::remove_file(&path)?;
    }
    let listener = UnixListener::bind(&path)?;
    // For the user alone, whoever else can see the folder.
    let held = fs::set_permissions(&path, fs::Permissions::from_mode(0o700))
        .and_then(|()| hold_abstract(path.to_string_lossy().as_bytes()));
    match held {
        Ok(held) => Ok((path, vec![listener], held)),
        Err(error) => {
            let _ = fs::remove_file(&path);
            Err(error)
        }
    }
}

/// Takes the display's abstract name and answers nobody there. Programs then
/// use the socket in the folder, which a sandbox does not show; the abstract
/// one would be open to a sandboxed program that shares the network, or be
/// taken by one to pose as the display.
fn hold_abstract(name: &[u8]) -> std::io::Result<OwnedFd> {
    let mut address: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    address.sun_family = libc::AF_UNIX as libc::sa_family_t;
    // The first byte stays 0: it is what makes the name abstract.
    for (to, from) in address.sun_path[1..].iter_mut().zip(name) {
        *to = *from as libc::c_char;
    }
    let length = std::mem::offset_of!(libc::sockaddr_un, sun_path) + 1 + name.len();
    let socket = unsafe { libc::socket(libc::AF_UNIX, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0) };
    if socket < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // Safety: it was just made, and is nobody else's.
    let socket = unsafe { OwnedFd::from_raw_fd(socket) };
    let bound = unsafe {
        libc::bind(
            socket.as_raw_fd(),
            (&raw const address).cast(),
            length as libc::socklen_t,
        )
    };
    if bound != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(socket)
}

impl X11 {
    /// None where X11 programs cannot run here.
    pub fn start(handle: &LoopHandle<'static, State>, wayland: &str) -> Option<Self> {
        if !installed() {
            eprintln!("[wayland] {PROGRAM} is not installed: X11 programs cannot run");
            return None;
        }
        let (ended, ends) = channel();
        handle
            .insert_source(ends, |event, (), state| {
                if let Message::Msg(()) = event {
                    state.await_x11();
                }
            })
            .ok()?;
        for number in 0..64 {
            let lock = PathBuf::from(format!("/tmp/.X{number}-lock"));
            match take_lock(&lock) {
                Ok(true) => {}
                Ok(false) => continue,
                Err(error) => {
                    eprintln!("[wayland] no X11 display: {error}");
                    return None;
                }
            }
            match listen(number) {
                Ok((socket, listeners, held)) => {
                    return Some(Self {
                        number,
                        speaker: 0,
                        lock,
                        socket,
                        listeners,
                        _held: held,
                        waiting: Vec::new(),
                        wayland: wayland.to_string(),
                        ended,
                    });
                }
                // Another server's socket, that made no lock.
                Err(error) => {
                    eprintln!("[wayland] no X11 display {number}: {error}");
                    let _ = fs::remove_file(&lock);
                }
            }
        }
        None
    }

    fn run(&mut self) -> std::io::Result<()> {
        let sockets = self
            .listeners
            .iter()
            .map(|listener| listener.try_clone().map(OwnedFd::from))
            .collect::<std::io::Result<Vec<_>>>()?;
        let numbers: Vec<RawFd> = sockets.iter().map(AsRawFd::as_raw_fd).collect();
        let mut command = Command::new(PROGRAM);
        command.arg(format!(":{}", self.number));
        for number in &numbers {
            command.arg("-listenfd").arg(number.to_string());
        }
        command
            .env("WAYLAND_DISPLAY", &self.wayland)
            .env_remove("DISPLAY")
            .stdin(Stdio::null());
        // Safety: `fcntl` may be called between a fork and what it runs.
        unsafe {
            command.pre_exec(move || {
                for number in &numbers {
                    if libc::fcntl(*number, libc::F_SETFD, 0) < 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                }
                Ok(())
            });
        }
        let began = Instant::now();
        let mut child = command.spawn()?;
        self.speaker = child.id();
        drop(sockets);
        let ended = self.ended.clone();
        std::thread::spawn(move || {
            let status = child.wait();
            if began.elapsed() < SETTLED {
                eprintln!("[wayland] {PROGRAM} ended at once: {status:?}");
                std::thread::sleep(SETTLED);
            }
            let _ = ended.send(());
        });
        Ok(())
    }
}

impl Drop for X11 {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.socket);
        let _ = fs::remove_file(&self.lock);
    }
}

impl State {
    /// Waits for an X11 program to connect.
    pub(super) fn await_x11(&mut self) {
        let Some(x11) = &mut self.x11 else {
            return;
        };
        x11.speaker = 0;
        for listener in &x11.listeners {
            let Ok(listener) = listener.try_clone() else {
                continue;
            };
            let source = Generic::new(listener, Interest::READ, Trigger::Level);
            let waiting = self.handle.insert_source(source, |_, _, state| {
                state.speak_x11();
                // `speak_x11` has taken every one of these away.
                Ok(PostAction::Continue)
            });
            match waiting {
                Ok(token) => x11.waiting.push(token),
                Err(error) => eprintln!("[wayland] X11 programs are not heard: {error}"),
            }
        }
    }

    fn speak_x11(&mut self) {
        let Some(x11) = &mut self.x11 else {
            return;
        };
        for token in x11.waiting.drain(..) {
            self.handle.remove(token);
        }
        if let Err(error) = x11.run() {
            eprintln!("[wayland] {PROGRAM} did not start: {error}");
            // The next program to connect tries again, a little later.
            let ended = x11.ended.clone();
            std::thread::spawn(move || {
                std::thread::sleep(SETTLED);
                let _ = ended.send(());
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lock_is_one_servers_until_it_is_gone() {
        let path = std::env::temp_dir().join(format!("yore-x-lock-{}", std::process::id()));
        let _ = fs::remove_file(&path);
        assert!(take_lock(&path).unwrap());
        assert!(!take_lock(&path).unwrap());
        fs::remove_file(&path).unwrap();
        // No process has this number: Linux's highest is 2^22.
        fs::write(&path, "   9999999\n").unwrap();
        assert!(take_lock(&path).unwrap());
        fs::remove_file(&path).unwrap();
        fs::write(&path, "nonsense").unwrap();
        assert!(!take_lock(&path).unwrap());
        fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_number_that_is_not_had_leaves_no_socket() {
        // A display nobody has.
        let number = 4_000_000 + std::process::id();
        let path = format!("{FOLDER}/X{number}");
        let others = hold_abstract(path.as_bytes()).unwrap();
        assert!(listen(number).is_err());
        assert!(!Path::new(&path).exists());
        drop(others);
        let (made, ..) = listen(number).unwrap();
        assert!(made.exists());
        fs::remove_file(made).unwrap();
    }
}
