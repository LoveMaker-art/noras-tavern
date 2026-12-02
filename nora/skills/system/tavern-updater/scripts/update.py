#!/usr/bin/env python3
"""Compatibility entry for installed callers; delegate to the canonical skill."""
from pathlib import Path
import runpy
import sys

if __name__ == '__main__':
    entry = Path(__file__).absolute().parents[2] / 'nora-updater/scripts/update.py'
    if entry.is_symlink() or not entry.is_file():
        raise SystemExit('Missing canonical nora-updater; preserve the original task and installation.')
    sys.dont_write_bytecode = True
    runpy.run_path(str(entry), run_name='__main__')
