import base64
import collections
import ctypes
import hashlib
import json
import math
import operator
import os
import random
import re
import select
import struct
import sys
import time
import zlib

try:
    import pyatspi
    HAS_ATSPI = True
except Exception:
    pyatspi = None
    HAS_ATSPI = False


def input_pipe():
    pipe = select.poll()
    pipe.register(sys.stdin, select.POLLHUP | select.POLLERR | getattr(select, "POLLRDHUP", 0))
    return pipe


class XWindowAttributes(ctypes.Structure):
    _fields_ = [
        ("x", ctypes.c_int),
        ("y", ctypes.c_int),
        ("width", ctypes.c_int),
        ("height", ctypes.c_int),
        ("border_width", ctypes.c_int),
        ("depth", ctypes.c_int),
        ("visual", ctypes.c_void_p),
        ("root", ctypes.c_ulong),
        ("c_class", ctypes.c_int),
        ("bit_gravity", ctypes.c_int),
        ("win_gravity", ctypes.c_int),
        ("backing_store", ctypes.c_int),
        ("backing_planes", ctypes.c_ulong),
        ("backing_pixel", ctypes.c_ulong),
        ("save_under", ctypes.c_int),
        ("colormap", ctypes.c_ulong),
        ("map_installed", ctypes.c_int),
        ("map_state", ctypes.c_int),
        ("all_event_masks", ctypes.c_long),
        ("your_event_mask", ctypes.c_long),
        ("do_not_propagate_mask", ctypes.c_long),
        ("override_redirect", ctypes.c_int),
        ("screen", ctypes.c_void_p),
    ]


class XImage(ctypes.Structure):
    _fields_ = [
        ("width", ctypes.c_int),
        ("height", ctypes.c_int),
        ("xoffset", ctypes.c_int),
        ("format", ctypes.c_int),
        ("data", ctypes.c_void_p),
        ("byte_order", ctypes.c_int),
        ("bitmap_unit", ctypes.c_int),
        ("bitmap_bit_order", ctypes.c_int),
        ("bitmap_pad", ctypes.c_int),
        ("depth", ctypes.c_int),
        ("bytes_per_line", ctypes.c_int),
        ("bits_per_pixel", ctypes.c_int),
        ("red_mask", ctypes.c_ulong),
        ("green_mask", ctypes.c_ulong),
        ("blue_mask", ctypes.c_ulong),
    ]


class XClientMessageEvent(ctypes.Structure):
    _fields_ = [
        ("type", ctypes.c_int),
        ("serial", ctypes.c_ulong),
        ("send_event", ctypes.c_int),
        ("display", ctypes.c_void_p),
        ("window", ctypes.c_ulong),
        ("message_type", ctypes.c_ulong),
        ("format", ctypes.c_int),
        ("data", ctypes.c_long * 5),
        ("_pad", ctypes.c_long * 12),
    ]


ERROR_HANDLER_TYPE = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)
_x_err_flag = [0]


def _on_x_error(_display, _event):
    _x_err_flag[0] = 1
    return 0


_X_ERROR_HANDLER_CB = ERROR_HANDLER_TYPE(_on_x_error)

PASSIVE_ROLES = frozenset({
    "panel",
    "filler",
    "section",
    "grouping",
    "scroll pane",
    "viewport",
    "document frame",
    "document web",
    "layered pane",
    "split pane",
    "page tab list",
    "unknown",
    "redundant object",
    "paragraph",
    "static",
    "internal frame",
    "glass pane",
    "root pane",
    "frame",
})

LABEL_FALLBACK_ROLES = frozenset({
    "push button",
    "check box",
    "radio button",
    "toggle button",
    "text",
    "entry",
    "password text",
    "combo box",
    "slider",
    "spin button",
    "menu item",
    "page tab",
    "link",
    "switch",
})

MOD_KEYSYMS = {
    "ctrl": "Control_L",
    "control": "Control_L",
    "alt": "Alt_L",
    "shift": "Shift_L",
    "super": "Super_L",
    "meta": "Super_L",
    "logo": "Super_L",
    "win": "Super_L",
    "cmd": "Super_L",
    "altgr": "ISO_Level3_Shift",
}

ASCII_KEYSYMS = {
    " ": "space",
    "!": "exclam",
    '"': "quotedbl",
    "#": "numbersign",
    "$": "dollar",
    "%": "percent",
    "&": "ampersand",
    "'": "apostrophe",
    "(": "parenleft",
    ")": "parenright",
    "*": "asterisk",
    "+": "plus",
    ",": "comma",
    "-": "minus",
    ".": "period",
    "/": "slash",
    ":": "colon",
    ";": "semicolon",
    "<": "less",
    "=": "equal",
    ">": "greater",
    "?": "question",
    "@": "at",
    "[": "bracketleft",
    "\\": "backslash",
    "]": "bracketright",
    "^": "asciicircum",
    "_": "underscore",
    "`": "grave",
    "{": "braceleft",
    "|": "bar",
    "}": "braceright",
    "~": "asciitilde",
    "\n": "Return",
    "\r": "Return",
    "\t": "Tab",
}


def norm_win_id(wid):
    if not wid:
        return None
    return f"0x{int(wid):08x}"


def parse_win_id(val):
    if isinstance(val, int):
        return val
    if isinstance(val, str):
        s = val.strip()
        return int(s, 16) if s.lower().startswith("0x") else int(s)
    return 0


def proc_comm(pid):
    if not pid or pid <= 0:
        return None
    try:
        with open(f"/proc/{pid}/comm", "r", encoding="utf-8", errors="replace") as f:
            val = f.read().strip()
            return val or None
    except OSError:
        return None


def encode_png(rgb_bytes, width, height):
    stride = width * 3
    raw = bytearray(height * (stride + 1))
    mv = memoryview(rgb_bytes)
    for y in range(height):
        dst = y * (stride + 1)
        raw[dst] = 0
        raw[dst + 1 : dst + 1 + stride] = mv[y * stride : (y + 1) * stride]

    def chunk(tag, data):
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw), 1)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


