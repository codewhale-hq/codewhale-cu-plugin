"""Use one spare X11 keycode for Unicode. Never change the user's clipboard."""
import ctypes
import fcntl
import json
import os
import re
import select
import signal
import stat
import subprocess
import sys
import time


def command(args):
    result = subprocess.run(args, capture_output=True, text=True, timeout=5, check=False)
    if result.returncode != 0:
        raise RuntimeError("x11_input_failed")
    return result.stdout


def mappings():
    return {int(key): value.strip() for key, value in re.findall(
        r"^keycode[ \t]+(\d+)[ \t]*=(.*)$", command(["xmodmap", "-pke"]), re.M)}


def type_unicode(req, client=None):
    text = req["text"]
    pin = req["expected"]
    window = int(pin["x11_window"], 16)
    # The parent closes this pipe on cancellation, timeout or disconnect.
    # Never read from it here, since it also carries the resident protocol.
    pipe = select.poll()
    pipe.register(sys.stdin, select.POLLHUP | select.POLLERR | getattr(select, "POLLRDHUP", 0))
    interrupted = False

    def interrupt(*_):
        nonlocal interrupted
        interrupted = True

    def check():
        if interrupted or pipe.poll(0):
            raise RuntimeError("cancelled")

    def owner():
        check()
        active = client.check_pin(pin)["ok"] if client else int(command(["xdotool", "getactivewindow"]).strip()) == window
        if not active:
            raise RuntimeError("input_owner_changed")

    path = os.path.join("/tmp", "codewhale-x11-" + str(os.getuid()) + ".lock")
    lock = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    handlers = {sig: signal.signal(sig, interrupt) for sig in (signal.SIGINT, signal.SIGTERM)}
    spare = mapped = pending = error = None
    sent = False
    try:
        info = os.fstat(lock)
        if info.st_uid != os.getuid() or not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600 or info.st_nlink != 1:
            raise RuntimeError("unsafe_lock_file")
        while True:
            check()
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                time.sleep(0.05)
        spare = next((k for k, v in mappings().items() if not v), None)
        if spare is None:
            raise RuntimeError("x11_keymap_unavailable")
        xlib = client.xlib if client else ctypes.CDLL("libX11.so.6")
        xlib.XStringToKeysym.argtypes = [ctypes.c_char_p]
        xlib.XStringToKeysym.restype = ctypes.c_ulong
        if client:
            client._ensure_keymap()
            # Build the complete ASCII plan before inserting a single character.
            ascii_keys = {ch: client.ascii_key(ch) for ch in set(text) if ch.isascii()}
            if not all(ascii_keys.values()):
                return {"ok": False, "error": "x11_keymap_unavailable", "action_sent": False, "fallback": True}
        for chunk in re.findall(r"[\x00-\x7f]{1,8}|[^\x00-\x7f]", text):
            owner()
            if chunk.isascii():
                if client:
                    for char in chunk:
                        owner()
                        sent = True
                        client.tap_character(*ascii_keys[char])
                        time.sleep(0.012)
                else:
                    sent = True
                    command(["xdotool", "type", "--delay", "12", "--", chunk])
                continue
            if mappings().get(spare) != (mapped or ""):
                raise RuntimeError("x11_keymap_changed")
            symbol = "U" + format(ord(chunk), "04X")
            target = xlib.XStringToKeysym(symbol.encode())
            if not target:
                raise RuntimeError("x11_keymap_unavailable")
            # Defer cancellation until the mapping can be identified and restored.
            pending = symbol
            command(["xmodmap", "-e", f"keycode {spare} = {symbol}"])
            current = mappings().get(spare)
            if not current or target not in [xlib.XStringToKeysym(token.encode()) for token in current.split()]:
                raise RuntimeError("x11_keymap_changed")
            mapped, pending = current, None
            time.sleep(0.1)
            owner()
            sent = True
            shifted = chunk != chunk.lower()
            if client:
                client.tap_character(spare, shifted)
            else:
                command(["xdotool", "key", ("shift+" if shifted else "") + symbol])
            time.sleep(0.2)
        check()
    except Exception as exc:
        error = str(exc) if isinstance(exc, RuntimeError) else "x11_input_failed"
    finally:
        if mapped or pending:
            try:
                # The set may have succeeded even if its readback failed. Only
                # clear the exact mapping we installed, never another layout.
                current = mappings().get(spare)
                if current and current in (mapped, pending):
                    command(["xmodmap", "-e", f"keycode {spare} ="])
                    if mappings().get(spare) != "":
                        error = "x11_keymap_cleanup_failed"
                elif current != "":
                    error = "x11_keymap_changed"
            except Exception:
                error = "x11_keymap_cleanup_failed"
        os.close(lock)
        for sig, handler in handlers.items():
            signal.signal(sig, handler)
    return {"ok": error is None, "error": error, "action_sent": sent}


if __name__ == "__main__":
    print(json.dumps(type_unicode(json.loads(sys.stdin.buffer.readline()))), flush=True)
