"""Fresh local QEMU guests on Apple silicon. This module never calls a model."""
from contextlib import contextmanager
import json
from pathlib import Path
import shutil
import socket
import subprocess
import tarfile
import tempfile
import time
import zipfile

import requests

from .relay import CALLER_TIMEOUT
from .stage import HERE, PINS, REPO, home, sha, verify

GUEST = "/tmp/cu-bench"
TOOLS = ("get_app_state", "run_actions", "click", "key", "type", "scroll", "focus",
         "select_text", "get_value", "set_value", "perform_action", "wait_for", "wait",
         "drag", "list_apps")


class UnsentTimeout(TimeoutError):
    """The guest relay declined this request before sending anything to CU."""


def materialize(work):
    """Verify archives and prepare a read-only base, never an existing user's VM."""
    image = verify(home() / "image", PINS["image"]["sha256"])
    with zipfile.ZipFile(image) as z:
        for member in ["Virtual Disk.vmdk", *(f"Virtual Disk-s{i:03}.vmdk" for i in range(1, 13))]:
            z.extract(member, work)
    node = verify(home() / "node", PINS["node"]["sha256"])
    with tarfile.open(node) as t, (work / "node").open("xb") as out:
        shutil.copyfileobj(t.extractfile("node-v24.21.0-linux-arm64/bin/node"), out)
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
    bundle = work / "plugin.tar.gz"
    subprocess.run(["git", "archive", "--format=tar.gz", "-o", str(bundle), commit, "src",
                    "mcp", "app", "skills", "package.json", "plugin.json", "LICENSE"],
                   cwd=REPO, check=True)
    return {"commit": commit, "plugin_sha256": sha(bundle), "node_sha256": sha(work / "node"),
            "image_sha256": PINS["image"]["sha256"], "grant": TOOLS}


class Guest:
    def __init__(self, port, session):
        self.url = f"http://127.0.0.1:{port}"
        self.session = session
        self.serial = 0

    def post(self, route, timeout=110, **params):
        response = self.session.post(self.url + route, timeout=timeout, allow_redirects=False, **params)
        if response.status_code != 200:
            raise RuntimeError((route, response.status_code))
        return response

    def run(self, *command, timeout=110):
        reply = self.post("/execute", json={"command": command, "shell": False}, timeout=timeout).json()
        if reply.get("returncode") != 0:
            if command[:1] == ("wmctrl",) and "BadWindow" in reply.get("error", ""):
                raise RuntimeError("BadWindow")
            raise RuntimeError("Guest command failed")
        return reply["output"]

    def upload(self, path, dest):
        with path.open("rb") as f:
            self.post("/setup/upload", data={"file_path": dest}, files={"file_data": (path.name, f)})

    def download(self, path):
        return self.post("/file", data={"file_path": path}).content

    def rpc(self, method, params=None, deadline=None):
        self.serial += 1
        request = {"method": method, "jsonrpc": "2.0", "params": params or {}}
        if not method.startswith("notifications/"):
            request["id"] = self.serial
        if deadline is not None:
            request["_guest_deadline"] = deadline + self.clock_offset
        wire = json.dumps(request, separators=(",", ":"))
        if len(wire) > 120_000:
            raise ValueError("Request exceeds the guest transport limit")
        raw = self.run("/usr/bin/python3", GUEST + "/relay.py", wire)
        if raw.strip() == "expired":
            raise UnsentTimeout()
        if method == "close":
            if raw.strip() != "closed":
                raise RuntimeError("Guest did not confirm shutdown")
        elif "id" in request:
            reply = json.loads(raw)
            if reply.get("id") != self.serial or "result" not in reply:
                raise RuntimeError("Unconfirmed MCP reply")
            result = reply["result"]
            if method == "initialize":
                # A slow handshake shortens the budget instead of extending it.
                self.clock_offset = reply["_guest_time"] - time.monotonic()
            elif method == "tools/call":
                result["_cu_ms"] = reply["_cu_ms"]
            return result

    def install(self, work):
        self.run("mkdir", "-p", GUEST + "/plugin")
        for local in (work / "node", work / "plugin.tar.gz", HERE / "relay.py"):
            dest = GUEST + "/" + local.name
            self.upload(local, dest)
            if self.run("sha256sum", dest).split()[0] != sha(local):
                raise RuntimeError("Guest bundle mismatch")
        self.run("chmod", "700", GUEST + "/node")
        self.run("tar", "-xzf", GUEST + "/plugin.tar.gz", "-C", GUEST + "/plugin")

    def versions(self):
        packages = {"libreoffice-core", "vlc", "gimp", "evince", "gnome-terminal"}
        rows = self.run("dpkg-query", "-W").splitlines()
        return {name: version for row in rows if "\t" in row
                for name, version in [row.split("\t", 1)] if name in packages}

    def connect(self, executables=""):
        self.post("/setup/launch", json={"command": ["/usr/bin/python3", GUEST + "/relay.py",
                                                      "serve", ",".join(TOOLS), executables]})
        for _ in range(50):
            if self.run("find", GUEST, "-name", "cu.sock", "-type", "s").strip():
                break
            time.sleep(0.1)
        init = self.rpc("initialize", {"clientInfo": {"name": "osworld", "version": "1"},
                                       "protocolVersion": "2025-06-18", "capabilities": {}})
        caps = init.get("capabilities", {}).get("experimental", {})
        if not isinstance(caps.get(CALLER_TIMEOUT), dict) or (executables and not isinstance(caps.get("codewhale/input_executables"), dict)):
            raise RuntimeError("CU did not confirm the requested session controls")
        self.rpc("notifications/initialized")
        tools = [t for t in self.rpc("tools/list")["tools"] if t["name"] in TOOLS]
        if {t["name"] for t in tools} != set(TOOLS):
            raise RuntimeError("The guest does not expose the requested grant")
        return init["serverInfo"], tools