class X11Client:
    def __init__(self):
        self.xlib = None
        self.xtst = None
        self.display = None
        self.root = 0
        self.atoms = {}
        self.keymap = None
        self.shift_kc = 0
        self._init_libs()

    def _init_libs(self):
        if not os.environ.get("DISPLAY"):
            return
        try:
            xlib = ctypes.CDLL("libX11.so.6")
        except OSError:
            return
        xlib.XOpenDisplay.argtypes = [ctypes.c_char_p]
        xlib.XOpenDisplay.restype = ctypes.c_void_p
        xlib.XCloseDisplay.argtypes = [ctypes.c_void_p]
        xlib.XCloseDisplay.restype = ctypes.c_int
        xlib.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
        xlib.XDefaultRootWindow.restype = ctypes.c_ulong
        xlib.XDefaultScreen.argtypes = [ctypes.c_void_p]
        xlib.XDefaultScreen.restype = ctypes.c_int
        xlib.XDisplayWidth.argtypes = [ctypes.c_void_p, ctypes.c_int]
        xlib.XDisplayWidth.restype = ctypes.c_int
        xlib.XDisplayHeight.argtypes = [ctypes.c_void_p, ctypes.c_int]
        xlib.XDisplayHeight.restype = ctypes.c_int
        xlib.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
        xlib.XInternAtom.restype = ctypes.c_ulong
        xlib.XGetWindowProperty.argtypes = [
            ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_long, ctypes.c_long,
            ctypes.c_int, ctypes.c_ulong,
            ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_int),
            ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong),
            ctypes.POINTER(ctypes.c_void_p),
        ]
        xlib.XGetWindowProperty.restype = ctypes.c_int
        xlib.XGetWindowAttributes.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(XWindowAttributes)]
        xlib.XGetWindowAttributes.restype = ctypes.c_int
        xlib.XTranslateCoordinates.argtypes = [
            ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_int, ctypes.c_int,
            ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_ulong),
        ]
        xlib.XTranslateCoordinates.restype = ctypes.c_int
        xlib.XQueryPointer.argtypes = [
            ctypes.c_void_p, ctypes.c_ulong,
            ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong),
            ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
            ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
            ctypes.POINTER(ctypes.c_uint),
        ]
        xlib.XQueryPointer.restype = ctypes.c_int
        xlib.XGetImage.argtypes = [
            ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_int,
            ctypes.c_uint, ctypes.c_uint, ctypes.c_ulong, ctypes.c_int,
        ]
        xlib.XGetImage.restype = ctypes.POINTER(XImage)
        xlib.XDestroyImage.argtypes = [ctypes.POINTER(XImage)]
        xlib.XDestroyImage.restype = ctypes.c_int
        xlib.XFree.argtypes = [ctypes.c_void_p]
        xlib.XFree.restype = ctypes.c_int
        xlib.XSendEvent.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.c_void_p]
        xlib.XSendEvent.restype = ctypes.c_int
        xlib.XMoveResizeWindow.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_uint, ctypes.c_uint]
        xlib.XMoveResizeWindow.restype = ctypes.c_int
        xlib.XFlush.argtypes = [ctypes.c_void_p]
        xlib.XFlush.restype = ctypes.c_int
        xlib.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
        xlib.XSync.restype = ctypes.c_int
        xlib.XSetErrorHandler.argtypes = [ERROR_HANDLER_TYPE]
        xlib.XSetErrorHandler.restype = ctypes.c_void_p
        xlib.XStringToKeysym.argtypes = [ctypes.c_char_p]
        xlib.XStringToKeysym.restype = ctypes.c_ulong
        xlib.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        xlib.XKeysymToKeycode.restype = ctypes.c_ubyte
        xlib.XDisplayKeycodes.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int)]
        xlib.XDisplayKeycodes.restype = ctypes.c_int
        xlib.XGetKeyboardMapping.argtypes = [ctypes.c_void_p, ctypes.c_ubyte, ctypes.c_int, ctypes.POINTER(ctypes.c_int)]
        xlib.XGetKeyboardMapping.restype = ctypes.POINTER(ctypes.c_ulong)
        xlib.XWarpPointer.argtypes = [
            ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong,
            ctypes.c_int, ctypes.c_int, ctypes.c_uint, ctypes.c_uint,
            ctypes.c_int, ctypes.c_int,
        ]
        xlib.XWarpPointer.restype = ctypes.c_int

        xlib.XSetErrorHandler(_X_ERROR_HANDLER_CB)
        self.xlib = xlib
        try:
            xtst = ctypes.CDLL("libXtst.so.6")
            xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
            xtst.XTestFakeMotionEvent.restype = ctypes.c_int
            xtst.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
            xtst.XTestFakeButtonEvent.restype = ctypes.c_int
            xtst.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
            xtst.XTestFakeKeyEvent.restype = ctypes.c_int
            self.xtst = xtst
        except OSError:
            self.xtst = None
        self.connect()

    def connect(self):
        if not self.xlib:
            return False
        if self.display:
            return True
        disp = self.xlib.XOpenDisplay(None)
        if not disp:
            return False
        self.display = disp
        self.root = self.xlib.XDefaultRootWindow(disp)
        self.atoms = {}
        for name in (
            "_NET_CLIENT_LIST_STACKING",
            "_NET_ACTIVE_WINDOW",
            "_NET_WM_PID",
            "_NET_WM_NAME",
            "UTF8_STRING",
            "WM_NAME",
            "WM_CLASS",
            "_NET_FRAME_EXTENTS",
            "_GTK_FRAME_EXTENTS",
            "WM_TRANSIENT_FOR",
            "_NET_WM_WINDOW_TYPE",
            "_NET_WM_WINDOW_TYPE_DIALOG",
            "_NET_MOVERESIZE_WINDOW",
            "_NET_WM_STATE",
            "_NET_WM_STATE_MAXIMIZED_VERT",
            "_NET_WM_STATE_MAXIMIZED_HORZ",
            "_NET_CLOSE_WINDOW",
        ):
            self.atoms[name] = self.xlib.XInternAtom(disp, name.encode("ascii"), 0)
        self.keymap = None
        return True

    def ready(self):
        return bool(self.display or self.connect())

    def _get_prop(self, wid, atom_name, max_len=4096):
        atom = self.atoms.get(atom_name)
        if not atom or not self.display:
            return None, 0
        actual_type = ctypes.c_ulong(0)
        actual_format = ctypes.c_int(0)
        nitems = ctypes.c_ulong(0)
        bytes_after = ctypes.c_ulong(0)
        prop_ptr = ctypes.c_void_p(0)
        _x_err_flag[0] = 0
        rc = self.xlib.XGetWindowProperty(
            self.display, wid, atom, 0, max_len, 0, 0,
            ctypes.byref(actual_type), ctypes.byref(actual_format),
            ctypes.byref(nitems), ctypes.byref(bytes_after), ctypes.byref(prop_ptr),
        )
        if rc != 0 or _x_err_flag[0] or not prop_ptr.value or actual_format.value == 0:
            if prop_ptr.value:
                self.xlib.XFree(prop_ptr)
            return None, 0
        try:
            fmt = actual_format.value
            count = nitems.value
            if fmt == 32:
                arr = ctypes.cast(prop_ptr, ctypes.POINTER(ctypes.c_ulong))
                return [int(arr[i]) for i in range(count)], 32
            if fmt == 16:
                arr = ctypes.cast(prop_ptr, ctypes.POINTER(ctypes.c_ushort))
                return [int(arr[i]) for i in range(count)], 16
            if fmt == 8:
                return ctypes.string_at(prop_ptr.value, count), 8
            return None, 0
        finally:
            self.xlib.XFree(prop_ptr)

    def _window_geometry(self, wid):
        attrs = XWindowAttributes()
        _x_err_flag[0] = 0
        ok = self.xlib.XGetWindowAttributes(self.display, wid, ctypes.byref(attrs))
        if not ok or _x_err_flag[0]:
            return None
        rx = ctypes.c_int(0)
        ry = ctypes.c_int(0)
        child = ctypes.c_ulong(0)
        _x_err_flag[0] = 0
        translated = self.xlib.XTranslateCoordinates(
            self.display, wid, self.root, 0, 0,
            ctypes.byref(rx), ctypes.byref(ry), ctypes.byref(child),
        )
        if not translated or _x_err_flag[0]:
            return None
        return {
            "x": int(rx.value),
            "y": int(ry.value),
            "w": int(attrs.width),
            "h": int(attrs.height),
            "viewable": attrs.map_state == 2,
        }

    def _window_extents(self, wid):
        vals, fmt = self._get_prop(wid, "_NET_FRAME_EXTENTS", 16)
        if fmt == 32 and vals and len(vals) >= 4:
            return {"left": vals[0], "right": vals[1], "top": vals[2], "bottom": vals[3]}
        return {"left": 0, "right": 0, "top": 0, "bottom": 0}

    def _window_shadow(self, wid):
        vals, fmt = self._get_prop(wid, "_GTK_FRAME_EXTENTS", 16)
        if fmt == 32 and vals and len(vals) >= 4:
            return {"left": vals[0], "right": vals[1], "top": vals[2], "bottom": vals[3]}
        return None

    def _window_info(self, wid):
        client = self._window_geometry(wid)
        if client is None:
            return None
        ext = self._window_extents(wid)
        frame = {
            "x": client["x"] - ext["left"],
            "y": client["y"] - ext["top"],
            "w": client["w"] + ext["left"] + ext["right"],
            "h": client["h"] + ext["top"] + ext["bottom"],
        }
        pid_vals, pid_fmt = self._get_prop(wid, "_NET_WM_PID", 4)
        pid = int(pid_vals[0]) if pid_fmt == 32 and pid_vals else 0
        cls_raw, cls_fmt = self._get_prop(wid, "WM_CLASS", 256)
        wm_class = name = ""
        if cls_fmt == 8 and cls_raw:
            parts = [p.decode("utf-8", errors="replace") for p in cls_raw.split(b"\x00") if p]
            name = parts[0] if parts else ""
            if len(parts) >= 2:
                wm_class = f"{parts[0]}.{parts[1]}"
            elif parts:
                wm_class = parts[0]
        title_raw, title_fmt = self._get_prop(wid, "_NET_WM_NAME", 1024)
        if not title_raw:
            title_raw, title_fmt = self._get_prop(wid, "WM_NAME", 1024)
        title = title_raw.decode("utf-8", errors="replace") if title_fmt == 8 and title_raw else ""
        trans_vals, trans_fmt = self._get_prop(wid, "WM_TRANSIENT_FOR", 4)
        transient_for = norm_win_id(trans_vals[0]) if trans_fmt == 32 and trans_vals and trans_vals[0] else None
        type_vals, type_fmt = self._get_prop(wid, "_NET_WM_WINDOW_TYPE", 16)
        dialog_atom = self.atoms.get("_NET_WM_WINDOW_TYPE_DIALOG", 0)
        is_dialog = bool(type_fmt == 32 and type_vals and dialog_atom in type_vals)
        return {
            "id": norm_win_id(wid),
            "pid": pid,
            "wm_class": wm_class,
            "name": name,
            "comm": proc_comm(pid),
            "title": title,
            "viewable": client["viewable"],
            "client": {"x": client["x"], "y": client["y"], "w": client["w"], "h": client["h"]},
            "extents": ext,
            "shadow": self._window_shadow(wid),
            "frame": frame,
            "transient_for": transient_for,
            "is_dialog": is_dialog,
        }

    def cursor_pos(self):
        if not self.ready():
            return None
        rwin = ctypes.c_ulong(0)
        cwin = ctypes.c_ulong(0)
        rx = ctypes.c_int(0)
        ry = ctypes.c_int(0)
        wx = ctypes.c_int(0)
        wy = ctypes.c_int(0)
        mask = ctypes.c_uint(0)
        ok = self.xlib.XQueryPointer(
            self.display, self.root,
            ctypes.byref(rwin), ctypes.byref(cwin),
            ctypes.byref(rx), ctypes.byref(ry),
            ctypes.byref(wx), ctypes.byref(wy),
            ctypes.byref(mask),
        )
        if not ok:
            return None
        return {"x": int(rx.value), "y": int(ry.value)}

    def display_size(self):
        if not self.ready():
            return None
        scr = self.xlib.XDefaultScreen(self.display)
        return {
            "w": int(self.xlib.XDisplayWidth(self.display, scr)),
            "h": int(self.xlib.XDisplayHeight(self.display, scr)),
        }

    def snapshot(self):
        if not self.ready():
            return {"ok": False, "code": "no_x11"}
        stack_vals, stack_fmt = self._get_prop(self.root, "_NET_CLIENT_LIST_STACKING", 4096)
        has_ewmh = stack_fmt == 32 and stack_vals is not None
        active_vals, active_fmt = self._get_prop(self.root, "_NET_ACTIVE_WINDOW", 4)
        active = norm_win_id(active_vals[0]) if active_fmt == 32 and active_vals and active_vals[0] else None
        windows = None
        if has_ewmh:
            windows = []
            for wid in stack_vals:
                info = self._window_info(wid)
                if info is not None:
                    windows.append(info)
        return {
            "ok": True,
            "has_ewmh": has_ewmh,
            "active": active,
            "cursor": self.cursor_pos(),
            "display_size": self.display_size(),
            "windows": windows,
        }

    def _send_client_message(self, wid, atom_name, data):
        ev = XClientMessageEvent()
        ev.type = 33
        ev.send_event = 1
        ev.display = self.display
        ev.window = wid
        ev.message_type = self.atoms[atom_name]
        ev.format = 32
        for i in range(min(5, len(data))):
            ev.data[i] = int(data[i])
        self.xlib.XSendEvent(self.display, self.root, 0, 0x180000, ctypes.byref(ev))

    def activate_window(self, wid_val):
        if not self.ready():
            return {"ok": False}
        wid = parse_win_id(wid_val)
        if wid <= 0:
            return {"ok": False}
        self._send_client_message(wid, "_NET_ACTIVE_WINDOW", [2, 0, 0, 0, 0])
        self.xlib.XSync(self.display, 0)
        return {"ok": True}

    def close_window(self, wid_val):
        if not self.ready():
            return {"ok": False}
        wid = parse_win_id(wid_val)
        if wid <= 0:
            return {"ok": False}
        self._send_client_message(wid, "_NET_CLOSE_WINDOW", [0, 2, 0, 0, 0])
        self.xlib.XSync(self.display, 0)
        return {"ok": True}

    def set_window_frame(self, wid_val, x, y, w, h, wait_ms=60):
        if not self.ready():
            return {"ok": False, "code": "no_x11"}
        wid = parse_win_id(wid_val)
        before_info = self._window_info(wid)
        if before_info is None:
            return {"ok": False, "code": "window_not_found"}
        ext = before_info["extents"]
        client_w = max(1, int(round(w)) - ext["left"] - ext["right"])
        client_h = max(1, int(round(h)) - ext["top"] - ext["bottom"])
        ix = int(round(x))
        iy = int(round(y))
        self._send_client_message(
            wid,
            "_NET_WM_STATE",
            [0, self.atoms["_NET_WM_STATE_MAXIMIZED_VERT"], self.atoms["_NET_WM_STATE_MAXIMIZED_HORZ"], 2, 0],
        )
        gravity_flags = 1 | (0xF << 8) | (2 << 12)
        self._send_client_message(wid, "_NET_MOVERESIZE_WINDOW", [gravity_flags, ix, iy, client_w, client_h])
        self.xlib.XMoveResizeWindow(self.display, wid, ix, iy, client_w, client_h)
        self.xlib.XSync(self.display, 0)
        if wait_ms > 0:
            time.sleep(min(0.25, wait_ms / 1000.0))
        after_info = self._window_info(wid)
        after = after_info["frame"] if after_info else None
        requested = {"x": ix, "y": iy, "w": int(round(w)), "h": int(round(h))}
        verified = bool(
            after
            and abs(after["x"] - requested["x"]) <= 12
            and abs(after["y"] - requested["y"]) <= 36
            and abs(after["w"] - requested["w"]) <= 12
            and abs(after["h"] - requested["h"]) <= 36
        )
        return {
            "ok": True,
            "id": before_info["id"],
            "title": before_info["title"],
            "before": before_info["frame"],
            "after": after,
            "requested": requested,
            "verified": verified,
        }

    def move_pointer(self, x, y, glide_ms=0):
        if not self.ready():
            return {"ok": False, "code": "no_x11"}
        tx = int(round(x))
        ty = int(round(y))
        if glide_ms and glide_ms > 0:
            cur = self.cursor_pos()
            if cur:
                x0, y0 = cur["x"], cur["y"]
                dx = tx - x0
                dy = ty - y0
                dist = math.hypot(dx, dy)
                if dist > 6.0:
                    steps = max(3, min(42, int(glide_ms / 16)))
                    nx = -dy / dist
                    ny = dx / dist
                    sign = 1.0 if ((tx + ty) & 1) == 0 else -1.0
                    arc = min(42.0, dist * 0.11) * sign
                    cx = (x0 + tx) * 0.5 + nx * arc
                    cy = (y0 + ty) * 0.5 + ny * arc
                    step_s = (glide_ms / 1000.0) / steps
                    for i in range(1, steps):
                        t = i / float(steps)
                        s = t * t * t * (10.0 + t * (-15.0 + 6.0 * t))
                        inv = 1.0 - s
                        px = int(round(inv * inv * x0 + 2.0 * inv * s * cx + s * s * tx))
                        py = int(round(inv * inv * y0 + 2.0 * inv * s * cy + s * s * ty))
                        if self.xtst:
                            self.xtst.XTestFakeMotionEvent(self.display, -1, px, py, 0)
                        else:
                            self.xlib.XWarpPointer(self.display, 0, self.root, 0, 0, 0, 0, px, py)
                        self.xlib.XFlush(self.display)
                        time.sleep(step_s)
        if self.xtst:
            self.xtst.XTestFakeMotionEvent(self.display, -1, tx, ty, 0)
        else:
            self.xlib.XWarpPointer(self.display, 0, self.root, 0, 0, 0, 0, tx, ty)
        self.xlib.XSync(self.display, 0)
        return {"ok": True, "at": {"x": tx, "y": ty}}

    def button_event(self, button, down):
        if not self.ready() or not self.xtst:
            return {"ok": False, "fallback": True}
        self.xtst.XTestFakeButtonEvent(self.display, int(button), 1 if down else 0, 0)
        self.xlib.XSync(self.display, 0)
        return {"ok": True}

    def click(self, x, y, button=1, clicks=1, glide_ms=0, dwell_ms=0, repeat_delay_ms=65):
        if not self.ready() or not self.xtst:
            return {"ok": False, "fallback": True}
        if x is not None and y is not None:
            self.move_pointer(x, y, glide_ms=glide_ms)
        btn = int(button)
        cnt = max(1, min(3, int(clicks)))
        for i in range(cnt):
            if i > 0 and repeat_delay_ms > 0:
                time.sleep(repeat_delay_ms / 1000.0)
            self.xtst.XTestFakeButtonEvent(self.display, btn, 1, 0)
            self.xlib.XFlush(self.display)
            if dwell_ms > 0:
                time.sleep(dwell_ms / 1000.0)
            self.xtst.XTestFakeButtonEvent(self.display, btn, 0, 0)
            self.xlib.XSync(self.display, 0)
        return {"ok": True, "at": {"x": int(round(x)), "y": int(round(y))} if x is not None else None}

    def scroll(self, x, y, direction="down", amount=3, glide_ms=0, delay_ms=20):
        if not self.ready() or not self.xtst:
            return {"ok": False, "fallback": True}
        if x is not None and y is not None:
            self.move_pointer(x, y, glide_ms=glide_ms)
        btn = {"down": 5, "up": 4, "right": 7, "left": 6}.get(direction, 5)
        n = max(1, min(30, int(amount)))
        for i in range(n):
            if i > 0 and delay_ms > 0:
                time.sleep(delay_ms / 1000.0)
            self.xtst.XTestFakeButtonEvent(self.display, btn, 1, 0)
            self.xtst.XTestFakeButtonEvent(self.display, btn, 0, 0)
            self.xlib.XFlush(self.display)
        self.xlib.XSync(self.display, 0)
        return {"ok": True}

    def _ensure_keymap(self):
        if self.keymap is not None:
            return
        min_kc = ctypes.c_int(0)
        max_kc = ctypes.c_int(0)
        self.xlib.XDisplayKeycodes(self.display, ctypes.byref(min_kc), ctypes.byref(max_kc))
        count = max_kc.value - min_kc.value + 1
        syms_per = ctypes.c_int(0)
        table = self.xlib.XGetKeyboardMapping(self.display, min_kc.value, count, ctypes.byref(syms_per))
        mapping = {}
        if table:
            try:
                sp = syms_per.value
                for idx in range(count):
                    kc = min_kc.value + idx
                    base = idx * sp
                    if sp >= 1 and table[base]:
                        sym0 = int(table[base])
                        if sym0 not in mapping:
                            mapping[sym0] = (kc, False)
                    if sp >= 2 and table[base + 1]:
                        sym1 = int(table[base + 1])
                        if sym1 not in mapping:
                            mapping[sym1] = (kc, True)
            finally:
                self.xlib.XFree(table)
        self.keymap = mapping
        shift_sym = self.xlib.XStringToKeysym(b"Shift_L")
        self.shift_kc = int(self.xlib.XKeysymToKeycode(self.display, shift_sym)) if shift_sym else 0

    def check_pin(self, expected):
        """Re-read only the managed, viewable window receiving this input."""
        lost = {"ok": False, "code": "window_not_active"}
        if not self.ready() or not expected.get("pid"):
            return lost
        active, fmt = self._get_prop(self.root, "_NET_ACTIVE_WINDOW", 4)
        if fmt != 32 or not active or norm_win_id(active[0]) != expected["x11_window"]:
            return lost
        wid = active[0]
        stack, fmt = self._get_prop(self.root, "_NET_CLIENT_LIST_STACKING")
        if fmt != 32 or not stack or wid not in stack:
            return lost
        geom = self._window_geometry(wid)
        if not geom or not geom["viewable"] or geom["w"] <= 0 or geom["h"] <= 0:
            return lost
        pid, fmt = self._get_prop(wid, "_NET_WM_PID", 4)
        if fmt == 0 or (fmt == 32 and not (pid and pid[0])):
            # The JS backend resolves clients without _NET_WM_PID via XRes.
            if not expected.get("xres_verified"):
                return {"ok": False, "code": "need_xres"}
        elif fmt != 32 or pid[0] != expected["pid"]:
            return lost
        return {"ok": True}

    def send_key(self, text, repeat=1, delay_ms=25, down_only=False, up_only=False, expected=None):
        if not self.ready() or not self.xtst:
            return {"ok": False, "fallback": True}
        self._ensure_keymap()
        parts = [p.strip() for p in str(text).split("+") if p.strip()]
        if not parts:
            return {"ok": False, "fallback": True}
        keycodes = []
        for idx, p in enumerate(parts):
            sym_name = MOD_KEYSYMS.get(p.lower()) if idx < len(parts) - 1 else MOD_KEYSYMS.get(p.lower(), p)
            if len(sym_name) == 1 and sym_name in ASCII_KEYSYMS:
                sym_name = ASCII_KEYSYMS[sym_name]
            sym = self.xlib.XStringToKeysym(sym_name.encode("ascii", errors="ignore"))
            if not sym:
                return {"ok": False, "fallback": True}
            mapped = self.keymap.get(int(sym))
            if mapped:
                kc, need_shift = mapped
                if need_shift and idx == len(parts) - 1 and self.shift_kc and self.shift_kc not in keycodes:
                    keycodes.append(self.shift_kc)
                keycodes.append(kc)
            else:
                kc = int(self.xlib.XKeysymToKeycode(self.display, sym))
                if not kc:
                    return {"ok": False, "fallback": True}
                keycodes.append(kc)
        if down_only or up_only:
            if down_only:
                if expected and not self.check_pin(expected)["ok"]:
                    return {"ok": False, "code": "window_not_active"}
                pipe = input_pipe()
                if pipe.poll(0):
                    return {"ok": False, "code": "cancelled", "action_sent": False}
                for kc in keycodes:
                    self.xtst.XTestFakeKeyEvent(self.display, kc, 1, 0)
                self.xlib.XSync(self.display, 0)
                if not pipe.poll(0):
                    return {"ok": True}
                # A replacement owner may have released before this press.
            for kc in reversed(keycodes):
                self.xtst.XTestFakeKeyEvent(self.display, kc, 0, 0)
            self.xlib.XSync(self.display, 0)
            return {"ok": True} if up_only else {"ok": False, "code": "cancelled", "action_sent": True}
        n = max(1, min(100, int(repeat)))
        pipe = input_pipe()
        for i in range(n):
            if i > 0 and delay_ms > 0:
                time.sleep(delay_ms / 1000.0)
            if pipe.poll(0):
                return {"ok": False, "code": "cancelled", "completed_repeats": i}
            if expected and not self.check_pin(expected)["ok"]:
                return {"ok": False, "code": "window_not_active", "completed_repeats": i}
            for kc in keycodes:
                self.xtst.XTestFakeKeyEvent(self.display, kc, 1, 0)
            self.xlib.XFlush(self.display)
            for kc in reversed(keycodes):
                self.xtst.XTestFakeKeyEvent(self.display, kc, 0, 0)
            self.xlib.XSync(self.display, 0)
        return {"ok": True}

    def ascii_key(self, char):
        sym = self.xlib.XStringToKeysym(ASCII_KEYSYMS.get(char, char).encode("ascii"))
        entry = self.keymap.get(int(sym))
        return entry if entry and (not entry[1] or self.shift_kc) else None

    def tap_character(self, kc, need_shift, demo_mode=False):
        send = self.xtst.XTestFakeKeyEvent
        if need_shift and not send(self.display, self.shift_kc, 1, 0):
            raise RuntimeError("x11_input_failed")
        pressed = send(self.display, kc, 1, 0)
        if demo_mode:
            self.xlib.XFlush(self.display)
            time.sleep(random.uniform(0.008, 0.018))
        released = send(self.display, kc, 0, 0)
        shifted = not need_shift or send(self.display, self.shift_kc, 0, 0)
        self.xlib.XFlush(self.display)
        if not (pressed and released and shifted):
            raise RuntimeError("x11_input_failed")

    def type_ascii(self, text, delay_ms=2, demo_mode=False, expected=None):
        if not self.ready() or not self.xtst or not text.isascii():
            return {"ok": False, "fallback": True}
        self._ensure_keymap()
        plan = [self.ascii_key(ch) for ch in text]
        if not all(plan):
            return {"ok": False, "fallback": True}
        pipe = input_pipe()
        for i, (kc, need_shift) in enumerate(plan):
            if pipe.poll(0):
                return {"ok": False, "code": "cancelled", "action_sent": i > 0}
            if expected and not self.check_pin(expected)["ok"]:
                return {"ok": False, "code": "window_not_active", "action_sent": i > 0}
            self.tap_character(kc, need_shift, demo_mode)
            if demo_mode:
                gap = random.uniform(0.024, 0.056)
                if text[i] in " .,!?;:\n":
                    gap += random.uniform(0.025, 0.065)
                time.sleep(gap)
            elif delay_ms > 0:
                time.sleep(delay_ms / 1000.0)
        self.xlib.XSync(self.display, 0)
        return {"ok": True, "chars": len(plan)}

    def capture(self, x=None, y=None, w=None, h=None, window_id=None, max_dimension=None, if_none_match=None, out_file=None):
        if not self.ready():
            return {"ok": False, "code": "no_x11"}
        drawable = self.root
        disp = self.display_size()
        if not disp or disp["w"] <= 0 or disp["h"] <= 0:
            return {"ok": False, "code": "capture_failed"}
        if window_id:
            wid = parse_win_id(window_id)
            geom = self._window_geometry(wid)
            if not geom or not geom["viewable"] or geom["w"] <= 0 or geom["h"] <= 0:
                return {"ok": False, "code": "window_not_viewable"}
            drawable = wid
            cx, cy, cw, ch = 0, 0, geom["w"], geom["h"]
            frame = {"x": geom["x"], "y": geom["y"], "w": geom["w"], "h": geom["h"]}
        else:
            cx = max(0, int(round(x))) if x is not None else 0
            cy = max(0, int(round(y))) if y is not None else 0
            cw = int(round(w)) if w is not None else disp["w"] - cx
            ch = int(round(h)) if h is not None else disp["h"] - cy
            cw = max(1, min(cw, disp["w"] - cx))
            ch = max(1, min(ch, disp["h"] - cy))
            frame = {"x": cx, "y": cy, "w": cw, "h": ch}
        _x_err_flag[0] = 0
        img_ptr = self.xlib.XGetImage(self.display, drawable, cx, cy, cw, ch, 0xFFFFFFFF, 2)
        if not img_ptr or _x_err_flag[0]:
            if img_ptr:
                self.xlib.XDestroyImage(img_ptr)
            return {"ok": False, "code": "capture_failed"}
        try:
            img = img_ptr.contents
            bpp = img.bits_per_pixel
            bpl = img.bytes_per_line
            byte_order = img.byte_order
            rm, gm, bm = img.red_mask, img.green_mask, img.blue_mask
            raw = ctypes.string_at(img.data, ch * bpl)
        finally:
            self.xlib.XDestroyImage(img_ptr)

        out_w, out_h = cw, ch
        if max_dimension and max(cw, ch) > max_dimension:
            scale = max_dimension / float(max(cw, ch))
            out_w = max(1, int(round(cw * scale)))
            out_h = max(1, int(round(ch * scale)))

        frame_hash = hashlib.blake2b(raw, digest_size=12).hexdigest()
        if if_none_match and if_none_match == frame_hash:
            return {
                "ok": True,
                "unchanged": True,
                "frame_hash": frame_hash,
                "frame": frame,
                "pixels": {"w": out_w, "h": out_h},
                "orig_pixels": {"w": cw, "h": ch},
            }

        rgb = bytearray(out_w * out_h * 3)
        dst_stride = out_w * 3
        bgrx32 = bpp == 32 and byte_order == 0 and rm == 0xFF0000 and gm == 0x00FF00 and bm == 0x0000FF
        rgbx32 = bpp == 32 and byte_order == 0 and rm == 0x0000FF and gm == 0x00FF00 and bm == 0xFF0000
        bgr24 = bpp == 24 and byte_order == 0 and rm == 0xFF0000 and gm == 0x00FF00 and bm == 0x0000FF
        if bgrx32 or rgbx32:
            r_off, g_off, b_off = (2, 1, 0) if bgrx32 else (0, 1, 2)
            mv_raw = memoryview(raw)
            if out_w == cw and out_h == ch:
                for row_i in range(ch):
                    src = mv_raw[row_i * bpl : row_i * bpl + cw * 4]
                    dst = row_i * dst_stride
                    rgb[dst : dst + dst_stride : 3] = src[r_off::4]
                    rgb[dst + 1 : dst + dst_stride : 3] = src[g_off::4]
                    rgb[dst + 2 : dst + dst_stride : 3] = src[b_off::4]
            elif out_w == 1:
                for y_i in range(out_h):
                    sy = int(y_i * ch / out_h)
                    off = sy * bpl
                    dst = y_i * 3
                    rgb[dst] = raw[off + r_off]
                    rgb[dst + 1] = raw[off + g_off]
                    rgb[dst + 2] = raw[off + b_off]
            else:
                x_idx = [int(x_i * cw / out_w) for x_i in range(out_w)]
                getter = operator.itemgetter(*x_idx)
                pack_row = struct.Struct(f"<{out_w}I").pack
                for y_i in range(out_h):
                    sy = int(y_i * ch / out_h)
                    row_u32 = mv_raw[sy * bpl : sy * bpl + cw * 4].cast("I")
                    packed = pack_row(*getter(row_u32))
                    dst = y_i * dst_stride
                    rgb[dst : dst + dst_stride : 3] = packed[r_off::4]
                    rgb[dst + 1 : dst + dst_stride : 3] = packed[g_off::4]
                    rgb[dst + 2 : dst + dst_stride : 3] = packed[b_off::4]
        elif bgr24:
            mv_raw = memoryview(raw)
            if out_w == cw and out_h == ch:
                for row_i in range(ch):
                    src = mv_raw[row_i * bpl : row_i * bpl + cw * 3]
                    dst = row_i * dst_stride
                    rgb[dst : dst + dst_stride : 3] = src[2::3]
                    rgb[dst + 1 : dst + dst_stride : 3] = src[1::3]
                    rgb[dst + 2 : dst + dst_stride : 3] = src[0::3]
            else:
                x_map = [int(x_i * cw / out_w) * 3 for x_i in range(out_w)]
                for y_i in range(out_h):
                    sy = int(y_i * ch / out_h)
                    off = sy * bpl
                    dst = y_i * dst_stride
                    for dx, sx3 in enumerate(x_map):
                        p = off + sx3
                        di = dst + dx * 3
                        rgb[di] = raw[p + 2]
                        rgb[di + 1] = raw[p + 1]
                        rgb[di + 2] = raw[p]
        else:
            return {"ok": False, "code": "unsupported_pixel_format"}

        png = encode_png(rgb, out_w, out_h)
        if out_file:
            with open(out_file, "wb") as f:
                f.write(png)
            return {
                "ok": True,
                "file": out_file,
                "bytes": len(png),
                "frame_hash": frame_hash,
                "frame": frame,
                "pixels": {"w": out_w, "h": out_h},
                "orig_pixels": {"w": cw, "h": ch},
            }
        return {
            "ok": True,
            "mime": "image/png",
            "data": base64.b64encode(png).decode("ascii"),
            "bytes": len(png),
            "frame_hash": frame_hash,
            "frame": frame,
            "pixels": {"w": out_w, "h": out_h},
            "orig_pixels": {"w": cw, "h": ch},
        }


