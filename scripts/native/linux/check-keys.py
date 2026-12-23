#!/usr/bin/env python3
"""Types in programs of a running Yore desktop while the computer is busy or the
desktop stands still, and compares what they saved with what was typed.

For a test machine only: it takes the keyboard, opens windows, and can hold up
the desktop. Runs as root for that and for a keyboard of its own (uinput), so
the kernel, libinput and the desktop see what they see of any other. Programs
and files are the desktop's user's, and made, read and removed as that user.

  check-keys.py [--busy N] [--freeze MS | --stop MS] [--gap MS] [--rounds N]
                [--lines N] [--hold MS] [--user NAME] PROGRAM ...

  PROGRAM       text, scribe, terminal, mousepad, x11 (Mousepad through
                Xwayland), foot
  --busy N      N endless loops beside it
  --freeze MS   the desktop's main thread stands still for MS, every 3 s
  --stop MS     all of the desktop does (SIGSTOP): what the kernel keeps of a
                keyboard then is some twenty keys
  --gap MS      a key each MS (20, a barcode scanner; 120, a person)
  --hold MS     instead of typing, holds a key for MS and counts its letters

Exits with 1 when a program has anything but what was typed."""

import argparse
import contextlib
import ctypes
import fcntl
import os
import pwd
import random
import signal
import struct
import subprocess
import sys
import threading
import time

EV_SYN, EV_KEY, EV_ABS = 0, 1, 3
UI_SET_EVBIT, UI_SET_KEYBIT, UI_SET_ABSBIT = 0x40045564, 0x40045565, 0x40045567
UI_DEV_CREATE, UI_DEV_DESTROY = 0x5501, 0x5502
ROWS = {16: "qwertyuiop", 30: "asdfghjkl", 44: "zxcvbnm"}
KEYS = {c: first + at for first, row in ROWS.items() for at, c in enumerate(row)}
KEYS |= {" ": 57, "\n": 28, "/": 53}
CTRL, A, S, D = 29, 30, 31, 32
BTN_LEFT = 0x110
WORDS = (
    "the quick brown fox jumps over lazy dogs while seventeen wizards vex jolly "
    "people beneath grey moonlit bridges and sing little letters of summer wood"
).split()

# What it is started with, and the key that has it write its file.
PROGRAMS = {
    "text": ("yore-text {file}", S),
    "scribe": ("yore-scribe {file}", S),
    "mousepad": ("mousepad {file}", S),
    "x11": ("env GDK_BACKEND=x11 mousepad {file}", S),
    "terminal": ("yore-terminal", D),
    "foot": ("foot sh -c 'stty -echo; cat > {file}'", D),
}


class Device:
    """An input device of the kernel's, for as long as this runs."""

    def __init__(self, name, keys, axes=()):
        self.device = os.open("/dev/uinput", os.O_WRONLY)
        for kind in (EV_KEY, *([EV_ABS] if axes else [])):
            fcntl.ioctl(self.device, UI_SET_EVBIT, kind)
        for key in keys:
            fcntl.ioctl(self.device, UI_SET_KEYBIT, key)
        for axis in axes:
            fcntl.ioctl(self.device, UI_SET_ABSBIT, axis)
        about = struct.pack("80sHHHHi", name.encode(), 3, 0x1, 0x1, 1, 0)
        most = [1000 if axis in axes else 0 for axis in range(64)]
        os.write(self.device, about + struct.pack("64i", *most) + bytes(3 * 64 * 4))
        fcntl.ioctl(self.device, UI_DEV_CREATE)
        time.sleep(1.5)

    def say(self, *events):
        for event in (*events, (EV_SYN, 0, 0)):
            os.write(self.device, struct.pack("llHHi", 0, 0, *event))

    def key(self, key, down):
        self.say((EV_KEY, key, int(down)))

    def close(self):
        fcntl.ioctl(self.device, UI_DEV_DESTROY)
        os.close(self.device)


class Pointer(Device):
    def __init__(self):
        super().__init__("yore check-keys pointer", [BTN_LEFT], [0, 1])

    def click(self, x, y):
        """In thousandths of the screen."""
        for at in (x - 10, x):
            self.say((EV_ABS, 0, at), (EV_ABS, 1, y))
            time.sleep(0.2)
        for down in (True, False):
            self.key(BTN_LEFT, down)
            time.sleep(0.1)