@contextmanager
def boot(work):
    """A temporary disk overlay and UEFI state are used once and then discarded."""
    executable = shutil.which("qemu-system-aarch64")
    if executable is None:
        raise RuntimeError("Missing qemu-system-aarch64")
    qemu = Path(executable).resolve()
    firmware = qemu.parents[1] / "share/qemu"
    with tempfile.TemporaryDirectory(dir=work) as tmp, requests.Session() as session:
        session.trust_env = False
        disk = Path(tmp) / "trial.qcow2"
        nvram = Path(tmp) / "vars.fd"
        shutil.copyfile(firmware / "edk2-arm-vars.fd", nvram)
        subprocess.run(["qemu-img", "create", "-q", "-f", "qcow2", "-F", "vmdk", "-b",
                        str(work / "Virtual Disk.vmdk"), str(disk)], check=True)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        vm = Guest(port, session)
        command = [str(qemu), "-nodefaults", "-no-user-config", "-display", "none", "-machine",
                   "virt,accel=hvf", "-cpu", "host", "-smp", "4", "-m", "6144",
                   "-drive", f"if=pflash,format=raw,file={firmware}/edk2-aarch64-code.fd,readonly=on",
                   "-drive", f"if=pflash,format=raw,file={nvram}",
                   "-drive", f"if=none,format=qcow2,file={disk},id=ubuntu,discard=unmap",
                   "-device", "nvme,drive=ubuntu,serial=OSWorldARM,bootindex=1",
                   "-device", "qemu-xhci", "-device", "usb-kbd", "-device", "usb-tablet",
                   "-device", "virtio-gpu-pci,xres=1920,yres=1080", "-netdev",
                   f"user,id=local,restrict=on,hostfwd=tcp:127.0.0.1:{port}-:5000",
                   "-device", "virtio-net-pci,netdev=local"]
        with subprocess.Popen(command) as proc:
            try:
                deadline = time.monotonic() + 180
                while time.monotonic() < deadline:
                    if proc.poll() is not None:
                        raise RuntimeError("QEMU exited during boot")
                    try:
                        if ("1920x1080" in vm.run("xrandr", "--current", timeout=4)
                                and vm.run("pgrep", "-x", "gnome-shell", timeout=4)):
                            break
                    except (requests.RequestException, RuntimeError):
                        pass
                    time.sleep(1)
                else:
                    raise TimeoutError("No desktop")
                vm.install(work)
                yield vm
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    proc.kill()