def resolve_atspi_app(desktop, app_name, pid=0, *, deadline=None):
    """A known process must never fall back to another app with the same name."""
    target = (app_name or "").casefold()
    matches = []
    unreadable = False
    for i in range(desktop.childCount):
        if deadline is not None and time.monotonic() >= deadline:
            return None
        app = desktop.getChildAtIndex(i)
        if app is None:
            unreadable = True
            continue
        if pid:
            try:
                if app.get_process_id() == pid:
                    matches.append(app)
            except Exception:
                unreadable = True
        elif target:
            if (app.name or "").casefold() == target:
                matches.append(app)
        elif app.childCount:
            return app
    if deadline is not None and (len(matches) > 1 or (not matches and unreadable)):
        raise LookupError("incomplete application identity")
    return matches[0] if len(matches) == 1 else None


def window_titles(count, child_at, deadline=None):
    """Map only unique top-level names. Never narrow on incomplete identity."""
    titles = {}
    if count <= 256:
        for i in range(count):
            if deadline is not None and time.monotonic() >= deadline:
                return {}
            title = child_at(i).name
            if title:
                titles[title] = None if title in titles else i
    return titles


def window_path(root, req, path, *, reading=False):
    """Match a pinned X11 title to a unique accessible window. Keep paths app-relative."""
    if "window_title" not in req:
        return path
    try:
        index = window_titles(root.childCount, root.getChildAtIndex).get(req["window_title"])
        if index is not None:
            if reading and not path:
                return [index]
            if path[:1] == [index]:
                return path
    except Exception:
        pass
    return None