class Keyboard(Device):
    def __init__(self):
        super().__init__("yore check-keys", range(1, 128))

    def chord(self, *keys):
        for key in keys:
            self.key(key, True)
            time.sleep(0.03)
        for key in reversed(keys):
            self.key(key, False)
            time.sleep(0.03)

    def type(self, text, gap):
        """A key each `gap`, let go once the next is down, or before it is
        pressed again: as fast as a person or a scanner, never faster."""
        held = None

        def wait(part):
            # Never made up for where this program was late itself: no device
            # sends ten keys at once.
            time.sleep(gap * part)

        for letter in text:
            key = KEYS[letter]
            if held == key:
                self.key(held, False)
                held = None
            wait(0.5)
            self.key(key, True)
            wait(0.25)
            if held is not None:
                self.key(held, False)
            held = key
            wait(0.25)
        self.key(held, False)


def desktop():
    found = subprocess.run(["pgrep", "-x", "yore-compositor"], capture_output=True, text=True)
    if not found.stdout:
        sys.exit("no desktop is running")
    return int(found.stdout.split()[0])


libc = ctypes.CDLL(None, use_errno=True)
libc.ptrace.argtypes = [ctypes.c_long, ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p]
PTRACE_SEIZE, PTRACE_INTERRUPT, PTRACE_DETACH = 0x4206, 0x4207, 17
WALL = 0x40000000


def still(seconds):
    """Holds up the desktop's main thread, and none of its others."""
    main = desktop()
    if libc.ptrace(PTRACE_SEIZE, main, None, None) < 0:
        raise OSError(ctypes.get_errno(), "the desktop cannot be held up")
    libc.ptrace(PTRACE_INTERRUPT, main, None, None)
    os.waitpid(main, WALL)
    try:
        time.sleep(seconds)
    finally:
        libc.ptrace(PTRACE_DETACH, main, None, None)


def stopped(seconds):
    main = desktop()
    os.kill(main, signal.SIGSTOP)
    try:
        time.sleep(seconds)
    finally:
        os.kill(main, signal.SIGCONT)


class Trouble:
    """What the computer is busy with while something is typed."""

    def __init__(self, options):
        self.over = threading.Event()
        self.loops = [
            subprocess.Popen(["timeout", "120", "sh", "-c", "while :; do :; done"])
            for _ in range(options.busy)
        ]
        self.thread = None
        for hold, long in ((still, options.freeze), (stopped, options.stop)):
            if long:
                self.thread = threading.Thread(target=self.hold_up, args=(hold, long / 1000))
                self.thread.start()

    def hold_up(self, hold, long):
        while not self.over.wait(1):
            hold(long)
            self.over.wait(2)

    def end(self):
        self.over.set()
        if self.thread:
            self.thread.join()
        for loop in self.loops:
            loop.terminate()
            loop.wait()


class Session:
    def __init__(self, name):
        self.user = pwd.getpwnam(name)
        runtime = f"/run/user/{self.user.pw_uid}"
        display = min(
            entry
            for entry in os.listdir(runtime)
            if entry.startswith("wayland-") and not entry.endswith(".lock")
        )
        self.setting = [
            f"XDG_RUNTIME_DIR={runtime}",
            f"DBUS_SESSION_BUS_ADDRESS=unix:path={runtime}/bus",
        ]
        self.display = [f"WAYLAND_DISPLAY={display}", "XDG_CURRENT_DESKTOP=Yore"]
        self.unit = 0

    def run(self, *command, **options):
        return subprocess.run(
            ["runuser", "-u", self.user.pw_name, "--", "env", *self.setting, *command],
            check=True,
            **options,
        )

    def shell(self, script, *words, text=None):
        """What a script of the user's says; `words` are its arguments."""
        done = self.run("sh", "-c", script, "sh", *words, input=text, stdout=subprocess.PIPE,
                        encoding="utf8", errors="replace")
        return done.stdout

    def start(self, command):
        """As a service of the user's: it ends with `stop`."""
        self.unit += 1
        name = f"check-keys-{os.getpid()}-{self.unit}"
        setting = [word for value in self.display for word in ("-E", value)]
        self.run(
            "systemd-run", "--user", "--quiet", "--collect", f"--unit={name}", *setting,
            "--", "sh", "-c", command,
        )
        return name

    def stop(self, name):
        # It may have ended by itself.
        with contextlib.suppress(subprocess.CalledProcessError):
            self.run("systemctl", "--user", "stop", name, stderr=subprocess.DEVNULL)


