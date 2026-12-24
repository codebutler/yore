//! What keeps a picture on the screens from one program to the next.
//!
//! Two things put the console's text there in between. A console that turns
//! from pictures to text (`KD_TEXT`), as a session's end makes it do, shows its
//! text over whatever is on the screens. And when nobody has the device open any
//! more, the kernel shows the console too.

use std::fs::OpenOptions;
use std::os::fd::{AsFd, AsRawFd};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};

/// Longer than a desktop takes to begin, with its wait for the one before it
/// (`console-handover.ts`).
const HELD_SECONDS: &str = "15";

/// Has the device stay open for a while after this program: a process that
/// sleeps has it as its input. It is no `yore-compositor`, for which the next
/// one would wait, and hears no hangup of this session's terminal. Nobody waits
/// for it to end: this program does before.
#[allow(clippy::zombie_processes)]
pub fn hold(device: &impl AsFd) -> std::io::Result<()> {
    let device = device.as_fd().try_clone_to_owned()?;
    Command::new("sleep")
        .arg(HELD_SECONDS)
        .stdin(Stdio::from(device))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map(drop)
}

/// Turns this session's console to text, if it is one that shows pictures; true
/// when its text is on the screens now. Whoever turns it to text later changes
/// nothing: neither what it is nor what is shown.
pub fn turn_to_text() -> std::io::Result<bool> {
    const KDSETMODE: u32 = 0x4B3A;
    const KDGETMODE: u32 = 0x4B3B;
    const KD_TEXT: libc::c_ulong = 0;
    const KD_GRAPHICS: libc::c_int = 1;
    let console = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOCTTY | libc::O_CLOEXEC)
        .open("/dev/tty")?;
    let number = console.as_raw_fd();
    let mut mode: libc::c_int = 0;
    // Safety: the kernel writes one int.
    if unsafe { libc::ioctl(number, KDGETMODE as _, &raw mut mode) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    if mode != KD_GRAPHICS {
        return Ok(false);
    }
    // Safety: this one takes the mode itself.
    if unsafe { libc::ioctl(number, KDSETMODE as _, KD_TEXT) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(true)
}