def resolve_atspi_path(root, target_path):
    node = root
    for k in target_path:
        found = None
        try:
            if 0 <= k < node.childCount:
                found = node.getChildAtIndex(k)
        except Exception:
            found = None
        if found is None:
            return None
        node = found
    return node


def usable_extents(rect):
    # AT-SPI uses INT_MIN for unavailable coordinates, including offscreen
    # controls that still support semantic actions. Never translate that value.
    limit = 0x7fffffff
    if rect is None:
        return None
    for pos, size in ((rect.x, rect.width), (rect.y, rect.height)):
        if not (isinstance(pos, (int, float)) and isinstance(size, (int, float))
                and -limit <= pos <= limit and 0 < size <= limit and pos + size / 2 <= limit):
            return None
    return rect


def raw_extents(node, coords):
    try:
        return node.queryComponent().getExtents(getattr(pyatspi, coords))
    except Exception:
        return None


def extents(node, coords):
    return usable_extents(raw_extents(node, coords))


def in_popup(node):
    try:
        return int(node.queryComponent().getLayer()) == 5
    except NotImplementedError:
        return False
    except Exception:
        return True


def path_in_popup(root, target_path):
    node = root
    for k in target_path:
        node = node.getChildAtIndex(k)
        if in_popup(node):
            return True
    return False