def quiet(session, path):
    """The file, once nothing is written to it any more."""
    last, since = "", time.monotonic()
    while time.monotonic() - since < (2 if last else 15):
        time.sleep(0.2)
        text = session.shell('cat "$1"', path)
        if text != last:
            last, since = text, time.monotonic()
    return last


def check(program, options, session, keyboard, seed):
    ending = "wren" if program == "scribe" else "txt"
    file = os.path.join(options.folder, f"{program}.{ending}")
    session.shell(': > "$1"', file)
    command, saving = PROGRAMS[program]
    if program == "terminal":
        session.shell('cat > "$HOME/ck"', text=f"stty -echo; cat > {file}\n")
    unit = session.start(command.format(file=file))
    try:
        time.sleep(options.settle)
        if program == "x11":
            # Nobody asked for its window, as far as the desktop can tell:
            # it has the keyboard once it is clicked.
            pointer = Pointer()
            pointer.click(350, 500)
            pointer.close()
        if program == "terminal":
            # Its shell is the user's: what it runs is in a file, by a name of
            # letters.
            keyboard.type("sh ck\n", 0.05)
            time.sleep(1)
        words = random.Random(seed)
        if options.hold:
            want = None
        else:
            lines = [" ".join(words.choice(WORDS) for _ in range(6)) for _ in range(options.lines)]
            # A comment: a script's words would complete themselves.
            start = "// " if program == "scribe" else ""
            want = "".join(f"{start}{line}\n" for line in lines)
        trouble = Trouble(options)
        try:
            if options.hold:
                keyboard.key(A, True)
                time.sleep(options.hold / 1000)
                keyboard.key(A, False)
            else:
                keyboard.type(want, options.gap / 1000)
        finally:
            trouble.end()
        time.sleep(3)
        if program == "terminal" or program == "foot":
            keyboard.chord(28)
        keyboard.chord(CTRL, saving)
        got = quiet(session, file)
    finally:
        session.stop(unit)
        if program == "terminal":
            session.shell('rm -f "$HOME/ck"')
    if options.hold:
        due = max(0, options.hold - 400) * 30 // 1000 + 2
        count = got.count("a")
        print(f"{program}: {count} letters for {options.hold} ms, {due} are due", flush=True)
        return got.strip() == "a" * count and abs(count - due) <= max(3, due // 5)
    good = got.strip() == want.strip()
    letters = f"{len(want)} typed, {len(got)} there"
    print(f"{program}, round {seed}: {'right' if good else 'WRONG'} ({letters})", flush=True)
    if not good:
        for wanted, there in zip(want.split("\n"), got.split("\n") + [""] * options.lines):
            if wanted != there:
                print(f"  typed {wanted!r}\n  there {there[:160]!r}", flush=True)
    return good


def locked(user):
    """A locked desktop hands no program a key."""
    known = subprocess.run(
        ["loginctl", "show-user", user, "-p", "Display", "--value"], capture_output=True, text=True
    )
    asked = ["loginctl", "show-session", known.stdout.strip(), "-p", "LockedHint", "--value"]
    return subprocess.run(asked, capture_output=True, text=True).stdout.strip() == "yes"


def main():
    about = argparse.ArgumentParser(usage=__doc__)
    about.add_argument("programs", nargs="+", choices=PROGRAMS)
    for name, value in (("busy", 0), ("freeze", 0), ("stop", 0), ("gap", 20), ("hold", 0)):
        about.add_argument(f"--{name}", type=int, default=value)
    about.add_argument("--rounds", type=int, default=1)
    about.add_argument("--lines", type=int, default=8)
    about.add_argument("--settle", type=float, default=8)
    about.add_argument("--seed", type=int, default=1)
    about.add_argument("--user", default=os.environ.get("SUDO_USER", "yore"))
    options = about.parse_args()
    session = Session(options.user)
    if locked(options.user):
        sys.exit("the screen is locked")
    options.folder = session.shell("mktemp -d /tmp/check-keys-XXXXXX").strip()
    # The typist is on time whatever else the computer does.
    os.sched_setscheduler(0, os.SCHED_FIFO | os.SCHED_RESET_ON_FORK, os.sched_param(10))
    keyboard = Keyboard()
    try:
        rounds = [
            check(program, options, session, keyboard, options.seed + turn)
            for program in options.programs
            for turn in range(options.rounds)
        ]
    finally:
        keyboard.close()
        session.shell('rm -r "$1"', options.folder)
    print(f"{sum(rounds)} of {len(rounds)} right", flush=True)
    sys.exit(0 if all(rounds) else 1)


if __name__ == "__main__":
    main()
