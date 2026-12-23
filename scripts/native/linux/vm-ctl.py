#!/usr/bin/env python3
"""Drives the guest of run-vm.sh over QMP ($YORE_LINUX_QMP).

  vm-ctl.py shot out.png [monitor]  a screenshot of a monitor (0: the first)
  vm-ctl.py key ctrl-alt-f2 a ret   key chords (QEMU key names)
  vm-ctl.py type "text"             text, as a US keyboard types it
  vm-ctl.py move X Y | click X Y [left|right] | dblclick X Y
  vm-ctl.py drag X1 Y1 X2 Y2        pointer places in display pixels
  vm-ctl.py quit
The pointer needs the display's size: WIDTH and HEIGHT, as run-vm.sh."""
import json, os, socket, sys, time

PATH = os.environ.get("YORE_LINUX_QMP", "/tmp/yore-linux-vm.qmp")
WIDTH, HEIGHT = int(os.environ.get("WIDTH", 1440)), int(os.environ.get("HEIGHT", 900))

class Qmp:
    def __init__(self):
        self.socket = socket.socket(socket.AF_UNIX)
        self.socket.settimeout(20)
        self.socket.connect(PATH)
        self.file = self.socket.makefile("rw")
        self.file.readline()
        self.run("qmp_capabilities")
    def run(self, command, **arguments):
        self.file.write(json.dumps({"execute": command, "arguments": arguments}) + "\n")
        self.file.flush()
        while True:
            line = self.file.readline()
            if not line:
                return None
            answer = json.loads(line)
            if "error" in answer:
                raise SystemExit(f"{command}: {answer['error']['desc']}")
            if "return" in answer:
                return answer["return"]
    def events(self, *events):
        self.run("input-send-event", events=list(events))
    def move(self, x, y):
        self.events(*({"type": "abs", "data": {"axis": axis, "value": int(at * 32767 / (size - 1))}}
                      for axis, at, size in (("x", x, WIDTH), ("y", y, HEIGHT))))
    def button(self, down, name="left"):
        self.events({"type": "btn", "data": {"down": down, "button": name}})
    def chord(self, chord):
        names = {"minus": "minus"}.get(chord) and [chord] or chord.split("-")
        self.run("send-key", keys=[{"type": "qcode", "data": name} for name in names])
        time.sleep(0.06)

PLAIN = {" ": "spc", "\n": "ret", "\t": "tab", "-": "minus", "=": "equal", "[": "bracket_left", "]": "bracket_right",
         ";": "semicolon", "'": "apostrophe", "`": "grave_accent", "\\": "backslash", ",": "comma", ".": "dot", "/": "slash"}
SHIFTED = dict(zip('!@#$%^&*()_+{}:"~|<>?', ["1","2","3","4","5","6","7","8","9","0","minus","equal","bracket_left",
               "bracket_right","semicolon","apostrophe","grave_accent","backslash","comma","dot","slash"]))

def main(command, *args):
    qmp = Qmp()
    at = [int(float(each)) for each in args if each.replace(".", "").isdigit()]
    if command == "shot":
        # A second argument is the monitor, from 0.
        head = {"device": "gpu", "head": int(args[1])} if len(args) > 1 else {}
        qmp.run("screendump", filename=os.path.abspath(args[0]), format="png", **head)
    elif command == "key":
        for chord in args: qmp.chord(chord)
    elif command == "type":
        for char in args[0]:
            if char in SHIFTED: keys = ["shift", SHIFTED[char]]
            elif char.isupper(): keys = ["shift", char.lower()]
            else: keys = [PLAIN.get(char, char)]
            qmp.run("send-key", keys=[{"type": "qcode", "data": key} for key in keys])
            time.sleep(0.05)
    elif command == "move":
        qmp.move(*at)
    elif command in ("click", "dblclick"):
        name = args[2] if len(args) > 2 else "left"
        qmp.move(*at[:2]); time.sleep(0.1)
        for _ in range(2 if command == "dblclick" else 1):
            qmp.button(True, name); time.sleep(0.05); qmp.button(False, name); time.sleep(0.08)
    elif command == "drag":
        x1, y1, x2, y2 = at
        qmp.move(x1, y1); time.sleep(0.1); qmp.button(True); time.sleep(0.1)
        for step in range(1, 21):
            qmp.move(x1 + (x2 - x1) * step / 20, y1 + (y2 - y1) * step / 20); time.sleep(0.02)
        qmp.button(False)
    elif command == "quit":
        qmp.run("quit")
    else:
        raise SystemExit(__doc__)

if len(sys.argv) < 2: raise SystemExit(__doc__)
main(*sys.argv[1:])