def app_facts(app):
    facts = {"pid": 0, "gtk4": None}
    try:
        facts["pid"] = app.get_process_id()
    except Exception:
        pass
    try:
        toolkit = app.get_toolkit_name()
        if toolkit:
            facts["gtk4"] = toolkit.lower() == "gtk" and int(app.get_toolkit_version().split(".")[0]) >= 4
    except Exception:
        pass
    return facts


def unplaced_surface(app, facts, index):
    if facts["gtk4"] is False:
        return None
    top, name = None, ""
    try:
        top = app.getChildAtIndex(index)
        name = top.name or ""
    except Exception:
        pass
    ext = extents(top, "DESKTOP_COORDS")
    if facts["gtk4"] is None and (ext is None or ext.x != 0 or ext.y != 0):
        return None
    return {"name": name, "w": ext.width if ext else None, "h": ext.height if ext else None}


def window_position(node, popup, desktop):
    # A resize between coordinate reads invalidates the pair.
    ext = None if popup or desktop is None else extents(node, "WINDOW_COORDS")
    if ext and (ext.width, ext.height) == (desktop.width, desktop.height):
        return {"x": ext.x, "y": ext.y}
    return None


def named_apps(desktop):
    apps = []
    for i in range(desktop.childCount):
        entry = {"name": None, "pid": 0}
        try:
            app = desktop.getChildAtIndex(i)
            if app is None:
                continue
            entry["pid"] = app.get_process_id()
        except Exception:
            pass
        try:
            entry["name"] = app.name or ""
        except Exception:
            pass
        apps.append(entry)
    return apps


def atspi_apps(req):
    if not HAS_ATSPI:
        return {"ok": False, "code": "no_atspi"}
    return {"ok": True, "apps": named_apps(pyatspi.Registry.getDesktop(0))}


def fallback_label(node, role):
    if role not in LABEL_FALLBACK_ROLES:
        return None
    try:
        desc = (getattr(node, "description", None) or "").strip()
        if desc:
            return desc
    except Exception:
        pass
    try:
        rel_type = getattr(pyatspi, "RELATION_LABELLED_BY", None)
        if rel_type is not None and hasattr(node, "getRelationSet"):
            for rel in node.getRelationSet():
                if rel.getRelationType() == rel_type:
                    for i in range(rel.getNTargets()):
                        tgt = rel.getTarget(i)
                        if not tgt:
                            continue
                        tname = (getattr(tgt, "name", None) or "").strip()
                        if tname:
                            return tname
                        try:
                            qt = tgt.queryText()
                            n = min(120, qt.characterCount)
                            if n > 0:
                                val = qt.getText(0, n).strip()
                                if val:
                                    return val
                        except Exception:
                            pass
    except Exception:
        pass
    return None


def control_states(state, role):
    """Only report negatives when the state is applicable and supported."""
    flags = {}

    def has(field):
        key = getattr(pyatspi, "STATE_" + field, None)
        return bool(state.contains(key)) if key is not None and state is not None else None

    if role in ("check box", "check menu item", "radio button", "radio menu item", "toggle button", "switch") or has("CHECKABLE"):
        checked = "mixed" if has("INDETERMINATE") else has("CHECKED")
        if checked is not None:
            flags["checked"] = checked
    for flag, applies in (("selected", "SELECTABLE"), ("expanded", "EXPANDABLE")):
        value = has(flag.upper())
        if value or (value is False and has(applies)):
            flags[flag] = value
    return flags


def text_attributes(text, limit, deadline):
    """Bound both the number of AT-SPI requests and the returned text offsets."""
    runs = []
    offset = 0
    try:
        total = text.characterCount
        while offset < min(limit, total) and len(runs) < 32 and time.monotonic() < deadline:
            attrs, start, end = text.getAttributeRun(offset, True)
            if not (0 <= start <= offset < end):
                break
            run = {"start": offset, "end": min(end, limit, total)}
            for item in attrs:
                key, _, value = item.partition(":")
                if key in ("style", "size", "weight", "underline", "rise", "text-position"):
                    run[key] = value[:48]
            runs.append(run)
            offset = run["end"]
        return {"text_runs": runs, "text_runs_truncated": offset < total}
    except Exception:
        return {"text_runs": runs or None, "text_runs_truncated": bool(runs)}


def cell_address(value):
    address = re.fullmatch(r"([A-Z]{1,4})([1-9][0-9]{0,7})", (value or "").strip().upper())
    if address:
        col = 0
        for letter in address[1]:
            col = col * 26 + ord(letter) - ord("A") + 1
        return int(address[2]) - 1, col - 1
    return None


def cell_region(value):
    parts = value.split(":")
    if len(parts) in (1, 2):
        first, last = cell_address(parts[0]), cell_address(parts[-1])
        if first and last:
            (top, left), (bottom, right) = first, last
            if (top <= bottom < 1048576 and left <= right < 16384
                    and (bottom - top + 1) * (right - left + 1) <= 1024):
                return first, last
    return None


