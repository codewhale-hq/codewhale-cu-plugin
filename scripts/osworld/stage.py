"""Explicit download step. All inputs live outside the plugin tree."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
PINS = json.loads((HERE / "pins.json").read_text())


def home():
    if not os.environ.get("CU_OSWORLD_HOME"):
        raise ValueError("Set CU_OSWORLD_HOME to a private staging directory")
    path = Path(os.environ["CU_OSWORLD_HOME"]).expanduser().resolve()
    if path.is_relative_to(REPO):
        raise ValueError("Keep CU_OSWORLD_HOME outside the plugin checkout")
    return path


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def verify(path, digest):
    if sha(path) != digest:
        raise ValueError(f"Wrong sha256 for {path.name}")
    return path


def source(relative):
    return verify(home() / "upstream" / relative, PINS["sources"][relative]).read_bytes()


def fixture(url):
    ref = PINS["fixtures"][url]
    return verify(home() / "fixtures" / ref["file"], ref["sha256"])


def _download(url, path, digest, limit):
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent) as tmp:
            subprocess.run(["curl", "--disable", "-fsSL", "--proto", "=https",
                            "--proto-redir", "=https", "--retry", "2", "--max-time", "3600",
                            "--max-filesize", str(limit), "-o", tmp.name, url], check=True)
            verify(Path(tmp.name), digest)
            os.link(tmp.name, path)
    else:
        verify(path, digest)


def stage(live=False):
    prefix = "https://raw.githubusercontent.com/xlang-ai/OSWorld/" + PINS["osworld"] + "/"
    for relative, digest in PINS["sources"].items():
        _download(prefix + relative, home() / "upstream" / relative, digest, 10_000_000)
    for url, ref in PINS["fixtures"].items():
        pinned = url.replace("/resolve/main/", "/resolve/" + PINS["cache"] + "/")
        _download(pinned, home() / "fixtures" / ref["file"], ref["sha256"], ref["bytes"])
    if live:
        for name in ("node", "image"):
            ref = PINS[name]
            _download(ref["url"], home() / name, ref["sha256"], ref.get("bytes", 100_000_000))
