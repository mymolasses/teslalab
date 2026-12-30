#!/usr/bin/env python3
"""Build x86_64 Linux ELF64 shared library libunbuf.so on macOS using Apple clang."""
import os
import struct
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, "libunbuf.c")
OBJ = os.path.join(ROOT, "libunbuf.o")
OUT = os.path.join(ROOT, "libunbuf.so")

# Reuse the exact tested ELF64 builder from build_teslahook.py by importing and pointing it at our paths.
HOOK_DIR = os.path.abspath(os.path.join(ROOT, "..", "src", "hook"))
sys.path.insert(0, HOOK_DIR)
import build_teslahook as bt  # noqa: E402

bt.SRC = SRC
bt.OBJ = OBJ
bt.OUT = OUT

if __name__ == "__main__":
    bt.build_so()
    if os.path.exists(OBJ):
        os.remove(OBJ)
    print("BUILT:", OUT, os.path.getsize(OUT), "bytes")