def sheet_selection(root, path, node, deadline):
    """Read only the focused table. A visible cell need not be selected."""
    unknown = {"active_cell": None}
    multiple = False
    try:
        selection = node.querySelection()
        count = selection.nSelectedChildren
        multiple = count > 1
        if count == 1:
            child = selection.getSelectedChild(0)
            if child is not None and child.parent == node and child.getRoleName() == "table cell" and cell_address(child.name):
                return {"active_cell": child.name.upper()}
    except Exception:
        pass
    # Calc can expose no selected child even with a focused sheet. Read
    # the Name Box in this frame only. Never trust arbitrary text fields or
    # the formula input, which can contain an address as ordinary text.
    if not path:
        return unknown
    try:
        pending = collections.deque([(root.getChildAtIndex(path[0]), False)])
        left = 160
        while pending and time.monotonic() < deadline:
            item, in_box = pending.popleft()
            role = item.getRoleName()
            if in_box and role in ("text", "entry"):
                if item.getState().contains(pyatspi.STATE_FOCUSED):
                    return unknown
                text = item.queryText()
                if text.characterCount > 32:
                    return unknown
                value = text.getText(0, text.characterCount).strip().upper()
                if not multiple and cell_address(value):
                    return {"active_cell": value}
                parts = value.split(":")
                if len(parts) == 2 and all(map(cell_address, parts)):
                    return {"active_cell": None, "selection_range": value}
                return unknown
            if role == "tool bar" and item.name in ("Formula Tool Bar", "Formula Bar"):
                # The first panel is the Name Box. A later panel is the
                # formula input and must never substitute for a missing box.
                box = item.getChildAtIndex(0)
                if box.getRoleName() not in ("panel", "combo box"):
                    return unknown
                pending.clear()
                pending.append((box, True))
                continue
            if role not in ("frame", "panel", "filler", "root pane", "combo box"):
                continue
            for i in range(min(item.childCount, left)):
                if time.monotonic() >= deadline:
                    return unknown
                left -= 1
                pending.append((item.getChildAtIndex(i), in_box))
    except Exception:
        pass
    return unknown


