"""Compatibility entry point; capture-window-wheel.py defaults to Glyphs."""
import runpy
from pathlib import Path

runpy.run_path(str(Path(__file__).with_name('capture-window-wheel.py')), run_name='__main__')