def visible_cells(node, count, query, region=None):
    """Read the viewport of a virtual table in narrow strips, keeping native indices."""
    table = node.queryTable()
    cols = table.nColumns
    if cols <= 0:
        raise ValueError("table has no column stride")

    def cell(index):
        try:
            child = node.getChildAtIndex(index)
            state = child.getState()
            if state.contains(pyatspi.STATE_SHOWING):
                # Some toolkits return the merged origin for all covered cells.
                if region and cell_address(child.name) != divmod(index, cols):
                    return None, index, None
                return child, index, state
        except Exception:
            pass
        return None, index, None

    if region:
        (top, left), (bottom, right) = region
        return (cell(row * cols + col) if col < cols and row * cols + col < count else (None, -1, None)
                for row in range(top, bottom + 1) for col in range(left, right + 1))

    try:
        component = node.queryComponent()
        bounds = usable_extents(component.getExtents(pyatspi.DESKTOP_COORDS))
    except Exception:
        bounds = None

    def hit_cell(x, y):
        if not bounds or not (bounds.x <= x < bounds.x + bounds.width and bounds.y <= y < bounds.y + bounds.height):
            return None
        try:
            hit = component.getAccessibleAtPoint(x, y, pyatspi.DESKTOP_COORDS)
            if hit is not None and hit.parent == node and hit.getRoleName() == "table cell":
                index = hit.getIndexInParent()
                if 0 <= index < count and hit.getState().contains(pyatspi.STATE_SHOWING):
                    return index
        except Exception:
            pass
        return None

    # The exact corner can belong to a border, row header or scrollbar.
    # Only trust hits owned by this table. Keep the number of AT-SPI calls
    # fixed even if this toolkit never implements hit testing.
    origin = 0
    if bounds:
        for dx, dy in ((0, 0), (1, 1), (4, 4), (16, 8), (48, 8), (8, 24),
                       (48, 24), (80, 36), (bounds.width // 2, bounds.height // 2)):
            found = hit_cell(bounds.x + dx, bounds.y + dy)
            if found is not None:
                origin = found
                break

    def beyond(previous, across):
        # Hidden rows/columns occupy no screen space. The next visible
        # cell can therefore have a very distant native index.
        if previous is None or bounds is None:
            return None
        rect = extents(previous, "DESKTOP_COORDS")
        if rect is None or rect.width <= 0 or rect.height <= 0:
            return None
        index = hit_cell(rect.x + (rect.width if across else rect.width // 2),
                         rect.y + (rect.height // 2 if across else rect.height))
        if index is not None:
            return index % cols if across else index // cols
        return None

    # An explicit address may be far down the viewport. Probe it first, but
    # only publish it if the native cell reports that it is actually showing.
    address = cell_address(query)
    preferred = address[0] * cols + address[1] if address and address[1] < cols else None

    def visible():
        first_row, first_col = divmod(origin, cols)
        if preferred is not None and preferred < count:
            requested = cell(preferred)
            yield requested
        # Read narrow strips so a wide table does not consume the whole
        # budget on its first row. A merged header can hide cells on one
        # row without hiding their entire column, so sample the full strip.
        left = first_col
        right_edge = bottom_edge = None
        missing_strips = 0
        while left < cols and missing_strips < 2:
            rightmost = -1
            row = first_row
            missing_rows = 0
            while row * cols + left < count and missing_rows < 8:
                visible_row = False
                for col in range(left, min(left + 8, cols, count - row * cols)):
                    i = row * cols + col
                    if i == preferred:
                        current = requested
                    else:
                        current = cell(i)
                        yield current
                    if current[0] is not None:
                        visible_row = True
                        bottom_edge = current[0]
                        if col > rightmost:
                            rightmost, right_edge = col, current[0]
                missing_rows = 0 if visible_row else missing_rows + 1
                jump = beyond(bottom_edge, False) if missing_rows == 1 and rightmost >= 0 else None
                row = jump if jump is not None and jump > row else row + 1
            missing_strips = 0 if rightmost >= 0 else missing_strips + 1
            jump = beyond(right_edge, True) if missing_strips == 1 else None
            left = jump if jump is not None and jump >= left + 8 else left + 8

    return visible()


def child_nodes(node, count, exclude=None):
    for i in range(count):
        if i == exclude:
            continue
        try:
            child = node.getChildAtIndex(i)
        except Exception:
            child = None
        yield child, i, None


def atspi_walk(req):
    if not HAS_ATSPI:
        return {"ok": False, "code": "no_atspi"}
    desktop = pyatspi.Registry.getDesktop(0)
    app_name = req.get("app_name") or None
    root = resolve_atspi_app(desktop, app_name, req.get("pid") or 0)
    if root is None:
        return {"ok": True, "found": False}
    root_path = req.get("root_path")
    base_path = [int(k) for k in root_path] if isinstance(root_path, list) and root_path else []
    base_path = window_path(root, req, base_path, reading=True)
    if base_path is None:
        return {"ok": False, "code": "element_stale"}
    start = resolve_atspi_path(root, base_path) if base_path else root
    if start is None:
        return {"ok": False, "code": "element_stale"}

    detail = req.get("detail") or "summary"
    interactive = bool(req.get("interactive"))
    include_hidden = bool(req.get("include_hidden"))
    region = cell_region(req["cell_range"]) if isinstance(req.get("cell_range"), str) else None
    if "cell_range" in req and not region:
        return {"ok": False, "code": "bad_args"}
    has_filter = bool(req.get("query") or req.get("role") or region)
    if detail == "full":
        max_el, max_visited, max_depth, timeout_s = 1500, 3000, 36, 3.0
    elif has_filter:
        max_el, max_visited, max_depth, timeout_s = 1200, 3200, 32, 2.5
    elif interactive:
        max_el, max_visited, max_depth, timeout_s = 500, 2400, 28, 2.0
    else:
        max_el, max_visited, max_depth, timeout_s = 300, 1800, 16, 1.5

    if isinstance(req.get("max_elements"), int):
        max_el = max(1, min(2000, req["max_elements"]))
    if isinstance(req.get("max_depth"), int):
        max_depth = max(1, min(40, req["max_depth"]))
    if isinstance(req.get("timeout_ms"), (int, float)):
        timeout_s = max(0.2, min(10.0, float(req["timeout_ms"]) / 1000.0))

    deadline = time.monotonic() + timeout_s
    els = []
    truncated = False
    visited = 0
    surfaces = {}
    facts = app_facts(root)
    requested_role = (req.get("role") or "").casefold()
    grid_path = None
    selection = {}
    foreground = req.get("foreground") or {}
    modal = None
    if not base_path and facts["pid"] and facts["pid"] == foreground.get("pid"):
        try:
            index = window_titles(root.childCount, root.getChildAtIndex, deadline).get(foreground["title"])
            if index is not None:
                top = root.getChildAtIndex(index)
                dialog = foreground.get("dialog") or top.getRoleName() in ("dialog", "alert", "file chooser")
                if dialog and top.getState().contains(pyatspi.STATE_SHOWING):
                    modal = index
        except Exception:
            pass

    # Queue iterators, never entire child lists. Even a failing call to
    # getChildAtIndex must consume a visit and respect the walk deadline.
    def children(nodes, path, depth, popup):
        for child, index, state in nodes:
            yield child, path + [index], depth + 1, popup, state

    initial = (start, base_path, 0, facts["gtk4"] is not False and path_in_popup(root, base_path), None)
    queue = collections.deque([iter([initial])])
    deferred = collections.deque()
    has_focused_const = hasattr(pyatspi, "STATE_FOCUSED")
    has_enabled_const = hasattr(pyatspi, "STATE_ENABLED")
    has_sensitive_const = hasattr(pyatspi, "STATE_SENSITIVE")

    while queue or deferred:
        if len(els) >= max_el or visited >= max_visited or time.monotonic() >= deadline:
            truncated = True
            break
        pending = queue if queue else deferred
        item = next(pending[0], None)
        if item is None:
            pending.popleft()
            continue
        node, npath, depth, popup, state = item
        visited += 1
        if node is None:
            truncated = True
            continue
        if npath and npath[0] not in surfaces:
            surfaces[npath[0]] = unplaced_surface(root, facts, npath[0])
        unplaced = bool(npath) and surfaces[npath[0]] is not None
        if unplaced and not popup:
            popup = in_popup(node)
        try:
            role = node.getRoleName() or ""
        except Exception:
            role = ""
        if region and grid_path is None and role in ("menu bar", "menu", "tool bar", "status bar"):
            continue
        publish = not region or (grid_path is not None and role == "table cell")
        try:
            name = (node.name or "").strip() if publish else ""
        except Exception:
            name = ""
        focused = False
        enabled = True
        states = {}
        try:
            st = state if state is not None else node.getState()
            if has_focused_const:
                focused = bool(st.contains(pyatspi.STATE_FOCUSED))
            if has_enabled_const or has_sensitive_const:
                enabled = bool(
                    (has_enabled_const and st.contains(pyatspi.STATE_ENABLED))
                    or (has_sensitive_const and st.contains(pyatspi.STATE_SENSITIVE))
                )
            if publish:
                states = control_states(st, role)
        except Exception:
            pass
        try:
            child_count = node.childCount
        except Exception:
            child_count = 0

        skip_passive = False
        if interactive and detail != "full" and not focused and not name and child_count > 0 and role in PASSIVE_ROLES:
            try:
                desc = (getattr(node, "description", None) or "").strip()
            except Exception:
                desc = ""
            if not desc:
                skip_passive = True

        if publish and not skip_passive:
            ext = raw_extents(node, "DESKTOP_COORDS")
            collapsed = bool(
                interactive
                and detail != "full"
                and not focused
                and not include_hidden
                and ext is not None
                and (ext.width <= 1 or ext.height <= 1)
            )
            if not collapsed:
                ext = usable_extents(ext)
                label = name or fallback_label(node, role)
                txt = None
                formatting = {}
                try:
                    q = node.queryText()
                    total = q.characterCount
                    n = min(160, total)
                    if n > 0:
                        txt = q.getText(0, n)
                        if req.get("include_formatting") and (not requested_role or requested_role in role.casefold()):
                            formatting = text_attributes(q, n, deadline)
                        if total > n:
                            formatting["value_truncated"] = True
                    elif region and n == 0:
                        txt = ""
                except Exception:
                    pass
                acts = []
                try:
                    a = node.queryAction()
                    acts = [a.getName(i) for i in range(a.nActions)]
                except Exception:
                    pass
                els.append({
                    "index": len(els),
                    "path": npath,
                    "role": role or None,
                    "label": label or None,
                    "value": txt,
                    "focused": focused,
                    "enabled": enabled,
                    **states,
                    **formatting,
                    "position": {"x": ext.x, "y": ext.y} if ext else None,
                    "size": {"w": ext.width, "h": ext.height} if ext else None,
                    "actions": acts,
                    **({"window_position": window_position(node, popup, ext)} if unplaced else {}),
                })

        if region and grid_path is not None:
            continue
        if depth < max_depth and child_count > 0:
            if node is root and modal is not None and not has_filter:
                # Complete the dialog before the parent's toolbars or virtual
                # tables spend the read budget. Retain native paths and refs.
                queue.append(iter([(top, [modal], 1, popup, None)]))
                deferred.append(children(child_nodes(node, child_count, modal), npath, depth, popup))
                continue
            cells = None
            if role == "table" and (child_count > max_visited or region):
                if not region:
                    truncated = True
                try:
                    cells = visible_cells(node, child_count, req.get("query"), region)
                except Exception:
                    if region:
                        continue
                if cells is not None:
                    selection.setdefault("active_cell", None)
                    if focused:
                        selection = sheet_selection(root, npath, node, deadline)
                    if region:
                        # The range is the only requested subtree. Avoid reading
                        # metadata for unrelated controls and off-range cells.
                        queue.clear()
                        deferred.clear()
                        grid_path = npath
            descend = children(cells if cells is not None else child_nodes(node, child_count), npath, depth, popup)
            # Some applications expose thousands of menu items even when
            # their menus are closed. Read the document body first.
            if role in ("menu bar", "tool bar", "status bar") and not focused and "menu" not in requested_role:
                deferred.append(descend)
            elif cells is not None:
                if requested_role and "cell" not in requested_role:
                    deferred.append(descend)
                else:
                    queue.appendleft(descend)
            else:
                queue.append(descend)
        elif child_count > 0:
            truncated = True

    out = {
        "ok": True,
        "found": True,
        "name": root.name,
        "tree_pid": facts["pid"],
        **({"modal_index": modal} if modal is not None else {}),
        "elements": els,
        "truncated": truncated or bool(region and grid_path is None),
        "visited": visited,
        **selection,
    }
    if base_path:
        out["root_path"] = base_path
    unplaced = {str(k): v for k, v in surfaces.items() if v is not None}
    if unplaced:
        out["surfaces"] = {**facts, "windows": unplaced}
    return out


def atspi_resolve(req):
    if not HAS_ATSPI:
        return {"ok": False, "code": "no_atspi"}
    desktop = pyatspi.Registry.getDesktop(0)
    root = resolve_atspi_app(desktop, req.get("app_name") or None, req.get("pid") or 0)
    if root is None:
        return {"ok": True, "found": False, "element": None, "reason": "app_not_found"}
    target_path = window_path(root, req, req.get("path") or [])
    if target_path is None:
        return {"ok": True, "found": True, "element": None, "reason": "element_stale"}
    node = resolve_atspi_path(root, target_path)
    if node is None:
        return {"ok": True, "found": True, "element": None, "reason": "element_stale"}
    facts = app_facts(root)
    surface = unplaced_surface(root, facts, target_path[0]) if target_path else None
    ext = extents(node, "DESKTOP_COORDS")
    role = node.getRoleName() or ""
    label = (node.name or "").strip() or fallback_label(node, role)
    return {
        "ok": True,
        "found": True,
        "reason": None,
        **({"surfaces": {**facts, "windows": {str(target_path[0]): surface}}} if surface else {}),
        "element": {
            "role": role or None,
            "label": label or None,
            "position": {"x": ext.x, "y": ext.y} if ext else None,
            "size": {"w": ext.width, "h": ext.height} if ext else None,
            **({"window_position": window_position(node, path_in_popup(root, target_path), ext)} if surface else {}),
        },
    }


def foreground_controls(queue, foreground, deadline):
    """Keep every possible blocker, including unrelated popups and transients."""
    titles = window_titles(len(queue), lambda i: queue[i][0], deadline)
    active = titles.get(foreground["title"])
    if active is None:
        return queue
    omit = set()
    for title in foreground.get("background", ()):
        index = titles.get(title)
        if time.monotonic() >= deadline:
            return queue
        if index is None or index == active:
            continue
        window = queue[index][0]
        if window.getRoleName() == "frame" and hasattr(pyatspi, "STATE_ACTIVE") and hasattr(pyatspi, "STATE_MODAL"):
            state = window.getState()
            if not any(state.contains(flag) for flag in (pyatspi.STATE_ACTIVE, pyatspi.STATE_MODAL, pyatspi.STATE_FOCUSED)):
                omit.add(index)
    ordered = collections.deque([queue[active]])
    ordered.extend(item for i, item in enumerate(queue) if i != active and i not in omit)
    return ordered


def inspect_control(req, field):
    """Only a completed search can establish the absence of a popup or focus."""
    if not HAS_ATSPI:
        return {"ok": False, "code": "no_atspi"}
    deadline = time.monotonic() + 1.2
    seen = 0

    def incomplete(reason):
        return {"ok": False, "code": "probe_incomplete", "reason": reason, "visited": seen}

    try:
        desktop = pyatspi.Registry.getDesktop(0)
        pid = int(req.get("pid") or 0)
        root = resolve_atspi_app(desktop, req.get("app_name") or None, pid, deadline=deadline)
        if time.monotonic() >= deadline:
            return incomplete("deadline")
        if root is None:
            return {"ok": True, "found": False, field: None}
        foreground = req.get("foreground") or {}
        queue = collections.deque([(root, False)])
        while queue:
            if time.monotonic() >= deadline:
                return incomplete("deadline")
            node, in_menu = queue.popleft()
            count = node.childCount
            # Search the controls around a virtual grid, never its entire body.
            if count > (1000 if field == "popup" else 2000) and node.getRoleName() == "table":
                continue
            for i in range(count):
                if seen >= 4096:
                    return incomplete("node_limit")
                if time.monotonic() >= deadline:
                    return incomplete("deadline")
                seen += 1
                child = node.getChildAtIndex(i)
                if child is None:
                    return incomplete("missing_child")
                if field == "popup":
                    # A closed menu can expose hundreds of non-showing entries.
                    # Test these before a second round trip for each role. Avoid
                    # pruning unrelated panels where toolkit states can differ.
                    if in_menu and not child.getState().contains(pyatspi.STATE_SHOWING):
                        continue
                    role = child.getRoleName()
                    if not in_menu and role in ("menu", "menu item", "popup menu") and not child.getState().contains(pyatspi.STATE_SHOWING):
                        continue
                    match = role in ("menu item", "popup menu")
                else:
                    state = child.getState()
                    if not state.contains(pyatspi.STATE_SHOWING):
                        continue
                    match = state.contains(pyatspi.STATE_FOCUSED)
                if match:
                    value = {"role": child.getRoleName() or "", "label": (child.name or "").strip() or None}
                    if field == "control":
                        value["description"] = (getattr(child, "description", None) or "").strip() or None
                    if time.monotonic() >= deadline:
                        return incomplete("deadline")
                    return {"ok": True, "found": True, field: value, "visited": seen}
                # A depth cutoff can silently miss a deeply nested menu.
                queue.append((child, field == "popup" and role == "menu"))
            if node is root and pid and foreground.get("pid") == pid and 1 < len(queue) <= 256:
                queue = foreground_controls(queue, foreground, deadline)
    except Exception:
        return incomplete("native_error")
    if time.monotonic() >= deadline:
        return incomplete("deadline")
    return {"ok": True, "found": True, field: None, "visited": seen}


def atspi_popup(req):
    return inspect_control(req, "popup")


def atspi_focused(req):
    return inspect_control(req, "control")


def atspi_app_pid(req):
    if not HAS_ATSPI:
        return {"ok": False, "code": "no_atspi"}
    app = resolve_atspi_app(pyatspi.Registry.getDesktop(0), req.get("app_name") or None)
    pid = None
    try:
        pid = app.get_process_id() if app else None
    except Exception:
        pass
    return {"ok": True, "pid": pid}


def atspi_action(req):
    if not HAS_ATSPI:
        return {"ok": False, "code": "no_atspi"}
    desktop = pyatspi.Registry.getDesktop(0)
    root = resolve_atspi_app(desktop, req.get("app_name") or None, req.get("pid") or 0)
    if root is None:
        return {"ok": False, "code": "app_not_found"}
    path = window_path(root, req, req.get("path") or [])
    found = resolve_atspi_path(root, path) if path is not None else None
    if found is None:
        return {"ok": False, "code": "element_stale"}
    op = req.get("op")
    dispatched = False
    try:
        if op == "set_value":
            extra = str(req.get("value", ""))
            state = found.getState()
            if not state.contains(pyatspi.STATE_ENABLED):
                raise RuntimeError("element_disabled")
            try:
                editor = found.queryEditableText()
            except NotImplementedError:
                editor = None
            if editor is not None:
                if not state.contains(pyatspi.STATE_EDITABLE):
                    raise RuntimeError("element_read_only")
                dispatched = True
                if not editor.setTextContents(extra):
                    return {"ok": False, "code": "value_rejected"}
                text = found.queryText()
                after = text.getText(0, text.characterCount)
                if after != extra:
                    return {"ok": False, "code": "value_verification_failed", "sent": True}
            else:
                desired = float(extra)
                if not math.isfinite(desired):
                    raise RuntimeError("invalid_value")
                numeric = found.queryValue()
                dispatched = True
                numeric.currentValue = desired
                after = numeric.currentValue
                if after != desired:
                    return {"ok": False, "code": "value_verification_failed", "sent": True}
            return {"ok": True, "after": after}

        if op == "focus":
            if not found.getState().contains(pyatspi.STATE_FOCUSABLE):
                raise RuntimeError("element_not_focusable")
            component = found.queryComponent()
            dispatched = True
            if not component.grabFocus():
                return {"ok": False, "code": "focus_refused"}
            return {"ok": True}

        if op == "get_value":
            try:
                text = found.queryText()
                total = text.characterCount
                return {
                    "ok": True,
                    "kind": "text",
                    "value": text.getText(0, min(total, 4000)),
                    "characters": total,
                    "truncated": total > 4000,
                    **(text_attributes(text, 4000, time.monotonic() + 1) if req.get("include_formatting") else {}),
                }
            except Exception:
                try:
                    numeric = found.queryValue()
                    return {"ok": True, "kind": "numeric", "value": numeric.currentValue}
                except Exception:
                    return {"ok": False, "code": "no_value_interface"}

        if op == "select_text":
            text = found.queryText()
            total = text.characterCount
            rng = req.get("range")
            start, length = (int(rng[0]), int(rng[1])) if rng is not None else (total, 0)
            if min(start, length) < 0 or start + length > total:
                raise RuntimeError("range_out_of_bounds")
            if not length:
                dispatched = True
                if not text.setCaretOffset(start):
                    return {"ok": False, "code": "caret_rejected"}
                if text.caretOffset != start or text.getNSelections() != 0:
                    return {"ok": False, "code": "caret_verification_failed", "sent": True}
                return {"ok": True, "caret": start, "characters": total}
            count = text.getNSelections()
            if count > 1:
                return {"ok": False, "code": "multiple_selections"}
            dispatched = True
            selected = text.setSelection(0, start, start + length) if count else text.addSelection(start, start + length)
            if not selected:
                return {"ok": False, "code": "selection_rejected"}
            begin, end = text.getSelection(0)
            if (begin, end) != (start, start + length) or text.getNSelections() != 1:
                return {"ok": False, "code": "selection_verification_failed", "sent": True}
            return {"ok": True, "selected": {"start": begin, "end": end}, "text": text.getText(begin, min(end, begin + 500))}

        if op == "perform_action":
            a = found.queryAction()
            names = [a.getName(i) for i in range(a.nActions)]
            want = str(req.get("action") or "click").lower()
            match = next((n for n in names if n.lower() == want), None)
            if match is None and want == "click":
                match = next((n for n in names if n.lower() in ("click", "press", "activate")), None)
            if match is None:
                return {"ok": False, "code": "action_not_found: " + ",".join(names)}
            dispatched = True
            result = a.doAction(names.index(match))
            if result is False:
                return {"ok": False, "code": "action_refused", "sent": False}
            if result is not True:
                return {"ok": False, "code": "action_unconfirmed", "outcome_unknown": True}
            return {"ok": True, "sent": True}

        return {"ok": False, "code": f"unknown_op:{op}"}
    except Exception as e:
        return {"ok": False, "code": str(e), **({"outcome_unknown": True} if dispatched else {})}


def main():
    x11 = X11Client()
    unicode_helper = os.path.join(os.path.dirname(__file__), "x11-unicode.py")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        cmd = req.get("cmd")
        if cmd == "cancel":
            continue
        req_id = req.get("id")
        try:
            if cmd == "ping":
                reply = {
                    "ok": True,
                    "x11": x11.ready(),
                    "x11_pin": True,
                    "x11_unicode": os.path.isfile(unicode_helper),
                    "xtest": bool(x11.ready() and x11.xtst is not None),
                    "pyatspi": HAS_ATSPI,
                }
            elif cmd == "x11_pin":
                reply = x11.check_pin(req["expected"])
            elif cmd == "x11_snapshot":
                reply = x11.snapshot()
            elif cmd == "x11_pointer_move":
                reply = x11.move_pointer(req["x"], req["y"], glide_ms=req.get("glide_ms", 0))
            elif cmd == "x11_click":
                reply = x11.click(
                    req.get("x"), req.get("y"),
                    button=req.get("button", 1),
                    clicks=req.get("clicks", 1),
                    glide_ms=req.get("glide_ms", 0),
                    dwell_ms=req.get("dwell_ms", 0),
                    repeat_delay_ms=req.get("repeat_delay_ms", 65),
                )
            elif cmd == "x11_button":
                reply = x11.button_event(req.get("button", 1), bool(req.get("down")))
            elif cmd == "x11_scroll":
                reply = x11.scroll(
                    req.get("x"), req.get("y"),
                    direction=req.get("direction", "down"),
                    amount=req.get("amount", 3),
                    glide_ms=req.get("glide_ms", 0),
                    delay_ms=req.get("delay_ms", 20),
                )
            elif cmd == "x11_key":
                reply = x11.send_key(
                    req.get("text", ""),
                    repeat=req.get("repeat", 1),
                    delay_ms=req.get("delay_ms", 25),
                    down_only=bool(req.get("down_only")),
                    up_only=bool(req.get("up_only")),
                    expected=req.get("expected"),
                )
            elif cmd == "x11_type_ascii":
                reply = x11.type_ascii(
                    req.get("text", ""),
                    delay_ms=req.get("delay_ms", 2),
                    demo_mode=bool(req.get("demo_mode")),
                    expected=req.get("expected"),
                )
            elif cmd == "x11_type_unicode":
                import runpy
                reply = runpy.run_path(unicode_helper)["type_unicode"](req, x11)
                x11.keymap = None
            elif cmd == "x11_activate_window":
                reply = x11.activate_window(req.get("window_id"))
            elif cmd == "x11_close_window":
                reply = x11.close_window(req.get("window_id"))
            elif cmd == "x11_set_window_frame":
                reply = x11.set_window_frame(
                    req.get("window_id"), req["x"], req["y"], req["w"], req["h"],
                    wait_ms=req.get("wait_ms", 60),
                )
            elif cmd == "x11_capture":
                reply = x11.capture(
                    x=req.get("x"), y=req.get("y"), w=req.get("w"), h=req.get("h"),
                    window_id=req.get("window_id"),
                    max_dimension=req.get("max_dimension"),
                    if_none_match=req.get("if_none_match"),
                    out_file=req.get("file"),
                )
            elif cmd == "atspi_walk":
                reply = atspi_walk(req)
            elif cmd == "atspi_resolve":
                reply = atspi_resolve(req)
            elif cmd == "atspi_popup":
                reply = atspi_popup(req)
            elif cmd == "atspi_focused":
                reply = atspi_focused(req)
            elif cmd == "atspi_apps":
                reply = atspi_apps(req)
            elif cmd == "atspi_app_pid":
                reply = atspi_app_pid(req)
            elif cmd == "atspi_action":
                reply = atspi_action(req)
            else:
                reply = {"ok": False, "code": f"unknown_cmd:{cmd}"}
        except Exception as exc:
            reply = {"ok": False, "code": "agent_error", "message": str(exc)}
        reply["id"] = req_id
        sys.stdout.write(json.dumps(reply) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
